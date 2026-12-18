import type { CoworkEvent, ThinkingEffortLevel } from "@navis/ipc-contract";
import type { ChatTransport, UIMessageChunk } from "ai";
import { getNavisApi } from "../navisClient";
import { coworkEventBus } from "./coworkEventBus";
import type {
  NavisDataParts,
  NavisMessageMetadata,
  NavisSubagentData,
  NavisUIMessage,
} from "./navisUIMessage";
import { isToolCallDenied, markToolCallDenied } from "./sessionChatRegistry";

export interface NavisTransportSendBody {
  attachments?: string[];
  thinkingEnabled?: boolean;
  thinkingEffort?: ThinkingEffortLevel;
  editAndResend?: boolean;
  onReplayRejected?: (reason: string) => void;
  timelineEntryId?: string;
  /** Temporary model/effort override for `cowork.regenerateTurn` (R10). */
  profileId?: string;
  model?: string;
  effort?: ThinkingEffortLevel;
  /** R11: Next-turn handshake for `NavisQueueCoordinator` (`cowork.dispatchNextQueued`). */
  dispatchQueued?: {
    expectedItemId: string;
    turnId: string;
  };
}

type NavisChunk = UIMessageChunk<NavisMessageMetadata, NavisDataParts>;

function extractLatestUserPrompt(messages: NavisUIMessage[]): {
  text: string;
  attachments?: string[];
  timelineEntryId?: string;
} {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const text = m.parts
      .filter((p) => p.type === "text")
      .map((p) => p.text)
      .join("\n");
    const fileNames = m.parts
      .filter((p) => p.type === "file")
      .map((p) => p.filename)
      .filter((n): n is string => Boolean(n));
    const attachments =
      m.metadata?.attachments && m.metadata.attachments.length > 0
        ? m.metadata.attachments
        : fileNames.length > 0
          ? fileNames
          : undefined;
    return {
      text,
      attachments,
      timelineEntryId: m.metadata?.timelineEntryId ?? m.id,
    };
  }
  return { text: "" };
}

/**
 * Custom AI SDK v7 `ChatTransport` bridging `@ai-sdk/react`'s `useChat` / `Chat`
 * to Electron Preload EIPC (`cowork.sendMessage` / `cowork.regenerateTurn` /
 * `cowork.editAndResend` / `cowork.dispatchNextQueued` / `coworkEventBus`).
 *
 * Subscribes synchronously BEFORE invoking IPC so synchronous or immediate
 * worker/test events are never missed, and maintains single-stream 3-channel
 * HITL pause/resume until `turn.done`.
 */
export class ElectronIpcChatTransport
  implements ChatTransport<NavisUIMessage>
{
  private readonly sessionId: string;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  private createEventToChunkStream(
    chatId: string,
    abortSignal: AbortSignal | undefined,
    dispatchIpc: () => Promise<{ ok: boolean; error?: string; reason?: string }>,
    skipInitialStart = false,
    expectedTurnId?: string,
  ): ReadableStream<NavisChunk> {
    return new ReadableStream<NavisChunk>({
      start: (controller) => {
        let closed = false;
        let partSeq = 0;
        let openTextId: string | null = null;
        let openReasoningId: string | null = null;
        let openReasoningStartedAt: string | null = null;
        const runningTools: Array<{ toolCallId: string; toolName: string }> =
          [];
        const deliveries = new Set<string>();
        const subagents = new Map<string, NavisSubagentData>();
        const startedAtFallback = new Date().toISOString();

        const enqueue = (chunk: NavisChunk) => {
          if (closed) return;
          try {
            controller.enqueue(chunk);
          } catch {
            closed = true;
          }
        };

        const closeOpenText = () => {
          if (openTextId) {
            enqueue({ type: "text-end", id: openTextId });
            openTextId = null;
          }
        };

        const closeOpenReasoning = (endTs?: string) => {
          if (openReasoningId) {
            const startedMs = openReasoningStartedAt
              ? Date.parse(openReasoningStartedAt)
              : Number.NaN;
            const endMs = endTs ? Date.parse(endTs) : Number.NaN;
            const durationMs =
              Number.isFinite(startedMs) && Number.isFinite(endMs)
                ? Math.max(0, endMs - startedMs)
                : undefined;
            enqueue({
              type: "reasoning-end",
              id: openReasoningId,
              ...(openReasoningStartedAt || durationMs !== undefined
                ? {
                    providerMetadata: {
                      navis: {
                        ...(openReasoningStartedAt
                          ? { startedAt: openReasoningStartedAt }
                          : {}),
                        ...(durationMs !== undefined ? { durationMs } : {}),
                      },
                    },
                  }
                : {}),
            });
            openReasoningId = null;
            openReasoningStartedAt = null;
          }
        };

        const cleanup = (unsubscribe: () => void, removeAbort: () => void) => {
          if (closed) return;
          closed = true;
          removeAbort();
          unsubscribe();
          try {
            controller.close();
          } catch {
            // Stream already closed
          }
        };

        if (!skipInitialStart) {
          enqueue({
            type: "start",
            messageId: `asst-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            messageMetadata: { timestamp: startedAtFallback },
          });
        }

        let unsubscribe: () => void = () => undefined;
        const onAbort = () => {
          void getNavisApi()
            .cowork.interruptSession({ sessionId: chatId })
            .catch(() => undefined);
          closeOpenReasoning();
          closeOpenText();
          enqueue({ type: "abort", reason: "Aborted by user" });
          cleanup(unsubscribe, removeAbort);
        };
        const removeAbort = () => {
          abortSignal?.removeEventListener("abort", onAbort);
        };
        if (abortSignal) {
          if (abortSignal.aborted) {
            onAbort();
            return;
          }
          abortSignal.addEventListener("abort", onAbort, { once: true });
        }

        const handleEvent = (ev: CoworkEvent) => {
          if (closed) return;
          if (expectedTurnId && ev.turnId && ev.turnId !== expectedTurnId) return;
          switch (ev.type) {
            case "session.init": {
              enqueue({
                type: "data-init",
                id: `init-${++partSeq}`,
                data: {
                  engine: ev.engine,
                  provider: ev.provider,
                  model: ev.model,
                  mcpStatus: ev.mcpStatus,
                },
              });
              break;
            }
            case "thinking.delta": {
              closeOpenText();
              if (!openReasoningId) {
                openReasoningId = `thk-${++partSeq}`;
                openReasoningStartedAt = ev.timestamp;
                enqueue({
                  type: "reasoning-start",
                  id: openReasoningId,
                  providerMetadata: {
                    navis: { startedAt: ev.timestamp },
                  },
                });
              }
              enqueue({
                type: "reasoning-delta",
                id: openReasoningId,
                delta: ev.delta,
              });
              break;
            }
            case "text.delta": {
              closeOpenReasoning(ev.timestamp);
              if (!openTextId) {
                openTextId = `txt-${++partSeq}`;
                enqueue({ type: "text-start", id: openTextId });
              }
              enqueue({
                type: "text-delta",
                id: openTextId,
                delta: ev.delta,
              });
              break;
            }
            case "tool.call": {
              closeOpenReasoning(ev.timestamp);
              closeOpenText();
              runningTools.push({
                toolCallId: ev.toolId,
                toolName: ev.toolName,
              });
              enqueue({
                type: "tool-input-available",
                toolCallId: ev.toolId,
                toolName: ev.toolName,
                input: ev.input ?? {},
                dynamic: true,
              });
              break;
            }
            case "approval.requested": {
              closeOpenReasoning(ev.timestamp);
              closeOpenText();
              const explicitId = ev.approval.toolCallId;
              const matchedExplicit =
                explicitId &&
                runningTools.some((t) => t.toolCallId === explicitId)
                  ? explicitId
                  : undefined;
              const matchedByName = [...runningTools]
                .reverse()
                .find((t) => t.toolName === ev.approval.toolName)?.toolCallId;
              const resolvedToolCallId =
                matchedExplicit ??
                matchedByName ??
                runningTools[runningTools.length - 1]?.toolCallId;
              if (resolvedToolCallId) {
                enqueue({
                  type: "tool-approval-request",
                  approvalId: ev.approval.id,
                  toolCallId: resolvedToolCallId,
                });
              }
              break;
            }
            case "approval.resolved": {
              if (ev.outcome === "rejected" && ev.toolCallId) {
                markToolCallDenied(chatId, ev.toolCallId);
              }
              break;
            }
            case "tool.result": {
              closeOpenReasoning(ev.timestamp);
              closeOpenText();
              const idx = runningTools.findIndex(
                (t) => t.toolCallId === ev.toolId,
              );
              if (idx !== -1) runningTools.splice(idx, 1);
              if (ev.isError && isToolCallDenied(chatId, ev.toolId)) {
                enqueue({
                  type: "tool-output-denied",
                  toolCallId: ev.toolId,
                });
              } else if (ev.isError) {
                enqueue({
                  type: "tool-output-error",
                  toolCallId: ev.toolId,
                  errorText: ev.output,
                  dynamic: true,
                });
              } else {
                enqueue({
                  type: "tool-output-available",
                  toolCallId: ev.toolId,
                  output: ev.output,
                  dynamic: true,
                });
              }
              break;
            }
            case "source.added": {
              if (ev.sourceType === "url" && ev.url) {
                enqueue({
                  type: "source-url",
                  sourceId: ev.sourceId,
                  url: ev.url,
                  title: ev.title,
                });
              } else {
                enqueue({
                  type: "source-document",
                  sourceId: ev.sourceId,
                  mediaType: ev.mediaType || "application/octet-stream",
                  title: ev.title || ev.filename || "文档引用",
                  filename: ev.filename,
                });
              }
              break;
            }
            case "subagent.started": {
              closeOpenReasoning(ev.timestamp);
              closeOpenText();
              const sub: NavisSubagentData = {
                id: `sub-${ev.taskId}`,
                kind: "subagent",
                taskId: ev.taskId,
                title: ev.title,
                description: ev.description,
                role: ev.role,
                provider: ev.provider,
                model: ev.model,
                effort: ev.effort,
                parentToolCallId: ev.parentToolCallId,
                startedAt: ev.timestamp,
                status: "running",
                progress: [],
                steps: [],
                toolCount: 0,
                timestamp: ev.timestamp,
              };
              subagents.set(ev.taskId, sub);
              enqueue({
                type: "data-subagent",
                id: ev.taskId,
                data: sub,
              });
              break;
            }
            case "subagent.progress": {
              const prev = subagents.get(ev.taskId);
              if (prev) {
                const prevSteps = (prev.steps ?? []).map((st) =>
                  st.status === "running"
                    ? { ...st, status: "done" as const }
                    : st,
                );
                const nextSteps = [
                  ...prevSteps,
                  {
                    id: `step-${prevSteps.length + 1}`,
                    tool: ev.tool || "Step",
                    arg: ev.arg || ev.message,
                    status: ev.stepStatus ?? ("running" as const),
                    summary: ev.message,
                    timestamp: ev.timestamp,
                  },
                ];
                const updated: NavisSubagentData = {
                  ...prev,
                  progress: [...prev.progress, ev.message],
                  steps: nextSteps,
                  toolCount:
                    ev.toolCount ??
                    Math.max(prev.toolCount ?? 0, nextSteps.length),
                  tokens: ev.tokens ?? prev.tokens,
                };
                subagents.set(ev.taskId, updated);
                enqueue({
                  type: "data-subagent",
                  id: ev.taskId,
                  data: updated,
                });
              }
              break;
            }
            case "subagent.done": {
              const prev = subagents.get(ev.taskId);
              if (prev) {
                const elapsed =
                  ev.durationMs !== undefined
                    ? ev.durationMs
                    : prev.startedAt
                      ? Math.max(
                          0,
                          Date.parse(ev.timestamp) - Date.parse(prev.startedAt),
                        )
                      : prev.durationMs;
                const updated: NavisSubagentData = {
                  ...prev,
                  status: ev.status,
                  summary: ev.summary ?? prev.summary,
                  steps: prev.steps?.map((st) =>
                    st.status === "running"
                      ? {
                          ...st,
                          status: ev.status,
                        }
                      : st,
                  ),
                  durationMs: elapsed,
                  toolCount: ev.toolCount ?? prev.toolCount,
                  tokens: ev.tokens ?? prev.tokens,
                  costUsd: ev.costUsd ?? prev.costUsd,
                  truncated: ev.truncated ?? (ev.status === "truncated" ? true : prev.truncated),
                  incomplete: ev.incomplete ?? (ev.status === "truncated" ? true : prev.incomplete),
                  stopReason: ev.stopReason ?? prev.stopReason,
                };
                subagents.set(ev.taskId, updated);
                enqueue({
                  type: "data-subagent",
                  id: ev.taskId,
                  data: updated,
                });
              }
              break;
            }
            case "output.updated": {
              if (ev.presentedPaths?.length) {
                for (const path of ev.presentedPaths) deliveries.add(path);
                enqueue({
                  type: "data-artifact",
                  id: "session-outputs",
                  data: {
                    outputs: ev.outputs.filter((file) =>
                      deliveries.has(file.relativePath),
                    ),
                    presentedPaths: [...deliveries],
                  },
                });
              }
              break;
            }
            case "error": {
              closeOpenReasoning(ev.timestamp);
              closeOpenText();
              enqueue({
                type: "data-error",
                id: `err-${++partSeq}`,
                data: {
                  message: ev.message,
                  code: ev.code,
                },
              });
              break;
            }
            case "turn.done": {
              closeOpenReasoning(ev.timestamp);
              closeOpenText();
              const failed = ev.isError || ev.status === "failed";
              enqueue({
                type: "finish",
                finishReason: failed ? "error" : "stop",
                messageMetadata: {
                  timestamp: ev.timestamp,
                  durationMs: ev.durationMs,
                  costUsd: ev.costUsd,
                  inputTokens: ev.inputTokens,
                  outputTokens: ev.outputTokens,
                  reasoningTokens: ev.reasoningTokens,
                  cacheReadTokens: ev.cacheReadTokens,
                  contextWindow: ev.contextWindow,
                  model: ev.model,
                  isError: failed,
                },
              });
              cleanup(unsubscribe, removeAbort);
              break;
            }
          }
        };

        // CRITICAL: subscribe synchronously BEFORE invoking EIPC
        unsubscribe = coworkEventBus.subscribeSession(chatId, handleEvent);

        void dispatchIpc()
          .then((res) => {
            if (!res.ok && !closed) {
              // Ensure stream closes cleanly if Main rejected synchronously without emitting turn.done
              closeOpenReasoning();
              closeOpenText();
              enqueue({
                type: "finish",
                finishReason: "error",
                messageMetadata: { isError: true },
              });
              cleanup(unsubscribe, removeAbort);
            }
          })
          .catch((err) => {
            if (!closed) {
              closeOpenReasoning();
              closeOpenText();
              enqueue({
                type: "data-error",
                id: `err-${++partSeq}`,
                data: {
                  message: err instanceof Error ? err.message : String(err),
                },
              });
              enqueue({
                type: "finish",
                finishReason: "error",
                messageMetadata: { isError: true },
              });
              cleanup(unsubscribe, removeAbort);
            }
          });
      },
    });
  }

  async sendMessages(options: {
    trigger: "submit-message" | "regenerate-message";
    chatId: string;
    messageId: string | undefined;
    messages: NavisUIMessage[];
    abortSignal: AbortSignal | undefined;
    body?: object;
  }): Promise<ReadableStream<NavisChunk>> {
    const api = getNavisApi();
    const extra = (options.body ?? {}) as NavisTransportSendBody;
    const sid = options.chatId || this.sessionId;

    const replay = async (request: () => Promise<{ ok: boolean; error?: string }>) => {
      try {
        const result = await request();
        if (!result.ok)
          extra.onReplayRejected?.(result.error || "无法重新发送，请检查会话与模型配置");
        return result;
      } catch (error) {
        extra.onReplayRejected?.(
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    };

    if (extra.dispatchQueued) {
      const { expectedItemId, turnId } = extra.dispatchQueued;
      return this.createEventToChunkStream(
        sid,
        options.abortSignal,
        () => api.cowork.dispatchNextQueued({ sessionId: sid, expectedItemId, turnId }),
        false,
        turnId,
      );
    }

    if (options.trigger === "regenerate-message") {
      return this.createEventToChunkStream(sid, options.abortSignal, () =>
        replay(() =>
          api.cowork.regenerateTurn({
            fromTimelineEntryId:
              extra.timelineEntryId ??
              extractLatestUserPrompt(options.messages).timelineEntryId,
            sessionId: sid,
            thinkingEnabled: extra.thinkingEnabled,
            thinkingEffort: extra.thinkingEffort,
            ...(extra.profileId ? { profileId: extra.profileId } : {}),
            ...(extra.model ? { model: extra.model } : {}),
            ...(extra.effort ? { effort: extra.effort } : {}),
          }),
        ),
      );
    }

    const { text, attachments, timelineEntryId } = extractLatestUserPrompt(
      options.messages,
    );
    const effectiveAttachments = extra.attachments ?? attachments;

    if (extra.editAndResend) {
      return this.createEventToChunkStream(sid, options.abortSignal, () =>
        replay(() =>
          api.cowork.editAndResend({
            sessionId: sid,
            entryId:
              extra.timelineEntryId ??
              timelineEntryId ??
              options.messageId ??
              "",
            text,
            attachments: effectiveAttachments,
            thinkingEnabled: extra.thinkingEnabled,
            thinkingEffort: extra.thinkingEffort,
          }),
        ),
      );
    }

    return this.createEventToChunkStream(sid, options.abortSignal, () =>
      api.cowork.sendMessage({
        entryId: timelineEntryId,
        sessionId: sid,
        text,
        attachments: effectiveAttachments,
        thinkingEnabled: extra.thinkingEnabled,
        thinkingEffort: extra.thinkingEffort,
      }),
    );
  }

  async reconnectToStream(options: {
    chatId: string;
  }): Promise<ReadableStream<NavisChunk> | null> {
    const sid = options.chatId || this.sessionId;
    if (!coworkEventBus.isSessionRunning(sid)) {
      return null;
    }
    return this.createEventToChunkStream(
      sid,
      undefined,
      async () => ({ ok: true }),
      false,
    );
  }
}

import type {
  CoworkSession,
  PendingApproval,
  TimelineEntry,
} from "@navis/ipc-contract";
import type { FileUIPart } from "ai";
import type {
  NavisArtifactData,
  NavisMessageMetadata,
  NavisUIMessage,
} from "./navisUIMessage";
import { isToolCallDenied } from "./sessionChatRegistry";

export function isDiagnosticSnapshotAttachmentPath(pathOrName: string): boolean {
  const normalized = pathOrName.replace(/\\/g, "/").replace(/^\/+/, "");
  return /^uploads\/\.context\/[^/]+\.json$/i.test(normalized) || /^\.context\/[^/]+\.json$/i.test(normalized);
}

function buildAttachmentFileParts(
  sessionId: string,
  attachmentNames: readonly string[] | undefined,
  uploads: CoworkSession["uploads"] | undefined,
): FileUIPart[] {
  if (!attachmentNames || attachmentNames.length === 0) return [];
  const uploadMap = new Map(
    (uploads ?? []).map((u) => [u.name, u] as const),
  );
  return attachmentNames.map((name) => {
    const meta = uploadMap.get(name);
    const rel = meta?.relativePath ?? name.replace(/^uploads\//, "");
    return {
      type: "file" as const,
      mediaType: meta?.mimeType || guessMimeFromFilename(name),
      filename: name,
      url: `navis-file://${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(rel)}`,
    };
  });
}

function guessMimeFromFilename(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}

/**
 * Hydrates a persisted `CoworkSession` timeline into AI SDK v7 `NavisUIMessage[]`.
 * Preserves chronological part order (reasoning, tools, text, sources, subagents, errors)
 * so both `useChat` and Navis's `TurnStatus` render identically on reload & tree switches.
 */
export function timelineToUIMessages(
  session: CoworkSession,
  pendingApprovals?: readonly PendingApproval[],
): NavisUIMessage[] {
  const result: NavisUIMessage[] = [];
  const approvalByToolCallId = new Map(
    (pendingApprovals ?? [])
      .filter((a) => a.sessionId === session.id && a.toolCallId)
      .map((a) => [a.toolCallId!, a] as const),
  );

  let turnId: string | undefined;
  let currentAssistant: NavisUIMessage | null = null;

  const ensureAssistant = (
    fallbackId: string,
    timestamp?: string,
  ): NavisUIMessage => {
    if (!currentAssistant) {
      currentAssistant = {
        id: `asst-${fallbackId}`,
        role: "assistant",
        parts: [],
        metadata: {
          ...(timestamp ? { timestamp } : {}),
          timelineEntryId: fallbackId,
        },
      };
      result.push(currentAssistant);
    }
    return currentAssistant;
  };

  // A turn may be interrupted or persisted before turn_done arrives.
  const finishDeliveries = () => {
    if (!turnId) return;
    const presentedPaths = session.presentedByTurn?.[turnId];
    if (presentedPaths) {
      const outputs = session.outputs.filter((file) =>
        presentedPaths.includes(file.relativePath),
      );
      if (outputs.length)
        ensureAssistant(turnId).parts.push({
          type: "data-artifact",
          id: "session-outputs",
          data: { outputs, presentedPaths },
        });
    }
    turnId = undefined;
  };

  for (const entry of session.timeline) {
    if (entry.kind === "user") {
      finishDeliveries();
      turnId = entry.id;
      currentAssistant = null;
      const fileParts = buildAttachmentFileParts(
        session.id,
        entry.attachments,
        session.uploads,
      );
      result.push({
        id: entry.id,
        role: "user",
        parts: [{ type: "text", text: entry.text }, ...fileParts],
        metadata: {
          timestamp: entry.timestamp,
          timelineEntryId: entry.id,
          ...(entry.attachments?.length
            ? { attachments: entry.attachments }
            : {}),
        },
      });
      continue;
    }

    if (entry.kind === "session_init") {
      const asst = ensureAssistant(entry.id, entry.timestamp);
      asst.parts.push({
        type: "data-init",
        id: entry.id,
        data: {
          engine: entry.engine,
          provider: entry.provider,
          model: entry.model,
          mcpStatus: entry.mcpStatus,
        },
      });
      continue;
    }

    if (entry.kind === "thinking") {
      const asst = ensureAssistant(entry.id, entry.timestamp);
      asst.parts.push({
        type: "reasoning",
        text: entry.text,
        state: entry.streaming ? "streaming" : "done",
        ...(entry.startedAt !== undefined || entry.durationMs !== undefined
          ? {
              providerMetadata: {
                navis: {
                  ...(entry.startedAt !== undefined
                    ? { startedAt: entry.startedAt }
                    : {}),
                  ...(entry.durationMs !== undefined
                    ? { durationMs: entry.durationMs }
                    : {}),
                },
              },
            }
          : {}),
      });
      continue;
    }

    if (entry.kind === "text") {
      const asst = ensureAssistant(entry.id, entry.timestamp);
      asst.parts.push({
        type: "text",
        text: entry.text,
        state: entry.streaming ? "streaming" : "done",
      });
      continue;
    }

    if (entry.kind === "tool") {
      const asst = ensureAssistant(entry.id, entry.timestamp);
      const pendingApproval = approvalByToolCallId.get(entry.toolId);
      if (entry.status === "awaiting_approval") {
        asst.parts.push({
          type: "dynamic-tool",
          toolName: entry.toolName,
          toolCallId: entry.toolId,
          state: "approval-requested",
          input: entry.input ?? {},
          approval: {
            id: pendingApproval?.id ?? entry.toolId,
          },
        });
      } else if (entry.status === "denied") {
        asst.parts.push({
          type: "dynamic-tool",
          toolName: entry.toolName,
          toolCallId: entry.toolId,
          state: "output-denied",
          input: entry.input ?? {},
          approval: {
            id: pendingApproval?.id ?? entry.toolId,
            approved: false,
          },
        });
      } else if (entry.status === "error") {
        asst.parts.push({
          type: "dynamic-tool",
          toolName: entry.toolName,
          toolCallId: entry.toolId,
          state: "output-error",
          input: entry.input ?? {},
          errorText: entry.output ?? "工具执行失败",
        });
      } else if (entry.status === "done") {
        asst.parts.push({
          type: "dynamic-tool",
          toolName: entry.toolName,
          toolCallId: entry.toolId,
          state: "output-available",
          input: entry.input ?? {},
          output: entry.output ?? "",
        });
      } else {
        asst.parts.push({
          type: "dynamic-tool",
          toolName: entry.toolName,
          toolCallId: entry.toolId,
          state: "input-available",
          input: entry.input ?? {},
        });
      }
      continue;
    }

    if (entry.kind === "subagent") {
      const asst = ensureAssistant(entry.id, entry.timestamp);
      asst.parts.push({
        type: "data-subagent",
        id: entry.taskId,
        data: entry,
      });
      continue;
    }

    if (entry.kind === "source") {
      const asst = ensureAssistant(entry.id, entry.timestamp);
      if (entry.sourceType === "url" && entry.url) {
        asst.parts.push({
          type: "source-url",
          sourceId: entry.sourceId,
          url: entry.url,
          title: entry.title,
        });
      } else {
        asst.parts.push({
          type: "source-document",
          sourceId: entry.sourceId,
          mediaType: entry.mediaType || "application/octet-stream",
          title: entry.title || entry.filename || "文档引用",
          filename: entry.filename,
        });
      }
      continue;
    }

    if (entry.kind === "error") {
      const asst = ensureAssistant(entry.id, entry.timestamp);
      asst.parts.push({
        type: "data-error",
        id: entry.id,
        data: {
          message: entry.message,
          code: entry.code,
        },
      });
      continue;
    }

    if (entry.kind === "turn_done") {
      const asst = ensureAssistant(entry.id, entry.timestamp);
      const doneMeta: NavisMessageMetadata = {
        ...asst.metadata,
        timestamp: entry.timestamp,
        durationMs: entry.durationMs,
        costUsd: entry.costUsd,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        reasoningTokens: entry.reasoningTokens,
        cacheReadTokens: entry.cacheReadTokens,
        contextWindow: entry.contextWindow,
        model: entry.model,
        isError: entry.isError,
      };
      asst.metadata = doneMeta;
      finishDeliveries();
      currentAssistant = null;
    }
  }

  finishDeliveries();
  return result;
}

/**
 * Converts an assistant `NavisUIMessage`'s ordered parts back into `TimelineEntry[]`
 * so `TurnStatusGroup` and `classifyTurnNarration` operate directly on `useChat` streaming state.
 */
export function uiMessageToTurnEntries(
  message: NavisUIMessage,
  isTurnActive: boolean,
  sessionApprovals?: readonly PendingApproval[],
  sessionId?: string,
): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  const baseTs = message.metadata?.timestamp ?? new Date().toISOString();

  message.parts.forEach((part, idx) => {
    if (part.type === "reasoning") {
      const navisMeta = part.providerMetadata?.navis as
        | { startedAt?: string; durationMs?: number }
        | undefined;
      out.push({
        id: `${message.id}-thk-${idx}`,
        kind: "thinking",
        text: part.text,
        streaming: isTurnActive && part.state === "streaming",
        ...(navisMeta?.startedAt !== undefined
          ? { startedAt: navisMeta.startedAt }
          : {}),
        ...(navisMeta?.durationMs !== undefined
          ? { durationMs: navisMeta.durationMs }
          : {}),
        timestamp: navisMeta?.startedAt ?? baseTs,
      });
      return;
    }

    if (part.type === "text") {
      out.push({
        id: `${message.id}-txt-${idx}`,
        kind: "text",
        text: part.text,
        streaming: isTurnActive && part.state === "streaming",
        timestamp: baseTs,
      });
      return;
    }

    if (part.type === "dynamic-tool") {
      let status: Extract<TimelineEntry, { kind: "tool" }>["status"] =
        "running";
      let output: string | undefined;
      let isError: boolean | undefined;

      if (sessionId && isToolCallDenied(sessionId, part.toolCallId)) {
        status = "denied";
      } else if (part.state === "output-denied") {
        status = "denied";
      } else if (part.state === "output-error") {
        status = "error";
        output = part.errorText;
        isError = true;
      } else if (part.state === "output-available") {
        status = "done";
        output =
          typeof part.output === "string"
            ? part.output
            : part.output !== undefined
              ? JSON.stringify(part.output)
              : "";
        isError = false;
      } else if (
        part.state === "approval-requested" ||
        part.state === "input-available"
      ) {
        if (sessionApprovals !== undefined) {
          const hasMatchingApproval = sessionApprovals.some(
            (a) =>
              a.toolCallId === part.toolCallId ||
              (!a.toolCallId && a.toolName === part.toolName),
          );
          status = hasMatchingApproval ? "awaiting_approval" : "running";
        } else {
          status =
            part.state === "approval-requested"
              ? "awaiting_approval"
              : "running";
        }
      }

      out.push({
        id: `${message.id}-tl-${part.toolCallId}`,
        kind: "tool",
        toolId: part.toolCallId,
        toolName: part.toolName,
        input: part.input,
        ...(output !== undefined ? { output } : {}),
        ...(isError !== undefined ? { isError } : {}),
        status,
        timestamp: baseTs,
      });
      return;
    }

    if (part.type === "data-subagent") {
      out.push(part.data);
      return;
    }

    if (part.type === "source-url") {
      out.push({
        id: `${message.id}-src-${part.sourceId}`,
        kind: "source",
        sourceId: part.sourceId,
        sourceType: "url",
        url: part.url,
        title: part.title,
        timestamp: baseTs,
      });
      return;
    }

    if (part.type === "source-document") {
      out.push({
        id: `${message.id}-src-${part.sourceId}`,
        kind: "source",
        sourceId: part.sourceId,
        sourceType: "document",
        mediaType: part.mediaType,
        title: part.title,
        filename: part.filename,
        timestamp: baseTs,
      });
      return;
    }

    if (part.type === "data-error") {
      out.push({
        id: part.id ?? `${message.id}-err-${idx}`,
        kind: "error",
        message: part.data.message,
        code: part.data.code,
        timestamp: baseTs,
      });
    }
  });

  return out;
}

export function extractArtifactsFromMessage(
  message: NavisUIMessage,
): NavisArtifactData | null {
  let latest: NavisArtifactData | null = null;
  for (const part of message.parts) {
    if (part.type === "data-artifact") {
      latest = part.data;
    }
  }
  return latest;
}

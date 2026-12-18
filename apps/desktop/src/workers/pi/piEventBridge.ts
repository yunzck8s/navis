import path from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { CoworkEvent } from "@navis/ipc-contract";
import { estimateTurnCostUsd } from "./piModelBridge.js";

export interface ActiveSkillDescriptor {
  id: string;
  name: string;
  filePath: string;
  source?: string;
}

export interface ActivatedSkillRecord {
  id: string;
  name: string;
  path: string;
  activatedAt: string;
}

export interface TurnSettledSummary {
  turnId?: string;
  status: "completed" | "failed" | "cancelled";
  isError: boolean;
  error?: string;
  resultText: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  contextTokens?: number;
  contextWindow?: number;
  model?: string;
  lastAssistantMessage?: AssistantMessage;
}

export interface PiEventBridgeConfig {
  sessionId: string;
  emit: (event: CoworkEvent) => void;
  /** R11: Suppresses leaked events from a cancelled pre-start attempt. */
  shouldSuppressSessionEvent?: () => boolean;
  /** Channel B rejected toolCallIds whose synthetic Pi `tool_execution_end` must NOT overwrite optimistic `denied` state. */
  deniedToolCallIds: Set<string>;
  getActiveSkillEntries?: () => readonly ActiveSkillDescriptor[];
  onSkillActivated?: (record: ActivatedSkillRecord) => void;
  getModelContextWindow?: () => number | undefined;
  getProviderAndModel?: () => { provider: string; model: string };
  onTurnSettled?: (summary: TurnSettledSummary) => void;
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizePathForCompare(p: string): string {
  return path.normalize(p).replace(/\\/g, "/").toLowerCase();
}

export function formatPiToolResultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") {
    return result == null ? "" : String(result);
  }
  const obj = result as Record<string, unknown>;
  if (Array.isArray(obj.content)) {
    const parts: string[] = [];
    for (const block of obj.content) {
      if (typeof block === "string") {
        parts.push(block);
      } else if (block && typeof block === "object") {
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string") {
          parts.push(b.text);
        } else if (b.type === "image") {
          parts.push(`[image:${String(b.mimeType ?? "image/png")}]`);
        } else {
          parts.push(JSON.stringify(b));
        }
      }
    }
    return parts.join("\n");
  }
  if (typeof obj.message === "string") {
    return obj.message;
  }
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

/**
 * Maps Pi 1.10.0 `AgentSessionEvent` stream cleanly onto the frozen `@navis/ipc-contract`
 * `CoworkEvent` union while upholding all Navis Renderer invariants:
 * - Invariant #1: `tool.call` is strictly emitted BEFORE `approval.requested` (deduped via `emittedToolCallIds`).
 * - Invariant #1b: Suppresses `tool.result` on Channel B rejection so optimistic `denied` UI state stays intact.
 * - Invariant #5: `turn.done` is emitted ONCE per turn on `agent_settled` (never prematurely on retrying `agent_end`),
 *   with `emitTurnDoneFallback` guaranteeing completion on pre-start errors.
 * - Maps `tool_execution_update` -> `tool.delta` (live bash stdout/stderr & `read_pdf` page progress).
 * - Maps `read` of an active `SKILL.md` -> `skill.activated`.
 * - Maps `compaction_start` / `compaction_end` -> `compaction.status`.
 */
export class PiEventBridge {
  private readonly cfg: PiEventBridgeConfig;
  private activeTurnId: string | undefined;
  private turnStartMs = Date.now();
  private turnDoneEmitted = false;
  private turnResultText = "";
  private turnInputTokens = 0;
  private turnOutputTokens = 0;
  private turnReasoningTokens = 0;
  private turnCacheReadTokens = 0;
  private turnCacheWriteTokens = 0;
  private turnCostUsd = 0;
  private lastContextTokens: number | undefined;
  private lastModelId: string | undefined;
  private lastAssistantMessage: AssistantMessage | undefined;
  private readonly emittedToolCallIds = new Set<string>();
  private readonly activatedSkillIds = new Set<string>();

  constructor(cfg: PiEventBridgeConfig) {
    this.cfg = cfg;
  }

  getActiveTurnId(): string | undefined {
    return this.activeTurnId;
  }

  hasEmittedToolCall(toolCallId: string): boolean {
    return this.emittedToolCallIds.has(toolCallId);
  }

  beginTurn(turnId?: string): void {
    this.activeTurnId = turnId;
    this.turnStartMs = Date.now();
    this.turnDoneEmitted = false;
    this.turnResultText = "";
    this.turnInputTokens = 0;
    this.turnOutputTokens = 0;
    this.turnReasoningTokens = 0;
    this.turnCacheReadTokens = 0;
    this.turnCacheWriteTokens = 0;
    this.turnCostUsd = 0;
    this.lastContextTokens = undefined;
    this.lastModelId = undefined;
    this.lastAssistantMessage = undefined;
    this.emittedToolCallIds.clear();
  }

  private baseFields(): { sessionId: string; timestamp: string; turnId?: string } {
    return {
      sessionId: this.cfg.sessionId,
      timestamp: nowIso(),
      ...(this.activeTurnId ? { turnId: this.activeTurnId } : {}),
    };
  }

  /**
   * Renderer Invariant #1: Ensures `tool.call` is emitted strictly BEFORE any
   * `approval.requested` or `tool.delta` / `tool.result` for `toolCallId`.
   */
  ensureToolCallEmitted(
    toolCallId: string,
    toolName: string,
    input: unknown,
  ): void {
    if (!toolCallId || this.emittedToolCallIds.has(toolCallId)) {
      return;
    }
    this.emittedToolCallIds.add(toolCallId);
    this.cfg.emit({
      ...this.baseFields(),
      type: "tool.call",
      toolId: toolCallId,
      toolName,
      input: input ?? {},
    });
  }

  private detectAndEmitSkillActivation(
    toolCallId: string,
    toolName: string,
    args: unknown,
  ): void {
    if (toolName.toLowerCase() !== "read") return;
    if (!args || typeof args !== "object") return;
    const obj = args as Record<string, unknown>;
    const rawPath =
      typeof obj.path === "string"
        ? obj.path
        : typeof obj.file_path === "string"
          ? obj.file_path
          : "";
    if (!rawPath) return;

    const normalizedRead = normalizePathForCompare(rawPath);
    const skills = this.cfg.getActiveSkillEntries?.() ?? [];
    for (const skill of skills) {
      const normSkill = normalizePathForCompare(skill.filePath);
      const isMatch =
        normalizedRead === normSkill ||
        (normalizedRead.endsWith("/skill.md") &&
          normSkill.endsWith(normalizedRead));
      if (!isMatch) continue;

      const ts = nowIso();
      this.activatedSkillIds.add(skill.id);
      this.cfg.onSkillActivated?.({
        id: skill.id,
        name: skill.name,
        path: skill.filePath,
        activatedAt: ts,
      });
      this.cfg.emit({
        ...this.baseFields(),
        timestamp: ts,
        type: "skill.activated",
        skillName: skill.name,
        skillPath: skill.filePath,
        skillId: skill.id,
        toolCallId,
        ...(skill.source ? { source: skill.source } : {}),
      });
      return;
    }
  }

  handleSessionEvent(ev: AgentSessionEvent): void {
    if (this.cfg.shouldSuppressSessionEvent?.()) {
      return;
    }

    switch (ev.type) {
      case "message_update": {
        const sub = ev.assistantMessageEvent;
        if (sub.type === "text_delta" && sub.delta) {
          this.turnResultText += sub.delta;
          this.cfg.emit({
            ...this.baseFields(),
            type: "text.delta",
            delta: sub.delta,
          });
        } else if (sub.type === "thinking_delta" && sub.delta) {
          this.cfg.emit({
            ...this.baseFields(),
            type: "thinking.delta",
            delta: sub.delta,
          });
        } else if (sub.type === "toolcall_end") {
          this.ensureToolCallEmitted(
            sub.toolCall.id,
            sub.toolCall.name,
            sub.toolCall.arguments,
          );
        }
        return;
      }

      case "tool_execution_start": {
        this.ensureToolCallEmitted(ev.toolCallId, ev.toolName, ev.args);
        this.detectAndEmitSkillActivation(ev.toolCallId, ev.toolName, ev.args);
        return;
      }

      case "tool_execution_update": {
        this.ensureToolCallEmitted(ev.toolCallId, ev.toolName, ev.args);
        const partial = ev.partialResult as
          | {
              content?: Array<{ type?: string; text?: string }>;
              details?: Record<string, unknown>;
            }
          | undefined;
        const details =
          partial?.details && typeof partial.details === "object"
            ? partial.details
            : undefined;
        const progress =
          details?.progress && typeof details.progress === "object"
            ? (details.progress as {
                currentPage?: number;
                totalPages?: number;
                pageRange?: string;
                phase?: string;
              })
            : undefined;

        if (progress) {
          const textSummary = formatPiToolResultText(partial);
          const safeCurrentPage =
            typeof progress.currentPage === "number" && progress.currentPage > 0
              ? Math.floor(progress.currentPage)
              : undefined;
          const safeTotalPages =
            typeof progress.totalPages === "number" && progress.totalPages > 0
              ? Math.floor(progress.totalPages)
              : undefined;
          this.cfg.emit({
            ...this.baseFields(),
            type: "tool.delta",
            toolCallId: ev.toolCallId,
            toolName: ev.toolName,
            stream: "progress",
            delta: textSummary,
            ...(textSummary ? { chunk: textSummary } : {}),
            ...(safeCurrentPage ? { page: safeCurrentPage } : {}),
            ...(safeTotalPages ? { totalPages: safeTotalPages } : {}),
            progress: {
              ...(safeCurrentPage ? { currentPage: safeCurrentPage } : {}),
              ...(safeTotalPages ? { totalPages: safeTotalPages } : {}),
              ...(progress.pageRange ? { pageRange: progress.pageRange } : {}),
              ...(progress.phase ? { phase: progress.phase } : {}),
            },
          });
          return;
        }

        const chunk =
          typeof details?.chunk === "string"
            ? details.chunk
            : formatPiToolResultText(partial);
        if (chunk) {
          const stream =
            details?.stream === "stderr"
              ? "stderr"
              : details?.stream === "progress"
                ? "progress"
                : "stdout";
          this.cfg.emit({
            ...this.baseFields(),
            type: "tool.delta",
            toolCallId: ev.toolCallId,
            toolName: ev.toolName,
            stream,
            delta: chunk,
            chunk,
          });
        }
        return;
      }

      case "tool_execution_end": {
        if (this.cfg.deniedToolCallIds.has(ev.toolCallId)) {
          // Renderer Invariant #1b: Suppress synthetic `tool.result(isError: true)`
          // on Channel B rejection so optimistic `denied` status stays intact!
          this.cfg.deniedToolCallIds.delete(ev.toolCallId);
          return;
        }
        this.cfg.emit({
          ...this.baseFields(),
          type: "tool.result",
          toolId: ev.toolCallId,
          output: formatPiToolResultText(ev.result),
          isError: Boolean(ev.isError),
        });
        return;
      }

      case "message_end": {
        if (ev.message.role === "assistant") {
          const msg = ev.message;
          this.lastAssistantMessage = msg;
          this.lastModelId = msg.model || this.lastModelId;
          const u = msg.usage;
          if (u) {
            this.turnInputTokens += u.input ?? 0;
            this.turnOutputTokens += u.output ?? 0;
            this.turnReasoningTokens += u.reasoning ?? 0;
            this.turnCacheReadTokens += u.cacheRead ?? 0;
            this.turnCacheWriteTokens += u.cacheWrite ?? 0;
            this.turnCostUsd += u.cost?.total ?? 0;
            const totalStepTokens =
              u.totalTokens ||
              (u.input ?? 0) +
                (u.output ?? 0) +
                (u.cacheRead ?? 0) +
                (u.cacheWrite ?? 0);
            if (totalStepTokens > 0) {
              this.lastContextTokens = totalStepTokens;
            }
          }
          // Capture fallback text if model returned non-streamed assistant content
          if (!this.turnResultText && Array.isArray(msg.content)) {
            const textParts = msg.content
              .filter(
                (b): b is { type: "text"; text: string } =>
                  b.type === "text" && typeof b.text === "string",
              )
              .map((b) => b.text)
              .join("");
            if (textParts) {
              this.turnResultText = textParts;
            }
          }
        }
        return;
      }

      case "compaction_start": {
        this.cfg.emit({
          ...this.baseFields(),
          type: "compaction.status",
          phase: "started",
          reason: ev.reason,
        });
        return;
      }

      case "compaction_end": {
        const failed = Boolean(ev.aborted || ev.errorMessage || !ev.result);
        this.cfg.emit({
          ...this.baseFields(),
          type: "compaction.status",
          phase: failed ? "failed" : "completed",
          reason: ev.reason,
          ...(ev.result?.tokensBefore !== undefined
            ? { tokensBefore: ev.result.tokensBefore }
            : {}),
          ...(ev.result?.estimatedTokensAfter !== undefined
            ? { tokensAfter: ev.result.estimatedTokensAfter }
            : {}),
          ...(ev.result?.summary ? { summary: ev.result.summary } : {}),
          ...(ev.errorMessage
            ? { error: ev.errorMessage }
            : ev.aborted
              ? { error: "Compaction aborted" }
              : {}),
        });
        return;
      }

      case "agent_end": {
        // Never emit `turn.done` on intermediate `agent_end` (Pi may auto-retry or overflow-compact).
        return;
      }

      case "agent_settled": {
        const stopReason = this.lastAssistantMessage?.stopReason;
        const isCancelled = ev.aborted || stopReason === "aborted";
        const isError = !isCancelled && stopReason === "error";
        const errorMessage = isError
          ? this.lastAssistantMessage?.errorMessage?.trim() ||
            "Model request failed"
          : undefined;
        const status: "completed" | "failed" | "cancelled" = isCancelled
          ? "cancelled"
          : isError
            ? "failed"
            : "completed";
        if (isError && errorMessage) {
          this.cfg.emit({
            ...this.baseFields(),
            type: "error",
            code: "AGENT_TURN_ERROR",
            message: errorMessage,
          });
        }
        this.emitTurnDoneOnce({ status, isError, error: errorMessage });
        return;
      }

      default:
        return;
    }
  }

  emitTurnDoneOnce(opts: {
    status: "completed" | "failed" | "cancelled";
    isError?: boolean;
    error?: string;
  }): void {
    if (this.turnDoneEmitted) return;
    this.turnDoneEmitted = true;

    const durationMs = Math.max(0, Date.now() - this.turnStartMs);
    const meta = this.cfg.getProviderAndModel?.();
    const modelId = this.lastModelId ?? meta?.model;
    const contextWindow = this.cfg.getModelContextWindow?.();
    const estimatedCost =
      this.turnCostUsd > 0
        ? Number(this.turnCostUsd.toFixed(6))
        : meta
          ? Number(
              estimateTurnCostUsd(
                meta.provider,
                modelId ?? meta.model,
                this.turnInputTokens,
                this.turnOutputTokens,
                this.turnCacheReadTokens,
              ).toFixed(6),
            )
          : 0;
    const isError = opts.isError ?? opts.status === "failed";

    this.cfg.emit({
      ...this.baseFields(),
      type: "turn.done",
      status: opts.status,
      ...(opts.error ? { error: opts.error } : {}),
      ...(this.turnResultText ? { resultText: this.turnResultText } : {}),
      durationMs,
      costUsd: estimatedCost,
      inputTokens: this.turnInputTokens,
      outputTokens: this.turnOutputTokens,
      ...(this.turnReasoningTokens > 0
        ? { reasoningTokens: this.turnReasoningTokens }
        : {}),
      ...(this.turnCacheReadTokens > 0
        ? { cacheReadTokens: this.turnCacheReadTokens }
        : {}),
      ...(this.turnCacheWriteTokens > 0
        ? { cacheWriteTokens: this.turnCacheWriteTokens }
        : {}),
      ...(this.lastContextTokens !== undefined
        ? { contextTokens: this.lastContextTokens }
        : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(modelId ? { model: modelId } : {}),
      isError,
    });

    this.cfg.onTurnSettled?.({
      turnId: this.activeTurnId,
      status: opts.status,
      isError,
      error: opts.error,
      resultText: this.turnResultText,
      durationMs,
      inputTokens: this.turnInputTokens,
      outputTokens: this.turnOutputTokens,
      reasoningTokens: this.turnReasoningTokens,
      cacheReadTokens: this.turnCacheReadTokens,
      cacheWriteTokens: this.turnCacheWriteTokens,
      costUsd: estimatedCost,
      contextTokens: this.lastContextTokens,
      contextWindow,
      model: modelId,
      lastAssistantMessage: this.lastAssistantMessage,
    });
  }
}

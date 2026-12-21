import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import type { CoworkEvent } from "@navis/ipc-contract";

export const SOFT_PRUNE_THRESHOLD = 0.7;
export const LLM_COMPACT_THRESHOLD = 0.82;
export const MAX_OLD_TOOL_OUTPUT_BYTES = 8 * 1024; // 8 KiB
export const DEFAULT_KEEP_RECENT_MESSAGES = 4;

export const NAVIS_COMPACTION_EXTENSION_NAME = "navis-compaction";

export const NAVIS_OPS_COMPACTION_GUIDANCE = `When summarizing this engineering & operations session, preserve exact identifiers:
- Active Kubernetes cluster names, namespaces, pod/deployment/service names, and helm releases
- Active SSH host IDs, remote paths, and service/unit names
- Exact workspace/mounted file paths read or modified
- Pending or completed approval outcomes, denied actions (do not retry denied actions), and unresolved errors.`;

import { estimateTextTokens } from "../../shared/estimateTextTokens.js";
export { estimateTextTokens };

/**
 * Estimates tokens across Pi `AgentMessage[]` (user, assistant, toolResult, custom)
 * without serializing inline base64 image payloads.
 */
export function estimatePiMessagesTokens(
  messages: readonly AgentMessage[],
  systemPrompt?: string,
): number {
  let total = systemPrompt ? estimateTextTokens(systemPrompt) + 16 : 0;
  for (const msg of messages) {
    total += 8;
    const record = msg as unknown as Record<string, unknown>;
    const content = record.content;
    if (typeof content === "string") {
      total += estimateTextTokens(content);
      continue;
    }
    if (Array.isArray(content)) {
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        const p = part as Record<string, unknown>;
        if (p.type === "text" && typeof p.text === "string") {
          total += estimateTextTokens(p.text);
        } else if (p.type === "thinking" && typeof p.thinking === "string") {
          total += estimateTextTokens(p.thinking);
        } else if (p.type === "image") {
          total += 1024;
        } else if (p.type === "toolCall") {
          total += estimateTextTokens(String(p.name ?? ""));
          try {
            total += estimateTextTokens(JSON.stringify(p.arguments ?? {}));
          } catch {
            total += 32;
          }
        } else {
          try {
            total += estimateTextTokens(JSON.stringify(p));
          } catch {
            total += 32;
          }
        }
      }
    }
  }
  return total;
}

/**
 * Tier 1 (>= 70% context window): Non-destructively truncates oversized `toolResult` text
 * blocks (> `maxBytes`) outside the last `keepLastMessages` messages for the outgoing LLM
 * request while keeping the persisted JSONL tree untouched.
 */
export function softPrunePiMessages(
  messages: readonly AgentMessage[],
  maxBytes = MAX_OLD_TOOL_OUTPUT_BYTES,
  keepLastMessages = DEFAULT_KEEP_RECENT_MESSAGES,
  evidenceRefs: readonly string[] = [],
): { messages: AgentMessage[]; changed: boolean; prunedCount: number } {
  const cutoff = Math.max(0, messages.length - keepLastMessages);
  let changed = false;
  let prunedCount = 0;

  const next = messages.map((msg, idx) => {
    if (idx >= cutoff || msg.role !== "toolResult" || !Array.isArray(msg.content)) {
      return msg;
    }
    let msgChanged = false;
    const id = (msg.details as { evidenceId?: string } | undefined)?.evidenceId;
    const citation = id && evidenceRefs.includes(id) ? ` Evidence: ${id}` : "";
    const nextContent = msg.content.map((block) => {
      if (block.type !== "text" || typeof block.text !== "string") {
        return block;
      }
      const byteLen = Buffer.byteLength(block.text, "utf8");
      if (byteLen <= maxBytes) {
        return block;
      }
      msgChanged = true;
      prunedCount += 1;
      const truncated = Buffer.from(block.text, "utf8")
        .subarray(0, maxBytes)
        .toString("utf8");
      return {
        ...block,
        text: `${truncated}\n[... truncated ${byteLen - maxBytes} bytes by Navis 70% soft prune ...${citation}]`,
      };
    });

    if (!msgChanged) return msg;
    changed = true;
    return {
      ...msg,
      content: nextContent,
    };
  });

  return {
    messages: changed ? next : [...messages],
    changed,
    prunedCount,
  };
}

/**
 * Combines Navis ops retention instructions with optional user `/compact [customInstructions]`.
 */
export function buildNavisCompactionInstructions(
  customInstructions?: string,
): string {
  const extra = customInstructions?.trim();
  if (!extra) return NAVIS_OPS_COMPACTION_GUIDANCE;
  return `${NAVIS_OPS_COMPACTION_GUIDANCE}\n\nAdditional user compaction focus:\n${extra}`;
}

/**
 * Computes Pi `SettingsManager` compaction settings aligned with the 82% auto-compaction
 * threshold (`reserveTokens = max(16384, floor(contextWindow * 0.18))`).
 */
export function buildPiCompactionSettings(contextWindow: number): {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
} {
  const safeWindow = Math.max(8_192, contextWindow);
  const reserveTokens = Math.min(
    Math.floor(safeWindow * 0.5),
    Math.max(16_384, Math.floor(safeWindow * (1 - LLM_COMPACT_THRESHOLD))),
  );
  return {
    enabled: true,
    reserveTokens,
    keepRecentTokens: Math.min(20_000, Math.floor(safeWindow * 0.25)),
  };
}

export interface NavisCompactionExtensionDeps {
  sessionId: string;
  /** Host filters by session, target, authorization and branch on every request. */
  getEvidenceRefs?: () => readonly string[];
  getContextWindow: () => number;
  emitEvent?: (event: CoworkEvent) => void;
  onSoftPruned?: (info: {
    estimatedTokens: number;
    contextWindow: number;
    prunedCount: number;
  }) => void;
  onBeforeCompact?: (signal: AbortSignal) => Promise<void>;
  softPruneThreshold?: number;
  maxOldToolOutputBytes?: number;
  keepRecentMessages?: number;
}

/**
 * Pi inline extension implementing:
 * - CJK-aware 70% context soft pruning (`context` hook, non-destructive to `pi-session.jsonl`)
 * - Lifecycle observability for `session_before_compact` / `session_compact` / `session_compact_failed`
 */
export function createNavisCompactionExtension(
  deps: NavisCompactionExtensionDeps,
): InlineExtension {
  const threshold = deps.softPruneThreshold ?? SOFT_PRUNE_THRESHOLD;
  const maxBytes = deps.maxOldToolOutputBytes ?? MAX_OLD_TOOL_OUTPUT_BYTES;
  const keepRecent = deps.keepRecentMessages ?? DEFAULT_KEEP_RECENT_MESSAGES;

  return {
    name: NAVIS_COMPACTION_EXTENSION_NAME,
    factory: (pi) => {
      pi.on("context", async (event, ctx) => {
        const refs = (deps.getEvidenceRefs?.() ?? [])
          .filter((id) => /^ev_[a-f0-9-]{36}$/.test(id)).slice(-12);
        // Rebuild from the host-owned registry, never trust references copied
        // by the summarizer or mutate the persisted session tree.
        const messages = refs.length && event.messages.some((m) => m.role === "compactionSummary")
          ? event.messages.map((m) => m.role === "compactionSummary"
              ? { ...m, summary: m.summary + "\nAuthorized evidence: " + refs.join(", ") }
              : m)
          : event.messages;
        const fallback = messages === event.messages ? undefined : { messages };
        const contextWindow = Math.max(
          4096,
          ctx.model?.contextWindow ?? deps.getContextWindow(),
        );
        const systemPrompt = ctx.getSystemPrompt();
        const estimatedTokens = estimatePiMessagesTokens(
          messages,
          systemPrompt,
        );
        if (estimatedTokens / contextWindow < threshold) {
          return fallback;
        }
        const pruned = softPrunePiMessages(messages, maxBytes, keepRecent, refs);
        if (!pruned.changed) {
          return fallback;
        }
        deps.onSoftPruned?.({
          estimatedTokens,
          contextWindow,
          prunedCount: pruned.prunedCount,
        });
        return { messages: pruned.messages };
      });

      pi.on("session_before_compact", async (event) => {
        if (deps.onBeforeCompact) {
          try {
            await deps.onBeforeCompact(
              AbortSignal.any([event.signal, AbortSignal.timeout(15_000)]),
            );
          } catch {
            // Fail-open: never block compaction on memory extraction error
          }
        }
        deps.emitEvent?.({
          type: "compaction.status",
          sessionId: deps.sessionId,
          timestamp: new Date().toISOString(),
          phase: "started",
          reason: event.reason,
          tokensBefore: event.preparation.tokensBefore,
        });
        return undefined;
      });

      pi.on("session_compact", async (event) => {
        deps.emitEvent?.({
          type: "compaction.status",
          sessionId: deps.sessionId,
          timestamp: new Date().toISOString(),
          phase: "completed",
          reason: event.reason,
          tokensBefore: event.compactionEntry.tokensBefore,
          summary: event.compactionEntry.summary,
        });
      });

      pi.on("session_compact_failed", async (event) => {
        deps.emitEvent?.({
          type: "compaction.status",
          sessionId: deps.sessionId,
          timestamp: new Date().toISOString(),
          phase: "failed",
          reason: event.reason,
          error: event.errorMessage ?? (event.aborted ? "Compaction aborted" : "Compaction failed"),
        });
      });
    },
  };
}

import {
  generateText,
  type LanguageModel,
  type ModelMessage,
  pruneMessages,
} from "ai";
import { buildCompactionSummaryMessage } from "./transcriptStore.js";

export const SOFT_PRUNE_THRESHOLD = 0.7;
export const LLM_COMPACT_THRESHOLD = 0.82;
export const MAX_OLD_TOOL_OUTPUT_BYTES = 8 * 1024; // 8 KiB
export const DEFAULT_KEEP_RECENT_MESSAGES = 6;

const COMPACTION_SYSTEM_PROMPT = `You are compacting an ongoing engineering & operations AI conversation to stay within the model's context window.
Produce a concise, structured summary in Markdown covering:
1. User goal & key constraints
2. Decisions made and facts discovered (include exact file paths, commands, cluster/host names, and tool results that matter)
3. Work completed so far
4. Open tasks, pending questions, or errors to address next

Be factual and preserve exact identifiers. Do not invent details.`;

export interface CompactionResult {
  compacted: boolean;
  messages: ModelMessage[];
  retainedMessages: ModelMessage[];
  summary?: string;
  compactedCount: number;
  beforeTokens: number;
  afterTokens: number;
}

export interface StepCompactionDecision {
  action: "none" | "pruned" | "compacted";
  messages?: ModelMessage[];
  compaction?: CompactionResult;
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjkCount += 1;
    }
  }
  const otherCount = text.length - cjkCount;
  return Math.ceil(cjkCount * 1.5 + otherCount * 0.28);
}

export function estimateMessagesTokens(
  messages: readonly ModelMessage[],
  systemPrompt?: string,
): number {
  let total = systemPrompt ? estimateTextTokens(systemPrompt) + 16 : 0;
  for (const msg of messages) {
    total += 8; // role + framing overhead
    if (typeof msg.content === "string") {
      total += estimateTextTokens(msg.content);
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (!part || typeof part !== "object") continue;
        if ("text" in part && typeof part.text === "string") {
          total += estimateTextTokens(part.text);
        } else if (
          "type" in part &&
          (part.type === "image" || part.type === "file")
        ) {
          // Avoid blowing up heuristic token counts by serializing inline base64 payloads
          total += 1024;
        } else {
          try {
            total += estimateTextTokens(JSON.stringify(part));
          } catch {
            total += 32;
          }
        }
      }
    }
  }
  return total;
}

function messageHasPendingToolCalls(msg: ModelMessage): boolean {
  if (msg.role !== "assistant" || !Array.isArray(msg.content)) {
    return false;
  }
  return msg.content.some(
    (part) =>
      part &&
      typeof part === "object" &&
      "type" in part &&
      (part.type === "tool-call" || part.type === "tool-approval-request"),
  );
}

/**
 * Truncates oversized tool outputs (> `maxBytes`) on older `role: "tool"`
 * messages while keeping the most recent `keepLastMessages` intact.
 */
export function truncateLargeOldToolOutputs(
  messages: readonly ModelMessage[],
  maxBytes = MAX_OLD_TOOL_OUTPUT_BYTES,
  keepLastMessages = 4,
): ModelMessage[] {
  const cutoff = Math.max(0, messages.length - keepLastMessages);
  let changed = false;

  const next = messages.map((msg, idx) => {
    if (idx >= cutoff || msg.role !== "tool" || !Array.isArray(msg.content)) {
      return msg;
    }
    let msgChanged = false;
    const newContent = msg.content.map((part) => {
      if (
        !part ||
        typeof part !== "object" ||
        !("type" in part) ||
        part.type !== "tool-result"
      ) {
        return part;
      }
      const output = part.output as
        | { type?: string; value?: unknown }
        | undefined;
      if (!output || typeof output !== "object") {
        return part;
      }
      if (output.type === "text" && typeof output.value === "string") {
        const byteLen = Buffer.byteLength(output.value, "utf8");
        if (byteLen > maxBytes) {
          msgChanged = true;
          const truncatedStr = Buffer.from(output.value, "utf8")
            .subarray(0, maxBytes)
            .toString("utf8");
          return {
            ...part,
            output: {
              type: "text" as const,
              value: `${truncatedStr}\n[... truncated ${byteLen - maxBytes} bytes ...]`,
            },
          };
        }
      } else if (output.type === "json" && output.value !== undefined) {
        const serialized = JSON.stringify(output.value);
        const byteLen = Buffer.byteLength(serialized, "utf8");
        if (byteLen > maxBytes) {
          msgChanged = true;
          const truncatedStr = Buffer.from(serialized, "utf8")
            .subarray(0, maxBytes)
            .toString("utf8");
          return {
            ...part,
            output: {
              type: "text" as const,
              value: `${truncatedStr}\n[... truncated ${byteLen - maxBytes} bytes ...]`,
            },
          };
        }
      }
      return part;
    });

    if (!msgChanged) {
      return msg;
    }
    changed = true;
    return {
      ...msg,
      content: newContent,
    } as ModelMessage;
  });

  return changed ? next : [...messages];
}

/**
 * Tier 1 (>= 70%): Truncates large old tool outputs and runs AI SDK v7
 * `pruneMessages` to strip stale reasoning and aged tool calls without
 * disturbing recent turns.
 */
export function softPruneMessages(
  messages: readonly ModelMessage[],
): ModelMessage[] {
  const truncated = truncateLargeOldToolOutputs(
    messages,
    MAX_OLD_TOOL_OUTPUT_BYTES,
    4,
  );
  return pruneMessages({
    messages: truncated,
    reasoning: "before-last-message",
    toolCalls: "before-last-6-messages",
    emptyMessages: "remove",
  });
}

/**
 * Finds a safe split index that keeps the most recent turns intact and NEVER
 * splits an `assistant` tool-call/approval-request message from its following
 * `tool` result/approval-response message(s).
 */
export function findSafeCompactionSplitIndex(
  messages: readonly ModelMessage[],
  keepRecentCount = DEFAULT_KEEP_RECENT_MESSAGES,
): number {
  if (messages.length <= 2) {
    return 0;
  }
  let split = Math.max(0, messages.length - keepRecentCount);
  while (split > 0) {
    const atSplit = messages[split];
    const beforeSplit = messages[split - 1];

    // Never start retained window on a `tool` message (must stay attached to its assistant tool-call)
    if (atSplit?.role === "tool") {
      split -= 1;
      continue;
    }
    // Never end compacted prefix on an assistant message whose tool-call results are in retained
    if (beforeSplit && messageHasPendingToolCalls(beforeSplit)) {
      split -= 1;
      continue;
    }
    break;
  }
  return split;
}

function serializeMessagesForSummary(messages: readonly ModelMessage[]): string {
  const chunks: string[] = [];
  for (const msg of messages) {
    const roleLabel = msg.role.toUpperCase();
    if (typeof msg.content === "string") {
      chunks.push(`[${roleLabel}]: ${msg.content.slice(0, 4000)}`);
      continue;
    }
    if (Array.isArray(msg.content)) {
      const partTexts: string[] = [];
      for (const part of msg.content) {
        if (!part || typeof part !== "object" || !("type" in part)) continue;
        if (part.type === "text" && "text" in part) {
          partTexts.push(String(part.text).slice(0, 3000));
        } else if (part.type === "image") {
          partTexts.push("[image attachment]");
        } else if (part.type === "file") {
          const fname =
            "filename" in part && typeof part.filename === "string"
              ? part.filename
              : "file";
          partTexts.push(`[file attachment: ${fname}]`);
        } else if (part.type === "tool-call" && "toolName" in part) {
          const inputStr = JSON.stringify(
            "input" in part ? part.input : {},
          ).slice(0, 600);
          partTexts.push(`[tool-call ${String(part.toolName)}]: ${inputStr}`);
        } else if (part.type === "tool-result" && "toolName" in part) {
          const outStr = JSON.stringify(
            "output" in part ? part.output : "",
          ).slice(0, 1200);
          partTexts.push(`[tool-result ${String(part.toolName)}]: ${outStr}`);
        }
      }
      if (partTexts.length > 0) {
        chunks.push(`[${roleLabel}]: ${partTexts.join("\n")}`);
      }
    }
  }
  return chunks.join("\n\n");
}

/**
 * Tier 2 (>= 82% or manual `/compact`): Summarizes earlier turns via
 * `generateText` while keeping the recent complete turns verbatim and never
 * breaking `tool-call` / `tool-result` pairs.
 */
export async function compactConversationWithLlm(params: {
  messages: readonly ModelMessage[];
  model: LanguageModel;
  providerOptions?: Record<string, Record<string, unknown>>;
  signal?: AbortSignal;
  keepRecentMessages?: number;
  allowAggressiveSplit?: boolean;
}): Promise<CompactionResult> {
  const { messages, model, providerOptions, signal } = params;
  const beforeTokens = estimateMessagesTokens(messages);

  let splitIdx = findSafeCompactionSplitIndex(
    messages,
    params.keepRecentMessages ?? DEFAULT_KEEP_RECENT_MESSAGES,
  );
  if (splitIdx <= 0 && params.allowAggressiveSplit && messages.length > 2) {
    splitIdx = findSafeCompactionSplitIndex(messages, 2);
  }
  if (splitIdx <= 0) {
    return {
      compacted: false,
      messages: [...messages],
      retainedMessages: [...messages],
      compactedCount: 0,
      beforeTokens,
      afterTokens: beforeTokens,
    };
  }

  const older = messages.slice(0, splitIdx);
  const retained = messages.slice(splitIdx);
  const transcript = serializeMessagesForSummary(older);

  const generated = await generateText({
    model,
    instructions: COMPACTION_SYSTEM_PROMPT,
    prompt: `Summarize the following earlier conversation turns concisely:\n\n${transcript}`,
    maxOutputTokens: 4096,
    abortSignal: signal,
    ...(providerOptions && Object.keys(providerOptions).length > 0
      ? {
          providerOptions: providerOptions as Parameters<
            typeof generateText
          >[0]["providerOptions"],
        }
      : {}),
  });

  const summary = generated.text.trim() || "(Earlier turns compacted)";
  const compactedMessages: ModelMessage[] = [
    buildCompactionSummaryMessage(summary),
    ...retained,
  ];
  const afterTokens = estimateMessagesTokens(compactedMessages);

  return {
    compacted: true,
    messages: compactedMessages,
    retainedMessages: retained,
    summary,
    compactedCount: older.length,
    beforeTokens,
    afterTokens,
  };
}

/**
 * Evaluates context pressure in `prepareStep` and applies Tier 1 (70% soft
 * prune) or Tier 2 (82% LLM summary compaction).
 */
export async function prepareCompactionForStep(params: {
  messages: readonly ModelMessage[];
  systemPrompt?: string;
  lastStepInputTokens: number;
  maxContextSize: number;
  model: LanguageModel;
  providerOptions?: Record<string, Record<string, unknown>>;
  signal?: AbortSignal;
  onCompacted?: (result: CompactionResult) => void;
}): Promise<StepCompactionDecision> {
  const maxCtx = Math.max(4096, params.maxContextSize);
  const heuristicTokens = estimateMessagesTokens(
    params.messages,
    params.systemPrompt,
  );
  const estimatedTokens =
    params.lastStepInputTokens > 0
      ? Math.max(params.lastStepInputTokens, heuristicTokens)
      : heuristicTokens;
  const ratio = estimatedTokens / maxCtx;

  if (ratio >= LLM_COMPACT_THRESHOLD) {
    const result = await compactConversationWithLlm({
      messages: params.messages,
      model: params.model,
      providerOptions: params.providerOptions,
      signal: params.signal,
    });
    if (result.compacted) {
      params.onCompacted?.(result);
      return {
        action: "compacted",
        messages: result.messages,
        compaction: result,
      };
    }
    const pruned = softPruneMessages(params.messages);
    return { action: "pruned", messages: pruned };
  }

  if (ratio >= SOFT_PRUNE_THRESHOLD) {
    const pruned = softPruneMessages(params.messages);
    return { action: "pruned", messages: pruned };
  }

  return { action: "none" };
}

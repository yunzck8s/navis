import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AssistantMessage,
  ImageContent,
  JsonObject,
  TextContent,
  ThinkingContent,
  ToolCall,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import type {
  CompactionEntry,
  SessionEntry,
  SessionHeader,
  SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import { PI_SESSION_FILENAME } from "./piSessionPersistence.js";

export const LEGACY_AGENT_MESSAGES_FILENAME = "agent-messages.jsonl";
export const LEGACY_AGENT_MESSAGES_MIGRATED_FILENAME =
  "agent-messages.jsonl.migrated";

export interface LegacyTimelineSeedItem {
  role: "user" | "assistant";
  text: string;
}

export interface LegacyMigrationResult {
  migrated: boolean;
  source: "existing_pi" | "agent_messages" | "legacy_seed" | "fresh";
  entryCount: number;
  reconciledApprovals: {
    preservedExisting: number;
    synthesizedDenied: number;
    synthesizedApprovedUnknown: number;
    synthesizedInterruptedPending: number;
  };
  sessionFile: string;
  archivedLegacyFile?: string;
}

/* -------------------------------------------------------------------------- */
/*  Structural shapes for legacy AI SDK v7 `agent-messages.jsonl` (ZERO `ai`) */
/* -------------------------------------------------------------------------- */

interface LegacyRecordMessage {
  v: 1;
  type: "message";
  timestamp: string;
  message: LegacyModelMessage;
}

interface LegacyRecordCompaction {
  v: 1;
  type: "compaction";
  timestamp: string;
  summary: string;
  compactedCount?: number;
}

interface LegacyRecordApprovalCheckpoint {
  v: 1;
  type: "approval_checkpoint";
  timestamp: string;
  pendingApprovalIds?: string[];
}

type LegacyTranscriptRecord =
  | LegacyRecordMessage
  | LegacyRecordCompaction
  | LegacyRecordApprovalCheckpoint;

interface LegacyModelMessage {
  role: "user" | "assistant" | "tool" | "system";
  content: unknown;
}

interface LegacyToolCallPart {
  type: "tool-call";
  toolCallId: string;
  toolName: string;
  input?: unknown;
  args?: unknown;
  providerExecuted?: boolean;
}

interface LegacyApprovalRequestPart {
  type: "tool-approval-request";
  approvalId: string;
  toolCallId: string;
}

interface LegacyApprovalResponsePart {
  type: "tool-approval-response";
  approvalId: string;
  approved: boolean;
  reason?: string;
  providerExecuted?: boolean;
}

interface LegacyToolResultPart {
  type: "tool-result";
  toolCallId: string;
  toolName?: string;
  output?: unknown;
  result?: unknown;
  isError?: boolean;
}

function makeEntryId(): string {
  return randomUUID().slice(0, 8);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function toJsonObject(val: unknown): JsonObject {
  if (isRecord(val)) {
    return val as JsonObject;
  }
  return {};
}

function zeroUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
    },
  };
}

function formatLegacyToolResultOutput(part: LegacyToolResultPart): {
  text: string;
  isError: boolean;
} {
  const raw = part.output !== undefined ? part.output : part.result;
  if (typeof raw === "string") {
    return { text: raw, isError: Boolean(part.isError) };
  }
  if (!isRecord(raw)) {
    return {
      text: raw == null ? "" : String(raw),
      isError: Boolean(part.isError),
    };
  }
  if (raw.type === "text" && typeof raw.value === "string") {
    return { text: raw.value, isError: Boolean(part.isError) };
  }
  if (raw.type === "error-text" && typeof raw.value === "string") {
    return { text: raw.value, isError: true };
  }
  if (raw.type === "json") {
    return {
      text: JSON.stringify(raw.value ?? null),
      isError: Boolean(part.isError),
    };
  }
  if (raw.type === "error-json") {
    return {
      text: JSON.stringify(raw.value ?? null),
      isError: true,
    };
  }
  if (raw.type === "execution-denied") {
    const reason =
      typeof raw.reason === "string" && raw.reason.trim()
        ? `用户已拒绝执行该工具：${raw.reason.trim()}`
        : "用户已拒绝执行该工具。";
    return { text: reason, isError: true };
  }
  if (Array.isArray(raw.content)) {
    const texts = raw.content.map((item) => {
      if (typeof item === "string") return item;
      if (isRecord(item) && typeof item.text === "string") return item.text;
      return JSON.stringify(item);
    });
    return {
      text: texts.join("\n"),
      isError: Boolean(raw.isError ?? part.isError),
    };
  }
  return {
    text: JSON.stringify(raw),
    isError: Boolean(part.isError),
  };
}

function convertLegacyUserMessage(
  msg: LegacyModelMessage,
  tsMs: number,
): UserMessage {
  if (typeof msg.content === "string") {
    return {
      role: "user",
      content: msg.content,
      timestamp: tsMs,
    };
  }
  if (!Array.isArray(msg.content)) {
    return {
      role: "user",
      content: String(msg.content ?? ""),
      timestamp: tsMs,
    };
  }
  const blocks: Array<TextContent | ImageContent> = [];
  for (const part of msg.content) {
    if (!isRecord(part)) continue;
    if (part.type === "text" && typeof part.text === "string") {
      blocks.push({ type: "text", text: part.text });
    } else if (
      part.type === "image" &&
      typeof part.image === "string" &&
      part.image.length > 0
    ) {
      blocks.push({
        type: "image",
        data: part.image,
        mimeType:
          typeof part.mimeType === "string" ? part.mimeType : "image/png",
      });
    } else if (part.type === "file") {
      const mediaType =
        typeof part.mediaType === "string"
          ? part.mediaType
          : typeof part.mimeType === "string"
            ? part.mimeType
            : "";
      const filename =
        typeof part.filename === "string" && part.filename.trim()
          ? part.filename.trim()
          : "attachment";
      if (
        mediaType.startsWith("image/") &&
        typeof part.data === "string" &&
        part.data.length > 0
      ) {
        blocks.push({
          type: "image",
          data: part.data,
          mimeType: mediaType,
        });
      } else {
        // PDF / generic file attachment becomes a text reference pointing to uploads/<filename>
        blocks.push({
          type: "text",
          text: `[Attached file in uploads/${filename} (${mediaType || "application/octet-stream"})]`,
        });
      }
    }
  }
  if (blocks.length === 0) {
    return { role: "user", content: "", timestamp: tsMs };
  }
  if (blocks.length === 1 && blocks[0]!.type === "text") {
    return { role: "user", content: blocks[0]!.text, timestamp: tsMs };
  }
  return { role: "user", content: blocks, timestamp: tsMs };
}

function convertLegacyAssistantMessage(
  msg: LegacyModelMessage,
  tsMs: number,
): {
  assistant: AssistantMessage;
  toolCalls: LegacyToolCallPart[];
  approvalRequests: LegacyApprovalRequestPart[];
} {
  const blocks: Array<TextContent | ThinkingContent | ToolCall> = [];
  const toolCalls: LegacyToolCallPart[] = [];
  const approvalRequests: LegacyApprovalRequestPart[] = [];

  if (typeof msg.content === "string") {
    if (msg.content.length > 0) {
      blocks.push({ type: "text", text: msg.content });
    }
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (!isRecord(part)) continue;
      if (part.type === "text" && typeof part.text === "string") {
        blocks.push({ type: "text", text: part.text });
      } else if (
        (part.type === "reasoning" || part.type === "thinking") &&
        typeof (part.text ?? part.thinking) === "string"
      ) {
        blocks.push({
          type: "thinking",
          thinking: String(part.text ?? part.thinking ?? ""),
        });
      } else if (
        part.type === "tool-call" &&
        typeof part.toolCallId === "string" &&
        typeof part.toolName === "string"
      ) {
        const tc: LegacyToolCallPart = {
          type: "tool-call",
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: part.input !== undefined ? part.input : part.args,
          providerExecuted: Boolean(part.providerExecuted),
        };
        toolCalls.push(tc);
        blocks.push({
          type: "toolCall",
          id: tc.toolCallId,
          name: tc.toolName,
          arguments: toJsonObject(tc.input),
        });
      } else if (
        part.type === "tool-approval-request" &&
        typeof part.approvalId === "string" &&
        typeof part.toolCallId === "string"
      ) {
        approvalRequests.push({
          type: "tool-approval-request",
          approvalId: part.approvalId,
          toolCallId: part.toolCallId,
        });
      }
    }
  }

  const assistant: AssistantMessage = {
    role: "assistant",
    content: blocks,
    api: "openai-completions",
    provider: "migrated-legacy",
    model: "legacy-migrated",
    usage: zeroUsage(),
    stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
    timestamp: tsMs,
  };

  return { assistant, toolCalls, approvalRequests };
}

/**
 * R14: Deterministically converts legacy `agent-messages.jsonl` records into Pi v3
 * `SessionEntry[]`, reconciling all 4 historical approval cases by `approvalId + toolCallId`:
 * 1. Existing `tool-result` -> preserved once verbatim
 * 2. Rejected (`approved: false`) without `tool-result` -> synthesized error keeping reason
 * 3. Approved (`approved: true`) without `tool-result` -> synthesized error marking "执行结果未知，禁止自动重试"
 * 4. Interrupted pending (`tool-approval-request` / `approval_checkpoint`) -> synthesized error marking interrupted & do not retry
 */
export function convertLegacyRecordsToPiEntries(
  records: readonly LegacyTranscriptRecord[],
): {
  entries: SessionEntry[];
  reconciledApprovals: LegacyMigrationResult["reconciledApprovals"];
} {
  const reconciledApprovals = {
    preservedExisting: 0,
    synthesizedDenied: 0,
    synthesizedApprovedUnknown: 0,
    synthesizedInterruptedPending: 0,
  };

  // Start from the most recent compaction anchor if present
  let startIdx = 0;
  let lastCompaction: LegacyRecordCompaction | undefined;
  for (let i = records.length - 1; i >= 0; i--) {
    const rec = records[i]!;
    if (rec.type === "compaction") {
      startIdx = i + 1;
      lastCompaction = rec;
      break;
    }
  }

  const entries: SessionEntry[] = [];
  let parentId: string | null = null;

  const pushEntry = <T extends SessionEntry>(entry: T): T => {
    entries.push(entry);
    parentId = entry.id;
    return entry;
  };

  const pushMessage = (
    message: UserMessage | AssistantMessage | ToolResultMessage,
    timestamp: string,
  ): SessionMessageEntry => {
    return pushEntry<SessionMessageEntry>({
      type: "message",
      id: makeEntryId(),
      parentId,
      timestamp,
      message,
    });
  };

  // Track pending compaction to link its `firstKeptEntryId` once the first kept entry is created
  let pendingCompactionEntry: CompactionEntry | null = null;
  if (lastCompaction && lastCompaction.summary.trim()) {
    const compEntry: CompactionEntry = {
      type: "compaction",
      id: makeEntryId(),
      parentId,
      timestamp: lastCompaction.timestamp || new Date().toISOString(),
      summary: lastCompaction.summary.trim(),
      firstKeptEntryId: "",
      tokensBefore: 0,
      fromHook: true,
    };
    pushEntry(compEntry);
    pendingCompactionEntry = compEntry;
  }

  // Extract ordered message + checkpoint records after compaction
  const slice = records.slice(startIdx);
  let i = 0;
  while (i < slice.length) {
    const rec = slice[i]!;
    if (rec.type !== "message" || !rec.message) {
      i += 1;
      continue;
    }
    const ts = rec.timestamp || new Date().toISOString();
    const tsMs = Date.parse(ts) || Date.now();
    const msg = rec.message;

    if (msg.role === "system") {
      i += 1;
      continue;
    }

    if (msg.role === "user") {
      const entry = pushMessage(convertLegacyUserMessage(msg, tsMs), ts);
      if (pendingCompactionEntry && !pendingCompactionEntry.firstKeptEntryId) {
        pendingCompactionEntry.firstKeptEntryId = entry.id;
      }
      i += 1;
      continue;
    }

    if (msg.role === "assistant") {
      const { assistant, toolCalls, approvalRequests } =
        convertLegacyAssistantMessage(msg, tsMs);
      const entry = pushMessage(assistant, ts);
      if (pendingCompactionEntry && !pendingCompactionEntry.firstKeptEntryId) {
        pendingCompactionEntry.firstKeptEntryId = entry.id;
      }

      // Collect all immediately following `role: "tool"` & `approval_checkpoint` records
      const followingToolResults = new Map<
        string,
        { part: LegacyToolResultPart; ts: string; tsMs: number }
      >();
      const orderedToolResultIds: string[] = [];
      const approvalResponsesByApprovalId = new Map<
        string,
        { part: LegacyApprovalResponsePart; ts: string; tsMs: number }
      >();
      const checkpointPendingIds = new Set<string>();

      let j = i + 1;
      while (j < slice.length) {
        const nextRec = slice[j]!;
        if (nextRec.type === "approval_checkpoint") {
          for (const pid of nextRec.pendingApprovalIds ?? []) {
            checkpointPendingIds.add(pid);
          }
          j += 1;
          continue;
        }
        if (nextRec.type === "message" && nextRec.message?.role === "tool") {
          const toolTs = nextRec.timestamp || ts;
          const toolTsMs = Date.parse(toolTs) || tsMs;
          const parts = Array.isArray(nextRec.message.content)
            ? nextRec.message.content
            : [];
          for (const rawPart of parts) {
            if (!isRecord(rawPart)) continue;
            if (
              rawPart.type === "tool-result" &&
              typeof rawPart.toolCallId === "string"
            ) {
              if (!followingToolResults.has(rawPart.toolCallId)) {
                followingToolResults.set(rawPart.toolCallId, {
                  part: rawPart as unknown as LegacyToolResultPart,
                  ts: toolTs,
                  tsMs: toolTsMs,
                });
                orderedToolResultIds.push(rawPart.toolCallId);
              }
            } else if (
              rawPart.type === "tool-approval-response" &&
              typeof rawPart.approvalId === "string" &&
              !rawPart.providerExecuted
            ) {
              approvalResponsesByApprovalId.set(rawPart.approvalId, {
                part: rawPart as unknown as LegacyApprovalResponsePart,
                ts: toolTs,
                tsMs: toolTsMs,
              });
            }
          }
          j += 1;
          continue;
        }
        break;
      }

      const emittedToolCallIds = new Set<string>();
      const toolCallById = new Map(toolCalls.map((tc) => [tc.toolCallId, tc]));
      const approvalReqByToolCallId = new Map(
        approvalRequests.map((r) => [r.toolCallId, r]),
      );

      // Case 1: Emit all existing real `tool-result` entries ONCE
      for (const tcId of orderedToolResultIds) {
        const found = followingToolResults.get(tcId)!;
        const tc = toolCallById.get(tcId);
        const formatted = formatLegacyToolResultOutput(found.part);
        const toolResultMsg: ToolResultMessage = {
          role: "toolResult",
          toolCallId: tcId,
          toolName: found.part.toolName ?? tc?.toolName ?? "unknown",
          content: [{ type: "text", text: formatted.text }],
          isError: formatted.isError,
          timestamp: found.tsMs,
        };
        pushMessage(toolResultMsg, found.ts);
        emittedToolCallIds.add(tcId);
        if (approvalReqByToolCallId.has(tcId)) {
          reconciledApprovals.preservedExisting += 1;
        }
      }

      // Cases 2, 3, 4: Reconcile approval requests lacking a recorded `tool-result`
      for (const req of approvalRequests) {
        if (emittedToolCallIds.has(req.toolCallId)) {
          continue;
        }
        const tc = toolCallById.get(req.toolCallId);
        if (tc?.providerExecuted) {
          continue;
        }
        const resp = approvalResponsesByApprovalId.get(req.approvalId);
        const toolName = tc?.toolName ?? "unknown";

        if (resp && !resp.part.approved) {
          // Case 2: Rejected without tool-result -> preserve rejection reason
          const reasonText = resp.part.reason?.trim()
            ? `用户已拒绝执行 ${toolName}：${resp.part.reason.trim()}`
            : `用户已拒绝执行 ${toolName}。`;
          const deniedMsg: ToolResultMessage = {
            role: "toolResult",
            toolCallId: req.toolCallId,
            toolName,
            content: [{ type: "text", text: reasonText }],
            details: {
              migratedApprovalState: "denied",
              approvalId: req.approvalId,
              ...(resp.part.reason ? { reason: resp.part.reason } : {}),
            },
            isError: true,
            timestamp: resp.tsMs,
          };
          pushMessage(deniedMsg, resp.ts);
          emittedToolCallIds.add(req.toolCallId);
          reconciledApprovals.synthesizedDenied += 1;
        } else if (resp && resp.part.approved) {
          // Case 3: Approved without tool-result -> explicitly mark result unknown & DO NOT auto-retry!
          const unknownMsg: ToolResultMessage = {
            role: "toolResult",
            toolCallId: req.toolCallId,
            toolName,
            content: [
              {
                type: "text",
                text: "Historical approval succeeded without a recorded tool result. 执行结果未知，禁止自动重试。",
              },
            ],
            details: {
              migratedApprovalState: "approved_result_unknown",
              approvalId: req.approvalId,
            },
            isError: true,
            timestamp: resp.tsMs,
          };
          pushMessage(unknownMsg, resp.ts);
          emittedToolCallIds.add(req.toolCallId);
          reconciledApprovals.synthesizedApprovedUnknown += 1;
        } else {
          // Case 4: Pending (interrupted before approval completed) -> preserve pending/interrupted state, no auto-retry
          const pendingMsg: ToolResultMessage = {
            role: "toolResult",
            toolCallId: req.toolCallId,
            toolName,
            content: [
              {
                type: "text",
                text: "审批因会话中断未完成，工具未执行，禁止自动重试。",
              },
            ],
            details: {
              migratedApprovalState: "interrupted_pending",
              approvalId: req.approvalId,
              inCheckpoint: checkpointPendingIds.has(req.approvalId),
            },
            isError: true,
            timestamp: tsMs,
          };
          pushMessage(pendingMsg, ts);
          emittedToolCallIds.add(req.toolCallId);
          reconciledApprovals.synthesizedInterruptedPending += 1;
        }
      }

      i = j;
      continue;
    }

    // Standalone orphan `role: "tool"` message
    if (msg.role === "tool" && Array.isArray(msg.content)) {
      for (const rawPart of msg.content) {
        if (
          isRecord(rawPart) &&
          rawPart.type === "tool-result" &&
          typeof rawPart.toolCallId === "string"
        ) {
          const part = rawPart as unknown as LegacyToolResultPart;
          const formatted = formatLegacyToolResultOutput(part);
          pushMessage(
            {
              role: "toolResult",
              toolCallId: part.toolCallId,
              toolName: part.toolName ?? "unknown",
              content: [{ type: "text", text: formatted.text }],
              isError: formatted.isError,
              timestamp: tsMs,
            },
            ts,
          );
        }
      }
    }

    i += 1;
  }

  return { entries, reconciledApprovals };
}

function atomicWritePiSessionFile(
  sessionFile: string,
  header: SessionHeader,
  entries: readonly SessionEntry[],
): void {
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  const lines = [
    JSON.stringify(header),
    ...entries.map((entry) => JSON.stringify(entry)),
  ];
  const tmpFile = `${sessionFile}.migrate.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, `${lines.join("\n")}\n`, "utf8");
  fs.renameSync(tmpFile, sessionFile);
}

/**
 * R14: One-time lossless migration from legacy `<workspaceDir>/agent-messages.jsonl`
 * or `legacyTimelineSeed` into `<workspaceDir>/pi-session.jsonl`.
 *
 * Strictly idempotent across restarts: once `pi-session.jsonl` exists, returns immediately
 * with `{ migrated: false, source: "existing_pi" }` and never duplicates entries.
 */
export function migrateLegacySessionIfNeeded(opts: {
  sessionId: string;
  workspaceDir: string;
  rootDir: string;
  legacyTimelineSeed?: readonly LegacyTimelineSeedItem[];
}): LegacyMigrationResult {
  const sessionFile = path.join(opts.workspaceDir, PI_SESSION_FILENAME);
  const legacyFile = path.join(
    opts.workspaceDir,
    LEGACY_AGENT_MESSAGES_FILENAME,
  );
  const archivedFile = path.join(
    opts.workspaceDir,
    LEGACY_AGENT_MESSAGES_MIGRATED_FILENAME,
  );
  const emptyCounts = {
    preservedExisting: 0,
    synthesizedDenied: 0,
    synthesizedApprovedUnknown: 0,
    synthesizedInterruptedPending: 0,
  };

  if (fs.existsSync(sessionFile)) {
    return {
      migrated: false,
      source: "existing_pi",
      entryCount: 0,
      reconciledApprovals: emptyCounts,
      sessionFile,
    };
  }

  const header: SessionHeader = {
    type: "session",
    version: 3,
    id: opts.sessionId,
    timestamp: new Date().toISOString(),
    cwd: opts.rootDir,
  };

  // Path A: Existing non-empty `agent-messages.jsonl`
  if (fs.existsSync(legacyFile)) {
    let raw = "";
    try {
      raw = fs.readFileSync(legacyFile, "utf8");
    } catch {
      raw = "";
    }
    const records: LegacyTranscriptRecord[] = [];
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as LegacyTranscriptRecord;
        if (parsed && parsed.v === 1 && typeof parsed.type === "string") {
          records.push(parsed);
        }
      } catch {
        // Ignore truncated trailing crash line
      }
    }

    if (records.length > 0) {
      const { entries, reconciledApprovals } =
        convertLegacyRecordsToPiEntries(records);
      atomicWritePiSessionFile(sessionFile, header, entries);
      try {
        if (!fs.existsSync(archivedFile)) {
          fs.renameSync(legacyFile, archivedFile);
        }
      } catch {
        // Non-fatal if archive rename fails; pi-session.jsonl already guarantees idempotency.
      }
      return {
        migrated: true,
        source: "agent_messages",
        entryCount: entries.length,
        reconciledApprovals,
        sessionFile,
        archivedLegacyFile: archivedFile,
      };
    }
  }

  // Path B: Legacy `session.json` timeline seed (pre-agent-messages sessions)
  if (opts.legacyTimelineSeed && opts.legacyTimelineSeed.length > 0) {
    const entries: SessionEntry[] = [];
    let parentId: string | null = null;
    const now = new Date().toISOString();
    const nowMs = Date.now();

    // Merge consecutive same-role items cleanly
    const merged: Array<{ role: "user" | "assistant"; text: string }> = [];
    for (const item of opts.legacyTimelineSeed) {
      const text = item.text.trim();
      if (!text) continue;
      const prev = merged[merged.length - 1];
      if (prev && prev.role === item.role) {
        prev.text = `${prev.text}\n\n${text}`;
      } else {
        merged.push({ role: item.role, text });
      }
    }

    for (const item of merged) {
      const id = makeEntryId();
      const message: UserMessage | AssistantMessage =
        item.role === "user"
          ? { role: "user", content: item.text, timestamp: nowMs }
          : {
              role: "assistant",
              content: [{ type: "text", text: item.text }],
              api: "openai-completions",
              provider: "migrated-legacy",
              model: "legacy-seed",
              usage: zeroUsage(),
              stopReason: "stop",
              timestamp: nowMs,
            };
      entries.push({
        type: "message",
        id,
        parentId,
        timestamp: now,
        message,
      });
      parentId = id;
    }

    if (entries.length > 0) {
      atomicWritePiSessionFile(sessionFile, header, entries);
      return {
        migrated: true,
        source: "legacy_seed",
        entryCount: entries.length,
        reconciledApprovals: emptyCounts,
        sessionFile,
      };
    }
  }

  // Path C: Brand new session
  return {
    migrated: false,
    source: "fresh",
    entryCount: 0,
    reconciledApprovals: emptyCounts,
    sessionFile,
  };
}

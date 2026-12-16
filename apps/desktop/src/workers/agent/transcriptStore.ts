import fs from "node:fs";
import path from "node:path";
import type { ModelMessage } from "ai";
import type { TranscriptRecord } from "./types.js";

export const AGENT_MESSAGES_FILENAME = "agent-messages.jsonl";

export interface LegacyTimelineSeedItem {
  role: "user" | "assistant";
  text: string;
}

export interface LoadedTranscriptState {
  messages: ModelMessage[];
  pendingApprovalIds: string[];
  fromLegacySeed: boolean;
}

export function buildCompactionSummaryMessage(summary: string): ModelMessage {
  return {
    role: "user",
    content: `[Conversation summary — compacted earlier turns]\n\n${summary.trim()}`,
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function hasToolApprovalResponse(msg: ModelMessage): boolean {
  if (msg.role !== "tool" || !Array.isArray(msg.content)) {
    return false;
  }
  return msg.content.some(
    (part) =>
      part &&
      typeof part === "object" &&
      "type" in part &&
      part.type === "tool-approval-response",
  );
}

/**
 * Converts legacy `session.timeline` text seeds into normalized alternating
 * `ModelMessage[]` so pre-migration sessions resume seamlessly when
 * `agent-messages.jsonl` does not yet exist.
 */
export function buildMessagesFromLegacySeed(
  seed: readonly LegacyTimelineSeedItem[],
): ModelMessage[] {
  const out: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const item of seed) {
    const text = item.text.trim();
    if (!text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === item.role) {
      prev.content = `${prev.content}\n\n${text}`;
    } else {
      out.push({ role: item.role, content: text });
    }
  }
  return out;
}

/**
 * Append-only JSONL persistence store for AI SDK v7 `ModelMessage[]`,
 * compaction anchors, and HITL approval checkpoints under
 * `<workspaceDir>/agent-messages.jsonl`.
 *
 * Leaves `<workspaceDir>/transcript.jsonl` untouched so
 * `transcriptSearchWorker` remains 100% compatible.
 */
export class AgentTranscriptStore {
  readonly filePath: string;
  private readonly workspaceDir: string;

  constructor(workspaceDir: string) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.filePath = path.join(this.workspaceDir, AGENT_MESSAGES_FILENAME);
  }

  private appendRawRecord(record: TranscriptRecord): void {
    fs.mkdirSync(this.workspaceDir, { recursive: true });
    fs.appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, "utf8");
  }

  appendMessages(messages: readonly ModelMessage[]): void {
    if (messages.length === 0) {
      return;
    }
    fs.mkdirSync(this.workspaceDir, { recursive: true });
    const ts = nowIso();
    const lines = messages
      .map((message) => {
        const rec: TranscriptRecord = {
          v: 1,
          type: "message",
          timestamp: ts,
          message,
        };
        return JSON.stringify(rec);
      })
      .join("\n");
    fs.appendFileSync(this.filePath, `${lines}\n`, "utf8");
  }

  appendCompaction(
    summary: string,
    compactedCount: number,
    retainedMessages: readonly ModelMessage[],
  ): void {
    const ts = nowIso();
    this.appendRawRecord({
      v: 1,
      type: "compaction",
      timestamp: ts,
      summary,
      compactedCount,
    });
    if (retainedMessages.length > 0) {
      this.appendMessages(retainedMessages);
    }
  }

  appendApprovalCheckpoint(pendingApprovalIds: readonly string[]): void {
    this.appendRawRecord({
      v: 1,
      type: "approval_checkpoint",
      timestamp: nowIso(),
      pendingApprovalIds: [...pendingApprovalIds],
    });
  }

  /**
   * Atomically rewrites `agent-messages.jsonl` with the provided message history
   * (used when the user explicitly regenerates a turn or edits a previous message).
   */
  rewriteMessages(messages: readonly ModelMessage[]): void {
    fs.mkdirSync(this.workspaceDir, { recursive: true });
    const ts = nowIso();
    const lines = messages
      .filter((msg) => msg.role !== "system")
      .map((message) =>
        JSON.stringify({
          v: 1,
          type: "message",
          timestamp: ts,
          message,
        } satisfies TranscriptRecord),
      )
      .join("\n");
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, lines ? `${lines}\n` : "", "utf8");
    fs.renameSync(tmpPath, this.filePath);
  }

  loadHistory(
    legacyTimelineSeed?: readonly LegacyTimelineSeedItem[],
  ): LoadedTranscriptState {
    if (!fs.existsSync(this.filePath)) {
      if (legacyTimelineSeed && legacyTimelineSeed.length > 0) {
        return {
          messages: buildMessagesFromLegacySeed(legacyTimelineSeed),
          pendingApprovalIds: [],
          fromLegacySeed: true,
        };
      }
      return { messages: [], pendingApprovalIds: [], fromLegacySeed: false };
    }

    let rawContent = "";
    try {
      rawContent = fs.readFileSync(this.filePath, "utf8");
    } catch {
      rawContent = "";
    }

    const records: TranscriptRecord[] = [];
    for (const rawLine of rawContent.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as TranscriptRecord;
        if (parsed && parsed.v === 1 && typeof parsed.type === "string") {
          records.push(parsed);
        }
      } catch {
        // Ignore partial/corrupted trailing line after crash
      }
    }

    // Start replay from the most recent compaction anchor if present
    let startIdx = 0;
    let compactionSummary: string | undefined;
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i].type === "compaction") {
        startIdx = i + 1;
        compactionSummary = records[i].summary;
        break;
      }
    }

    const messages: ModelMessage[] = [];
    if (compactionSummary?.trim()) {
      messages.push(buildCompactionSummaryMessage(compactionSummary));
    }

    let pendingApprovalIds: string[] = [];
    for (let i = startIdx; i < records.length; i++) {
      const rec = records[i];
      if (rec.type === "message" && rec.message) {
        // AI SDK v7 disallows `role: "system"` inside `messages` unless `allowSystemInMessages` is set.
        if (rec.message.role !== "system") {
          messages.push(rec.message);
        }
        if (hasToolApprovalResponse(rec.message)) {
          pendingApprovalIds = [];
        }
      } else if (rec.type === "approval_checkpoint") {
        pendingApprovalIds = Array.isArray(rec.pendingApprovalIds)
          ? [...rec.pendingApprovalIds]
          : [];
      }
    }

    if (
      messages.length === 0 &&
      legacyTimelineSeed &&
      legacyTimelineSeed.length > 0
    ) {
      return {
        messages: buildMessagesFromLegacySeed(legacyTimelineSeed),
        pendingApprovalIds: [],
        fromLegacySeed: true,
      };
    }

    return {
      messages,
      pendingApprovalIds,
      fromLegacySeed: false,
    };
  }
}

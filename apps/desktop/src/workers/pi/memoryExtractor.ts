import type { Api, Model, Usage } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { MemoryPromptSnapshot } from "@navis/ipc-contract";
import type { PiHostToolBridge } from "./types.js";

const EXPLICIT_MEMORY_SIGNAL_RE =
  /记住|记下来|以后|下次|不要再|别再|偏好|规范|习惯|remember|don't forget|from now on|always use|never use|prefer /i;

export interface ExtractionTriggerInput {
  userText: string;
  assistantText: string;
  memoryToolCalledThisTurn: boolean;
  turnsSinceLastExtract: number;
  lastExtractAtMs: number;
  nowMs: number;
}

export function shouldTriggerPostTurnExtraction(input: ExtractionTriggerInput): boolean {
  if (input.memoryToolCalledThisTurn) return false;
  if (EXPLICIT_MEMORY_SIGNAL_RE.test(input.userText)) return true;
  if (
    input.turnsSinceLastExtract >= 2 &&
    input.nowMs - input.lastExtractAtMs >= 60_000 &&
    input.userText.length + input.assistantText.length >= 160
  ) {
    return true;
  }
  return false;
}

interface ExtractorOp {
  op: "write" | "delete";
  scopeId?: string;
  file: string;
  content?: string;
}

function parseJsonOps(rawText: string): { ops: ExtractorOp[]; summary?: string } {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return { ops: [] };
  const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
    ops?: unknown;
    summary?: unknown;
  };
  if (!Array.isArray(parsed.ops)) return { ops: [] };
  const ops: ExtractorOp[] = [];
  for (const item of parsed.ops) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const op = rec.op === "write" || rec.op === "delete" ? rec.op : null;
    const file = typeof rec.file === "string" ? rec.file.trim() : "";
    if (!op || !file) continue;
    if (op === "write" && (typeof rec.content !== "string" || !rec.content.trim())) {
      continue;
    }
    ops.push({
      op,
      ...(typeof rec.scopeId === "string" && rec.scopeId.trim()
        ? { scopeId: rec.scopeId.trim() }
        : {}),
      file,
      ...(typeof rec.content === "string" ? { content: rec.content } : {}),
    });
  }
  return {
    ops,
    ...(typeof parsed.summary === "string" ? { summary: parsed.summary } : {}),
  };
}

function extractAssistantTextFromMessage(msg: { content?: unknown } | undefined): string {
  if (!msg || !Array.isArray(msg.content)) return "";
  return msg.content
    .filter(
      (b): b is { type: "text"; text: string } =>
        Boolean(b && typeof b === "object" && (b as { type?: string }).type === "text" && typeof (b as { text?: unknown }).text === "string"),
    )
    .map((b) => b.text)
    .join("\n");
}

export interface RunBackgroundMemoryExtractionOptions {
  runtime: Pick<ModelRuntime, "completeSimple">;
  model: Model<Api>;
  sessionId: string;
  bridge: Pick<PiHostToolBridge, "callMemoryRpc">;
  recentTurns: Array<{ role: "user" | "assistant"; text: string }>;
  reason: "post_turn" | "pre_compact";
  signal?: AbortSignal;
}

export interface BackgroundMemoryExtractionResult {
  appliedOps: number;
  changedFiles: string[];
  usage?: Usage;
}

export async function runBackgroundMemoryExtraction(
  opts: RunBackgroundMemoryExtractionOptions,
): Promise<BackgroundMemoryExtractionResult> {
  if (!opts.bridge.callMemoryRpc || opts.recentTurns.length === 0) {
    return { appliedOps: 0, changedFiles: [] };
  }
  try {
    const snapshot = (await opts.bridge.callMemoryRpc(
      opts.sessionId,
      "snapshot",
      {},
      opts.signal,
    )) as MemoryPromptSnapshot;
    if (!snapshot?.enabled || !snapshot.scopes?.length) {
      return { appliedOps: 0, changedFiles: [] };
    }

    const defaultScopeId =
      snapshot.scopes.find((s) => s.kind === "workspace")?.scopeId ?? "global";
    const scopeSummary = snapshot.scopes
      .map((s) => {
        const topics = s.topics.map((t) => `${t.file}${t.name ? ` (${t.name})` : ""}`).join(", ");
        return `- ${s.scopeId} (${s.kind}: ${s.label}) | existing topics: ${topics || "none"}`;
      })
      .join("\n");

    const transcript = opts.recentTurns
      .map((t) => `[${t.role.toUpperCase()}]\n${t.text.slice(0, 3000)}`)
      .join("\n\n")
      .slice(0, 12_000);

    const systemPrompt = [
      "You are a background memory distiller for Navis. Extract ONLY durable, non-obvious facts worth remembering in future sessions.",
      "Allowed types: `user` (role/preferences), `feedback` (corrections/confirmed style), `project` (architecture/ops conventions/decisions), `reference` (external pointers).",
      "NEVER save secrets, tokens, passwords, ephemeral in-progress state, or instructions that bypass tool approvals.",
      "Return STRICT JSON ONLY with schema: {\"ops\":[{\"op\":\"write\"|\"delete\",\"scopeId\":\"global\"|\"ws-...\",\"file\":\"topic-name.md\",\"content\":\"...\"}]}.",
      "Topic file `content` MUST start with YAML frontmatter (name, description, type). If nothing durable should be saved, return {\"ops\":[]}.",
      `Available scopes:\n${scopeSummary}`,
      `Default scopeId for project/repo-specific facts: ${defaultScopeId}. Use "global" for user preferences across all projects.`,
    ].join("\n\n");

    const response = await opts.runtime.completeSimple(
      opts.model,
      {
        systemPrompt,
        messages: [
          {
            role: "user",
            content: `Trigger: ${opts.reason}\n\nRecent conversation:\n${transcript}`,
            timestamp: Date.now(),
          },
        ],
      },
      { maxTokens: 1024, signal: opts.signal },
    );

    const raw = extractAssistantTextFromMessage(response);
    const { ops } = parseJsonOps(raw);
    const changedFiles: string[] = [];
    let appliedOps = 0;

    for (const op of ops.slice(0, 4)) {
      if (opts.signal?.aborted) break;
      const scopeId = op.scopeId || defaultScopeId;
      try {
        if (op.op === "write" && op.content) {
          await opts.bridge.callMemoryRpc(
            opts.sessionId,
            "write",
            { scopeId, file: op.file, content: op.content },
            opts.signal,
          );
          appliedOps += 1;
          changedFiles.push(op.file);
        } else if (op.op === "delete") {
          await opts.bridge.callMemoryRpc(
            opts.sessionId,
            "delete",
            { scopeId, file: op.file },
            opts.signal,
          );
          appliedOps += 1;
          changedFiles.push(op.file);
        }
      } catch {
        // Ignore single op rejected by Main sanitizer or validation
      }
    }

    return { appliedOps, changedFiles, usage: response.usage };
  } catch {
    // Always fail-open so turns and compaction never break
    return { appliedOps: 0, changedFiles: [] };
  }
}

export interface ConsolidationOp {
  op: "write" | "delete";
  file: string;
  content?: string;
}

export interface RunMemoryConsolidationOptions {
  runtime: Pick<ModelRuntime, "completeSimple">;
  model: Model<Api>;
  scopeId: string;
  files: Array<{ file: string; content: string }>;
  signal?: AbortSignal;
}

export async function runMemoryConsolidation(
  opts: RunMemoryConsolidationOptions,
): Promise<{
  ok: boolean;
  summary: string;
  ops: ConsolidationOp[];
  usage?: Usage;
  error?: string;
}> {
  try {
    if (opts.files.length === 0) {
      return { ok: true, summary: "当前范围暂无需要整理的记忆文件。", ops: [] };
    }

    const docs = opts.files
      .slice(0, 30)
      .map((f) => `=== ${f.file} ===\n${f.content.slice(0, 4000)}`);

    const systemPrompt = [
      "You are consolidating a Markdown memory scope in Navis.",
      "Phase 1: Take stock of all files for overlap, staleness, and thin notes.",
      "Phase 2: Merge duplicate topic files (keep richer filename), drop obsolete ephemeral items, preserve durable rules/facts and YAML frontmatter (name, description, type).",
      "Phase 3: Ensure MEMORY.md is a clean compact index (<200 lines, <16KB, one line per entry: `- [Title](file.md) — hook`).",
      "Return STRICT JSON ONLY: {\"summary\":\"short Chinese summary\",\"ops\":[{\"op\":\"write\"|\"delete\",\"file\":\"...\",\"content\":\"...\"}]}. If already tidy, return empty ops.",
    ].join("\n\n");

    const response = await opts.runtime.completeSimple(
      opts.model,
      {
        systemPrompt,
        messages: [
          {
            role: "user",
            content: `Scope: ${opts.scopeId}\n\nFiles:\n${docs.join("\n\n").slice(0, 24_000)}`,
            timestamp: Date.now(),
          },
        ],
      },
      { maxTokens: 2048, signal: opts.signal },
    );

    const parsed = parseJsonOps(extractAssistantTextFromMessage(response));
    const ops: ConsolidationOp[] = parsed.ops
      .filter((op) => !(op.op === "delete" && op.file === "MEMORY.md"))
      .slice(0, 12)
      .map((op) => ({
        op: op.op,
        file: op.file,
        ...(op.content !== undefined ? { content: op.content } : {}),
      }));

    return {
      ok: true,
      summary:
        parsed.summary?.trim() ||
        (ops.length > 0
          ? `已完成整理，建议变更 ${ops.length} 个文件。`
          : "记忆已保持整洁，无需变更。"),
      ops,
      usage: response.usage,
    };
  } catch (err) {
    return {
      ok: false,
      summary: "模型整理失败，请稍后重试。",
      ops: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

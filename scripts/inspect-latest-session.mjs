#!/usr/bin/env node
/**
 * Compact diagnostic inspector for Navis Cowork local `cw-*` sessions.
 * Supports `session.json`, AI SDK v6 `agent-messages.jsonl`, and legacy `transcript.jsonl`.
 *
 * Usage:
 *   node scripts/inspect-latest-session.mjs [--dir <sessionsDir>] [--session <id>] [--limit <n>] [--json]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function parseArgs(argv) {
  const opts = { dir: "", session: "", limit: 20, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dir" && argv[i + 1]) {
      opts.dir = argv[++i];
    } else if (arg === "--session" && argv[i + 1]) {
      opts.session = argv[++i];
    } else if (arg === "--limit" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed > 0) opts.limit = parsed;
    } else if (arg === "--json") {
      opts.json = true;
    }
  }
  return opts;
}

function getUserDataDir() {
  if (process.platform === "win32") {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
      "@navis",
      "desktop-dev",
    );
  }
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "@navis",
      "desktop-dev",
    );
  }
  return path.join(
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
    "@navis",
    "desktop-dev",
  );
}

function getDefaultSessionsDir() {
  const userDataDir = getUserDataDir();
  const pointerPath = path.join(userDataDir, "storage-config.json");
  if (fs.existsSync(pointerPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pointerPath, "utf8"));
      if (parsed?.customRootDir) {
        return path.join(parsed.customRootDir, "data", "sessions");
      }
    } catch {
      // fallback to default
    }
  }
  return path.join(userDataDir, "navis-data", "sessions");
}

function truncate(val, max = 140) {
  const s = String(val ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, records: [], badLines: 0 };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  const records = [];
  let badLines = 0;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      badLines++;
    }
  }
  return { exists: true, records, badLines };
}

function summarizeTimelineItem(item) {
  const kind = item?.kind ?? "unknown";
  const ts = item?.timestamp ?? "";
  switch (kind) {
    case "user":
    case "assistant":
    case "text":
      return `${kind} | ${truncate(item.text ?? item.content)}`;
    case "session_init": {
      const engine = item.engine ?? "ai-sdk";
      const provider = item.provider ? ` provider=${item.provider}` : "";
      const mcp = item.mcpStatus ? ` mcp=${item.mcpStatus}` : "";
      return `session_init | engine=${engine}${provider} model=${item.model ?? "?"}${mcp}`;
    }
    case "turn_done": {
      const tok =
        item.inputTokens || item.outputTokens
          ? `, tokens=${item.inputTokens ?? 0}/${item.outputTokens ?? 0}`
          : "";
      return `turn_done (${item.durationMs ?? 0}ms${tok}, err=${Boolean(item.isError)})`;
    }
    case "thinking":
      return `thinking (${item.streaming ? "streaming" : "done"}) | ${truncate(item.text ?? item.summary)}`;
    case "tool":
      return `tool ${item.toolName ?? "unknown"} [${item.status ?? "?"}] | ${truncate(item.output ?? item.summary ?? item.error ?? JSON.stringify(item.input ?? {}))}`;
    case "subagent": {
      const meta = [item.role, item.model, item.effort].filter(Boolean).join("/");
      const metaPart = meta ? ` (${meta})` : "";
      return `subagent ${item.title ?? item.taskId ?? ""}${metaPart} [${item.status ?? "?"}] | ${truncate(item.summary ?? (item.progress || []).slice(-1)[0])}`;
    }
    case "approval":
      return `approval ${item.toolName ?? ""} [${item.status ?? "?"}] | ${truncate(item.summary ?? item.title)}`;
    case "error":
      return `ERROR${item.code ? ` [${item.code}]` : ""} | ${truncate(item.message ?? item.text ?? item.error)}`;
    default:
      return `${kind} (${ts}) | ${truncate(JSON.stringify(item))}`;
  }
}

function summarizeModelMessageContent(content) {
  if (typeof content === "string") {
    return truncate(content);
  }
  if (!Array.isArray(content)) {
    return truncate(JSON.stringify(content ?? ""));
  }
  const parts = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    switch (part.type) {
      case "text":
        parts.push(`text:"${truncate(part.text, 60)}"`);
        break;
      case "reasoning":
        parts.push(`reasoning:"${truncate(part.text, 50)}"`);
        break;
      case "tool-call":
        parts.push(`tool-call:${part.toolName ?? "?"}(${truncate(JSON.stringify(part.input ?? part.args ?? {}), 50)})`);
        break;
      case "tool-result":
        parts.push(`tool-result:${part.toolName ?? "?"}=${truncate(typeof part.output === "string" ? part.output : JSON.stringify(part.output ?? part.result ?? ""), 50)}`);
        break;
      case "tool-approval-request":
        parts.push(`approval-req:${part.approvalId ?? "?"}`);
        break;
      case "tool-approval-response":
        parts.push(`approval-res:${part.approvalId ?? "?"}=${part.approved ? "allow" : "deny"}`);
        break;
      default:
        parts.push(String(part.type ?? "part"));
        break;
    }
  }
  return truncate(parts.join(" ; "), 140);
}

function summarizeAgentRecord(rec) {
  const type = rec?.type ?? "unknown";
  if (type === "message" && rec.message) {
    const role = rec.message.role ?? "?";
    return `msg:${role} | ${summarizeModelMessageContent(rec.message.content)}`;
  }
  if (type === "compaction") {
    return `compaction (compacted=${rec.compactedCount ?? "?"}) | ${truncate(rec.summary ?? "")}`;
  }
  if (type === "approval_checkpoint") {
    const ids = Array.isArray(rec.pendingApprovalIds) ? rec.pendingApprovalIds : [];
    return `approval_checkpoint | pending=[${ids.join(", ")}]`;
  }
  return `${type} | ${truncate(JSON.stringify(rec))}`;
}

function inspectAgentMessages(sessionDir, limit) {
  const filePath = path.join(sessionDir, "agent-messages.jsonl");
  const parsed = readJsonl(filePath);
  if (!parsed.exists) {
    return {
      exists: false,
      file: filePath,
      totalRecords: 0,
      badLines: 0,
      typeCounts: {},
      pendingApprovalIds: [],
      tail: [],
    };
  }

  const typeCounts = {};
  let pendingApprovalIds = [];
  for (const rec of parsed.records) {
    const t = rec?.type ?? "unknown";
    typeCounts[t] = (typeCounts[t] || 0) + 1;
    if (t === "approval_checkpoint") {
      pendingApprovalIds = Array.isArray(rec.pendingApprovalIds)
        ? [...rec.pendingApprovalIds]
        : [];
    } else if (
      t === "message" &&
      rec.message?.role === "tool" &&
      Array.isArray(rec.message.content) &&
      rec.message.content.some((p) => p?.type === "tool-approval-response")
    ) {
      pendingApprovalIds = [];
    }
  }

  const startIndex = Math.max(0, parsed.records.length - limit);
  const tail = parsed.records.slice(-limit).map((rec, idx) => ({
    index: startIndex + idx,
    type: rec?.type ?? "unknown",
    summary: summarizeAgentRecord(rec),
  }));

  return {
    exists: true,
    file: filePath,
    totalRecords: parsed.records.length,
    badLines: parsed.badLines,
    typeCounts,
    pendingApprovalIds,
    tail,
  };
}

const opts = parseArgs(process.argv.slice(2));
const sessionsDir = path.resolve(opts.dir || getDefaultSessionsDir());

if (!fs.existsSync(sessionsDir)) {
  console.log(`[inspect:session] Sessions directory not found: ${sessionsDir}`);
  process.exit(0);
}

const candidates = fs
  .readdirSync(sessionsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name.startsWith("cw-"))
  .map((d) => {
    const dirPath = path.join(sessionsDir, d.name);
    const sessionFile = path.join(dirPath, "session.json");
    const agentMessagesFile = path.join(dirPath, "agent-messages.jsonl");
    const transcriptFile = path.join(dirPath, "transcript.jsonl");
    const statFiles = [sessionFile, agentMessagesFile, transcriptFile].filter((f) =>
      fs.existsSync(f),
    );
    if (statFiles.length === 0) return null;
    const mtimeMs = Math.max(...statFiles.map((f) => fs.statSync(f).mtimeMs));
    return { id: d.name, dirPath, sessionFile, transcriptFile, mtimeMs };
  })
  .filter(Boolean)
  .sort((a, b) => b.mtimeMs - a.mtimeMs);

if (candidates.length === 0) {
  console.log(`[inspect:session] No cw-* session directories found in: ${sessionsDir}`);
  process.exit(0);
}

const target = opts.session
  ? candidates.find((c) => c.id === opts.session || c.id.includes(opts.session))
  : candidates[0];

if (!target) {
  console.log(`[inspect:session] Session "${opts.session}" not found in: ${sessionsDir}`);
  process.exit(0);
}

let session = {};
if (fs.existsSync(target.sessionFile)) {
  try {
    session = JSON.parse(fs.readFileSync(target.sessionFile, "utf8"));
  } catch (err) {
    console.error(`[inspect:session] Failed to parse ${target.sessionFile}:`, err.message);
    process.exit(1);
  }
}

const legacyTranscript = readJsonl(target.transcriptFile);
const hasSessionTimeline = Array.isArray(session.timeline) && session.timeline.length > 0;
const timelineSource = hasSessionTimeline
  ? "session.json"
  : legacyTranscript.exists
    ? "transcript.jsonl"
    : "none";
const timeline = hasSessionTimeline ? session.timeline : legacyTranscript.records;

const kindCounts = {};
const errors = [];
for (const item of timeline) {
  const k = item?.kind ?? "unknown";
  kindCounts[k] = (kindCounts[k] || 0) + 1;
  if (k === "error" || item?.status === "error") {
    errors.push(summarizeTimelineItem(item));
  }
}

const tail = timeline.slice(-opts.limit).map((item, idx) => ({
  index: Math.max(0, timeline.length - opts.limit) + idx,
  summary: summarizeTimelineItem(item),
}));

const agentMessages = inspectAgentMessages(target.dirPath, opts.limit);

if (opts.json) {
  console.log(
    JSON.stringify(
      {
        dir: target.dirPath,
        file: fs.existsSync(target.sessionFile) ? target.sessionFile : null,
        id: session.id ?? target.id,
        title: session.title,
        status: session.status,
        profileId: session.profileId,
        model: session.model,
        executionMode: session.executionMode,
        permissionMode: session.permissionMode,
        thinkingEffort: session.thinkingEffort,
        updatedAt: session.updatedAt,
        timelineSource,
        timelineLength: timeline.length,
        transcriptJsonlCount: legacyTranscript.records.length,
        kindCounts,
        errors,
        tail,
        agentMessages,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

console.log(`=== Session: ${session.id ?? target.id} ===`);
console.log(`Dir: ${target.dirPath}`);
console.log(
  `Title: ${truncate(session.title, 80)} | Status: ${session.status ?? "?"} | Profile: ${session.profileId ?? "?"} | Model: ${session.model ?? "?"}`,
);
console.log(
  `Exec: ${session.executionMode ?? "?"} | Perm: ${session.permissionMode ?? "?"} | Thinking: ${session.thinkingEnabled === false ? "off" : (session.thinkingEffort ?? "default")} | Updated: ${session.updatedAt ?? new Date(target.mtimeMs).toISOString()}`,
);
console.log(
  `Timeline (${timelineSource}): ${timeline.length} items | transcript.jsonl: ${legacyTranscript.exists ? `${legacyTranscript.records.length} lines` : "none"} | agent-messages.jsonl: ${agentMessages.exists ? `${agentMessages.totalRecords} records (${JSON.stringify(agentMessages.typeCounts)})` : "none"}`,
);
console.log(`Timeline counts: ${JSON.stringify(kindCounts)}`);

if (agentMessages.pendingApprovalIds.length > 0) {
  console.log(`Pending approval checkpoint: [${agentMessages.pendingApprovalIds.join(", ")}]`);
}

if (errors.length > 0) {
  console.log(`\n--- Errors (${errors.length}) ---`);
  for (const e of errors.slice(-10)) {
    console.log(`  ! ${e}`);
  }
}

if (tail.length > 0) {
  console.log(`\n--- Last ${tail.length} timeline items (${timelineSource}) ---`);
  for (const row of tail) {
    console.log(`  [${row.index}] ${row.summary}`);
  }
}

if (agentMessages.exists && agentMessages.tail.length > 0) {
  console.log(
    `\n--- Last ${agentMessages.tail.length} agent-messages.jsonl records (total ${agentMessages.totalRecords}${agentMessages.badLines ? `, ${agentMessages.badLines} malformed` : ""}) ---`,
  );
  for (const row of agentMessages.tail) {
    console.log(`  [${row.index}] ${row.summary}`);
  }
}

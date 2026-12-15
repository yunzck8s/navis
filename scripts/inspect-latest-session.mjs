#!/usr/bin/env node
/**
 * Compact diagnostic inspector for Navis Cowork local `cw-*` sessions.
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
      "desktop",
    );
  }
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "@navis",
      "desktop",
    );
  }
  return path.join(
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
    "@navis",
    "desktop",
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

function summarizeTimelineItem(item) {
  const kind = item?.kind ?? "unknown";
  const ts = item?.timestamp ?? "";
  switch (kind) {
    case "user":
    case "assistant":
    case "text":
      return `${kind} | ${truncate(item.text ?? item.content)}`;
    case "session_init":
      return `session_init | model=${item.model ?? "?"} harness=${item.harness ?? "?"}`;
    case "turn_done":
      return `turn_done (${item.durationMs ?? 0}ms, err=${Boolean(item.isError)})`;
    case "thinking":
      return `thinking (${item.streaming ? "streaming" : "done"}) | ${truncate(item.text ?? item.summary)}`;
    case "tool":
      return `tool ${item.toolName ?? "unknown"} [${item.status ?? "?"}] | ${truncate(item.summary ?? item.error ?? JSON.stringify(item.input ?? {}))}`;
    case "subagent":
      return `subagent ${item.title ?? item.taskId ?? ""} [${item.status ?? "?"}] | ${truncate(item.summary ?? (item.progress || []).slice(-1)[0])}`;
    case "approval":
      return `approval ${item.toolName ?? ""} [${item.status ?? "?"}] | ${truncate(item.summary ?? item.title)}`;
    case "error":
      return `ERROR | ${truncate(item.message ?? item.text ?? item.error)}`;
    default:
      return `${kind} (${ts}) | ${truncate(JSON.stringify(item))}`;
  }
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
    const file = path.join(sessionsDir, d.name, "session.json");
    if (!fs.existsSync(file)) return null;
    const st = fs.statSync(file);
    return { id: d.name, file, mtimeMs: st.mtimeMs };
  })
  .filter(Boolean)
  .sort((a, b) => b.mtimeMs - a.mtimeMs);

if (candidates.length === 0) {
  console.log(`[inspect:session] No cw-* session.json files found in: ${sessionsDir}`);
  process.exit(0);
}

const target = opts.session
  ? candidates.find((c) => c.id === opts.session || c.id.includes(opts.session))
  : candidates[0];

if (!target) {
  console.log(`[inspect:session] Session "${opts.session}" not found in: ${sessionsDir}`);
  process.exit(0);
}

let session;
try {
  session = JSON.parse(fs.readFileSync(target.file, "utf8"));
} catch (err) {
  console.error(`[inspect:session] Failed to parse ${target.file}:`, err.message);
  process.exit(1);
}

const timeline = Array.isArray(session.timeline) ? session.timeline : [];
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

if (opts.json) {
  console.log(
    JSON.stringify(
      {
        file: target.file,
        id: session.id ?? target.id,
        title: session.title,
        status: session.status,
        harness: session.harness,
        model: session.model,
        permissionMode: session.permissionMode,
        updatedAt: session.updatedAt,
        timelineLength: timeline.length,
        kindCounts,
        errors,
        tail,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

console.log(`=== Session: ${session.id ?? target.id} ===`);
console.log(`File: ${target.file}`);
console.log(
  `Title: ${truncate(session.title, 80)} | Status: ${session.status ?? "?"} | Harness: ${session.harness ?? "?"} | Model: ${session.model ?? "?"} | Mode: ${session.permissionMode ?? "?"}`,
);
console.log(
  `Updated: ${session.updatedAt ?? new Date(target.mtimeMs).toISOString()} | Timeline items: ${timeline.length} | Counts: ${JSON.stringify(kindCounts)}`,
);

if (errors.length > 0) {
  console.log(`\n--- Errors (${errors.length}) ---`);
  for (const e of errors.slice(-10)) {
    console.log(`  ! ${e}`);
  }
}

console.log(`\n--- Last ${tail.length} timeline items ---`);
for (const row of tail) {
  console.log(`  [${row.index}] ${row.summary}`);
}

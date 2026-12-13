#!/usr/bin/env node
/**
 * Sequential workspace task runner (zero shell `&&` usage — safe on Windows PowerShell 5.1).
 * Usage: node scripts/run-workspaces.mjs <build|typecheck|test>
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const task = process.argv[2];
if (!task) {
  console.error("Usage: node scripts/run-workspaces.mjs <build|typecheck|test>");
  process.exit(1);
}

const isWin = process.platform === "win32";
const workspaces = ["@navis/ipc-contract", "@navis/desktop"];

for (const ws of workspaces) {
  console.log(`[workspaces] Running "${task}" in ${ws}...`);
  const cmd = isWin ? process.env.ComSpec || "cmd.exe" : "npm";
  const args = isWin
    ? ["/d", "/s", "/c", "npm", "run", task, `--workspace=${ws}`]
    : ["run", task, `--workspace=${ws}`];

  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (res.error) {
    console.error(`[workspaces] Failed running ${task} in ${ws}:`, res.error.message);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

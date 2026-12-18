#!/usr/bin/env node
/**
 * Sequential verification runner for CI and local pre-push checks.
 * Safe on Windows PowerShell 5.1, cmd.exe, macOS, and Linux (zero shell `&&`).
 *
 * Usage:
 *   node scripts/run-check.mjs [--ci]
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const isCi = process.argv.includes("--ci");
const isWin = process.platform === "win32";

const steps = [
  "lint",
  "typecheck",
  "test",
  "check:skills",
  "check:fuses",
  "check:guards",
  "vet:go",
  "test:go",
  ...(isCi ? [] : ["check:go-fresh"]),
];

for (const script of steps) {
  console.log(`\n[check] === npm run ${script} ===`);
  const cmd = isWin ? process.env.ComSpec || "cmd.exe" : "npm";
  const args = isWin
    ? ["/d", "/s", "/c", "npm", "run", script]
    : ["run", script];

  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (res.error) {
    console.error(`[check] Failed to run "${script}":`, res.error.message);
    process.exit(1);
  }
  if (res.status !== 0) {
    console.error(`[check] Step "npm run ${script}" exited with code ${res.status ?? 1}.`);
    process.exit(res.status ?? 1);
  }
}

console.log("\n[check] All checks passed.");

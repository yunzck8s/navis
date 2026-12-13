#!/usr/bin/env node
/**
 * Cross-platform Go service builder and test runner for `services/`.
 * Works cleanly in Windows PowerShell 5.1, cmd.exe, macOS, and Linux without shell `&&`.
 *
 * Outputs:
 *   services/bin/navis-ops-daemon(.exe)
 *   services/bin/navis-cowork-svc.exe      (Windows host)
 *   services/bin/linux-amd64/navis-guestd  (Linux static CGO_ENABLED=0)
 *   services/bin/linux-amd64/navis-fsguard (Linux static CGO_ENABLED=0)
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const servicesDir = path.join(repoRoot, "services");
const binDir = path.join(servicesDir, "bin");
const linuxBinDir = path.join(binDir, "linux-amd64");

const args = new Set(process.argv.slice(2));
const testOnly = args.has("--test-only");
const runTests = testOnly || args.has("--test");
const skipLinux = args.has("--skip-linux");
const isWin = process.platform === "win32";
const exeSuffix = isWin ? ".exe" : "";

function runGo(goArgs, cwd, extraEnv = {}) {
  const label = `go ${goArgs.join(" ")}`;
  console.log(`[build:go] (${path.relative(repoRoot, cwd) || "."}) ${label}`);
  const result = spawnSync("go", goArgs, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`[build:go] Failed to execute ${label}:`, result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (runTests) {
  runGo(
    [
      "test",
      "-count=1",
      "./pkg/vmproto/...",
      "./ops-daemon/...",
      "./cowork-svc/...",
      "./fsguard/...",
      "./guestd/...",
    ],
    servicesDir,
  );
  if (testOnly) {
    console.log("[build:go] All Go module tests passed.");
    process.exit(0);
  }
}

fs.mkdirSync(binDir, { recursive: true });

// 1. navis-ops-daemon (host binary)
const opsDaemonOut = path.join(binDir, `navis-ops-daemon${exeSuffix}`);
runGo(
  ["build", "-o", opsDaemonOut, "./cmd/navis-ops-daemon"],
  path.join(servicesDir, "ops-daemon"),
);

// 2. navis-cowork-svc (Windows LocalSystem / --console binary)
if (isWin) {
  const coworkSvcOut = path.join(binDir, "navis-cowork-svc.exe");
  runGo(
    ["build", "-o", coworkSvcOut, "./cmd/navis-cowork-svc"],
    path.join(servicesDir, "cowork-svc"),
  );
}

// 3. Linux static Guest binaries (for navis-bin.vhdx / navis-bin.img)
if (!skipLinux) {
  fs.mkdirSync(linuxBinDir, { recursive: true });
  const linuxEnv = { GOOS: "linux", GOARCH: "amd64", CGO_ENABLED: "0" };

  runGo(
    ["build", "-o", path.join(linuxBinDir, "navis-guestd"), "./cmd/navis-guestd"],
    path.join(servicesDir, "guestd"),
    linuxEnv,
  );
  runGo(
    ["build", "-o", path.join(linuxBinDir, "navis-fsguard"), "./cmd/navis-fsguard"],
    path.join(servicesDir, "fsguard"),
    linuxEnv,
  );
}

console.log("[build:go] Built binaries:");
for (const file of [
  opsDaemonOut,
  ...(isWin ? [path.join(binDir, "navis-cowork-svc.exe")] : []),
  ...(!skipLinux
    ? [
        path.join(linuxBinDir, "navis-guestd"),
        path.join(linuxBinDir, "navis-fsguard"),
      ]
    : []),
]) {
  const st = fs.statSync(file);
  console.log(`  - ${path.relative(repoRoot, file)} (${(st.size / (1024 * 1024)).toFixed(2)} MiB)`);
}

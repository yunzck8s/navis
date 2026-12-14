#!/usr/bin/env node
/**
 * Cross-platform Go service builder, vetter, freshness checker, and test runner for `services/`.
 * Works cleanly in Windows PowerShell 5.1, cmd.exe, macOS, and Linux without shell `&&`.
 *
 * Flags:
 *   --test-only       Run Go unit/e2e tests and exit
 *   --test            Run Go tests before building binaries
 *   --vet-only        Run `go vet` across workspace modules and exit
 *   --check-fresh     Verify host daemon binary is newer than Go sources (`--require-binary` fails if missing)
 *   --ensure-fresh    Rebuild missing or stale host binaries (skipping Linux cross-compile when up to date)
 *   --skip-linux      Skip Linux static guest binary builds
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
const vetOnly = args.has("--vet-only");
const checkFresh = args.has("--check-fresh");
const ensureFresh = args.has("--ensure-fresh");
const requireBinary = args.has("--require-binary");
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

function findNewestGoSource(dirs) {
  let newest = { mtimeMs: 0, file: "" };
  const stack = [...dirs];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "bin" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (
        (entry.name.endsWith(".go") && !entry.name.endsWith("_test.go")) ||
        entry.name === "go.mod" ||
        entry.name === "go.sum"
      ) {
        const st = fs.statSync(full);
        if (st.mtimeMs > newest.mtimeMs) {
          newest = { mtimeMs: st.mtimeMs, file: full };
        }
      }
    }
  }
  return newest;
}

function inspectBinaryFreshness(binaryPath, sourceDirs) {
  const newest = findNewestGoSource(sourceDirs);
  if (!fs.existsSync(binaryPath)) {
    return { status: "missing", binaryPath, newest };
  }
  const binStat = fs.statSync(binaryPath);
  if (newest.mtimeMs > binStat.mtimeMs) {
    return { status: "stale", binaryPath, binMtimeMs: binStat.mtimeMs, newest };
  }
  return { status: "fresh", binaryPath, binMtimeMs: binStat.mtimeMs, newest };
}

const opsDaemonOut = path.join(binDir, `navis-ops-daemon${exeSuffix}`);
const coworkSvcOut = path.join(binDir, "navis-cowork-svc.exe");
const opsDaemonSources = [
  path.join(servicesDir, "ops-daemon"),
  path.join(servicesDir, "pkg", "vmproto"),
];
const coworkSvcSources = [
  path.join(servicesDir, "cowork-svc"),
  path.join(servicesDir, "pkg", "vmproto"),
];

if (vetOnly) {
  const vetTargets = [
    "./pkg/vmproto/...",
    "./ops-daemon/...",
    "./fsguard/...",
    "./guestd/...",
    ...(isWin ? ["./cowork-svc/..."] : []),
  ];
  runGo(["vet", ...vetTargets], servicesDir);
  console.log("[build:go] go vet passed.");
  process.exit(0);
}

if (checkFresh) {
  const res = inspectBinaryFreshness(opsDaemonOut, opsDaemonSources);
  if (res.status === "missing") {
    const relBin = path.relative(repoRoot, opsDaemonOut);
    if (requireBinary) {
      console.error(`[build:go] Missing host binary: ${relBin}. Run: npm run build:go`);
      process.exit(1);
    }
    console.log(`[build:go] Host binary not present (${relBin}); skipping staleness fail (pass --require-binary to enforce).`);
    process.exit(0);
  }
  if (res.status === "stale") {
    console.error(
      `[build:go] Stale binary: ${path.relative(repoRoot, res.binaryPath)} (${new Date(res.binMtimeMs).toISOString()}) is older than ${path.relative(repoRoot, res.newest.file)} (${new Date(res.newest.mtimeMs).toISOString()}). Run: npm run build:go`,
    );
    process.exit(1);
  }
  console.log(`[build:go] Binary fresh: ${path.relative(repoRoot, res.binaryPath)}`);
  process.exit(0);
}

if (ensureFresh) {
  const opsRes = inspectBinaryFreshness(opsDaemonOut, opsDaemonSources);
  const coworkRes = isWin
    ? inspectBinaryFreshness(coworkSvcOut, coworkSvcSources)
    : { status: "fresh" };

  if (opsRes.status === "fresh" && coworkRes.status === "fresh") {
    console.log("[build:go] Host binaries are up to date.");
    process.exit(0);
  }

  fs.mkdirSync(binDir, { recursive: true });
  if (opsRes.status !== "fresh") {
    console.log(`[build:go] ${path.relative(repoRoot, opsDaemonOut)} is ${opsRes.status}; rebuilding...`);
    runGo(
      ["build", "-o", opsDaemonOut, "./cmd/navis-ops-daemon"],
      path.join(servicesDir, "ops-daemon"),
    );
  }
  if (isWin && coworkRes.status !== "fresh") {
    console.log(`[build:go] ${path.relative(repoRoot, coworkSvcOut)} is ${coworkRes.status}; rebuilding...`);
    runGo(
      ["build", "-o", coworkSvcOut, "./cmd/navis-cowork-svc"],
      path.join(servicesDir, "cowork-svc"),
    );
  }
  process.exit(0);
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
runGo(
  ["build", "-o", opsDaemonOut, "./cmd/navis-ops-daemon"],
  path.join(servicesDir, "ops-daemon"),
);

// 2. navis-cowork-svc (Windows LocalSystem / --console binary)
if (isWin) {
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
  ...(isWin ? [coworkSvcOut] : []),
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

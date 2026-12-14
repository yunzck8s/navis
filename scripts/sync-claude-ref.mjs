#!/usr/bin/env node
/**
 * Offline extractor for local Claude Desktop MSIX ASAR bundles (`app.asar` & `ion-dist.asar`).
 * Caches unpacked code/text files under `.cache/claude-desktop-<version>/` (gitignored) so
 * reverse-engineering tasks can use `rg` directly without inline ASAR header scripts.
 *
 * Usage:
 *   node scripts/sync-claude-ref.mjs [--install-dir <path>] [--out <dir>] [--all] [--force]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const DEFAULT_EXTS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".json",
  ".html",
  ".svg",
  ".d.ts",
]);

function parseArgs(argv) {
  const opts = { installDir: "", out: "", all: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--install-dir" && argv[i + 1]) opts.installDir = argv[++i];
    else if (a === "--out" && argv[i + 1]) opts.out = argv[++i];
    else if (a === "--all") opts.all = true;
    else if (a === "--force") opts.force = true;
  }
  return opts;
}

function discoverClaudeInstallDir() {
  if (process.platform === "win32") {
    const res = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "(Get-AppxPackage -Name '*Claude*' | Select-Object -First 1).InstallLocation",
      ],
      { encoding: "utf8" },
    );
    const loc = (res.stdout || "").trim();
    if (loc && fs.existsSync(loc)) return loc;
    const localApp = process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "AnthropicClaude")
      : "";
    if (localApp && fs.existsSync(localApp)) return localApp;
  } else if (process.platform === "darwin") {
    const macApp = "/Applications/Claude.app/Contents";
    if (fs.existsSync(macApp)) return macApp;
  }
  return "";
}

function resolveVersion(installDir, appArchivePath) {
  const folderMatch = path.basename(installDir).match(/Claude_([^_]+)_/i);
  if (folderMatch?.[1]) return folderMatch[1];
  try {
    const header = readAsarHeader(appArchivePath);
    const pkgEntry = header.tree?.files?.["package.json"];
    if (pkgEntry && !pkgEntry.unpacked) {
      const fd = fs.openSync(appArchivePath, "r");
      try {
        const buf = Buffer.alloc(Number(pkgEntry.size));
        fs.readSync(fd, buf, 0, buf.length, header.dataBase + Number(pkgEntry.offset));
        const pkg = JSON.parse(buf.toString("utf8"));
        if (pkg?.version) return String(pkg.version);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    // fallback
  }
  return "unknown";
}

function readAsarHeader(asarPath) {
  const fd = fs.openSync(asarPath, "r");
  try {
    const prefix = Buffer.alloc(16);
    fs.readSync(fd, prefix, 0, 16, 0);
    const headerSize = prefix.readUInt32LE(4);
    const jsonLen = prefix.readUInt32LE(12);
    const jsonBuf = Buffer.alloc(jsonLen);
    fs.readSync(fd, jsonBuf, 0, jsonLen, 16);
    return {
      dataBase: 8 + headerSize,
      tree: JSON.parse(jsonBuf.toString("utf8")),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function shouldExtract(relPath, extractAll) {
  if (extractAll) return true;
  if (relPath.startsWith("node_modules/")) return false;
  if (relPath.endsWith(".map")) return false;
  if (relPath.endsWith(".d.ts")) return true;
  return DEFAULT_EXTS.has(path.posix.extname(relPath).toLowerCase());
}

function extractAsar(asarPath, destDir, extractAll) {
  if (!fs.existsSync(asarPath)) {
    return { archive: asarPath, files: 0, skipped: true };
  }
  const { dataBase, tree } = readAsarHeader(asarPath);
  const fd = fs.openSync(asarPath, "r");
  let count = 0;
  try {
    const walk = (node, relPrefix) => {
      if (!node?.files) return;
      for (const [name, entry] of Object.entries(node.files)) {
        const rel = relPrefix ? `${relPrefix}/${name}` : name;
        if (entry.files) {
          walk(entry, rel);
          continue;
        }
        if (entry.unpacked || entry.link) continue;
        const size = Number(entry.size ?? 0);
        const offset = Number(entry.offset ?? 0);
        if (!Number.isFinite(size) || !Number.isFinite(offset)) continue;
        if (!shouldExtract(rel, extractAll)) continue;
        const target = path.join(destDir, ...rel.split("/"));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const buf = Buffer.alloc(size);
        if (size > 0) {
          fs.readSync(fd, buf, 0, size, dataBase + offset);
        }
        fs.writeFileSync(target, buf);
        count++;
      }
    };
    walk(tree, "");
  } finally {
    fs.closeSync(fd);
  }
  return { archive: asarPath, files: count, skipped: false };
}

const opts = parseArgs(process.argv.slice(2));
const installDir = opts.installDir || discoverClaudeInstallDir();
if (!installDir || !fs.existsSync(installDir)) {
  console.log("[sync:claude-ref] Claude Desktop installation not found locally; skipping.");
  process.exit(0);
}

const resourcesDir = fs.existsSync(path.join(installDir, "app", "resources"))
  ? path.join(installDir, "app", "resources")
  : path.join(installDir, "Resources");

const appAsar = path.join(resourcesDir, "app.asar");
const ionAsar = path.join(resourcesDir, "ion-dist.asar");
if (!fs.existsSync(appAsar) && !fs.existsSync(ionAsar)) {
  console.log(`[sync:claude-ref] No ASAR archives found under ${resourcesDir}`);
  process.exit(0);
}

const version = resolveVersion(installDir, appAsar);
const outDir = path.resolve(
  opts.out || path.join(repoRoot, ".cache", `claude-desktop-${version}`),
);
const manifestPath = path.join(outDir, "manifest.json");

if (!opts.force && fs.existsSync(manifestPath)) {
  try {
    const existing = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (existing.version === version) {
      console.log(
        `[sync:claude-ref] Cache hit (${version}): ${path.relative(repoRoot, outDir)}`,
      );
      process.exit(0);
    }
  } catch {
    // re-extract on invalid manifest
  }
}

fs.mkdirSync(outDir, { recursive: true });
const appResult = extractAsar(appAsar, path.join(outDir, "app"), opts.all);
const ionResult = extractAsar(ionAsar, path.join(outDir, "ion-dist"), opts.all);

const manifest = {
  version,
  installDir,
  syncedAt: new Date().toISOString(),
  extractAll: opts.all,
  extractedCounts: {
    app: appResult.files,
    ionDist: ionResult.files,
  },
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(
  `[sync:claude-ref] Synced Claude Desktop ${version} -> ${path.relative(repoRoot, outDir)} (app: ${appResult.files} files, ion-dist: ${ionResult.files} files)`,
);

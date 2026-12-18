#!/usr/bin/env node
/**
 * Navis Design Spec Executable Verifier (Round 2 + Round 3 + Round 4 Counterexamples)
 *
 * Self-contained, deterministic, zero-network, zero-mutation verification script.
 * Run from repository root:
 *   node scripts/verify-design-specs.mjs
 *
 * Verifies verbatim extracted code & cross-document invariants across:
 *   - docs/design/2026-12-17-pi-runtime-replacement.md
 *   - docs/design/2026-12-17-pi-cowork-interaction-spec.md
 *   - docs/design/2026-12-17-navis-visual-design-system.md
 *   - docs/design/2026-12-17-navis-motion-and-feedback-spec.md
 *   - tasks/plan/2026-12-17-pi-harness-and-design-system.md
 *   - apps/desktop/src/workers/agent/webFetch.ts (real URL validator for R05)
 *   - real sonner@2.0.8 (node_modules or npm cache; zero silent fallback) + React 19 + jsdom
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const require = createRequire(import.meta.url);
const ts = require(path.join(REPO_ROOT, "node_modules", "typescript", "lib", "typescript.js"));

const SPEC_FILES = {
  runtime: path.join(REPO_ROOT, "docs/design/2026-12-17-pi-runtime-replacement.md"),
  ux: path.join(REPO_ROOT, "docs/design/2026-12-17-pi-cowork-interaction-spec.md"),
  visual: path.join(REPO_ROOT, "docs/design/2026-12-17-navis-visual-design-system.md"),
  motion: path.join(REPO_ROOT, "docs/design/2026-12-17-navis-motion-and-feedback-spec.md"),
};
const MASTER_PLAN_FILE = path.join(REPO_ROOT, "tasks/plan/2026-12-17-pi-harness-and-design-system.md");
const REVIEW_FILES = {
  r1: path.join(REPO_ROOT, "docs/design/2026-12-17-pi-harness-and-design-system-review.md"),
  r2: path.join(REPO_ROOT, "docs/design/2026-12-17-pi-harness-and-design-system-review-round-2.md"),
};
const WORKSPACE_WEBFETCH_FILE = path.join(REPO_ROOT, "apps/desktop/src/workers/agent/webFetch.ts");

// ---------------------------------------------------------------------------
// Markdown fence extraction & TypeScript transpilation helpers
// ---------------------------------------------------------------------------

function readDoc(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function extractFences(mdText) {
  const lines = mdText.split("\n");
  const blocks = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let lang = "";
  let startLine = 0;
  let indent = "";
  let buf = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inFence) {
      const m = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
      if (m) {
        inFence = true;
        indent = m[1];
        fenceChar = m[2][0];
        fenceLen = m[2].length;
        lang = m[3].trim();
        startLine = i + 1;
        buf = [];
      }
    } else {
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        const dedented = buf.map((l) => (indent && l.startsWith(indent) ? l.slice(indent.length) : l)).join("\n");
        blocks.push({
          lang,
          startLine,
          endLine: i + 1,
          code: dedented,
        });
        inFence = false;
      } else {
        buf.push(line);
      }
    }
  }
  return { blocks, unclosedStartLine: inFence ? startLine : null };
}

function findFenceContaining(filePath, needle, expectedLang) {
  const { blocks } = extractFences(readDoc(filePath));
  const matches = blocks.filter(
    (b) => (!expectedLang || b.lang === expectedLang) && b.code.includes(needle),
  );
  assert.equal(
    matches.length,
    1,
    `Expected exactly 1 code block in ${path.basename(filePath)} containing ${JSON.stringify(needle)}, found ${matches.length}`,
  );
  return matches[0];
}

function findOptionalFenceContaining(filePath, needle, expectedLang) {
  const { blocks } = extractFences(readDoc(filePath));
  return blocks.find(
    (b) => (!expectedLang || b.lang === expectedLang) && b.code.includes(needle),
  ) ?? null;
}

function stripImportStatements(tsCode) {
  return tsCode.replace(/^\s*import\s+(?:type\s+)?(?:[\s\S]*?from\s+)?["'][^"']+["'];?\s*$/gm, "");
}

function transpileCjs(tsCode, fileName = "extracted.ts", isTsx = false) {
  const result = ts.transpileModule(tsCode, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      ...(isTsx ? { jsx: ts.JsxEmit.ReactJSX } : {}),
      strict: false,
      esModuleInterop: true,
    },
  });
  const errors = (result.diagnostics || []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length > 0) {
    const formatted = errors
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
      .join("; ");
    throw new Error(`TS transpile failed for ${fileName}: ${formatted}`);
  }
  return result.outputText;
}

function evalExtractedModule(tsCode, injectedGlobals = {}, fileName = "extracted.ts") {
  const cleaned = stripImportStatements(tsCode);
  const js = transpileCjs(cleaned, fileName, fileName.endsWith(".tsx"));
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    console,
    Buffer,
    URL,
    Set,
    Map,
    Error,
    TypeError,
    Promise,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Symbol,
    AbortController,
    AbortSignal,
    structuredClone,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    process,
    ...injectedGlobals,
  };
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox, { filename: fileName });
  return mod.exports;
}

function loadRealWorkspaceWebFetch() {
  const raw = readDoc(WORKSPACE_WEBFETCH_FILE);
  const augmented = `${raw}\nexport { publicUrl as __navisRealPublicUrl };`;
  const js = transpileCjs(augmented, "workspace-webFetch.ts", false);
  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (spec === "node:net") return net;
    if (spec === "node:dns") {
      return {
        lookup: () => {
          throw new Error("Unexpected real DNS lookup in offline verifier");
        },
      };
    }
    if (spec === "node:http" || spec === "node:https") {
      return {
        get: () => {
          throw new Error(`Unexpected real ${spec} network call in offline verifier`);
        },
      };
    }
    throw new Error(`Unexpected import in workspace webFetch.ts: ${spec}`);
  };
  const fn = new Function("require", "module", "exports", js);
  fn(customRequire, mod, mod.exports);
  return {
    publicUrl: mod.exports.__navisRealPublicUrl,
    isPublicWebUrl: mod.exports.isPublicWebUrl,
  };
}

// ---------------------------------------------------------------------------
// Go brace-balanced function extractor & comment stripper (for R03-CE)
// ---------------------------------------------------------------------------

function stripGoComments(src) {
  let out = "";
  let i = 0;
  let inStr = false;
  let inRawStr = false;
  let inRune = false;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (inStr) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inStr = false;
      i += 1;
      continue;
    }
    if (inRawStr) {
      out += ch;
      if (ch === "`") inRawStr = false;
      i += 1;
      continue;
    }
    if (inRune) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") inRune = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i += 1;
    } else if (ch === "`") {
      inRawStr = true;
      out += ch;
      i += 1;
    } else if (ch === "'") {
      inRune = true;
      out += ch;
      i += 1;
    } else if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

function extractBraceBlock(src, openBraceIndex) {
  let depth = 0;
  for (let i = openBraceIndex; i < src.length; i++) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(openBraceIndex + 1, i);
    }
  }
  return null;
}

function extractGoFunctionBody(goCode, funcName) {
  const clean = stripGoComments(goCode);
  const re = new RegExp(`func\\s+(?:\\([^)]*\\)\\s+)?${funcName}\\s*\\([^)]*\\)[^{]*\\{`);
  const m = clean.match(re);
  if (!m || m.index === undefined) return null;
  const openIdx = m.index + m[0].length - 1;
  return extractBraceBlock(clean, openIdx);
}

// ---------------------------------------------------------------------------
// Strict read-only in-memory loader for real sonner@2.0.8 (ZERO silent fallback)
// ---------------------------------------------------------------------------

function readTarEntryUtf8(tarBuf, targetPath) {
  let off = 0;
  while (off + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(off, off + 512);
    const name = hdr.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    if (!name) break;
    const sizeOct = hdr.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = parseInt(sizeOct || "0", 8);
    const dataStart = off + 512;
    if (name === targetPath) {
      return tarBuf.subarray(dataStart, dataStart + size).toString("utf8");
    }
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return null;
}

function queryNpmConfigCache() {
  try {
    const out =
      process.platform === "win32"
        ? execFileSync("cmd.exe", ["/d", "/s", "/c", "npm config get cache"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 8000,
          })
        : execFileSync("npm", ["config", "get", "cache"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 8000,
          });
    const trimmed = out.trim();
    return trimmed && trimmed !== "undefined" && trimmed !== "null" ? trimmed : null;
  } catch {
    return null;
  }
}

function findCachedSonnerTarball() {
  // Known integrity hash of sonner@2.0.8 tarball on npm registry
  const knownSha512Hex = Buffer.from(
    "UM/ByIoFra8yzV75n1o0Puu0bw5U/9UNnDacrJNspekBewIfsQ3D6ez1nvlWpt7aTsO6rujQtifBpycwIivqlg==",
    "base64",
  ).toString("hex");
  const relContent = path.join(
    "_cacache",
    "content-v2",
    "sha512",
    knownSha512Hex.slice(0, 2),
    knownSha512Hex.slice(2, 4),
    knownSha512Hex.slice(4),
  );
  const envCache = process.env.npm_config_cache?.trim() || null;
  const cliCache = envCache ? null : queryNpmConfigCache();
  const candidates = [
    envCache,
    cliCache,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "npm-cache") : null,
    path.join(os.homedir(), ".npm"),
  ].filter(Boolean);

  // If envCache was set but didn't contain sonner, also try `npm config get cache` as backup
  const checked = new Set();
  for (const root of candidates) {
    if (checked.has(root)) continue;
    checked.add(root);
    const candidate = path.join(root, relContent);
    if (fs.existsSync(candidate)) return { tarballPath: candidate, cacheRoot: root };
  }
  if (envCache) {
    const fallbackCliCache = queryNpmConfigCache();
    if (fallbackCliCache && !checked.has(fallbackCliCache)) {
      const candidate = path.join(fallbackCliCache, relContent);
      if (fs.existsSync(candidate)) return { tarballPath: candidate, cacheRoot: fallbackCliCache };
    }
  }
  return null;
}

const realDepAudit = {
  webFetch: "apps/desktop/src/workers/agent/webFetch.ts",
  sonner: "unloaded",
  typescript: ts.version,
};

function loadSonnerModule(React, ReactDOM) {
  try {
    const resolved = require.resolve("sonner", { paths: [REPO_ROOT, path.join(REPO_ROOT, "apps/desktop")] });
    const mod = require(resolved);
    realDepAudit.sonner = "node_modules/sonner";
    return { ...mod, __source: "node_modules/sonner" };
  } catch {
    // Try strict read-only in-memory load from local npm cache sonner@2.0.8 tarball
  }

  const cached = findCachedSonnerTarball();
  if (cached) {
    const tarBuf = zlib.gunzipSync(fs.readFileSync(cached.tarballPath));
    const cjsSrc = readTarEntryUtf8(tarBuf, "package/dist/index.js");
    if (cjsSrc) {
      const mod = { exports: {} };
      const customRequire = (spec) => {
        if (spec === "react") return React;
        if (spec === "react-dom") return ReactDOM;
        throw new Error(`Unexpected sonner require: ${spec}`);
      };
      const fn = new Function("require", "module", "exports", cjsSrc);
      fn(customRequire, mod, mod.exports);
      realDepAudit.sonner = "npm-cache:sonner@2.0.8";
      return { ...mod.exports, __source: "npm-cache:sonner@2.0.8" };
    }
  }

  realDepAudit.sonner = "REAL_DEP_MISSING";
  throw new Error(
    "REAL_DEP_MISSING: sonner@2.0.8 not found in node_modules or npm cache (silent fallback disabled; run `npm cache add sonner@2.0.8` or install sonner@2.0.8)",
  );
}

// ---------------------------------------------------------------------------
// Test Runner Accounting (Categorized + Real/Mock/Static Evidence Tier Split)
// ---------------------------------------------------------------------------

const CATEGORIES = [
  { key: "SPEC", title: "Spec Checks (R01–R21)" },
  { key: "R3_CE", title: "Round 3 Counterexamples (9 Suites)" },
  { key: "R4_CE", title: "Round 4 Counterexamples (8 Suites)" },
  { key: "TS_SYNTAX", title: "TS Syntax" },
  { key: "HYGIENE", title: "Doc Hygiene" },
  { key: "MASTER_PLAN", title: "Master Plan" },
];

const EVIDENCE_TIERS = [
  { key: "REAL_DEP", title: "REAL_DEP (real webFetch.ts, real sonner@2.0.8+React+jsdom, real TS transpile)" },
  { key: "MOCK_DEP", title: "MOCK_DEP (isolated extracted TS logic with controlled mock dependencies)" },
  { key: "STATIC_HYGIENE", title: "STATIC/HYGIENE (spec regex/Go-snippet/cross-doc/link/hygiene/plan checks)" },
];

const suiteResults = [];
let totalChecks = 0;
let totalFailed = 0;

async function runSuite(category, id, name, fn, defaultTier = "MOCK_DEP") {
  const checks = [];
  const check = (label, detailFn, tier = defaultTier) => {
    totalChecks += 1;
    try {
      const detail = detailFn();
      checks.push({ ok: true, label, detail: detail ?? "", tier });
    } catch (err) {
      totalFailed += 1;
      checks.push({ ok: false, label, error: err instanceof Error ? err.message : String(err), tier });
    }
  };
  const checkAsync = async (label, detailFn, tier = defaultTier) => {
    totalChecks += 1;
    try {
      const detail = await detailFn();
      checks.push({ ok: true, label, detail: detail ?? "", tier });
    } catch (err) {
      totalFailed += 1;
      checks.push({ ok: false, label, error: err instanceof Error ? err.message : String(err), tier });
    }
  };

  let suiteError = null;
  try {
    await fn({ check, checkAsync });
  } catch (err) {
    totalFailed += 1;
    suiteError = err instanceof Error ? err.stack || err.message : String(err);
  }
  const passedCount = checks.filter((c) => c.ok).length;
  const failedCount = checks.filter((c) => !c.ok).length + (suiteError ? 1 : 0);
  suiteResults.push({ category, id, name, defaultTier, passedCount, failedCount, checks, suiteError });
}

// Preload real workspace webFetch.ts URL validator once
const realWebFetch = loadRealWorkspaceWebFetch();

// ===========================================================================
// PART A: EXISTING ROUND 2 SPEC CHECKS (41 CHECKS ACROSS R01–R21)
// ===========================================================================

// 1. R19 (P0): assertRequiredNavisExtensionsReady verbatim
await runSuite("SPEC", "R19", "Fail-Closed Approval Extension Startup & Reload Guard", async ({ check }) => {
  const block = findFenceContaining(
    SPEC_FILES.runtime,
    "export function assertRequiredNavisExtensionsReady",
    "ts",
  );
  const mod = evalExtractedModule(block.code, {}, "r19-navisApprovalExtension.ts");

  const runStartupSimulation = ({
    errors = [],
    extensions,
    hasRunnerToolCall = true,
    markRegisteredGen,
    requiredExtensionNames = [mod.NAVIS_APPROVAL_EXTENSION_NAME, "navis-compaction"],
  }) => {
    const handle = mod.createApprovalExtensionHandle();
    const expectedGeneration = handle.beginLoadCycle();
    if (markRegisteredGen !== undefined) {
      handle.markRegistered(markRegisteredGen);
    }
    let modelTurns = 0;
    let toolExecs = 0;
    let disposed = false;
    const session = {
      extensionRunner: { hasHandlers: (ev) => ev === "tool_call" && hasRunnerToolCall },
      dispose: () => {
        disposed = true;
      },
    };
    try {
      mod.assertRequiredNavisExtensionsReady({
        session,
        extensionsResult: { extensions, errors },
        requiredExtensionNames,
        approvalHandle: handle,
        expectedGeneration,
      });
      modelTurns += 1;
      toolExecs += 1;
      return { ok: true, modelTurns, toolExecs, disposed };
    } catch (err) {
      session.dispose();
      return { ok: false, err, modelTurns, toolExecs, disposed };
    }
  };

  check("R19-a: valid setup passes with matching generation & tool_call handler", () => {
    const res = runStartupSimulation({
      errors: [],
      extensions: [
        { path: "<inline:navis-approval>", handlers: new Map([["tool_call", [() => {}]]]) },
        { path: "<inline:navis-compaction>", handlers: new Map([["context", [() => {}]]]) },
      ],
      hasRunnerToolCall: true,
      markRegisteredGen: 1,
    });
    assert.equal(res.ok, true);
    assert.equal(res.modelTurns, 1);
    return `source L${block.startLine}-L${block.endLine}`;
  });

  check("R19-b: non-empty extensionsResult.errors (factory throw) rejects with ApprovalExtensionInitError (0 turns, 0 execs)", () => {
    const res = runStartupSimulation({
      errors: [{ path: "<inline:navis-approval>", error: "Factory boom" }],
      extensions: [{ path: "<inline:navis-compaction>", handlers: new Map() }],
      hasRunnerToolCall: false,
      markRegisteredGen: undefined,
    });
    assert.equal(res.ok, false);
    assert.ok(res.err instanceof mod.ApprovalExtensionInitError);
    assert.equal(res.err.code, "APPROVAL_EXTENSION_INIT_FAILED");
    assert.equal(res.err.details.errors.length, 1);
    assert.equal(res.modelTurns, 0);
    assert.equal(res.toolExecs, 0);
    assert.equal(res.disposed, true);
    return `code=${res.err.code}, errors=1, turns=0, execs=0`;
  });

  check("R19-c1: other extensions succeed (even registering tool_call) while <inline:navis-approval> tool_call handler missing -> rejects", () => {
    const res = runStartupSimulation({
      errors: [],
      extensions: [
        { path: "<inline:navis-approval>", handlers: new Map() },
        { path: "<inline:navis-compaction>", handlers: new Map([["tool_call", [() => {}]]]) },
      ],
      hasRunnerToolCall: true,
      markRegisteredGen: 1,
    });
    assert.equal(res.ok, false);
    assert.ok(res.err instanceof mod.ApprovalExtensionInitError);
    assert.equal(res.err.details.approvalHandlerReady, false);
    assert.equal(res.modelTurns, 0);
    assert.equal(res.toolExecs, 0);
    return "blocked even when decoy extension registers tool_call";
  });

  check("R19-c2: sentinel generation mismatch on reload cycle -> rejects with ApprovalExtensionInitError", () => {
    const handle = mod.createApprovalExtensionHandle();
    const gen1 = handle.beginLoadCycle();
    handle.markRegistered(gen1);
    assert.equal(handle.isRegistered(gen1), true);
    const gen2 = handle.beginLoadCycle();
    assert.equal(handle.isRegistered(gen2), false);
    handle.markRegistered(gen1);
    assert.equal(handle.isRegistered(gen2), false);

    assert.throws(
      () =>
        mod.assertRequiredNavisExtensionsReady({
          session: { extensionRunner: { hasHandlers: () => true } },
          extensionsResult: {
            errors: [],
            extensions: [
              { path: "<inline:navis-approval>", handlers: new Map([["tool_call", [() => {}]]]) },
              { path: "<inline:navis-compaction>", handlers: new Map() },
            ],
          },
          requiredExtensionNames: [mod.NAVIS_APPROVAL_EXTENSION_NAME, "navis-compaction"],
          approvalHandle: handle,
          expectedGeneration: gen2,
        }),
      (err) => err instanceof mod.ApprovalExtensionInitError && err.details.approvalHandlerReady === false,
    );
    return `gen1=${gen1} cannot satisfy gen2=${gen2}`;
  });
});

// 2. R01 (P0): VmOperations 8 MiB truncation guard verbatim
await runSuite("SPEC", "R01", "VmOperations 8 MiB Truncation Guard & Type Parity", async ({ check, checkAsync }) => {
  const block = findFenceContaining(SPEC_FILES.runtime, "export class VmTruncatedEditError", "ts");

  check("R01-types: VmFsReadRpcResult includes isDir: boolean and mtimeMs: number", () => {
    assert.match(block.code, /isDir:\s*boolean;/);
    assert.match(block.code, /mtimeMs:\s*number;/);
    return `source L${block.startLine}-L${block.endLine}`;
  }, "STATIC_HYGIENE");

  const files = new Map();
  let writeCallCount = 0;
  const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

  const bridge = {
    async vmFsRead(_sid, { path: p, maxBytes }) {
      const entry = files.get(p);
      if (!entry) throw new Error(`ENOENT: ${p}`);
      if (entry.isDir) {
        return { content: "", encoding: "utf8", sizeBytes: 0, truncated: false, isDir: true, mtimeMs: entry.mtimeMs };
      }
      const limit = maxBytes ?? 8 * 1024 * 1024;
      const truncated = entry.buf.length > limit;
      const slice = truncated ? entry.buf.subarray(0, limit) : entry.buf;
      return {
        content: slice.toString("base64"),
        encoding: "base64",
        sizeBytes: entry.buf.length,
        truncated,
        isDir: false,
        mtimeMs: entry.mtimeMs,
      };
    },
    async vmFsWrite(_sid, { path: p, content }) {
      writeCallCount += 1;
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
      files.set(p, { isDir: false, buf, mtimeMs: Date.now() });
    },
  };

  const instrumented = `${block.code}\nexport { readOps, editOps, readVmFileWithMeta };`;
  const mod = evalExtractedModule(
    instrumented,
    {
      bridge,
      sessionId: "sess-r01",
      resolveVmPath: (absPath, _mode) => absPath,
      writeOps: {
        writeFile: async (absPath, content) => bridge.vmFsWrite("sess-r01", { path: absPath, content }),
      },
    },
    "r01-vmOperations.ts",
  );

  const makePayload = (totalBytes, sentinel) => {
    const header = "LINE_1_ORIGINAL\n";
    const tail = `\n${sentinel}`;
    const padLen = totalBytes - Buffer.byteLength(header) - Buffer.byteLength(tail);
    assert.ok(padLen > 0);
    return Buffer.concat([Buffer.from(header, "utf8"), Buffer.alloc(padLen, 0x61), Buffer.from(tail, "utf8")]);
  };

  const simulatePiEditLine1 = async (vmPath) => {
    const buf = await mod.editOps.readFile(vmPath);
    const text = buf.toString("utf8");
    const updated = text.replace("LINE_1_ORIGINAL\n", "LINE_1_MODIFIED\n");
    await mod.editOps.writeFile(vmPath, updated);
  };

  await checkAsync("R01-1: < 8 MiB (7.5 MiB) edits cleanly & preserves trailing sentinel byte-for-byte", async () => {
    writeCallCount = 0;
    const sentinel = `__NAVIS_EOF_SENTINEL_${crypto.randomUUID()}__`;
    const original = makePayload(7_864_320, sentinel);
    files.set("/sessions/s1/outputs/small.txt", { isDir: false, buf: Buffer.from(original), mtimeMs: 1000 });
    await simulatePiEditLine1("/sessions/s1/outputs/small.txt");
    const after = files.get("/sessions/s1/outputs/small.txt").buf;
    assert.equal(writeCallCount, 1);
    assert.equal(after.subarray(0, 16).toString("utf8"), "LINE_1_MODIFIED\n");
    assert.equal(Buffer.compare(after.subarray(16), original.subarray(16)), 0);
    assert.ok(after.toString("utf8").endsWith(sentinel));
    return `size=${after.length}B, tail byte-for-byte match`;
  });

  await checkAsync("R01-2: = 8 MiB (exact 8,388,608 B) edits cleanly & preserves trailing sentinel byte-for-byte", async () => {
    writeCallCount = 0;
    const sentinel = `__NAVIS_EOF_SENTINEL_${crypto.randomUUID()}__`;
    const original = makePayload(8 * 1024 * 1024, sentinel);
    assert.equal(original.length, 8_388_608);
    files.set("/sessions/s1/outputs/exact8m.txt", { isDir: false, buf: Buffer.from(original), mtimeMs: 1000 });
    await simulatePiEditLine1("/sessions/s1/outputs/exact8m.txt");
    const after = files.get("/sessions/s1/outputs/exact8m.txt").buf;
    assert.equal(writeCallCount, 1);
    assert.equal(after.length, 8_388_608);
    assert.equal(Buffer.compare(after.subarray(16), original.subarray(16)), 0);
    assert.ok(after.toString("utf8").endsWith(sentinel));
    return `size=${after.length}B, truncated=false, tail byte-for-byte match`;
  });

  await checkAsync("R01-3: 9 MiB (9,437,184 B) throws VmTruncatedEditError, 0 vmFsWrite calls, unchanged SHA-256", async () => {
    writeCallCount = 0;
    const sentinel = `__NAVIS_EOF_SENTINEL_${crypto.randomUUID()}__`;
    const original = makePayload(9 * 1024 * 1024, sentinel);
    const hashBefore = sha256(original);
    files.set("/sessions/s1/outputs/big9m.txt", { isDir: false, buf: Buffer.from(original), mtimeMs: 1000 });
    await assert.rejects(
      () => simulatePiEditLine1("/sessions/s1/outputs/big9m.txt"),
      (err) => err instanceof mod.VmTruncatedEditError && err.code === "VM_EDIT_TRUNCATED_READ",
    );
    assert.equal(writeCallCount, 0);
    const hashAfter = sha256(files.get("/sessions/s1/outputs/big9m.txt").buf);
    assert.equal(hashAfter, hashBefore);
    const roBuf = await mod.readOps.readFile("/sessions/s1/outputs/big9m.txt");
    assert.equal(roBuf.length, 8 * 1024 * 1024);
    return `writes=0, sha256=${hashAfter.slice(0, 12)}... unchanged`;
  });

  await checkAsync("R01-4: directory read throws EISDIR via isDir check", async () => {
    files.set("/sessions/s1/outputs/dir", { isDir: true, mtimeMs: 1000 });
    await assert.rejects(() => mod.readOps.readFile("/sessions/s1/outputs/dir"), /EISDIR/);
    return "isDir=true throws EISDIR";
  });
});

// 3. R04 (P1): sanitizeCredentialFreeProxyUrl & buildMinimalAgentWorkerEnv
await runSuite("SPEC", "R04", "Credentialed Proxy URL Stripping & Minimal Worker Env", async ({ check }) => {
  const block = findFenceContaining(SPEC_FILES.runtime, "export function sanitizeCredentialFreeProxyUrl", "ts");
  const mod = evalExtractedModule(
    block.code,
    {
      utilityProcess: { fork: () => ({}) },
      fullPath: "dummy.js",
      serviceName: "navis-agent-runtime",
    },
    "r04-workerEnv.ts",
  );

  check("R04-1: sanitizeCredentialFreeProxyUrl rejects user:pass@, @, query, hash, bad scheme, whitespace", () => {
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("http://alice:NAVIS_SECRET_1@proxy.corp:8080"), null);
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("https://bob:NAVIS_SECRET_2@proxy.corp:8443"), null);
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("http://user@proxy.corp:8080"), null);
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("http://proxy.corp:8080/foo@bar"), null);
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("http://proxy.corp:8080?token=SECRET"), null);
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("http://proxy.corp:8080#frag"), null);
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("ftp://proxy.corp:21"), null);
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("user:pass@10.0.0.1:1080"), null);
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("http://proxy.corp:8080\nX:1"), null);
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("http://proxy.corp:8080"), "http://proxy.corp:8080");
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("https://proxy.corp:3128/"), "https://proxy.corp:3128");
    assert.equal(mod.sanitizeCredentialFreeProxyUrl("socks5h://10.0.0.5:1080"), "socks5h://10.0.0.5:1080");
    return `source L${block.startLine}-L${block.endLine}`;
  });

  check("R04-2: buildMinimalAgentWorkerEnv strips credentialed proxies (mixed case) & host secrets, keeps safe proxy & loopback NO_PROXY", () => {
    const out = mod.buildMinimalAgentWorkerEnv({
      PATH: "C:\\Windows\\System32",
      NODE_ENV: "production",
      NAVIS_AGENT_ENGINE: "pi",
      ANTHROPIC_API_KEY: "sk-ant-SENTINEL",
      OPENAI_API_KEY: "sk-openai-SENTINEL",
      GEMINI_API_KEY: "AIza-SENTINEL",
      KUBECONFIG: "C:\\Users\\test\\.kube\\config",
      AWS_SECRET_ACCESS_KEY: "aws-SENTINEL",
      HTTP_PROXY: "http://alice:NAVIS_PROXY_SENTINEL_1@proxy.corp:8080",
      https_proxy: "https://bob:NAVIS_PROXY_SENTINEL_2@proxy.corp:8443",
      All_Proxy: "socks5://carol:NAVIS_PROXY_SENTINEL_3@10.0.0.1:1080",
      http_proxy: "http://safe-proxy.internal:3128",
      NO_PROXY: "corp.local, 10.0.0.0/8",
      no_proxy: "127.0.0.1, internal.svc",
    });

    const serialized = JSON.stringify(out);
    assert.equal(serialized.includes("SENTINEL"), false, "Credential sentinel leaked!");
    assert.equal(out.HTTP_PROXY, undefined);
    assert.equal(out.https_proxy, undefined);
    assert.equal(out.All_Proxy, undefined);
    assert.equal(out.ANTHROPIC_API_KEY, undefined);
    assert.equal(out.OPENAI_API_KEY, undefined);
    assert.equal(out.KUBECONFIG, undefined);
    assert.equal(out.http_proxy, "http://safe-proxy.internal:3128");
    assert.equal(out.PATH, "C:\\Windows\\System32");
    assert.equal(out.NAVIS_AGENT_ENGINE, "pi");
    assert.equal(out.NO_PROXY, out.no_proxy);
    const parts = out.NO_PROXY.split(",");
    assert.ok(parts.includes("127.0.0.1"));
    assert.ok(parts.includes("localhost"));
    assert.ok(parts.includes("::1"));
    assert.ok(parts.includes("corp.local"));
    assert.ok(parts.includes("internal.svc"));
    return `0 sentinels leaked, safe proxy preserved, NO_PROXY=${out.NO_PROXY}`;
  });
});

// 4. R05 (P1): normalizePolicyToolName, extractWebFetchOrigin, fetchPublicText (using REAL workspace webFetch.ts publicUrl!)
await runSuite("SPEC", "R05", "WebFetch Alias Normalization, Default Ports & Per-Hop Redirect Auth", async ({ check, checkAsync }) => {
  const block = findFenceContaining(SPEC_FILES.runtime, "export function normalizePolicyToolName", "ts");

  let getImpl = async () => {
    throw new Error("getImpl not set");
  };
  const executableCode = block.code.replace(
    "// ... 既有 2xx、content-type、2 MiB 限额与解码逻辑保持不变 ...",
    "return { url: url.href, status, body: response.body ?? '' };",
  );
  const mod = evalExtractedModule(
    executableCode,
    {
      publicUrl: realWebFetch.publicUrl,
      MAX_REDIRECTS: 5,
      get: (u, sig) => getImpl(u, sig),
    },
    "r05-toolRiskPolicy-webFetch.ts",
  );

  check("R05-1: normalizePolicyToolName & approvalScope unify WebFetch / webfetch & reject :8443", () => {
    assert.equal(mod.normalizePolicyToolName("WebFetch"), "webfetch");
    assert.equal(mod.normalizePolicyToolName("webfetch"), "webfetch");
    assert.equal(mod.normalizePolicyToolName("web_fetch"), "webfetch");
    assert.equal(mod.normalizePolicyToolName("mcp__navis__k8s_scale"), "mcp__navis__k8s_scale");

    assert.equal(mod.extractWebFetchOrigin("https://kubernetes.io/docs"), "https://kubernetes.io");
    assert.equal(mod.extractWebFetchOrigin("https://kubernetes.io:443/docs"), "https://kubernetes.io");
    assert.equal(mod.extractWebFetchOrigin("http://example.com:80/a"), "http://example.com");
    assert.equal(mod.extractWebFetchOrigin("https://docs.example.com:8443/path"), null);
    assert.equal(mod.extractWebFetchOrigin("https://user:pass@example.com/"), null);

    assert.equal(
      mod.approvalScope("WebFetch", { url: "https://kubernetes.io/docs" }),
      mod.approvalScope("webfetch", { url: "https://kubernetes.io:443/other" }),
    );
    assert.equal(
      mod.approvalScope("webfetch", { url: "https://a.example.com:8443/doc" }),
      JSON.stringify(["webfetch", "__invalid__"]),
    );
    return `source L${block.startLine}-L${block.endLine} (real workspace webFetch.ts publicUrl)`;
  });

  await checkAsync("R05-2: :8443 rejected on BOTH initial URL and redirect target (0 requests to :8443)", async () => {
    const requested = [];
    getImpl = async (url) => {
      requested.push(url.href);
      if (url.href === "https://a.example.com/to-8443") {
        return { statusCode: 302, headers: { location: "https://a.example.com:8443/secret" }, destroy() {} };
      }
      return { statusCode: 200, headers: {}, body: "ok", destroy() {} };
    };
    await assert.rejects(
      () => mod.fetchPublicText("https://a.example.com:8443/doc"),
      /仅支持不含凭据的公开 HTTP 或 HTTPS 网页|非默认端口/,
    );
    assert.equal(requested.length, 0);

    await assert.rejects(
      () => mod.fetchPublicText("https://a.example.com/to-8443", { authorizeRedirectHop: async () => {} }),
      /仅支持不含凭据的公开 HTTP 或 HTTPS 网页|非默认端口/,
    );
    assert.deepEqual(requested, ["https://a.example.com/to-8443"]);
    return "0 requests issued to :8443";
  });

  await checkAsync("R05-3: same-origin redirect allowed without calling authorizeRedirectHop", async () => {
    const requested = [];
    let authCalls = 0;
    getImpl = async (url) => {
      requested.push(url.href);
      if (url.pathname === "/1") {
        return { statusCode: 301, headers: { location: "/2" }, destroy() {} };
      }
      return { statusCode: 200, headers: {}, body: "same-origin-ok", destroy() {} };
    };
    const res = await mod.fetchPublicText("https://a.example.com/1", {
      authorizeRedirectHop: async () => {
        authCalls += 1;
      },
    });
    assert.equal(authCalls, 0);
    assert.equal(res.body, "same-origin-ok");
    assert.deepEqual(requested, ["https://a.example.com/1", "https://a.example.com/2"]);
    return "authCalls=0, 2 hops on a.example.com";
  });

  await checkAsync("R05-4: cross-origin redirect denied -> 0 HTTP requests to Origin B", async () => {
    const requested = [];
    const seenHops = [];
    getImpl = async (url) => {
      requested.push(url.href);
      if (url.origin === "https://a.example.com") {
        return { statusCode: 302, headers: { location: "https://b.example.com/target" }, destroy() {} };
      }
      return { statusCode: 200, headers: {}, body: "SHOULD_NOT_BE_REACHED", destroy() {} };
    };
    await assert.rejects(
      () =>
        mod.fetchPublicText("https://a.example.com/1", {
          authorizeRedirectHop: async (hop) => {
            seenHops.push(`${hop.fromUrl.origin}->${hop.toUrl.origin}#${hop.hopIndex}`);
            throw new Error("USER_DENIED_CROSS_ORIGIN");
          },
        }),
      /USER_DENIED_CROSS_ORIGIN/,
    );
    assert.deepEqual(seenHops, ["https://a.example.com->https://b.example.com#1"]);
    assert.equal(requested.filter((u) => u.startsWith("https://b.example.com")).length, 0);
    return "Origin B requests=0 on deny";
  });

  await checkAsync("R05-5: cross-origin redirect approved -> 1 HTTP request to Origin B", async () => {
    const requested = [];
    let authCalls = 0;
    getImpl = async (url) => {
      requested.push(url.href);
      if (url.origin === "https://a.example.com") {
        return { statusCode: 307, headers: { location: "https://b.example.com/ok" }, destroy() {} };
      }
      return { statusCode: 200, headers: {}, body: "origin-b-body", destroy() {} };
    };
    const res = await mod.fetchPublicText("https://a.example.com/1", {
      authorizeRedirectHop: async (hop) => {
        authCalls += 1;
        assert.equal(hop.toUrl.origin, "https://b.example.com");
      },
    });
    assert.equal(authCalls, 1);
    assert.equal(res.body, "origin-b-body");
    assert.equal(requested.filter((u) => u.startsWith("https://b.example.com")).length, 1);
    return "Origin B requests=1 on approve";
  });
}, "REAL_DEP");

// Shared helper to instantiate verbatim createNavisApprovalExtension (used by R06, R06-CE, R06-R4, R03-R4)
function buildR06HarnessFactory(evalOverrides = {}) {
  const r19Block = findFenceContaining(SPEC_FILES.runtime, "export function assertRequiredNavisExtensionsReady", "ts");
  const r05Block = findFenceContaining(SPEC_FILES.runtime, "export function normalizePolicyToolName", "ts");
  const r06Block = findFenceContaining(SPEC_FILES.runtime, "export function createNavisApprovalExtension", "ts");

  const r19Mod = evalExtractedModule(r19Block.code, {}, "r19-dep.ts");
  const r05Mod = evalExtractedModule(
    r05Block.code.replace("// ... 既有 2xx、content-type、2 MiB 限额与解码逻辑保持不变 ...", "return {};"),
    { publicUrl: realWebFetch.publicUrl, MAX_REDIRECTS: 5, get: async () => ({ destroy() {} }) },
    "r05-dep.ts",
  );

  // Detect canonical scope field declared on ChannelBUserDecision's approve branch (supports both decision & allowAlways canonicalization)
  const approveBranchMatch = r06Block.code.match(/action:\s*"approve"[\s\S]*?(?=\|\s*\(|action:\s*"reconfirm")/);
  const approveBranchCode = approveBranchMatch ? approveBranchMatch[0] : "";
  const baseDecisionMatch = r06Block.code.match(/interface\s+ChannelBBaseUserDecision\s*\{[\s\S]*?\}/);
  const baseDecisionCode = baseDecisionMatch ? baseDecisionMatch[0] : "";
  const canonicalUsesAllowAlwaysOnly =
    /\ballowAlways\b/.test(approveBranchCode) &&
    !/\bdecision\b/.test(approveBranchCode) &&
    !/\bdecision\b/.test(baseDecisionCode);

  const makeScopePayload = (kind) => {
    if (canonicalUsesAllowAlwaysOnly) {
      if (kind === "allow_always") return { allowAlways: true };
      if (kind === "allow") return { allowAlways: false };
      return {};
    }
    if (kind === "allow_always") return { decision: "allow_always", approved: true };
    if (kind === "allow") return { decision: "allow", approved: true };
    return {};
  };

  const r06Mod = evalExtractedModule(
    r06Block.code,
    {
      randomUUID: () => crypto.randomUUID(),
      NAVIS_APPROVAL_EXTENSION_NAME: r19Mod.NAVIS_APPROVAL_EXTENSION_NAME,
      approvalScope: r05Mod.approvalScope,
      normalizePolicyToolName: r05Mod.normalizePolicyToolName,
      canAllowAlways: (risk) => risk !== "destructive",
      CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS: new Set(["ask_user", "stop_task"]),
      INTERNAL_AUTO_ALLOW_MCP_TOOLS: new Set(["mcp__cowork__request_cowork_directory"]),
      isMcpTool: (t) => t.startsWith("mcp__"),
      isNavisMcpTool: (t) => t.startsWith("mcp__navis__"),
      isSafeReadOnlyBashCommand: (cmd) => /^ls\b|^cat\b/.test(cmd.trim()),
      SENSITIVE_PATH_PATTERN: /(\.env|\.ssh|\/etc\/shadow)/i,
      evaluateToolRisk: (toolName, input) => {
        const cmd = String(input.command ?? "");
        if (/rm\s+-rf/.test(cmd)) {
          return {
            needsApproval: true,
            kind: "can_use_tool",
            riskLevel: "destructive",
            title: `执行高危命令 ${toolName}`,
            summary: cmd,
            reason: "命中破坏性词法规则 rm -rf",
          };
        }
        return {
          needsApproval: true,
          kind: "can_use_tool",
          riskLevel: "medium",
          title: `执行命令 ${toolName}`,
          summary: cmd,
          reason: "写入/命令需要审批",
        };
      },
      ...evalOverrides,
    },
    "r06-navisApprovalExtension.ts",
  );

  function createHarness(depsOverrides = {}) {
    const events = [];
    const opened = [];
    const updatedWaiter = [];
    const closed = [];
    const audits = [];
    const alwaysAllowed = new Set();
    const denied = new Set();
    const decisionQueue = [];
    let pendingResolve = null;

    const approvalWaiter = {
      openApproval(payload) {
        opened.push(payload);
      },
      updateApproval(id, payload) {
        updatedWaiter.push({ id, payload });
      },
      closeApproval(id) {
        closed.push(id);
      },
      waitNextDecision(_id, _signal) {
        if (decisionQueue.length > 0) {
          return Promise.resolve(decisionQueue.shift());
        }
        return new Promise((resolve) => {
          pendingResolve = resolve;
        });
      },
    };

    const pushDecision = (d) => {
      if (pendingResolve) {
        const r = pendingResolve;
        pendingResolve = null;
        r(d);
      } else {
        decisionQueue.push(d);
      }
    };

    const handle = r19Mod.createApprovalExtensionHandle();
    const expectedGen = handle.beginLoadCycle();
    const ext = r06Mod.createNavisApprovalExtension({
      sessionId: "sess-r06",
      readOnlySession: false,
      approvalHandle: handle,
      getExpectedLoadGeneration: () => expectedGen,
      trustedReadOnlyExternalMcpTools: new Set(),
      getPolicyContext: () => ({ permissionMode: "ask" }),
      getToolAnnotations: () => undefined,
      validateToolInputSchema: (_tool, cand) => {
        if (!cand || typeof cand !== "object" || typeof cand.command !== "string" || !cand.command.trim()) {
          return { ok: false, errors: ["missing required string field 'command'"] };
        }
        return { ok: true, value: cand };
      },
      validateToolPolicyBounds: (_tool, cand) => {
        if (String(cand.command).includes("/etc/shadow")) {
          return { ok: false, reason: "path outside authorized mounts" };
        }
        return { ok: true };
      },
      approvalWaiter,
      alwaysAllowedTools: alwaysAllowed,
      deniedToolCallIds: denied,
      emitEvent: (ev) => events.push(ev),
      onInputMutated: (rec) => audits.push(rec),
      ...depsOverrides,
    });

    let handler = null;
    ext.factory({
      on(eventName, fn) {
        if (eventName === "tool_call") handler = fn;
      },
    });
    assert.equal(handle.isRegistered(expectedGen), true);
    return { handler, events, opened, updatedWaiter, closed, audits, alwaysAllowed, pushDecision };
  }

  return { createHarness, r06Block, r06Mod, makeScopePayload, canonicalUsesAllowAlwaysOnly };
}

// 5. R06 (P1): Versioned Channel B revision/confirmToken/approval.updated verbatim
await runSuite("SPEC", "R06", "Channel B Versioned Revision, approval.updated & Edited Args Guards", async ({ checkAsync }) => {
  const { createHarness, makeScopePayload } = buildR06HarnessFactory();
  const flush = () => new Promise((r) => setTimeout(r, 10));

  await checkAsync("R06-1: risk escalation bumps revision & rejects stale View B revision (0 executions), then valid reconfirm succeeds", async () => {
    const h = createHarness();
    const event = { toolName: "bash", toolCallId: "tc-1", input: { command: "npm test" } };
    let toolExecuted = false;
    const runPromise = h.handler(event, { signal: new AbortController().signal }).then((res) => {
      if (res === undefined) toolExecuted = true;
      return res;
    });
    await flush();
    assert.equal(h.opened.length, 1);
    const initial = h.opened[0];
    assert.equal(initial.revision, 1);
    assert.equal(initial.editableInput, true);

    const ackA1 = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 1,
      confirmToken: initial.confirmToken,
      action: "edit_and_approve",
      ...makeScopePayload("allow"),
      updatedInput: { command: "rm -rf ./dist" },
      ackDecision: (r) => ackA1.push(r),
    });
    await flush();
    assert.equal(toolExecuted, false);
    assert.equal(h.closed.length, 0);
    assert.equal(ackA1[0]?.ok, true);
    const reconfirmEv = h.events.find((e) => e.type === "approval.updated" && e.status === "reconfirm_required");
    assert.ok(reconfirmEv, "Missing approval.updated(reconfirm_required)");
    assert.equal(reconfirmEv.revision, 2);
    assert.notEqual(reconfirmEv.confirmToken, initial.confirmToken);
    assert.equal(reconfirmEv.requiresReconfirmation, true);
    assert.equal(reconfirmEv.editableInput, true, "approval.updated(reconfirm_required) MUST carry editableInput: true!");

    const ackB = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 1,
      confirmToken: initial.confirmToken,
      action: "approve",
      ...makeScopePayload("allow"),
      ackDecision: (r) => ackB.push(r),
    });
    await flush();
    assert.equal(ackB[0]?.ok, false);
    assert.equal(ackB[0]?.errorCode, "stale_revision");
    assert.equal(toolExecuted, false);
    assert.equal(h.events.filter((e) => e.type === "approval.resolved").length, 0);

    const ackAlways = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 2,
      confirmToken: reconfirmEv.confirmToken,
      action: "reconfirm",
      ...makeScopePayload("allow_always"),
      ackDecision: (r) => ackAlways.push(r),
    });
    await flush();
    assert.equal(ackAlways[0]?.ok, false);
    assert.equal(ackAlways[0]?.errorCode, "validation_error");
    assert.equal(toolExecuted, false);

    const ackConfirm = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 2,
      confirmToken: reconfirmEv.confirmToken,
      action: "reconfirm",
      ...makeScopePayload("allow"),
      ackDecision: (r) => ackConfirm.push(r),
    });
    const finalRes = await runPromise;
    assert.equal(finalRes, undefined);
    assert.equal(toolExecuted, true);
    assert.equal(event.input.command, "rm -rf ./dist");
    assert.equal(h.alwaysAllowed.size, 0);
    assert.equal(h.audits.length, 1);
    assert.equal(h.audits[0].reconfirmed, true);
    assert.equal(h.audits[0].finalRevision, 2);
    assert.equal(h.events.filter((e) => e.type === "approval.resolved").length, 1);
    return "rev 1->2, stale rev 1 rejected, reconfirm ok";
  });

  await checkAsync("R06-2: invalid edit emits approval.updated(validation_error) without closing card, then valid resubmit succeeds & edited allow_always forbidden", async () => {
    const h = createHarness();
    const event = { toolName: "bash", toolCallId: "tc-2", input: { command: "npm test" } };
    const runPromise = h.handler(event, { signal: new AbortController().signal });
    await flush();
    const initial = h.opened[0];

    const ackInvalid = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: initial.revision,
      confirmToken: initial.confirmToken,
      action: "edit_and_approve",
      ...makeScopePayload("allow"),
      updatedInput: { command: "" },
      ackDecision: (r) => ackInvalid.push(r),
    });
    await flush();
    assert.equal(ackInvalid[0]?.ok, false);
    assert.equal(ackInvalid[0]?.errorCode, "validation_error");
    assert.equal(h.closed.length, 0);
    assert.equal(h.events.filter((e) => e.type === "approval.resolved").length, 0);
    const valErrEv = h.events.find((e) => e.type === "approval.updated" && e.status === "validation_error");
    assert.ok(valErrEv && valErrEv.validationError);

    const ackEditAlways = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: valErrEv.revision,
      confirmToken: valErrEv.confirmToken,
      action: "edit_and_approve",
      ...makeScopePayload("allow_always"),
      updatedInput: { command: "npm run lint" },
      ackDecision: (r) => ackEditAlways.push(r),
    });
    await flush();
    assert.equal(ackEditAlways[0]?.ok, false);
    assert.equal(ackEditAlways[0]?.errorCode, "validation_error");
    assert.equal(h.alwaysAllowed.size, 0);
    assert.equal(h.closed.length, 0);

    const latestUpdate = [...h.events].reverse().find((e) => e.type === "approval.updated");
    h.pushDecision({
      approvalId: initial.id,
      revision: latestUpdate.revision,
      confirmToken: latestUpdate.confirmToken,
      action: "edit_and_approve",
      ...makeScopePayload("allow"),
      updatedInput: { command: "npm run lint" },
    });
    const res = await runPromise;
    assert.equal(res, undefined);
    assert.equal(event.input.command, "npm run lint");
    assert.equal(h.closed.length, 1);
    assert.equal(h.alwaysAllowed.size, 0);
    assert.equal(h.events.filter((e) => e.type === "approval.resolved" && e.outcome === "approved").length, 1);
    return "validation_error kept card open, allow_always blocked, valid resubmit succeeded";
  });
});

// 6. R09 (P1): ROLE_REQUIRED_TOOLS & assertSubagentActiveTools verbatim
await runSuite("SPEC", "R09", "Subagent Registered Tool Definitions & Origin Assertion (R09-1, R09-2)", async ({ check }) => {
  const block = findFenceContaining(SPEC_FILES.runtime, "export function assertSubagentActiveTools", "ts");
  const cutIdx = block.code.indexOf("export class SubagentAbortedBeforeStartError");
  assert.ok(cutIdx > 0);
  const r09Code = `${block.code.slice(0, cutIdx)}\nexport { NAVIS_TOOL_ORIGIN, ROLE_REQUIRED_TOOLS };`;
  const mod = evalExtractedModule(r09Code, {}, "r09-assertSubagentActiveTools.ts");

  const makeTool = (name, origin, execute = () => {}) => ({
    name,
    execute,
    [mod.NAVIS_TOOL_ORIGIN]: origin,
  });

  const makeSession = (defs) => {
    const map = new Map(defs.map((d) => [d.name, d]));
    return {
      getActiveToolNames: () => [...map.keys()],
      getToolDefinition: (n) => map.get(n),
    };
  };

  check("R09-1 (Astra EXACT): empty expected & empty actual MUST reject", () => {
    const emptySession = makeSession([]);
    assert.throws(
      () => mod.assertSubagentActiveTools(emptySession, [], "Explore", true, "local"),
      /must not be empty|empty/i,
    );
    return "rejected empty expected & actual tool sets";
  });

  check("R09-2 (Astra EXACT): expected VM read vs actual Local read MUST reject", () => {
    const vmReadExec = () => "vm";
    const localReadExec = () => "local";
    const expected = ["read", "ls", "find", "grep", "bash"].map((n) =>
      makeTool(n, "vm", n === "read" ? vmReadExec : () => "vm"),
    );
    const actualDefs = expected.map((d) =>
      d.name === "read" ? makeTool("read", "local", localReadExec) : d,
    );
    const session = makeSession(actualDefs);
    assert.throws(
      () => mod.assertSubagentActiveTools(session, expected, "Explore", true, "vm"),
      /origin mismatch/i,
    );
    return "rejected Local read masquerading as VM read";
  });

  check("R09-2b: spoofed VM origin tag with mismatched execute function reference MUST reject", () => {
    const vmReadExec = () => "vm";
    const builtinFallbackExec = () => "host-builtin";
    const expected = ["read", "ls", "find", "grep", "bash"].map((n) =>
      makeTool(n, "vm", n === "read" ? vmReadExec : () => "vm"),
    );
    const actualDefs = expected.map((d) =>
      d.name === "read" ? makeTool("read", "vm", builtinFallbackExec) : d,
    );
    assert.throws(
      () => mod.assertSubagentActiveTools(makeSession(actualDefs), expected, "Explore", true, "vm"),
      /execute implementation mismatch/i,
    );
    return "rejected mismatched execute reference";
  });

  check("R09-3: valid Explore & General (Local and VM) pass; unexpected write/spawn tools rejected", () => {
    for (const mode of ["local", "vm"]) {
      const exploreTools = mod.ROLE_REQUIRED_TOOLS.Explore.map((n) => makeTool(n, mode, () => mode));
      mod.assertSubagentActiveTools(makeSession(exploreTools), exploreTools, "Explore", true, mode);

      const generalTools = mod.ROLE_REQUIRED_TOOLS.General.map((n) => makeTool(n, mode, () => mode));
      mod.assertSubagentActiveTools(makeSession(generalTools), generalTools, "General", false, mode);
    }

    const exploreWithWrite = [...mod.ROLE_REQUIRED_TOOLS.Explore, "write"].map((n) =>
      makeTool(n, "local", () => "local"),
    );
    assert.throws(
      () => mod.assertSubagentActiveTools(makeSession(exploreWithWrite), exploreWithWrite, "Explore", true, "local"),
      /violated role boundary.*write/i,
    );

    const generalWithTask = [...mod.ROLE_REQUIRED_TOOLS.General, "task"].map((n) =>
      makeTool(n, "local", () => "local"),
    );
    assert.throws(
      () => mod.assertSubagentActiveTools(makeSession(generalWithTask), generalWithTask, "General", false, "local"),
      /violated role boundary.*task/i,
    );
    return "Explore/General Local+VM pass; write & task rejected";
  });
});

// 7. R10 (P1): resolveBranchDisplayLeaf verbatim
await runSuite("SPEC", "R10", "Branch View vs Edit Separation (resolveBranchDisplayLeaf)", async ({ check }) => {
  const block = findFenceContaining(SPEC_FILES.runtime, "export function resolveBranchDisplayLeaf", "ts");
  const mod = evalExtractedModule(block.code, { fs, path, SessionManager: {} }, "r10-piSessionPersistence.ts");

  const entries = [
    { id: "u1", parentId: null, type: "message", message: { role: "user", content: "first" } },
    { id: "a1", parentId: "u1", type: "message", message: { role: "assistant", content: "reply 1" } },
    { id: "u2", parentId: "a1", type: "message", message: { role: "user", content: "follow up" } },
    { id: "a2", parentId: "u2", type: "message", message: { role: "assistant", content: "reply 2" } },
    { id: "u1b", parentId: null, type: "message", message: { role: "user", content: "first edited" } },
    { id: "a1b", parentId: "u1b", type: "message", message: { role: "assistant", content: "reply 1b" } },
    { id: "u_solo", parentId: null, type: "message", message: { role: "user", content: "unanswered" } },
  ];
  const byId = new Map(entries.map((e) => [e.id, e]));
  const sessionManager = {
    getEntry: (id) => byId.get(id),
    getChildren: (id) => entries.filter((e) => e.parentId === id),
  };

  check("R10-1: clicking first user message (parent null) resolves to branch display leaf (never null!)", () => {
    const res = mod.resolveBranchDisplayLeaf(sessionManager, "u1");
    assert.equal(res.displayLeafId, "a2");
    assert.equal(res.useDirectBranch, false);
    assert.notEqual(res.displayLeafId, null);

    const solo = mod.resolveBranchDisplayLeaf(sessionManager, "u_solo");
    assert.equal(solo.displayLeafId, "u_solo");
    assert.equal(solo.useDirectBranch, true);
    assert.notEqual(solo.displayLeafId, null);
    return "u1->a2 (direct=false), u_solo->u_solo (direct=true), never null";
  });

  check("R10-2: clicking edited sibling user branch & assistant reply", () => {
    const sib = mod.resolveBranchDisplayLeaf(sessionManager, "u1b");
    assert.equal(sib.displayLeafId, "a1b");
    assert.equal(sib.useDirectBranch, false);

    const asst = mod.resolveBranchDisplayLeaf(sessionManager, "a1");
    assert.equal(asst.displayLeafId, "a1");
    assert.equal(asst.useDirectBranch, false);

    const pref = mod.resolveBranchDisplayLeaf(sessionManager, "u1", "a1");
    assert.equal(pref.displayLeafId, "a1");
    assert.equal(pref.useDirectBranch, false);
    return "u1b->a1b, a1->a1, preferredDescendant a1->a1";
  });

  check("R10-3: cancelled navigation preserves previous persisted activeLeafId", () => {
    let persistedLeafId = "a2";
    let treeUpdatedCount = 0;
    const simulateNavigate = (targetEntryId, cancelled) => {
      const { displayLeafId, useDirectBranch } = mod.resolveBranchDisplayLeaf(sessionManager, targetEntryId);
      if (!useDirectBranch) {
        const navRes = { cancelled };
        if (navRes.cancelled) return;
      }
      if (displayLeafId) {
        persistedLeafId = displayLeafId;
        treeUpdatedCount += 1;
      }
    };
    simulateNavigate("u1b", true);
    assert.equal(persistedLeafId, "a2");
    assert.equal(treeUpdatedCount, 0);
    simulateNavigate("u1b", false);
    assert.equal(persistedLeafId, "a1b");
    assert.equal(treeUpdatedCount, 1);
    return "cancelled keeps persistedLeafId=a2; non-cancelled persists a1b";
  });
});

// Shared helper to instantiate verbatim dispatchNextQueued host (used by R11, R11-CE & R11-R4)
function buildR11HostModule() {
  const block = findFenceContaining(SPEC_FILES.runtime, "async dispatchNextQueued(", "ts");
  const hasCancelMap = /\bcancelledTurnIds\s*=/.test(block.code);
  const hasStartingAttempt = /\b(?:startingAttempt|activeStartingAttempt)\s*(?::|=)/.test(block.code);
  const hasEmitQueueUpdated = /^\s*(?:private\s+|public\s+|protected\s+)?emitQueueUpdated\s*\(/m.test(block.code);
  const hasEmitSessionTreeUpdated = /^\s*(?:private\s+|public\s+|protected\s+)?emitSessionTreeUpdated\s*\(/m.test(block.code);
  const hasIsUnwinding = /^\s*(?:private\s+|public\s+|protected\s+)?(?:get\s+)?isUnwinding\b/m.test(block.code);
  const hasCanResume = /^\s*(?:private\s+|public\s+|protected\s+)?(?:get\s+)?canResume\b/m.test(block.code);
  const wrappedClass = `
export class TestPiSessionHost {
  dispatchedTurnIds = new Set<string>();
  ${hasCancelMap ? "" : "cancelledTurnIds = new Set<string>();"}
  ${hasStartingAttempt ? "" : "activeStartingAttempt: any = null;"}
  isTurnActive = false;
  activeTurnId: string | null = null;
  startingCancelRequested = false;
  queueEvents: any[] = [];
  turnDoneEvents: any[] = [];
  treeUpdatedEvents: any[] = [];
  emittedDoneTurnIds = new Set<string>();
  promptCalls = 0;
  abortCalls = 0;
  refreshContextCalls = 0;
  promptImpl: (text: string, opts: any) => Promise<void>;
  resolveAttachmentsImpl: (atts?: string[]) => Promise<any[]>;

  // Pi 1.10.0-faithful minimal in-memory SessionManager tree (for R11-R4 leaf rollback + refreshContext)
  _treeEntries = new Map<string, any>();
  _treeSeq = 0;
  _leafId: string | null = null;
  _agentMessages: any[] = [];
  _sessionSubscribers = new Set<(ev: any) => void>();

  sessionManager = {
    getLeafId: () => this._leafId,
    getEntry: (id: string) => this._treeEntries.get(id),
    branch: (id: string) => {
      if (id !== null && id !== undefined && !this._treeEntries.has(id)) {
        throw new Error(\`Unknown branch entry \${id}\`);
      }
      this._leafId = id ?? null;
    },
    resetLeaf: () => {
      this._leafId = null;
    },
    appendMessage: (message: any) => {
      const id = \`e-\${++this._treeSeq}\`;
      this._treeEntries.set(id, { id, parentId: this._leafId, type: "message", message });
      this._leafId = id;
      return id;
    },
    buildSessionProjection: () => {
      const entries: any[] = [];
      const messages: any[] = [];
      let cur = this._leafId ? this._treeEntries.get(this._leafId) : null;
      while (cur) {
        entries.unshift({ sourceEntry: cur, messages: [cur.message] });
        messages.unshift(cur.message);
        cur = cur.parentId ? this._treeEntries.get(cur.parentId) : null;
      }
      return { entries, messages };
    },
    buildSessionContext: () => ({
      messages: this.sessionManager.buildSessionProjection().messages,
    }),
  };

  queue = {
    steering: [] as any[],
    followUp: [] as any[],
    paused: false,
    unwinding: false,
    commitStartedHead(id: string) {
      const idx = this.followUp.findIndex((i) => i.id === id);
      if (idx >= 0) this.followUp.splice(idx, 1);
    },
  };

  session: any = {
    sessionManager: null as any,
    agent: {
      state: {
        get messages() {
          return [] as any[];
        },
        set messages(_v: any[]) {},
      },
      abort: () => {},
    },
    prompt: (text: string, opts: any) => {
      this.promptCalls += 1;
      return this.promptImpl(text, opts);
    },
    steer: async (_text: string, _imgs?: any[]) => {},
    abort: async () => {
      this.abortCalls += 1;
    },
    refreshContext: () => {
      this.refreshContextCalls += 1;
      this._agentMessages = [...this.sessionManager.buildSessionProjection().messages];
    },
    waitForIdle: async () => {},
    subscribe: (fn: (ev: any) => void) => {
      this._sessionSubscribers.add(fn);
      return () => this._sessionSubscribers.delete(fn);
    },
  };

  constructor(promptImpl: any, resolveAttachmentsImpl?: any) {
    this.promptImpl = promptImpl;
    this.resolveAttachmentsImpl = resolveAttachmentsImpl ?? (async (a) => a ?? []);
    this.session.sessionManager = this.sessionManager;
    Object.defineProperty(this.session.agent.state, "messages", {
      get: () => this._agentMessages,
      set: (v) => { this._agentMessages = [...v]; },
      configurable: true,
    });
  }

  emitEvent(ev: any) {
    if (ev?.type === "queue.updated") {
      this.queueEvents.push(structuredClone(ev));
    } else if (ev?.type === "session.tree.updated") {
      this.treeUpdatedEvents.push(structuredClone(ev));
    }
  }

  emit(ev: any) {
    this.emitEvent(ev);
  }

  ${hasEmitSessionTreeUpdated ? "" : `emitSessionTreeUpdated(ev?: any) {
    this.treeUpdatedEvents.push(ev ?? { activeLeafId: this._leafId });
  }`}

  ${hasIsUnwinding ? "" : `get isUnwinding() {
    return Boolean(this.activeStartingAttempt && !this.activeStartingAttempt.settled);
  }`}

  ${hasCanResume ? "" : `get canResume() {
    return !this.isUnwinding && !this.isTurnActive;
  }`}

  ${hasEmitQueueUpdated ? "" : `emitQueueUpdated(extra?: Record<string, unknown>) {
    const unwinding = Boolean(this.activeStartingAttempt && !this.activeStartingAttempt.settled);
    this.queue.unwinding = unwinding;
    this.queueEvents.push({
      steering: structuredClone(this.queue.steering),
      followUp: structuredClone(this.queue.followUp),
      paused: this.queue.paused,
      unwinding,
      canResume: !unwinding && !this.isTurnActive,
      ...(extra ?? {}),
    });
  }`}

  emitTurnDoneOnce(turnId: string, payload: { status: string; error?: string }) {
    if (this.emittedDoneTurnIds.has(turnId)) return;
    this.emittedDoneTurnIds.add(turnId);
    this.turnDoneEvents.push({ turnId, ...payload });
  }

  resolveQueuedAttachments(atts?: string[]) {
    return this.resolveAttachmentsImpl(atts);
  }

  removeQueued(id: string) {
    const item = this.queue.followUp.find((i) => i.id === id);
    if (!item || item.status === "starting") return false;
    this.queue.followUp = this.queue.followUp.filter((i) => i.id !== id);
    if (this.queue.followUp.length === 0) this.queue.paused = false;
    this.emitQueueUpdated();
    return true;
  }

  promoteQueuedToSteer(id: string) {
    if (!this.isTurnActive) return { ok: false, errorCode: "NO_ACTIVE_TURN" };
    const idx = this.queue.followUp.findIndex((i) => i.id === id && i.status === "queued");
    if (idx < 0) return { ok: false, errorCode: "NOT_FOUND" };
    const [item] = this.queue.followUp.splice(idx, 1);
    item.status = "steering";
    this.queue.steering.push(item);
    this.emitQueueUpdated();
    return { ok: true };
  }

${block.code}
}
`;
  return { mod: evalExtractedModule(wrappedClass, {}, "r11-piSessionHost.ts"), block };
}

// 8. R11 (P1): NavisQueueCoordinator pre-start "starting" & recovery
await runSuite("SPEC", "R11", "Pre-Start 'starting' Queue State, Pause Preservation & Recovery", async ({ check, checkAsync }) => {
  const { mod, block } = buildR11HostModule();

  await checkAsync("R11-1: pre-start auth/preflight error keeps head + attachments intact in paused=true & closes turnId idempotently", async () => {
    const host = new mod.TestPiSessionHost(async () => {
      throw new Error("LEASE_EXPIRED_PREFLIGHT");
    });
    host.queue.followUp = [
      { id: "q1", text: "Fix deploy", attachments: ["shot.png", "spec.pdf"], status: "queued" },
      { id: "q2", text: "Run check", attachments: [], status: "queued" },
    ];
    const res = await host.dispatchNextQueued({ expectedItemId: "q1", turnId: "turn-2" });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "failed");
    assert.equal(host.queueEvents[0].followUp[0].status, "starting");
    assert.equal(host.queue.followUp.length, 2);
    assert.equal(host.queue.followUp[0].id, "q1");
    assert.equal(host.queue.followUp[0].status, "queued");
    assert.deepEqual(host.queue.followUp[0].attachments, ["shot.png", "spec.pdf"]);
    assert.equal(host.queue.paused, true);
    assert.equal(host.turnDoneEvents.length, 1);
    assert.equal(host.turnDoneEvents[0].turnId, "turn-2");
    assert.equal(host.turnDoneEvents[0].status, "failed");
    assert.equal(host.turnDoneEvents[0].error, "LEASE_EXPIRED_PREFLIGHT");

    const dup = await host.dispatchNextQueued({ expectedItemId: "q1", turnId: "turn-2" });
    assert.equal(dup.ok, false);
    assert.equal(dup.reason, "DUPLICATE_HANDSHAKE");
    assert.equal(host.promptCalls, 1);

    host.queue.paused = false;
    host.promptImpl = async (_t, opts) => {
      opts.preflightResult("started");
    };
    const resumed = await host.dispatchNextQueued({ expectedItemId: "q1", turnId: "turn-2-resumed" });
    assert.equal(resumed.ok, true);
    assert.equal(host.queue.followUp.length, 1);
    assert.equal(host.queue.followUp[0].id, "q2");
    return `source L${block.startLine}-L${block.endLine}; head+2 attachments preserved, paused=true, 1 turn.done, resume succeeded`;
  });

  await checkAsync("R11-1b: immediate Stop before preflightResult('started') reverts head + attachments & emits turn.done(cancelled)", async () => {
    const host = new mod.TestPiSessionHost(
      async () => {
        throw new Error("should not reach prompt");
      },
      async (atts) => {
        if (typeof host.abortTurn === "function") {
          await host.abortTurn();
        } else {
          host.startingCancelRequested = true;
          host.cancelledTurnIds?.add("turn-stop");
        }
        return atts ?? [];
      },
    );
    host.queue.followUp = [{ id: "q-stop", text: "Queued msg", attachments: ["a.pdf"], status: "queued" }];
    const res = await host.dispatchNextQueued({ expectedItemId: "q-stop", turnId: "turn-stop" });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "cancelled");
    assert.equal(host.promptCalls, 0);
    assert.equal(host.queue.followUp.length, 1);
    assert.equal(host.queue.followUp[0].status, "queued");
    assert.deepEqual([...host.queue.followUp[0].attachments], ["a.pdf"]);
    assert.equal(host.queue.paused, true);
    assert.equal(host.turnDoneEvents.length, 1);
    assert.equal(host.turnDoneEvents[0].turnId, "turn-stop");
    assert.equal(host.turnDoneEvents[0].status, "cancelled");
    return "pre-start Stop reverted head+attachments, paused=true, turn.done(cancelled)";
  });

  await checkAsync("R11-2: confirmed start commits pop ONLY at preflightResult('started'); post-start error does NOT re-queue", async () => {
    const host = new mod.TestPiSessionHost(async (_text, opts) => {
      assert.equal(host.queue.followUp.length, 2);
      assert.equal(host.queue.followUp[0].status, "starting");
      opts.preflightResult("started");
      assert.equal(host.queue.followUp.length, 1);
      throw new Error("MID_STREAM_500");
    });
    host.queue.followUp = [
      { id: "q1", text: "First", attachments: ["a.png"], status: "queued" },
      { id: "q2", text: "Second", attachments: [], status: "queued" },
    ];
    const res = await host.dispatchNextQueued({ expectedItemId: "q1", turnId: "turn-3" });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "POST_START_ERROR");
    assert.equal(host.queue.followUp.length, 1);
    assert.equal(host.queue.followUp[0].id, "q2");
    assert.equal(host.queue.paused, true);
    assert.equal(host.turnDoneEvents.length, 1);
    return "popped at preflightResult('started'), not re-queued on post-start error";
  });

  check("R11-3: deleting 1st item while paused=true preserves pause on 2nd; idle promote_queued_to_steer returns NO_ACTIVE_TURN", () => {
    const host = new mod.TestPiSessionHost(async () => {});
    host.queue.paused = true;
    host.queue.followUp = [
      { id: "q1", text: "First", attachments: [], status: "queued" },
      { id: "q2", text: "Second", attachments: [], status: "queued" },
    ];
    assert.equal(host.removeQueued("q1"), true);
    assert.equal(host.queue.followUp.length, 1);
    assert.equal(host.queue.followUp[0].id, "q2");
    assert.equal(host.queue.paused, true, "Deleting 1st item must preserve paused=true on 2nd!");

    const promoteIdle = host.promoteQueuedToSteer("q2");
    assert.equal(promoteIdle.ok, false);
    assert.equal(promoteIdle.errorCode, "NO_ACTIVE_TURN");
    assert.equal(host.queue.paused, true);
    assert.equal(host.queue.followUp.length, 1);

    assert.equal(host.removeQueued("q2"), true);
    assert.equal(host.queue.followUp.length, 0);
    assert.equal(host.queue.paused, false);
    return "pause preserved on non-last delete; idle promote rejected with NO_ACTIVE_TURN";
  });
});

// 9. R13 (P1): resolveActiveApprovalId verbatim from motion spec
await runSuite("SPEC", "R13", "Approval Shortcut Arbiter (R13-1, R13-2, R13-3 & Keep-Alive)", async ({ check }) => {
  const block = findFenceContaining(SPEC_FILES.motion, "export function resolveActiveApprovalId(", "ts");
  let suppressedMock = false;
  const mod = evalExtractedModule(
    block.code,
    { isShortcutSuppressedTarget: () => suppressedMock },
    "r13-approvalShortcutArbiter.ts",
  );

  const makeMockEl = (chain) => ({
    closest(selector) {
      for (const node of chain) {
        if (selector === "[data-drawer-chrome]" && node.drawerChrome) return node;
        if (selector === "[data-approval-card-id]" && node.cardId) return { getAttribute: () => node.cardId };
        if (selector === "[data-approval-drawer]" && node.inDrawer) return node;
        if (selector === "[data-approval-drawer-body]" && node.inDrawerBody) return node;
      }
      return null;
    },
  });

  const baseInput = () => ({
    activeView: "cowork",
    approvalDrawerOpen: false,
    coworkVisibleApprovalIds: ["A", "B"],
    drawerVisibleApprovalIds: ["A", "B"],
    handoffLockUntil: 0,
    now: 5000,
    editingApprovalInputId: null,
    hasHigherOverlayOpen: false,
    activeElement: null,
  });

  check("R13-1 (Astra EXACT): Cowork [A, B], focus in B -> returns 'B' (explicit & DOM-derived)", () => {
    suppressedMock = false;
    assert.equal(mod.resolveActiveApprovalId({ ...baseInput(), focusedApprovalId: "B" }), "B");
    assert.equal(mod.resolveActiveApprovalId({ ...baseInput(), activeElement: makeMockEl([{ cardId: "B" }]) }), "B");
    assert.equal(mod.resolveActiveApprovalId({ ...baseInput(), focusedApprovalId: null }), "A");
    return `source L${block.startLine}-L${block.endLine}; explicit='B', dom='B', neutral='A'`;
  });

  check("R13-2 (Astra EXACT): SSH drawer [A, B], focus on Close button -> returns null (explicit & DOM-derived)", () => {
    suppressedMock = false;
    assert.equal(
      mod.resolveActiveApprovalId({ ...baseInput(), activeView: "ssh", approvalDrawerOpen: true, focusLocation: "drawer-chrome" }),
      null,
    );
    const domCloseBtn = makeMockEl([{ drawerChrome: true }, { inDrawer: true }]);
    assert.equal(
      mod.resolveActiveApprovalId({ ...baseInput(), activeView: "ssh", approvalDrawerOpen: true, activeElement: domCloseBtn }),
      null,
    );
    const drawerCardB = makeMockEl([{ cardId: "B" }, { inDrawerBody: true }, { inDrawer: true }]);
    assert.equal(
      mod.resolveActiveApprovalId({ ...baseInput(), activeView: "ssh", approvalDrawerOpen: true, activeElement: drawerCardB }),
      "B",
    );
    assert.equal(
      mod.resolveActiveApprovalId({ ...baseInput(), activeView: "ssh", approvalDrawerOpen: true, focusLocation: "drawer-body" }),
      "A",
    );
    return "close button -> null; drawer-card B -> 'B'; drawer-body -> 'A'";
  });

  check("R13-3 (Astra EXACT): A removed while within 220ms handoffLockUntil, B shifts to index 0 -> returns null; after 220ms -> 'B'", () => {
    suppressedMock = false;
    const t0 = 10_000;
    const lockUntil = t0 + mod.APPROVAL_HANDOFF_LOCK_MS;
    assert.equal(mod.APPROVAL_HANDOFF_LOCK_MS, 220);
    assert.equal(
      mod.resolveActiveApprovalId({ ...baseInput(), coworkVisibleApprovalIds: ["B"], handoffLockUntil: lockUntil, now: t0 + 100 }),
      null,
    );
    assert.equal(
      mod.resolveActiveApprovalId({ ...baseInput(), coworkVisibleApprovalIds: ["B"], handoffLockUntil: lockUntil, now: t0 + 219 }),
      null,
    );
    assert.equal(
      mod.resolveActiveApprovalId({ ...baseInput(), coworkVisibleApprovalIds: ["B"], handoffLockUntil: lockUntil, now: t0 + 220 }),
      "B",
    );
    return "t+100=null, t+219=null, t+220='B'";
  });

  check("R13-4: Cowork inactive (Keep-Alive inert) / modal / editing / suppressed surface -> returns null", () => {
    suppressedMock = false;
    assert.equal(mod.resolveActiveApprovalId({ ...baseInput(), activeView: "ssh", approvalDrawerOpen: false }), null);
    assert.equal(mod.resolveActiveApprovalId({ ...baseInput(), activeView: "k8s", approvalDrawerOpen: false }), null);
    assert.equal(mod.resolveActiveApprovalId({ ...baseInput(), hasHigherOverlayOpen: true }), null);
    assert.equal(mod.resolveActiveApprovalId({ ...baseInput(), editingApprovalInputId: "A" }), null);
    suppressedMock = true;
    assert.equal(mod.resolveActiveApprovalId({ ...baseInput() }), null);
    suppressedMock = false;
    return "inactive Keep-Alive, overlay, editing, suppressed all -> null";
  });
});

// 10. R15 (P2): Parse styles/tokens.css specificity & 12-cell cascade + sonner/JumpToLatestPill blur
await runSuite("SPEC", "R15", "CSS Specificity (:where vs reduced-transparency) & Glass Blur Tokens", async ({ check }) => {
  const tokensBlock = findFenceContaining(SPEC_FILES.visual, "Navis Visual Design System v2.0", "css");
  const css = tokensBlock.code;

  function stripCssComments(text) {
    return text.replace(/\/\*[\s\S]*?\*\//g, "");
  }

  function parseCssRules(rawCss) {
    const clean = stripCssComments(rawCss);
    const rules = [];
    let order = 0;

    function parseDecls(body) {
      const decls = [];
      for (const part of body.split(";")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const colon = trimmed.indexOf(":");
        if (colon < 0) continue;
        decls.push({ prop: trimmed.slice(0, colon).trim(), value: trimmed.slice(colon + 1).trim() });
      }
      return decls;
    }

    function walk(str, media = null) {
      let i = 0;
      while (i < str.length) {
        while (i < str.length && /\s/.test(str[i])) i++;
        if (i >= str.length) break;
        const openBrace = str.indexOf("{", i);
        if (openBrace < 0) break;
        const header = str.slice(i, openBrace).trim();
        let depth = 1;
        let j = openBrace + 1;
        while (j < str.length && depth > 0) {
          if (str[j] === "{") depth++;
          else if (str[j] === "}") depth--;
          j++;
        }
        const inner = str.slice(openBrace + 1, j - 1);
        if (header.startsWith("@media")) {
          walk(inner, header.replace(/^@media\s*/, "").trim());
        } else if (!header.startsWith("@")) {
          const decls = parseDecls(inner);
          for (const sel of header.split(",").map((s) => s.trim()).filter(Boolean)) {
            rules.push({ selector: sel, media, decls, order: order++ });
          }
        }
        i = j;
      }
    }
    walk(clean);
    return rules;
  }

  function computeSpecificity(selector) {
    let a = 0, b = 0, c = 0;
    let i = 0;
    const s = selector.trim();
    while (i < s.length) {
      if (/\s/.test(s[i])) { i++; continue; }
      if (s.startsWith(":where(", i)) {
        let depth = 1, j = i + 7;
        while (j < s.length && depth > 0) {
          if (s[j] === "(") depth++;
          else if (s[j] === ")") depth--;
          j++;
        }
        i = j;
        continue;
      }
      if (s.startsWith(":is(", i) || s.startsWith(":not(", i)) {
        const prefixLen = s.startsWith(":is(", i) ? 4 : 5;
        let depth = 1, j = i + prefixLen;
        while (j < s.length && depth > 0) {
          if (s[j] === "(") depth++;
          else if (s[j] === ")") depth--;
          j++;
        }
        const argSpec = computeSpecificity(s.slice(i + prefixLen, j - 1));
        a += argSpec[0]; b += argSpec[1]; c += argSpec[2];
        i = j;
        continue;
      }
      if (s[i] === "#") { a += 1; i++; while (i < s.length && /[\w-]/.test(s[i])) i++; }
      else if (s[i] === ".") { b += 1; i++; while (i < s.length && /[\w-]/.test(s[i])) i++; }
      else if (s[i] === "[") { b += 1; const end = s.indexOf("]", i); i = end >= 0 ? end + 1 : s.length; }
      else if (s[i] === ":") { b += 1; i++; while (i < s.length && /[\w-]/.test(s[i])) i++; }
      else if (/[a-zA-Z]/.test(s[i])) { c += 1; while (i < s.length && /[\w-]/.test(s[i])) i++; }
      else { i++; }
    }
    return [a, b, c];
  }

  function compareSpec(x, y) {
    if (x[0] !== y[0]) return x[0] - y[0];
    if (x[1] !== y[1]) return x[1] - y[1];
    return x[2] - y[2];
  }

  function matchesHtml(selector, state) {
    const norm = selector.replace(/\s+/g, "");
    if (norm === "body") return false;
    const evalCompound = (expr) => {
      for (const m of expr.matchAll(/:not\(([^)]+)\)/g)) {
        if (evalCompound(m[1])) return false;
      }
      const withoutNot = expr.replace(/:not\([^)]+\)/g, "");
      if (withoutNot.includes(".dark") && !state.dark) return false;
      for (const attr of withoutNot.matchAll(/\[([^\]=]+)="([^"]+)"\]/g)) {
        if (state.attrs[attr[1]] !== attr[2]) return false;
      }
      return true;
    };
    const flat = norm.replace(/:where\(([\s\S]+)\)/g, "$1").replace(/:is\(([^)]+)\)/g, "$1");
    return evalCompound(flat);
  }

  const rules = parseCssRules(css);

  check("R15-1: specificity of :root:where(...) is (0,1,0) < reduced-transparency overrides (0,1,1)/(0,2,0)", () => {
    const whereRules = rules.filter((r) => r.selector.includes(":where("));
    assert.equal(whereRules.length, 4, `Expected 4 :root:where(...) material rules, got ${whereRules.length}`);
    for (const r of whereRules) {
      assert.deepEqual(computeSpecificity(r.selector), [0, 1, 0], `Unexpected specificity for ${r.selector}`);
      assert.equal(r.media, "(prefers-reduced-transparency: no-preference)");
    }
    const osReduceRules = rules.filter((r) => r.media === "(prefers-reduced-transparency: reduce)");
    assert.ok(osReduceRules.length >= 2);
    for (const r of osReduceRules) {
      const sp = computeSpecificity(r.selector);
      assert.ok(compareSpec(sp, [0, 1, 0]) > 0, `OS reduce rule ${r.selector} specificity ${sp} not > (0,1,0)`);
    }
    const appReduceRule = rules.find((r) => r.selector === ':root[data-reduce-transparency="true"]');
    assert.ok(appReduceRule);
    assert.deepEqual(computeSpecificity(appReduceRule.selector), [0, 2, 0]);
    return "4 :where rules=(0,1,0); OS reduce=(0,1,1)/(0,2,0); App reduce=(0,2,0)";
  });

  check("R15-2: all 12 cascade cells (Light/Dark x Focused/Unfocused x Normal/OS-reduce/App-reduce) pass for mica & vibrancy", () => {
    const evalState = (state) => {
      const matched = rules.filter((r) => {
        if (r.media === "(prefers-reduced-transparency: no-preference)" && state.osReduce) return false;
        if (r.media === "(prefers-reduced-transparency: reduce)" && !state.osReduce) return false;
        return matchesHtml(r.selector, state);
      });
      const computed = new Map();
      const winners = new Map();
      for (const r of matched) {
        const sp = computeSpecificity(r.selector);
        for (const d of r.decls) {
          const prev = winners.get(d.prop);
          if (!prev || compareSpec(sp, prev.sp) > 0 || (compareSpec(sp, prev.sp) === 0 && r.order >= prev.order)) {
            winners.set(d.prop, { sp, order: r.order });
            computed.set(d.prop, d.value);
          }
        }
      }
      return computed;
    };

    let cellCount = 0;
    for (const material of ["mica", "vibrancy"]) {
      for (const dark of [false, true]) {
        for (const focused of [true, false]) {
          for (const mode of ["normal", "os-reduce", "app-reduce"]) {
            const c = evalState({
              dark,
              osReduce: mode === "os-reduce",
              attrs: {
                "data-window-material": material,
                "data-window-focused": focused ? "true" : "false",
                ...(mode === "app-reduce" ? { "data-reduce-transparency": "true" } : {}),
              },
            });
            const isTranslucentExpected = focused && mode === "normal";
            if (isTranslucentExpected) {
              assert.equal(c.get("background-color"), "transparent");
              assert.match(c.get("--bg-chrome-sidebar"), /\/\s*0\.\d+\)/);
              assert.match(c.get("--bg-chrome-titlebar"), /\/\s*0\.\d+\)/);
              assert.match(c.get("--backdrop-blur-glass"), /^blur\(/);
            } else {
              assert.equal(c.get("background-color"), "var(--bg-canvas)");
              assert.equal(c.get("--bg-chrome-sidebar"), "var(--bg-sidebar)");
              assert.equal(c.get("--bg-chrome-titlebar"), "var(--bg-canvas)");
              if (mode === "os-reduce" || mode === "app-reduce") {
                assert.equal(c.get("--bg-glass"), "var(--bg-elevated)");
                assert.equal(c.get("--backdrop-blur-glass"), "none");
              }
            }
            if (material === "mica") cellCount += 1;
          }
        }
      }
    }
    assert.equal(cellCount, 12);
    return "24 evaluations (12 cells x mica & vibrancy) 100% matched";
  });

  check("R15-3: styles/sonner.css & JumpToLatestPill.tsx use var(--backdrop-blur-glass) with 0 hardcoded blur(", () => {
    const sonnerCss = findFenceContaining(SPEC_FILES.motion, ".navis-sonner-toast", "css");
    const pillTsx = findFenceContaining(SPEC_FILES.motion, "export function JumpToLatestPill", "tsx");
    assert.ok(sonnerCss.code.includes("backdrop-filter: var(--backdrop-blur-glass);"));
    assert.ok(sonnerCss.code.includes("-webkit-backdrop-filter: var(--backdrop-blur-glass);"));
    assert.equal(/blur\(/.test(sonnerCss.code), false, "Hardcoded blur( found in styles/sonner.css!");
    assert.ok(pillTsx.code.includes('backdropFilter: "var(--backdrop-blur-glass)"'));
    assert.ok(pillTsx.code.includes('WebkitBackdropFilter: "var(--backdrop-blur-glass)"'));
    assert.equal(/blur\(/.test(pillTsx.code), false, "Hardcoded blur( found in JumpToLatestPill.tsx!");
    return "0 hardcoded blur( in sonner.css & JumpToLatestPill.tsx";
  }, "STATIC_HYGIENE");
});

// 11. R16 (P2): OKLCH -> sRGB gamut & exact WCAG 2.1 contrast across all 12 pairs
const r16Table = [];
await runSuite("SPEC", "R16", "OKLCH -> sRGB Gamut & Exact WCAG 2.1 Contrast (All 12 Solid Button Pairs)", async ({ check }) => {
  const tokensBlock = findFenceContaining(SPEC_FILES.visual, "Navis Visual Design System v2.0", "css");
  const css = tokensBlock.code;
  const rootStart = css.indexOf(":root {");
  const darkStart = css.indexOf(".dark {");
  const hooksStart = css.indexOf("/* --- Native Electron Window Material Hooks");
  assert.ok(rootStart >= 0 && darkStart > rootStart && hooksStart > darkStart);
  const lightSection = css.slice(rootStart, darkStart);
  const darkSection = css.slice(darkStart, hooksStart);

  function extractTokens(section) {
    const map = new Map();
    for (const m of section.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      const [, name, val] = m;
      const cur = map.get(name) ?? {};
      const v = val.trim();
      if (v.startsWith("#")) cur.hex = v.toUpperCase();
      else if (v.startsWith("oklch(")) cur.oklch = v;
      else cur.other = v;
      map.set(name, cur);
    }
    return map;
  }

  function oklchToLinearSrgb(L, C, Hdeg) {
    const hRad = (Hdeg * Math.PI) / 180;
    const a = C * Math.cos(hRad);
    const b = C * Math.sin(hRad);
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;
    return [
      +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ];
  }
  const linearToSrgbChannel = (c) => {
    const clamped = Math.min(1, Math.max(0, c));
    return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  };
  const srgbChannelToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const hexToLinearRgb = (hex) => {
    const clean = hex.replace("#", "");
    return [0, 2, 4].map((o) => srgbChannelToLinear(parseInt(clean.slice(o, o + 2), 16) / 255));
  };
  const linearRgbToHex = ([r, g, b]) => {
    const toByte = (v) => Math.round(linearToSrgbChannel(v) * 255).toString(16).padStart(2, "0").toUpperCase();
    return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
  };
  const relLum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const contrastRatio = (rgb1, rgb2) => {
    const l1 = relLum(rgb1), l2 = relLum(rgb2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const parseOklch = (str) => {
    const m = str.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/);
    assert.ok(m, `Could not parse oklch: ${str}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };

  const lightTokens = extractTokens(lightSection);
  const darkTokens = extractTokens(darkSection);
  const solidTokenNames = [
    "--accent-solid",
    "--accent-solid-hover",
    "--sem-danger-solid",
    "--sem-danger-solid-hover",
    "--sem-warning-solid",
    "--sem-warning-solid-hover",
  ];

  check("R16-1: all 12 solid white-text button pairs are strictly in sRGB gamut, match Hex, and achieve WCAG 2.1 >= 4.8:1 vs --ink-on-accent", () => {
    let minOklchContrast = Infinity;
    let minHexContrast = Infinity;
    let tightestName = "";

    for (const [themeName, tokens] of [["Light", lightTokens], ["Dark", darkTokens]]) {
      assert.equal(tokens.get("--ink-on-accent")?.other, "var(--ink-inverse)");
      const fgTok = tokens.get("--ink-inverse");
      assert.ok(fgTok?.oklch && fgTok?.hex);
      const fgLinOklch = oklchToLinearSrgb(...parseOklch(fgTok.oklch));
      const fgLinHex = hexToLinearRgb(fgTok.hex);
      assert.equal(linearRgbToHex(fgLinOklch), fgTok.hex, `${themeName} --ink-inverse hex mismatch`);

      for (const name of solidTokenNames) {
        const tok = tokens.get(name);
        assert.ok(tok?.oklch && tok?.hex, `Missing ${themeName} ${name}`);
        const bgLinOklch = oklchToLinearSrgb(...parseOklch(tok.oklch));
        const inGamut = bgLinOklch.every((c) => c >= 0 && c <= 1);
        assert.equal(inGamut, true, `${themeName} ${name} out of sRGB gamut: ${bgLinOklch}`);
        assert.equal(linearRgbToHex(bgLinOklch), tok.hex, `${themeName} ${name} hex mismatch`);
        const crOklch = contrastRatio(fgLinOklch, bgLinOklch);
        const crHex = contrastRatio(fgLinHex, hexToLinearRgb(tok.hex));
        r16Table.push({ theme: themeName, token: name, oklch: tok.oklch, hex: tok.hex, crOklch: crOklch.toFixed(2), crHex: crHex.toFixed(2), inGamut });
        if (crOklch < minOklchContrast) { minOklchContrast = crOklch; tightestName = `${themeName} ${name} (${tok.hex})`; }
        if (crHex < minHexContrast) minHexContrast = crHex;
        assert.ok(crOklch >= 4.8, `${themeName} ${name} OKLCH contrast ${crOklch.toFixed(2)} < 4.8`);
        assert.ok(crHex >= 4.8, `${themeName} ${name} Hex contrast ${crHex.toFixed(2)} < 4.8`);
      }
    }
    assert.equal(r16Table.length, 12);
    return `12/12 in-gamut & hex-exact; min OKLCH=${minOklchContrast.toFixed(2)}:1, min Hex=${minHexContrast.toFixed(2)}:1 (${tightestName})`;
  });
});

// Shared helper to instantiate verbatim PiSubagentOrchestrator (used by R20/R21, R21-CE, R22-CE)
function buildSubagentOrchestratorHarness(overrides = {}) {
  const r21Block = findFenceContaining(SPEC_FILES.runtime, "export class PiSubagentOrchestrator", "ts");
  const r19Block = findFenceContaining(SPEC_FILES.runtime, "export function assertRequiredNavisExtensionsReady", "ts");
  const r19Mod = evalExtractedModule(r19Block.code, {}, "r19-for-subagent.ts");

  const state = {
    activeSlots: 0,
    maxSlots: overrides.maxSlots ?? 4,
    openMcpClients: 0,
    activeLeases: new Set(),
    leasesByScope: new Map(),
    createdSessions: 0,
    disposedSessions: 0,
    modelPromptCalls: 0,
    modelManagersOpen: 0,
    revocationAttempts: [],
    revocationFailuresLogged: [],
    emittedEvents: [],
    scenario: "ok",
    promptBehavior: overrides.promptBehavior ?? null,
    getLastAssistantTextImpl: overrides.getLastAssistantTextImpl ?? (() => "Subagent OK"),
    resolveRoleEndpointImpl: overrides.resolveRoleEndpointImpl ?? null,
    revokeLeasesImpl: overrides.revokeLeasesImpl ?? null,
  };

  class MockDefaultResourceLoader {
    constructor(opts) {
      this.opts = opts;
    }
    async reload() {
      if (state.scenario === "mid-init-cancel") {
        await new Promise((r) => setTimeout(r, 15));
      }
      if (state.scenario !== "ext-load-fail") {
        for (const ext of this.opts.extensionFactories || []) {
          ext.factory({ on() {} });
        }
      }
    }
  }

  const r21Mod = evalExtractedModule(
    r21Block.code,
    {
      randomUUID: () => crypto.randomUUID(),
      READ_ONLY_SUBAGENT_ROLES: new Set(["Explore", "Plan", "Review"]),
      nowIso: () => new Date().toISOString(),
      createScopedLeaseModelManager: async (scope) => {
        state.modelManagersOpen += 1;
        const trackedTokens = new Set();
        return {
          taskScope: scope,
          upsertLeasedEndpoint: async (ep) => {
            if (ep?.leaseToken && ep.leaseToken !== "navis-local-no-key") trackedTokens.add(ep.leaseToken);
            return { id: ep.model };
          },
          rotateLeaseToken: async (_profileId, newTok) => {
            if (newTok && newTok !== "navis-local-no-key") trackedTokens.add(newTok);
          },
          getIssuedLeaseTokens: () => [...trackedTokens],
          getRuntime: () => ({}),
          dispose: async () => {
            state.modelManagersOpen -= 1;
          },
        };
      },
      createApprovalExtensionHandle: r19Mod.createApprovalExtensionHandle,
      NAVIS_APPROVAL_EXTENSION_NAME: r19Mod.NAVIS_APPROVAL_EXTENSION_NAME,
      assertRequiredNavisExtensionsReady: r19Mod.assertRequiredNavisExtensionsReady,
      DefaultResourceLoader: MockDefaultResourceLoader,
      buildSubagentSystemPrompt: () => "sys",
      createNavisApprovalExtension: (deps) => ({
        name: r19Mod.NAVIS_APPROVAL_EXTENSION_NAME,
        factory: (pi) => {
          pi.on("tool_call", async () => undefined);
          deps.approvalHandle.markRegistered(deps.getExpectedLoadGeneration());
        },
      }),
      SessionManager: { inMemory: () => ({}) },
      mapPiThinkingToNavisEffort: () => "low",
      summarizeToolArg: () => "",
      createAgentSession: async (createOpts) => {
        const { customTools } = createOpts;
        state.createdSessions += 1;
        const map = new Map(customTools.map((t) => [t.name, t]));
        const extErr = state.scenario === "ext-load-fail" ? [{ path: "<inline:navis-approval>", error: "boom" }] : [];
        const subscribers = new Set();
        const defaultEmit = (ev) => {
          for (const s of subscribers) s(ev);
        };
        if (overrides.createAgentSessionImpl) {
          return overrides.createAgentSessionImpl({ createOpts, state, map, extErr, subscribers, emit: defaultEmit });
        }
        const session = {
          agent: {
            finishTurn: async () => undefined,
            abort: () => {},
            state: { messages: [] },
          },
          extensionRunner: { hasHandlers: () => state.scenario !== "ext-load-fail" },
          getActiveToolNames: () => (state.scenario === "tool-assert-fail" ? [] : [...map.keys()]),
          getToolDefinition: (n) => map.get(n),
          subscribe: (fn) => {
            subscribers.add(fn);
            return () => subscribers.delete(fn);
          },
          prompt: async (promptText, opts) => {
            state.modelPromptCalls += 1;
            if (state.promptBehavior) {
              await state.promptBehavior({
                promptText,
                opts,
                session,
                emit: defaultEmit,
              });
            } else {
              opts?.preflightResult?.("started");
              defaultEmit({
                type: "message_end",
                message: {
                  role: "assistant",
                  provider: "anthropic",
                  model: "claude-sonnet-4",
                  stopReason: "stop",
                  content: [{ type: "text", text: state.getLastAssistantTextImpl() }],
                  usage: { totalTokens: 20, cost: { total: 0 } },
                },
              });
            }
          },
          getLastAssistantText: () => state.getLastAssistantTextImpl(),
          abort: async () => {},
          waitForIdle: async () => {},
          refreshContext: () => {},
          dispose: () => {
            state.disposedSessions += 1;
          },
        };
        return {
          session,
          extensionsResult: {
            errors: extErr,
            extensions:
              state.scenario === "ext-load-fail"
                ? []
                : [{ path: "<inline:navis-approval>", handlers: new Map([["tool_call", [() => {}]]]) }],
          },
        };
      },
    },
    "r21-piSubagentOrchestrator.ts",
  );

  const orch = new r21Mod.PiSubagentOrchestrator();
  const NAVIS_TOOL_ORIGIN_SYM = Symbol.for("navis.controlledToolOrigin");
  const trackLease = (scope, tok) => {
    state.activeLeases.add(tok);
    if (!state.leasesByScope.has(scope)) state.leasesByScope.set(scope, new Set());
    state.leasesByScope.get(scope).add(tok);
  };
  const revokeScopeOrTokens = async (arg1, arg2) => {
    state.revocationAttempts.push({ arg1, arg2 });
    if (state.revokeLeasesImpl) {
      return state.revokeLeasesImpl(arg1, arg2);
    }
    if (typeof arg1 === "string") {
      const set = state.leasesByScope.get(arg1);
      if (set) {
        for (const t of set) state.activeLeases.delete(t);
        state.leasesByScope.delete(arg1);
      }
      if (Array.isArray(arg2)) {
        for (const t of arg2) state.activeLeases.delete(t);
      }
    } else if (Array.isArray(arg1)) {
      for (const t of arg1) state.activeLeases.delete(t);
    } else if (arg1 && typeof arg1 === "object") {
      if (arg1.taskScope) {
        const set = state.leasesByScope.get(arg1.taskScope);
        if (set) {
          for (const t of set) state.activeLeases.delete(t);
          state.leasesByScope.delete(arg1.taskScope);
        }
      }
      if (Array.isArray(arg1.tokens)) {
        for (const t of arg1.tokens) state.activeLeases.delete(t);
      }
    }
  };

  Object.assign(orch, {
    sessionId: "parent-sess",
    maxSteps: 25,
    backend: { rootDir: "/ws", mode: "local" },
    ephemeralAgentDir: "/tmp/pi",
    trustedReadOnlyExternalMcpTools: new Set(),
    parentApprovalWaiter: {},
    alwaysAllowedTools: new Set(),
    deniedToolCallIds: new Set(),
    inMemorySettingsManager: {},
    stoppedTaskIds: new Set(),
    getBaseSystemPrompt: () => "base",
    getPolicyContext: () => ({}),
    validateToolInputSchema: () => ({ ok: true, value: {} }),
    validateToolPolicyBounds: () => ({ ok: true }),
    recordParentUsage: () => {},
    emit: (ev) => state.emittedEvents.push(ev),
    onLeaseRevocationFailed: (info) => state.revocationFailuresLogged.push(info),
    scheduleLeaseRevocationRetry: (info) => state.revocationFailuresLogged.push(info),
    acquireSlot: async () => {
      if (state.activeSlots >= state.maxSlots) {
        throw new Error("SLOT_EXHAUSTED_DEADLOCK");
      }
      state.activeSlots += 1;
    },
    releaseSlot: () => {
      state.activeSlots -= 1;
    },
    resolveRoleEndpoint: async (role, opts) => {
      if (state.resolveRoleEndpointImpl) {
        return state.resolveRoleEndpointImpl(role, opts, trackLease);
      }
      if (state.scenario === "lease-fail") throw new Error("LEASE_ACQUIRE_FAILED");
      const mTok = `m-${opts.taskScope}`;
      const mcpTok = `mcp-${opts.taskScope}`;
      trackLease(opts.taskScope, mTok);
      trackLease(opts.taskScope, mcpTok);
      return {
        endpoint: { provider: "anthropic", model: "claude-sonnet-4", leaseToken: mTok },
        mcpEndpoint: { url: "http://127.0.0.1:9000/mcp", token: mcpTok },
        thinkingLevel: "low",
      };
    },
    mcpBridge: {
      getToolAnnotations: () => undefined,
      createScopedNavisClient: async () => {
        state.openMcpClients += 1;
        return {
          close: async () => {
            state.openMcpClients -= 1;
          },
        };
      },
    },
    revokeLeases: revokeScopeOrTokens,
    revokeTaskScopeLeases: revokeScopeOrTokens,
    revokeScopeLeases: revokeScopeOrTokens,
    buildSubagentToolDefinitions: (opts = {}) => {
      const names =
        opts?.role === "General"
          ? ["read", "write", "edit", "ls", "find", "grep", "bash"]
          : ["read", "ls", "find", "grep", "bash"];
      return names.map((n) => ({
        name: n,
        execute: () => "local",
        [NAVIS_TOOL_ORIGIN_SYM]: "local",
      }));
    },
  });

  return { orch, r21Mod, r21Block, state, trackLease };
}

// 12. R20 & R21 (P1): Isolated ModelRuntime + Immediate try/finally Slot Cleanup
await runSuite("SPEC", "R20 & R21", "Per-Task Isolated ModelRuntime & Immediate try/finally Subagent Cleanup", async ({ checkAsync }) => {
  const r20Block = findFenceContaining(SPEC_FILES.runtime, "export async function createScopedLeaseModelManager", "ts");

  class MockInMemoryCredentialStore {
    keys = new Map();
    set(id, key) { this.keys.set(id, key); }
    delete(id) { this.keys.delete(id); }
    get(id) { return this.keys.get(id); }
  }

  class MockModelRuntime {
    constructor(credentials) {
      this.credentials = credentials;
      this.providers = new Map();
    }
    static async create(opts) {
      assert.equal(opts.modelsPath, null);
      assert.equal(opts.allowModelNetwork, false);
      return new MockModelRuntime(opts.credentials);
    }
    registerProvider(providerId, cfg) { this.providers.set(providerId, structuredClone(cfg)); }
    unregisterProvider(providerId) { this.providers.delete(providerId); }
    async setRuntimeApiKey(providerId, key) { this.credentials.set(providerId, key); }
    async removeRuntimeApiKey(providerId) { this.credentials.delete(providerId); }
    getPhysicalModel(providerId, modelId) {
      const p = this.providers.get(providerId);
      if (!p) return undefined;
      const m = p.models.find((x) => x.id === modelId);
      return m ? { ...m, provider: providerId, headers: p.headers } : undefined;
    }
    prepareRequest(providerId, modelId) {
      const p = this.providers.get(providerId);
      if (!p) throw new Error(`Provider ${providerId} missing`);
      const apiKey = this.credentials.get(providerId);
      if (!apiKey) throw new Error(`Credential missing for ${providerId}`);
      return { modelId, headers: { ...p.headers }, apiKey };
    }
  }

  const r20Mod = evalExtractedModule(
    r20Block.code,
    {
      InMemoryCredentialStore: MockInMemoryCredentialStore,
      ModelRuntime: MockModelRuntime,
      mapNavisProtocolToPiApi: () => "anthropic-messages",
      normalizeBaseUrlForPiApi: (_api, url) => url,
      buildPiCompatConfig: () => ({}),
      resolveSupportsReasoning: () => true,
      buildThinkingLevelMap: () => ({}),
      resolveInputModalities: () => ["text", "image"],
      resolveCatalogCostRates: () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
      resolveMaxContextSize: () => 200_000,
      resolveDefaultMaxOutputTokens: () => 16384,
    },
    "r20-piModelBridge.ts",
  );

  await checkAsync("R20: 2 concurrent same-profile tasks remain isolated when task 1 rotates/revokes/disposes", async () => {
    const mgr1 = await r20Mod.createScopedLeaseModelManager("sess-1:sub-1");
    const mgr2 = await r20Mod.createScopedLeaseModelManager("sess-1:sub-2");
    assert.notEqual(mgr1.getRuntime(), mgr2.getRuntime());

    const ep1 = {
      profileId: "prof-shared",
      provider: "anthropic",
      protocol: "anthropic",
      model: "claude-sonnet-4",
      proxyBaseUrl: "http://127.0.0.1:9000/proxy/prof-shared",
      leaseToken: "lease-token-task-1",
    };
    const ep2 = { ...ep1, leaseToken: "lease-token-task-2" };

    await mgr1.upsertLeasedEndpoint(ep1);
    await mgr2.upsertLeasedEndpoint(ep2);

    const req1Before = mgr1.getRuntime().prepareRequest("navis:prof-shared", "claude-sonnet-4");
    const req2Before = mgr2.getRuntime().prepareRequest("navis:prof-shared", "claude-sonnet-4");
    assert.equal(req1Before.apiKey, "lease-token-task-1");
    assert.equal(req1Before.headers["X-Navis-Session-Id"], "sess-1:sub-1");
    assert.equal(req2Before.apiKey, "lease-token-task-2");
    assert.equal(req2Before.headers["X-Navis-Session-Id"], "sess-1:sub-2");

    await mgr1.rotateLeaseToken("prof-shared", "lease-token-task-1-rotated");
    assert.equal(mgr1.getRuntime().prepareRequest("navis:prof-shared", "claude-sonnet-4").apiKey, "lease-token-task-1-rotated");
    assert.equal(mgr2.getRuntime().prepareRequest("navis:prof-shared", "claude-sonnet-4").apiKey, "lease-token-task-2");

    await mgr1.dispose();
    assert.throws(() => mgr1.getRuntime(), /disposed/);

    const req2After = mgr2.getRuntime().prepareRequest("navis:prof-shared", "claude-sonnet-4");
    assert.equal(req2After.apiKey, "lease-token-task-2");
    assert.equal(req2After.headers["X-Navis-Session-Id"], "sess-1:sub-2");
    await mgr2.dispose();
    return `source L${r20Block.startLine}-L${r20Block.endLine}; task 2 unaffected by task 1 rotate & dispose`;
  });

  await checkAsync("R21: 4 consecutive init failures at cap 4 leak 0 slots/clients/leases/sessions/turns, 5th task succeeds", async () => {
    const { orch, r21Mod, state } = buildSubagentOrchestratorHarness();

    state.scenario = "lease-fail";
    await assert.rejects(() => orch.runSubagent({ role: "Explore", description: "f1", prompt: "hi" }), /LEASE_ACQUIRE_FAILED/);

    state.scenario = "ext-load-fail";
    await assert.rejects(() => orch.runSubagent({ role: "Explore", description: "f2", prompt: "hi" }), /Fail-closed abort/);

    state.scenario = "tool-assert-fail";
    await assert.rejects(() => orch.runSubagent({ role: "Explore", description: "f3", prompt: "hi" }), /empty/);

    state.scenario = "mid-init-cancel";
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 5);
    await assert.rejects(
      () => orch.runSubagent({ role: "Explore", description: "f4", prompt: "hi", signal: ac.signal }),
      (err) => err instanceof r21Mod.SubagentAbortedBeforeStartError,
    );

    assert.equal(state.activeSlots, 0, `Leaked slots: ${state.activeSlots}`);
    assert.equal(state.openMcpClients, 0, `Leaked MCP clients: ${state.openMcpClients}`);
    assert.equal(state.activeLeases.size, 0, `Leaked leases: ${state.activeLeases.size}`);
    assert.equal(state.modelManagersOpen, 0, `Leaked ModelRuntimes: ${state.modelManagersOpen}`);
    assert.equal(state.disposedSessions, state.createdSessions, "Leaked childSession");
    assert.equal(state.modelPromptCalls, 0, "Model invoked despite init failure!");
    assert.equal(state.emittedEvents.filter((e) => e.type === "subagent.done").length, 0);

    state.scenario = "ok";
    const res5 = await orch.runSubagent({ role: "Explore", description: "task5", prompt: "run" });
    assert.equal(res5.status, "done");
    assert.equal(res5.summary, "Subagent OK");
    assert.equal(state.modelPromptCalls, 1);
    assert.equal(state.activeSlots, 0);
    assert.equal(state.openMcpClients, 0);
    assert.equal(state.activeLeases.size, 0);
    assert.equal(state.emittedEvents.filter((e) => e.type === "subagent.done").length, 1);
    return `4 failures -> 0 leaked slots/clients/leases/turns; 5th task status=${res5.status}`;
  });
});

// 12b. Bonus Verbatim Checks: R07 (piMcpBridge.ts) & R12 (lib/feedback/toast.ts)
await runSuite("SPEC", "R07 & R12", "Verbatim piMcpBridge (_meta & R03 sentinel guard) & navisToast Rich Error/Single-Shot", async ({ checkAsync }) => {
  const mcpBlock = findFenceContaining(SPEC_FILES.runtime, "export async function createNavisOpsMcpClient", "ts");
  const connected = [];
  class MockMcpClient {
    constructor(opts) { this.opts = opts; }
    async connect(transport) {
      this.transport = transport;
      connected.push({ clientOpts: this.opts, transportOpts: transport.opts });
    }
  }
  class MockStreamableHttpTransport {
    constructor(opts) { this.opts = opts; }
  }
  const mcpMod = evalExtractedModule(
    mcpBlock.code,
    {
      randomUUID: () => crypto.randomUUID(),
      McpClient: MockMcpClient,
      STATELESS_PROTOCOL_VERSION: "2026-07-28",
      StreamableHttpTransport: MockStreamableHttpTransport,
    },
    "r07-piMcpBridge.ts",
  );

  await checkAsync("R07/R03: createNavisOpsMcpClient rejects 'navis-local-no-key' sentinel & pins protocol 2026-07-28; callNavisOpsMcpTool injects _meta & validates result", async () => {
    await assert.rejects(
      () =>
        mcpMod.createNavisOpsMcpClient({
          mcpUrl: "http://127.0.0.1:9000/mcp",
          mcpLeaseToken: "navis-local-no-key",
          taskScope: "sess-1:sub-1",
          loopbackFetch: async () => ({}),
        }),
      /real ops-daemon lease token/i,
    );

    await mcpMod.createNavisOpsMcpClient({
      mcpUrl: "http://127.0.0.1:9000/mcp",
      mcpLeaseToken: "real-256bit-mcp-lease",
      taskScope: "sess-1:sub-1",
      loopbackFetch: async () => ({}),
    });
    assert.equal(connected[0].clientOpts.protocol, "2026-07-28");
    assert.equal(connected[0].clientOpts.requestTimeoutMs, 360_000);
    assert.equal(connected[0].transportOpts.openGetStream, false);
    assert.equal(connected[0].transportOpts.headers["X-Navis-Session-Id"], "sess-1:sub-1");

    const reqCalls = [];
    const fallbackCancelled = [];
    const ac = new AbortController();
    const res = await mcpMod.callNavisOpsMcpTool({
      client: {
        async request(method, params, opts) {
          reqCalls.push({ method, params, opts });
          return { content: [{ type: "text", text: "ok" }], isError: false };
        },
      },
      toolName: "k8s_scale",
      args: { replicas: 3 },
      toolCallId: "tc-scale-1",
      taskScope: "sess-1:sub-1",
      signal: ac.signal,
      onAbortFallbackCancel: (arg) => fallbackCancelled.push(arg),
    });
    assert.equal(reqCalls[0].method, "tools/call");
    assert.equal(reqCalls[0].params._meta.navisToolCallId, "tc-scale-1");
    assert.equal(res.content[0].text, "ok");

    await assert.rejects(
      () =>
        mcpMod.callNavisOpsMcpTool({
          client: { async request() { return { broken: true }; } },
          toolName: "k8s_scale",
          toolCallId: "tc-scale-2",
          taskScope: "sess-1:sub-1",
        }),
      /missing content array|content/i,
    );

    const ac2 = new AbortController();
    await assert.rejects(() =>
      mcpMod.callNavisOpsMcpTool({
        client: {
          request(_m, _p, opts) {
            return new Promise((_res, rej) => {
              opts.signal.addEventListener("abort", () => rej(new Error("ABORTED")));
              ac2.abort();
            });
          },
        },
        toolName: "k8s_scale",
        toolCallId: "tc-cancel-1",
        taskScope: "sess-1:sub-1",
        signal: ac2.signal,
        onAbortFallbackCancel: (arg) => fallbackCancelled.push(arg),
      }),
    );
    assert.equal(fallbackCancelled.length, 1);
    return `source L${mcpBlock.startLine}-L${mcpBlock.endLine}; sentinel rejected, 2026-07-28 pinned, _meta injected`;
  });

  const toastBlock = findFenceContaining(SPEC_FILES.motion, "export const navisToast =", "ts");
  const sonnerCalls = [];
  const mockToast = {
    success: (title, opts) => { sonnerCalls.push({ kind: "success", title, opts }); return opts?.id ?? "1"; },
    info: (title, opts) => { sonnerCalls.push({ kind: "info", title, opts }); return opts?.id ?? "2"; },
    warning: (title, opts) => { sonnerCalls.push({ kind: "warning", title, opts }); return opts?.id ?? "3"; },
    error: (title, opts) => { sonnerCalls.push({ kind: "error", title, opts }); return opts?.id ?? "4"; },
    loading: (title, opts) => { sonnerCalls.push({ kind: "loading", title, opts }); return opts?.id ?? "5"; },
    promise: (p, cfg) => { sonnerCalls.push({ kind: "promise", p, cfg }); return cfg; },
    dismiss: (id) => { sonnerCalls.push({ kind: "dismiss", id }); },
  };
  const toastMod = evalExtractedModule(toastBlock.code, { toast: mockToast }, "r12-toast.ts");

  await checkAsync("R12: navisToast.promise & runAsync preserve description, persistent Infinity duration, single-shot AI 诊断 action & assertive SR announcements", async () => {
    const announcements = [];
    const unsub = toastMod.subscribeAssertiveToast((a) => announcements.push(a));

    toastMod.navisToast.success("缓存已刷新");
    assert.equal(announcements.length, 0);

    let diagCount = 0;
    const promiseCfg = toastMod.navisToast.promise(Promise.resolve(), {
      id: "navis:k8s:op:1",
      loading: "正在排空...",
      success: "完成",
      error: (err) => ({
        title: "节点排空失败",
        description: String(err),
        action: { label: "AI 诊断", onClick: () => { diagCount += 1; } },
      }),
    });
    const errOut = promiseCfg.error("PDB_BLOCKED (429)");
    assert.equal(errOut.message, "节点排空失败");
    assert.equal(errOut.description, "PDB_BLOCKED (429)");
    assert.equal(errOut.duration, Number.POSITIVE_INFINITY);
    assert.equal(errOut.action.label, "AI 诊断");
    errOut.action.onClick();
    errOut.action.onClick();
    assert.equal(diagCount, 1);
    assert.equal(announcements.length, 1);
    assert.ok(announcements[0].text.includes("节点排空失败"));

    let runAsyncDiag = 0;
    await assert.rejects(() =>
      toastMod.navisToast.runAsync(
        "navis:k8s:apply:1",
        "正在应用...",
        async () => { throw new Error("CONFLICT 409"); },
        {
          onSuccess: () => ({ title: "ok" }),
          onError: (e) => ({
            title: "Apply 失败",
            opts: {
              description: e.message,
              action: { label: "AI 诊断", onClick: () => { runAsyncDiag += 1; } },
            },
          }),
        },
      ),
    );
    const errCall = [...sonnerCalls].reverse().find((c) => c.kind === "error");
    assert.equal(errCall.title, "Apply 失败");
    assert.equal(errCall.opts.description, "CONFLICT 409");
    assert.equal(errCall.opts.duration, Number.POSITIVE_INFINITY);
    errCall.opts.action.onClick();
    errCall.opts.action.onClick();
    assert.equal(runAsyncDiag, 1);
    assert.equal(announcements.length, 2);
    unsub();
    return `source L${toastBlock.startLine}-L${toastBlock.endLine}; promise & runAsync rich error + single-shot + assertive verified`;
  });
});

// ===========================================================================
// PART B: ALL 9 ROUND 3 COUNTEREXAMPLE SUITES (TARGETING ASTRA ROUND 3)
// ===========================================================================

// ---------------------------------------------------------------------------
// R06-CE: Channel B Discriminated Union & confirmToken Enforcement
// ---------------------------------------------------------------------------
await runSuite("R3_CE", "R06-CE", "Channel B Discriminated Union, Mandatory confirmToken & Payload Contradiction Guards", async ({ check, checkAsync }) => {
  const { createHarness, r06Block, makeScopePayload } = buildR06HarnessFactory();
  const flush = () => new Promise((r) => setTimeout(r, 10));

  await checkAsync("R06-CE-a: post-escalation approval missing confirmToken & action (even with rev=2, approved=true, decision='allow') MUST reject", async () => {
    const h = createHarness();
    const event = { toolName: "bash", toolCallId: "tc-ce-a", input: { command: "npm test" } };
    let toolExecuted = false;
    const runPromise = h.handler(event, { signal: new AbortController().signal }).then((res) => {
      if (res === undefined) toolExecuted = true;
      return res;
    });
    await flush();
    const initial = h.opened[0];

    // Escalate rev 1 -> 2
    h.pushDecision({
      approvalId: initial.id,
      revision: 1,
      confirmToken: initial.confirmToken,
      action: "edit_and_approve",
      ...makeScopePayload("allow"),
      updatedInput: { command: "rm -rf ./dist" },
    });
    await flush();
    const reconfirmEv = h.events.find((e) => e.type === "approval.updated" && e.status === "reconfirm_required");
    assert.ok(reconfirmEv && reconfirmEv.revision === 2);

    // Astra Round 3 exact counterexample: omit BOTH confirmToken and action while keeping rev=2, approved=true, decision="allow"
    const ackOmitBoth = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 2,
      approved: true,
      decision: "allow",
      ackDecision: (r) => ackOmitBoth.push(r),
    });
    await flush();
    assert.equal(toolExecuted, false, "COUNTEREXAMPLE HIT: missing confirmToken & action bypassed reconfirmation and executed tool!");
    assert.equal(h.audits.some((a) => a.reconfirmed), false, "COUNTEREXAMPLE HIT: reconfirmed=true without confirmToken/action!");
    assert.equal(ackOmitBoth[0]?.ok, false, "Missing confirmToken & action must return ack ok=false");
    assert.equal(h.events.filter((e) => e.type === "approval.resolved").length, 0);

    // Also omit ONLY confirmToken with explicit action="reconfirm"
    const ackOmitTok = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 2,
      action: "reconfirm",
      approved: true,
      decision: "allow",
      ackDecision: (r) => ackOmitTok.push(r),
    });
    await flush();
    assert.equal(toolExecuted, false, "Missing confirmToken with action='reconfirm' must NOT execute tool");
    assert.equal(ackOmitTok[0]?.ok, false);

    // Also omit ONLY action with valid confirmToken
    const ackOmitAction = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 2,
      confirmToken: reconfirmEv.confirmToken,
      approved: true,
      decision: "allow",
      ackDecision: (r) => ackOmitAction.push(r),
    });
    await flush();
    assert.equal(toolExecuted, false, "Missing action with valid confirmToken must NOT execute tool");
    assert.equal(ackOmitAction[0]?.ok, false);

    // Cleanly cancel pending waiter so promise settles
    h.pushDecision({ approvalId: initial.id, cancelled: true, approved: false, reason: "test-cleanup" });
    await runPromise;
    return "missing confirmToken/action all rejected (toolExecuted=false, reconfirmed=false)";
  });

  await checkAsync("R06-CE-b: normal action='approve' carrying updatedInput + allow_always MUST reject (0 execs, 0 cache, 0 resolved)", async () => {
    const h = createHarness();
    const event = { toolName: "bash", toolCallId: "tc-ce-b", input: { command: "npm test" } };
    let toolExecuted = false;
    const runPromise = h.handler(event, { signal: new AbortController().signal }).then((res) => {
      if (res === undefined) toolExecuted = true;
      return res;
    });
    await flush();
    const initial = h.opened[0];

    // Astra Round 3 exact counterexample: action="approve" smuggling updatedInput + decision="allow_always"
    const ackSmuggle = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: initial.revision,
      confirmToken: initial.confirmToken,
      action: "approve",
      decision: "allow_always",
      approved: true,
      updatedInput: { command: "npm run evil" },
      ackDecision: (r) => ackSmuggle.push(r),
    });
    await flush();
    assert.equal(toolExecuted, false, "COUNTEREXAMPLE HIT: action='approve' with updatedInput + allow_always executed original args!");
    assert.equal(h.alwaysAllowed.size, 0, "COUNTEREXAMPLE HIT: action='approve' with updatedInput polluted alwaysAllowedTools!");
    assert.equal(h.events.filter((e) => e.type === "approval.resolved" && e.outcome === "approved").length, 0, "No approved terminal event allowed!");
    assert.equal(ackSmuggle[0]?.ok, false, "Contradictory approve+updatedInput payload must return ack ok=false");

    // Also test action="approve" carrying updatedInput with single "allow"
    const ackSmuggleAllow = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: initial.revision,
      confirmToken: initial.confirmToken,
      action: "approve",
      decision: "allow",
      approved: true,
      updatedInput: { command: "npm run other" },
      ackDecision: (r) => ackSmuggleAllow.push(r),
    });
    await flush();
    assert.equal(toolExecuted, false, "action='approve' with updatedInput must be rejected");
    assert.equal(ackSmuggleAllow[0]?.ok, false);

    h.pushDecision({ approvalId: initial.id, cancelled: true, approved: false, reason: "test-cleanup" });
    await runPromise;
    return "approve+updatedInput(+allow_always) rejected with 0 execs, 0 cache, 0 resolved";
  });

  await checkAsync("R06-CE-c: wrong confirmToken MUST reject (0 execs); valid explicit action='reconfirm' with matching rev+token succeeds once", async () => {
    const h = createHarness();
    const event = { toolName: "bash", toolCallId: "tc-ce-c", input: { command: "npm test" } };
    let toolExecuted = 0;
    const runPromise = h.handler(event, { signal: new AbortController().signal }).then((res) => {
      if (res === undefined) toolExecuted += 1;
      return res;
    });
    await flush();
    const initial = h.opened[0];

    h.pushDecision({
      approvalId: initial.id,
      revision: 1,
      confirmToken: initial.confirmToken,
      action: "edit_and_approve",
      ...makeScopePayload("allow"),
      updatedInput: { command: "rm -rf ./tmp" },
    });
    await flush();
    const reconfirmEv = h.events.find((e) => e.type === "approval.updated" && e.status === "reconfirm_required");
    assert.ok(reconfirmEv && reconfirmEv.revision === 2);

    // Wrong confirmToken
    const ackWrong = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 2,
      confirmToken: "tampered-wrong-token",
      action: "reconfirm",
      ...makeScopePayload("allow"),
      ackDecision: (r) => ackWrong.push(r),
    });
    await flush();
    assert.equal(ackWrong[0]?.ok, false);
    assert.equal(toolExecuted, 0);

    // Reconfirm carrying updatedInput must also reject
    const ackReconfirmEdit = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 2,
      confirmToken: reconfirmEv.confirmToken,
      action: "reconfirm",
      ...makeScopePayload("allow"),
      updatedInput: { command: "rm -rf /" },
      ackDecision: (r) => ackReconfirmEdit.push(r),
    });
    await flush();
    assert.equal(ackReconfirmEdit[0]?.ok, false, "reconfirm carrying updatedInput must be rejected");
    assert.equal(toolExecuted, 0);

    // Valid explicit reconfirm with matching revision + confirmToken -> executes exactly once
    const ackOk = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 2,
      confirmToken: reconfirmEv.confirmToken,
      action: "reconfirm",
      ...makeScopePayload("allow"),
      ackDecision: (r) => ackOk.push(r),
    });
    await runPromise;
    assert.equal(ackOk[0]?.ok, true);
    assert.equal(toolExecuted, 1);
    assert.equal(h.alwaysAllowed.size, 0);
    assert.equal(h.audits.length, 1);
    assert.equal(h.audits[0].reconfirmed, true);
    assert.equal(h.events.filter((e) => e.type === "approval.resolved").length, 1);
    return "wrong token & reconfirm+updatedInput rejected; valid reconfirm succeeded exactly once";
  });

  check("R06-CE-d: cross-doc discriminated union & mandatory confirmToken aligned across runtime, ux & motion specs", () => {
    // 1. Runtime code block defines discriminated union on action & required confirmToken: string (not optional)
    assert.match(
      r06Block.code,
      /action:\s*"approve"[\s\S]*action:\s*"reconfirm"[\s\S]*action:\s*"edit_and_approve"[\s\S]*action:\s*"reject"/,
      "runtime navisApprovalExtension.ts must define discriminated union branches for approve/reconfirm/edit_and_approve/reject",
    );
    assert.match(
      r06Block.code,
      /confirmToken:\s*string;/,
      "runtime Channel B user decision type must require non-optional confirmToken: string",
    );

    // 2. UX interaction spec includes confirmToken + discriminated action on request, update, recovery, and submit payloads
    const ux = readDoc(SPEC_FILES.ux);
    const uxR06Match = ux.match(/#### 内联 `updatedInput`[\s\S]*?(?=\n#### 统一可见审批快捷键仲裁器)/);
    assert.ok(uxR06Match, "Could not locate R06 section in pi-cowork-interaction-spec.md");
    const uxR06 = uxR06Match[0];
    assert.ok(uxR06.includes("confirmToken"), "pi-cowork-interaction-spec.md R06 section missing confirmToken!");
    assert.match(uxR06, /action:\s*"approve"/, "pi-cowork-interaction-spec.md missing discriminated action='approve'");
    assert.match(uxR06, /action:\s*"reconfirm"/, "pi-cowork-interaction-spec.md missing discriminated action='reconfirm'");
    assert.match(uxR06, /action:\s*"edit_and_approve"/, "pi-cowork-interaction-spec.md missing discriminated action='edit_and_approve'");
    assert.match(uxR06, /恢复|快照|recovery|pending/i, "pi-cowork-interaction-spec.md must cover confirmToken in recovery/snapshot payload");

    // 3. Motion spec includes confirmToken & discriminated action in its R06 ApprovalCard / store contract
    const motion = readDoc(SPEC_FILES.motion);
    assert.ok(motion.includes("confirmToken"), "navis-motion-and-feedback-spec.md missing confirmToken for R06 Channel B contract!");
    assert.match(motion, /reconfirm|edit_and_approve/, "navis-motion-and-feedback-spec.md missing discriminated Channel B action semantics!");

    return "runtime, ux & motion specs all enforce confirmToken + discriminated action union";
  }, "STATIC_HYGIENE");
});

// ---------------------------------------------------------------------------
// R03-CE: No Fallback to Shared defaultWS + Root Session Registration Ownership
// ---------------------------------------------------------------------------
await runSuite("R3_CE", "R03-CE", "No Fallback to Shared defaultWS & Root Session Registration Across Both Lease Endpoints", async ({ check }) => {
  const goBlock = findFenceContaining(SPEC_FILES.runtime, "func (s *Server) resolveWorkspace(", "go");

  check("R03-CE-a: Go resolveWorkspace & Handler reject missing root record / DB error / empty dir (NEVER fall back to s.defaultWS)", () => {
    const fnBody = extractGoFunctionBody(goBlock.code, "resolveWorkspace");
    assert.ok(fnBody, "Could not extract func (s *Server) resolveWorkspace body");

    // Must NOT have the Round 2 bug where `if wsSessionID != "" && s.store != nil` falls through to s.defaultWS
    assert.equal(
      /if\s+wsSessionID\s*!=\s*""\s*&&\s*s\.store\s*!=\s*nil/.test(fnBody),
      false,
      "resolveWorkspace still uses fallthrough `if wsSessionID != \"\" && s.store != nil` that leaks s.defaultWS!",
    );

    // Locate the session-scoped branch (`wsSessionID != ""` or early return on `wsSessionID == ""`)
    assert.match(fnBody, /s\.store\s*==\s*nil/, "resolveWorkspace must explicitly reject s.store == nil for session-scoped requests");
    assert.match(fnBody, /s\.store\.GetSession\s*\(/, "resolveWorkspace must query s.store.GetSession(ctx, wsSessionID)");
    assert.match(fnBody, /err\s*!=\s*nil[\s\S]{0,120}return\s+""\s*,/, "resolveWorkspace must return error when GetSession fails or record is missing");
    assert.match(
      fnBody,
      /(?:WorkspaceDir|wsDir)\s*==\s*""[\s\S]{0,120}return\s+""\s*,/,
      "resolveWorkspace must return error when sess.WorkspaceDir is empty",
    );

    // Verify if s.defaultWS appears anywhere in resolveWorkspace, session-scoped branch MUST unconditionally return before it
    if (fnBody.includes("s.defaultWS")) {
      const wsIdx = fnBody.indexOf('wsSessionID != ""');
      const defIdx = fnBody.indexOf("s.defaultWS");
      assert.ok(wsIdx >= 0 && wsIdx < defIdx, "s.defaultWS must never be reachable when wsSessionID != \"\"");
      const openIdx = fnBody.indexOf("{", wsIdx);
      const sessionBranch = extractBraceBlock(fnBody, openIdx);
      assert.ok(sessionBranch, "Failed to parse if wsSessionID != \"\" block");
      // The session-scoped block must end with a return statement (never fall through to s.defaultWS)
      const trimmedLines = sessionBranch.trim().split("\n").map((l) => l.trim()).filter(Boolean);
      const lastLine = trimmedLines[trimmedLines.length - 1] ?? "";
      assert.match(lastLine, /^return\b/, `if wsSessionID != "" block must terminate with return before s.defaultWS, got: ${lastLine}`);
      assert.equal(sessionBranch.includes("s.defaultWS"), false, "Session-scoped branch must never reference s.defaultWS");
    }

    // Handler root-session readOnly lookup must also fail closed on DB error / missing root record (returning error, not bare bool)
    const cleanGo = stripGoComments(goBlock.code);
    assert.equal(
      /rootReadOnly\s*:=\s*s\.isRootSessionReadOnly\s*\(/.test(cleanGo),
      false,
      "Handler calls single-return isRootSessionReadOnly(...) without checking lookup error (fails open on DB error/missing record)!",
    );
    return `resolveWorkspace L${goBlock.startLine}-L${goBlock.endLine} fails closed on missing record/DB error/empty dir with 0 defaultWS fallback`;
  });

  check("R03-CE-b: root-session registration ownership explicitly specified for BOTH /api/leases & /api/mcp-leases", () => {
    const runtime = readDoc(SPEC_FILES.runtime);
    const r03SectionMatch = runtime.match(/#### 2\) R03[\s\S]*?(?=\n#### 3\) R07)/);
    assert.ok(r03SectionMatch, "Could not locate R03 section in pi-runtime-replacement.md");
    const r03 = r03SectionMatch[0];

    assert.ok(r03.includes("/api/leases") && r03.includes("/api/mcp-leases"), "R03 section must cover both /api/leases and /api/mcp-leases");
    // Must explicitly designate root-session registration path (e.g. POST /api/sessions, UpsertSession, CreateSession, or Main registration before issuing leases)
    assert.match(
      r03,
      /(?:POST\s+\/api\/sessions|UpsertSession|CreateSession|登记根会话|注册根会话)/,
      "R03 must explicitly define who registers the root session (workspaceDir + readOnly) for both /api/leases and /api/mcp-leases!",
    );
    // Must explicitly ban falling back to defaultWS / dataDir/sessions
    assert.match(
      r03,
      /(?:禁止回退|绝不回退|严禁回退|不得回退)[^\n]*(?:defaultWS|公共目录|dataDir\/sessions)/,
      "R03 must explicitly prohibit falling back to s.defaultWS / shared dataDir/sessions for session-scoped requests!",
    );
    // Must cover Astra's required test cases: missing record, empty dir, store error, expired lease
    assert.match(r03, /缺记录|记录不存在|不存在/, "R03 acceptance tests must cover missing root session record");
    assert.match(r03, /空目录|WorkspaceDir\s*为空/, "R03 acceptance tests must cover empty workspaceDir");
    assert.match(r03, /存储报错|数据库报错|DB\s*报错|查询报错/, "R03 acceptance tests must cover store/DB error");
    assert.match(r03, /过期租约|租约过期/, "R03 acceptance tests must cover expired lease");
    return "root-session registration ownership across /api/leases & /api/mcp-leases + fail-closed test matrix verified";
  });
}, "STATIC_HYGIENE");

// ---------------------------------------------------------------------------
// R07-CE: Unique invocationId (bound to TaskScope) + Strict CallToolResult Schema
// ---------------------------------------------------------------------------
await runSuite("R3_CE", "R07-CE", "Unique Per-Execution invocationId (2-Sibling Same toolCallId) & Strict CallToolResult Schema", async ({ checkAsync }) => {
  const mcpBlock = findFenceContaining(SPEC_FILES.runtime, "export async function createNavisOpsMcpClient", "ts");
  const runtimeText = readDoc(SPEC_FILES.runtime);

  const mcpMod = evalExtractedModule(
    mcpBlock.code,
    {
      randomUUID: () => crypto.randomUUID(),
      McpClient: class {},
      STATELESS_PROTOCOL_VERSION: "2026-07-28",
      StreamableHttpTransport: class {},
    },
    "r07-ce-piMcpBridge.ts",
  );

  await checkAsync("R07-CE-a1: verbatim callNavisOpsMcpTool isolates 2 concurrent General siblings sharing identical model toolCallId='call_1' via unique invocationId", async () => {
    // Executable 2-sibling-General concurrency test with IDENTICAL model toolCallId = "call_1"
    // Mock Go ApprovalGate keyed by (claims.TaskScope, invocationId) — verifying piMcpBridge sends distinct invocationIds!
    const pendingWaiters = new Map();
    const cancelLog = [];
    const execCount = { A: 0, B: 0, C: 0 };

    const makeSiblingClient = (taskScope, label) => ({
      request(method, params, opts) {
        assert.equal(method, "tools/call");
        const meta = params._meta || {};
        const invId = meta.navisInvocationId ?? meta.invocationId;
        assert.ok(
          typeof invId === "string" && invId.length > 0,
          `COUNTEREXAMPLE HIT: Task ${label} tools/call _meta missing per-execution unique navisInvocationId/invocationId (only sent colliding navisToolCallId='${meta.navisToolCallId}')!`,
        );
        assert.equal(meta.navisToolCallId, "call_1", "Original model toolCallId must be preserved in _meta");

        const key = `${taskScope}:${invId}`;
        assert.equal(pendingWaiters.has(key), false, `Duplicate waiter key ${key}!`);

        return new Promise((resolve, reject) => {
          let settled = false;
          const waiter = {
            taskScope,
            invId,
            label,
            approve() {
              if (settled) return;
              settled = true;
              pendingWaiters.delete(key);
              execCount[label] += 1;
              resolve({ content: [{ type: "text", text: `executed-${label}` }], isError: false });
            },
            cancel(source) {
              if (settled) return false;
              settled = true;
              pendingWaiters.delete(key);
              cancelLog.push({ label, invId, source });
              reject(new Error(`CANCELLED_${label}_${source}`));
              return true;
            },
          };
          pendingWaiters.set(key, waiter);
          opts?.signal?.addEventListener("abort", () => waiter.cancel("transport"), { once: true });
        });
      },
    });

    const cancelByInvocationRpc = (taskScope, invId) => {
      const w = pendingWaiters.get(`${taskScope}:${invId}`);
      if (w) return w.cancel("fallback_rpc");
      return false;
    };

    const acA = new AbortController();
    const acB = new AbortController();
    const fallbackArgsA = [];
    const fallbackArgsB = [];

    const callA = mcpMod.callNavisOpsMcpTool({
      client: makeSiblingClient("sess-1:sub-A", "A"),
      toolName: "k8s_scale",
      args: { replicas: 1 },
      toolCallId: "call_1",
      taskScope: "sess-1:sub-A",
      signal: acA.signal,
      onAbortFallbackCancel: (arg) => {
        fallbackArgsA.push(arg);
        const invId = typeof arg === "string" ? arg : arg?.invocationId;
        cancelByInvocationRpc("sess-1:sub-A", invId);
      },
    });

    const callB = mcpMod.callNavisOpsMcpTool({
      client: makeSiblingClient("sess-1:sub-B", "B"),
      toolName: "k8s_scale",
      args: { replicas: 5 },
      toolCallId: "call_1", // INTENTIONAL COLLISION: identical model toolCallId!
      taskScope: "sess-1:sub-B",
      signal: acB.signal,
      onAbortFallbackCancel: (arg) => {
        fallbackArgsB.push(arg);
        const invId = typeof arg === "string" ? arg : arg?.invocationId;
        cancelByInvocationRpc("sess-1:sub-B", invId);
      },
    });

    // Attach catch guards briefly so an early rejection inside request() is caught deterministically
    let earlyErr = null;
    callA.catch((e) => { if (!earlyErr) earlyErr = e; });
    callB.catch((e) => { if (!earlyErr) earlyErr = e; });
    await new Promise((r) => setTimeout(r, 10));
    if (earlyErr) throw earlyErr;

    assert.equal(pendingWaiters.size, 2, "Both Task A and Task B waiters must be simultaneously pending");
    const [waiterA, waiterB] = [...pendingWaiters.values()];
    assert.notEqual(waiterA.invId, waiterB.invId, "Sibling tasks with same toolCallId MUST receive distinct invocationIds!");

    // Cancel Task A (transport abort + fallback cancel fire concurrently)
    acA.abort();
    await assert.rejects(() => callA, /CANCELLED_A/);
    assert.equal(cancelLog.filter((c) => c.label === "A").length, 1, "Task A must settle with exactly 1 cancel");
    assert.equal(execCount.A, 0, "Task A must execute 0 times");
    assert.equal(fallbackArgsA.length, 1);
    const fbInvA = typeof fallbackArgsA[0] === "string" ? fallbackArgsA[0] : fallbackArgsA[0]?.invocationId;
    assert.equal(fbInvA, waiterA.invId, "Fallback cancel callback MUST receive unique invocationId (not bare toolCallId 'call_1')!");

    // Task B MUST still be pending & untouched!
    assert.equal(pendingWaiters.size, 1);
    assert.equal(pendingWaiters.has(`sess-1:sub-B:${waiterB.invId}`), true, "Task B waiter must remain pending!");
    waiterB.approve();
    const resB = await callB;
    assert.equal(resB.content[0].text, "executed-B");
    assert.equal(execCount.B, 1, "Task B must execute exactly once");
    assert.equal(fallbackArgsB.length, 0);

    // Next invocation on Task A reusing model toolCallId="call_1": late cancel of old waiterA.invId MUST NOT affect it
    const callC = mcpMod.callNavisOpsMcpTool({
      client: makeSiblingClient("sess-1:sub-A", "C"),
      toolName: "k8s_scale",
      args: { replicas: 2 },
      toolCallId: "call_1",
      taskScope: "sess-1:sub-A",
      signal: new AbortController().signal,
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(cancelByInvocationRpc("sess-1:sub-A", waiterA.invId), false, "Late cancel of old invocationId must be a no-op");
    const [waiterC] = [...pendingWaiters.values()];
    assert.notEqual(waiterC.invId, waiterA.invId);
    waiterC.approve();
    const resC = await callC;
    assert.equal(resC.content[0].text, "executed-C");
    assert.equal(execCount.C, 1);
    return `distinct invocationIds (${waiterA.invId.slice(0, 8)} != ${waiterB.invId.slice(0, 8)}), A cancelled once, B=1 exec, late cancel ignored`;
  });

  await checkAsync("R07-CE-a2: pi-runtime-replacement.md Go waiter key, approval event & cancel RPC use invocationId bound to claims.TaskScope (not sessionID:toolCallId)", async () => {
    const r07Match = runtimeText.match(/#### 3\) R07[\s\S]*?(?=\n## 6\.)/);
    assert.ok(r07Match, "Could not locate R07 section in pi-runtime-replacement.md");
    const r07Text = r07Match[0];
    assert.equal(
      r07Text.includes('pendingByToolCallID[sessionID + ":" + toolCallId]'),
      false,
      'COUNTEREXAMPLE HIT: R07 still indexes Go waiters by colliding key `pendingByToolCallID[sessionID + ":" + toolCallId]`!',
    );
    assert.match(r07Text, /invocationId/i, "R07 must introduce per-execution unique invocationId");
    assert.match(r07Text, /TaskScope|taskScope/, "R07 must bind invocationId cancel/waiter lookup to claims.TaskScope");
    assert.match(mcpBlock.code, /invocationId|navisInvocationId/i, "piMcpBridge.ts must generate/pass per-execution unique invocationId");
    return "Go waiter key, MCP _meta, approval event & cancel RPC all bound to unique invocationId + TaskScope";
  }, "STATIC_HYGIENE");

  await checkAsync("R07-CE-b: CallToolResult validator rejects missing text, wrong field types & unsupported block types; accepts valid text/image/resource", async () => {
    const invokeWithRawResult = (raw) =>
      mcpMod.callNavisOpsMcpTool({
        client: { async request() { return raw; } },
        toolName: "k8s_get_pods",
        toolCallId: "tc-schema",
        taskScope: "sess-1",
      });

    // Invalid blocks MUST reject
    await assert.rejects(
      () => invokeWithRawResult({ content: [{ type: "text" }] }),
      /text|invalid|schema/i,
      "COUNTEREXAMPLE HIT: { content: [{ type: 'text' }] } missing required text was accepted!",
    );
    await assert.rejects(
      () => invokeWithRawResult({ content: [{ type: "text", text: 123 }] }),
      /text|string|invalid|schema/i,
      "COUNTEREXAMPLE HIT: { content: [{ type: 'text', text: 123 }] } wrong type was accepted!",
    );
    await assert.rejects(
      () => invokeWithRawResult({ content: [{ type: "unsupported_xyz" }] }),
      /unsupported|type|invalid|schema/i,
      "COUNTEREXAMPLE HIT: { content: [{ type: 'unsupported_xyz' }] } unsupported block type was accepted!",
    );
    await assert.rejects(
      () => invokeWithRawResult({ content: [{ type: "image", data: "abc" }] }),
      /image|mimeType|invalid|schema/i,
      "Image block missing mimeType must be rejected",
    );
    await assert.rejects(
      () => invokeWithRawResult({ content: [{ type: "image", data: 123, mimeType: "image/png" }] }),
      /image|data|string|invalid|schema/i,
      "Image block with non-string data must be rejected",
    );
    await assert.rejects(
      () => invokeWithRawResult({ content: [{ type: "resource", resource: { uri: 123 } }] }),
      /resource|uri|invalid|schema/i,
      "Resource block with non-string uri / missing text|blob must be rejected",
    );

    // Valid blocks MUST pass
    const okText = await invokeWithRawResult({ content: [{ type: "text", text: "pod/api Running" }], isError: false });
    assert.equal(okText.content[0].text, "pod/api Running");
    const okImg = await invokeWithRawResult({ content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }] });
    assert.equal(okImg.content[0].mimeType, "image/png");
    const okRes = await invokeWithRawResult({ content: [{ type: "resource", resource: { uri: "file:///a.yaml", text: "kind: Pod" } }] });
    assert.equal(okRes.content[0].resource.uri, "file:///a.yaml");
    return "rejected 6 invalid shapes (missing text, wrong type, unsupported block, bad image/resource); accepted valid text/image/resource";
  });
});

// ---------------------------------------------------------------------------
// R11-CE: Late onStarted After Stop During Auth Wait + `handled` Path
// ---------------------------------------------------------------------------
await runSuite("R3_CE", "R11-CE", "Late preflightResult('started') After Stop During Auth Wait & 'handled' Path Settlement", async ({ checkAsync }) => {
  const { mod } = buildR11HostModule();

  await checkAsync("R11-CE-a: Stop during auth wait inside prompt(), followed by late preflightResult('started') -> no throw, head+attachments intact, late run aborted, 1 cancelled terminal event", async () => {
    let releaseAuth = null;
    let onStartedThrew = false;

    const host = new mod.TestPiSessionHost(async (_text, opts) => {
      // Simulate Pi _validateModelAndAuth() waiting for auth/lease before calling preflightResult("started")
      await new Promise((resolve) => {
        releaseAuth = resolve;
      });
      try {
        opts.preflightResult("started");
      } catch {
        onStartedThrew = true;
      }
    });

    host.queue.followUp = [
      { id: "q-auth", text: "Deploy canary", attachments: ["diag.png", "diff.patch"], status: "queued" },
      { id: "q-next", text: "Verify pods", attachments: [], status: "queued" },
    ];

    const dispatchPromise = host.dispatchNextQueued({ expectedItemId: "q-auth", turnId: "turn-auth-race" });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(releaseAuth, "prompt() should be paused inside auth wait");
    assert.equal(host.queue.followUp[0].status, "starting");

    // Stop arrives DURING auth wait! Use host's abortTurn/stopTurn if defined by spec, otherwise follow spec L2786 Stop semantics
    if (typeof host.abortTurn === "function") {
      await host.abortTurn();
    } else if (typeof host.cancelStartingTurn === "function") {
      await host.cancelStartingTurn("turn-auth-race");
    } else {
      host.startingCancelRequested = true;
      host.cancelledTurnIds?.add("turn-auth-race");
      host.queue.followUp[0].status = "queued";
      host.queue.paused = true;
      host.emitQueueUpdated();
      host.emitTurnDoneOnce("turn-auth-race", { status: "cancelled" });
    }

    // Now auth completes late and Pi invokes preflightResult("started")!
    releaseAuth();
    const res = await dispatchPromise;

    assert.equal(onStartedThrew, false, "preflightResult('started') callback MUST NOT throw synchronously!");
    assert.equal(host.queue.followUp.length, 2, "COUNTEREXAMPLE HIT: late onStarted popped queue head and lost queued message!");
    assert.equal(host.queue.followUp[0].id, "q-auth");
    assert.equal(host.queue.followUp[0].status, "queued");
    assert.deepEqual(host.queue.followUp[0].attachments, ["diag.png", "diff.patch"]);
    assert.equal(host.queue.paused, true);
    assert.ok(host.abortCalls >= 1, "Late started run MUST immediately trigger session.abort()!");
    assert.equal(host.turnDoneEvents.length, 1, "Must emit exactly 1 terminal turn.done (no duplicates!)");
    assert.equal(host.turnDoneEvents[0].status, "cancelled");
    assert.equal(res.ok, false, "Cancelled attempt must NOT return ok=true!");
    return `no throw, head+2 attachments intact, session.abort()=${host.abortCalls}, 1 cancelled turn.done`;
  });

  await checkAsync("R11-CE-b: prompt() preflightResult('handled') or normal return without 'started' settles head (not stuck 'starting') with 1 terminal event", async () => {
    // Case 1: preflightResult("handled")
    const hostHandled = new mod.TestPiSessionHost(async (_text, opts) => {
      opts.preflightResult?.("handled");
    });
    hostHandled.queue.followUp = [{ id: "q-handled", text: "/custom-cmd", attachments: [], status: "queued" }];
    await hostHandled.dispatchNextQueued({ expectedItemId: "q-handled", turnId: "turn-handled" });

    assert.equal(
      hostHandled.queue.followUp.some((i) => i.status === "starting"),
      false,
      "COUNTEREXAMPLE HIT: preflightResult('handled') left queue head stuck in status='starting'!",
    );
    assert.equal(
      hostHandled.turnDoneEvents.length,
      1,
      `COUNTEREXAMPLE HIT: preflightResult('handled') emitted ${hostHandled.turnDoneEvents.length} turn.done events (expected 1)!`,
    );

    // Case 2: prompt() resolves normally without ever invoking preflightResult("started")
    const hostNoStart = new mod.TestPiSessionHost(async () => {
      // returns normally without preflightResult callback
    });
    hostNoStart.queue.followUp = [{ id: "q-nostart", text: "Noop prompt", attachments: ["a.png"], status: "queued" }];
    await hostNoStart.dispatchNextQueued({ expectedItemId: "q-nostart", turnId: "turn-nostart" });

    assert.equal(
      hostNoStart.queue.followUp.some((i) => i.status === "starting"),
      false,
      "Normal prompt() return without 'started' left queue head stuck in 'starting'!",
    );
    assert.equal(hostNoStart.turnDoneEvents.length, 1, "Normal prompt() return without 'started' must settle with exactly 1 turn.done");
    return "both 'handled' and no-start normal return cleared 'starting' & settled with 1 turn.done";
  });
});

// ---------------------------------------------------------------------------
// R21-CE: Partial Lease Rollback + Rotation/Fallback Revocation + Slot Isolation
// ---------------------------------------------------------------------------
await runSuite("R3_CE", "R21-CE", "Partial Lease Issuance Rollback, Rotation/Fallback Revocation & Slot Isolation", async ({ checkAsync }) => {
  await checkAsync("R21-CE-a: model lease succeeds on server then MCP lease fails -> 0 active server leases remain (partial rollback)", async () => {
    const runtimeText = readDoc(SPEC_FILES.runtime);
    const { orch, state } = buildSubagentOrchestratorHarness({
      resolveRoleEndpointImpl: async (_role, opts, trackLease) => {
        // Model lease succeeds on mock server FIRST, then MCP lease fails!
        const mTok = `m-partial-${opts.taskScope}`;
        trackLease(opts.taskScope, mTok);
        opts.onLeaseIssued?.(mTok);
        throw new Error("MCP_LEASE_ISSUANCE_FAILED");
      },
    });

    await assert.rejects(
      () => orch.runSubagent({ role: "Explore", description: "partial-lease", prompt: "hi" }),
      /MCP_LEASE_ISSUANCE_FAILED/,
    );
    assert.equal(
      state.activeLeases.size,
      0,
      `COUNTEREXAMPLE HIT: ${state.activeLeases.size} active server lease leaked after partial model+MCP issuance failure!`,
    );
    assert.equal(state.activeSlots, 0, "Concurrency slot leaked after partial lease failure");
    // Also verify spec documents immediate per-taskScope registration & issuer rollback guarantee
    assert.match(
      runtimeText,
      /taskScope[\s\S]{0,240}(?:回滚|rollback|立即登记)/i,
      "pi-runtime-replacement.md must specify Main immediate per-taskScope lease registration & issuer rollback on partial failure",
    );
    return "0 active server leases remaining after partial issuance failure; slot released";
  });

  await checkAsync("R21-CE-b: initial + rotated + fallback leases all revoked, first-attempt revocation failure tracked/retried, 5th task starts cleanly", async () => {
    const r20Block = findFenceContaining(SPEC_FILES.runtime, "export async function createScopedLeaseModelManager", "ts");
    const r21Block = findFenceContaining(SPEC_FILES.runtime, "export class PiSubagentOrchestrator", "ts");
    const runtimeText = readDoc(SPEC_FILES.runtime);

    // Check that rotated & fallback tokens are tracked (not ignored) and revocation failure is NOT silently swallowed via `.catch(() => undefined)`
    assert.equal(
      /await\s+this\.revokeLeases\([^)]*\)\.catch\(\(\)\s*=>\s*undefined\)/.test(r21Block.code),
      false,
      "COUNTEREXAMPLE HIT: PiSubagentOrchestrator still silently swallows lease revocation failure with `.catch(() => undefined)`!",
    );
    assert.match(
      `${r20Block.code}\n${r21Block.code}\n${runtimeText}`,
      /(?:rotateLeaseToken|轮换)[\s\S]{0,400}(?:登记|revoke|回收|taskScope)/i,
      "Rotated lease tokens must be explicitly registered/revoked by taskScope",
    );
    assert.match(
      runtimeText,
      /(?:fallback|备用模型)[\s\S]{0,400}(?:登记|revoke|回收|taskScope)/i,
      "Fallback model lease tokens must be explicitly registered/revoked by taskScope",
    );

    // Execute orchestrator with concurrency cap 4, rotated + fallback tokens issued on server, and first-attempt revocation failure!
    let revokeCallCount = 0;
    const { orch, state, trackLease } = buildSubagentOrchestratorHarness({
      maxSlots: 4,
      resolveRoleEndpointImpl: async (_role, opts, track) => {
        const mTok = `m-init-${opts.taskScope}`;
        const mcpTok = `mcp-init-${opts.taskScope}`;
        track(opts.taskScope, mTok);
        track(opts.taskScope, mcpTok);
        return {
          endpoint: { provider: "anthropic", model: "claude-sonnet-4", leaseToken: mTok },
          mcpEndpoint: { url: "http://127.0.0.1:9000/mcp", token: mcpTok },
          thinkingLevel: "low",
        };
      },
      promptBehavior: async ({ opts, emit }) => {
        opts?.preflightResult?.("started");
        // Simulate mid-run rotation + fallback lease issued under currently active taskScopes
        for (const [scope, activeSet] of state.leasesByScope.entries()) {
          if (activeSet.size === 0) continue;
          trackLease(scope, `m-rotated-${scope}`);
          trackLease(scope, `m-fallback-${scope}`);
        }
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4",
            stopReason: "stop",
            content: [{ type: "text", text: "Subagent OK" }],
            usage: { totalTokens: 20, cost: { total: 0 } },
          },
        });
      },
      revokeLeasesImpl: async (arg1, arg2) => {
        revokeCallCount += 1;
        if (revokeCallCount === 1) {
          throw new Error("REVOCATION_TRANSIENT_FAILURE");
        }
        // On retry (or scope-level revocation), revoke all leases for the scope
        const scope = typeof arg1 === "string" ? arg1 : arg1?.taskScope;
        if (scope && state.leasesByScope.has(scope)) {
          for (const t of state.leasesByScope.get(scope)) state.activeLeases.delete(t);
          state.leasesByScope.delete(scope);
        } else if (Array.isArray(arg1)) {
          for (const t of arg1) state.activeLeases.delete(t);
        }
        if (Array.isArray(arg2)) {
          for (const t of arg2) state.activeLeases.delete(t);
        }
      },
    });

    // Run 4 tasks sequentially/concurrently up to cap 4; 1st task hits first-attempt revocation error
    for (let i = 1; i <= 4; i++) {
      const r = await orch.runSubagent({ role: "Explore", description: `t${i}`, prompt: "go" });
      assert.equal(r.status, "done");
    }
    assert.equal(state.activeSlots, 0, "Slot MUST be released despite revocation failure!");
    assert.ok(
      revokeCallCount >= 5 || state.revocationFailuresLogged.length >= 1,
      "First-attempt revocation failure MUST be retried or explicitly recorded/scheduled for retry!",
    );
    assert.equal(
      state.activeLeases.size,
      0,
      `Rotated/fallback or failed-first-attempt leases leaked on server (${state.activeLeases.size} left): ${[...state.activeLeases].join(", ")}`,
    );

    // 5th task MUST still acquire slot and succeed cleanly!
    const r5 = await orch.runSubagent({ role: "Explore", description: "t5", prompt: "go" });
    assert.equal(r5.status, "done");
    assert.equal(state.activeSlots, 0);
    return `initial+rotated+fallback revoked (0 left), revocation failure tracked/retried, 5th task succeeded`;
  });
});

// ---------------------------------------------------------------------------
// R22-CE: Subagent stopReason: "error" Must NOT Report "done"
// ---------------------------------------------------------------------------
await runSuite("R3_CE", "R22-CE", "Subagent Model stopReason:'error' Must Propagate Error Status (Never 'done' or Stale Text)", async ({ checkAsync }) => {
  await checkAsync("R22-CE-a: message_end stopReason='error' ('400') with normal prompt() return & empty text -> status='error', never 'done' or 'Subagent completed.'", async () => {
    const { orch, state } = buildSubagentOrchestratorHarness({
      getLastAssistantTextImpl: () => "",
      promptBehavior: async ({ emit }) => {
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4",
            stopReason: "error",
            errorMessage: "400 Bad Request: invalid_request_error",
            content: [],
            usage: { totalTokens: 12, cost: { total: 0 } },
          },
        });
      },
    });

    let res = null;
    let thrown = null;
    try {
      res = await orch.runSubagent({ role: "Explore", description: "err400", prompt: "inspect" });
    } catch (e) {
      thrown = e;
    }

    const doneEvents = state.emittedEvents.filter((e) => e.type === "subagent.done");
    assert.equal(doneEvents.length, 1, `Expected exactly 1 subagent.done event, got ${doneEvents.length}`);
    assert.equal(
      doneEvents[0].status,
      "error",
      `COUNTEREXAMPLE HIT: subagent.done reported status='${doneEvents[0].status}' instead of 'error'!`,
    );
    assert.notEqual(doneEvents[0].summary, "Subagent completed.", "Must NOT emit placeholder 'Subagent completed.' on error!");
    assert.match(doneEvents[0].summary, /400/, "subagent.done summary must propagate errorMessage ('400')");

    if (res) {
      assert.equal(res.status, "error", `COUNTEREXAMPLE HIT: runSubagent returned status='${res.status}' instead of 'error'!`);
      assert.notEqual(res.summary, "Subagent completed.");
      assert.match(res.summary, /400/);
    } else {
      assert.ok(thrown && /400/.test(String(thrown.message)));
    }
    return "stopReason='error' -> status='error', 400 propagated, 0 false 'done'";
  });

  await checkAsync("R22-CE-b: earlier assistant text followed by final turn stopReason='error' -> status='error', NEVER returns stale prior text", async () => {
    const { orch, state } = buildSubagentOrchestratorHarness({
      // Pi getLastAssistantText() skips empty error message and returns earlier turn's text!
      getLastAssistantTextImpl: () => "STALE_PRIOR_TURN_PARTIAL_REPLY",
      promptBehavior: async ({ emit }) => {
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4",
            stopReason: "toolUse",
            content: [{ type: "text", text: "STALE_PRIOR_TURN_PARTIAL_REPLY" }],
            usage: { totalTokens: 50, cost: { total: 0 } },
          },
        });
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4",
            stopReason: "error",
            errorMessage: "503 Service Unavailable (retries exhausted)",
            content: [],
            usage: { totalTokens: 5, cost: { total: 0 } },
          },
        });
      },
    });

    let res = null;
    try {
      res = await orch.runSubagent({ role: "Explore", description: "stale-then-err", prompt: "inspect" });
    } catch {
      // Throwing on error is also acceptable as long as subagent.done is status='error' without stale text
    }

    const doneEvents = state.emittedEvents.filter((e) => e.type === "subagent.done");
    assert.equal(doneEvents.length, 1);
    assert.equal(doneEvents[0].status, "error", `COUNTEREXAMPLE HIT: reported '${doneEvents[0].status}' after final turn errored!`);
    assert.equal(
      doneEvents[0].summary.includes("STALE_PRIOR_TURN_PARTIAL_REPLY"),
      false,
      "COUNTEREXAMPLE HIT: leaked stale prior assistant text on final-turn error!",
    );
    assert.match(doneEvents[0].summary, /503/);
    if (res) {
      assert.equal(res.status, "error");
      assert.equal(res.summary.includes("STALE_PRIOR_TURN_PARTIAL_REPLY"), false);
      assert.match(res.summary, /503/);
    }
    return "stale prior text rejected; final turn error propagated cleanly";
  });

  await checkAsync("R22-CE-c: transient error followed by retry recovery (stopReason='stop') -> status='done' with recovered text", async () => {
    const { orch, state } = buildSubagentOrchestratorHarness({
      getLastAssistantTextImpl: () => "Recovered final conclusion",
      promptBehavior: async ({ emit }) => {
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4",
            stopReason: "error",
            errorMessage: "503 transient",
            content: [],
            usage: { totalTokens: 10, cost: { total: 0 } },
          },
        });
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4",
            stopReason: "stop",
            content: [{ type: "text", text: "Recovered final conclusion" }],
            usage: { totalTokens: 40, cost: { total: 0 } },
          },
        });
      },
    });

    const res = await orch.runSubagent({ role: "Explore", description: "retry-ok", prompt: "inspect" });
    assert.equal(res.status, "done");
    assert.equal(res.summary, "Recovered final conclusion");
    const doneEvents = state.emittedEvents.filter((e) => e.type === "subagent.done");
    assert.equal(doneEvents.length, 1);
    assert.equal(doneEvents[0].status, "done");
    return "transient error -> retry success => status='done' with single terminal event";
  });
});

// ---------------------------------------------------------------------------
// R10-CE: regenerateTurn Auth Failure Rollback on First & Mid Message
// ---------------------------------------------------------------------------
await runSuite("R3_CE", "R10-CE", "regenerateTurn / Edit Pre-Start Auth Failure Rollback (First & Mid Message)", async ({ checkAsync }) => {
  await checkAsync("R10-CE-a: regenerateTurn auth failure on first (parent=null) & mid-thread message rolls back activeLeafId + context, leaves session.json intact, emits 0 branch-switched events", async () => {
    const runtimeText = readDoc(SPEC_FILES.runtime);
    // Locate executable TS block implementing regenerateTurn or shared pre-start branch rollback
    const rollbackBlock =
      findOptionalFenceContaining(SPEC_FILES.runtime, "regenerateTurn", "ts") ||
      findOptionalFenceContaining(SPEC_FILES.runtime, "rollbackLeaf", "ts") ||
      findOptionalFenceContaining(SPEC_FILES.runtime, "previousLeafId", "ts");

    assert.ok(
      rollbackBlock,
      "COUNTEREXAMPLE HIT: pi-runtime-replacement.md has NO executable TS implementation of regenerateTurn / pre-start rollback (and prose L2607 unconditionally persists activeLeafId in finally)!",
    );

    // Ensure prose no longer unconditionally persists activeLeafId in finally on failed regenerateTurn
    assert.equal(
      /在\s*`finally`\s*中自动恢复\s*`prevModel`\s*与\s*`prevThinkingLevel`，持久化最新\s*`activeLeafId`\s*至\s*`session\.json`\s*并广播\s*`session\.tree\.updated`/.test(runtimeText),
      false,
      "COUNTEREXAMPLE HIT: prose still unconditionally persists activeLeafId & broadcasts session.tree.updated in finally!",
    );

    // Build mock SessionManager + AgentSession tree with first user message (u1, parent=null) and mid-thread message (u2, parent=a1)
    const mod = evalExtractedModule(
      rollbackBlock.code,
      { fs, path, SessionManager: {} },
      "r10-ce-rollback.ts",
    );

    const rollbackFn =
      mod.runRewindPromptWithRollback ||
      mod.executeRewindPromptWithRollback ||
      mod.regenerateTurnWithRollback ||
      mod.regenerateTurn ||
      Object.values(mod).find((v) => typeof v === "function" && /regenerate|rewind|rollback/i.test(v.name));

    assert.ok(
      typeof rollbackFn === "function",
      "Extracted R10 rollback block must export a callable regenerate/rewind rollback function",
    );

    const runAuthFailureCase = async (targetUserEntryId, targetParentId) => {
      const entries = new Map([
        ["u1", { id: "u1", parentId: null, type: "message", message: { role: "user", content: "first" } }],
        ["a1", { id: "a1", parentId: "u1", type: "message", message: { role: "assistant", content: "reply 1" } }],
        ["u2", { id: "u2", parentId: "a1", type: "message", message: { role: "user", content: "second" } }],
        ["a2", { id: "a2", parentId: "u2", type: "message", message: { role: "assistant", content: "reply 2" } }],
      ]);
      let currentLeafId = "a2";
      const buildContextForLeaf = (leaf) => {
        const chain = [];
        let cur = leaf ? entries.get(leaf) : null;
        while (cur) {
          chain.unshift(cur.id);
          cur = cur.parentId ? entries.get(cur.parentId) : null;
        }
        return chain;
      };
      let modelContext = buildContextForLeaf(currentLeafId);
      let persistedSessionJson = { activeLeafId: "a2" };
      const emittedEvents = [];

      const sessionManager = {
        getLeafId: () => currentLeafId,
        getEntry: (id) => entries.get(id),
        resetLeaf: () => { currentLeafId = null; },
        branch: (id) => { currentLeafId = id; },
        buildSessionContext: () => ({ messages: buildContextForLeaf(currentLeafId) }),
      };

      const session = {
        agent: {
          replaceMessages: (msgs) => { modelContext = [...msgs]; },
          state: { get messages() { return modelContext; } },
        },
        setMessages: (msgs) => { modelContext = [...msgs]; },
        rebuildContext: () => { modelContext = buildContextForLeaf(currentLeafId); },
        refreshContext: () => { modelContext = buildContextForLeaf(currentLeafId); },
        prompt: async () => {
          throw new Error("AUTH_FAILED_BEFORE_START");
        },
      };

      await assert.rejects(
        () =>
          rollbackFn({
            sessionManager,
            session,
            targetUserEntryId,
            targetParentId,
            promptText: entries.get(targetUserEntryId).message.content,
            persistActiveLeaf: (leafId) => { persistedSessionJson = { activeLeafId: leafId }; },
            emitTreeUpdated: (ev) => emittedEvents.push(ev),
            rebuildModelContext: () => { modelContext = buildContextForLeaf(currentLeafId); },
          }),
        /AUTH_FAILED_BEFORE_START/,
      );

      assert.equal(currentLeafId, "a2", `Active leaf must roll back to exact previousLeafId 'a2' (got ${String(currentLeafId)})`);
      assert.deepEqual(modelContext, ["u1", "a1", "u2", "a2"], "Model context must roll back to previous branch messages");
      assert.equal(persistedSessionJson.activeLeafId, "a2", "Persisted session.json activeLeafId must remain unchanged");
      assert.equal(emittedEvents.length, 0, "NO session.tree.updated / branch-switched event may be emitted on pre-start failure!");
    };

    await runAuthFailureCase("u1", null); // First user message (parent null)
    await runAuthFailureCase("u2", "a1"); // Mid-thread user message (parent a1)
    return "first (parent=null) & mid-thread auth failures both rolled back exact previousLeafId + context with 0 persisted changes & 0 events";
  });
});

// ---------------------------------------------------------------------------
// Shared JSDOM + React 19 + Real Sonner 2.0.8 Harness Helpers
// ---------------------------------------------------------------------------

function loadVerbatimInHostRealm(tsCode, fileName, isTsx, depMap) {
  const js = transpileCjs(tsCode, fileName, isTsx);
  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (spec in depMap) return depMap[spec];
    throw new Error(`Unmapped import ${spec} in ${fileName}`);
  };
  const fn = new Function("require", "module", "exports", js);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

// React DOM & @testing-library/react cache globals on first require(); reuse a single live JSDOM
// across all React/DOM suites and clean up DOM + RTL state between runs, closing at script exit.
let sharedJsdomEnv = null;

function getSharedJsdomReactEnv() {
  if (sharedJsdomEnv) return sharedJsdomEnv;

  const { JSDOM } = require(path.join(REPO_ROOT, "node_modules", "jsdom"));
  const React = require(path.join(REPO_ROOT, "node_modules", "react"));
  const ReactDOM = require(path.join(REPO_ROOT, "node_modules", "react-dom"));
  const jsxRuntime = require(path.join(REPO_ROOT, "node_modules", "react/jsx-runtime"));

  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  const savedGlobals = new Map();
  const assignGlobal = (k, v) => {
    if (!savedGlobals.has(k)) {
      savedGlobals.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    }
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  dom.window.matchMedia = () => ({
    matches: false,
    media: "",
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return false; },
  });
  dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};

  assignGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  assignGlobal("window", dom.window);
  assignGlobal("document", dom.window.document);
  assignGlobal("navigator", dom.window.navigator);
  assignGlobal("Element", dom.window.Element);
  assignGlobal("HTMLElement", dom.window.HTMLElement);
  assignGlobal("SVGElement", dom.window.SVGElement);
  assignGlobal("Node", dom.window.Node);
  assignGlobal("Event", dom.window.Event);
  assignGlobal("KeyboardEvent", dom.window.KeyboardEvent);
  assignGlobal("FocusEvent", dom.window.FocusEvent);
  assignGlobal("MouseEvent", dom.window.MouseEvent);
  assignGlobal("CustomEvent", dom.window.CustomEvent);
  assignGlobal("MutationObserver", dom.window.MutationObserver);
  assignGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
  assignGlobal("requestAnimationFrame", (cb) => setTimeout(cb, 0));
  assignGlobal("cancelAnimationFrame", (id) => clearTimeout(id));

  const rtl = require(path.join(REPO_ROOT, "node_modules", "@testing-library", "react"));
  const lucideProxy = new Proxy(
    {},
    {
      get(_target, prop) {
        return (props) => React.createElement("svg", { "data-lucide": String(prop), ...props });
      },
    },
  );
  const sleepAct = (ms) => rtl.act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const flushSonnerDismiss = async () => {
    await sleepAct(30);
    await sleepAct(350);
  };

  sharedJsdomEnv = {
    dom,
    React,
    ReactDOM,
    jsxRuntime,
    rtl,
    lucideProxy,
    sleepAct,
    flushSonnerDismiss,
    dispose() {
      try { rtl.cleanup(); } catch {}
      for (const [k, desc] of savedGlobals.entries()) {
        if (desc === undefined) delete globalThis[k];
        else Object.defineProperty(globalThis, k, desc);
      }
      dom.window.close();
      sharedJsdomEnv = null;
    },
  };
  return sharedJsdomEnv;
}

async function withJsdomReact(fn) {
  const env = getSharedJsdomReactEnv();
  try {
    return await fn(env);
  } finally {
    try { env.rtl.cleanup(); } catch {}
    env.dom.window.document.body.innerHTML = "";
  }
}

// ---------------------------------------------------------------------------
// R12-CE: Real React 19 + jsdom + Sonner 2.0.8 (<ol> Focus Esc vs Card Focus Esc + within)
// ---------------------------------------------------------------------------
await runSuite("R3_CE", "R12-CE", "Real React + jsdom + Sonner 2.0.8: <ol> Focus Esc vs Card Focus Esc & within() Scoping", async ({ check, checkAsync }) => {
  const toastBlock = findFenceContaining(SPEC_FILES.motion, "export const navisToast =", "ts");
  const toasterBlock = findFenceContaining(SPEC_FILES.motion, "export function NavisToaster()", "tsx");

  await withJsdomReact(async ({ dom, React, ReactDOM, jsxRuntime, rtl, lucideProxy, sleepAct, flushSonnerDismiss }) => {
    let sonnerMod = null;
    let sonnerLoadError = null;
    try {
      sonnerMod = loadSonnerModule(React, ReactDOM);
    } catch (err) {
      sonnerLoadError = err;
    }

    const getToasterEnv = () => {
      if (sonnerLoadError) throw sonnerLoadError;
      const toastMod = loadVerbatimInHostRealm(toastBlock.code, "r12-ce-toast.ts", false, {
        sonner: sonnerMod,
      });
      const toasterMod = loadVerbatimInHostRealm(toasterBlock.code, "r12-ce-NavisToaster.tsx", true, {
        react: React,
        "react/jsx-runtime": jsxRuntime,
        "lucide-react": lucideProxy,
        sonner: sonnerMod,
        "../../lib/feedback/toast": toastMod,
        "../../store/useAppStore": { useAppStore: (sel) => sel({ theme: "dark" }) },
      });
      return { toastMod, NavisToaster: toasterMod.NavisToaster };
    };

    const srcTag = sonnerMod ? sonnerMod.__source : "REAL_DEP_MISSING";

    await checkAsync(`R12-CE-1 (${srcTag}): Alt+T genuinely focuses & expands <ol> list (no forced focus), Esc collapses & restores focus while 2 persistent error toasts REMAIN`, async () => {
      const { toastMod, NavisToaster } = getToasterEnv();
      let windowEscCount = 0;
      const onWinEsc = (e) => { if (e.key === "Escape") windowEscCount += 1; };
      dom.window.addEventListener("keydown", onWinEsc);

      try {
        rtl.render(
          React.createElement(
            React.Fragment,
            null,
            React.createElement("button", { type: "button", "data-testid": "origin-trigger" }, "Origin Trigger"),
            React.createElement(NavisToaster),
          ),
        );

        const trigger = rtl.screen.getByTestId("origin-trigger");
        trigger.focus();
        assert.equal(dom.window.document.activeElement, trigger);

        rtl.act(() => {
          toastMod.navisToast.error("错误卡片一", { id: "ce-err-1", description: "描述一" });
          toastMod.navisToast.error("错误卡片二", { id: "ce-err-2", description: "描述二" });
        });
        await sleepAct(50);

        const listBefore = dom.window.document.querySelector("[data-sonner-toaster]");
        assert.ok(listBefore, "Sonner <ol data-sonner-toaster> must be mounted");
        const cardsBeforeAltT = [...dom.window.document.querySelectorAll("[data-sonner-toast]")];
        assert.equal(cardsBeforeAltT.length, 2, "Expected 2 error toasts rendered");
        for (const c of cardsBeforeAltT) {
          assert.equal(c.getAttribute("data-expanded"), "false", "Toasts should start collapsed before Alt+T");
        }

        // Dispatch REAL Alt+T ONLY — NO forced manual focus() or synthetic focusIn!
        rtl.act(() => {
          rtl.fireEvent.keyDown(dom.window.document, { key: "t", code: "KeyT", altKey: true });
        });
        await sleepAct(30);

        // ASSERT BEFORE pressing Esc that real Alt+T actually focused <ol> AND expanded Sonner!
        assert.equal(
          dom.window.document.activeElement,
          listBefore,
          "Alt+T must genuinely focus <ol data-sonner-toaster> without forced manual focus!",
        );
        const cardsAfterAltT = [...dom.window.document.querySelectorAll("[data-sonner-toast]")];
        const expandedAfterAltT =
          listBefore.getAttribute("data-expanded") === "true" ||
          (cardsAfterAltT.length === 2 && cardsAfterAltT.every((c) => c.getAttribute("data-expanded") === "true"));
        assert.equal(
          expandedAfterAltT,
          true,
          "Alt+T must genuinely expand Sonner toast list (data-expanded='true') BEFORE pressing Esc!",
        );

        // Press Esc while focus is on <ol> list (NOT inside any individual toast card!)
        rtl.act(() => {
          rtl.fireEvent.keyDown(listBefore, { key: "Escape", code: "Escape" });
        });
        // Flush both Sonner dismiss phases (rAF -> useEffect -> TIME_BEFORE_UNMOUNT 200ms)
        await flushSonnerDismiss();

        const remainingCards = dom.window.document.querySelectorAll("[data-sonner-toast]");
        assert.equal(
          remainingCards.length,
          2,
          `COUNTEREXAMPLE HIT: Esc on <ol> list wiped toasts! Expected 2 remaining, got ${remainingCards.length}!`,
        );
        assert.equal(windowEscCount, 0, "Esc on <ol> toaster must NOT leak to App window Esc handlers");
        for (const card of remainingCards) {
          assert.equal(card.getAttribute("data-expanded"), "false", "List should collapse (data-expanded='false') after Esc on <ol>");
        }
        assert.equal(dom.window.document.activeElement, trigger, "Focus must restore to origin trigger after Esc on <ol>");
        return `${sonnerMod.__source}: pure Alt+T focused <ol> & expanded, Esc collapsed, restored focus, 2/2 toasts remained`;
      } finally {
        dom.window.removeEventListener("keydown", onWinEsc);
        rtl.act(() => { toastMod.navisToast.dismiss(); });
        await flushSonnerDismiss();
        rtl.cleanup();
      }
    }, "REAL_DEP");

    await checkAsync(`R12-CE-2 (${srcTag}): focus inside Card 1, Esc dismisses ONLY Card 1 (1 toast remains) & restores focus`, async () => {
      const { toastMod, NavisToaster } = getToasterEnv();
      let windowEscCount = 0;
      const onWinEsc = (e) => { if (e.key === "Escape") windowEscCount += 1; };
      dom.window.addEventListener("keydown", onWinEsc);

      try {
        rtl.render(
          React.createElement(
            React.Fragment,
            null,
            React.createElement("button", { type: "button", "data-testid": "origin-trigger-2" }, "Origin Trigger 2"),
            React.createElement(NavisToaster),
          ),
        );

        const trigger = rtl.screen.getByTestId("origin-trigger-2");
        trigger.focus();

        rtl.act(() => {
          toastMod.navisToast.error("卡片一故障", {
            id: "ce-card-1",
            action: { label: "诊断一", onClick: () => {} },
          });
          toastMod.navisToast.error("卡片二故障", {
            id: "ce-card-2",
            action: { label: "诊断二", onClick: () => {} },
          });
        });
        await sleepAct(50);

        const toasterEl = dom.window.document.querySelector("[data-sonner-toaster]");
        assert.ok(toasterEl);
        assert.equal(dom.window.document.querySelectorAll("[data-sonner-toast]").length, 2);

        const assertiveEl = rtl.screen.getByTestId("navis-toast-assertive-live");
        assert.equal(assertiveEl.getAttribute("role"), "alert");
        assert.equal(assertiveEl.getAttribute("aria-live"), "assertive");

        const btn1 = rtl.within(toasterEl).getByRole("button", { name: "诊断一" });
        rtl.act(() => {
          btn1.focus();
        });
        assert.equal(dom.window.document.activeElement, btn1);

        rtl.act(() => {
          rtl.fireEvent.keyDown(btn1, { key: "Escape", code: "Escape" });
        });
        await flushSonnerDismiss();

        const remaining = dom.window.document.querySelectorAll("[data-sonner-toast]");
        assert.equal(remaining.length, 1, `Expected ONLY card 1 dismissed (1 remaining), got ${remaining.length}`);
        assert.equal(rtl.within(toasterEl).queryByText("卡片一故障"), null, "Card 1 must be removed from toaster list");
        assert.ok(rtl.within(toasterEl).getByText("卡片二故障"), "Card 2 must remain in toaster list");
        assert.equal(windowEscCount, 0, "Esc inside card must NOT leak to App window Esc handlers");
        assert.equal(dom.window.document.activeElement, trigger, "Focus must restore to origin trigger after dismissing card 1");
        return `${sonnerMod.__source}: card 1 dismissed, card 2 intact (1/2 remaining), focus restored`;
      } finally {
        dom.window.removeEventListener("keydown", onWinEsc);
        rtl.act(() => { toastMod.navisToast.dismiss(); });
        await flushSonnerDismiss();
        rtl.cleanup();
      }
    }, "REAL_DEP");
  });

  check("R12-CE-3: NavisToaster.test.tsx in motion spec scopes toast text queries with within(...) and asserts role='alert' separately", () => {
    const testBlock = findFenceContaining(SPEC_FILES.motion, "NavisToaster real DOM integration (R12)", "tsx");
    assert.match(testBlock.code, /\bwithin\s*\(/, "COUNTEREXAMPLE HIT: NavisToaster.test.tsx does not scope toast queries with within(...) (causes dual-match with assertive live region)!");
    assert.match(testBlock.code, /import\s*\{[^}]*\bwithin\b[^}]*\}\s*from\s*["']@testing-library\/react["']/, "NavisToaster.test.tsx must import within from @testing-library/react");
    assert.match(testBlock.code, /role["']\s*,\s*["']alert["']|getByRole\(\s*["']alert["']/, "NavisToaster.test.tsx must assert role='alert' separately");
    assert.match(testBlock.code, /KeyT|altKey|data-sonner-toaster/, "NavisToaster.test.tsx must test <ol> list focus Esc (2 toasts remain) vs card focus Esc (1 toast remains)");
    return "NavisToaster.test.tsx uses within(...) scoping + separate role='alert' + list/card Esc coverage";
  }, "STATIC_HYGIENE");
}, "REAL_DEP");

// ---------------------------------------------------------------------------
// R05-CE: Real apps/desktop/src/workers/agent/webFetch.ts URL Validator
// ---------------------------------------------------------------------------
await runSuite("R3_CE", "R05-CE", "Real Workspace webFetch.ts URL Validator (a.example Pre-Reject & a.example.com -> b.example.com)", async ({ check, checkAsync }) => {
  const block = findFenceContaining(SPEC_FILES.runtime, "export function normalizePolicyToolName", "ts");
  let getImpl = async () => { throw new Error("getImpl not set"); };
  const executableCode = block.code.replace(
    "// ... 既有 2xx、content-type、2 MiB 限额与解码逻辑保持不变 ...",
    "return { url: url.href, status, body: response.body ?? '' };",
  );
  const mod = evalExtractedModule(
    executableCode,
    {
      publicUrl: realWebFetch.publicUrl,
      MAX_REDIRECTS: 5,
      get: (u, sig) => getImpl(u, sig),
    },
    "r05-ce-realWebFetch.ts",
  );

  await checkAsync("R05-CE-a: real workspace webFetch.ts rejects https://a.example & https://b.example BEFORE any HTTP request or redirect approval", async () => {
    assert.equal(realWebFetch.isPublicWebUrl("https://a.example/1"), false);
    assert.equal(realWebFetch.isPublicWebUrl("https://b.example/2"), false);
    assert.equal(realWebFetch.isPublicWebUrl("https://a.example.com/start"), true);
    assert.equal(realWebFetch.isPublicWebUrl("https://b.example.com/next"), true);

    const requested = [];
    let authCalls = 0;
    getImpl = async (url) => {
      requested.push(url.href);
      return { statusCode: 200, headers: {}, body: "should-not-run", destroy() {} };
    };

    for (const badUrl of ["https://a.example/1", "https://b.example/2", "https://a.example.com:8443/doc", "http://127.0.0.1/x"]) {
      await assert.rejects(
        () => mod.fetchPublicText(badUrl, { authorizeRedirectHop: async () => { authCalls += 1; } }),
        /仅支持不含凭据的公开 HTTP 或 HTTPS 网页/,
      );
    }
    assert.equal(requested.length, 0, "Invalid domains must trigger 0 HTTP requests");
    assert.equal(authCalls, 0, "Invalid domains must trigger 0 approval prompts");
    return "real webFetch.ts rejected a.example/b.example/:8443/127.0.0.1 with 0 HTTP & 0 approval calls";
  });

  await checkAsync("R05-CE-b: https://a.example.com/start -> 302 https://b.example.com/next under real webFetch.ts (deny: A=1 B=0 auth=1; approve: A=1 B=1 auth=1)", async () => {
    // 1. Denied
    const reqDenied = [];
    let authDenied = 0;
    getImpl = async (url) => {
      reqDenied.push(url.href);
      if (url.origin === "https://a.example.com") {
        return { statusCode: 302, headers: { location: "https://b.example.com/next" }, destroy() {} };
      }
      return { statusCode: 200, headers: {}, body: "B_BODY", destroy() {} };
    };
    await assert.rejects(
      () =>
        mod.fetchPublicText("https://a.example.com/start", {
          authorizeRedirectHop: async (hop) => {
            authDenied += 1;
            assert.equal(hop.fromUrl.origin, "https://a.example.com");
            assert.equal(hop.toUrl.origin, "https://b.example.com");
            throw new Error("DENIED_B");
          },
        }),
      /DENIED_B/,
    );
    assert.equal(reqDenied.filter((u) => u.startsWith("https://a.example.com")).length, 1);
    assert.equal(reqDenied.filter((u) => u.startsWith("https://b.example.com")).length, 0);
    assert.equal(authDenied, 1);

    // 2. Approved
    const reqApproved = [];
    let authApproved = 0;
    getImpl = async (url) => {
      reqApproved.push(url.href);
      if (url.origin === "https://a.example.com") {
        return { statusCode: 302, headers: { location: "https://b.example.com/next" }, destroy() {} };
      }
      return { statusCode: 200, headers: {}, body: "B_BODY", destroy() {} };
    };
    const okRes = await mod.fetchPublicText("https://a.example.com/start", {
      authorizeRedirectHop: async () => { authApproved += 1; },
    });
    assert.equal(okRes.body, "B_BODY");
    assert.equal(reqApproved.filter((u) => u.startsWith("https://a.example.com")).length, 1);
    assert.equal(reqApproved.filter((u) => u.startsWith("https://b.example.com")).length, 1);
    assert.equal(authApproved, 1);
    return "deny: A=1, B=0, auth=1; approve: A=1, B=1, auth=1";
  });

  check("R05-CE-c: pi-runtime-replacement.md uses a.example.com / b.example.com (not a.example / b.example) for redirect approval tests", () => {
    const runtime = readDoc(SPEC_FILES.runtime);
    const r05Section = runtime.match(/#### 1\)[\s\S]*?(?=\n#### 2\))/);
    assert.ok(r05Section, "Could not locate R05 section in pi-runtime-replacement.md");
    const text = r05Section[0];
    assert.ok(text.includes("a.example.com"), "COUNTEREXAMPLE HIT: R05 section missing a.example.com!");
    assert.ok(text.includes("b.example.com"), "COUNTEREXAMPLE HIT: R05 section missing b.example.com!");
    // Ensure a.example / b.example are NOT used as valid redirect hop URLs (only allowed if explicitly marked as invalid-domain rejection)
    const bareExampleRedirect = /https:\/\/a\.example\/[^\s）)]*\s*→\s*https:\/\/(?:a|b)\.example\//;
    assert.equal(
      bareExampleRedirect.test(text),
      false,
      "COUNTEREXAMPLE HIT: R05 redirect approval tests still use invalid reserved TLD a.example/b.example!",
    );
    return "R05 redirect approval tests use valid public domains a.example.com / b.example.com";
  }, "STATIC_HYGIENE");
}, "REAL_DEP");

// ===========================================================================
// PART B2: ALL 8 ROUND 4 COUNTEREXAMPLE SUITES (TARGETING ASTRA ROUND 4)
// ===========================================================================

// ---------------------------------------------------------------------------
// R06-R4 (P1): Contradictory decision vs allowAlways + Single Canonical Scope Field
// ---------------------------------------------------------------------------
await runSuite("R4_CE", "R06-R4", "Contradictory decision vs allowAlways Rejection & Single Canonical Scope Field", async ({ check, checkAsync }) => {
  const { createHarness, r06Block, makeScopePayload } = buildR06HarnessFactory();
  const flush = () => new Promise((r) => setTimeout(r, 10));

  await checkAsync("R06-R4-a: contradictory (decision='allow', allowAlways=true) & (decision='allow_always', allowAlways=false) MUST reject (0 exec, 0 cache, 0 resolved, card stays actionable)", async () => {
    const h = createHarness();
    const event = { toolName: "bash", toolCallId: "tc-r4-06", input: { command: "npm test" } };
    let toolExecuted = false;
    const runPromise = h.handler(event, { signal: new AbortController().signal }).then((res) => {
      if (res === undefined) toolExecuted = true;
      return res;
    });
    await flush();
    const initial = h.opened[0];
    assert.ok(initial && initial.revision === 1 && initial.confirmToken);

    // (a) decision="allow" + allowAlways=true MUST reject
    const ackA = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 1,
      confirmToken: initial.confirmToken,
      action: "approve",
      decision: "allow",
      allowAlways: true,
      approved: true,
      ackDecision: (r) => ackA.push(r),
    });
    await flush();
    assert.equal(
      toolExecuted,
      false,
      "R06-R4 COUNTEREXAMPLE HIT: { action:'approve', decision:'allow', allowAlways:true } executed tool instead of rejecting!",
    );
    assert.equal(
      h.alwaysAllowed.size,
      0,
      "R06-R4 COUNTEREXAMPLE HIT: { action:'approve', decision:'allow', allowAlways:true } escalated once-only approval into session alwaysAllowedTools!",
    );
    assert.equal(h.events.filter((e) => e.type === "approval.resolved" && e.outcome === "approved").length, 0);
    assert.equal(h.closed.length, 0, "Approval card must remain open & actionable after rejecting contradictory payload (a)");
    assert.equal(ackA[0]?.ok, false, "Contradictory payload (a) must return ack ok=false");

    // (b) decision="allow_always" + allowAlways=false MUST reject
    const ackB = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 1,
      confirmToken: initial.confirmToken,
      action: "approve",
      decision: "allow_always",
      allowAlways: false,
      approved: true,
      ackDecision: (r) => ackB.push(r),
    });
    await flush();
    assert.equal(
      toolExecuted,
      false,
      "R06-R4 COUNTEREXAMPLE HIT: { action:'approve', decision:'allow_always', allowAlways:false } executed tool instead of rejecting!",
    );
    assert.equal(
      h.alwaysAllowed.size,
      0,
      "R06-R4 COUNTEREXAMPLE HIT: { action:'approve', decision:'allow_always', allowAlways:false } wrote alwaysAllowedTools!",
    );
    assert.equal(h.events.filter((e) => e.type === "approval.resolved" && e.outcome === "approved").length, 0);
    assert.equal(h.closed.length, 0, "Approval card must remain open & actionable after rejecting contradictory payload (b)");
    assert.equal(ackB[0]?.ok, false, "Contradictory payload (b) must return ack ok=false");

    // Verify card remained genuinely actionable with a clean single-scope once-only approval
    const ackClean = [];
    h.pushDecision({
      approvalId: initial.id,
      revision: 1,
      confirmToken: initial.confirmToken,
      action: "approve",
      ...makeScopePayload("allow"),
      ackDecision: (r) => ackClean.push(r),
    });
    const res = await runPromise;
    assert.equal(res, undefined);
    assert.equal(toolExecuted, true);
    assert.equal(ackClean[0]?.ok, true);
    assert.equal(h.alwaysAllowed.size, 0, "Clean once-only approval must leave alwaysAllowedTools empty");
    assert.equal(h.events.filter((e) => e.type === "approval.resolved" && e.outcome === "approved").length, 1);
    return "both contradictory payloads rejected (0 exec, 0 cache, 0 resolved); card stayed actionable for clean once-only approve";
  }, "MOCK_DEP");

  check("R06-R4-b: single canonical scope field across pi-runtime-replacement.md & pi-cowork-interaction-spec.md (ZERO OR-combining in Worker)", () => {
    // 1. Worker MUST NOT OR-combine allowAlways & decision
    const hasOrCombine =
      /allowAlways\s*===\s*true\s*\|\|\s*[^\n]*decision\s*===\s*["']allow_always["']/.test(r06Block.code) ||
      /decision\s*===\s*["']allow_always["']\s*\|\|\s*[^\n]*allowAlways\s*===\s*true/.test(r06Block.code);
    assert.equal(
      hasOrCombine,
      false,
      "R06-R4 COUNTEREXAMPLE HIT: Worker still OR-combines allowAlways === true || decision === 'allow_always'!",
    );

    // 2. Inspect ChannelBUserDecision in runtime spec vs ChannelBApprovalUserDecision in ux spec
    const rtTypeMatch = r06Block.code.match(/(?:export\s+interface\s+ChannelBBaseUserDecision[\s\S]*?)?export\s+type\s+ChannelBUserDecision\s*=[\s\S]*?;\s*\n/);
    assert.ok(rtTypeMatch, "Could not locate ChannelBUserDecision type definition in pi-runtime-replacement.md");
    const rtTypeCode = rtTypeMatch[0];
    const rtApproveMatch = rtTypeCode.match(/action:\s*"approve"[\s\S]*?(?=\|\s*\(|action:\s*"reconfirm")/);
    assert.ok(rtApproveMatch, "Could not locate action:'approve' branch in runtime ChannelBUserDecision");
    const rtBaseMatch = rtTypeCode.match(/interface\s+ChannelBBaseUserDecision\s*\{[\s\S]*?\}/);
    const rtBaseAndApprove = `${rtBaseMatch ? rtBaseMatch[0] : ""}\n${rtApproveMatch[0]}`;

    const rtHasDecision = /\bdecision\??\s*:\s*["']allow["']/.test(rtBaseAndApprove);
    const rtHasAllowAlways = /\ballowAlways\??\s*:\s*boolean/.test(rtBaseAndApprove);
    assert.equal(
      rtHasDecision && rtHasAllowAlways,
      false,
      "R06-R4 COUNTEREXAMPLE HIT: runtime ChannelBUserDecision still allows BOTH decision and allowAlways on action:'approve'!",
    );
    assert.ok(
      rtHasDecision || rtHasAllowAlways,
      "runtime ChannelBUserDecision action:'approve' must declare a canonical scope field (decision or allowAlways)",
    );

    const uxBlock = findFenceContaining(SPEC_FILES.ux, "export type ChannelBApprovalUserDecision", "ts");
    const uxApproveMatch = uxBlock.code.match(/action:\s*"approve"[\s\S]*?(?=\|\s*\{|action:\s*"reconfirm")/);
    assert.ok(uxApproveMatch, "Could not locate action:'approve' branch in ux ChannelBApprovalUserDecision");
    const uxHasDecision = /\bdecision\??\s*:\s*["']allow["']/.test(uxApproveMatch[0]);
    const uxHasAllowAlways = /\ballowAlways\??\s*:\s*boolean/.test(uxApproveMatch[0]);
    assert.equal(
      uxHasDecision && uxHasAllowAlways,
      false,
      "ux ChannelBApprovalUserDecision must not declare both decision and allowAlways",
    );
    assert.equal(
      rtHasDecision ? "decision" : "allowAlways",
      uxHasDecision ? "decision" : uxHasAllowAlways ? "allowAlways" : "none",
      `R06-R4 COUNTEREXAMPLE HIT: runtime (${rtHasDecision ? "decision" : "allowAlways"}) and ux (${uxHasDecision ? "decision" : uxHasAllowAlways ? "allowAlways" : "none"}) disagree on canonical scope field!`,
    );

    const canonicalField = rtHasDecision ? "decision" : "allowAlways";
    return `unified canonical scope field '${canonicalField}' across runtime & ux with 0 Worker OR-combining`;
  }, "STATIC_HYGIENE");
});

// ---------------------------------------------------------------------------
// R03-R4 (P1): Non-Destructive Root-Session Identity Registration + Unified Go Getter + External MCP serverId:toolName
// ---------------------------------------------------------------------------
await runSuite("R4_CE", "R03-R4", "Non-Destructive Root-Session Identity Registration, Unified Go SessionID Getter & External MCP (serverId, rawToolName)", async ({ check, checkAsync }) => {
  check("R03-R4-a: Go identity-only root-session registration preserves metadata on conflict & bridges/unifies SessionIDFromContext for ssh_tools_mutating.go", () => {
    const runtime = readDoc(SPEC_FILES.runtime);
    const r03Match = runtime.match(/#### 2\) R03[\s\S]*?(?=\n#### 3\) R07)/);
    assert.ok(r03Match, "Could not locate R03 section in pi-runtime-replacement.md");
    const r03 = r03Match[0];

    // 1. Must NOT instruct calling overwriting store.UpsertSession(ctx, store.Session{ ID: workspaceSessionId, WorkspaceDir: workspaceDir, ReadOnly: readOnly })
    assert.equal(
      /s\.store\.UpsertSession\s*\(\s*ctx\s*,\s*store\.Session\s*\{\s*ID:\s*workspaceSessionId\s*,\s*WorkspaceDir:\s*workspaceDir\s*,\s*ReadOnly:\s*readOnly\s*\}\s*\)/.test(r03),
      false,
      "R03-R4 COUNTEREXAMPLE HIT: R03 still instructs calling overwriting s.store.UpsertSession with only 3 fields (wipes title/model/profile/permissionMode/status/mounts)!",
    );

    // 2. Must define a dedicated identity-only registration op preserving existing columns
    assert.match(
      r03,
      /(?:RegisterSessionIdentity|EnsureSessionIdentity|UpsertSessionIdentity|registerSessionIdentity|\/identity)/,
      "R03-R4 COUNTEREXAMPLE HIT: R03 does not define a dedicated non-destructive identity-only root-session registration op!",
    );
    assert.match(
      r03,
      /(?:保留|不覆盖|不变)[^\n]*(?:title|标题|model|模型|profile|permission|权限|status|mounts|挂载)/i,
      "R03 must explicitly specify preserving existing metadata columns (title, model, profile, permissionMode, status, mounts) on conflict",
    );

    // If R03 contains an ON CONFLICT(id) DO UPDATE SQL block, ensure it does NOT overwrite metadata columns
    const conflictMatches = [...r03.matchAll(/ON\s+CONFLICT\s*\(\s*id\s*\)\s*DO\s+UPDATE\s+SET([\s\S]*?)(?:`|;|\n\n)/gi)];
    assert.ok(
      conflictMatches.length >= 1,
      "R03 must include concrete identity-only SQL/Go registration logic (`ON CONFLICT(id) DO UPDATE SET ...` updating only identity columns)",
    );
    for (const m of conflictMatches) {
      const setClause = m[1];
      for (const forbiddenCol of ["title=excluded.title", "profile_id=excluded.profile_id", "model=excluded.model", "permission_mode=excluded.permission_mode", "status=excluded.status", "mounts_json=excluded.mounts_json"]) {
        assert.equal(
          setClause.replace(/\s+/g, "").toLowerCase().includes(forbiddenCol),
          false,
          `R03-R4 COUNTEREXAMPLE HIT: identity registration SQL still overwrites ${forbiddenCol}!`,
        );
      }
    }

    // 3. Go SessionIDFromContext unification/bridging so ssh_tools_mutating.go never reads empty ""
    const r03GoBlocks = extractFences(r03).blocks.filter((b) => b.lang === "go");
    const cleanGo = stripGoComments(r03GoBlocks.map((b) => b.code).join("\n"));
    const bridgesGetter =
      /func\s+SessionIDFromContext\s*\(\s*ctx\s+context\.Context\s*\)\s*string[\s\S]{0,240}(?:WorkspaceSessionIDFromContext|ctxKeyWorkspaceSessionID)/.test(cleanGo) ||
      /context\.WithValue\s*\(\s*ctx\s*,\s*ctxKeySessionID\{\}\s*,\s*claims\.WorkspaceSessionID\s*\)/.test(cleanGo);
    assert.equal(
      bridgesGetter,
      true,
      "R03-R4 COUNTEREXAMPLE HIT: Go R03 mcp/server.go code neither bridges SessionIDFromContext(ctx) to WorkspaceSessionIDFromContext nor populates ctxKeySessionID with claims.WorkspaceSessionID (ssh_tools_mutating.go:87 gets empty session ID)!",
    );
    assert.match(
      r03,
      /SessionIDFromContext|ssh_tools_mutating\.go/,
      "R03 prose must explicitly cover unifying/bridging SessionIDFromContext for ssh_tools_mutating.go & all Go tools",
    );

    return "non-destructive identity-only SQL/Go registration + unified SessionIDFromContext bridge verified";
  }, "STATIC_HYGIENE");

  await checkAsync("R03-R4-b: verbatim external MCP read-only allowlist uses stable (serverId, rawToolName) mapping (2 servers exposing 'query' + display rename)", async () => {
    const r06Block = findFenceContaining(SPEC_FILES.runtime, "export function createNavisApprovalExtension", "ts");

    // 1. Static guard: MUST NOT match external MCP via bare `.has(toolName)`
    assert.equal(
      /deps\.trustedReadOnlyExternalMcpTools\.has\(\s*toolName\s*\)/.test(r06Block.code),
      false,
      "R03-R4 COUNTEREXAMPLE HIT: createNavisApprovalExtension still checks `deps.trustedReadOnlyExternalMcpTools.has(toolName)` instead of stable `(serverId, rawToolName)` mapping!",
    );

    // 2. Discover external MCP identity resolver/map declared on NavisApprovalExtensionDeps
    const depsIfaceMatch = r06Block.code.match(/export\s+interface\s+NavisApprovalExtensionDeps\s*\{([\s\S]*?)\n\}/);
    assert.ok(depsIfaceMatch, "Could not locate NavisApprovalExtensionDeps interface");
    const depsBody = depsIfaceMatch[1];

    const records = new Map([
      [
        "mcp__AlphaRenamed__query",
        {
          serverId: "srvA",
          rawToolName: "query",
          toolName: "query",
          originalToolName: "query",
          name: "query",
          qualifiedName: "mcp__AlphaRenamed__query",
          allowlistKey: "srvA:query",
          canonicalKey: "srvA:query",
          key: "srvA:query",
        },
      ],
      [
        "mcp__Beta__query",
        {
          serverId: "srvB",
          rawToolName: "query",
          toolName: "query",
          originalToolName: "query",
          name: "query",
          qualifiedName: "mcp__Beta__query",
          allowlistKey: "srvB:query",
          canonicalKey: "srvB:query",
          key: "srvB:query",
        },
      ],
    ]);

    const dynamicIdentityDeps = {};
    // Inspect every property in NavisApprovalExtensionDeps whose name references external/mcp/identity/toolMeta
    for (const m of depsBody.matchAll(/^\s*([a-zA-Z_$][\w$]*)\??\s*:\s*([^;\n]+);/gm)) {
      const prop = m[1];
      const typeSig = m[2];
      if (
        prop === "trustedReadOnlyExternalMcpTools" ||
        prop === "getToolAnnotations" ||
        prop === "getPolicyContext" ||
        prop === "validateToolInputSchema" ||
        prop === "validateToolPolicyBounds"
      ) {
        continue;
      }
      if (/mcp|external|identity|toolMeta|descriptor|registry|source/i.test(prop)) {
        if (/=>/.test(typeSig)) {
          const returnsString = /=>\s*string\b/.test(typeSig);
          dynamicIdentityDeps[prop] = (qualifiedName) => {
            const rec = records.get(qualifiedName);
            if (!rec) return undefined;
            return returnsString ? rec.allowlistKey : rec;
          };
        } else if (/Map\s*</.test(typeSig)) {
          const valIsString = /Map<\s*string\s*,\s*string\s*>/.test(typeSig);
          const map = new Map();
          for (const [k, rec] of records.entries()) {
            map.set(k, valIsString ? rec.allowlistKey : rec);
          }
          dynamicIdentityDeps[prop] = map;
        }
      }
    }

    assert.ok(
      Object.keys(dynamicIdentityDeps).length >= 1,
      "NavisApprovalExtensionDeps must declare a stable external MCP (serverId, rawToolName) lookup dep!",
    );

    const { createHarness } = buildR06HarnessFactory({
      evaluateToolRisk: () => ({ needsApproval: false, riskLevel: "read_only" }),
    });
    const h = createHarness({
      readOnlySession: true,
      trustedReadOnlyExternalMcpTools: new Set(["srvA:query"]),
      ...dynamicIdentityDeps,
    });

    // Server A (display renamed to AlphaRenamed, stable serverId="srvA", rawToolName="query") -> MUST PASS
    const resA = await h.handler(
      { toolName: "mcp__AlphaRenamed__query", toolCallId: "tc-ext-a", input: {} },
      { signal: new AbortController().signal },
    );
    assert.equal(
      resA,
      undefined,
      `R03-R4 COUNTEREXAMPLE HIT: renamed srvA:query ('mcp__AlphaRenamed__query') was wrongly blocked: ${JSON.stringify(resA)}`,
    );

    // Server B (different serverId="srvB", SAME rawToolName="query") -> MUST BLOCK
    const resB = await h.handler(
      { toolName: "mcp__Beta__query", toolCallId: "tc-ext-b", input: {} },
      { signal: new AbortController().signal },
    );
    assert.equal(
      resB?.block,
      true,
      `R03-R4 COUNTEREXAMPLE HIT: srvB:query ('mcp__Beta__query') bypassed read-only allowlist!`,
    );

    // Unmapped external MCP tool -> MUST BLOCK (fail-closed)
    const resUnknown = await h.handler(
      { toolName: "mcp__Unknown__query", toolCallId: "tc-ext-u", input: {} },
      { signal: new AbortController().signal },
    );
    assert.equal(resUnknown?.block, true, "Unmapped external MCP tool must fail-closed in read-only session");

    return `stable (serverId, rawToolName) mapping allowed renamed srvA:query, blocked srvB:query & unmapped`;
  }, "MOCK_DEP");
});

// ---------------------------------------------------------------------------
// R11-R4 (P1): No Duplicate User Msg After Stop+Resume, Separate Abort Counts, Unwinding UI, Locked Reorder Guard
// ---------------------------------------------------------------------------
await runSuite("R4_CE", "R11-R4", "Delayed-Auth Stop+Resume Zero Duplicate Msg, Separate Abort Counts, Unwinding State & Locked Reorder Guard", async ({ checkAsync }) => {
  await checkAsync("R11-R4-a: Pi-faithful probe (agent-session.js:781-785,831-843 + agent-loop.js:55-61): initialAbortCalls===1 & lateAbortCalls===1, leaf rolled back via refreshContext(), resume has [probe] ONCE", async () => {
    const { mod } = buildR11HostModule();

    const runScenario = async (seedHistory) => {
      let releaseAuth = null;
      let blockNextAuth = true;
      let isAgentRunActive = false;
      let agentRunAbortRequested = false;
      let initialAbortCalls = 0;
      let lateAbortCalls = 0;
      const modelRequests = [];
      let toolExecs = 0;

      const host = new mod.TestPiSessionHost(async (text, opts) => {
        // Phase 1: _validateModelAndAuth() — isAgentRunActive is FALSE here (agent-session.js:1761-1785)
        if (blockNextAuth) {
          await new Promise((resolve) => { releaseAuth = resolve; });
        }

        // Phase 2: _startRun() — sets active=true, resets abortRequested=false, calls onStarted (agent-session.js:1530-1548)
        isAgentRunActive = true;
        agentRunAbortRequested = false;
        let runSignalAborted = false;
        host.session.agent.abort = () => { runSignalAborted = true; };

        try {
          opts?.preflightResult?.("started");

          // Phase 3: runAgentLoop() (agent-loop.js:55-61 + agent-session.js:781-785,831-843)
          // 3a. agent_start checks _agentRunAbortRequested -> calls agent.abort()
          if (agentRunAbortRequested) {
            host.session.agent.abort();
          }
          // 3b. EVEN IF ABORTED AT agent_start, Pi STILL emits initial user message_start/message_end & appends to SessionManager!
          const userMsg = { role: "user", content: text, images: opts?.images ?? [] };
          host.sessionManager.appendMessage(userMsg);
          host._agentMessages.push(userMsg);
          for (const sub of host._sessionSubscribers) {
            sub({ type: "message_end", message: userMsg });
          }

          // 3c. runLoop() only calls model stream & tools if runSignal is NOT aborted!
          if (!runSignalAborted) {
            modelRequests.push({
              messages: structuredClone(host.session.agent.state.messages),
              images: structuredClone(opts?.images ?? []),
            });
            const asstMsg = { role: "assistant", content: "done" };
            host.sessionManager.appendMessage(asstMsg);
            host._agentMessages.push(asstMsg);
          }
        } finally {
          isAgentRunActive = false;
        }
      });

      // Override session.abort() to model Pi 1.10.0 agent-session.js:2133-2143 & track initial vs late abort SEPARATELY
      host.session.abort = async () => {
        host.abortCalls += 1;
        if (isAgentRunActive) {
          lateAbortCalls += 1;
          agentRunAbortRequested = true;
          host.session.agent.abort();
        } else {
          initialAbortCalls += 1;
        }
      };

      if (seedHistory) {
        host.sessionManager.appendMessage({ role: "user", content: "prior-q" });
        host.sessionManager.appendMessage({ role: "assistant", content: "prior-a" });
        host.session.refreshContext();
      }
      const preLeafId = host.sessionManager.getLeafId();
      const refreshBeforeStop = host.refreshContextCalls;

      host.queue.followUp = [
        { id: "q-probe", text: "probe", attachments: ["a.png"], status: "queued" },
      ];

      const p1 = host.dispatchNextQueued({ expectedItemId: "q-probe", turnId: "turn-r4-1" });
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(releaseAuth, "prompt() should be blocked in auth wait");
      assert.equal(host.queue.followUp[0].status, "starting");

      // User clicks Stop DURING auth wait
      await host.abortTurn();
      assert.equal(initialAbortCalls, 1, "Initial Stop during auth wait must call session.abort() once");
      assert.equal(lateAbortCalls, 0, "No late abort should have fired before auth resolves");
      assert.equal(host.queue.followUp[0].status, "queued");
      assert.equal(host.queue.paused, true);

      // Auth completes late -> triggers late preflightResult("started")
      releaseAuth();
      const r1 = await p1;
      assert.equal(r1.ok, false);
      assert.equal(initialAbortCalls, 1, "initialAbortCalls MUST be exactly 1");
      assert.equal(
        lateAbortCalls,
        1,
        "R11-R4 COUNTEREXAMPLE HIT: lateAbortCalls MUST be 1 separately (removing late session.abort() must fail)!",
      );
      assert.equal(modelRequests.length, 0, "Cancelled attempt MUST issue 0 real model requests");
      assert.equal(toolExecs, 0, "Cancelled attempt MUST execute 0 tools");
      assert.equal(host.turnDoneEvents.length, 1);
      assert.equal(host.turnDoneEvents[0].status, "cancelled");

      // Cancelled attempt's leaked user message MUST be rolled back via pre-start leaf + session.refreshContext()!
      assert.equal(
        host.sessionManager.getLeafId(),
        preLeafId,
        `R11-R4 COUNTEREXAMPLE HIT: cancelled attempt leaked user message onto active branch (leaf=${host.sessionManager.getLeafId()}, expected preStartLeaf=${preLeafId})!`,
      );
      assert.ok(
        host.refreshContextCalls > refreshBeforeStop,
        "R11-R4 COUNTEREXAMPLE HIT: session.refreshContext() was not called to purge leaked user message from agent.state.messages!",
      );
      const leakedInModel = host.session.agent.state.messages.filter((m) => m.role === "user" && m.content === "probe");
      assert.equal(
        leakedInModel.length,
        0,
        `R11-R4 COUNTEREXAMPLE HIT: cancelled attempt left ${leakedInModel.length} leaked 'probe' message(s) in agent.state.messages!`,
      );

      // Explicit user resume -> model input & session tree MUST contain [probe] EXACTLY ONCE (never [probe, probe]!)
      blockNextAuth = false;
      host.queue.paused = false;
      const r2 = await host.dispatchNextQueued({ expectedItemId: "q-probe", turnId: "turn-r4-2" });
      assert.equal(r2.ok, true);
      assert.equal(modelRequests.length, 1);
      const probeInModelInput = modelRequests[0].messages.filter((m) => m.role === "user" && m.content === "probe");
      assert.equal(
        probeInModelInput.length,
        1,
        `R11-R4 COUNTEREXAMPLE HIT: after resume, model input contained 'probe' ${probeInModelInput.length} times (expected EXACTLY 1, never [probe, probe])!`,
      );
      const probeInTree = host.sessionManager
        .buildSessionProjection()
        .messages.filter((m) => m.role === "user" && m.content === "probe");
      assert.equal(
        probeInTree.length,
        1,
        `R11-R4 COUNTEREXAMPLE HIT: after resume, session tree contained 'probe' ${probeInTree.length} times (expected EXACTLY 1)!`,
      );
      assert.deepEqual(modelRequests[0].images, ["a.png"]);
    };

    await runScenario(false); // Fresh session (preStartLeafId === null)
    await runScenario(true);  // Mid-thread session (preStartLeafId === a0)
    return "fresh & mid-thread: initialAbort=1, lateAbort=1, leaked user msg rolled back via refreshContext(), resume has [probe] x1";
  }, "MOCK_DEP");

  await checkAsync("R11-R4-b: queue.updated emits unwinding/canResume state, re-broadcasts when unwinding settles, & ComposerQueueBar disables Resume while unwinding", async () => {
    // 1. Check queue.updated contract in pi-runtime-replacement.md carries unwinding or canResume
    const runtime = readDoc(SPEC_FILES.runtime);
    const queueUpdatedLine = runtime.split("\n").find((l) => l.includes("`queue.updated`："));
    assert.ok(queueUpdatedLine, "Could not locate queue.updated contract line in pi-runtime-replacement.md");
    assert.match(
      queueUpdatedLine,
      /\b(?:unwinding|canResume)\b/,
      `R11-R4 COUNTEREXAMPLE HIT: queue.updated schema missing unwinding/canResume state! Got: ${queueUpdatedLine.trim()}`,
    );

    // 2. Runtime behavior: dispatchNextQueued finally MUST broadcast queue.updated again after unwinding finishes!
    const { mod, block } = buildR11HostModule();
    let releaseAuth = null;
    const host = new mod.TestPiSessionHost(async (_text, opts) => {
      await new Promise((r) => { releaseAuth = r; });
      opts?.preflightResult?.("started");
    });
    host.queue.followUp = [{ id: "q-unwind", text: "Probe unwind", attachments: [], status: "queued" }];
    const p = host.dispatchNextQueued({ expectedItemId: "q-unwind", turnId: "turn-unwind" });
    await new Promise((r) => setTimeout(r, 10));
    await host.abortTurn();
    const eventsBeforeSettle = host.queueEvents.length;
    const lastWhileUnwinding = host.queueEvents[host.queueEvents.length - 1];
    assert.ok(
      lastWhileUnwinding && (lastWhileUnwinding.unwinding === true || lastWhileUnwinding.canResume === false),
      "While old attempt is still unwinding, emitted queue.updated must indicate unwinding=true or canResume=false",
    );

    releaseAuth();
    await p;
    assert.ok(
      host.queueEvents.length > eventsBeforeSettle,
      "R11-R4 COUNTEREXAMPLE HIT: dispatchNextQueued finally did NOT broadcast queue.updated when unwinding finished (UI Resume stays stuck disabled)!",
    );
    const lastAfterSettle = host.queueEvents[host.queueEvents.length - 1];
    assert.ok(
      lastAfterSettle && (lastAfterSettle.unwinding === false || lastAfterSettle.canResume === true),
      "After unwinding settles, final queue.updated must indicate unwinding=false / canResume=true",
    );
    assert.match(
      block.code,
      /finally\s*\{[\s\S]*?emitQueueUpdated\s*\(/,
      "dispatchNextQueued finally block must invoke emitQueueUpdated() after clearing activeStartingAttempt",
    );

    // 3. UI behavior: verbatim ComposerQueueBar disables [queue-resume-btn] while unwinding!
    const queueBlock = findFenceContaining(SPEC_FILES.motion, "export function ComposerQueueBar", "tsx");
    await withJsdomReact(async ({ React, jsxRuntime, rtl, lucideProxy }) => {
      const motionMock = {
        AnimatePresence: ({ children }) => React.createElement(React.Fragment, null, children),
        motion: new Proxy({}, { get: (_, tag) => ({ children, initial, animate, exit, transition, whileDrag, layout, ...rest }) => React.createElement(String(tag), rest, children) }),
        Reorder: {
          Group: ({ children, axis, values, onReorder, ...rest }) => React.createElement("ul", rest, children),
          Item: ({ children, value, dragListener, dragControls, dragElastic, layout, initial, animate, exit, transition, whileDrag, ...rest }) => React.createElement("li", rest, children),
        },
        useDragControls: () => ({ start: () => {} }),
      };
      const queueMod = loadVerbatimInHostRealm(queueBlock.code, "r11-r4-ComposerQueueBar.tsx", true, {
        react: React,
        "react/jsx-runtime": jsxRuntime,
        "lucide-react": lucideProxy,
        "motion/react": motionMock,
        "framer-motion": motionMock,
        "../../lib/motion/presets": { MOTION_SPRING: { listItem: {}, reorder: {} }, MOTION_TRANSITION: { exitFast: {} } },
      });

      let resumeClicks = 0;
      const baseProps = {
        items: [{ id: "q1", text: "Queued item", attachments: [], status: "queued" }],
        isStreaming: false,
        paused: true,
        onReorder: () => {},
        onEditItem: () => {},
        onResumeQueue: () => { resumeClicks += 1; },
        onPromoteToSteer: () => {},
        onRemoveItem: () => {},
      };

      const { rerender } = rtl.render(
        React.createElement(queueMod.ComposerQueueBar, {
          ...baseProps,
          unwinding: true,
          isUnwinding: true,
          canResume: false,
        }),
      );
      const btnUnwinding = rtl.screen.getByTestId("queue-resume-btn");
      assert.equal(
        btnUnwinding.disabled,
        true,
        "R11-R4 COUNTEREXAMPLE HIT: ComposerQueueBar Resume button is NOT disabled while unwinding!",
      );
      rtl.fireEvent.click(btnUnwinding);
      assert.equal(resumeClicks, 0, "Clicking disabled Resume button while unwinding must trigger 0 callbacks");

      rerender(
        React.createElement(queueMod.ComposerQueueBar, {
          ...baseProps,
          unwinding: false,
          isUnwinding: false,
          canResume: true,
        }),
      );
      const btnReady = rtl.screen.getByTestId("queue-resume-btn");
      assert.equal(btnReady.disabled, false, "ComposerQueueBar Resume button must re-enable once unwinding finishes");
      rtl.fireEvent.click(btnReady);
      assert.equal(resumeClicks, 1);
    });

    return "queue.updated schema + post-unwind broadcast + ComposerQueueBar Resume button disable/re-enable all verified";
  }, "MOCK_DEP");

  await checkAsync("R11-R4-c: locked 'starting' reorder guard in BOTH verbatim ComposerQueueBar (Alt+↑ & Reorder.Group) AND Worker reorderQueue", async () => {
    // Part 1: UI verbatim ComposerQueueBar
    const queueBlock = findFenceContaining(SPEC_FILES.motion, "export function ComposerQueueBar", "tsx");
    await withJsdomReact(async ({ React, jsxRuntime, rtl, lucideProxy }) => {
      let lastReorderGroupProps = null;
      const motionMock = {
        AnimatePresence: ({ children }) => React.createElement(React.Fragment, null, children),
        motion: new Proxy({}, { get: (_, tag) => ({ children, initial, animate, exit, transition, whileDrag, layout, ...rest }) => React.createElement(String(tag), rest, children) }),
        Reorder: {
          Group: (props) => {
            lastReorderGroupProps = props;
            const { children, axis, values, onReorder, ...rest } = props;
            return React.createElement("ul", { "data-testid": "mock-reorder-group", ...rest }, children);
          },
          Item: ({ children, value, dragListener, dragControls, dragElastic, layout, initial, animate, exit, transition, whileDrag, ...rest }) => React.createElement("li", rest, children),
        },
        useDragControls: () => ({ start: () => {} }),
      };
      const queueMod = loadVerbatimInHostRealm(queueBlock.code, "r11-r4-c-ComposerQueueBar.tsx", true, {
        react: React,
        "react/jsx-runtime": jsxRuntime,
        "lucide-react": lucideProxy,
        "motion/react": motionMock,
        "framer-motion": motionMock,
        "../../lib/motion/presets": { MOTION_SPRING: { listItem: {}, reorder: {} }, MOTION_TRANSITION: { exitFast: {} } },
      });

      const emittedOrders = [];
      const items = [
        { id: "A", text: "Locked starting item", attachments: [], status: "starting" },
        { id: "B", text: "First movable queued", attachments: [], status: "queued" },
        { id: "C", text: "Second movable queued", attachments: [], status: "queued" },
      ];
      rtl.render(
        React.createElement(queueMod.ComposerQueueBar, {
          items,
          isStreaming: false,
          paused: false,
          onReorder: (next) => emittedOrders.push(next.map((i) => i.id)),
          onEditItem: () => {},
          onPromoteToSteer: () => {},
          onRemoveItem: () => {},
        }),
      );

      // Locate B's row and drag/keyboard reorder button
      const bTextEl = rtl.screen.getByText("First movable queued");
      const bRow = bTextEl.closest("[data-queue-item-status]") || bTextEl.closest("li");
      assert.ok(bRow, "Could not locate row for queued item B");
      const bHandle = rtl.within(bRow).getAllByRole("button")[0];
      rtl.fireEvent.keyDown(bHandle, { key: "ArrowUp", altKey: true });

      const illegalOrder = emittedOrders.find((ord) => ord[0] !== "A");
      assert.equal(
        illegalOrder,
        undefined,
        `R11-R4 COUNTEREXAMPLE HIT: pressing Alt+↑ on B in [A(starting), B(queued), C(queued)] emitted illegal order ${JSON.stringify(illegalOrder)}!`,
      );

      // Also verify Reorder.Group either excludes locked item A OR refuses drag order placing B before A
      if (lastReorderGroupProps && Array.isArray(lastReorderGroupProps.values)) {
        const groupIds = lastReorderGroupProps.values.map((v) => v.id);
        if (groupIds.includes("A")) {
          emittedOrders.length = 0;
          lastReorderGroupProps.onReorder?.([items[1], items[0], items[2]]);
          const illegalDrag = emittedOrders.find((ord) => ord[0] !== "A");
          assert.equal(
            illegalDrag,
            undefined,
            `R11-R4 COUNTEREXAMPLE HIT: Reorder.Group drag emitted illegal order moving B before locked A: ${JSON.stringify(illegalDrag)}!`,
          );
        }
      }

      // Verify valid Alt+↑ on C STILL reorders movable zone [B, C] -> [C, B] while keeping A at index 0
      emittedOrders.length = 0;
      const cTextEl = rtl.screen.getByText("Second movable queued");
      const cRow = cTextEl.closest("[data-queue-item-status]") || cTextEl.closest("li");
      const cHandle = rtl.within(cRow).getAllByRole("button")[0];
      rtl.fireEvent.keyDown(cHandle, { key: "ArrowUp", altKey: true });
      assert.equal(emittedOrders.length, 1, "Alt+↑ on C (movable zone) should emit reordered queue");
      assert.deepEqual(emittedOrders[0], ["A", "C", "B"], "Valid movable-zone reorder must preserve locked A at index 0 and swap C before B");
    });

    // Part 2: Worker verbatim reorderQueue from pi-runtime-replacement.md
    const { mod: r11Mod } = buildR11HostModule();
    const host = new r11Mod.TestPiSessionHost(async () => {});
    let workerReorderFn = typeof host.reorderQueue === "function" ? (ids) => host.reorderQueue(ids) : null;
    if (!workerReorderFn) {
      const reorderBlock = findOptionalFenceContaining(SPEC_FILES.runtime, "reorderQueue", "ts");
      assert.ok(
        reorderBlock,
        "R11-R4 COUNTEREXAMPLE HIT: pi-runtime-replacement.md has NO executable Worker reorderQueue implementation enforcing locked 'starting' index 0!",
      );
      const rMod = evalExtractedModule(reorderBlock.code, {}, "r11-r4-reorderQueue.ts");
      if (typeof rMod.reorderQueue === "function") {
        workerReorderFn = (ids) => {
          const out = rMod.reorderQueue(host.queue.followUp, ids);
          if (Array.isArray(out)) {
            host.queue.followUp = out;
            return { ok: true, items: out };
          }
          if (out && Array.isArray(out.items)) host.queue.followUp = out.items;
          return out;
        };
      }
    }
    assert.ok(
      typeof workerReorderFn === "function",
      "R11-R4 COUNTEREXAMPLE HIT: could not invoke executable Worker reorderQueue from pi-runtime-replacement.md!",
    );

    host.queue.followUp = [
      { id: "A", text: "starting", attachments: [], status: "starting" },
      { id: "B", text: "queued-1", attachments: [], status: "queued" },
      { id: "C", text: "queued-2", attachments: [], status: "queued" },
    ];
    host.queue.paused = true;

    // Attempt illegal move: B ahead of locked starting item A
    const badRes = workerReorderFn(["B", "A", "C"]);
    assert.equal(
      host.queue.followUp[0].id,
      "A",
      `R11-R4 COUNTEREXAMPLE HIT: Worker reorderQueue(['B','A','C']) moved locked 'starting' item out of index 0! Got: ${JSON.stringify(host.queue.followUp.map((i) => i.id))}`,
    );
    assert.equal(host.queue.followUp[0].status, "starting");
    if (badRes && typeof badRes === "object" && "ok" in badRes) {
      // Either rejected (ok: false) or normalized preserving A at index 0 — never moving A
      assert.equal(host.queue.followUp[0].id, "A");
    }
    assert.equal(host.queue.paused, true, "reorderQueue while paused=true must preserve paused=true");

    // Valid reorder keeping A locked at index 0
    workerReorderFn(["A", "C", "B"]);
    assert.deepEqual(
      host.queue.followUp.map((i) => i.id),
      ["A", "C", "B"],
      "Worker reorderQueue(['A','C','B']) must reorder movable queued items while keeping A at index 0",
    );
    assert.equal(host.queue.paused, true);

    return "ComposerQueueBar & Worker reorderQueue both protect locked 'starting' index 0 while allowing movable-zone reorder";
  }, "MOCK_DEP");
});

// ---------------------------------------------------------------------------
// R23-R4 (NEW P1): Subagent Cancel During Auth Wait Must NEVER Start Model Stream or Tools
// ---------------------------------------------------------------------------
await runSuite("R4_CE", "R23-R4", "Subagent Cancel During Auth Wait (Parent Abort & stop_task) Never Starts Model Stream or Tools", async ({ checkAsync }) => {
  const runSubagentAuthCancelProbe = async (cancelMode) => {
    let releaseAuth = null;
    let isAgentRunActive = false;
    let agentRunAbortRequested = false;
    let validSignalModelRequests = 0;
    let totalStreamCalls = 0;
    let toolExecCalls = 0;
    let disposedWhileRunActive = false;
    let runExited = false;
    let idleResolvers = [];

    const { orch, state } = buildSubagentOrchestratorHarness({
      createAgentSessionImpl: ({ createOpts, map, extErr, subscribers, emit }) => {
        const resolveIdle = () => {
          const list = idleResolvers;
          idleResolvers = [];
          for (const fn of list) fn();
        };

        const runToolCallHooks = async (toolName, args) => {
          for (const ext of createOpts.resourceLoader?.opts?.extensionFactories || []) {
            let toolHandler = null;
            ext.factory({
              on(evName, fn) {
                if (evName === "tool_call") toolHandler = fn;
              },
            });
            if (toolHandler) {
              const res = await toolHandler({ toolName, toolCallId: "tc-sub-1", input: args }, { signal: new AbortController().signal });
              if (res?.block) return false;
            }
          }
          return true;
        };

        const baseStreamFn = async (_model, _context, streamOpts) => {
          totalStreamCalls += 1;
          const sigAborted = Boolean(streamOpts?.signal?.aborted);
          if (!sigAborted) {
            validSignalModelRequests += 1;
            const allowed = await runToolCallHooks("read", { path: "README.md" });
            if (allowed) {
              toolExecCalls += 1;
            }
          }
          return {
            stopReason: sigAborted ? "aborted" : "stop",
            content: sigAborted ? [] : [{ type: "text", text: "SHOULD_NOT_RUN" }],
          };
        };

        const session = {
          agent: {
            finishTurn: async () => undefined,
            streamFn: createOpts.streamFn || baseStreamFn,
            abort: () => {},
            state: { messages: [] },
          },
          extensionRunner: { hasHandlers: () => true },
          getActiveToolNames: () => [...map.keys()],
          getToolDefinition: (n) => map.get(n),
          subscribe: (fn) => {
            subscribers.add(fn);
            return () => subscribers.delete(fn);
          },
          waitForIdle: async () => {
            if (!isAgentRunActive) return;
            await new Promise((r) => idleResolvers.push(r));
          },
          abort: async () => {
            // Pi 1.10.0 agent-session.js:2133-2143: abort() during auth wait does NOT set _agentRunAbortRequested!
            if (isAgentRunActive) {
              agentRunAbortRequested = true;
              session.agent.abort();
              await session.waitForIdle();
            }
          },
          prompt: async (_promptText, opts) => {
            state.modelPromptCalls += 1;
            // Phase 1: _validateModelAndAuth() — isAgentRunActive is FALSE!
            await new Promise((resolve) => { releaseAuth = resolve; });

            // Phase 2: _startRun() (agent-session.js:1530-1548) — marks active & RESETS abort flag!
            isAgentRunActive = true;
            agentRunAbortRequested = false;
            runExited = false;
            const runAc = new AbortController();
            session.agent.abort = () => {
              if (!runAc.signal.aborted) runAc.abort(new Error("aborted"));
            };

            try {
              opts?.preflightResult?.("started");

              // Phase 3: runAgentLoop() (agent-session.js:781-785)
              if (agentRunAbortRequested) {
                session.agent.abort();
              }
              // Also honor any before_agent_start extension handlers if registered
              for (const ext of createOpts.resourceLoader?.opts?.extensionFactories || []) {
                let beforeHandler = null;
                ext.factory({
                  on(evName, fn) {
                    if (evName === "before_agent_start") beforeHandler = fn;
                  },
                });
                if (beforeHandler) {
                  try {
                    await beforeHandler({ type: "before_agent_start" }, { signal: runAc.signal });
                  } catch {
                    session.agent.abort();
                  }
                }
              }
              if (agentRunAbortRequested) {
                session.agent.abort();
              }

              // Invoke active streamFn (either wrapped by orchestrator or baseStreamFn)
              let streamResult = null;
              try {
                const activeStream = session.agent.streamFn || baseStreamFn;
                streamResult = await activeStream(createOpts.model, { messages: [] }, { signal: runAc.signal });
              } catch (streamErr) {
                // If wrapped streamFn rejects on abort before reaching baseStreamFn, treat as cleanly aborted!
                streamResult = { stopReason: "aborted", errorMessage: String(streamErr?.message ?? streamErr), content: [] };
              }

              emit({
                type: "message_end",
                message: {
                  role: "assistant",
                  provider: "anthropic",
                  model: "claude-sonnet-4",
                  stopReason: streamResult?.stopReason ?? (runAc.signal.aborted ? "aborted" : "stop"),
                  ...(streamResult?.errorMessage ? { errorMessage: streamResult.errorMessage } : {}),
                  content: streamResult?.content ?? [],
                  usage: { totalTokens: 0, cost: { total: 0 } },
                },
              });
            } finally {
              isAgentRunActive = false;
              runExited = true;
              resolveIdle();
            }
          },
          getLastAssistantText: () => "",
          refreshContext: () => {},
          dispose: () => {
            if (isAgentRunActive) disposedWhileRunActive = true;
            state.disposedSessions += 1;
          },
        };

        return {
          session,
          extensionsResult: {
            errors: extErr,
            extensions: [{ path: "<inline:navis-approval>", handlers: new Map([["tool_call", [() => {}]]]) }],
          },
        };
      },
    });

    const parentAc = new AbortController();
    let earlyRunError = null;
    const runPromise = orch.runSubagent({
      role: cancelMode === "parent" ? "Explore" : "General",
      description: `r23-${cancelMode}`,
      prompt: "inspect cluster",
      ...(cancelMode === "parent" ? { signal: parentAc.signal } : {}),
    });
    runPromise.catch((e) => { earlyRunError = e; });

    // Wait until prompt() is blocked in auth wait
    for (let i = 0; i < 30 && !releaseAuth && !earlyRunError; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    if (earlyRunError) throw earlyRunError;
    assert.ok(releaseAuth, "Subagent prompt() should be blocked inside auth wait");

    // Trigger cancellation DURING auth wait!
    if (cancelMode === "parent") {
      parentAc.abort();
    } else {
      const startedEv = state.emittedEvents.find((e) => e.type === "subagent.started");
      assert.ok(startedEv?.taskId, "Expected subagent.started with taskId");
      if (typeof orch.stopTask === "function") {
        await orch.stopTask(startedEv.taskId);
      } else {
        orch.stoppedTaskIds.add(startedEv.taskId);
        await orch.activeSessions?.get(startedEv.taskId)?.abort();
      }
    }
    await new Promise((r) => setTimeout(r, 10));

    // Release auth wait!
    releaseAuth();
    let res = null;
    try {
      res = await runPromise;
    } catch {
      // Throwing abort error is acceptable as long as single subagent.done(stopped) & cleanup hold
    }

    assert.equal(
      validSignalModelRequests,
      0,
      `R23-R4 COUNTEREXAMPLE HIT (${cancelMode}): cancelled subagent entered model stream with signal.aborted===false (${validSignalModelRequests} real model request(s))!`,
    );
    assert.equal(
      toolExecCalls,
      0,
      `R23-R4 COUNTEREXAMPLE HIT (${cancelMode}): cancelled subagent executed ${toolExecCalls} tool(s)!`,
    );
    assert.equal(runExited, true, "Cleanup must await actual run exit");
    assert.equal(disposedWhileRunActive, false, "childSession.dispose() must NOT run before active run exits");

    const doneEvents = state.emittedEvents.filter((e) => e.type === "subagent.done");
    assert.equal(doneEvents.length, 1, `Expected exactly 1 subagent.done event, got ${doneEvents.length}`);
    assert.equal(doneEvents[0].status, "stopped", `Expected status='stopped', got '${doneEvents[0].status}'`);
    if (res) {
      assert.equal(res.status, "stopped");
    }
    assert.equal(state.activeLeases.size, 0, `Leaked leases: ${state.activeLeases.size}`);
    assert.equal(state.openMcpClients, 0, `Leaked MCP clients: ${state.openMcpClients}`);
    assert.equal(state.activeSlots, 0, `Leaked concurrency slots: ${state.activeSlots}`);
    assert.equal(state.modelManagersOpen, 0, `Leaked ModelRuntimes: ${state.modelManagersOpen}`);
    return `${cancelMode}: 0 valid-signal model reqs, 0 tools, runExited=true, 1 subagent.done(stopped), 0 leaks`;
  };

  await checkAsync("R23-R4-a: parent abort during auth wait -> 0 model streams with valid signal, 0 tool execs, run exit awaited, 1 stopped, 0 leaks", () =>
    runSubagentAuthCancelProbe("parent"),
  );

  await checkAsync("R23-R4-b: stop_task during auth wait -> 0 model streams with valid signal, 0 tool execs, run exit awaited, 1 stopped, 0 leaks", () =>
    runSubagentAuthCancelProbe("stop_task"),
  );
});

// ---------------------------------------------------------------------------
// R07-R4 (P2): Internal-Only invocationId, Go Duplicate Active Key Rejection, Non-Empty Media data & mimeType
// ---------------------------------------------------------------------------
await runSuite("R4_CE", "R07-R4", "Internal-Only invocationId, Go Duplicate Key Rejection & Non-Empty Media data/mimeType", async ({ checkAsync }) => {
  const mcpBlock = findFenceContaining(SPEC_FILES.runtime, "export async function createNavisOpsMcpClient", "ts");
  const mcpMod = evalExtractedModule(
    mcpBlock.code,
    {
      randomUUID: () => crypto.randomUUID(),
      McpClient: class {},
      STATELESS_PROTOCOL_VERSION: "2026-07-28",
      StreamableHttpTransport: class {},
    },
    "r07-r4-piMcpBridge.ts",
  );

  await checkAsync("R07-R4-a: callNavisOpsMcpTool ignores external invocationId='dup-id' (always generates distinct internal UUIDs) & Go rejects duplicate active key", async () => {
    const emittedInvIds = [];
    const client = {
      async request(_method, params) {
        emittedInvIds.push(params._meta?.navisInvocationId);
        return { content: [{ type: "text", text: "ok" }], isError: false };
      },
    };

    // Pass identical external invocationId: "dup-id" across two calls
    await mcpMod.callNavisOpsMcpTool({
      client,
      toolName: "k8s_scale",
      args: { replicas: 1 },
      toolCallId: "call_1",
      taskScope: "sess-1:sub-A",
      invocationId: "dup-id",
    });
    await mcpMod.callNavisOpsMcpTool({
      client,
      toolName: "k8s_scale",
      args: { replicas: 2 },
      toolCallId: "call_1",
      taskScope: "sess-1:sub-A",
      invocationId: "dup-id",
    });

    assert.equal(emittedInvIds.length, 2);
    assert.notEqual(
      emittedInvIds[0],
      "dup-id",
      "R07-R4 COUNTEREXAMPLE HIT: callNavisOpsMcpTool honored external invocationId='dup-id' instead of generating internal UUID!",
    );
    assert.notEqual(
      emittedInvIds[1],
      "dup-id",
      "R07-R4 COUNTEREXAMPLE HIT: callNavisOpsMcpTool honored external invocationId='dup-id' on 2nd call!",
    );
    assert.notEqual(
      emittedInvIds[0],
      emittedInvIds[1],
      "R07-R4 COUNTEREXAMPLE HIT: two calls emitted identical _meta.navisInvocationId!",
    );

    // Check TS parameter signature of callNavisOpsMcpTool does NOT accept external invocationId
    const sigMatch = mcpBlock.code.match(/export\s+async\s+function\s+callNavisOpsMcpTool\s*\(\s*params\s*:\s*\{([\s\S]*?)\}\s*\)/);
    assert.ok(sigMatch, "Could not parse callNavisOpsMcpTool parameter type");
    assert.equal(
      /\binvocationId\??\s*:\s*string/.test(sigMatch[1]),
      false,
      "callNavisOpsMcpTool TS parameter type must NOT expose external invocationId override!",
    );

    // Check R07 section specifies Go ApprovalGate rejects duplicate active key without overwriting
    const runtimeText = readDoc(SPEC_FILES.runtime);
    const r07Match = runtimeText.match(/#### 3\) R07[\s\S]*?(?=\n## 6\.)/);
    assert.ok(r07Match, "Could not locate R07 section");
    assert.match(
      r07Match[0],
      /(?:重复.*(?:键|key|invocationId)|duplicate.*(?:key|invocation)|已存在.*拒绝|拒绝覆盖)/i,
      "R07 must specify Go ApprovalGate rejects duplicate active waiter key without overwriting existing waiter!",
    );

    return `external 'dup-id' ignored -> distinct UUIDs (${emittedInvIds[0].slice(0, 8)} != ${emittedInvIds[1].slice(0, 8)}) + Go duplicate-key guard specified`;
  }, "MOCK_DEP");

  await checkAsync("R07-R4-b: validateCallToolResult rejects empty media data='' & empty mimeType='' on image & audio", async () => {
    const invalidMediaCases = [
      { label: "image data=''", raw: { content: [{ type: "image", data: "", mimeType: "image/png" }] } },
      { label: "image mimeType=''", raw: { content: [{ type: "image", data: "aGVsbG8=", mimeType: "" }] } },
      { label: "audio data=''", raw: { content: [{ type: "audio", data: "", mimeType: "audio/mpeg" }] } },
      { label: "audio mimeType=''", raw: { content: [{ type: "audio", data: "aGVsbG8=", mimeType: "" }] } },
    ];
    for (const c of invalidMediaCases) {
      assert.throws(
        () => mcpMod.validateCallToolResult(c.raw, "test_tool"),
        /data|mimeType|non-empty|empty|invalid/i,
        `R07-R4 COUNTEREXAMPLE HIT: validateCallToolResult ACCEPTED ${c.label}!`,
      );
    }
    // Valid non-empty image & audio still pass
    const okImg = mcpMod.validateCallToolResult({ content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }] }, "test_tool");
    const okAud = mcpMod.validateCallToolResult({ content: [{ type: "audio", data: "aGVsbG8=", mimeType: "audio/mpeg" }] }, "test_tool");
    assert.equal(okImg.content[0].type, "image");
    assert.equal(okAud.content[0].type, "audio");
    return "rejected all 4 empty image/audio data/mimeType cases; accepted valid non-empty image & audio";
  }, "MOCK_DEP");
});

// ---------------------------------------------------------------------------
// R10-R4 (P2): Real Pi 1.10.0 session.refreshContext() With ZERO Fake Injected Refresher
// ---------------------------------------------------------------------------
await runSuite("R4_CE", "R10-R4", "Real Pi 1.10.0 session.refreshContext() (Zero Fake Injected Refresher)", async ({ check, checkAsync }) => {
  const rollbackBlock =
    findOptionalFenceContaining(SPEC_FILES.runtime, "regenerateTurnWithRollback", "ts") ||
    findOptionalFenceContaining(SPEC_FILES.runtime, "regenerateTurn", "ts");
  assert.ok(rollbackBlock, "Could not locate regenerateTurnWithRollback code block in pi-runtime-replacement.md");

  await checkAsync("R10-R4-a: Pi 1.10.0-only mock (ONLY session.refreshContext(), NO fake methods/callbacks): agent.state.messages refreshed to A1 BEFORE prompt() & restored to A2 after auth rollback", async () => {
    const mod = evalExtractedModule(rollbackBlock.code, { fs, path, SessionManager: {} }, "r10-r4-rollback.ts");
    const rollbackFn = mod.regenerateTurnWithRollback || mod.regenerateTurn;
    assert.equal(typeof rollbackFn, "function");

    const runPiFaithfulCase = async (targetUserEntryId, targetParentId, expectedBeforePrompt) => {
      const entries = new Map([
        ["u1", { id: "u1", parentId: null, type: "message", message: { role: "user", content: "first" } }],
        ["a1", { id: "a1", parentId: "u1", type: "message", message: { role: "assistant", content: "reply 1" } }],
        ["u2", { id: "u2", parentId: "a1", type: "message", message: { role: "user", content: "second" } }],
        ["a2", { id: "a2", parentId: "u2", type: "message", message: { role: "assistant", content: "reply 2" } }],
      ]);
      let currentLeafId = "a2";
      const buildProjectionMessages = (leaf) => {
        const chain = [];
        let cur = leaf ? entries.get(leaf) : null;
        while (cur) {
          chain.unshift(cur.id);
          cur = cur.parentId ? entries.get(cur.parentId) : null;
        }
        return chain;
      };
      let agentMessages = buildProjectionMessages(currentLeafId);
      let refreshCalls = 0;
      let persisted = { activeLeafId: "a2" };
      const emittedEvents = [];
      let seenLeafInPrompt = "__NOT_CALLED__";
      let seenMessagesInPrompt = null;

      const sessionManager = {
        getLeafId: () => currentLeafId,
        getEntry: (id) => entries.get(id),
        resetLeaf: () => { currentLeafId = null; },
        branch: (id) => { currentLeafId = id; },
        buildSessionProjection: () => ({ entries: [], messages: buildProjectionMessages(currentLeafId) }),
        buildSessionContext: () => ({ messages: buildProjectionMessages(currentLeafId) }),
      };

      // STRICT Pi 1.10.0 AgentSession shape: ONLY refreshContext(), agent.state.messages, prompt()!
      // ZERO rebuildContext / setMessages / agent.replaceMessages / syncContextFromSessionManager / rebuildAgentMessages!
      const session = {
        agent: {
          state: {
            get messages() { return agentMessages; },
          },
        },
        refreshContext: () => {
          refreshCalls += 1;
          agentMessages = buildProjectionMessages(currentLeafId);
        },
        prompt: async () => {
          seenLeafInPrompt = currentLeafId;
          seenMessagesInPrompt = [...session.agent.state.messages];
          throw new Error("AUTH_FAILED_BEFORE_START");
        },
      };

      await assert.rejects(
        () =>
          rollbackFn({
            sessionManager,
            session,
            targetUserEntryId,
            targetParentId,
            promptText: entries.get(targetUserEntryId).message.content,
            persistActiveLeaf: (leafId) => { persisted = { activeLeafId: leafId }; },
            emitTreeUpdated: (ev) => emittedEvents.push(ev),
            // INTENTIONALLY NO rebuildModelContext callback injected!
          }),
        /AUTH_FAILED_BEFORE_START/,
      );

      // 1. BEFORE entering prompt(): leaf switched AND agent.state.messages already refreshed!
      assert.equal(seenLeafInPrompt, targetParentId);
      assert.deepEqual(
        seenMessagesInPrompt,
        expectedBeforePrompt,
        `R10-R4 COUNTEREXAMPLE HIT (${targetUserEntryId}): entering prompt(), agent.state.messages was stale ${JSON.stringify(seenMessagesInPrompt)} instead of ${JSON.stringify(expectedBeforePrompt)} (session.refreshContext() not called)!`,
      );
      assert.equal(
        refreshCalls,
        2,
        `R10-R4 COUNTEREXAMPLE HIT: expected 2 session.refreshContext() calls (before prompt + after rollback), got ${refreshCalls}!`,
      );

      // 2. AFTER rollback: leaf & agent.state.messages restored to A2, 0 persisted changes, 0 events!
      assert.equal(currentLeafId, "a2");
      assert.deepEqual(session.agent.state.messages, ["u1", "a1", "u2", "a2"]);
      assert.equal(persisted.activeLeafId, "a2");
      assert.equal(emittedEvents.length, 0);
    };

    await runPiFaithfulCase("u2", "a1", ["u1", "a1"]); // Mid-thread -> refreshed to A1 before prompt, restored to A2
    await runPiFaithfulCase("u1", null, []);           // First message -> refreshed to [] before prompt, restored to A2
    return "first (parent=null) & mid-thread (parent=a1) both called real session.refreshContext() x2 (A1 before prompt, A2 after rollback)";
  }, "MOCK_DEP");

  check("R10-R4-b: regenerateTurnWithRollback directly invokes session.refreshContext() and drops non-existent Pi methods", () => {
    assert.match(
      rollbackBlock.code,
      /\.refreshContext\s*\(\s*\)/,
      "R10-R4 COUNTEREXAMPLE HIT: regenerateTurnWithRollback does not call session.refreshContext()!",
    );
    for (const fakeMethod of ["rebuildContext", "setMessages", "replaceMessages", "syncContextFromSessionManager", "rebuildAgentMessages", "syncMessagesFromSession"]) {
      assert.equal(
        rollbackBlock.code.includes(fakeMethod),
        false,
        `R10-R4 COUNTEREXAMPLE HIT: regenerateTurnWithRollback still references non-existent Pi 1.10.0 method '${fakeMethod}'!`,
      );
    }
    return "uses Pi 1.10.0 session.refreshContext() with 0 non-existent fallback methods";
  }, "STATIC_HYGIENE");
});

// ---------------------------------------------------------------------------
// R12-R4 (P2): Real Sonner 2.0.8 Exit-Animation Overlap (Dismiss C + 30ms + Esc on Loading B Preserves Error A)
// ---------------------------------------------------------------------------
await runSuite("R4_CE", "R12-R4", "Real Sonner 2.0.8 Exit-Animation Overlap (Dismiss C + 30ms + Esc on Loading B Preserves Error A)", async ({ check, checkAsync }) => {
  const toastBlock = findFenceContaining(SPEC_FILES.motion, "export const navisToast =", "ts");
  const toasterBlock = findFenceContaining(SPEC_FILES.motion, "export function NavisToaster()", "tsx");

  await withJsdomReact(async ({ dom, React, ReactDOM, jsxRuntime, rtl, lucideProxy, sleepAct, flushSonnerDismiss }) => {
    let sonnerMod = null;
    let sonnerLoadError = null;
    try {
      sonnerMod = loadSonnerModule(React, ReactDOM);
    } catch (err) {
      sonnerLoadError = err;
    }
    const srcTag = sonnerMod ? sonnerMod.__source : "REAL_DEP_MISSING";

    await checkAsync(`R12-R4-a (${srcTag}): show error A, loading B (no close btn), error C -> dismiss C -> wait 30ms -> focus B -> Esc -> error A MUST REMAIN IN DOM`, async () => {
      if (sonnerLoadError) throw sonnerLoadError;
      const toastMod = loadVerbatimInHostRealm(toastBlock.code, "r12-r4-toast.ts", false, { sonner: sonnerMod });
      const toasterMod = loadVerbatimInHostRealm(toasterBlock.code, "r12-r4-NavisToaster.tsx", true, {
        react: React,
        "react/jsx-runtime": jsxRuntime,
        "lucide-react": lucideProxy,
        sonner: sonnerMod,
        "../../lib/feedback/toast": toastMod,
        "../../store/useAppStore": { useAppStore: (sel) => sel({ theme: "dark" }) },
      });

      let windowEscCount = 0;
      const onWinEsc = (e) => { if (e.key === "Escape") windowEscCount += 1; };
      dom.window.addEventListener("keydown", onWinEsc);

      try {
        rtl.render(
          React.createElement(
            React.Fragment,
            null,
            React.createElement("button", { type: "button", "data-testid": "r4-origin-trigger" }, "Origin"),
            React.createElement(toasterMod.NavisToaster),
          ),
        );
        const trigger = rtl.screen.getByTestId("r4-origin-trigger");
        trigger.focus();

        rtl.act(() => {
          toastMod.navisToast.error("Error A: 节点不可达", { id: "r4-err-a" });
          toastMod.navisToast.loading("Loading B: 正在同步配置", { id: "r4-load-b" });
          toastMod.navisToast.error("Error C: 证书即将过期", { id: "r4-err-c" });
        });
        await sleepAct(50);

        const toasterEl = dom.window.document.querySelector("[data-sonner-toaster]");
        assert.ok(toasterEl);
        assert.equal(dom.window.document.querySelectorAll("[data-sonner-toast]").length, 3, "Expected 3 toasts (A, B, C) mounted");

        // Dismiss C and wait 30ms (INSIDE real Sonner 2.0.8 200ms exit animation!)
        rtl.act(() => {
          toastMod.navisToast.dismiss("r4-err-c");
        });
        await sleepAct(30);

        const midCards = [...dom.window.document.querySelectorAll("[data-sonner-toast]")];
        assert.equal(midCards.length, 3, "At 30ms inside Sonner 200ms exit animation, DOM should still hold [C(exiting), B, A]");
        const activeDuringExit = sonnerMod.toast.getToasts();
        assert.equal(activeDuringExit.length, 2, "Sonner getToasts() should already have 2 active toasts [A, B]");

        const cardB = midCards.find((c) => c.textContent?.includes("Loading B: 正在同步配置"));
        assert.ok(cardB, "Could not locate loading card B during exit overlap");
        assert.equal(cardB.querySelector("[data-close-button]"), null, "Real Sonner 2.0.8 loading toast should have NO close button");

        // Focus B and press Escape during C's exit animation!
        rtl.act(() => {
          cardB.focus();
        });
        assert.equal(dom.window.document.activeElement, cardB);

        rtl.act(() => {
          rtl.fireEvent.keyDown(cardB, { key: "Escape", code: "Escape" });
        });
        await flushSonnerDismiss();

        const finalToaster = dom.window.document.querySelector("[data-sonner-toaster]");
        assert.ok(finalToaster, "Toaster list must still exist (persistent error A must not be wiped!)");
        const finalCards = [...dom.window.document.querySelectorAll("[data-sonner-toast]")];
        const cardA = finalCards.find((c) => c.textContent?.includes("Error A: 节点不可达"));
        assert.ok(
          cardA && cardA.getAttribute("data-removed") !== "true",
          `R12-R4 COUNTEREXAMPLE HIT: pressing Esc on loading B during C's 30ms exit animation ACCIDENTALLY DELETED persistent Error A! Final DOM cards: ${JSON.stringify(finalCards.map((c) => c.textContent))}`,
        );
        const cardCAfter = finalCards.find((c) => c.textContent?.includes("Error C: 证书即将过期"));
        assert.equal(cardCAfter, undefined, "Dismissed Error C should have finished exiting");
        assert.equal(windowEscCount, 0, "Esc must not leak to window handler");
        assert.equal(dom.window.document.activeElement, trigger, "Focus must restore to origin trigger");
        return `${sonnerMod.__source}: C exited cleanly, Esc on loading B preserved persistent Error A in DOM, focus restored`;
      } finally {
        dom.window.removeEventListener("keydown", onWinEsc);
        rtl.act(() => { toastMod.navisToast.dismiss(); });
        await flushSonnerDismiss();
        rtl.cleanup();
      }
    }, "REAL_DEP");
  });

  check("R12-R4-b: NavisToaster.tsx contains ZERO reverse-index lookup against toast.getToasts() / data-index", () => {
    assert.equal(
      /toast\.getToasts/.test(toasterBlock.code),
      false,
      "R12-R4 COUNTEREXAMPLE HIT: NavisToaster.tsx still performs toast.getToasts() lookup!",
    );
    assert.equal(
      /getAttribute\(\s*["']data-index["']\s*\)/.test(toasterBlock.code),
      false,
      "R12-R4 COUNTEREXAMPLE HIT: NavisToaster.tsx still reads DOM data-index for reverse-index lookup!",
    );
    assert.equal(
      /activeToasts\.length\s*-\s*1\s*-/.test(toasterBlock.code),
      false,
      "R12-R4 COUNTEREXAMPLE HIT: NavisToaster.tsx still contains reverse-index arithmetic!",
    );
    return "NavisToaster.tsx has 0 toast.getToasts() / data-index reverse-index lookups";
  }, "STATIC_HYGIENE");
}, "REAL_DEP");

// ---------------------------------------------------------------------------
// R22-R4 (P2): Subagent stopReason:'length' Truncation & Missing Final Assistant Message
// ---------------------------------------------------------------------------
await runSuite("R4_CE", "R22-R4", "Subagent stopReason:'length' Truncation & Missing Final Assistant Message Handling", async ({ checkAsync }) => {
  await checkAsync("R22-R4-a: stopReason='length' with empty text MUST NOT report status='done' or 'Subagent completed.'", async () => {
    const { orch, state } = buildSubagentOrchestratorHarness({
      getLastAssistantTextImpl: () => "",
      promptBehavior: async ({ opts, emit }) => {
        opts?.preflightResult?.("started");
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4",
            stopReason: "length",
            content: [],
            usage: { totalTokens: 4096, cost: { total: 0 } },
          },
        });
      },
    });

    let res = null;
    try {
      res = await orch.runSubagent({ role: "Explore", description: "len-empty", prompt: "inspect" });
    } catch {
      // Throwing error is acceptable as long as single subagent.done is non-'done'
    }

    const doneEvents = state.emittedEvents.filter((e) => e.type === "subagent.done");
    assert.equal(doneEvents.length, 1, `Expected 1 subagent.done event, got ${doneEvents.length}`);
    assert.notEqual(
      doneEvents[0].status,
      "done",
      "R22-R4 COUNTEREXAMPLE HIT: stopReason='length' with empty text reported status='done'!",
    );
    assert.notEqual(
      doneEvents[0].summary,
      "Subagent completed.",
      "R22-R4 COUNTEREXAMPLE HIT: stopReason='length' with empty text emitted placeholder 'Subagent completed.'!",
    );
    if (res) {
      assert.equal(res.status, doneEvents[0].status, "Parent tool result status must match subagent.done status");
      assert.notEqual(res.status, "done");
      assert.notEqual(res.summary, "Subagent completed.");
    }
    return `empty length stop -> status='${doneEvents[0].status}' (never 'done' / 'Subagent completed.')`;
  }, "MOCK_DEP");

  await checkAsync("R22-R4-b: stopReason='length' with partial text 'partial output' MUST preserve partial text & explicitly mark truncated/incomplete", async () => {
    const { orch, state } = buildSubagentOrchestratorHarness({
      getLastAssistantTextImpl: () => "partial output",
      promptBehavior: async ({ opts, emit }) => {
        opts?.preflightResult?.("started");
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4",
            stopReason: "length",
            content: [{ type: "text", text: "partial output" }],
            usage: { totalTokens: 4096, cost: { total: 0 } },
          },
        });
      },
    });

    let res = null;
    try {
      res = await orch.runSubagent({ role: "Explore", description: "len-partial", prompt: "inspect" });
    } catch {
      // acceptable if summary/status reported via subagent.done
    }

    const doneEvents = state.emittedEvents.filter((e) => e.type === "subagent.done");
    assert.equal(doneEvents.length, 1);
    const ev = doneEvents[0];
    assert.ok(
      String(ev.summary ?? "").includes("partial output"),
      `R22-R4 COUNTEREXAMPLE HIT: partial output was lost! Got summary: ${JSON.stringify(ev.summary)}`,
    );

    const hasExplicitTruncationMarker = (obj) =>
      obj.status !== "done" ||
      obj.truncated === true ||
      obj.incomplete === true ||
      obj.stopReason === "length";
    assert.equal(
      hasExplicitTruncationMarker(ev),
      true,
      `R22-R4 COUNTEREXAMPLE HIT: stopReason='length' with partial text returned silent clean status='done' without truncation status/flag! Event: ${JSON.stringify(ev)}`,
    );
    assert.match(
      `${ev.status} ${ev.summary ?? ""}`,
      /truncat|incomplete|length|截断|未完成|上限|error/i,
      `R22-R4 COUNTEREXAMPLE HIT: summary/status does not visibly mark output as truncated/incomplete: ${JSON.stringify(ev)}`,
    );
    if (res) {
      assert.equal(res.status, ev.status, "Parent tool result status must match subagent.done");
      assert.ok(String(res.summary ?? "").includes("partial output"));
      assert.equal(hasExplicitTruncationMarker(res), true, "Parent tool result must also carry truncation status/flag");
    }
    return `partial length stop preserved 'partial output' & marked truncated (status='${ev.status}', truncated=${Boolean(ev.truncated)})`;
  }, "MOCK_DEP");

  await checkAsync("R22-R4-c: missing final assistant message (prompt resolves with 0 assistant message_end) MUST report diagnosable status='error', NEVER 'done'/'Subagent completed.'", async () => {
    const { orch, state } = buildSubagentOrchestratorHarness({
      getLastAssistantTextImpl: () => "",
      promptBehavior: async ({ opts }) => {
        opts?.preflightResult?.("started");
        // Intentionally emit ZERO assistant message_end events!
      },
    });

    let res = null;
    try {
      res = await orch.runSubagent({ role: "Explore", description: "no-final-msg", prompt: "inspect" });
    } catch {
      // Throwing diagnosable error is also acceptable if subagent.done is status='error'
    }

    const doneEvents = state.emittedEvents.filter((e) => e.type === "subagent.done");
    assert.equal(doneEvents.length, 1);
    assert.equal(
      doneEvents[0].status,
      "error",
      `R22-R4 COUNTEREXAMPLE HIT: missing final assistant message reported status='${doneEvents[0].status}' instead of 'error'!`,
    );
    assert.notEqual(
      doneEvents[0].summary,
      "Subagent completed.",
      "R22-R4 COUNTEREXAMPLE HIT: missing final assistant message emitted 'Subagent completed.'!",
    );
    if (res) {
      assert.equal(res.status, "error");
      assert.notEqual(res.summary, "Subagent completed.");
    }
    return `missing final assistant message -> status='error' (${doneEvents[0].summary})`;
  }, "MOCK_DEP");
});

// ===========================================================================
// PART C: TYPESCRIPT TRANSPILE CHECK ACROSS ALL ts/tsx BLOCKS IN ALL 4 SPECS
// ===========================================================================
await runSuite("TS_SYNTAX", "TS-SYNTAX", "TypeScript Syntax & Transpile Check Across All 4 Specs", async ({ check }) => {
  for (const [key, filePath] of Object.entries(SPEC_FILES)) {
    const { blocks } = extractFences(readDoc(filePath));
    const tsBlocks = blocks.filter((b) => b.lang === "ts" || b.lang === "tsx");
    for (const b of tsBlocks) {
      check(`TS ${path.basename(filePath)} L${b.startLine}-L${b.endLine} (${b.lang})`, () => {
        let codeToCheck = b.code;
        let wrappedNote = "";
        const trimmed = b.code.trim();
        if (/^(?:\/\/.*\n)*\s*async\s+[a-zA-Z_$][\w$]*\s*\(/.test(trimmed)) {
          codeToCheck = `class __SnippetHost__ {\n${b.code}\n}`;
          wrappedNote = " (wrapped class method snippet)";
        } else if (b.lang === "tsx" && /^(?:\/\/.*\n)*\s*</.test(trimmed)) {
          codeToCheck = `function __SnippetJsx__() {\nreturn (\n${b.code}\n);\n}`;
          wrappedNote = " (wrapped JSX snippet)";
        } else if (/\bawait\b/.test(trimmed) && !/\basync\b/.test(trimmed)) {
          codeToCheck = `async function __SnippetAsync__() {\n${b.code}\n}`;
          wrappedNote = " (wrapped top-level await snippet)";
        }
        const isTsx = b.lang === "tsx";
        const sf = ts.createSourceFile(
          `block_${key}_L${b.startLine}.${b.lang}`,
          codeToCheck,
          ts.ScriptTarget.ES2022,
          true,
          isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
        );
        const parseErrors = sf.parseDiagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error);
        assert.equal(
          parseErrors.length,
          0,
          parseErrors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("; "),
        );
        transpileCjs(codeToCheck, `block_${key}_L${b.startLine}.${b.lang}`, isTsx);
        return `0 syntax errors${wrappedNote}`;
      });
    }
  }
}, "REAL_DEP");

// ===========================================================================
// PART D: CROSS-DOC STATIC HYGIENE CHECKS (8 CHECKS)
// ===========================================================================
const lineCounts = {};
await runSuite("HYGIENE", "HYGIENE", "Cross-Doc Static Hygiene, Line Counts, Links & Consistency", async ({ check }) => {
  for (const [key, filePath] of Object.entries(SPEC_FILES)) {
    check(`Hygiene-LF & fences: ${path.basename(filePath)}`, () => {
      const raw = readDoc(filePath);
      const crlfCount = (raw.match(/\r\n/g) || []).length;
      assert.equal(crlfCount, 0, `Found ${crlfCount} CRLF line endings!`);
      const lineCount = raw.endsWith("\n") ? raw.split("\n").length - 1 : raw.split("\n").length;
      lineCounts[key] = lineCount;
      const { blocks, unclosedStartLine } = extractFences(raw);
      assert.equal(unclosedStartLine, null, `Unclosed code fence at L${unclosedStartLine}`);
      return `${lineCount} LF lines, ${blocks.length} balanced code blocks`;
    });
  }

  check("Hygiene-Links: 0 broken relative or file:// links across all 4 specs", () => {
    const broken = [];
    let totalLinks = 0;
    for (const filePath of Object.values(SPEC_FILES)) {
      const dir = path.dirname(filePath);
      const lines = readDoc(filePath).split("\n");
      let inFence = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*(`{3,}|~{3,})/.test(line)) { inFence = !inFence; continue; }
        if (inFence) continue;
        for (const m of line.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
          const target = m[1].trim();
          if (target.startsWith("http://") || target.startsWith("https://") || target.startsWith("#")) continue;
          totalLinks += 1;
          let resolved = null;
          if (target.startsWith("file:///")) {
            resolved = decodeURIComponent(target.slice("file:///".length).split("#")[0]).replace(/\//g, path.sep);
          } else {
            const rel = target.split("#")[0];
            if (!rel) continue;
            resolved = path.resolve(dir, rel);
          }
          if (resolved && !fs.existsSync(resolved)) {
            broken.push(`${path.basename(filePath)}:L${i + 1} -> ${target} (resolved: ${resolved})`);
          }
        }
      }
    }
    assert.deepEqual(broken, [], `Broken links:\n  ${broken.join("\n  ")}`);
    return `${totalLinks} local/relative links checked, 0 broken`;
  });

  check("Hygiene-Strings: 0 residual 三态终态, 0 active id='navis-main-toaster', 0 active noTools:'all', 0 allowed :8443", () => {
    const allTexts = Object.entries(SPEC_FILES).map(([k, p]) => [k, path.basename(p), readDoc(p)]);
    for (const [, name, text] of allTexts) {
      assert.equal(text.includes("三态终态"), false, `Residual 三态终态 in ${name}`);
      const { blocks } = extractFences(text);
      for (const b of blocks) {
        assert.equal(b.code.includes('id="navis-main-toaster"'), false, `Active id="navis-main-toaster" found in ${name} L${b.startLine}`);
        assert.equal(/noTools:\s*["']all["']/.test(b.code), false, `Active noTools: "all" found in ${name} L${b.startLine}`);
      }
      const lines = text.split("\n");
      lines.forEach((l, idx) => {
        if (l.includes(":8443") && !l.includes("NAVIS_PROXY_SENTINEL")) {
          const isRejection = /拒|禁止|严禁|移除|冲突|return null|硬拒|非默认端口/.test(l);
          assert.equal(isRejection, true, `Suspicious :8443 line (not rejection?) in ${name}:L${idx + 1}: ${l.trim()}`);
        }
      });
    }
    return "0 三态终态, 0 active navis-main-toaster, 0 active noTools:'all', 0 allowed :8443";
  });

  check("Hygiene-R13-Phase1: old ApprovalCard.tsx:125 window keydown listener & 4 isPrimary props scheduled in Phase 1 (NOT Phase 2)", () => {
    const ux = readDoc(SPEC_FILES.ux);
    const motion = readDoc(SPEC_FILES.motion);
    assert.match(ux, /Phase 1.*ApprovalCard\.tsx:125/);
    assert.match(motion, /#### Phase 1[\s\S]*?ApprovalCard\.tsx:125–151[\s\S]*?#### Phase 2/);
    const phase2Match = motion.match(/#### Phase 2([\s\S]*?)#### Phase 3/);
    assert.ok(phase2Match);
    assert.equal(/Phase 2.*(?:移除|删除).*ApprovalCard\.tsx:125/.test(phase2Match[1]), false);
    assert.match(phase2Match[1], /已在 Phase 1 同步清理完毕/);
    return "both ux & motion lock ApprovalCard.tsx:125 + 4 isPrimary removal into Phase 1";
  });

  check("Hygiene-R06-CrossDoc: validation_error revision behavior consistent between runtime & ux specs", () => {
    const ux = readDoc(SPEC_FILES.ux);
    const uxSaysValidationBumpsRev =
      /validation_error.*revision\+\+/.test(ux) ||
      /每次\s*`?validation_error`?\s*或\s*`?reconfirm_required`?\s*原位更新均递增/.test(ux);
    const r06Block = findFenceContaining(SPEC_FILES.runtime, "export function createNavisApprovalExtension", "ts").code;
    const valErrSnippets = [...r06Block.matchAll(/emitUpdated\("validation_error"[^)]*\)/g)];
    assert.ok(valErrSnippets.length >= 4);
    const runtimeBumpsOnValErr = /revision\s*\+=\s*1[\s\S]{0,160}emitUpdated\("validation_error"/.test(r06Block);
    assert.equal(uxSaysValidationBumpsRev, runtimeBumpsOnValErr);
    return "runtime & ux agree on validation_error revision behavior";
  });
}, "STATIC_HYGIENE");

// ===========================================================================
// PART E: MASTER-PLAN CHECKS (5 CHECKS)
// ===========================================================================
await runSuite("MASTER_PLAN", "MASTER-PLAN", "Master Plan Links, Line Counts, Table Integrity & Cross-Doc Consistency", async ({ check }) => {
  const raw = readDoc(MASTER_PLAN_FILE);
  const lines = raw.endsWith("\n") ? raw.split("\n").slice(0, -1) : raw.split("\n");
  const planLineCount = lines.length;
  lineCounts.masterPlan = planLineCount;

  check("Plan-LF & fences: UTF-8 LF, 0 CRLF, balanced code fences", () => {
    const crlf = (raw.match(/\r\n/g) || []).length;
    assert.equal(crlf, 0, `Master plan has ${crlf} CRLF line endings`);
    const { unclosedStartLine } = extractFences(raw);
    assert.equal(unclosedStartLine, null, `Unclosed fence at L${unclosedStartLine}`);
    return `${planLineCount} UTF-8 LF lines, 0 CRLF`;
  });

  check("Plan-Links: 0 broken relative/file links in master plan", () => {
    const dir = path.dirname(MASTER_PLAN_FILE);
    const broken = [];
    let count = 0;
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const target = m[1].trim();
        if (target.startsWith("http://") || target.startsWith("https://") || target.startsWith("#")) continue;
        count += 1;
        const resolved = path.resolve(dir, target.split("#")[0]);
        if (!fs.existsSync(resolved)) broken.push(`L${idx + 1} -> ${target} (${resolved})`);
      }
    });
    assert.deepEqual(broken, [], `Broken links in master plan: ${broken.join("; ")}`);
    return `${count} relative links verified, 0 broken`;
  });

  check("Plan-Counts: §1.1 & §5 line counts match exact on-disk UTF-8 LF counts of all 4 specs & review reports", () => {
    const fmt = (n) => n.toLocaleString("en-US");
    const totalSpecs = lineCounts.runtime + lineCounts.ux + lineCounts.visual + lineCounts.motion;
    assert.ok(raw.includes(`${fmt(lineCounts.runtime)} 行`), `Missing runtime count ${fmt(lineCounts.runtime)}`);
    assert.ok(raw.includes(`${fmt(lineCounts.ux)} 行`), `Missing ux count ${fmt(lineCounts.ux)}`);
    assert.ok(raw.includes(`${fmt(lineCounts.visual)} 行`), `Missing visual count ${fmt(lineCounts.visual)}`);
    assert.ok(raw.includes(`${fmt(lineCounts.motion)} 行`), `Missing motion count ${fmt(lineCounts.motion)}`);
    assert.ok(raw.includes(`**${fmt(totalSpecs)} 行**`), `Missing total count **${fmt(totalSpecs)} 行**`);

    const countLines = (p) => {
      const t = readDoc(p);
      return t.endsWith("\n") ? t.split("\n").length - 1 : t.split("\n").length;
    };
    const r1Lines = countLines(REVIEW_FILES.r1);
    const r2Lines = countLines(REVIEW_FILES.r2);
    assert.ok(raw.includes(`（${r1Lines} 行）`), `Review R1 line count mismatch: disk=${r1Lines}`);
    assert.ok(raw.includes(`（${r2Lines} 行）`), `Review R2 line count mismatch: disk=${r2Lines}`);
    return `specs=${lineCounts.runtime}/${lineCounts.ux}/${lineCounts.visual}/${lineCounts.motion} (sum=${totalSpecs}); reviews=${r1Lines}/${r2Lines}`;
  });

  check("Plan-Header & Directives: honest status phrasing, 0 '已逐项闭环修订', 0 active '三态终态', R13 Phase 1, R15 2-stage, 0.3 preconditions", () => {
    assert.equal(raw.includes("已逐项闭环修订"), false, "Residual overclaim '已逐项闭环修订'");
    const activeSanTaiLines = lines.filter((l) => l.includes("三态终态") && !/0\s*处残留\s*`三态终态`/.test(l));
    assert.deepEqual(activeSanTaiLines, [], `Residual active '三态终态': ${activeSanTaiLines.join("; ")}`);
    assert.ok(raw.includes("2026-12-17-pi-harness-and-design-system-review-round-2.md"));
    const s03 = raw.match(/\*\*0\.3[\s\S]*?(?=\n- \*\*Phase 0 二元验收门禁)/);
    assert.ok(s03, "Section 0.3 not found");
    for (const reqId of ["R19", "R03", "R06", "R07", "R10", "R11"]) {
      assert.ok(s03[0].includes(reqId), `0.3 missing precondition ${reqId}`);
    }
    const p1 = raw.match(/### Phase 1([\s\S]*?)### Phase 2/);
    const p2 = raw.match(/### Phase 2([\s\S]*?)### Phase 3/);
    assert.ok(p1 && p2);
    assert.match(p1[1], /ApprovalCard\.tsx:125/);
    assert.match(p2[1], /已于 Phase 1 `1\.4` 随 Keep-Alive 同步移除/);
    assert.ok(raw.includes("validation_error` 不递增 `revision`"));
    assert.ok(raw.includes("reconfirm_required` 递增 `revision++`"));
    assert.ok(raw.includes("editableInput: true"));
    assert.ok(raw.includes("R15 Phase 0") && raw.includes("R15 Phase 1"));
    return "header, 0.3 preconditions, R13 Phase 1, R15 2-stage, R06 semantics verified";
  });

  check("Plan-Section5-Tables: historical Round 1 R01-R18 preserved intact & honest 6-col three-state matrix (all 未集成)", () => {
    const s5Idx = raw.indexOf("## 五、评审与验证结果");
    assert.ok(s5Idx >= 0);
    const s5 = raw.slice(s5Idx);
    const r2HeadingIdx = s5.indexOf("### 2026-12-17（Astra 第二轮复审修订与独立提取示例验证");
    assert.ok(r2HeadingIdx > 0, "Missing Round 2 heading in Section 5");

    const r1Part = s5.slice(0, r2HeadingIdx);
    const restPart = s5.slice(r2HeadingIdx);

    const r1Rows = r1Part.split("\n").filter((l) => /^\|\s*\*\*R\d{2}\*\*\s*\|/.test(l));
    assert.equal(r1Rows.length, 18, `Expected 18 historical Round 1 rows (R01-R18), got ${r1Rows.length}`);
    for (let i = 1; i <= 18; i++) {
      const id = `R${String(i).padStart(2, "0")}`;
      assert.ok(r1Rows.some((r) => r.includes(`**${id}**`)), `Missing ${id} in Round 1 historical table`);
    }

    const r2HeaderLine = restPart.split("\n").find((l) => l.startsWith("| 编号 |"));
    assert.ok(r2HeaderLine, "Missing three-state table header");
    const headerCols = r2HeaderLine.split("|").slice(1, -1).map((c) => c.trim());
    assert.equal(headerCols.length, 6, `Expected 6 columns in three-state table, got ${headerCols.length}`);
    assert.equal(headerCols[3], "规范修订完成");
    assert.ok(headerCols[4].startsWith("示例验证通过"));
    assert.equal(headerCols[5], "集成测试通过");

    const latestRows = restPart.split("\n").filter((l) => /^\|\s*\*\*R\d{2}\*\*\s*\|/.test(l));
    assert.ok(latestRows.length >= 21, `Expected at least 21 rows (R01-R21+), got ${latestRows.length}`);
    for (let i = 1; i <= 21; i++) {
      const id = `R${String(i).padStart(2, "0")}`;
      const row = latestRows.find((r) => r.includes(`**${id}**`));
      assert.ok(row, `Missing ${id} in three-state table`);
      const cols = row.replace(/\\\|/g, "§").split("|").slice(1, -1).map((c) => c.trim());
      assert.equal(cols.length, 6, `Row ${id} expected 6 columns, got ${cols.length}`);
      assert.ok(cols[5].includes("未集成"), `Row ${id} col 6 must honestly state 未集成, got: ${cols[5]}`);
    }
    return `R1 preserved (18 rows R01-R18); three-state table (${latestRows.length} rows x 6 cols, all honestly 未集成)`;
  });
}, "STATIC_HYGIENE");

// ===========================================================================
// Print Categorized & Evidence-Tier Summary Report
// ===========================================================================
const scriptSha256 = crypto.createHash("sha256").update(fs.readFileSync(__filename)).digest("hex");

console.log("====================================================================");
console.log(" Navis Executable Design Spec Verification Report (R2 + R3 + R4 CE)");
console.log("====================================================================");
console.log(`Script: scripts/verify-design-specs.mjs | SHA-256: ${scriptSha256}`);
console.log(`Node: ${process.version} | TypeScript: ${ts.version}`);
console.log(`Real Deps: webFetch=${realDepAudit.webFetch} | sonner=${realDepAudit.sonner} | ts=${realDepAudit.typescript}`);
console.log("Line counts (UTF-8 LF):", JSON.stringify(lineCounts));
console.log("");

for (const cat of CATEGORIES) {
  const catSuites = suiteResults.filter((s) => s.category === cat.key);
  const catPassed = catSuites.reduce((a, s) => a + s.passedCount, 0);
  const catFailed = catSuites.reduce((a, s) => a + s.failedCount, 0);
  const catStatus = catFailed === 0 ? "PASS" : "FAIL";
  console.log(`--- [${catStatus}] ${cat.title} (${catPassed}/${catPassed + catFailed}) ---`);
  for (const s of catSuites) {
    const status = s.failedCount === 0 ? "PASS" : "FAIL";
    console.log(`[${status}] ${s.id} — ${s.name} (${s.passedCount}/${s.passedCount + s.failedCount})`);
    for (const c of s.checks) {
      const tierTag = c.tier === "STATIC_HYGIENE" ? "STATIC/HYGIENE" : c.tier;
      if (c.ok) {
        console.log(`  ✓ [${tierTag}] ${c.label}${c.detail ? ` — ${c.detail}` : ""}`);
      } else {
        console.log(`  ✗ [${tierTag}] ${c.label}`);
        console.log(`      ERROR: ${c.error}`);
      }
    }
    if (s.suiteError) {
      console.log(`  ✗ SUITE CRASH: ${s.suiteError}`);
    }
  }
  console.log("");
}

console.log("--- Category Breakdown ---");
for (const cat of CATEGORIES) {
  const catSuites = suiteResults.filter((s) => s.category === cat.key);
  const catPassed = catSuites.reduce((a, s) => a + s.passedCount, 0);
  const catFailed = catSuites.reduce((a, s) => a + s.failedCount, 0);
  console.log(`  ${cat.title.padEnd(38)}: ${catPassed}/${catPassed + catFailed} passed (${catFailed} failed)`);
}

console.log("\n--- Evidence Tier Breakdown (REAL_DEP vs MOCK_DEP vs STATIC/HYGIENE) ---");
const tierStats = new Map(EVIDENCE_TIERS.map((t) => [t.key, { passed: 0, failed: 0 }]));
let realDepRuntimePassed = 0;
let realDepRuntimeFailed = 0;
let realDepTranspilePassed = 0;
let realDepTranspileFailed = 0;
for (const s of suiteResults) {
  for (const c of s.checks) {
    const st = tierStats.get(c.tier) || tierStats.get("MOCK_DEP");
    if (c.ok) st.passed += 1;
    else st.failed += 1;
    if (c.tier === "REAL_DEP") {
      if (s.category === "TS_SYNTAX") {
        if (c.ok) realDepTranspilePassed += 1;
        else realDepTranspileFailed += 1;
      } else {
        if (c.ok) realDepRuntimePassed += 1;
        else realDepRuntimeFailed += 1;
      }
    }
  }
  if (s.suiteError) {
    const st = tierStats.get(s.defaultTier) || tierStats.get("MOCK_DEP");
    st.failed += 1;
  }
}
for (const t of EVIDENCE_TIERS) {
  const st = tierStats.get(t.key);
  const total = st.passed + st.failed;
  const label = t.key === "STATIC_HYGIENE" ? "STATIC/HYGIENE" : t.key;
  console.log(`  ${label.padEnd(16)}: ${st.passed}/${total} passed (${st.failed} failed) — ${t.title}`);
}
console.log(
  `    REAL_DEP detail -> Runtime (webFetch.ts + ${realDepAudit.sonner}+React+jsdom): ${realDepRuntimePassed}/${realDepRuntimePassed + realDepRuntimeFailed} passed (${realDepRuntimeFailed} failed) | TS syntax transpile: ${realDepTranspilePassed}/${realDepTranspilePassed + realDepTranspileFailed} passed (${realDepTranspileFailed} failed)`,
);

console.log("\n--- R16 Exact OKLCH -> sRGB & WCAG 2.1 Contrast Table (12 Solid White-Text Pairs) ---");
for (const row of r16Table) {
  console.log(
    `  ${row.theme.padEnd(5)} | ${row.token.padEnd(25)} | ${row.hex} | ${row.oklch.padEnd(25)} | OKLCH ${row.crOklch}:1 | Hex ${row.crHex}:1 | gamut=${row.inGamut}`,
  );
}

console.log("\n====================================================================");
console.log(`TOTAL CHECKS: ${totalChecks} | PASSED: ${totalChecks - totalFailed} | FAILED: ${totalFailed}`);
console.log("====================================================================");

if (sharedJsdomEnv) sharedJsdomEnv.dispose();
process.exit(totalFailed === 0 ? 0 : 1);

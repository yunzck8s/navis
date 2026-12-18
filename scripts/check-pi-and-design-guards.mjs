#!/usr/bin/env node
/**
 * Phase 4 Static Boundary, Hygiene & 4-Way Consistency Guardrails (ADR-0004 / R08 / R12-R18).
 *
 * Enforces:
 * 1. Legacy `apps/desktop/src/workers/agent/` is deleted and `NAVIS_AGENT_ENGINE` is removed from `src/`.
 * 2. Zero `ai` or `@ai-sdk/*` imports in `apps/desktop/src/main/` and `apps/desktop/src/workers/`.
 * 3. `apps/desktop/package.json` retains `@ai-sdk/react` + `ai`, pins Pi 1.10.0, and has zero
 *    direct declarations of the 6 removed server `@ai-sdk/*` packages, `@earendil-works/pi-codemode`,
 *    or `quickjs-wasi`.
 * 4. Renderer hygiene across `apps/desktop/src/renderer/src/`:
 *    - Zero `--claude`, `--codex-purple`, `ClaudeStarburst`, `useToastStore`, `ToastViewport`,
 *      `id="navis-main-toaster"`, `data-transparency="opaque"`, `transition-all`.
 *    - Zero `addEventListener("keydown")` or `isPrimary` in `ApprovalCard.tsx`.
 *    - Every `visualDuration` property inside an object literal pairs with explicit `bounce`.
 *    - Zero `backdrop-filter` or `backdrop-blur` inside `components/k8s/`.
 * 5. 4-way governance consistency across `ADR-0004`, `CODING_STANDARDS.md`,
 *    `apps/desktop/package.json` (+ `electron-builder.yml`), and `scripts/run-check.mjs`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const errors = [];

function fail(rule, message) {
  errors.push(`[${rule}] ${message}`);
}

function rel(filePath) {
  return path.relative(repoRoot, filePath).replace(/\\/g, "/");
}

function walkFiles(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Strips `//` line comments and `/* ... *\/` block comments while preserving string literals
 * and newline positions so line numbers stay accurate.
 */
function stripComments(source) {
  let out = "";
  let i = 0;
  const len = source.length;
  let quote = null;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

// ---------------------------------------------------------------------------
// 1. Legacy runtime deletion & transitional flag removal
// ---------------------------------------------------------------------------
const legacyAgentDir = path.join(repoRoot, "apps/desktop/src/workers/agent");
if (fs.existsSync(legacyAgentDir)) {
  fail("legacy-runtime", `Legacy directory still exists: ${rel(legacyAgentDir)}`);
}

const desktopSrcFiles = walkFiles(path.join(repoRoot, "apps/desktop/src"), [
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
]);
for (const file of desktopSrcFiles) {
  const raw = fs.readFileSync(file, "utf8");
  if (raw.includes("NAVIS_AGENT_ENGINE")) {
    fail(
      "legacy-flag",
      `Transitional NAVIS_AGENT_ENGINE reference still exists in ${rel(file)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// 2. Zero `ai` or `@ai-sdk/*` imports in src/main/ and src/workers/
// ---------------------------------------------------------------------------
const forbiddenAiImportRe =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](?:ai|@ai-sdk\/[^"']+)["']/g;

for (const subdir of ["apps/desktop/src/main", "apps/desktop/src/workers"]) {
  const files = walkFiles(path.join(repoRoot, subdir), [
    ".ts",
    ".tsx",
    ".js",
    ".mjs",
  ]);
  for (const file of files) {
    const code = stripComments(fs.readFileSync(file, "utf8"));
    for (const match of code.matchAll(forbiddenAiImportRe)) {
      fail(
        "server-ai-sdk-ban",
        `${rel(file)}:${lineNumberAt(code, match.index ?? 0)} imports forbidden Vercel AI SDK package (${match[0].trim()})`,
      );
    }
  }
}

// Also guard renderer against importing server-side @ai-sdk/* or streamText/generateText
const rendererDir = path.join(repoRoot, "apps/desktop/src/renderer/src");
const rendererCodeFiles = walkFiles(rendererDir, [".ts", ".tsx", ".js", ".mjs"]);
const rendererAllFiles = walkFiles(rendererDir, [".ts", ".tsx", ".js", ".mjs", ".css"]);

const forbiddenRendererAiRe =
  /(?:from\s+|import\s*\(\s*)["']@ai-sdk\/(?!react["'])[^"']+["']/g;
for (const file of rendererCodeFiles) {
  const code = stripComments(fs.readFileSync(file, "utf8"));
  for (const match of code.matchAll(forbiddenRendererAiRe)) {
    fail(
      "renderer-ai-boundary",
      `${rel(file)}:${lineNumberAt(code, match.index ?? 0)} imports forbidden server provider SDK (${match[0].trim()})`,
    );
  }
}

// ---------------------------------------------------------------------------
// 3. apps/desktop/package.json dependency discipline
// ---------------------------------------------------------------------------
const desktopPkgPath = path.join(repoRoot, "apps/desktop/package.json");
const desktopPkg = JSON.parse(fs.readFileSync(desktopPkgPath, "utf8"));
const allDesktopDeps = {
  ...(desktopPkg.dependencies ?? {}),
  ...(desktopPkg.devDependencies ?? {}),
  ...(desktopPkg.optionalDependencies ?? {}),
  ...(desktopPkg.peerDependencies ?? {}),
};

for (const requiredRendererDep of ["@ai-sdk/react", "ai"]) {
  if (!desktopPkg.dependencies?.[requiredRendererDep]) {
    fail(
      "package-deps",
      `apps/desktop/package.json must retain "${requiredRendererDep}" in dependencies (ADR-0003/0004 Renderer boundary)`,
    );
  }
}

for (const piPkg of [
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-mcp",
]) {
  if (desktopPkg.dependencies?.[piPkg] !== "1.10.0") {
    fail(
      "package-deps",
      `apps/desktop/package.json must pin "${piPkg}" to "1.10.0" (found ${JSON.stringify(desktopPkg.dependencies?.[piPkg])})`,
    );
  }
}

const forbiddenDirectDeps = [
  "@ai-sdk/anthropic",
  "@ai-sdk/openai",
  "@ai-sdk/openai-compatible",
  "@ai-sdk/google",
  "@ai-sdk/mcp",
  "@ai-sdk/provider",
  "@earendil-works/pi-codemode",
  "quickjs-wasi",
];
for (const dep of forbiddenDirectDeps) {
  if (Object.hasOwn(allDesktopDeps, dep)) {
    fail(
      "package-deps",
      `apps/desktop/package.json must NOT directly declare "${dep}"`,
    );
  }
}

// ---------------------------------------------------------------------------
// 4. Renderer Design System, Toast, Motion & K8s Opacity Hygiene
// ---------------------------------------------------------------------------
const forbiddenRendererPatterns = [
  { label: "--claude", re: /--claude\b/g },
  { label: "--codex-purple", re: /--codex-purple\b/g },
  { label: "ClaudeStarburst", re: /\bClaudeStarburst\b/g },
  { label: "useToastStore", re: /\buseToastStore\b/g },
  { label: "ToastViewport", re: /\bToastViewport\b/g },
  { label: 'id="navis-main-toaster"', re: /id\s*=\s*["']navis-main-toaster["']/g },
  {
    label: 'data-transparency="opaque"',
    re: /data-transparency\s*=\s*["']opaque["']/g,
  },
  { label: "transition-all", re: /\btransition-all\b/g },
];

for (const file of rendererAllFiles) {
  const raw = fs.readFileSync(file, "utf8");
  for (const { label, re } of forbiddenRendererPatterns) {
    re.lastIndex = 0;
    for (const match of raw.matchAll(re)) {
      fail(
        "renderer-hygiene",
        `${rel(file)}:${lineNumberAt(raw, match.index ?? 0)} contains forbidden token ${label}`,
      );
    }
  }
}

// 4b. ApprovalCard.tsx must NOT attach keydown listeners or use isPrimary (R13)
const approvalCardPath = path.join(rendererDir, "components/ApprovalCard.tsx");
if (!fs.existsSync(approvalCardPath)) {
  fail("approval-card", `Expected file missing: ${rel(approvalCardPath)}`);
} else {
  const code = stripComments(fs.readFileSync(approvalCardPath, "utf8"));
  if (/addEventListener\s*\(\s*["']keydown["']/.test(code)) {
    fail(
      "approval-card",
      `${rel(approvalCardPath)} must not attach window/document keydown listeners (use centralized ApprovalShortcutArbiter)`,
    );
  }
  if (/\bisPrimary\b/.test(code)) {
    fail(
      "approval-card",
      `${rel(approvalCardPath)} must not reference legacy isPrimary prop`,
    );
  }
}

// 4c. Every `visualDuration` in an object literal must pair with explicit `bounce`
function findEnclosingBraceRange(code, pos) {
  let depth = 0;
  let openIdx = -1;
  for (let i = pos - 1; i >= 0; i -= 1) {
    const ch = code[i];
    if (ch === "}") depth += 1;
    else if (ch === "{") {
      if (depth === 0) {
        openIdx = i;
        break;
      }
      depth -= 1;
    }
  }
  if (openIdx === -1) return null;

  depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx === -1) return null;
  return { openIdx, closeIdx };
}

for (const file of rendererCodeFiles) {
  const code = stripComments(fs.readFileSync(file, "utf8"));
  for (const match of code.matchAll(/\bvisualDuration\b/g)) {
    const idx = match.index ?? 0;
    // Skip function parameter declarations like `(visualDuration: number, bounce: number)`
    const beforeSlice = code.slice(Math.max(0, idx - 60), idx);
    const lastParenOpen = beforeSlice.lastIndexOf("(");
    const lastBraceOpen = beforeSlice.lastIndexOf("{");
    const lastParenClose = beforeSlice.lastIndexOf(")");
    const inParenWithoutBrace =
      lastParenOpen > lastParenClose && lastParenOpen > lastBraceOpen;
    if (inParenWithoutBrace) continue;

    // Must be an object property key (`visualDuration:` or shorthand `visualDuration,` / `visualDuration}`)
    const after = code.slice(idx + "visualDuration".length).trimStart();
    if (!after.startsWith(":") && !after.startsWith(",") && !after.startsWith("}")) {
      continue;
    }

    const range = findEnclosingBraceRange(code, idx);
    if (!range) {
      fail(
        "motion-visual-duration",
        `${rel(file)}:${lineNumberAt(code, idx)} has visualDuration outside an object literal`,
      );
      continue;
    }
    const objBody = code.slice(range.openIdx, range.closeIdx + 1);
    if (!/\bbounce\s*[:,}]/.test(objBody)) {
      fail(
        "motion-visual-duration",
        `${rel(file)}:${lineNumberAt(code, idx)} defines visualDuration without sibling bounce in the same transition object`,
      );
    }
  }
}

// 4d. Zero backdrop-filter or backdrop-blur inside components/k8s/
const k8sDir = path.join(rendererDir, "components/k8s");
const k8sFiles = walkFiles(k8sDir, [".ts", ".tsx", ".css"]);
for (const file of k8sFiles) {
  const raw = fs.readFileSync(file, "utf8");
  for (const match of raw.matchAll(/backdrop-filter|backdrop-blur/gi)) {
    fail(
      "k8s-no-backdrop",
      `${rel(file)}:${lineNumberAt(raw, match.index ?? 0)} contains forbidden "${match[0]}" in K8s workspace`,
    );
  }
}

// ---------------------------------------------------------------------------
// 5. 4-Way Governance Consistency Check (R18)
//    ADR-0004 <-> CODING_STANDARDS.md <-> apps/desktop/package.json <-> scripts/run-check.mjs
// ---------------------------------------------------------------------------
const adrPath = path.join(repoRoot, "docs/adr/0004-pi-agent-runtime.md");
const standardsPath = path.join(repoRoot, "CODING_STANDARDS.md");
const runCheckPath = path.join(repoRoot, "scripts/run-check.mjs");
const rootPkgPath = path.join(repoRoot, "package.json");
const builderYmlPath = path.join(repoRoot, "apps/desktop/electron-builder.yml");

const adrText = fs.existsSync(adrPath) ? fs.readFileSync(adrPath, "utf8") : "";
const standardsText = fs.existsSync(standardsPath)
  ? fs.readFileSync(standardsPath, "utf8")
  : "";
const runCheckText = fs.existsSync(runCheckPath)
  ? fs.readFileSync(runCheckPath, "utf8")
  : "";
const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, "utf8"));
const builderYml = fs.existsSync(builderYmlPath)
  ? fs.readFileSync(builderYmlPath, "utf8")
  : "";

if (!/^status:\s*accepted$/m.test(adrText)) {
  fail("4-way-consistency", "docs/adr/0004-pi-agent-runtime.md must have `status: accepted`");
}
for (const token of [
  "@earendil-works/pi-coding-agent",
  "@ai-sdk/react",
  "@earendil-works/pi-codemode",
  "quickjs-wasi",
  "smartUnpack: false",
]) {
  if (!adrText.includes(token)) {
    fail("4-way-consistency", `ADR-0004 missing required governance token: ${token}`);
  }
}

for (const token of [
  "ADR-0004",
  "1.10.0",
  "@ai-sdk/react",
  "apps/desktop/src/main/",
  "apps/desktop/src/workers/",
  "@earendil-works/pi-codemode",
  "quickjs-wasi",
  "smartUnpack: false",
  "check:guards",
]) {
  if (!standardsText.includes(token)) {
    fail("4-way-consistency", `CODING_STANDARDS.md missing required governance token: ${token}`);
  }
}

if (!runCheckText.includes('"check:guards"') || !runCheckText.includes('"check:fuses"')) {
  fail(
    "4-way-consistency",
    'scripts/run-check.mjs must invoke both "check:guards" and "check:fuses"',
  );
}
if (
  !rootPkg.scripts?.["check:guards"]?.includes("scripts/check-pi-and-design-guards.mjs")
) {
  fail(
    "4-way-consistency",
    'Root package.json must map "check:guards" to scripts/check-pi-and-design-guards.mjs',
  );
}
if (!/smartUnpack:\s*false/.test(builderYml)) {
  fail(
    "4-way-consistency",
    "apps/desktop/electron-builder.yml must lock `smartUnpack: false` (Decision 3A / R08)",
  );
}

// ---------------------------------------------------------------------------
// Electron-builder puts the app and all extraResources under app/ in AppX.
const appxManifest = fs.readFileSync(
  path.join(repoRoot, "apps/desktop/build/AppxManifest.template.xml"),
  "utf8",
);
if (!/Category="windows\.service"[^>]*Executable="app\\resources\\bin\\navis-cowork-svc\.exe"/.test(appxManifest)) {
  fail("appx", "VM service executable must point to app\\resources\\bin\\navis-cowork-svc.exe");
}

// Report
// ---------------------------------------------------------------------------
if (errors.length > 0) {
  console.error(`[check:guards] FAILED (${errors.length} violation(s)):`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `[check:guards] PASS — legacy runtime removed, 0 server @ai-sdk/* imports, ` +
    `renderer hygiene (${rendererAllFiles.length} files), K8s opacity (${k8sFiles.length} files), ` +
    `and 4-way governance (ADR-0004 / CODING_STANDARDS / package.json / run-check) verified.`,
);

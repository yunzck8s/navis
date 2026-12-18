import fs from "node:fs";
import path from "node:path";
import type {
  BashOperations,
  EditOperations,
  FindOperations,
  LsOperations,
  ReadOperations,
  WriteOperations,
} from "@earendil-works/pi-coding-agent";
import type { ExecutionMode, FolderMount } from "@navis/ipc-contract";
import { sanitizeCredentialFreeProxyUrl } from "../../shared/workerEnv.js";

/**
 * Default 6 security hide rules applied across Local & VM modes.
 * Note: `uploads/.context/<id>.json` diagnostic snapshots are explicitly exempted
 * from hideGlobs for read/grep while strictly remaining read-only (`EROFS` on write/delete).
 */
export const DEFAULT_HIDE_GLOBS: readonly string[] = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  ".ssh/**",
  ".aws/**",
];

export const INTERNAL_SESSION_FILES = new Set([
  "session.json",
  "transcript.jsonl",
  "agent-messages.jsonl",
  "pi-session.jsonl",
]);

export const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
export const MAX_EXEC_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024;
export const DEFAULT_GLOB_LIMIT = 500;
export const DEFAULT_GREP_LIMIT = 200;
export const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;

const SENSITIVE_ENV_EXACT = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENROUTER_API_KEY",
  "MOONSHOT_API_KEY",
  "KIMI_API_KEY",
  "ZHIPU_API_KEY",
  "DASHSCOPE_API_KEY",
  "MINIMAX_API_KEY",
  "NAVIS_API_KEY",
  "NAVIS_LEASE_TOKEN",
  "NAVIS_MCP_TOKEN",
  "NAVIS_DAEMON_TOKEN",
  "KUBECONFIG",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
]);

const SENSITIVE_ENV_SUFFIX = /(_API_KEY|_AUTH_TOKEN|_SECRET_KEY|_PRIVATE_KEY)$/i;
const PROXY_ENV_CANONICAL_NAMES = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
]);
const LOOPBACK_NO_PROXY_ENTRIES = ["127.0.0.1", "localhost", "::1"] as const;

export type ExecutionAccessErrorCode =
  | "EROFS"
  | "EACCES"
  | "PATH_BLOCKED"
  | "HIDDEN_PATH";

export class ExecutionAccessError extends Error {
  readonly code: ExecutionAccessErrorCode;
  readonly requiresUpgradeRwd: boolean;
  readonly mountId?: string;
  readonly targetPath?: string;

  constructor(
    code: ExecutionAccessErrorCode,
    message: string,
    opts?: {
      requiresUpgradeRwd?: boolean;
      mountId?: string;
      targetPath?: string;
    },
  ) {
    super(message);
    this.name = "ExecutionAccessError";
    this.code = code;
    this.requiresUpgradeRwd = Boolean(opts?.requiresUpgradeRwd);
    this.mountId = opts?.mountId;
    this.targetPath = opts?.targetPath;
  }
}

export interface NavisGrepParams {
  pattern: string;
  path?: string;
  glob?: string;
  ignoreCase?: boolean;
  literal?: boolean;
  context?: number;
  limit?: number;
  signal?: AbortSignal;
}

export interface NavisGrepMatch {
  path: string;
  line: number;
  text: string;
  isContext?: boolean;
}

export interface NavisGrepResult {
  matches: NavisGrepMatch[];
  matchLimitReached: boolean;
}

export interface BackgroundBashOptions {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onOutputChunk?: (stream: "stdout" | "stderr", chunk: string) => void;
}

export interface BackgroundBashResult {
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
}

/**
 * Unified pluggable Operations bundle backing Pi 1.10.0 tools in both Local and VM modes.
 */
export interface NavisOperationsBundle {
  readonly mode: ExecutionMode;
  readonly rootDir: string;
  updateMounts(mounts: FolderMount[], hideGlobs: string[]): void;
  readonly readOps: ReadOperations;
  readonly writeOps: WriteOperations;
  readonly editOps: EditOperations;
  readonly lsOps: LsOperations;
  readonly findOps: FindOperations;
  readonly bashOps: BashOperations;
  grep(params: NavisGrepParams): Promise<NavisGrepResult>;
  execBackgroundBash(opts: BackgroundBashOptions): Promise<BackgroundBashResult>;
  validateRawInputPath(rawPath: string): void;
  /** Reads raw bytes with backend truncation / containment enforcement (for `read_pdf`). */
  readFileBytes(rawPath: string): Promise<{ buffer: Buffer; truncated: boolean; sizeBytes: number }>;
}

/**
 * Identifies structured K8s / SSH diagnostic context handoff snapshots written under
 * `uploads/.context/<id>.json`. These are strictly read-only (`EROFS` on write/delete)
 * and explicitly exempt from `DEFAULT_HIDE_GLOBS` / dot-directory filtering.
 */
export function isDiagnosticContextPath(candidatePath: string): boolean {
  const clean = candidatePath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
  if (!clean || clean.includes("..") || clean.includes("\0")) {
    return false;
  }
  return (
    /^uploads\/\.context\/[^/]+\.json$/i.test(clean) ||
    /^\.context\/[^/]+\.json$/i.test(clean)
  );
}

/**
 * Converts a POSIX glob pattern (`*`, `**`, `?`, `{a,b}`) into a RegExp.
 */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replace(/\\/g, "/");
  let re = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    const next = normalized[i + 1];
    if (ch === "*") {
      if (next === "*") {
        if (normalized[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (ch === "{") {
      const closeIdx = normalized.indexOf("}", i + 1);
      if (closeIdx > i + 1) {
        const inner = normalized
          .slice(i + 1, closeIdx)
          .split(",")
          .map((alt) => alt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join("|");
        re += `(?:${inner})`;
        i = closeIdx;
      } else {
        re += "\\{";
      }
    } else if (/[.+^$()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re, process.platform === "win32" ? "i" : undefined);
}

/**
 * Checks whether a relative path matches any hideGlob rule, always exempting
 * read-only diagnostic snapshots at `uploads/.context/<id>.json`.
 */
export function matchesHideGlobs(
  candidatePath: string,
  hideGlobs: readonly string[],
): boolean {
  if (hideGlobs.length === 0) {
    return false;
  }
  const posixPath = candidatePath
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
  if (!posixPath) {
    return false;
  }
  if (isDiagnosticContextPath(posixPath)) {
    return false;
  }
  const segments = posixPath.split("/").filter(Boolean);
  const baseName = segments[segments.length - 1] ?? posixPath;

  for (const rawGlob of hideGlobs) {
    const glob = rawGlob.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!glob) continue;
    const regex = globToRegExp(glob);
    if (regex.test(posixPath)) {
      return true;
    }
    if (!glob.includes("/")) {
      if (regex.test(baseName) || segments.some((seg) => regex.test(seg))) {
        return true;
      }
    } else {
      if (glob.startsWith("**/")) {
        const subRegex = globToRegExp(glob.slice(3));
        if (subRegex.test(posixPath)) {
          return true;
        }
      }
      for (let i = 1; i < segments.length; i++) {
        if (regex.test(segments.slice(i).join("/"))) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * R04 secondary defense-in-depth child-shell environment sanitizer:
 * - Strips all sensitive API keys, tokens, secrets, and KUBECONFIG
 * - Strips ALL case variants of `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` carrying
 *   credentials, `@`, query/hash, path, or unparseable syntax via `sanitizeCredentialFreeProxyUrl`
 * - Enforces loopback `NO_PROXY` / `no_proxy` bypass (`127.0.0.1,localhost,::1`)
 */
export function sanitizeChildProcessEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  const noProxyParts: string[] = [];

  for (const [key, value] of Object.entries(sourceEnv)) {
    if (typeof value !== "string" || value.length === 0) continue;
    const upper = key.toUpperCase();

    if (PROXY_ENV_CANONICAL_NAMES.has(upper)) {
      const safeProxy = sanitizeCredentialFreeProxyUrl(value);
      if (safeProxy) {
        env[key] = safeProxy;
      }
      continue;
    }

    if (upper === "NO_PROXY") {
      noProxyParts.push(
        ...value
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      );
      continue;
    }

    if (SENSITIVE_ENV_EXACT.has(upper) || SENSITIVE_ENV_SUFFIX.test(upper)) {
      continue;
    }

    env[key] = value;
  }

  const mergedNoProxy = Array.from(
    new Set([...noProxyParts, ...LOOPBACK_NO_PROXY_ENTRIES]),
  ).join(",");
  env.NO_PROXY = mergedNoProxy;
  env.no_proxy = mergedNoProxy;

  return env;
}

export function resolveWindowsShell(): { command: string; argsPrefix: string[] } {
  const candidates = [
    process.env.NAVIS_GIT_BASH_PATH,
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return { command: candidate, argsPrefix: ["-c"] };
      }
    } catch {
      // Ignore stat error and try next candidate
    }
  }

  return {
    command: "powershell.exe",
    argsPrefix: ["-NoProfile", "-NonInteractive", "-Command"],
  };
}

export function resolveShellCommand(): { command: string; argsPrefix: string[] } {
  if (process.platform === "win32") {
    return resolveWindowsShell();
  }
  if (fs.existsSync("/bin/bash")) {
    return { command: "/bin/bash", argsPrefix: ["-c"] };
  }
  return { command: "/bin/sh", argsPrefix: ["-c"] };
}

export function containsBinaryBytes(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

export function detectMagicImageMimeType(buf: Buffer): string | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (buf.length >= 6) {
    const header6 = buf.subarray(0, 6).toString("ascii");
    if (header6 === "GIF87a" || header6 === "GIF89a") {
      return "image/gif";
    }
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

export function isBlockedVmBackingPath(raw: string): boolean {
  const slash = raw.trim().replace(/\\/g, "/");
  if (!slash) return false;
  const cleaned = path.posix.normalize(slash).toLowerCase();
  return (
    cleaned === "/run/navis/9p" ||
    cleaned.startsWith("/run/navis/9p/") ||
    cleaned === "/mnt/host" ||
    cleaned.startsWith("/mnt/host/")
  );
}

export function formatAccessError(err: unknown): string {
  if (err instanceof ExecutionAccessError) {
    if (err.requiresUpgradeRwd) {
      return `[${err.code}] ${err.message} (Hint: call mcp__cowork__allow_cowork_file_delete to request RWD upgrade for mount ${err.mountId ?? "target"}.)`;
    }
    return `[${err.code}] ${err.message}`;
  }
  if (
    err &&
    typeof err === "object" &&
    "code" in err &&
    "requiresUpgradeRwd" in err &&
    (err as { requiresUpgradeRwd?: boolean }).requiresUpgradeRwd
  ) {
    const e = err as { code?: string; message?: string };
    return `[${e.code ?? "EACCES"}] ${e.message ?? String(err)} (Hint: call mcp__cowork__allow_cowork_file_delete to request RWD upgrade.)`;
  }
  return err instanceof Error ? err.message : String(err);
}

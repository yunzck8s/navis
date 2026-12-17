import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ensureKubectlScript, kubectlSetupCommand } from "./vmKubectl.js";
import type { ExecutionMode, FolderMount } from "@navis/ipc-contract";
import {
  getNativeBridge,
  type NavisNativeAddon,
} from "../../main/nativeBridge.js";
import {
  evaluateMountMode,
  type FsOperation,
  SessionPathTranslator,
} from "../../main/pathSecurity.js";
import type {
  AgentHostBridge,
  ExecCommandOptions,
  ExecCommandResult,
  ExecutionBackend,
  FileReadResult,
  FileWriteResult,
  GlobOptions,
  GrepMatch,
  GrepOptions,
} from "./types.js";

const DEFAULT_MAX_READ_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const MAX_EXEC_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024; // 256 KiB
const DEFAULT_GLOB_LIMIT = 500;
const DEFAULT_GREP_LIMIT = 200;
const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB

const INTERNAL_SESSION_FILES = new Set([
  "session.json",
  "transcript.jsonl",
  "agent-messages.jsonl",
]);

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
]);

const SENSITIVE_ENV_SUFFIX = /(_API_KEY|_AUTH_TOKEN|_SECRET_KEY|_PRIVATE_KEY)$/i;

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

/**
 * Converts a POSIX glob pattern (`*`, `**`, `?`, `{a,b}`) into a RegExp.
 */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replace(/\\/g, "/");
  let re = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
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
  const segments = posixPath.split("/").filter(Boolean);
  const baseName = segments[segments.length - 1] ?? posixPath;

  for (const rawGlob of hideGlobs) {
    const glob = rawGlob.trim().replace(/\\/g, "/");
    if (!glob) continue;
    const regex = globToRegExp(glob);
    if (regex.test(posixPath)) {
      return true;
    }
    if (!glob.includes("/")) {
      if (regex.test(baseName) || segments.some((seg) => regex.test(seg))) {
        return true;
      }
    } else if (glob.startsWith("**/")) {
      const subRegex = globToRegExp(glob.slice(3));
      if (subRegex.test(posixPath)) {
        return true;
      }
    }
  }
  return false;
}

export function sanitizeChildProcessEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (SENSITIVE_ENV_EXACT.has(upper) || SENSITIVE_ENV_SUFFIX.test(upper)) {
      continue;
    }
    env[key] = value;
  }
  return env;
}

function resolveWindowsShell(): { command: string; argsPrefix: string[] } {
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

function resolveShellCommand(): { command: string; argsPrefix: string[] } {
  if (process.platform === "win32") {
    return resolveWindowsShell();
  }
  if (fs.existsSync("/bin/bash")) {
    return { command: "/bin/bash", argsPrefix: ["-c"] };
  }
  return { command: "/bin/sh", argsPrefix: ["-c"] };
}

function containsBinaryBytes(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

function isBlockedVmBackingPath(raw: string): boolean {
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

interface ResolvedLocalTarget {
  hostPath: string;
  matchedRoot: string;
  relativePath: string;
  zone: "uploads" | "outputs" | "mount" | "workspace";
  mount?: FolderMount;
}

export interface LocalExecutionBackendOptions {
  sessionId: string;
  workspaceDir: string;
  mounts: FolderMount[];
  hideGlobs: string[];
  nativeBridge?: NavisNativeAddon;
}

/**
 * Local-mode execution backend protected by:
 * - `@navis/native` `safe_fs` (`validatePathWithinRoot`, `readSafeFile`, `writeSafeFile`)
 * - `SessionPathTranslator` + `ro` / `rw` / `rwd` / `off` mount policies
 * - `hideGlobs` file visibility enforcement
 * - Stripped LLM credentials in child environments
 * - `@navis/native` Windows Job Object (`KILL_ON_JOB_CLOSE`) to prevent zombie trees
 */
export class LocalExecutionBackend implements ExecutionBackend {
  readonly mode: ExecutionMode = "local";
  readonly rootDir: string;
  private readonly sessionId: string;
  private readonly uploadsDir: string;
  private readonly outputsDir: string;
  private readonly native: NavisNativeAddon;
  private readonly translator: SessionPathTranslator;
  private mounts: FolderMount[];
  private hideGlobs: string[];

  constructor(options: LocalExecutionBackendOptions) {
    this.sessionId = options.sessionId;
    this.rootDir = path.resolve(options.workspaceDir);
    this.uploadsDir = path.join(this.rootDir, "uploads");
    this.outputsDir = path.join(this.rootDir, "outputs");
    this.mounts = [...options.mounts];
    this.hideGlobs = [...options.hideGlobs];
    this.native = options.nativeBridge ?? getNativeBridge();
    this.translator = new SessionPathTranslator(
      this.sessionId,
      this.rootDir,
      this.mounts,
    );
  }

  updateMounts(mounts: FolderMount[], hideGlobs: string[]): void {
    this.mounts = [...mounts];
    this.hideGlobs = [...hideGlobs];
    this.translator.setMounts(this.mounts);
  }

  private tryValidateInRoot(root: string, candidate: string): string | null {
    try {
      return this.native.validatePathWithinRoot(root, candidate);
    } catch {
      return null;
    }
  }

  private resolveLocalPath(
    targetPath: string,
    operation: FsOperation,
  ): ResolvedLocalTarget {
    const trimmed = targetPath.trim();
    if (!trimmed) {
      throw new ExecutionAccessError("PATH_BLOCKED", "Path is required");
    }
    if (trimmed.includes("\0")) {
      throw new ExecutionAccessError(
        "PATH_BLOCKED",
        "Path contains NUL byte",
        { targetPath: trimmed },
      );
    }

    let match: Omit<ResolvedLocalTarget, "relativePath"> | null = null;

    if (trimmed.startsWith("/sessions/")) {
      let mapped: ReturnType<SessionPathTranslator["vmToHost"]>;
      try {
        mapped = this.translator.vmToHost(trimmed);
      } catch (err) {
        throw new ExecutionAccessError(
          "PATH_BLOCKED",
          err instanceof Error ? err.message : String(err),
          { targetPath: trimmed },
        );
      }
      const root =
        mapped.zone === "uploads"
          ? this.uploadsDir
          : mapped.zone === "outputs"
            ? this.outputsDir
            : path.resolve(mapped.mount!.hostPath);
      const safePath = this.native.validatePathWithinRoot(
        root,
        mapped.hostPath,
      );
      match = {
        hostPath: safePath,
        matchedRoot: root,
        zone: mapped.zone,
        mount: mapped.mount,
      };
    } else {
      const candidate = path.isAbsolute(trimmed)
        ? path.resolve(trimmed)
        : path.resolve(this.rootDir, trimmed);

      // 1. Check uploads/ (strictly read-only for agent)
      const inUploads = this.tryValidateInRoot(this.uploadsDir, candidate);
      if (inUploads) {
        match = {
          hostPath: inUploads,
          matchedRoot: this.uploadsDir,
          zone: "uploads",
        };
      }

      // 2. Check outputs/ (read/write/delete allowed)
      if (!match) {
        const inOutputs = this.tryValidateInRoot(this.outputsDir, candidate);
        if (inOutputs) {
          match = {
            hostPath: inOutputs,
            matchedRoot: this.outputsDir,
            zone: "outputs",
          };
        }
      }

      // 3. Check configured folder mounts
      if (!match) {
        for (const mount of this.mounts) {
          if (!mount.hostPath) continue;
          const mountRoot = path.resolve(mount.hostPath);
          const inMount = this.tryValidateInRoot(mountRoot, candidate);
          if (inMount) {
            match = {
              hostPath: inMount,
              matchedRoot: mountRoot,
              zone: "mount",
              mount,
            };
            break;
          }
        }
      }

      // 4. Check workspace root itself
      if (!match) {
        const inWorkspace = this.tryValidateInRoot(this.rootDir, candidate);
        if (inWorkspace) {
          match = {
            hostPath: inWorkspace,
            matchedRoot: this.rootDir,
            zone: "workspace",
          };
        }
      }
    }

    if (!match) {
      throw new ExecutionAccessError(
        "PATH_BLOCKED",
        `Path escapes allowed workspace and mounted directories: ${targetPath}`,
        { targetPath },
      );
    }

    // The validator returns a canonical host path. Use the same spelling for
    // its root so relative paths cannot acquire spurious ".." segments.
    const matchedRoot = fs.realpathSync(match.matchedRoot);
    const resolved: ResolvedLocalTarget = {
      ...match,
      matchedRoot,
      relativePath: path.relative(matchedRoot, match.hostPath),
    };

    // Enforce zone & mount mode policies
    if (resolved.zone === "uploads" && operation !== "read") {
      throw new ExecutionAccessError(
        "EROFS",
        "Session uploads/ directory is read-only; write artifacts to outputs/ instead.",
        { targetPath: resolved.hostPath },
      );
    }

    if (resolved.zone === "workspace" && operation !== "read") {
      const relPosix = resolved.relativePath.replace(/\\/g, "/");
      if (INTERNAL_SESSION_FILES.has(relPosix)) {
        throw new ExecutionAccessError(
          "EACCES",
          `Cannot modify internal session metadata file: ${relPosix}`,
          { targetPath: resolved.hostPath },
        );
      }
    }

    if (resolved.zone === "mount" && resolved.mount) {
      const decision = evaluateMountMode(resolved.mount, operation);
      if (!decision.allowed) {
        const code: ExecutionAccessErrorCode =
          resolved.mount.mode === "ro" ? "EROFS" : "EACCES";
        throw new ExecutionAccessError(
          code,
          decision.reason ??
            `Access denied on mount "${resolved.mount.name}" (${resolved.mount.mode})`,
          {
            requiresUpgradeRwd: decision.requiresUpgradeRwd,
            mountId: resolved.mount.id,
            targetPath: resolved.hostPath,
          },
        );
      }
    }

    // Enforce hideGlobs visibility policy
    const checkPath = resolved.relativePath || path.basename(resolved.hostPath);
    if (matchesHideGlobs(checkPath, this.hideGlobs)) {
      throw new ExecutionAccessError(
        "HIDDEN_PATH",
        `Access denied: path matches hideGlobs policy (${targetPath})`,
        { targetPath: resolved.hostPath },
      );
    }

    return resolved;
  }

  async readFile(
    targetPath: string,
    maxBytes = DEFAULT_MAX_READ_BYTES,
  ): Promise<FileReadResult> {
    const resolved = this.resolveLocalPath(targetPath, "read");
    const limit = Math.max(1, maxBytes);

    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved.hostPath);
    } catch (err) {
      throw new Error(
        `Failed to read "${targetPath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (stat.isDirectory()) {
      throw new Error(`Path is a directory, not a regular file: ${targetPath}`);
    }

    const sizeBytes = stat.size;
    let buf: Buffer;
    let truncated = false;

    if (sizeBytes > limit) {
      truncated = true;
      buf = Buffer.alloc(limit);
      const fd = fs.openSync(resolved.hostPath, "r");
      try {
        const bytesRead = fs.readSync(fd, buf, 0, limit, 0);
        buf = buf.subarray(0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
    } else {
      buf = this.native.readSafeFile(
        resolved.matchedRoot,
        resolved.relativePath || ".",
        limit,
      );
    }

    const isBinary = containsBinaryBytes(buf);
    return {
      content: isBinary ? "" : buf.toString("utf8"),
      sizeBytes,
      truncated,
      isBinary,
    };
  }

  async writeFile(
    targetPath: string,
    content: string,
  ): Promise<FileWriteResult> {
    const resolved = this.resolveLocalPath(targetPath, "write");
    const buf = Buffer.from(content, "utf8");
    const writtenPath = this.native.writeSafeFile(
      resolved.matchedRoot,
      resolved.relativePath,
      buf,
      true,
    );
    return {
      path: writtenPath,
      bytesWritten: buf.byteLength,
    };
  }

  async glob(opts: GlobOptions): Promise<string[]> {
    const base = opts.cwd
      ? this.resolveLocalPath(opts.cwd, "read")
      : {
          hostPath: this.rootDir,
          matchedRoot: this.rootDir,
          relativePath: "",
          zone: "workspace" as const,
        };

    const limit = opts.limit ?? DEFAULT_GLOB_LIMIT;
    const matcher = globToRegExp(opts.pattern);
    const includeDotGit = opts.pattern.includes(".git");
    const includeNodeModules = opts.pattern.includes("node_modules");
    const results: string[] = [];

    const walk = (dir: string, relPrefix: string): void => {
      if (opts.signal?.aborted || results.length >= limit) {
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (opts.signal?.aborted || results.length >= limit) {
          return;
        }
        if (entry.name === ".git" && !includeDotGit) continue;
        if (entry.name === "node_modules" && !includeNodeModules) continue;

        const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (matchesHideGlobs(relPosix, this.hideGlobs)) {
          continue;
        }
        if (
          base.zone === "workspace" &&
          !relPrefix &&
          INTERNAL_SESSION_FILES.has(entry.name)
        ) {
          continue;
        }

        const fullPath = path.join(dir, entry.name);
        // Reject symlinks escaping the allowed root
        if (!this.tryValidateInRoot(base.matchedRoot, fullPath)) {
          continue;
        }

        if (entry.isDirectory()) {
          walk(fullPath, relPosix);
        } else if (entry.isFile()) {
          if (matcher.test(relPosix) || (!opts.pattern.includes("/") && matcher.test(entry.name))) {
            results.push(relPosix);
          }
        }
      }
    };

    if (fs.existsSync(base.hostPath)) {
      walk(base.hostPath, "");
    }
    return results;
  }

  async grep(opts: GrepOptions): Promise<GrepMatch[]> {
    const base = opts.cwd
      ? this.resolveLocalPath(opts.cwd, "read")
      : {
          hostPath: this.rootDir,
          matchedRoot: this.rootDir,
          relativePath: "",
          zone: "workspace" as const,
        };

    let regex: RegExp;
    try {
      regex = new RegExp(opts.pattern, opts.caseInsensitive ? "i" : undefined);
    } catch (err) {
      throw new Error(
        `Invalid grep regex "${opts.pattern}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const limit = opts.limit ?? DEFAULT_GREP_LIMIT;
    const globMatcher = opts.glob ? globToRegExp(opts.glob) : null;
    const matches: GrepMatch[] = [];

    const walk = (dir: string, relPrefix: string): void => {
      if (opts.signal?.aborted || matches.length >= limit) {
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (opts.signal?.aborted || matches.length >= limit) {
          return;
        }
        if (entry.name === ".git" || entry.name === "node_modules") continue;

        const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (matchesHideGlobs(relPosix, this.hideGlobs)) {
          continue;
        }
        if (
          base.zone === "workspace" &&
          !relPrefix &&
          INTERNAL_SESSION_FILES.has(entry.name)
        ) {
          continue;
        }

        const fullPath = path.join(dir, entry.name);
        if (!this.tryValidateInRoot(base.matchedRoot, fullPath)) {
          continue;
        }

        if (entry.isDirectory()) {
          walk(fullPath, relPosix);
        } else if (entry.isFile()) {
          if (
            globMatcher &&
            !globMatcher.test(relPosix) &&
            !globMatcher.test(entry.name)
          ) {
            continue;
          }
          try {
            const st = fs.statSync(fullPath);
            if (st.size > MAX_GREP_FILE_BYTES) continue;
            const buf = this.native.readSafeFile(
              base.matchedRoot,
              path.relative(base.matchedRoot, fullPath),
              MAX_GREP_FILE_BYTES,
            );
            if (containsBinaryBytes(buf)) continue;
            const lines = buf.toString("utf8").split(/\r?\n/);
            for (let i = 0; i < lines.length && matches.length < limit; i++) {
              if (regex.test(lines[i])) {
                matches.push({
                  path: relPosix,
                  line: i + 1,
                  text: lines[i].slice(0, 500),
                });
              }
            }
          } catch {
            // Skip unreadable files
          }
        }
      }
    };

    if (fs.existsSync(base.hostPath)) {
      walk(base.hostPath, "");
    }
    return matches;
  }

  async execBash(opts: ExecCommandOptions): Promise<ExecCommandResult> {
    const cwdTarget = opts.cwd
      ? this.resolveLocalPath(opts.cwd, "read").hostPath
      : this.rootDir;

    if (opts.signal?.aborted) {
      throw new DOMException("Command aborted", "AbortError");
    }

    const timeoutMs = Math.min(
      Math.max(1000, opts.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS),
      MAX_EXEC_TIMEOUT_MS,
    );
    const maxOut = Math.max(
      1024,
      opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
    );

    const { command: shellCmd, argsPrefix } = resolveShellCommand();
    const env = sanitizeChildProcessEnv();
    const startMs = Date.now();

    return new Promise<ExecCommandResult>((resolve, reject) => {
      const child = spawn(shellCmd, [...argsPrefix, opts.command], {
        cwd: cwdTarget,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const jobId =
        typeof child.pid === "number"
          ? this.native.createProcessJob(child.pid, true)
          : undefined;

      let remaining = maxOut;
      let truncated = false;
      let timedOut = false;
      let aborted = false;
      let stdout = "";
      let stderr = "";
      let settled = false;

      const appendChunk = (stream: "stdout" | "stderr", chunk: Buffer) => {
        const text = chunk.toString("utf8");
        if (remaining <= 0) {
          truncated = true;
          return;
        }
        const byteLen = Buffer.byteLength(text, "utf8");
        let kept = text;
        if (byteLen > remaining) {
          kept = Buffer.from(text, "utf8").subarray(0, remaining).toString("utf8");
          remaining = 0;
          truncated = true;
        } else {
          remaining -= byteLen;
        }
        if (stream === "stdout") {
          stdout += kept;
        } else {
          stderr += kept;
        }
        if (kept) {
          opts.onOutputChunk?.(stream, kept);
        }
      };

      const terminateTree = () => {
        if (jobId) {
          this.native.terminateProcessJob(jobId, 1);
        } else {
          try {
            child.kill("SIGKILL");
          } catch {
            // Process may already have exited
          }
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        terminateTree();
      }, timeoutMs);

      const onAbort = () => {
        aborted = true;
        terminateTree();
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      const cleanup = () => {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        if (jobId) {
          this.native.closeProcessJob(jobId);
        }
      };

      child.stdout.on("data", (d: Buffer) => appendChunk("stdout", d));
      child.stderr.on("data", (d: Buffer) => appendChunk("stderr", d));

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      });

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (aborted) {
          reject(new DOMException("Command aborted", "AbortError"));
          return;
        }
        resolve({
          exitCode: timedOut ? -1 : (code ?? -1),
          stdout,
          stderr,
          truncated,
          timedOut,
          durationMs: Date.now() - startMs,
        });
      });
    });
  }
}

export interface VmExecutionBackendOptions {
  sessionId: string;
  mounts: FolderMount[];
  hideGlobs: string[];
  bridge: AgentHostBridge;
}

/**
 * VM-mode execution backend that routes 100% of file I/O and Shell execution
 * through `AgentHostBridge` (`vmFsRead` / `vmFsWrite` / `vmExec`) -> Main
 * `VmClient` -> `vmproto` -> `guestd` -> `fsguard` FUSE.
 *
 * NEVER accesses the host filesystem directly.
 */
export class VmExecutionBackend implements ExecutionBackend {
  readonly mode: ExecutionMode = "vm";
  readonly rootDir: string;
  private readonly sessionId: string;
  private readonly bridge: AgentHostBridge;
  private mounts: FolderMount[];
  private hideGlobs: string[];

  constructor(options: VmExecutionBackendOptions) {
    this.sessionId = options.sessionId;
    this.rootDir = `/sessions/${options.sessionId}`;
    this.bridge = options.bridge;
    this.mounts = [...options.mounts];
    this.hideGlobs = [...options.hideGlobs];
  }

  updateMounts(mounts: FolderMount[], hideGlobs: string[]): void {
    this.mounts = [...mounts];
    this.hideGlobs = [...hideGlobs];
  }

  private findMountForVmPath(vmPath: string): FolderMount | undefined {
    for (const mount of this.mounts) {
      const mountRoot = path.posix.normalize(mount.vmPath).replace(/\/+$/, "");
      if (vmPath === mountRoot || vmPath.startsWith(`${mountRoot}/`)) {
        return mount;
      }
    }
    return undefined;
  }

  private resolveVmPath(rawPath: string, operation: FsOperation): string {
    const trimmed = rawPath.trim();
    if (!trimmed) {
      throw new ExecutionAccessError("PATH_BLOCKED", "VM path is required");
    }
    if (trimmed.includes("\0")) {
      throw new ExecutionAccessError(
        "PATH_BLOCKED",
        "VM path contains NUL byte",
        { targetPath: trimmed },
      );
    }
    // Reject Windows drive paths or UNC paths in VM mode
    if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\")) {
      throw new ExecutionAccessError(
        "PATH_BLOCKED",
        `Host path is not accessible directly in VM mode; use /sessions/${this.sessionId}/... instead: ${trimmed}`,
        { targetPath: trimmed },
      );
    }
    if (isBlockedVmBackingPath(trimmed)) {
      throw new ExecutionAccessError(
        "PATH_BLOCKED",
        `Access to raw VM host backing path is blocked (must go through fsguard under /sessions/): ${trimmed}`,
        { targetPath: trimmed },
      );
    }

    const slash = trimmed.replace(/\\/g, "/");
    const resolved = slash.startsWith("/")
      ? path.posix.normalize(slash)
      : path.posix.normalize(path.posix.join(this.rootDir, slash));

    if (isBlockedVmBackingPath(resolved)) {
      throw new ExecutionAccessError(
        "PATH_BLOCKED",
        `Resolved path targets blocked host backing directory: ${resolved}`,
        { targetPath: resolved },
      );
    }

    if (
      resolved !== this.rootDir &&
      !resolved.startsWith(`${this.rootDir}/`)
    ) {
      throw new ExecutionAccessError(
        "PATH_BLOCKED",
        `Path escapes VM session root ${this.rootDir}: ${rawPath}`,
        { targetPath: resolved },
      );
    }

    const relFromSession = resolved
      .slice(this.rootDir.length)
      .replace(/^\/+/, "");
    if (relFromSession && matchesHideGlobs(relFromSession, this.hideGlobs)) {
      throw new ExecutionAccessError(
        "HIDDEN_PATH",
        `Access denied: path matches hideGlobs policy (${rawPath})`,
        { targetPath: resolved },
      );
    }

    // Client-side mount enforcement complementing fsguard
    const uploadsPrefix = `${this.rootDir}/uploads`;
    if (
      operation !== "read" &&
      (resolved === uploadsPrefix || resolved.startsWith(`${uploadsPrefix}/`))
    ) {
      throw new ExecutionAccessError(
        "EROFS",
        "Session uploads/ directory is read-only; write artifacts to outputs/ instead.",
        { targetPath: resolved },
      );
    }

    const mount = this.findMountForVmPath(resolved);
    if (mount) {
      const decision = evaluateMountMode(mount, operation);
      if (!decision.allowed) {
        const code: ExecutionAccessErrorCode =
          mount.mode === "ro" ? "EROFS" : "EACCES";
        throw new ExecutionAccessError(
          code,
          decision.reason ??
            `Access denied on VM mount "${mount.name}" (${mount.mode})`,
          {
            requiresUpgradeRwd: decision.requiresUpgradeRwd,
            mountId: mount.id,
            targetPath: resolved,
          },
        );
      }
    }

    return resolved;
  }

  private wrapVmError(err: unknown, vmPath: string): Error {
    if (err instanceof ExecutionAccessError) {
      return err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    const mount = this.findMountForVmPath(vmPath);

    if (/EROFS|read-only|-32022/i.test(msg)) {
      return new ExecutionAccessError(
        "EROFS",
        `Read-only filesystem in VM (${vmPath}): ${msg}`,
        { mountId: mount?.id, targetPath: vmPath },
      );
    }
    if (/EACCES|delete blocked|overwrite blocked|-32021|permission denied/i.test(msg)) {
      const requiresUpgradeRwd =
        mount?.mode === "rw" || /delete blocked|overwrite blocked|-32021/i.test(msg);
      return new ExecutionAccessError(
        "EACCES",
        requiresUpgradeRwd
          ? `Permission denied by fsguard (${vmPath}): ${msg}. Upgrade mount to RWD to permit destructive changes.`
          : `Permission denied in VM (${vmPath}): ${msg}`,
        {
          requiresUpgradeRwd,
          mountId: mount?.id,
          targetPath: vmPath,
        },
      );
    }
    if (/path blocked|-32023|escapes sessions root|backing path/i.test(msg)) {
      return new ExecutionAccessError("PATH_BLOCKED", msg, {
        targetPath: vmPath,
      });
    }
    return err instanceof Error ? err : new Error(msg);
  }

  async readFile(
    targetPath: string,
    maxBytes = DEFAULT_MAX_READ_BYTES,
  ): Promise<FileReadResult> {
    const vmPath = this.resolveVmPath(targetPath, "read");
    try {
      const res = await this.bridge.vmFsRead(this.sessionId, {
        path: vmPath,
        maxBytes,
      });
      const isBinary = res.encoding === "base64";
      return {
        content: isBinary ? "" : res.content,
        sizeBytes: res.sizeBytes,
        truncated: res.truncated,
        isBinary,
      };
    } catch (err) {
      throw this.wrapVmError(err, vmPath);
    }
  }

  async writeFile(
    targetPath: string,
    content: string,
  ): Promise<FileWriteResult> {
    const vmPath = this.resolveVmPath(targetPath, "write");
    try {
      return await this.bridge.vmFsWrite(this.sessionId, {
        path: vmPath,
        content,
        createDirs: true,
        allowOverwrite: true,
      });
    } catch (err) {
      throw this.wrapVmError(err, vmPath);
    }
  }

  async execBash(opts: ExecCommandOptions): Promise<ExecCommandResult> {
    const vmCwd = opts.cwd
      ? this.resolveVmPath(opts.cwd, "read")
      : this.rootDir;

    if (opts.signal?.aborted) {
      throw new DOMException("Command aborted", "AbortError");
    }

    const install = kubectlSetupCommand.exec(opts.command.trim());
    const execPromise = this.bridge
      .vmExec(this.sessionId, {
        command: "/bin/sh",
        args: install
          ? ["-c", ensureKubectlScript, "navis-ensure-kubectl", install[1], this.rootDir]
          : ["-c", opts.command],
        cwd: vmCwd,
        timeoutMs: opts.timeoutMs ?? (install ? 200_000 : undefined),
        maxOutputBytes: opts.maxOutputBytes,
      })
      .catch((err) => {
        throw this.wrapVmError(err, vmCwd);
      });

    let result: ExecCommandResult;
    if (opts.signal) {
      const signal = opts.signal;
      result = await new Promise<ExecCommandResult>((resolve, reject) => {
        const onAbort = () => {
          reject(new DOMException("Command aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        execPromise.then(
          (res) => {
            signal.removeEventListener("abort", onAbort);
            resolve(res);
          },
          (err) => {
            signal.removeEventListener("abort", onAbort);
            reject(err);
          },
        );
      });
    } else {
      result = await execPromise;
    }

    if (result.stdout) {
      opts.onOutputChunk?.("stdout", result.stdout);
    }
    if (result.stderr) {
      opts.onOutputChunk?.("stderr", result.stderr);
    }
    return result;
  }

  async glob(opts: GlobOptions): Promise<string[]> {
    const vmCwd = opts.cwd
      ? this.resolveVmPath(opts.cwd, "read")
      : this.rootDir;
    const limit = opts.limit ?? DEFAULT_GLOB_LIMIT;
    const matcher = globToRegExp(opts.pattern);

    const res = await this.bridge.vmExec(this.sessionId, {
      command: "find",
      args: [
        ".",
        "-maxdepth",
        "12",
        "-not",
        "-path",
        "*/.git/*",
        "-not",
        "-path",
        "*/node_modules/*",
        "-type",
        "f",
      ],
      cwd: vmCwd,
      timeoutMs: 15_000,
    });

    const out: string[] = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      if (out.length >= limit) break;
      const rel = rawLine.trim().replace(/^\.\//, "");
      if (!rel) continue;
      if (matchesHideGlobs(rel, this.hideGlobs)) continue;
      const baseName = path.posix.basename(rel);
      if (
        matcher.test(rel) ||
        (!opts.pattern.includes("/") && matcher.test(baseName))
      ) {
        out.push(rel);
      }
    }
    out.sort((a, b) => a.localeCompare(b));
    return out;
  }

  async grep(opts: GrepOptions): Promise<GrepMatch[]> {
    const vmCwd = opts.cwd
      ? this.resolveVmPath(opts.cwd, "read")
      : this.rootDir;
    const limit = opts.limit ?? DEFAULT_GREP_LIMIT;
    const globMatcher = opts.glob ? globToRegExp(opts.glob) : null;

    const grepArgs = [
      "-rnE",
      "-I",
      "--exclude-dir=.git",
      "--exclude-dir=node_modules",
    ];
    if (opts.caseInsensitive) {
      grepArgs.push("-i");
    }
    grepArgs.push("--", opts.pattern, ".");

    const res = await this.bridge.vmExec(this.sessionId, {
      command: "grep",
      args: grepArgs,
      cwd: vmCwd,
      timeoutMs: 15_000,
    });

    if (res.exitCode !== 0 && !res.stdout.trim()) {
      return [];
    }

    const matches: GrepMatch[] = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      if (matches.length >= limit) break;
      if (!rawLine) continue;
      const firstColon = rawLine.indexOf(":");
      if (firstColon <= 0) continue;
      const secondColon = rawLine.indexOf(":", firstColon + 1);
      if (secondColon <= firstColon + 1) continue;

      const rel = rawLine.slice(0, firstColon).replace(/^\.\//, "");
      const lineNum = Number.parseInt(
        rawLine.slice(firstColon + 1, secondColon),
        10,
      );
      if (!Number.isFinite(lineNum)) continue;
      if (matchesHideGlobs(rel, this.hideGlobs)) continue;
      if (
        globMatcher &&
        !globMatcher.test(rel) &&
        !globMatcher.test(path.posix.basename(rel))
      ) {
        continue;
      }

      matches.push({
        path: rel,
        line: lineNum,
        text: rawLine.slice(secondColon + 1).slice(0, 500),
      });
    }
    return matches;
  }
}

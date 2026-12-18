import { spawn } from "node:child_process";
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
import type { FolderMount } from "@navis/ipc-contract";
import {
  getNativeBridge,
  type NavisNativeAddon,
} from "../../main/nativeBridge.js";
import {
  evaluateMountMode,
  type FsOperation,
  SessionPathTranslator,
} from "../../main/pathSecurity.js";
import {
  type BackgroundBashOptions,
  type BackgroundBashResult,
  containsBinaryBytes,
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_GLOB_LIMIT,
  DEFAULT_GREP_LIMIT,
  DEFAULT_HIDE_GLOBS,
  detectMagicImageMimeType,
  ExecutionAccessError,
  type ExecutionAccessErrorCode,
  globToRegExp,
  INTERNAL_SESSION_FILES,
  isDiagnosticContextPath,
  MAX_EXEC_TIMEOUT_MS,
  MAX_GREP_FILE_BYTES,
  matchesHideGlobs,
  type NavisGrepMatch,
  type NavisGrepParams,
  type NavisGrepResult,
  type NavisOperationsBundle,
  resolveShellCommand,
  sanitizeChildProcessEnv,
} from "./executionCore.js";

export const LOCAL_MAX_READ_BYTES = 10 * 1024 * 1024; // 10 MiB
const STREAM_CHUNK_BYTES = 64 * 1024;

export interface LocalOperationsConfig {
  sessionId: string;
  workspaceDir: string;
  mounts: FolderMount[];
  hideGlobs?: string[];
  /** Additional read-only directories (e.g. bundled skills roots) allowed for `read`. */
  readOnlySkillDirs?: string[];
  nativeBridge?: NavisNativeAddon;
  /** Injectable source env for deterministic unit testing of R04 proxy/secret stripping. */
  envSource?: () => NodeJS.ProcessEnv;
}

interface ResolvedLocalTarget {
  hostPath: string;
  matchedRoot: string;
  relativePath: string;
  zone: "uploads" | "outputs" | "mount" | "workspace" | "skill";
  mount?: FolderMount;
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Local-mode Pi Operations bundle protected by:
 * - `@navis/native` `safe_fs` (`validatePathWithinRoot`, `readSafeFile`, `writeSafeFile`)
 * - `SessionPathTranslator` + `ro` / `rw` / `rwd` / `off` mount policies
 * - `uploads/` read-only enforcement (`EROFS` on write/delete) + `uploads/.context/<id>.json`
 *   read exemption from `DEFAULT_HIDE_GLOBS`
 * - R04 secondary child-shell env sanitization (strips secrets + credentialed proxy URLs)
 * - `@navis/native` Windows Job Object (`KILL_ON_JOB_CLOSE`) to prevent zombie trees
 */
export function createLocalOperations(
  config: LocalOperationsConfig,
): NavisOperationsBundle {
  const sessionId = config.sessionId;
  const rootDir = path.resolve(config.workspaceDir);
  const uploadsDir = path.join(rootDir, "uploads");
  const outputsDir = path.join(rootDir, "outputs");
  const native = config.nativeBridge ?? getNativeBridge();
  const envSource = config.envSource ?? (() => process.env);

  let currentMounts: FolderMount[] = [...config.mounts];
  let currentHideGlobs: string[] = [
    ...(config.hideGlobs ?? DEFAULT_HIDE_GLOBS),
  ];
  const readOnlySkillDirs: string[] = (config.readOnlySkillDirs ?? [])
    .filter((d) => typeof d === "string" && d.trim().length > 0)
    .map((d) => path.resolve(d));

  const translator = new SessionPathTranslator(
    sessionId,
    rootDir,
    currentMounts,
  );

  const tryValidateInRoot = (root: string, candidate: string): string | null => {
    try {
      return native.validatePathWithinRoot(root, candidate);
    } catch {
      return null;
    }
  };

  const resolveCanonicalRoot = (dirPath: string): string => {
    try {
      return fs.realpathSync(dirPath);
    } catch {
      return path.resolve(dirPath);
    }
  };

  const resolveLocalPath = (
    targetPath: string,
    operation: FsOperation,
  ): ResolvedLocalTarget => {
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
        mapped = translator.vmToHost(trimmed);
      } catch (err) {
        throw new ExecutionAccessError(
          "PATH_BLOCKED",
          err instanceof Error ? err.message : String(err),
          { targetPath: trimmed },
        );
      }
      const root =
        mapped.zone === "uploads"
          ? uploadsDir
          : mapped.zone === "outputs"
            ? outputsDir
            : path.resolve(mapped.mount!.hostPath);
      const safePath = native.validatePathWithinRoot(root, mapped.hostPath);
      match = {
        hostPath: safePath,
        matchedRoot: root,
        zone: mapped.zone,
        mount: mapped.mount,
      };
    } else {
      const candidate = path.isAbsolute(trimmed)
        ? path.resolve(trimmed)
        : path.resolve(rootDir, trimmed);

      // 1. uploads/ (strictly read-only for agent)
      const inUploads = tryValidateInRoot(uploadsDir, candidate);
      if (inUploads) {
        match = {
          hostPath: inUploads,
          matchedRoot: uploadsDir,
          zone: "uploads",
        };
      }

      // 2. outputs/ (read/write/delete allowed)
      if (!match) {
        const inOutputs = tryValidateInRoot(outputsDir, candidate);
        if (inOutputs) {
          match = {
            hostPath: inOutputs,
            matchedRoot: outputsDir,
            zone: "outputs",
          };
        }
      }

      // 3. Configured folder mounts
      if (!match) {
        for (const mount of currentMounts) {
          if (!mount.hostPath) continue;
          const mountRoot = path.resolve(mount.hostPath);
          const inMount = tryValidateInRoot(mountRoot, candidate);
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

      // 4. Workspace root itself
      if (!match) {
        const inWorkspace = tryValidateInRoot(rootDir, candidate);
        if (inWorkspace) {
          match = {
            hostPath: inWorkspace,
            matchedRoot: rootDir,
            zone: "workspace",
          };
        }
      }

      // 5. Read-only bundled/registered skill directories
      if (!match) {
        for (const skillDir of readOnlySkillDirs) {
          const inSkill = tryValidateInRoot(skillDir, candidate);
          if (inSkill) {
            match = {
              hostPath: inSkill,
              matchedRoot: skillDir,
              zone: "skill",
            };
            break;
          }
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

    const matchedRoot = resolveCanonicalRoot(match.matchedRoot);
    const resolved: ResolvedLocalTarget = {
      ...match,
      matchedRoot,
      relativePath: path.relative(matchedRoot, match.hostPath),
    };

    // Enforce read-only zones
    if (resolved.zone === "uploads" && operation !== "read") {
      throw new ExecutionAccessError(
        "EROFS",
        "Session uploads/ directory is read-only; write artifacts to outputs/ instead.",
        { targetPath: resolved.hostPath },
      );
    }

    if (resolved.zone === "skill" && operation !== "read") {
      throw new ExecutionAccessError(
        "EROFS",
        "Bundled skills directory is read-only.",
        { targetPath: resolved.hostPath },
      );
    }

    if (resolved.zone === "workspace" && operation !== "read") {
      const relPosix = resolved.relativePath.replace(/\\/g, "/");
      if (
        relPosix === "uploads" ||
        relPosix.startsWith("uploads/")
      ) {
        throw new ExecutionAccessError(
          "EROFS",
          "Session uploads/ directory is read-only; write artifacts to outputs/ instead.",
          { targetPath: resolved.hostPath },
        );
      }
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

    // Enforce hideGlobs visibility policy (with `uploads/.context/<id>.json` read exemption)
    const relPosix = resolved.relativePath.replace(/\\/g, "/");
    const hideCandidate =
      resolved.zone === "uploads" && relPosix
        ? `uploads/${relPosix}`
        : relPosix || path.basename(resolved.hostPath);
    if (
      !(resolved.zone === "uploads" && isDiagnosticContextPath(hideCandidate)) &&
      matchesHideGlobs(hideCandidate, currentHideGlobs)
    ) {
      throw new ExecutionAccessError(
        "HIDDEN_PATH",
        `Access denied: path matches hideGlobs policy (${targetPath})`,
        { targetPath: resolved.hostPath },
      );
    }

    return resolved;
  };

  const readFileInternal = (
    absPath: string,
    op: "read" | "write" = "read",
  ): { buffer: Buffer; sizeBytes: number } => {
    const resolved = resolveLocalPath(absPath, op);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved.hostPath);
    } catch (err) {
      throw new Error(
        `Failed to read "${absPath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (stat.isDirectory()) {
      throw new Error(`EISDIR: Path is a directory, not a regular file: ${absPath}`);
    }
    const buf = native.readSafeFile(
      resolved.matchedRoot,
      resolved.relativePath || ".",
      LOCAL_MAX_READ_BYTES,
    );
    return { buffer: buf, sizeBytes: stat.size };
  };

  const readOps: ReadOperations = {
    access: async (absPath: string) => {
      const resolved = resolveLocalPath(absPath, "read");
      fs.accessSync(resolved.hostPath, fs.constants.R_OK);
    },
    readFile: async (absPath: string) => {
      return readFileInternal(absPath, "read").buffer;
    },
    detectImageMimeType: async (absPath: string) => {
      const resolved = resolveLocalPath(absPath, "read");
      try {
        const fd = fs.openSync(resolved.hostPath, "r");
        try {
          const header = Buffer.alloc(16);
          const n = fs.readSync(fd, header, 0, 16, 0);
          return detectMagicImageMimeType(header.subarray(0, n));
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        return null;
      }
    },
    createReadStream: (absPath: string, options: { signal?: AbortSignal }) => {
      const resolved = resolveLocalPath(absPath, "read");
      const signal = options.signal;
      return {
        async *[Symbol.asyncIterator]() {
          const fd = fs.openSync(resolved.hostPath, "r");
          try {
            const buf = Buffer.alloc(STREAM_CHUNK_BYTES);
            while (true) {
              if (signal?.aborted) return;
              const bytesRead = fs.readSync(fd, buf, 0, STREAM_CHUNK_BYTES, null);
              if (bytesRead <= 0) break;
              yield Uint8Array.from(buf.subarray(0, bytesRead));
            }
          } finally {
            fs.closeSync(fd);
          }
        },
      };
    },
  };

  const writeOps: WriteOperations = {
    mkdir: async (dir: string) => {
      const resolved = resolveLocalPath(dir, "write");
      fs.mkdirSync(resolved.hostPath, { recursive: true });
    },
    writeFile: async (absPath: string, content: string) => {
      const resolved = resolveLocalPath(absPath, "write");
      const buf = Buffer.from(content, "utf8");
      native.writeSafeFile(
        resolved.matchedRoot,
        resolved.relativePath,
        buf,
        true,
      );
    },
  };

  // Symmetric local R01 safeguard: native.readSafeFile enforces LOCAL_MAX_READ_BYTES
  // and throws on oversize instead of silently returning truncated content for edit!
  const editOps: EditOperations = {
    access: async (absPath: string) => {
      const resolved = resolveLocalPath(absPath, "write");
      fs.accessSync(resolved.hostPath, fs.constants.R_OK | fs.constants.W_OK);
    },
    readFile: async (absPath: string) => {
      return readFileInternal(absPath, "write").buffer;
    },
    writeFile: async (absPath: string, content: string) => {
      await writeOps.writeFile(absPath, content);
    },
  };

  const lsOps: LsOperations = {
    exists: async (absPath: string) => {
      try {
        const resolved = resolveLocalPath(absPath, "read");
        return fs.existsSync(resolved.hostPath);
      } catch {
        return false;
      }
    },
    stat: async (absPath: string) => {
      const resolved = resolveLocalPath(absPath, "read");
      const st = fs.statSync(resolved.hostPath);
      return {
        isDirectory: () => st.isDirectory(),
      };
    },
    readdir: async (absPath: string) => {
      const resolved = resolveLocalPath(absPath, "read");
      const entries = fs.readdirSync(resolved.hostPath, { withFileTypes: true });
      const relPrefix = resolved.relativePath.replace(/\\/g, "/");
      const visible: string[] = [];

      for (const entry of entries) {
        const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const hideCandidate =
          resolved.zone === "uploads" ? `uploads/${relPosix}` : relPosix;
        if (
          resolved.zone === "workspace" &&
          !relPrefix &&
          (INTERNAL_SESSION_FILES.has(entry.name) || entry.name === ".navis-cache")
        ) {
          continue;
        }
        if (
          !(resolved.zone === "uploads" && isDiagnosticContextPath(hideCandidate)) &&
          matchesHideGlobs(hideCandidate, currentHideGlobs)
        ) {
          continue;
        }
        const fullPath = path.join(resolved.hostPath, entry.name);
        if (!tryValidateInRoot(resolved.matchedRoot, fullPath)) {
          continue;
        }
        visible.push(entry.name);
      }
      return visible.sort((a, b) => a.localeCompare(b));
    },
  };

  const findOps: FindOperations = {
    exists: lsOps.exists,
    glob: async (
      pattern: string,
      cwd: string,
      options: { ignore: string[]; limit: number },
    ) => {
      const base = cwd
        ? resolveLocalPath(cwd, "read")
        : {
            hostPath: rootDir,
            matchedRoot: resolveCanonicalRoot(rootDir),
            relativePath: "",
            zone: "workspace" as const,
          };

      const limit = options.limit ?? DEFAULT_GLOB_LIMIT;
      const matcher = globToRegExp(pattern);
      const ignoreMatchers = (options.ignore ?? []).map((ig) => globToRegExp(ig));
      const includeDotGit = pattern.includes(".git");
      const includeNodeModules = pattern.includes("node_modules");
      const results: string[] = [];

      const walk = (dir: string, relPrefix: string): void => {
        if (results.length >= limit) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));

        for (const entry of entries) {
          if (results.length >= limit) return;
          if (entry.name === ".git" && !includeDotGit) continue;
          if (entry.name === "node_modules" && !includeNodeModules) continue;

          const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
          const hideCandidate =
            base.zone === "uploads" ? `uploads/${relPosix}` : relPosix;

          if (
            base.zone === "workspace" &&
            !relPrefix &&
            (INTERNAL_SESSION_FILES.has(entry.name) || entry.name === ".navis-cache")
          ) {
            continue;
          }
          if (
            !(base.zone === "uploads" && isDiagnosticContextPath(hideCandidate)) &&
            matchesHideGlobs(hideCandidate, currentHideGlobs)
          ) {
            continue;
          }
          if (ignoreMatchers.some((rx) => rx.test(relPosix) || rx.test(entry.name))) {
            continue;
          }

          const fullPath = path.join(dir, entry.name);
          if (!tryValidateInRoot(base.matchedRoot, fullPath)) {
            continue;
          }

          if (entry.isDirectory()) {
            walk(fullPath, relPosix);
          } else if (entry.isFile()) {
            if (
              matcher.test(relPosix) ||
              (!pattern.includes("/") && matcher.test(entry.name))
            ) {
              results.push(relPosix);
            }
          }
        }
      };

      if (fs.existsSync(base.hostPath)) {
        walk(base.hostPath, "");
      }
      return results;
    },
  };

  const grep = async (params: NavisGrepParams): Promise<NavisGrepResult> => {
    const base = params.path
      ? resolveLocalPath(params.path, "read")
      : {
          hostPath: rootDir,
          matchedRoot: resolveCanonicalRoot(rootDir),
          relativePath: "",
          zone: "workspace" as const,
        };

    const sourcePattern = params.literal
      ? escapeRegexLiteral(params.pattern)
      : params.pattern;
    let regex: RegExp;
    try {
      regex = new RegExp(sourcePattern, params.ignoreCase ? "i" : undefined);
    } catch (err) {
      throw new Error(
        `Invalid grep regex "${params.pattern}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const limit = Math.max(1, params.limit ?? DEFAULT_GREP_LIMIT);
    const contextLines = Math.max(0, Math.min(20, params.context ?? 0));
    const globMatcher = params.glob ? globToRegExp(params.glob) : null;
    const matches: NavisGrepMatch[] = [];
    let matchCount = 0;
    let matchLimitReached = false;

    const searchFile = (fullPath: string, relPosix: string): void => {
      if (params.signal?.aborted || matchCount >= limit) return;
      try {
        const st = fs.statSync(fullPath);
        if (st.size > MAX_GREP_FILE_BYTES) return;
        const relToRoot = path.relative(base.matchedRoot, fullPath) || ".";
        const buf = native.readSafeFile(
          base.matchedRoot,
          relToRoot,
          MAX_GREP_FILE_BYTES,
        );
        if (containsBinaryBytes(buf)) return;
        const lines = buf.toString("utf8").split(/\r?\n/);
        const emittedLines = new Set<number>();

        for (let i = 0; i < lines.length; i++) {
          if (params.signal?.aborted) return;
          if (!regex.test(lines[i]!)) continue;
          if (matchCount >= limit) {
            matchLimitReached = true;
            return;
          }
          matchCount += 1;
          const startCtx = Math.max(0, i - contextLines);
          const endCtx = Math.min(lines.length - 1, i + contextLines);
          for (let j = startCtx; j <= endCtx; j++) {
            if (emittedLines.has(j)) continue;
            emittedLines.add(j);
            matches.push({
              path: relPosix,
              line: j + 1,
              text: lines[j]!.slice(0, 500),
              ...(j !== i ? { isContext: true } : {}),
            });
          }
        }
      } catch {
        // Skip unreadable files
      }
    };

    const walk = (dir: string, relPrefix: string): void => {
      if (params.signal?.aborted || matchLimitReached) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (params.signal?.aborted || matchLimitReached) return;
        if (entry.name === ".git" || entry.name === "node_modules") continue;

        const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const hideCandidate =
          base.zone === "uploads" ? `uploads/${relPosix}` : relPosix;

        if (
          base.zone === "workspace" &&
          !relPrefix &&
          (INTERNAL_SESSION_FILES.has(entry.name) || entry.name === ".navis-cache")
        ) {
          continue;
        }
        if (
          !(base.zone === "uploads" && isDiagnosticContextPath(hideCandidate)) &&
          matchesHideGlobs(hideCandidate, currentHideGlobs)
        ) {
          continue;
        }

        const fullPath = path.join(dir, entry.name);
        if (!tryValidateInRoot(base.matchedRoot, fullPath)) {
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
          searchFile(fullPath, relPosix);
        }
      }
    };

    if (fs.existsSync(base.hostPath)) {
      const st = fs.statSync(base.hostPath);
      if (st.isFile()) {
        searchFile(base.hostPath, base.relativePath.replace(/\\/g, "/") || path.basename(base.hostPath));
      } else if (st.isDirectory()) {
        walk(base.hostPath, "");
      }
    }

    return { matches, matchLimitReached };
  };

  const spawnLocalShell = (opts: {
    command: string;
    cwd: string;
    timeoutMs: number;
    background: boolean;
    signal?: AbortSignal;
    extraEnv?: NodeJS.ProcessEnv;
    onChunk: (stream: "stdout" | "stderr", data: Buffer) => void;
  }): Promise<{ exitCode: number | null; timedOut: boolean; durationMs: number }> => {
    const cwdTarget = opts.cwd
      ? resolveLocalPath(opts.cwd, "read").hostPath
      : rootDir;

    if (opts.signal?.aborted) {
      return Promise.reject(new DOMException("Command aborted", "AbortError"));
    }

    const { command: shellCmd, argsPrefix } = resolveShellCommand();
    const mergedSourceEnv: NodeJS.ProcessEnv = {
      ...envSource(),
      ...(opts.extraEnv ?? {}),
    };
    const env = sanitizeChildProcessEnv(mergedSourceEnv);
    const startMs = Date.now();

    return new Promise((resolve, reject) => {
      const child = spawn(shellCmd, [...argsPrefix, opts.command], {
        cwd: cwdTarget,
        detached: opts.background && process.platform !== "win32",
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const jobId =
        typeof child.pid === "number"
          ? native.createProcessJob(child.pid, true)
          : undefined;

      let timedOut = false;
      let aborted = false;
      let settled = false;

      const terminateTree = () => {
        if (opts.background && process.platform !== "win32" && child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
            return;
          } catch {
            // Process group may already be gone
          }
        }
        if (jobId) {
          native.terminateProcessJob(jobId, 1);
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
      }, opts.timeoutMs);

      const onAbort = () => {
        aborted = true;
        terminateTree();
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      const cleanup = () => {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        if (jobId) {
          native.closeProcessJob(jobId);
        }
      };

      child.stdout.on("data", (d: Buffer) => opts.onChunk("stdout", d));
      child.stderr.on("data", (d: Buffer) => opts.onChunk("stderr", d));

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      });

      child.on("close", (code, sig) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (aborted) {
          reject(new DOMException("Command aborted", "AbortError"));
          return;
        }
        if (timedOut) {
          reject(new Error(`timeout:${Math.ceil(opts.timeoutMs / 1000)}`));
          return;
        }
        const exitCode =
          code !== null
            ? code
            : sig
              ? 128 + (sig === "SIGKILL" ? 9 : sig === "SIGTERM" ? 15 : 1)
              : -1;
        resolve({
          exitCode,
          timedOut: false,
          durationMs: Date.now() - startMs,
        });
      });
    });
  };

  const bashOps: BashOperations = {
    exec: async (command, cwd, options) => {
      // Pi BashOperations `timeout` is in seconds; clamp to [1s, 300s].
      const timeoutSec = options.timeout ?? DEFAULT_EXEC_TIMEOUT_MS / 1000;
      const timeoutMs = Math.min(
        Math.max(1000, Math.round(timeoutSec * 1000)),
        MAX_EXEC_TIMEOUT_MS,
      );
      const res = await spawnLocalShell({
        command,
        cwd: cwd || rootDir,
        timeoutMs,
        background: false,
        signal: options.signal,
        extraEnv: options.env,
        onChunk: (_stream, data) => options.onData(data),
      });
      return { exitCode: res.exitCode };
    },
  };

  const execBackgroundBash = async (
    opts: BackgroundBashOptions,
  ): Promise<BackgroundBashResult> => {
    const timeoutMs = Math.min(
      Math.max(1000, opts.timeoutMs ?? MAX_EXEC_TIMEOUT_MS),
      MAX_EXEC_TIMEOUT_MS,
    );
    const startMs = Date.now();
    try {
      const res = await spawnLocalShell({
        command: opts.command,
        cwd: opts.cwd || rootDir,
        timeoutMs,
        background: true,
        signal: opts.signal,
        onChunk: (stream, data) => {
          opts.onOutputChunk?.(stream, data.toString("utf8"));
        },
      });
      return {
        exitCode: res.exitCode ?? -1,
        timedOut: false,
        durationMs: res.durationMs,
      };
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("timeout:")) {
        return {
          exitCode: -1,
          timedOut: true,
          durationMs: Date.now() - startMs,
        };
      }
      throw err;
    }
  };

  return {
    mode: "local",
    rootDir,
    readOps,
    writeOps,
    editOps,
    lsOps,
    findOps,
    bashOps,
    grep,
    execBackgroundBash,
    validateRawInputPath(rawPath: string) {
      if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
        throw new ExecutionAccessError("PATH_BLOCKED", "Path is required");
      }
      if (rawPath.includes("\0")) {
        throw new ExecutionAccessError("PATH_BLOCKED", "Path contains NUL byte");
      }
    },
    async readFileBytes(rawPath: string) {
      const { buffer, sizeBytes } = readFileInternal(rawPath, "read");
      return {
        buffer,
        truncated: false,
        sizeBytes,
      };
    },
    updateMounts(mounts: FolderMount[], hideGlobs: string[]) {
      currentMounts = [...mounts];
      currentHideGlobs = [...hideGlobs];
      translator.setMounts(currentMounts);
    },
  };
}

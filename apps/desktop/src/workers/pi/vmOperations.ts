import { randomUUID } from "node:crypto";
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
  type BackgroundBashOptions,
  type BackgroundBashResult,
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_GREP_LIMIT,
  DEFAULT_HIDE_GLOBS,
  detectMagicImageMimeType,
  globToRegExp,
  MAX_EXEC_TIMEOUT_MS,
  matchesHideGlobs,
  type NavisGrepMatch,
  type NavisGrepParams,
  type NavisGrepResult,
  type NavisOperationsBundle,
} from "./executionCore.js";
import type { PiHostToolBridge, VmOperationsConfig } from "./types.js";
import { ensureKubectlScript, kubectlSetupCommand } from "./vmKubectl.js";

/** Strictly aligned with `services/guestd/internal/daemon/fs_ops.go` `maxFSReadBytes = 8 MiB`. */
export const VM_MAX_FS_READ_BYTES = 8 * 1024 * 1024;

export const DEFAULT_VM_HIDE_GLOBS: readonly string[] = DEFAULT_HIDE_GLOBS;

const BLOCKED_GUEST_PREFIXES = ["/run/navis/9p", "/mnt/host"] as const;

export type VmPathErrorCode =
  | "PATH_BLOCKED"
  | "HIDDEN_PATH"
  | "EROFS"
  | "EACCES";

export class VmPathContainmentError extends Error {
  readonly code: VmPathErrorCode;
  readonly requiresUpgradeRwd?: boolean;

  constructor(
    code: VmPathErrorCode,
    message: string,
    opts?: { requiresUpgradeRwd?: boolean },
  ) {
    super(message);
    this.name = "VmPathContainmentError";
    this.code = code;
    this.requiresUpgradeRwd = opts?.requiresUpgradeRwd;
  }
}

export class VmTruncatedEditError extends Error {
  readonly code = "VM_EDIT_TRUNCATED_READ";
  readonly vmPath: string;
  readonly sizeBytes: number;

  constructor(vmPath: string, sizeBytes: number) {
    super(
      `拒绝编辑 ${vmPath}：文件大小 (${sizeBytes} 字节) 超过 VM 单次读取上限 (${VM_MAX_FS_READ_BYTES} 字节 / 8 MiB)，` +
        `guestd 返回了截断内容；为防止写回时丢失文件尾部数据，已中止本次 edit 且原文件未被修改。`,
    );
    this.name = "VmTruncatedEditError";
    this.vmPath = vmPath;
    this.sizeBytes = sizeBytes;
  }
}

export interface VmReadFileMeta {
  buffer: Buffer;
  truncated: boolean;
  sizeBytes: number;
  mtimeMs: number;
}

export interface VmOperationsBundle extends NavisOperationsBundle {
  readonly mode: "vm";
  readonly rootDir: string;
  readonly readOps: ReadOperations;
  readonly writeOps: WriteOperations;
  readonly editOps: EditOperations;
  readonly lsOps: LsOperations;
  readonly findOps: FindOperations;
  readonly bashOps: BashOperations;
  validateRawInputPath(rawPath: string): void;
  normalizeOperationPath(rawPath: string, op: "read" | "write"): string;
  updateMounts(mounts: FolderMount[], hideGlobs: string[]): void;
}

/**
 * Pre-validation hook for VM tool `prepareArguments` (runs BEFORE Pi's `resolveToCwd`).
 * Explicitly rejects raw Windows drive-letter paths (e.g. `C:\...`, `E:/...`), UNC paths
 * (`\\server\share`), NUL bytes, and reserved host mount prefixes (`/run/navis/9p`, `/mnt/host`).
 */
export function validateRawVmInputPath(rawPath: string): void {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    throw new VmPathContainmentError("PATH_BLOCKED", "VM 路径不能为空");
  }
  const trimmed = rawPath.trim();
  if (trimmed.includes("\0")) {
    throw new VmPathContainmentError("PATH_BLOCKED", "VM 路径包含非法空字节");
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || /^\\\\/.test(trimmed)) {
    throw new VmPathContainmentError(
      "PATH_BLOCKED",
      `VM 模式禁止使用宿主机 Windows 路径或 UNC 路径：${trimmed}`,
    );
  }
  const posixNormalized = path.posix.normalize(trimmed.replace(/\\/g, "/"));
  for (const prefix of BLOCKED_GUEST_PREFIXES) {
    if (
      posixNormalized === prefix ||
      posixNormalized.startsWith(`${prefix}/`)
    ) {
      throw new VmPathContainmentError(
        "PATH_BLOCKED",
        `禁止访问受限 VM 系统路径：${posixNormalized}`,
      );
    }
  }
}

/**
 * Strips Windows drive-letter prefixing injected by `node:path.resolve("/sessions/<id>/...")`
 * on `win32` hosts (`E:\sessions\<id>\outputs\a.md` -> `/sessions/<id>/outputs/a.md`),
 * while strictly refusing any other drive-prefixed host path (e.g. `C:\Windows\System32`).
 */
export function normalizeVmOperationPath(
  rawPath: string,
  sessionRoot: string,
): string {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    throw new VmPathContainmentError("PATH_BLOCKED", "VM 路径不能为空");
  }
  if (rawPath.includes("\0")) {
    throw new VmPathContainmentError("PATH_BLOCKED", "VM 路径包含非法空字节");
  }
  const normalizedRoot = path.posix.normalize(sessionRoot).replace(/\/+$/, "");
  if (!/^\/sessions\/[^/]+$/.test(normalizedRoot)) {
    throw new VmPathContainmentError(
      "PATH_BLOCKED",
      `非法 VM 会话根目录：${sessionRoot}`,
    );
  }

  let candidate = rawPath.trim().replace(/\\/g, "/");

  // On Windows, `path.resolve("/sessions/<id>/...")` prepends `<Drive>:/sessions/...`.
  // Recover ONLY `<Drive>:/sessions/...` (matching the exact sessionRoot); reject all other drive paths.
  const winDriveMatch = /^([a-zA-Z]):(\/.*)$/.exec(candidate);
  if (winDriveMatch) {
    const afterDrive = path.posix.normalize(winDriveMatch[2]!);
    if (
      afterDrive === normalizedRoot ||
      afterDrive.startsWith(`${normalizedRoot}/`)
    ) {
      candidate = afterDrive;
    } else {
      throw new VmPathContainmentError(
        "PATH_BLOCKED",
        `路径越界或指向宿主机磁盘：${rawPath}`,
      );
    }
  } else if (/^\/\//.test(candidate)) {
    throw new VmPathContainmentError(
      "PATH_BLOCKED",
      `禁止访问 UNC 路径：${rawPath}`,
    );
  } else if (!candidate.startsWith("/")) {
    candidate = path.posix.join(normalizedRoot, candidate);
  }

  const resolved = path.posix.normalize(candidate).replace(/\/+$/, "") || "/";

  for (const prefix of BLOCKED_GUEST_PREFIXES) {
    if (resolved === prefix || resolved.startsWith(`${prefix}/`)) {
      throw new VmPathContainmentError(
        "PATH_BLOCKED",
        `禁止访问受限 VM 系统路径：${resolved}`,
      );
    }
  }

  if (resolved !== normalizedRoot && !resolved.startsWith(`${normalizedRoot}/`)) {
    throw new VmPathContainmentError(
      "PATH_BLOCKED",
      `路径 ${resolved} 超出当前 VM 会话沙箱根目录 ${normalizedRoot}`,
    );
  }

  return resolved;
}

function isRpcErrorCode(err: unknown, code: number): boolean {
  if (!err || typeof err !== "object") return false;
  const obj = err as Record<string, unknown>;
  if (obj.code === code) return true;
  if (err instanceof Error && err.message.includes(String(code))) return true;
  return false;
}

async function readVmFileWithMeta(
  bridge: PiHostToolBridge,
  sessionId: string,
  vmPath: string,
  maxBytes: number = VM_MAX_FS_READ_BYTES,
): Promise<VmReadFileMeta> {
  const res = await bridge.vmFsRead(sessionId, {
    path: vmPath,
    maxBytes,
  });
  if (res.isDir) {
    throw new Error(`EISDIR: ${vmPath} is a directory`);
  }
  const buffer =
    res.encoding === "base64"
      ? Buffer.from(res.content, "base64")
      : Buffer.from(res.content, "utf8");
  return {
    buffer,
    truncated: Boolean(res.truncated),
    sizeBytes: res.sizeBytes,
    mtimeMs: res.mtimeMs,
  };
}

export function createVmOperations(config: VmOperationsConfig): VmOperationsBundle {
  const { bridge, sessionId } = config;
  const rootDir = `/sessions/${sessionId}`;
  let currentMounts: FolderMount[] = [...(config.mounts ?? [])];
  let currentHideGlobs: string[] = [
    ...(config.hideGlobs ?? DEFAULT_VM_HIDE_GLOBS),
  ];

  const findMountForVmPath = (vmPath: string): FolderMount | undefined => {
    const rel = vmPath === rootDir ? "" : vmPath.slice(rootDir.length + 1);
    for (const m of currentMounts) {
      if (m.vmPath) {
        const mRoot = path.posix.normalize(m.vmPath).replace(/\/+$/, "");
        if (vmPath === mRoot || vmPath.startsWith(`${mRoot}/`)) {
          return m;
        }
      }
      if (rel.startsWith("mnt/")) {
        const alias = rel.split("/")[1];
        if (m.name === alias || path.basename(m.hostPath) === alias) {
          return m;
        }
      }
    }
    return undefined;
  };

  const resolveVmPath = (rawPath: string, op: "read" | "write"): string => {
    const vmPath = normalizeVmOperationPath(rawPath, rootDir);
    const rel = vmPath === rootDir ? "" : vmPath.slice(rootDir.length + 1);

    if (matchesHideGlobs(rel, currentHideGlobs)) {
      throw new VmPathContainmentError(
        "HIDDEN_PATH",
        `路径匹配安全隐藏规则，禁止访问：${vmPath}`,
      );
    }

    if (op === "write") {
      if (rel === "uploads" || rel.startsWith("uploads/")) {
        throw new VmPathContainmentError(
          "EROFS",
          `uploads/ 为只读分区，禁止写入或编辑：${vmPath}`,
        );
      }
      const mount = findMountForVmPath(vmPath);
      if (mount) {
        if (mount.mode === "off") {
          throw new VmPathContainmentError(
            "PATH_BLOCKED",
            `挂载目录 ${mount.name} 当前已关闭`,
          );
        }
        if (mount.mode === "ro") {
          throw new VmPathContainmentError(
            "EROFS",
            `挂载目录 ${mount.name} 为只读 (ro)，禁止写入：${vmPath}`,
          );
        }
      }
    }

    return vmPath;
  };

  const readOps: ReadOperations = {
    access: async (absPath: string) => {
      const vmPath = resolveVmPath(absPath, "read");
      await bridge.vmFsRead(sessionId, { path: vmPath, maxBytes: 1 });
    },
    readFile: async (absPath: string) => {
      const vmPath = resolveVmPath(absPath, "read");
      const { buffer } = await readVmFileWithMeta(
        bridge,
        sessionId,
        vmPath,
        VM_MAX_FS_READ_BYTES,
      );
      return buffer;
    },
    detectImageMimeType: async (absPath: string) => {
      const vmPath = resolveVmPath(absPath, "read");
      try {
        const { buffer } = await readVmFileWithMeta(
          bridge,
          sessionId,
          vmPath,
          16,
        );
        return detectMagicImageMimeType(buffer);
      } catch {
        return null;
      }
    },
  };

  const writeOps: WriteOperations = {
    mkdir: async (dir: string) => {
      const vmDir = resolveVmPath(dir, "write");
      const res = await bridge.vmExec(sessionId, {
        command: "mkdir",
        args: ["-p", "--", vmDir],
        cwd: rootDir,
      });
      if (res.exitCode !== 0) {
        throw new Error(
          `VM mkdir failed for ${vmDir} (exit ${res.exitCode}): ${res.stderr.trim()}`,
        );
      }
    },
    writeFile: async (absPath: string, content: string) => {
      const vmPath = resolveVmPath(absPath, "write");
      const attemptWrite = async () =>
        bridge.vmFsWrite(sessionId, {
          path: vmPath,
          content,
          encoding: "utf8",
          createDirs: true,
          allowOverwrite: true,
        });
      try {
        await attemptWrite();
      } catch (err) {
        if (isRpcErrorCode(err, -32022)) {
          throw new VmPathContainmentError("EROFS", `VM 写入被只读挂载拒绝：${vmPath}`);
        }
        if (isRpcErrorCode(err, -32021)) {
          const mount = findMountForVmPath(vmPath);
          const upgradeRes = await config.onUpgradeRwdRequired?.({
            vmPath,
            mountId: mount?.id,
            reason: err instanceof Error ? err.message : String(err),
          });
          if (upgradeRes && upgradeRes.upgraded) {
            await attemptWrite();
            return;
          }
          throw new VmPathContainmentError(
            "EACCES",
            `VM 覆写/删除受限，需要调用 mcp__cowork__allow_cowork_file_delete 提权至 rwd：${vmPath}`,
            { requiresUpgradeRwd: true },
          );
        }
        if (isRpcErrorCode(err, -32023)) {
          throw new VmPathContainmentError(
            "PATH_BLOCKED",
            `VM 路径访问被阻断：${vmPath}`,
          );
        }
        throw err;
      }
    },
  };

  // R01: EditOperations MUST inspect `truncated` and `sizeBytes` before returning buffer
  // so Pi's `edit` tool NEVER computes a replacement on truncated content and overwrites via O_TRUNC!
  const editOps: EditOperations = {
    access: async (absPath: string) => {
      resolveVmPath(absPath, "write");
      await readOps.access(absPath);
    },
    readFile: async (absPath: string) => {
      const vmPath = resolveVmPath(absPath, "write");
      const { buffer, truncated, sizeBytes } = await readVmFileWithMeta(
        bridge,
        sessionId,
        vmPath,
        VM_MAX_FS_READ_BYTES,
      );
      if (truncated || sizeBytes > VM_MAX_FS_READ_BYTES) {
        throw new VmTruncatedEditError(vmPath, sizeBytes);
      }
      return buffer;
    },
    writeFile: async (absPath: string, content: string) => {
      await writeOps.writeFile(absPath, content);
    },
  };

  const lsOps: LsOperations = {
    exists: async (absPath: string) => {
      try {
        const vmPath = resolveVmPath(absPath, "read");
        const res = await bridge.vmExec(sessionId, {
          command: "test",
          args: ["-e", vmPath],
          cwd: rootDir,
        });
        return res.exitCode === 0;
      } catch {
        return false;
      }
    },
    stat: async (absPath: string) => {
      const vmPath = resolveVmPath(absPath, "read");
      const res = await bridge.vmFsRead(sessionId, { path: vmPath, maxBytes: 1 });
      const isDir = Boolean(res.isDir);
      return {
        isDirectory: () => isDir,
      };
    },
    readdir: async (absPath: string) => {
      const vmPath = resolveVmPath(absPath, "read");
      const res = await bridge.vmExec(sessionId, {
        command: "ls",
        args: ["-1Ap", "--", vmPath],
        cwd: rootDir,
      });
      if (res.exitCode !== 0) {
        throw new Error(
          `VM readdir failed for ${vmPath} (exit ${res.exitCode}): ${res.stderr.trim()}`,
        );
      }
      const relBase = vmPath === rootDir ? "" : vmPath.slice(rootDir.length + 1);
      const entries = res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((name) => name.replace(/\/$/, ""));

      return entries.filter((entryName) => {
        const relPath = relBase ? `${relBase}/${entryName}` : entryName;
        return !matchesHideGlobs(relPath, currentHideGlobs);
      });
    },
  };

  const findOps: FindOperations = {
    exists: lsOps.exists,
    glob: async (
      pattern: string,
      cwd: string,
      options: { ignore: string[]; limit: number },
    ) => {
      const vmCwd = resolveVmPath(cwd, "read");
      const res = await bridge.vmExec(sessionId, {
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
      if (res.exitCode !== 0) {
        throw new Error(
          `VM find failed in ${vmCwd} (exit ${res.exitCode}): ${res.stderr.trim()}`,
        );
      }
      const relBase = vmCwd === rootDir ? "" : vmCwd.slice(rootDir.length + 1);
      const matcher = globToRegExp(pattern);
      const ignoreRegexes = (options.ignore ?? []).map((ig) => globToRegExp(ig));
      const matched: string[] = [];

      for (const rawLine of res.stdout.split(/\r?\n/)) {
        const trimmed = rawLine.trim().replace(/^\.\//, "");
        if (!trimmed) continue;
        const fullRel = relBase ? `${relBase}/${trimmed}` : trimmed;
        if (matchesHideGlobs(fullRel, currentHideGlobs)) continue;
        if (ignoreRegexes.some((rx) => rx.test(trimmed))) continue;
        const baseName = trimmed.split("/").pop() ?? trimmed;
        if (!matcher.test(trimmed) && !(!pattern.includes("/") && matcher.test(baseName))) {
          continue;
        }
        matched.push(trimmed);
        if (matched.length >= options.limit) break;
      }

      return matched;
    },
  };

  const runVmSpawnedCommand = async (opts: {
    command: string;
    vmCwd: string;
    timeoutMs: number;
    signal?: AbortSignal;
    onChunk: (stream: "stdout" | "stderr", text: string) => void;
  }): Promise<{ exitCode: number; timedOut: boolean; durationMs: number }> => {
    if (!bridge.vmSpawn || !bridge.subscribeVmProc || !bridge.vmKill) {
      // Fallback for minimal bridges without vmSpawn
      const start = Date.now();
      const res = await bridge.vmExec(sessionId, {
        command: "/bin/sh",
        args: ["-c", opts.command],
        cwd: opts.vmCwd,
        timeoutMs: opts.timeoutMs,
      });
      if (res.stdout) opts.onChunk("stdout", res.stdout);
      if (res.stderr) opts.onChunk("stderr", res.stderr);
      return {
        exitCode: res.exitCode,
        timedOut: res.timedOut,
        durationMs: res.durationMs || Date.now() - start,
      };
    }

    const processId = randomUUID();
    const start = Date.now();
    let timedOut = false;
    let onExit!: (code: number) => void;
    let fail!: (err: unknown) => void;
    const completion = new Promise<number>((resolve, reject) => {
      onExit = resolve;
      fail = reject;
    });

    // Subscribe BEFORE vmSpawn so fast commands never drop initial output/exit events.
    const unsubscribe = bridge.subscribeVmProc(processId, (ev) => {
      if (ev.kind === "exit") {
        onExit(ev.exitCode ?? -1);
      } else if (ev.data) {
        opts.onChunk(ev.kind, ev.data);
      }
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Error("未收到 VM 进程退出确认")), 10_000);
      // guestd kills the entire Linux process group (-pgid) on vmKill
      void bridge.vmKill!(sessionId, processId, "SIGKILL").catch(fail);
    };

    try {
      const proc = await bridge.vmSpawn(sessionId, {
        processId,
        command: "/bin/sh",
        args: ["-c", opts.command],
        cwd: opts.vmCwd,
      });
      if (proc.processId !== processId) {
        await bridge.vmKill(sessionId, proc.processId, "SIGKILL").catch(() => undefined);
        throw new Error("VM process identifier mismatch");
      }

      timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, opts.timeoutMs);

      opts.signal?.addEventListener("abort", stop, { once: true });
      if (opts.signal?.aborted) {
        stop();
      }

      const exitCode = await completion;
      opts.signal?.throwIfAborted();
      return {
        exitCode,
        timedOut,
        durationMs: Date.now() - start,
      };
    } finally {
      unsubscribe();
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", stop);
    }
  };

  const bashOps: BashOperations = {
    exec: async (command, cwd, options) => {
      const vmCwd = resolveVmPath(cwd || rootDir, "read");
      if (options.signal?.aborted) {
        throw new DOMException("Command aborted", "AbortError");
      }

      const timeoutSec = options.timeout ?? DEFAULT_EXEC_TIMEOUT_MS / 1000;
      const timeoutMs = Math.min(
        Math.max(1000, Math.round(timeoutSec * 1000)),
        MAX_EXEC_TIMEOUT_MS,
      );

      // Positional-arg injection defense for `navis-ensure-kubectl vX.Y.Z`
      const install = kubectlSetupCommand.exec(command.trim());
      if (install) {
        const res = await bridge.vmExec(sessionId, {
          command: "/bin/sh",
          args: [
            "-c",
            ensureKubectlScript,
            "navis-ensure-kubectl",
            install[1]!,
            rootDir,
          ],
          cwd: vmCwd,
          timeoutMs: Math.max(timeoutMs, 200_000),
        });
        if (res.stdout) options.onData(Buffer.from(res.stdout, "utf8"));
        if (res.stderr) options.onData(Buffer.from(res.stderr, "utf8"));
        if (res.timedOut) {
          throw new Error(`timeout:${Math.ceil(timeoutMs / 1000)}`);
        }
        return { exitCode: res.exitCode };
      }

      const res = await runVmSpawnedCommand({
        command,
        vmCwd,
        timeoutMs,
        signal: options.signal,
        onChunk: (_stream, text) => {
          options.onData(Buffer.from(text, "utf8"));
        },
      });
      if (res.timedOut) {
        throw new Error(`timeout:${Math.ceil(timeoutMs / 1000)}`);
      }
      return { exitCode: res.exitCode };
    },
  };

  const execBackgroundBash = async (
    opts: BackgroundBashOptions,
  ): Promise<BackgroundBashResult> => {
    const vmCwd = resolveVmPath(opts.cwd || rootDir, "read");
    if (opts.signal?.aborted) {
      throw new DOMException("Command aborted", "AbortError");
    }
    const timeoutMs = Math.min(
      Math.max(1000, opts.timeoutMs ?? MAX_EXEC_TIMEOUT_MS),
      MAX_EXEC_TIMEOUT_MS,
    );
    return runVmSpawnedCommand({
      command: opts.command,
      vmCwd,
      timeoutMs,
      signal: opts.signal,
      onChunk: (stream, text) => opts.onOutputChunk?.(stream, text),
    });
  };

  const grep = async (params: NavisGrepParams): Promise<NavisGrepResult> => {
    const vmCwd = resolveVmPath(params.path || rootDir, "read");
    const limit = Math.max(1, params.limit ?? DEFAULT_GREP_LIMIT);
    const globMatcher = params.glob ? globToRegExp(params.glob) : null;

    const grepArgs = [
      params.literal ? "-rnF" : "-rnE",
      "-I",
      "--exclude-dir=.git",
      "--exclude-dir=node_modules",
    ];
    if (params.ignoreCase) {
      grepArgs.push("-i");
    }
    if (params.context && params.context > 0) {
      grepArgs.push("-C", String(Math.min(20, Math.floor(params.context))));
    }
    grepArgs.push("--", params.pattern, ".");

    const res = await bridge.vmExec(sessionId, {
      command: "grep",
      args: grepArgs,
      cwd: vmCwd,
      timeoutMs: 15_000,
    });

    if (res.exitCode !== 0 && !res.stdout.trim()) {
      return { matches: [], matchLimitReached: false };
    }

    const relBase = vmCwd === rootDir ? "" : vmCwd.slice(rootDir.length + 1);
    const matches: NavisGrepMatch[] = [];
    let matchCount = 0;
    let matchLimitReached = false;

    for (const rawLine of res.stdout.split(/\r?\n/)) {
      if (!rawLine || rawLine === "--") continue;
      // Match `path:line:text` or context `path-line-text`
      const lineMatch = /^([^:\n]+?)([:-])(\d+)\2(.*)$/.exec(rawLine);
      if (!lineMatch) continue;

      const rel = lineMatch[1]!.replace(/^\.\//, "");
      const sep = lineMatch[2]!;
      const lineNum = Number.parseInt(lineMatch[3]!, 10);
      const text = lineMatch[4]!.slice(0, 500);
      if (!Number.isFinite(lineNum)) continue;

      const fullRel = relBase ? `${relBase}/${rel}` : rel;
      if (matchesHideGlobs(fullRel, currentHideGlobs)) continue;
      if (
        globMatcher &&
        !globMatcher.test(rel) &&
        !globMatcher.test(path.posix.basename(rel))
      ) {
        continue;
      }

      const isContext = sep === "-";
      if (!isContext) {
        if (matchCount >= limit) {
          matchLimitReached = true;
          break;
        }
        matchCount += 1;
      }

      matches.push({
        path: rel,
        line: lineNum,
        text,
        ...(isContext ? { isContext: true } : {}),
      });
    }

    return { matches, matchLimitReached };
  };

  return {
    mode: "vm",
    rootDir,
    readOps,
    writeOps,
    editOps,
    lsOps,
    findOps,
    bashOps,
    grep,
    execBackgroundBash,
    validateRawInputPath: validateRawVmInputPath,
    normalizeOperationPath: resolveVmPath,
    async readFileBytes(rawPath: string) {
      const vmPath = resolveVmPath(rawPath, "read");
      const meta = await readVmFileWithMeta(
        bridge,
        sessionId,
        vmPath,
        VM_MAX_FS_READ_BYTES,
      );
      return {
        buffer: meta.buffer,
        truncated: meta.truncated || meta.sizeBytes > VM_MAX_FS_READ_BYTES,
        sizeBytes: meta.sizeBytes,
      };
    },
    updateMounts(mounts: FolderMount[], hideGlobs: string[]) {
      currentMounts = [...mounts];
      currentHideGlobs = [...hideGlobs];
    },
  };
}

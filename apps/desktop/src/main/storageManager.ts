import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  StorageBreakdown,
  StorageInfo,
  StorageMigrationProgress,
  StorageRelocateResult,
  StorageRuntimeArtifactItem,
  StorageTargetPickResult,
} from "@navis/ipc-contract";
import { isBlockedSystemPath } from "./pathSecurity.js";

// Run before the single-instance lock and Chromium session initialization.
export function configureUserData(
  app: Pick<Electron.App, "isPackaged" | "getPath" | "setPath">,
): void {
  if (app.isPackaged) return;

  const devDir = path.join(app.getPath("appData"), "@navis", "desktop-dev");
  fs.mkdirSync(devDir, { recursive: true });
  app.setPath("userData", devDir);
  app.setPath("sessionData", devDir);
}

export interface StorageConfigPointer {
  version: 1;
  customRootDir?: string;
  migratedAt?: string;
}

export interface ResolvedStoragePaths {
  isCustomRoot: boolean;
  rootDir: string;
  dataDir: string;
  vmBundleDir: string;
  defaultDataDir: string;
  defaultVmBundleDir: string;
  envOverridden: boolean;
}

export interface StorageManagerDeps {
  userDataDir: string;
  defaultVmBundleDir: string;
  getDevLogPath?: () => string;
  hasActiveSessions: () => boolean;
  pauseWatchers: () => void;
  stopOpsDaemon: () => Promise<void> | void;
  stopVm: () => Promise<void>;
  onRebind: (next: ResolvedStoragePaths) => Promise<void> | void;
  onProgress?: (progress: StorageMigrationProgress) => void;
}

const RUNTIME_ARTIFACTS_WIN: Array<{
  name: string;
  label: string;
  category: "workspace_image" | "data_disk";
}> = [
  { name: "rootfs.vhdx", label: "工作区系统镜像 (rootfs.vhdx)", category: "workspace_image" },
  { name: "vmlinux", label: "Linux 内核 (vmlinux)", category: "workspace_image" },
  { name: "initrd-micro", label: "微型引导镜像 (initrd-micro)", category: "workspace_image" },
  { name: "navis-bin.vhdx", label: "沙箱工具镜像 (navis-bin.vhdx)", category: "workspace_image" },
  { name: "sessiondata.vhdx", label: "会话持久化数据盘 (sessiondata.vhdx)", category: "data_disk" },
];

const RUNTIME_ARTIFACTS_UNIX: Array<{
  name: string;
  label: string;
  category: "workspace_image" | "data_disk";
}> = [
  { name: "rootfs.img", label: "工作区系统镜像 (rootfs.img)", category: "workspace_image" },
  { name: "vmlinux", label: "Linux 内核 (vmlinux)", category: "workspace_image" },
  { name: "initrd-micro", label: "微型引导镜像 (initrd-micro)", category: "workspace_image" },
  { name: "navis-bin.arm64.img", label: "沙箱工具镜像 (navis-bin.arm64.img)", category: "workspace_image" },
  { name: "sessiondata.img", label: "会话持久化数据盘 (sessiondata.img)", category: "data_disk" },
];

const CHROMIUM_CACHE_DIRS = [
  "Cache",
  "Code Cache",
  "GPUCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "blob_storage",
];

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function readPointerFile(userDataDir: string): StorageConfigPointer {
  const pointerPath = path.join(userDataDir, "storage-config.json");
  try {
    if (!fs.existsSync(pointerPath)) {
      return { version: 1 };
    }
    const parsed = JSON.parse(
      fs.readFileSync(pointerPath, "utf8"),
    ) as Partial<StorageConfigPointer>;
    return {
      version: 1,
      customRootDir:
        typeof parsed.customRootDir === "string" && parsed.customRootDir.trim()
          ? path.resolve(parsed.customRootDir.trim())
          : undefined,
      migratedAt: parsed.migratedAt,
    };
  } catch {
    return { version: 1 };
  }
}

function writePointerFile(
  userDataDir: string,
  pointer: StorageConfigPointer,
): void {
  fs.mkdirSync(userDataDir, { recursive: true });
  const pointerPath = path.join(userDataDir, "storage-config.json");
  const tmpPath = `${pointerPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(pointer, null, 2), "utf8");
  fs.renameSync(tmpPath, pointerPath);
}

/**
 * Resolves Navis `dataDir` and `vmBundleDir` at startup before logger or daemons start.
 */
export function resolveInitialStoragePaths(
  userDataDir: string,
  defaultVmBundleDir: string,
): ResolvedStoragePaths {
  const defaultDataDir = path.join(userDataDir, "navis-data");
  const envDataDir = process.env.NAVIS_DATA_DIR?.trim();
  const envVmDir = process.env.NAVIS_VM_BUNDLE_DIR?.trim();
  if (envDataDir || envVmDir) {
    const dataDir = envDataDir ? path.resolve(envDataDir) : defaultDataDir;
    const vmBundleDir = envVmDir
      ? path.resolve(envVmDir)
      : path.resolve(defaultVmBundleDir);
    return {
      isCustomRoot: false,
      rootDir: path.dirname(dataDir),
      dataDir,
      vmBundleDir,
      defaultDataDir,
      defaultVmBundleDir: path.resolve(defaultVmBundleDir),
      envOverridden: true,
    };
  }

  const pointer = readPointerFile(userDataDir);
  if (pointer.customRootDir) {
    return {
      isCustomRoot: true,
      rootDir: pointer.customRootDir,
      dataDir: path.join(pointer.customRootDir, "data"),
      vmBundleDir: path.join(pointer.customRootDir, "vm-bundle"),
      defaultDataDir,
      defaultVmBundleDir: path.resolve(defaultVmBundleDir),
      envOverridden: false,
    };
  }

  return {
    isCustomRoot: false,
    rootDir: defaultDataDir,
    dataDir: defaultDataDir,
    vmBundleDir: path.resolve(defaultVmBundleDir),
    defaultDataDir,
    defaultVmBundleDir: path.resolve(defaultVmBundleDir),
    envOverridden: false,
  };
}

function isSameOrNested(candidate: string, existing: string): boolean {
  const normCandidate = path.resolve(candidate).toLowerCase();
  const normExisting = path.resolve(existing).toLowerCase();
  if (normCandidate === normExisting) return true;
  const relToExisting = path.relative(normExisting, normCandidate);
  if (relToExisting && !relToExisting.startsWith("..") && !path.isAbsolute(relToExisting)) {
    return true;
  }
  const relFromCandidate = path.relative(normCandidate, normExisting);
  if (
    relFromCandidate &&
    !relFromCandidate.startsWith("..") &&
    !path.isAbsolute(relFromCandidate)
  ) {
    return true;
  }
  return false;
}

function getDiskSpaceStats(targetPath: string): {
  freeBytes: number;
  totalBytes: number;
} {
  try {
    let probe = path.resolve(targetPath);
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const stat = fs.statfsSync(probe);
    const bsize = Number(stat.bsize);
    const bfree = Number(stat.bavail ?? stat.bfree);
    const blocks = Number(stat.blocks);
    return {
      freeBytes: Math.max(0, bsize * bfree),
      totalBytes: Math.max(0, bsize * blocks),
    };
  } catch {
    return { freeBytes: 0, totalBytes: 0 };
  }
}

function walkDirStats(dirPath: string): {
  totalBytes: number;
  files: Array<{ relPath: string; sizeBytes: number }>;
} {
  const files: Array<{ relPath: string; sizeBytes: number }> = [];
  let totalBytes = 0;
  if (!fs.existsSync(dirPath)) {
    return { totalBytes: 0, files };
  }

  const stack: Array<{ abs: string; rel: string }> = [{ abs: dirPath, rel: "" }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const childAbs = path.join(current.abs, entry.name);
      const childRel = current.rel ? path.join(current.rel, entry.name) : entry.name;
      if (entry.isDirectory()) {
        stack.push({ abs: childAbs, rel: childRel });
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(childAbs);
          totalBytes += st.size;
          files.push({ relPath: childRel, sizeBytes: st.size });
        } catch {
          // ignore unreadable file
        }
      }
    }
  }
  return { totalBytes, files };
}

function getDirTotalBytes(dirPath: string): number {
  return walkDirStats(dirPath).totalBytes;
}

async function copyFileStreaming(src: string, dst: string): Promise<number> {
  await fs.promises.mkdir(path.dirname(dst), { recursive: true });
  return await new Promise<number>((resolve, reject) => {
    const rs = fs.createReadStream(src, { highWaterMark: 1024 * 1024 });
    const ws = fs.createWriteStream(dst);
    let copied = 0;
    rs.on("data", (chunk) => {
      copied += chunk.length;
    });
    rs.on("error", reject);
    ws.on("error", reject);
    ws.on("finish", () => resolve(copied));
    rs.pipe(ws);
  });
}

function rewriteRelocatedSessions(targetDataDir: string): number {
  const sessionsDir = path.join(targetDataDir, "sessions");
  if (!fs.existsSync(sessionsDir)) return 0;
  let rewritten = 0;
  for (const dirent of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const sessionJsonPath = path.join(sessionsDir, dirent.name, "session.json");
    if (!fs.existsSync(sessionJsonPath)) continue;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(sessionJsonPath, "utf8"),
      ) as Record<string, unknown>;
      parsed.workspaceDir = path.join(sessionsDir, dirent.name);
      fs.writeFileSync(sessionJsonPath, JSON.stringify(parsed, null, 2), "utf8");
      rewritten++;
    } catch {
      // ignore corrupted session metadata
    }
  }
  return rewritten;
}

function applyHyperVAclIfWindows(vmBundleDir: string): void {
  if (process.platform !== "win32" || !fs.existsSync(vmBundleDir)) return;
  try {
    execFileSync(
      "icacls",
      [
        vmBundleDir,
        "/grant",
        "*S-1-5-83-0:(OI)(CI)F",
        "/grant",
        "SYSTEM:(OI)(CI)F",
        "/T",
        "/C",
        "/Q",
      ],
      { windowsHide: true, timeout: 10000, stdio: "ignore" },
    );
  } catch {
    // Non-fatal: standard user volumes may succeed without elevated icacls or if Hyper-V isn't active
  }
}

export class StorageManager {
  private current: ResolvedStoragePaths;
  private readonly deps: StorageManagerDeps;
  private relocating = false;

  constructor(deps: StorageManagerDeps) {
    this.deps = deps;
    this.current = resolveInitialStoragePaths(
      deps.userDataDir,
      deps.defaultVmBundleDir,
    );
  }

  isRelocating(): boolean {
    return this.relocating;
  }

  getPaths(): ResolvedStoragePaths {
    return { ...this.current };
  }

  getInfo(): StorageInfo {
    const active = this.deps.hasActiveSessions();
    const disk = getDiskSpaceStats(this.current.rootDir);
    let blockedReason: string | undefined;
    if (this.current.envOverridden) {
      blockedReason = "当前通过环境变量指定了存储路径，暂不支持在界面更改。";
    } else if (active) {
      blockedReason = "有任务正在执行中，请等待任务结束或中断后再更改存储目录。";
    } else if (this.relocating) {
      blockedReason = "正在迁移存储目录，请稍候…";
    }

    return {
      isCustomRoot: this.current.isCustomRoot,
      rootDir: this.current.rootDir,
      dataDir: this.current.dataDir,
      vmBundleDir: this.current.vmBundleDir,
      defaultDataDir: this.current.defaultDataDir,
      defaultVmBundleDir: this.current.defaultVmBundleDir,
      canRelocate: !blockedReason,
      blockedReason,
      diskFreeBytes: disk.freeBytes,
      diskTotalBytes: disk.totalBytes,
    };
  }

  getBreakdown(): StorageBreakdown {
    const { dataDir, vmBundleDir } = this.current;
    const sessionsDir = path.join(dataDir, "sessions");
    let sessionCount = 0;
    let inactive30dCount = 0;
    let inactive30dBytes = 0;
    let transcriptsBytes = 0;
    let uploadsBytes = 0;
    let outputsBytes = 0;
    let sessionsOtherBytes = 0;
    const now = Date.now();

    if (fs.existsSync(sessionsDir)) {
      for (const entry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        sessionCount++;
        const sessDir = path.join(sessionsDir, entry.name);
        const sessJsonPath = path.join(sessDir, "session.json");
        let updatedMs = 0;
        try {
          if (fs.existsSync(sessJsonPath)) {
            const parsed = JSON.parse(
              fs.readFileSync(sessJsonPath, "utf8"),
            ) as { updatedAt?: string; createdAt?: string };
            updatedMs = Date.parse(parsed.updatedAt || parsed.createdAt || "") || 0;
          }
          if (!updatedMs) {
            updatedMs = fs.statSync(sessDir).mtimeMs;
          }
        } catch {
          updatedMs = now;
        }

        const transcriptFile = path.join(sessDir, "transcript.jsonl");
        let tBytes = 0;
        try {
          if (fs.existsSync(transcriptFile)) {
            tBytes = fs.statSync(transcriptFile).size;
          }
        } catch {
          tBytes = 0;
        }
        const uBytes = getDirTotalBytes(path.join(sessDir, "uploads"));
        const oBytes = getDirTotalBytes(path.join(sessDir, "outputs"));
        const totalSessBytes = getDirTotalBytes(sessDir);
        const restBytes = Math.max(0, totalSessBytes - tBytes - uBytes - oBytes);

        transcriptsBytes += tBytes;
        uploadsBytes += uBytes;
        outputsBytes += oBytes;
        sessionsOtherBytes += restBytes;

        if (now - updatedMs > THIRTY_DAYS_MS) {
          inactive30dCount++;
          inactive30dBytes += totalSessBytes;
        }
      }
    }

    const daemonBytes = getDirTotalBytes(path.join(dataDir, "ops-daemon"));
    let rootMetaBytes = 0;
    if (fs.existsSync(dataDir)) {
      for (const entry of fs.readdirSync(dataDir, { withFileTypes: true })) {
        if (entry.isFile()) {
          try {
            rootMetaBytes += fs.statSync(path.join(dataDir, entry.name)).size;
          } catch {
            // ignore
          }
        }
      }
    }
    const agentBytes = ["agent-runs", "agent-skills", "agent-memory", "memory"].reduce((sum, name) => {
      const folder = path.join(dataDir, name);
      return fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()
        ? sum + getDirTotalBytes(folder) : sum;
    }, 0);
    const metadataAndDbBytes = daemonBytes + rootMetaBytes + sessionsOtherBytes + agentBytes;
    const coworkTasksTotal =
      transcriptsBytes + uploadsBytes + outputsBytes + metadataAndDbBytes;

    const specs =
      process.platform === "win32"
        ? RUNTIME_ARTIFACTS_WIN
        : RUNTIME_ARTIFACTS_UNIX;
    const knownNames = new Set(specs.map((s) => s.name));
    const runtimeItems: StorageRuntimeArtifactItem[] = specs.map((spec) => {
      const p = path.join(vmBundleDir, spec.name);
      let exists = false;
      let sizeBytes = 0;
      try {
        if (fs.existsSync(p)) {
          const st = fs.statSync(p);
          exists = st.isFile();
          sizeBytes = st.isFile() ? st.size : 0;
        }
      } catch {
        exists = false;
      }
      return {
        name: spec.name,
        label: spec.label,
        category: spec.category,
        exists,
        sizeBytes,
      };
    });

    let extraRuntimeBytes = 0;
    if (fs.existsSync(vmBundleDir)) {
      for (const entry of fs.readdirSync(vmBundleDir, { withFileTypes: true })) {
        if (!knownNames.has(entry.name)) {
          const p = path.join(vmBundleDir, entry.name);
          try {
            extraRuntimeBytes += entry.isDirectory()
              ? getDirTotalBytes(p)
              : fs.statSync(p).size;
          } catch {
            // ignore unreadable artifact
          }
        }
      }
    }
    if (extraRuntimeBytes > 0) {
      runtimeItems.push({
        name: "other",
        label: "其他运行环境文件",
        category: "other",
        exists: true,
        sizeBytes: extraRuntimeBytes,
      });
    }
    const runtimeTotal = runtimeItems.reduce((sum, item) => sum + item.sizeBytes, 0);

    let logsBytes = getDirTotalBytes(path.join(dataDir, "logs"));
    const devLogPath = this.deps.getDevLogPath?.();
    if (
      devLogPath &&
      fs.existsSync(devLogPath) &&
      !isSameOrNested(devLogPath, path.join(dataDir, "logs"))
    ) {
      try {
        logsBytes += fs.statSync(devLogPath).size;
      } catch {
        // ignore
      }
    }

    let webCacheBytes = 0;
    for (const dirName of CHROMIUM_CACHE_DIRS) {
      webCacheBytes += getDirTotalBytes(path.join(this.deps.userDataDir, dirName));
    }
    const cachesTotal = logsBytes + webCacheBytes;

    return {
      scannedAt: new Date().toISOString(),
      totalBytes: coworkTasksTotal + runtimeTotal + cachesTotal,
      dataDir,
      vmBundleDir,
      coworkTasks: {
        totalBytes: coworkTasksTotal,
        sessionCount,
        inactive30dBytes,
        inactive30dCount,
        transcriptsBytes,
        uploadsBytes,
        outputsBytes,
        metadataAndDbBytes,
      },
      runtime: {
        totalBytes: runtimeTotal,
        items: runtimeItems,
      },
      cachesAndLogs: {
        totalBytes: cachesTotal,
        logsBytes,
        webCacheBytes,
        otherBytes: 0,
      },
    };
  }

  validateTargetRoot(targetRootDir: string): StorageTargetPickResult {
    const trimmed = targetRootDir.trim();
    if (!trimmed) {
      return {
        cancelled: false,
        path: trimmed,
        valid: false,
        errorCode: "invalid-path",
        error: "请选择有效的目标文件夹路径。",
      };
    }
    if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
      return {
        cancelled: false,
        path: trimmed,
        valid: false,
        errorCode: "target-unc",
        error: "不支持网络共享路径 (UNC)，请选择本地磁盘目录。",
      };
    }
    if (!path.isAbsolute(trimmed)) {
      return {
        cancelled: false,
        path: trimmed,
        valid: false,
        errorCode: "invalid-path",
        error: "请输入绝对路径。",
      };
    }

    const resolved = path.resolve(trimmed);
    const parsed = path.parse(resolved);
    if (resolved === parsed.root || resolved.replace(/[\\/]+$/, "") === parsed.root.replace(/[\\/]+$/, "")) {
      return {
        cancelled: false,
        path: resolved,
        valid: false,
        errorCode: "target-system-path",
        error: "不能直接选择磁盘根目录，请新建或选择一个子文件夹（如 D:\\Navis）。",
      };
    }

    if (isBlockedSystemPath(resolved)) {
      return {
        cancelled: false,
        path: resolved,
        valid: false,
        errorCode: "target-system-path",
        error: "禁止选择系统关键目录作为存储路径。",
      };
    }

    if (
      isSameOrNested(resolved, this.current.dataDir) ||
      isSameOrNested(resolved, this.current.vmBundleDir) ||
      isSameOrNested(resolved, this.current.rootDir) ||
      isSameOrNested(resolved, this.deps.userDataDir)
    ) {
      return {
        cancelled: false,
        path: resolved,
        valid: false,
        errorCode: "target-inside-current",
        error: "目标路径不能与当前存储目录或应用配置目录相同或存在包含关系。",
      };
    }

    // Verify writable
    try {
      fs.mkdirSync(resolved, { recursive: true });
      const probe = path.join(resolved, `.navis-write-test-${Date.now()}`);
      fs.writeFileSync(probe, "ok", "utf8");
      fs.unlinkSync(probe);
    } catch (err) {
      return {
        cancelled: false,
        path: resolved,
        valid: false,
        errorCode: "target-not-writable",
        error: `目标目录不可写：${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const requiredBytes =
      getDirTotalBytes(this.current.dataDir) +
      getDirTotalBytes(this.current.vmBundleDir);
    const disk = getDiskSpaceStats(resolved);
    const neededWithHeadroom = Math.ceil(requiredBytes * 1.15) + 64 * 1024 * 1024;
    if (disk.totalBytes > 0 && disk.freeBytes < neededWithHeadroom) {
      return {
        cancelled: false,
        path: resolved,
        valid: false,
        errorCode: "insufficient-space",
        error: "目标磁盘剩余空间不足，请至少保留比当前占用多 15% 的可用空间。",
        targetFreeBytes: disk.freeBytes,
        requiredBytes,
      };
    }

    return {
      cancelled: false,
      path: resolved,
      valid: true,
      targetFreeBytes: disk.freeBytes,
      requiredBytes,
    };
  }

  async relocate(req: {
    targetRootDir: string;
    cleanupOld?: boolean;
  }): Promise<StorageRelocateResult> {
    if (this.current.envOverridden) {
      return {
        ok: false,
        errorCode: "env-overridden",
        error: "当前由环境变量指定存储路径，无法在线迁移。",
      };
    }
    if (this.relocating) {
      return {
        ok: false,
        errorCode: "already-relocating",
        error: "已有存储迁移任务正在进行中。",
      };
    }
    if (this.deps.hasActiveSessions()) {
      return {
        ok: false,
        errorCode: "sessions-running",
        error: "请先停止或等待当前运行中的会话结束。",
      };
    }

    const validation = this.validateTargetRoot(req.targetRootDir);
    if (!validation.valid || !validation.path) {
      return {
        ok: false,
        errorCode: validation.errorCode ?? "invalid-target",
        error: validation.error ?? "目标目录校验失败。",
      };
    }

    const targetRootDir = validation.path;
    const targetDataDir = path.join(targetRootDir, "data");
    const targetVmBundleDir = path.join(targetRootDir, "vm-bundle");
    const nextPaths: ResolvedStoragePaths = {
      isCustomRoot: true,
      rootDir: targetRootDir,
      dataDir: targetDataDir,
      vmBundleDir: targetVmBundleDir,
      defaultDataDir: this.current.defaultDataDir,
      defaultVmBundleDir: this.current.defaultVmBundleDir,
      envOverridden: false,
    };

    return await this.executeMigration({
      nextPaths,
      pointer: {
        version: 1,
        customRootDir: targetRootDir,
        migratedAt: new Date().toISOString(),
      },
      cleanupOld: Boolean(req.cleanupOld),
    });
  }

  async resetToDefault(req?: {
    cleanupOld?: boolean;
  }): Promise<StorageRelocateResult> {
    if (!this.current.isCustomRoot) {
      return {
        ok: true,
        rootDir: this.current.rootDir,
        dataDir: this.current.dataDir,
        vmBundleDir: this.current.vmBundleDir,
        hotRebound: true,
      };
    }
    if (this.relocating) {
      return {
        ok: false,
        errorCode: "already-relocating",
        error: "已有存储迁移任务正在进行中。",
      };
    }
    if (this.deps.hasActiveSessions()) {
      return {
        ok: false,
        errorCode: "sessions-running",
        error: "请先停止或等待当前运行中的会话结束。",
      };
    }

    const nextPaths: ResolvedStoragePaths = {
      isCustomRoot: false,
      rootDir: this.current.defaultDataDir,
      dataDir: this.current.defaultDataDir,
      vmBundleDir: this.current.defaultVmBundleDir,
      defaultDataDir: this.current.defaultDataDir,
      defaultVmBundleDir: this.current.defaultVmBundleDir,
      envOverridden: false,
    };

    return await this.executeMigration({
      nextPaths,
      pointer: {
        version: 1,
        migratedAt: new Date().toISOString(),
      },
      cleanupOld: Boolean(req?.cleanupOld),
    });
  }

  private async executeMigration(opts: {
    nextPaths: ResolvedStoragePaths;
    pointer: StorageConfigPointer;
    cleanupOld: boolean;
  }): Promise<StorageRelocateResult> {
    const prev = this.current;
    const { nextPaths, pointer, cleanupOld } = opts;
    this.relocating = true;

    const emit = (progress: StorageMigrationProgress) => {
      this.deps.onProgress?.(progress);
    };

    let committed = false;
    const dataCreated = !fs.existsSync(nextPaths.dataDir);
    const vmCreated = !fs.existsSync(nextPaths.vmBundleDir);

    try {
      emit({
        phase: "stopping",
        copiedBytes: 0,
        totalBytes: 0,
        copiedFiles: 0,
        totalFiles: 0,
        message: "正在停止后台守护服务与沙箱以释放文件锁…",
      });

      this.deps.pauseWatchers();
      await this.deps.stopOpsDaemon();
      await this.deps.stopVm().catch(() => undefined);

      const dataScan = walkDirStats(prev.dataDir);
      const vmScan = walkDirStats(prev.vmBundleDir);
      const totalBytes = dataScan.totalBytes + vmScan.totalBytes;
      const totalFiles = dataScan.files.length + vmScan.files.length;
      let copiedBytes = 0;
      let copiedFiles = 0;
      let lastEmit = 0;

      const copyBatch = async (
        srcRoot: string,
        dstRoot: string,
        files: Array<{ relPath: string; sizeBytes: number }>,
        label: string,
      ) => {
        fs.mkdirSync(dstRoot, { recursive: true });
        for (const item of files) {
          const src = path.join(srcRoot, item.relPath);
          const dst = path.join(dstRoot, item.relPath);
          const written = await copyFileStreaming(src, dst);
          const dstStat = fs.statSync(dst);
          if (dstStat.size !== item.sizeBytes && written !== item.sizeBytes) {
            throw new Error(`文件校验失败：${item.relPath}`);
          }
          copiedBytes += item.sizeBytes;
          copiedFiles++;
          const now = Date.now();
          if (now - lastEmit > 80 || copiedFiles === totalFiles) {
            lastEmit = now;
            emit({
              phase: "copying",
              copiedBytes,
              totalBytes,
              copiedFiles,
              totalFiles,
              currentItem: `${label}/${item.relPath}`,
              message: `正在复制 ${label} (${copiedFiles}/${totalFiles})…`,
            });
          }
        }
      };

      if (path.resolve(prev.dataDir) !== path.resolve(nextPaths.dataDir)) {
        await copyBatch(prev.dataDir, nextPaths.dataDir, dataScan.files, "data");
      }
      if (
        fs.existsSync(prev.vmBundleDir) &&
        path.resolve(prev.vmBundleDir) !== path.resolve(nextPaths.vmBundleDir)
      ) {
        await copyBatch(
          prev.vmBundleDir,
          nextPaths.vmBundleDir,
          vmScan.files,
          "vm-bundle",
        );
        applyHyperVAclIfWindows(nextPaths.vmBundleDir);
      }

      emit({
        phase: "rewriting",
        copiedBytes,
        totalBytes,
        copiedFiles,
        totalFiles,
        message: "正在更新历史会话路径索引…",
      });
      rewriteRelocatedSessions(nextPaths.dataDir);

      emit({
        phase: "switching",
        copiedBytes,
        totalBytes,
        copiedFiles,
        totalFiles,
        message: "正在切换存储目录配置…",
      });
      writePointerFile(this.deps.userDataDir, pointer);
      this.current = nextPaths;
      committed = true;

      emit({
        phase: "restarting",
        copiedBytes,
        totalBytes,
        copiedFiles,
        totalFiles,
        message: "正在重启后台服务并重连工作区…",
      });
      await this.deps.onRebind(nextPaths);

      if (cleanupOld) {
        emit({
          phase: "cleaning",
          copiedBytes,
          totalBytes,
          copiedFiles,
          totalFiles,
          message: "正在清理原目录中的旧文件…",
        });
        if (
          path.resolve(prev.dataDir) !== path.resolve(nextPaths.dataDir) &&
          fs.existsSync(prev.dataDir)
        ) {
          fs.rmSync(prev.dataDir, { recursive: true, force: true });
        }
        if (
          path.resolve(prev.vmBundleDir) !== path.resolve(nextPaths.vmBundleDir) &&
          fs.existsSync(prev.vmBundleDir)
        ) {
          fs.rmSync(prev.vmBundleDir, { recursive: true, force: true });
        }
        if (prev.isCustomRoot && fs.existsSync(prev.rootDir)) {
          try {
            if (fs.readdirSync(prev.rootDir).length === 0) {
              fs.rmdirSync(prev.rootDir);
            }
          } catch {
            // ignore non-empty custom root
          }
        }
      }

      emit({
        phase: "done",
        copiedBytes: totalBytes,
        totalBytes,
        copiedFiles: totalFiles,
        totalFiles,
        message: "存储目录迁移完成。",
      });

      return {
        ok: true,
        rootDir: nextPaths.rootDir,
        dataDir: nextPaths.dataDir,
        vmBundleDir: nextPaths.vmBundleDir,
        hotRebound: true,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!committed) {
        try {
          if (
            dataCreated &&
            path.resolve(nextPaths.dataDir) !== path.resolve(prev.dataDir) &&
            fs.existsSync(nextPaths.dataDir)
          ) {
            fs.rmSync(nextPaths.dataDir, { recursive: true, force: true });
          }
          if (
            vmCreated &&
            path.resolve(nextPaths.vmBundleDir) !== path.resolve(prev.vmBundleDir) &&
            fs.existsSync(nextPaths.vmBundleDir)
          ) {
            fs.rmSync(nextPaths.vmBundleDir, { recursive: true, force: true });
          }
        } catch {
          // ignore rollback cleanup failure
        }
        // Re-bind back to previous paths so opsDaemon and watchers recover cleanly
        await Promise.resolve(this.deps.onRebind(prev)).catch(() => undefined);
      }

      emit({
        phase: "error",
        copiedBytes: 0,
        totalBytes: 0,
        copiedFiles: 0,
        totalFiles: 0,
        message: `迁移失败：${msg}`,
      });

      return {
        ok: false,
        errorCode: "migration-failed",
        error: msg,
      };
    } finally {
      this.relocating = false;
    }
  }
}

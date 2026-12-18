import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type {
  ExecutionMode,
  FolderMount,
  SetExecutionModeRequest,
  VmBundleDiskStatus,
  VmConfigureRequest,
  VmRefreshProxyRequest,
  VmStatus,
} from "@navis/ipc-contract";

export const MAX_VMPROTO_FRAME_BYTES = 16 * 1024 * 1024;

export interface VmProtoRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

export interface VmProtoRpcResponse {
  jsonrpc: "2.0";
  id?: number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface VmDiagnostics {
  serviceVersion?: string;
  platform?: string;
  hyperVAvailable?: boolean;
  vmComputeRunning?: boolean;
  vmmsRunning?: boolean;
  bundleReady?: boolean;
  bundleDir?: string;
  missingArtifacts?: string[];
  vmState?: string;
  guestConnected?: boolean;
  activeShares?: number;
  activeProcesses?: number;
  errorCode?: string;
  actionableHint?: string;
}

export interface VmExecParams {
  sessionId?: string;
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string;
  stdinEncoding?: "utf8" | "base64";
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface VmExecResult {
  exitCode: number;
  signal?: string;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

export interface VmFsReadParams {
  sessionId?: string;
  path: string;
  offset?: number;
  maxBytes?: number;
}

export interface VmFsReadResult {
  content: string;
  encoding: string;
  sizeBytes: number;
  truncated: boolean;
  isDir: boolean;
  mtimeMs: number;
}

export interface VmFsWriteParams {
  sessionId?: string;
  path: string;
  content: string;
  encoding?: "utf8" | "base64";
  createDirs?: boolean;
  allowOverwrite?: boolean;
}

export interface VmFsWriteResult {
  path: string;
  bytesWritten: number;
}

/**
 * Encodes one `vmproto` message with the exact 4-byte big-endian uint32 length
 * prefix + UTF-8 JSON payload shared with `services/pkg/vmproto` and
 * `packages/navis-swift`.
 */
export function encodeVmProtoFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  if (body.byteLength > MAX_VMPROTO_FRAME_BYTES) {
    throw new Error(`vmproto frame exceeds max size (${body.byteLength} bytes)`);
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(body.byteLength, 0);
  return Buffer.concat([header, body]);
}

/**
 * Streaming decoder for 4-byte big-endian length-prefixed `vmproto` frames.
 */
export class VmProtoFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): VmProtoRpcResponse[] {
    this.buffer =
      this.buffer.byteLength === 0
        ? chunk
        : Buffer.concat([this.buffer, chunk]);

    const messages: VmProtoRpcResponse[] = [];
    while (this.buffer.byteLength >= 4) {
      const length = this.buffer.readUInt32BE(0);
      if (length === 0 || length > MAX_VMPROTO_FRAME_BYTES) {
        this.buffer = Buffer.alloc(0);
        throw new Error(`Invalid vmproto frame length: ${length}`);
      }
      if (this.buffer.byteLength < 4 + length) {
        break;
      }
      const jsonBuf = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      const parsed = JSON.parse(jsonBuf.toString("utf8")) as VmProtoRpcResponse;
      messages.push(parsed);
    }
    return messages;
  }
}

export function getDefaultVmServicePipePath(
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    return "\\\\.\\pipe\\navis-cowork-svc";
  }
  return path.join(os.homedir(), ".navis", "run", "navis-vm-darwin.sock");
}

export function getDefaultVmBundleDir(isPackaged = true): string {
  if (process.env.NAVIS_VM_BUNDLE_DIR) {
    return process.env.NAVIS_VM_BUNDLE_DIR;
  }
  const bundle = isPackaged ? "vm-bundle" : "vm-bundle-dev";
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "Navis", bundle);
  }
  return path.join(os.homedir(), ".navis", bundle);
}

const REQUIRED_BUNDLE_DISKS_WIN = [
  "vmlinux",
  "initrd-micro",
  "rootfs.vhdx",
  "navis-bin.vhdx",
  "sessiondata.vhdx",
];

const REQUIRED_BUNDLE_DISKS_UNIX = [
  "vmlinux",
  "initrd-micro",
  "rootfs.img",
  "navis-bin.arm64.img",
  "sessiondata.img",
];

export interface VmClientOptions {
  pipePath?: string;
  bundleDir?: string;
  stateFilePath?: string;
  onEvent?: (method: string, params: Record<string, unknown>) => void;
}

interface PersistedVmState {
  executionMode: ExecutionMode;
  localExecConsented: boolean;
  localExecConsentedAt?: string;
}

/**
 * Client for `navis-cowork-svc` (Windows Named Pipe `\\.\pipe\navis-cowork-svc`)
 * and `navis-vm-darwin` (macOS Unix Domain Socket), speaking exact `vmproto`
 * length-prefixed JSON-RPC 2.0.
 */
export class VmClient {
  private readonly pipePath: string;
  private bundleDir: string;
  private stateFilePath?: string;
  private readonly onEvent?: (method: string, params: Record<string, unknown>) => void;
  private socket: net.Socket | null = null;
  private connectPromise: Promise<void> | null = null;
  private eventsSubscribed = false;
  private decoder = new VmProtoFrameDecoder();
  private rpcId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (err: Error) => void }
  >();
  private state: PersistedVmState = {
    executionMode: "vm",
    localExecConsented: false,
  };
  private tuning: {
    memoryMb?: number;
    cpuCount?: number;
    idleTimeoutSec?: number;
    hideGlobs?: string[];
  } = {};

  constructor(opts: VmClientOptions = {}) {
    this.pipePath = opts.pipePath || getDefaultVmServicePipePath();
    this.bundleDir = opts.bundleDir || getDefaultVmBundleDir();
    this.stateFilePath = opts.stateFilePath;
    this.onEvent = opts.onEvent;
    this.loadPersistedState();
  }

  get isEventsSubscribed(): boolean {
    return this.eventsSubscribed;
  }

  getBundleDir(): string {
    return this.bundleDir;
  }

  setVmTuning(tuning: {
    memoryMb?: number;
    cpuCount?: number;
    idleTimeoutSec?: number;
    hideGlobs?: string[];
  }): void {
    this.tuning = {
      ...this.tuning,
      ...tuning,
      hideGlobs: tuning.hideGlobs ? [...tuning.hideGlobs] : this.tuning.hideGlobs,
    };
  }

  async rebindPaths(bundleDir: string, stateFilePath?: string): Promise<void> {
    this.bundleDir = bundleDir;
    if (stateFilePath !== undefined) {
      this.stateFilePath = stateFilePath;
      this.loadPersistedState();
    }
    if (this.isConnected()) {
      await this.configure({ bundleDir }).catch(() => undefined);
    }
  }

  isConnected(): boolean {
    return Boolean(this.socket && !this.socket.destroyed);
  }

  /**
   * Quietly attempts a non-blocking connection to the VM service pipe on
   * startup so Hyper-V Micro-VM is picked up automatically whenever running,
   * without surfacing errors or delaying launch when unavailable.
   */
  async tryConnectQuietly(timeoutMs = 800): Promise<boolean> {
    if (this.isConnected()) {
      return true;
    }
    try {
      await this.ensureConnected(timeoutMs);
      return true;
    } catch {
      return false;
    }
  }

  getExecutionMode(): { mode: ExecutionMode; localExecConsented: boolean } {
    return {
      mode: this.state.executionMode,
      localExecConsented: this.state.localExecConsented,
    };
  }

  async setExecutionMode(req: SetExecutionModeRequest): Promise<VmStatus> {
    if (req.mode === "local") {
      if (!this.state.localExecConsented) {
        if (!req.localExecConsent?.accepted) {
          throw new Error(
            "切换到本地执行模式需要显式确认安全授权（LocalExecConsent）。",
          );
        }
        this.state.localExecConsented = true;
        this.state.localExecConsentedAt = new Date().toISOString();
      }
      this.state.executionMode = "local";
      this.savePersistedState();
      return this.getStatus();
    }

    this.state.executionMode = "vm";
    this.savePersistedState();
    return this.getStatus();
  }

  async call(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 5000,
  ): Promise<unknown> {
    await this.ensureConnected(timeoutMs);
    return this.sendRpc(method, params, timeoutMs);
  }

  async subscribeEvents(
    events?: string[],
    timeoutMs = 3000,
  ): Promise<{ subscribed: boolean }> {
    await this.ensureConnected(timeoutMs);
    const params = events && events.length > 0 ? { events } : {};
    const res = (await this.sendRpc("subscribeEvents", params, timeoutMs)) as {
      subscribed?: boolean;
    };
    const subscribed = Boolean(res?.subscribed ?? true);
    this.eventsSubscribed = subscribed;
    return { subscribed };
  }

  async getDiagnostics(timeoutMs = 2000): Promise<VmDiagnostics> {
    try {
      const res = (await this.call("diagnostics", {}, timeoutMs)) as VmDiagnostics;
      if (res && typeof res === "object") {
        return res;
      }
    } catch {
      const res = (await this.call("status", {}, timeoutMs)) as VmDiagnostics;
      if (res && typeof res === "object") {
        return res;
      }
    }
    return {};
  }

  async getStatus(): Promise<VmStatus> {
    const platform =
      process.platform === "win32" || process.platform === "darwin"
        ? process.platform
        : "linux";

    let hypervisor = this.probeHypervisor();
    let effectiveBundleDir = this.bundleDir;
    let bundleDisks = this.inspectBundleDisks(effectiveBundleDir);
    let bundleReady = bundleDisks.every((d) => d.exists);

    let serviceConnected = false;
    let serviceDetail = "Hyper-V 守护服务未运行（自动沙箱托管）";
    let vmRunning = false;
    let guestConnected = false;
    let hostMemoryMb: number | undefined = Math.round(
      os.totalmem() / (1024 * 1024),
    );

    try {
      const diag = await this.getDiagnostics(1500).catch(() => null);
      if (diag && (diag.vmState !== undefined || diag.serviceVersion !== undefined)) {
        serviceConnected = true;
        serviceDetail = `Hyper-V 守护服务运行中（${this.pipePath}${diag.serviceVersion ? `，v${diag.serviceVersion}` : ""}）`;
        vmRunning = diag.vmState === "running";
        guestConnected = Boolean(diag.guestConnected);

        if (typeof diag.hyperVAvailable === "boolean") {
          const vmcomputeState = diag.vmComputeRunning ? "运行中" : "已停止";
          const vmmsState = diag.vmmsRunning ? "运行中" : "已停止";
          hypervisor = {
            available: diag.hyperVAvailable && Boolean(diag.vmComputeRunning),
            detail:
              diag.hyperVAvailable && diag.vmComputeRunning
                ? `Hyper-V 服务运行中（vmcompute：${vmcomputeState}，vmms：${vmmsState}）`
                : `Hyper-V 未完全就绪（vmcompute：${vmcomputeState}，vmms：${vmmsState}）`,
          };
        }

        if (diag.bundleDir && vmRunning) {
          effectiveBundleDir = diag.bundleDir;
          bundleDisks = this.inspectBundleDisks(effectiveBundleDir);
        } else if (
          diag.bundleDir &&
          path.resolve(diag.bundleDir).toLowerCase() !==
            path.resolve(this.bundleDir).toLowerCase()
        ) {
          // Keep Navis configured bundleDir authoritative when VM is stopped
          void this.call(
            "configure",
            this.buildConfigurePayload({ bundleDir: this.bundleDir }),
            2000,
          ).catch(() => undefined);
        }
        if (typeof diag.bundleReady === "boolean" && vmRunning) {
          bundleReady = diag.bundleReady;
        } else {
          bundleReady = bundleDisks.every((d) => d.exists);
        }
      } else {
        const runningRes = (await this.call("isRunning", {}, 1500)) as
          | { running?: boolean }
          | boolean;
        serviceConnected = true;
        serviceDetail = `Hyper-V 守护服务运行中（${this.pipePath}）`;
        vmRunning =
          typeof runningRes === "boolean"
            ? runningRes
            : Boolean(runningRes?.running);

        const guestRes = (await this.call("isGuestConnected", {}, 1500).catch(
          () => false,
        )) as { connected?: boolean } | boolean;
        guestConnected =
          typeof guestRes === "boolean"
            ? guestRes
            : Boolean(guestRes?.connected);
      }

      const memRes = (await this.call("getHostMemory", {}, 1500).catch(
        () => null,
      )) as { memoryMb?: number; totalMb?: number } | null;
      if (memRes?.memoryMb || memRes?.totalMb) {
        hostMemoryMb = memRes.memoryMb ?? memRes.totalMb;
      }
    } catch {
      serviceConnected = false;
      serviceDetail = "Hyper-V 守护服务未连接（自动沙箱托管）";
    }

    let actionableHint: string;
    if (vmRunning && guestConnected) {
      actionableHint =
        "Linux Micro-VM 沙箱运行中，会话将自动在硬件级隔离环境中执行。";
    } else if (!hypervisor.available) {
      actionableHint =
        platform === "win32"
          ? "运行环境已就绪（自动沙箱托管）。当前未启用 Hyper-V，会话将自动在隔离工作区沙箱中安全执行。"
          : "运行环境已就绪（自动沙箱托管）。当前未启用系统虚拟化，会话将自动在隔离工作区沙箱中安全执行。";
    } else if (!serviceConnected) {
      actionableHint =
        "运行环境已就绪（自动沙箱托管）。Hyper-V 守护服务未启动，会话将自动在隔离工作区沙箱中安全执行。";
    } else if (!bundleReady) {
      actionableHint =
        "运行环境已就绪（自动沙箱托管）。Micro-VM 镜像尚未部署完成，当前由隔离工作区沙箱自动托管。";
    } else {
      actionableHint =
        "Hyper-V 服务与 Micro-VM 镜像已就绪，可随时启动 Micro-VM（未启动时自动由隔离工作区沙箱托管）。";
    }

    return {
      platform,
      executionMode: this.state.executionMode,
      localExecConsented: this.state.localExecConsented,
      localExecConsentedAt: this.state.localExecConsentedAt,
      hypervisorAvailable: hypervisor.available,
      hypervisorDetail: hypervisor.detail,
      servicePipePath: this.pipePath,
      serviceConnected,
      serviceDetail,
      bundleReady,
      bundleDir: effectiveBundleDir,
      bundleDisks,
      vmRunning,
      guestConnected,
      hostMemoryMb,
      actionableHint,
    };
  }

  private buildConfigurePayload(
    req?: VmConfigureRequest,
  ): Record<string, unknown> {
    const bundleDir = req?.bundleDir || this.bundleDir;
    const sessionDataCandidate =
      req?.sessionDataPath || path.join(bundleDir, "sessiondata.vhdx");
    const hasSessionData =
      Boolean(sessionDataCandidate) && fs.existsSync(sessionDataCandidate);

    const payload: Record<string, unknown> = {
      bundleDir,
    };
    if (hasSessionData) {
      payload.sessionDataPath = sessionDataCandidate;
    }
    const mem = req?.memoryMb ?? this.tuning.memoryMb;
    if (typeof mem === "number" && mem > 0) {
      payload.memoryMb = mem;
    }
    const cpu = req?.cpuCount ?? this.tuning.cpuCount;
    if (typeof cpu === "number" && cpu > 0) {
      payload.cpuCount = cpu;
    }
    const idle = req?.idleTimeoutSec ?? this.tuning.idleTimeoutSec;
    if (typeof idle === "number" && idle > 0) {
      payload.idleTimeoutSec = idle;
    }
    const hideGlobs = req?.hideGlobs ?? this.tuning.hideGlobs;
    if (Array.isArray(hideGlobs)) {
      payload.hideGlobs = hideGlobs;
    }
    return payload;
  }

  async configure(req?: VmConfigureRequest): Promise<VmStatus> {
    if (req) {
      this.setVmTuning({
        memoryMb: req.memoryMb,
        cpuCount: req.cpuCount,
        idleTimeoutSec: req.idleTimeoutSec,
        hideGlobs: req.hideGlobs,
      });
    }
    if (this.isConnected() || (await this.tryConnectQuietly(1000))) {
      await this.call(
        "configure",
        this.buildConfigurePayload(req),
        5000,
      ).catch(() => undefined);
    }
    return this.getStatus();
  }

  async refreshProxy(
    req?: VmRefreshProxyRequest,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.call(
        "refreshProxy",
        {
          httpProxy: req?.httpProxy ?? "",
          httpsProxy: req?.httpsProxy ?? "",
          noProxy: req?.noProxy ?? "",
        },
        4000,
      );
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async startVM(): Promise<VmStatus> {
    await this.call("configure", this.buildConfigurePayload(), 5000).catch(
      () => undefined,
    );
    await this.call(
      "startVM",
      { waitForGuest: true, timeoutMs: 25000 },
      30000,
    );
    return this.getStatus();
  }

  async stopVM(): Promise<VmStatus> {
    await this.call("stopVM", {}, 15000);
    return this.getStatus();
  }

  async mountPath(
    sessionId: string,
    mount: FolderMount,
    hideGlobs?: string[],
  ): Promise<unknown> {
    const effectiveGlobs = hideGlobs ?? this.tuning.hideGlobs;
    return this.call("mountPath", {
      sessionId,
      shareName: mount.name,
      name: mount.name,
      hostPath: mount.hostPath,
      guestPath: mount.vmPath,
      mode: mount.mode,
      ...(effectiveGlobs && effectiveGlobs.length > 0
        ? { hideGlobs: effectiveGlobs }
        : {}),
    });
  }

  async spawnInVm(params: {
    sessionId: string;
    processId?: string;
    command: string;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
  }): Promise<{ processId: string }> {
    const res = (await this.call(
      "spawn",
      {
        ...params,
        env: params.env ?? {},
      },
      10000,
    )) as {
      processId?: string;
      id?: string;
    };
    return { processId: res?.processId || res?.id || params.sessionId };
  }

  async execInVm(params: VmExecParams): Promise<VmExecResult> {
    const clampedTimeoutMs = Math.min(
      Math.max(params.timeoutMs ?? 30_000, 1_000),
      300_000,
    );
    const payload: Record<string, unknown> = {
      command: params.command,
      args: params.args ?? [],
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      ...(params.cwd ? { cwd: params.cwd } : {}),
      ...(params.env ? { env: params.env } : {}),
      ...(params.stdin !== undefined ? { stdin: params.stdin } : {}),
      ...(params.stdinEncoding ? { stdinEncoding: params.stdinEncoding } : {}),
      ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
      ...(params.maxOutputBytes !== undefined
        ? { maxOutputBytes: params.maxOutputBytes }
        : {}),
    };
    const res = (await this.call(
      "exec",
      payload,
      clampedTimeoutMs + 10_000,
    )) as Partial<VmExecResult> | null;
    return {
      exitCode: typeof res?.exitCode === "number" ? res.exitCode : 0,
      ...(typeof res?.signal === "string" && res.signal
        ? { signal: res.signal }
        : {}),
      stdout: typeof res?.stdout === "string" ? res.stdout : "",
      stderr: typeof res?.stderr === "string" ? res.stderr : "",
      truncated: Boolean(res?.truncated),
      timedOut: Boolean(res?.timedOut),
      durationMs: typeof res?.durationMs === "number" ? res.durationMs : 0,
    };
  }

  async fsReadInVm(params: VmFsReadParams): Promise<VmFsReadResult> {
    const payload: Record<string, unknown> = {
      path: params.path,
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      ...(params.offset !== undefined ? { offset: params.offset } : {}),
      ...(params.maxBytes !== undefined ? { maxBytes: params.maxBytes } : {}),
    };
    const res = (await this.call("fsRead", payload, 15_000)) as Partial<
      VmFsReadResult
    > | null;
    return {
      content: typeof res?.content === "string" ? res.content : "",
      encoding: typeof res?.encoding === "string" ? res.encoding : "utf8",
      sizeBytes: typeof res?.sizeBytes === "number" ? res.sizeBytes : 0,
      truncated: Boolean(res?.truncated),
      isDir: Boolean(res?.isDir),
      mtimeMs: typeof res?.mtimeMs === "number" ? res.mtimeMs : 0,
    };
  }

  async fsWriteInVm(params: VmFsWriteParams): Promise<VmFsWriteResult> {
    const payload: Record<string, unknown> = {
      path: params.path,
      content: params.content,
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      ...(params.encoding ? { encoding: params.encoding } : {}),
      ...(params.createDirs !== undefined
        ? { createDirs: params.createDirs }
        : {}),
      ...(params.allowOverwrite !== undefined
        ? { allowOverwrite: params.allowOverwrite }
        : {}),
    };
    const res = (await this.call("fsWrite", payload, 15_000)) as Partial<
      VmFsWriteResult
    > | null;
    return {
      path: typeof res?.path === "string" ? res.path : params.path,
      bytesWritten:
        typeof res?.bytesWritten === "number" ? res.bytesWritten : 0,
    };
  }

  async writeStdinToVm(
    processId: string,
    data: string,
    opts?: { encoding?: "utf8" | "base64"; eof?: boolean },
  ): Promise<void> {
    await this.call(
      "writeStdin",
      {
        processId,
        data,
        ...(opts?.encoding ? { encoding: opts.encoding } : {}),
        ...(opts?.eof !== undefined ? { eof: opts.eof } : {}),
      },
      5000,
    );
  }

  async killInVm(processId: string, signal?: string): Promise<void> {
    await this.call(
      "kill",
      {
        processId,
        ...(signal ? { signal } : {}),
      },
      5000,
    );
  }

  dispose(): void {
    this.eventsSubscribed = false;
    this.connectPromise = null;
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    for (const p of this.pending.values()) {
      p.reject(new Error("VmClient disposed"));
    }
    this.pending.clear();
  }

  private sendRpc(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 5000,
  ): Promise<unknown> {
    const sock = this.socket;
    if (!sock || sock.destroyed) {
      return Promise.reject(new Error("VM service pipe is not connected"));
    }

    const id = ++this.rpcId;
    const frame = encodeVmProtoFrame({
      jsonrpc: "2.0",
      id,
      method,
      params: params ?? {},
    } satisfies VmProtoRpcRequest);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`vmproto RPC "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      sock.write(frame, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  private ensureConnected(timeoutMs: number): Promise<void> {
    if (this.socket && !this.socket.destroyed) {
      return Promise.resolve();
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    const p = new Promise<void>((resolve, reject) => {
      const sock = net.createConnection(this.pipePath);
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`Timed out connecting to VM pipe ${this.pipePath}`));
      }, timeoutMs);

      sock.once("connect", () => {
        clearTimeout(timer);
        this.socket = sock;
        this.decoder = new VmProtoFrameDecoder();
        this.eventsSubscribed = false;

        // Subscribe to server-pushed vmproto events (`stdout`, `stderr`, `exit`,
        // `fs_delete_blocked`, `vm_state_changed`) immediately upon connecting.
        this.sendRpc("subscribeEvents", {}, Math.min(timeoutMs, 2000))
          .then((res) => {
            const r = res as { subscribed?: boolean } | null;
            this.eventsSubscribed = Boolean(r?.subscribed ?? true);
            resolve();
          })
          .catch(() => {
            // Minimal mock servers or older peers may not implement subscribeEvents;
            // keep the connection open cleanly.
            resolve();
          });
      });

      sock.on("data", (chunk: Buffer) => {
        try {
          const messages = this.decoder.push(chunk);
          for (const msg of messages) {
            this.handleFrame(msg);
          }
        } catch (err) {
          console.error("[navis:vm] Frame decode error:", err);
        }
      });

      sock.once("error", (err) => {
        clearTimeout(timer);
        if (this.socket === sock) {
          this.socket = null;
          this.eventsSubscribed = false;
        }
        reject(err);
      });

      sock.on("close", () => {
        if (this.socket === sock) {
          this.socket = null;
          this.eventsSubscribed = false;
        }
        for (const pending of this.pending.values()) {
          pending.reject(new Error("VM service pipe disconnected"));
        }
        this.pending.clear();
      });
    }).finally(() => {
      if (this.connectPromise === p) {
        this.connectPromise = null;
      }
    });

    this.connectPromise = p;
    return p;
  }

  private handleFrame(msg: VmProtoRpcResponse): void {
    if (msg.id !== undefined && msg.id !== null) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        const rpcErr = new Error(
          `vmproto error ${msg.error.code}: ${msg.error.message}`,
        ) as Error & { code?: number; data?: unknown };
        rpcErr.code = msg.error.code;
        if (msg.error.data !== undefined) {
          rpcErr.data = msg.error.data;
        }
        pending.reject(rpcErr);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (msg.method && this.onEvent) {
      this.onEvent(msg.method, msg.params ?? {});
    }
  }

  private inspectBundleDisks(dir = this.bundleDir): VmBundleDiskStatus[] {
    const names =
      process.platform === "win32"
        ? REQUIRED_BUNDLE_DISKS_WIN
        : REQUIRED_BUNDLE_DISKS_UNIX;
    return names.map((name) => {
      const fullPath = path.join(dir, name);
      if (fs.existsSync(fullPath)) {
        try {
          const st = fs.statSync(fullPath);
          return { name, path: fullPath, exists: true, sizeBytes: st.size };
        } catch {
          return { name, path: fullPath, exists: false, sizeBytes: 0 };
        }
      }
      return { name, path: fullPath, exists: false, sizeBytes: 0 };
    });
  }

  private probeHypervisor(): { available: boolean; detail: string } {
    if (process.platform === "win32") {
      try {
        const out = execFileSync("sc.exe", ["query", "vmcompute"], {
          encoding: "utf8",
          timeout: 2500,
          windowsHide: true,
        });
        const running = /STATE\s*:\s*4\s+RUNNING/i.test(out);
        return {
          available: running,
          detail: running
            ? "Hyper-V 服务运行中（vmcompute 运行中）"
            : "已检测到 Hyper-V（vmcompute），但服务未运行",
        };
      } catch {
        return {
          available: false,
          detail: "未检测到 Hyper-V（vmcompute）服务",
        };
      }
    }
    if (process.platform === "darwin") {
      try {
        const out = execFileSync("sysctl", ["-n", "kern.hv_support"], {
          encoding: "utf8",
          timeout: 2000,
        }).trim();
        return {
          available: out === "1",
          detail:
            out === "1"
              ? "Apple Virtualization.framework 虚拟化已就绪"
              : "未启用系统虚拟化支持",
        };
      } catch {
        return { available: false, detail: "无法检测系统虚拟化支持（kern.hv_support）" };
      }
    }
    const hasKvm = fs.existsSync("/dev/kvm");
    return {
      available: hasKvm,
      detail: hasKvm ? "/dev/kvm 硬件虚拟化已就绪" : "未检测到 /dev/kvm 硬件虚拟化设备",
    };
  }

  private loadPersistedState(): void {
    if (!this.stateFilePath || !fs.existsSync(this.stateFilePath)) {
      return;
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.stateFilePath, "utf8"),
      ) as Partial<PersistedVmState>;
      this.state = {
        executionMode: parsed.executionMode === "local" ? "local" : "vm",
        localExecConsented: Boolean(parsed.localExecConsented),
        localExecConsentedAt: parsed.localExecConsentedAt,
      };
    } catch {
      // ignore corrupted state file
    }
  }

  private savePersistedState(): void {
    if (!this.stateFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.stateFilePath), { recursive: true });
      fs.writeFileSync(
        this.stateFilePath,
        JSON.stringify(this.state, null, 2),
        "utf8",
      );
    } catch {
      // ignore
    }
  }
}

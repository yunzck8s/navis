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

export function getDefaultVmBundleDir(): string {
  if (process.env.NAVIS_VM_BUNDLE_DIR) {
    return process.env.NAVIS_VM_BUNDLE_DIR;
  }
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "Navis", "vm-bundle");
  }
  return path.join(os.homedir(), ".navis", "vm-bundle");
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
  private readonly bundleDir: string;
  private readonly stateFilePath?: string;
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
            "Switching to Local Execution Mode requires explicit LocalExecConsent confirmation.",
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
    let serviceDetail = `Pipe not reachable at ${this.pipePath}`;
    let vmRunning = false;
    let guestConnected = false;
    let hostMemoryMb: number | undefined = Math.round(
      os.totalmem() / (1024 * 1024),
    );
    let diagHint: string | undefined;

    try {
      const diag = await this.getDiagnostics(1500).catch(() => null);
      if (diag && (diag.vmState !== undefined || diag.serviceVersion !== undefined)) {
        serviceConnected = true;
        serviceDetail = `Connected to ${this.pipePath}${diag.serviceVersion ? ` (v${diag.serviceVersion})` : ""}`;
        vmRunning = diag.vmState === "running";
        guestConnected = Boolean(diag.guestConnected);

        if (typeof diag.hyperVAvailable === "boolean") {
          const vmcomputeState = diag.vmComputeRunning ? "Running" : "Stopped";
          const vmmsState = diag.vmmsRunning ? "Running" : "Stopped";
          hypervisor = {
            available: diag.hyperVAvailable && Boolean(diag.vmComputeRunning),
            detail: `Hyper-V (vmcompute: ${vmcomputeState}, vmms: ${vmmsState})`,
          };
        }

        if (diag.bundleDir) {
          effectiveBundleDir = diag.bundleDir;
          bundleDisks = this.inspectBundleDisks(effectiveBundleDir);
        }
        if (typeof diag.bundleReady === "boolean") {
          bundleReady = diag.bundleReady;
        }
        if (diag.actionableHint) {
          diagHint = diag.actionableHint;
        }
      } else {
        const runningRes = (await this.call("isRunning", {}, 1500)) as
          | { running?: boolean }
          | boolean;
        serviceConnected = true;
        serviceDetail = `Connected to ${this.pipePath}`;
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
    } catch (err) {
      serviceConnected = false;
      serviceDetail =
        err instanceof Error ? err.message : `Cannot connect to ${this.pipePath}`;
    }

    let actionableHint: string;
    if (vmRunning && guestConnected) {
      actionableHint = "Linux Micro-VM Sandbox is running and ready for isolated Cowork sessions.";
    } else if (diagHint) {
      actionableHint = diagHint;
    } else if (!hypervisor.available) {
      actionableHint =
        platform === "win32"
          ? "Enable Windows Hyper-V (`vmcompute`) or confirm Local Execution Mode below."
          : "Virtualization support unavailable; confirm Local Execution Mode below.";
    } else if (!serviceConnected) {
      actionableHint =
        "Start `navis-cowork-svc --console` (or install Windows service) to manage the Micro-VM, or enable Local Execution Mode.";
    } else if (!bundleReady) {
      actionableHint =
        "VM image bundle is incomplete. Build or download the 4-disk bundle into vm-bundle/, or use Local Execution Mode.";
    } else {
      actionableHint = "VM service and 4-disk bundle are ready. Click Start Micro-VM to boot.";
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

  async startVM(): Promise<VmStatus> {
    await this.call("configure", { bundleDir: this.bundleDir }, 5000).catch(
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

  async mountPath(sessionId: string, mount: FolderMount): Promise<unknown> {
    return this.call("mountPath", {
      sessionId,
      shareName: mount.name,
      name: mount.name,
      hostPath: mount.hostPath,
      guestPath: mount.vmPath,
      mode: mount.mode,
    });
  }

  async spawnInVm(params: {
    sessionId: string;
    processId?: string;
    command: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
  }): Promise<{ processId: string }> {
    const res = (await this.call("spawn", params, 10000)) as {
      processId?: string;
      id?: string;
    };
    return { processId: res?.processId || res?.id || params.sessionId };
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
        pending.reject(
          new Error(`vmproto error ${msg.error.code}: ${msg.error.message}`),
        );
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
            ? "Hyper-V Host Compute Service (vmcompute) is RUNNING"
            : "Hyper-V vmcompute service exists but is not running",
        };
      } catch {
        return {
          available: false,
          detail: "Hyper-V vmcompute service not detected",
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
              ? "Apple Virtualization.framework supported"
              : "Hypervisor support disabled",
        };
      } catch {
        return { available: false, detail: "Unable to query kern.hv_support" };
      }
    }
    const hasKvm = fs.existsSync("/dev/kvm");
    return {
      available: hasKvm,
      detail: hasKvm ? "/dev/kvm available" : "/dev/kvm not found",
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

import { randomUUID } from "node:crypto";
import type { CoworkEvent } from "@navis/ipc-contract";
import type {
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
  LeasedModelEndpoint,
} from "../workerMessages.js";
import type { AgentHostBridge } from "./types.js";

export interface WorkerPortSender {
  postMessage(message: AgentWorkerOutboundMessage): void;
}

type HostRpcMethod = Extract<
  AgentWorkerOutboundMessage,
  { type: "host_rpc_request" }
>["method"];

type VmProcEventPayload = {
  kind: "stdout" | "stderr" | "exit";
  data?: string;
  exitCode?: number;
};

interface PendingRpcEntry {
  method: HostRpcMethod;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_RPC_TIMEOUT_MS = 60_000;
const LONG_RPC_TIMEOUT_MS = 330_000; // > 5 min to accommodate HITL / long vmExec

/**
 * Worker-side bridge implementing `AgentHostBridge` over Electron Utility
 * Process `process.parentPort` (`AgentWorkerOutboundMessage` /
 * `AgentWorkerInboundMessage`).
 */
export class HostToolBridge implements AgentHostBridge {
  private readonly port: WorkerPortSender;
  private readonly pendingRpcs = new Map<string, PendingRpcEntry>();
  private readonly vmProcListeners = new Map<
    string,
    Set<(ev: VmProcEventPayload) => void>
  >();

  constructor(port: WorkerPortSender) {
    this.port = port;
  }

  postReady(): void {
    this.port.postMessage({ type: "ready" });
  }

  postCompactResult(msg: {
    requestId: string;
    sessionId: string;
    ok: boolean;
    compacted: boolean;
    beforeTokens: number;
    afterTokens: number;
    summary?: string;
    message?: string;
  }): void {
    this.port.postMessage({
      type: "compact_result",
      ...msg,
    });
  }

  emitEvent(event: CoworkEvent): void {
    this.port.postMessage({ type: "event", event });
  }

  private callHostRpc<T>(
    sessionId: string,
    method: HostRpcMethod,
    params: Record<string, unknown>,
    timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
  ): Promise<T> {
    const requestId = `rpc-${randomUUID()}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        reject(
          new Error(`Host RPC "${method}" timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);

      this.pendingRpcs.set(requestId, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      this.port.postMessage({
        type: "host_rpc_request",
        requestId,
        sessionId,
        method,
        params,
      });
    });
  }

  acquireModelLease(
    sessionId: string,
    profileId: string,
    modelOverride?: string,
  ): Promise<LeasedModelEndpoint> {
    return this.callHostRpc<LeasedModelEndpoint>(
      sessionId,
      "acquire_model_lease",
      {
        profileId,
        ...(modelOverride ? { modelOverride } : {}),
      },
    );
  }

  callMcpRpc(
    sessionId: string,
    serverName: string,
    rpcMessage: Record<string, unknown>,
  ): Promise<unknown> {
    return this.callHostRpc<unknown>(
      sessionId,
      "mcp_rpc",
      {
        serverName,
        message: rpcMessage,
      },
      LONG_RPC_TIMEOUT_MS,
    );
  }

  vmExec(
    sessionId: string,
    params: {
      command: string;
      args: string[];
      cwd: string;
      env?: Record<string, string>;
      timeoutMs?: number;
      maxOutputBytes?: number;
    },
  ): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
    truncated: boolean;
    timedOut: boolean;
    durationMs: number;
  }> {
    const rpcTimeout = Math.max(
      LONG_RPC_TIMEOUT_MS,
      (params.timeoutMs ?? 30_000) + 15_000,
    );
    return this.callHostRpc(sessionId, "vm_exec", { ...params }, rpcTimeout);
  }

  vmFsRead(
    sessionId: string,
    params: { path: string; offset?: number; maxBytes?: number },
  ): Promise<{
    content: string;
    encoding: string;
    sizeBytes: number;
    truncated: boolean;
  }> {
    return this.callHostRpc(sessionId, "vm_fs_read", { ...params });
  }

  vmFsWrite(
    sessionId: string,
    params: {
      path: string;
      content: string;
      createDirs?: boolean;
      allowOverwrite?: boolean;
    },
  ): Promise<{ path: string; bytesWritten: number }> {
    return this.callHostRpc(sessionId, "vm_fs_write", { ...params });
  }

  vmSpawn(
    sessionId: string,
    params: {
      command: string;
      args: string[];
      cwd: string;
      env?: Record<string, string>;
    },
  ): Promise<{ processId: string }> {
    return this.callHostRpc(sessionId, "vm_spawn", { ...params });
  }

  vmKill(
    sessionId: string,
    processId: string,
    signal?: string,
  ): Promise<void> {
    return this.callHostRpc<void>(sessionId, "vm_kill", {
      processId,
      ...(signal ? { signal } : {}),
    });
  }

  subscribeVmProc(
    processId: string,
    listener: (ev: VmProcEventPayload) => void,
  ): () => void {
    let set = this.vmProcListeners.get(processId);
    if (!set) {
      set = new Set();
      this.vmProcListeners.set(processId, set);
    }
    set.add(listener);
    return () => {
      const current = this.vmProcListeners.get(processId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.vmProcListeners.delete(processId);
      }
    };
  }

  handleRpcResponse(
    msg: Extract<AgentWorkerInboundMessage, { type: "host_rpc_response" }>,
  ): void {
    const pending = this.pendingRpcs.get(msg.requestId);
    if (!pending) {
      return;
    }
    this.pendingRpcs.delete(msg.requestId);
    clearTimeout(pending.timer);

    if (msg.error) {
      pending.reject(new Error(msg.error));
    } else {
      pending.resolve(msg.result);
    }
  }

  handleVmProcEvent(
    msg: Extract<AgentWorkerInboundMessage, { type: "vm_proc_event" }>,
  ): void {
    const listeners = this.vmProcListeners.get(msg.processId);
    if (!listeners || listeners.size === 0) {
      return;
    }
    const payload: VmProcEventPayload = {
      kind: msg.kind,
      ...(msg.data !== undefined ? { data: msg.data } : {}),
      ...(msg.exitCode !== undefined ? { exitCode: msg.exitCode } : {}),
    };
    for (const listener of listeners) {
      listener(payload);
    }
    if (msg.kind === "exit") {
      this.vmProcListeners.delete(msg.processId);
    }
  }

  dispose(reason = "Agent worker stopped"): void {
    const err = new Error(reason);
    for (const [id, pending] of this.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      this.pendingRpcs.delete(id);
      pending.reject(err);
    }
    this.vmProcListeners.clear();
  }
}

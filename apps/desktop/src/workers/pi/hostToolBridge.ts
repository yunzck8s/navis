import { randomUUID } from "node:crypto";
import type {
  BackgroundTask,
  ContextSnapshot,
  CoworkEvent,
  DialogQuestionOption,
  ExecutionMode,
  PendingDialog,
  QueuedMessageItem,
  SessionTreeSnapshot,
} from "@navis/ipc-contract";
import type {
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
  LeasedModelEndpoint,
} from "../workerMessages.js";
import type {
  PiHostToolBridge,
  VmExecRpcResult,
  VmFsReadRpcResult,
  VmFsWriteRpcResult,
  VmProcEventPayload,
} from "./types.js";

export interface WorkerPortSender {
  postMessage(message: AgentWorkerOutboundMessage): void;
}

export interface DialogAnswer {
  selectedValues?: string[];
  customText?: string;
  cancelled?: boolean;
}

export interface RequestHostDialogOptions {
  title?: string;
  prompt: string;
  options?: DialogQuestionOption[];
  allowCustomText?: boolean;
  multiSelect?: boolean;
}

export interface ScopedMcpLeaseResult {
  url: string;
  token: string;
}

type HostRpcMethod = Extract<
  AgentWorkerOutboundMessage,
  { type: "host_rpc_request" }
>["method"];

interface PendingRpcEntry {
  method: HostRpcMethod;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingDialogWaiter {
  sessionId: string;
  dialog: PendingDialog;
  resolve: (answer: DialogAnswer) => void;
  reject: (err: Error) => void;
}

const DEFAULT_RPC_TIMEOUT_MS = 60_000;
const LONG_RPC_TIMEOUT_MS = 360_000; // > 5 min to accommodate HITL / long vmExec / MCP

/**
 * Full Worker <-> Main RPC & Event Bridge for the Pi 1.10.0 Agent Runtime Worker.
 *
 * Supports:
 * - `acquire_model_lease` / `acquire_mcp_lease` / `revoke_task_scope_leases`
 * - `cancel_mcp_approval_by_invocation` (R07)
 * - `mcp_rpc` (with AbortSignal cancellation forwarding)
 * - `vm_exec` / `vm_fs_read` (with `isDir`/`mtimeMs`, R01) / `vm_fs_write` / `vm_spawn` / `vm_kill` / `subscribeVmProc`
 * - `host_dialog` (`dialog.requested` -> `dialog_answer` for `ask_user`)
 * - `upgrade_rwd` (via internal `cowork` MCP `allow_cowork_file_delete` RPC)
 */
export class PiWorkerHostToolBridge implements PiHostToolBridge {
  private readonly port: WorkerPortSender;
  private readonly pendingRpcs = new Map<string, PendingRpcEntry>();
  private readonly vmProcListeners = new Map<
    string,
    Set<(ev: VmProcEventPayload) => void>
  >();
  private readonly pendingDialogs = new Map<string, PendingDialogWaiter>();
  private rpcSeq = 1;

  constructor(port: WorkerPortSender) {
    this.port = port;
  }

  postReady(): void {
    this.port.postMessage({ type: "ready" });
  }

  emitEvent(event: CoworkEvent): void {
    this.port.postMessage({ type: "event", event });
  }

  postBackgroundTask(task: BackgroundTask): void {
    this.port.postMessage({ type: "background_task", task });
  }

  postSteerResult(msg: {
    requestId: string;
    sessionId: string;
    delivered: boolean;
  }): void {
    this.port.postMessage({ type: "steer_result", ...msg });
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
    this.port.postMessage({ type: "compact_result", ...msg });
  }

  postDispatchNextQueuedResult(msg: {
    requestId: string;
    sessionId: string;
    ok: boolean;
    reason?: string;
    error?: string;
  }): void {
    this.port.postMessage({ type: "dispatch_next_queued_result", ...msg });
  }

  postQueueMutationResult(msg: {
    requestId: string;
    sessionId: string;
    ok: boolean;
    code?: string;
    error?: string;
    items?: QueuedMessageItem[];
  }): void {
    this.port.postMessage({ type: "queue_mutation_result", ...msg });
  }

  postContextSnapshotResult(msg: {
    requestId: string;
    sessionId: string;
    snapshot: ContextSnapshot;
  }): void {
    this.port.postMessage({ type: "context_snapshot_result", ...msg });
  }

  postSessionTreeResult(msg: {
    requestId: string;
    sessionId: string;
    tree: SessionTreeSnapshot;
  }): void {
    this.port.postMessage({ type: "session_tree_result", ...msg });
  }

  postNavigateBranchResult(msg: {
    requestId: string;
    sessionId: string;
    ok: boolean;
    activeLeafId?: string | null;
    cancelled?: boolean;
    code?: string;
    error?: string;
  }): void {
    this.port.postMessage({ type: "navigate_branch_result", ...msg });
  }

  postForkSessionResult(msg: {
    requestId: string;
    sessionId: string;
    ok: boolean;
    targetSessionId?: string;
    activeLeafId?: string | null;
    code?: string;
    error?: string;
  }): void {
    this.port.postMessage({ type: "fork_session_result", ...msg });
  }

  postConsolidateMemoryResult(msg: {
    requestId: string;
    sessionId: string;
    ok: boolean;
    summary: string;
    ops: Array<{ op: "write" | "delete"; file: string; content?: string }>;
    error?: string;
  }): void {
    this.port.postMessage({ type: "consolidate_memory_result", ...msg });
  }

  private callHostRpc<T>(
    sessionId: string,
    method: HostRpcMethod,
    params: Record<string, unknown>,
    timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(
        new DOMException(`Host RPC "${method}" aborted`, "AbortError"),
      );
    }

    const requestId = `rpc-${randomUUID()}`;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.pendingRpcs.delete(requestId);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new DOMException(`Host RPC "${method}" aborted`, "AbortError"));
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(
          new Error(`Host RPC "${method}" timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);

      this.pendingRpcs.set(requestId, {
        method,
        resolve: (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(value as T);
        },
        reject: (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        },
        timer,
      });

      signal?.addEventListener("abort", onAbort, { once: true });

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
    opts?: {
      modelOverride?: string;
      taskScope?: string;
      readOnly?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<LeasedModelEndpoint> {
    return this.callHostRpc<LeasedModelEndpoint>(
      sessionId,
      "acquire_model_lease",
      {
        profileId,
        ...(opts?.modelOverride ? { modelOverride: opts.modelOverride } : {}),
        ...(opts?.taskScope ? { taskScope: opts.taskScope } : {}),
        ...(opts?.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
      },
      DEFAULT_RPC_TIMEOUT_MS,
      opts?.signal,
    );
  }

  acquireMcpLease(
    sessionId: string,
    opts?: {
      executionMode?: ExecutionMode;
      taskScope?: string;
      readOnly?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<ScopedMcpLeaseResult> {
    return this.callHostRpc<ScopedMcpLeaseResult>(
      sessionId,
      "acquire_mcp_lease",
      {
        ...(opts?.executionMode ? { executionMode: opts.executionMode } : {}),
        ...(opts?.taskScope ? { taskScope: opts.taskScope } : {}),
        ...(opts?.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
      },
      DEFAULT_RPC_TIMEOUT_MS,
      opts?.signal,
    );
  }

  revokeTaskScopeLeases(
    sessionId: string,
    taskScope: string,
    tokens: string[],
  ): Promise<{ ok: boolean; revokedCount?: number }> {
    return this.callHostRpc<{ ok: boolean; revokedCount?: number }>(
      sessionId,
      "revoke_task_scope_leases",
      {
        taskScope,
        tokens,
      },
    );
  }

  cancelMcpApprovalByInvocation(
    sessionId: string,
    params: {
      taskScope: string;
      invocationId: string;
      token?: string;
      reason?: string;
    },
  ): Promise<{ ok?: boolean; cancelled?: boolean }> {
    return this.callHostRpc<{ ok?: boolean; cancelled?: boolean }>(
      sessionId,
      "cancel_mcp_approval_by_invocation",
      {
        taskScope: params.taskScope,
        invocationId: params.invocationId,
        ...(params.token ? { token: params.token } : {}),
        ...(params.reason ? { reason: params.reason } : {}),
      },
    );
  }

  callMcpRpc(
    sessionId: string,
    serverName: string,
    rpcMessage: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const rpcId = rpcMessage.id;
    let cancelSent = false;
    const onAbort = () => {
      if (cancelSent || rpcId === undefined) return;
      cancelSent = true;
      // Best-effort JSON-RPC `notifications/cancelled` to Main / mcpRuntimeWorker.
      void this.callHostRpc<unknown>(
        sessionId,
        "mcp_rpc",
        {
          serverName,
          message: {
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: {
              requestId: rpcId,
              reason: "Cancelled by agent runtime abort signal",
            },
          },
        },
        5_000,
      ).catch(() => undefined);
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return Promise.reject(
          new DOMException("MCP RPC aborted", "AbortError"),
        );
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    return this.callHostRpc<unknown>(
      sessionId,
      "mcp_rpc",
      {
        serverName,
        message: rpcMessage,
      },
      LONG_RPC_TIMEOUT_MS,
      signal,
    ).finally(() => {
      signal?.removeEventListener("abort", onAbort);
    });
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
  ): Promise<VmExecRpcResult> {
    const rpcTimeout = Math.max(
      LONG_RPC_TIMEOUT_MS,
      (params.timeoutMs ?? 30_000) + 15_000,
    );
    return this.callHostRpc<VmExecRpcResult>(
      sessionId,
      "vm_exec",
      { ...params },
      rpcTimeout,
    );
  }

  vmFsRead(
    sessionId: string,
    params: { path: string; offset?: number; maxBytes?: number },
  ): Promise<VmFsReadRpcResult> {
    return this.callHostRpc<VmFsReadRpcResult>(sessionId, "vm_fs_read", {
      ...params,
    });
  }

  vmFsWrite(
    sessionId: string,
    params: {
      path: string;
      content: string;
      encoding?: "utf8" | "base64";
      createDirs?: boolean;
      allowOverwrite?: boolean;
    },
  ): Promise<VmFsWriteRpcResult> {
    return this.callHostRpc<VmFsWriteRpcResult>(sessionId, "vm_fs_write", {
      ...params,
    });
  }

  vmSpawn(
    sessionId: string,
    params: {
      processId?: string;
      command: string;
      args: string[];
      cwd: string;
      env?: Record<string, string>;
    },
  ): Promise<{ processId: string }> {
    return this.callHostRpc<{ processId: string }>(sessionId, "vm_spawn", {
      ...params,
    });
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

  callMemoryRpc(
    sessionId: string,
    action: "snapshot" | "read" | "write" | "delete",
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const timeoutMs = action === "snapshot" ? 5_000 : 10_000;
    return this.callHostRpc<unknown>(
      sessionId,
      "memory_rpc",
      {
        action,
        ...params,
      },
      timeoutMs,
      signal,
    );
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

  /**
   * Host dialog channel (`host_dialog` -> `dialog.requested` / `dialog_answer`) for `ask_user`.
   */
  requestHostDialog(
    sessionId: string,
    opts: RequestHostDialogOptions,
    signal?: AbortSignal,
  ): Promise<DialogAnswer> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException("Dialog aborted", "AbortError"));
    }

    const dialogId = `dlg-${randomUUID()}`;
    const createdAt = new Date().toISOString();
    const dialog: PendingDialog = {
      id: dialogId,
      sessionId,
      requestId: dialogId,
      title: opts.title?.trim() || "需要您的确认",
      prompt: opts.prompt,
      options: opts.options ?? [],
      allowCustomText: opts.allowCustomText ?? true,
      multiSelect: opts.multiSelect ?? false,
      createdAt,
    };

    return new Promise<DialogAnswer>((resolve, reject) => {
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
        this.pendingDialogs.delete(dialogId);
      };
      const onAbort = () => {
        cleanup();
        reject(new DOMException("Dialog aborted", "AbortError"));
      };

      this.pendingDialogs.set(dialogId, {
        sessionId,
        dialog,
        resolve: (ans) => {
          cleanup();
          resolve(ans);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });

      signal?.addEventListener("abort", onAbort, { once: true });

      this.emitEvent({
        type: "dialog.requested",
        sessionId,
        timestamp: createdAt,
        dialog,
      });
    });
  }

  resolveDialog(dialogId: string, answer: DialogAnswer): boolean {
    const waiter = this.pendingDialogs.get(dialogId);
    if (!waiter) {
      return false;
    }
    waiter.resolve(answer);
    return true;
  }

  cancelSessionDialogs(sessionId: string, reason = "Session interrupted"): void {
    const abortErr = new DOMException(reason, "AbortError");
    for (const [id, waiter] of this.pendingDialogs.entries()) {
      if (waiter.sessionId === sessionId) {
        this.pendingDialogs.delete(id);
        waiter.reject(abortErr);
      }
    }
  }

  /**
   * Requests a mount `rw -> rwd` upgrade via the trusted Main `cowork` host MCP tool
   * (`allow_cowork_file_delete`, Channel C `kind: "upgrade_rwd"`).
   */
  async requestUpgradeRwd(
    sessionId: string,
    params: { targetPath: string; reason?: string; signal?: AbortSignal },
  ): Promise<{ granted: boolean; rawResult: unknown }> {
    const resp = (await this.callMcpRpc(
      sessionId,
      "cowork",
      {
        jsonrpc: "2.0",
        id: ++this.rpcSeq,
        method: "tools/call",
        params: {
          name: "allow_cowork_file_delete",
          arguments: {
            path: params.targetPath,
            reason:
              params.reason ??
              `VM fsguard EACCES (-32021) requires RWD upgrade for ${params.targetPath}`,
          },
        },
      },
      params.signal,
    )) as Record<string, unknown> | undefined;

    const resultObj =
      resp && typeof resp === "object" && "result" in resp
        ? resp.result
        : resp;
    const isError = Boolean(
      resultObj &&
        typeof resultObj === "object" &&
        (resultObj as { isError?: unknown }).isError === true,
    );
    const text = JSON.stringify(resultObj ?? "");
    const granted =
      !isError &&
      !/denied|rejected|拒绝|未批准/i.test(text);
    return { granted, rawResult: resultObj };
  }

  handleRpcResponse(
    msg: Extract<AgentWorkerInboundMessage, { type: "host_rpc_response" }>,
  ): void {
    const pending = this.pendingRpcs.get(msg.requestId);
    if (!pending) {
      return;
    }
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

  dispose(reason = "Pi agent worker stopped"): void {
    const err = new Error(reason);
    for (const [id, pending] of this.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      this.pendingRpcs.delete(id);
      pending.reject(err);
    }
    this.vmProcListeners.clear();
    const abortErr = new DOMException(reason, "AbortError");
    for (const [id, waiter] of this.pendingDialogs.entries()) {
      this.pendingDialogs.delete(id);
      waiter.reject(abortErr);
    }
  }
}

export { PiWorkerHostToolBridge as HostToolBridge };

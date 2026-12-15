import type {
  K8sCompactItem,
  K8sStreamLease,
  K8sWsClientFrame,
  K8sWsLogEntry,
  K8sWsServerFrame,
} from "@navis/ipc-contract";
import { getNavisApi } from "./navisClient";

export type K8sWsConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting";

export interface K8sWatchStatusPayload {
  state: "live" | "reconnecting" | "degraded" | "stale";
  attempt?: number;
  reason?: string;
  lastEventAt?: string;
}

export interface K8sWatchHandlers {
  onSnapshot: (items: K8sCompactItem[], resourceVersion: string) => void;
  onDelta: (delta: {
    seq: number;
    added: K8sCompactItem[];
    modified: K8sCompactItem[];
    deletedUids: string[];
  }) => void;
  onStatus?: (status: K8sWatchStatusPayload) => void;
  onRelistRequired?: (reason: string) => void;
  onError?: (code: string, message: string) => void;
  onBackpressure?: (droppedCount: number) => void;
}

export interface K8sWatchSubscribeOptions {
  clusterId: string;
  gvr: string;
  namespaces?: string[];
}

export interface K8sLogsSubscribeOptions {
  clusterId: string;
  namespace: string;
  pod: string;
  containers: string[];
  follow: boolean;
  previous?: boolean;
  tailLines?: number;
  sinceSeconds?: number;
}

export interface K8sLogsHandlers {
  onChunk: (entries: K8sWsLogEntry[]) => void;
  onBackpressure?: (droppedCount: number) => void;
  onError?: (code: string, message: string) => void;
}

export interface K8sPtyOpenOptions {
  kind: "pod_exec" | "node_shell";
  clusterId: string;
  namespace?: string;
  pod?: string;
  container?: string;
  nodeName?: string;
  nodeShellImage?: string;
  shell?: string;
  cols: number;
  rows: number;
}

export interface K8sPtyHandlers {
  onOut: (dataBase64: string) => void;
  onExit: (exitCode: number, reason?: string) => void;
  onError?: (code: string, message: string) => void;
}

export interface K8sPtyHandle {
  reqId: string;
  sendInput: (dataBase64: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
}

export interface K8sSubscriptionHandle {
  reqId: string;
  unsubscribe: () => void;
}

interface WatchSubRecord {
  reqId: string;
  options: K8sWatchSubscribeOptions;
  handlers: K8sWatchHandlers;
}

interface LogsSubRecord {
  reqId: string;
  options: K8sLogsSubscribeOptions;
  handlers: K8sLogsHandlers;
}

interface PtyRecord {
  reqId: string;
  options: K8sPtyOpenOptions;
  handlers: K8sPtyHandlers;
}

export function makeWatchSubKey(
  clusterId: string,
  gvr: string,
  namespaces?: string[],
): string {
  const nsKey =
    namespaces && namespaces.length > 0
      ? [...namespaces].sort().join(",")
      : "*";
  return `${clusterId}::${gvr}::${nsKey}`;
}

export class K8sWsClient {
  private ws: WebSocket | null = null;
  private connectionState: K8sWsConnectionState = "disconnected";
  private stateListeners = new Set<(state: K8sWsConnectionState) => void>();
  private watchStatusListeners = new Set<
    (subKey: string, status: K8sWatchStatusPayload) => void
  >();
  private connectPromise: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private leaseRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private intentionallyClosed = false;
  private currentLease: K8sStreamLease | null = null;

  private reqCounter = 0;
  private pendingFrames: K8sWsClientFrame[] = [];
  private pendingAuthRefreshes = new Map<
    string,
    {
      lease: K8sStreamLease;
      resolve: (ok: boolean) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private watchSubs = new Map<string, WatchSubRecord>();
  private logsSubs = new Map<string, LogsSubRecord>();
  private ptySessions = new Map<string, PtyRecord>();

  getState(): K8sWsConnectionState {
    return this.connectionState;
  }

  subscribeConnectionState(
    listener: (state: K8sWsConnectionState) => void,
  ): () => void {
    this.stateListeners.add(listener);
    listener(this.connectionState);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribeWatchStatus(
    listener: (subKey: string, status: K8sWatchStatusPayload) => void,
  ): () => void {
    this.watchStatusListeners.add(listener);
    return () => {
      this.watchStatusListeners.delete(listener);
    };
  }

  private setState(next: K8sWsConnectionState): void {
    if (this.connectionState === next) return;
    this.connectionState = next;
    for (const listener of this.stateListeners) {
      try {
        listener(next);
      } catch {
        // ignore listener errors
      }
    }
  }

  private nextReqId(prefix: string): string {
    this.reqCounter += 1;
    return `${prefix}-${Date.now().toString(36)}-${this.reqCounter}`;
  }

  private hasActiveSubscriptions(): boolean {
    return (
      this.watchSubs.size > 0 ||
      this.logsSubs.size > 0 ||
      this.ptySessions.size > 0
    );
  }

  private needsScopeUpgrade(clusterId?: string): boolean {
    const scopedId = this.currentLease?.clusterId;
    return Boolean(scopedId && scopedId !== clusterId);
  }

  private detachAndCloseSocket(
    socket: WebSocket | null,
    code: number,
    reason: string,
  ): void {
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    if (socket.readyState <= WebSocket.OPEN) {
      try {
        socket.close(code, reason);
      } catch {
        // ignore close errors
      }
    }
  }

  private notifyAndClearPtySessions(reason: string): void {
    if (this.ptySessions.size === 0) return;
    const sessions = Array.from(this.ptySessions.values());
    this.ptySessions.clear();
    this.pendingFrames = this.pendingFrames.filter(
      (f) =>
        f.op !== "pty.open" &&
        f.op !== "pty.in" &&
        f.op !== "pty.resize" &&
        f.op !== "pty.close",
    );
    for (const session of sessions) {
      try {
        session.handlers.onExit(1, reason);
      } catch {
        // ignore handler errors
      }
    }
  }

  async ensureConnected(clusterId?: string): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (!this.needsScopeUpgrade(clusterId)) {
        return;
      }
      const oldWs = this.ws;
      this.ws = null;
      this.clearLeaseRefreshTimer();
      this.notifyAndClearPtySessions("连接已重建，请重新连接终端");
      this.detachAndCloseSocket(oldWs, 1000, "rescope_unscoped");
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    this.intentionallyClosed = false;
    this.connectPromise = this.openSocket().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async openSocket(): Promise<void> {
    this.clearTimers();
    this.setState(this.reconnectAttempt > 0 ? "reconnecting" : "connecting");

    const api = getNavisApi();
    if (!api.k8s?.issueStreamLease) {
      this.setState("disconnected");
      return;
    }

    let lease: K8sStreamLease;
    try {
      lease = await api.k8s.issueStreamLease(undefined);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.currentLease = lease;
    const sep = lease.wsUrl.includes("?") ? "&" : "?";
    const url = `${lease.wsUrl}${sep}token=${encodeURIComponent(lease.streamToken)}`;

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        this.scheduleReconnect();
        finish();
        return;
      }

      this.ws = socket;

      socket.onopen = () => {
        this.reconnectAttempt = 0;
        this.setState("connected");
        this.scheduleLeaseRefresh(lease);
        this.resubscribeAll();
        this.flushPendingFrames();
        finish();
      };

      socket.onmessage = (event) => {
        this.handleMessage(event.data);
      };

      socket.onerror = () => {
        // onclose handles reconnect
      };

      socket.onclose = () => {
        if (this.ws !== socket) {
          finish();
          return;
        }
        this.ws = null;
        this.clearPendingAuthRefreshes(false);
        this.clearLeaseRefreshTimer();
        finish();
        if (!this.intentionallyClosed && this.hasActiveSubscriptions()) {
          this.scheduleReconnect();
        } else {
          this.setState("disconnected");
        }
      };
    });
  }

  private scheduleLeaseRefresh(lease: K8sStreamLease): void {
    this.clearLeaseRefreshTimer();
    const expiresMs = Date.parse(lease.expiresAt);
    if (!Number.isFinite(expiresMs)) return;
    // Refresh 60s before expiry (minimum 5s)
    const delayMs = Math.max(5_000, expiresMs - Date.now() - 60_000);
    this.leaseRefreshTimer = setTimeout(() => {
      void this.refreshLeaseConnection();
    }, delayMs);
  }

  private async refreshLeaseConnection(): Promise<void> {
    if (this.intentionallyClosed || !this.hasActiveSubscriptions()) {
      return;
    }

    const api = getNavisApi();
    const activeWs = this.ws;
    if (
      activeWs &&
      activeWs.readyState === WebSocket.OPEN &&
      api.k8s?.issueStreamLease
    ) {
      try {
        const leaseReq = this.currentLease?.clusterId
          ? { clusterId: this.currentLease.clusterId }
          : undefined;
        const nextLease = await api.k8s.issueStreamLease(leaseReq);
        if (this.intentionallyClosed || !this.hasActiveSubscriptions()) {
          return;
        }
        if (this.ws === activeWs && activeWs.readyState === WebSocket.OPEN) {
          const reqId = this.nextReqId("auth");
          const ok = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => {
              this.pendingAuthRefreshes.delete(reqId);
              resolve(false);
            }, 10_000);
            this.pendingAuthRefreshes.set(reqId, {
              lease: nextLease,
              resolve,
              timer,
            });
            try {
              activeWs.send(
                JSON.stringify({
                  op: "auth.refresh",
                  reqId,
                  streamToken: nextLease.streamToken,
                } satisfies K8sWsClientFrame),
              );
            } catch {
              clearTimeout(timer);
              this.pendingAuthRefreshes.delete(reqId);
              resolve(false);
            }
          });
          if (ok) {
            return;
          }
        }
      } catch {
        // fall back to re-opening socket below
      }
    }

    if (this.intentionallyClosed || !this.hasActiveSubscriptions()) {
      return;
    }

    if (this.connectPromise) {
      await this.connectPromise;
      return;
    }

    const oldWs = this.ws;
    this.ws = null;
    this.clearPendingAuthRefreshes(false);
    this.clearLeaseRefreshTimer();
    if (oldWs) {
      this.notifyAndClearPtySessions("连接已重建，请重新连接终端");
      this.detachAndCloseSocket(oldWs, 1000, "lease_refreshed");
    }
    this.reconnectAttempt = 0;
    this.connectPromise = this.openSocket().finally(() => {
      this.connectPromise = null;
    });
    await this.connectPromise;
  }

  private clearPendingAuthRefreshes(result: boolean): void {
    for (const [reqId, pending] of this.pendingAuthRefreshes) {
      clearTimeout(pending.timer);
      this.pendingAuthRefreshes.delete(reqId);
      pending.resolve(result);
    }
  }

  private scheduleReconnect(): void {
    if (this.intentionallyClosed || !this.hasActiveSubscriptions()) {
      this.setState("disconnected");
      return;
    }
    if (this.reconnectTimer !== null) return;
    this.reconnectAttempt += 1;
    const baseMs = Math.min(30_000, 1_000 * 2 ** (this.reconnectAttempt - 1));
    const jitterMs = Math.floor(Math.random() * Math.min(1_000, baseMs * 0.25));
    this.setState("reconnecting");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.ensureConnected();
    }, baseMs + jitterMs);
  }

  private clearLeaseRefreshTimer(): void {
    if (this.leaseRefreshTimer !== null) {
      clearTimeout(this.leaseRefreshTimer);
      this.leaseRefreshTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearLeaseRefreshTimer();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private sendFrame(frame: K8sWsClientFrame): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(frame));
        return;
      } catch {
        // fall through to queue
      }
    }
    if (this.pendingFrames.length < 512) {
      this.pendingFrames.push(frame);
    }
  }

  private flushPendingFrames(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const queued = this.pendingFrames.splice(0, this.pendingFrames.length);
    for (const frame of queued) {
      try {
        this.ws.send(JSON.stringify(frame));
      } catch {
        break;
      }
    }
  }

  private resubscribeAll(): void {
    // Drop stale queued sub/unsub frames before re-establishing clean state,
    // while preserving queued PTY lifecycle/input frames (including cold-start pty.open).
    this.pendingFrames = this.pendingFrames.filter(
      (f) =>
        (f.op === "pty.open" && this.ptySessions.has(f.reqId)) ||
        f.op === "pty.in" ||
        f.op === "pty.resize",
    );

    for (const sub of this.watchSubs.values()) {
      this.sendFrame({
        op: "sub.watch",
        reqId: sub.reqId,
        clusterId: sub.options.clusterId,
        gvr: sub.options.gvr,
        ...(sub.options.namespaces && sub.options.namespaces.length > 0
          ? { namespaces: sub.options.namespaces }
          : {}),
      });
    }

    for (const sub of this.logsSubs.values()) {
      this.sendFrame({
        op: "sub.logs",
        reqId: sub.reqId,
        clusterId: sub.options.clusterId,
        namespace: sub.options.namespace,
        pod: sub.options.pod,
        containers: sub.options.containers,
        follow: sub.options.follow,
        previous: sub.options.previous,
        tailLines: sub.options.tailLines,
        sinceSeconds: sub.options.sinceSeconds,
      });
    }
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== "string") return;
    let frame: K8sWsServerFrame;
    try {
      frame = JSON.parse(raw) as K8sWsServerFrame;
    } catch {
      return;
    }

    switch (frame.op) {
      case "watch.snapshot": {
        const sub = this.watchSubs.get(frame.reqId);
        sub?.handlers.onSnapshot(
          frame.items ?? [],
          frame.resourceVersion ?? "",
        );
        break;
      }
      case "watch.delta": {
        const sub = this.watchSubs.get(frame.reqId);
        sub?.handlers.onDelta({
          seq: frame.seq,
          added: frame.added ?? [],
          modified: frame.modified ?? [],
          deletedUids: frame.deletedUids ?? [],
        });
        break;
      }
      case "watch.relist_required": {
        const sub = this.watchSubs.get(frame.reqId);
        if (sub) {
          sub.handlers.onRelistRequired?.(frame.reason);
          this.sendFrame({
            op: "sub.watch",
            reqId: sub.reqId,
            clusterId: sub.options.clusterId,
            gvr: sub.options.gvr,
            ...(sub.options.namespaces && sub.options.namespaces.length > 0
              ? { namespaces: sub.options.namespaces }
              : {}),
          });
        }
        break;
      }
      case "watch.status": {
        const sub = this.watchSubs.get(frame.reqId);
        if (sub) {
          const statusPayload: K8sWatchStatusPayload = {
            state: frame.watchState,
            ...(frame.attempt !== undefined ? { attempt: frame.attempt } : {}),
            ...(frame.reason !== undefined ? { reason: frame.reason } : {}),
            ...(frame.lastEventAt !== undefined
              ? { lastEventAt: frame.lastEventAt }
              : {}),
          };
          sub.handlers.onStatus?.(statusPayload);
          const subKey = makeWatchSubKey(
            sub.options.clusterId,
            sub.options.gvr,
            sub.options.namespaces,
          );
          for (const listener of this.watchStatusListeners) {
            try {
              listener(subKey, statusPayload);
            } catch {
              // ignore listener errors
            }
          }
        }
        break;
      }
      case "auth.refreshed": {
        const pending = this.pendingAuthRefreshes.get(frame.reqId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingAuthRefreshes.delete(frame.reqId);
          const updatedLease: K8sStreamLease = {
            ...pending.lease,
            expiresAt: frame.expiresAt || pending.lease.expiresAt,
          };
          this.currentLease = updatedLease;
          this.scheduleLeaseRefresh(updatedLease);
          pending.resolve(true);
        }
        break;
      }
      case "watch.error": {
        const pendingAuth = this.pendingAuthRefreshes.get(frame.reqId);
        if (pendingAuth) {
          clearTimeout(pendingAuth.timer);
          this.pendingAuthRefreshes.delete(frame.reqId);
          pendingAuth.resolve(false);
          break;
        }
        const watchSub = this.watchSubs.get(frame.reqId);
        watchSub?.handlers.onError?.(frame.code, frame.message);
        const logSub = this.logsSubs.get(frame.reqId);
        logSub?.handlers.onError?.(frame.code, frame.message);
        const pty = this.ptySessions.get(frame.reqId);
        pty?.handlers.onError?.(frame.code, frame.message);
        break;
      }
      case "log.chunk": {
        const logSub = this.logsSubs.get(frame.reqId);
        logSub?.handlers.onChunk(frame.entries ?? []);
        break;
      }
      case "pty.out": {
        const pty = this.ptySessions.get(frame.reqId);
        pty?.handlers.onOut(frame.dataBase64);
        break;
      }
      case "pty.exit": {
        const pty = this.ptySessions.get(frame.reqId);
        if (pty) {
          this.ptySessions.delete(frame.reqId);
          pty.handlers.onExit(frame.exitCode, frame.reason);
        }
        break;
      }
      case "backpressure": {
        const watchSub = this.watchSubs.get(frame.reqId);
        watchSub?.handlers.onBackpressure?.(frame.droppedCount);
        const logSub = this.logsSubs.get(frame.reqId);
        logSub?.handlers.onBackpressure?.(frame.droppedCount);
        break;
      }
    }
  }

  subscribeWatch(
    options: K8sWatchSubscribeOptions,
    handlers: K8sWatchHandlers,
  ): K8sSubscriptionHandle {
    const reqId = this.nextReqId("watch");
    this.watchSubs.set(reqId, { reqId, options, handlers });

    const frame: K8sWsClientFrame = {
      op: "sub.watch",
      reqId,
      clusterId: options.clusterId,
      gvr: options.gvr,
      ...(options.namespaces && options.namespaces.length > 0
        ? { namespaces: options.namespaces }
        : {}),
    };

    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      !this.needsScopeUpgrade(options.clusterId)
    ) {
      this.sendFrame(frame);
    } else {
      void this.ensureConnected(options.clusterId);
    }

    return {
      reqId,
      unsubscribe: () => {
        if (!this.watchSubs.has(reqId)) return;
        this.watchSubs.delete(reqId);
        this.sendFrame({ op: "unsub.watch", reqId });
      },
    };
  }

  subscribeLogs(
    options: K8sLogsSubscribeOptions,
    handlers: K8sLogsHandlers,
  ): K8sSubscriptionHandle {
    const reqId = this.nextReqId("logs");
    this.logsSubs.set(reqId, { reqId, options, handlers });

    const frame: K8sWsClientFrame = {
      op: "sub.logs",
      reqId,
      clusterId: options.clusterId,
      namespace: options.namespace,
      pod: options.pod,
      containers: options.containers,
      follow: options.follow,
      previous: options.previous,
      tailLines: options.tailLines,
      sinceSeconds: options.sinceSeconds,
    };

    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      !this.needsScopeUpgrade(options.clusterId)
    ) {
      this.sendFrame(frame);
    } else {
      void this.ensureConnected(options.clusterId);
    }

    return {
      reqId,
      unsubscribe: () => {
        if (!this.logsSubs.has(reqId)) return;
        this.logsSubs.delete(reqId);
        this.sendFrame({ op: "unsub.logs", reqId });
      },
    };
  }

  openPty(options: K8sPtyOpenOptions, handlers: K8sPtyHandlers): K8sPtyHandle {
    const reqId = this.nextReqId("pty");
    this.ptySessions.set(reqId, { reqId, options, handlers });

    const frame: K8sWsClientFrame = {
      op: "pty.open",
      reqId,
      kind: options.kind,
      clusterId: options.clusterId,
      namespace: options.namespace,
      pod: options.pod,
      container: options.container,
      nodeName: options.nodeName,
      ...(options.nodeShellImage?.trim()
        ? { nodeShellImage: options.nodeShellImage.trim() }
        : {}),
      shell: options.shell,
      cols: options.cols,
      rows: options.rows,
    };

    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      !this.needsScopeUpgrade(options.clusterId)
    ) {
      this.sendFrame(frame);
    } else {
      this.sendFrame(frame);
      void this.ensureConnected(options.clusterId);
    }

    return {
      reqId,
      sendInput: (dataBase64: string) => {
        this.sendFrame({ op: "pty.in", reqId, dataBase64 });
      },
      resize: (cols: number, rows: number) => {
        this.sendFrame({
          op: "pty.resize",
          reqId,
          cols: Math.max(1, Math.floor(cols)),
          rows: Math.max(1, Math.floor(rows)),
        });
      },
      close: () => {
        if (!this.ptySessions.has(reqId)) return;
        this.ptySessions.delete(reqId);
        this.sendFrame({ op: "pty.close", reqId });
      },
    };
  }

  disconnect(): void {
    this.intentionallyClosed = true;
    this.clearTimers();
    this.clearPendingAuthRefreshes(false);
    this.pendingFrames = [];
    this.watchSubs.clear();
    this.logsSubs.clear();
    this.ptySessions.clear();
    if (this.ws) {
      this.detachAndCloseSocket(this.ws, 1000, "client_disconnect");
      this.ws = null;
    }
    this.setState("disconnected");
  }
}

export const k8sWsClient = new K8sWsClient();

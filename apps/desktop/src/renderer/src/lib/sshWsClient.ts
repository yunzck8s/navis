import type {
  SshErrorCode,
  SshMonitorSnapshot,
  SshShellIntegrationMode,
  SshStreamLease,
  SshTransferStatus,
  SshWsClientFrame,
  SshWsServerFrame,
} from "@navis/ipc-contract";
import { getNavisApi } from "./navisClient";

const LEASE_REFRESH_LEAD_MS = 60_000;

export type SshWsConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting";

export interface SshBackpressureEvent {
  reqId: string;
  droppedCount: number;
  totalDropped: number;
}

export interface SshPtyOpenOptions {
  hostId: string;
  cols: number;
  rows: number;
  termType?: string;
  initialCwd?: string;
  shellIntegration?: SshShellIntegrationMode;
  enableZmodem?: boolean;
}

export interface SshPtyOpenedEvent {
  sessionId: string;
  hostId: string;
  agentForwarded: boolean;
  shellIntegrationActive: boolean;
}

export interface SshPtyOscEvent {
  kind: "cwd" | "cmd_start" | "cmd_exec" | "cmd_end";
  cwd?: string;
  command?: string;
  exitCode?: number;
  durationMs?: number;
}

export interface SshPtyHandlers {
  onOpened?: (info: SshPtyOpenedEvent) => void;
  onOut: (dataBase64: string) => void;
  onOsc?: (event: SshPtyOscEvent) => void;
  onExit: (exitCode: number, reason?: string) => void;
  onError?: (code: SshErrorCode, message: string) => void;
  onBackpressure?: (droppedCount: number) => void;
}

export interface SshPtyHandle {
  reqId: string;
  sendInput: (dataBase64: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
}

export interface SshMonitorSubscribeOptions {
  hostId: string;
  sections: string[];
  intervalMs?: number;
}

export interface SshMonitorStatusEvent {
  hostId: string;
  state: "active" | "paused_bastion" | "paused_backoff" | "unavailable";
  throttleMultiplier?: number;
  reason?: string;
}

export interface SshMonitorHandlers {
  onData: (snapshot: SshMonitorSnapshot) => void;
  onStatus?: (status: SshMonitorStatusEvent) => void;
  onError?: (code: SshErrorCode, message: string) => void;
  onBackpressure?: (droppedCount: number) => void;
}

export interface SshTransferProgressEvent {
  jobId: string;
  status: SshTransferStatus;
  bytesDone: number;
  bytesTotal: number;
  speedBps: number;
  currentFile?: string;
}

export interface SshTransferConflictEvent {
  conflictId: string;
  jobId: string;
  path: string;
  existingSize: number;
  incomingSize: number;
}

export interface SshTransferHandlers {
  onProgress: (event: SshTransferProgressEvent) => void;
  onConflict?: (event: SshTransferConflictEvent) => void;
  onError?: (code: SshErrorCode, message: string) => void;
  onBackpressure?: (droppedCount: number) => void;
}

export interface SshSubscriptionHandle {
  reqId: string;
  unsubscribe: () => void;
}

export interface SshHostKeyPromptEvent {
  promptId: string;
  hostId: string;
  hostPort: string;
  keyType: string;
  sha256: string;
  md5: string;
  reason: "first_seen" | "changed";
  previousSha256?: string;
}

export interface SshAuth2faPromptEvent {
  promptId: string;
  hostId: string;
  name: string;
  instruction: string;
  prompts: Array<{ prompt: string; echo: boolean }>;
}

export interface SshZmodemOfferEvent {
  offerId: string;
  reqId: string;
  fileName: string;
  sizeBytes: number;
}

interface PtyRecord {
  reqId: string;
  options: SshPtyOpenOptions;
  handlers: SshPtyHandlers;
}

interface MonitorSubRecord {
  reqId: string;
  options: SshMonitorSubscribeOptions;
  handlers: SshMonitorHandlers;
}

interface TransferSubRecord {
  reqId: string;
  hostId?: string;
  handlers: SshTransferHandlers;
}

export class SshWsClient {
  private ws: WebSocket | null = null;
  private connectionState: SshWsConnectionState = "disconnected";
  private backpressureCount = 0;

  private stateListeners = new Set<(state: SshWsConnectionState) => void>();
  private backpressureListeners = new Set<
    (event: SshBackpressureEvent) => void
  >();
  private hostKeyListeners = new Set<
    (prompt: SshHostKeyPromptEvent) => void
  >();
  private auth2faListeners = new Set<
    (prompt: SshAuth2faPromptEvent) => void
  >();
  private zmodemListeners = new Set<(offer: SshZmodemOfferEvent) => void>();

  private connectPromise: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private leaseRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private intentionallyClosed = false;
  private currentLease: SshStreamLease | null = null;

  private reqCounter = 0;
  private pendingFrames: SshWsClientFrame[] = [];
  private pendingAuthRefreshes = new Map<
    string,
    {
      lease: SshStreamLease;
      resolve: (ok: boolean) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private ptySessions = new Map<string, PtyRecord>();
  private monitorSubs = new Map<string, MonitorSubRecord>();
  private transferSubs = new Map<string, TransferSubRecord>();

  getState(): SshWsConnectionState {
    return this.connectionState;
  }

  getBackpressureCount(): number {
    return this.backpressureCount;
  }

  subscribeConnectionState(
    listener: (state: SshWsConnectionState) => void,
  ): () => void {
    this.stateListeners.add(listener);
    listener(this.connectionState);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribeBackpressure(
    listener: (event: SshBackpressureEvent) => void,
  ): () => void {
    this.backpressureListeners.add(listener);
    return () => {
      this.backpressureListeners.delete(listener);
    };
  }

  onHostKeyPrompt(
    listener: (prompt: SshHostKeyPromptEvent) => void,
  ): () => void {
    this.hostKeyListeners.add(listener);
    return () => {
      this.hostKeyListeners.delete(listener);
    };
  }

  onAuth2faPrompt(
    listener: (prompt: SshAuth2faPromptEvent) => void,
  ): () => void {
    this.auth2faListeners.add(listener);
    return () => {
      this.auth2faListeners.delete(listener);
    };
  }

  onZmodemOffer(listener: (offer: SshZmodemOfferEvent) => void): () => void {
    this.zmodemListeners.add(listener);
    return () => {
      this.zmodemListeners.delete(listener);
    };
  }

  private setState(next: SshWsConnectionState): void {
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
      this.ptySessions.size > 0 ||
      this.monitorSubs.size > 0 ||
      this.transferSubs.size > 0
    );
  }

  private needsScopeUpgrade(hostId?: string): boolean {
    const scopedId = this.currentLease?.hostId;
    return Boolean(scopedId && scopedId !== hostId);
  }

  // Retire a closing socket before registering new PTYs. Otherwise a late
  // onclose can clear their queued pty.open frames while we await a new lease.
  private retireStaleSocket(): void {
    const socket = this.ws;
    if (!socket || this.connectionState !== "connected") return;
    // The renewal timer skips sockets that were idle when it fired.
    const idleNearExpiry =
      !this.hasActiveSubscriptions() &&
      this.currentLease &&
      Date.parse(this.currentLease.expiresAt) <=
        Date.now() + LEASE_REFRESH_LEAD_MS;
    if (socket.readyState === WebSocket.OPEN && !idleNearExpiry) return;

    this.ws = null;
    this.clearLeaseRefreshTimer();
    this.clearPendingAuthRefreshes(false);
    this.detachAndCloseSocket(socket, 1000, "retire_stale_socket");
    this.notifyAndClearPtySessions("SSH 数据通道已断开");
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

  async ensureConnected(hostId?: string): Promise<void> {
    this.retireStaleSocket();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (!this.needsScopeUpgrade(hostId)) {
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
    if (!api.ssh?.issueStreamLease) {
      this.setState("disconnected");
      return;
    }

    let lease: SshStreamLease;
    try {
      lease = await api.ssh.issueStreamLease(undefined);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.currentLease = lease;
    const sep = lease.wsUrl.includes("?") ? "&" : "?";
    const url = `${lease.wsUrl}${sep}token=${encodeURIComponent(lease.streamToken)}`;

    await new Promise<void>((resolve) => {
      let settled = false;
      let wasOpened = false;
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
        if (this.ws !== socket) {
          finish();
          return;
        }
        wasOpened = true;
        this.reconnectAttempt = 0;
        this.setState("connected");
        this.scheduleLeaseRefresh(lease);
        this.resubscribeAll();
        this.flushPendingFrames();
        finish();
      };

      socket.onmessage = (event) => {
        if (this.ws !== socket) return;
        this.handleMessage(event.data);
      };

      socket.onerror = () => {
        // onclose handles teardown and reconnect
      };

      socket.onclose = () => {
        if (this.ws !== socket) {
          finish();
          return;
        }
        this.ws = null;
        this.clearPendingAuthRefreshes(false);
        this.clearLeaseRefreshTimer();
        if (wasOpened) {
          this.notifyAndClearPtySessions("SSH 数据通道已断开");
        }
        finish();
        if (!this.intentionallyClosed && this.hasActiveSubscriptions()) {
          this.scheduleReconnect();
        } else {
          this.setState("disconnected");
        }
      };
    });
  }

  private scheduleLeaseRefresh(lease: SshStreamLease): void {
    this.clearLeaseRefreshTimer();
    const expiresMs = Date.parse(lease.expiresAt);
    if (!Number.isFinite(expiresMs)) return;
    // Proactively renew 60s prior to expiry (minimum 5s).
    const delayMs = Math.max(
      5_000,
      expiresMs - Date.now() - LEASE_REFRESH_LEAD_MS,
    );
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
      api.ssh?.issueStreamLease
    ) {
      try {
        const leaseReq = this.currentLease?.hostId
          ? { hostId: this.currentLease.hostId }
          : undefined;
        const nextLease = await api.ssh.issueStreamLease(leaseReq);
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
                } satisfies SshWsClientFrame),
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
        // Fall back to reopening socket cleanly below.
      }
    }

    if (
      this.ws !== activeWs ||
      this.intentionallyClosed ||
      !this.hasActiveSubscriptions()
    ) {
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

  private sendFrame(frame: SshWsClientFrame): void {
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
    // Preserve cold-start PTY lifecycle/input and interactive replies while
    // dropping stale monitor/transfer sub frames before re-sending cleanly.
    this.pendingFrames = this.pendingFrames.filter(
      (f) =>
        (f.op === "pty.open" && this.ptySessions.has(f.reqId)) ||
        f.op === "pty.in" ||
        f.op === "pty.resize" ||
        f.op === "hostkey.decide" ||
        f.op === "auth2fa.reply" ||
        f.op === "sftp.conflict.decide" ||
        f.op === "zmodem.decide",
    );

    for (const sub of this.monitorSubs.values()) {
      this.sendFrame({
        op: "monitor.sub",
        reqId: sub.reqId,
        hostId: sub.options.hostId,
        sections: sub.options.sections,
        ...(sub.options.intervalMs !== undefined
          ? { intervalMs: sub.options.intervalMs }
          : {}),
      });
    }

    for (const sub of this.transferSubs.values()) {
      this.sendFrame({
        op: "sftp.transfer.sub",
        reqId: sub.reqId,
        ...(sub.hostId ? { hostId: sub.hostId } : {}),
      });
    }
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== "string") return;
    let frame: SshWsServerFrame;
    try {
      frame = JSON.parse(raw) as SshWsServerFrame;
    } catch {
      return;
    }

    switch (frame.op) {
      case "auth.refreshed": {
        const pending = this.pendingAuthRefreshes.get(frame.reqId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingAuthRefreshes.delete(frame.reqId);
          const updatedLease: SshStreamLease = {
            ...pending.lease,
            expiresAt: frame.expiresAt || pending.lease.expiresAt,
          };
          this.currentLease = updatedLease;
          this.scheduleLeaseRefresh(updatedLease);
          pending.resolve(true);
        }
        break;
      }
      case "pty.opened": {
        const pty = this.ptySessions.get(frame.reqId);
        pty?.handlers.onOpened?.({
          sessionId: frame.sessionId,
          hostId: frame.hostId,
          agentForwarded: Boolean(frame.agentForwarded),
          shellIntegrationActive: Boolean(frame.shellIntegrationActive),
        });
        break;
      }
      case "pty.out": {
        const pty = this.ptySessions.get(frame.reqId);
        pty?.handlers.onOut(frame.dataBase64);
        break;
      }
      case "pty.osc": {
        const pty = this.ptySessions.get(frame.reqId);
        pty?.handlers.onOsc?.({
          kind: frame.kind,
          cwd: frame.cwd,
          command: frame.command,
          exitCode: frame.exitCode,
          durationMs: frame.durationMs,
        });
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
      case "monitor.data": {
        const sub = this.monitorSubs.get(frame.reqId);
        if (sub && frame.payload) {
          sub.handlers.onData(frame.payload);
        }
        break;
      }
      case "monitor.status": {
        const sub = this.monitorSubs.get(frame.reqId);
        sub?.handlers.onStatus?.({
          hostId: frame.hostId,
          state: frame.state,
          ...(frame.throttleMultiplier !== undefined
            ? { throttleMultiplier: frame.throttleMultiplier }
            : {}),
          ...(frame.reason !== undefined ? { reason: frame.reason } : {}),
        });
        break;
      }
      case "sftp.transfer.progress": {
        const event: SshTransferProgressEvent = {
          jobId: frame.jobId,
          status: frame.status,
          bytesDone: frame.bytesDone,
          bytesTotal: frame.bytesTotal,
          speedBps: frame.speedBps,
          ...(frame.currentFile !== undefined
            ? { currentFile: frame.currentFile }
            : {}),
        };
        for (const sub of this.transferSubs.values()) {
          try {
            sub.handlers.onProgress(event);
          } catch {
            // ignore handler errors
          }
        }
        break;
      }
      case "sftp.transfer.conflict": {
        const event: SshTransferConflictEvent = {
          conflictId: frame.conflictId,
          jobId: frame.jobId,
          path: frame.path,
          existingSize: frame.existingSize,
          incomingSize: frame.incomingSize,
        };
        for (const sub of this.transferSubs.values()) {
          try {
            sub.handlers.onConflict?.(event);
          } catch {
            // ignore handler errors
          }
        }
        break;
      }
      case "hostkey.prompt": {
        const prompt: SshHostKeyPromptEvent = {
          promptId: frame.promptId,
          hostId: frame.hostId,
          hostPort: frame.hostPort,
          keyType: frame.keyType,
          sha256: frame.sha256,
          md5: frame.md5,
          reason: frame.reason,
          ...(frame.previousSha256 !== undefined
            ? { previousSha256: frame.previousSha256 }
            : {}),
        };
        for (const listener of this.hostKeyListeners) {
          try {
            listener(prompt);
          } catch {
            // ignore listener errors
          }
        }
        break;
      }
      case "auth2fa.prompt": {
        const prompt: SshAuth2faPromptEvent = {
          promptId: frame.promptId,
          hostId: frame.hostId,
          name: frame.name,
          instruction: frame.instruction,
          prompts: Array.isArray(frame.prompts) ? frame.prompts : [],
        };
        for (const listener of this.auth2faListeners) {
          try {
            listener(prompt);
          } catch {
            // ignore listener errors
          }
        }
        break;
      }
      case "zmodem.offer": {
        const offer: SshZmodemOfferEvent = {
          offerId: frame.offerId,
          reqId: frame.reqId,
          fileName: frame.fileName,
          sizeBytes: frame.sizeBytes,
        };
        for (const listener of this.zmodemListeners) {
          try {
            listener(offer);
          } catch {
            // ignore listener errors
          }
        }
        break;
      }
      case "ssh.error": {
        const pendingAuth = this.pendingAuthRefreshes.get(frame.reqId);
        if (pendingAuth) {
          clearTimeout(pendingAuth.timer);
          this.pendingAuthRefreshes.delete(frame.reqId);
          pendingAuth.resolve(false);
          break;
        }
        const pty = this.ptySessions.get(frame.reqId);
        pty?.handlers.onError?.(frame.code, frame.message);
        const monitor = this.monitorSubs.get(frame.reqId);
        monitor?.handlers.onError?.(frame.code, frame.message);
        const transfer = this.transferSubs.get(frame.reqId);
        transfer?.handlers.onError?.(frame.code, frame.message);
        break;
      }
      case "backpressure": {
        const dropped = Math.max(0, Math.floor(frame.droppedCount ?? 0));
        this.backpressureCount += dropped;
        const pty = this.ptySessions.get(frame.reqId);
        pty?.handlers.onBackpressure?.(dropped);
        const monitor = this.monitorSubs.get(frame.reqId);
        monitor?.handlers.onBackpressure?.(dropped);
        const transfer = this.transferSubs.get(frame.reqId);
        transfer?.handlers.onBackpressure?.(dropped);
        const bpEvent: SshBackpressureEvent = {
          reqId: frame.reqId,
          droppedCount: dropped,
          totalDropped: this.backpressureCount,
        };
        for (const listener of this.backpressureListeners) {
          try {
            listener(bpEvent);
          } catch {
            // ignore listener errors
          }
        }
        break;
      }
    }
  }

  openPty(options: SshPtyOpenOptions, handlers: SshPtyHandlers): SshPtyHandle {
    this.retireStaleSocket();
    const reqId = this.nextReqId("pty");
    this.ptySessions.set(reqId, { reqId, options, handlers });

    const frame: SshWsClientFrame = {
      op: "pty.open",
      reqId,
      hostId: options.hostId,
      cols: Math.max(1, Math.floor(options.cols)),
      rows: Math.max(1, Math.floor(options.rows)),
      ...(options.termType ? { termType: options.termType } : {}),
      ...(options.initialCwd ? { initialCwd: options.initialCwd } : {}),
      ...(options.shellIntegration
        ? { shellIntegration: options.shellIntegration }
        : {}),
      ...(options.enableZmodem !== undefined
        ? { enableZmodem: options.enableZmodem }
        : {}),
    };

    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      !this.needsScopeUpgrade(options.hostId)
    ) {
      this.sendFrame(frame);
    } else {
      this.sendFrame(frame);
      void this.ensureConnected(options.hostId);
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

  subscribeMonitor(
    options: SshMonitorSubscribeOptions,
    handlers: SshMonitorHandlers,
  ): SshSubscriptionHandle {
    this.retireStaleSocket();
    const reqId = this.nextReqId("mon");
    this.monitorSubs.set(reqId, { reqId, options, handlers });

    const frame: SshWsClientFrame = {
      op: "monitor.sub",
      reqId,
      hostId: options.hostId,
      sections: options.sections,
      ...(options.intervalMs !== undefined
        ? { intervalMs: options.intervalMs }
        : {}),
    };

    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      !this.needsScopeUpgrade(options.hostId)
    ) {
      this.sendFrame(frame);
    } else {
      void this.ensureConnected(options.hostId);
    }

    return {
      reqId,
      unsubscribe: () => {
        if (!this.monitorSubs.has(reqId)) return;
        this.monitorSubs.delete(reqId);
        this.sendFrame({ op: "monitor.unsub", reqId });
      },
    };
  }

  resetMonitorBackoff(hostId: string): void {
    const reqId = this.nextReqId("mon-reset");
    this.sendFrame({ op: "monitor.reset_backoff", reqId, hostId });
  }

  subscribeTransfers(
    hostId: string | undefined,
    handlers: SshTransferHandlers,
  ): SshSubscriptionHandle {
    this.retireStaleSocket();
    const reqId = this.nextReqId("tx");
    this.transferSubs.set(reqId, { reqId, hostId, handlers });

    const frame: SshWsClientFrame = {
      op: "sftp.transfer.sub",
      reqId,
      ...(hostId ? { hostId } : {}),
    };

    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      !this.needsScopeUpgrade(hostId)
    ) {
      this.sendFrame(frame);
    } else {
      void this.ensureConnected(hostId);
    }

    return {
      reqId,
      unsubscribe: () => {
        if (!this.transferSubs.has(reqId)) return;
        this.transferSubs.delete(reqId);
        this.sendFrame({ op: "sftp.transfer.unsub", reqId });
      },
    };
  }

  decideSftpConflict(
    conflictId: string,
    decision: "overwrite" | "skip" | "rename" | "cancel",
    applyAll?: boolean,
  ): void {
    this.sendFrame({
      op: "sftp.conflict.decide",
      conflictId,
      decision,
      ...(applyAll !== undefined ? { applyAll } : {}),
    });
  }

  decideHostKey(
    promptId: string,
    decision: "accept_save" | "accept_once" | "reject",
  ): void {
    this.sendFrame({
      op: "hostkey.decide",
      promptId,
      decision,
    });
  }

  replyAuth2fa(promptId: string, answers: string[], cancelled?: boolean): void {
    this.sendFrame({
      op: "auth2fa.reply",
      promptId,
      answers,
      ...(cancelled !== undefined ? { cancelled } : {}),
    });
  }

  decideZmodem(
    offerId: string,
    action: "accept" | "skip" | "cancel",
    targetDir?: string,
  ): void {
    this.sendFrame({
      op: "zmodem.decide",
      offerId,
      action,
      ...(targetDir !== undefined ? { targetDir } : {}),
    });
  }

  disconnect(): void {
    this.intentionallyClosed = true;
    this.clearTimers();
    this.clearPendingAuthRefreshes(false);
    this.pendingFrames = [];
    this.ptySessions.clear();
    this.monitorSubs.clear();
    this.transferSubs.clear();
    if (this.ws) {
      this.detachAndCloseSocket(this.ws, 1000, "client_disconnect");
      this.ws = null;
    }
    this.setState("disconnected");
  }
}

export const sshWsClient = new SshWsClient();

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SshWsClient } from "./sshWsClient";

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  sentFrames: string[] = [];
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sentFrames.push(data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new Event("close") as CloseEvent);
  }

  triggerOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event("open"));
  }

  triggerMessage(payload: unknown) {
    this.onmessage?.({
      data: JSON.stringify(payload),
    } as MessageEvent);
  }
}

describe("SshWsClient", () => {
  let origWebSocket: typeof globalThis.WebSocket;
  let origNavis: unknown;

  beforeEach(() => {
    MockWebSocket.instances = [];
    origWebSocket = globalThis.WebSocket;
    origNavis = (window as unknown as { navis?: unknown }).navis;

    (globalThis as unknown as { WebSocket: typeof MockWebSocket }).WebSocket =
      MockWebSocket;

    (window as unknown as { navis: unknown }).navis = {
      ssh: {
        issueStreamLease: vi.fn(async () => ({
          wsUrl: "ws://127.0.0.1:41902/ws/ssh",
          streamToken: "ssh-tok-1",
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        })),
      },
    };
  });

  afterEach(() => {
    globalThis.WebSocket = origWebSocket;
    (window as unknown as { navis?: unknown }).navis = origNavis;
    vi.restoreAllMocks();
  });

  it("handles PTY open/opened/in/out/osc/resize/exit/error roundtrip and cold-queue flush", async () => {
    const client = new SshWsClient();
    const onOpened = vi.fn();
    const onOut = vi.fn();
    const onOsc = vi.fn();
    const onExit = vi.fn();
    const onError = vi.fn();

    const pty = client.openPty(
      {
        hostId: "host-prod-1",
        cols: 120,
        rows: 36,
        termType: "xterm-256color",
        initialCwd: "/srv/app",
        shellIntegration: "enabled",
      },
      { onOpened, onOut, onOsc, onExit, onError },
    );

    await vi.waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0];
    expect(ws.url).toContain("token=ssh-tok-1");
    ws.triggerOpen();

    const openFrame = ws.sentFrames
      .map((f) => JSON.parse(f) as Record<string, unknown>)
      .find((f) => f.op === "pty.open");
    expect(openFrame).toMatchObject({
      op: "pty.open",
      reqId: pty.reqId,
      hostId: "host-prod-1",
      cols: 120,
      rows: 36,
      termType: "xterm-256color",
      initialCwd: "/srv/app",
      shellIntegration: "enabled",
    });

    ws.triggerMessage({
      op: "pty.opened",
      reqId: pty.reqId,
      sessionId: "sess-ssh-1",
      hostId: "host-prod-1",
      agentForwarded: true,
      shellIntegrationActive: true,
    });
    expect(onOpened).toHaveBeenCalledWith({
      sessionId: "sess-ssh-1",
      hostId: "host-prod-1",
      agentForwarded: true,
      shellIntegrationActive: true,
    });

    pty.sendInput("bHMK");
    pty.resize(140.9, 40.2);

    ws.triggerMessage({
      op: "pty.out",
      reqId: pty.reqId,
      dataBase64: "aGVsbG8=",
    });
    expect(onOut).toHaveBeenCalledWith("aGVsbG8=");

    ws.triggerMessage({
      op: "pty.osc",
      reqId: pty.reqId,
      kind: "cwd",
      cwd: "/var/log/nginx",
    });
    expect(onOsc).toHaveBeenCalledWith({
      kind: "cwd",
      cwd: "/var/log/nginx",
      command: undefined,
      exitCode: undefined,
      durationMs: undefined,
    });

    ws.triggerMessage({
      op: "ssh.error",
      reqId: pty.reqId,
      code: "EXEC_REJECTED",
      message: "exec disabled",
    });
    expect(onError).toHaveBeenCalledWith("EXEC_REJECTED", "exec disabled");

    ws.triggerMessage({
      op: "pty.exit",
      reqId: pty.reqId,
      exitCode: 0,
      reason: "eof",
    });
    expect(onExit).toHaveBeenCalledWith(0, "eof");

    const sentOps = ws.sentFrames.map(
      (f) => JSON.parse(f) as { op: string; cols?: number; rows?: number; dataBase64?: string },
    );
    expect(sentOps.some((f) => f.op === "pty.in" && f.dataBase64 === "bHMK")).toBe(
      true,
    );
    expect(
      sentOps.some((f) => f.op === "pty.resize" && f.cols === 140 && f.rows === 40),
    ).toBe(true);

    client.disconnect();
  });

  it.each(["closing", "idle through renewal"])(
    "isolates fresh hosts when the shared socket is %s after PTY exit",
    async (scenario) => {
      vi.useFakeTimers();
      const client = new SshWsClient();
      try {
        const open = (hostId: string, onExit = vi.fn(), onOut = vi.fn()) =>
          client.openPty({ hostId, cols: 80, rows: 24 }, { onOut, onExit });
        const first = open("a");
        await vi.advanceTimersByTimeAsync(0);
        const old = MockWebSocket.instances[0];
        old.triggerOpen();
        old.triggerMessage({ op: "pty.exit", reqId: first.reqId, exitCode: 0 });
        await vi.advanceTimersByTimeAsync(0);
        if (scenario === "closing") {
          old.readyState = MockWebSocket.CLOSING;
        } else {
          // No subscribers when the five-minute lease reaches its renewal time.
          await vi.advanceTimersByTimeAsync(241_000);
        }

        const onExitB = vi.fn();
        const onExitC = vi.fn();
        const onOutC = vi.fn();
        const b = open("b", onExitB);
        const c = open("c", onExitC, onOutC);
        if (scenario === "idle through renewal") {
          await vi.advanceTimersByTimeAsync(59_000);
        }
        old.close();
        await vi.advanceTimersByTimeAsync(0);
        expect(onExitB).not.toHaveBeenCalled();
        expect(onExitC).not.toHaveBeenCalled();
        const next = MockWebSocket.instances[1];
        next.triggerOpen();
        expect(next.sentFrames.map((raw) => JSON.parse(raw).reqId)).toEqual([
          b.reqId,
          c.reqId,
        ]);
        next.triggerMessage({ op: "pty.exit", reqId: b.reqId, exitCode: 0 });
        expect(onExitB).toHaveBeenCalledTimes(1);
        expect(onExitC).not.toHaveBeenCalled();
        next.triggerMessage({
          op: "pty.out",
          reqId: c.reqId,
          dataBase64: "bHMK",
        });
        expect(onOutC).toHaveBeenCalledWith("bHMK");
      } finally {
        client.disconnect();
        vi.useRealTimers();
      }
    },
  );

  it("proactively renews stream lease in-band via auth.refresh without dropping PTY", async () => {
    vi.useFakeTimers();
    try {
      const firstExpiry = new Date(Date.now() + 90_000).toISOString();
      const secondExpiry = new Date(Date.now() + 900_000).toISOString();
      const issueStreamLease = vi
        .fn()
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41902/ws/ssh",
          streamToken: "ssh-lease-1",
          expiresAt: firstExpiry,
        })
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41902/ws/ssh",
          streamToken: "ssh-lease-2",
          expiresAt: secondExpiry,
        });
      (window as unknown as { navis: unknown }).navis = {
        ssh: { issueStreamLease },
      };

      const client = new SshWsClient();
      const onExit = vi.fn();
      client.openPty(
        { hostId: "host-1", cols: 80, rows: 24 },
        { onOut: vi.fn(), onExit },
      );

      await vi.waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const ws = MockWebSocket.instances[0];
      const closeSpy = vi.spyOn(ws, "close");
      ws.triggerOpen();

      // Advance past 90s - 60s = 30s proactive renewal trigger.
      await vi.advanceTimersByTimeAsync(31_000);

      expect(issueStreamLease).toHaveBeenCalledTimes(2);
      expect(MockWebSocket.instances).toHaveLength(1);
      expect(closeSpy).not.toHaveBeenCalled();

      const refreshFrame = ws.sentFrames
        .map((f) => JSON.parse(f) as { op: string; reqId: string; streamToken?: string })
        .find((f) => f.op === "auth.refresh");
      expect(refreshFrame).toBeDefined();
      expect(refreshFrame!.streamToken).toBe("ssh-lease-2");

      ws.triggerMessage({
        op: "auth.refreshed",
        reqId: refreshFrame!.reqId,
        expiresAt: secondExpiry,
      });
      await Promise.resolve();

      expect(MockWebSocket.instances).toHaveLength(1);
      expect(onExit).not.toHaveBeenCalled();
      expect(client.getState()).toBe("connected");

      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isolates stale oldWs.onclose on fallback reopen and notifies active PTY sessions", async () => {
    vi.useFakeTimers();
    try {
      const firstExpiry = new Date(Date.now() + 90_000).toISOString();
      const secondExpiry = new Date(Date.now() + 300_000).toISOString();
      const thirdExpiry = new Date(Date.now() + 300_000).toISOString();
      const issueStreamLease = vi
        .fn()
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41902/ws/ssh",
          streamToken: "tok-1",
          expiresAt: firstExpiry,
        })
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41902/ws/ssh",
          streamToken: "tok-2-fail",
          expiresAt: secondExpiry,
        })
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41902/ws/ssh",
          streamToken: "tok-3-reopen",
          expiresAt: thirdExpiry,
        })
        .mockResolvedValue({
          wsUrl: "ws://127.0.0.1:41902/ws/ssh",
          streamToken: "tok-4-next",
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        });
      (window as unknown as { navis: unknown }).navis = {
        ssh: { issueStreamLease },
      };

      const client = new SshWsClient();
      const onExit = vi.fn();
      const monHandle = client.subscribeMonitor(
        { hostId: "host-1", sections: ["system", "cpu"] },
        { onData: vi.fn() },
      );
      client.openPty(
        { hostId: "host-1", cols: 80, rows: 24 },
        { onOut: vi.fn(), onExit },
      );

      await vi.waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const oldWs = MockWebSocket.instances[0];
      const staleOnClose = oldWs.onclose;
      oldWs.triggerOpen();

      await vi.advanceTimersByTimeAsync(31_000);
      const refreshFrame = oldWs.sentFrames
        .map((f) => JSON.parse(f) as { op: string; reqId: string })
        .find((f) => f.op === "auth.refresh");
      expect(refreshFrame).toBeDefined();

      // Reject auth.refresh -> triggers serialized fallback reopen.
      oldWs.triggerMessage({
        op: "ssh.error",
        reqId: refreshFrame!.reqId,
        code: "AUTH_FAILED",
        message: "token expired",
      });

      await vi.waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(2);
      });
      expect(oldWs.onclose).toBeNull();
      expect(onExit).toHaveBeenCalledTimes(1);
      expect(onExit).toHaveBeenCalledWith(1, "连接已重建，请重新连接终端");

      const newWs = MockWebSocket.instances[1];
      newWs.triggerOpen();
      expect(client.getState()).toBe("connected");

      // Monitor subscription must automatically resubscribe on the new socket.
      expect(
        newWs.sentFrames.some((f) => JSON.parse(f).op === "monitor.sub"),
      ).toBe(true);

      // Late-firing stale oldWs.onclose must NOT disturb newWs state or refresh timer.
      staleOnClose?.(new Event("close") as CloseEvent);
      expect(client.getState()).toBe("connected");

      await vi.advanceTimersByTimeAsync(241_000);
      expect(
        newWs.sentFrames.some((f) => JSON.parse(f).op === "auth.refresh"),
      ).toBe(true);

      monHandle.unsubscribe();
      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("dispatches hostkey, 2FA, ZMODEM, monitor, transfer, and backpressure events cleanly", async () => {
    const client = new SshWsClient();
    const onHostKey = vi.fn();
    const onAuth2fa = vi.fn();
    const onZmodem = vi.fn();
    const onBackpressure = vi.fn();
    const onPtyBackpressure = vi.fn();
    const onMonData = vi.fn();
    const onMonStatus = vi.fn();
    const onTxProgress = vi.fn();
    const onTxConflict = vi.fn();

    const unsubHk = client.onHostKeyPrompt(onHostKey);
    const unsub2fa = client.onAuth2faPrompt(onAuth2fa);
    const unsubZm = client.onZmodemOffer(onZmodem);
    const unsubBp = client.subscribeBackpressure(onBackpressure);

    const pty = client.openPty(
      { hostId: "host-1", cols: 80, rows: 24 },
      { onOut: vi.fn(), onExit: vi.fn(), onBackpressure: onPtyBackpressure },
    );
    const mon = client.subscribeMonitor(
      { hostId: "host-1", sections: ["cpu"], intervalMs: 5000 },
      { onData: onMonData, onStatus: onMonStatus },
    );
    const tx = client.subscribeTransfers("host-1", {
      onProgress: onTxProgress,
      onConflict: onTxConflict,
    });

    await vi.waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();

    // Hostkey prompt + decision roundtrip
    ws.triggerMessage({
      op: "hostkey.prompt",
      promptId: "hk-1",
      hostId: "host-1",
      hostPort: "10.0.0.1:22",
      keyType: "ssh-ed25519",
      sha256: "SHA256:abc",
      md5: "11:22:33",
      reason: "first_seen",
    });
    expect(onHostKey).toHaveBeenCalledWith(
      expect.objectContaining({ promptId: "hk-1", reason: "first_seen" }),
    );
    client.decideHostKey("hk-1", "accept_save");

    // 2FA prompt + reply roundtrip
    ws.triggerMessage({
      op: "auth2fa.prompt",
      promptId: "2fa-1",
      hostId: "host-1",
      name: "Duo",
      instruction: "Enter OTP",
      prompts: [{ prompt: "Code:", echo: false }],
    });
    expect(onAuth2fa).toHaveBeenCalledWith(
      expect.objectContaining({ promptId: "2fa-1", name: "Duo" }),
    );
    client.replyAuth2fa("2fa-1", ["654321"]);

    // ZMODEM offer + decision
    ws.triggerMessage({
      op: "zmodem.offer",
      offerId: "zm-1",
      reqId: pty.reqId,
      fileName: "dump.sql",
      sizeBytes: 4096,
    });
    expect(onZmodem).toHaveBeenCalledWith(
      expect.objectContaining({ offerId: "zm-1", fileName: "dump.sql" }),
    );
    client.decideZmodem("zm-1", "skip");

    // Monitor data + status + reset backoff
    ws.triggerMessage({
      op: "monitor.data",
      reqId: mon.reqId,
      hostId: "host-1",
      payload: { hostId: "host-1", sampledAt: "2026-12-15T00:00:00Z", sampleDurationMs: 20 },
    });
    ws.triggerMessage({
      op: "monitor.status",
      reqId: mon.reqId,
      hostId: "host-1",
      state: "paused_backoff",
      throttleMultiplier: 4,
      reason: "high_cpu",
    });
    client.resetMonitorBackoff("host-1");
    expect(onMonData).toHaveBeenCalledTimes(1);
    expect(onMonStatus).toHaveBeenCalledWith({
      hostId: "host-1",
      state: "paused_backoff",
      throttleMultiplier: 4,
      reason: "high_cpu",
    });

    // SFTP transfer progress + conflict + decision
    ws.triggerMessage({
      op: "sftp.transfer.progress",
      jobId: "tx-1",
      status: "running",
      bytesDone: 1024,
      bytesTotal: 2048,
      speedBps: 512,
    });
    ws.triggerMessage({
      op: "sftp.transfer.conflict",
      conflictId: "cf-1",
      jobId: "tx-1",
      path: "/etc/app.conf",
      existingSize: 100,
      incomingSize: 200,
    });
    client.decideSftpConflict("cf-1", "overwrite", true);
    expect(onTxProgress).toHaveBeenCalledTimes(1);
    expect(onTxConflict).toHaveBeenCalledTimes(1);

    // Backpressure tracking
    ws.triggerMessage({
      op: "backpressure",
      reqId: pty.reqId,
      droppedCount: 7,
    });
    expect(client.getBackpressureCount()).toBe(7);
    expect(onPtyBackpressure).toHaveBeenCalledWith(7);
    expect(onBackpressure).toHaveBeenCalledWith({
      reqId: pty.reqId,
      droppedCount: 7,
      totalDropped: 7,
    });

    const sent = ws.sentFrames.map((f) => JSON.parse(f) as Record<string, unknown>);
    expect(
      sent.some(
        (f) =>
          f.op === "hostkey.decide" &&
          f.promptId === "hk-1" &&
          f.decision === "accept_save",
      ),
    ).toBe(true);
    expect(
      sent.some(
        (f) =>
          f.op === "auth2fa.reply" &&
          f.promptId === "2fa-1" &&
          Array.isArray(f.answers) &&
          f.answers[0] === "654321",
      ),
    ).toBe(true);
    expect(
      sent.some((f) => f.op === "zmodem.decide" && f.offerId === "zm-1"),
    ).toBe(true);
    expect(
      sent.some(
        (f) =>
          f.op === "sftp.conflict.decide" &&
          f.conflictId === "cf-1" &&
          f.applyAll === true,
      ),
    ).toBe(true);
    expect(
      sent.some(
        (f) => f.op === "monitor.reset_backoff" && f.hostId === "host-1",
      ),
    ).toBe(true);

    unsubHk();
    unsub2fa();
    unsubZm();
    unsubBp();
    mon.unsubscribe();
    tx.unsubscribe();
    pty.close();
    client.disconnect();
  });
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { K8sWsClient } from "../../../lib/k8sWsClient";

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

describe("K8sWsClient", () => {
  let origWebSocket: typeof globalThis.WebSocket;
  let origNavis: unknown;

  beforeEach(() => {
    MockWebSocket.instances = [];
    origWebSocket = globalThis.WebSocket;
    origNavis = (window as unknown as { navis?: unknown }).navis;

    (globalThis as unknown as { WebSocket: typeof MockWebSocket }).WebSocket =
      MockWebSocket;

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        issueStreamLease: vi.fn(async () => ({
          wsUrl: "ws://127.0.0.1:41901/ws",
          streamToken: "tok-test-123",
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
          clusterId: "cls-1",
        })),
      },
    };
  });

  afterEach(() => {
    globalThis.WebSocket = origWebSocket;
    (window as unknown as { navis?: unknown }).navis = origNavis;
    vi.restoreAllMocks();
  });

  it("defends against empty or omitted arrays in watch.snapshot, watch.delta, and log.chunk", async () => {
    const client = new K8sWsClient();
    const onSnapshot = vi.fn();
    const onDelta = vi.fn();
    const onChunk = vi.fn();

    client.subscribeWatch(
      { clusterId: "cls-1", gvr: "v1/pods" },
      { onSnapshot, onDelta },
    );
    const logsHandle = client.subscribeLogs(
      {
        clusterId: "cls-1",
        namespace: "default",
        pod: "web-0",
        containers: ["app"],
        follow: false,
      },
      { onChunk },
    );

    await vi.waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();

    const sent = ws.sentFrames.map((f) => JSON.parse(f) as { op: string; reqId: string });
    const watchReq = sent.find((f) => f.op === "sub.watch");
    const logReq = sent.find((f) => f.op === "sub.logs");
    expect(watchReq).toBeDefined();
    expect(logReq).toBeDefined();

    // Omitted arrays in server frames must not throw and must default to []
    expect(() => {
      ws.triggerMessage({
        op: "watch.snapshot",
        reqId: watchReq!.reqId,
      });
      ws.triggerMessage({
        op: "watch.delta",
        reqId: watchReq!.reqId,
        seq: 1,
      });
      ws.triggerMessage({
        op: "log.chunk",
        reqId: logReq!.reqId,
      });
    }).not.toThrow();

    expect(onSnapshot).toHaveBeenCalledWith([], "");
    expect(onDelta).toHaveBeenCalledWith({
      seq: 1,
      added: [],
      modified: [],
      deletedUids: [],
    });
    expect(onChunk).toHaveBeenCalledWith([]);

    logsHandle.unsubscribe();
    client.disconnect();
  });

  it("transmits cold-WS queued pty.open and follow:false sub.logs when socket opens", async () => {
    const client = new K8sWsClient();
    const onOut = vi.fn();
    const onExit = vi.fn();
    const onChunk = vi.fn();

    // Call openPty & subscribeLogs BEFORE WebSocket is open (cold queue)
    const pty = client.openPty(
      {
        kind: "pod_exec",
        clusterId: "cls-1",
        namespace: "default",
        pod: "api-0",
        container: "app",
        shell: "/bin/sh",
        cols: 80,
        rows: 24,
      },
      { onOut, onExit },
    );

    client.subscribeLogs(
      {
        clusterId: "cls-1",
        namespace: "default",
        pod: "api-0",
        containers: ["app"],
        follow: false,
        tailLines: 200,
      },
      { onChunk },
    );

    await vi.waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();

    const parsed = ws.sentFrames.map(
      (raw) => JSON.parse(raw) as { op: string; reqId?: string; follow?: boolean },
    );

    expect(
      parsed.some((f) => f.op === "pty.open" && f.reqId === pty.reqId),
    ).toBe(true);
    expect(
      parsed.some((f) => f.op === "sub.logs" && f.follow === false),
    ).toBe(true);

    client.disconnect();
  });

  it("requests an unscoped lease (undefined) when subscribing across clusters k6 then ms and reuses the socket", async () => {
    const issueStreamLease = vi.fn(async () => ({
      wsUrl: "ws://127.0.0.1:41901/ws",
      streamToken: "tok-unscoped",
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }));
    (window as unknown as { navis: unknown }).navis = {
      k8s: { issueStreamLease },
    };

    const client = new K8sWsClient();
    const onSnapshot = vi.fn();
    const onDelta = vi.fn();
    const onError = vi.fn();

    client.subscribeWatch(
      { clusterId: "k6", gvr: "v1/pods" },
      { onSnapshot, onDelta, onError },
    );

    await vi.waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    expect(issueStreamLease).toHaveBeenCalledTimes(1);
    expect(issueStreamLease).toHaveBeenCalledWith(undefined);

    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();

    // Switch / split pane to cluster ms while WS is open
    client.subscribeWatch(
      { clusterId: "ms", gvr: "apps/v1/deployments" },
      { onSnapshot, onDelta, onError },
    );

    // Must reuse existing unscoped socket without re-issuing a scoped lease
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(issueStreamLease).toHaveBeenCalledTimes(1);

    const sent = ws.sentFrames.map(
      (f) =>
        JSON.parse(f) as { op: string; clusterId?: string; gvr?: string },
    );
    expect(
      sent.some((f) => f.op === "sub.watch" && f.clusterId === "k6"),
    ).toBe(true);
    expect(
      sent.some((f) => f.op === "sub.watch" && f.clusterId === "ms"),
    ).toBe(true);
    expect(onError).not.toHaveBeenCalled();

    client.disconnect();
  });

  it("reconnects with an unscoped lease if an existing open socket holds a different cluster scope", async () => {
    const issueStreamLease = vi
      .fn()
      .mockResolvedValueOnce({
        wsUrl: "ws://127.0.0.1:41901/ws",
        streamToken: "tok-k6",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        clusterId: "k6",
      })
      .mockResolvedValueOnce({
        wsUrl: "ws://127.0.0.1:41901/ws",
        streamToken: "tok-unscoped",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      });
    (window as unknown as { navis: unknown }).navis = {
      k8s: { issueStreamLease },
    };

    const client = new K8sWsClient();
    const p1 = client.ensureConnected("k6");
    await vi.waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    MockWebSocket.instances[0].triggerOpen();
    await p1;

    const p2 = client.ensureConnected("ms");
    await vi.waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(2);
    });
    expect(issueStreamLease).toHaveBeenNthCalledWith(1, undefined);
    expect(issueStreamLease).toHaveBeenNthCalledWith(2, undefined);
    expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);

    MockWebSocket.instances[1].triggerOpen();
    await p2;
    client.disconnect();
  });

  it("renews stream lease in-band via auth.refresh without closing the active WebSocket", async () => {
    vi.useFakeTimers();
    try {
      const firstExpiry = new Date(Date.now() + 90_000).toISOString();
      const secondExpiry = new Date(Date.now() + 900_000).toISOString();
      const issueStreamLease = vi
        .fn()
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41901/ws",
          streamToken: "tok-lease-1",
          expiresAt: firstExpiry,
        })
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41901/ws",
          streamToken: "tok-lease-2",
          expiresAt: secondExpiry,
        });
      (window as unknown as { navis: unknown }).navis = {
        k8s: { issueStreamLease },
      };

      const client = new K8sWsClient();
      const onOut = vi.fn();
      const onExit = vi.fn();
      const onWatchStatus = vi.fn();
      const unsubStatus = client.subscribeWatchStatus(onWatchStatus);

      client.openPty(
        {
          kind: "pod_exec",
          clusterId: "cls-1",
          namespace: "default",
          pod: "api-0",
          cols: 80,
          rows: 24,
        },
        { onOut, onExit },
      );
      const watchHandle = client.subscribeWatch(
        { clusterId: "cls-1", gvr: "v1/pods" },
        { onSnapshot: vi.fn(), onDelta: vi.fn() },
      );

      await vi.waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const ws = MockWebSocket.instances[0];
      const closeSpy = vi.spyOn(ws, "close");
      ws.triggerOpen();

      // Verify watch.status forwarding
      const watchSubFrame = ws.sentFrames
        .map((f) => JSON.parse(f) as { op: string; reqId: string })
        .find((f) => f.op === "sub.watch");
      ws.triggerMessage({
        op: "watch.status",
        reqId: watchSubFrame!.reqId,
        watchState: "reconnecting",
        attempt: 2,
        reason: "eof",
      });
      expect(onWatchStatus).toHaveBeenCalledWith("cls-1::v1/pods::*", {
        state: "reconnecting",
        attempt: 2,
        reason: "eof",
      });

      // Advance past lease refresh delay (90s - 60s = 30s)
      await vi.advanceTimersByTimeAsync(31_000);

      expect(issueStreamLease).toHaveBeenCalledTimes(2);
      expect(MockWebSocket.instances).toHaveLength(1);
      expect(closeSpy).not.toHaveBeenCalled();
      expect(ws.readyState).toBe(MockWebSocket.OPEN);

      const refreshFrame = ws.sentFrames
        .map((f) => JSON.parse(f) as { op: string; reqId: string; streamToken?: string })
        .find((f) => f.op === "auth.refresh");
      expect(refreshFrame).toBeDefined();
      expect(refreshFrame!.streamToken).toBe("tok-lease-2");

      ws.triggerMessage({
        op: "auth.refreshed",
        reqId: refreshFrame!.reqId,
        expiresAt: secondExpiry,
      });
      await Promise.resolve();

      expect(MockWebSocket.instances).toHaveLength(1);
      expect(closeSpy).not.toHaveBeenCalled();

      unsubStatus();
      watchHandle.unsubscribe();
      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("includes nodeShellImage in pty.open and notifies active ptySessions + ignores stale oldWs.onclose on fallback reopen", async () => {
    vi.useFakeTimers();
    try {
      const firstExpiry = new Date(Date.now() + 90_000).toISOString();
      const secondExpiry = new Date(Date.now() + 300_000).toISOString();
      const thirdExpiry = new Date(Date.now() + 300_000).toISOString();
      const issueStreamLease = vi
        .fn()
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41901/ws",
          streamToken: "tok-1",
          expiresAt: firstExpiry,
        })
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41901/ws",
          streamToken: "tok-2-fail",
          expiresAt: secondExpiry,
        })
        .mockResolvedValueOnce({
          wsUrl: "ws://127.0.0.1:41901/ws",
          streamToken: "tok-3-reopen",
          expiresAt: thirdExpiry,
        })
        .mockResolvedValue({
          wsUrl: "ws://127.0.0.1:41901/ws",
          streamToken: "tok-4-refresh",
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        });
      (window as unknown as { navis: unknown }).navis = {
        k8s: { issueStreamLease },
      };

      const client = new K8sWsClient();
      const onOut = vi.fn();
      const onExit = vi.fn();
      const watchHandle = client.subscribeWatch(
        { clusterId: "cls-1", gvr: "v1/pods" },
        { onSnapshot: vi.fn(), onDelta: vi.fn() },
      );

      client.openPty(
        {
          kind: "node_shell",
          clusterId: "cls-1",
          nodeName: "worker-1",
          nodeShellImage: "nicolaka/netshoot:latest",
          cols: 100,
          rows: 30,
        },
        { onOut, onExit },
      );

      await vi.waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const oldWs = MockWebSocket.instances[0];
      const staleOnClose = oldWs.onclose;
      oldWs.triggerOpen();

      const ptyOpenFrame = oldWs.sentFrames
        .map((f) => JSON.parse(f) as { op: string; nodeShellImage?: string })
        .find((f) => f.op === "pty.open");
      expect(ptyOpenFrame).toBeDefined();
      expect(ptyOpenFrame!.nodeShellImage).toBe("nicolaka/netshoot:latest");

      // Advance past lease refresh delay (90s - 60s = 30s) -> triggers auth.refresh
      await vi.advanceTimersByTimeAsync(31_000);
      const refreshFrame = oldWs.sentFrames
        .map((f) => JSON.parse(f) as { op: string; reqId: string })
        .find((f) => f.op === "auth.refresh");
      expect(refreshFrame).toBeDefined();

      // Reject auth.refresh via watch.error -> triggers serialized fallback reopen
      oldWs.triggerMessage({
        op: "watch.error",
        reqId: refreshFrame!.reqId,
        code: "unauthorized",
        message: "expired",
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

      // Simulate a stale late-firing onclose from oldWs; must NOT clear newWs's refresh timer or state
      staleOnClose?.(new Event("close") as CloseEvent);
      expect(client.getState()).toBe("connected");

      // New socket's lease refresh timer should still fire on schedule (300s - 60s = 240s)
      await vi.advanceTimersByTimeAsync(241_000);
      expect(
        newWs.sentFrames.some((f) => JSON.parse(f).op === "auth.refresh"),
      ).toBe(true);

      watchHandle.unsubscribe();
      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });
});

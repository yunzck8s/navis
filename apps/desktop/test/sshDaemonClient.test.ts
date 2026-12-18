import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EIPC_CHANNELS } from "@navis/ipc-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSshError } from "../src/renderer/src/lib/sshError.js";

const registeredHandlers = new Map<
  string,
  (event: unknown, payload: unknown) => Promise<unknown>
>();

vi.mock("electron", () => ({
  app: {
    getVersion: () => "0.2.0-test",
    getPath: () => "/tmp",
    isPackaged: false,
    relaunch: vi.fn(),
    exit: vi.fn(),
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
  },
  shell: {
    openPath: vi.fn(async () => ""),
    showItemInFolder: vi.fn(),
  },
  powerMonitor: {
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  ipcMain: {
    removeHandler: (channel: string) => {
      registeredHandlers.delete(channel);
    },
    handle: (
      channel: string,
      fn: (event: unknown, payload: unknown) => Promise<unknown>,
    ) => {
      registeredHandlers.set(channel, fn);
    },
  },
}));

import { registerAllEipcHandlers } from "../src/main/ipcHandlers.js";
import { SshBridge, redactSshDiagnosisText } from "../src/main/sshBridge.js";
import {
  dispatchNormalizedSshBusEvent,
  formatSshDaemonError,
  normalizeSshHostStateEvent,
  SshDaemonClient,
  type SshDaemonTransport,
} from "../src/main/sshDaemonClient.js";

describe("SshDaemonClient & Structured Error Formatting", () => {
  it("wraps Go structured errors with NAVIS_SSH_ERR:{json} consumable by parseSshError", () => {
    const err = formatSshDaemonError(
      "POST",
      "/api/ssh/hosts",
      423,
      JSON.stringify({
        error: "credential vault is locked",
        code: "VAULT_LOCKED",
        httpStatus: 423,
        sshReason: "dek_missing",
        details: ["unlock required"],
        retryable: false,
      }),
    );

    expect(err.message).toContain("NAVIS_SSH_ERR:");
    const parsed = parseSshError(err);
    expect(parsed.code).toBe("VAULT_LOCKED");
    expect(parsed.httpStatus).toBe(423);
    expect(parsed.sshReason).toBe("dek_missing");
    expect(parsed.details).toEqual(["unlock required"]);
    expect(parsed.retryable).toBe(false);
    expect(parsed.actionHint).toBe("reconnect");
  });

  it("normalizes SSH EventBus payloads into discriminated SshHostStateEvent variants", () => {
    const ts = "2026-12-15T12:00:00.000Z";
    expect(
      normalizeSshHostStateEvent(
        { reason: "ssh_config_sync" },
        ts,
      ),
    ).toEqual({
      type: "hosts.reloaded",
      hosts: [],
      timestamp: ts,
    });

    expect(
      normalizeSshHostStateEvent(
        { type: "vault.status", unlocked: true },
        ts,
      ),
    ).toEqual({
      type: "vault.status",
      unlocked: true,
      timestamp: ts,
    });

    expect(
      normalizeSshHostStateEvent(
        { id: "h-1", host: "10.0.0.1", title: "web-1", status: "connected" },
        ts,
      )?.type,
    ).toBe("host.status");
  });

  it("calls canonical Go controlMux routes and unwraps envelope collections", async () => {
    const calls: Array<{ method: string; endpoint: string; body: unknown }> = [];
    const transport: SshDaemonTransport = {
      isConnected: () => true,
      requestJson: vi.fn(async (method, endpoint, body) => {
        calls.push({ method, endpoint, body });
        if (endpoint === "/api/ssh/hosts" && method === "GET") {
          return { hosts: [{ id: "h-1", title: "api", host: "10.0.0.1" }] };
        }
        if (endpoint === "/api/ssh/vault/unlock") {
          return { unlocked: true };
        }
        if (endpoint === "/api/ssh/known-hosts" && method === "GET") {
          return { knownHosts: [{ hostPort: "10.0.0.1:22" }] };
        }
        if (endpoint.startsWith("/api/ssh/known-hosts?hostPort=")) {
          return { ok: true, deleted: true };
        }
        if (endpoint === "/api/ssh/hosts/h-1/processes/signal") {
          return { ok: true };
        }
        return { ok: true };
      }) as SshDaemonTransport["requestJson"],
    };

    const client = new SshDaemonClient(transport);
    expect(await client.unlockVault("QUFB")).toEqual({ unlocked: true });
    expect(await client.listHosts()).toHaveLength(1);
    expect(await client.listKnownHosts()).toHaveLength(1);
    expect(await client.removeKnownHost("[::1]:22")).toEqual({ ok: true });
    expect(
      await client.signalProcess({
        hostId: "h-1",
        pid: 999,
        signal: "SIGTERM",
        useSudo: false,
      }),
    ).toEqual({ ok: true });

    expect(calls[0]).toMatchObject({
      method: "POST",
      endpoint: "/api/ssh/vault/unlock",
      body: { dekBase64: "QUFB" },
    });
    expect(calls[3]).toMatchObject({
      method: "DELETE",
      endpoint: "/api/ssh/known-hosts?hostPort=%5B%3A%3A1%5D%3A22",
    });
    expect(calls[4]).toMatchObject({
      method: "POST",
      endpoint: "/api/ssh/hosts/h-1/processes/signal",
      body: { pid: 999, signal: "SIGTERM", useSudo: false },
    });
  });
});

describe("SshBridge", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces powerMonitor.resume, broadcasts state events, and redacts secrets in AI diagnosis", async () => {
    vi.useFakeTimers();
    const resumeListeners: Array<() => void> = [];
    const sendSpy = vi.fn();
    const reestablishAll = vi.fn(async () => ({
      ok: true,
      reconnectedHostIds: ["h-1"],
      failed: {},
    }));
    const emitHolder: { fn: ((ev: unknown) => void) | null } = { fn: null };
    const diagWorkspaceDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "navis-ssh-daemon-diag-"),
    );
    const sendMessage = vi.fn(
      async (_req: { sessionId: string; text: string; attachments?: string[] }) => ({
        ok: true,
      }),
    );

    const bridge = new SshBridge({
      opsDaemon: {
        ssh: {
          reestablishAll,
          listHosts: vi.fn(async () => [
            {
              id: "h-1",
              title: "prod-api-01",
              host: "10.0.1.10",
              port: 22,
              username: "ops",
              envTag: "prod",
            },
          ]),
        },
        onSshStateEvent: (cb: (ev: unknown) => void) => {
          emitHolder.fn = cb;
          return () => {
            emitHolder.fn = null;
          };
        },
      } as unknown as ConstructorParameters<typeof SshBridge>[0]["opsDaemon"],
      cowork: {
        createSession: vi.fn(async () => ({
          id: "sess-ssh-diag-1",
          workspaceDir: diagWorkspaceDir,
        })),
        getSession: vi.fn(async () => null),
        sendMessage,
      } as unknown as ConstructorParameters<typeof SshBridge>[0]["cowork"],
      getMainWindow: () =>
        ({
          isDestroyed: () => false,
          webContents: { send: sendSpy },
        }) as unknown as ReturnType<
          ConstructorParameters<typeof SshBridge>[0]["getMainWindow"]
        >,
      powerMonitor: {
        on: (_ev, fn) => {
          resumeListeners.push(fn);
        },
        removeListener: vi.fn(),
      },
      resumeDebounceMs: 5000,
    });

    bridge.start();

    // Multiple resume bursts coalesce into a single reestablishAll call after 5s.
    resumeListeners[0]();
    await vi.advanceTimersByTimeAsync(2000);
    resumeListeners[0]();
    await vi.advanceTimersByTimeAsync(4999);
    expect(reestablishAll).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reestablishAll).toHaveBeenCalledTimes(1);

    // EventBus state events broadcast over EIPC_CHANNELS.ssh.onHostStateChanged.
    emitHolder.fn?.({
      type: "vault.status",
      unlocked: true,
      timestamp: "2026-12-15T00:00:00Z",
    });
    expect(sendSpy).toHaveBeenCalledWith(
      EIPC_CHANNELS.ssh.onHostStateChanged,
      expect.objectContaining({ type: "vault.status", unlocked: true }),
    );

    // Secret redaction in diagnosis prompt & structured snapshot.
    try {
      const diagRes = await bridge.sendToCoworkDiagnosis({
        hostId: "h-1",
        triggerSource: "terminal_error",
        includeMetricsSnapshot: true,
        terminalSnippet: [
          "Authorization: Bearer top-secret-jwt-token",
          "password=my-db-password",
          "-----BEGIN OPENSSH PRIVATE KEY-----\nSUPERSECRETKEY\n-----END OPENSSH PRIVATE KEY-----",
        ].join("\n"),
      });
      expect(diagRes).toEqual({ ok: true, sessionId: "sess-ssh-diag-1" });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const sentCall = sendMessage.mock.calls[0][0];
      const promptText = sentCall.text;
      expect(promptText).not.toContain("top-secret-jwt-token");
      expect(promptText).not.toContain("my-db-password");
      expect(promptText).not.toContain("SUPERSECRETKEY");

      const snapRelPath = sentCall.attachments?.[0] ?? "";
      expect(snapRelPath).toMatch(/^uploads\/\.context\/diag-ssh-[0-9a-f-]+\.json$/);
      const snapRaw = fs.readFileSync(
        path.join(diagWorkspaceDir, ...snapRelPath.split("/")),
        "utf8",
      );
      expect(snapRaw).not.toContain("top-secret-jwt-token");
      expect(snapRaw).not.toContain("my-db-password");
      expect(snapRaw).not.toContain("SUPERSECRETKEY");
      expect(snapRaw).toContain("[REDACTED PRIVATE KEY]");

      expect(redactSshDiagnosisText("token=abc123")).toContain("[REDACTED]");
    } finally {
      bridge.dispose();
      fs.rmSync(diagWorkspaceDir, { recursive: true, force: true });
    }
  });
});

describe("registerAllEipcHandlers — SSH Channel Registration & Zod Validation", () => {
  it("registers all 55 navis.ssh invoke handlers, enforces trusted sender, and validates Zod payloads", async () => {
    registeredHandlers.clear();
    const saveHostSpy = vi.fn(async (req) => ({ id: "h-1", ...req }));
    const signalProcessSpy = vi.fn(async () => ({ ok: true }));
    const syncCtxSpy = vi.fn(() => ({ ok: true }));

    registerAllEipcHandlers({
      updates: {} as never,
      getMainWindow: () => null,
      cowork: {} as never,
      opsDaemon: {
        ssh: {
          listHosts: vi.fn(async () => []),
          saveHost: saveHostSpy,
          signalProcess: signalProcessSpy,
        },
      } as never,
      k8sBridge: {} as never,
      sshBridge: {
        syncCoworkContext: syncCtxSpy,
        sendToCoworkDiagnosis: vi.fn(async () => ({ ok: true, sessionId: "s1" })),
      } as never,
      localPtyManager: {
        listLocalShells: vi.fn(() => []),
        openLocalShell: vi.fn(),
        writeLocalShell: vi.fn(() => ({ ok: true })),
        closeLocalShell: vi.fn(() => ({ ok: true })),
      } as never,
      vmClient: {} as never,
      skillLoader: {} as never,
      settingsStore: {} as never,
      storageManager: {} as never,
      desktopIntegration: {} as never,
      getDevLogPath: () => "",
      windowMaterial: "none",
    });

    const expectedInvokeChannels = Object.entries(EIPC_CHANNELS.ssh)
      .filter(
        ([key]) =>
          key !== "onHostStateChanged" && key !== "onLocalShellEvent",
      )
      .map(([, ch]) => ch);

    expect(expectedInvokeChannels).toHaveLength(59);
    for (const ch of expectedInvokeChannels) {
      expect(
        registeredHandlers.has(ch),
        `Missing IPC handler for ${ch}`,
      ).toBe(true);
    }

    const trustedEvent = { senderFrame: { url: "http://127.0.0.1:5173/" } };
    const untrustedEvent = { senderFrame: { url: "https://evil.example.com/" } };

    // Untrusted origin must be blocked.
    await expect(
      registeredHandlers.get(EIPC_CHANNELS.ssh.listHosts)!(
        untrustedEvent,
        undefined,
      ),
    ).rejects.toThrow(/untrusted origin/i);

    // Zod validation rejects PID <= 1 on signalProcess.
    await expect(
      registeredHandlers.get(EIPC_CHANNELS.ssh.signalProcess)!(trustedEvent, {
        hostId: "h-1",
        pid: 1,
        signal: "SIGKILL",
      }),
    ).rejects.toThrow();
    expect(signalProcessSpy).not.toHaveBeenCalled();

    // Zod validation rejects port > 65535 on saveHost.
    await expect(
      registeredHandlers.get(EIPC_CHANNELS.ssh.saveHost)!(trustedEvent, {
        title: "bad",
        host: "10.0.0.1",
        port: 70000,
        username: "root",
      }),
    ).rejects.toThrow();
    expect(saveHostSpy).not.toHaveBeenCalled();

    // Valid payloads pass Zod and invoke target service.
    await registeredHandlers.get(EIPC_CHANNELS.ssh.signalProcess)!(
      trustedEvent,
      {
        hostId: "h-1",
        pid: 4242,
        signal: "SIGTERM",
      },
    );
    expect(signalProcessSpy).toHaveBeenCalledWith({
      hostId: "h-1",
      pid: 4242,
      signal: "SIGTERM",
      useSudo: false,
    });

    await registeredHandlers.get(EIPC_CHANNELS.ssh.syncCoworkContext)!(
      trustedEvent,
      {
        hostId: "h-1",
        hostAlias: "prod-api",
        envTag: "prod",
      },
    );
    expect(syncCtxSpy).toHaveBeenCalledWith({
      hostId: "h-1",
      hostAlias: "prod-api",
      envTag: "prod",
    });
  });

  it("dispatches Go dialer { hostId, status, statusMessage } and config { reason: ssh_config_rescan } without wiping state on error", async () => {
    const ts = "2026-12-15T12:30:00.000Z";
    expect(
      normalizeSshHostStateEvent(
        { reason: "ssh_config_rescan", added: 1, updated: 0, deleted: 0 },
        ts,
      ),
    ).toEqual({ type: "hosts.reloaded", hosts: [], timestamp: ts });
    expect(
      normalizeSshHostStateEvent(
        { hostId: "h-1", status: "connected", statusMessage: "ready" },
        ts,
      ),
    ).toEqual({ type: "hosts.reloaded", hosts: [], timestamp: ts });

    const mockHost = {
      id: "h-1",
      title: "prod-api",
      host: "10.0.1.10",
      port: 22,
      username: "ops",
      authType: "agent" as const,
      hasSecret: false,
      hasPassphrase: false,
      envTag: "prod" as const,
      source: "manual" as const,
      favorite: false,
      connectCount: 1,
      proxyJumpChain: [],
      disableProxy: false,
      forwardAgent: false,
      verifyHostKey: true,
      options: {},
      note: "",
      status: "disconnected" as const,
    };
    const mockSources = [
      {
        id: "src-1",
        path: "~/.ssh/config",
        kind: "default" as const,
        enabled: true,
        hostCount: 1,
      },
    ];

    const emitted: unknown[] = [];
    // 1. Go dialer status payload -> resolves to host.status with updated status + statusMessage
    await dispatchNormalizedSshBusEvent(
      { hostId: "h-1", status: "connected", statusMessage: "ok" },
      ts,
      {
        connected: true,
        listHosts: async () => [mockHost],
        listConfigSources: async () => mockSources,
        emit: (ev) => emitted.push(ev),
      },
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      type: "host.status",
      host: { id: "h-1", status: "connected", statusMessage: "ok" },
      timestamp: ts,
    });

    // 2. Go ssh_config_rescan -> emits both hosts.reloaded AND sources.updated
    emitted.length = 0;
    await dispatchNormalizedSshBusEvent(
      { reason: "ssh_config_rescan", added: 1, updated: 0, deleted: 0 },
      ts,
      {
        connected: true,
        listHosts: async () => [mockHost],
        listConfigSources: async () => mockSources,
        emit: (ev) => emitted.push(ev),
      },
    );
    expect(emitted).toEqual([
      { type: "hosts.reloaded", hosts: [mockHost], timestamp: ts },
      { type: "sources.updated", sources: mockSources, timestamp: ts },
    ]);

    // 3. listHosts rejection must NOT emit empty hosts: [] (never wipes renderer store!)
    emitted.length = 0;
    await dispatchNormalizedSshBusEvent(
      { reason: "ssh_config_rescan", added: 1, updated: 0, deleted: 0 },
      ts,
      {
        connected: true,
        listHosts: async () => {
          throw new Error("daemon restarting");
        },
        listConfigSources: async () => {
          throw new Error("daemon restarting");
        },
        emit: (ev) => emitted.push(ev),
      },
    );
    expect(emitted).toEqual([]);
  });

  it("normalizes testConnection error.message from Go error / errorMessage fallback fields", async () => {
    const transport: SshDaemonTransport = {
      isConnected: () => true,
      requestJson: vi.fn(async () => ({
        ok: false,
        error: {
          code: "AUTH_FAILED",
          error: "ssh: unable to authenticate",
          retryable: false,
        },
      })) as unknown as SshDaemonTransport["requestJson"],
    };
    const client = new SshDaemonClient(transport);
    const res = await client.testConnection({ hostId: "h-1" });
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("AUTH_FAILED");
    expect(res.error?.message).toBe("ssh: unable to authenticate");
  });
});

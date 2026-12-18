// @vitest-environment jsdom
import type { SshHostSummary } from "@navis/ipc-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navisToast } from "../lib/feedback/toast";
import { sshWsClient } from "../lib/sshWsClient";
import { useAppStore } from "./useAppStore";
import {
  parseQuickConnectExpr,
  resetSshStoreForTests,
  useSshStore,
} from "./useSshStore";

function makeHost(overrides: Partial<SshHostSummary> = {}): SshHostSummary {
  return {
    id: "host-1",
    groupId: null,
    source: "manual",
    title: "prod-api-01",
    host: "10.0.1.10",
    port: 22,
    username: "ops",
    authType: "private_key",
    hasSecret: true,
    hasPassphrase: false,
    proxyJumpChain: [],
    disableProxy: false,
    forwardAgent: false,
    verifyHostKey: true,
    envTag: "prod",
    favorite: false,
    options: {},
    note: "",
    status: "disconnected",
    connectCount: 0,
    ...overrides,
  };
}

describe("parseQuickConnectExpr", () => {
  it("parses ssh user@host, -p port, user@host:port, IPv6, and bare user@host", () => {
    expect(parseQuickConnectExpr("ssh root@10.0.1.10")).toEqual({
      host: "10.0.1.10",
      port: 22,
      username: "root",
      raw: "ssh root@10.0.1.10",
    });

    expect(parseQuickConnectExpr("ssh -p 2222 deploy@prod.example.com")).toEqual({
      host: "prod.example.com",
      port: 2222,
      username: "deploy",
      raw: "ssh -p 2222 deploy@prod.example.com",
    });

    expect(parseQuickConnectExpr("ssh -l ops -p2200 [2001:db8::1]")).toEqual({
      host: "2001:db8::1",
      port: 2200,
      username: "ops",
      raw: "ssh -l ops -p2200 [2001:db8::1]",
    });

    expect(parseQuickConnectExpr("admin@192.168.1.5:22022")).toEqual({
      host: "192.168.1.5",
      port: 22022,
      username: "admin",
      raw: "admin@192.168.1.5:22022",
    });

    expect(parseQuickConnectExpr("ssh prod-api-01")).toEqual({
      host: "prod-api-01",
      port: 22,
      raw: "ssh prod-api-01",
    });
  });

  it("rejects plain filter strings, invalid ports, and malformed targets", () => {
    expect(parseQuickConnectExpr("")).toBeNull();
    expect(parseQuickConnectExpr("prod-api")).toBeNull();
    expect(parseQuickConnectExpr("ssh -p 70000 root@10.0.0.1")).toBeNull();
    expect(parseQuickConnectExpr("ssh -p abc root@10.0.0.1")).toBeNull();
    expect(parseQuickConnectExpr("@10.0.0.1")).toBeNull();
    expect(parseQuickConnectExpr("ssh root@[2001:db8::1")).toBeNull();
  });
});

describe("useSshStore", () => {
  let origNavis: unknown;

  beforeEach(() => {
    origNavis = (window as unknown as { navis?: unknown }).navis;
    window.localStorage.clear();
    navisToast.dismiss();
    resetSshStoreForTests();
  });

  afterEach(() => {
    navisToast.dismiss();
    resetSshStoreForTests();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    vi.restoreAllMocks();
  });

  it("performs host CRUD and surfaces structured parseSshError toasts on failures", async () => {
    const successSpy = vi.spyOn(navisToast, "success");
    const errorSpy = vi.spyOn(navisToast, "error");
    const createdHost = makeHost({ id: "host-new", title: "staging-web" });
    const saveHost = vi
      .fn()
      .mockResolvedValueOnce(createdHost)
      .mockRejectedValueOnce(
        new Error(
          'Error invoking remote method \'$eipc_message$_navis.ssh_$_saveHost\': NAVIS_SSH_ERR:{"code":"VAULT_LOCKED","httpStatus":423,"message":"DEK not unlocked","retryable":true}',
        ),
      );
    const deleteHost = vi.fn(async () => ({ ok: true }));

    (window as unknown as { navis: unknown }).navis = {
      ssh: {
        listHosts: vi.fn(async () => []),
        listGroups: vi.fn(async () => []),
        listIdentities: vi.fn(async () => []),
        listKnownHosts: vi.fn(async () => []),
        listSshConfigSources: vi.fn(async () => []),
        saveHost,
        deleteHost,
        onHostStateChanged: vi.fn(() => () => undefined),
      },
    };

    const okRes = await useSshStore.getState().saveHost({
      title: "staging-web",
      host: "10.0.1.10",
      port: 22,
      username: "ops",
      authType: "private_key",
    });
    expect(okRes.ok).toBe(true);
    expect(useSshStore.getState().hosts).toHaveLength(1);
    expect(successSpy).toHaveBeenCalledWith(
      "已新增 SSH 主机",
      expect.objectContaining({
        id: "navis:ssh:host:save:host-new",
      }),
    );

    // Failed mutation must emit semantic error toast parsed via parseSshError.
    const errRes = await useSshStore.getState().saveHost({
      title: "locked-host",
      host: "10.0.1.11",
      port: 22,
      username: "ops",
      authType: "password",
      password: "secret",
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.parsedError?.code).toBe("VAULT_LOCKED");
    expect(errorSpy).toHaveBeenCalledWith(
      "保存主机失败",
      expect.objectContaining({
        id: "navis:ssh:host:save:new",
        description: expect.stringContaining("DEK not unlocked"),
      }),
    );

    const delRes = await useSshStore.getState().deleteHost("host-new");
    expect(delRes.ok).toBe(true);
    expect(useSshStore.getState().hosts).toHaveLength(0);
    expect(deleteHost).toHaveBeenCalledWith({ hostId: "host-new" });
  });

  it("opens an existing host or saves & connects a new host on quickConnect", async () => {
    const existing = makeHost({
      id: "host-existing",
      title: "prod-api-01",
      host: "10.0.1.10",
      port: 22,
      username: "ops",
    });
    const newSaved = makeHost({
      id: "host-quick",
      title: "deploy@10.2.0.5:2222",
      host: "10.2.0.5",
      port: 2222,
      username: "deploy",
    });
    const saveHost = vi.fn(async () => newSaved);
    const syncCoworkContext = vi.fn(async () => ({ ok: true }));

    (window as unknown as { navis: unknown }).navis = {
      ssh: {
        saveHost,
        syncCoworkContext,
      },
    };
    useSshStore.setState({ hosts: [existing] });

    // Matches existing host by alias without saving duplicate.
    const hit = await useSshStore.getState().quickConnect("ssh prod-api-01");
    expect(hit.ok).toBe(true);
    expect(hit.data?.host.id).toBe("host-existing");
    expect(useSshStore.getState().workspaceMode).toBe("workspace");
    expect(saveHost).not.toHaveBeenCalled();

    // Unseen address creates a new host and opens its terminal tab.
    const created = await useSshStore
      .getState()
      .quickConnect("ssh -p 2222 deploy@10.2.0.5");
    expect(created.ok).toBe(true);
    expect(created.data?.host.id).toBe("host-quick");
    expect(saveHost).toHaveBeenCalledTimes(1);
    expect(useSshStore.getState().openTabs).toHaveLength(2);
    expect(useSshStore.getState().activeTabId).toBe(created.data?.tab.tabId);
  });

  it("waits for the prompt channel before testing a first-time SSH connection", async () => {
    const testConnection = vi.fn(async () => ({ ok: true }));
    (window as unknown as { navis: unknown }).navis = {
      ssh: { testConnection },
    };
    const connect = vi
      .spyOn(sshWsClient, "ensureConnected")
      .mockResolvedValue(undefined);
    vi.spyOn(sshWsClient, "getState").mockReturnValue("connected");
    const req = {
      host: {
        title: "New host",
        host: "example.org",
        port: 22,
        username: "ops",
        authType: "password" as const,
      },
    };
    const result = useSshStore.getState().testConnection(req);
    expect(connect).toHaveBeenCalledOnce();
    expect(testConnection).not.toHaveBeenCalled();
    expect(await result).toMatchObject({ ok: true });
    expect(testConnection).toHaveBeenCalledWith(req);
  });

  it("fails promptly when the SSH prompt channel cannot connect", async () => {
    const testConnection = vi.fn(async () => ({ ok: true }));
    (window as unknown as { navis: unknown }).navis = {
      ssh: { testConnection },
    };
    vi.spyOn(sshWsClient, "ensureConnected").mockResolvedValue(undefined);
    vi.spyOn(sshWsClient, "getState").mockReturnValue("disconnected");
    const result = await useSshStore.getState().testConnection({ hostId: "h1" });
    expect(result).toMatchObject({
      ok: false,
      parsedError: { code: "DAEMON_DISCONNECTED" },
    });
    expect(testConnection).not.toHaveBeenCalled();
  });

  it("opens a fresh terminal after exit without losing history or duplicating live tabs", () => {
    useSshStore.setState({ hosts: [makeHost({ id: "a" }), makeHost({ id: "b" })] });
    const { openHostTerminal, updateTabState } = useSshStore.getState();
    const a = openHostTerminal("a")!;
    const b = openHostTerminal("b")!;
    updateTabState(a.tabId, { status: "disconnected" });
    updateTabState(b.tabId, { status: "connected" });

    const fresh = openHostTerminal("a")!;
    expect(fresh.status).toBe("connecting");
    expect(fresh.tabId).not.toBe(a.tabId);
    expect(openHostTerminal("a")?.tabId).toBe(fresh.tabId);
    expect(openHostTerminal("b")?.tabId).toBe(b.tabId);
    expect(useSshStore.getState().openTabs).toHaveLength(3);
  });

  it("queues and resolves hostkey and 2FA prompts in FIFO order and forwards to sshWsClient", async () => {
    const decideHostKeySpy = vi
      .spyOn(sshWsClient, "decideHostKey")
      .mockImplementation(() => undefined);
    const replyAuth2faSpy = vi
      .spyOn(sshWsClient, "replyAuth2fa")
      .mockImplementation(() => undefined);
    const listKnownHosts = vi.fn(async () => []);

    (window as unknown as { navis: unknown }).navis = {
      ssh: { listKnownHosts },
    };

    const store = useSshStore.getState();
    store.enqueueHostKeyPrompt({
      promptId: "hk-1",
      hostId: "host-bastion",
      hostPort: "bastion:22",
      keyType: "ssh-ed25519",
      sha256: "SHA256:aaa",
      md5: "aa:bb",
      reason: "first_seen",
    });
    store.enqueueHostKeyPrompt({
      promptId: "hk-2",
      hostId: "host-target",
      hostPort: "10.0.1.10:22",
      keyType: "ssh-ed25519",
      sha256: "SHA256:bbb",
      md5: "cc:dd",
      reason: "changed",
      previousSha256: "SHA256:old",
    });

    expect(useSshStore.getState().pendingHostKeyPrompt?.promptId).toBe("hk-1");
    useSshStore.getState().submitHostKeyDecision("hk-1", "accept_save");
    expect(decideHostKeySpy).toHaveBeenCalledWith("hk-1", "accept_save");
    expect(useSshStore.getState().pendingHostKeyPrompt?.promptId).toBe("hk-2");
    expect(listKnownHosts).toHaveBeenCalledTimes(1);

    useSshStore.getState().submitHostKeyDecision("hk-2", "reject");
    expect(decideHostKeySpy).toHaveBeenCalledWith("hk-2", "reject");
    expect(useSshStore.getState().pendingHostKeyPrompt).toBeNull();

    // 2FA queue
    store.enqueueAuth2faPrompt({
      promptId: "2fa-1",
      hostId: "host-target",
      name: "Duo",
      instruction: "OTP",
      prompts: [{ prompt: "Code:", echo: false }],
    });
    expect(useSshStore.getState().pendingAuth2faPrompt?.promptId).toBe("2fa-1");
    useSshStore.getState().submitAuth2faReply("2fa-1", ["123456"], false);
    expect(replyAuth2faSpy).toHaveBeenCalledWith("2fa-1", ["123456"], false);
    expect(useSshStore.getState().pendingAuth2faPrompt).toBeNull();
  });

  it("persists sshReturnRefBySessionId and restores SSH workspace on returnToSshFromSession", async () => {
    const host = makeHost({ id: "host-1", title: "prod-api-01" });
    useSshStore.setState({ hosts: [host], initialized: true });
    const tab = useSshStore.getState().openHostTerminal("host-1");
    expect(tab).not.toBeNull();

    const selectSessionSpy = vi
      .spyOn(useAppStore.getState(), "selectSession")
      .mockResolvedValue(undefined);

    (window as unknown as { navis: unknown }).navis = {
      ssh: {
        sendToCoworkDiagnosis: vi.fn(async () => ({
          ok: true,
          sessionId: "sess-diag-42",
        })),
        syncCoworkContext: vi.fn(async () => ({ ok: true })),
      },
    };

    const diagRes = await useSshStore.getState().sendToCoworkDiagnosis({
      hostId: "host-1",
      triggerSource: "terminal_error",
      terminalSnippet: "OOM killed",
      includeMetricsSnapshot: true,
    });
    expect(diagRes.ok).toBe(true);
    expect(useAppStore.getState().activeView).toBe("cowork");
    expect(selectSessionSpy).toHaveBeenCalledWith("sess-diag-42");
    expect(
      useSshStore.getState().sshReturnRefBySessionId["sess-diag-42"]?.hostId,
    ).toBe("host-1");

    await useSshStore.getState().returnToSshFromSession("sess-diag-42");
    expect(useAppStore.getState().activeView).toBe("ssh");
    expect(useSshStore.getState().workspaceMode).toBe("workspace");
    expect(useSshStore.getState().activeTabId).toBe(tab!.tabId);
  });
});

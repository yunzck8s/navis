import type { SshHostSummary, SshProcessItem } from "@navis/ipc-contract";
import { describe, expect, it, vi } from "vitest";
import type { CoworkManager } from "../src/main/coworkManager.js";
import type { OpsDaemonClient } from "../src/main/opsDaemonClient.js";
import { SshBridge } from "../src/main/sshBridge.js";

function makeHost(overrides: Partial<SshHostSummary> = {}): SshHostSummary {
  return {
    id: "host-prod-1",
    title: "edge-nginx-01",
    host: "10.0.1.25",
    port: 22,
    username: "ops",
    authType: "agent",
    hasSecret: false,
    hasPassphrase: false,
    envTag: "prod",
    source: "manual",
    favorite: false,
    connectCount: 5,
    proxyJumpChain: [],
    disableProxy: false,
    forwardAgent: false,
    verifyHostKey: true,
    options: {},
    note: "",
    osInfo: {
      name: "Ubuntu",
      version: "24.04",
      kernel: "6.8.0",
      arch: "x86_64",
    },
    latencyMs: 14,
    status: "connected",
    ...overrides,
  };
}

describe("SshBridge.sendToCoworkDiagnosis M4 enrichment", () => {
  it("enriches diagnosis prompt with OS metadata, redacted live top processes, and MCP SOP guidance", async () => {
    const sentMessages: Array<{ sessionId: string; text: string }> = [];
    const processes: SshProcessItem[] = [
      {
        pid: 4210,
        ppid: 1,
        user: "www-data",
        stat: "R",
        cpuPercent: 92.4,
        memPercent: 18.2,
        rssBytes: 512_000_000,
        command: "nginx --api_key=leak-12345",
      },
    ];

    const opsDaemon = {
      onSshStateEvent: () => () => {},
      ssh: {
        listHosts: vi.fn().mockResolvedValue([makeHost()]),
        listProcesses: vi.fn().mockResolvedValue(processes),
        reestablishAll: vi.fn().mockResolvedValue({ ok: true }),
      },
    } as unknown as OpsDaemonClient;

    const cowork = {
      createSession: vi.fn().mockResolvedValue({ id: "cw-diag-1" }),
      getSession: vi.fn().mockResolvedValue(null),
      sendMessage: vi.fn(async (req: { sessionId: string; text: string }) => {
        sentMessages.push(req);
        return { ok: true };
      }),
    } as unknown as CoworkManager;

    const bridge = new SshBridge({
      opsDaemon,
      cowork,
      getMainWindow: () => null,
    });

    const res = await bridge.sendToCoworkDiagnosis({
      hostId: "host-prod-1",
      includeMetricsSnapshot: true,
      terminalSnippet: "Authorization: Bearer super-secret-jwt\nnginx: [emerg] bind() failed",
      triggerSource: "terminal_error",
    });

    expect(res).toEqual({ ok: true, sessionId: "cw-diag-1" });
    expect(sentMessages).toHaveLength(1);
    const body = sentMessages[0].text;
    expect(body).toContain("Ubuntu / 24.04 / kernel 6.8.0 / x86_64");
    expect(body).toContain("connected (14 ms)");
    expect(body).toContain("当前主机 Top 进程快照");
    expect(body).toContain("4210");
    expect(body).toContain("ssh_get_host_metrics");
    expect(body).not.toContain("leak-12345");
    expect(body).not.toContain("super-secret-jwt");
  });

  it("never fails diagnosis when host is unreachable or process listing rejects", async () => {
    const opsDaemon = {
      onSshStateEvent: () => () => {},
      ssh: {
        listHosts: vi
          .fn()
          .mockResolvedValue([makeHost({ status: "unreachable", latencyMs: null })]),
        listProcesses: vi.fn().mockRejectedValue(new Error("connection refused")),
        reestablishAll: vi.fn().mockResolvedValue({ ok: true }),
      },
    } as unknown as OpsDaemonClient;

    const cowork = {
      createSession: vi.fn().mockResolvedValue({ id: "cw-diag-2" }),
      getSession: vi.fn().mockResolvedValue(null),
      sendMessage: vi.fn().mockResolvedValue({ ok: true }),
    } as unknown as CoworkManager;

    const bridge = new SshBridge({
      opsDaemon,
      cowork,
      getMainWindow: () => null,
    });

    const res = await bridge.sendToCoworkDiagnosis({
      hostId: "host-prod-1",
      includeMetricsSnapshot: true,
      triggerSource: "toast_error",
    });

    expect(res).toEqual({ ok: true, sessionId: "cw-diag-2" });
  });
});

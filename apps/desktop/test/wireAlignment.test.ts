import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { K8sClusterStateEvent } from "@navis/ipc-contract";
import { K8sBridge } from "../src/main/k8sBridge.js";
import { normalizeK8sClusterStateEvent } from "../src/main/k8sDaemonClient.js";
import { OpsDaemonClient } from "../src/main/opsDaemonClient.js";
import {
  encodeVmProtoFrame,
  VmClient,
  VmProtoFrameDecoder,
} from "../src/main/vmClient.js";

const tmpDirs: string[] = [];

function mkTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Cross-layer wire alignment (Electron <-> Go ops-daemon & cowork-svc)", () => {
  it("unwraps Go ops-daemon /api/profiles, /api/usage, /api/leases, /api/approvals/:id/decide, and /ws events", async () => {
    const dataDir = mkTemp("navis-ops-wire-");
    const token = "test-daemon-token-123";
    const receivedDecideBodies: Array<Record<string, unknown>> = [];
    const receivedSaveBodies: Array<Record<string, unknown>> = [];
    const receivedMcpLeaseBodies: Array<Record<string, unknown>> = [];
    const revokedLeaseTokens: string[] = [];

    const server = http.createServer((req, res) => {
      if (req.url === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", service: "navis-ops-daemon" }));
        return;
      }
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }

      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};

        if (req.method === "GET" && req.url === "/api/profiles") {
          // Exact Go server.go wire format: { profiles: [...] } with coding-plan & native-cli
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              profiles: [
                {
                  id: "claude-subscription",
                  name: "Claude Subscription (Official CLI /login)",
                  track: "subscription",
                  provider: "anthropic",
                  protocol: "native-cli",
                  baseUrl: "",
                  model: "claude-sonnet-4-20250514",
                  authHeader: "none",
                  hasApiKey: false,
                  enabled: true,
                  metadata: { cli: "claude" },
                },
                {
                  id: "kimi",
                  name: "Kimi (Moonshot)",
                  track: "coding-plan",
                  provider: "kimi",
                  protocol: "anthropic",
                  baseUrl: "https://api.moonshot.cn/anthropic",
                  model: "kimi-k2-thinking",
                  authHeader: "bearer",
                  hasApiKey: true,
                  enabled: true,
                },
                {
                  id: "deepseek",
                  name: "DeepSeek",
                  track: "coding-plan",
                  provider: "deepseek",
                  protocol: "anthropic",
                  baseUrl: "https://api.deepseek.com/anthropic",
                  model: "deepseek-chat",
                  authHeader: "bearer",
                  hasApiKey: true,
                  enabled: true,
                },
                {
                  id: "google-gemini",
                  name: "Google Gemini",
                  track: "api-key",
                  provider: "google",
                  protocol: "google",
                  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
                  model: "gemini-2.5-pro",
                  authHeader: "x-goog-api-key",
                  hasApiKey: true,
                  enabled: true,
                },
              ],
            }),
          );
          return;
        }

        if (req.method === "POST" && req.url === "/api/profiles") {
          receivedSaveBodies.push(body);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ...body,
              apiKey: undefined,
              hasApiKey: Boolean(body.apiKey),
            }),
          );
          return;
        }

        if (req.method === "POST" && req.url === "/api/profiles/deepseek/test") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              track: "coding-plan",
              protocol: "anthropic",
              status: 200,
              latencyMs: 18,
              message: "HTTP 200 from api.deepseek.com",
            }),
          );
          return;
        }

        if (req.method === "POST" && req.url === "/api/profiles/kimi/test") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: false,
              track: "coding-plan",
              protocol: "anthropic",
              status: 401,
              latencyMs: 25,
              message: "HTTP 401 from api.moonshot.cn",
            }),
          );
          return;
        }

        if (req.method === "POST" && req.url === "/api/profiles/claude-subscription/test") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: false,
              track: "subscription",
              protocol: "native-cli",
              latencyMs: 1,
              message:
                "Legacy CLI subscription profile is deprecated; configure an API key or external gateway profile",
            }),
          );
          return;
        }

        if (req.method === "POST" && req.url === "/api/profiles/anthropic-api/test") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: false,
              track: "api-key",
              protocol: "anthropic",
              latencyMs: 1,
              message: "API key is not configured",
            }),
          );
          return;
        }

        if (req.method === "POST" && req.url === "/api/profiles/openrouter/test") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              track: "api-key",
              protocol: "openai-chat",
              status: 404,
              latencyMs: 40,
              message:
                "Endpoint reachable (openrouter.ai returned 404 on /models probe)",
            }),
          );
          return;
        }

        if (req.method === "POST" && req.url === "/api/leases") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              token: "ephemeral-256bit-lease-hex",
              profileId: body.profileId,
              sessionId: body.sessionId,
              proxyPath: `/proxy/${String(body.profileId)}`,
            }),
          );
          return;
        }

        if (req.method === "POST" && req.url === "/api/mcp-leases") {
          receivedMcpLeaseBodies.push(body);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              token: "ephemeral-256bit-mcp-lease-hex",
              sessionId: body.sessionId,
            }),
          );
          return;
        }

        if (req.method === "DELETE" && req.url?.startsWith("/api/leases/")) {
          const tok = decodeURIComponent(req.url.slice("/api/leases/".length));
          revokedLeaseTokens.push(tok);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ revoked: true }));
          return;
        }

        if (req.method === "GET" && req.url === "/api/usage") {
          // Exact Go store.go wire format: totalCostUsd & requestCount
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              totalRequests: 4,
              totalInputTokens: 1200,
              totalOutputTokens: 350,
              totalCostUsd: 0.0142,
              byProfile: [
                {
                  profileId: "deepseek",
                  provider: "deepseek",
                  model: "deepseek-chat",
                  requestCount: 4,
                  inputTokens: 1200,
                  outputTokens: 350,
                  estimatedCostUsd: 0.0142,
                },
              ],
            }),
          );
          return;
        }

        if (req.method === "POST" && req.url === "/api/approvals/apr_42/decide") {
          receivedDecideBodies.push(body);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "apr_42", status: body.decision }));
          return;
        }

        res.writeHead(404);
        res.end();
      });
    });

    const wss = new WebSocketServer({ server, path: "/ws" });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const addrStr =
      typeof address === "object" && address
        ? `127.0.0.1:${address.port}`
        : "127.0.0.1:0";

    const approvalsReceived: Array<{ id: string; toolName: string; riskLevel: string }> = [];
    const client = new OpsDaemonClient(dataDir, {
      onMcpApprovalRequested: (a) =>
        approvalsReceived.push({
          id: a.id,
          toolName: a.toolName,
          riskLevel: a.riskLevel,
        }),
    });

    // Attach client internals to our mock Go server cleanly
    const internal = client as unknown as {
      addr: string | null;
      token: string;
      mcpUrl: string | null;
      connected: boolean;
      connectWebSocket: () => void;
    };
    internal.addr = addrStr;
    internal.token = token;
    internal.mcpUrl = `http://${addrStr}/mcp`;
    internal.connected = true;
    internal.connectWebSocket();

    try {
      const wsConn = await new Promise<import("ws").WebSocket>((resolve) => {
        wss.once("connection", (ws) => resolve(ws));
      });

      const health = await client.healthz();
      expect(health?.status).toBe("ok");

      // 1. GET /api/profiles filters out legacy subscription rows and normalizes google-gemini & coding-plan
      const profiles = await client.listProfiles();
      expect(profiles).toHaveLength(3);
      expect(profiles.find((p) => p.id === "claude-subscription")).toBeUndefined();
      const kimi = profiles.find((p) => p.id === "kimi");
      expect(kimi?.track).toBe("api-key");
      expect(kimi?.codingPlanTag).toBe("Coding Plan");
      const ds = profiles.find((p) => p.id === "deepseek");
      expect(ds?.track).toBe("api-key");
      expect(ds?.codingPlanTag).toBe("Anthropic 兼容");
      expect(ds?.hasApiKey).toBe(true);
      const gemini = profiles.find((p) => p.id === "google-gemini");
      expect(gemini?.protocol).toBe("google");
      expect(gemini?.authHeader).toBe("x-goog-api-key");

      const gwStatus = await client.getGatewayStatus();
      expect(gwStatus).toEqual({
        opsDaemonConnected: true,
        opsDaemonAddr: addrStr,
      });

      // 2. POST /api/profiles sends Go-compatible payload (zero harness)
      await client.saveProfile({
        id: "custom-glm",
        name: "Custom GLM",
        track: "api-key",
        provider: "zhipu",
        protocol: "anthropic",
        baseUrl: "https://open.bigmodel.cn/api/anthropic",
        model: "glm-4.5",
        authHeader: "bearer",
        apiKey: "sk-secret-test",
      });
      expect(receivedSaveBodies).toHaveLength(1);
      expect(receivedSaveBodies[0].apiKey).toBe("sk-secret-test");

      // 3. POST /api/profiles/:id/test maps Go `status` -> `statusCode` and localizes probe copy
      const testRes = await client.testProfile("deepseek");
      expect(testRes.ok).toBe(true);
      expect(testRes.statusCode).toBe(200);
      expect(testRes.message).toContain("连通成功");
      expect(testRes.message).toContain("api.deepseek.com");

      const authFailRes = await client.testProfile("kimi");
      expect(authFailRes.ok).toBe(false);
      expect(authFailRes.statusCode).toBe(401);
      expect(authFailRes.message).toContain("鉴权失败");
      expect(authFailRes.message).toContain("HTTP 401");

      const legacySubTestRes = await client.testProfile("claude-subscription");
      expect(legacySubTestRes.ok).toBe(false);
      expect(legacySubTestRes.message).toContain("已下线");

      const noKeyRes = await client.testProfile("anthropic-api");
      expect(noKeyRes.ok).toBe(false);
      expect(noKeyRes.message).toContain("尚未配置 API 密钥");

      const reach404Res = await client.testProfile("openrouter");
      expect(reach404Res.ok).toBe(true);
      expect(reach404Res.statusCode).toBe(404);
      expect(reach404Res.message).toContain("接口连通成功");
      expect(reach404Res.message).toContain("openrouter.ai");

      // 4. POST /api/leases maps `token` + `proxyPath` and uses leaseToken for mcpToken
      const lease = await client.createProxyLease("sess-1", "deepseek", "local");
      expect(lease?.leaseToken).toBe("ephemeral-256bit-lease-hex");
      expect(lease?.mcpToken).toBe(lease?.leaseToken);
      expect(lease?.mcpToken).not.toBe("master-token");
      expect(lease?.mcpToken).not.toBe(token);
      expect(lease?.proxyBaseUrl).toBe(`http://${addrStr}/proxy/deepseek`);
      expect(lease?.mcpUrl).toBe(`http://${addrStr}/mcp`);

      const vmLease = await client.createProxyLease("sess-1", "deepseek", "vm");
      expect(vmLease?.mcpToken).toBe(vmLease?.leaseToken);
      expect(vmLease?.mcpToken).not.toBe(token);
      expect(vmLease?.mcpUrl).toBe(`http://192.168.127.254:${address && typeof address === "object" ? address.port : 0}/mcp`);

      // 4b. POST /api/mcp-leases issues ephemeral MCP-only lease, and VM never falls back to master token
      expect(client.getBuiltInMcpEndpoint("vm")).toBeNull();
      const mcpLeaseLocal = await client.createMcpLease("sess-sub", "local");
      expect(mcpLeaseLocal?.token).toBe("ephemeral-256bit-mcp-lease-hex");
      expect(mcpLeaseLocal?.token).not.toBe(token);
      expect(mcpLeaseLocal?.url).toBe(`http://${addrStr}/mcp`);

      const mcpLeaseVm = await client.createMcpLease("sess-sub", "vm");
      expect(mcpLeaseVm?.token).toBe("ephemeral-256bit-mcp-lease-hex");
      expect(mcpLeaseVm?.token).not.toBe(token);
      expect(mcpLeaseVm?.url).toBe(`http://192.168.127.254:${address && typeof address === "object" ? address.port : 0}/mcp`);
      expect(receivedMcpLeaseBodies).toEqual([
        { sessionId: "sess-sub" },
        { sessionId: "sess-sub" },
      ]);
      expect(await client.revokeLease("ephemeral-256bit-mcp-lease-hex")).toBe(true);
      expect(revokedLeaseTokens).toContain("ephemeral-256bit-mcp-lease-hex");

      // 5. GET /api/usage maps `totalCostUsd` + `requestCount`
      const usage = await client.getUsageSummary();
      expect(usage.totalRequests).toBe(4);
      expect(usage.totalEstimatedCostUsd).toBeCloseTo(0.0142, 6);
      expect(usage.byProfile).toHaveLength(1);
      expect(usage.byProfile[0].requests).toBe(4);
      expect(usage.byProfile[0].profileName).toBe("DeepSeek");

      // 6. WS approval.requested -> decideMcpApproval preserves allow_always + note
      wsConn.send(
        JSON.stringify({
          type: "approval.requested",
          sessionId: "sess-1",
          payload: {
            id: "apr_42",
            sessionId: "sess-1",
            toolName: "ops_apply_manifest",
            riskLevel: "mutating",
            summary: "Apply test manifest",
            input: { cluster: "dev" },
          },
        }),
      );

      await new Promise((r) => setTimeout(r, 80));
      expect(approvalsReceived).toHaveLength(1);
      expect(approvalsReceived[0]).toEqual({
        id: "apr_42",
        toolName: "ops_apply_manifest",
        riskLevel: "high",
      });

      const decided = await client.decideMcpApproval(
        "apr_42",
        "allow_always",
        "approved by operator",
      );
      expect(decided).toBe(true);
      expect(receivedDecideBodies[0]).toMatchObject({
        decision: "allow_always",
        note: "approved by operator",
      });
    } finally {
      client.stop();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("auto-subscribes to vmproto events, sends shareName+name on mountPath, and reads diagnostics", async () => {
    const dir = mkTemp("navis-vm-wire-");
    const pipePath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\navis-test-wire-${process.pid}-${Date.now()}`
        : path.join(dir, "vm-wire.sock");

    const receivedCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const serverSockets: net.Socket[] = [];

    const srv = net.createServer((sock) => {
      serverSockets.push(sock);
      const decoder = new VmProtoFrameDecoder();
      sock.on("data", (chunk: Buffer) => {
        for (const msg of decoder.push(chunk)) {
          if (!msg.method || msg.id === undefined || msg.id === null) continue;
          const params = msg.params ?? {};
          receivedCalls.push({ method: msg.method, params });

          let result: unknown = {};
          if (msg.method === "subscribeEvents") {
            result = { subscribed: true };
          } else if (msg.method === "diagnostics") {
            result = {
              serviceVersion: "0.1.0",
              platform: "windows/amd64",
              hyperVAvailable: true,
              vmComputeRunning: true,
              vmmsRunning: true,
              bundleReady: false,
              bundleDir: dir,
              vmState: "stopped",
              guestConnected: false,
              actionableHint: "Bundle missing in test",
            };
          } else if (msg.method === "getHostMemory") {
            result = { totalMb: 32768, availableMb: 16384, recommendedVmMb: 4096 };
          } else if (msg.method === "mountPath") {
            result = {
              mounted: true,
              shareName: params.shareName,
              hostPath: params.hostPath,
              guestPath: params.guestPath,
              mode: params.mode,
            };
          } else if (msg.method === "exec") {
            result = {
              exitCode: 0,
              stdout: `ran:${String(params.command)}`,
              stderr: "",
              truncated: false,
              timedOut: false,
              durationMs: 12,
            };
          } else if (msg.method === "fsRead") {
            if (String(params.path).startsWith("/run/navis/9p")) {
              sock.write(
                encodeVmProtoFrame({
                  jsonrpc: "2.0",
                  id: msg.id,
                  error: { code: -32023, message: "path blocked outside /sessions" },
                }),
              );
              continue;
            }
            result = {
              content: "hello from guestd",
              encoding: "utf8",
              sizeBytes: 17,
              truncated: false,
              isDir: false,
              mtimeMs: 1700000000000,
            };
          } else if (msg.method === "fsWrite") {
            result = {
              path: String(params.path),
              bytesWritten: String(params.content ?? "").length,
            };
          }

          sock.write(
            encodeVmProtoFrame({
              jsonrpc: "2.0",
              id: msg.id,
              result,
            }),
          );
        }
      });
    });

    await new Promise<void>((resolve) => srv.listen(pipePath, () => resolve()));

    const receivedEvents: Array<{ method: string; params: Record<string, unknown> }> = [];
    const client = new VmClient({
      pipePath,
      bundleDir: dir,
      stateFilePath: path.join(dir, "vm-state.json"),
      onEvent: (method, params) => receivedEvents.push({ method, params }),
    });

    try {
      const status = await client.getStatus();
      expect(status.serviceConnected).toBe(true);
      expect(status.hypervisorAvailable).toBe(true);
      expect(status.hypervisorDetail).toContain("vmcompute：运行中");
      expect(status.hypervisorDetail).toContain("vmms：运行中");
      expect(status.actionableHint).toContain("自动沙箱托管");
      expect(status.hostMemoryMb).toBe(32768);
      expect(client.isEventsSubscribed).toBe(true);

      // Verify subscribeEvents was the VERY FIRST RPC sent after connecting
      expect(receivedCalls[0].method).toBe("subscribeEvents");

      // Verify mountPath sends BOTH shareName and name
      await client.mountPath("cw-1", {
        id: "mnt-1",
        name: "my-repo",
        hostPath: dir,
        vmPath: "/sessions/cw-1/mnt/my-repo",
        mode: "rw",
        addedAt: new Date().toISOString(),
      });
      const mountCall = receivedCalls.find((c) => c.method === "mountPath");
      expect(mountCall?.params.shareName).toBe("my-repo");
      expect(mountCall?.params.name).toBe("my-repo");

      // Verify new vmproto exec / fsRead / fsWrite RPCs & ErrCodePathBlocked propagation
      const execRes = await client.execInVm({
        sessionId: "cw-1",
        command: "rg",
        args: ["--json", "hello"],
        cwd: "/sessions/cw-1",
        timeoutMs: 15_000,
      });
      expect(execRes.exitCode).toBe(0);
      expect(execRes.stdout).toBe("ran:rg");

      const readRes = await client.fsReadInVm({
        sessionId: "cw-1",
        path: "/sessions/cw-1/mnt/my-repo/README.md",
      });
      expect(readRes.content).toBe("hello from guestd");
      expect(readRes.encoding).toBe("utf8");

      await expect(
        client.fsReadInVm({
          sessionId: "cw-1",
          path: "/run/navis/9p/escape",
        }),
      ).rejects.toThrow(/-32023/);

      const writeRes = await client.fsWriteInVm({
        sessionId: "cw-1",
        path: "/sessions/cw-1/outputs/result.txt",
        content: "done!",
        createDirs: true,
      });
      expect(writeRes).toEqual({
        path: "/sessions/cw-1/outputs/result.txt",
        bytesWritten: 5,
      });

      // Verify server-pushed notification (no id) reaches onEvent
      serverSockets[0]?.write(
        encodeVmProtoFrame({
          jsonrpc: "2.0",
          method: "fs_delete_blocked",
          params: {
            sessionId: "cw-1",
            shareName: "my-repo",
            path: "/sessions/cw-1/mnt/my-repo/README.md",
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 60));
      expect(receivedEvents).toHaveLength(1);
      expect(receivedEvents[0].method).toBe("fs_delete_blocked");
      expect(receivedEvents[0].params.shareName).toBe("my-repo");
    } finally {
      client.dispose();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it("normalizes kubeconfig_sync to clusters.reloaded, calls getK8sPodLogs, maps destructive riskLevel, and auto-captures Pod logs + events in K8sBridge", async () => {
    const fallbackTs = "2026-12-15T12:00:00.000Z";

    // 1. Direct unit checks for normalizeK8sClusterStateEvent
    const reloadedExplicit = normalizeK8sClusterStateEvent(
      {
        type: "clusters.reloaded",
        clusters: [
          {
            id: "c1",
            name: "prod",
            sourcePath: "/home/u/.kube/config",
            sourceType: "default",
            contextName: "prod",
            serverUrl: "https://10.0.0.1:6443",
            status: "access_granted",
            pinned: false,
            keepAlive: false,
            accessibleNamespaces: [],
            customLabels: {},
            skipRulesReview: false,
            insecureSkipVerify: false,
          },
        ],
      },
      fallbackTs,
    );
    expect(reloadedExplicit?.type).toBe("clusters.reloaded");
    if (reloadedExplicit?.type === "clusters.reloaded") {
      expect(reloadedExplicit.clusters).toHaveLength(1);
    }

    const syncWithoutType = normalizeK8sClusterStateEvent(
      {
        reason: "kubeconfig_sync",
        added: ["c-sync"],
        updated: [],
        deleted: ["c-old"],
      },
      fallbackTs,
    );
    expect(syncWithoutType).toEqual({
      type: "clusters.reloaded",
      clusters: [],
      timestamp: fallbackTs,
    });

    const syncWithTypeNoClusters = normalizeK8sClusterStateEvent(
      {
        type: "clusters.reloaded",
        reason: "kubeconfig_sync",
        added: ["c-sync"],
      },
      fallbackTs,
    );
    expect(syncWithTypeNoClusters).toEqual({
      type: "clusters.reloaded",
      clusters: [],
      timestamp: fallbackTs,
    });

    expect(normalizeK8sClusterStateEvent(null, fallbackTs)).toBeNull();
    expect(normalizeK8sClusterStateEvent({}, fallbackTs)).toBeNull();

    // 2. Wire check against mock HTTP + WS server
    const dataDir = mkTemp("navis-k8s-wire-");
    const token = "k8s-wire-token";
    const podLogRequests: Array<Record<string, unknown>> = [];

    const server = http.createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401);
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        const body = bodyText
          ? (JSON.parse(bodyText) as Record<string, unknown>)
          : {};

        if (req.method === "GET" && req.url === "/api/k8s/clusters") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              clusters: [
                {
                  id: "c-sync",
                  name: "synced-cluster",
                  sourcePath: "/home/u/.kube/config",
                  sourceType: "default",
                  contextName: "synced-cluster",
                  serverUrl: "https://127.0.0.1:6443",
                  status: "access_granted",
                  pinned: false,
                  keepAlive: false,
                  accessibleNamespaces: [],
                  customLabels: {},
                  skipRulesReview: false,
                  insecureSkipVerify: false,
                },
              ],
            }),
          );
          return;
        }

        if (
          req.method === "POST" &&
          req.url === "/api/k8s/clusters/c-sync/pods/payments/api-pod/logs"
        ) {
          podLogRequests.push(body);
          res.writeHead(200, { "Content-Type": "application/json" });
          if (body.previous) {
            res.end(
              JSON.stringify({
                entries: [
                  {
                    tsMs: 1700000000000,
                    container: "app",
                    line: "panic: OOMKilled in worker",
                  },
                ],
              }),
            );
          } else {
            res.end(JSON.stringify({ entries: [] }));
          }
          return;
        }

        if (
          req.method === "POST" &&
          req.url === "/api/k8s/clusters/c-sync/resources/get"
        ) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ item: null }));
          return;
        }

        if (
          req.method === "POST" &&
          req.url === "/api/k8s/clusters/c-sync/resources/list"
        ) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              items: [
                {
                  uid: "ev-1",
                  name: "api-pod.17d0",
                  namespace: "payments",
                  kind: "Event",
                  apiVersion: "v1",
                  gvr: "v1/events",
                  creationTimestamp: "2026-12-15T12:00:00Z",
                  labels: {},
                  annotations: {},
                  status: "Warning",
                  summary: {
                    type: "Warning",
                    reason: "BackOff",
                    message: "Back-off restarting failed container",
                    count: 4,
                    involvedObject: "Pod/api-pod",
                    involvedKind: "Pod",
                    involvedName: "api-pod",
                    objectName: "api-pod",
                    lastTimestamp: "2026-12-15T12:00:00Z",
                    lastSeen: "2026-12-15T12:00:00Z",
                  },
                  warnings: ["Back-off restarting failed container"],
                },
              ],
            }),
          );
          return;
        }

        res.writeHead(404);
        res.end();
      });
    });

    const wss = new WebSocketServer({ server, path: "/ws" });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    const address = server.address();
    const addrStr =
      typeof address === "object" && address
        ? `127.0.0.1:${address.port}`
        : "127.0.0.1:0";

    const k8sEvents: K8sClusterStateEvent[] = [];
    const approvals: Array<{ id: string; riskLevel: string }> = [];
    const client = new OpsDaemonClient(dataDir, {
      onK8sStateEvent: (ev) => k8sEvents.push(ev),
      onMcpApprovalRequested: (a) =>
        approvals.push({ id: a.id, riskLevel: a.riskLevel }),
    });

    const internal = client as unknown as {
      addr: string | null;
      token: string;
      connected: boolean;
      connectWebSocket: () => void;
    };
    internal.addr = addrStr;
    internal.token = token;
    internal.connected = true;
    internal.connectWebSocket();

    try {
      const wsConn = await new Promise<import("ws").WebSocket>((resolve) => {
        wss.once("connection", (ws) => resolve(ws));
      });

      // WS kubeconfig_sync -> clusters.reloaded hydrated from /api/k8s/clusters
      wsConn.send(
        JSON.stringify({
          type: "k8s.cluster.state",
          payload: {
            reason: "kubeconfig_sync",
            added: ["c-sync"],
            updated: [],
            deleted: [],
          },
        }),
      );
      // WS destructive approval -> riskLevel: "destructive"
      wsConn.send(
        JSON.stringify({
          type: "approval.requested",
          sessionId: "sess-dest",
          payload: {
            id: "apr_dest",
            sessionId: "sess-dest",
            toolName: "k8s_delete_resource",
            riskLevel: "destructive",
            summary: "Delete Pod",
            input: {},
          },
        }),
      );

      await new Promise((r) => setTimeout(r, 100));
      expect(
        k8sEvents.some(
          (ev) =>
            ev.type === "clusters.reloaded" &&
            ev.clusters.length === 1 &&
            ev.clusters[0].id === "c-sync",
        ),
      ).toBe(true);
      expect(approvals).toContainEqual({
        id: "apr_dest",
        riskLevel: "destructive",
      });

      // Direct getK8sPodLogs HTTP call
      const logsRes = await client.getK8sPodLogs(
        "c-sync",
        "payments",
        "api-pod",
        { container: "app", tailLines: 200, previous: true },
      );
      expect(logsRes.entries).toHaveLength(1);
      expect(logsRes.entries[0].line).toContain("OOMKilled");
      expect(podLogRequests[0]).toEqual({
        container: "app",
        tailLines: 200,
        previous: true,
      });

      // K8sBridge.sendToCoworkDiagnosis auto-fetches Pod logs (with previous fallback) + matches Event
      podLogRequests.length = 0;
      const sentMessages: Array<{ text: string; attachments?: string[] }> = [];
      const bridge = new K8sBridge({
        opsDaemon: client,
        cowork: {
          getSession: () => null,
          createSession: async () => ({
            id: "cw-diag-1",
            title: "Diag",
            profileId: "deepseek",
            model: "deepseek-chat",
            permissionMode: "auto",
            executionMode: "local",
            status: "idle",
            pendingApprovals: 0,
            mountCount: 0,
            outputCount: 0,
            updatedAt: fallbackTs,
            createdAt: fallbackTs,
            workspaceDir: dataDir,
            uploads: [],
            mounts: [],
            outputs: [],
            timeline: [],
          }),
          sendMessage: async (req: {
            sessionId: string;
            text: string;
            attachments?: string[];
          }) => {
            sentMessages.push({ text: req.text, attachments: req.attachments });
            return { ok: true };
          },
        } as unknown as ConstructorParameters<typeof K8sBridge>[0]["cowork"],
        getMainWindow: () => null,
        powerMonitor: {
          on: () => undefined,
          removeListener: () => undefined,
        },
      });

      const diagRes = await bridge.sendToCoworkDiagnosis({
        clusterId: "c-sync",
        kind: "Pod",
        gvr: "v1/pods",
        name: "api-pod",
        namespace: "payments",
        container: "app",
      });
      expect(diagRes).toEqual({ ok: true, sessionId: "cw-diag-1" });
      expect(podLogRequests).toEqual([
        { container: "app", tailLines: 200, previous: false },
        { container: "app", tailLines: 200, previous: true },
      ]);
      expect(sentMessages).toHaveLength(1);
      const diagAttachmentPath = sentMessages[0].attachments?.[0] ?? "";
      expect(diagAttachmentPath).toMatch(
        /^uploads\/\.context\/diag-k8s-[0-9a-f-]+\.json$/,
      );
      expect(sentMessages[0].text).toContain(diagAttachmentPath);
      const diagSnapshotRaw = fs.readFileSync(
        path.join(dataDir, ...diagAttachmentPath.split("/")),
        "utf8",
      );
      expect(diagSnapshotRaw).toContain("panic: OOMKilled in worker");
      expect(diagSnapshotRaw).toContain(
        "[Warning / BackOff] Back-off restarting failed container",
      );
      expect(diagSnapshotRaw).toContain("x4 @ 2026-12-15T12:00:00Z");

      // Trusted root CA PEM export (best-effort, non-fatal when empty or throwing)
      const caClient = new OpsDaemonClient(dataDir);
      const caInternal = caClient as unknown as {
        native: { getTrustedRootCas: () => string[] };
        exportTrustedRootCaBundle: () => string | null;
      };
      caInternal.native = {
        ...caInternal.native,
        getTrustedRootCas: () => [
          "-----BEGIN CERTIFICATE-----\nTESTCA\n-----END CERTIFICATE-----\n",
        ],
      };
      const caPath = caInternal.exportTrustedRootCaBundle();
      expect(caPath).toBe(path.join(dataDir, "trusted-root-cas.pem"));
      expect(fs.readFileSync(caPath!, "utf8")).toContain("TESTCA");

      caInternal.native = {
        ...caInternal.native,
        getTrustedRootCas: () => [],
      };
      expect(caInternal.exportTrustedRootCaBundle()).toBeNull();
      caInternal.native = {
        ...caInternal.native,
        getTrustedRootCas: () => {
          throw new Error("store unavailable");
        },
      };
      expect(caInternal.exportTrustedRootCaBundle()).toBeNull();
    } finally {
      client.stop();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

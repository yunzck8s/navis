import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { createAgentRuntimeWorkerController } from "../src/workers/agentRuntimeWorker.js";
import {
  callNavisOpsMcpTool,
  createNavisOpsMcpClient,
  validateCallToolResult,
} from "../src/workers/pi/piMcpBridge.js";
import { KEYLESS_LOCAL_MODEL_SENTINEL } from "../src/workers/pi/piModelBridge.js";

/* -------------------------------------------------------------------------- */
/*  Live Go Daemon + Local Mock K8s API Server Test Harness                   */
/* -------------------------------------------------------------------------- */

interface DaemonBanner {
  addr: string;
  token: string;
  gatewayAddr?: string;
  mcpUrl: string;
  dataDir: string;
  version: string;
}

interface DaemonBusEvent {
  type: string;
  payload: Record<string, unknown>;
}

interface MockK8sMetrics {
  replicas: number;
  scalePutCount: number;
  scalePutLog: Array<{ replicas: number }>;
}

function startMockK8sServer(): Promise<{
  url: string;
  metrics: MockK8sMetrics;
  close: () => Promise<void>;
}> {
  const metrics: MockK8sMetrics = {
    replicas: 2,
    scalePutCount: 0,
    scalePutLog: [],
  };

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("Content-Type", "application/json");

    const sendJson = (status: number, body: unknown) => {
      res.statusCode = status;
      res.end(JSON.stringify(body));
    };

    if (reqUrl.pathname === "/version") {
      return sendJson(200, { gitVersion: "v1.31.2" });
    }
    if (reqUrl.pathname === "/api") {
      return sendJson(200, { versions: ["v1"] });
    }
    if (reqUrl.pathname === "/api/v1") {
      return sendJson(200, {
        groupVersion: "v1",
        resources: [
          {
            name: "secrets",
            namespaced: true,
            kind: "Secret",
            verbs: ["get", "list"],
          },
          {
            name: "configmaps",
            namespaced: true,
            kind: "ConfigMap",
            verbs: ["get", "list"],
          },
          {
            name: "pods",
            namespaced: true,
            kind: "Pod",
            verbs: ["get", "list"],
          },
          {
            name: "namespaces",
            namespaced: false,
            kind: "Namespace",
            verbs: ["get", "list"],
          },
        ],
      });
    }
    if (reqUrl.pathname === "/apis") {
      return sendJson(200, {
        groups: [
          {
            name: "apps",
            versions: [{ groupVersion: "apps/v1", version: "v1" }],
            preferredVersion: { groupVersion: "apps/v1", version: "v1" },
          },
          {
            name: "apiextensions.k8s.io",
            versions: [
              { groupVersion: "apiextensions.k8s.io/v1", version: "v1" },
            ],
            preferredVersion: {
              groupVersion: "apiextensions.k8s.io/v1",
              version: "v1",
            },
          },
        ],
      });
    }
    if (reqUrl.pathname === "/apis/apps/v1") {
      return sendJson(200, {
        groupVersion: "apps/v1",
        resources: [
          {
            name: "deployments",
            namespaced: true,
            kind: "Deployment",
            verbs: ["get", "list", "patch", "update", "delete"],
          },
        ],
      });
    }
    if (reqUrl.pathname === "/apis/apiextensions.k8s.io/v1") {
      return sendJson(200, {
        groupVersion: "apiextensions.k8s.io/v1",
        resources: [
          {
            name: "customresourcedefinitions",
            namespaced: false,
            kind: "CustomResourceDefinition",
            verbs: ["get", "list"],
          },
        ],
      });
    }
    if (
      reqUrl.pathname ===
        "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews" &&
      req.method === "POST"
    ) {
      return sendJson(200, { status: { allowed: true } });
    }
    if (
      reqUrl.pathname === "/api/v1/namespaces/default/secrets/db-creds" &&
      req.method === "GET"
    ) {
      return sendJson(200, {
        apiVersion: "v1",
        kind: "Secret",
        metadata: {
          name: "db-creds",
          namespace: "default",
          uid: "sec-1",
          annotations: { "safe/ann": "ok" },
        },
        type: "Opaque",
        data: { password: "c3VwZXItc2VjcmV0" },
      });
    }
    if (
      reqUrl.pathname === "/apis/apps/v1/namespaces/default/deployments/web" &&
      req.method === "GET"
    ) {
      return sendJson(200, {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "web", namespace: "default", uid: "dep-1" },
        spec: { replicas: metrics.replicas },
      });
    }
    if (
      reqUrl.pathname ===
      "/apis/apps/v1/namespaces/default/deployments/web/scale"
    ) {
      if (req.method === "GET") {
        return sendJson(200, {
          apiVersion: "autoscaling/v1",
          kind: "Scale",
          metadata: { name: "web", namespace: "default" },
          spec: { replicas: metrics.replicas },
        });
      }
      if (req.method === "PUT") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const parsed = JSON.parse(
            Buffer.concat(chunks).toString("utf8"),
          ) as { spec?: { replicas?: number } };
          const next = parsed.spec?.replicas ?? metrics.replicas;
          metrics.replicas = next;
          metrics.scalePutCount += 1;
          metrics.scalePutLog.push({ replicas: next });
          sendJson(200, parsed);
        });
        return;
      }
    }

    return sendJson(404, {
      apiVersion: "v1",
      kind: "Status",
      status: "Failure",
      reason: "NotFound",
      code: 404,
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        metrics,
        close: () =>
          new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; data: unknown; raw: string }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await res.text();
  let data: unknown = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    // keep raw string
  }
  return { status: res.status, data, raw };
}

function resolveOpsDaemonBinary(): string {
  const repoRoot = path.resolve(process.cwd(), "../..");
  const binName =
    process.platform === "win32"
      ? "navis-ops-daemon.exe"
      : "navis-ops-daemon";
  const binPath = path.join(repoRoot, "services", "bin", binName);
  if (!fs.existsSync(binPath)) {
    throw new Error(`Missing compiled Go ops-daemon binary at ${binPath}`);
  }
  return binPath;
}

describe("Live Integration: Real @earendil-works/pi-mcp@1.10.0 (2026-07-28) <-> Real Go navis-ops-daemon.exe", () => {
  let tmpRoot = "";
  let mockK8s: Awaited<ReturnType<typeof startMockK8sServer>>;
  let daemonProc: ChildProcess | undefined;
  let banner: DaemonBanner;
  let ctrlBaseUrl = "";
  let gwMcpUrl = "";
  let ws: WebSocket | undefined;
  const busEvents: DaemonBusEvent[] = [];
  const busWaiters: Array<(ev: DaemonBusEvent) => void> = [];

  let devAClusterId = "";
  let devBClusterId = "";
  let prodClusterId = "";

  function waitForBusEvent(
    predicate: (ev: DaemonBusEvent) => boolean,
    timeoutMs = 8000,
    startIndex = 0,
  ): Promise<DaemonBusEvent> {
    for (let i = startIndex; i < busEvents.length; i++) {
      if (predicate(busEvents[i]!)) {
        return Promise.resolve(busEvents[i]!);
      }
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = busWaiters.indexOf(onEvent);
        if (idx >= 0) busWaiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for daemon WS event (${timeoutMs}ms)`));
      }, timeoutMs);

      const onEvent = (ev: DaemonBusEvent) => {
        if (!predicate(ev)) return;
        clearTimeout(timer);
        const idx = busWaiters.indexOf(onEvent);
        if (idx >= 0) busWaiters.splice(idx, 1);
        resolve(ev);
      };
      busWaiters.push(onEvent);
    });
  }

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "navis-live-pigo-"));
    const dataDir = path.join(tmpRoot, "data");
    const defaultWsDir = path.join(tmpRoot, "default-ws");
    const fakeHome = path.join(tmpRoot, "home");
    const kubeDir = path.join(fakeHome, ".kube");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(defaultWsDir, { recursive: true });
    fs.mkdirSync(kubeDir, { recursive: true });

    mockK8s = await startMockK8sServer();

    const kubeconfigPath = path.join(kubeDir, "config");
    const kubeYaml = `apiVersion: v1
kind: Config
clusters:
- name: dev-a-c
  cluster:
    server: ${mockK8s.url}
- name: dev-b-c
  cluster:
    server: ${mockK8s.url}
- name: prod-c
  cluster:
    server: ${mockK8s.url}
users:
- name: u
  user:
    token: mock-k8s-tok
contexts:
- name: dev-cluster-a
  context:
    cluster: dev-a-c
    user: u
- name: dev-cluster-b
  context:
    cluster: dev-b-c
    user: u
- name: prod-cluster
  context:
    cluster: prod-c
    user: u
current-context: dev-cluster-a
`;
    fs.writeFileSync(kubeconfigPath, kubeYaml, "utf8");

    const binPath = resolveOpsDaemonBinary();
    daemonProc = spawn(
      binPath,
      [
        "--addr",
        "127.0.0.1:0",
        "--gateway-addr",
        "127.0.0.1:0",
        "--data-dir",
        dataDir,
        "--workspace-dir",
        defaultWsDir,
        "--approval-timeout",
        "30s",
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          KUBECONFIG: kubeconfigPath,
          NO_PROXY: "127.0.0.1,localhost,::1",
        },
      },
    );

    const stderrLines: string[] = [];
    daemonProc.stderr?.on("data", (chunk: Buffer) => {
      stderrLines.push(chunk.toString("utf8"));
    });

    banner = await new Promise<DaemonBanner>((resolve, reject) => {
      const rl = readline.createInterface({ input: daemonProc!.stdout! });
      const timer = setTimeout(() => {
        rl.close();
        reject(
          new Error(
            `Timed out waiting for navis-ops-daemon startup JSON banner. stderr:\n${stderrLines.join("")}`,
          ),
        );
      }, 15_000);

      daemonProc!.once("exit", (code) => {
        clearTimeout(timer);
        rl.close();
        reject(
          new Error(
            `navis-ops-daemon exited early with code ${code}. stderr:\n${stderrLines.join("")}`,
          ),
        );
      });

      rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) return;
        try {
          const parsed = JSON.parse(trimmed) as DaemonBanner;
          if (parsed.addr && parsed.token && parsed.mcpUrl) {
            clearTimeout(timer);
            rl.close();
            resolve(parsed);
          }
        } catch {
          // ignore non-JSON lines
        }
      });
    });

    ctrlBaseUrl = `http://${banner.addr}`;
    gwMcpUrl = banner.gatewayAddr
      ? `http://${banner.gatewayAddr}/mcp`
      : banner.mcpUrl;

    // Connect live WebSocket to observe approval.requested & approval.decided broadcasts
    ws = new WebSocket(
      `ws://${banner.addr}/ws?token=${encodeURIComponent(banner.token)}`,
    );
    await new Promise<void>((resolve, reject) => {
      ws!.once("open", () => resolve());
      ws!.once("error", reject);
    });
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8")) as DaemonBusEvent;
        busEvents.push(msg);
        for (const waiter of [...busWaiters]) {
          waiter(msg);
        }
      } catch {
        // ignore non-JSON frames
      }
    });

    // Discover & connect the 3 K8s clusters from kubeconfig, and label prod-cluster as env=prod!
    const clustersRes = await apiJson(
      ctrlBaseUrl,
      banner.token,
      "GET",
      "/api/k8s/clusters",
    );
    expect(clustersRes.status).toBe(200);
    const clusters = (
      Array.isArray(clustersRes.data)
        ? clustersRes.data
        : ((clustersRes.data as { clusters?: unknown[] }).clusters ?? [])
    ) as Array<{ id: string; contextName?: string; name?: string }>;

    devAClusterId =
      clusters.find(
        (c) =>
          c.contextName === "dev-cluster-a" || c.name === "dev-cluster-a",
      )?.id ?? "";
    devBClusterId =
      clusters.find(
        (c) =>
          c.contextName === "dev-cluster-b" || c.name === "dev-cluster-b",
      )?.id ?? "";
    prodClusterId =
      clusters.find(
        (c) => c.contextName === "prod-cluster" || c.name === "prod-cluster",
      )?.id ?? "";

    expect(devAClusterId).toBeTruthy();
    expect(devBClusterId).toBeTruthy();
    expect(prodClusterId).toBeTruthy();

    for (const cid of [devAClusterId, devBClusterId, prodClusterId]) {
      const conn = await apiJson(
        ctrlBaseUrl,
        banner.token,
        "POST",
        `/api/k8s/clusters/${encodeURIComponent(cid)}/connect`,
      );
      expect(conn.status).toBe(200);
    }

    const prefsRes = await apiJson(
      ctrlBaseUrl,
      banner.token,
      "PUT",
      `/api/k8s/clusters/${encodeURIComponent(prodClusterId)}/prefs`,
      { customLabels: { env: "prod" } },
    );
    expect(prefsRes.status).toBe(200);

    // Seed an enabled API profile so POST /api/leases can issue model + MCP leases!
    const profRes = await apiJson(
      ctrlBaseUrl,
      banner.token,
      "POST",
      "/api/profiles",
      {
        id: "live-prof",
        name: "Live Test Profile",
        track: "api-key",
        provider: "anthropic",
        protocol: "anthropic",
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-4-6",
        authHeader: "x-api-key",
        apiKey: "sk-live-test-fake",
        enabled: true,
      },
    );
    expect(profRes.status).toBe(200);
  }, 30_000);

  afterAll(async () => {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    if (daemonProc && daemonProc.exitCode === null) {
      daemonProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          daemonProc?.kill("SIGKILL");
          resolve();
        }, 3000);
        daemonProc!.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    await mockK8s?.close();
    if (tmpRoot) {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // ignore transient Windows lock
      }
    }
  });

  it("R03: double /api/sessions/identity preserves metadata, fail-closed leases, 403 mismatch, 401 sentinel, and concurrent Explore (RO) + General (RW) over live pi-mcp 2026-07-28", async () => {
    // 1. Fail-closed on missing root session (BOTH /api/leases and /api/mcp-leases -> 404)
    const missingLease = await apiJson(
      ctrlBaseUrl,
      banner.token,
      "POST",
      "/api/leases",
      { profileId: "live-prof", sessionId: "sess-does-not-exist" },
    );
    expect(missingLease.status).toBe(404);

    const missingMcpLease = await apiJson(
      ctrlBaseUrl,
      banner.token,
      "POST",
      "/api/mcp-leases",
      { sessionId: "sess-does-not-exist" },
    );
    expect(missingMcpLease.status).toBe(404);

    // 2. Fail-closed on empty workspaceDir session (BOTH /api/leases and /api/mcp-leases -> 400)
    await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/sessions", {
      id: "sess-empty-ws",
      title: "Empty WS",
      workspaceDir: "",
    });
    expect(
      (
        await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/leases", {
          profileId: "live-prof",
          sessionId: "sess-empty-ws",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/mcp-leases", {
          sessionId: "sess-empty-ws",
        })
      ).status,
    ).toBe(400);

    // 3. Keyless sentinel token rejected client-side by createNavisOpsMcpClient AND server-side (401) at /mcp!
    await expect(
      createNavisOpsMcpClient({
        mcpUrl: gwMcpUrl,
        mcpLeaseToken: KEYLESS_LOCAL_MODEL_SENTINEL,
        taskScope: "sess-any:sub",
      }),
    ).rejects.toThrow(/Refusing to connect \/mcp/);

    const sentinelHttpRes = await fetch(gwMcpUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${KEYLESS_LOCAL_MODEL_SENTINEL}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    expect(sentinelHttpRes.status).toBe(401);

    // 4. POST /api/sessions/identity double registration preserves all existing metadata!
    const parentWs = path.join(tmpRoot, "ws-parent-r03");
    fs.mkdirSync(parentWs, { recursive: true });
    fs.writeFileSync(
      path.join(parentWs, "shared-context.txt"),
      "LIVE_PARENT_WORKSPACE_OK",
      "utf8",
    );

    const createParent = await apiJson(
      ctrlBaseUrl,
      banner.token,
      "POST",
      "/api/sessions",
      {
        id: "sess-live-r03",
        title: "Custom Preserved Title",
        harness: "pi",
        profileId: "live-prof",
        model: "claude-sonnet-4-6",
        workspaceDir: parentWs,
        sandboxMode: "local",
        permissionMode: "ask",
        status: "running",
        mountsJson: [{ hostPath: "/work", mode: "rw" }],
        readOnly: false,
      },
    );
    expect(createParent.status).toBe(200);

    for (let i = 0; i < 2; i++) {
      const idRes = await apiJson(
        ctrlBaseUrl,
        banner.token,
        "POST",
        "/api/sessions/identity",
        {
          id: "sess-live-r03",
          workspaceDir: parentWs,
          readOnly: false,
        },
      );
      expect(idRes.status).toBe(200);
    }

    const parentGet = await apiJson(
      ctrlBaseUrl,
      banner.token,
      "GET",
      "/api/sessions/sess-live-r03",
    );
    expect(parentGet.status).toBe(200);
    expect(parentGet.data).toMatchObject({
      id: "sess-live-r03",
      title: "Custom Preserved Title",
      model: "claude-sonnet-4-6",
      profileId: "live-prof",
      permissionMode: "ask",
      readOnly: false,
    });

    // 5. Mint Explore (readOnly: true via /api/mcp-leases) and General (readOnly: false via /api/leases)
    const exploreLeaseRes = await apiJson(
      ctrlBaseUrl,
      banner.token,
      "POST",
      "/api/mcp-leases",
      {
        sessionId: "sess-live-r03",
        taskScope: "sess-live-r03:explore",
        readOnly: true,
      },
    );
    expect(exploreLeaseRes.status).toBe(200);
    const exploreLease = exploreLeaseRes.data as {
      token: string;
      workspaceSessionId: string;
      taskScope: string;
      readOnly: boolean;
    };
    expect(exploreLease.readOnly).toBe(true);

    const generalLeaseRes = await apiJson(
      ctrlBaseUrl,
      banner.token,
      "POST",
      "/api/leases",
      {
        profileId: "live-prof",
        sessionId: "sess-live-r03",
        taskScope: "sess-live-r03:general",
        readOnly: false,
      },
    );
    expect(generalLeaseRes.status).toBe(200);
    const generalLease = generalLeaseRes.data as {
      token: string;
      workspaceSessionId: string;
      taskScope: string;
      readOnly?: boolean;
    };
    expect(Boolean(generalLease.readOnly)).toBe(false);

    // 6. Mismatched X-Navis-Session-Id header rejected with HTTP 403!
    const mismatchRes = await fetch(gwMcpUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${exploreLease.token}`,
        "X-Navis-Session-Id": "sess-hijack-wrong",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    expect(mismatchRes.status).toBe(403);

    // 7. Connect REAL @earendil-works/pi-mcp@1.10.0 clients locked to 2026-07-28 for BOTH Explore & General!
    const exploreClient = await createNavisOpsMcpClient({
      mcpUrl: gwMcpUrl,
      mcpLeaseToken: exploreLease.token,
      taskScope: exploreLease.taskScope,
      workspaceSessionId: exploreLease.workspaceSessionId,
    });
    const generalClient = await createNavisOpsMcpClient({
      mcpUrl: gwMcpUrl,
      mcpLeaseToken: generalLease.token,
      taskScope: generalLease.taskScope,
      workspaceSessionId: generalLease.workspaceSessionId,
    });

    try {
      expect(exploreClient.protocolVersion).toBe("2026-07-28");
      expect(generalClient.protocolVersion).toBe("2026-07-28");

      // Explore safely reads parent workspace file & redacted secret
      const readWsRes = await callNavisOpsMcpTool({
        client: exploreClient,
        toolName: "navis_read_context",
        args: { path: "shared-context.txt" },
        toolCallId: "tc-exp-ws",
        taskScope: exploreLease.taskScope,
      });
      expect(JSON.stringify(readWsRes)).toContain("LIVE_PARENT_WORKSPACE_OK");

      const redactedSecRes = await callNavisOpsMcpTool({
        client: exploreClient,
        toolName: "k8s_get_resource",
        args: {
          clusterId: devAClusterId,
          gvr: "v1/secrets",
          namespace: "default",
          name: "db-creds",
        },
        toolCallId: "tc-exp-sec-ro",
        taskScope: exploreLease.taskScope,
      });
      expect(JSON.stringify(redactedSecRes)).toContain("[REDACTED]");

      // Concurrent: Explore escalates secret read (BLOCKED, 0 approval cards!) while General runs k8s_scale (normal approval!)
      const wsStartIdx = busEvents.length;
      const exploreEscalationPromise = callNavisOpsMcpTool({
        client: exploreClient,
        toolName: "k8s_get_resource",
        args: {
          clusterId: devAClusterId,
          gvr: "v1/secrets",
          namespace: "default",
          name: "db-creds",
          includeSecretValues: true,
        },
        toolCallId: "tc-exp-escalate",
        taskScope: exploreLease.taskScope,
      });

      const generalScalePromise = callNavisOpsMcpTool({
        client: generalClient,
        toolName: "k8s_scale",
        args: {
          clusterId: devAClusterId,
          namespace: "default",
          name: "web",
          replicas: 3,
        },
        toolCallId: "tc-gen-scale",
        taskScope: generalLease.taskScope,
      });

      // Explore escalation returns isError / read-only blocked without leaking secret or opening approval card
      const expEscResult = await exploreEscalationPromise.catch((err) => ({
        isError: true,
        content: [{ type: "text", text: String(err) }],
      }));
      const expEscText = JSON.stringify(expEscResult);
      expect(expEscText.toLowerCase()).toContain("read-only");
      expect(expEscText).not.toContain("c3VwZXItc2VjcmV0");

      // General receives normal approval.requested bound to parent workspace session ID!
      const genApprovalEv = await waitForBusEvent(
        (ev) =>
          ev.type === "approval.requested" &&
          ev.payload.toolCallId === "tc-gen-scale",
        8000,
        wsStartIdx,
      );
      expect(genApprovalEv.payload.sessionId).toBe("sess-live-r03");
      expect(genApprovalEv.payload.taskScope).toBe("sess-live-r03:general");

      // Assert Explore NEVER produced any approval.requested event!
      const exploreApprovals = busEvents
        .slice(wsStartIdx)
        .filter(
          (ev) =>
            ev.type === "approval.requested" &&
            ev.payload.taskScope === "sess-live-r03:explore",
        );
      expect(exploreApprovals).toHaveLength(0);

      // Approve General's scale -> succeeds!
      const decRes = await apiJson(
        ctrlBaseUrl,
        banner.token,
        "POST",
        `/api/approvals/${String(genApprovalEv.payload.id)}/decide`,
        { decision: "allow" },
      );
      expect(decRes.status).toBe(200);
      const genScaleResult = await generalScalePromise;
      expect(genScaleResult.isError).not.toBe(true);

      // Parent session readOnly remains FALSE (not mutated by Explore child!)
      const parentAfter = await apiJson(
        ctrlBaseUrl,
        banner.token,
        "GET",
        "/api/sessions/sess-live-r03",
      );
      expect((parentAfter.data as { readOnly: boolean }).readOnly).toBe(false);
    } finally {
      await exploreClient.close();
      await generalClient.close();
    }
  }, 20_000);

  it("R07: two concurrent same-tool (toolCallId='call_1') approvals with distinct internal invocationIds, aborting A cancels only A while B approves & executes once, and duplicate active invocationId is rejected", async () => {
    // Also unit-check strict validateCallToolResult rejections (R07)
    expect(() =>
      validateCallToolResult(
        { content: [{ type: "image", data: "   ", mimeType: "image/png" }] },
        "t",
      ),
    ).toThrow(/non-empty string data/);
    expect(() =>
      validateCallToolResult(
        { content: [{ type: "audio", data: "AQID", mimeType: "" }] },
        "t",
      ),
    ).toThrow(/non-empty mimeType/);
    expect(() =>
      validateCallToolResult({ content: [{ type: "unknown_block" }] }, "t"),
    ).toThrow(/unsupported content block/);

    const wsDir = path.join(tmpRoot, "ws-r07");
    fs.mkdirSync(wsDir, { recursive: true });
    await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/sessions/identity", {
      id: "sess-live-r07",
      workspaceDir: wsDir,
      readOnly: false,
    });

    const leaseA = (
      await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/mcp-leases", {
        sessionId: "sess-live-r07",
        taskScope: "sess-live-r07:sub-A",
        readOnly: false,
      })
    ).data as { token: string; taskScope: string; workspaceSessionId: string };
    const leaseB = (
      await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/mcp-leases", {
        sessionId: "sess-live-r07",
        taskScope: "sess-live-r07:sub-B",
        readOnly: false,
      })
    ).data as { token: string; taskScope: string; workspaceSessionId: string };

    const clientA = await createNavisOpsMcpClient({
      mcpUrl: gwMcpUrl,
      mcpLeaseToken: leaseA.token,
      taskScope: leaseA.taskScope,
      workspaceSessionId: leaseA.workspaceSessionId,
    });
    const clientB = await createNavisOpsMcpClient({
      mcpUrl: gwMcpUrl,
      mcpLeaseToken: leaseB.token,
      taskScope: leaseB.taskScope,
      workspaceSessionId: leaseB.workspaceSessionId,
    });

    try {
      const putsBefore = mockK8s.metrics.scalePutCount;
      const wsStartIdx = busEvents.length;
      const acA = new AbortController();
      let invIdA = "";
      let invIdB = "";
      let fallbackCancelCount = 0;

      const callA = callNavisOpsMcpTool({
        client: clientA,
        toolName: "k8s_scale",
        args: {
          clusterId: devBClusterId,
          namespace: "default",
          name: "web",
          replicas: 4,
        },
        toolCallId: "call_1",
        taskScope: leaseA.taskScope,
        signal: acA.signal,
        onInvocationStarted: (id) => {
          invIdA = id;
        },
        onAbortFallbackCancel: (target) => {
          fallbackCancelCount += 1;
          void apiJson(
            ctrlBaseUrl,
            banner.token,
            "POST",
            "/api/approvals/cancel-by-invocation",
            {
              taskScope: target.taskScope,
              invocationId: target.invocationId,
              token: leaseA.token,
              reason: "pi abort fallback",
            },
          );
        },
      });

      const aprA = await waitForBusEvent(
        (ev) =>
          ev.type === "approval.requested" &&
          ev.payload.taskScope === leaseA.taskScope &&
          ev.payload.toolCallId === "call_1",
        8000,
        wsStartIdx,
      );

      const callB = callNavisOpsMcpTool({
        client: clientB,
        toolName: "k8s_scale",
        args: {
          clusterId: devBClusterId,
          namespace: "default",
          name: "web",
          replicas: 5,
        },
        toolCallId: "call_1", // IDENTICAL toolCallId as A!
        taskScope: leaseB.taskScope,
        onInvocationStarted: (id) => {
          invIdB = id;
        },
      });

      const aprB = await waitForBusEvent(
        (ev) =>
          ev.type === "approval.requested" &&
          ev.payload.taskScope === leaseB.taskScope &&
          ev.payload.toolCallId === "call_1",
        8000,
        wsStartIdx,
      );

      // Distinct internal invocationIds extracted by Go receiving middleware!
      expect(invIdA).toBeTruthy();
      expect(invIdB).toBeTruthy();
      expect(invIdA).not.toBe(invIdB);
      expect(aprA.payload.invocationId).toBe(invIdA);
      expect(aprB.payload.invocationId).toBe(invIdB);

      // Duplicate active invocationId on sub-B MUST be rejected with ErrDuplicateInvocationID (without overwriting B)!
      const dupResult = await clientB
        .request<unknown>("tools/call", {
          name: "k8s_scale",
          arguments: {
            clusterId: devBClusterId,
            namespace: "default",
            name: "web",
            replicas: 9,
          },
          _meta: {
            navisInvocationId: invIdB,
            navisToolCallId: "call_dup",
          },
        })
        .catch((err) => ({ isError: true, error: String(err) }));
      expect(JSON.stringify(dupResult).toLowerCase()).toMatch(
        /duplicate|already active|invocation/,
      );

      // Abort A via Pi AbortSignal (2026-07-28 HTTP POST abort + cancel-by-invocation fallback)!
      acA.abort();
      await expect(callA).rejects.toThrow();
      expect(fallbackCancelCount).toBe(1);

      const decidedA = await waitForBusEvent(
        (ev) =>
          ev.type === "approval.decided" &&
          ev.payload.approvalId === aprA.payload.id,
        8000,
        wsStartIdx,
      );
      expect(decidedA.payload.outcome).toBe("cancelled");
      expect(decidedA.payload.invocationId).toBe(invIdA);

      // Wait briefly to confirm strictly 1 decided event for A and 0 decided events for B yet!
      await new Promise((r) => setTimeout(r, 150));
      const decidedAEvents = busEvents
        .slice(wsStartIdx)
        .filter(
          (ev) =>
            ev.type === "approval.decided" &&
            ev.payload.approvalId === aprA.payload.id,
        );
      expect(decidedAEvents).toHaveLength(1);

      const decidedBBeforeApprove = busEvents
        .slice(wsStartIdx)
        .filter(
          (ev) =>
            ev.type === "approval.decided" &&
            ev.payload.approvalId === aprB.payload.id,
        );
      expect(decidedBBeforeApprove).toHaveLength(0);

      // Now approve B -> B completes & executes strictly ONCE!
      const allowB = await apiJson(
        ctrlBaseUrl,
        banner.token,
        "POST",
        `/api/approvals/${String(aprB.payload.id)}/decide`,
        { decision: "allow" },
      );
      expect(allowB.status).toBe(200);
      const resB = await callB;
      expect(resB.isError).not.toBe(true);
      expect(mockK8s.metrics.scalePutCount - putsBefore).toBe(1);
      expect(mockK8s.metrics.replicas).toBe(5);
    } finally {
      await clientA.close();
      await clientB.close();
    }
  }, 20_000);

  it("D2/D3: followMain tasks use scoped model and MCP leases, run isolated tools, and cancel only their own approval", async () => {
    const sessionId = "sess-live-subagents";
    const workspaceDir = path.join(tmpRoot, sessionId);
    fs.mkdirSync(workspaceDir);
    fs.writeFileSync(path.join(workspaceDir, "shared.txt"), "child-readable");
    await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/sessions/identity", {
      id: sessionId,
      workspaceDir,
      readOnly: false,
    });
    const issueMcp = async (taskScope: string, readOnly: boolean) => {
      const res = await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/mcp-leases", {
        sessionId, taskScope, readOnly,
      });
      if (res.status !== 200) throw new Error("MCP lease failed");
      return { url: gwMcpUrl, token: (res.data as { token: string }).token };
    };
    const endpoint = {
      profileId: "profile",
      model: "faux-model",
      provider: "anthropic",
      protocol: "anthropic" as const,
      proxyBaseUrl: "http://127.0.0.1:1",
      leaseToken: "parent-model",
    };
    const modelRequests: Record<string, unknown>[] = [];
    const revocations = new Map<string, string[]>();
    const mcpIssued = new Map<string, string>();
    const cancelled: Record<string, unknown>[] = [];
    let failMcp = false;
    async function rpc(method: string, p: Record<string, unknown>) {
      const scope = String(p.taskScope);
      switch (method) {
        case "acquire_model_lease":
          modelRequests.push(p);
          return { ...endpoint, leaseToken: `model:${scope}` };
        case "acquire_mcp_lease": {
          if (failMcp) throw new Error("MCP issuance rejected");
          const lease = await issueMcp(scope, Boolean(p.readOnly));
          mcpIssued.set(scope, lease.token);
          return lease;
        }
        case "revoke_task_scope_leases":
          revocations.set(scope, p.tokens as string[]);
          return { ok: true };
        case "cancel_mcp_approval_by_invocation":
          cancelled.push(p);
          return (await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/approvals/cancel-by-invocation", p)).data;
        default:
          throw new Error(`Unexpected RPC: ${method}`);
      }
    }
    const faux = fauxProvider({
      provider: "faux-child",
      api: "faux-child-api",
      models: [{ id: endpoint.model, contextWindow: 128000, maxTokens: 4096 }],
    });
    const controller = createAgentRuntimeWorkerController({
      postMessage(msg) {
        if (msg.type !== "host_rpc_request") return;
        const respond = (payload: { result?: unknown; error?: string }) =>
          controller.handleMessage({ type: "host_rpc_response", requestId: msg.requestId, ...payload });
        void rpc(msg.method, msg.params ?? {}).then(
          (result) => respond({ result }),
          (err) => respond({ error: String(err) }),
        );
      },
    }, {
      piOptions: {
        ephemeralAgentDir: path.join(tmpRoot, "subagent-pi"),
        configureModelRuntime: async (manager) => {
          const runtime = manager.getRuntime();
          runtime.registerNativeProvider(faux.provider);
          await runtime.setRuntimeApiKey("faux-child", "test");
          return runtime.getPhysicalModel("faux-child", endpoint.model)!;
        },
      },
    });
    const acA = new AbortController();
    const acB = new AbortController();
    try {
      await controller.handleMessage({
        type: "start_or_update_session",
        sessionId, workspaceDir, endpoint,
        executionMode: "local",
        mounts: [], hideGlobs: [], permissionMode: "auto",
        thinkingEnabled: false, thinkingEffort: "off",
        systemPrompt: "Local test", skillsPrompt: "",
        agentModelConfig: {
          subagentDefault: { followMain: true },
          enableRoleOverrides: false, roleOverrides: {},
        },
        mcpConfig: {
          navisMcp: await issueMcp(sessionId, false),
          internalHostServers: [], externalMcpServers: [],
        },
      });
      const task = controller.getSession(sessionId)!.getAgentSession()!.getToolDefinition("task")!;
      const run = (id: string, role: string, signal?: AbortSignal) =>
        task.execute(id, { role, prompt: id, description: id }, signal, undefined, {} as never);
      const scale = fauxAssistantMessage(fauxToolCall("mcp__navis__k8s_scale", {
        clusterId: devBClusterId, namespace: "default", name: "web", replicas: 7,
      }, { id: "call_1" }));
      let readResult = "";
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("mcp__navis__navis_read_context", { path: "shared.txt" })),
        (ctx) => {
          readResult = JSON.stringify(ctx.messages.at(-1));
          return fauxAssistantMessage("read complete");
        },
        scale, scale, fauxAssistantMessage("scale complete"),
      ]);
      const activeTools = vi.spyOn(AgentSession.prototype, "getActiveToolNames");
      try {
        expect((await run("read", "Explore")).details).toMatchObject({ status: "done" });
        const tools = activeTools.mock.results.flatMap((result) =>
          result.type === "return" ? result.value : [],
        );
        expect(tools).toContain("mcp__navis__navis_read_context");
        expect(tools).not.toContain("mcp__navis__k8s_scale");
      } finally {
        activeTools.mockRestore();
      }
      expect(readResult).toContain("child-readable");
      expect(modelRequests[0]).toMatchObject({
        readOnly: true, profileId: endpoint.profileId, modelOverride: endpoint.model,
      });

      const before = mockK8s.metrics.scalePutCount;
      const start = busEvents.length;
      const approval = (except?: unknown) => waitForBusEvent((ev) =>
        ev.type === "approval.requested" && ev.payload.toolCallId === "call_1" &&
        String(ev.payload.taskScope).startsWith(`${sessionId}:`) &&
        ev.payload.taskScope !== except, 5000, start);
      const a = run("a", "General", acA.signal);
      const first = await approval();
      const b = run("b", "General", acB.signal);
      const second = await approval(first.payload.taskScope);
      expect(first.payload.invocationId).not.toBe(second.payload.invocationId);
      acA.abort();
      expect((await a).details).toMatchObject({ status: "stopped" });
      expect(cancelled).toHaveLength(1);
      expect(cancelled[0]).toMatchObject({
        taskScope: first.payload.taskScope, invocationId: first.payload.invocationId,
        token: mcpIssued.get(String(first.payload.taskScope)),
      });
      expect(revocations.has(String(second.payload.taskScope))).toBe(false);
      await apiJson(ctrlBaseUrl, banner.token, "POST",
        `/api/approvals/${String(second.payload.id)}/decide`, { decision: "allow" });
      expect((await b).details).toMatchObject({ status: "done" });
      expect(mockK8s.metrics.scalePutCount - before).toBe(1);
      expect(mcpIssued.size).toBe(3);
      expect(modelRequests).toHaveLength(3);
      for (const [scope, token] of mcpIssued) {
        expect(new Set(revocations.get(scope))).toEqual(new Set([`model:${scope}`, token]));
      }

      failMcp = true;
      await expect(run("fail", "General")).rejects.toThrow(/MCP issuance rejected/);
      const failed = String(modelRequests.at(-1)?.taskScope);
      expect(revocations.get(failed)).toEqual([`model:${failed}`]);
    } finally {
      acA.abort();
      acB.abort();
      await controller.shutdown();
    }
  }, 20_000);

  it("R02: Dev-A allow_always -> Dev-B prompts -> PROD prompts twice & rejects direct API allow_always (400) and updatedInput (400)", async () => {
    const wsDir = path.join(tmpRoot, "ws-r02");
    fs.mkdirSync(wsDir, { recursive: true });
    await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/sessions/identity", {
      id: "sess-live-r02",
      workspaceDir: wsDir,
      readOnly: false,
    });

    const lease = (
      await apiJson(ctrlBaseUrl, banner.token, "POST", "/api/mcp-leases", {
        sessionId: "sess-live-r02",
        taskScope: "sess-live-r02:main",
        readOnly: false,
      })
    ).data as { token: string; taskScope: string; workspaceSessionId: string };

    const client = await createNavisOpsMcpClient({
      mcpUrl: gwMcpUrl,
      mcpLeaseToken: lease.token,
      taskScope: lease.taskScope,
      workspaceSessionId: lease.workspaceSessionId,
    });

    try {
      // 1. Dev-A first call -> prompts -> approve with allow_always!
      let idx = busEvents.length;
      const devA1 = callNavisOpsMcpTool({
        client,
        toolName: "k8s_scale",
        args: {
          clusterId: devAClusterId,
          namespace: "default",
          name: "web",
          replicas: 3,
        },
        toolCallId: "tc-r02-deva-1",
        taskScope: lease.taskScope,
      });
      const aprDevA1 = await waitForBusEvent(
        (ev) =>
          ev.type === "approval.requested" &&
          ev.payload.toolCallId === "tc-r02-deva-1",
        8000,
        idx,
      );
      expect(
        (
          await apiJson(
            ctrlBaseUrl,
            banner.token,
            "POST",
            `/api/approvals/${String(aprDevA1.payload.id)}/decide`,
            { decision: "allow_always" },
          )
        ).status,
      ).toBe(200);
      expect((await devA1).isError).not.toBe(true);

      // 2. Dev-A second call -> auto-approved from cache (0 new approval.requested events)!
      idx = busEvents.length;
      const devA2 = await callNavisOpsMcpTool({
        client,
        toolName: "k8s_scale",
        args: {
          clusterId: devAClusterId,
          namespace: "default",
          name: "web",
          replicas: 4,
        },
        toolCallId: "tc-r02-deva-2",
        taskScope: lease.taskScope,
      });
      expect(devA2.isError).not.toBe(true);
      expect(
        busEvents
          .slice(idx)
          .filter(
            (ev) =>
              ev.type === "approval.requested" &&
              ev.payload.toolCallId === "tc-r02-deva-2",
          ),
      ).toHaveLength(0);

      // 3. Dev-B call in SAME session -> MUST prompt (never inherits Dev-A allow_always!)
      idx = busEvents.length;
      const devB1 = callNavisOpsMcpTool({
        client,
        toolName: "k8s_scale",
        args: {
          clusterId: devBClusterId,
          namespace: "default",
          name: "web",
          replicas: 2,
        },
        toolCallId: "tc-r02-devb-1",
        taskScope: lease.taskScope,
      });
      const aprDevB1 = await waitForBusEvent(
        (ev) =>
          ev.type === "approval.requested" &&
          ev.payload.toolCallId === "tc-r02-devb-1",
        8000,
        idx,
      );
      expect(
        (
          await apiJson(
            ctrlBaseUrl,
            banner.token,
            "POST",
            `/api/approvals/${String(aprDevB1.payload.id)}/decide`,
            { decision: "allow" },
          )
        ).status,
      ).toBe(200);
      expect((await devB1).isError).not.toBe(true);

      // 4. PROD call #1 -> prompts -> direct API allow_always rejected 400 AND updatedInput rejected 400!
      idx = busEvents.length;
      const prod1 = callNavisOpsMcpTool({
        client,
        toolName: "k8s_scale",
        args: {
          clusterId: prodClusterId,
          namespace: "default",
          name: "web",
          replicas: 6,
        },
        toolCallId: "tc-r02-prod-1",
        taskScope: lease.taskScope,
      });
      const aprProd1 = await waitForBusEvent(
        (ev) =>
          ev.type === "approval.requested" &&
          ev.payload.toolCallId === "tc-r02-prod-1",
        8000,
        idx,
      );
      expect(aprProd1.payload.isProdTarget).toBe(true);

      // Direct API allow_always on PROD -> HTTP 400!
      const prodAlwaysRes = await apiJson(
        ctrlBaseUrl,
        banner.token,
        "POST",
        `/api/approvals/${String(aprProd1.payload.id)}/decide`,
        { decision: "allow_always" },
      );
      expect(prodAlwaysRes.status).toBe(400);

      // R06 Channel A updatedInput rejected -> HTTP 400!
      const prodEditRes = await apiJson(
        ctrlBaseUrl,
        banner.token,
        "POST",
        `/api/approvals/${String(aprProd1.payload.id)}/decide`,
        { decision: "allow", updatedInput: { replicas: 99 } },
      );
      expect(prodEditRes.status).toBe(400);

      // Clean allow on PROD #1 succeeds!
      expect(
        (
          await apiJson(
            ctrlBaseUrl,
            banner.token,
            "POST",
            `/api/approvals/${String(aprProd1.payload.id)}/decide`,
            { decision: "allow" },
          )
        ).status,
      ).toBe(200);
      expect((await prod1).isError).not.toBe(true);

      // 5. PROD call #2 -> MUST prompt a second time!
      idx = busEvents.length;
      const prod2 = callNavisOpsMcpTool({
        client,
        toolName: "k8s_scale",
        args: {
          clusterId: prodClusterId,
          namespace: "default",
          name: "web",
          replicas: 7,
        },
        toolCallId: "tc-r02-prod-2",
        taskScope: lease.taskScope,
      });
      const aprProd2 = await waitForBusEvent(
        (ev) =>
          ev.type === "approval.requested" &&
          ev.payload.toolCallId === "tc-r02-prod-2",
        8000,
        idx,
      );
      expect(
        (
          await apiJson(
            ctrlBaseUrl,
            banner.token,
            "POST",
            `/api/approvals/${String(aprProd2.payload.id)}/decide`,
            { decision: "allow" },
          )
        ).status,
      ).toBe(200);
      expect((await prod2).isError).not.toBe(true);
    } finally {
      await client.close();
    }
  }, 20_000);
});

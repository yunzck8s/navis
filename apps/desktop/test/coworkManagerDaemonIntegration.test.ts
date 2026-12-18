import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CoworkEvent, PendingApproval } from "@navis/ipc-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoworkManager } from "../src/main/coworkManager.js";
import { LOCAL_NO_KEY_SENTINEL } from "../src/main/modelPresets.js";
import { OpsDaemonClient } from "../src/main/opsDaemonClient.js";
import { getNativeBridge } from "../src/main/nativeBridge.js";
import { SkillLoader } from "../src/main/skillLoader.js";
import { VmClient } from "../src/main/vmClient.js";
import {
  callNavisOpsMcpTool,
  createNavisOpsMcpClient,
} from "../src/workers/pi/piMcpBridge.js";
import type {
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
} from "../src/workers/workerMessages.js";

const cleanupTasks: Array<() => Promise<void> | void> = [];

function mkTemp(prefix = "navis-r03-live-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupTasks.push(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore transient Windows file lock on shutdown
    }
  });
  return dir;
}

afterEach(async () => {
  while (cleanupTasks.length > 0) {
    const task = cleanupTasks.pop();
    if (task) {
      await task();
    }
  }
});

it("starts the daemon on macOS without Windows Job Objects", async () => {
  const daemon = new OpsDaemonClient(mkTemp());
  const binary = daemon["discoverDaemonBinary"]();
  if (!binary) throw new Error("Missing ops-daemon binary");
  vi.stubEnv("NAVIS_OPS_DAEMON_BIN", binary);
  const createJob = vi.spyOn(getNativeBridge(), "createProcessJob").mockImplementation(() => {
    throw new Error("create_process_job is only supported on Windows (Job Objects)");
  });
  vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }));
  try {
    expect(await daemon.start()).toBe(true);
    expect(createJob).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    createJob.mockRestore();
    vi.unstubAllEnvs();
    daemon.stop();
  }
});

async function daemonApiJson(
  daemon: OpsDaemonClient,
  method: string,
  endpoint: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const addr = daemon.daemonAddr;
  if (!addr) {
    throw new Error("ops-daemon addr unavailable");
  }
  const res = await fetch(`http://${addr}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${daemon.daemonToken}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { raw: text };
    }
  }
  return { status: res.status, data };
}

async function bootLiveHarness(opts?: {
  dataDir?: string;
  onMcpApprovalRequested?: (approval: PendingApproval) => void;
}) {
  const base = opts?.dataDir ? path.dirname(opts.dataDir) : mkTemp();
  const dataDir = opts?.dataDir ?? path.join(base, "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const opsDaemon = new OpsDaemonClient(dataDir, {
    onMcpApprovalRequested: opts?.onMcpApprovalRequested,
  });
  const started = await opsDaemon.start();
  expect(started).toBe(true);
  expect(opsDaemon.isConnected).toBe(true);
  expect(opsDaemon.daemonAddr).toMatch(/^127\.0\.0\.1:\d+$/);

  const vmClient = new VmClient({
    pipePath: "\\\\.\\pipe\\navis-nonexistent-r03-live-pipe",
    bundleDir: path.join(base, "missing-bundle"),
    stateFilePath: path.join(dataDir, "vm-state.json"),
  });
  const skillLoader = new SkillLoader({
    skillsDirs: [path.join(base, "no-skills")],
    toggleStatePath: path.join(dataDir, "skills-state.json"),
  });

  const events: CoworkEvent[] = [];
  const workerSent: AgentWorkerInboundMessage[] = [];
  let workerListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;

  const mgr = new CoworkManager({
    dataDir,
    opsDaemon,
    vmClient,
    skillLoader,
    agentWorker: {
      postMessage: (m) => workerSent.push(m),
      onMessage: (h) => {
        workerListener = h;
      },
    },
    broadcastEvent: (ev) => events.push(ev),
  });

  cleanupTasks.push(() => {
    mgr.dispose();
    opsDaemon.stop();
    vmClient.dispose();
  });

  const sendWorkerRpc = async (
    sessionId: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<{ result?: unknown; error?: string }> => {
    const requestId = `rpc-${Math.random().toString(36).slice(2, 10)}`;
    workerListener?.({
      type: "host_rpc_request",
      requestId,
      sessionId,
      method: method as Extract<
        AgentWorkerOutboundMessage,
        { type: "host_rpc_request" }
      >["method"],
      params,
    });
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const reply = workerSent.find(
        (m) => m.type === "host_rpc_response" && m.requestId === requestId,
      );
      if (reply?.type === "host_rpc_response") {
        return { result: reply.result, error: reply.error };
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for host_rpc_response (${method})`);
  };

  return {
    base,
    dataDir,
    opsDaemon,
    vmClient,
    skillLoader,
    mgr,
    events,
    workerSent,
    sendWorkerRpc,
  };
}

function getStartMessages(
  sent: AgentWorkerInboundMessage[],
  sessionId?: string,
) {
  return sent.filter(
    (
      m,
    ): m is Extract<
      AgentWorkerInboundMessage,
      { type: "start_or_update_session" }
    > =>
      m.type === "start_or_update_session" &&
      (sessionId === undefined || m.sessionId === sessionId),
  );
}

describe("CoworkManager -> live navis-ops-daemon.exe R03 root session identity & leases", () => {
  it.each(["deepseek", "minimax"])("leases %s saved offline before upgrading to a working daemon", async (id) => {
    const dataDir = path.join(mkTemp(), "data");
    const offline = new OpsDaemonClient(dataDir);
    const preset = (await offline.listProfiles()).find((p) => p.id === id)!;
    const apiKey = "offline-test-key-never-leak";
    const model = id === "minimax" ? "MiniMax-M4" : preset.model;
    await offline.saveProfile({ ...preset, model, apiKey });
    const { mgr, workerSent, opsDaemon } = await bootLiveHarness({ dataDir });
    const session = await mgr.createSession({ profileId: id });
    const result = await mgr.sendMessage({ sessionId: session.id, text: "Inspect cluster pods" });
    if (!result.ok) {
      const response = await daemonApiJson(opsDaemon, "POST", "/api/leases", {
        profileId: id, sessionId: session.id,
      });
      console.log(result.error, response.status, response.data.error);
    }
    expect(result).toMatchObject({ ok: true });
    expect((await opsDaemon.listProfiles()).find((p) => p.id === id)).toMatchObject({ model, hasApiKey: true });
    expect(getStartMessages(workerSent, session.id)[0].endpoint.leaseToken).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(workerSent)).not.toContain(apiKey);
  });

  it("repairs a removed default across persistence and an already running worker", async () => {
    const { opsDaemon, mgr, workerSent } = await bootLiveHarness();
    const preset = (await opsDaemon.listProfiles()).find((p) => p.id === "deepseek")!;
    const profile = await opsDaemon.saveProfile({
      ...preset, apiKey: "test-local", model: "first",
      modelSpecs: ["first", "second", "third"].map((id) => ({ id, enabled: true })),
    });
    const session = await mgr.createSession({ profileId: profile.id });
    await mgr.sendMessage({ sessionId: session.id, text: "before" });
    expect(getStartMessages(workerSent, session.id)[0].endpoint.model).toBe("first");
    const remaining = profile.modelSpecs!.slice(1);
    const saved = await opsDaemon.saveProfile({ ...profile, modelSpecs: remaining });
    expect(saved).toMatchObject({ model: "second", availableModels: ["second", "third"] });
    expect((await opsDaemon.listProfiles()).find((p) => p.id === profile.id)?.model).toBe("second");
    await mgr.sendMessage({ sessionId: session.id, text: "after" });
    expect(workerSent).toContainEqual(expect.objectContaining({
      type: "update_model", sessionId: session.id,
      endpoint: expect.objectContaining({ model: "second" }),
    }));
    const disabled = remaining.map((spec) => ({ ...spec, enabled: spec.id === "third" }));
    expect(await opsDaemon.saveProfile({ ...saved, modelSpecs: disabled })).toMatchObject({
      model: "third", availableModels: ["third"],
    });
    await expect(opsDaemon.saveProfile({
      ...saved, modelSpecs: disabled.map((s) => ({ ...s, enabled: false })),
    })).rejects.toThrow(/至少保留/);
  });

  it("Scenario 1: new session with keyed model registers identity before /api/leases & /api/mcp-leases, starts Worker once, and preserves Go 404 gate", async () => {
    const { opsDaemon, mgr, workerSent } = await bootLiveHarness();

    await opsDaemon.saveProfile({
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      authHeader: "bearer",
      apiKey: "sk-live-r03-keyed-never-leak",
    });

    // Server-side fail-closed 404 gate MUST remain intact for unregistered sessions
    const unregModelLease = await daemonApiJson(
      opsDaemon,
      "POST",
      "/api/leases",
      { profileId: "deepseek", sessionId: "cw-never-registered-404" },
    );
    expect(unregModelLease.status).toBe(404);

    const unregMcpLease = await daemonApiJson(
      opsDaemon,
      "POST",
      "/api/mcp-leases",
      { sessionId: "cw-never-registered-404" },
    );
    expect(unregMcpLease.status).toBe(404);

    // Invoke CoworkManager directly — test does NOT pre-register the session!
    const session = await mgr.createSession({
      title: "Keyed Model Task",
      profileId: "deepseek",
    });
    const sendRes = await mgr.sendMessage({
      sessionId: session.id,
      text: "Inspect cluster pods",
    });
    expect(sendRes.ok).toBe(true);

    // Worker receives strictly 1 start_or_update_session with real 256-bit lease & MCP tokens
    const starts = getStartMessages(workerSent, session.id);
    expect(starts).toHaveLength(1);
    const startMsg = starts[0];
    expect(startMsg.endpoint.leaseToken).toMatch(/^[0-9a-f]{64}$/);
    expect(startMsg.mcpConfig.navisMcp?.token).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(workerSent)).not.toContain(
      "sk-live-r03-keyed-never-leak",
    );

    // Verify SQLite holds accurate root session identity
    const sessRow = await daemonApiJson(
      opsDaemon,
      "GET",
      `/api/sessions/${encodeURIComponent(session.id)}`,
    );
    expect(sessRow.status).toBe(200);
    expect(sessRow.data).toMatchObject({
      id: session.id,
      workspaceDir: session.workspaceDir,
      readOnly: false,
    });

    // Both /api/leases and /api/mcp-leases succeed (200) for the Main-registered session
    const directLease = await daemonApiJson(opsDaemon, "POST", "/api/leases", {
      profileId: "deepseek",
      sessionId: session.id,
    });
    expect(directLease.status).toBe(200);
    const directMcpLease = await daemonApiJson(
      opsDaemon,
      "POST",
      "/api/mcp-leases",
      { sessionId: session.id },
    );
    expect(directMcpLease.status).toBe(200);

    // Real MCP client using Worker's issued lease token reads session workspace accurately
    fs.writeFileSync(
      path.join(session.workspaceDir, "keyed-probe.txt"),
      "KEYED_WORKSPACE_VERIFIED",
      "utf8",
    );
    const mcpClient = await createNavisOpsMcpClient({
      mcpUrl: startMsg.mcpConfig.navisMcp!.url,
      mcpLeaseToken: startMsg.mcpConfig.navisMcp!.token,
      taskScope: session.id,
      workspaceSessionId: session.id,
    });
    try {
      const readRes = await callNavisOpsMcpTool({
        client: mcpClient,
        toolName: "navis_read_context",
        args: { path: "keyed-probe.txt" },
        toolCallId: "tc-keyed-ws",
        taskScope: session.id,
      });
      expect(JSON.stringify(readRes)).toContain("KEYED_WORKSPACE_VERIFIED");
    } finally {
      await mcpClient.close();
    }
  }, 30_000);

  it("Scenario 2: new session with keyless local model registers identity and acquires real /api/mcp-leases token (200) with strictly 1 Worker start", async () => {
    const { opsDaemon, mgr, workerSent } = await bootLiveHarness();

    // 2a: Standard keyless Ollama profile saved in ops-daemon (no API key)
    await opsDaemon.saveProfile({
      id: "ollama-local",
      name: "Ollama / vLLM（本地）",
      track: "api-key",
      provider: "ollama",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-coder:32b",
      authHeader: "none",
    });

    const ollamaSession = await mgr.createSession({
      title: "Keyless Ollama Session",
      profileId: "ollama-local",
    });
    const ollamaRes = await mgr.sendMessage({
      sessionId: ollamaSession.id,
      text: "Check local workspace",
    });
    expect(ollamaRes.ok).toBe(true);
    const ollamaStarts = getStartMessages(workerSent, ollamaSession.id);
    expect(ollamaStarts).toHaveLength(1);
    expect(ollamaStarts[0].mcpConfig.navisMcp?.token).toMatch(/^[0-9a-f]{64}$/);
    expect(ollamaStarts[0].mcpConfig.navisMcp?.token).not.toBe(
      LOCAL_NO_KEY_SENTINEL,
    );

    // 2b: Direct keyless local model (no Go model proxy lease -> model uses sentinel,
    //     CoworkManager registers identity and acquires real 256-bit /api/mcp-leases token!)
    const disabledDirectRes = await daemonApiJson(
      opsDaemon,
      "POST",
      "/api/profiles",
      {
        id: "ollama-direct-only",
        name: "Ollama Direct Only",
        track: "api-key",
        provider: "ollama",
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "qwen2.5-coder:7b",
        authHeader: "none",
        enabled: false,
        metadata: { isPreset: "false" },
      },
    );
    expect(disabledDirectRes.status).toBe(200);

    const mcpLeaseSpy = vi.spyOn(opsDaemon, "createMcpLease");

    const directSession = await mgr.createSession({
      title: "Direct Keyless Model Session",
      profileId: "ollama-direct-only",
    });
    const directRes = await mgr.sendMessage({
      sessionId: directSession.id,
      text: "Read workspace via MCP",
    });
    expect(directRes.ok).toBe(true);
    expect(mcpLeaseSpy).toHaveBeenCalledTimes(1);

    const directStarts = getStartMessages(workerSent, directSession.id);
    expect(directStarts).toHaveLength(1);
    const directStart = directStarts[0];
    expect(directStart.endpoint.leaseToken).toBe(LOCAL_NO_KEY_SENTINEL);
    expect(directStart.endpoint.proxyBaseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(directStart.mcpConfig.navisMcp?.token).toMatch(/^[0-9a-f]{64}$/);
    expect(directStart.mcpConfig.navisMcp?.token).not.toBe(
      LOCAL_NO_KEY_SENTINEL,
    );

    // Verify SQLite identity & live /mcp workspace read with the /api/mcp-leases token
    const directRow = await daemonApiJson(
      opsDaemon,
      "GET",
      `/api/sessions/${encodeURIComponent(directSession.id)}`,
    );
    expect(directRow.status).toBe(200);
    expect(directRow.data).toMatchObject({
      id: directSession.id,
      workspaceDir: directSession.workspaceDir,
      readOnly: false,
    });

    fs.writeFileSync(
      path.join(directSession.workspaceDir, "ollama-probe.txt"),
      "KEYLESS_MCP_LEASE_OK",
      "utf8",
    );
    const mcpClient = await createNavisOpsMcpClient({
      mcpUrl: directStart.mcpConfig.navisMcp!.url,
      mcpLeaseToken: directStart.mcpConfig.navisMcp!.token,
      taskScope: directSession.id,
      workspaceSessionId: directSession.id,
    });
    try {
      const readRes = await callNavisOpsMcpTool({
        client: mcpClient,
        toolName: "navis_read_context",
        args: { path: "ollama-probe.txt" },
        toolCallId: "tc-keyless-ws",
        taskScope: directSession.id,
      });
      expect(JSON.stringify(readRes)).toContain("KEYLESS_MCP_LEASE_OK");
    } finally {
      await mcpClient.close();
    }
  }, 30_000);

  it("Scenario 3: resumed session re-registers non-destructively, preserves title/model/permissionMode/mounts in SQLite, and starts Worker strictly once", async () => {
    const base = mkTemp("navis-r03-resume-");
    const dataDir = path.join(base, "data");
    const mountedHostDir = path.join(base, "mounted-repo");
    const sessionId = "cw-resumed-r03";
    const resumedWsDir = path.join(dataDir, "sessions", sessionId);
    fs.mkdirSync(mountedHostDir, { recursive: true });
    fs.mkdirSync(path.join(resumedWsDir, "uploads"), { recursive: true });
    fs.mkdirSync(path.join(resumedWsDir, "outputs"), { recursive: true });

    // Seed pre-existing on-disk session.json BEFORE CoworkManager boots
    fs.writeFileSync(
      path.join(resumedWsDir, "session.json"),
      JSON.stringify(
        {
          id: sessionId,
          title: "Pre-Existing Incident Title",
          profileId: "deepseek",
          model: "deepseek-chat",
          permissionMode: "ask",
          executionMode: "local",
          status: "idle",
          pendingApprovals: 0,
          mountCount: 1,
          outputCount: 0,
          workspaceDir: resumedWsDir,
          uploads: [],
          mounts: [
            {
              id: "mnt-1",
              name: "mounted-repo",
              hostPath: mountedHostDir,
              vmPath: "/mnt/mounted-repo",
              mode: "rw",
            },
          ],
          outputs: [],
          timeline: [
            {
              id: "u-prev-1",
              kind: "user",
              text: "Initial triage question",
              timestamp: "2026-12-16T08:00:00Z",
            },
            {
              id: "a-prev-1",
              kind: "text",
              text: "Initial triage findings",
              timestamp: "2026-12-16T08:00:10Z",
            },
          ],
          createdAt: "2026-12-16T08:00:00Z",
          updatedAt: "2026-12-16T08:00:10Z",
        },
        null,
        2,
      ),
      "utf8",
    );

    const { opsDaemon, mgr, workerSent } = await bootLiveHarness({ dataDir });
    await opsDaemon.saveProfile({
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      authHeader: "bearer",
      apiKey: "sk-live-r03-resume-secret",
    });

    // Seed pre-existing metadata row in Go SQLite via /api/sessions (NOT /api/sessions/identity!)
    const seedRes = await daemonApiJson(opsDaemon, "POST", "/api/sessions", {
      id: sessionId,
      title: "Pre-Existing Incident Title",
      harness: "pi",
      profileId: "deepseek",
      model: "deepseek-chat",
      workspaceDir: resumedWsDir,
      sandboxMode: "local",
      permissionMode: "ask",
      status: "running",
      mounts: [{ hostPath: mountedHostDir, mode: "rw" }],
      readOnly: false,
    });
    expect(seedRes.status).toBe(200);

    // Resume session through CoworkManager across 2 turns
    const turn1 = await mgr.sendMessage({
      sessionId,
      text: "Follow up on incident",
    });
    expect(turn1.ok).toBe(true);

    const turn2 = await mgr.sendMessage({
      sessionId,
      text: "Second follow-up turn",
    });
    expect(turn2.ok).toBe(true);

    // Worker starts strictly 1 time across resumed turns
    const starts = getStartMessages(workerSent, sessionId);
    expect(starts).toHaveLength(1);
    expect(starts[0].workspaceDir).toBe(resumedWsDir);
    expect(starts[0].legacyTimelineSeed).toEqual([
      { role: "user", text: "Initial triage question" },
      { role: "assistant", text: "Initial triage findings" },
    ]);

    // All pre-existing SQLite metadata preserved intact after non-destructive re-registration
    const afterRow = await daemonApiJson(
      opsDaemon,
      "GET",
      `/api/sessions/${encodeURIComponent(sessionId)}`,
    );
    expect(afterRow.status).toBe(200);
    expect(afterRow.data).toMatchObject({
      id: sessionId,
      title: "Pre-Existing Incident Title",
      harness: "pi",
      profileId: "deepseek",
      model: "deepseek-chat",
      sandboxMode: "local",
      permissionMode: "ask",
      status: "running",
      workspaceDir: resumedWsDir,
      readOnly: false,
    });
    expect(afterRow.data.mounts).toEqual([
      { hostPath: mountedHostDir, mode: "rw" },
    ]);
  }, 30_000);

  it("Scenario 4: read-only Cron session registers readOnly=true, accurate workspace, rejects mutating MCP call with ErrReadOnlySessionBlocked, and starts Worker once", async () => {
    const mcpApprovals: PendingApproval[] = [];
    const { opsDaemon, mgr, workerSent } = await bootLiveHarness({
      onMcpApprovalRequested: (apr) => mcpApprovals.push(apr),
    });

    await opsDaemon.saveProfile({
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      authHeader: "bearer",
      apiKey: "sk-live-r03-cron-secret",
    });

    const schedule = mgr.createSchedule({
      name: "Nightly Read-Only Audit",
      cron: "0 2 * * *",
      prompt: "Audit cluster state read-only",
      profileId: "deepseek",
      readOnly: true,
    });

    const runRes = await mgr.runScheduleNow(schedule.id);
    expect(runRes.ok).toBe(true);
    expect(runRes.sessionId).toBeDefined();
    const cronSessionId = runRes.sessionId!;
    const cronSession = mgr.getSession(cronSessionId);
    expect(cronSession).not.toBeNull();
    expect(mgr.isSessionReadOnly(cronSessionId)).toBe(true);

    // Changing permissionMode must never revoke Main's trusted readOnly session flag
    await mgr.setPermissionMode({ sessionId: cronSessionId, mode: "auto" });
    expect(mgr.isSessionReadOnly(cronSessionId)).toBe(true);

    // SQLite records readOnly=true and accurate workspaceDir
    const cronRow = await daemonApiJson(
      opsDaemon,
      "GET",
      `/api/sessions/${encodeURIComponent(cronSessionId)}`,
    );
    expect(cronRow.status).toBe(200);
    expect(cronRow.data).toMatchObject({
      id: cronSessionId,
      workspaceDir: cronSession!.workspaceDir,
      readOnly: true,
    });

    // Worker starts strictly once
    const starts = getStartMessages(workerSent, cronSessionId);
    expect(starts).toHaveLength(1);
    const navisMcp = starts[0].mcpConfig.navisMcp!;
    expect(navisMcp.token).toMatch(/^[0-9a-f]{64}$/);

    // Verify workspace read succeeds while mutating MCP call is hard-blocked by Go with ErrReadOnlySessionBlocked
    fs.writeFileSync(
      path.join(cronSession!.workspaceDir, "cron-report.txt"),
      "CRON_READONLY_WS_OK",
      "utf8",
    );
    const mcpClient = await createNavisOpsMcpClient({
      mcpUrl: navisMcp.url,
      mcpLeaseToken: navisMcp.token,
      taskScope: cronSessionId,
      workspaceSessionId: cronSessionId,
    });
    try {
      const readRes = await callNavisOpsMcpTool({
        client: mcpClient,
        toolName: "navis_read_context",
        args: { path: "cron-report.txt" },
        toolCallId: "tc-cron-read",
        taskScope: cronSessionId,
      });
      expect(JSON.stringify(readRes)).toContain("CRON_READONLY_WS_OK");

      const mutRes = await callNavisOpsMcpTool({
        client: mcpClient,
        toolName: "k8s_scale",
        args: {
          clusterId: "cluster-dev",
          namespace: "default",
          name: "payments",
          replicas: 5,
        },
        toolCallId: "tc-cron-scale",
        taskScope: cronSessionId,
      }).catch((err) => ({
        isError: true,
        content: [{ type: "text", text: String(err) }],
      }));
      expect(JSON.stringify(mutRes)).toContain(
        "non-read-only tool invocation blocked in read-only session",
      );
      expect(mcpApprovals).toHaveLength(0);
    } finally {
      await mcpClient.close();
    }
  }, 30_000);

  it("Scenario 5: normal parent dispatching read-only child subagent keeps parent readOnly=false in SQLite while child gets readOnly=true lease and reads parent workspace", async () => {
    const mcpApprovals: PendingApproval[] = [];
    const { opsDaemon, mgr, workerSent, sendWorkerRpc } = await bootLiveHarness(
      {
        onMcpApprovalRequested: (apr) => mcpApprovals.push(apr),
      },
    );

    await opsDaemon.saveProfile({
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      authHeader: "bearer",
      apiKey: "sk-live-r03-subagent-secret",
    });

    const parent = await mgr.createSession({
      title: "Normal Parent Session",
      profileId: "deepseek",
    });
    const sendRes = await mgr.sendMessage({
      sessionId: parent.id,
      text: "Dispatch read-only Explore subagent",
    });
    expect(sendRes.ok).toBe(true);
    expect(getStartMessages(workerSent, parent.id)).toHaveLength(1);

    fs.writeFileSync(
      path.join(parent.workspaceDir, "parent-shared.txt"),
      "PARENT_WORKSPACE_CHILD_READ_OK",
      "utf8",
    );

    // Child 1: read-only Explore subagent acquires model lease via host_rpc_request
    const modelChildScope = `${parent.id}:explore-model`;
    const childModelReply = await sendWorkerRpc(
      parent.id,
      "acquire_model_lease",
      {
        profileId: "deepseek",
        modelOverride: "deepseek-chat",
        taskScope: modelChildScope,
        readOnly: true,
      },
    );
    expect(childModelReply.error).toBeUndefined();
    const childModelEndpoint = childModelReply.result as {
      leaseToken: string;
      proxyBaseUrl: string;
    };
    expect(childModelEndpoint.leaseToken).toMatch(/^[0-9a-f]{64}$/);

    // Child 2: read-only Explore subagent acquires MCP-only lease via host_rpc_request
    const mcpChildScope = `${parent.id}:explore-mcp`;
    const childMcpReply = await sendWorkerRpc(parent.id, "acquire_mcp_lease", {
      taskScope: mcpChildScope,
      readOnly: true,
    });
    expect(childMcpReply.error).toBeUndefined();
    const childMcpEndpoint = childMcpReply.result as {
      url: string;
      token: string;
    };
    expect(childMcpEndpoint.token).toMatch(/^[0-9a-f]{64}$/);

    // Parent session readOnly MUST remain false in both Main and Go SQLite!
    expect(mgr.isSessionReadOnly(parent.id)).toBe(false);
    const parentRow = await daemonApiJson(
      opsDaemon,
      "GET",
      `/api/sessions/${encodeURIComponent(parent.id)}`,
    );
    expect(parentRow.status).toBe(200);
    expect(parentRow.data).toMatchObject({
      id: parent.id,
      workspaceDir: parent.workspaceDir,
      readOnly: false,
    });

    // Both read-only child tokens accurately read parent workspace and are blocked on mutating MCP calls
    for (const child of [
      {
        label: "model-lease-child",
        url: childMcpEndpoint.url,
        token: childModelEndpoint.leaseToken,
        taskScope: modelChildScope,
      },
      {
        label: "mcp-lease-child",
        url: childMcpEndpoint.url,
        token: childMcpEndpoint.token,
        taskScope: mcpChildScope,
      },
    ]) {
      const childClient = await createNavisOpsMcpClient({
        mcpUrl: child.url,
        mcpLeaseToken: child.token,
        taskScope: child.taskScope,
        workspaceSessionId: parent.id,
      });
      try {
        const readRes = await callNavisOpsMcpTool({
          client: childClient,
          toolName: "navis_read_context",
          args: { path: "parent-shared.txt" },
          toolCallId: `tc-${child.label}-read`,
          taskScope: child.taskScope,
        });
        expect(JSON.stringify(readRes)).toContain(
          "PARENT_WORKSPACE_CHILD_READ_OK",
        );

        const mutRes = await callNavisOpsMcpTool({
          client: childClient,
          toolName: "k8s_scale",
          args: {
            clusterId: "cluster-dev",
            namespace: "default",
            name: "payments",
            replicas: 4,
          },
          toolCallId: `tc-${child.label}-scale`,
          taskScope: child.taskScope,
        }).catch((err) => ({
          isError: true,
          content: [{ type: "text", text: String(err) }],
        }));
        expect(JSON.stringify(mutRes)).toContain(
          "non-read-only tool invocation blocked in read-only session",
        );
      } finally {
        await childClient.close();
      }
    }
    expect(mcpApprovals).toHaveLength(0);
    expect(getStartMessages(workerSent, parent.id)).toHaveLength(1);
  }, 30_000);

  it("Scenario 6: identity registration failure (empty workspaceDir or unreachable daemon) returns explicit error reason and delivers 0 Worker start messages", async () => {
    const { opsDaemon, mgr, events, workerSent } = await bootLiveHarness();

    await opsDaemon.saveProfile({
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      authHeader: "bearer",
      apiKey: "sk-live-r03-fail-secret",
    });
    await opsDaemon.saveProfile({
      id: "ollama-local",
      name: "Ollama / vLLM（本地）",
      track: "api-key",
      provider: "ollama",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-coder:32b",
      authHeader: "none",
    });

    // Server-side 400 validation on empty workspaceDir remains intact
    const emptyWsApi = await daemonApiJson(
      opsDaemon,
      "POST",
      "/api/sessions/identity",
      { id: "cw-bad-ws-api", workspaceDir: "   ", readOnly: false },
    );
    expect(emptyWsApi.status).toBe(400);

    // 6a: Session with empty workspaceDir fails closed with explicit error and 0 Worker start messages
    const badWsSession = await mgr.createSession({
      title: "Corrupted Workspace Session",
      profileId: "deepseek",
    });
    const internalSessions = (
      mgr as unknown as { sessions: Map<string, { workspaceDir: string }> }
    ).sessions;
    internalSessions.get(badWsSession.id)!.workspaceDir = "   ";

    const badWsRes = await mgr.sendMessage({
      sessionId: badWsSession.id,
      text: "Must fail closed on empty workspaceDir",
    });
    expect(badWsRes.ok).toBe(false);
    expect(badWsRes.error).toMatch(/workspaceDir/i);
    expect(getStartMessages(workerSent)).toHaveLength(0);
    expect(
      events.some(
        (e) =>
          e.type === "error" &&
          e.sessionId === badWsSession.id &&
          e.code === "SESSION_IDENTITY_REGISTRATION_FAILED" &&
          /workspaceDir/i.test(e.message),
      ),
    ).toBe(true);

    // 6b: Unreachable daemon (live child process killed while client connected) ->
    //     both keyed AND keyless sessions fail closed with explicit error & 0 Worker start messages
    const keyedSess = await mgr.createSession({
      title: "Keyed Before Crash",
      profileId: "deepseek",
    });
    const keylessSess = await mgr.createSession({
      title: "Keyless Before Crash",
      profileId: "ollama-local",
    });

    const child = (opsDaemon as unknown as { child?: ChildProcess | null })
      .child;
    expect(child).toBeTruthy();
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) {
        resolve();
        return;
      }
      child.once("exit", () => resolve());
      child.kill("SIGKILL");
    });

    const keyedFail = await mgr.sendMessage({
      sessionId: keyedSess.id,
      text: "Daemon unreachable keyed",
    });
    expect(keyedFail.ok).toBe(false);
    expect(keyedFail.error).toContain("根会话身份登记失败");
    expect(getStartMessages(workerSent)).toHaveLength(0);

    const keylessFail = await mgr.sendMessage({
      sessionId: keylessSess.id,
      text: "Daemon unreachable keyless",
    });
    expect(keylessFail.ok).toBe(false);
    expect(keylessFail.error).toContain("根会话身份登记失败");
    expect(getStartMessages(workerSent)).toHaveLength(0);

    // Creating a new session against an unreachable daemon also fails closed (never swallowed)
    await expect(
      mgr.createSession({
        title: "Create Against Dead Daemon",
        profileId: "deepseek",
      }),
    ).rejects.toThrow(/根会话身份登记失败/);
    expect(getStartMessages(workerSent)).toHaveLength(0);
  }, 30_000);
});

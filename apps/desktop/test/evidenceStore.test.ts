import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { McpClient } from "@earendil-works/pi-mcp";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  createEvidenceTools, EvidenceStore, previewEvidence, redactEvidenceText,
  type EvidenceScope, type EvidenceAccess,
} from "../src/workers/pi/evidenceStore.js";
import { formatMcpToolResultForPi, projectMcpModelOutput } from "../src/workers/pi/mcpModelOutput.js";
import { listScopedNavisMcpTools, PiMcpToolAggregator } from "../src/workers/pi/piMcpBridge.js";
import { createAgentRuntimeWorkerController } from "../src/workers/agentRuntimeWorker.js";
import {
  createNavisCompactionExtension, estimateTextTokens, softPrunePiMessages,
} from "../src/workers/pi/navisCompactionExtension.js";
import { NAVIS_TOOL_ORIGIN } from "../src/workers/pi/types.js";

const tool = "mcp__navis__k8s_get_pod_logs";
const stores: EvidenceStore[] = [];
const target = { clusterId: "private-cluster-a", namespace: "orders", pod: "gateway" };
function setup(session = "s1"): EvidenceAccess {
  const store = new EvidenceStore(session);
  stores.push(store);
  const scope: EvidenceScope = {
    taskScope: "run1", targetId: "target", leafId: "leaf", isAuthorized: () => true,
  };
  return { store, scope };
}

afterEach(() => {
  for (const store of stores.splice(0)) store.clear();
});

function logs(lines: string[], truncated = false) {
  return {
    entries: lines.map((line, i) => ({ tsMs: 1700000000000 + i, container: "gateway", line })),
    truncated,
  };
}

function fixture(kind: "502" | "normal" | "sensitive") {
  const lines = Array<string>(10000).fill("GET /orders HTTP 200 ok");
  if (kind === "502") {
    for (const n of [1, 5000, 10000]) lines[n - 1] = "HTTP 502 上游不可用";
  }
  if (kind === "sensitive") {
    lines[4999] = "x".repeat(3940) + " Authoriz";
    lines[5000] = "ation: fake-canary";
  }
  return { structuredContent: logs(lines, true), content: [] };
}

describe("restricted Pod evidence", () => {
  it("benchmarks the original projection and two authorized lookups on a synthetic 10k-line tail", () => {
    const access = setup();
    const raw = fixture("502");
    const start = performance.now();
    const original = projectMcpModelOutput(tool, target, raw);
    const before = performance.now();
    const projected = formatMcpToolResultForPi(tool, target, raw, { ...access, toolCallId: "request" });
    const id = projected.details.evidenceId!;
    const hits = access.store.query(access.scope, { query: "502", id });
    const detail = access.store.query(access.scope, { id, startLine: 4999, endLine: 5001 });
    const end = performance.now();
    const text = projected.content.map((p) => p.type === "text" ? p.text : "").join("");
    const baselineTokens = estimateTextTokens(original.text);
    const projectedTokens = estimateTextTokens(text + hits + detail);
    console.info("502 fixture", { node: process.version, platform: process.platform, baselineTokens,
      projectedTokens, baselineMs: before - start, captureAndReadMs: end - before });
    expect(projectedTokens).toBeLessThanOrEqual(baselineTokens);
    expect(original.text.match(/HTTP 502/g)).toHaveLength(1);
    expect(hits.match(/^\d+ @/gm)).toEqual(["1 @", "5000 @", "10000 @"]);
    expect(detail).toContain("5000 @");
    expect(detail).toContain("sourceTruncated=true");
    expect(detail).not.toContain("10000 @");
    expect(access.store.query(access.scope, { query: "不可用", fromMs: 1700000004999, toMs: 1700000004999 }))
      .toContain("5000 @");
    const normal = access.store.capture(access.scope, "normal", fixture("normal").structuredContent)!;
    expect(access.store.query(access.scope, { query: "HTTP 502", id: normal.id })).toBe("No matching evidence.");
  });

  it("never falls back to raw MCP data on sensitive, oversized, malformed, image or error payloads", () => {
    const access = setup();
    const opts = { ...access, toolCallId: "test" };
    for (const payload of [
      fixture("sensitive").structuredContent, logs(["auth", "orization: fake-canary"]),
      logs(["token=fake-canary"]), logs(["-----BEGIN PRIVATE KEY-----", "fake-canary"]),
      logs(["x".repeat(4100)]), logs(Array(1100).fill("x".repeat(1024))),
      { entries: [{ secret: "fake-canary" }] }, null,
    ]) {
      const out = formatMcpToolResultForPi(tool, target, {
        structuredContent: payload,
        content: [{ type: "image", data: "fake-canary" }, { type: "text", text: "fake-canary" }],
      }, opts);
      expect(out.details.evidenceId).toBeUndefined();
      expect(JSON.stringify(out)).not.toContain("fake-canary");
      expect(access.store.refs(access.scope)).toEqual([]);
    }
    expect(() => formatMcpToolResultForPi(tool, target, {
      isError: true, content: [{ type: "text", text: "fake-canary" }],
    }, opts)).toThrow("unavailable");
    expect(redactEvidenceText("url=https://caller:fake-canary@example.org")).not.toContain("fake-canary");
    const event = formatMcpToolResultForPi("mcp__navis__k8s_get_events", target, {
      content: [{ type: "text", text: "fake-canary" }],
      structuredContent: { events: [
        { message: "issue in " + target.clusterId },
        { message: 'event includes {"token":"fake-canary"}' },
      ], total: 2, extra: "fake-canary" },
    }, opts);
    expect(JSON.stringify(event)).toContain("issue in [cluster]");
    expect(JSON.stringify(event)).not.toContain(target.clusterId);
    expect(JSON.stringify(event)).not.toContain("fake-canary");
    expect(access.store.refs(access.scope)).toEqual([]);
  });

  it("attributes scoped resources and events to their typed source and marks partial pages",()=>{
    const {store,scope}=setup();
    scope.runId="investigation";
    for(const [name,key] of [["k8s_get_events","events"],["k8s_list_resources","items"]] as const){
      const out=formatMcpToolResultForPi("mcp__navis__"+name,target,{
        structuredContent:{[key]:[{message:target.clusterId+" healthy"}],total:1},
      },{store,scope,toolCallId:name});
      const id=out.details.evidenceId!;
      expect(store.hasSource(scope,[id],name)).toBe(true);
      expect(store.hasSource(scope,[id],"k8s_get_pod_logs")).toBe(false);
      expect(previewEvidence({store,scope},id)).toContain(name);
      expect(previewEvidence({store,scope},id)).not.toContain(target.clusterId);
    }
    const partial=store.capturePage(scope,"partial","k8s_list_resources",[{name:"p"}],true)!;
    expect(store.hasSource(scope,[partial.id])).toBe(false);
  });

  it("binds opaque IDs to store, target, lineage and explicit cross-attempt handoff", () => {
    const access = setup();
    const { store, scope } = access;
    const { id } = store.capture(scope, "a", logs(["private-cluster-a message"]), target.clusterId)!;
    expect(previewEvidence(access, id)).toContain("message");
    expect(previewEvidence(access, id)).not.toContain(target.clusterId);
    expect(previewEvidence(setup("s2"), id)).toBeUndefined();
    for (const change of [
      { targetId: "other" }, { taskScope: "other" }, { leafId: "other" },
      { visibleLeafIds: () => [] }, { isAuthorized: () => false },
      { isAuthorized: () => { throw new Error("revoked"); } },
    ]) {
      const s = { ...scope, ...change };
      expect(store.query(s, { id })).toContain("expired");
      expect(previewEvidence({ store, scope: s }, id)).toBeUndefined();
    }
    const reviewer = { ...scope, taskScope: "review", leafId: "child", allowedRefs: [id],
      visibleLeafIds: () => ["leaf", "child"] };
    expect(store.query(reviewer, { id })).toContain("message");
    store.revoke("run1");
    expect(store.query(reviewer, { id })).toContain("expired");
    const last = store.capture(scope, "b", logs(["message"]))!;
    store.clear();
    expect(store.query(scope, { id: last.id })).toContain("expired");
  });

  it("evicts old records under session and worker quotas, and limits model query pages", () => {
    const payload = logs(Array(990).fill("a".repeat(1000)));
    const access = setup();
    const first = access.store.capture(access.scope, "first", payload)!;
    for (let i = 0; i < 8; i++) access.store.capture(access.scope, "id" + i, payload);
    expect(access.store.refs(access.scope)).toHaveLength(8);
    expect(previewEvidence(access, first.id)).toBeUndefined();
    for (let n = 0; n < 8; n++) {
      expect(estimateTextTokens(access.store.query(access.scope, { startLine: 1, endLine: 1 })))
        .toBeLessThanOrEqual(2000);
    }
    expect(access.store.query(access.scope, {})).toContain("exhausted");
    for (let s = 2; s <= 6; s++) {
      const { store, scope } = setup("s" + s);
      for (let i = 0; i < 8; i++) store.capture(scope, "id" + i, payload);
    }
    expect(access.store.refs(access.scope)).toEqual([]);
  });

  it("rechecks authorization before and after scoped daemon I/O, and suppresses raw failures", async () => {
    const access = setup();
    let valid = true;
    access.scope.isAuthorized = () => valid;
    const request = vi.fn(async () => ({
      structuredContent: logs(["ok"]), content: [{ type: "text", text: "fake-canary" }],
    }));
    const client = {
      listTools: async () => [{ name: "k8s_get_pod_logs", annotations: { readOnlyHint: true }, inputSchema: { type: "object" } }],
      request,
    } as unknown as McpClient;
    const [logsTool] = await listScopedNavisMcpTools({
      client, sessionId: "s1", taskScope: "run1", readOnly: true, evidence: access,
    });
    access.scope.clusterId = target.clusterId;
    access.scope.namespace = target.namespace;
    const run = () => logsTool!.execute("call", { ...target, clusterId: "authorized-cluster" }, undefined, undefined, {} as never);
    await expect(logsTool!.execute("call", target, undefined, undefined, {} as never)).rejects.toThrow("alias");
    await expect(logsTool!.execute("call", { ...target, clusterId: "authorized-cluster", namespace: "other" },
      undefined, undefined, {} as never)).rejects.toThrow("namespace");
    valid = false;
    await expect(run()).rejects.toThrow("denied");
    expect(request).not.toHaveBeenCalled();
    valid = true;
    request.mockRejectedValueOnce(new Error("fake-canary"));
    await expect(run()).rejects.toThrow("Investigation tool failed.");
    const successful = await run();
    expect(request).toHaveBeenCalledWith("tools/call", expect.objectContaining({ arguments: target }), expect.anything());
    expect(JSON.stringify(successful)).not.toContain("fake-canary");
    const tools = createEvidenceTools(access);
    expect(tools.map((t) => t[NAVIS_TOOL_ORIGIN])).toEqual(["navis-host", "navis-host"]);
    const hits = await tools[0]!.execute("search", { query: "ok" }, undefined, undefined, {} as never);
    expect(JSON.stringify(hits)).toContain("ev_");
    const pending = run();
    valid = false;
    await expect(pending).rejects.toThrow("denied");
    expect(access.store.refs(access.scope)).toEqual([]);
  });

  it("binds main Pi results to branch ancestry and invalidates them on target or lease changes", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-evidence-"));
    const sessionId = "evidence-test";
    const faux = fauxProvider({
      provider: "faux-evidence", api: "faux-evidence-api",
      models: [{ id: "agent", name: "Agent", contextWindow: 128000, maxTokens: 4096 }],
    });
    let recalled = "";
    faux.setResponses([
      fauxAssistantMessage("start"),
      fauxAssistantMessage([fauxToolCall(tool, target)]), fauxAssistantMessage("log result"),
      fauxAssistantMessage("large turn"),
      fauxAssistantMessage("summary without any IDs"),
      (ctx) => { recalled = JSON.stringify(ctx); return fauxAssistantMessage("after compaction"); },
      fauxAssistantMessage([fauxToolCall(tool, { ...target, pod: "other" })]), fauxAssistantMessage("next"),
    ]);
    const request = vi.fn(async () => ({
      structuredContent: logs(["status 502"]), content: [{ type: "text", text: "raw-canary" }],
    }));
    const client = {
      listTools: async () => [{
        name: "k8s_get_pod_logs", annotations: { readOnlyHint: true },
        inputSchema: { type: "object", properties: { clusterId: { type: "string" }, namespace: { type: "string" }, pod: { type: "string" } } },
      }],
      request, close: async () => undefined,
    } as unknown as McpClient;
    const controller = createAgentRuntimeWorkerController({ postMessage: () => {} }, { piOptions: {
      ephemeralAgentDir: path.join(dir, "agent"),
      configureModelRuntime: async (manager) => {
        const rt = manager.getRuntime();
        rt.registerNativeProvider(faux.provider);
        await rt.setRuntimeApiKey("faux-evidence", "test-lease");
        return rt.getPhysicalModel("faux-evidence", "agent")!;
      },
      mcpAggregatorFactory: () => new PiMcpToolAggregator({
        sessionId, bridge: { callMcpRpc: async () => undefined }, createOpsClient: async () => client,
      }),
    } });
    try {
      await controller.handleMessage({
        type: "start_or_update_session", sessionId, workspaceDir: dir,
        executionMode: "local", mounts: [], hideGlobs: [], permissionMode: "ask",
        thinkingEnabled: false, thinkingEffort: "off", systemPrompt: "Test assistant.", skillsPrompt: "",
        endpoint: { profileId: "p", provider: "anthropic", protocol: "anthropic", model: "agent",
          proxyBaseUrl: "http://127.0.0.1:18492/proxy/p", leaseToken: "test-lease" },
        agentModelConfig: { subagentDefault: { followMain: true }, enableRoleOverrides: false, roleOverrides: {} },
        mcpConfig: { internalHostServers: [], externalMcpServers: [], navisMcp: { url: "http://127.0.0.1/mcp", token: "fake" } },
      });
      const managed = controller.getSession(sessionId)!;
      const session = managed.getAgentSession()!;
      const manager = managed.getSessionManager()!;
      const send = (text: string) => managed.sendMessage({ type: "send_message", sessionId, text });
      await send("start");
      const before = manager.getLeafId()!;
      await send("investigate");
      const after = manager.getLeafId()!;
      const history = JSON.stringify(manager.getBranch());
      expect(history).not.toContain("raw-canary");
      const id = history.match(/ev_[a-f0-9-]{36}/)?.[0];
      expect(id, history).toBeTruthy();
      const read = session.getToolDefinition("evidence_read")!;
      const result = async (ref: string) => JSON.stringify(await read.execute("read", { id: ref }, undefined, undefined, {} as never));
      expect(await result(id!)).toContain("status 502");
      expect(await managed.navigateBranch(before)).toMatchObject({ ok: true });
      expect(await result(id!)).toContain("expired");
      expect(await managed.navigateBranch(after)).toMatchObject({ ok: true });
      expect(await result(id!)).toContain("status 502");
      await send("long turn " + "a".repeat(85000));
      expect(await managed.compactSession()).toMatchObject({ compacted: true });
      await send("recall");
      expect(recalled).toContain("Authorized evidence: " + id);
      expect(await result(id!)).toContain("status 502");
      await send("other");
      expect(await result(id!)).toContain("expired");
      const next = JSON.stringify(manager.getBranch()).match(/ev_[a-f0-9-]{36}/g)!.at(-1)!;
      expect(await result(next)).toContain("status 502");
      await managed.updateMcpConfig({ internalHostServers: [], externalMcpServers: [] });
      expect(await result(next)).toContain("expired");
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      await controller.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adds host-validated evidence to outgoing summaries and leaves the session tree unchanged", async () => {
    const { store, scope } = setup();
    const { id } = store.capture(scope, "x", logs(["ok"]))!;
    const ext = createNavisCompactionExtension({
      sessionId: "s1", getContextWindow: () => 100000, getEvidenceRefs: () => store.refs(scope),
    });
    const hooks = new Map<string, (...args: unknown[]) => Promise<{ messages: AgentMessage[] } | undefined>>();
    const factory = typeof ext === "function" ? ext : ext.factory;
    await factory({ on: (name: string, handler: never) => hooks.set(name, handler) } as never);
    const event = { messages: [{ role: "compactionSummary", summary: "fact" }] };
    const ctx = { getSystemPrompt: () => "" };
    const updated = await hooks.get("context")!(event, ctx);
    expect(JSON.stringify(updated)).toContain(id);
    expect(JSON.stringify(event)).not.toContain(id);
    const old = { role: "toolResult", details: { evidenceId: id }, content: [{ type: "text", text: "a".repeat(128) }] };
    const pruned = softPrunePiMessages([old as AgentMessage], 32, 0, [id]);
    expect(JSON.stringify((pruned.messages[0] as typeof old).content)).toContain(id);
    store.clear();
    expect(await hooks.get("context")!(event, ctx)).toBeUndefined();
  });
});

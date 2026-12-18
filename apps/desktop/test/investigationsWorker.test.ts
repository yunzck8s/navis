import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { investigation502, ModelProfileSchema, CoworkSessionSchema } from "@navis/ipc-contract";
import { AgentRuns } from "../src/main/agentRuns.js";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createAgentRuntimeWorkerController } from "../src/workers/agentRuntimeWorker.js";
import type {
  AgentWorkerOutboundMessage,
  InvestigationReply,
  InvestigationRequest,
} from "../src/workers/workerMessages.js";

type Start = Extract<InvestigationRequest, { type: "investigate" }>;
type Terminal = Extract<InvestigationReply, { type: "investigation_result" }>;
type ModelRequest = {
  model: string;
  messages: { role: string; content: unknown }[];
  tools: { function: { name: string } }[];
};
type Answer = string | { name: string; args: Record<string, unknown> };

function oracle(attemptId: string): Start {
  return {
    type: "investigate",
    sessionId: "worker-session",
    runId: "worker-run",
    attemptId,
    targetId: "stable-target",
    clusterId: "internal-cluster-837",
    namespace: "orders",
    leafId: "source-leaf",
    goal: "Review the gateway issue",
    instructions: "Check independent evidence",
    allowedRefs: [],
    deadline: Date.now() + 15_000,
    profile: {
      id: "ops.oracle",
      baseRole: "Review",
      capabilities: ["evidence-read"],
      instructions: "Report counterexamples",
      maxSteps: 8,
      skills: [],
    },
  };
}

function finishTurn(res: ServerResponse, answer: Answer) {
  const tool = typeof answer !== "string";
  const delta = tool
    ? {
        tool_calls: [
          {
            index: 0,
            id: "call_01",
            type: "function",
            function: { name: answer.name, arguments: JSON.stringify(answer.args) },
          },
        ],
      }
    : { content: answer };
  const data = {
    id: "completion-1",
    object: "chat.completion.chunk",
    model: "fixture",
    created: 1700000000,
    choices: [
      {
        index: 0,
        delta: { role: "assistant", ...delta },
        finish_reason: tool ? "tool_calls" : "stop",
      },
    ],
    usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
  };
  if (!res.headersSent) res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`);
}

afterEach(() => vi.unstubAllEnvs());

/** Real router, Pi AgentSession, model transport, approval hooks and MCP client.
 * Both wire peers are test fixtures bound to the same ephemeral loopback port. */
async function fixture(...answers: Answer[]) {
  vi.stubEnv("NO_PROXY", "127.0.0.1");
  vi.stubEnv("no_proxy", "127.0.0.1");
  let graph: AgentRuns | undefined;
  const events: AgentWorkerOutboundMessage[] = [];
  const modelRequests: ModelRequest[] = [];
  const mcpRequests: { method: string; params: Record<string, unknown> }[] = [];
  const auth: (string | undefined)[] = [];
  const unexpected: string[] = [];
  let disconnected = false;
  let waiting: ServerResponse | undefined;
  const server = createServer(async (req, res) => {
    let data = "";
    req.setEncoding("utf8");
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data || "{}");
    if (req.headers["x-navis-session-id"] !== "worker-session")
      unexpected.push("wrong root session");
    if (req.url === "/proxy/fixture/chat/completions") {
      modelRequests.push(body);
      auth.push(req.headers.authorization);
      if (graph) {
        const names = (body as ModelRequest).tools.map((t) => t.function.name);
        const history = (body as ModelRequest).messages;
        if (history.some((m) => m.role === "tool")) return finishTurn(res, "Inspected gateway 502");
        const clusterId = "authorized-cluster";
        if (names.includes("mcp__navis__k8s_get_pod_logs"))
          return finishTurn(res, {
            name: "mcp__navis__k8s_get_pod_logs",
            args: { clusterId, namespace: "orders", pod: "gateway" },
          });
        if (names.includes("mcp__navis__k8s_list_resources"))
          return finishTurn(res, {
            name: "mcp__navis__k8s_list_resources",
            args: {
              clusterId,
              namespaces: ["orders"],
              gvr: JSON.stringify(history).includes("endpointslices")
                ? "discovery.k8s.io/v1/endpointslices"
                : "v1/pods",
            },
          });
        return finishTurn(res, { name: "evidence_search", args: { query: "502" } });
      }
      const next = answers.shift();
      if (next !== undefined) return finishTurn(res, next);
      // Hold the request open until the controller aborts the running model.
      waiting = res;
      res.once("close", () => {
        disconnected = true;
      });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      return;
    }
    if (req.url === "/mcp" && req.headers.authorization === "Bearer fixture-mcp") {
      mcpRequests.push(body);
      let result: unknown;
      switch (body.method) {
        case "server/discover":
          result = { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } };
          break;
        case "tools/list":
          result = {
            tools: [
              "k8s_get_pod_logs",
              "k8s_list_clusters",
              ...(graph ? ["k8s_list_resources", "k8s_get_events"] : []),
            ].map((name) => ({
              name,
              description: "Read test logs",
              annotations: { readOnlyHint: true },
              inputSchema:
                name === "k8s_list_resources"
                  ? {
                      type: "object",
                      required: ["clusterId", "namespaces", "gvr"],
                      properties: {
                        clusterId: { type: "string" },
                        namespaces: { type: "array", items: { type: "string" } },
                        gvr: { type: "string" },
                      },
                    }
                  : {
                      type: "object",
                      required: ["clusterId", "namespace", "pod"],
                      properties: {
                        clusterId: { type: "string" },
                        namespace: { type: "string" },
                        pod: { type: "string" },
                      },
                    },
            })),
          };
          break;
        case "tools/call":
          result = {
            content: [{ type: "text", text: "NEVER-PROJECT-UNVERIFIED-CONTENT" }],
            structuredContent:
              body.params.name === "k8s_list_resources"
                ? { items: [{ name: "gateway", readyCount: 0 }], total: 1 }
                : {
                    truncated: false,
                    entries: [
                      {
                        tsMs: 1700000000000,
                        line: "internal-cluster-837 upstream 502",
                        container: "nginx",
                      },
                    ],
                  },
          };
          break;
        default:
          unexpected.push(body.method);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
      return;
    }
    unexpected.push(req.url ?? "missing URL");
    res.writeHead(400).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback socket");
  const base = `http://127.0.0.1:${address.port}`;
  const controller = createAgentRuntimeWorkerController({
    postMessage: (msg) => {
      events.push(msg);
      if (graph && msg.type.startsWith("investigation_"))
        void graph.receive(msg as InvestigationReply);
    },
  });
  const send = (msg: InvestigationRequest) => controller.handleMessage(msg);
  onTestFinished(async () => {
    await controller.shutdown();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(unexpected).toEqual([]);
  });
  const lease = (
    attemptId: string,
  ): Extract<InvestigationRequest, { type: "investigation_lease" }> => ({
    type: "investigation_lease",
    attemptId,
    endpoint: {
      proxyBaseUrl: base + "/proxy/fixture",
      profileId: "fixture",
      provider: "custom",
      protocol: "openai-chat",
      model: "fixture",
      leaseToken: "fixture-model-" + attemptId,
    },
    mcpEndpoint: { url: base + "/mcp", token: "fixture-mcp" },
  });
  const grant = (attemptId: string) => send(lease(attemptId));
  async function start(input: Start) {
    const { attemptId } = input;
    const running = send(input);
    await vi.waitFor(() =>
      expect(events).toContainEqual({ type: "investigation_ready", attemptId }),
    );
    return async () => {
      await running;
      const results = events.filter(
        (msg): msg is Terminal =>
          msg.type === "investigation_result" && msg.attemptId === attemptId,
      );
      expect(results).toHaveLength(1);
      return results[0];
    };
  }
  const resume = (answer: Answer, ...next: Answer[]) => {
    if (!waiting) throw new Error("No pending model request");
    answers.push(...next);
    // A flush of the initial headers prevents a second writeHead.
    const response = waiting;
    waiting = undefined;
    finishTurn(response, answer);
  };
  return {
    events,
    modelRequests,
    mcpRequests,
    auth,
    start,
    grant,
    send,
    resume,
    lease,
    connect: (m: AgentRuns) => {
      graph = m;
    },
    disconnected: () => disconnected,
  };
}

describe("Pi Worker investigation protocol", () => {
  it("runs the full 502 graph through Main, Pi sessions, scoped MCP and one evidence review", async () => {
    const f = await fixture();
    const dir = mkdtempSync(join(tmpdir(), "navis 调查 502 "));
    const session = CoworkSessionSchema.parse({
      id: "worker-session",
      profileId: "fixture",
      model: "fixture",
      title: "t",
      createdAt: "",
      updatedAt: "",
      permissionMode: "ask",
      executionMode: "local",
      status: "idle",
      pendingApprovals: 0,
      mountCount: 0,
      outputCount: 0,
      timeline: [],
      workspaceDir: dir,
      uploads: [],
      mounts: [],
      outputs: [],
    });
    const profile = ModelProfileSchema.parse({
      id: "fixture",
      provider: "custom",
      name: "test",
      protocol: "openai-chat",
      track: "api-key",
      baseUrl: "http://127.0.0.1",
      model: "fixture",
      authHeader: "bearer",
      hasApiKey: true,
    });
    const revoke = vi.fn(async () => ({ ok: true }));
    const manager = new AgentRuns(dir, {
      session: () => session,
      profiles: async () => [profile],
      routing: () => ({
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      }),
      skill: () => null,
      send: (msg) => {
        void f.send(msg);
      },
      issue: async (_run, t) => f.lease(t.attemptId),
      revoke,
    });
    f.connect(manager);
    onTestFinished(async () => {
      await manager.shutdown();
      rmSync(dir, { recursive: true, force: true });
    });
    const sessionId = session.id;
    const input = {
      sessionId,
      graph: investigation502,
      clusterId: "internal-cluster-837",
      namespace: "orders",
      background: false,
      prompt: "找出 502 故障",
    };
    const { digest } = await manager.command({ action: "preview", input });
    await manager.command({ action: "start", input, digest: digest!, commandId: randomUUID() });
    await vi.waitFor(() => expect(manager.hasActive()).toBe(false), { timeout: 7000 });
    const [run] = (await manager.command({ action: "list", sessionId })).runs!;
    expect(run.tasks.map((t) => t.status)).toEqual(["done", "done", "done", "done"]);
    expect(revoke).toHaveBeenCalledTimes(4);
    expect(f.modelRequests).toHaveLength(8);
    expect(JSON.stringify(f.modelRequests)).not.toContain(input.clusterId);
    expect(f.mcpRequests.filter((r) => r.method === "tools/call")).toHaveLength(3);
    const log = run.tasks[1].evidenceRefs[0];
    expect(run.tasks[3].evidenceRefs).toEqual([log]);
    const preview = await manager.command({
      action: "evidence",
      sessionId,
      runId: run.runId,
      taskId: run.tasks[3].taskId,
      ref: log,
    });
    expect(preview.text).toContain("upstream 502");
  }, 12000);
  it("waits for the matching lease, exposes only oracle tools and executes an evidence search", async () => {
    const f = await fixture(
      { name: "evidence_search", args: { query: "502" } },
      "Missing evidence",
    );
    const input = oracle("oracle");
    const result = await f.start(input);
    await f.grant("unrelated");
    expect(f.modelRequests).toHaveLength(0);
    await f.grant(input.attemptId);
    expect(await result()).toMatchObject({
      status: "done",
      summary: "Missing evidence",
      toolCount: 1,
      tokens: 26,
    });
    expect(f.mcpRequests).toHaveLength(0);
    expect(f.auth).toEqual(["Bearer fixture-model-oracle", "Bearer fixture-model-oracle"]);
    expect(f.modelRequests).toHaveLength(2);
    for (const req of f.modelRequests) {
      expect(req.model).toBe("fixture");
      expect(req.tools.map((t) => t.function.name).sort()).toEqual([
        "evidence_read",
        "evidence_search",
      ]);
      const text = JSON.stringify(req.messages);
      for (const prompt of [input.goal, input.instructions, input.profile.instructions])
        expect(text).toContain(prompt);
      expect(text).not.toContain(input.clusterId);
      expect(text).not.toContain("fixture-model");
    }
    expect(JSON.stringify(f.modelRequests[1].messages.find((m) => m.role === "tool"))).toContain(
      "Evidence unavailable",
    );
    expect(f.events.map((m) => m.type)).toEqual([
      "investigation_ready",
      "investigation_progress",
      "investigation_progress",
      "investigation_progress",
      "investigation_result",
    ]);
    await f.send(input);
    expect(f.modelRequests).toHaveLength(2);
  });

  it("rejects a late grant after cancellation and aborts an active stream", async () => {
    const f = await fixture();
    const pending = await f.start(oracle("pending"));
    await f.send({ type: "investigation_stop", attemptId: "pending" });
    expect(await pending()).toMatchObject({ status: "stopped", toolCount: 0 });
    await f.grant("pending");
    expect(f.modelRequests).toHaveLength(0);
    const active = await f.start(oracle("active"));
    await f.grant("active");
    await vi.waitFor(() => expect(f.modelRequests).toHaveLength(1), { timeout: 3000 });
    await f.send({ type: "investigation_steer", attemptId: "active", text: "latest instruction" });
    expect(f.events.at(-1)).toMatchObject({ instruction: "已排入下一安全轮次" });
    await f.send({ type: "investigation_stop", attemptId: "active" });
    expect(await active()).toMatchObject({ status: "stopped" });
    expect(f.events.at(-2)).toMatchObject({
      instruction: expect.stringMatching(/^未(确认)?投递$/),
    });
    expect(f.events).not.toContainEqual(expect.objectContaining({ instruction: "已应用" }));
    await vi.waitFor(() => expect(f.disconnected()).toBe(true));
    expect(f.auth).toEqual(["Bearer fixture-model-active"]);
  });

  it("fails before sending a prompt when the daemon omits a required read-only tool", async () => {
    const f = await fixture("Should not reach the model");
    const input = oracle("missing-tool");
    input.profile = {
      ...input.profile,
      id: "ops.cluster",
      baseRole: "Explore",
      capabilities: ["resources", "events"],
    };
    const completed = await f.start(input);
    await f.grant(input.attemptId);
    expect(await completed()).toMatchObject({
      status: "error",
      toolCount: 0,
      tokens: 0,
      evidenceRefs: [],
    });
    expect(f.mcpRequests.map((r) => r.method)).toEqual(["server/discover", "tools/list"]);
    expect(f.modelRequests).toHaveLength(0);
  });

  it("blocks a model-supplied namespace outside the granted target before MCP execution", async () => {
    const f = await fixture(
      {
        name: "mcp__navis__k8s_get_pod_logs",
        args: { clusterId: "authorized-cluster", namespace: "other", pod: "api" },
      },
      "No accessible logs",
    );
    const input = oracle("wrong-target");
    input.profile = {
      ...input.profile,
      id: "ops.log-analyst",
      baseRole: "Explore",
      capabilities: ["pod-logs"],
    };
    const completed = await f.start(input);
    await f.grant(input.attemptId);
    expect(await completed()).toMatchObject({
      status: "truncated",
      summary: "No accessible logs",
      evidenceRefs: [],
    });
    expect(f.mcpRequests.map((r) => r.method)).toEqual(["server/discover", "tools/list"]);
    expect(JSON.stringify(f.modelRequests)).not.toContain(input.clusterId);
  });

  it("rejects invented evidence, missing grants and no-op log investigations", async () => {
    const fake = "ev_00000000-0000-4000-8000-000000000000";
    const f = await fixture("Claim " + fake, "No logs fetched");
    const forged = await f.start(oracle("forged"));
    await f.grant("forged");
    expect(await forged()).toMatchObject({
      status: "truncated",
      summary: "Claim [未核验的证据引用]",
      evidenceRefs: [],
    });
    await f.send({ ...oracle("expired"), allowedRefs: [fake] });
    expect(f.events.at(-1)).toMatchObject({
      type: "investigation_result",
      status: "truncated",
      tokens: 0,
      toolCount: 0,
      evidenceRefs: [],
    });
    const logs = oracle("no-op");
    logs.profile = {
      ...logs.profile,
      id: "ops.log-analyst",
      baseRole: "Explore",
      capabilities: ["pod-logs"],
    };
    const completed = await f.start(logs);
    await f.grant(logs.attemptId);
    expect(await completed()).toMatchObject({
      status: "truncated",
      toolCount: 0,
      evidenceRefs: [],
    });
    expect(f.modelRequests).toHaveLength(2);
  });

  it("confirms steering only on an observed user message, without leaking instruction text", async () => {
    const f = await fixture();
    const attemptId = "steer";
    const completed = await f.start(oracle(attemptId));
    const steer = () => f.send({ type: "investigation_steer", attemptId, text: "steering-canary" });
    await steer();
    expect(f.events.at(-1)).toMatchObject({ instruction: "未投递" });
    await f.grant(attemptId);
    await vi.waitFor(() => expect(f.modelRequests).toHaveLength(1), { timeout: 3000 });
    await steer();
    expect(f.events.at(-1)).toMatchObject({ instruction: "已排入下一安全轮次" });
    f.resume({ name: "evidence_search", args: { query: "502" } }, "Final answer");
    expect(await completed()).toMatchObject({ status: "done", summary: "Final answer" });
    expect(f.events).toContainEqual(expect.objectContaining({ instruction: "已应用" }));
    expect(JSON.stringify(f.events)).not.toContain("steering-canary");
    expect(JSON.stringify(f.modelRequests[1].messages)).toContain("steering-canary");
  });

  it("uses the scoped MCP lease, redacts log evidence, passes only allowed refs to review and clears previews", async () => {
    const f = await fixture(
      {
        name: "mcp__navis__k8s_get_pod_logs",
        args: { clusterId: "authorized-cluster", namespace: "orders", pod: "api" },
      },
      "Logs inspected",
      { name: "evidence_search", args: { query: "502" } },
      "Reviewed",
      { name: "evidence_search", args: { query: "502" } },
      "No access",
      "Received but never read",
    );
    const logs = oracle("logs");
    logs.profile = {
      ...logs.profile,
      id: "ops.log-analyst",
      baseRole: "Explore",
      capabilities: ["pod-logs", "evidence-read"],
    };
    const completed = await f.start(logs);
    await f.grant("logs");
    const result = await completed();
    expect(result).toMatchObject({ status: "done", summary: "Logs inspected", toolCount: 1 });
    expect(f.mcpRequests.map((r) => r.method)).toEqual([
      "server/discover",
      "tools/list",
      "tools/call",
    ]);
    expect(f.mcpRequests[2].params).toMatchObject({
      name: "k8s_get_pod_logs",
      arguments: { clusterId: logs.clusterId, namespace: "orders", pod: "api" },
    });
    expect(f.modelRequests[0].tools.map((t) => t.function.name).sort()).toEqual([
      "evidence_read",
      "evidence_search",
      "mcp__navis__k8s_get_pod_logs",
    ]);
    expect(result.evidenceRefs).toHaveLength(1);
    const [ref] = result.evidenceRefs;
    const review = await f.start({ ...oracle("review"), allowedRefs: [ref] });
    await f.grant("review");
    expect(await review()).toMatchObject({
      status: "done",
      summary: "Reviewed",
      evidenceRefs: [ref],
    });
    const modelInput = JSON.stringify(f.modelRequests);
    expect(modelInput).not.toContain(logs.clusterId);
    expect(modelInput).not.toContain("NEVER-PROJECT-UNVERIFIED-CONTENT");
    expect(JSON.stringify(f.modelRequests[3].messages)).toContain("[cluster] upstream 502");
    const sibling = await f.start(oracle("sibling"));
    await f.grant("sibling");
    expect(await sibling()).toMatchObject({ status: "done", evidenceRefs: [] });
    expect(JSON.stringify(f.modelRequests[5].messages)).toContain("Evidence unavailable");
    expect(JSON.stringify(f.modelRequests[5].messages)).not.toContain("upstream 502");
    const idle = await f.start({ ...oracle("unused-grant"), allowedRefs: [ref] });
    await f.grant("unused-grant");
    expect(await idle()).toMatchObject({ evidenceRefs: [] });
    await f.send({ ...oracle("wrong-run"), runId: "another-run", allowedRefs: [ref] });
    expect(f.events.at(-1)).toMatchObject({ status: "truncated", toolCount: 0 });
    await f.send({
      type: "investigation_preview",
      attemptId: "unused-grant",
      requestId: "unused",
      ref,
    });
    expect(f.events.at(-1)).toMatchObject({ requestId: "unused", text: undefined });
    const preview = (requestId: string) =>
      f.send({ type: "investigation_preview", attemptId: "review", ref, requestId });
    await preview("before");
    expect(f.events.at(-1)).toMatchObject({ text: expect.stringContaining("upstream 502") });
    await f.send({ type: "investigation_clear", sessionId: logs.sessionId, runId: logs.runId });
    await preview("after");
    expect(f.events.at(-1)).toMatchObject({
      type: "investigation_preview_result",
      requestId: "after",
      text: undefined,
    });
  });
});

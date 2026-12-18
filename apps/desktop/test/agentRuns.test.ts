import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import {
  AgentRunCommandSchema,
  CoworkSessionSchema,
  ModelProfileSchema,
  investigation502,
  InvestigationGraphSchema,
} from "@navis/ipc-contract";
import { AgentRuns } from "../src/main/agentRuns.js";
import { parseProfile } from "../src/main/agentProfiles.js";
import type { InvestigationRequest } from "../src/workers/workerMessages.js";

const dirs: string[] = [];
const managers: AgentRuns[] = [];
afterEach(async () => {
  for (const m of managers.splice(0)) await m.shutdown();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "navis-agent-runs-"));
  dirs.push(dir);
  const session = CoworkSessionSchema.parse({
    id: "cw-test",
    profileId: "model1",
    model: "model",
    title: "title",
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
  const model = ModelProfileSchema.parse({
    id: "model1",
    provider: "openai",
    name: "one",
    protocol: "openai-chat",
    track: "api-key",
    baseUrl: "http://localhost",
    model: "model",
    authHeader: "bearer",
    hasApiKey: true,
  });
  const messages: InvestigationRequest[] = [];
  const issue = vi.fn(async () => ({
    endpoint: {
      profileId: "model1",
      model: "model",
      provider: "openai",
      protocol: model.protocol,
      leaseToken: "private-lease-marker",
      proxyBaseUrl: "http://localhost",
    },
  }));
  const revoke = vi.fn(async () => ({ ok: true }));
  const create = () => {
    const m = new AgentRuns(dir, {
      session: (id) => (id === session.id ? session : null),
      profiles: async () => [model],
      routing: () => ({
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      }),
      skill: () => null,
      send: (msg) => messages.push(msg),
      issue,
      revoke,
    });
    managers.push(m);
    return m;
  };
  const m = create();
  const input = {
    sessionId: session.id,
    clusterId: "cluster-private",
    namespace: "default",
    prompt: "查找异常",
    background: false,
    graph: investigation502,
  };
  const start = async (data = input) => {
    const preview = await m.command({ action: "preview", input: data });
    const cmd = {
      action: "start" as const,
      input: data,
      digest: preview.digest ?? "",
      commandId: randomUUID(),
    };
    await m.command(cmd);
    return cmd;
  };
  const list = async () =>
    structuredClone((await m.command({ action: "list", sessionId: session.id })).runs ?? []);
  const done = (attemptId: string, status: "done" | "error" | "stopped" = "done", seq = 2) =>
    m.receive({
      type: "investigation_result",
      attemptId,
      seq,
      status,
      summary: "result",
      tokens: 6,
      toolCount: 1,
      evidenceRefs: [],
    });
  return { dir, m, create, input, session, model, messages, revoke, issue, start, list, done };
}
it("requires ordered, bounded, strict workflows and safe role data", () => {
  expect(
    InvestigationGraphSchema.safeParse({
      ...investigation502,
      nodes: [...investigation502.nodes].reverse(),
    }).success,
  ).toBe(false);
  expect(InvestigationGraphSchema.safeParse({ ...investigation502, maxAttempts: 2 }).success).toBe(
    false,
  );
  expect(AgentRunCommandSchema.safeParse({ action: "catalog", role: "General" }).success).toBe(
    false,
  );
  const doc =
    "---\nschemaVersion: 1\nid: team.review\nbaseRole: Review\ncapabilities: [events]\n---\nCheck events";
  expect(parseProfile(doc).id).toBe("team.review");
  for (const invalid of [
    doc.replace("Review", "General"),
    doc.replace("[events]", "[bash]"),
    doc.replace("team.review", "../bad"),
    doc.replace("id:", "run:"),
  ])
    expect(() => parseProfile(invalid)).toThrow();
});
it("preflights scoped grants, deduplicates submission and results, and joins exactly once", async () => {
  const { m, start, list, messages, issue, done, revoke, session, dir } = setup();
  const cmd = await start();
  await m.command(cmd);
  const [r] = await list();
  expect(messages).toHaveLength(3);
  expect(JSON.stringify(messages)).not.toContain("private-lease-marker");
  for (const msg of messages)
    if (msg.type === "investigate") expect(msg.goal).not.toContain("cluster-private");
  expect(issue).not.toHaveBeenCalled();
  const id = r.tasks[0].attemptId;
  await m.receive({ type: "investigation_ready", attemptId: id });
  await vi.waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
  await m.receive({ type: "investigation_ready", attemptId: id });
  await m.receive({
    type: "investigation_progress",
    attemptId: id,
    seq: 1,
    tokens: 3,
    toolCount: 1,
  });
  await done(id);
  await done(id);
  expect(revoke).toHaveBeenCalledTimes(1);
  await done(r.tasks[1].attemptId, "error");
  await done(r.tasks[2].attemptId);
  expect(messages.filter((msg) => msg.type === "investigate")).toHaveLength(4);
  await done(r.tasks[3].attemptId);
  expect((await list())[0].tasks.map((t) => t.status)).toEqual(["done", "error", "done", "done"]);
  const record = readdirSync(join(dir, "agent-runs"), { recursive: true }).find((f) =>
    String(f).endsWith(".json"),
  );
  expect(readFileSync(join(dir, "agent-runs", String(record)), "utf8")).not.toContain(
    "private-lease-marker",
  );
  session.activeLeafId = "other";
  expect(await list()).toEqual([]);
});
it("limits background to two, skips an unsatisfied join and never resumes a stopped graph", async () => {
  const { m, input, start, list, done, messages } = setup();
  await start({ ...input, background: true });
  const [r] = await list();
  expect(messages).toHaveLength(2);
  await done(r.tasks[0].attemptId, "error");
  expect(messages).toHaveLength(3);
  await done(r.tasks[1].attemptId, "error");
  await done(r.tasks[2].attemptId);
  expect((await list())[0].tasks[3].status).toBe("skipped");
  await start();
  const [second] = await list();
  await m.command({
    action: "stop",
    sessionId: input.sessionId,
    runId: second.runId,
    revision: second.revision,
    commandId: randomUUID(),
  });
  expect((await list())[0].tasks[0].status).toBe("stopping");
  for (const t of second.tasks.slice(0, 3)) await done(t.attemptId);
  expect((await list())[0].tasks.every((t) => t.status === "stopped")).toBe(true);
});
it("rejects stale previews, sensitive inputs, read-only parents and oversized workflow requests", async () => {
  const { m, input, session, model, messages } = setup();
  const { digest } = await m.command({ action: "preview", input });
  model.model = "changed";
  await expect(
    m.command({ action: "start", input, commandId: randomUUID(), digest: digest ?? "" }),
  ).rejects.toThrow();
  await expect(
    m.command({ action: "preview", input: { ...input, prompt: "Authorization: Bearer fixture" } }),
  ).rejects.toThrow();
  session.readOnlySession = true;
  await expect(m.command({ action: "preview", input })).rejects.toThrow();
  expect(messages).toHaveLength(0);
});
it("marks unfinished attempts interrupted on restart, keeps old scopes quarantined and removes records on delete", async () => {
  const { start, create, input, messages } = setup();
  await start();
  const reopened = create();
  const { runs } = await reopened.command({ action: "list", sessionId: input.sessionId });
  expect(runs?.[0].tasks.every((t) => t.status === "interrupted")).toBe(true);
  expect(messages).toHaveLength(3);
  const { digest } = await reopened.command({ action: "preview", input });
  await expect(
    reopened.command({ action: "start", input, commandId: randomUUID(), digest: digest ?? "" }),
  ).rejects.toThrow(/隔离/);
  await reopened.close(input.sessionId, true);
  expect((await reopened.command({ action: "list", sessionId: input.sessionId })).runs).toEqual([]);
});

it("retains running work through conversation turns and cancels it on a sibling branch", async () => {
  const { m, input, session, messages, start, list } = setup();
  session.activeLeafId = "source";
  const cmd = await start({ ...input, background: true });
  const tree = [
    { id: "source", parentId: null },
    { id: "child", parentId: "source" },
    { id: "sibling", parentId: null },
  ];
  session.activeLeafId = "child";
  m.branchChanged(session.id, "child", tree);
  expect(await list()).toHaveLength(1);
  expect(messages.filter((msg) => msg.type === "investigation_stop")).toHaveLength(0);
  session.activeLeafId = "sibling";
  m.branchChanged(session.id, "sibling", tree);
  expect(await list()).toEqual([]);
  expect(messages.filter((msg) => msg.type === "investigation_stop")).toHaveLength(2);
  expect(messages).toContainEqual({
    type: "investigation_clear",
    sessionId: session.id,
    runId: cmd.commandId,
  });
});

it("stores only validated graphs and rejects duplicate template IDs", async () => {
  const { m, create } = setup();
  const save = AgentRunCommandSchema.parse({ action: "save-template", graph: investigation502 });
  await m.command(save);
  expect((await create().command({ action: "catalog" })).templates).toEqual([investigation502]);
  await expect(m.command(save)).rejects.toThrow(/模板已存在/);
  expect(
    AgentRunCommandSchema.safeParse({
      ...save,
      graph: { ...investigation502, clusterId: "secret" },
    }).success,
  ).toBe(false);
  expect(
    (await m.command({ action: "remove-template", id: investigation502.id })).templates,
  ).toEqual([]);
});

it("quarantines failed revocation and never releases a stale grant", async () => {
  const { m, input, revoke, issue, start, list, done, messages } = setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const grant = await issue();
  issue.mockClear().mockImplementationOnce(async () => {
    await gate;
    return grant;
  });
  const cmd = await start();
  const [run] = await list();
  const attemptId = run.tasks[0].attemptId;
  await m.receive({ type: "investigation_ready", attemptId });
  await vi.waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
  await m.command({
    action: "stop",
    sessionId: input.sessionId,
    runId: cmd.commandId,
    commandId: randomUUID(),
    revision: run.revision,
  });
  revoke.mockRejectedValueOnce(new Error("unavailable"));
  await done(attemptId);
  expect((await list())[0].tasks[0].status).toBe("interrupted");
  const requests = revoke.mock.calls.length;
  release();
  await vi.waitFor(() => expect(revoke.mock.calls.length).toBeGreaterThan(requests));
  expect(messages.some((msg) => msg.type === "investigation_lease")).toBe(false);
  await expect(start()).rejects.toThrow(/隔离/);
});

it("releases all main slots after 100 cancellation and failure cycles", async () => {
  const { m, input, start, done, messages } = setup();
  const data = { ...input, graph: { ...input.graph, nodes: input.graph.nodes.slice(0, 1) } };
  const accept: number[] = [],
    stop: number[] = [];
  for (let i = 0; i < 100; i++) {
    const before = performance.now();
    const cmd = await start(data);
    accept.push(performance.now() - before);
    const msg = messages.at(-1);
    if (msg?.type !== "investigate") throw new Error("未收到派发");
    if (i % 5 === 0) await done(msg.attemptId, "error");
    else {
      const startStop = performance.now();
      await m.command({
        action: "stop",
        sessionId: input.sessionId,
        runId: cmd.commandId,
        commandId: randomUUID(),
        revision: 0,
      });
      expect(messages.at(-1)).toEqual({ type: "investigation_stop", attemptId: msg.attemptId });
      stop.push(performance.now() - startStop);
      await done(msg.attemptId, "stopped");
    }
    expect(m.hasActive()).toBe(false);
  }
  const percentiles = (times: number[]) =>
    [0.5, 0.95].map((p) => times.sort((a, b) => a - b)[Math.ceil(p * times.length) - 1].toFixed(2));
  console.info("Main p50/p95 ms", { accept: percentiles(accept), stop: percentiles(stop) });
}, 30000);

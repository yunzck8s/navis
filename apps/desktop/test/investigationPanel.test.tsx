// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  AgentRunCommandSchema,
  investigation502,
  type AgentRunCommand,
  type AgentRunResponse,
  type CoworkSession,
  type InvestigationRun,
} from "@navis/ipc-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InvestigationPanel } from "../src/renderer/src/components/InvestigationPanel";

const session: CoworkSession = {
  id: "panel-test", title: "Panel test", model: "fixture-model", profileId: "fixture",
  createdAt: "2026-12-18T01:00:00Z", updatedAt: "2026-12-18T01:00:00Z",
  status: "idle", permissionMode: "ask", executionMode: "local",
  workspaceDir: "C:\\workspace", mountCount: 0, outputCount: 0,
  mounts: [], uploads: [], outputs: [], timeline: [], pendingApprovals: 0,
};
const digest = "a".repeat(64);
function runningGroup(): InvestigationRun {
  return {
    runId: crypto.randomUUID(), revision: 4, schemaVersion: 1, digest, originLeafId: null,
    input: {
      sessionId: session.id, clusterId: "dev", namespace: "orders", background: true,
      prompt: "检查新订单失败", graph: investigation502,
    },
    createdAt: Date.now(), deadline: Date.now() + 60_000,
    tasks: investigation502.nodes.slice(0, 2).map(n => ({
      taskId: crypto.randomUUID(), nodeId: n.id, agent: n.agent, attemptId: crypto.randomUUID(),
      model: session.model, profileId: session.profileId, toolCount: 1, tokens: 34,
      status: "running", summary: "", evidenceRefs: [], seq: 2,
    })),
  };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)); });
const openPanel = () => click(/^只读调查/);
const confirmButton = () => screen.queryByRole("button", { name: "确认启动" });
function change(label: string, value: string) {
  const input = label === "集群" ? screen.getByPlaceholderText("选择或输入集群 ID") : screen.getByLabelText(label);
  fireEvent.change(input, { target: { value } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function setup(runs: InvestigationRun[] = []) {
  let notify!: (id: string) => void;
  const dispose = vi.fn();
  const onClaim = vi.fn();
  const preview = vi.fn(async (): Promise<AgentRunResponse> => ({ digest, text: "将使用 fixture-model 读取事件" }));
  const api = vi.fn(async (request: AgentRunCommand): Promise<AgentRunResponse> => {
    const cmd = AgentRunCommandSchema.parse(request);
    switch (cmd.action) {
      case "catalog": return { profiles: [] };
      case "list": return { runs: structuredClone(runs) };
      case "preview": return preview();
      case "start": return { runId: crypto.randomUUID() };
      case "stop": {
        const run = runs.find(item => item.runId === cmd.runId)!;
        for (const task of run.tasks) {
          if (!cmd.taskId || cmd.taskId === task.taskId) task.status = "stopped";
        }
        run.revision++;
        return {};
      }
      case "claim":
        runs.find(item => item.runId === cmd.runId)!.claimed = true;
        return { text: "两条可核验的调查结论" };
      default: throw new Error("Unexpected action " + cmd.action);
    }
  });
  vi.stubGlobal("navis", {
    cowork: {
      agentRuns: api,
      onAgentRunsChanged: (callback: typeof notify) => { notify = callback; return dispose; },
    },
    k8s: { listClusters: async () => [{ id: "dev", name: "开发集群" }] },
  });
  const view = render(<InvestigationPanel session={session} onClaim={onClaim} />);
  await openPanel();
  expect(screen.getByRole("dialog", { name: "只读调查" })).toBeVisible();
  const requests = (action: AgentRunCommand["action"]) =>
    api.mock.calls.map(([cmd]) => cmd).filter(cmd => cmd.action === action);
  const publish = (id: string) => act(async () => { notify(id); });
  return { ...view, requests, preview, publish, dispose, onClaim };
}

describe("InvestigationPanel", () => {
  it("requires an explicit preview and starts only the reviewed target, graph and digest", async () => {
    const { requests } = await setup();
    expect(button("预览授权")).toBeDisabled();
    change("集群", "dev");
    change("调查目标", "检查支付服务");
    await click("预览授权");
    expect(screen.getByText("将使用 fixture-model 读取事件")).toBeVisible();
    expect(requests("start")).toHaveLength(0);
    change("命名空间", "orders");
    expect(confirmButton()).not.toBeInTheDocument();
    await click("预览授权");
    change("调查目标", "检查订单服务");
    expect(confirmButton()).not.toBeInTheDocument();
    await click("预览授权");
    await click("确认启动");
    expect(requests("start")).toEqual([{
      action: "start", commandId: expect.any(String), digest,
      input: { sessionId: session.id, clusterId: "dev", namespace: "orders", background: false,
        prompt: "检查订单服务", graph: investigation502 },
    }]);
    expect(confirmButton()).not.toBeInTheDocument();
  });

  it.each(["edit", "close"])("discards a preview resolved after %s", async action => {
    const { requests, preview } = await setup();
    let resolve!: (value: AgentRunResponse) => void;
    preview.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    change("集群", "dev");
    await click("预览授权");
    expect(preview).toHaveBeenCalledOnce();
    if (action === "edit") change("集群", "other");
    else {
      await click("收起");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      await openPanel();
    }
    await act(async () => { resolve({ digest, text: "过时的授权" }); });
    expect(screen.queryByText("过时的授权")).not.toBeInTheDocument();
    expect(confirmButton()).not.toBeInTheDocument();
    expect(requests("start")).toHaveLength(0);
  });

  it("subscribes only to this session, keeps jobs running while closed and claims into a draft once", async () => {
    const run = runningGroup();
    const { requests, publish, dispose, onClaim, unmount } = await setup([run]);
    expect(screen.getByRole("status")).toHaveTextContent("2 个任务进行中");
    await click("关闭对话框");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(requests("stop")).toHaveLength(0);
    expect(button(/只读调查.*2 个任务进行中/)).toBeVisible();
    const reads = requests("list").length;
    await publish("unrelated");
    expect(requests("list")).toHaveLength(reads);
    for (const task of run.tasks) task.status = "done";
    run.revision = 5;
    await publish(session.id);
    expect(requests("list")).toHaveLength(reads + 1);
    expect(button("只读调查")).toBeVisible();
    expect(onClaim).not.toHaveBeenCalled();
    await openPanel();
    await click("添加到草稿");
    expect(requests("claim")).toEqual([{
      action: "claim", sessionId: session.id, runId: run.runId, commandId: expect.any(String), revision: 5,
    }]);
    expect(onClaim).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("两条可核验的调查结论"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await openPanel();
    expect(button("已领取")).toBeDisabled();
    unmount();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("sends distinct revision-bound single-task and group stop commands", async () => {
    const run = runningGroup();
    const { requests } = await setup([run]);
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "停止" })[0]); });
    expect(screen.getByRole("status")).toHaveTextContent("1 个任务进行中");
    await click("停止整组");
    const common = { action: "stop", runId: run.runId, sessionId: session.id, commandId: expect.any(String) };
    expect(requests("stop")).toEqual([
      { ...common, revision: 4, taskId: run.tasks[0].taskId }, { ...common, revision: 5 },
    ]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "停止整组" })).not.toBeInTheDocument());
    expect(requests("claim")).toHaveLength(0);
  });
});

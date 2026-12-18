// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoworkSession, ManagedToolRequest, ManagedToolResult as Reply } from "@navis/ipc-contract";
import { InvestigationPanel } from "../src/renderer/src/components/InvestigationPanel";
import { ManagedTools } from "../src/renderer/src/components/ManagedTools";

const session: CoworkSession = {
  id: "local", title: "测试会话", model: "test", profileId: "model",
  createdAt: "2026-12-18T01:00:00Z", updatedAt: "2026-12-18T01:00:00Z",
  status: "idle", permissionMode: "ask", executionMode: "local",
  workspaceDir: "C:\\workspace", mountCount: 0, outputCount: 0,
  mounts: [], uploads: [], outputs: [], timeline: [], pendingApprovals: 0,
  activeLeafId: "first",
};
const connectors = ["pi-web-access", "pi-lens"].map((id) => ({ id, available: true, reason: "" }));
const summary = /公开搜索与单文件诊断/;
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => act(async () => { fireEvent.click(button(name)); });
const input = () => screen.getByLabelText("公开搜索词");
const type = (query: string) => fireEvent.change(input(), { target: { value: query } });

function mock() {
  const onClaim = vi.fn();
  const managedTool = vi.fn(async (req: ManagedToolRequest): Promise<Reply> =>
    req.action === "cancel" ? { cancelled: true } : { text: "<script>result</script>" },
  );
  vi.stubGlobal("navis", {
    cowork: {
      managedTool,
      agentRuns: async ({ action }: { action: string }) =>
        action === "catalog" ? { connectors } : { runs: [] },
    },
    library: { memory: async () => ({ enabled: false }) },
    k8s: { listClusters: async () => [] },
  });
  return { managedTool, onClaim };
}

function setup() {
  const spies = mock();
  const props = { session, connectors, onClaim: spies.onClaim };
  const view = render(<ManagedTools {...props} />);
  fireEvent.click(screen.getByText(summary));
  return { ...spies, ...view, props };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ManagedTools", () => {
  it("keeps investigation prompts private, enforces 256 UTF-8 bytes and only claims on demand", async () => {
    const { managedTool, onClaim } = mock();
    render(<InvestigationPanel session={session} onClaim={onClaim} />);
    await click("只读调查");
    fireEvent.click(screen.getByText(summary));
    expect(input()).toHaveValue("");
    expect(button("公开搜索")).toBeDisabled();
    type("测".repeat(86));
    expect(screen.getByText("258/256 字节")).toBeVisible();
    expect(button("公开搜索")).toBeDisabled();
    expect(managedTool).not.toHaveBeenCalled();
    const query = "测".repeat(85) + "x";
    type(query);
    await click("公开搜索");
    expect(managedTool).toHaveBeenCalledExactlyOnceWith({
      action: "search", commandId: expect.any(String), sessionId: "local", query,
    });
    expect(screen.getByText("<script>result</script>")).toBeVisible();
    expect(document.querySelector("script")).toBeNull();
    expect(onClaim).not.toHaveBeenCalled();
    await click("将结果加入草稿");
    expect(onClaim).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/pi-web-access.*\n<script>result/));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not accept renderer file paths and handles native cancellation, errors and retry", async () => {
    const { managedTool, onClaim } = setup();
    managedTool.mockResolvedValueOnce({ cancelled: true });
    await click("选择文件并诊断");
    expect(managedTool).toHaveBeenCalledExactlyOnceWith({
      action: "diagnose", commandId: expect.any(String), sessionId: "local",
    });
    expect(screen.getByText("本次操作已取消。")).toBeVisible();
    managedTool.mockRejectedValueOnce(new Error("文件过大"));
    await click("选择文件并诊断");
    expect(screen.getByRole("alert")).toHaveTextContent("文件过大");
    await click("选择文件并诊断");
    expect(screen.getByText(/本地诊断结果/)).toBeVisible();
    await click("将结果加入草稿");
    expect(onClaim).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("pi-lens"));
  });

  it("closes the panel without keeping an in-flight search or its result", async () => {
    const { managedTool, onClaim } = mock();
    render(<InvestigationPanel session={session} onClaim={onClaim} />);
    await click("只读调查");
    fireEvent.click(screen.getByText(summary));
    let resolve!: (reply: Reply) => void;
    managedTool.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    type("Web API");
    await click("公开搜索");
    await click("收起");
    expect(managedTool).toHaveBeenLastCalledWith({
      action: "cancel", sessionId: "local", commandId: managedTool.mock.calls[0][0].commandId,
    });
    await act(async () => { resolve({ text: "old result" }); });
    await click("只读调查");
    fireEvent.click(screen.getByText(summary));
    expect(screen.queryByText("old result")).toBeNull();
    expect(input()).toHaveValue("");
    expect(onClaim).not.toHaveBeenCalled();
  });

  it("uses the original command id to stop, suppresses late completion and never overwrites the next result", async () => {
    const { managedTool } = setup();
    let resolve!: (reply: Reply) => void;
    managedTool.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await click("选择文件并诊断");
    expect(button("等待选取或诊断结果")).toBeDisabled();
    expect(input()).toBeDisabled();
    await click("停止工具");
    expect(managedTool).toHaveBeenLastCalledWith({
      action: "cancel", sessionId: "local", commandId: managedTool.mock.calls[0][0].commandId,
    });
    type("Web API");
    await click("公开搜索");
    await act(async () => { resolve({ text: "stale result" }); });
    expect(screen.queryByText("stale result")).toBeNull();
    expect(screen.getByText("<script>result</script>")).toBeVisible();
    type("another search");
    expect(screen.queryByText("<script>result</script>")).toBeNull();
  });

  it.each(["branch", "session", "unmount"])("cancels pending operations on %s and drops obsolete input", async (mode) => {
    const { managedTool, props, rerender, unmount } = setup();
    let resolve!: (reply: Reply) => void;
    managedTool.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    type("Web API");
    await click("公开搜索");
    if (mode === "unmount") unmount();
    else {
      const target = mode === "branch" ? { ...session, activeLeafId: "second" } : { ...session, id: "new" };
      rerender(<ManagedTools {...props} session={target} />);
      fireEvent.click(screen.getByText(summary));
      expect(input()).toHaveValue("");
    }
    expect(managedTool).toHaveBeenLastCalledWith({
      action: "cancel", sessionId: "local", commandId: managedTool.mock.calls[0][0].commandId,
    });
    await act(async () => { resolve({ text: "obsolete" }); });
    expect(screen.queryByText("obsolete")).toBeNull();
  });

  it("clears expired previews and refuses late claims even with suspended timers", async () => {
    const { onClaim } = setup();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    await click("选择文件并诊断");
    act(() => vi.advanceTimersByTime(300_001));
    expect(screen.getByText(/结果已过期/)).toBeVisible();
    expect(screen.queryByText("<script>result</script>")).toBeNull();
    await click("选择文件并诊断");
    vi.setSystemTime(Date.now() + 300_001);
    await click("将结果加入草稿");
    expect(screen.getByText(/结果已过期/)).toBeVisible();
    expect(onClaim).not.toHaveBeenCalled();
  });

  it("disables unavailable connectors, explains why and prevents VM and read-only access", () => {
    const { props, rerender, managedTool } = setup();
    rerender(<ManagedTools {...props}
      connectors={connectors.map((c) => ({ ...c, available: false, reason: c.id + " 未验证" }))} />);
    fireEvent.click(screen.getByText(summary));
    expect(button("公开搜索")).toBeDisabled();
    expect(button("选择文件并诊断")).toBeDisabled();
    expect(screen.getByText("pi-web-access 未验证")).toBeVisible();
    expect(screen.getByText("pi-lens 未验证")).toBeVisible();
    for (const target of [{ ...session, executionMode: "vm" as const }, { ...session, readOnlySession: true }]) {
      rerender(<ManagedTools {...props} session={target} />);
      expect(screen.getByText(/仅适用于本地可写会话/)).toBeVisible();
      expect(screen.queryByRole("button")).toBeNull();
    }
    expect(managedTool).not.toHaveBeenCalled();
  });
});

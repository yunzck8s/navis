// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TaskActivity } from "../src/renderer/src/components/TaskActivity";
import { partitionAssistantEntries } from "../src/renderer/src/components/chat/ChatMessageItem";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps an interleaved subagent group together and uses the last state per task", () => {
  const agent = {
    id: "a", taskId: "a", kind: "subagent", status: "running", title: "检查配置",
    progress: [], timestamp: new Date().toISOString(),
  } as const;
  const entries = partitionAssistantEntries([
    { ...agent, progress: [] },
    { kind: "thinking", id: "thought", text: "分析中", timestamp: agent.timestamp },
    { ...agent, id: "b", taskId: "b", progress: [] },
    { ...agent, status: "stopped", progress: [] },
  ], true);
  expect(entries).toMatchObject([{
    kind: "work_group", entries: [
      { taskId: "a", status: "stopped" },
      { taskId: "b", status: "running" },
      { kind: "thinking" },
    ],
  }]);
});

it("shows the last three output lines and stops only the selected background process", async () => {
  const stopBackgroundTask = vi.fn(async () => ({ ok: true }));
  const task = {
    sessionId: "other", taskId: "one", command: "npm test", status: "running",
    startedAt: new Date().toISOString(), output: "first\nsecond\n\nthird\nfourth\n",
  };
  vi.stubGlobal("navis", {
    cowork: {
      listBackgroundTasks: async () => [task, { ...task, taskId: "two", command: "npm run build", output: "" }],
      stopBackgroundTask,
    },
  });
  render(<TaskActivity />);
  fireEvent.click(await screen.findByText("后台活动 · 2"));
  expect(screen.getByText("second third fourth")).toBeVisible();
  expect(screen.queryByText(/first/)).toBeNull();
  fireEvent.click(screen.getByText("npm test"));
  expect(screen.getByText(/first/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "停止 npm test" }));
  expect(stopBackgroundTask).toHaveBeenCalledExactlyOnceWith({ sessionId: "other", taskId: "one" });
});

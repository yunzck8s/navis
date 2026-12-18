// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CoworkSession, LibraryPreview } from "@navis/ipc-contract";
import { ImportedSkills, MemoryDraftPicker, MemoryReview } from "../src/renderer/src/components/LocalLibrary";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

afterEach(() => {
  cleanup();
  useAppStore.setState({ activeSession: null });
  vi.unstubAllGlobals();
});

it("adds only revalidated references to the requested draft and discards late responses", async () => {
  const claim = vi.fn();
  const selectMemory = vi.fn(async () => "重新验证后的事实");
  const memory = vi.fn(async () => ({
    enabled: true, scopeId: "project", projects: [{ name: "订单" }],
    facts: [{ id: "fact", text: "预览内容", sessionId: "source", version: 7 }],
  }));
  vi.stubGlobal("navis", { library: { memory, selectMemory } });
  useAppStore.setState({ activeSession: { id: "s" } as CoworkSession });
  render(<MemoryDraftPicker sessionId="s" onClaim={claim} />);
  fireEvent.click(await screen.findByText(/引用已批准的记忆/));
  fireEvent.click(screen.getByRole("checkbox"));
  expect(claim).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("加入聊天草稿 · 1/3"));
  await waitFor(() => expect(claim).toHaveBeenCalledExactlyOnceWith("重新验证后的事实"));
  expect(selectMemory).toHaveBeenCalledWith({
    sessionId: "s", scopeId: "project", records: [{ id: "fact", version: 7 }],
  });
  selectMemory.mockRejectedValueOnce(new Error("已撤销"));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("加入聊天草稿 · 1/3"));
  expect(await screen.findByRole("alert")).toHaveTextContent("已撤销");
  let resolve!: (text: string) => void;
  selectMemory.mockReturnValueOnce(new Promise<string>((res) => { resolve = res; }));
  fireEvent.click(screen.getByText("加入聊天草稿 · 1/3"));
  useAppStore.setState({ activeSession: { id: "other" } as CoworkSession });
  await act(async () => { resolve("late"); });
  expect(claim).toHaveBeenCalledTimes(1);
});

it("previews text without interpreting markup and imports only the one-time ticket", async () => {
  const preview: LibraryPreview = {
    ticket: "preview", id: "web-guidance", description: "read-only docs", importedAt: "",
    enabled: false, digest: "abc", documents: 1, text: "<button>bad</button>", source: "local",
  };
  const changeSkill = vi.fn(async () => [preview]);
  vi.stubGlobal("navis", { library: {
    listSkills: async () => [], previewSkill: async () => preview, changeSkill,
  } });
  render(<ImportedSkills />);
  fireEvent.click(screen.getByText("选择目录"));
  expect(await screen.findByText("<button>bad</button>")).toBeVisible();
  expect(screen.queryByRole("button", { name: "bad" })).toBeNull();
  expect(changeSkill).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("确认导入"));
  expect(await screen.findByRole("switch", { name: "启用 web-guidance" })).not.toBeChecked();
  expect(changeSkill).toHaveBeenCalledExactlyOnceWith({ op: "import", ticket: "preview" });
});

it("only loads sources after opt-in, and leaves candidates unselected pending review", async () => {
  const agentRuns = vi.fn(async () => ({ runs: [] }));
  const memory = vi.fn(async ({ op }: { op: string }) => ({
    enabled: op !== "list", projects: [], projectId: null, scopeId: "local", facts: [],
  }));
  vi.stubGlobal("navis", { library: { memory }, cowork: { agentRuns } });
  const session = { id: "a", title: "Order", timeline: [
    { kind: "text", id: "one", text: "seen once" }, { kind: "turn_done", status: "completed" },
  ] } as CoworkSession;
  render(<MemoryReview session={session} />);
  const toggle = await screen.findByRole("switch", { name: "启用项目记忆" });
  expect(toggle).not.toBeChecked();
  expect(agentRuns).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  await screen.findByText("seen once");
  fireEvent.change(screen.getByLabelText("选取结果"), { target: { value: "one" } });
  fireEvent.click(screen.getByText("保存为候选 · 7 天"));
  await waitFor(() => expect(memory).toHaveBeenLastCalledWith({
    op: "propose", sessionId: "a", scopeId: "local", entryId: "one", text: "seen once",
  }));
  expect(screen.queryByRole("button", { name: /复制所选/ })).toBeNull();
});

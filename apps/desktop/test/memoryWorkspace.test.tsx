// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryWorkspacePanel } from "../src/renderer/src/components/memory/MemoryWorkspacePanel";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

afterEach(() => {
  cleanup();
  useAppStore.setState({ activeSession: null });
  vi.unstubAllGlobals();
});

it("loads, switches scopes, creates/edits/saves/previews, and handles MEMORY_CONFLICT without an active session", async () => {
  const listScopes = vi.fn(async () => [
    {
      scopeId: "global",
      kind: "global",
      label: "全局记忆",
      fileCount: 1,
      indexBytes: 32,
      indexLines: 2,
      active: true,
    },
    {
      scopeId: "ws-aaaaaaaaaaaa",
      kind: "workspace",
      label: "navis",
      workspacePath: "E:\\project\\navis",
      fileCount: 0,
      indexBytes: 0,
      indexLines: 0,
      active: false,
    },
  ]);

  const listFiles = vi.fn(async ({ scopeId }: { scopeId: string }) =>
    scopeId === "global"
      ? [
          {
            scopeId: "global",
            file: "MEMORY.md",
            isIndex: true,
            bytes: 32,
            lines: 2,
            updatedAt: "2026-12-21T00:00:00.000Z",
            sha256: "sha-v1",
          },
        ]
      : [],
  );

  const readFile = vi.fn(async ({ scopeId, file }: { scopeId: string; file: string }) => ({
    scopeId,
    file,
    isIndex: file === "MEMORY.md",
    bytes: 32,
    lines: 2,
    updatedAt: "2026-12-21T00:00:00.000Z",
    sha256: "sha-v1",
    content: "# Index\n\n- hello\n",
  }));

  const writeFile = vi
    .fn()
    .mockRejectedValueOnce(new Error("MEMORY_CONFLICT: 该记忆文件已被更新"))
    .mockResolvedValueOnce({
      scopeId: "global",
      file: "MEMORY.md",
      isIndex: true,
      bytes: 20,
      lines: 2,
      updatedAt: "2026-12-21T00:01:00.000Z",
      sha256: "sha-v2",
      content: "# Updated\n",
    });

  const deleteFile = vi.fn(async () => ({ ok: true, indexUpdated: false }));
  const consolidate = vi.fn(async () => ({
    ok: true,
    scopeId: "global",
    summary: "索引状态健康",
    changedFiles: [],
    usedModel: false,
  }));
  const openFolder = vi.fn(async () => ({ ok: true }));

  vi.stubGlobal("navis", {
    memory: {
      listScopes,
      listFiles,
      readFile,
      writeFile,
      deleteFile,
      consolidate,
      openFolder,
      onChanged: () => () => undefined,
    },
  });

  render(<MemoryWorkspacePanel />);

  const editor = await screen.findByLabelText("记忆内容编辑器");
  expect(editor).toHaveValue("# Index\n\n- hello\n");

  // Edit and trigger optimistic conflict
  fireEvent.change(editor, { target: { value: "# Updated\n" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("此文件已被模型或其他窗口更新");

  // Force overwrite clears conflict
  fireEvent.click(screen.getByRole("button", { name: "强制覆盖" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(writeFile).toHaveBeenLastCalledWith({
    scopeId: "global",
    file: "MEMORY.md",
    content: "# Updated\n",
  });

  // Preview mode renders markdown
  fireEvent.click(screen.getByRole("button", { name: "预览" }));
  expect(await screen.findByText("Updated")).toBeVisible();

  // Switch to workspace scope showing empty state
  fireEvent.click(screen.getByTestId("memory-scope-ws-aaaaaaaaaaaa"));
  expect(await screen.findByText("当前范围还没有记忆")).toBeVisible();
});

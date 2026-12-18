// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { AppUpdateState } from "@navis/ipc-contract";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppUpdateControl } from "../src/renderer/src/components/AppUpdateControl";
import { Sidebar } from "../src/renderer/src/components/Sidebar";
import { DesktopAppTab } from "../src/renderer/src/components/settings/tabs/DesktopAppTab";

const idle: AppUpdateState = { status: "idle", currentVersion: "1.0.0", platform: "win32" };
const available: AppUpdateState = { ...idle, status: "available", version: "1.1.0" };
const ready: AppUpdateState = { ...available, status: "ready" };
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => act(async () => { fireEvent.click(button(name)); });

function setup(initial = idle) {
  const listeners = new Set<(state: AppUpdateState) => void>();
  const updates = {
    getState: vi.fn(async () => initial),
    check: vi.fn(async (): Promise<AppUpdateState> => ({ ...idle, status: "current" })),
    download: vi.fn(async () => ready),
    install: vi.fn(async () => initial),
    onChanged: (fn: (state: AppUpdateState) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  vi.stubGlobal("navis", { updates });
  const emit = (state: AppUpdateState) => act(() => {
    for (const fn of listeners) fn(state);
  });
  return { updates, emit, listeners };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("desktop updates", () => {
  it("offers the upgrade in the sidebar only for a newer release and waits for explicit installation", async () => {
    const { updates, emit, listeners } = setup();
    const view = render(<Sidebar />);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /更新|升级/ })).toBeNull();
    emit(available);
    expect(updates.download).not.toHaveBeenCalled();
    await click("升级到 1.1.0");
    expect(updates.download).toHaveBeenCalledOnce();
    expect(updates.install).not.toHaveBeenCalled();
    updates.install.mockResolvedValueOnce(ready); // Native installation dialog cancelled.
    await click("退出并安装");
    expect(button("退出并安装")).toBeEnabled();
    updates.install.mockResolvedValueOnce({ ...ready, status: "installing" });
    await click("退出并安装");
    expect(button("正在启动安装…")).toBeDisabled();
    view.unmount();
    expect(listeners.size).toBe(0);
  });

  it("checks manually in desktop settings, handles failures and checks again on retry", async () => {
    const { updates, emit } = setup();
    render(<DesktopAppTab drillIn={null} setDrillIn={vi.fn()} onOpenStorageDialog={vi.fn()}
      onOpenRelocateDialog={vi.fn()} highlightedAnchor="desktop-updates" />);
    expect(await screen.findByText("Navis 1.0.0")).toBeVisible();
    expect(updates.check).not.toHaveBeenCalled();
    updates.check.mockResolvedValueOnce({ ...idle, status: "error", message: "请求超时" });
    await click("检查更新");
    expect(screen.getByText("请求超时")).toBeVisible();
    await click("重新检查更新");
    expect(updates.check).toHaveBeenCalledTimes(2);
    expect(screen.getByText("已是最新版本。")).toBeVisible();
    emit({ ...idle, status: "checking" });
    expect(button("检查中…")).toBeDisabled();
    emit({ ...idle, status: "disabled", message: "开发环境不提供更新" });
    expect(screen.getByText("开发环境不提供更新")).toBeVisible();
    expect(button("检查更新")).toBeDisabled();
  });

  it("ignores stale async replies and updates progress in both surfaces", async () => {
    const { updates, emit } = setup(available);
    let finish!: (state: AppUpdateState) => void;
    updates.download.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<><AppUpdateControl sidebar /><AppUpdateControl /></>);
    await screen.findByText("下载更新");
    fireEvent.click(button("下载更新"));
    expect(button("下载更新")).toBeDisabled();
    emit({ ...available, status: "downloading" });
    const bar = screen.getByRole("progressbar", { name: "更新下载进度" });
    expect(bar).not.toHaveAttribute("value");
    emit({ ...available, status: "downloading", progress: 42.7 });
    expect(bar).toHaveAttribute("value", "42");
    expect(screen.getAllByRole("button", { name: "下载中 42%" })).toHaveLength(2);
    emit(ready);
    await act(async () => { finish(available); });
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getAllByRole("button", { name: "退出并安装" })).toHaveLength(2);
    expect(updates.install).not.toHaveBeenCalled();
  });

  it("keeps the latest macOS DMG notification ahead of a delayed initial snapshot", async () => {
    const { updates, emit } = setup();
    render(<AppUpdateControl />);
    emit({ ...ready, platform: "darwin" });
    await act(async () => {});
    expect(screen.getByText(/打开镜像后 Navis 将退出/)).toBeVisible();
    await click("打开 DMG");
    expect(updates.install).toHaveBeenCalledOnce();
  });

  it("explains blocked installs inline and keeps the installer available for retry", async () => {
    const { emit } = setup(ready);
    const message = "有任务或数据迁移正在进行，请结束后再安装。";
    render(<><AppUpdateControl sidebar /><AppUpdateControl /></>);
    emit({ ...ready, message });
    expect(screen.getAllByText(message)).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "退出并安装" })).toHaveLength(2);
    emit(ready);
    expect(screen.queryByText(message)).toBeNull();
  });

  it("recovers from IPC failures without rendering raw exception details", async () => {
    const { updates } = setup();
    updates.getState.mockRejectedValueOnce(new Error("private details"));
    updates.check.mockRejectedValueOnce(new Error("private details"));
    render(<AppUpdateControl />);
    await screen.findByText("无法读取更新状态，请重试。");
    await click("重新检查更新");
    expect(screen.getByText("更新操作失败，请重新检查。")).toBeVisible();
    expect(screen.queryByText(/private details/)).toBeNull();
    await click("重新检查更新");
    expect(screen.getByText("已是最新版本。")).toBeVisible();
  });

  it("keeps failed downloads visible in the sidebar and retries by checking first", async () => {
    const { updates, emit } = setup(available);
    updates.download.mockResolvedValueOnce({ ...available, status: "error", message: "下载失败" });
    updates.check.mockResolvedValueOnce({ ...available, status: "checking" });
    render(<AppUpdateControl sidebar />);
    await screen.findByText("升级到 1.1.0");
    await click("升级到 1.1.0");
    expect(screen.getByText("下载失败")).toBeVisible();
    await click("重新检查更新");
    expect(button("检查中…")).toBeDisabled();
    emit(available);
    expect(button("升级到 1.1.0")).toBeEnabled();
    expect(updates.download).toHaveBeenCalledOnce();
    expect(updates.check).toHaveBeenCalledOnce();
  });
});

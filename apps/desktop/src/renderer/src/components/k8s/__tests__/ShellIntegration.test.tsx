// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type K8sPtyHandlers, k8sWsClient } from "../../../lib/k8sWsClient";
import {
  dispatchScopedShortcut,
  isShortcutSuppressedTarget,
  registerScopedShortcutHandler,
} from "../../../lib/shortcuts";
import type { TerminalPool } from "../../../lib/terminalPool";
import { useAppStore } from "../../../store/useAppStore";
import { useK8sStore } from "../../../store/useK8sStore";
import { CommandPalette } from "../../CommandPalette";
import { K8sTab } from "../../settings/tabs/K8sTab";
import { TitleBar } from "../../TitleBar";
import { disposeTerminalSession, TerminalTab } from "../TerminalTab";

describe("Renderer Shell K8s Upgrades", () => {
  let origNavis: unknown;

  beforeEach(() => {
    origNavis = (window as unknown as { navis?: unknown }).navis;
    (window as unknown as { navis: unknown }).navis = {
      window: {
        minimize: vi.fn(),
        maximize: vi.fn(),
        close: vi.fn(),
        selectFiles: vi.fn(async () => ["C:\\kube\\extra.yaml"]),
        selectFolder: vi.fn(async () => "C:\\kube\\dir"),
      },
      k8s: {
        listKubeconfigSources: vi.fn(async () => [
          {
            id: "src-1",
            kind: "file",
            path: "C:\\Users\\demo\\.kube\\custom.yaml",
            label: "Staging",
            enabled: true,
            clusterCount: 2,
          },
        ]),
        addKubeconfigSource: vi.fn(async (req: { kind: "file" | "directory"; path: string; label?: string }) => ({
          id: "src-new",
          kind: req.kind,
          path: req.path,
          label: req.label,
          enabled: true,
          clusterCount: 1,
        })),
        removeKubeconfigSource: vi.fn(async () => ({ ok: true })),
        rescanKubeconfigSources: vi.fn(async () => []),
      },
    };
  });

  afterEach(() => {
    cleanup();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    vi.restoreAllMocks();
  });

  it("isShortcutSuppressedTarget suppresses input, textarea, .xterm, .monaco-editor, and [data-shortcut-recorder='true']", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const xtermWrap = document.createElement("div");
    xtermWrap.className = "xterm";
    const xtermInner = document.createElement("div");
    xtermWrap.appendChild(xtermInner);

    const monacoWrap = document.createElement("div");
    monacoWrap.className = "monaco-editor";
    const monacoInner = document.createElement("span");
    monacoWrap.appendChild(monacoInner);

    const recorder = document.createElement("button");
    recorder.setAttribute("data-shortcut-recorder", "true");

    const plainDiv = document.createElement("div");
    plainDiv.setAttribute("data-keyboard-shortcut-scope", "k8s-table");
    document.body.appendChild(plainDiv);

    expect(isShortcutSuppressedTarget(input)).toBe(true);
    expect(isShortcutSuppressedTarget(textarea)).toBe(true);
    expect(isShortcutSuppressedTarget(xtermInner)).toBe(true);
    expect(isShortcutSuppressedTarget(monacoInner)).toBe(true);
    expect(isShortcutSuppressedTarget(recorder)).toBe(true);
    expect(isShortcutSuppressedTarget(plainDiv)).toBe(false);

    const tableSpy = vi.fn(() => true);
    const unreg = registerScopedShortcutHandler("k8s-table", tableSpy);
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    Object.defineProperty(ev, "target", { value: plainDiv });
    expect(dispatchScopedShortcut(ev)).toBe(true);
    expect(tableSpy).toHaveBeenCalledTimes(1);

    const inputEv = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    Object.defineProperty(inputEv, "target", { value: input });
    expect(dispatchScopedShortcut(inputEv)).toBe(false);
    expect(tableSpy).toHaveBeenCalledTimes(1);

    unreg();
    plainDiv.remove();
  });

  it("TitleBar hides Split/Dock on k8s home and renders Split Right button in cluster view", () => {
    const reqSplit = vi.fn();
    useAppStore.setState({ activeView: "k8s" });
    useK8sStore.setState({
      activeRailView: "home",
      activeClusterId: "cls-1",
      clusters: [
        {
          id: "cls-1",
          name: "prod",
          sourcePath: "~/.kube/config",
          sourceType: "default",
          contextName: "prod-ctx",
          serverUrl: "https://127.0.0.1:6443",
          status: "access_granted",
          pinned: false,
          keepAlive: false,
          accessibleNamespaces: [],
          customLabels: {},
          skipRulesReview: false,
          insecureSkipVerify: false,
        },
      ],
      requestSplitRight: reqSplit,
    });

    const { rerender } = render(<TitleBar />);
    expect(screen.queryByTestId("k8s-titlebar-split-btn")).toBeNull();
    expect(screen.queryByTestId("k8s-titlebar-dock-btn")).toBeNull();

    act(() => {
      useK8sStore.setState({ activeRailView: "cluster" });
    });
    rerender(<TitleBar />);

    const splitBtn = screen.getByTestId("k8s-titlebar-split-btn");
    expect(splitBtn).toHaveAttribute("title", "向右分屏 (Ctrl+\\)");
    fireEvent.click(splitBtn);
    expect(reqSplit).toHaveBeenCalledTimes(1);
  });

  it("TitleBar renders split cluster pill with PROD badge, Portal Namespace switcher, and WS indicator", () => {
    useAppStore.setState({ activeView: "k8s" });
    useK8sStore.setState({
      activeRailView: "cluster",
      activeClusterId: "cls-1",
      wsConnectionState: "connected",
      watchStatusBySubKey: {},
      namespacesByCluster: {
        "cls-1": ["default", "payments", "kube-system"],
      },
      selectedNamespacesByCluster: {},
      clusters: [
        {
          id: "cls-1",
          name: "prod-east",
          sourcePath: "~/.kube/config",
          sourceType: "default",
          contextName: "prod-east-ctx",
          serverUrl: "https://prod.example.com:6443",
          status: "access_granted",
          pinned: false,
          keepAlive: false,
          accessibleNamespaces: [],
          customLabels: {},
          skipRulesReview: false,
          insecureSkipVerify: false,
        },
      ],
    });

    render(<TitleBar />);

    expect(screen.getByTestId("k8s-titlebar-env-tag")).toHaveTextContent("PROD");
    expect(screen.getByTestId("k8s-titlebar-ws-indicator")).toBeInTheDocument();
    expect(screen.getByTestId("k8s-titlebar-ns-badge")).toHaveTextContent(
      "All namespaces",
    );

    // Open Portal Namespace popover and select 'payments'
    fireEvent.click(screen.getByTestId("k8s-titlebar-ns-btn"));
    const listbox = screen.getByRole("listbox");
    expect(listbox).toBeInTheDocument();
    expect(listbox.querySelector(".h-px")).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "payments" }));

    expect(useK8sStore.getState().selectedNamespacesByCluster["cls-1"]).toEqual([
      "payments",
    ]);
    expect(screen.getByTestId("k8s-titlebar-ns-badge")).toHaveTextContent(
      "payments",
    );

    // Reopen and switch back to All namespaces
    fireEvent.click(screen.getByTestId("k8s-titlebar-ns-btn"));
    fireEvent.click(screen.getByRole("option", { name: "All namespaces" }));
    expect(useK8sStore.getState().selectedNamespacesByCluster["cls-1"]).toEqual(
      [],
    );
    expect(screen.getByTestId("k8s-titlebar-ns-badge")).toHaveTextContent(
      "All namespaces",
    );
  });

  it("CommandPalette supports '>' actions prefix, '@k8s' prefix, recentResources, and K8s quick actions", () => {
    useAppStore.setState({
      commandPaletteOpen: true,
      searchQuery: ">",
      searchHits: [],
      sessions: [
        {
          id: "sess-1",
          title: "Debug Pod Crash",
          harness: "claude",
          profileId: "prof-1",
          model: "claude-sonnet-4-5",
          createdAt: "2026-12-15T00:00:00Z",
          updatedAt: "2026-12-15T00:00:00Z",
          status: "idle",
          permissionMode: "auto",
          executionMode: "local",
          pendingApprovals: 0,
          mountCount: 0,
          outputCount: 0,
        },
      ],
    });
    useK8sStore.setState({
      activeClusterId: "cls-1",
      clusters: [
        {
          id: "cls-1",
          name: "prod",
          sourcePath: "~/.kube/config",
          sourceType: "default",
          contextName: "prod-ctx",
          serverUrl: "https://127.0.0.1:6443",
          status: "access_granted",
          pinned: false,
          keepAlive: false,
          accessibleNamespaces: [],
          customLabels: {},
          skipRulesReview: false,
          insecureSkipVerify: false,
        },
      ],
      recentResources: [
        {
          clusterId: "cls-1",
          gvr: "v1/pods",
          name: "checkout-api-0",
          namespace: "payments",
          kind: "Pod",
        },
      ],
    });

    render(<CommandPalette />);

    // '>' mode shows actions only (not Cowork sessions) and includes K8s quick actions
    expect(screen.queryByText("Debug Pod Crash")).not.toBeInTheDocument();
    expect(screen.getByText(/Open Pod Terminal/)).toBeInTheDocument();
    expect(screen.getByText(/Open Port-Forwards/)).toBeInTheDocument();
    expect(screen.getByText(/Switch Cluster/)).toBeInTheDocument();

    // '@k8s' prefix shows K8s clusters, recentResources, resource types, and K8s actions
    fireEvent.change(screen.getByLabelText("全局搜索"), {
      target: { value: "@k8s checkout" },
    });
    expect(screen.getByText("checkout-api-0")).toBeInTheDocument();
    expect(screen.queryByText("Debug Pod Crash")).not.toBeInTheDocument();
  });

  it("K8sTab loads kubeconfig sources, supports rescan/add/remove, and saves Node Shell & terminal defaults", async () => {
    render(<K8sTab highlightedAnchor={null} />);

    await waitFor(() => {
      expect(screen.getByTestId("k8s-source-src-1")).toBeInTheDocument();
    });
    expect(screen.getByText("C:\\Users\\demo\\.kube\\custom.yaml")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("k8s-rescan-sources-btn"));
    await waitFor(() => {
      expect(
        (window as unknown as { navis: { k8s: { rescanKubeconfigSources: ReturnType<typeof vi.fn> } } }).navis.k8s.rescanKubeconfigSources,
      ).toHaveBeenCalledTimes(1);
    });

    fireEvent.change(screen.getByTestId("k8s-default-node-shell-image"), {
      target: { value: "nicolaka/netshoot:latest" },
    });
    fireEvent.click(screen.getByTestId("k8s-save-node-shell-image-btn"));
    expect(
      window.localStorage.getItem("navis.k8s.defaultNodeShellImage"),
    ).toBe("nicolaka/netshoot:latest");

    fireEvent.change(screen.getByTestId("k8s-terminal-fontsize-select"), {
      target: { value: "14" },
    });
    expect(window.localStorage.getItem("navis.k8s.terminalFontSize")).toBe(
      "14",
    );
  });

  it("CommandPalette '@k8s' includes newly exposed built-in K8s resource types (CronJobs, ServiceAccounts, HPAs)", () => {
    useAppStore.setState({
      commandPaletteOpen: true,
      searchQuery: "@k8s CronJobs",
      searchHits: [],
    });
    useK8sStore.setState({
      activeClusterId: "cls-1",
      clusters: [
        {
          id: "cls-1",
          name: "prod",
          sourcePath: "~/.kube/config",
          sourceType: "default",
          contextName: "prod-ctx",
          serverUrl: "https://127.0.0.1:6443",
          status: "access_granted",
          pinned: false,
          keepAlive: false,
          accessibleNamespaces: [],
          customLabels: {},
          skipRulesReview: false,
          insecureSkipVerify: false,
        },
      ],
    });

    render(<CommandPalette />);
    expect(screen.getByText("CronJobs")).toBeInTheDocument();
    expect(screen.getByText("batch/v1/cronjobs")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("全局搜索"), {
      target: { value: "@k8s ServiceAccounts" },
    });
    expect(screen.getByText("ServiceAccounts")).toBeInTheDocument();
    expect(screen.getByText("v1/serviceaccounts")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("全局搜索"), {
      target: { value: "@k8s HPAs" },
    });
    expect(screen.getByText("HPAs")).toBeInTheDocument();
    expect(
      screen.getByText("autoscaling/v2/horizontalpodautoscalers"),
    ).toBeInTheDocument();
  });

  it("TerminalTab keeps status pill, exit banner, and AI 诊断 CTA reactive after shell switch and reconnect, and deactivates WebGL on unmount", () => {
    const ptyCalls: Array<{
      opts: unknown;
      listeners: K8sPtyHandlers;
      close: ReturnType<typeof vi.fn>;
    }> = [];

    vi.spyOn(k8sWsClient, "getState").mockReturnValue("connecting");
    vi.spyOn(k8sWsClient, "subscribeConnectionState").mockImplementation(
      () => () => undefined,
    );
    vi.spyOn(k8sWsClient, "openPty").mockImplementation((opts, listeners) => {
      const close = vi.fn();
      ptyCalls.push({ opts, listeners, close });
      return {
        reqId: `req-${ptyCalls.length}`,
        streamId: `stream-${ptyCalls.length}`,
        sendInput: vi.fn(),
        resize: vi.fn(),
        close,
      };
    });

    const mockEntry = {
      id: "term-h11",
      term: {
        cols: 80,
        rows: 24,
        options: {},
        onData: () => ({ dispose: vi.fn() }),
        onResize: () => ({ dispose: vi.fn() }),
        write: vi.fn(),
        writeln: vi.fn(),
        focus: vi.fn(),
        clear: vi.fn(),
      },
      fit: { fit: vi.fn(), dispose: vi.fn() },
      search: {
        onDidChangeResults: () => ({ dispose: vi.fn() }),
        clearDecorations: vi.fn(),
        findNext: vi.fn(),
        findPrevious: vi.fn(),
        dispose: vi.fn(),
      },
      host: document.createElement("div"),
      opened: true,
    };

    const mockPool = {
      getOrCreate: vi.fn(() => mockEntry),
      get: vi.fn(() => mockEntry),
      mount: vi.fn(),
      fit: vi.fn(() => ({ cols: 80, rows: 24 })),
      activate: vi.fn(),
      deactivate: vi.fn(),
      setTheme: vi.fn(),
      close: vi.fn(),
    } as unknown as TerminalPool;

    const { unmount } = render(
      <TerminalTab
        tabId="term-h11"
        mode="pod_exec"
        clusterId="cls-1"
        namespace="default"
        pod="api-0"
        container="app"
        active
        pool={mockPool}
      />,
    );

    expect(ptyCalls).toHaveLength(1);
    expect(screen.getByTestId("terminal-status-pill")).toHaveTextContent(
      "连接中",
    );

    // Switch Shell -> triggers startPtySession(true, { shell: "/bin/bash" })
    fireEvent.change(screen.getByLabelText("Shell"), {
      target: { value: "/bin/bash" },
    });
    expect(ptyCalls).toHaveLength(2);
    expect(ptyCalls[0].close).toHaveBeenCalledTimes(1);

    // New session emits output -> status pill updates to 已连接
    act(() => {
      ptyCalls[1].listeners.onOut?.(btoa("hello"));
    });
    expect(screen.getByTestId("terminal-status-pill")).toHaveTextContent(
      "已连接",
    );

    // New session exits non-zero -> status pill updates to 已断开, exit banner & AI 诊断 appear
    act(() => {
      ptyCalls[1].listeners.onExit?.(137, "OOMKilled");
    });
    expect(screen.getByTestId("terminal-status-pill")).toHaveTextContent(
      "已断开",
    );
    expect(
      screen.getByText("会话已结束 (exit 137: OOMKilled)"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "AI 诊断" })).toBeInTheDocument();

    // Click 重连 -> resets state to 连接中 and stays reactive for the 3rd session
    fireEvent.click(screen.getByRole("button", { name: "重连" }));
    expect(ptyCalls).toHaveLength(3);
    expect(screen.getByTestId("terminal-status-pill")).toHaveTextContent(
      "连接中",
    );
    expect(screen.queryByRole("button", { name: "AI 诊断" })).toBeNull();

    act(() => {
      ptyCalls[2].listeners.onError?.("EXEC_FAILED", "container not found");
    });
    expect(screen.getByTestId("terminal-status-pill")).toHaveTextContent(
      "已断开",
    );
    expect(
      screen.getByText("EXEC_FAILED: container not found"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "AI 诊断" })).toBeInTheDocument();

    unmount();
    expect(mockPool.deactivate).toHaveBeenCalledWith("term-h11");
    disposeTerminalSession("term-h11", mockPool);
  });
});

// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import fs from "node:fs";
import path from "node:path";
import type { K8sClusterSummary, K8sCompactItem } from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const virtualizerMeasureSpies: Array<ReturnType<typeof vi.fn>> = [];
const patchedVirtualizers = new WeakSet<object>();

vi.mock("@tanstack/react-virtual", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-virtual")>(
    "@tanstack/react-virtual",
  );
  return {
    ...actual,
    useVirtualizer: ((opts: Parameters<typeof actual.useVirtualizer>[0]) => {
      const instance = actual.useVirtualizer(opts);
      if (!patchedVirtualizers.has(instance)) {
        patchedVirtualizers.add(instance);
        const origMeasure = instance.measure.bind(instance);
        const spy = vi.fn(() => origMeasure());
        virtualizerMeasureSpies.push(spy);
        instance.measure = spy as typeof instance.measure;
      }
      return instance;
    }) as typeof actual.useVirtualizer,
  };
});

vi.mock("dockview-react", () => ({
  DockviewReact: ({ onReady }: { onReady?: (e: unknown) => void }) => {
    void onReady;
    return <div data-testid="mock-dockview" />;
  },
  themeDark: { name: "dark", className: "dockview-theme-dark" },
  themeLight: { name: "light", className: "dockview-theme-light" },
}));

vi.mock("@xterm/xterm", () => {
  class MockTerminal {
    options: Record<string, unknown>;
    addons: unknown[] = [];
    cols = 80;
    rows = 24;
    refreshCalls = 0;
    constructor(opts: Record<string, unknown> = {}) {
      this.options = { ...opts };
    }
    loadAddon(addon: unknown) {
      this.addons.push(addon);
    }
    open(host: HTMLElement) {
      const vp = document.createElement("div");
      vp.className = "xterm-viewport";
      host.appendChild(vp);
    }
    refresh(_start: number, _end: number) {
      this.refreshCalls += 1;
    }
    focus() {}
    dispose() {}
    write() {}
  }
  return { Terminal: MockTerminal };
});

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class MockFitAddon {
    fit() {}
    dispose() {}
  },
}));

vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class MockSearchAddon {
    findNext() {
      return false;
    }
    findPrevious() {
      return false;
    }
    dispose() {}
  },
}));

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class MockWebglAddon {
    onContextLoss() {}
    dispose() {}
  },
}));

import { K8sNavigator } from "../src/renderer/src/components/k8s/K8sNavigator";
import { K8sWorkspace } from "../src/renderer/src/components/k8s/K8sWorkspace";
import { PodLogsTab } from "../src/renderer/src/components/k8s/PodLogsTab";
import { ResourceStatusBadge } from "../src/renderer/src/components/k8s/ResourceStatusBadge";
import { ResourceTable } from "../src/renderer/src/components/k8s/ResourceTable";
import { SettingsModal } from "../src/renderer/src/components/settings/SettingsModal";
import {
  AppearanceTab,
  OFFLINE_FONT_PREVIEWS,
} from "../src/renderer/src/components/settings/tabs/AppearanceTab";
import { SshWorkspace } from "../src/renderer/src/components/ssh/SshWorkspace";
import { navisToast } from "../src/renderer/src/lib/feedback/toast";
import {
  getCategoryAccentVar,
  getGvrCategoryAccentVar,
  K8S_SEMANTIC_TOKENS,
} from "../src/renderer/src/lib/k8sTheme";
import {
  type K8sLogsHandlers,
  type K8sLogsSubscribeOptions,
  k8sWsClient,
} from "../src/renderer/src/lib/k8sWsClient";
import {
  NAVIS_DARK_TERMINAL_THEME,
  NAVIS_LIGHT_TERMINAL_THEME,
  NAVIS_TERMINAL_FONT_FAMILY,
  TerminalPool,
} from "../src/renderer/src/lib/terminalPool";
import { useAppStore } from "../src/renderer/src/store/useAppStore";
import { useK8sStore } from "../src/renderer/src/store/useK8sStore";
import { useSshStore } from "../src/renderer/src/store/useSshStore";

const RENDERER_ROOT = path.resolve(process.cwd(), "src/renderer/src");

function makeCluster(
  id: string,
  name: string,
  extra: Partial<K8sClusterSummary> = {},
): K8sClusterSummary {
  return {
    id,
    name,
    sourcePath: `~/.kube/${name}`,
    sourceType: "default",
    contextName: `${name}-ctx`,
    serverUrl: `https://${name}.example.com:6443`,
    status: "access_granted",
    k8sVersion: "v1.31.2",
    pinned: false,
    keepAlive: false,
    accessibleNamespaces: [],
    customLabels: {},
    skipRulesReview: false,
    insecureSkipVerify: false,
    ...extra,
  };
}

describe("Phase 3 Task 3.1: K8s/SSH Mineral Precision, Virtualization Perf, Calibrated Terminal & Settings", () => {
  let origGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect;
  let origResizeObserver: typeof globalThis.ResizeObserver;
  let origNavis: unknown;
  let origDesktop: unknown;

  beforeEach(() => {
    virtualizerMeasureSpies.length = 0;
    window.localStorage.clear();
    delete document.documentElement.dataset.reduceTransparency;
    document.documentElement.removeAttribute("data-transparency");

    origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    origResizeObserver = globalThis.ResizeObserver;
    origNavis = (window as unknown as { navis?: unknown }).navis;
    origDesktop = (window as unknown as { desktop?: unknown }).desktop;

    HTMLElement.prototype.getBoundingClientRect = function () {
      return {
        width: 1200,
        height: 600,
        top: 0,
        left: 0,
        bottom: 600,
        right: 1200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    };

    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      value: 600,
    });

    globalThis.ResizeObserver = class MockResizeObserver {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        this.cb(
          [
            {
              target,
              contentRect: {
                width: 1200,
                height: 600,
                top: 0,
                left: 0,
                bottom: 600,
                right: 1200,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              } as DOMRectReadOnly,
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ],
          this,
        );
      }
      unobserve() {}
      disconnect() {}
    };

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listClusters: vi.fn(async () => []),
        listKubeconfigSources: vi.fn(async () => []),
        listPortForwards: vi.fn(async () => []),
        getResource: vi.fn(async () => null),
        onClusterStateChanged: vi.fn(() => () => undefined),
      },
      ssh: {
        listHosts: vi.fn(async () => []),
        listGroups: vi.fn(async () => []),
        listIdentities: vi.fn(async () => []),
        listKnownHosts: vi.fn(async () => []),
        listSshConfigSources: vi.fn(async () => []),
        listTunnels: vi.fn(async () => []),
        listQuickCommands: vi.fn(async () => []),
        listBookmarks: vi.fn(async () => []),
        listCommandHistory: vi.fn(async () => []),
        listLocalShells: vi.fn(async () => []),
        onHostStateChanged: vi.fn(() => () => undefined),
        onLocalShellEvent: vi.fn(() => () => undefined),
      },
      settings: {
        get: vi.fn(async () => useAppStore.getState().appSettings),
        update: vi.fn(async (patch: Record<string, unknown>) => ({
          ...useAppStore.getState().appSettings,
          ...patch,
        })),
      },
    };
  });

  afterEach(() => {
    act(() => {
      navisToast.dismiss();
    });
    cleanup();
    HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect;
    globalThis.ResizeObserver = origResizeObserver;
    (window as unknown as { navis?: unknown }).navis = origNavis;
    (window as unknown as { desktop?: unknown }).desktop = origDesktop;
    delete document.documentElement.dataset.reduceTransparency;
    vi.restoreAllMocks();
  });

  it("mounts data-density='compact' on K8sWorkspace, K8sNavigator, and SshWorkspace, and shows 2px --sem-danger hairline only on PROD contexts", async () => {
    const prodCluster = makeCluster("prod-1", "eks-prod-us-east");
    const devCluster = makeCluster("dev-1", "local-dev-kind");

    useK8sStore.setState({
      initialized: true,
      clusters: [prodCluster, devCluster],
      openedClusterIds: ["prod-1", "dev-1"],
      activeRailView: "cluster",
      activeClusterId: "prod-1",
      mainTabs: [],
      activeMainTabId: null,
      dockTabs: [],
    });

    const { rerender } = render(
      <>
        <K8sNavigator />
        <K8sWorkspace />
      </>,
    );

    const k8sRoot = screen.getByTestId("k8s-workspace");
    expect(k8sRoot).toHaveAttribute("data-density", "compact");
    expect(k8sRoot).toHaveAttribute("data-prod-cluster", "true");

    const wsProdHairline = screen.getByTestId("k8s-prod-hairline");
    expect(wsProdHairline.className).toContain("h-[2px]");
    expect(wsProdHairline.style.backgroundColor).toBe("var(--sem-danger)");

    const navRoot = screen.getByTestId("k8s-navigator");
    expect(navRoot).toHaveAttribute("data-density", "compact");
    const navProdHairline = screen.getByTestId("k8s-nav-prod-hairline");
    expect(navProdHairline.className).toContain("h-[2px]");
    expect(navProdHairline.style.backgroundColor).toBe("var(--sem-danger)");

    // Switch to non-PROD cluster -> 2px danger hairlines disappear
    act(() => {
      useK8sStore.setState({ activeClusterId: "dev-1" });
    });
    rerender(
      <>
        <K8sNavigator />
        <K8sWorkspace />
      </>,
    );
    expect(screen.queryByTestId("k8s-prod-hairline")).not.toBeInTheDocument();
    expect(screen.queryByTestId("k8s-nav-prod-hairline")).not.toBeInTheDocument();

    // SshWorkspace compact density + disabled ligatures on terminal stage
    useSshStore.setState({
      workspaceMode: "workspace",
      hosts: [],
      openTabs: [],
      activeTabId: null,
    });
    await act(async () => {
      render(<SshWorkspace visible />);
      await Promise.resolve();
    });
    const sshRoot = screen.getByTestId("ssh-workspace");
    expect(sshRoot).toHaveAttribute("data-density", "compact");
    const sshStage = screen.getByTestId("ssh-session-stage");
    const ligatureDisabledPane = sshStage.querySelector<HTMLElement>(
      '[style*="font-variant-ligatures: none"]',
    );
    expect(ligatureDisabledPane).not.toBeNull();
  });

  it("enforces 30px rows, tabular-nums on numeric/age/count/port/CPU/memory cells, and 4 mineral semantic tones on ResourceTable & ResourceStatusBadge", () => {
    const pods: K8sCompactItem[] = [
      {
        uid: "pod-1",
        gvr: "v1/pods",
        apiVersion: "v1",
        kind: "Pod",
        name: "api-0",
        namespace: "default",
        creationTimestamp: "2026-12-15T00:00:00Z",
        labels: {},
        annotations: {},
        status: "Running",
        warnings: [],
        summary: {
          ready: "2/2",
          restarts: "3",
          cpu: "250m",
          memory: "512Mi",
          podIp: "10.244.0.12",
          nodeName: "node-1",
        },
      },
      {
        uid: "pod-2",
        gvr: "v1/pods",
        apiVersion: "v1",
        kind: "Pod",
        name: "worker-0",
        namespace: "default",
        creationTimestamp: "2026-12-15T00:00:00Z",
        labels: {},
        annotations: {},
        status: "CrashLoopBackOff",
        warnings: [],
        summary: {
          ready: "0/1",
          restarts: "14",
          cpu: "50m",
          memory: "128Mi",
          podIp: "10.244.0.13",
          nodeName: "node-2",
        },
      },
    ];

    const { unmount } = render(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/pods"
        tabId="tab-pods"
        title="Pods"
        items={pods}
      />,
    );

    const tableRoot = screen.getByTestId("k8s-resource-table");
    expect(tableRoot).toHaveAttribute("data-density", "compact");

    // 30px rows (both CSS h-[30px] and virtualized row height 30px)
    const rowEl = document.querySelector<HTMLElement>('[data-row-uid="pod-1"]');
    expect(rowEl).not.toBeNull();
    expect(rowEl?.className).toContain("h-[30px]");
    expect(rowEl?.style.height).toBe("30px");

    // tabular-nums on Ready, Restarts, CPU, Memory, Pod IP
    for (const val of ["2/2", "3", "250m", "512Mi", "10.244.0.12"]) {
      const cell = screen.getByText(val);
      expect(cell.className).toContain("tabular-nums");
      expect(cell.style.fontVariantNumeric).toBe("tabular-nums");
    }
    unmount();

    // Ports column on Services also has tabular-nums
    render(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/services"
        tabId="tab-svc"
        title="Services"
        items={[
          {
            uid: "svc-1",
            gvr: "v1/services",
            apiVersion: "v1",
            kind: "Service",
            name: "gateway",
            namespace: "default",
            creationTimestamp: "2026-12-15T00:00:00Z",
            labels: {},
            annotations: {},
            status: "Active",
            warnings: [],
            summary: {
              type: "ClusterIP",
              clusterIp: "10.96.0.10",
              ports: "443:30443/TCP",
            },
          },
        ]}
      />,
    );
    const portCell = screen.getByText("443:30443/TCP");
    expect(portCell.className).toContain("tabular-nums");
    expect(portCell.style.fontVariantNumeric).toBe("tabular-nums");

    // 4 mineral semantic tones on ResourceStatusBadge + 4-family mineral k8sTheme mapping
    render(
      <div>
        <ResourceStatusBadge status="Running" compact />
        <ResourceStatusBadge status="Pending" compact />
        <ResourceStatusBadge status="CrashLoopBackOff" compact />
        <ResourceStatusBadge status="CustomState" compact />
      </div>,
    );
    const pills = screen.getAllByTestId("resource-status-badge-pill");
    const byText = (txt: string) =>
      pills.find((p) => p.textContent?.includes(txt)) as HTMLElement;

    expect(byText("Running").style.color).toBe("var(--sem-success)");
    expect(byText("Running").style.backgroundColor).toBe(
      "var(--sem-success-soft)",
    );
    expect(byText("Pending").style.color).toBe("var(--sem-warning)");
    expect(byText("Pending").style.backgroundColor).toBe(
      "var(--sem-warning-soft)",
    );
    expect(byText("CrashLoopBackOff").style.color).toBe("var(--sem-danger)");
    expect(byText("CrashLoopBackOff").style.backgroundColor).toBe(
      "var(--sem-danger-soft)",
    );
    expect(byText("CustomState").style.color).toBe("var(--sem-info)");
    expect(byText("CustomState").style.backgroundColor).toBe(
      "var(--sem-info-soft)",
    );

    expect(K8S_SEMANTIC_TOKENS.success.fg).toBe("var(--sem-success)");
    expect(K8S_SEMANTIC_TOKENS.warning.fg).toBe("var(--sem-warning)");
    expect(K8S_SEMANTIC_TOKENS.danger.fg).toBe("var(--sem-danger)");
    expect(K8S_SEMANTIC_TOKENS.info.fg).toBe("var(--sem-info)");

    expect(getCategoryAccentVar("nodes")).toBe("var(--k8s-infra)");
    expect(getCategoryAccentVar("workloads")).toBe("var(--k8s-workload)");
    expect(getCategoryAccentVar("storage")).toBe("var(--k8s-state)");
    expect(getCategoryAccentVar("network")).toBe("var(--k8s-boundary)");
    expect(getGvrCategoryAccentVar("v1/pods")).toBe("var(--k8s-workload)");
    expect(getGvrCategoryAccentVar("v1/services")).toBe("var(--k8s-boundary)");
  });

  it("does NOT call virtualizer.measure() per streamed log chunk in PodLogsTab, and only measures on layout-mode toggle", async () => {
    let capturedHandlers: K8sLogsHandlers | null = null;
    vi.spyOn(k8sWsClient, "subscribeLogs").mockImplementation(
      (_options: K8sLogsSubscribeOptions, handlers: K8sLogsHandlers) => {
        capturedHandlers = handlers;
        return { reqId: "perf-logs-1", unsubscribe: vi.fn() };
      },
    );

    render(
      <PodLogsTab
        tabId="logs-perf"
        clusterId="cls-1"
        namespace="prod"
        pod="ingest-0"
        containers={["app"]}
      />,
    );

    expect(capturedHandlers).not.toBeNull();
    const totalMeasureCalls = () =>
      virtualizerMeasureSpies.reduce(
        (sum, spy) => sum + spy.mock.calls.length,
        0,
      );

    // Baseline after mount: 0 measure calls
    expect(totalMeasureCalls()).toBe(0);

    // Stream 50 incremental chunks (1,000 log lines) -> ZERO virtualizer.measure() calls
    for (let batch = 0; batch < 50; batch += 1) {
      act(() => {
        capturedHandlers?.onChunk(
          Array.from({ length: 20 }, (_, i) => ({
            tsMs: 1_700_000_000_000 + batch * 1000 + i,
            container: "app",
            line: `chunk=${batch} line=${i} status!=error latency>=2ms`,
          })),
        );
      });
    }

    expect(totalMeasureCalls()).toBe(0);
    expect(screen.getByText(/1,000/)).toBeInTheDocument();

    // Log stream container disables ligatures
    const ligatureContainer = document.querySelector<HTMLElement>(
      '[style*="font-variant-ligatures: none"]',
    );
    expect(ligatureContainer).not.toBeNull();

    // Toggling Wrap triggers exactly 1 measure() recalculation
    fireEvent.click(screen.getByRole("button", { name: "Wrap" }));
    await waitFor(() => {
      expect(totalMeasureCalls()).toBe(1);
    });

    // Toggling JSON triggers exactly 1 more measure() recalculation
    fireEvent.click(screen.getByRole("button", { name: "JSON" }));
    await waitFor(() => {
      expect(totalMeasureCalls()).toBe(2);
    });
  });

  it("calibrates light & dark xterm.js terminal palettes, disables ligatures, and switches themes without leaking stale backgrounds", () => {
    // Palette calibration matches tokens.css --bg-terminal and mineral ANSI ramp (zero neon purple)
    expect(NAVIS_DARK_TERMINAL_THEME.background).toBe("#0F0E0C");
    expect(NAVIS_DARK_TERMINAL_THEME.foreground).toBe("#EBE9E5");
    expect(NAVIS_DARK_TERMINAL_THEME.cursor).toBe("#5ABFCE");
    expect(NAVIS_DARK_TERMINAL_THEME.magenta).toBe("#C495B8");

    expect(NAVIS_LIGHT_TERMINAL_THEME.background).toBe("#F4F2EF");
    expect(NAVIS_LIGHT_TERMINAL_THEME.foreground).toBe("#171411");
    expect(NAVIS_LIGHT_TERMINAL_THEME.cursor).toBe("#0F6475");
    expect(NAVIS_LIGHT_TERMINAL_THEME.magenta).toBe("#884A76");

    expect(NAVIS_TERMINAL_FONT_FAMILY).toContain("JetBrains Mono Variable");

    const pool = new TerminalPool();
    const container = document.createElement("div");
    const entry = pool.create("ssh-1");
    pool.mount(entry, container);

    try {
      expect(entry.host.style.fontVariantLigatures).toBe("none");
      expect(entry.host.style.fontFamily).toBe("var(--font-mono)");
      expect(entry.term.options.fontFamily).toContain("JetBrains Mono Variable");
      expect(entry.term.options.theme).toEqual(NAVIS_DARK_TERMINAL_THEME);
      expect(entry.host.style.backgroundColor).toBe("rgb(15, 14, 12)");

      // Switch to Light theme -> host, viewport, and xterm options all update cleanly
      pool.setTheme(NAVIS_LIGHT_TERMINAL_THEME);
      expect(entry.term.options.theme).toEqual(NAVIS_LIGHT_TERMINAL_THEME);
      expect(entry.host.style.backgroundColor).toBe("rgb(244, 242, 239)");
      const viewport =
        entry.host.querySelector<HTMLElement>(".xterm-viewport");
      expect(viewport?.style.backgroundColor).toBe("rgb(244, 242, 239)");
      expect(
        (entry.term as unknown as { refreshCalls: number }).refreshCalls,
      ).toBeGreaterThanOrEqual(1);
    } finally {
      pool.dispose();
    }
  });

  it("renders SettingsModal with 212px sidebar, hairline group dividers, 5 offline font previews, and R15 data-reduce-transparency='true' toggle syncing native material", async () => {
    const setSolidWindowMode = vi.fn();
    (window as unknown as { desktop: { setSolidWindowMode: typeof setSolidWindowMode } }).desktop =
      { setSolidWindowMode };

    const receivedEvents: Array<boolean | undefined> = [];
    const onSolidEvent = (e: Event) => {
      receivedEvents.push(
        (e as CustomEvent<{ reduceTransparency?: boolean }>).detail
          ?.reduceTransparency,
      );
    };
    window.addEventListener("navis:reduce-transparency-change", onSolidEvent);

    try {
      useAppStore.setState({
        initialized: true,
        settingsOpen: true,
        settingsTab: "appearance",
        theme: "dark",
      });

      await act(async () => {
        render(<SettingsModal />);
        await Promise.resolve();
      });

      const dialog = screen.getByRole("dialog", { name: "设置" });
      expect(dialog.className).toContain("grid-cols-[212px_minmax(0,1fr)]");

      const sidebar = screen.getByTestId("settings-sidebar");
      expect(sidebar.className).toContain("w-[212px]");
      expect(sidebar.className).toContain("border-[var(--border-subtle)]");

      // Hairline-separated settings groups
      expect(
        screen.getByTestId("settings-group-divider-1").className,
      ).toContain("border-[var(--border-subtle)]");
      expect(
        screen.getByTestId("settings-group-divider-2").className,
      ).toContain("border-[var(--border-subtle)]");
      expect(
        screen.getByTestId("settings-group-divider-3").className,
      ).toContain("border-[var(--border-subtle)]");

      // All 5 offline @fontsource-variable/* font previews render live
      expect(OFFLINE_FONT_PREVIEWS).toHaveLength(5);
      const expectedFamilies = [
        "Geist Variable",
        "JetBrains Mono Variable",
        "Newsreader Variable",
        "Atkinson Hyperlegible Next Variable",
        "Noto Sans SC Variable",
      ];
      for (const preview of OFFLINE_FONT_PREVIEWS) {
        const card = screen.getByTestId(`font-preview-${preview.id}`);
        expect(card).toHaveAttribute("data-font-family", preview.family);
        expect(expectedFamilies).toContain(preview.family);
      }
      const monoPreviewSample = screen
        .getByTestId("font-preview-jetbrains-mono")
        .querySelector("p");
      expect(monoPreviewSample?.style.fontVariantLigatures).toBe("none");

      // Theme picker switches theme cleanly
      fireEvent.click(screen.getByTestId("theme-option-light"));
      expect(useAppStore.getState().theme).toBe("light");

      // R15 solid-surface toggle -> sets data-reduce-transparency="true" & syncs native material
      const toggle = screen.getByTestId("reduce-transparency-toggle");
      expect(toggle).toHaveAttribute("aria-checked", "false");

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-checked", "true");
      expect(document.documentElement.dataset.reduceTransparency).toBe("true");
      expect(document.documentElement.getAttribute("data-transparency")).toBeNull();
      expect(window.localStorage.getItem("navis.reduceTransparency")).toBe("true");
      expect(setSolidWindowMode).toHaveBeenCalledWith(true);
      expect(receivedEvents).toContain(true);

      // Toggle OFF -> removes attribute & restores native material
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-checked", "false");
      expect(document.documentElement.dataset.reduceTransparency).toBeUndefined();
      expect(window.localStorage.getItem("navis.reduceTransparency")).toBeNull();
      expect(setSolidWindowMode).toHaveBeenCalledWith(false);
      expect(receivedEvents).toContain(false);
    } finally {
      window.removeEventListener(
        "navis:reduce-transparency-change",
        onSolidEvent,
      );
    }
  });

  it("passes static design-system & virtualization audits across all Phase 3.1 owned files and all 5 virtualized lists", () => {
    const ownedFiles = [
      "components/k8s/K8sWorkspace.tsx",
      "components/k8s/K8sNavigator.tsx",
      "components/k8s/ResourceTable.tsx",
      "components/k8s/ResourceStatusBadge.tsx",
      "components/k8s/PodLogsTab.tsx",
      "lib/k8sTheme.ts",
      "lib/terminalPool.ts",
      "components/ssh/SshWorkspace.tsx",
      "components/settings/SettingsModal.tsx",
      "components/settings/tabs/AppearanceTab.tsx",
    ];

    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.join(RENDERER_ROOT, rel), "utf8");
      expect(src, `${rel} must not reference --claude`).not.toMatch(/--claude\b/);
      expect(src, `${rel} must not reference --codex-purple`).not.toMatch(
        /--codex-purple\b/,
      );
      expect(src, `${rel} must not use transition-all`).not.toMatch(
        /\btransition-all\b/,
      );
      expect(
        src,
        `${rel} must not use deprecated data-transparency="opaque"`,
      ).not.toContain('data-transparency="opaque"');
      expect(src, `${rel} must not import useToastStore`).not.toContain(
        "useToastStore",
      );
      // No K8s/SSH backdrop-filter or backdrop-blur
      if (rel.startsWith("components/k8s/") || rel.startsWith("components/ssh/")) {
        expect(src, `${rel} must have zero backdrop-blur`).not.toMatch(
          /\bbackdrop-blur/,
        );
        expect(src, `${rel} must have zero CSS backdropFilter`).not.toMatch(
          /backdropFilter\s*:/,
        );
      }
    }

    // Audit all 5 virtualized lists: ZERO row-level Motion layout / layoutId / AnimatePresence
    const virtualizedListFiles = [
      "components/k8s/ResourceTable.tsx",
      "components/k8s/PodLogsTab.tsx",
      "components/k8s/ClusterOverview.tsx",
      "components/ssh/SshHostTable.tsx",
      "components/ssh/SshProcessManagerModal.tsx",
    ];
    for (const rel of virtualizedListFiles) {
      const src = fs.readFileSync(path.join(RENDERER_ROOT, rel), "utf8");
      expect(src, `${rel} must use useVirtualizer`).toContain("useVirtualizer");
      expect(
        src,
        `${rel} must have zero Motion row-level animations`,
      ).not.toMatch(/from\s+["']motion\/react["']/);
      expect(src, `${rel} must have zero layoutId`).not.toMatch(/\blayoutId\b/);
      expect(src, `${rel} must have zero AnimatePresence`).not.toMatch(
        /\bAnimatePresence\b/,
      );
    }

    // Verify standalone AppearanceTab renders cleanly
    render(<AppearanceTab highlightedAnchor={null} />);
    expect(screen.getByTestId("offline-font-previews")).toBeInTheDocument();
  });
});

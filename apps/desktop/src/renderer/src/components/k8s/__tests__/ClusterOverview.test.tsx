// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type {
  K8sClusterOverview,
  K8sClusterSummary,
  K8sCompactItem,
  K8sMetricsSnapshotResult,
} from "@navis/ipc-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useK8sStore } from "../../../store/useK8sStore";
import { ClusterOverview } from "../ClusterOverview";

function makeCluster(): K8sClusterSummary {
  return {
    id: "cls-1",
    name: "prod-us-east",
    alias: "prod-us-east",
    sourcePath: "/tmp/kubeconfig",
    sourceType: "custom",
    contextName: "prod-us-east",
    serverUrl: "https://127.0.0.1:6443",
    status: "access_granted",
    k8sVersion: "v1.31.2",
    pinned: false,
    keepAlive: false,
    accessibleNamespaces: [],
    customLabels: { env: "prod" },
    skipRulesReview: false,
    insecureSkipVerify: false,
  };
}

function makeOverview(warnings: K8sCompactItem[] = []): K8sClusterOverview {
  return {
    clusterId: "cls-1",
    k8sVersion: "v1.31.2",
    nodesReady: 2,
    nodesTotal: 2,
    nodeRoles: { worker: 2 },
    kubeletVersions: ["v1.31.2"],
    versionSkewDetected: false,
    podCount: 10,
    podsRunning: 9,
    podsPending: 1,
    podsFailed: 0,
    namespaceCount: 3,
    cpuUsageCores: 1.45,
    cpuAllocatableCores: 8,
    memoryUsageBytes: 2.5 * 1024 ** 3,
    memoryAllocatableBytes: 16 * 1024 ** 3,
    metricsSource: "metrics-server",
    recentWarnings: warnings,
    updatedAt: "2026-12-15T00:00:00Z",
  };
}

function makeWorkloadItem(
  gvr: string,
  kind: string,
  name: string,
  status: string,
): K8sCompactItem {
  return {
    uid: `${gvr}-${name}`,
    gvr,
    apiVersion: gvr.startsWith("batch/") ? "batch/v1" : "apps/v1",
    kind,
    name,
    namespace: "default",
    creationTimestamp: "2026-12-15T00:00:00Z",
    labels: {},
    annotations: {},
    status,
    warnings: [],
    summary: {},
  };
}

function makeEventItem(opts: {
  uid: string;
  name: string;
  type: "Warning" | "Normal";
  reason: string;
  message: string;
  involvedKind: string;
  involvedName: string;
  namespace?: string;
}): K8sCompactItem {
  return {
    uid: opts.uid,
    gvr: "v1/events",
    apiVersion: "v1",
    kind: "Event",
    name: opts.name,
    namespace: opts.namespace ?? "default",
    creationTimestamp: "2026-12-15T00:05:00Z",
    labels: {},
    annotations: {},
    status: opts.type,
    warnings: opts.type === "Warning" ? [opts.reason] : [],
    summary: {
      type: opts.type,
      reason: opts.reason,
      message: opts.message,
      involvedKind: opts.involvedKind,
      involvedName: opts.involvedName,
      involvedObject: `${opts.involvedKind}/${opts.involvedName}`,
      count: 2,
      lastTimestamp: "2026-12-15T00:05:00Z",
    },
  };
}

let origGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect;
let origResizeObserver: typeof globalThis.ResizeObserver;
let origNavis: unknown;

beforeEach(() => {
  origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
  origResizeObserver = globalThis.ResizeObserver;
  origNavis = (window as unknown as { navis?: unknown }).navis;

  HTMLElement.prototype.getBoundingClientRect = function () {
    return {
      width: 1200,
      height: 500,
      top: 0,
      left: 0,
      bottom: 500,
      right: 1200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  };

  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    value: 500,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    value: 500,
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
              height: 500,
              top: 0,
              left: 0,
              bottom: 500,
              right: 1200,
              x: 0,
              y: 0,
              toJSON: () => ({}),
            },
          } as ResizeObserverEntry,
        ],
        this,
      );
    }
    unobserve() {}
    disconnect() {}
  };

  useK8sStore.setState({
    clusters: [makeCluster()],
    overviewsByCluster: {},
    metricsSnapshotByCluster: {},
    resourcesBySubKey: {},
    mainTabs: [],
    activeMainTabId: null,
  });
});

afterEach(() => {
  cleanup();
  (window as unknown as { navis?: unknown }).navis = origNavis;
  HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect;
  globalThis.ResizeObserver = origResizeObserver;
  vi.restoreAllMocks();
});

describe("ClusterOverview", () => {
  it("renders Top Nodes & Pods from metrics snapshot, switches sorting on CPU/Memory toggle, and opens detail on click", async () => {
    const nodeSnap: K8sMetricsSnapshotResult = {
      source: "metrics-server",
      sampledAt: "2026-12-15T00:00:00Z",
      items: {
        "node-low-cpu": {
          cpuCores: 0.25,
          memoryBytes: 2 * 1024 ** 3,
          tsMs: 1700000000000,
        },
        "node-high-cpu": {
          cpuCores: 1.2,
          memoryBytes: 512 * 1024 ** 2,
          tsMs: 1700000000000,
        },
      },
    };
    const podSnap: K8sMetricsSnapshotResult = {
      source: "metrics-server",
      sampledAt: "2026-12-15T00:00:00Z",
      items: {
        "default/pod-mem-heavy": {
          cpuCores: 0.12,
          memoryBytes: 1.5 * 1024 ** 3,
          tsMs: 1700000000000,
        },
        "prod/pod-cpu-heavy": {
          cpuCores: 0.85,
          memoryBytes: 256 * 1024 ** 2,
          tsMs: 1700000000000,
        },
      },
    };

    const getMetricsSnapshot = vi.fn(
      async ({ scope }: { scope: "nodes" | "pods" }) =>
        scope === "nodes" ? nodeSnap : podSnap,
    );

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getClusterOverview: vi.fn(async () => makeOverview()),
        getMetricsSnapshot,
        listResources: vi.fn(async () => []),
      },
    };

    const openDetailSpy = vi.fn(async () => undefined);
    useK8sStore.setState({
      openResourceDetail: openDetailSpy,
      acquireWatch: () => () => undefined,
    });

    render(<ClusterOverview clusterId="cls-1" tabId="tab-ov" />);

    const topCard = screen.getByTestId("k8s-top-metrics-card");

    await waitFor(() => {
      expect(within(topCard).getByText("1.20 cores")).toBeInTheDocument();
      expect(within(topCard).getByText("250m")).toBeInTheDocument();
      expect(within(topCard).getByText("850m")).toBeInTheDocument();
      expect(within(topCard).getByText("120m")).toBeInTheDocument();
    });

    // In CPU mode, node-high-cpu appears before node-low-cpu
    const nodeButtonsCpu = within(topCard)
      .getAllByRole("button")
      .filter((btn) => btn.textContent?.includes("node-"));
    expect(nodeButtonsCpu.map((b) => b.textContent)).toEqual([
      expect.stringContaining("node-high-cpu"),
      expect.stringContaining("node-low-cpu"),
    ]);

    // Click pod row -> opens resource detail with parsed namespace and name
    fireEvent.click(within(topCard).getByText("pod-cpu-heavy"));
    expect(openDetailSpy).toHaveBeenCalledWith("tab-ov", {
      clusterId: "cls-1",
      gvr: "v1/pods",
      kind: "Pod",
      name: "pod-cpu-heavy",
      namespace: "prod",
    });

    // Switch to Memory mode -> sorting reverses to highest memory first
    fireEvent.click(within(topCard).getByRole("tab", { name: "Memory" }));
    expect(within(topCard).getByText("2.00 GB")).toBeInTheDocument();
    expect(within(topCard).getByText("1.50 GB")).toBeInTheDocument();

    const nodeButtonsMem = within(topCard)
      .getAllByRole("button")
      .filter((btn) => btn.textContent?.includes("node-"));
    expect(nodeButtonsMem.map((b) => b.textContent)).toEqual([
      expect.stringContaining("node-low-cpu"),
      expect.stringContaining("node-high-cpu"),
    ]);
  });

  it("shows calm muted note when metrics snapshot source is none", async () => {
    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getClusterOverview: vi.fn(async () => makeOverview()),
        getMetricsSnapshot: vi.fn(async () => ({
          source: "none",
          sampledAt: "2026-12-15T00:00:00Z",
          items: {},
        })),
        listResources: vi.fn(async () => []),
      },
    };
    useK8sStore.setState({ acquireWatch: () => () => undefined });

    render(<ClusterOverview clusterId="cls-1" tabId="tab-ov" />);

    await waitFor(() => {
      expect(
        screen.getByText("未检测到 metrics-server / Prometheus 快照"),
      ).toBeInTheDocument();
    });
  });

  it("renders Workload Health Breakdown counts, handles RBAC skip, and opens tab on tile click", async () => {
    const listResources = vi.fn(async ({ gvr }: { gvr: string }) => {
      if (gvr === "apps/v1/deployments") {
        return [
          makeWorkloadItem(gvr, "Deployment", "web", "Available"),
          makeWorkloadItem(gvr, "Deployment", "api", "Available"),
          makeWorkloadItem(gvr, "Deployment", "worker", "Degraded"),
        ];
      }
      if (gvr === "apps/v1/statefulsets") {
        return [makeWorkloadItem(gvr, "StatefulSet", "pg", "Ready")];
      }
      if (gvr === "apps/v1/daemonsets") {
        return [
          makeWorkloadItem(gvr, "DaemonSet", "fluentd", "Ready"),
          makeWorkloadItem(gvr, "DaemonSet", "cni", "Progressing"),
        ];
      }
      if (gvr === "batch/v1/jobs") {
        throw new Error("forbidden");
      }
      return [];
    });

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getClusterOverview: vi.fn(async () => makeOverview()),
        getMetricsSnapshot: vi.fn(async () => ({
          source: "none",
          sampledAt: "2026-12-15T00:00:00Z",
          items: {},
        })),
        listResources,
      },
    };

    const openTabSpy = vi.fn(() => "tab-id");
    useK8sStore.setState({
      openResourceTab: openTabSpy,
      acquireWatch: () => () => undefined,
    });

    render(<ClusterOverview clusterId="cls-1" tabId="tab-ov" />);

    const depTile = screen.getByTestId(
      "k8s-workload-tile-apps/v1/deployments",
    );
    const stsTile = screen.getByTestId(
      "k8s-workload-tile-apps/v1/statefulsets",
    );
    const dsTile = screen.getByTestId("k8s-workload-tile-apps/v1/daemonsets");
    const jobTile = screen.getByTestId("k8s-workload-tile-batch/v1/jobs");

    await waitFor(() => {
      expect(within(depTile).getByText("2 / 3")).toBeInTheDocument();
      expect(within(depTile).getByText("1 degraded")).toBeInTheDocument();
      expect(within(stsTile).getByText("1 / 1")).toBeInTheDocument();
      expect(within(dsTile).getByText("1 / 2")).toBeInTheDocument();
      expect(within(jobTile).getByText("—")).toBeInTheDocument();
    });

    fireEvent.click(depTile);
    expect(openTabSpy).toHaveBeenCalledWith(
      "cls-1",
      "apps/v1/deployments",
      "Deployments",
    );
  });

  it("supports Events search filtering, Warning/All toggle, and per-event Copy micro-animation", async () => {
    const warnEv = makeEventItem({
      uid: "ev-warn-1",
      name: "api-oom",
      type: "Warning",
      reason: "OOMKilling",
      message: "Memory cgroup out of memory",
      involvedKind: "Pod",
      involvedName: "api-0",
    });
    const normalEv = makeEventItem({
      uid: "ev-norm-1",
      name: "web-sched",
      type: "Normal",
      reason: "Scheduled",
      message: "Successfully assigned default/web-1 to node-1",
      involvedKind: "Pod",
      involvedName: "web-1",
    });

    const listResources = vi.fn(async ({ gvr }: { gvr: string }) => {
      if (gvr === "v1/events") {
        return [warnEv, normalEv];
      }
      return [];
    });

    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getClusterOverview: vi.fn(async () => makeOverview([warnEv])),
        getMetricsSnapshot: vi.fn(async () => ({
          source: "none",
          sampledAt: "2026-12-15T00:00:00Z",
          items: {},
        })),
        listResources,
      },
    };
    useK8sStore.setState({ acquireWatch: () => () => undefined });

    render(<ClusterOverview clusterId="cls-1" tabId="tab-ov" />);

    await waitFor(() => {
      expect(screen.getByText(/OOMKilling/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Scheduled/)).not.toBeInTheDocument();

    // Switch to 全部事件 -> fetches/renders Normal event as well
    fireEvent.click(screen.getByRole("tab", { name: "全部事件" }));
    await waitFor(() => {
      expect(screen.getByText(/Scheduled/)).toBeInTheDocument();
    });

    // Search filter narrows down to Scheduled
    const searchInput =
      screen.getByPlaceholderText("过滤事件原因 / 对象 / 消息...");
    fireEvent.change(searchInput, { target: { value: "Scheduled" } });

    expect(screen.getByText(/Scheduled/)).toBeInTheDocument();
    expect(screen.queryByText(/OOMKilling/)).not.toBeInTheDocument();

    // Click Copy button -> writes to clipboard & updates title to 已复制
    const copyBtn = screen.getByRole("button", { name: "复制事件 ev-norm-1" });
    fireEvent.click(copyBtn);

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toContain("Scheduled");
    expect(copyBtn).toHaveAttribute("title", "已复制");
  });
});

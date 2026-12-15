// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { K8sClusterSummary } from "@navis/ipc-contract";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useK8sStore } from "../../../store/useK8sStore";
import { ClusterCatalog } from "../ClusterCatalog";
import { K8sNavigator } from "../K8sNavigator";

function makeCluster(
  id: string,
  name: string,
  status: K8sClusterSummary["status"] = "access_granted",
): K8sClusterSummary {
  return {
    id,
    name,
    sourcePath: `~/.kube/${name}`,
    sourceType: "default",
    contextName: `${name}-ctx`,
    serverUrl: `https://${name}.example.com:6443`,
    status,
    k8sVersion: "v1.31.2",
    pinned: false,
    keepAlive: false,
    accessibleNamespaces: [],
    customLabels: {},
    skipRulesReview: false,
    insecureSkipVerify: false,
  };
}

describe("K8sNavigator progressive home + opened cluster rail", () => {
  let origNavis: unknown;

  beforeEach(() => {
    window.localStorage.clear();
    origNavis = (window as unknown as { navis?: unknown }).navis;

    const k6 = makeCluster("k6", "k6");
    const ms = makeCluster("ms", "ms");

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listClusters: vi.fn(async () => [k6, ms]),
        listKubeconfigSources: vi.fn(async () => []),
        listPortForwards: vi.fn(async () => []),
        connectCluster: vi.fn(async ({ clusterId }: { clusterId: string }) =>
          clusterId === "k6" ? k6 : ms,
        ),
        disconnectCluster: vi.fn(async ({ clusterId }: { clusterId: string }) => ({
          ...(clusterId === "k6" ? k6 : ms),
          status: "disconnected",
        })),
        getCapabilities: vi.fn(async ({ clusterId }: { clusterId: string }) => ({
          clusterId,
          apiResources: [],
          crds: [],
          allowedActions: {
            "v1/pods": ["get", "list", "watch"],
            "v1/nodes": ["get", "list"],
          },
          rulesReviewSkipped: false,
          discoveredAt: new Date().toISOString(),
        })),
        listNamespaces: vi.fn(async () => ["default", "kube-system"]),
        getClusterOverview: vi.fn(async ({ clusterId }: { clusterId: string }) => ({
          clusterId,
          k8sVersion: "v1.31.2",
          nodesReady: 3,
          nodesTotal: 3,
          nodeRoles: {},
          kubeletVersions: ["v1.31.2"],
          versionSkewDetected: false,
          podCount: 12,
          podsRunning: 12,
          podsPending: 0,
          podsFailed: 0,
          namespaceCount: 2,
          metricsSource: "none",
          recentWarnings: [],
          updatedAt: new Date().toISOString(),
        })),
        onClusterStateChanged: vi.fn(() => () => undefined),
      },
    };

    useK8sStore.setState({
      initialized: true,
      clustersLoading: false,
      clusters: [k6, ms],
      kubeconfigSources: [],
      activeClusterId: null,
      activeRailView: "home",
      openedClusterIds: [],
      recentClusterIds: [],
      mainTabs: [],
      activeMainTabId: null,
      capabilitiesByCluster: {},
      namespacesByCluster: {},
      overviewsByCluster: {},
    });
  });

  afterEach(() => {
    cleanup();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    vi.restoreAllMocks();
  });

  it("starts on home with 0 rail clusters, opens k6 then ms in insertion order, and closes from rail", async () => {
    render(
      <div className="flex h-screen">
        <K8sNavigator />
        <ClusterCatalog />
      </div>,
    );

    // 1. Initial "home" view with 0 opened rail clusters
    expect(useK8sStore.getState().activeRailView).toBe("home");
    expect(useK8sStore.getState().openedClusterIds).toEqual([]);
    expect(screen.getByTestId("k8s-navigator-home-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("k8s-rail-cluster-k6")).not.toBeInTheDocument();
    expect(screen.queryByTestId("k8s-rail-cluster-ms")).not.toBeInTheDocument();

    // 2. Click k6 in catalog -> adds k6 as 1st rail icon & switches to "cluster"
    await act(async () => {
      fireEvent.click(screen.getByTestId("k8s-catalog-row-k6"));
      await Promise.resolve();
    });
    expect(useK8sStore.getState().activeRailView).toBe("cluster");
    expect(useK8sStore.getState().activeClusterId).toBe("k6");
    expect(useK8sStore.getState().openedClusterIds).toEqual(["k6"]);
    expect(screen.getByTestId("k8s-rail-cluster-k6")).toBeInTheDocument();
    expect(screen.queryByTestId("k8s-navigator-home-panel")).not.toBeInTheDocument();
    expect(screen.getByText("Overview")).toBeInTheDocument();
    expect(screen.getByText("Workloads")).toBeInTheDocument();

    // 3. Click Home button on rail -> returns to "home"
    fireEvent.click(screen.getByTestId("k8s-rail-home-btn"));
    expect(useK8sStore.getState().activeRailView).toBe("home");
    expect(screen.getByTestId("k8s-navigator-home-panel")).toBeInTheDocument();

    // 4. Click ms in catalog -> appends ms as 2nd rail icon (["k6", "ms"])
    await act(async () => {
      fireEvent.click(screen.getByTestId("k8s-catalog-row-ms"));
      await Promise.resolve();
    });
    expect(useK8sStore.getState().activeRailView).toBe("cluster");
    expect(useK8sStore.getState().activeClusterId).toBe("ms");
    expect(useK8sStore.getState().openedClusterIds).toEqual(["k6", "ms"]);

    const rail = screen.getByTestId("k8s-cluster-rail");
    const railClusterBtns = rail.querySelectorAll(
      "[data-testid^='k8s-rail-cluster-']",
    );
    expect(railClusterBtns).toHaveLength(2);
    expect(railClusterBtns[0]).toHaveAttribute(
      "data-testid",
      "k8s-rail-cluster-k6",
    );
    expect(railClusterBtns[1]).toHaveAttribute(
      "data-testid",
      "k8s-rail-cluster-ms",
    );

    // 5. Click × on k6 -> closes k6 from rail, ms remains
    fireEvent.click(screen.getByTestId("k8s-rail-close-k6"));
    expect(useK8sStore.getState().openedClusterIds).toEqual(["ms"]);
    expect(screen.queryByTestId("k8s-rail-cluster-k6")).not.toBeInTheDocument();
    expect(screen.getByTestId("k8s-rail-cluster-ms")).toBeInTheDocument();

    // 6. Click × on ms -> closes last cluster and returns to "home"
    fireEvent.click(screen.getByTestId("k8s-rail-close-ms"));
    expect(useK8sStore.getState().openedClusterIds).toEqual([]);
    expect(useK8sStore.getState().activeRailView).toBe("home");
    expect(screen.getByTestId("k8s-navigator-home-panel")).toBeInTheDocument();
  });

  it("renders pinned clusters at top of rail before manual open and gates Disconnect with ConfirmDialog", async () => {
    const pinnedK6 = { ...makeCluster("k6", "k6"), pinned: true };
    const ms = makeCluster("ms", "ms");
    useK8sStore.setState({
      clusters: [ms, pinnedK6],
      openedClusterIds: [],
      activeRailView: "home",
      activeClusterId: null,
    });

    render(
      <div className="flex h-screen">
        <K8sNavigator />
        <ClusterCatalog />
      </div>,
    );

    // Pinned k6 appears in rail immediately even though openedClusterIds is empty
    expect(screen.getByTestId("k8s-rail-cluster-k6")).toBeInTheDocument();
    expect(screen.queryByTestId("k8s-rail-close-k6")).not.toBeInTheDocument();
    expect(screen.queryByTestId("k8s-rail-cluster-ms")).not.toBeInTheDocument();

    // Select pinned k6 from rail
    await act(async () => {
      fireEvent.click(screen.getByTestId("k8s-rail-cluster-k6"));
      await Promise.resolve();
    });
    expect(useK8sStore.getState().activeClusterId).toBe("k6");
    expect(useK8sStore.getState().activeRailView).toBe("cluster");

    // Click Disconnect -> opens L1 ConfirmDialog before calling API
    const disconnectSpy = (
      window as unknown as {
        navis: { k8s: { disconnectCluster: ReturnType<typeof vi.fn> } };
      }
    ).navis.k8s.disconnectCluster;

    fireEvent.click(screen.getByTestId("k8s-nav-disconnect-btn"));
    expect(disconnectSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByText("断开集群连接")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "断开连接" }));
      await Promise.resolve();
    });
    expect(disconnectSpy).toHaveBeenCalledWith({ clusterId: "k6" });
  });

  it("renders expanded K8s resource categories, filters tree dynamically, and dims RBAC-restricted resources", () => {
    const k6 = makeCluster("k6", "k6");
    useK8sStore.setState({
      clusters: [k6],
      openedClusterIds: ["k6"],
      activeRailView: "cluster",
      activeClusterId: "k6",
      capabilitiesByCluster: {
        k6: {
          clusterId: "k6",
          apiResources: [],
          crds: [],
          allowedActions: {
            "v1/pods": ["get", "list", "watch"],
            "v1/nodes": ["get", "list"],
          },
          rulesReviewSkipped: false,
          discoveredAt: "2026-12-15T00:00:00Z",
        },
      },
    });

    render(<K8sNavigator />);

    // Expanded categories exist
    expect(screen.getByText("Access Control")).toBeInTheDocument();
    expect(screen.getByText("Config & Autoscaling")).toBeInTheDocument();
    expect(screen.getByText("CronJobs")).toBeInTheDocument();

    // Pods is allowed -> not dimmed; CronJobs is not in allowedActions -> dimmed with opacity-45
    const podsBtn = screen.getByRole("button", { name: "Pods" });
    expect(podsBtn.className).not.toContain("opacity-45");

    const cronJobsBtn = screen.getByRole("button", { name: "CronJobs" });
    expect(cronJobsBtn.className).toContain("opacity-45");
    expect(cronJobsBtn).toHaveAttribute("data-rbac-dimmed", "true");
    expect(cronJobsBtn).toHaveAttribute("title", "缺少 list RBAC 权限");

    // Search tree filters dynamically and auto-expands matching groups
    const searchInput = screen.getByTestId("k8s-nav-search-input");
    fireEvent.change(searchInput, { target: { value: "CronJobs" } });
    expect(screen.getByText("CronJobs")).toBeInTheDocument();
    expect(screen.queryByText("Pods")).not.toBeInTheDocument();

    // Search Access Control item auto-expands Access Control group
    fireEvent.change(searchInput, { target: { value: "ServiceAccounts" } });
    expect(screen.getByText("Access Control")).toBeInTheDocument();
    expect(screen.getByText("ServiceAccounts")).toBeInTheDocument();
  });

  it("opens Helm Repositories via helmInitialSubTab and triggers 操作审计 drawer", () => {
    const k6 = makeCluster("k6", "k6");
    useK8sStore.setState({
      clusters: [k6],
      openedClusterIds: ["k6"],
      activeRailView: "cluster",
      activeClusterId: "k6",
      auditDrawerOpen: false,
      helmInitialSubTab: "releases",
      mainTabs: [],
      activeMainTabId: null,
    });

    render(<K8sNavigator />);

    // Expand Helm accordion
    fireEvent.click(screen.getByText("Helm"));
    expect(screen.getByText("Releases")).toBeInTheDocument();
    expect(screen.getByText("Charts")).toBeInTheDocument();
    expect(screen.getByText("Repositories")).toBeInTheDocument();

    // Click Repositories -> sets helmInitialSubTab("repos") and opens Helm tab
    fireEvent.click(screen.getByRole("button", { name: "Repositories" }));
    expect(useK8sStore.getState().helmInitialSubTab).toBe("repos");
    expect(useK8sStore.getState().mainTabs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "helm-releases",
          clusterId: "k6",
          title: "Helm",
        }),
      ]),
    );

    // Click Charts -> sets helmInitialSubTab("charts")
    fireEvent.click(screen.getByRole("button", { name: "Charts" }));
    expect(useK8sStore.getState().helmInitialSubTab).toBe("charts");

    // Click Releases -> sets helmInitialSubTab("releases")
    fireEvent.click(screen.getByRole("button", { name: "Releases" }));
    expect(useK8sStore.getState().helmInitialSubTab).toBe("releases");

    // Click 操作审计 -> opens audit drawer
    fireEvent.click(screen.getByTestId("k8s-nav-audit-btn"));
    expect(useK8sStore.getState().auditDrawerOpen).toBe(true);
  });
});

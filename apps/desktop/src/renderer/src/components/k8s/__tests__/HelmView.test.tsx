// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type {
  K8sClusterSummary,
  K8sHelmDiffResult,
  K8sHelmRelease,
  K8sHelmReleaseDetail,
  K8sHelmRepo,
  K8sHelmRevisionDetail,
} from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navisToast } from "../../../lib/feedback/toast";
import { useK8sStore } from "../../../store/useK8sStore";
import { NavisToaster } from "../../ui/NavisToaster";
import { HelmView } from "../HelmView";

const CLUSTER: K8sClusterSummary = {
  id: "cls-helm",
  name: "dev-cluster",
  sourcePath: "~/.kube/config",
  sourceType: "default",
  contextName: "dev-ctx",
  serverUrl: "https://dev.example.com:6443",
  status: "access_granted",
  pinned: false,
  keepAlive: false,
  accessibleNamespaces: [],
  customLabels: {},
  skipRulesReview: false,
  insecureSkipVerify: false,
};

const SAMPLE_RELEASE: K8sHelmRelease = {
  name: "nginx-ingress",
  namespace: "ingress",
  clusterId: "cls-helm",
  revision: 2,
  status: "deployed",
  chart: "ingress-nginx",
  chartVersion: "4.10.0",
  appVersion: "1.10.0",
  updated: "2026-12-15T10:00:00Z",
};

const SAMPLE_RELEASE_DETAIL: K8sHelmReleaseDetail = {
  ...SAMPLE_RELEASE,
  values: { replicaCount: 2 },
  valuesYaml: "replicaCount: 2\n",
  manifest: "kind: Deployment\nmetadata:\n  name: nginx-ingress\n",
  notes: "Installed successfully.",
  history: [
    {
      revision: 1,
      status: "superseded",
      chart: "ingress-nginx",
      chartVersion: "4.9.0",
      updated: "2026-12-14T10:00:00Z",
      description: "Install complete",
    },
    {
      revision: 2,
      status: "deployed",
      chart: "ingress-nginx",
      chartVersion: "4.10.0",
      updated: "2026-12-15T10:00:00Z",
      description: "Upgrade complete",
    },
  ],
};

describe("HelmView Phase 3 Repositories, Upgrade Diff Preview & Revision Diff", () => {
  let origNavis: unknown;

  beforeEach(() => {
    window.localStorage.clear();
    origNavis = (window as unknown as { navis?: unknown }).navis;

    useK8sStore.setState({
      clusters: [CLUSTER],
      activeClusterId: CLUSTER.id,
      helmInitialSubTab: "releases",
      selectedNamespacesByCluster: {},
      helmRefreshSeq: 0,
    });
    navisToast.dismiss();
  });

  afterEach(() => {
    act(() => {
      navisToast.dismiss();
    });
    cleanup();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    vi.restoreAllMocks();
  });

  it("supports Repositories CRUD (list, add, update index, remove)", async () => {
    let repos: K8sHelmRepo[] = [
      { name: "bitnami", url: "https://charts.bitnami.com/bitnami" },
    ];

    const listHelmRepos = vi.fn(async () => repos);
    const addHelmRepo = vi.fn(async (req: { name: string; url: string }) => {
      const created = { name: req.name, url: req.url };
      repos = [...repos, created];
      return created;
    });
    const updateHelmRepos = vi.fn(async () => ({
      ok: true,
      updated: repos.map((r) => r.name),
    }));
    const removeHelmRepo = vi.fn(async (req: { name: string }) => {
      repos = repos.filter((r) => r.name !== req.name);
      return { ok: true };
    });

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listHelmReleases: vi.fn(async () => []),
        listHelmCharts: vi.fn(async () => []),
        listHelmRepos,
        addHelmRepo,
        updateHelmRepos,
        removeHelmRepo,
      },
    };

    render(<HelmView clusterId={CLUSTER.id} />);

    // Switch to Repositories tab
    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: /Repositories/i }));
    });

    await waitFor(() => {
      expect(listHelmRepos).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText("bitnami")).toBeInTheDocument();
    expect(
      screen.getByText("https://charts.bitnami.com/bitnami"),
    ).toBeInTheDocument();

    // Update all repos index
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /更新全部索引/i }));
    });
    expect(updateHelmRepos).toHaveBeenCalledTimes(1);

    // Add a new repository via FormDialog
    fireEvent.click(screen.getByRole("button", { name: /\+ 添加仓库/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/仓库名称/i), {
      target: { value: "prometheus-community" },
    });
    fireEvent.change(screen.getByLabelText(/仓库 URL/i), {
      target: { value: "https://prometheus-community.github.io/helm-charts" },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "添加仓库" }));
    });

    expect(addHelmRepo).toHaveBeenCalledWith({
      name: "prometheus-community",
      url: "https://prometheus-community.github.io/helm-charts",
      username: undefined,
      password: undefined,
      insecureSkipTls: undefined,
    });
    await waitFor(() => {
      expect(screen.getByText("prometheus-community")).toBeInTheDocument();
    });

    // Remove a repository via L3 ConfirmDialog
    const removeButtons = screen.getAllByRole("button", { name: /移除/i });
    fireEvent.click(removeButtons[0]);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认移除" }));
    });

    expect(removeHelmRepo).toHaveBeenCalledWith({ name: "bitnami" });
    await waitFor(() => {
      expect(screen.queryByText("bitnami")).not.toBeInTheDocument();
    });
  });

  it("previews upgrade diff in portal modal with repoUrl and executes upgrade", async () => {
    const diffResult: K8sHelmDiffResult = {
      beforeManifest: "replicas: 1\n",
      afterManifest: "replicas: 3\n",
      unifiedDiff: "--- before\n+++ after\n@@ -1 +1 @@\n-replicas: 1\n+replicas: 3\n",
    };

    const previewHelmUpgradeDiff = vi.fn(async () => diffResult);
    const upgradeHelmRelease = vi.fn(async () => ({
      ...SAMPLE_RELEASE,
      revision: 3,
    }));

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listHelmReleases: vi.fn(async () => [SAMPLE_RELEASE]),
        previewHelmUpgradeDiff,
        upgradeHelmRelease,
      },
    };

    render(<HelmView clusterId={CLUSTER.id} />);

    await waitFor(() => {
      expect(screen.getByText("nginx-ingress")).toBeInTheDocument();
    });

    // Open inline Upgrade dialog
    fireEvent.click(screen.getByRole("button", { name: /Upgrade/i }));
    expect(screen.getByText("Helm Upgrade")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Repo URL/i), {
      target: { value: "https://kubernetes.github.io/ingress-nginx" },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /预览升级 Diff/i }));
    });

    expect(previewHelmUpgradeDiff).toHaveBeenCalledWith(
      expect.objectContaining({
        clusterId: CLUSTER.id,
        releaseName: "nginx-ingress",
        namespace: "ingress",
        chart: "ingress-nginx",
        repoUrl: "https://kubernetes.github.io/ingress-nginx",
      }),
    );

    const diffModal = screen.getByRole("dialog", {
      name: "Helm 升级 Diff 预览",
    });
    expect(diffModal).toBeInTheDocument();
    expect(diffModal).toHaveClass("cds-dialog-panel");
    expect(screen.getByText("-replicas: 1").style.backgroundColor).toBe(
      "var(--diff-del-bg)",
    );
    expect(screen.getByText("+replicas: 3").style.backgroundColor).toBe(
      "var(--diff-add-bg)",
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /确认执行升级/i }));
    });

    expect(upgradeHelmRelease).toHaveBeenCalledWith(
      expect.objectContaining({
        clusterId: CLUSTER.id,
        releaseName: "nginx-ingress",
        repoUrl: "https://kubernetes.github.io/ingress-nginx",
      }),
    );
  });

  it("compares two revisions in History tab via getHelmRevisionDetail", async () => {
    const rev1Detail: K8sHelmRevisionDetail = {
      revision: 1,
      status: "superseded",
      chart: "ingress-nginx-4.9.0",
      updated: "2026-12-14T10:00:00Z",
      valuesYaml: "replicaCount: 1\n",
      manifest: "replicas: 1\nimage: nginx:1.25\n",
      notes: "",
    };
    const rev2Detail: K8sHelmRevisionDetail = {
      revision: 2,
      status: "deployed",
      chart: "ingress-nginx-4.10.0",
      updated: "2026-12-15T10:00:00Z",
      valuesYaml: "replicaCount: 2\n",
      manifest: "replicas: 2\nimage: nginx:1.25\n",
      notes: "",
    };

    const getHelmRevisionDetail = vi.fn(
      async ({ revision }: { revision: number }) =>
        revision === 1 ? rev1Detail : rev2Detail,
    );

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listHelmReleases: vi.fn(async () => [SAMPLE_RELEASE]),
        getHelmReleaseDetail: vi.fn(async () => SAMPLE_RELEASE_DETAIL),
        getHelmRevisionDetail,
      },
    };

    render(<HelmView clusterId={CLUSTER.id} />);

    await waitFor(() => {
      expect(screen.getByText("nginx-ingress")).toBeInTheDocument();
    });

    // Click release row to open detail drawer
    await act(async () => {
      fireEvent.click(screen.getByText("nginx-ingress"));
    });

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "History" })).toBeInTheDocument();
    });

    // Switch to History tab
    fireEvent.click(screen.getByRole("tab", { name: "History" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /对比上一版本/i }));
    });

    expect(getHelmRevisionDetail).toHaveBeenCalledWith({
      clusterId: CLUSTER.id,
      releaseName: "nginx-ingress",
      namespace: "ingress",
      revision: 1,
    });
    expect(getHelmRevisionDetail).toHaveBeenCalledWith({
      clusterId: CLUSTER.id,
      releaseName: "nginx-ingress",
      namespace: "ingress",
      revision: 2,
    });

    await waitFor(() => {
      expect(screen.getByText("Rev #1 → Rev #2")).toBeInTheDocument();
    });
    expect(screen.getByText("-replicas: 1")).toBeInTheDocument();
    expect(screen.getByText("+replicas: 2")).toBeInTheDocument();

    // Switch revision diff viewer to Values
    const diffTablist = screen.getByRole("tablist", { name: "版本对比内容" });
    fireEvent.click(within(diffTablist).getByRole("tab", { name: "Values" }));
    expect(screen.getByText("-replicaCount: 1")).toBeInTheDocument();
    expect(screen.getByText("+replicaCount: 2")).toBeInTheDocument();
  });

  it("attaches AI 诊断 button with helm_failure context on upgrade, rollback, and uninstall failure Toasts", async () => {
    const sendToCoworkDiagnosis = vi.fn(async () => ({
      ok: true,
      sessionId: "sess-helm-1",
    }));
    const upgradeHelmRelease = vi
      .fn()
      .mockRejectedValue(new Error("UPGRADE FAILED: timed out waiting for condition"));
    const rollbackHelmRelease = vi
      .fn()
      .mockRejectedValue(new Error("ROLLBACK FAILED: resource locked"));
    const uninstallHelmRelease = vi
      .fn()
      .mockRejectedValue(new Error("UNINSTALL FAILED: hook failed"));

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listHelmReleases: vi.fn(async () => [SAMPLE_RELEASE]),
        getHelmReleaseDetail: vi.fn(async () => SAMPLE_RELEASE_DETAIL),
        upgradeHelmRelease,
        rollbackHelmRelease,
        uninstallHelmRelease,
        sendToCoworkDiagnosis,
      },
    };

    render(
      <>
        <HelmView clusterId={CLUSTER.id} />
        <NavisToaster />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByText("nginx-ingress")).toBeInTheDocument();
    });

    // 1) Upgrade failure Toast
    fireEvent.click(screen.getByRole("button", { name: /Upgrade/i }));
    const upgradeHeading = screen.getByText("Helm Upgrade");
    const inlinePanel = upgradeHeading.closest("div")?.parentElement as HTMLElement;
    await act(async () => {
      fireEvent.click(within(inlinePanel).getByRole("button", { name: "Upgrade" }));
    });

    const toastList = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-sonner-toaster]");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const upgradeDesc = await within(toastList).findByText(/UPGRADE FAILED/);
    const upgradeCard = upgradeDesc.closest<HTMLElement>("[data-sonner-toast]")!;
    const upgradeDiagBtn = await within(upgradeCard).findByRole("button", {
      name: "AI 诊断",
    });

    await act(async () => {
      fireEvent.click(upgradeDiagBtn);
    });

    expect(sendToCoworkDiagnosis).toHaveBeenCalledWith(
      expect.objectContaining({
        clusterId: CLUSTER.id,
        triggerSource: "helm_failure",
        helmContext: expect.objectContaining({
          releaseName: "nginx-ingress",
          namespace: "ingress",
          chart: "ingress-nginx",
        }),
        failedOperation: expect.objectContaining({
          action: "helm_upgrade",
          errorMessage: expect.stringContaining("UPGRADE FAILED"),
        }),
      }),
    );

    // Close inline upgrade tab and open Release detail for rollback + uninstall failure
    fireEvent.click(within(inlinePanel).getByRole("button", { name: "取消" }));
    await act(async () => {
      fireEvent.click(screen.getByText("nginx-ingress"));
    });
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "History" })).toBeInTheDocument();
    });

    // 2) Rollback failure Toast (same release id updates toast in-place)
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    fireEvent.click(screen.getByRole("button", { name: "Rollback" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认回滚" }));
    });

    const rollbackDesc = await within(toastList).findByText(/ROLLBACK FAILED/);
    const rollbackCard = rollbackDesc.closest<HTMLElement>("[data-sonner-toast]")!;
    const rollbackDiagBtn = await within(rollbackCard).findByRole("button", {
      name: "AI 诊断",
    });
    await act(async () => {
      fireEvent.click(rollbackDiagBtn);
    });
    expect(sendToCoworkDiagnosis).toHaveBeenLastCalledWith(
      expect.objectContaining({
        triggerSource: "helm_failure",
        helmContext: expect.objectContaining({
          releaseName: "nginx-ingress",
          namespace: "ingress",
          revision: 1,
          notes: "Installed successfully.",
        }),
        failedOperation: expect.objectContaining({
          action: "helm_rollback",
        }),
      }),
    );

    // Dismiss rollback ConfirmDialog, then trigger Uninstall failure Toast
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: /Uninstall/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认卸载" }));
    });

    const uninstallDesc = await within(toastList).findByText(/UNINSTALL FAILED/);
    const uninstallCard = uninstallDesc.closest<HTMLElement>(
      "[data-sonner-toast]",
    )!;
    const uninstallDiagBtn = await within(uninstallCard).findByRole("button", {
      name: "AI 诊断",
    });
    await act(async () => {
      fireEvent.click(uninstallDiagBtn);
    });
    expect(sendToCoworkDiagnosis).toHaveBeenLastCalledWith(
      expect.objectContaining({
        triggerSource: "helm_failure",
        helmContext: expect.objectContaining({
          releaseName: "nginx-ingress",
          namespace: "ingress",
          revision: 2,
          notes: "Installed successfully.",
        }),
        failedOperation: expect.objectContaining({
          action: "helm_uninstall",
        }),
      }),
    );
  });
});

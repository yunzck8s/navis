// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { K8sClusterSummary, K8sCompactItem } from "@navis/ipc-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navisToast } from "../../../lib/feedback/toast";
import { useK8sStore } from "../../../store/useK8sStore";
import { NavisToaster } from "../../ui/NavisToaster";
import { isRbacVerbAllowed, ResourceActionMenu } from "../ResourceActionMenu";

const POD_ITEM: K8sCompactItem = {
  uid: "pod-1",
  gvr: "v1/pods",
  apiVersion: "v1",
  kind: "Pod",
  name: "web-0",
  namespace: "default",
  creationTimestamp: "2026-12-15T00:00:00Z",
  labels: { app: "web" },
  annotations: {},
  status: "Running",
  warnings: [],
  summary: { containers: ["app"] },
  raw: {
    spec: {
      containers: [{ name: "app", ports: [{ containerPort: 8080 }] }],
    },
  },
};

const STS_ITEM: K8sCompactItem = {
  uid: "sts-1",
  gvr: "apps/v1/statefulsets",
  apiVersion: "apps/v1",
  kind: "StatefulSet",
  name: "pg-primary",
  namespace: "data",
  creationTimestamp: "2026-12-15T00:00:00Z",
  labels: { app: "pg" },
  annotations: {},
  status: "Ready",
  warnings: [],
  summary: { ready: "3/3", replicas: 3 },
  raw: { spec: { replicas: 3 } },
};

const NODE_ITEM: K8sCompactItem = {
  uid: "node-1",
  gvr: "v1/nodes",
  apiVersion: "v1",
  kind: "Node",
  name: "worker-01",
  creationTimestamp: "2026-12-15T00:00:00Z",
  labels: {},
  annotations: {},
  status: "Ready",
  warnings: [],
  summary: {},
  raw: { spec: { unschedulable: false } },
};

const CRONJOB_ITEM: K8sCompactItem = {
  uid: "cj-1",
  gvr: "batch/v1/cronjobs",
  apiVersion: "batch/v1",
  kind: "CronJob",
  name: "nightly-backup",
  namespace: "ops",
  creationTimestamp: "2026-12-15T00:00:00Z",
  labels: {},
  annotations: {},
  status: "Active",
  warnings: [],
  summary: { schedule: "0 2 * * *" },
  raw: { spec: { schedule: "0 2 * * *", suspend: false } },
};

const BASE_CLUSTER: K8sClusterSummary = {
  id: "cls-1",
  name: "dev-cluster",
  sourcePath: "/tmp/kubeconfig",
  sourceType: "custom",
  contextName: "dev-cluster",
  serverUrl: "https://127.0.0.1:6443",
  status: "access_granted",
  pinned: false,
  keepAlive: false,
  accessibleNamespaces: [],
  customLabels: {},
  skipRulesReview: true,
  insecureSkipVerify: false,
};

describe("ResourceActionMenu RBAC fail-closed & confirmation flows", () => {
  let origNavis: unknown;

  beforeEach(() => {
    origNavis = (window as unknown as { navis?: unknown }).navis;
    navisToast.dismiss();
    useK8sStore.setState({
      clusters: [BASE_CLUSTER],
      lastMutatedResource: null,
      capabilitiesByCluster: {
        "cls-1": {
          clusterId: "cls-1",
          apiResources: [
            {
              gvr: { group: "", version: "v1", resource: "pods", namespaced: true },
              verbs: ["get", "list", "watch", "delete"],
              shortNames: ["po"],
              categories: ["all"],
              allowedVerbs: [],
            },
          ],
          crds: [],
          allowedActions: {
            "v1/pods": [],
            "v1/pods/log": [],
            "v1/pods/exec": [],
            "v1/pods/portforward": [],
          },
          rulesReviewSkipped: false,
          discoveredAt: "2026-12-15T00:00:00Z",
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    navisToast.dismiss();
    vi.restoreAllMocks();
  });

  it("isRbacVerbAllowed fails closed when allowedActions or allowedVerbs is []", () => {
    const caps = useK8sStore.getState().capabilitiesByCluster["cls-1"];
    expect(isRbacVerbAllowed(caps, "v1/pods", "get")).toBe(false);
    expect(isRbacVerbAllowed(caps, "v1/pods", "delete")).toBe(false);
    expect(isRbacVerbAllowed(caps, "v1/pods/log", "get")).toBe(false);
    expect(isRbacVerbAllowed(caps, "v1/pods/exec", "create")).toBe(false);
    expect(isRbacVerbAllowed(caps, "v1/pods/portforward", "create")).toBe(
      false,
    );

    // Unlisted resource with rulesReviewSkipped: false also fails closed
    expect(isRbacVerbAllowed(caps, "apps/v1/deployments", "patch")).toBe(
      false,
    );

    // Optimistic only when capabilities is undefined or rulesReviewSkipped is true
    expect(isRbacVerbAllowed(undefined, "v1/pods", "delete")).toBe(true);
    expect(
      isRbacVerbAllowed(
        { ...caps, rulesReviewSkipped: true },
        "v1/pods",
        "delete",
      ),
    ).toBe(true);
  });

  it("disables Logs, Shell, Port Forward, and Delete actions when allowedVerbs is []", () => {
    render(
      <ResourceActionMenu clusterId="cls-1" item={POD_ITEM} variant="menu" />,
    );

    fireEvent.click(screen.getByLabelText("更多操作 web-0"));

    expect(screen.getByText("View Logs").closest("button")).toBeDisabled();
    expect(screen.getByText("Shell / Exec").closest("button")).toBeDisabled();
    expect(screen.getByText("Port-Forward").closest("button")).toBeDisabled();
    expect(screen.getByText("Edit YAML").closest("button")).toBeDisabled();
    expect(screen.getByText("Delete").closest("button")).toBeDisabled();

    // AI diagnosis remains enabled
    expect(screen.getByText("AI 诊断").closest("button")).not.toBeDisabled();
  });

  it("Restart opens ConfirmDialog, retains inline error on failure, and emits success Toast on confirm", async () => {
    const executeAction = vi
      .fn()
      .mockRejectedValueOnce(new Error("HTTP 403 - forbidden"))
      .mockResolvedValueOnce({ ok: true, message: "Restarted pg-primary" });

    (window as unknown as { navis: unknown }).navis = {
      k8s: { executeAction },
    };

    useK8sStore.setState({
      capabilitiesByCluster: {
        "cls-1": {
          clusterId: "cls-1",
          apiResources: [],
          crds: [],
          allowedActions: {},
          rulesReviewSkipped: true,
          discoveredAt: "2026-12-15T00:00:00Z",
        },
      },
    });

    const onActionComplete = vi.fn();
    render(
      <>
        <ResourceActionMenu
          clusterId="cls-1"
          item={STS_ITEM}
          variant="toolbar"
          onActionComplete={onActionComplete}
        />
        <NavisToaster />
      </>,
    );

    // Clicking Restart opens L1 ConfirmDialog and does NOT execute yet
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(executeAction).not.toHaveBeenCalled();
    expect(screen.getByText("确认滚动重启")).toBeInTheDocument();

    // First confirm rejects -> dialog stays open with inline error
    fireEvent.click(screen.getByRole("button", { name: "确认重启" }));
    await waitFor(() => {
      expect(screen.getByTestId("confirm-dialog-error")).toBeInTheDocument();
    });
    expect(screen.getByText("确认滚动重启")).toBeInTheDocument();

    // Retry succeeds -> closes dialog, invokes callback, marks mutated, shows success toast
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(screen.queryByText("确认滚动重启")).not.toBeInTheDocument();
    });
    expect(onActionComplete).toHaveBeenCalledTimes(1);
    expect(useK8sStore.getState().lastMutatedResource?.uid).toBe("sts-1");
    await waitFor(() => {
      const list = document.querySelector<HTMLElement>("[data-sonner-toaster]");
      expect(list).not.toBeNull();
      const successCard = list?.querySelector(
        '[data-sonner-toast][data-type="success"]',
      );
      expect(successCard).not.toBeNull();
    });
  });

  it("Cordon opens L1 ConfirmDialog before executing", async () => {
    const executeAction = vi.fn().mockResolvedValue({ ok: true });
    (window as unknown as { navis: unknown }).navis = {
      k8s: { executeAction },
    };
    useK8sStore.setState({
      capabilitiesByCluster: {
        "cls-1": {
          clusterId: "cls-1",
          apiResources: [],
          crds: [],
          allowedActions: {},
          rulesReviewSkipped: true,
          discoveredAt: "2026-12-15T00:00:00Z",
        },
      },
    });

    render(
      <ResourceActionMenu clusterId="cls-1" item={NODE_ITEM} variant="toolbar" />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cordon" }));
    expect(executeAction).not.toHaveBeenCalled();
    expect(screen.getByText("确认停止调度 (Cordon)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确认停止调度" }));
    await waitFor(() => {
      expect(executeAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "cordon",
          name: "worker-01",
        }),
      );
    });
  });

  it("Delete on StatefulSet or prod cluster requires typed confirmPhrase", async () => {
    const executeAction = vi.fn().mockResolvedValue({ ok: true });
    (window as unknown as { navis: unknown }).navis = {
      k8s: { executeAction },
    };
    useK8sStore.setState({
      clusters: [{ ...BASE_CLUSTER, name: "prod-us-east" }],
      capabilitiesByCluster: {
        "cls-1": {
          clusterId: "cls-1",
          apiResources: [],
          crds: [],
          allowedActions: {},
          rulesReviewSkipped: true,
          discoveredAt: "2026-12-15T00:00:00Z",
        },
      },
    });

    const onDeleted = vi.fn();
    render(
      <ResourceActionMenu
        clusterId="cls-1"
        item={STS_ITEM}
        variant="toolbar"
        onDeleted={onDeleted}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const confirmBtn = screen.getByRole("button", { name: "确认删除" });
    expect(confirmBtn).toBeDisabled();

    const phraseInput = screen.getByPlaceholderText("pg-primary");
    fireEvent.change(phraseInput, { target: { value: "pg-primary" } });
    expect(confirmBtn).not.toBeDisabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(executeAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "delete",
          name: "pg-primary",
        }),
      );
    });
    await waitFor(() => {
      expect(onDeleted).toHaveBeenCalledTimes(1);
    });
  });

  it("Pod Evict opens ConfirmDialog and calls executeResourceAction with evict only upon confirmation", async () => {
    const executeAction = vi
      .fn()
      .mockResolvedValue({ ok: true, message: "Evicted pod default/web-0" });
    (window as unknown as { navis: unknown }).navis = {
      k8s: { executeAction },
    };
    useK8sStore.setState({
      capabilitiesByCluster: {
        "cls-1": {
          clusterId: "cls-1",
          apiResources: [],
          crds: [],
          allowedActions: {},
          rulesReviewSkipped: true,
          discoveredAt: "2026-12-15T00:00:00Z",
        },
      },
    });

    render(
      <ResourceActionMenu clusterId="cls-1" item={POD_ITEM} variant="toolbar" />,
    );

    fireEvent.click(screen.getByRole("button", { name: "驱逐 (Evict)" }));
    expect(executeAction).not.toHaveBeenCalled();
    expect(screen.getByText("确认驱逐 Pod (Evict)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确认驱逐" }));
    await waitFor(() => {
      expect(executeAction).toHaveBeenCalledWith(
        expect.objectContaining({
          clusterId: "cls-1",
          action: "evict",
          gvr: "v1/pods",
          name: "web-0",
          namespace: "default",
        }),
      );
    });
  });

  it("CronJob 立即触发 opens ConfirmDialog and calls executeResourceAction with cronjob_trigger only upon confirmation", async () => {
    const executeAction = vi
      .fn()
      .mockResolvedValue({ ok: true, message: "Triggered Job" });
    (window as unknown as { navis: unknown }).navis = {
      k8s: { executeAction },
    };
    useK8sStore.setState({
      capabilitiesByCluster: {
        "cls-1": {
          clusterId: "cls-1",
          apiResources: [],
          crds: [],
          allowedActions: {},
          rulesReviewSkipped: true,
          discoveredAt: "2026-12-15T00:00:00Z",
        },
      },
    });

    render(
      <ResourceActionMenu
        clusterId="cls-1"
        item={CRONJOB_ITEM}
        variant="toolbar"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "立即触发" }));
    expect(executeAction).not.toHaveBeenCalled();
    expect(screen.getByText("确认手动触发 CronJob")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确认触发" }));
    await waitFor(() => {
      expect(executeAction).toHaveBeenCalledWith(
        expect.objectContaining({
          clusterId: "cls-1",
          action: "cronjob_trigger",
          gvr: "batch/v1/cronjobs",
          name: "nightly-backup",
          namespace: "ops",
        }),
      );
    });
  });
});

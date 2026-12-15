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
import { getDetailCacheKey, useK8sStore } from "../../../store/useK8sStore";
import { useToastStore } from "../../../store/useToastStore";
import { ResourceDetailDrawer } from "../ResourceDetailDrawer";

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

const STATEFULSET_ITEM: K8sCompactItem = {
  uid: "sts-uid-1",
  gvr: "apps/v1/statefulsets",
  apiVersion: "apps/v1",
  kind: "StatefulSet",
  name: "pg-cluster",
  namespace: "data",
  creationTimestamp: "2026-12-15T00:00:00Z",
  labels: { app: "postgres" },
  annotations: {},
  status: "Ready",
  warnings: [],
  summary: { ready: "3/3", replicas: 3 },
  raw: {
    apiVersion: "apps/v1",
    kind: "StatefulSet",
    metadata: {
      name: "pg-cluster",
      namespace: "data",
      uid: "sts-uid-1",
    },
    spec: {
      replicas: 3,
      serviceName: "pg-headless",
      podManagementPolicy: "OrderedReady",
      updateStrategy: {
        type: "RollingUpdate",
        rollingUpdate: { partition: 1 },
      },
      selector: {
        matchLabels: { app: "postgres" },
      },
      template: {
        spec: {
          containers: [
            {
              name: "postgres",
              image: "postgres:16-alpine",
              imagePullPolicy: "IfNotPresent",
              ports: [{ name: "pg", containerPort: 5432, protocol: "TCP" }],
              resources: {
                requests: { cpu: "500m", memory: "1Gi" },
                limits: { cpu: "2", memory: "4Gi" },
              },
              env: [
                {
                  name: "POSTGRES_PASSWORD",
                  valueFrom: {
                    secretKeyRef: { name: "pg-auth", key: "password" },
                  },
                },
              ],
            },
          ],
        },
      },
      volumeClaimTemplates: [
        {
          metadata: { name: "pg-data" },
          spec: {
            accessModes: ["ReadWriteOnce"],
            storageClassName: "fast-ssd",
            resources: { requests: { storage: "100Gi" } },
          },
        },
      ],
    },
    status: {
      replicas: 3,
      currentReplicas: 3,
      readyReplicas: 3,
      updatedReplicas: 2,
      availableReplicas: 3,
    },
  },
};

const SECRET_REDACTED_ITEM: K8sCompactItem = {
  uid: "sec-uid-1",
  gvr: "v1/secrets",
  apiVersion: "v1",
  kind: "Secret",
  name: "pg-auth",
  namespace: "data",
  creationTimestamp: "2026-12-15T00:00:00Z",
  labels: {},
  annotations: {},
  status: "Active",
  warnings: [],
  summary: {
    type: "Opaque",
    secretRedacted: true,
    secretDataSizes: { username: 5, password: 12 },
  },
  raw: {
    apiVersion: "v1",
    kind: "Secret",
    type: "Opaque",
    metadata: { name: "pg-auth", namespace: "data", uid: "sec-uid-1" },
    data: {
      username: "<REDACTED>",
      password: "<REDACTED>",
    },
  },
};

const SECRET_REVEALED_ITEM: K8sCompactItem = {
  ...SECRET_REDACTED_ITEM,
  summary: {
    type: "Opaque",
    secretRedacted: false,
    secretDataSizes: { username: 5, password: 12 },
  },
  raw: {
    apiVersion: "v1",
    kind: "Secret",
    type: "Opaque",
    metadata: { name: "pg-auth", namespace: "data", uid: "sec-uid-1" },
    data: {
      username: "YWRtaW4=", // "admin"
      password: "czNjcjN0LXBhc3M=", // "s3cr3t-pass"
    },
  },
};

describe("ResourceDetailDrawer Phase 2 per-Kind views", () => {
  let origNavis: unknown;

  beforeEach(() => {
    origNavis = (window as unknown as { navis?: unknown }).navis;
    useToastStore.getState().clear();
    useK8sStore.setState({
      clusters: [BASE_CLUSTER],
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
      detailDrawersByTab: {},
      detailDrawerOpenByTab: {},
      detailItemsCache: {},
    });
  });

  afterEach(() => {
    cleanup();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    useToastStore.getState().clear();
    vi.restoreAllMocks();
  });

  it("renders StatefulSet Replica summary, UpdateStrategy, Pod Template, VolumeClaimTemplates, and Rollout History with undo ConfirmDialog", async () => {
    const getRolloutHistory = vi.fn().mockResolvedValue({
      revisions: [
        {
          revision: 2,
          createdAt: "2026-12-15T01:00:00Z",
          images: ["postgres:16-alpine"],
          current: true,
          changeCause: "upgrade to 16",
        },
        {
          revision: 1,
          createdAt: "2026-12-14T12:00:00Z",
          images: ["postgres:15-alpine"],
          current: false,
          changeCause: "initial deploy",
        },
      ],
    });
    const executeAction = vi
      .fn()
      .mockResolvedValue({ ok: true, message: "Rolled back to revision 1" });
    const listResources = vi.fn().mockResolvedValue([
      {
        uid: "ev-1",
        gvr: "v1/events",
        apiVersion: "v1",
        kind: "Event",
        name: "pg-warn",
        namespace: "data",
        creationTimestamp: "2026-12-15T01:05:00Z",
        labels: {},
        annotations: {},
        status: "Warning",
        warnings: [],
        summary: {
          involvedKind: "StatefulSet",
          involvedName: "pg-cluster",
          reason: "FailedCreate",
          message: "pvc pending",
        },
      },
    ]);
    const getResource = vi.fn().mockResolvedValue(STATEFULSET_ITEM);

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getRolloutHistory,
        executeAction,
        listResources,
        getResource,
      },
    };

    const ref = {
      clusterId: "cls-1",
      gvr: "apps/v1/statefulsets",
      name: "pg-cluster",
      namespace: "data",
      kind: "StatefulSet",
      uid: "sts-uid-1",
    };

    useK8sStore.setState({
      detailDrawersByTab: { "tab-1": { items: [ref], index: 0 } },
      detailDrawerOpenByTab: { "tab-1": true },
      detailItemsCache: {
        [getDetailCacheKey(ref)]: STATEFULSET_ITEM,
      },
    });

    render(<ResourceDetailDrawer tabId="tab-1" />);

    // 4 section tabs + Warning badge
    expect(screen.getByRole("tab", { name: "概览" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "关联资源" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "YAML" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("events-warning-badge")).toHaveTextContent("1");
    });

    // Replica summary & UpdateStrategy
    expect(screen.getByText("3 / 3 (100%)")).toBeInTheDocument();
    expect(screen.getByText("RollingUpdate")).toBeInTheDocument();
    expect(screen.getByText("partition=1")).toBeInTheDocument();
    expect(screen.getByText("OrderedReady")).toBeInTheDocument();
    expect(screen.getByText("pg-headless")).toBeInTheDocument();

    // Pod Template container & resources
    expect(screen.getByText("postgres")).toBeInTheDocument();
    expect(screen.getAllByText("postgres:16-alpine").length).toBeGreaterThanOrEqual(
      1,
    );
    expect(screen.getByText(/CPU: 500m/)).toBeInTheDocument();
    expect(screen.getByText(/CPU: 2/)).toBeInTheDocument();

    // VolumeClaimTemplates
    expect(screen.getByText("pg-data")).toBeInTheDocument();
    expect(screen.getByText("fast-ssd")).toBeInTheDocument();
    expect(screen.getByText("ReadWriteOnce")).toBeInTheDocument();
    expect(screen.getByText("100Gi")).toBeInTheDocument();

    // Rollout History + undo ConfirmDialog
    await waitFor(() => {
      expect(screen.getByText("Revision #2")).toBeInTheDocument();
      expect(screen.getByText("Revision #1")).toBeInTheDocument();
    });
    expect(getRolloutHistory).toHaveBeenCalledWith({
      clusterId: "cls-1",
      gvr: "apps/v1/statefulsets",
      namespace: "data",
      name: "pg-cluster",
    });

    fireEvent.click(screen.getByRole("button", { name: "回滚到此版本" }));
    expect(executeAction).not.toHaveBeenCalled();
    expect(screen.getByText("确认回滚版本")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确认回滚" }));
    await waitFor(() => {
      expect(executeAction).toHaveBeenCalledWith(
        expect.objectContaining({
          clusterId: "cls-1",
          action: "rollout_undo",
          gvr: "apps/v1/statefulsets",
          namespace: "data",
          name: "pg-cluster",
          revision: 1,
        }),
      );
    });
  });

  it("masks Secret by default with <REDACTED> and calls revealSecretDetail to decode Base64 UTF-8", async () => {
    const getResource = vi.fn().mockResolvedValue(SECRET_REVEALED_ITEM);
    const listResources = vi.fn().mockResolvedValue([]);

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource,
        listResources,
      },
    };

    const ref = {
      clusterId: "cls-1",
      gvr: "v1/secrets",
      name: "pg-auth",
      namespace: "data",
      kind: "Secret",
      uid: "sec-uid-1",
    };

    useK8sStore.setState({
      detailDrawersByTab: { "tab-sec": { items: [ref], index: 0 } },
      detailDrawerOpenByTab: { "tab-sec": true },
      detailItemsCache: {
        [getDetailCacheKey(ref)]: SECRET_REDACTED_ITEM,
      },
    });

    render(<ResourceDetailDrawer tabId="tab-sec" />);

    // Masked by default
    expect(screen.getAllByText("<REDACTED>").length).toBe(2);
    expect(screen.getByText("5 bytes")).toBeInTheDocument();
    expect(screen.getByText("12 bytes")).toBeInTheDocument();
    expect(screen.queryByText("admin")).not.toBeInTheDocument();

    // Click reveal button
    fireEvent.click(screen.getByRole("button", { name: "显示明文" }));

    await waitFor(() => {
      expect(getResource).toHaveBeenCalledWith({
        clusterId: "cls-1",
        gvr: "v1/secrets",
        name: "pg-auth",
        namespace: "data",
        revealSecrets: true,
      });
    });

    // Decoded UTF-8 values appear
    await waitFor(() => {
      expect(screen.getByText("admin")).toBeInTheDocument();
      expect(screen.getByText("s3cr3t-pass")).toBeInTheDocument();
    });

    // Switch to Raw Base64
    fireEvent.click(screen.getByRole("tab", { name: "Raw Base64" }));
    expect(screen.getByText("YWRtaW4=")).toBeInTheDocument();
    expect(screen.getByText("czNjcjN0LXBhc3M=")).toBeInTheDocument();

    // Click 隐藏明文 -> calls redactSecretDetail and purges plaintext from detailItemsCache
    getResource.mockResolvedValueOnce(SECRET_REDACTED_ITEM);
    fireEvent.click(screen.getByRole("button", { name: "隐藏明文" }));

    await waitFor(() => {
      expect(getResource).toHaveBeenCalledWith({
        clusterId: "cls-1",
        gvr: "v1/secrets",
        name: "pg-auth",
        namespace: "data",
        revealSecrets: false,
      });
    });

    await waitFor(() => {
      const cached = useK8sStore.getState().detailItemsCache[getDetailCacheKey(ref)];
      expect(cached?.summary?.secretRedacted).toBe(true);
      expect((cached?.raw as { data?: Record<string, unknown> })?.data?.password).toBe(
        "<REDACTED>",
      );
    });
    expect(screen.queryByText("s3cr3t-pass")).not.toBeInTheDocument();
    expect(screen.queryByText("czNjcjN0LXBhc3M=")).not.toBeInTheDocument();
    expect(screen.getAllByText("<REDACTED>").length).toBe(2);
  });
});

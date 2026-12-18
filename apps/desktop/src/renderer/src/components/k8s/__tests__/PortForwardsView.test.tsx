// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type {
  K8sClusterSummary,
  K8sCompactItem,
  K8sPortForward,
} from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navisToast } from "../../../lib/feedback/toast";
import { useK8sStore } from "../../../store/useK8sStore";
import { PortForwardsView } from "../PortForwardsView";

const CLUSTER: K8sClusterSummary = {
  id: "cls-pf",
  name: "pf-cluster",
  sourcePath: "~/.kube/config",
  sourceType: "default",
  contextName: "pf-ctx",
  serverUrl: "https://pf.example.com:6443",
  status: "access_granted",
  pinned: false,
  keepAlive: false,
  accessibleNamespaces: [],
  customLabels: {},
  skipRulesReview: false,
  insecureSkipVerify: false,
};

const POD_ITEM: K8sCompactItem = {
  uid: "pod-uid-1",
  name: "web-pod-1",
  namespace: "default",
  kind: "Pod",
  apiVersion: "v1",
  gvr: "v1/pods",
  creationTimestamp: "2026-12-15T00:00:00Z",
  labels: {},
  annotations: {},
  status: "Running",
  summary: {},
  warnings: [],
  raw: {
    spec: {
      containers: [
        {
          name: "app",
          ports: [
            { name: "http", containerPort: 8080 },
            { name: "metrics", containerPort: 9090 },
          ],
        },
      ],
    },
  },
};

const SVC_ITEM: K8sCompactItem = {
  uid: "svc-uid-1",
  name: "api-svc",
  namespace: "default",
  kind: "Service",
  apiVersion: "v1",
  gvr: "v1/services",
  creationTimestamp: "2026-12-15T00:00:00Z",
  labels: {},
  annotations: {},
  status: "ClusterIP",
  summary: {},
  warnings: [],
  raw: {
    spec: {
      ports: [
        { name: "https", port: 8443 },
      ],
    },
  },
};

function makeForward(overrides: Partial<K8sPortForward> = {}): K8sPortForward {
  return {
    id: "pf-1",
    clusterId: CLUSTER.id,
    namespace: "default",
    targetType: "pod",
    targetName: "web-pod-1",
    remotePort: 8080,
    localPort: 18080,
    localHost: "127.0.0.1",
    status: "active",
    createdAt: "2026-12-15T10:00:00Z",
    ...overrides,
  };
}

describe("PortForwardsView Phase 3 Smart Picker, Protocol Toggle & Reconnect", () => {
  let origNavis: unknown;
  let origClipboard: Clipboard;

  beforeEach(() => {
    window.localStorage.clear();
    origNavis = (window as unknown as { navis?: unknown }).navis;
    origClipboard = navigator.clipboard;

    useK8sStore.setState({
      clusters: [CLUSTER],
      activeClusterId: CLUSTER.id,
      portForwards: [],
    });
    navisToast.dismiss();
  });

  afterEach(() => {
    navisToast.dismiss();
    cleanup();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: origClipboard,
    });
    vi.restoreAllMocks();
  });

  it("loads live Pod/Service suggestions and auto-fills remotePort from port chips", async () => {
    const listResources = vi.fn(
      async ({ gvr }: { gvr: string }) =>
        gvr === "v1/services" ? [SVC_ITEM] : [POD_ITEM],
    );
    const startPortForward = vi.fn(async () => makeForward());

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listPortForwards: vi.fn(async () => []),
        listResources,
        startPortForward,
        onClusterStateChanged: vi.fn(() => () => undefined),
      },
      window: {
        openPath: vi.fn(async () => undefined),
      },
    };

    render(<PortForwardsView clusterId={CLUSTER.id} namespaces={["default"]} />);

    fireEvent.click(screen.getByRole("button", { name: /新建转发/i }));

    await waitFor(() => {
      expect(listResources).toHaveBeenCalledWith({
        clusterId: CLUSTER.id,
        gvr: "v1/pods",
        namespaces: ["default"],
      });
    });

    // Click Pod suggestion -> fills targetName & first port 8080
    fireEvent.click(screen.getByTestId("pf-target-option-web-pod-1"));
    expect(screen.getByLabelText("目标名称")).toHaveValue("web-pod-1");
    expect(screen.getByLabelText("远端端口")).toHaveValue(8080);

    // Click port chip 9090 -> updates remotePort to 9090
    fireEvent.click(screen.getByTestId("pf-port-chip-9090"));
    expect(screen.getByLabelText("远端端口")).toHaveValue(9090);

    // Switch targetType to service -> fetches v1/services and picks 8443
    const typeSelect = screen.getByDisplayValue("Pod");
    fireEvent.change(typeSelect, { target: { value: "service" } });

    await waitFor(() => {
      expect(listResources).toHaveBeenCalledWith({
        clusterId: CLUSTER.id,
        gvr: "v1/services",
        namespaces: ["default"],
      });
    });

    fireEvent.click(screen.getByTestId("pf-target-option-api-svc"));
    expect(screen.getByLabelText("目标名称")).toHaveValue("api-svc");
    expect(screen.getByLabelText("远端端口")).toHaveValue(8443);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "启动" }));
    });

    expect(startPortForward).toHaveBeenCalledWith({
      clusterId: CLUSTER.id,
      namespace: "default",
      targetType: "service",
      targetName: "api-svc",
      remotePort: 8443,
      localPort: 0,
    });
  });

  it("toggles HTTP/HTTPS protocol per row for both Copy URL and Open in Browser", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const openPath = vi.fn(async () => undefined);

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listPortForwards: vi.fn(async () => [makeForward()]),
        onClusterStateChanged: vi.fn(() => () => undefined),
      },
      window: {
        openPath,
      },
    };

    render(<PortForwardsView clusterId={CLUSTER.id} />);

    await waitFor(() => {
      expect(screen.getByText("web-pod-1")).toBeInTheDocument();
    });

    // Default protocol is http
    await act(async () => {
      fireEvent.click(screen.getByLabelText("复制地址 web-pod-1"));
    });
    expect(writeText).toHaveBeenLastCalledWith("http://127.0.0.1:18080");

    // Toggle to https
    fireEvent.click(screen.getByTestId("pf-protocol-toggle-pf-1"));
    expect(screen.getByTestId("pf-protocol-toggle-pf-1")).toHaveTextContent(
      "https",
    );

    await act(async () => {
      fireEvent.click(screen.getByLabelText("复制地址 web-pod-1"));
    });
    expect(writeText).toHaveBeenLastCalledWith("https://127.0.0.1:18080");

    fireEvent.click(screen.getByRole("button", { name: /打开/i }));
    expect(openPath).toHaveBeenCalledWith({ path: "https://127.0.0.1:18080" });
  });

  it("renders 重连 on stopped/error forwards and calls startPortForward", async () => {
    const stoppedPf = makeForward({
      id: "pf-stopped",
      status: "stopped",
      localPort: 19090,
      remotePort: 9090,
    });
    const errorPf = makeForward({
      id: "pf-error",
      targetName: "api-svc",
      targetType: "service",
      status: "error",
      error: "connection refused",
      localPort: 18443,
      remotePort: 8443,
    });

    const startPortForward = vi.fn(async () =>
      makeForward({
        id: "pf-restarted",
        status: "active",
        localPort: 19090,
        remotePort: 9090,
      }),
    );

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listPortForwards: vi.fn(async () => [stoppedPf, errorPf]),
        startPortForward,
        onClusterStateChanged: vi.fn(() => () => undefined),
      },
      window: {
        openPath: vi.fn(async () => undefined),
      },
    };

    render(<PortForwardsView clusterId={CLUSTER.id} />);

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: "重连" })).toHaveLength(2);
    });

    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "重连" })[0]);
    });

    expect(startPortForward).toHaveBeenCalledWith({
      clusterId: CLUSTER.id,
      namespace: "default",
      targetType: "pod",
      targetName: "web-pod-1",
      remotePort: 9090,
      localPort: 19090,
    });
  });

  it("extracts Pod and Service port chips primarily from summary.ports without .raw", async () => {
    const summaryPod: K8sCompactItem = {
      uid: "pod-summary-1",
      name: "summary-pod",
      namespace: "default",
      kind: "Pod",
      apiVersion: "v1",
      gvr: "v1/pods",
      creationTimestamp: "2026-12-15T00:00:00Z",
      labels: {},
      annotations: {},
      status: "Running",
      summary: {
        ports: [
          { name: "web", containerPort: 3000, protocol: "TCP" },
          { name: "admin", containerPort: 9000, protocol: "TCP" },
        ],
      },
      warnings: [],
    };
    const summarySvc: K8sCompactItem = {
      uid: "svc-summary-1",
      name: "summary-svc",
      namespace: "default",
      kind: "Service",
      apiVersion: "v1",
      gvr: "v1/services",
      creationTimestamp: "2026-12-15T00:00:00Z",
      labels: {},
      annotations: {},
      status: "ClusterIP",
      summary: {
        ports: [{ name: "grpc", port: 50051, protocol: "TCP" }],
      },
      warnings: [],
    };

    const listResources = vi.fn(async ({ gvr }: { gvr: string }) =>
      gvr === "v1/services" ? [summarySvc] : [summaryPod],
    );

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        listPortForwards: vi.fn(async () => []),
        listResources,
        onClusterStateChanged: vi.fn(() => () => undefined),
      },
    };

    render(<PortForwardsView clusterId={CLUSTER.id} namespaces={["default"]} />);
    fireEvent.click(screen.getByRole("button", { name: /新建转发/i }));

    await waitFor(() => {
      expect(screen.getByTestId("pf-target-option-summary-pod")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("pf-target-option-summary-pod"));
    expect(screen.getByTestId("pf-port-chip-3000")).toBeInTheDocument();
    expect(screen.getByTestId("pf-port-chip-9000")).toBeInTheDocument();
    expect(screen.getByLabelText("远端端口")).toHaveValue(3000);

    fireEvent.change(screen.getByDisplayValue("Pod"), {
      target: { value: "service" },
    });

    await waitFor(() => {
      expect(screen.getByTestId("pf-target-option-summary-svc")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("pf-target-option-summary-svc"));
    expect(screen.getByTestId("pf-port-chip-50051")).toBeInTheDocument();
    expect(screen.getByLabelText("远端端口")).toHaveValue(50051);
  });
});

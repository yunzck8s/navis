// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { K8sClusterSummary, K8sCompactItem } from "@navis/ipc-contract";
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
import { useAppStore } from "../../../store/useAppStore";
import { useK8sStore } from "../../../store/useK8sStore";
import { NavisToaster } from "../../ui/NavisToaster";
import {
  parseFractionRatio,
  parseK8sQuantity,
  ResourceTable,
} from "../ResourceTable";

function makePods(count: number): K8sCompactItem[] {
  return Array.from({ length: count }, (_, i) => ({
    uid: `pod-uid-${i}`,
    clusterId: "cls-1",
    gvr: "v1/pods",
    apiVersion: "v1",
    kind: "Pod",
    name: `web-api-pod-${String(i).padStart(4, "0")}`,
    namespace: i % 2 === 0 ? "default" : "production",
    creationTimestamp: "2026-12-15T00:00:00Z",
    labels: i === 1234 ? { app: "billing-special" } : { app: "web" },
    annotations: {},
    status: i % 50 === 0 ? "CrashLoopBackOff" : "Running",
    warnings: i % 50 === 0 ? ["Back-off restarting failed container"] : [],
    summary: {
      ready: "1/1",
      restarts: i % 50 === 0 ? "4" : "0",
      controlledBy: "ReplicaSet/web-api",
      nodeName: `node-${(i % 5) + 1}`,
      qosClass: "Burstable",
    },
  }));
}

let origGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect;
let origResizeObserver: typeof globalThis.ResizeObserver;

beforeEach(() => {
  origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
  origResizeObserver = globalThis.ResizeObserver;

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
            },
          } as ResizeObserverEntry,
        ],
        this,
      );
    }
    unobserve() {}
    disconnect() {}
  };

  act(() => {
    navisToast.dismiss();
  });
  useK8sStore.setState({
    clusters: [
      {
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
        skipRulesReview: false,
        insecureSkipVerify: false,
      } satisfies K8sClusterSummary,
    ],
    lastMutatedResource: null,
    capabilitiesByCluster: {
      "cls-1": {
        clusterId: "cls-1",
        apiResources: [],
        crds: [],
        allowedActions: {
          "v1/pods": ["get", "list", "watch", "delete"],
        },
        rulesReviewSkipped: false,
        discoveredAt: "2026-12-15T00:00:00Z",
      },
    },
  });
});

afterEach(() => {
  act(() => {
    navisToast.dismiss();
  });
  cleanup();
  HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect;
  globalThis.ResizeObserver = origResizeObserver;
  vi.restoreAllMocks();
});

describe("ResourceTable", () => {
  it.each(["before", "after", "scroll-end", "manual"])("keeps the Secrets viewport in sync across activation (%s)", (timing) => {
    vi.useFakeTimers();
    const previousView = useAppStore.getState().activeView;
    const secrets = makePods(66).map((pod, i) => ({
      ...pod,
      uid: `secret-${i}`,
      name: `secret-${i}`,
      kind: "Secret",
      gvr: "v1/secrets",
      summary: { type: "Opaque", secretRedacted: true },
    }));
    const openDetail = vi.fn();
    useAppStore.setState({ activeView: "k8s" });
    try {
      const { container } = render(
        <ResourceTable
          clusterId="cls-1"
          gvr="v1/secrets"
          tabId="tab-secrets"
          title="Secrets"
          items={secrets}
          onRowClick={openDetail}
        />,
      );
      const viewport = container.querySelector<HTMLDivElement>(".overflow-auto")!;
      Object.defineProperty(viewport, "scrollHeight", { value: 2013 });
      viewport.scrollTop = 810;
      fireEvent.scroll(viewport);
      fireEvent.click(screen.getByText("secret-40"));
      expect(openDetail).toHaveBeenCalledWith(secrets[40]);
      expect(screen.queryByText("secret-0")).not.toBeInTheDocument();

      act(() => useAppStore.getState().setActiveView("ssh"));
      // Put TanStack's 150 ms scroll-end read between reactivation and paint.
      if (timing === "scroll-end") act(() => { vi.advanceTimersByTime(146); });
      // Chromium can reset the scroll position when Dockview moves the panel.
      if (timing === "before") viewport.scrollTop = 0;
      act(() => useAppStore.getState().setActiveView("k8s"));
      if (timing !== "before") viewport.scrollTop = 0;
      if (timing === "manual") fireEvent.scroll(viewport);
      expect(screen.getByText("66")).toBeInTheDocument();
      act(() => { vi.advanceTimersToNextFrame(); });
      if (timing === "manual") {
        expect(viewport.scrollTop).toBe(0);
      } else {
        expect(viewport.scrollTop).toBe(810);
        expect(screen.getByText("secret-40").closest("[data-row-uid]"))
          .toHaveAttribute("data-active-row", "true");
      }

      viewport.scrollTop = 0;
      fireEvent.scroll(viewport);
      expect(screen.getByText("secret-0")).toBeInTheDocument();
    } finally {
      cleanup();
      vi.useRealTimers();
      useAppStore.setState({ activeView: previousView });
    }
  });

  it("selects the entire filtered result, including virtualized Pods, from an independent header checkbox", () => {
    render(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/pods"
        tabId="tab-pods"
        title="Pods"
        items={makePods(2500)}
      />,
    );

    const all = screen.getByRole("checkbox", { name: "全选" });
    // Chromium suppresses delegated click events inside disabled sort buttons.
    expect(all.closest("button")).toBeNull();
    const filter = screen.getByPlaceholderText("过滤名称 / 标签 (Ctrl+F)");
    fireEvent.change(filter, { target: { value: "production" } });
    fireEvent.click(all);
    expect(screen.getByText("已选 1250 项")).toBeInTheDocument();
    expect(all).toBeChecked();
    expect(all).not.toBePartiallyChecked();
    fireEvent.change(filter, { target: { value: "" } });
    expect(all).toBePartiallyChecked();
    fireEvent.click(all);
    expect(screen.getByText("已选 2500 项")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "选择 web-api-pod-0000" }),
    ).toBeChecked();
    fireEvent.click(all);
    expect(all).not.toBeChecked();
    expect(all).not.toBePartiallyChecked();
    expect(screen.queryByText("批量删除")).not.toBeInTheDocument();
  });

  it("virtualizes 2,500 Pods, supports live filtering, and supports bulk selection", () => {
    const pods = makePods(2500);
    const onRowClick = vi.fn();

    render(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/pods"
        tabId="tab-pods"
        title="Pods"
        items={pods}
        onRowClick={onRowClick}
      />,
    );

    // Total count badge reflects all 2,500 items
    expect(screen.getByText("2500")).toBeInTheDocument();

    // Virtualization mounts only the visible viewport + overscan rows (<< 2500)
    const renderedPodLabels = screen.queryAllByText(/^web-api-pod-\d{4}$/);
    expect(renderedPodLabels.length).toBeGreaterThan(0);
    expect(renderedPodLabels.length).toBeLessThan(80);

    // Select first two rendered rows via row checkboxes
    const checkboxes = screen.getAllByRole("checkbox");
    // checkboxes[0] is header "select all", checkboxes[1] and [2] are first two rows
    expect(checkboxes.length).toBeGreaterThan(2);
    fireEvent.click(checkboxes[1]);
    fireEvent.click(checkboxes[2]);

    expect(screen.getByText("已选 2 项")).toBeInTheDocument();
    expect(screen.getByText("批量删除")).toBeInTheDocument();

    // Live filter by label / name narrows to 1 item
    const searchInput = screen.getByPlaceholderText("过滤名称 / 标签 (Ctrl+F)");
    fireEvent.change(searchInput, { target: { value: "billing-special" } });

    expect(screen.getByText("1 / 2500")).toBeInTheDocument();
    expect(screen.getByText("web-api-pod-1234")).toBeInTheDocument();

    // Clicking row triggers onRowClick
    fireEvent.click(screen.getByText("web-api-pod-1234"));
    expect(onRowClick).toHaveBeenCalledWith(
      expect.objectContaining({ name: "web-api-pod-1234" }),
    );
  });

  it("renders CRD summary.columns and built-in Node, Event, Service, and Ingress summary keys without falling back to '—'", () => {
    const crdItems: K8sCompactItem[] = [
      {
        uid: "crd-1",
        gvr: "cert-manager.io/v1/certificates",
        apiVersion: "cert-manager.io/v1",
        kind: "Certificate",
        name: "tls-prod",
        namespace: "default",
        creationTimestamp: "2026-12-15T00:00:00Z",
        labels: {},
        annotations: {},
        status: "Ready",
        warnings: [],
        summary: {
          columns: {
            Ready: "True",
            Secret: "tls-prod-secret",
          },
        },
      },
    ];

    const { unmount } = render(
      <ResourceTable
        clusterId="cls-1"
        gvr="cert-manager.io/v1/certificates"
        tabId="tab-crd"
        title="Certificates"
        printerColumns={[
          { name: "Ready", type: "string", jsonPath: ".status.conditions[0].status", priority: 0 },
          { name: "Secret", type: "string", jsonPath: ".spec.secretName", priority: 0 },
        ]}
        items={crdItems}
      />,
    );
    expect(screen.getByText("True")).toBeInTheDocument();
    expect(screen.getByText("tls-prod-secret")).toBeInTheDocument();
    unmount();

    // Node built-in keys: roles, version, internalIp, cpu, memory
    const nodeRender = render(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/nodes"
        tabId="tab-nodes"
        title="Nodes"
        items={[
          {
            uid: "node-1",
            gvr: "v1/nodes",
            apiVersion: "v1",
            kind: "Node",
            name: "worker-1",
            creationTimestamp: "2026-12-15T00:00:00Z",
            labels: {},
            annotations: {},
            status: "Ready",
            warnings: [],
            summary: {
              roles: "worker",
              version: "v1.30.2",
              internalIp: "10.0.1.15",
              cpu: "8",
              memory: "32Gi",
            },
          },
        ]}
      />,
    );
    expect(screen.getByText("worker")).toBeInTheDocument();
    expect(screen.getByText("v1.30.2")).toBeInTheDocument();
    expect(screen.getByText("10.0.1.15")).toBeInTheDocument();
    expect(screen.getByText("8")).toBeInTheDocument();
    expect(screen.getByText("32Gi")).toBeInTheDocument();
    nodeRender.unmount();

    // Event built-in keys: type, reason, message, count, involvedObject, source, lastTimestamp
    const eventRender = render(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/events"
        tabId="tab-events"
        title="Events"
        items={[
          {
            uid: "ev-1",
            gvr: "v1/events",
            apiVersion: "v1",
            kind: "Event",
            name: "ev-oom",
            namespace: "default",
            creationTimestamp: "2026-12-15T00:00:00Z",
            labels: {},
            annotations: {},
            status: "Warning",
            warnings: ["OOMKilling"],
            summary: {
              type: "Warning",
              reason: "OOMKilling",
              message: "Memory cgroup out of memory",
              count: 3,
              involvedObject: "Pod/api-0",
              source: "kubelet",
              lastTimestamp: "2026-12-15T01:02:03Z",
            },
          },
        ]}
      />,
    );
    expect(screen.getByText("OOMKilling")).toBeInTheDocument();
    expect(screen.getByText("Memory cgroup out of memory")).toBeInTheDocument();
    expect(screen.getByText("Pod/api-0")).toBeInTheDocument();
    expect(screen.getByText("kubelet")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    eventRender.unmount();

    // Service built-in keys: type, clusterIp, externalIps, ports
    const svcRender = render(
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
            name: "api-svc",
            namespace: "default",
            creationTimestamp: "2026-12-15T00:00:00Z",
            labels: {},
            annotations: {},
            status: "Active",
            warnings: [],
            summary: {
              type: "LoadBalancer",
              clusterIp: "10.96.0.10",
              externalIps: "203.0.113.5",
              ports: "443:30443/TCP",
            },
          },
        ]}
      />,
    );
    expect(screen.getByText("LoadBalancer")).toBeInTheDocument();
    expect(screen.getByText("10.96.0.10")).toBeInTheDocument();
    expect(screen.getByText("203.0.113.5")).toBeInTheDocument();
    expect(screen.getByText("443:30443/TCP")).toBeInTheDocument();
    svcRender.unmount();

    // Ingress built-in keys: className, hosts, addresses, rulesCount
    const ingRender = render(
      <ResourceTable
        clusterId="cls-1"
        gvr="networking.k8s.io/v1/ingresses"
        tabId="tab-ing"
        title="Ingresses"
        items={[
          {
            uid: "ing-1",
            gvr: "networking.k8s.io/v1/ingresses",
            apiVersion: "networking.k8s.io/v1",
            kind: "Ingress",
            name: "web-ing",
            namespace: "default",
            creationTimestamp: "2026-12-15T00:00:00Z",
            labels: {},
            annotations: {},
            status: "Active",
            warnings: [],
            summary: {
              className: "nginx",
              hosts: "app.example.com",
              addresses: "198.51.100.2",
              rulesCount: 2,
            },
          },
        ]}
      />,
    );
    expect(screen.getByText("nginx")).toBeInTheDocument();
    expect(screen.getByText("app.example.com")).toBeInTheDocument();
    expect(screen.getByText("198.51.100.2")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    ingRender.unmount();
  });

  it("uses single-row non-wrapping toolbar with merged Export dropdown and highlights mutated rows", async () => {
    const pods = makePods(4);
    render(
      <>
        <NavisToaster />
        <ResourceTable
          clusterId="cls-1"
          gvr="v1/pods"
          tabId="tab-pods"
          title="Pods"
          items={pods}
        />
      </>,
    );

    const toolbar = screen.getByTestId("k8s-table-toolbar");
    expect(toolbar.className).toContain("flex-nowrap");
    expect(toolbar.className).toContain("h-10");

    // Merged Export dropdown
    const exportTrigger = screen.getByRole("button", { name: /导出/ });
    fireEvent.click(exportTrigger);
    expect(screen.getByText("导出 CSV")).toBeInTheDocument();
    expect(screen.getByText("导出 JSON")).toBeInTheDocument();

    const createObjectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:mock");
    const revokeObjectUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    fireEvent.click(screen.getByText("导出 CSV"));
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1);

    const toastList = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-sonner-toaster]");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(await within(toastList).findByText("已导出 CSV")).toBeInTheDocument();

    // Mutated row highlight
    act(() => {
      useK8sStore
        .getState()
        .markResourceMutated(
          "pod-uid-1",
          "cls-1::v1/pods::production::web-api-pod-0001",
        );
    });
    const rowEl = screen
      .getByText("web-api-pod-0001")
      .closest(".navis-row-hover");
    expect(rowEl).toHaveClass("cds-anchor-washed");
  });

  it("emits ONE aggregated summary Toast on bulk delete and keeps failed UIDs selected", async () => {
    const origNavis = (window as unknown as { navis?: unknown }).navis;
    const executeAction = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, message: "forbidden" });
    (window as unknown as { navis: unknown }).navis = {
      k8s: { executeAction },
    };

    try {
      const pods = makePods(3);
      render(
        <>
          <NavisToaster />
          <ResourceTable
            clusterId="cls-1"
            gvr="v1/pods"
            tabId="tab-pods"
            title="Pods"
            items={pods}
          />
        </>,
      );

      const checkboxes = screen.getAllByRole("checkbox");
      fireEvent.click(checkboxes[1]);
      fireEvent.click(checkboxes[2]);

      fireEvent.click(screen.getByRole("button", { name: "批量删除" }));
      expect(screen.getByText("批量删除确认 (2 项)")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "确认删除 (2)" }));

      await waitFor(() => {
        expect(screen.getByTestId("confirm-dialog-error")).toBeInTheDocument();
      });

      // Exactly ONE aggregated summary toast (in-place update via semantic dedup ID)
      const toastList = await waitFor(() => {
        const el = document.querySelector<HTMLElement>("[data-sonner-toaster]");
        expect(el).not.toBeNull();
        return el as HTMLElement;
      });
      expect(
        await within(toastList).findByText(/部分删除失败/),
      ).toBeInTheDocument();
      expect(
        toastList.querySelectorAll("[data-sonner-toast]"),
      ).toHaveLength(1);

      // Succeeded row deselected, failed row stays selected
      expect(screen.getByText("已选 1 项")).toBeInTheDocument();
    } finally {
      (window as unknown as { navis?: unknown }).navis = origNavis;
    }
  });

  it("supports typed numeric/fraction/quantity/age sorting and UID-stable active row tracking", () => {
    expect(parseK8sQuantity("250m")).toBeCloseTo(0.25);
    expect(parseK8sQuantity("1")).toBe(1);
    expect(parseK8sQuantity("2Gi")).toBe(2 * 1024 ** 3);
    expect(parseK8sQuantity("10G")).toBe(10 * 1e9);
    const [ratio, den] = parseFractionRatio("1/3");
    expect(ratio).toBeCloseTo(1 / 3);
    expect(den).toBe(3);

    const pods: K8sCompactItem[] = [
      {
        uid: "uid-ten",
        gvr: "v1/pods",
        apiVersion: "v1",
        kind: "Pod",
        name: "pod-ten-restarts",
        namespace: "default",
        creationTimestamp: "2026-12-15T06:00:00Z",
        labels: {},
        annotations: {},
        status: "Running",
        warnings: [],
        summary: { ready: "1/1", restarts: "10", nodeName: "node-1" },
      },
      {
        uid: "uid-two",
        gvr: "v1/pods",
        apiVersion: "v1",
        kind: "Pod",
        name: "pod-two-restarts",
        namespace: "default",
        creationTimestamp: "2026-12-15T01:00:00Z",
        labels: {},
        annotations: {},
        status: "Running",
        warnings: [],
        summary: { ready: "1/1", restarts: "2", nodeName: "node-1" },
      },
    ];

    const { rerender } = render(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/pods"
        tabId="tab-pods"
        title="Pods"
        items={pods}
      />,
    );

    // Click pod-two-restarts to mark it active by UID
    fireEvent.click(screen.getByText("pod-two-restarts"));
    expect(
      screen.getByText("pod-two-restarts").closest("[data-row-uid]"),
    ).toHaveAttribute("data-active-row", "true");

    // Sort by Restarts ascending -> 2 must appear before 10 (numeric, not string "10" < "2")
    fireEvent.click(screen.getByRole("button", { name: /^Restarts$/i }));
    const rowsAfterRestartsSort = Array.from(
      document.querySelectorAll("[data-row-uid]"),
    ).map((el) => el.getAttribute("data-row-uid"));
    expect(rowsAfterRestartsSort).toEqual(["uid-two", "uid-ten"]);

    // Active row remains glued to uid-two even after row order changed
    expect(
      document.querySelector('[data-row-uid="uid-two"]'),
    ).toHaveAttribute("data-active-row", "true");

    // Re-order props array (simulate Watch update inserting/moving rows) -> active UID still stays on uid-two
    rerender(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/pods"
        tabId="tab-pods"
        title="Pods"
        items={[pods[1], pods[0]]}
      />,
    );
    expect(
      document.querySelector('[data-row-uid="uid-two"]'),
    ).toHaveAttribute("data-active-row", "true");

    // Sort by Age -> older (01:00Z) before newer (06:00Z) on asc, reversed on desc
    fireEvent.click(screen.getByRole("button", { name: /^Age$/i }));
    const rowsAgeAsc = Array.from(
      document.querySelectorAll("[data-row-uid]"),
    ).map((el) => el.getAttribute("data-row-uid"));
    expect(rowsAgeAsc).toEqual(["uid-two", "uid-ten"]);

    fireEvent.click(screen.getByRole("button", { name: /^Age$/i }));
    const rowsAgeDesc = Array.from(
      document.querySelectorAll("[data-row-uid]"),
    ).map((el) => el.getAttribute("data-row-uid"));
    expect(rowsAgeDesc).toEqual(["uid-ten", "uid-two"]);
  });

  it("opens Portal right-click context menu on row contextmenu and supports batch restart with aggregated Toast", async () => {
    const origNavis = (window as unknown as { navis?: unknown }).navis;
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
          allowedActions: {
            "apps/v1/deployments": ["get", "list", "watch", "patch", "update", "delete"],
            "apps/v1/deployments/scale": ["patch", "update"],
          },
          rulesReviewSkipped: false,
          discoveredAt: "2026-12-15T00:00:00Z",
        },
      },
    });

    try {
      const deployments: K8sCompactItem[] = [
        {
          uid: "dep-1",
          gvr: "apps/v1/deployments",
          apiVersion: "apps/v1",
          kind: "Deployment",
          name: "api-gateway",
          namespace: "default",
          creationTimestamp: "2026-12-15T00:00:00Z",
          labels: {},
          annotations: {},
          status: "Ready",
          warnings: [],
          summary: { ready: "2/2", upToDate: 2, available: 2, strategy: "RollingUpdate" },
        },
        {
          uid: "dep-2",
          gvr: "apps/v1/deployments",
          apiVersion: "apps/v1",
          kind: "Deployment",
          name: "worker-svc",
          namespace: "default",
          creationTimestamp: "2026-12-15T00:00:00Z",
          labels: {},
          annotations: {},
          status: "Ready",
          warnings: [],
          summary: { ready: "1/1", upToDate: 1, available: 1, strategy: "RollingUpdate" },
        },
      ];

      render(
        <>
          <NavisToaster />
          <ResourceTable
            clusterId="cls-1"
            gvr="apps/v1/deployments"
            tabId="tab-deps"
            title="Deployments"
            items={deployments}
          />
        </>,
      );

      // Right-click first deployment row -> opens Portal context menu in document.body
      const firstRow = document.querySelector('[data-row-uid="dep-1"]');
      expect(firstRow).not.toBeNull();
      fireEvent.contextMenu(firstRow as Element, { clientX: 160, clientY: 120 });

      const menu = await screen.findByRole("menu");
      expect(document.body.contains(menu)).toBe(true);
      expect(screen.getByRole("menuitem", { name: "查看详情" })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "Scale" })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "Restart" })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "复制 kubectl 命令" })).toBeInTheDocument();

      // Dismiss context menu via Escape
      fireEvent.keyDown(window, { key: "Escape" });

      // Select both deployments and trigger 批量重启
      const checkboxes = screen.getAllByRole("checkbox");
      fireEvent.click(checkboxes[1]);
      fireEvent.click(checkboxes[2]);

      fireEvent.click(screen.getByRole("button", { name: "批量重启" }));
      expect(screen.getByText("批量重启确认 (2 项)")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "确认重启 (2)" }));

      await waitFor(() => {
        expect(executeAction).toHaveBeenCalledTimes(2);
      });

      const toastList = await waitFor(() => {
        const el = document.querySelector<HTMLElement>("[data-sonner-toaster]");
        expect(el).not.toBeNull();
        return el as HTMLElement;
      });
      expect(
        await within(toastList).findByText(/已重启 2 项资源/),
      ).toBeInTheDocument();
      expect(
        toastList.querySelectorAll("[data-sonner-toast]"),
      ).toHaveLength(1);
    } finally {
      (window as unknown as { navis?: unknown }).navis = origNavis;
    }
  });

  it("renders live CPU & Memory values on v1/pods from metricsSnapshotByCluster and sorts numerically via sortByQuantity", () => {
    const pods: K8sCompactItem[] = [
      {
        uid: "uid-alpha",
        gvr: "v1/pods",
        apiVersion: "v1",
        kind: "Pod",
        name: "pod-alpha",
        namespace: "default",
        creationTimestamp: "2026-12-15T00:00:00Z",
        labels: {},
        annotations: {},
        status: "Running",
        warnings: [],
        summary: { ready: "1/1", restarts: "0", nodeName: "node-1" },
      },
      {
        uid: "uid-beta",
        gvr: "v1/pods",
        apiVersion: "v1",
        kind: "Pod",
        name: "pod-beta",
        namespace: "production",
        creationTimestamp: "2026-12-15T00:00:00Z",
        labels: {},
        annotations: {},
        status: "Running",
        warnings: [],
        summary: { ready: "1/1", restarts: "0", nodeName: "node-2" },
      },
      {
        uid: "uid-gamma",
        gvr: "v1/pods",
        apiVersion: "v1",
        kind: "Pod",
        name: "pod-gamma",
        namespace: "default",
        creationTimestamp: "2026-12-15T00:00:00Z",
        labels: {},
        annotations: {},
        status: "Running",
        warnings: [],
        summary: { ready: "1/1", restarts: "0", nodeName: "node-3" },
      },
    ];

    useK8sStore.setState({
      metricsSnapshotByCluster: {
        "cls-1": {
          pods: {
            source: "metrics-server",
            sampledAt: "2026-12-15T00:00:00Z",
            items: {
              "default/pod-alpha": {
                cpuCores: 0.25,
                memoryBytes: 512 * 1024 ** 2,
                tsMs: 1700000000000,
              },
              "production/pod-beta": {
                cpuCores: 1.25,
                memoryBytes: 256 * 1024 ** 2,
                tsMs: 1700000000000,
              },
              "default/pod-gamma": {
                cpuCores: 0.08,
                memoryBytes: 1.4 * 1024 ** 3,
                tsMs: 1700000000000,
              },
            },
          },
        },
      },
    });

    render(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/pods"
        tabId="tab-pods"
        title="Pods"
        items={pods}
      />,
    );

    expect(screen.getByText("250m")).toBeInTheDocument();
    expect(screen.getByText("1.25")).toBeInTheDocument();
    expect(screen.getByText("80m")).toBeInTheDocument();
    expect(screen.getByText("512Mi")).toBeInTheDocument();
    expect(screen.getByText("256Mi")).toBeInTheDocument();
    expect(screen.getByText("1.4Gi")).toBeInTheDocument();

    // Sort by CPU ascending: 80m < 250m < 1.25 (numeric, not string "1.25" < "250m" < "80m")
    fireEvent.click(screen.getByRole("button", { name: /^CPU$/i }));
    const rowsByCpuAsc = Array.from(
      document.querySelectorAll("[data-row-uid]"),
    ).map((el) => el.getAttribute("data-row-uid"));
    expect(rowsByCpuAsc).toEqual(["uid-gamma", "uid-alpha", "uid-beta"]);

    // Sort by Memory ascending: 256Mi < 512Mi < 1.4Gi (numeric, not string "1.4Gi" < "256Mi")
    fireEvent.click(screen.getByRole("button", { name: /^Memory$/i }));
    const rowsByMemAsc = Array.from(
      document.querySelectorAll("[data-row-uid]"),
    ).map((el) => el.getAttribute("data-row-uid"));
    expect(rowsByMemAsc).toEqual(["uid-beta", "uid-alpha", "uid-gamma"]);
  });

  it("requires confirmPhrase on right-click Delete for StatefulSet and prod clusters", async () => {
    const origNavis = (window as unknown as { navis?: unknown }).navis;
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
          allowedActions: {
            "apps/v1/statefulsets": ["get", "list", "watch", "delete"],
          },
          rulesReviewSkipped: false,
          discoveredAt: "2026-12-15T00:00:00Z",
        },
      },
    });

    try {
      const stsItem: K8sCompactItem = {
        uid: "sts-1",
        gvr: "apps/v1/statefulsets",
        apiVersion: "apps/v1",
        kind: "StatefulSet",
        name: "pg-cluster",
        namespace: "data",
        creationTimestamp: "2026-12-15T00:00:00Z",
        labels: {},
        annotations: {},
        status: "Ready",
        warnings: [],
        summary: { ready: "3/3", current: 3, serviceName: "pg-headless" },
      };

      render(
        <ResourceTable
          clusterId="cls-1"
          gvr="apps/v1/statefulsets"
          tabId="tab-sts"
          title="StatefulSets"
          items={[stsItem]}
        />,
      );

      const row = document.querySelector('[data-row-uid="sts-1"]');
      expect(row).not.toBeNull();
      fireEvent.contextMenu(row as Element, { clientX: 120, clientY: 140 });

      fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));

      expect(screen.getByText("确认删除资源")).toBeInTheDocument();
      const phraseInput = screen.getByPlaceholderText("pg-cluster");
      const confirmBtn = screen.getByRole("button", { name: "确认删除" });
      expect(confirmBtn).toBeDisabled();

      fireEvent.change(phraseInput, { target: { value: "pg-cluster" } });
      expect(confirmBtn).toBeEnabled();
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(executeAction).toHaveBeenCalledWith(
          expect.objectContaining({
            clusterId: "cls-1",
            action: "delete",
            gvr: "apps/v1/statefulsets",
            name: "pg-cluster",
            namespace: "data",
          }),
        );
      });
    } finally {
      (window as unknown as { navis?: unknown }).navis = origNavis;
    }
  });

  it("preserves user columnSizing on name without flex redistribution overwriting it", () => {
    window.localStorage.setItem(
      "navis.k8s.tablePrefs.v1/namespaces",
      JSON.stringify({ sizing: { name: 260 } }),
    );

    try {
      const namespaces: K8sCompactItem[] = [
        {
          uid: "ns-1",
          gvr: "v1/namespaces",
          apiVersion: "v1",
          kind: "Namespace",
          name: "default",
          creationTimestamp: "2026-12-15T00:00:00Z",
          labels: { env: "dev" },
          annotations: {},
          status: "Active",
          warnings: [],
          summary: {},
        },
      ];

      render(
        <ResourceTable
          clusterId="cls-1"
          gvr="v1/namespaces"
          tabId="tab-ns"
          title="Namespaces"
          items={namespaces}
        />,
      );

      const nameHeaderCell = screen
        .getByRole("button", { name: /^Name$/i })
        .closest("[draggable]");
      expect(nameHeaderCell).not.toBeNull();
      expect((nameHeaderCell as HTMLElement).style.width).toBe("260px");
    } finally {
      window.localStorage.clear();
    }
  });

  it("renders Watch status pill reflecting wsConnectionState and backpressure", () => {
    const pods = makePods(1);
    act(() => {
      useK8sStore.setState({ wsConnectionState: "connected" });
    });

    render(
      <ResourceTable
        clusterId="cls-1"
        gvr="v1/pods"
        tabId="tab-watch"
        title="Pods"
        items={pods}
      />,
    );

    const badge = screen.getByTestId("k8s-table-watch-badge");
    expect(badge).toHaveTextContent("Live");
    expect(badge).toHaveAttribute("data-ws-state", "connected");

    act(() => {
      useK8sStore.setState({ wsConnectionState: "reconnecting" });
    });
    expect(screen.getByTestId("k8s-table-watch-badge")).toHaveTextContent("重连中");

    act(() => {
      useK8sStore.setState({ wsConnectionState: "disconnected" });
    });
    expect(screen.getByTestId("k8s-table-watch-badge")).toHaveTextContent("离线");
  });
});

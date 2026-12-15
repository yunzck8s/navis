// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { K8sAuditEntry, PendingApproval } from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../../store/useAppStore";
import { useK8sStore } from "../../../store/useK8sStore";
import { CoworkWorkspace } from "../../CoworkWorkspace";
import { TitleBar } from "../../TitleBar";
import { K8sAuditPanel } from "../K8sAuditPanel";

const SAMPLE_AUDIT_LOGS: K8sAuditEntry[] = [
  {
    id: 1,
    actor: "ui",
    clusterId: "cls-prod",
    toolName: "k8s.scale_workload",
    riskTier: "medium",
    decision: "allowed",
    argsSummary: "apps/v1/deployments payments/checkout replicas=3",
    resultSummary: "Scaled checkout to 3 replicas",
    durationMs: 42,
    createdAt: "2026-12-15T07:45:00.000Z",
  },
  {
    id: 2,
    actor: "mcp",
    clusterId: "cls-prod",
    toolName: "k8s.delete_pod",
    riskTier: "destructive",
    decision: "denied",
    argsSummary: "v1/pods payments/checkout-api-0",
    resultSummary: "",
    errorText: "User denied destructive pod deletion",
    durationMs: 1205,
    createdAt: "2026-12-15T07:48:00.000Z",
  },
];

describe("Phase 3 Cowork-K8s Bridge & Audit Panel", () => {
  let origNavis: unknown;
  let origClipboard: unknown;

  beforeEach(() => {
    origNavis = (window as unknown as { navis?: unknown }).navis;
    origClipboard = navigator.clipboard;

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(async () => undefined),
      },
    });

    (window as unknown as { navis: unknown }).navis = {
      window: {
        minimize: vi.fn(),
        maximize: vi.fn(),
        close: vi.fn(),
      },
      k8s: {
        listAuditLogs: vi.fn(async () => SAMPLE_AUDIT_LOGS),
        getResource: vi.fn(async () => null),
        getCapabilities: vi.fn(async () => null),
        listNamespaces: vi.fn(async () => ["default", "payments"]),
        syncCoworkContext: vi.fn(async () => ({ ok: true })),
      },
    };

    useAppStore.setState({
      activeView: "cowork",
      activeSessionId: null,
      activeSession: null,
      pendingApprovals: [],
      pendingDialogs: [],
    });

    useK8sStore.setState({
      activeRailView: "home",
      activeClusterId: null,
      openedClusterIds: [],
      mainTabs: [],
      activeMainTabId: null,
      detailDrawersByTab: {},
      detailDrawerOpenByTab: {},
      k8sReturnRefBySessionId: {},
      auditDrawerOpen: false,
      clusters: [
        {
          id: "cls-prod",
          name: "prod-east",
          alias: "Prod East",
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
  });

  afterEach(() => {
    cleanup();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: origClipboard,
    });
    vi.restoreAllMocks();
  });

  it("renders cowork-return-k8s-btn in TitleBar when k8sReturnRefBySessionId matches activeSessionId and returns to K8s detail drawer on click", async () => {
    useAppStore.setState({
      activeView: "cowork",
      activeSessionId: "sess-k8s-1",
      activeSession: null,
    });
    useK8sStore.setState({
      k8sReturnRefBySessionId: {
        "sess-k8s-1": {
          clusterId: "cls-prod",
          clusterName: "Prod East",
          gvr: "v1/pods",
          kind: "Pod",
          namespace: "payments",
          name: "checkout-api-0",
        },
      },
    });

    render(<TitleBar />);

    const returnBtn = screen.getByTestId("cowork-return-k8s-btn");
    expect(returnBtn).toHaveTextContent(
      "← 返回 K8s · Prod East / Pod/checkout-api-0",
    );

    await act(async () => {
      fireEvent.click(returnBtn);
    });

    expect(useAppStore.getState().activeView).toBe("k8s");
    const k8sState = useK8sStore.getState();
    expect(k8sState.activeClusterId).toBe("cls-prod");
    expect(k8sState.activeRailView).toBe("cluster");
    const tabId = k8sState.activeMainTabId;
    expect(tabId).toBeTruthy();
    if (tabId) {
      expect(k8sState.detailDrawerOpenByTab[tabId]).toBe(true);
      const stack = k8sState.detailDrawersByTab[tabId];
      expect(stack?.items[stack.index]).toMatchObject({
        clusterId: "cls-prod",
        gvr: "v1/pods",
        kind: "Pod",
        namespace: "payments",
        name: "checkout-api-0",
      });
    }
  });

  it("does not render duplicate context strip in CoworkWorkspace and relies on TitleBar return pill", () => {
    const returnSpy = vi.fn();
    useAppStore.setState({
      activeView: "cowork",
      activeSessionId: null,
      activeSession: {
        id: "sess-k8s-2",
        title: "Diagnose checkout pod",
        harness: "claude",
        profileId: "prof-1",
        model: "claude-sonnet-4-5",
        permissionMode: "ask",
        executionMode: "local",
        status: "idle",
        pendingApprovals: 0,
        mountCount: 0,
        outputCount: 0,
        workspaceDir: "C:\\temp\\sess-k8s-2",
        uploads: [],
        mounts: [],
        outputs: [],
        timeline: [],
        createdAt: "2026-12-15T00:00:00.000Z",
        updatedAt: "2026-12-15T00:00:00.000Z",
      },
    });
    useK8sStore.setState({
      k8sReturnRefBySessionId: {
        "sess-k8s-2": {
          clusterId: "cls-prod",
          clusterName: "Prod East",
          gvr: "v1/pods",
          kind: "Pod",
          namespace: "payments",
          name: "checkout-api-0",
        },
      },
      returnToK8sFromSession: returnSpy,
    });

    render(
      <>
        <TitleBar />
        <CoworkWorkspace />
      </>,
    );

    expect(screen.queryByTestId("cowork-k8s-context-strip")).toBeNull();

    const returnBtn = screen.getByTestId("cowork-return-k8s-btn");
    expect(returnBtn).toHaveTextContent(
      "← 返回 K8s · Prod East / Pod/checkout-api-0",
    );
    fireEvent.click(returnBtn);
    expect(returnSpy).toHaveBeenCalledWith("sess-k8s-2");
  });

  it("renders pending approvals pill in K8s TitleBar, opens Popover with ApprovalCard, and calls decideApproval", () => {
    const decideSpy = vi.fn(async () => undefined);
    const approval: PendingApproval = {
      id: "apr-k8s-1",
      sessionId: "sess-k8s-1",
      requestId: "req-1",
      kind: "mcp_mutating",
      toolName: "mcp__k8s__restart_deployment",
      title: "重启 Deployment payments/checkout",
      summary: "触发 rolling restart 以恢复健康副本",
      input: { clusterId: "cls-prod", namespace: "payments", name: "checkout" },
      clusterId: "cls-prod",
      riskLevel: "high",
      createdAt: "2026-12-15T07:50:00.000Z",
    };

    useAppStore.setState({
      activeView: "k8s",
      pendingApprovals: [approval],
      decideApproval: decideSpy,
    });
    useK8sStore.setState({
      activeRailView: "cluster",
      activeClusterId: "cls-prod",
    });

    render(<TitleBar />);

    const trigger = screen.getByTestId("k8s-titlebar-approvals-btn");
    expect(trigger).toHaveTextContent("待审批 (1)");

    fireEvent.click(trigger);

    const card = screen.getByTestId("approval-card-apr-k8s-1");
    expect(card).toBeInTheDocument();
    expect(card).toHaveTextContent("重启 Deployment payments/checkout");

    fireEvent.click(screen.getByRole("button", { name: /允许本次/ }));
    expect(decideSpy).toHaveBeenCalledWith("apr-k8s-1", "allow", undefined);
  });

  it("opens K8sAuditPanel from TitleBar, fetches listAuditLogs, filters UI vs AI MCP, copies entry, and closes on Escape", async () => {
    useAppStore.setState({ activeView: "k8s" });
    useK8sStore.setState({
      activeRailView: "cluster",
      activeClusterId: "cls-prod",
      auditDrawerOpen: false,
    });

    render(<TitleBar />);

    expect(screen.queryByTestId("k8s-audit-panel")).toBeNull();

    fireEvent.click(screen.getByTestId("k8s-titlebar-audit-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("k8s-audit-panel")).toBeInTheDocument();
    });

    const listAuditLogsMock = (
      window as unknown as {
        navis: { k8s: { listAuditLogs: ReturnType<typeof vi.fn> } };
      }
    ).navis.k8s.listAuditLogs;

    await waitFor(() => {
      expect(listAuditLogsMock).toHaveBeenCalledWith({
        clusterId: "cls-prod",
        limit: 100,
      });
    });

    expect(screen.getByTestId("k8s-audit-entry-1")).toBeInTheDocument();
    expect(screen.getByTestId("k8s-audit-entry-2")).toBeInTheDocument();

    // Filter to UI 操作
    fireEvent.click(screen.getByRole("tab", { name: "UI 操作" }));
    expect(screen.getByTestId("k8s-audit-entry-1")).toBeInTheDocument();
    expect(screen.queryByTestId("k8s-audit-entry-2")).toBeNull();

    // Filter to AI MCP
    fireEvent.click(screen.getByRole("tab", { name: "AI MCP" }));
    expect(screen.queryByTestId("k8s-audit-entry-1")).toBeNull();
    expect(screen.getByTestId("k8s-audit-entry-2")).toBeInTheDocument();
    expect(screen.getByTestId("k8s-audit-entry-2")).toHaveTextContent(
      "User denied destructive pod deletion",
    );

    // Filter back to 全部 and test Copy
    fireEvent.click(screen.getByRole("tab", { name: "全部" }));
    expect(screen.getByTestId("k8s-audit-entry-1")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("k8s-audit-copy-1"));
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);

    // Escape closes the drawer
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("k8s-audit-panel")).toBeNull();
    });
    expect(useK8sStore.getState().auditDrawerOpen).toBe(false);
  });

  it("K8sAuditPanel supports search filtering standalone", async () => {
    useK8sStore.setState({
      activeClusterId: null,
      auditDrawerOpen: true,
    });

    render(<K8sAuditPanel />);

    await waitFor(() => {
      expect(screen.getByTestId("k8s-audit-entry-1")).toBeInTheDocument();
      expect(screen.getByTestId("k8s-audit-entry-2")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId("k8s-audit-search-input"), {
      target: { value: "delete_pod" },
    });

    expect(screen.queryByTestId("k8s-audit-entry-1")).toBeNull();
    expect(screen.getByTestId("k8s-audit-entry-2")).toBeInTheDocument();
  });
});

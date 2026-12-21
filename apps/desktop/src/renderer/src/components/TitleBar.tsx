import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Columns2,
  Hexagon,
  Home,
  Minus,
  PanelBottom,
  PanelLeftOpen,
  PanelRight,
  Plus,
  ScrollText,
  Square,
  SquareTerminal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  getClusterEnvTag,
  resolveClusterAccent,
} from "../lib/k8sTheme";
import { getNavisApi } from "../lib/navisClient";
import { getEnvTag, resolveOpsAccent } from "../lib/opsTheme";
import { formatShortcutForDisplay } from "../lib/shortcuts";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { useK8sStore } from "../store/useK8sStore";
import { useSshStore } from "../store/useSshStore";
import { ApprovalCard, useApprovalArbiter } from "./ApprovalCard";
import { K8sAuditPanel } from "./k8s/K8sAuditPanel";
import { WorkspaceActivitySwitcher } from "./Sidebar";
import {
  SshTitleBarLeft,
  SshTitleBarRight,
} from "./ssh/SshTitleBarControls";
import { ToggleSwitch } from "./ToggleSwitch";
import { Popover, Tooltip } from "./ui";
import { NavisIcon } from "./ui/NavisIcon";

const VIEW_TITLES: Record<string, string> = {
  cowork: "",
  k8s: "",
  ssh: "",
  "skills-mcp": "技能与工具",
  memory: "记忆",
  schedules: "定时任务",
};

const EMPTY_NS_LIST: string[] = [];

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage?.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function writeBoolPref(key: string, value: boolean): void {
  try {
    window.localStorage?.setItem(key, String(value));
  } catch {
    // ignore storage errors
  }
}

export function TitleBar() {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const activeSession = useAppStore((s) => s.activeSession);
  const pendingApprovals = useAppStore((s) => s.pendingApprovals);
  const decideApproval = useAppStore((s) => s.decideApproval);
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const platformInfo = useAppStore((s) => s.platformInfo);
  const arbiter = useApprovalArbiter();

  const clusters = useK8sStore((s) => s.clusters);
  const activeClusterId = useK8sStore((s) => s.activeClusterId);
  const activeRailView = useK8sStore((s) => s.activeRailView);
  const namespacesByCluster = useK8sStore((s) => s.namespacesByCluster);
  const selectedNamespacesByCluster = useK8sStore(
    (s) => s.selectedNamespacesByCluster,
  );
  const wsConnectionState = useK8sStore((s) => s.wsConnectionState);
  const watchStatusBySubKey = useK8sStore((s) => s.watchStatusBySubKey);
  const dockCollapsed = useK8sStore((s) => s.dockCollapsed);
  const k8sReturnRefBySessionId = useK8sStore(
    (s) => s.k8sReturnRefBySessionId,
  );
  const auditDrawerOpen = useK8sStore((s) => s.auditDrawerOpen);
  const openClusterSelector = useK8sStore((s) => s.openClusterSelector);
  const openHomeView = useK8sStore((s) => s.openHomeView);
  const openClusterSettings = useK8sStore((s) => s.openClusterSettings);
  const fetchNamespaces = useK8sStore((s) => s.fetchNamespaces);
  const selectCluster = useK8sStore((s) => s.selectCluster);
  const setSelectedNamespaces = useK8sStore((s) => s.setSelectedNamespaces);
  const syncK8sCoworkContextNow = useK8sStore((s) => s.syncCoworkContextNow);
  const toggleDockCollapsed = useK8sStore((s) => s.toggleDockCollapsed);
  const requestSplitRight = useK8sStore((s) => s.requestSplitRight);
  const setAuditDrawerOpen = useK8sStore((s) => s.setAuditDrawerOpen);
  const returnToK8sFromSession = useK8sStore(
    (s) => s.returnToK8sFromSession,
  );

  const sshHosts = useSshStore((s) => s.hosts);
  const sshOpenTabs = useSshStore((s) => s.openTabs);
  const sshActiveTabId = useSshStore((s) => s.activeTabId);
  const sshLatenciesByHostId = useSshStore((s) => s.latenciesByHostId);
  const sshReturnRefBySessionId = useSshStore(
    (s) => s.sshReturnRefBySessionId,
  );
  const openHostTerminal = useSshStore((s) => s.openHostTerminal);
  const syncSshCoworkContext = useSshStore((s) => s.syncCoworkContext);
  const returnToSshFromSession = useSshStore(
    (s) => s.returnToSshFromSession,
  );

  const [nsPopoverOpen, setNsPopoverOpen] = useState(false);
  const [nsQuery, setNsQuery] = useState("");
  const nsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [approvalsPopoverOpen, setApprovalsPopoverOpen] = useState(false);
  const approvalsTriggerRef = useRef<HTMLButtonElement | null>(null);

  // Cowork Context Pill state (Active K8s Cluster & Active SSH Host sync)
  const [k8sContextOpen, setK8sContextOpen] = useState(false);
  const k8sContextTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [k8sSyncEnabled, setK8sSyncEnabled] = useState(() =>
    readBoolPref("navis.coworkSync.k8s", true),
  );
  const [sshContextOpen, setSshContextOpen] = useState(false);
  const sshContextTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [sshSyncEnabled, setSshSyncEnabled] = useState(() =>
    readBoolPref("navis.coworkSync.ssh", true),
  );

  useEffect(() => {
    if (activeView !== "k8s" || pendingApprovals.length === 0) {
      setApprovalsPopoverOpen(false);
    }
  }, [activeView, pendingApprovals.length]);

  useEffect(() => {
    if (activeView !== "cowork") {
      setK8sContextOpen(false);
      setSshContextOpen(false);
    }
  }, [activeView]);

  const api = getNavisApi();
  const isMac = platformInfo?.platform === "darwin";

  const activeCluster =
    activeClusterId !== null
      ? (clusters.find((c) => c.id === activeClusterId) ?? null)
      : null;
  const activeClusterAccent = activeCluster
    ? resolveClusterAccent(activeCluster)
    : "var(--ink-tertiary)";
  const envTag = activeCluster ? getClusterEnvTag(activeCluster) : null;

  const activeSshTab =
    sshOpenTabs.find((t) => t.tabId === sshActiveTabId) ?? sshOpenTabs[0] ?? null;
  const activeSshHost = activeSshTab
    ? (sshHosts.find((h) => h.id === activeSshTab.hostId) ?? null)
    : null;
  const sshEnvTag = activeSshHost ? getEnvTag(activeSshHost) : null;
  const sshLatency = activeSshHost
    ? (sshLatenciesByHostId[activeSshHost.id]?.latencyMs ??
      activeSshHost.latencyMs)
    : null;

  const availableNamespaces = activeCluster
    ? (namespacesByCluster[activeCluster.id] ?? EMPTY_NS_LIST)
    : EMPTY_NS_LIST;
  const activeNamespaces = activeCluster
    ? (selectedNamespacesByCluster[activeCluster.id] ?? EMPTY_NS_LIST)
    : EMPTY_NS_LIST;
  const nsBadgeLabel =
    activeNamespaces.length === 0
      ? "All namespaces"
      : activeNamespaces.length === 1
        ? activeNamespaces[0]
        : `${activeNamespaces.length} ns`;

  const filteredNamespaces = useMemo(() => {
    const q = nsQuery.trim().toLowerCase();
    if (!q) return availableNamespaces;
    return availableNamespaces.filter((ns) => ns.toLowerCase().includes(q));
  }, [availableNamespaces, nsQuery]);

  const backpressureCount = useMemo(() => {
    let total = 0;
    for (const [key, status] of Object.entries(watchStatusBySubKey)) {
      if (activeClusterId && !key.startsWith(`${activeClusterId}::`)) {
        continue;
      }
      total += status.backpressureCount ?? 0;
    }
    return total;
  }, [watchStatusBySubKey, activeClusterId]);

  const wsIndicator = useMemo(() => {
    if (
      wsConnectionState === "connecting" ||
      wsConnectionState === "reconnecting" ||
      backpressureCount > 0
    ) {
      return {
        color: "var(--sem-warning)",
        textColor: "var(--sem-warning)",
        label:
          backpressureCount > 0
            ? "限流"
            : wsConnectionState === "connecting"
              ? "连接中"
              : "重连中",
        pulse: true,
        tooltip:
          backpressureCount > 0
            ? `Watch 存在背压 (${backpressureCount} 条事件节流)`
            : wsConnectionState === "connecting"
              ? "实时 Watch 正在连接..."
              : "实时 Watch 正在重连...",
      };
    }
    if (wsConnectionState === "connected") {
      return {
        color: "var(--sem-success)",
        textColor: "var(--ink-tertiary)",
        label: "Live",
        pulse: false,
        tooltip: "实时 Watch 已连接",
      };
    }
    return {
      color: "var(--sem-danger)",
      textColor: "var(--sem-danger)",
      label: "离线",
      pulse: false,
      tooltip: "实时 Watch 未连接 / 已离线",
    };
  }, [wsConnectionState, backpressureCount]);

  const activeMountsCount =
    activeSession?.mounts.filter((m) => m.mode !== "off").length ?? 0;
  const outputsCount = activeSession?.outputs.length ?? 0;
  const uploadsCount = activeSession?.uploads.length ?? 0;
  const badgeCount = activeMountsCount + outputsCount + uploadsCount;

  const coworkSessionId = activeSessionId ?? activeSession?.id ?? null;
  const coworkReturnRef =
    activeView === "cowork" && coworkSessionId
      ? (k8sReturnRefBySessionId[coworkSessionId] ?? null)
      : null;
  const coworkSshReturnRef =
    activeView === "cowork" && coworkSessionId
      ? (sshReturnRefBySessionId[coworkSessionId] ?? null)
      : null;
  const isApprovalsOpen =
    activeView === "k8s" &&
    pendingApprovals.length > 0 &&
    approvalsPopoverOpen;
  const hasDestructiveApproval = pendingApprovals.some(
    (a) => a.riskLevel === "destructive" || a.riskLevel === "high",
  );

  useEffect(() => {
    arbiter?.setApprovalDrawerOpen("k8s", isApprovalsOpen);
    return () => {
      arbiter?.setApprovalDrawerOpen("k8s", false);
    };
  }, [arbiter, isApprovalsOpen]);

  const handleToggleK8sSync = (enabled: boolean) => {
    setK8sSyncEnabled(enabled);
    writeBoolPref("navis.coworkSync.k8s", enabled);
    if (enabled) {
      void syncK8sCoworkContextNow();
    } else {
      void api.k8s
        ?.syncCoworkContext({
          activeNamespaces: [],
          sessionId: coworkSessionId ?? undefined,
        })
        .catch(() => undefined);
    }
  };

  const handleToggleSshSync = (enabled: boolean) => {
    setSshSyncEnabled(enabled);
    writeBoolPref("navis.coworkSync.ssh", enabled);
    if (enabled) {
      void syncSshCoworkContext();
    } else {
      void api.ssh
        ?.syncCoworkContext({
          sessionId: coworkSessionId ?? undefined,
        })
        .catch(() => undefined);
    }
  };

  const displayTitle =
    activeView === "cowork"
      ? activeSession && activeSession.timeline.length > 0
        ? activeSession.title === "New Cowork Session"
          ? "新任务"
          : activeSession.title
        : ""
      : (VIEW_TITLES[activeView] ?? "");

  return (
    <>
      <header
        role="banner"
        data-testid="app-titlebar"
        className={cn(
          "app-drag-region flex h-10 shrink-0 items-center justify-between border-b pl-3 select-none",
          isMac ? "pr-3" : "pr-0",
        )}
        style={{
          backgroundColor: "var(--bg-chrome-titlebar)",
          borderColor: "var(--border-hairline)",
        }}
      >
        {/* Left: Collapsed Sidebar expand + Adaptive Activity Switcher + Workspace Context */}
        <div
          className={cn(
            "flex min-w-0 items-center gap-2",
            isMac && !sidebarOpen && "pl-[76px]",
          )}
        >
          {!sidebarOpen && (
            <>
              <button
                type="button"
                onClick={toggleSidebar}
                data-testid="expand-sidebar-btn"
                className="app-no-drag navis-row-hover cds-icon-press flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md active:scale-[0.96]"
                style={{ color: "var(--ink-secondary)" }}
                title={`展开侧边栏 (${formatShortcutForDisplay("Mod+B")})`}
                aria-label="展开侧边栏"
              >
                <NavisIcon icon={PanelLeftOpen} scale="md" />
              </button>
              <WorkspaceActivitySwitcher variant="titlebar" />
              <span
                aria-hidden="true"
                className="h-4 w-px shrink-0"
                style={{ backgroundColor: "var(--border-hairline)" }}
              />
            </>
          )}

          {activeView === "k8s" ? (
            activeRailView === "home" ? (
              <button
                type="button"
                onClick={() => openHomeView()}
                data-testid="k8s-titlebar-catalog-btn"
                className="app-no-drag cds-icon-press navis-elevated-hover flex h-7 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-[12px]"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                  boxShadow: "var(--specular-top)",
                  color: "var(--ink-primary)",
                }}
                title="K8s 集群首页"
              >
                <NavisIcon
                  icon={Hexagon}
                  scale="sm"
                  style={{ color: "var(--ws-k8s)" }}
                />
                <span className="font-semibold">K8s 集群首页</span>
              </button>
            ) : (
              <div className="app-no-drag flex min-w-0 items-center gap-2">
                {activeCluster ? (
                  <div
                    className="flex h-7 max-w-[440px] items-center overflow-hidden rounded-lg border text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      boxShadow: "var(--specular-top)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    {/* Left segment: Cluster dot + name + env tag -> ClusterSelector */}
                    <button
                      type="button"
                      onClick={() => openClusterSelector()}
                      data-testid="k8s-titlebar-cluster-btn"
                      className="cds-icon-press navis-row-hover flex h-full min-w-0 cursor-pointer items-center gap-1.5 px-2.5"
                      title="切换 Kubernetes 集群 (Ctrl+P)"
                    >
                      <span
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: activeClusterAccent }}
                      />
                      <span className="truncate font-medium">
                        {activeCluster.alias || activeCluster.name}
                      </span>
                      {envTag && (
                        <span
                          data-testid="k8s-titlebar-env-tag"
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide"
                          style={{
                            backgroundColor:
                              envTag.tone === "danger"
                                ? "var(--sem-danger-soft)"
                                : envTag.tone === "warning"
                                  ? "var(--sem-warning-soft)"
                                  : "var(--bg-hover)",
                            color:
                              envTag.tone === "danger"
                                ? "var(--sem-danger)"
                                : envTag.tone === "warning"
                                  ? "var(--sem-warning)"
                                  : "var(--ink-secondary)",
                          }}
                        >
                          {envTag.label}
                        </span>
                      )}
                    </button>

                    {/* 1px Hairline divider */}
                    <span
                      className="h-3.5 w-px shrink-0"
                      style={{ backgroundColor: "var(--border-hairline)" }}
                    />

                    {/* Right segment: Namespace switcher pill -> Portal Popover */}
                    <button
                      ref={nsTriggerRef}
                      type="button"
                      onClick={() => {
                        const next = !nsPopoverOpen;
                        setNsPopoverOpen(next);
                        setNsQuery("");
                        if (next && availableNamespaces.length === 0) {
                          void fetchNamespaces(activeCluster.id);
                        }
                      }}
                      data-testid="k8s-titlebar-ns-btn"
                      aria-expanded={nsPopoverOpen}
                      aria-haspopup="listbox"
                      className="cds-icon-press navis-row-hover flex h-full shrink-0 cursor-pointer items-center gap-1 px-2"
                      title="切换命名空间过滤"
                    >
                      <span
                        data-testid="k8s-titlebar-ns-badge"
                        className="rounded px-1.5 py-0.5 font-mono text-[10.5px]"
                        style={
                          activeNamespaces.length > 0
                            ? {
                                backgroundColor: "var(--accent-soft)",
                                color: "var(--accent)",
                              }
                            : { color: "var(--ink-secondary)" }
                        }
                      >
                        {nsBadgeLabel}
                      </span>
                      <ChevronDown
                        className={cn(
                          "size-3 shrink-0 transition-transform duration-150",
                          nsPopoverOpen && "rotate-180",
                        )}
                        style={{ color: "var(--ink-tertiary)" }}
                      />
                    </button>

                    <Popover
                      open={nsPopoverOpen}
                      onOpenChange={setNsPopoverOpen}
                      anchorRef={nsTriggerRef}
                      align="end"
                      side="bottom"
                      ariaLabel="选择命名空间"
                      className="w-60 p-1.5"
                    >
                      {availableNamespaces.length > 6 && (
                        <div className="mb-1.5 px-1">
                          <input
                            type="text"
                            value={nsQuery}
                            onChange={(e) => setNsQuery(e.target.value)}
                            placeholder="搜索 Namespace..."
                            className="w-full rounded-lg border px-2.5 py-1 text-[11.5px] outline-none"
                            style={{
                              backgroundColor: "var(--bg-canvas)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--ink-primary)",
                            }}
                          />
                        </div>
                      )}
                      <div
                        role="listbox"
                        className="flex max-h-60 flex-col gap-0.5 overflow-y-auto"
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={activeNamespaces.length === 0}
                          onClick={() => {
                            setSelectedNamespaces(activeCluster.id, []);
                            setNsPopoverOpen(false);
                          }}
                          className="navis-row-hover flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12px]"
                          style={{
                            backgroundColor:
                              activeNamespaces.length === 0
                                ? "var(--bg-active)"
                                : undefined,
                            color: "var(--ink-primary)",
                          }}
                        >
                          <span className="font-medium">All namespaces</span>
                          {activeNamespaces.length === 0 && (
                            <NavisIcon
                              icon={Check}
                              scale="sm"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                        </button>

                        {filteredNamespaces.map((ns, idx) => {
                          const selected = activeNamespaces.includes(ns);
                          return (
                            <button
                              key={ns}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              onClick={() => {
                                setSelectedNamespaces(activeCluster.id, [ns]);
                                setNsPopoverOpen(false);
                              }}
                              className={cn(
                                "navis-row-hover flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11.5px]",
                                idx === 0 && "mt-1",
                              )}
                              style={{
                                backgroundColor: selected
                                  ? "var(--bg-active)"
                                  : undefined,
                                color: "var(--ink-primary)",
                              }}
                            >
                              <span className="truncate">{ns}</span>
                              {selected && (
                                <NavisIcon
                                  icon={Check}
                                  scale="sm"
                                  style={{ color: "var(--accent)" }}
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </Popover>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => openClusterSelector()}
                    data-testid="k8s-titlebar-cluster-btn"
                    className="cds-icon-press navis-elevated-hover flex h-7 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      boxShadow: "var(--specular-top)",
                      color: "var(--ink-secondary)",
                    }}
                    title="切换 Kubernetes 集群 (Ctrl+P)"
                  >
                    <span>选择集群</span>
                  </button>
                )}

                {/* Live wsConnectionState / backpressure micro-status pill */}
                <Tooltip content={wsIndicator.tooltip} side="bottom">
                  <span
                    data-testid="k8s-titlebar-ws-indicator"
                    className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium select-none"
                    style={{
                      color: wsIndicator.textColor,
                    }}
                    aria-label={wsIndicator.tooltip}
                  >
                    <span className="relative inline-flex size-2 items-center justify-center">
                      {wsIndicator.pulse && (
                        <span
                          className="cds-working-halo absolute size-2.5 rounded-full"
                          style={{ backgroundColor: wsIndicator.color }}
                        />
                      )}
                      <span
                        className="size-1.5 rounded-full"
                        style={{ backgroundColor: wsIndicator.color }}
                      />
                    </span>
                    <span>{wsIndicator.label}</span>
                  </span>
                </Tooltip>
              </div>
            )
          ) : activeView === "ssh" ? (
            <SshTitleBarLeft />
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              {coworkReturnRef && coworkSessionId && (
                <button
                  type="button"
                  onClick={() => returnToK8sFromSession(coworkSessionId)}
                  data-testid="cowork-return-k8s-btn"
                  className="app-no-drag cds-icon-press flex h-7 max-w-[300px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-opacity hover:opacity-90"
                  style={{
                    backgroundColor: "var(--ws-k8s-soft)",
                    borderColor: "var(--ws-k8s-border)",
                    color: "var(--ws-k8s)",
                  }}
                  title={`返回 K8s · ${coworkReturnRef.clusterName || coworkReturnRef.clusterId} / ${coworkReturnRef.kind}/${coworkReturnRef.name}`}
                >
                  <span className="truncate">
                    ← 返回 K8s ·{" "}
                    {coworkReturnRef.clusterName || coworkReturnRef.clusterId} /{" "}
                    {coworkReturnRef.kind}/{coworkReturnRef.name}
                  </span>
                </button>
              )}

              {coworkSshReturnRef && coworkSessionId && (
                <button
                  type="button"
                  onClick={() => void returnToSshFromSession(coworkSessionId)}
                  data-testid="cowork-return-ssh-btn"
                  className="app-no-drag cds-icon-press flex h-7 max-w-[300px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-opacity hover:opacity-90"
                  style={{
                    backgroundColor: "var(--ws-ssh-soft)",
                    borderColor: "var(--ws-ssh-border)",
                    color: "var(--ws-ssh)",
                  }}
                  title={`返回 SSH · ${coworkSshReturnRef.hostAlias}`}
                >
                  <span className="truncate">
                    ← 返回 SSH · {coworkSshReturnRef.hostAlias}
                  </span>
                </button>
              )}

              {/* Cowork Top-Bar Context Pill: Active K8s Cluster synced to Cowork */}
              {activeView === "cowork" && activeCluster && (
                <>
                  <button
                    ref={k8sContextTriggerRef}
                    type="button"
                    data-testid="cowork-context-pill-k8s"
                    data-synced={k8sSyncEnabled ? "true" : "false"}
                    aria-expanded={k8sContextOpen}
                    aria-haspopup="dialog"
                    onClick={() => setK8sContextOpen((v) => !v)}
                    className={cn(
                      "app-no-drag cds-icon-press flex h-7 max-w-[260px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-opacity",
                      !k8sSyncEnabled && "opacity-55",
                    )}
                    style={{
                      backgroundColor:
                        k8sSyncEnabled && envTag?.tone === "danger"
                          ? "var(--sem-danger-soft)"
                          : "var(--bg-elevated)",
                      borderColor:
                        k8sSyncEnabled && envTag?.tone === "danger"
                          ? "var(--sem-danger-border)"
                          : "var(--border-subtle)",
                      color: "var(--ink-primary)",
                      boxShadow: "var(--specular-top)",
                    }}
                    title="已关联至 Cowork 的 Kubernetes 集群上下文"
                  >
                    <NavisIcon
                      icon={Hexagon}
                      scale="xs"
                      style={{
                        color: k8sSyncEnabled
                          ? "var(--ws-k8s)"
                          : "var(--ink-tertiary)",
                      }}
                    />
                    <span className="truncate">
                      {activeCluster.alias || activeCluster.name}
                    </span>
                    {activeNamespaces.length === 1 && (
                      <span
                        className="truncate font-mono text-[10.5px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        · {activeNamespaces[0]}
                      </span>
                    )}
                    {envTag && (
                      <span
                        data-testid="cowork-context-k8s-env-badge"
                        className="shrink-0 rounded px-1 py-0.5 text-[9.5px] font-semibold tracking-wide"
                        style={{
                          backgroundColor:
                            envTag.tone === "danger"
                              ? "var(--sem-danger-soft)"
                              : envTag.tone === "warning"
                                ? "var(--sem-warning-soft)"
                                : "var(--bg-hover)",
                          color:
                            envTag.tone === "danger"
                              ? "var(--sem-danger)"
                              : envTag.tone === "warning"
                                ? "var(--sem-warning)"
                                : "var(--ink-secondary)",
                        }}
                      >
                        {envTag.label}
                      </span>
                    )}
                    <NavisIcon
                      icon={ChevronDown}
                      scale="xs"
                      style={{ color: "var(--ink-tertiary)" }}
                    />
                  </button>

                  <Popover
                    open={k8sContextOpen}
                    onOpenChange={setK8sContextOpen}
                    anchorRef={k8sContextTriggerRef}
                    align="start"
                    side="bottom"
                    ariaLabel="K8s 上下文同步设置"
                    className="w-72 p-2.5"
                  >
                    <div className="space-y-2.5 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div
                            className="font-semibold"
                            style={{ color: "var(--ink-primary)" }}
                          >
                            Kubernetes 上下文
                          </div>
                          <div
                            className="truncate text-[11px]"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            {k8sSyncEnabled
                              ? "已同步给 Cowork AI 只读参考"
                              : "已暂停同步给 Cowork AI"}
                          </div>
                        </div>
                        <ToggleSwitch
                          size="sm"
                          checked={k8sSyncEnabled}
                          onChange={handleToggleK8sSync}
                          ariaLabel="同步 K8s 集群上下文给 Cowork AI"
                          testId="cowork-context-k8s-sync-toggle"
                        />
                      </div>

                      {envTag?.tone === "danger" && (
                        <div
                          className="rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed"
                          style={{
                            backgroundColor: "var(--sem-danger-soft)",
                            borderColor: "var(--sem-danger-border)",
                            color: "var(--sem-danger)",
                          }}
                        >
                          生产环境（PROD）已启用只读优先策略，所有变更操作强制逐次确认。
                        </div>
                      )}

                      {clusters.length > 1 && (
                        <div className="max-h-36 space-y-0.5 overflow-y-auto">
                          {clusters.map((cluster) => {
                            const selected = cluster.id === activeCluster.id;
                            return (
                              <button
                                key={cluster.id}
                                type="button"
                                onClick={() => {
                                  void selectCluster(cluster.id);
                                  setK8sContextOpen(false);
                                }}
                                className="navis-row-hover flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12px]"
                                style={{
                                  backgroundColor: selected
                                    ? "var(--bg-active)"
                                    : undefined,
                                  color: "var(--ink-primary)",
                                }}
                              >
                                <span className="truncate">
                                  {cluster.alias || cluster.name}
                                </span>
                                {selected && (
                                  <NavisIcon
                                    icon={Check}
                                    scale="xs"
                                    style={{ color: "var(--accent)" }}
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <button
                        type="button"
                        data-testid="cowork-context-k8s-jump-btn"
                        onClick={() => {
                          setK8sContextOpen(false);
                          setActiveView("k8s");
                        }}
                        className="cds-btn-secondary flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[11.5px] font-medium"
                      >
                        <span>前往 K8s 查看此集群</span>
                        <NavisIcon icon={ArrowUpRight} scale="xs" />
                      </button>
                    </div>
                  </Popover>
                </>
              )}

              {/* Cowork Top-Bar Context Pill: Active SSH Host synced to Cowork */}
              {activeView === "cowork" && activeSshHost && (
                <>
                  <button
                    ref={sshContextTriggerRef}
                    type="button"
                    data-testid="cowork-context-pill-ssh"
                    data-synced={sshSyncEnabled ? "true" : "false"}
                    aria-expanded={sshContextOpen}
                    aria-haspopup="dialog"
                    onClick={() => setSshContextOpen((v) => !v)}
                    className={cn(
                      "app-no-drag cds-icon-press flex h-7 max-w-[260px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-opacity",
                      !sshSyncEnabled && "opacity-55",
                    )}
                    style={{
                      backgroundColor:
                        sshSyncEnabled && sshEnvTag?.tone === "danger"
                          ? "var(--sem-danger-soft)"
                          : "var(--bg-elevated)",
                      borderColor:
                        sshSyncEnabled && sshEnvTag?.tone === "danger"
                          ? "var(--sem-danger-border)"
                          : "var(--border-subtle)",
                      color: "var(--ink-primary)",
                      boxShadow: "var(--specular-top)",
                    }}
                    title="已关联至 Cowork 的 SSH 主机上下文"
                  >
                    <NavisIcon
                      icon={SquareTerminal}
                      scale="xs"
                      style={{
                        color: sshSyncEnabled
                          ? "var(--ws-ssh)"
                          : "var(--ink-tertiary)",
                      }}
                    />
                    <span className="truncate">{activeSshHost.title}</span>
                    {activeSshTab?.cwd && (
                      <span
                        className="truncate font-mono text-[10.5px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        · {activeSshTab.cwd}
                      </span>
                    )}
                    {sshLatency !== null && sshLatency !== undefined && (
                      <span
                        className="shrink-0 font-mono text-[10px] tabular-nums"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {Math.round(sshLatency)}ms
                      </span>
                    )}
                    {sshEnvTag && (
                      <span
                        data-testid="cowork-context-ssh-env-badge"
                        className="shrink-0 rounded px-1 py-0.5 text-[9.5px] font-semibold tracking-wide"
                        style={{
                          backgroundColor:
                            sshEnvTag.tone === "danger"
                              ? "var(--sem-danger-soft)"
                              : sshEnvTag.tone === "warning"
                                ? "var(--sem-warning-soft)"
                                : "var(--bg-hover)",
                          color:
                            sshEnvTag.tone === "danger"
                              ? "var(--sem-danger)"
                              : sshEnvTag.tone === "warning"
                                ? "var(--sem-warning)"
                                : "var(--ink-secondary)",
                        }}
                      >
                        {sshEnvTag.label}
                      </span>
                    )}
                    <NavisIcon
                      icon={ChevronDown}
                      scale="xs"
                      style={{ color: "var(--ink-tertiary)" }}
                    />
                  </button>

                  <Popover
                    open={sshContextOpen}
                    onOpenChange={setSshContextOpen}
                    anchorRef={sshContextTriggerRef}
                    align="start"
                    side="bottom"
                    ariaLabel="SSH 上下文同步设置"
                    className="w-72 p-2.5"
                  >
                    <div className="space-y-2.5 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div
                            className="font-semibold"
                            style={{ color: "var(--ink-primary)" }}
                          >
                            SSH 主机上下文
                          </div>
                          <div
                            className="truncate text-[11px]"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            {sshSyncEnabled
                              ? `${activeSshHost.username}@${activeSshHost.host}`
                              : "已暂停同步给 Cowork AI"}
                          </div>
                        </div>
                        <ToggleSwitch
                          size="sm"
                          checked={sshSyncEnabled}
                          onChange={handleToggleSshSync}
                          ariaLabel="同步 SSH 主机上下文给 Cowork AI"
                          testId="cowork-context-ssh-sync-toggle"
                        />
                      </div>

                      {sshHosts.length > 1 && (
                        <div className="max-h-36 space-y-0.5 overflow-y-auto">
                          {sshHosts.slice(0, 8).map((host) => {
                            const selected = host.id === activeSshHost.id;
                            return (
                              <button
                                key={host.id}
                                type="button"
                                onClick={() => {
                                  openHostTerminal(host.id);
                                  setSshContextOpen(false);
                                }}
                                className="navis-row-hover flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12px]"
                                style={{
                                  backgroundColor: selected
                                    ? "var(--bg-active)"
                                    : undefined,
                                  color: "var(--ink-primary)",
                                }}
                              >
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <span
                                    className="size-1.5 shrink-0 rounded-full"
                                    style={{
                                      backgroundColor: resolveOpsAccent(host),
                                    }}
                                  />
                                  <span className="truncate">{host.title}</span>
                                </span>
                                {selected && (
                                  <NavisIcon
                                    icon={Check}
                                    scale="xs"
                                    style={{ color: "var(--accent)" }}
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <button
                        type="button"
                        data-testid="cowork-context-ssh-jump-btn"
                        onClick={() => {
                          setSshContextOpen(false);
                          setActiveView("ssh");
                        }}
                        className="cds-btn-secondary flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[11.5px] font-medium"
                      >
                        <span>切回 SSH 终端</span>
                        <NavisIcon icon={ArrowUpRight} scale="xs" />
                      </button>
                    </div>
                  </Popover>
                </>
              )}

              {displayTitle && (
                <span
                  className="max-w-[360px] truncate text-[13px] font-medium"
                  style={{ color: "var(--ink-secondary)" }}
                  title={displayTitle}
                >
                  {displayTitle}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Right: Contextual workspace actions + Fluent 2 46x40 Windows caption buttons */}
        <div className="app-no-drag flex h-full items-center gap-1">
          {activeView === "k8s" && (
            <>
              {pendingApprovals.length > 0 && (
                <>
                  <button
                    ref={approvalsTriggerRef}
                    type="button"
                    onClick={() => setApprovalsPopoverOpen((v) => !v)}
                    data-testid="k8s-titlebar-approvals-btn"
                    aria-expanded={isApprovalsOpen}
                    aria-haspopup="dialog"
                    className="cds-icon-press flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-opacity hover:opacity-90"
                    style={
                      hasDestructiveApproval
                        ? {
                            backgroundColor: "var(--sem-danger-soft)",
                            borderColor: "var(--sem-danger-border)",
                            color: "var(--sem-danger)",
                          }
                        : {
                            backgroundColor: "var(--sem-warning-soft)",
                            borderColor: "var(--sem-warning-border)",
                            color: "var(--sem-warning)",
                          }
                    }
                    title="查看并处理待审批的 AI MCP 操作"
                  >
                    <span className="relative inline-flex size-2 items-center justify-center">
                      <span
                        className="cds-working-halo absolute size-2.5 rounded-full"
                        style={{
                          backgroundColor: hasDestructiveApproval
                            ? "var(--sem-danger)"
                            : "var(--sem-warning)",
                        }}
                      />
                      <span
                        className="size-1.5 rounded-full"
                        style={{
                          backgroundColor: hasDestructiveApproval
                            ? "var(--sem-danger)"
                            : "var(--sem-warning)",
                        }}
                      />
                    </span>
                    <span>待审批 ({pendingApprovals.length})</span>
                  </button>

                  <Popover
                    open={isApprovalsOpen}
                    onOpenChange={setApprovalsPopoverOpen}
                    anchorRef={approvalsTriggerRef}
                    align="end"
                    side="bottom"
                    isApprovalDrawer
                    shouldCloseOnEscape={() =>
                      arbiter
                        ? arbiter.resolveActiveApprovalIdNow() === null &&
                          arbiter.editingApprovalInputId === null
                        : true
                    }
                    ariaLabel="待审批 MCP 操作"
                    className="max-h-[70vh] w-[520px] max-w-[520px] overflow-y-auto p-3"
                  >
                    <div
                      data-drawer-chrome="header"
                      className="mb-2 flex items-center justify-between gap-2 px-0.5"
                    >
                      <span
                        className="text-[12px] font-semibold"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        待审批操作 ({pendingApprovals.length})
                      </span>
                      <div className="flex items-center gap-2">
                        <span
                          className="text-[11px]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          可直接批准或拒绝
                        </span>
                        <button
                          type="button"
                          data-drawer-chrome="close"
                          data-testid="k8s-approval-drawer-close-btn"
                          onClick={() => setApprovalsPopoverOpen(false)}
                          aria-label="关闭审批抽屉"
                          className="cds-ghost-btn flex size-6 cursor-pointer items-center justify-center rounded-md"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <NavisIcon icon={X} scale="sm" />
                        </button>
                      </div>
                    </div>
                    <div
                      data-approval-drawer-body="true"
                      tabIndex={-1}
                      className="space-y-2.5 outline-none"
                    >
                      {pendingApprovals.map((approval) => (
                        <ApprovalCard
                          key={approval.id}
                          approval={approval}
                          onDecide={(id, decision, reason, updatedInput) =>
                            updatedInput !== undefined
                              ? void decideApproval(
                                  id,
                                  decision,
                                  reason,
                                  updatedInput,
                                )
                              : void decideApproval(id, decision, reason)
                          }
                        />
                      ))}
                    </div>
                  </Popover>
                </>
              )}

              <button
                type="button"
                onClick={() => setAuditDrawerOpen(true)}
                data-testid="k8s-titlebar-audit-btn"
                data-active={auditDrawerOpen}
                className="cds-ghost-btn cds-icon-press flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
                title="查看 K8s UI 与 AI MCP 统一审计日志"
                aria-label="审计日志"
              >
                <NavisIcon icon={ScrollText} scale="sm" />
                <span>审计</span>
              </button>

              {activeRailView === "home" ? (
                <button
                  type="button"
                  onClick={() => openClusterSettings(null)}
                  data-testid="k8s-titlebar-add-config-btn"
                  className="cds-btn-secondary cds-icon-press flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium"
                  title="新增集群配置"
                >
                  <NavisIcon icon={Plus} scale="sm" />
                  <span>新增集群配置</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => openHomeView()}
                    data-testid="k8s-titlebar-home-btn"
                    className="cds-ghost-btn cds-icon-press flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
                    title="返回集群首页"
                    aria-label="返回集群首页"
                  >
                    <NavisIcon icon={Home} scale="sm" />
                    <span>首页</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => requestSplitRight()}
                    data-testid="k8s-titlebar-split-btn"
                    className="cds-ghost-btn cds-icon-press flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
                    title="向右分屏 (Ctrl+\)"
                    aria-label="向右分屏"
                  >
                    <NavisIcon icon={Columns2} scale="sm" />
                    <span>分屏</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleDockCollapsed()}
                    data-testid="k8s-titlebar-dock-btn"
                    data-active={!dockCollapsed}
                    className="cds-ghost-btn cds-icon-press flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
                    title="切换底部 Dock (终端 / 日志 / YAML)"
                    aria-label="切换底部 Dock"
                  >
                    <NavisIcon icon={PanelBottom} scale="sm" />
                    <span>Dock</span>
                  </button>
                </>
              )}
            </>
          )}

          {activeView === "ssh" && <SshTitleBarRight />}

          {activeView === "cowork" && (
            <button
              type="button"
              onClick={toggleInspector}
              data-testid="toggle-inspector-btn"
              data-active={inspectorOpen}
              className="cds-ghost-btn cds-icon-press flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
              title="文件与产出物"
              aria-label="切换文件与产出物抽屉"
            >
              <NavisIcon icon={PanelRight} scale="md" />
              {badgeCount > 0 && (
                <span
                  className="flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px] font-semibold tabular-nums"
                  style={{
                    backgroundColor: inspectorOpen
                      ? "var(--accent-solid)"
                      : "var(--bg-active)",
                    color: inspectorOpen
                      ? "var(--ink-on-accent)"
                      : "var(--ink-primary)",
                  }}
                >
                  {badgeCount}
                </span>
              )}
            </button>
          )}

          {!isMac && (
            <div
              data-testid="win-caption-controls"
              className="ml-1 flex h-10 items-stretch gap-0"
            >
              <button
                type="button"
                onClick={() => void api.window.minimize()}
                className="flex h-10 w-[46px] cursor-pointer items-center justify-center transition-colors duration-100 hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-tertiary)" }}
                aria-label="最小化"
              >
                <NavisIcon icon={Minus} scale="sm" />
              </button>
              <button
                type="button"
                onClick={() => void api.window.maximize()}
                className="flex h-10 w-[46px] cursor-pointer items-center justify-center transition-colors duration-100 hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-tertiary)" }}
                aria-label="最大化"
              >
                <NavisIcon icon={Square} scale="xs" />
              </button>
              <button
                type="button"
                onClick={() => void api.window.close()}
                className="flex h-10 w-[46px] cursor-pointer items-center justify-center transition-colors duration-100 hover:bg-[#C42B1C] hover:text-white"
                style={{ color: "var(--ink-tertiary)" }}
                aria-label="关闭"
              >
                <NavisIcon icon={X} scale="sm" />
              </button>
            </div>
          )}
        </div>
      </header>
      <K8sAuditPanel />
    </>
  );
}

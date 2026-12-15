import {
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
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  getClusterEnvTag,
  resolveClusterAccent,
} from "../lib/k8sTheme";
import { getNavisApi } from "../lib/navisClient";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { useK8sStore } from "../store/useK8sStore";
import { useSshStore } from "../store/useSshStore";
import { ApprovalCard } from "./ApprovalCard";
import { K8sAuditPanel } from "./k8s/K8sAuditPanel";
import {
  SshTitleBarLeft,
  SshTitleBarRight,
} from "./ssh/SshTitleBarControls";
import { Popover, Tooltip } from "./ui";

const VIEW_TITLES: Record<string, string> = {
  cowork: "",
  k8s: "",
  ssh: "",
  "skills-mcp": "技能与工具",
  schedules: "定时任务",
};

const EMPTY_NS_LIST: string[] = [];

export function TitleBar() {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const activeView = useAppStore((s) => s.activeView);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const activeSession = useAppStore((s) => s.activeSession);
  const pendingApprovals = useAppStore((s) => s.pendingApprovals);
  const decideApproval = useAppStore((s) => s.decideApproval);
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const platformInfo = useAppStore((s) => s.platformInfo);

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
  const setSelectedNamespaces = useK8sStore((s) => s.setSelectedNamespaces);
  const toggleDockCollapsed = useK8sStore((s) => s.toggleDockCollapsed);
  const requestSplitRight = useK8sStore((s) => s.requestSplitRight);
  const setAuditDrawerOpen = useK8sStore((s) => s.setAuditDrawerOpen);
  const returnToK8sFromSession = useK8sStore(
    (s) => s.returnToK8sFromSession,
  );
  const sshReturnRefBySessionId = useSshStore(
    (s) => s.sshReturnRefBySessionId,
  );
  const returnToSshFromSession = useSshStore(
    (s) => s.returnToSshFromSession,
  );

  const [nsPopoverOpen, setNsPopoverOpen] = useState(false);
  const [nsQuery, setNsQuery] = useState("");
  const nsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [approvalsPopoverOpen, setApprovalsPopoverOpen] = useState(false);
  const approvalsTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (activeView !== "k8s" || pendingApprovals.length === 0) {
      setApprovalsPopoverOpen(false);
    }
  }, [activeView, pendingApprovals.length]);

  const api = getNavisApi();
  const isMac = platformInfo?.platform === "darwin";

  const activeCluster =
    activeClusterId !== null
      ? clusters.find((c) => c.id === activeClusterId) ?? null
      : null;
  const activeClusterAccent = activeCluster
    ? resolveClusterAccent(activeCluster)
    : "var(--text-muted)";
  const envTag = activeCluster ? getClusterEnvTag(activeCluster) : null;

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
        color: "var(--warning)",
        textColor: "var(--warning)",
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
        color: "var(--success)",
        textColor: "var(--text-muted)",
        label: "Live",
        pulse: false,
        tooltip: "实时 Watch 已连接",
      };
    }
    return {
      color: "var(--danger)",
      textColor: "var(--danger)",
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

  const displayTitle =
    activeView === "cowork"
      ? activeSession && activeSession.timeline.length > 0
        ? activeSession.title === "New Cowork Session"
          ? "新任务"
          : activeSession.title
        : ""
      : VIEW_TITLES[activeView] ?? "";

  return (
    <>
      <header
      className="app-drag-region flex h-11 shrink-0 items-center justify-between border-b px-3 select-none"
      style={{
        backgroundColor: "var(--bg-canvas)",
        borderColor: "var(--border-hairline)",
      }}
    >
      {/* Left: Sidebar expand trigger + restrained task title or active K8s cluster */}
      <div
        className={cn(
          "flex min-w-0 items-center gap-2",
          isMac && !sidebarOpen && "pl-16",
        )}
      >
        {!sidebarOpen && (
          <button
            type="button"
            onClick={toggleSidebar}
            data-testid="expand-sidebar-btn"
            className="app-no-drag navis-row-hover cds-icon-press flex size-7 shrink-0 items-center justify-center rounded-md"
            style={{ color: "var(--text-secondary)" }}
            title="展开侧边栏 (Ctrl+B)"
            aria-label="展开侧边栏"
          >
            <PanelLeftOpen className="size-4" />
          </button>
        )}

        {activeView === "k8s" ? (
          activeRailView === "home" ? (
            <button
              type="button"
              onClick={() => openHomeView()}
              data-testid="k8s-titlebar-catalog-btn"
              className="app-no-drag cds-icon-press navis-elevated-hover flex h-7 items-center gap-2 rounded-lg border px-2.5 text-[12px]"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-machined)",
                boxShadow: "var(--specular-top)",
                color: "var(--text-primary)",
              }}
              title="K8s 集群首页"
            >
              <Hexagon
                className="size-3.5 shrink-0"
                style={{ color: "var(--text-secondary)" }}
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
                    borderColor: "var(--border-machined)",
                    boxShadow: "var(--specular-top)",
                    color: "var(--text-primary)",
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
                              ? "var(--danger-soft)"
                              : envTag.tone === "warning"
                                ? "var(--warning-soft)"
                                : "var(--bg-hover)",
                          color:
                            envTag.tone === "danger"
                              ? "var(--danger)"
                              : envTag.tone === "warning"
                                ? "var(--warning)"
                                : "var(--text-secondary)",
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
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      {nsBadgeLabel}
                    </span>
                    <ChevronDown
                      className={cn(
                        "size-3 shrink-0 transition-transform duration-150",
                        nsPopoverOpen && "rotate-180",
                      )}
                      style={{ color: "var(--text-muted)" }}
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
                            color: "var(--text-primary)",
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
                          color: "var(--text-primary)",
                        }}
                      >
                        <span className="font-medium">All namespaces</span>
                        {activeNamespaces.length === 0 && (
                          <Check
                            className="size-3.5 shrink-0"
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
                              color: "var(--text-primary)",
                            }}
                          >
                            <span className="truncate">{ns}</span>
                            {selected && (
                              <Check
                                className="size-3.5 shrink-0"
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
                  className="cds-icon-press navis-elevated-hover flex h-7 items-center gap-2 rounded-lg border px-2.5 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-machined)",
                    boxShadow: "var(--specular-top)",
                    color: "var(--text-secondary)",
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
          <>
            {coworkReturnRef && coworkSessionId && (
              <button
                type="button"
                onClick={() => returnToK8sFromSession(coworkSessionId)}
                data-testid="cowork-return-k8s-btn"
                className="app-no-drag cds-icon-press flex h-7 max-w-[320px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: "var(--claude-soft)",
                  borderColor:
                    "color-mix(in srgb, var(--claude) 28%, transparent)",
                  color: "var(--claude)",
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
                className="app-no-drag cds-icon-press flex h-7 max-w-[320px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: "var(--claude-soft)",
                  borderColor:
                    "color-mix(in srgb, var(--claude) 28%, transparent)",
                  color: "var(--claude)",
                }}
                title={`返回 SSH · ${coworkSshReturnRef.hostAlias}`}
              >
                <span className="truncate">
                  ← 返回 SSH · {coworkSshReturnRef.hostAlias}
                </span>
              </button>
            )}
            {displayTitle && (
              <span
                className="max-w-[380px] truncate text-[13px] font-medium"
                style={{ color: "var(--text-secondary)" }}
                title={displayTitle}
              >
                {displayTitle}
              </span>
            )}
          </>
        )}
      </div>

      {/* Right: Contextual workspace actions + minimalist Windows controls */}
      <div className="app-no-drag flex items-center gap-1">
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
                  style={{
                    backgroundColor: "var(--claude-soft)",
                    borderColor:
                      "color-mix(in srgb, var(--claude) 30%, transparent)",
                    color: "var(--claude)",
                  }}
                  title="查看并处理待审批的 AI MCP 操作"
                >
                  <span className="relative inline-flex size-2 items-center justify-center">
                    <span
                      className="cds-working-halo absolute size-2.5 rounded-full"
                      style={{ backgroundColor: "var(--claude)" }}
                    />
                    <span
                      className="size-1.5 rounded-full"
                      style={{ backgroundColor: "var(--claude)" }}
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
                  ariaLabel="待审批 MCP 操作"
                  className="max-h-[70vh] w-[440px] max-w-[440px] overflow-y-auto p-3"
                >
                  <div className="mb-2 flex items-center justify-between px-0.5">
                    <span
                      className="text-[12px] font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      待审批操作 ({pendingApprovals.length})
                    </span>
                    <span
                      className="text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      可直接批准或拒绝
                    </span>
                  </div>
                  <div className="space-y-2.5">
                    {pendingApprovals.map((approval, idx) => (
                      <ApprovalCard
                        key={approval.id}
                        approval={approval}
                        isPrimary={isApprovalsOpen && idx === 0}
                        onDecide={(id, decision, reason) =>
                          void decideApproval(id, decision, reason)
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
              className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
              title="查看 K8s UI 与 AI MCP 统一审计日志"
              aria-label="审计日志"
            >
              <ScrollText className="size-3.5" />
              <span>审计</span>
            </button>

            {activeRailView === "home" ? (
              <button
                type="button"
                onClick={() => openClusterSettings(null)}
                data-testid="k8s-titlebar-add-config-btn"
                className="cds-btn-secondary cds-icon-press flex h-7 items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium"
                title="新增集群配置"
              >
                <Plus className="size-3.5" />
                <span>新增集群配置</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openHomeView()}
                  data-testid="k8s-titlebar-home-btn"
                  className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
                  title="返回集群首页"
                  aria-label="返回集群首页"
                >
                  <Home className="size-3.5" />
                  <span>首页</span>
                </button>
                <button
                  type="button"
                  onClick={() => requestSplitRight()}
                  data-testid="k8s-titlebar-split-btn"
                  className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
                  title="向右分屏 (Ctrl+\)"
                  aria-label="向右分屏"
                >
                  <Columns2 className="size-3.5" />
                  <span>分屏</span>
                </button>
                <button
                  type="button"
                  onClick={() => toggleDockCollapsed()}
                  data-testid="k8s-titlebar-dock-btn"
                  data-active={!dockCollapsed}
                  className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
                  title="切换底部 Dock (终端 / 日志 / YAML)"
                  aria-label="切换底部 Dock"
                >
                  <PanelBottom className="size-3.5" />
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
            className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
            title="文件与产出物"
            aria-label="切换文件与产出物抽屉"
          >
            <PanelRight className="size-3.5" />
            <span>文件与产出物</span>
            {badgeCount > 0 && (
              <span
                className="flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold"
                style={{
                  backgroundColor: inspectorOpen
                    ? "var(--accent)"
                    : "var(--bg-active)",
                  color: inspectorOpen ? "#ffffff" : "var(--text-primary)",
                }}
              >
                {badgeCount}
              </span>
            )}
          </button>
        )}

        {!isMac && (
          <div className="ml-1.5 flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => void api.window.minimize()}
              className="navis-row-hover cds-icon-press flex size-7 items-center justify-center rounded-md"
              style={{ color: "var(--text-muted)" }}
              aria-label="最小化"
            >
              <Minus className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void api.window.maximize()}
              className="navis-row-hover cds-icon-press flex size-7 items-center justify-center rounded-md"
              style={{ color: "var(--text-muted)" }}
              aria-label="最大化"
            >
              <Square className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => void api.window.close()}
              className="cds-icon-press flex size-7 items-center justify-center rounded-md transition-colors hover:bg-red-500/85 hover:text-white"
              style={{ color: "var(--text-muted)" }}
              aria-label="关闭"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
    <K8sAuditPanel />
    </>
  );
}

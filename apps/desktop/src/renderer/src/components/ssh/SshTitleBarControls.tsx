import {
  Check,
  ChevronDown,
  Columns2,
  Home,
  KeyRound,
  LayoutGrid,
  ScrollText,
  SquareTerminal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getEnvTag, resolveOpsAccent } from "../../lib/opsTheme";
import { cn } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";
import { useSshStore } from "../../store/useSshStore";
import { ApprovalCard, useApprovalArbiter } from "../ApprovalCard";
import { Popover, Tooltip } from "../ui";
import { NavisIcon } from "../ui/NavisIcon";
import {
  openConcurrentWorkspace,
  openCredentialsDialog,
  openSshAuditPanel,
  requestSshSplitRight,
} from "./sshUiEvents";

export function SshTitleBarLeft() {
  const hosts = useSshStore((s) => s.hosts);
  const openTabs = useSshStore((s) => s.openTabs);
  const activeTabId = useSshStore((s) => s.activeTabId);
  const workspaceMode = useSshStore((s) => s.workspaceMode);
  const wsConnectionState = useSshStore((s) => s.wsConnectionState);
  const latenciesByHostId = useSshStore((s) => s.latenciesByHostId);
  const setWorkspaceMode = useSshStore((s) => s.setWorkspaceMode);
  const openHostTerminal = useSshStore((s) => s.openHostTerminal);

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [query, setQuery] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const activeTab = openTabs.find((t) => t.tabId === activeTabId) ?? null;
  const activeHost = activeTab
    ? hosts.find((h) => h.id === activeTab.hostId) ?? null
    : null;

  const filteredHosts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return hosts;
    return hosts.filter(
      (h) =>
        h.title.toLowerCase().includes(q) ||
        h.host.toLowerCase().includes(q) ||
        h.username.toLowerCase().includes(q),
    );
  }, [hosts, query]);

  const wsIndicator = useMemo(() => {
    if (
      wsConnectionState === "connecting" ||
      wsConnectionState === "reconnecting"
    ) {
      return {
        color: "var(--warning)",
        textColor: "var(--warning)",
        label: wsConnectionState === "connecting" ? "连接中" : "重连中",
        pulse: true,
        tooltip:
          wsConnectionState === "connecting"
            ? "SSH 数据通道连接中…"
            : "SSH 数据通道重连中…",
      };
    }
    if (wsConnectionState === "connected") {
      return {
        color: "var(--success)",
        textColor: "var(--text-muted)",
        label: "Live",
        pulse: false,
        tooltip: "/ws/ssh 数据通道已连接",
      };
    }
    return {
      color: "var(--text-muted)",
      textColor: "var(--text-muted)",
      label: "空闲",
      pulse: false,
      tooltip: "/ws/ssh 通道待命",
    };
  }, [wsConnectionState]);

  if (workspaceMode === "home" || !activeHost) {
    return (
      <button
        type="button"
        onClick={() => setWorkspaceMode("home")}
        data-testid="ssh-titlebar-home-pill"
        className="app-no-drag cds-icon-press navis-elevated-hover flex h-7 items-center gap-2 rounded-lg border px-2.5 text-[12px]"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-machined)",
          boxShadow: "var(--specular-top)",
          color: "var(--text-primary)",
        }}
        title="SSH 连接中心"
      >
        <NavisIcon
          icon={SquareTerminal}
          scale="sm"
          style={{ color: "var(--ws-ssh)" }}
        />
        <span className="font-semibold">SSH 连接中心</span>
      </button>
    );
  }

  const accent = resolveOpsAccent(activeHost);
  const envTag = getEnvTag(activeHost);
  const latency =
    latenciesByHostId[activeHost.id]?.latencyMs ?? activeHost.latencyMs;

  return (
    <div className="app-no-drag flex min-w-0 items-center gap-2">
      <div
        className="flex h-7 max-w-[440px] items-center overflow-hidden rounded-lg border text-[12px]"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-machined)",
          boxShadow: "var(--specular-top)",
          color: "var(--text-primary)",
        }}
      >
        <button
          ref={triggerRef}
          type="button"
          onClick={() => {
            setSwitcherOpen((v) => !v);
            setQuery("");
          }}
          data-testid="ssh-titlebar-host-btn"
          aria-expanded={switcherOpen}
          aria-haspopup="listbox"
          className="cds-icon-press navis-row-hover flex h-full min-w-0 cursor-pointer items-center gap-1.5 px-2.5"
          title="快速切换 SSH 主机"
        >
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: accent }}
          />
          <span className="truncate font-medium">{activeHost.title}</span>
          {envTag && (
            <span
              data-testid="ssh-titlebar-env-tag"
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
          <ChevronDown
            className={cn(
              "size-3 shrink-0 transition-transform duration-150",
              switcherOpen && "rotate-180",
            )}
            style={{ color: "var(--text-muted)" }}
          />
        </button>

        {latency !== null && latency !== undefined && (
          <>
            <span
              className="h-3.5 w-px shrink-0"
              style={{ backgroundColor: "var(--border-hairline)" }}
            />
            <span
              className="shrink-0 px-2 font-mono text-[10.5px] tabular-nums"
              style={{ color: "var(--text-muted)" }}
            >
              {Math.round(latency)}ms
            </span>
          </>
        )}

        <Popover
          open={switcherOpen}
          onOpenChange={setSwitcherOpen}
          anchorRef={triggerRef}
          align="start"
          side="bottom"
          ariaLabel="快速切换 SSH 主机"
          className="w-72 p-1.5"
        >
          {hosts.length > 6 && (
            <div className="mb-1.5 px-1">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索主机别名或地址…"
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
            className="flex max-h-64 flex-col gap-0.5 overflow-y-auto"
          >
            {filteredHosts.map((h) => {
              const selected = h.id === activeHost.id;
              const hAccent = resolveOpsAccent(h);
              return (
                <button
                  key={h.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    openHostTerminal(h.id);
                    setSwitcherOpen(false);
                  }}
                  className="navis-row-hover flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px]"
                  style={{
                    backgroundColor: selected ? "var(--bg-active)" : undefined,
                    color: "var(--text-primary)",
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="size-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: hAccent }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {h.title}
                      </span>
                      <span
                        className="block truncate font-mono text-[10.5px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {h.username}@{h.host}:{h.port}
                      </span>
                    </span>
                  </span>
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

      <Tooltip content={wsIndicator.tooltip} side="bottom">
        <span
          data-testid="ssh-titlebar-ws-indicator"
          className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium select-none"
          style={{ color: wsIndicator.textColor }}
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
  );
}

export function SshTitleBarRight() {
  const workspaceMode = useSshStore((s) => s.workspaceMode);
  const openTabs = useSshStore((s) => s.openTabs);
  const activeTabId = useSshStore((s) => s.activeTabId);
  const setWorkspaceMode = useSshStore((s) => s.setWorkspaceMode);

  const pendingApprovals = useAppStore((s) => s.pendingApprovals);
  const decideApproval = useAppStore((s) => s.decideApproval);
  const activeView = useAppStore((s) => s.activeView);
  const arbiter = useApprovalArbiter();

  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const approvalsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const prevActiveViewRef = useRef(activeView);

  useEffect(() => {
    const leftSsh = prevActiveViewRef.current === "ssh" && activeView !== "ssh";
    prevActiveViewRef.current = activeView;
    if (leftSsh || pendingApprovals.length === 0) {
      setApprovalsOpen(false);
    }
  }, [activeView, pendingApprovals.length]);

  const activeHostId =
    openTabs.find((t) => t.tabId === activeTabId)?.hostId ??
    openTabs[0]?.hostId;
  const isApprovalsOpen = pendingApprovals.length > 0 && approvalsOpen;
  const hasDestructiveApproval = pendingApprovals.some(
    (a) => a.riskLevel === "destructive" || a.riskLevel === "high",
  );

  useEffect(() => {
    arbiter?.setApprovalDrawerOpen("ssh", isApprovalsOpen);
    return () => {
      arbiter?.setApprovalDrawerOpen("ssh", false);
    };
  }, [arbiter, isApprovalsOpen]);

  return (
    <>
      {pendingApprovals.length > 0 && (
        <>
          <button
            ref={approvalsTriggerRef}
            type="button"
            onClick={() => setApprovalsOpen((v) => !v)}
            data-testid="ssh-titlebar-approvals-btn"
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
            title="查看并处理待审批的 AI SSH MCP 操作"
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
            onOpenChange={setApprovalsOpen}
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
            ariaLabel="待审批 SSH MCP 操作"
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
                  data-testid="ssh-approval-drawer-close-btn"
                  onClick={() => setApprovalsOpen(false)}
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
                      ? void decideApproval(id, decision, reason, updatedInput)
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
        onClick={() => openSshAuditPanel(activeHostId)}
        data-testid="ssh-titlebar-audit-btn"
        className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
        title="查看 SSH UI 与 AI MCP 统一审计日志"
        aria-label="SSH 审计日志"
      >
        <ScrollText className="size-3.5" />
        <span>审计</span>
      </button>

      <button
        type="button"
        onClick={() => {
          const ids = Array.from(new Set(openTabs.map((t) => t.hostId)));
          openConcurrentWorkspace(ids);
        }}
        data-testid="ssh-titlebar-concurrent-btn"
        className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
        title="打开多主机并发终端会话"
        aria-label="并发会话"
      >
        <LayoutGrid className="size-3.5" />
        <span>并发会话</span>
      </button>

      <button
        type="button"
        onClick={() => setWorkspaceMode("home")}
        data-testid="ssh-titlebar-home-btn"
        data-active={workspaceMode === "home"}
        className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
        title="返回 SSH 连接中心"
        aria-label="连接中心"
      >
        <Home className="size-3.5" />
        <span>连接中心</span>
      </button>

      <button
        type="button"
        onClick={() => openCredentialsDialog("identities")}
        data-testid="ssh-titlebar-credentials-btn"
        className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
        title="管理 SSH 凭据库与 known_hosts"
        aria-label="凭据库"
      >
        <KeyRound className="size-3.5" />
        <span>凭据库</span>
      </button>

      {workspaceMode === "workspace" && (
        <button
          type="button"
          onClick={() => requestSshSplitRight()}
          data-testid="ssh-titlebar-split-btn"
          className="cds-ghost-btn cds-icon-press flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium"
          title="向右分屏新终端 (Ctrl+\)"
          aria-label="向右分屏"
        >
          <Columns2 className="size-3.5" />
          <span>分屏</span>
        </button>
      )}
    </>
  );
}

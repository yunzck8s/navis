import {
  Clock,
  Flame,
  Home,
  LayoutGrid,
  Plus,
  Server,
  Star,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useMemo } from "react";
import { isProdEnv } from "../../lib/opsTheme";
import { type SshQuickView, useSshStore } from "../../store/useSshStore";
import { SshFolderTree } from "./SshFolderTree";
import { SshLocalShellPicker } from "./SshLocalShellPicker";
import { disposeSshTerminalSession } from "./SshTerminalPane";
import { openConcurrentWorkspace, openCreateHostModal } from "./sshUiEvents";

export function SshNavigator() {
  const hosts = useSshStore((s) => s.hosts);
  const quickView = useSshStore((s) => s.quickView);
  const selectedGroupId = useSshStore((s) => s.selectedGroupId);
  const workspaceMode = useSshStore((s) => s.workspaceMode);
  const openTabs = useSshStore((s) => s.openTabs);
  const activeTabId = useSshStore((s) => s.activeTabId);

  const bootstrap = useSshStore((s) => s.bootstrap);
  const setQuickView = useSshStore((s) => s.setQuickView);
  const setSelectedGroupId = useSshStore((s) => s.setSelectedGroupId);
  const setWorkspaceMode = useSshStore((s) => s.setWorkspaceMode);
  const setActiveTab = useSshStore((s) => s.setActiveTab);
  const closeTab = useSshStore((s) => s.closeTab);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const counts = useMemo(() => {
    let favorites = 0;
    let recent = 0;
    let frequent = 0;
    const byGroup = new Map<string, number>();
    for (const h of hosts) {
      if (h.favorite) favorites += 1;
      if (h.lastConnectedAt) recent += 1;
      if (h.connectCount > 0) frequent += 1;
      if (h.groupId) {
        byGroup.set(h.groupId, (byGroup.get(h.groupId) ?? 0) + 1);
      }
    }
    return { all: hosts.length, favorites, recent, frequent, byGroup };
  }, [hosts]);

  const quickViews: Array<{
    id: SshQuickView;
    label: string;
    count: number;
    icon: typeof Server;
  }> = [
    { id: "all", label: "全部主机", count: counts.all, icon: Server },
    { id: "favorites", label: "收藏", count: counts.favorites, icon: Star },
    { id: "recent", label: "最近连接", count: counts.recent, icon: Clock },
    { id: "frequent", label: "10 日常用", count: counts.frequent, icon: Flame },
  ];

  return (
    <div
      data-testid="ssh-navigator"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Top Primary Actions */}
      <div className="space-y-1 px-2.5 pt-1.5 pb-2.5">
        <button
          type="button"
          onClick={() => openCreateHostModal({ groupId: selectedGroupId })}
          data-testid="ssh-nav-create-host-btn"
          className="cds-ghost-btn group flex w-full cursor-pointer items-center justify-between rounded-xl px-2.5 py-2 text-[13px] font-medium"
          style={{
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
            boxShadow:
              "inset 0 0 0 1px var(--border-hairline), var(--specular-top)",
          }}
        >
          <span className="flex items-center gap-2.5">
            <span
              className="flex size-5 items-center justify-center rounded-md text-white"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Plus className="size-3.5" />
            </span>
            <span>新建主机</span>
          </span>
        </button>

        <button
          type="button"
          onClick={() => setWorkspaceMode("home")}
          data-testid="ssh-nav-home-btn"
          className="navis-row-hover flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[12.5px]"
          style={
            workspaceMode === "home" && selectedGroupId === null
              ? {
                  backgroundColor: "var(--bg-active)",
                  color: "var(--text-primary)",
                  fontWeight: 500,
                }
              : { color: "var(--text-secondary)" }
          }
        >
          <span className="flex items-center gap-2">
            <Home className="size-3.5 shrink-0" />
            <span>连接中心 (Home)</span>
          </span>
          <span
            className="font-mono text-[10.5px] tabular-nums"
            style={{ color: "var(--text-muted)" }}
          >
            {counts.all}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            const ids = Array.from(new Set(openTabs.map((t) => t.hostId)));
            openConcurrentWorkspace(ids);
          }}
          data-testid="ssh-nav-concurrent-btn"
          className="navis-row-hover flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[12.5px]"
          style={{ color: "var(--text-secondary)" }}
        >
          <span className="flex items-center gap-2">
            <LayoutGrid className="size-3.5 shrink-0" />
            <span>多主机并发会话</span>
          </span>
        </button>

        <SshLocalShellPicker
          variant="sidebar"
          testId="ssh-nav-local-terminal-btn"
        />
      </div>

      {/* Scrollable Quick Views, Folder Tree & Active Sessions */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2.5 pb-3">
        <div>
          <div
            className="px-2 pb-1 text-[11px] font-medium"
            style={{ color: "var(--text-muted)" }}
          >
            快捷视图
          </div>
          <div className="space-y-0.5">
            {quickViews.map((item) => {
              const Icon = item.icon;
              const active =
                workspaceMode === "home" &&
                selectedGroupId === null &&
                quickView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSelectedGroupId(null);
                    setQuickView(item.id);
                    setWorkspaceMode("home");
                  }}
                  className="navis-row-hover flex h-7 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-[12.5px]"
                  style={
                    active
                      ? {
                          backgroundColor: "var(--bg-active)",
                          color: "var(--text-primary)",
                          fontWeight: 500,
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  <Icon className="size-3.5 shrink-0 opacity-80" />
                  <span className="min-w-0 flex-1 truncate text-left">
                    {item.label}
                  </span>
                  <span
                    className="font-mono text-[10.5px] tabular-nums"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <SshFolderTree hostCountByGroup={counts.byGroup} />

        <div>
          <div className="flex items-center justify-between px-2 pb-1">
            <span
              className="text-[11px] font-medium"
              style={{ color: "var(--text-muted)" }}
            >
              活跃会话
            </span>
            {openTabs.length > 0 && (
              <span
                className="font-mono text-[10.5px] tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                {openTabs.length}
              </span>
            )}
          </div>

          {openTabs.length === 0 ? (
            <div
              className="px-2 py-1.5 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              暂无打开的 SSH 终端
            </div>
          ) : (
            <div className="space-y-0.5">
              {openTabs.map((tab) => {
                const host = hosts.find((h) => h.id === tab.hostId);
                const prod = host ? isProdEnv(host) : false;
                const isActive =
                  workspaceMode === "workspace" && activeTabId === tab.tabId;
                const dotColor =
                  tab.status === "connected"
                    ? "var(--success)"
                    : tab.status === "connecting" ||
                        tab.status === "reconnecting"
                      ? "var(--warning)"
                      : tab.status === "error"
                        ? "var(--danger)"
                        : "var(--text-muted)";
                const isTransitional =
                  tab.status === "connecting" || tab.status === "reconnecting";

                return (
                  <div
                    key={tab.tabId}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setActiveTab(tab.tabId);
                      setWorkspaceMode("workspace");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setActiveTab(tab.tabId);
                        setWorkspaceMode("workspace");
                      }
                    }}
                    className="navis-row-hover group flex h-7 cursor-pointer items-center gap-2 rounded-lg px-2 text-[12px]"
                    style={
                      isActive
                        ? {
                            backgroundColor: "var(--bg-active)",
                            color: "var(--text-primary)",
                            fontWeight: 500,
                          }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    <span className="relative flex size-2 shrink-0 items-center justify-center">
                      {isTransitional && (
                        <span
                          className="cds-working-halo absolute inset-0 rounded-full"
                          style={{ backgroundColor: dotColor }}
                        />
                      )}
                      <span
                        className="size-1.5 rounded-full"
                        style={{ backgroundColor: dotColor }}
                      />
                    </span>
                    <Terminal className="size-3 shrink-0 opacity-70" />
                    <span className="min-w-0 flex-1 truncate">{tab.title}</span>
                    {prod && (
                      <span
                        className="shrink-0 rounded px-1 py-0.2 text-[9.5px] font-semibold"
                        style={{
                          backgroundColor: "var(--danger-soft)",
                          color: "var(--danger)",
                        }}
                      >
                        PROD
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        disposeSshTerminalSession(tab.tabId);
                        closeTab(tab.tabId);
                      }}
                      className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded opacity-0 hover:bg-[var(--bg-hover)] group-hover:opacity-100"
                      style={{ color: "var(--text-muted)" }}
                      title="关闭终端会话"
                      aria-label={`关闭会话 ${tab.title}`}
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

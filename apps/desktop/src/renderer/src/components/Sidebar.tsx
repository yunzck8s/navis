import {
  Blocks,
  CalendarClock,
  Hexagon,
  Moon,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
} from "lucide-react";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { K8sNavigator } from "./k8s/K8sNavigator";
import { SshNavigator } from "./ssh/SshNavigator";

export function Sidebar() {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const sessions = useAppStore((s) => s.sessions);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const createSession = useAppStore((s) => s.createSession);
  const selectSession = useAppStore((s) => s.selectSession);
  const deleteSession = useAppStore((s) => s.deleteSession);
  const openCommandPalette = useAppStore((s) => s.openCommandPalette);
  const openSettings = useAppStore((s) => s.openSettings);
  const prewarmSettings = useAppStore((s) => s.prewarmSettings);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const platformInfo = useAppStore((s) => s.platformInfo);

  if (!sidebarOpen) {
    return null;
  }

  const isMac = platformInfo?.platform === "darwin";

  return (
    <aside
      data-testid="app-sidebar"
      className="cds-slide-in-start flex h-full w-[256px] shrink-0 flex-col border-r"
      style={{
        backgroundColor: "var(--bg-sidebar)",
        borderColor: "var(--border-hairline)",
      }}
    >
      {/* Top-left Claude Desktop–style workspace switcher + Navis brand + collapse trigger */}
      <div
        className={cn(
          "app-drag-region flex h-11 shrink-0 items-center justify-between px-2.5",
          isMac && "pl-16",
        )}
      >
        <div className="app-no-drag flex items-center gap-1.5">
          <div
            data-testid="workspace-mode-switcher"
            className="inline-flex items-center gap-0.5 rounded-xl p-0.5"
            style={{
              backgroundColor: "color-mix(in srgb, var(--bg-canvas) 55%, transparent)",
              boxShadow: "inset 0 0 0 1px var(--border-hairline)",
            }}
          >
            <button
              type="button"
              onClick={() => setActiveView("cowork")}
              data-testid="nav-mode-cowork"
              className="cds-ghost-btn flex size-7 items-center justify-center rounded-[9px]"
              style={
                activeView !== "k8s" && activeView !== "ssh"
                  ? {
                      backgroundColor: "var(--bg-elevated)",
                      color: "var(--claude)",
                      boxShadow:
                        "0 1px 2px rgba(0,0,0,0.14), var(--specular-top)",
                    }
                  : { color: "var(--text-muted)" }
              }
              title={
                activeView !== "k8s" && activeView !== "ssh"
                  ? "Cowork AI 协作（当前）"
                  : "Cowork AI 协作"
              }
              aria-label="Cowork AI 协作"
            >
              <Sparkles className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setActiveView("k8s")}
              data-testid="nav-mode-k8s"
              className="cds-ghost-btn flex size-7 items-center justify-center rounded-[9px]"
              style={
                activeView === "k8s"
                  ? {
                      backgroundColor: "var(--bg-elevated)",
                      color: "var(--accent)",
                      boxShadow:
                        "0 1px 2px rgba(0,0,0,0.14), var(--specular-top)",
                    }
                  : { color: "var(--text-muted)" }
              }
              title={activeView === "k8s" ? "K8s 多集群管理（当前）" : "K8s 多集群管理"}
              aria-label="K8s 多集群管理"
            >
              <Hexagon className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setActiveView("ssh")}
              data-testid="nav-mode-ssh"
              className="cds-ghost-btn flex size-7 items-center justify-center rounded-[9px]"
              style={
                activeView === "ssh"
                  ? {
                      backgroundColor: "var(--bg-elevated)",
                      color: "var(--accent)",
                      boxShadow:
                        "0 1px 2px rgba(0,0,0,0.14), var(--specular-top)",
                    }
                  : { color: "var(--text-muted)" }
              }
              title={
                activeView === "ssh"
                  ? "Linux SSH / SFTP 运维（当前）"
                  : "Linux SSH / SFTP 运维"
              }
              aria-label="Linux SSH / SFTP 运维"
            >
              <Terminal className="size-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setActiveView("cowork")}
            className="rounded-md px-1 py-0.5 text-[13.5px] font-semibold tracking-tight transition-opacity hover:opacity-85"
            style={{ color: "var(--text-primary)" }}
          >
            Navis
          </button>
        </div>

        <button
          type="button"
          onClick={toggleSidebar}
          data-testid="collapse-sidebar-btn"
          className="app-no-drag df-sidebar-hover-reveal cds-icon-press flex size-7 items-center justify-center rounded-lg hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-muted)" }}
          title="收起侧边栏 (Ctrl+B)"
          aria-label="收起侧边栏"
        >
          <PanelLeftClose className="size-4" />
        </button>
      </div>

      {activeView === "k8s" ? (
        <K8sNavigator />
      ) : activeView === "ssh" ? (
        <SshNavigator />
      ) : (
        <>
          {/* Machined primary action + borderless secondary navigation */}
          <nav className="space-y-0.5 px-2.5 pt-1.5 pb-3" aria-label="主导航">
        <button
          type="button"
          onClick={() => void createSession()}
          data-testid="new-session-btn"
          className="cds-ghost-btn group mb-1.5 flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-[13px] font-medium"
          style={{
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
            boxShadow: "inset 0 0 0 1px var(--border-hairline), var(--specular-top)",
          }}
        >
          <span className="flex items-center gap-2.5">
            <span
              className="flex size-5 items-center justify-center rounded-md text-white"
              style={{ backgroundColor: "var(--claude)" }}
            >
              <Plus className="size-3.5" />
            </span>
            <span>新任务</span>
          </span>
          <span
            className="text-[11px] opacity-0 transition-opacity group-hover:opacity-100"
            style={{ color: "var(--text-muted)" }}
          >
            Ctrl+N
          </span>
        </button>

        <button
          type="button"
          onClick={openCommandPalette}
          data-testid="open-search-btn"
          className="df-sidebar-hover-reveal cds-ghost-btn group flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px]"
          style={{ color: "var(--text-secondary)" }}
        >
          <span className="flex items-center gap-2.5">
            <Search className="size-4 shrink-0" />
            <span>搜索</span>
          </span>
          <span
            className="text-[11px] opacity-70"
            style={{ color: "var(--text-muted)" }}
          >
            Ctrl+K
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveView("skills-mcp")}
          data-testid="nav-skills-mcp"
          className="df-sidebar-hover-reveal cds-ghost-btn flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px]"
          style={
            activeView === "skills-mcp"
              ? {
                  backgroundColor: "var(--bg-active)",
                  color: "var(--text-primary)",
                  fontWeight: 500,
                  opacity: 1,
                }
              : { color: "var(--text-secondary)" }
          }
        >
          <Blocks className="size-4 shrink-0" />
          <span>技能与工具</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveView("schedules")}
          data-testid="nav-schedules"
          className="df-sidebar-hover-reveal cds-ghost-btn flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px]"
          style={
            activeView === "schedules"
              ? {
                  backgroundColor: "var(--bg-active)",
                  color: "var(--text-primary)",
                  fontWeight: 500,
                  opacity: 1,
                }
              : { color: "var(--text-secondary)" }
          }
        >
          <CalendarClock className="size-4 shrink-0" />
          <span>定时任务</span>
        </button>
      </nav>

      {/* Recents — minimalist single-line list without box borders */}
      <div className="flex min-h-0 flex-1 flex-col px-2.5">
        <div
          className="px-2.5 pb-1.5 text-[11px] font-medium"
          style={{ color: "var(--text-muted)" }}
        >
          最近任务
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          {sessions.length === 0 ? (
            <div
              className="px-2.5 py-3 text-[12px]"
              style={{ color: "var(--text-muted)" }}
            >
              暂无历史任务
            </div>
          ) : (
            <div className="space-y-0.5">
              {sessions.map((sess) => {
                const active =
                  activeView === "cowork" && sess.id === activeSessionId;
                const isRunning = sess.status === "running";
                const needsAttention =
                  sess.status === "waiting_approval" ||
                  sess.status === "waiting_dialog" ||
                  sess.pendingApprovals > 0;

                return (
                  <div
                    key={sess.id}
                    onClick={() => void selectSession(sess.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void selectSession(sess.id);
                      }
                    }}
                    className="navis-row-hover group flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-[13px]"
                    style={
                      active
                        ? {
                            backgroundColor: "var(--bg-active)",
                            color: "var(--text-primary)",
                            fontWeight: 500,
                          }
                        : { color: "var(--text-secondary)" }
                    }
                    title={sess.title}
                  >
                    {isRunning && (
                      <span className="relative flex size-2.5 shrink-0 items-center justify-center">
                        <span
                          className="cds-working-halo absolute inset-0 rounded-full"
                          style={{ backgroundColor: "var(--accent)" }}
                        />
                        <span
                          className="size-1.5 rounded-full"
                          style={{ backgroundColor: "var(--accent)" }}
                          aria-label="运行中"
                        />
                      </span>
                    )}
                    {!isRunning && needsAttention && (
                      <span className="relative flex size-2.5 shrink-0 items-center justify-center">
                        <span
                          className="cds-working-halo absolute inset-0 rounded-full"
                          style={{ backgroundColor: "var(--warning)" }}
                        />
                        <span
                          className="size-1.5 rounded-full"
                          style={{ backgroundColor: "var(--warning)" }}
                          aria-label="待审批"
                        />
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {sess.title === "New Cowork Session"
                        ? "新任务"
                        : sess.title}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteSession(sess.id);
                      }}
                      className="flex size-5 shrink-0 items-center justify-center rounded opacity-0 transition-opacity hover:bg-black/10 group-hover:opacity-100 dark:hover:bg-white/10"
                      style={{ color: "var(--text-muted)" }}
                      title="删除任务"
                      aria-label={`删除任务 ${sess.title}`}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
        </>
      )}

      {/* Footer: Settings (with Hover-Ahead Prewarm) + Theme toggle + understated roadmap hint */}
      <div
        className="shrink-0 space-y-1 border-t px-2.5 py-2.5"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            onMouseEnter={() => prewarmSettings()}
            onFocus={() => prewarmSettings()}
            onClick={() => openSettings("models")}
            data-testid="open-settings-btn"
            className="cds-ghost-btn flex flex-1 items-center justify-between rounded-lg px-2.5 py-2 text-[13px]"
            style={{ color: "var(--text-secondary)" }}
          >
            <span className="flex items-center gap-2.5">
              <Settings className="size-4 shrink-0" />
              <span>设置</span>
            </span>
            <span
              className="df-sidebar-hover-reveal font-mono text-[10.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              Ctrl+,
            </span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            data-testid="toggle-theme-btn"
            className="cds-ghost-btn cds-icon-press flex size-8 shrink-0 items-center justify-center rounded-lg"
            style={{ color: "var(--text-secondary)" }}
            title={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
            aria-label={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
          >
            {theme === "dark" ? (
              <Sun className="size-4" />
            ) : (
              <Moon className="size-4" />
            )}
          </button>
        </div>
      </div>
    </aside>
  );
}

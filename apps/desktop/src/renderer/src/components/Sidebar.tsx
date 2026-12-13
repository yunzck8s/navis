import {
  Blocks,
  CalendarClock,
  Moon,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import { NavisLogo } from "./NavisLogo";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";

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
      className="flex h-full w-[252px] shrink-0 flex-col border-r"
      style={{
        backgroundColor: "var(--bg-sidebar)",
        borderColor: "var(--border-subtle)",
      }}
    >
      {/* Brand header (aligned with 44px titlebar drag region) */}
      <div
        className={cn(
          "app-drag-region flex h-11 shrink-0 items-center justify-between px-3",
          isMac && "pl-16",
        )}
      >
        <button
          type="button"
          onClick={() => setActiveView("cowork")}
          className="app-no-drag flex items-center gap-2 rounded-lg px-1 py-1 text-left transition-opacity hover:opacity-85"
        >
          <NavisLogo size="sm" />
          <span
            className="text-[14px] font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            Navis
          </span>
        </button>

        <button
          type="button"
          onClick={toggleSidebar}
          data-testid="collapse-sidebar-btn"
          className="app-no-drag navis-row-hover flex size-7 items-center justify-center rounded-md"
          style={{ color: "var(--text-muted)" }}
          title="收起侧边栏 (Ctrl+B)"
          aria-label="收起侧边栏"
        >
          <PanelLeftClose className="size-4" />
        </button>
      </div>

      {/* Lightweight borderless primary navigation */}
      <nav className="space-y-0.5 px-2.5 pt-1 pb-3" aria-label="主导航">
        <button
          type="button"
          onClick={() => void createSession()}
          data-testid="new-session-btn"
          className="navis-row-hover group flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium"
          style={{ color: "var(--text-primary)" }}
        >
          <span className="flex items-center gap-2.5">
            <span
              className="flex size-5 items-center justify-center rounded-md"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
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
          className="navis-row-hover group flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-[13px]"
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
          className="navis-row-hover flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
          style={
            activeView === "skills-mcp"
              ? {
                  backgroundColor: "var(--bg-active)",
                  color: "var(--text-primary)",
                  fontWeight: 500,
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
          className="navis-row-hover flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
          style={
            activeView === "schedules"
              ? {
                  backgroundColor: "var(--bg-active)",
                  color: "var(--text-primary)",
                  fontWeight: 500,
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
                      <span
                        className="size-1.5 shrink-0 animate-pulse rounded-full"
                        style={{ backgroundColor: "var(--accent)" }}
                        aria-label="运行中"
                      />
                    )}
                    {!isRunning && needsAttention && (
                      <span
                        className="size-1.5 shrink-0 animate-pulse rounded-full"
                        style={{ backgroundColor: "var(--warning)" }}
                        aria-label="待审批"
                      />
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

      {/* Footer: Settings + Theme toggle + understated roadmap hint */}
      <div
        className="shrink-0 space-y-1 border-t px-2.5 py-2.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => openSettings("models")}
            data-testid="open-settings-btn"
            className="navis-row-hover flex flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
            style={{ color: "var(--text-secondary)" }}
          >
            <Settings className="size-4 shrink-0" />
            <span>设置</span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            data-testid="toggle-theme-btn"
            className="navis-row-hover flex size-8 shrink-0 items-center justify-center rounded-lg"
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

        <div
          className="px-2.5 pt-0.5 text-[11px]"
          style={{ color: "var(--text-muted)", opacity: 0.72 }}
        >
          K8s · SSH（即将推出）
        </div>
      </div>
    </aside>
  );
}

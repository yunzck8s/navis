import {
  Blocks,
  Brain,
  CalendarClock,
  Compass,
  Hexagon,
  Moon,
  PanelLeftClose,
  Pencil,
  Plus,
  Search,
  Settings,
  SquareTerminal,
  Sun,
  Trash2,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";
import { MOTION_SPRING, MOTION_TRANSITION } from "../lib/motion/presets";
import { getNavisApi } from "../lib/navisClient";
import { formatShortcutForDisplay } from "../lib/shortcuts";
import { cn } from "../lib/utils";
import { type NavView, useAppStore } from "../store/useAppStore";
import { AppUpdateControl } from "./AppUpdateControl";
import { K8sNavigator } from "./k8s/K8sNavigator";
import { SshNavigator } from "./ssh/SshNavigator";
import { SplitHandle } from "./ui";
import { NavisIcon } from "./ui/NavisIcon";

const supportsExitPresence =
  typeof Element !== "undefined" &&
  typeof Element.prototype.animate === "function";

export const SIDEBAR_DEFAULT_WIDTHS = {
  cowork: 248,
  k8s: 280,
  ssh: 260,
} as const;

export const SIDEBAR_MIN_WIDTH = 220;
export const SIDEBAR_MAX_WIDTH = 320;
export const SIDEBAR_SNAP_COLLAPSE_THRESHOLD = 140;

type WorkspaceGroup = "cowork" | "k8s" | "ssh";

function resolveWorkspaceGroup(view: NavView): WorkspaceGroup {
  if (view === "k8s") return "k8s";
  if (view === "ssh") return "ssh";
  return "cowork";
}

const WORKSPACE_MODES = [
  {
    id: "cowork" as const,
    label: "Cowork",
    ariaLabel: "Cowork AI 协作",
    icon: Compass,
    colorVar: "var(--ws-cowork)",
    shortcut: "Mod+1",
  },
  {
    id: "k8s" as const,
    label: "K8s",
    ariaLabel: "K8s 多集群管理",
    icon: Hexagon,
    colorVar: "var(--ws-k8s)",
    shortcut: "Mod+2",
  },
  {
    id: "ssh" as const,
    label: "SSH",
    ariaLabel: "Linux SSH / SFTP 运维",
    icon: SquareTerminal,
    colorVar: "var(--ws-ssh)",
    shortcut: "Mod+3",
  },
] as const;

/**
 * Adaptive 3-workspace Activity Switcher shared across expanded Sidebar and
 * collapsed TitleBar via Motion `layoutId="navis-workspace-pill"`.
 */
export function WorkspaceActivitySwitcher({
  variant = "sidebar",
}: {
  variant?: "sidebar" | "titlebar";
}) {
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const sessions = useAppStore((s) => s.sessions);
  const background = useAppStore((s) => s.backgroundSessions);
  const pendingApprovals = useAppStore((s) => s.pendingApprovals);

  const activeGroup = resolveWorkspaceGroup(activeView);
  const hasCoworkRunning =
    sessions.some((s) => s.status === "running") || background.size > 0;
  const pendingCount = pendingApprovals.length;
  const hasDestructiveApproval = pendingApprovals.some(
    (a) => a.riskLevel === "destructive" || a.riskLevel === "high",
  );
  const isTitleBar = variant === "titlebar";

  return (
    <nav
      aria-label="工作区切换"
      data-testid="workspace-mode-switcher"
      data-switcher-host={variant}
      className={cn(
        "app-no-drag inline-flex items-center gap-0.5 select-none",
        isTitleBar
          ? "h-7 rounded-[9px] p-0.5"
          : "h-8 rounded-[10px] p-0.5",
      )}
      style={{
        backgroundColor: "var(--bg-hover)",
        boxShadow: "inset 0 0 0 1px var(--border-hairline)",
      }}
    >
      {WORKSPACE_MODES.map((mode) => {
        const isActive = activeGroup === mode.id;
        const shortcutHint = formatShortcutForDisplay(mode.shortcut);
        const showCoworkApprovals =
          mode.id === "cowork" && activeGroup !== "cowork" && pendingCount > 0;
        const showCoworkRunningDot =
          mode.id === "cowork" &&
          activeGroup !== "cowork" &&
          !showCoworkApprovals &&
          hasCoworkRunning;

        return (
          <button
            key={mode.id}
            type="button"
            onClick={() => setActiveView(mode.id)}
            data-testid={`nav-mode-${mode.id}`}
            data-active={isActive ? "true" : "false"}
            aria-pressed={isActive}
            aria-label={mode.ariaLabel}
            title={`${mode.ariaLabel}${isActive ? "（当前）" : ""} · ${shortcutHint}`}
            className={cn(
              "relative z-10 inline-flex cursor-pointer items-center justify-center rounded-lg font-medium whitespace-nowrap transition-colors duration-120 active:scale-[0.97]",
              isTitleBar
                ? "h-6 gap-1 px-2 text-[11.5px]"
                : "h-7 flex-1 gap-1 px-2 text-[11.5px]",
            )}
            style={{
              color: isActive ? "var(--ink-primary)" : "var(--ink-tertiary)",
            }}
          >
            {isActive && (
              <motion.span
                layoutId="navis-workspace-pill"
                transition={MOTION_SPRING.snappy}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 -z-10 rounded-lg"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  boxShadow:
                    "0 1px 2px rgba(0, 0, 0, 0.10), inset 0 0 0 1px var(--border-subtle), var(--specular-top)",
                }}
              />
            )}
            <NavisIcon
              icon={mode.icon}
              scale="sm"
              style={{
                color: isActive ? mode.colorVar : "currentColor",
              }}
            />
            {(!isTitleBar || isActive) && (
              <span className="leading-none">{mode.label}</span>
            )}
            {showCoworkApprovals && (
              <span
                data-testid="nav-cowork-approval-badge"
                className="ml-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9.5px] font-semibold tabular-nums"
                style={{
                  backgroundColor: hasDestructiveApproval
                    ? "var(--sem-danger-solid)"
                    : "var(--sem-warning-solid)",
                  color: "var(--ink-on-accent)",
                }}
              >
                {pendingCount}
              </span>
            )}
            {showCoworkRunningDot && (
              <span
                aria-label="后台任务运行中"
                className="relative ml-0.5 inline-flex size-1.5"
              >
                <span
                  className="cds-working-halo absolute inset-0 rounded-full"
                  style={{ backgroundColor: "var(--sem-info)" }}
                />
                <span
                  className="relative size-1.5 rounded-full"
                  style={{ backgroundColor: "var(--sem-info)" }}
                />
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

export function Sidebar() {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [widthsByGroup, setWidthsByGroup] = useState<
    Record<WorkspaceGroup, number>
  >(() => ({
    cowork: SIDEBAR_DEFAULT_WIDTHS.cowork,
    k8s: SIDEBAR_DEFAULT_WIDTHS.k8s,
    ssh: SIDEBAR_DEFAULT_WIDTHS.ssh,
  }));
  const [dragging, setDragging] = useState(false);
  const [snapCollapsing, setSnapCollapsing] = useState(false);
  const [resetAnimating, setResetAnimating] = useState(false);
  const rawDragWidthRef = useRef<number>(SIDEBAR_DEFAULT_WIDTHS.cowork);

  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const sessions = useAppStore((s) => s.sessions);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const unread = useAppStore((s) => s.unreadSessions);
  const background = useAppStore((s) => s.backgroundSessions);
  const startNewTask = useAppStore((s) => s.startNewTask);
  const selectSession = useAppStore((s) => s.selectSession);
  const deleteSession = useAppStore((s) => s.deleteSession);
  const openCommandPalette = useAppStore((s) => s.openCommandPalette);
  const openSettings = useAppStore((s) => s.openSettings);
  const prewarmSettings = useAppStore((s) => s.prewarmSettings);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const platformInfo = useAppStore((s) => s.platformInfo);

  const workspaceGroup = resolveWorkspaceGroup(activeView);
  const currentWidth = widthsByGroup[workspaceGroup];
  const isMac = platformInfo?.platform === "darwin";

  if (!supportsExitPresence && !sidebarOpen) {
    return null;
  }

  const sidebarNode = sidebarOpen ? (
    <motion.div
      key="app-sidebar-shell"
      initial={supportsExitPresence ? { opacity: 0, x: -24 } : false}
      animate={{ opacity: snapCollapsing ? 0.55 : 1, x: 0 }}
      exit={
        supportsExitPresence
          ? { opacity: 0, x: -20, transition: MOTION_TRANSITION.exitPanel }
          : undefined
      }
      transition={MOTION_SPRING.drawer}
      className="flex h-full shrink-0"
    >
      <aside
        aria-label="主导航"
        data-testid="app-sidebar"
        data-workspace-group={workspaceGroup}
        data-sidebar-width={currentWidth}
        data-snap-collapse={snapCollapsing ? "true" : "false"}
        className="flex h-full shrink-0 flex-col overflow-hidden"
        style={{
          width: `${currentWidth}px`,
          backgroundColor: "var(--bg-chrome-sidebar)",
          transition:
            resetAnimating && !dragging
              ? "width 240ms var(--motion-ease-drawer)"
              : undefined,
        }}
      >
        {/* Top 40px header: Adaptive 3-workspace Activity Switcher + collapse trigger */}
        <div
          className={cn(
            "app-drag-region flex h-10 shrink-0 items-center justify-between gap-1.5 border-b px-2.5",
            isMac && "pl-[76px]",
          )}
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div className="min-w-0 flex-1">
            <WorkspaceActivitySwitcher variant="sidebar" />
          </div>

          <button
            type="button"
            onClick={toggleSidebar}
            data-testid="collapse-sidebar-btn"
            className="app-no-drag cds-icon-press flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--bg-hover)] active:scale-[0.96]"
            style={{ color: "var(--ink-tertiary)" }}
            title={`收起侧边栏 (${formatShortcutForDisplay("Mod+B")})`}
            aria-label="收起侧边栏"
          >
            <NavisIcon icon={PanelLeftClose} scale="md" />
          </button>
        </div>

        {activeView === "k8s" ? (
          <K8sNavigator />
        ) : activeView === "ssh" ? (
          <SshNavigator />
        ) : (
          <>
            {/* Machined primary action + borderless secondary navigation */}
            <nav className="space-y-0.5 px-2.5 pt-2 pb-3" aria-label="主导航">
              <button
                type="button"
                onClick={() => void startNewTask()}
                data-testid="new-session-btn"
                className="cds-ghost-btn group mb-1.5 flex h-8 w-full cursor-pointer items-center justify-between rounded-lg border px-2.5 text-[13px] font-medium active:scale-[0.98]"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--ink-primary)",
                  boxShadow: "var(--specular-top)",
                }}
              >
                <span className="flex items-center gap-2">
                  <span
                    className="flex size-4 items-center justify-center rounded"
                    style={{
                      backgroundColor: "var(--accent-solid)",
                      color: "var(--ink-on-accent)",
                    }}
                  >
                    <NavisIcon icon={Plus} scale="xs" />
                  </span>
                  <span>新任务</span>
                </span>
                <span
                  className="font-mono text-[10.5px] opacity-0 transition-opacity group-hover:opacity-100"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {formatShortcutForDisplay("Mod+N")}
                </span>
              </button>

              <button
                type="button"
                onClick={openCommandPalette}
                data-testid="open-search-btn"
                className="df-sidebar-hover-reveal cds-ghost-btn group flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <span className="flex items-center gap-2">
                  <NavisIcon icon={Search} scale="md" />
                  <span>搜索</span>
                </span>
                <span
                  className="font-mono text-[10.5px] opacity-75"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {formatShortcutForDisplay("Mod+K")}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveView("skills-mcp")}
                data-testid="nav-skills-mcp"
                className="df-sidebar-hover-reveal cds-ghost-btn flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px]"
                style={
                  activeView === "skills-mcp"
                    ? {
                        backgroundColor: "var(--bg-active)",
                        color: "var(--ink-primary)",
                        fontWeight: 500,
                        opacity: 1,
                      }
                    : { color: "var(--ink-secondary)" }
                }
              >
                <span className="flex items-center gap-2">
                  <NavisIcon icon={Blocks} scale="md" />
                  <span>技能与工具</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveView("memory")}
                data-testid="nav-memory"
                className="df-sidebar-hover-reveal cds-ghost-btn flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px]"
                style={
                  activeView === "memory"
                    ? {
                        backgroundColor: "var(--bg-active)",
                        color: "var(--ink-primary)",
                        fontWeight: 500,
                        opacity: 1,
                      }
                    : { color: "var(--ink-secondary)" }
                }
              >
                <span className="flex items-center gap-2">
                  <NavisIcon icon={Brain} scale="md" />
                  <span>记忆</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveView("schedules")}
                data-testid="nav-schedules"
                className="df-sidebar-hover-reveal cds-ghost-btn flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px]"
                style={
                  activeView === "schedules"
                    ? {
                        backgroundColor: "var(--bg-active)",
                        color: "var(--ink-primary)",
                        fontWeight: 500,
                        opacity: 1,
                      }
                    : { color: "var(--ink-secondary)" }
                }
              >
                <span className="flex items-center gap-2">
                  <NavisIcon icon={CalendarClock} scale="md" />
                  <span>定时任务</span>
                </span>
              </button>
            </nav>

            {/* Recents — minimalist single-line list without box borders */}
            <div className="flex min-h-0 flex-1 flex-col px-2.5">
              <div
                className="px-2.5 pb-1.5 text-[11px] font-medium"
                style={{ color: "var(--ink-tertiary)" }}
              >
                最近任务
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto pb-2">
                {sessions.length === 0 ? (
                  <div
                    className="px-2.5 py-3 text-[12px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    暂无历史任务
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {sessions.map((sess) => {
                      const active =
                        activeView === "cowork" && sess.id === activeSessionId;
                      const isRunning =
                        sess.status === "running" ||
                        (sess.status === "idle" && background.has(sess.id));
                      const needsAttention =
                        sess.status === "waiting_approval" ||
                        sess.status === "waiting_dialog" ||
                        sess.pendingApprovals > 0;

                      if (renaming === sess.id) {
                        return (
                          <input
                            key={sess.id}
                            autoFocus
                            aria-label="任务标题"
                            className="h-8 w-full rounded-lg border border-[var(--border-focus)] bg-[var(--bg-canvas)] px-2 text-[13px] outline-none"
                            style={{ color: "var(--ink-primary)" }}
                            defaultValue={sess.title}
                            maxLength={120}
                            onFocus={(e) => e.currentTarget.select()}
                            onBlur={() => setRenaming(null)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing) return;
                              if (e.key === "Escape") setRenaming(null);
                              if (e.key !== "Enter") return;
                              const title = e.currentTarget.value.trim();
                              if (title && title !== sess.title) {
                                void getNavisApi()
                                  .cowork.renameSession({
                                    sessionId: sess.id,
                                    title,
                                  })
                                  .catch((err) =>
                                    useAppStore
                                      .getState()
                                      .showToast(String(err)),
                                  );
                              }
                              setRenaming(null);
                            }}
                          />
                        );
                      }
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
                                  color: "var(--ink-primary)",
                                  fontWeight: 500,
                                }
                              : { color: "var(--ink-secondary)" }
                          }
                          title={sess.title}
                        >
                          {sess.status === "error" && (
                            <span
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: "var(--sem-danger)" }}
                              aria-label="执行失败"
                            />
                          )}
                          {!isRunning &&
                            sess.status === "idle" &&
                            unread[sess.id] && (
                              <span
                                className="size-2 shrink-0 rounded-full"
                                style={{ backgroundColor: "var(--sem-info)" }}
                                aria-label="后台已完成"
                              />
                            )}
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
                                style={{
                                  backgroundColor: "var(--sem-warning)",
                                }}
                              />
                              <span
                                className="size-1.5 rounded-full"
                                style={{
                                  backgroundColor: "var(--sem-warning)",
                                }}
                                aria-label={
                                  sess.status === "waiting_dialog"
                                    ? "等待回复"
                                    : "待审批"
                                }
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
                              setRenaming(sess.id);
                            }}
                            onKeyDown={(e) => e.stopPropagation()}
                            className="hidden size-5 shrink-0 cursor-pointer items-center justify-center rounded group-hover:flex group-focus-within:flex hover:bg-[var(--bg-hover)]"
                            style={{ color: "var(--ink-tertiary)" }}
                            aria-label={`重命名任务 ${sess.title}`}
                            title="重命名"
                          >
                            <NavisIcon icon={Pencil} scale="xs" />
                          </button>
                          <button
                            type="button"
                            onKeyDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteSession(sess.id);
                            }}
                            className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded opacity-0 transition-opacity hover:bg-[var(--bg-hover)] group-hover:opacity-100"
                            style={{ color: "var(--ink-tertiary)" }}
                            title="删除任务"
                            aria-label={`删除任务 ${sess.title}`}
                          >
                            <NavisIcon icon={Trash2} scale="xs" />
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

        {/* Footer: Settings (with Hover-Ahead Prewarm) + Theme toggle */}
        <div
          className="shrink-0 space-y-1 border-t px-2.5 py-2.5"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <AppUpdateControl sidebar />
          <div className="flex items-center gap-1">
            <button
              type="button"
              onMouseEnter={() => prewarmSettings()}
              onFocus={() => prewarmSettings()}
              onClick={() => openSettings("models")}
              data-testid="open-settings-btn"
              className="cds-ghost-btn flex flex-1 cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-[13px]"
              style={{ color: "var(--ink-secondary)" }}
            >
              <span className="flex items-center gap-2">
                <NavisIcon icon={Settings} scale="md" />
                <span>设置</span>
              </span>
              <span
                className="df-sidebar-hover-reveal font-mono text-[10.5px]"
                style={{ color: "var(--ink-tertiary)" }}
              >
                {formatShortcutForDisplay("Mod+,")}
              </span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              data-testid="toggle-theme-btn"
              className="cds-ghost-btn cds-icon-press flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg active:scale-[0.96]"
              style={{ color: "var(--ink-secondary)" }}
              title={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
              aria-label={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
            >
              {theme === "dark" ? (
                <NavisIcon icon={Sun} scale="md" />
              ) : (
                <NavisIcon icon={Moon} scale="md" />
              )}
            </button>
          </div>
        </div>
      </aside>

      {/* GPU-composited drag handle with 220–320px clamp and <140px magnetic snap-collapse */}
      <SplitHandle
        orientation="vertical"
        ariaLabel="调整侧边栏宽度"
        snapActive={snapCollapsing}
        onDragStart={() => {
          setResetAnimating(false);
          setDragging(true);
          rawDragWidthRef.current = currentWidth;
        }}
        onResizeDelta={(deltaPx) => {
          rawDragWidthRef.current += deltaPx;
          if (rawDragWidthRef.current < SIDEBAR_SNAP_COLLAPSE_THRESHOLD) {
            setSnapCollapsing(true);
            return;
          }
          setSnapCollapsing(false);
          const clamped = Math.min(
            SIDEBAR_MAX_WIDTH,
            Math.max(SIDEBAR_MIN_WIDTH, Math.round(rawDragWidthRef.current)),
          );
          setWidthsByGroup((prev) => ({
            ...prev,
            [workspaceGroup]: clamped,
          }));
        }}
        onDragEnd={() => {
          setDragging(false);
          if (rawDragWidthRef.current < SIDEBAR_SNAP_COLLAPSE_THRESHOLD) {
            setSnapCollapsing(false);
            setWidthsByGroup((prev) => ({
              ...prev,
              [workspaceGroup]: SIDEBAR_DEFAULT_WIDTHS[workspaceGroup],
            }));
            setSidebarOpen(false);
          } else {
            setSnapCollapsing(false);
          }
        }}
        onReset={() => {
          setResetAnimating(true);
          setWidthsByGroup((prev) => ({
            ...prev,
            [workspaceGroup]: SIDEBAR_DEFAULT_WIDTHS[workspaceGroup],
          }));
          setTimeout(() => setResetAnimating(false), 260);
        }}
      />
    </motion.div>
  ) : null;

  return supportsExitPresence ? (
    <AnimatePresence initial={false}>{sidebarNode}</AnimatePresence>
  ) : (
    sidebarNode
  );
}

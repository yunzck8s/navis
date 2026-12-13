import { Minus, PanelLeftOpen, PanelRight, Square, X } from "lucide-react";
import { getNavisApi } from "../lib/navisClient";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";

const VIEW_TITLES: Record<string, string> = {
  cowork: "",
  "skills-mcp": "技能与工具",
  schedules: "定时任务",
};

export function TitleBar() {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const activeView = useAppStore((s) => s.activeView);
  const activeSession = useAppStore((s) => s.activeSession);
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const platformInfo = useAppStore((s) => s.platformInfo);

  const api = getNavisApi();
  const isMac = platformInfo?.platform === "darwin";

  const activeMountsCount =
    activeSession?.mounts.filter((m) => m.mode !== "off").length ?? 0;
  const outputsCount = activeSession?.outputs.length ?? 0;
  const uploadsCount = activeSession?.uploads.length ?? 0;
  const badgeCount = activeMountsCount + outputsCount + uploadsCount;

  const displayTitle =
    activeView === "cowork"
      ? activeSession && activeSession.timeline.length > 0
        ? activeSession.title === "New Cowork Session"
          ? "新任务"
          : activeSession.title
        : ""
      : VIEW_TITLES[activeView] ?? "";

  return (
    <header
      className="app-drag-region flex h-11 shrink-0 items-center justify-between px-3 select-none"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Left: Sidebar expand trigger (when collapsed) + restrained task title */}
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
            className="app-no-drag navis-row-hover flex size-7 shrink-0 items-center justify-center rounded-md"
            style={{ color: "var(--text-secondary)" }}
            title="展开侧边栏 (Ctrl+B)"
            aria-label="展开侧边栏"
          >
            <PanelLeftOpen className="size-4" />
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
      </div>

      {/* Right: Files & Outputs drawer toggle + minimalist Windows controls */}
      <div className="app-no-drag flex items-center gap-1">
        {activeView === "cowork" && (
          <button
            type="button"
            onClick={toggleInspector}
            data-testid="toggle-inspector-btn"
            className="navis-row-hover flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium"
            style={{
              color: inspectorOpen ? "var(--accent)" : "var(--text-secondary)",
              backgroundColor: inspectorOpen ? "var(--accent-soft)" : undefined,
            }}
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
              className="navis-row-hover flex size-7 items-center justify-center rounded-md"
              style={{ color: "var(--text-muted)" }}
              aria-label="最小化"
            >
              <Minus className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void api.window.maximize()}
              className="navis-row-hover flex size-7 items-center justify-center rounded-md"
              style={{ color: "var(--text-muted)" }}
              aria-label="最大化"
            >
              <Square className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => void api.window.close()}
              className="flex size-7 items-center justify-center rounded-md transition-colors hover:bg-red-500/85 hover:text-white"
              style={{ color: "var(--text-muted)" }}
              aria-label="关闭"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

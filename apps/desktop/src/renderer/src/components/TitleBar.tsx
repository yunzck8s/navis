import {
  Cpu,
  Minus,
  Moon,
  PanelRight,
  ShieldCheck,
  Square,
  Sun,
  X,
} from "lucide-react";
import { getNavisApi } from "../lib/navisClient";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";

const VIEW_TITLES: Record<string, string> = {
  cowork: "Cowork",
  models: "Models & Subscriptions",
  vm: "VM Sandbox & Execution Mode",
  "skills-mcp": "Skills & MCP Servers",
  schedules: "Scheduled Cowork Tasks",
};

export function TitleBar() {
  const activeView = useAppStore((s) => s.activeView);
  const activeSession = useAppStore((s) => s.activeSession);
  const vmStatus = useAppStore((s) => s.vmStatus);
  const theme = useAppStore((s) => s.theme);
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const platformInfo = useAppStore((s) => s.platformInfo);

  const api = getNavisApi();
  const isMac = platformInfo?.platform === "darwin";

  const isVmMode = vmStatus?.executionMode !== "local";
  const isVmActive = Boolean(vmStatus?.vmRunning && vmStatus?.guestConnected);

  return (
    <header
      className="app-drag-region flex h-11 shrink-0 items-center justify-between border-b px-3 text-xs"
      style={{
        backgroundColor: "var(--bg-sidebar)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <div className={cn("flex items-center gap-2.5", isMac && "pl-16")}>
        <div
          className="flex size-6 items-center justify-center rounded-md text-[11px] font-bold text-white shadow-sm"
          style={{
            background: "linear-gradient(135deg, #df7d5b 0%, #b85838 100%)",
          }}
        >
          N
        </div>
        <span className="font-semibold tracking-tight text-[13px]">
          Navis Cowork
        </span>
        <span style={{ color: "var(--fg-muted)" }}>/</span>
        <span
          className="max-w-[340px] truncate font-medium"
          style={{ color: "var(--fg-secondary)" }}
        >
          {activeView === "cowork" && activeSession
            ? activeSession.title
            : VIEW_TITLES[activeView]}
        </span>
      </div>

      <div className="app-no-drag flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setActiveView("vm")}
          className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors hover:opacity-90"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-surface)",
            color: "var(--fg-secondary)",
          }}
          title="Configure VM Sandbox or Local Execution Mode"
        >
          {isVmMode ? (
            <ShieldCheck
              className="size-3.5"
              style={{ color: isVmActive ? "var(--success)" : "var(--warning)" }}
            />
          ) : (
            <Cpu className="size-3.5" style={{ color: "var(--accent)" }} />
          )}
          <span>
            {isVmMode
              ? isVmActive
                ? "VM Sandbox · Active"
                : "VM Sandbox · Standby"
              : "Local Mode"}
          </span>
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          className="flex size-7 items-center justify-center rounded-md transition-colors hover:bg-black/5 dark:hover:bg-white/10"
          style={{ color: "var(--fg-secondary)" }}
          title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          aria-label="Toggle theme"
        >
          {theme === "dark" ? (
            <Sun className="size-3.5" />
          ) : (
            <Moon className="size-3.5" />
          )}
        </button>

        {activeView === "cowork" && (
          <button
            type="button"
            onClick={toggleInspector}
            className={cn(
              "flex size-7 items-center justify-center rounded-md transition-colors hover:bg-black/5 dark:hover:bg-white/10",
            )}
            style={{
              color: inspectorOpen ? "var(--accent)" : "var(--fg-secondary)",
            }}
            title="Toggle Workspace Inspector"
            aria-label="Toggle Inspector"
          >
            <PanelRight className="size-3.5" />
          </button>
        )}

        {!isMac && (
          <div className="ml-1 flex items-center border-l pl-1.5" style={{ borderColor: "var(--border-subtle)" }}>
            <button
              type="button"
              onClick={() => void api.window.minimize()}
              className="flex size-7 items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10"
              style={{ color: "var(--fg-secondary)" }}
              aria-label="Minimize window"
            >
              <Minus className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void api.window.maximize()}
              className="flex size-7 items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10"
              style={{ color: "var(--fg-secondary)" }}
              aria-label="Maximize window"
            >
              <Square className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => void api.window.close()}
              className="flex size-7 items-center justify-center rounded-md hover:bg-red-500/80 hover:text-white"
              style={{ color: "var(--fg-secondary)" }}
              aria-label="Close window"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

import { useEffect } from "react";
import { X } from "lucide-react";
import { CommandPalette } from "./components/CommandPalette";
import { CoworkWorkspace } from "./components/CoworkWorkspace";
import { InspectorDrawer } from "./components/InspectorDrawer";
import { SchedulesView } from "./components/SchedulesView";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { SkillsMcpView } from "./components/SkillsMcpView";
import { TitleBar } from "./components/TitleBar";
import { getNavisApi } from "./lib/navisClient";
import { useAppStore } from "./store/useAppStore";

export function App() {
  const activeView = useAppStore((s) => s.activeView);
  const theme = useAppStore((s) => s.theme);
  const toastMessage = useAppStore((s) => s.toastMessage);
  const clearToast = useAppStore((s) => s.clearToast);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const applyCoworkEvent = useAppStore((s) => s.applyCoworkEvent);

  useEffect(() => {
    void bootstrap();
    const unsub = getNavisApi().cowork.onEvent((event) => {
      applyCoworkEvent(event);
    });
    return () => unsub();
  }, [bootstrap, applyCoworkEvent]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
  }, [theme]);

  // Global Claude Desktop–style keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === "k") {
        e.preventDefault();
        useAppStore.getState().toggleCommandPalette();
        return;
      }
      if (mod && key === "b") {
        e.preventDefault();
        useAppStore.getState().toggleSidebar();
        return;
      }
      if (mod && key === "n") {
        e.preventDefault();
        void useAppStore.getState().createSession();
        return;
      }
      if (mod && key === ",") {
        e.preventDefault();
        const s = useAppStore.getState();
        if (s.settingsOpen) {
          s.closeSettings();
        } else {
          s.openSettings();
        }
        return;
      }
      if (e.key === "Escape") {
        const s = useAppStore.getState();
        if (s.previewModalOpen) {
          s.setPreviewModalOpen(false);
        } else if (s.commandPaletteOpen) {
          s.closeCommandPalette();
        } else if (s.settingsOpen) {
          s.closeSettings();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => clearToast(), 4200);
    return () => clearTimeout(timer);
  }, [toastMessage, clearToast]);

  return (
    <div
      className="flex h-full w-full overflow-hidden"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-primary)",
      }}
    >
      {/* Full-height collapsible Claude Desktop–style sidebar */}
      <Sidebar />

      {/* Main Column: Borderless 44px TitleBar + Stage (+ Optional Right Inspector Drawer) */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <TitleBar />
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {activeView === "cowork" && (
            <>
              <CoworkWorkspace />
              <InspectorDrawer />
            </>
          )}
          {activeView === "skills-mcp" && <SkillsMcpView />}
          {activeView === "schedules" && <SchedulesView />}
        </div>
      </div>

      {/* Modals */}
      <CommandPalette />
      <SettingsModal />

      {/* Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          className="cds-reveal-in fixed right-5 bottom-5 z-50 flex max-w-md items-center gap-3 rounded-xl px-4 py-2.5 text-[12.5px]"
          style={{
            backgroundColor: "var(--bg-popover)",
            backdropFilter: "blur(14px)",
            border: "1px solid var(--border-machined)",
            color: "var(--text-primary)",
            boxShadow: "var(--shadow-popover), var(--specular-popover)",
          }}
        >
          <span className="flex-1">{toastMessage}</span>
          <button
            type="button"
            onClick={clearToast}
            className="navis-row-hover rounded-md p-0.5"
            style={{ color: "var(--text-muted)" }}
            aria-label="关闭提示"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

import { useEffect } from "react";
import { X } from "lucide-react";
import { CoworkWorkspace } from "./components/CoworkWorkspace";
import { InspectorDrawer } from "./components/InspectorDrawer";
import { ModelsAuthView } from "./components/ModelsAuthView";
import { SchedulesView } from "./components/SchedulesView";
import { Sidebar } from "./components/Sidebar";
import { SkillsMcpView } from "./components/SkillsMcpView";
import { TitleBar } from "./components/TitleBar";
import { VmSandboxView } from "./components/VmSandboxView";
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

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => clearToast(), 4500);
    return () => clearTimeout(timer);
  }, [toastMessage, clearToast]);

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--fg-primary)",
      }}
    >
      <TitleBar />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar />
        {activeView === "cowork" && (
          <>
            <CoworkWorkspace />
            <InspectorDrawer />
          </>
        )}
        {activeView === "models" && <ModelsAuthView />}
        {activeView === "vm" && <VmSandboxView />}
        {activeView === "skills-mcp" && <SkillsMcpView />}
        {activeView === "schedules" && <SchedulesView />}
      </div>

      {toastMessage && (
        <div
          role="status"
          className="fixed right-5 bottom-5 z-50 flex max-w-md items-center gap-3 rounded-xl border px-4 py-2.5 text-xs shadow-lg"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-strong)",
            color: "var(--fg-primary)",
          }}
        >
          <span className="flex-1">{toastMessage}</span>
          <button
            type="button"
            onClick={clearToast}
            className="rounded p-0.5 hover:bg-black/10 dark:hover:bg-white/10"
            aria-label="Dismiss notification"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

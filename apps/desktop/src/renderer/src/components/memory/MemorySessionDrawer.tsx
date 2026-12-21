import { Brain, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { ToggleSwitch } from "../ToggleSwitch";
import { MemoryWorkspacePanel } from "./MemoryWorkspacePanel";

export function MemorySessionDrawer() {
  const open = useAppStore((s) => s.memoryDrawerOpen);
  const setOpen = useAppStore((s) => s.setMemoryDrawerOpen);
  const activeSession = useAppStore((s) => s.activeSession);
  const globalMemoryEnabled = useAppStore((s) => s.appSettings.memoryEnabled);
  const setSessionMemoryEnabled = useAppStore((s) => s.setSessionMemoryEnabled);
  const setActiveView = useAppStore((s) => s.setActiveView);

  if (!open) return null;

  const effectiveEnabled = activeSession?.memoryEnabled ?? globalMemoryEnabled;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: "color-mix(in srgb, #000 45%, transparent)" }}
      role="dialog"
      aria-modal="true"
      aria-label="会话记忆"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="flex h-[min(640px,82vh)] w-[min(900px,92vw)] flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{
          borderColor: "var(--border-default)",
          backgroundColor: "var(--bg-elevated)",
        }}
      >
        <div
          className="flex items-center justify-between gap-3 border-b px-4 py-3"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div className="flex items-center gap-2">
            <Brain className="size-4" style={{ color: "var(--accent)" }} />
            <span className="text-[14px] font-semibold" style={{ color: "var(--text-primary)" }}>
              会话记忆
            </span>
            {activeSession && (
              <span className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                · {activeSession.title}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            {activeSession && (
              <label className="flex items-center gap-2 text-[12px]" style={{ color: "var(--text-secondary)" }}>
                <span>本会话启用记忆</span>
                <ToggleSwitch
                  checked={effectiveEnabled}
                  ariaLabel="本会话启用记忆"
                  onChange={(enabled) => void setSessionMemoryEnabled(activeSession.id, enabled)}
                />
              </label>
            )}
            <button
              type="button"
              aria-label="关闭会话记忆面板"
              onClick={() => setOpen(false)}
              className="cds-ghost-btn rounded-lg p-1"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col p-3">
          <MemoryWorkspacePanel
            sessionId={activeSession?.id}
            compact
            onOpenFullView={() => {
              setOpen(false);
              setActiveView("memory");
            }}
          />
        </div>
      </div>
    </div>
  );
}

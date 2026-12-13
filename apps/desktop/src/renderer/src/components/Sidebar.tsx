import {
  Blocks,
  CalendarClock,
  Cpu,
  KeyRound,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Server,
  Shield,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { cn, formatShortTime } from "../lib/utils";
import { useAppStore, type NavView } from "../store/useAppStore";

const NAV_ITEMS: Array<{
  id: NavView;
  label: string;
  icon: typeof MessageSquare;
}> = [
  { id: "cowork", label: "Cowork", icon: MessageSquare },
  { id: "models", label: "Models & Auth", icon: KeyRound },
  { id: "vm", label: "VM Sandbox", icon: Shield },
  { id: "skills-mcp", label: "Skills & MCP", icon: Blocks },
  { id: "schedules", label: "Schedules", icon: CalendarClock },
];

export function Sidebar() {
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const sessions = useAppStore((s) => s.sessions);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const activeSession = useAppStore((s) => s.activeSession);
  const createSession = useAppStore((s) => s.createSession);
  const selectSession = useAppStore((s) => s.selectSession);
  const deleteSession = useAppStore((s) => s.deleteSession);
  const profiles = useAppStore((s) => s.profiles);
  const setSessionModel = useAppStore((s) => s.setSessionModel);
  const vmStatus = useAppStore((s) => s.vmStatus);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const searchHits = useAppStore((s) => s.searchHits);
  const searchTranscripts = useAppStore((s) => s.searchTranscripts);

  const selectedProfileId =
    activeSession?.profileId ?? profiles[0]?.id ?? "claude-subscription";

  return (
    <aside
      className="flex w-[264px] shrink-0 flex-col border-r"
      style={{
        backgroundColor: "var(--bg-sidebar)",
        borderColor: "var(--border-subtle)",
      }}
    >
      {/* Top CTA + Search */}
      <div className="space-y-2.5 p-3">
        <button
          type="button"
          onClick={() => void createSession()}
          data-testid="new-session-btn"
          className="flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-[13px] font-medium text-white shadow-sm transition-opacity hover:opacity-95"
          style={{ backgroundColor: "var(--accent)" }}
        >
          <Plus className="size-4" />
          New Cowork Session
        </button>

        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
            style={{ color: "var(--fg-muted)" }}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => void searchTranscripts(e.target.value)}
            placeholder="Search transcripts…"
            aria-label="Search transcripts"
            className="w-full rounded-lg border py-1.5 pr-2.5 pl-8 text-xs outline-none transition-colors select-text focus:ring-1"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              color: "var(--fg-primary)",
            }}
          />
        </div>

        {searchQuery.trim().length > 0 && (
          <div
            className="max-h-44 overflow-y-auto rounded-lg border p-1.5 text-xs shadow-sm"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
          >
            {searchHits.length === 0 ? (
              <div className="px-2 py-2 text-[11px]" style={{ color: "var(--fg-muted)" }}>
                No matching transcripts
              </div>
            ) : (
              searchHits.map((hit, idx) => (
                <button
                  key={`${hit.sessionId}-${idx}`}
                  type="button"
                  onClick={() => {
                    void selectSession(hit.sessionId);
                    void searchTranscripts("");
                  }}
                  className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <div className="truncate font-medium">{hit.sessionTitle}</div>
                  <div
                    className="truncate text-[11px]"
                    style={{ color: "var(--fg-muted)" }}
                  >
                    {hit.snippet}
                  </div>
                </button>
              ))
            )}
          </div>
        )}
      </div>

      {/* Session List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <div
          className="px-2 pb-1.5 text-[10px] font-semibold tracking-wider uppercase"
          style={{ color: "var(--fg-muted)" }}
        >
          Sessions ({sessions.length})
        </div>

        {sessions.length === 0 ? (
          <div
            className="rounded-lg border border-dashed px-3 py-5 text-center text-xs"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--fg-muted)",
            }}
          >
            Start a Cowork session to mount folders, run tasks, and inspect outputs.
          </div>
        ) : (
          <div className="space-y-0.5">
            {sessions.map((sess) => {
              const active =
                activeView === "cowork" && sess.id === activeSessionId;
              return (
                <div
                  key={sess.id}
                  onClick={() => void selectSession(sess.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      void selectSession(sess.id);
                    }
                  }}
                  className={cn(
                    "group flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors",
                    active
                      ? "font-medium"
                      : "hover:bg-black/[0.04] dark:hover:bg-white/[0.05]",
                  )}
                  style={
                    active
                      ? {
                          backgroundColor: "var(--bg-elevated)",
                          color: "var(--fg-primary)",
                        }
                      : { color: "var(--fg-secondary)" }
                  }
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {sess.status === "running" && (
                        <Loader2
                          className="size-3 shrink-0 animate-spin"
                          style={{ color: "var(--accent)" }}
                        />
                      )}
                      {(sess.status === "waiting_approval" ||
                        sess.pendingApprovals > 0) && (
                        <ShieldAlert
                          className="size-3.5 shrink-0 animate-pulse"
                          style={{ color: "var(--warning)" }}
                        />
                      )}
                      <span className="truncate">{sess.title}</span>
                    </div>
                    <div
                      className="mt-0.5 flex items-center gap-2 text-[10px]"
                      style={{ color: "var(--fg-muted)" }}
                    >
                      <span className="truncate">{sess.model || sess.harness}</span>
                      <span>·</span>
                      <span>{formatShortTime(sess.updatedAt)}</span>
                      {sess.pendingApprovals > 0 && (
                        <span
                          className="rounded px-1 py-0.2 font-semibold"
                          style={{
                            backgroundColor: "rgba(230, 162, 60, 0.16)",
                            color: "var(--warning)",
                          }}
                        >
                          {sess.pendingApprovals} pending
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteSession(sess.id);
                    }}
                    className="rounded p-1 opacity-0 transition-opacity hover:bg-red-500/15 hover:text-red-400 group-hover:opacity-100"
                    title="Delete session"
                    aria-label={`Delete ${sess.title}`}
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Model quick-picker + Sandbox Mode pill */}
      <div
        className="space-y-2 border-t p-2.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div>
          <label
            htmlFor="sidebar-model-picker"
            className="mb-1 block text-[10px] font-semibold tracking-wider uppercase"
            style={{ color: "var(--fg-muted)" }}
          >
            Active Model / Track
          </label>
          <select
            id="sidebar-model-picker"
            value={selectedProfileId}
            onChange={(e) => void setSessionModel(e.target.value)}
            className="w-full rounded-md border px-2 py-1.5 text-xs outline-none"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              color: "var(--fg-primary)",
            }}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.track === "subscription"
                  ? "★ "
                  : p.track === "external-gateway"
                    ? "⇄ "
                    : ""}
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => setActiveView("vm")}
          className="flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-[11px] transition-colors hover:opacity-90"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
            color: "var(--fg-secondary)",
          }}
        >
          <span className="flex items-center gap-1.5">
            {vmStatus?.executionMode === "local" ? (
              <Cpu className="size-3.5" style={{ color: "var(--accent)" }} />
            ) : (
              <Shield
                className="size-3.5"
                style={{
                  color: vmStatus?.vmRunning ? "var(--success)" : "var(--warning)",
                }}
              />
            )}
            <span>
              {vmStatus?.executionMode === "local"
                ? "Local Mode"
                : "VM Sandbox"}
            </span>
          </span>
          <span
            className="text-[10px] font-medium"
            style={{
              color:
                vmStatus?.executionMode === "local"
                  ? "var(--accent)"
                  : vmStatus?.vmRunning
                    ? "var(--success)"
                    : "var(--fg-muted)",
            }}
          >
            {vmStatus?.executionMode === "local"
              ? "Consented"
              : vmStatus?.vmRunning
                ? "Running"
                : "Off"}
          </span>
        </button>
      </div>

      {/* Bottom Navigation */}
      <nav
        className="space-y-0.5 border-t p-2"
        style={{ borderColor: "var(--border-subtle)" }}
        aria-label="Main navigation"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveView(item.id)}
              data-testid={`nav-${item.id}`}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors"
              style={
                active
                  ? {
                      backgroundColor: "var(--accent-soft)",
                      color: "var(--accent)",
                    }
                  : { color: "var(--fg-secondary)" }
              }
            >
              <Icon className="size-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}

        <div
          className="mt-1 flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[11px] opacity-60"
          style={{ color: "var(--fg-muted)" }}
          title="K8s & SSH Ops Workbench ships in the next milestone after Cowork AI Engine"
        >
          <span className="flex items-center gap-2">
            <Server className="size-3.5" />
            <span>K8s &amp; SSH</span>
          </span>
          <span
            className="rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase"
            style={{ backgroundColor: "var(--bg-elevated)" }}
          >
            Coming Next
          </span>
        </div>
      </nav>
    </aside>
  );
}

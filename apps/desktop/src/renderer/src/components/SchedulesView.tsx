import { useState } from "react";
import { CalendarClock, Play, Plus, Trash2 } from "lucide-react";
import { useAppStore } from "../store/useAppStore";

export function SchedulesView() {
  const schedules = useAppStore((s) => s.schedules);
  const profiles = useAppStore((s) => s.profiles);
  const createSchedule = useAppStore((s) => s.createSchedule);
  const toggleSchedule = useAppStore((s) => s.toggleSchedule);
  const deleteSchedule = useAppStore((s) => s.deleteSchedule);
  const runScheduleNow = useAppStore((s) => s.runScheduleNow);

  const [name, setName] = useState("");
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [prompt, setPrompt] = useState("");
  const [profileId, setProfileId] = useState(
    profiles[0]?.id ?? "claude-subscription",
  );
  const [readOnly, setReadOnly] = useState(true);

  const handleCreate = async () => {
    if (!name.trim() || !cron.trim() || !prompt.trim()) return;
    const chosen = profiles.find((p) => p.id === profileId);
    await createSchedule({
      name: name.trim(),
      cron: cron.trim(),
      prompt: prompt.trim(),
      profileId,
      harness: chosen?.harness ?? "claude",
      readOnly,
    });
    setName("");
    setPrompt("");
  };

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-8 py-6"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Scheduled Cowork Tasks
          </h1>
          <p className="mt-1 text-xs" style={{ color: "var(--fg-secondary)" }}>
            Run recurring read-only diagnostics, daily summaries, or workspace audits automatically on a Cron schedule.
          </p>
        </div>

        {/* Create Form */}
        <div
          className="rounded-xl border p-4 text-xs"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="mb-3 flex items-center gap-2 text-[13px] font-semibold">
            <CalendarClock className="size-4" style={{ color: "var(--accent)" }} />
            New Scheduled Task
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Task name (e.g. Morning Cluster Digest)"
              className="rounded-lg border px-2.5 py-1.5 outline-none select-text"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
              }}
            />
            <input
              type="text"
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder="Cron (e.g. 0 9 * * 1-5)"
              className="rounded-lg border px-2.5 py-1.5 font-mono outline-none select-text"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
              }}
            />
            <select
              value={profileId}
              onChange={(e) => setProfileId(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
              }}
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={2}
            placeholder="Instruction prompt for this scheduled run…"
            className="mt-3 w-full rounded-lg border px-3 py-2 outline-none select-text"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          />

          <div className="mt-3 flex items-center justify-between">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
                className="accent-[#df7d5b]"
              />
              <span style={{ color: "var(--fg-secondary)" }}>
                Enforce Read-Only (`plan`) permission mode for safety
              </span>
            </label>
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={!name.trim() || !prompt.trim()}
              className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium text-white disabled:opacity-40"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Plus className="size-3.5" />
              Create Schedule
            </button>
          </div>
        </div>

        {/* Schedule List */}
        <div className="space-y-2.5">
          {schedules.length === 0 ? (
            <div
              className="rounded-xl border border-dashed p-8 text-center text-xs"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--fg-muted)",
              }}
            >
              No scheduled tasks yet.
            </div>
          ) : (
            schedules.map((sch) => (
              <div
                key={sch.id}
                className="flex items-center justify-between rounded-xl border p-4 text-xs"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="min-w-0 flex-1 pr-4">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold">{sch.name}</span>
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        color: "var(--fg-secondary)",
                      }}
                    >
                      {sch.cron}
                    </span>
                    {sch.readOnly && (
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{
                          backgroundColor: "rgba(76, 195, 138, 0.14)",
                          color: "var(--success)",
                        }}
                      >
                        Read-Only
                      </span>
                    )}
                  </div>
                  <p className="mt-1 truncate" style={{ color: "var(--fg-secondary)" }}>
                    {sch.prompt}
                  </p>
                  <div className="mt-1 text-[10px]" style={{ color: "var(--fg-muted)" }}>
                    Last status: {sch.lastStatus}
                    {sch.lastRunAt ? ` · Last run ${new Date(sch.lastRunAt).toLocaleString()}` : ""}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={sch.enabled}
                    onChange={(e) => void toggleSchedule(sch.id, e.target.checked)}
                    className="size-4 accent-[#df7d5b]"
                    aria-label={`Toggle ${sch.name}`}
                  />
                  <button
                    type="button"
                    onClick={() => void runScheduleNow(sch.id)}
                    className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-medium"
                    style={{
                      borderColor: "var(--border-strong)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    <Play className="size-3" />
                    Run Now
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteSchedule(sch.id)}
                    className="rounded p-1.5 hover:bg-red-500/15 hover:text-red-400"
                    title="Delete schedule"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

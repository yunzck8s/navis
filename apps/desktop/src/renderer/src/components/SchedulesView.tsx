import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CalendarClock, Play, Plus, Trash2 } from "lucide-react";
import {
  getConfiguredProfiles,
  getProfileShortName,
} from "../lib/modelConfig";
import { formatFullTime } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { ToggleSwitch } from "./ToggleSwitch";

const CRON_PRESETS = [
  { label: "工作日 09:00", cron: "0 9 * * 1-5" },
  { label: "每日 08:30", cron: "30 8 * * *" },
  { label: "每小时整点", cron: "0 * * * *" },
];

function formatScheduleStatus(status: string): string {
  switch (status) {
    case "running":
      return "运行中";
    case "ok":
      return "执行成功";
    case "error":
      return "执行异常";
    default:
      return "尚未运行";
  }
}

export function SchedulesView() {
  const schedules = useAppStore((s) => s.schedules);
  const profiles = useAppStore((s) => s.profiles);
  const authStatus = useAppStore((s) => s.authStatus);
  const createSchedule = useAppStore((s) => s.createSchedule);
  const toggleSchedule = useAppStore((s) => s.toggleSchedule);
  const deleteSchedule = useAppStore((s) => s.deleteSchedule);
  const runScheduleNow = useAppStore((s) => s.runScheduleNow);
  const openSettings = useAppStore((s) => s.openSettings);

  const configuredProfiles = useMemo(
    () => getConfiguredProfiles(profiles, authStatus),
    [profiles, authStatus],
  );

  const [name, setName] = useState("");
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [prompt, setPrompt] = useState("");
  const [profileId, setProfileId] = useState(configuredProfiles[0]?.id ?? "");
  const [readOnly, setReadOnly] = useState(true);

  useEffect(() => {
    if (
      configuredProfiles.length > 0 &&
      !configuredProfiles.some((p) => p.id === profileId)
    ) {
      setProfileId(configuredProfiles[0].id);
    }
  }, [configuredProfiles, profileId]);

  const handleCreate = async () => {
    if (!name.trim() || !cron.trim() || !prompt.trim()) return;
    const chosen = configuredProfiles.find((p) => p.id === profileId);
    if (!chosen) {
      openSettings("models");
      return;
    }
    await createSchedule({
      name: name.trim(),
      cron: cron.trim(),
      prompt: prompt.trim(),
      profileId: chosen.id,
      harness: chosen.harness,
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
      <div className="mx-auto max-w-[820px] space-y-7 pb-10">
        <div>
          <h1
            className="text-[20px] font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            定时任务
          </h1>
          <p
            className="mt-1 text-[13px]"
            style={{ color: "var(--text-secondary)" }}
          >
            按 Cron 周期自动执行巡检摘要、日志汇总或只读工作区审计。
          </p>
        </div>

        {/* Create Schedule Card */}
        <div
          className="rounded-2xl border p-5"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="mb-3.5 flex items-center gap-2 text-[13.5px] font-semibold">
            <CalendarClock
              className="size-4"
              style={{ color: "var(--accent)" }}
            />
            <span style={{ color: "var(--text-primary)" }}>新建定时任务</span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="任务名称（如：每日早间巡检）"
              className="rounded-lg border px-3 py-2 text-[12.5px] outline-none select-text"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
            <input
              type="text"
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder="Cron 表达式（如 0 9 * * 1-5）"
              className="rounded-lg border px-3 py-2 font-mono text-[12px] outline-none select-text"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />

            {configuredProfiles.length === 0 ? (
              <button
                type="button"
                onClick={() => openSettings("models")}
                className="flex items-center justify-center gap-1 rounded-lg border px-3 py-2 text-[12.5px] font-medium"
                style={{
                  borderColor: "var(--accent)",
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                <span>先配置模型</span>
                <ArrowRight className="size-3.5" />
              </button>
            ) : (
              <select
                value={profileId}
                onChange={(e) => setProfileId(e.target.value)}
                aria-label="定时任务使用模型"
                className="rounded-lg border px-3 py-2 text-[12.5px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                {configuredProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {getProfileShortName(p)}（{p.model}）
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <span
              className="text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              常用周期：
            </span>
            {CRON_PRESETS.map((preset) => (
              <button
                key={preset.cron}
                type="button"
                onClick={() => setCron(preset.cron)}
                className="navis-row-hover rounded-md border px-2 py-0.5 text-[11px]"
                style={{
                  borderColor:
                    cron === preset.cron
                      ? "var(--accent)"
                      : "var(--border-subtle)",
                  color:
                    cron === preset.cron
                      ? "var(--accent)"
                      : "var(--text-secondary)",
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={2}
            placeholder="输入定时执行的任务指令…"
            className="mt-3 w-full rounded-xl border px-3.5 py-2.5 text-[13px] outline-none select-text"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          />

          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ToggleSwitch
                checked={readOnly}
                onChange={setReadOnly}
                ariaLabel="强制只读模式"
              />
              <span
                className="text-[12.5px]"
                style={{ color: "var(--text-secondary)" }}
              >
                默认强制只读规划模式，保障后台执行安全
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={
                !name.trim() ||
                !prompt.trim() ||
                configuredProfiles.length === 0
              }
              className="navis-accent-btn flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium"
            >
              <Plus className="size-3.5" />
              <span>创建定时任务</span>
            </button>
          </div>
        </div>

        {/* Schedule List */}
        <div className="space-y-2.5">
          {schedules.length === 0 ? (
            <div
              className="rounded-xl border border-dashed px-4 py-10 text-center text-[13px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-muted)",
              }}
            >
              尚未创建定时任务。
            </div>
          ) : (
            schedules.map((sch) => (
              <div
                key={sch.id}
                className="flex items-center justify-between gap-4 rounded-xl border p-4"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="text-[13.5px] font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {sch.name}
                    </span>
                    <span
                      className="rounded-md px-1.5 py-0.5 font-mono text-[11px]"
                      style={{
                        backgroundColor: "var(--bg-hover)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {sch.cron}
                    </span>
                    {sch.readOnly && (
                      <span
                        className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                        style={{
                          backgroundColor: "var(--success-soft)",
                          color: "var(--success)",
                        }}
                      >
                        只读安全
                      </span>
                    )}
                  </div>
                  <p
                    className="mt-1 truncate text-[12.5px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {sch.prompt}
                  </p>
                  <div
                    className="mt-1.5 text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    上次状态：{formatScheduleStatus(sch.lastStatus)}
                    {sch.lastRunAt
                      ? ` · 最近执行 ${formatFullTime(sch.lastRunAt)}`
                      : ""}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2.5">
                  <ToggleSwitch
                    checked={sch.enabled}
                    onChange={(next) => void toggleSchedule(sch.id, next)}
                    ariaLabel={`开关定时任务 ${sch.name}`}
                  />
                  <button
                    type="button"
                    onClick={() => void runScheduleNow(sch.id)}
                    className="navis-row-hover flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
                    style={{
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <Play className="size-3" />
                    <span>立即运行</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteSchedule(sch.id)}
                    className="rounded-md p-1.5 transition-colors hover:bg-red-500/10"
                    style={{ color: "var(--text-muted)" }}
                    title="删除定时任务"
                    aria-label={`删除定时任务 ${sch.name}`}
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

import type { BackgroundTask } from "@navis/ipc-contract";
import { ArrowUpRight, ChevronRight, Square, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import { getNavisApi } from "../lib/navisClient";
import { useAppStore } from "../store/useAppStore";
import {
  type SubagentTimelineEntry,
  SubagentTreeCard,
} from "./SubagentTreeCard";
import { NavisIcon } from "./ui/NavisIcon";

const statusLabels: Record<BackgroundTask["status"], string> = {
  running: "运行中",
  done: "已完成",
  error: "失败",
  stopped: "已停止",
};

export function useBackgroundTasksPoller() {
  const [tasks, setTasks] = useState<BackgroundTask[]>([]);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const api = getNavisApi().cowork;
    if (!api.listBackgroundTasks) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      let delay = 4000;
      try {
        const rows = await api.listBackgroundTasks({});
        if (disposed) return;
        setOffline(false);
        setTasks((prev) => (!prev.length && !rows.length ? prev : rows));
        const running = new Set(
          rows
            .filter((task) => task.status === "running")
            .map((task) => task.sessionId),
        );
        const { backgroundSessions, activeSessionId, unreadSessions } =
          useAppStore.getState();
        if (
          running.size !== backgroundSessions.size ||
          [...running].some((id) => !backgroundSessions.has(id))
        ) {
          const unread = { ...unreadSessions };
          for (const id of backgroundSessions) {
            if (
              id !== activeSessionId &&
              !running.has(id) &&
              rows.some((t) => t.sessionId === id && t.status === "done")
            ) {
              unread[id] = true;
            }
          }
          useAppStore.setState({
            backgroundSessions: running,
            unreadSessions: unread,
          });
        }
        if (running.size) delay = 1000;
      } catch {
        if (!disposed) setOffline(true);
      }
      if (!disposed) timer = setTimeout(refresh, delay);
    }
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, []);

  return { tasks, offline };
}

function ProcessRow({
  task,
  origin,
}: {
  task: BackgroundTask;
  origin?: string;
}) {
  const [full, setFull] = useState(false);
  const [stopping, setStopping] = useState(false);
  const { sessionId, taskId, command, output, status } = task;
  const elapsed =
    (task.endedAt ? Date.parse(task.endedAt) : Date.now()) -
    Date.parse(task.startedAt);

  async function stop() {
    setStopping(true);
    try {
      const result = await getNavisApi().cowork.stopBackgroundTask({
        sessionId,
        taskId,
      });
      if (!result.ok) throw new Error("任务无法停止");
    } catch {
      setStopping(false);
      useAppStore.getState().showToast("无法停止后台任务，请重试");
    }
  }

  return (
    <div
      className="rounded-lg border p-2 text-[11.5px]"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-hairline)",
      }}
    >
      {origin && (
        <button
          type="button"
          className="mb-0.5 block max-w-full truncate text-[11px] hover:underline"
          style={{ color: "var(--accent)" }}
          onClick={() => void useAppStore.getState().selectSession(sessionId)}
        >
          {origin}
        </button>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={full}
          title={command}
          onClick={() => setFull(!full)}
          className="min-w-0 flex-1 truncate text-left font-mono"
          style={{ color: "var(--ink-primary)" }}
        >
          {command}
        </button>
        <span
          className="shrink-0 font-mono text-[10.5px] tabular-nums"
          style={{
            color:
              status === "error"
                ? "var(--sem-danger)"
                : status === "running"
                  ? "var(--sem-success)"
                  : "var(--ink-tertiary)",
          }}
        >
          {statusLabels[status]} · {Math.max(0, Math.floor(elapsed / 1000))}s
        </span>
        {status === "running" && (
          <button
            type="button"
            className="cds-ghost-btn rounded p-1"
            style={{ color: "var(--sem-danger)" }}
            onClick={stop}
            title="停止后台任务"
            aria-label={`停止 ${command}`}
            disabled={stopping}
          >
            <Square className="size-3 fill-current" />
          </button>
        )}
      </div>
      {full && (
        <code
          className="mt-1 block break-all font-mono text-[11px] select-text"
          style={{ color: "var(--ink-secondary)" }}
        >
          {command}
        </code>
      )}
      {output && (
        <pre
          className="mt-1 overflow-auto rounded p-1.5 font-mono text-[11px] select-text"
          style={{
            maxHeight: full ? 200 : 54,
            backgroundColor: "var(--bg-code)",
            color: "var(--ink-secondary)",
          }}
        >
          {full
            ? output
            : output
                .trimEnd()
                .split(/\r?\n/)
                .filter(Boolean)
                .slice(-3)
                .join("\n")}
        </pre>
      )}
    </div>
  );
}

/**
 * Full Tasks panel mounted inside InspectorDrawer -> `tasks` tab.
 * Combines background Bash processes, cross-session active tasks, and session Subagents.
 */
export function TasksInspectorPanel() {
  const sessions = useAppStore((s) => s.sessions);
  const current = useAppStore((s) => s.activeSessionId);
  const activeSession = useAppStore((s) => s.activeSession);
  const { tasks, offline } = useBackgroundTasksPoller();

  const visibleTasks = tasks.filter(
    (t) =>
      t.sessionId === current || t.status === "running" || t.status === "error",
  );
  const otherSessions = sessions.filter(
    (s) =>
      s.id !== current &&
      (s.status === "running" ||
        s.status === "waiting_dialog" ||
        s.status === "waiting_approval"),
  );
  const subagents = (activeSession?.timeline ?? []).filter(
    (e): e is SubagentTimelineEntry => e.kind === "subagent",
  );

  const hasAny =
    visibleTasks.length > 0 || otherSessions.length > 0 || subagents.length > 0;

  if (!hasAny) {
    return (
      <div
        data-testid="inspector-tasks-empty"
        className="mt-2 rounded-xl border border-dashed px-4 py-8 text-center text-[12px]"
        style={{
          borderColor: "var(--border-default)",
          color: "var(--ink-tertiary)",
        }}
      >
        暂无后台进程或子智能体任务
      </div>
    );
  }

  return (
    <div data-testid="inspector-tasks-panel" className="space-y-4 pt-2">
      {offline && (
        <div
          className="rounded-lg border px-2.5 py-1.5 text-[11px]"
          style={{
            backgroundColor: "var(--sem-warning-soft)",
            borderColor: "var(--sem-warning-border)",
            color: "var(--sem-warning)",
          }}
        >
          后台任务状态轮询异常，稍后将自动重试
        </div>
      )}

      {visibleTasks.length > 0 && (
        <section className="space-y-1.5">
          <div
            className="text-[11.5px] font-medium"
            style={{ color: "var(--ink-tertiary)" }}
          >
            后台 Bash 进程 · {visibleTasks.length}
          </div>
          <div className="space-y-1.5">
            {visibleTasks.map((task) => (
              <ProcessRow
                key={task.taskId}
                task={task}
                origin={
                  task.sessionId === current
                    ? undefined
                    : sessions.find((s) => s.id === task.sessionId)?.title
                }
              />
            ))}
          </div>
        </section>
      )}

      {subagents.length > 0 && (
        <section className="space-y-1.5">
          <div
            className="text-[11.5px] font-medium"
            style={{ color: "var(--ink-tertiary)" }}
          >
            子智能体任务 · {subagents.length}
          </div>
          <div className="space-y-2">
            {subagents.map((sub, idx) => (
              <SubagentTreeCard
                key={sub.taskId}
                entry={sub}
                sessionId={activeSession?.id}
                staggerIndex={idx}
              />
            ))}
          </div>
        </section>
      )}

      {otherSessions.length > 0 && (
        <section className="space-y-1.5">
          <div
            className="text-[11.5px] font-medium"
            style={{ color: "var(--ink-tertiary)" }}
          >
            其他活跃会话 · {otherSessions.length}
          </div>
          <div className="space-y-1">
            {otherSessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => void useAppStore.getState().selectSession(s.id)}
                className="cds-ghost-btn flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-[12px]"
                style={{
                  borderColor: "var(--border-hairline)",
                  color: "var(--ink-primary)",
                }}
              >
                <span className="truncate">{s.title}</span>
                <span
                  className="shrink-0 text-[11px]"
                  style={{ color: "var(--accent)" }}
                >
                  {s.status === "waiting_approval"
                    ? "待审批"
                    : s.status === "waiting_dialog"
                      ? "待回复"
                      : "运行中"}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * Compact 28px single-line Running Activity Strip rendered above Composer.
 * Absorbs background task activity into Inspector -> Tasks while retaining
 * inline expandable preview for quick glance & backward compatibility.
 */
export function TaskActivity() {
  const sessions = useAppStore((s) => s.sessions);
  const current = useAppStore((s) => s.activeSessionId);
  const { tasks, offline } = useBackgroundTasksPoller();
  const [expanded, setExpanded] = useState(false);

  const visible = tasks.filter(
    (t) =>
      t.sessionId === current || t.status === "running" || t.status === "error",
  );
  const other = sessions.filter(
    (s) =>
      s.id !== current &&
      (s.status === "running" ||
        s.status === "waiting_dialog" ||
        s.status === "waiting_approval"),
  );
  const running =
    visible.filter((t) => t.status === "running").length + other.length;
  const errors = visible.filter((t) => t.status === "error").length;
  const pending = other.filter((s) => s.status !== "running").length;
  const busy = running > 0;

  useEffect(() => {
    if (!busy) setExpanded(false);
  }, [busy]);

  if (!visible.length && !other.length) return null;

  const firstRunningTask = visible.find((t) => t.status === "running");

  const openInspectorTasks = () => {
    const store = useAppStore.getState();
    store.setInspectorTab("tasks");
    store.setInspectorOpen(true);
  };

  return (
    <section
      className="mb-1.5 text-xs"
      style={{ color: "var(--ink-secondary)" }}
      data-testid="task-activity"
    >
      {/* Compact 28px Running Strip */}
      <div
        data-testid="task-running-strip"
        className="flex h-7 items-center justify-between gap-2 rounded-lg border px-2"
        style={{
          backgroundColor: "var(--bg-surface-1)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
        >
          <NavisIcon
            icon={Terminal}
            scale="xs"
            style={{ color: busy ? "var(--accent)" : "var(--ink-tertiary)" }}
          />
          <span
            className="shrink-0 font-medium"
            style={{ color: "var(--ink-primary)" }}
          >
            {running ? `后台活动 · ${running}` : `后台记录 · ${visible.length}`}
          </span>
          {firstRunningTask && (
            <span
              className="min-w-0 truncate font-mono text-[11px]"
              style={{ color: "var(--ink-tertiary)" }}
            >
              · {firstRunningTask.command}
            </span>
          )}
          {pending > 0 && (
            <span
              className="shrink-0 text-[11px]"
              style={{ color: "var(--sem-warning)" }}
            >
              {pending} 个待处理
            </span>
          )}
          {errors > 0 && (
            <span
              className="shrink-0 text-[11px]"
              style={{ color: "var(--sem-danger)" }}
            >
              {errors} 个失败
            </span>
          )}
          {offline && (
            <span className="shrink-0 text-[11px]">状态更新失败</span>
          )}
          <ChevronRight
            className={
              expanded ? "size-3 shrink-0 rotate-90" : "size-3 shrink-0"
            }
          />
        </button>

        <button
          type="button"
          data-testid="task-strip-open-inspector"
          onClick={openInspectorTasks}
          className="cds-ghost-btn inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium"
          style={{ color: "var(--accent)" }}
        >
          <span>查看详情</span>
          <ArrowUpRight className="size-3" />
        </button>
      </div>

      {expanded && (
        <div
          className="mt-1 max-h-[28vh] space-y-1 overflow-y-auto rounded-xl border p-1.5"
          style={{
            backgroundColor: "var(--bg-surface-1)",
            borderColor: "var(--border-hairline)",
          }}
        >
          {other.map((s) => (
            <button
              type="button"
              key={s.id}
              onClick={() => void useAppStore.getState().selectSession(s.id)}
              className="cds-ghost-btn flex w-full items-center justify-between gap-2 rounded-lg p-2"
            >
              <span className="truncate">{s.title}</span>
              <span className="shrink-0">
                {s.status === "waiting_approval"
                  ? "待审批"
                  : s.status === "waiting_dialog"
                    ? "待回复"
                    : "运行中"}
              </span>
            </button>
          ))}
          {visible.map((task) => (
            <ProcessRow
              key={task.taskId}
              task={task}
              origin={
                task.sessionId === current
                  ? undefined
                  : sessions.find((s) => s.id === task.sessionId)?.title
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}

import type { SubagentStep, TimelineEntry } from "@navis/ipc-contract";
import { Check, ChevronRight, GitBranch, Layers, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { formatCompactTokens } from "../lib/modelConfig";
import { cn } from "../lib/utils";
import { MarkdownView } from "./MarkdownView";

export type SubagentTimelineEntry = Extract<TimelineEntry, { kind: "subagent" }>;

const ROLE_BADGE_COLORS: Record<string, { bg: string; fg: string }> = {
  explore: { bg: "rgba(109, 201, 151, 0.14)", fg: "#6DC997" },
  plan: { bg: "rgba(91, 141, 239, 0.16)", fg: "#7BA7F7" },
  review: { bg: "rgba(139, 92, 246, 0.18)", fg: "#B18CFF" },
  general: { bg: "var(--accent-soft)", fg: "var(--accent)" },
};

function getRoleStyle(role?: string) {
  const key = (role ?? "").trim().toLowerCase();
  return (
    ROLE_BADGE_COLORS[key] ?? {
      bg: "var(--accent-soft)",
      fg: "var(--accent)",
    }
  );
}

function ChildStepRow({ step }: { step: SubagentStep }) {
  const [open, setOpen] = useState(false);
  const hasDetail = Boolean(step.summary && step.summary !== step.arg);
  const dotColor =
    step.status === "running"
      ? "var(--accent)"
      : step.status === "error"
        ? "var(--danger)"
        : "var(--success)";

  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => hasDetail && setOpen((v) => !v)}
        className={cn(
          "flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[12px]",
          hasDetail && "navis-row-hover cursor-pointer",
        )}
      >
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            step.status === "running" && "animate-pulse",
          )}
          style={{ backgroundColor: dotColor }}
        />
        <span
          className="shrink-0 font-mono text-[11px] font-medium"
          style={{ color: "var(--text-primary)" }}
        >
          {step.tool}
        </span>
        {step.arg && (
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px]"
            style={{ color: "var(--text-muted)" }}
          >
            {step.arg}
          </span>
        )}
        {hasDetail && (
          <ChevronRight
            className={cn(
              "size-3 shrink-0 transition-transform",
              open && "rotate-90",
            )}
            style={{ color: "var(--text-muted)" }}
          />
        )}
      </button>

      {open && step.summary && (
        <div
          className="ml-4 rounded-lg px-2.5 py-1.5 text-[11.5px] leading-relaxed select-text"
          style={{
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-secondary)",
          }}
        >
          {step.summary}
        </div>
      )}
    </div>
  );
}

import { Square } from "lucide-react";
import { getNavisApi } from "../lib/navisClient";
import { useExpansionOpen } from "./turnStatus/turnExpansionStore";

export function SubagentTreeCard({
  entry,
  sessionId,
  forceExpanded,
}: {
  entry: SubagentTimelineEntry;
  sessionId?: string;
  forceExpanded?: boolean | null;
}) {
  const [storedExpanded, setStoredExpanded] = useExpansionOpen(
    `${sessionId ?? "default"}:subagent:${entry.taskId}`,
  );
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    if (forceExpanded !== undefined && forceExpanded !== null) {
      setStoredExpanded(forceExpanded);
    }
  }, [forceExpanded, setStoredExpanded]);

  const expanded =
    forceExpanded !== undefined && forceExpanded !== null
      ? forceExpanded
      : storedExpanded;

  const statusColor =
    entry.status === "running"
      ? "var(--accent)"
      : entry.status === "error"
        ? "var(--danger)"
        : "var(--success)";
  const statusLabel =
    entry.status === "running"
      ? "执行中"
      : entry.status === "error"
        ? "异常"
        : "已完成";

  const roleText = entry.role?.trim() || "子 Agent";
  const roleStyle = getRoleStyle(entry.role);
  const steps: SubagentStep[] =
    entry.steps && entry.steps.length > 0
      ? entry.steps
      : entry.progress.map((msg, idx) => ({
          id: `legacy-${idx}`,
          tool: "Step",
          arg: msg,
          status:
            entry.status === "running" && idx === entry.progress.length - 1
              ? ("running" as const)
              : ("done" as const),
          summary: msg,
        }));

  const currentStepText =
    steps.length > 0
      ? steps[steps.length - 1].arg || steps[steps.length - 1].tool
      : entry.description;

  const metricParts: string[] = [];
  const toolCount = entry.toolCount ?? steps.length;
  if (toolCount > 0) metricParts.push(`${toolCount} 次工具`);
  const compactTok = formatCompactTokens(entry.tokens);
  if (compactTok) metricParts.push(`${compactTok} tokens`);
  if (entry.durationMs !== undefined && entry.durationMs >= 0) {
    metricParts.push(`${(entry.durationMs / 1000).toFixed(1)}s`);
  }

  return (
    <div
      data-testid={`subagent-card-${entry.taskId}`}
      className="relative overflow-hidden rounded-xl px-3.5 py-2.5 text-[12.5px]"
      style={{
        backgroundColor: "var(--bg-elevated)",
        boxShadow: "inset 0 0 0 1px var(--border-hairline)",
        borderLeft: `2.5px solid ${statusColor}`,
      }}
    >
      <div className="flex w-full items-center gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          data-expanded={expanded}
          onClick={() => setStoredExpanded(!expanded)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <span
            className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-semibold"
            style={{ backgroundColor: roleStyle.bg, color: roleStyle.fg }}
          >
            {roleText}
          </span>

          <span
            className="min-w-0 flex-1 truncate font-medium"
            style={{ color: "var(--text-primary)" }}
          >
            {entry.title}
          </span>

          {entry.model && (
            <span
              className="hidden shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] sm:inline-flex"
              style={{
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-secondary)",
              }}
            >
              {entry.model}
              {entry.effort ? ` · ${entry.effort}` : ""}
            </span>
          )}

          {metricParts.length > 0 && (
            <span
              className="shrink-0 font-mono text-[10.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              {metricParts.join(" · ")}
            </span>
          )}

          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium"
            style={{ color: statusColor }}
          >
            {entry.status === "running" ? (
              <GitBranch className="size-3 animate-pulse" />
            ) : entry.status === "error" ? (
              <XCircle className="size-3" />
            ) : (
              <Check className="size-3" />
            )}
            <span>{statusLabel}</span>
          </span>

          <ChevronRight
            className="cds-chevron-right size-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
        </button>

        {entry.status === "running" && sessionId && (
          <button
            type="button"
            aria-label="停止子 Agent"
            title="停止子 Agent"
            disabled={stopping}
            onClick={(e) => {
              e.stopPropagation();
              setStopping(true);
              void getNavisApi()
                .cowork.stopSubagent({ sessionId, taskId: entry.taskId })
                .catch(() => setStopping(false));
            }}
            className="inline-flex shrink-0 items-center justify-center rounded-md p-1 transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
            style={{ color: "var(--danger)" }}
          >
            <Square className="size-3 fill-current" />
          </button>
        )}
      </div>

      {!expanded && entry.status === "running" && currentStepText && (
        <div
          className="cds-shimmer-text mt-1.5 truncate pl-2 font-mono text-[11px]"
          style={{ color: "var(--text-muted)" }}
        >
          {currentStepText}
        </div>
      )}

      <div className="cds-accordion" data-expanded={expanded}>
        <div>
          <div className="mt-2.5 space-y-2.5">
            {entry.description && (
              <div
                className="text-[12px] leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {entry.description}
              </div>
            )}

            {steps.length > 0 && (
              <div
                className="space-y-0.5 border-l-[1.5px] pl-2.5"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                {steps.map((st) => (
                  <ChildStepRow key={st.id} step={st} />
                ))}
              </div>
            )}

            {entry.summary && (
              <div
                className="border-t pt-2.5 text-[12.5px] select-text"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <MarkdownView content={entry.summary} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ParallelSubagentGroup({
  entries,
  sessionId,
}: {
  entries: SubagentTimelineEntry[];
  sessionId?: string;
}) {
  const [groupExpanded, setGroupExpanded] = useState<boolean | null>(null);
  const doneCount = entries.filter((e) => e.status === "done").length;
  const runningCount = entries.filter((e) => e.status === "running").length;

  return (
    <div data-testid="parallel-subagent-group" className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <div
          className="flex items-center gap-1.5 text-[11.5px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          <Layers className="size-3.5" style={{ color: "var(--accent)" }} />
          <span>
            并行子 Agent 组（{entries.length} 个）·{" "}
            {runningCount > 0
              ? `${runningCount} 运行中，${doneCount} 已完成`
              : `${doneCount} 已完成`}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setGroupExpanded((prev) => !(prev ?? false))}
          className="cds-ghost-btn rounded-md px-2 py-0.5 text-[11px]"
          style={{ color: "var(--text-muted)" }}
        >
          {groupExpanded ? "全部收起" : "全部展开"}
        </button>
      </div>

      <div className="space-y-2">
        {entries.map((item) => (
          <SubagentTreeCard
            key={item.id}
            entry={item}
            sessionId={sessionId}
            forceExpanded={groupExpanded}
          />
        ))}
      </div>
    </div>
  );
}

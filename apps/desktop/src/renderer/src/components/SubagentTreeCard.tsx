import type { SubagentStep, TimelineEntry } from "@navis/ipc-contract";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  GitBranch,
  Layers,
  Lock,
  Square,
  XCircle,
} from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { formatCompactTokens } from "../lib/modelConfig";
import { MOTION_TRANSITION } from "../lib/motion/presets";
import { getNavisApi } from "../lib/navisClient";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { MarkdownView } from "./MarkdownView";
import { prefersReducedMotion, useElapsedSeconds } from "./turnStatus/hooks";
import { useExpansionOpen } from "./turnStatus/turnExpansionStore";

export type SubagentTimelineEntry = Extract<
  TimelineEntry,
  { kind: "subagent" }
> & {
  partialOutput?: string;
};

/**
 * Zero-purple mineral palette aligned with Navis Visual Design System:
 * Explore (emerald), Plan (K8s cobalt), Review (mineral slate-blue), General (accent teal).
 */
const ROLE_BADGE_STYLES: Record<
  string,
  { bg: string; fg: string; readOnly: boolean }
> = {
  explore: {
    bg: "var(--sem-success-soft)",
    fg: "var(--sem-success)",
    readOnly: true,
  },
  plan: {
    bg: "var(--ws-k8s-soft)",
    fg: "var(--ws-k8s)",
    readOnly: true,
  },
  review: {
    bg: "var(--sem-reasoning-soft)",
    fg: "var(--sem-reasoning)",
    readOnly: true,
  },
  general: {
    bg: "var(--accent-soft)",
    fg: "var(--accent)",
    readOnly: false,
  },
};

const MAX_STAGGER_DELAY_SEC = 0.16; // 160ms total stagger cap
const STAGGER_STEP_SEC = 0.04;

export function computeStaggerDelay(index: number): number {
  if (index <= 0) return 0;
  return Math.min(index * STAGGER_STEP_SEC, MAX_STAGGER_DELAY_SEC);
}

function getRoleStyle(role?: string) {
  const key = (role ?? "").trim().toLowerCase();
  return (
    ROLE_BADGE_STYLES[key] ?? {
      bg: "var(--accent-soft)",
      fg: "var(--accent)",
      readOnly: false,
    }
  );
}

function formatCostUsd(costUsd?: number): string | null {
  if (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd < 0) {
    return null;
  }
  if (costUsd === 0) return "$0.00";
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
  return `$${costUsd.toFixed(3)}`;
}

function isReadOnlyBlockedStep(step: SubagentStep): boolean {
  const combined = `${step.tool} ${step.arg ?? ""} ${step.summary ?? ""}`;
  return /read_only_session_blocked|只读拒绝|只读会话拦截|只读会话禁止/.test(
    combined,
  );
}

function ChildStepRow({
  step,
  index,
}: {
  step: SubagentStep;
  index: number;
}) {
  const [open, setOpen] = useState(false);
  const reduced = prefersReducedMotion();
  const hasDetail = Boolean(step.summary && step.summary !== step.arg);
  const blockedReadOnly = isReadOnlyBlockedStep(step);
  const dotColor = blockedReadOnly
    ? "var(--sem-warning)"
    : step.status === "stopped"
      ? "var(--ink-tertiary)"
      : step.status === "running"
        ? "var(--accent)"
        : step.status === "truncated"
          ? "var(--sem-warning)"
          : step.status === "error"
            ? "var(--sem-danger)"
            : "var(--sem-success)";

  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, x: -6 }}
      animate={{ opacity: 1, x: 0 }}
      transition={
        reduced
          ? { duration: 0 }
          : {
              ...MOTION_TRANSITION.listItem,
              delay: computeStaggerDelay(index),
            }
      }
      className="space-y-1"
    >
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
        {blockedReadOnly && (
          <span
            className="shrink-0 rounded px-1 py-0.5 font-sans text-[10px] font-medium"
            style={{
              backgroundColor: "var(--sem-warning-soft)",
              color: "var(--sem-warning)",
            }}
          >
            只读拒绝
          </span>
        )}
        <span
          className="shrink-0 font-mono text-[11px] font-medium"
          style={{ color: "var(--ink-primary)" }}
        >
          {step.tool}
        </span>
        {step.arg && (
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px]"
            style={{ color: "var(--ink-tertiary)" }}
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
            style={{ color: "var(--ink-tertiary)" }}
          />
        )}
      </button>

      {open && step.summary && (
        <div
          className="ml-4 rounded-lg px-2.5 py-1.5 text-[11.5px] leading-relaxed select-text"
          style={{
            backgroundColor: "var(--bg-canvas)",
            color: "var(--ink-secondary)",
          }}
        >
          {step.summary}
        </div>
      )}
    </motion.div>
  );
}

interface SubagentStatusMeta {
  color: string;
  softBg: string;
  label: string;
  icon: "running" | "done" | "truncated" | "error" | "stopped";
}

function getSubagentStatusMeta(
  status: SubagentTimelineEntry["status"],
): SubagentStatusMeta {
  switch (status) {
    case "running":
      return {
        color: "var(--accent)",
        softBg: "var(--accent-soft)",
        label: "执行中",
        icon: "running",
      };
    case "done":
      return {
        color: "var(--sem-success)",
        softBg: "var(--sem-success-soft)",
        label: "已完成",
        icon: "done",
      };
    case "truncated":
      return {
        color: "var(--sem-warning)",
        softBg: "var(--sem-warning-soft)",
        label: "已截断 · 达到上限",
        icon: "truncated",
      };
    case "error":
      return {
        color: "var(--sem-danger)",
        softBg: "var(--sem-danger-soft)",
        label: "失败",
        icon: "error",
      };
    case "stopped":
      return {
        color: "var(--ink-tertiary)",
        softBg: "var(--bg-hover)",
        label: "已中止",
        icon: "stopped",
      };
  }
}

export interface SubagentTreeCardProps {
  entry: SubagentTimelineEntry;
  sessionId?: string;
  parentProvider?: string;
  staggerIndex?: number;
  onStop?: (taskId: string) => void;
}

export function SubagentTreeCard({
  entry,
  sessionId,
  parentProvider,
  staggerIndex = 0,
  onStop,
}: SubagentTreeCardProps) {
  const [expanded, setStoredExpanded] = useExpansionOpen(
    `${sessionId ?? "default"}:subagent:${entry.taskId}`,
  );
  const [stopping, setStopping] = useState(false);
  const reduced = prefersReducedMotion();

  const storeParentProvider = useAppStore((s) => {
    const profileId = s.activeSession?.profileId;
    if (!profileId) return undefined;
    return s.profiles.find((p) => p.id === profileId)?.provider;
  });

  const effectiveParentProvider = parentProvider ?? storeParentProvider;
  const isCrossProvider = Boolean(
    entry.provider &&
      effectiveParentProvider &&
      entry.provider.trim().toLowerCase() !==
        effectiveParentProvider.trim().toLowerCase(),
  );

  const elapsed = useElapsedSeconds(
    entry.status === "running",
    entry.startedAt ?? entry.timestamp,
    1,
  );

  const statusMeta = getSubagentStatusMeta(entry.status);
  const roleText = entry.role?.trim() || "子智能体";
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

  const modelChipText = [entry.provider, entry.model, entry.effort]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(" · ");

  const metricParts: string[] = [];
  const toolCount = entry.toolCount ?? steps.length;
  if (toolCount > 0) metricParts.push(`${toolCount} 次工具`);
  const compactTok = formatCompactTokens(entry.tokens);
  if (compactTok) metricParts.push(`${compactTok} tokens`);
  const costText = formatCostUsd(entry.costUsd);
  if (costText) metricParts.push(costText);
  if (entry.status === "running" && elapsed !== undefined) {
    metricParts.push(`${elapsed}s`);
  } else if (entry.durationMs !== undefined && entry.durationMs >= 0) {
    metricParts.push(`${(entry.durationMs / 1000).toFixed(1)}s`);
  }

  // R22: preserve partial output for truncated; never show placeholder "Subagent completed." on error
  const rawBodyText = entry.summary ?? entry.partialOutput ?? "";
  const sanitizedErrorText =
    entry.status === "error"
      ? rawBodyText.trim() && rawBodyText.trim() !== "Subagent completed."
        ? rawBodyText.trim()
        : entry.stopReason
          ? `子任务执行失败（stopReason: ${entry.stopReason}）`
          : "子任务执行失败，未返回有效结果"
      : rawBodyText;

  const handleStopClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (onStop) {
      setStopping(true);
      onStop(entry.taskId);
      return;
    }
    if (!sessionId) return;
    setStopping(true);
    void getNavisApi()
      .cowork.stopSubagent({ sessionId, taskId: entry.taskId })
      .then(({ ok }) => {
        if (!ok) throw new Error("停止请求未被接受");
      })
      .catch(() => {
        setStopping(false);
        useAppStore.getState().showToast("无法停止子智能体，请重试");
      });
  };

  return (
    <motion.div
      data-testid={`subagent-card-${entry.taskId}`}
      data-subagent-status={entry.status}
      initial={reduced ? false : { opacity: 0, x: -6 }}
      animate={{ opacity: 1, x: 0 }}
      transition={
        reduced
          ? { duration: 0 }
          : {
              ...MOTION_TRANSITION.listItem,
              delay: computeStaggerDelay(staggerIndex),
            }
      }
      className="relative overflow-hidden rounded-xl px-3.5 py-2.5 text-[12.5px]"
      style={{
        backgroundColor: "var(--bg-elevated)",
        boxShadow: "inset 0 0 0 1px var(--border-hairline)",
        borderLeft: `3px solid ${statusMeta.color}`,
      }}
    >
      <div className="flex w-full items-center gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          data-expanded={expanded}
          onClick={() => setStoredExpanded(!expanded)}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left sm:flex-nowrap"
        >
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-semibold"
            style={{ backgroundColor: roleStyle.bg, color: roleStyle.fg }}
          >
            <span>{roleText}</span>
            {roleStyle.readOnly && (
              <Lock className="size-2.5" aria-label="只读角色" />
            )}
          </span>

          <span
            className="min-w-0 flex-1 truncate font-medium"
            style={{ color: "var(--ink-primary)" }}
          >
            {entry.title}
          </span>

          {modelChipText && (
            <span
              data-testid={`subagent-model-chip-${entry.taskId}`}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px]"
              style={{
                backgroundColor: "var(--bg-surface-2)",
                color: "var(--ink-secondary)",
              }}
            >
              <span>{modelChipText}</span>
              {isCrossProvider && (
                <span
                  data-testid="subagent-cross-provider-badge"
                  className="rounded px-1 py-0.2 font-sans text-[9.5px] font-semibold"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  跨商
                </span>
              )}
            </span>
          )}

          {metricParts.length > 0 && (
            <span
              data-testid={`subagent-metrics-${entry.taskId}`}
              className="shrink-0 font-mono text-[10.5px] tabular-nums"
              style={{ color: "var(--ink-tertiary)" }}
            >
              {metricParts.join(" · ")}
            </span>
          )}

          <span
            data-testid={`subagent-status-${entry.taskId}`}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: statusMeta.softBg,
              color: statusMeta.color,
            }}
          >
            {statusMeta.icon === "running" ? (
              <GitBranch className="size-3 animate-pulse" />
            ) : statusMeta.icon === "truncated" ? (
              <AlertTriangle className="size-3" />
            ) : statusMeta.icon === "stopped" ? (
              <Square className="size-3" />
            ) : statusMeta.icon === "error" ? (
              <XCircle className="size-3" />
            ) : (
              <Check className="size-3" />
            )}
            <span>{statusMeta.label}</span>
          </span>

          <ChevronRight
            className={cn(
              "cds-chevron-right size-3.5 shrink-0 transition-transform duration-150",
              expanded && "rotate-90",
            )}
            style={{ color: "var(--ink-tertiary)" }}
          />
        </button>

        {entry.status === "running" && (sessionId || onStop) && (
          <button
            type="button"
            aria-label="停止子智能体"
            title="停止子智能体"
            disabled={stopping}
            onClick={handleStopClick}
            className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md p-1 transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
            style={{ color: "var(--sem-danger)" }}
          >
            <Square className="size-3 fill-current" />
          </button>
        )}
      </div>

      {/* Collapsed preview hints for running / truncated / error states */}
      {!expanded && entry.status === "running" && currentStepText && (
        <div
          className="cds-shimmer-text mt-1.5 truncate pl-2 font-mono text-[11px]"
          style={{ color: "var(--ink-tertiary)" }}
        >
          {currentStepText}
        </div>
      )}

      {!expanded && entry.status === "truncated" && (
        <div
          data-testid={`subagent-truncated-hint-${entry.taskId}`}
          className="mt-1.5 flex items-center justify-between gap-2 rounded-lg px-2.5 py-1 text-[11px]"
          style={{
            backgroundColor: "var(--sem-warning-soft)",
            color: "var(--sem-warning)",
          }}
        >
          <span className="truncate">
            达到输出上限（{entry.stopReason ?? "length"}）· 已保留部分输出
          </span>
          <button
            type="button"
            onClick={() => setStoredExpanded(true)}
            className="shrink-0 font-medium underline"
          >
            展开部分输出
          </button>
        </div>
      )}

      {!expanded && entry.status === "error" && (
        <div
          data-testid={`subagent-error-preview-${entry.taskId}`}
          className="mt-1.5 truncate rounded-lg px-2.5 py-1 text-[11px]"
          style={{
            backgroundColor: "var(--sem-danger-soft)",
            color: "var(--sem-danger)",
          }}
        >
          {sanitizedErrorText.split(/\r?\n/)[0]}
        </div>
      )}

      <div className="cds-accordion" data-expanded={expanded}>
        <div>
          <div className="mt-2.5 space-y-2.5">
            {entry.description && (
              <div
                className="text-[12px] leading-relaxed"
                style={{ color: "var(--ink-secondary)" }}
              >
                {entry.description}
              </div>
            )}

            {steps.length > 0 && (
              <div
                className="space-y-0.5 border-l-[1.5px] pl-2.5"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                {steps.map((st, idx) => (
                  <ChildStepRow key={st.id} step={st} index={idx} />
                ))}
              </div>
            )}

            {entry.status === "truncated" && (
              <div
                data-testid={`subagent-truncated-banner-${entry.taskId}`}
                className="rounded-lg border px-2.5 py-1.5 text-[11.5px]"
                style={{
                  backgroundColor: "var(--sem-warning-soft)",
                  borderColor: "var(--sem-warning-border)",
                  color: "var(--sem-warning)",
                }}
              >
                输出达到上限已截断（stopReason: {entry.stopReason ?? "length"}），以下为已保留的部分结果：
              </div>
            )}

            {entry.status === "error" ? (
              <div
                data-testid={`subagent-error-detail-${entry.taskId}`}
                className="rounded-lg border px-2.5 py-2 text-[12px] select-text"
                style={{
                  backgroundColor: "var(--sem-danger-soft)",
                  borderColor: "var(--sem-danger-border)",
                  color: "var(--sem-danger)",
                }}
              >
                {sanitizedErrorText}
              </div>
            ) : (
              sanitizedErrorText && (
                <div
                  data-testid={`subagent-output-${entry.taskId}`}
                  className="border-t pt-2.5 text-[12.5px] select-text"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <MarkdownView content={sanitizedErrorText} />
                </div>
              )
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}

export function ParallelSubagentGroup({
  entries,
  sessionId,
  parentProvider,
  nested = false,
}: {
  nested?: boolean;
  entries: SubagentTimelineEntry[];
  sessionId?: string;
  parentProvider?: string;
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const doneCount = entries.filter((e) => e.status === "done").length;
  const runningCount = entries.filter((e) => e.status === "running").length;
  const truncatedCount = entries.filter((e) => e.status === "truncated").length;
  const failedCount = entries.filter((e) => e.status === "error").length;
  const stoppedCount = entries.filter((e) => e.status === "stopped").length;

  const totalTokens = entries.reduce((sum, e) => sum + (e.tokens ?? 0), 0);
  const compactTok = formatCompactTokens(totalTokens || undefined);

  const open =
    nested || (expanded ?? (runningCount > 0 || failedCount > 0 || truncatedCount > 0));

  const summary = [
    `${entries.length} 个子智能体`,
    runningCount && `${runningCount} 个运行中`,
    doneCount && `${doneCount} 个已完成`,
    truncatedCount && `${truncatedCount} 个已截断`,
    stoppedCount && `${stoppedCount} 个已中止`,
    failedCount && `${failedCount} 个失败`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div data-testid="parallel-subagent-group" className="space-y-2">
      {!nested && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
          className="cds-ghost-btn flex w-full items-center gap-2 rounded-lg p-1 text-left text-xs"
          style={{
            color: failedCount
              ? "var(--sem-danger)"
              : truncatedCount
                ? "var(--sem-warning)"
                : "var(--ink-secondary)",
          }}
        >
          <Layers className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{summary}</span>
          {compactTok && (
            <span
              className="shrink-0 font-mono text-[10.5px] tabular-nums"
              style={{ color: "var(--ink-tertiary)" }}
            >
              {compactTok} tok
            </span>
          )}
          <ChevronRight
            className={cn(
              "size-3.5 shrink-0 transition-transform duration-150",
              open && "rotate-90",
            )}
          />
        </button>
      )}
      {open &&
        entries.map((item, idx) => (
          <SubagentTreeCard
            key={item.taskId}
            entry={item}
            sessionId={sessionId}
            parentProvider={parentProvider}
            staggerIndex={idx}
          />
        ))}
    </div>
  );
}

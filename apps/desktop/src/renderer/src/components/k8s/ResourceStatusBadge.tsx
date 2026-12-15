import type { K8sClusterStatus } from "@navis/ipc-contract";
import { AlertTriangle, Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "../../lib/utils";
import { Button, Popover } from "../ui";

export type StatusTone = "success" | "warning" | "danger" | "muted" | "info";

export function classifyK8sStatusTone(status: string): StatusTone {
  const s = status.trim().toLowerCase();
  if (!s) return "muted";
  if (
    s === "running" ||
    s === "ready" ||
    s === "active" ||
    s === "bound" ||
    s === "available" ||
    s === "healthy" ||
    s === "access_granted" ||
    s === "true" ||
    s === "normal"
  ) {
    return "success";
  }
  if (
    s === "pending" ||
    s === "containercreating" ||
    s === "podinitializing" ||
    s === "terminating" ||
    s === "connecting" ||
    s === "reconnecting" ||
    s === "starting" ||
    s === "init" ||
    s.startsWith("init:") ||
    s === "warning" ||
    s === "degraded" ||
    s === "cordoned"
  ) {
    return "warning";
  }
  if (
    s === "crashloopbackoff" ||
    s === "error" ||
    s === "failed" ||
    s === "imagepullbackoff" ||
    s === "errimagepull" ||
    s === "oomkilled" ||
    s === "notready" ||
    s === "unknown" ||
    s === "access_denied" ||
    s === "offline" ||
    s === "evicted" ||
    s === "createcontainerconfigerror" ||
    s === "invalidimagename"
  ) {
    return "danger";
  }
  if (
    s === "succeeded" ||
    s === "complete" ||
    s === "completed" ||
    s === "disconnected" ||
    s === "stopped" ||
    s === "paused"
  ) {
    return "muted";
  }
  return "info";
}

function isTransitionalPhase(status: string): boolean {
  const s = status.trim().toLowerCase();
  return (
    s === "pending" ||
    s === "terminating" ||
    s === "containercreating" ||
    s === "podinitializing" ||
    s === "init" ||
    s.startsWith("init:") ||
    s === "connecting" ||
    s === "reconnecting" ||
    s === "starting"
  );
}

function getToneStyles(tone: StatusTone): {
  color: string;
  bg: string;
  border: string;
  dot: string;
} {
  switch (tone) {
    case "success":
      return {
        color: "var(--success)",
        bg: "var(--success-soft)",
        border: "color-mix(in srgb, var(--success) 28%, transparent)",
        dot: "var(--success)",
      };
    case "warning":
      return {
        color: "var(--warning)",
        bg: "var(--warning-soft)",
        border: "color-mix(in srgb, var(--warning) 30%, transparent)",
        dot: "var(--warning)",
      };
    case "danger":
      return {
        color: "var(--danger)",
        bg: "var(--danger-soft)",
        border: "color-mix(in srgb, var(--danger) 30%, transparent)",
        dot: "var(--danger)",
      };
    case "info":
      return {
        color: "var(--accent)",
        bg: "var(--accent-soft)",
        border: "color-mix(in srgb, var(--accent) 28%, transparent)",
        dot: "var(--accent)",
      };
    case "muted":
    default:
      return {
        color: "var(--text-secondary)",
        bg: "var(--bg-active)",
        border: "var(--border-subtle)",
        dot: "var(--text-muted)",
      };
  }
}

export interface ResourceStatusBadgeProps {
  status: string;
  warnings?: string[];
  compact?: boolean;
  onDiagnose?: () => void;
  className?: string;
}

export function ResourceStatusBadge({
  status,
  warnings,
  compact = false,
  onDiagnose,
  className,
}: ResourceStatusBadgeProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const hasWarnings = Boolean(warnings && warnings.length > 0);
  const effectiveTone =
    hasWarnings && classifyK8sStatusTone(status) === "success"
      ? "warning"
      : classifyK8sStatusTone(status);
  const palette = getToneStyles(effectiveTone);
  const showHalo = isTransitionalPhase(status);

  return (
    <span
      className={cn("relative inline-flex items-center gap-1.5", className)}
    >
      <span
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md font-medium whitespace-nowrap",
          compact
            ? "px-1.5 py-0.5 text-[11px]"
            : "border px-2 py-0.5 text-[11.5px]",
        )}
        style={{
          color: palette.color,
          backgroundColor: palette.bg,
          borderColor: compact ? undefined : palette.border,
        }}
      >
        <span className="relative inline-flex shrink-0 items-center justify-center">
          {showHalo && (
            <span
              className="cds-working-halo absolute size-2.5 rounded-full"
              style={{ backgroundColor: palette.dot }}
            />
          )}
          <span
            className="size-1.5 rounded-full"
            style={{ backgroundColor: palette.dot }}
          />
        </span>
        <span>{status || "Unknown"}</span>
      </span>

      {hasWarnings && (
        <>
          <button
            ref={triggerRef}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPopoverOpen((v) => !v);
            }}
            className="cds-icon-press inline-flex size-5 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--warning)" }}
            title="查看异常告警详情"
            aria-label="查看异常告警详情"
            aria-expanded={popoverOpen}
          >
            <AlertTriangle className="size-3.5" />
          </button>

          <Popover
            open={popoverOpen}
            onOpenChange={setPopoverOpen}
            anchorRef={triggerRef}
            align="start"
            side="bottom"
            ariaLabel="异常告警详情"
            className="w-72 p-3 text-left"
          >
            <div onClick={(e) => e.stopPropagation()}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span
                  className="flex items-center gap-1.5 text-[12px] font-semibold"
                  style={{ color: "var(--warning)" }}
                >
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span>异常告警 ({warnings!.length})</span>
                </span>
                {onDiagnose && (
                  <Button
                    variant="ai"
                    size="xs"
                    leftIcon={<Sparkles className="size-3" />}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPopoverOpen(false);
                      onDiagnose();
                    }}
                  >
                    AI 诊断
                  </Button>
                )}
              </div>
              <ul className="max-h-40 space-y-1.5 overflow-y-auto text-[11.5px]">
                {warnings!.map((w, idx) => (
                  <li
                    key={`${idx}-${w.slice(0, 24)}`}
                    className="rounded-md px-2 py-1.5 leading-relaxed select-text"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {w}
                  </li>
                ))}
              </ul>
            </div>
          </Popover>
        </>
      )}
    </span>
  );
}

export interface ClusterStatusLedProps {
  status: K8sClusterStatus;
  size?: "sm" | "md";
  showLabel?: boolean;
  className?: string;
}

const CLUSTER_STATUS_LABELS: Record<K8sClusterStatus, string> = {
  disconnected: "未连接",
  connecting: "连接中",
  access_granted: "已连接",
  access_denied: "认证拒绝",
  offline: "离线",
  error: "错误",
};

export function ClusterStatusLed({
  status,
  size = "sm",
  showLabel = false,
  className,
}: ClusterStatusLedProps) {
  const tone = classifyK8sStatusTone(status);
  const palette = getToneStyles(tone);
  const dotSize = size === "sm" ? "size-2" : "size-2.5";

  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <span className="relative inline-flex shrink-0 items-center justify-center">
        {isTransitionalPhase(status) && (
          <span
            className={cn(
              "cds-working-halo absolute rounded-full",
              size === "sm" ? "size-3" : "size-3.5",
            )}
            style={{ backgroundColor: palette.dot }}
          />
        )}
        <span
          className={cn("rounded-full", dotSize)}
          style={{ backgroundColor: palette.dot }}
          title={CLUSTER_STATUS_LABELS[status]}
        />
      </span>
      {showLabel && (
        <span
          className="text-[11.5px] font-medium"
          style={{ color: palette.color }}
        >
          {CLUSTER_STATUS_LABELS[status]}
        </span>
      )}
    </span>
  );
}

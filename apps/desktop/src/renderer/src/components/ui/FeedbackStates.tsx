import { AlertCircle, Inbox, RotateCw, Sparkles } from "lucide-react";
import type * as React from "react";
import { useEffect, useState } from "react";
import { cn } from "../../lib/utils";
import { Button } from "./Button";

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

/**
 * Centered editorial empty-state feedback card.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center px-6 py-10 text-center",
        className,
      )}
    >
      <div
        className="mb-3 flex size-10 items-center justify-center rounded-2xl"
        style={{
          backgroundColor: "var(--bg-hover)",
          color: "var(--text-muted)",
        }}
      >
        {icon ?? <Inbox className="size-5" aria-hidden="true" />}
      </div>
      <div
        className="text-[13.5px] font-medium"
        style={{ color: "var(--text-primary)" }}
      >
        {title}
      </div>
      {description && (
        <p
          className="mt-1 max-w-sm text-[12px] leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export interface ErrorStateProps {
  title?: string;
  message: string;
  details?: string;
  onRetry?: () => void;
  onDiagnose?: () => void;
  retryLabel?: string;
  diagnoseLabel?: string;
  className?: string;
}

/**
 * Structured error state with optional retry and Cowork AI diagnosis triggers.
 */
export function ErrorState({
  title = "加载失败",
  message,
  details,
  onRetry,
  onDiagnose,
  retryLabel = "重试",
  diagnoseLabel = "AI 诊断",
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center justify-center px-6 py-10 text-center",
        className,
      )}
    >
      <div
        className="mb-3 flex size-10 items-center justify-center rounded-2xl"
        style={{
          backgroundColor: "var(--danger-soft)",
          color: "var(--danger)",
        }}
      >
        <AlertCircle className="size-5" aria-hidden="true" />
      </div>
      <div
        className="text-[13.5px] font-semibold"
        style={{ color: "var(--text-primary)" }}
      >
        {title}
      </div>
      <p
        className="mt-1 max-w-md text-[12.5px] leading-relaxed break-words"
        style={{ color: "var(--text-secondary)" }}
      >
        {message}
      </p>
      {details && (
        <pre
          className="mt-2.5 max-h-28 max-w-md overflow-auto rounded-xl px-3 py-2 text-left text-[11px]"
          style={{
            backgroundColor: "var(--bg-code)",
            color: "var(--text-muted)",
            border: "1px solid var(--border-hairline)",
          }}
        >
          {details}
        </pre>
      )}
      {(onRetry || onDiagnose) && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {onRetry && (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<RotateCw className="size-3.5" aria-hidden="true" />}
              onClick={onRetry}
            >
              {retryLabel}
            </Button>
          )}
          {onDiagnose && (
            <Button
              variant="ai"
              size="sm"
              leftIcon={<Sparkles className="size-3.5" aria-hidden="true" />}
              onClick={onDiagnose}
            >
              {diagnoseLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function useSettleDelay(delayMs: number): boolean {
  const [settled, setSettled] = useState(delayMs <= 0);

  useEffect(() => {
    if (delayMs <= 0) {
      setSettled(true);
      return undefined;
    }
    setSettled(false);
    const timer = setTimeout(() => setSettled(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);

  return settled;
}

export interface TableSkeletonProps {
  rows?: number;
  columns?: number;
  delayMs?: number;
  className?: string;
}

/**
 * Skeleton placeholder for tables, gated by a 500ms Settle Slot to avoid
 * flashing on fast responses.
 */
export function TableSkeleton({
  rows = 6,
  columns = 4,
  delayMs = 500,
  className,
}: TableSkeletonProps) {
  const settled = useSettleDelay(delayMs);
  if (!settled) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="table-skeleton"
      className={cn("space-y-2.5 p-4", className)}
    >
      <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: columns }).map((_, c) => (
          <div key={`hdr-${c}`} className="cds-skel h-3.5 w-3/4" />
        ))}
      </div>
      <div className="space-y-2 pt-1">
        {Array.from({ length: rows }).map((_, r) => (
          <div
            key={`row-${r}`}
            className="grid gap-3 py-1.5"
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              borderTop: "1px solid var(--border-hairline)",
            }}
          >
            {Array.from({ length: columns }).map((_, c) => (
              <div
                key={`cell-${r}-${c}`}
                className="cds-skel h-3.5"
                style={{ width: c === 0 ? "85%" : c % 2 === 0 ? "60%" : "72%" }}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export interface DetailSkeletonProps {
  lines?: number;
  showHeader?: boolean;
  delayMs?: number;
  className?: string;
}

/**
 * Skeleton placeholder for detail drawers/inspectors, gated by a 500ms Settle Slot.
 */
export function DetailSkeleton({
  lines = 5,
  showHeader = true,
  delayMs = 500,
  className,
}: DetailSkeletonProps) {
  const settled = useSettleDelay(delayMs);
  if (!settled) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="detail-skeleton"
      className={cn("space-y-3 p-4", className)}
    >
      {showHeader && (
        <div className="space-y-2 pb-2">
          <div className="cds-skel h-5 w-1/3" />
          <div className="cds-skel h-3 w-1/2" />
        </div>
      )}
      <div className="space-y-2.5">
        {Array.from({ length: lines }).map((_, idx) => (
          <div
            key={`line-${idx}`}
            className="cds-skel h-3.5"
            style={{
              width: idx === lines - 1 ? "45%" : idx % 2 === 0 ? "90%" : "76%",
            }}
          />
        ))}
      </div>
    </div>
  );
}

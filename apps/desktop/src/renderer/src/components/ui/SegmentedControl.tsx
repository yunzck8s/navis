import type * as React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../lib/utils";

export interface SegmentedControlOption<T extends string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedControlOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
  ariaLabel?: string;
  className?: string;
}

/**
 * Animated pill segmented control using `.cds-seg-thumb` with jsdom-safe fallback.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = "sm",
  ariaLabel,
  className,
}: SegmentedControlProps<T>) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [thumb, setThumb] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });

  const activeIdx = options.findIndex((o) => o.value === value);

  useLayoutEffect(() => {
    const activeEl = activeIdx >= 0 ? btnRefs.current[activeIdx] : null;
    if (!activeEl) {
      setThumb({ left: 0, width: 0 });
      return;
    }
    setThumb({
      left: activeEl.offsetLeft,
      width: activeEl.offsetWidth,
    });
  }, [activeIdx, options]);

  const hasMeasuredThumb = thumb.width > 0;

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "relative inline-flex items-center rounded-xl p-0.5 select-none",
        className,
      )}
      style={{
        backgroundColor: "var(--bg-sidebar)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      {hasMeasuredThumb && (
        <span
          aria-hidden="true"
          className="cds-seg-thumb pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-lg"
          style={{
            width: `${thumb.width}px`,
            transform: `translateX(${thumb.left}px)`,
            backgroundColor: "var(--bg-elevated)",
            boxShadow:
              "0 1px 2px rgba(0, 0, 0, 0.08), inset 0 0 0 1px var(--border-subtle)",
          }}
        />
      )}
      {options.map((opt, idx) => {
        const isActive = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={isActive}
            disabled={opt.disabled}
            onClick={() => {
              if (!opt.disabled && opt.value !== value) {
                onChange(opt.value);
              }
            }}
            className={cn(
              "relative z-10 inline-flex cursor-pointer items-center justify-center rounded-lg font-medium whitespace-nowrap transition-colors",
              size === "sm"
                ? "h-6 gap-1 px-2 text-[11.5px]"
                : "h-7 gap-1.5 px-2.5 text-[12.5px]",
              opt.disabled && "cursor-not-allowed opacity-45",
            )}
            style={{
              color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
              ...(!hasMeasuredThumb && isActive
                ? {
                    backgroundColor: "var(--bg-elevated)",
                    boxShadow: "inset 0 0 0 1px var(--border-subtle)",
                  }
                : undefined),
            }}
          >
            {opt.icon && (
              <span className="flex shrink-0 items-center">{opt.icon}</span>
            )}
            <span>{opt.label}</span>
            {opt.badge !== undefined && (
              <span
                className="rounded-md px-1 py-0.2 text-[10px] font-normal"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--text-muted)",
                }}
              >
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

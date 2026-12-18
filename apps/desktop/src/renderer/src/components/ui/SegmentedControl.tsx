import { LayoutGroup, motion } from "motion/react";
import type * as React from "react";
import { useId } from "react";
import { MOTION_SPRING } from "../../lib/motion/presets";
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
 * Animated pill segmented control backed by Motion `LayoutGroup` + `layoutId`
 * with interruptible `MOTION_SPRING.snappy` physics and tactile detent.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = "sm",
  ariaLabel,
  className,
}: SegmentedControlProps<T>) {
  const groupId = useId();

  return (
    <LayoutGroup id={`seg-group-${groupId}`}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={cn(
          "relative inline-flex items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-0.5 select-none",
          className,
        )}
      >
        {options.map((opt) => {
          const isActive = opt.value === value;
          return (
            <button
              key={opt.value}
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
                "relative z-10 inline-flex cursor-pointer items-center justify-center rounded-lg font-medium whitespace-nowrap transition-colors duration-120 ease-out active:not-disabled:scale-[0.97]",
                size === "sm"
                  ? "h-6 gap-1 px-2 text-[11.5px]"
                  : "h-7 gap-1.5 px-2.5 text-[12.5px]",
                opt.disabled && "cursor-not-allowed opacity-45",
              )}
              style={{
                color: isActive
                  ? "var(--ink-primary)"
                  : "var(--ink-secondary)",
              }}
            >
              {isActive && (
                <motion.span
                  layoutId={`seg-thumb-${groupId}`}
                  transition={MOTION_SPRING.snappy}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 -z-10 rounded-lg bg-[var(--bg-elevated)]"
                  style={{
                    boxShadow:
                      "0 1px 2px rgba(0, 0, 0, 0.08), inset 0 0 0 1px var(--border-subtle), var(--specular-top)",
                  }}
                />
              )}
              {opt.icon && (
                <span className="flex shrink-0 items-center">{opt.icon}</span>
              )}
              <span>{opt.label}</span>
              {opt.badge !== undefined && (
                <span className="rounded-md bg-[var(--bg-hover)] px-1 text-[10px] font-normal text-[var(--ink-tertiary)] tabular-nums">
                  {opt.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}

import { ChevronRight } from "lucide-react";
import type * as React from "react";
import { useId, useState } from "react";
import { cn } from "../../lib/utils";

export interface AccordionProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  badge?: React.ReactNode;
  icon?: React.ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  headerExtra?: React.ReactNode;
  variant?: "card" | "nav";
  className?: string;
  contentClassName?: string;
  children: React.ReactNode;
}

/**
 * Smooth grid-template-rows accordion supporting controlled and uncontrolled states.
 */
export function Accordion({
  title,
  subtitle,
  badge,
  icon,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  headerExtra,
  variant = "card",
  className,
  contentClassName,
  children,
}: AccordionProps) {
  const panelId = useId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;
  const isNav = variant === "nav";

  const toggle = () => {
    const next = !isOpen;
    if (!isControlled) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
  };

  return (
    <div
      data-accordion-variant={variant}
      className={cn(isNav ? "rounded-lg" : "rounded-xl", className)}
      style={
        isNav
          ? undefined
          : {
              backgroundColor: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
            }
      }
    >
      <div className={cn("flex items-center gap-1", !isNav && "pr-2")}>
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={panelId}
          data-expanded={isOpen ? "true" : "false"}
          onClick={toggle}
          className={cn(
            "navis-row-hover flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left",
            isNav ? "rounded-lg px-2 py-1.5" : "rounded-xl px-3 py-2",
          )}
          style={
            isNav
              ? {
                  color: isOpen
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                }
              : undefined
          }
        >
          <ChevronRight
            className="cds-chevron-right size-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
            aria-hidden="true"
          />
          {icon && (
            <span
              className="flex shrink-0 items-center"
              style={{
                color: isNav ? "var(--text-muted)" : "var(--text-secondary)",
              }}
            >
              {icon}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
            {title}
          </span>
          {subtitle && (
            <span
              className="truncate text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              {subtitle}
            </span>
          )}
          {badge !== undefined && (
            <span
              className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              {badge}
            </span>
          )}
        </button>
        {headerExtra && <div className="shrink-0">{headerExtra}</div>}
      </div>

      <div
        id={panelId}
        className="cds-accordion"
        data-expanded={isOpen ? "true" : "false"}
      >
        <div>
          <div
            className={cn(
              isNav
                ? "ml-3 border-l py-0.5 pl-2"
                : "px-3 pt-1 pb-3",
              contentClassName,
            )}
            style={
              isNav
                ? { borderColor: "var(--border-hairline)" }
                : { borderTop: "1px solid var(--border-hairline)" }
            }
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

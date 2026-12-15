import { Check } from "lucide-react";
import type * as React from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/utils";

export interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  align?: "start" | "center" | "end";
  side?: "bottom" | "top";
  sideOffset?: number;
  positionKey?: string | number;
  closeOnScroll?: boolean;
  className?: string;
  role?: React.AriaRole;
  ariaLabel?: string;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  children: React.ReactNode;
}

interface FloatingCoords {
  top: number;
  left: number;
  resolvedSide: "bottom" | "top";
}

function computePopoverCoords(
  anchorEl: HTMLElement | null,
  panelEl: HTMLElement | null,
  align: "start" | "center" | "end",
  side: "bottom" | "top",
  sideOffset: number,
): FloatingCoords {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const margin = 8;

  if (!anchorEl) {
    return { top: margin, left: margin, resolvedSide: side };
  }

  const a = anchorEl.getBoundingClientRect();
  const isZeroRect =
    a.width === 0 && a.height === 0 && a.top === 0 && a.left === 0;
  if (isZeroRect) {
    return { top: margin, left: margin, resolvedSide: side };
  }

  const p = panelEl?.getBoundingClientRect();
  const pw = p && p.width > 0 ? p.width : 220;
  const ph = p && p.height > 0 ? p.height : 160;

  let resolvedSide = side;
  let top =
    side === "bottom" ? a.bottom + sideOffset : a.top - ph - sideOffset;

  if (side === "bottom" && top + ph > vh - margin && a.top - ph - sideOffset >= margin) {
    resolvedSide = "top";
    top = a.top - ph - sideOffset;
  } else if (
    side === "top" &&
    top < margin &&
    a.bottom + sideOffset + ph <= vh - margin
  ) {
    resolvedSide = "bottom";
    top = a.bottom + sideOffset;
  }

  let left = a.left;
  if (align === "center") {
    left = a.left + (a.width - pw) / 2;
  } else if (align === "end") {
    left = a.right - pw;
  }

  const maxLeft = Math.max(margin, vw - pw - margin);
  const maxTop = Math.max(margin, vh - ph - margin);

  return {
    top: Math.min(Math.max(margin, top), maxTop),
    left: Math.min(Math.max(margin, left), maxLeft),
    resolvedSide,
  };
}

/**
 * Portal-rendered CDS popover anchored to a trigger element ref with
 * viewport boundary flip/clamping, outside-click dismissal, and Escape handling.
 */
export function Popover({
  open,
  onOpenChange,
  anchorRef,
  align = "start",
  side = "bottom",
  sideOffset = 6,
  positionKey,
  closeOnScroll = false,
  className,
  role = "dialog",
  ariaLabel,
  onKeyDown,
  children,
}: PopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<FloatingCoords>({
    top: 8,
    left: 8,
    resolvedSide: side,
  });

  const reposition = useCallback(() => {
    setCoords(
      computePopoverCoords(
        anchorRef.current,
        panelRef.current,
        align,
        side,
        sideOffset,
      ),
    );
  }, [anchorRef, align, side, sideOffset]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    void positionKey;
    reposition();
    const handleScroll = (e: Event) => {
      if (closeOnScroll) {
        if (
          e.target instanceof Node &&
          panelRef.current?.contains(e.target)
        ) {
          return;
        }
        onOpenChange(false);
        return;
      }
      reposition();
    };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open, reposition, positionKey, closeOnScroll, onOpenChange]);

  useEffect(() => {
    if (!open) return undefined;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      if (
        target instanceof Element &&
        target.closest('[aria-modal="true"], [role="dialog"]') !== null
      ) {
        return;
      }
      onOpenChange(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector('[aria-modal="true"]') !== null) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onOpenChange(false);
      }
    };
    document.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, anchorRef, onOpenChange]);

  if (!open || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      ref={panelRef}
      role={role}
      aria-label={ariaLabel}
      data-side={coords.resolvedSide}
      onKeyDown={onKeyDown}
      className={cn(
        "cds-popover-panel fixed z-[75] rounded-xl outline-none",
        className,
      )}
      style={{
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        color: "var(--text-primary)",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

export interface DropdownMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  checked?: boolean;
  separator?: boolean;
  onSelect?: () => void;
}

export interface DropdownMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  items: DropdownMenuItem[];
  align?: "start" | "center" | "end";
  side?: "bottom" | "top";
  positionKey?: string | number;
  closeOnScroll?: boolean;
  className?: string;
  ariaLabel?: string;
}

/**
 * Keyboard-navigable CDS dropdown menu built on top of Portal `Popover`.
 */
export function DropdownMenu({
  open,
  onOpenChange,
  anchorRef,
  items,
  align = "start",
  side = "bottom",
  positionKey,
  closeOnScroll,
  className,
  ariaLabel = "操作菜单",
}: DropdownMenuProps) {
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const enabledIndices = items
    .map((item, idx) => (!item.disabled && item.label ? idx : -1))
    .filter((idx) => idx >= 0);

  useEffect(() => {
    if (!open) {
      setActiveIndex(-1);
      return;
    }
    const first = enabledIndices[0] ?? -1;
    setActiveIndex(first);
    if (first >= 0) {
      queueMicrotask(() => {
        itemRefs.current[first]?.focus();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const selectItem = useCallback(
    (item: DropdownMenuItem) => {
      if (item.disabled) return;
      item.onSelect?.();
      onOpenChange(false);
    },
    [onOpenChange],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (enabledIndices.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const pos = enabledIndices.indexOf(activeIndex);
      const next = enabledIndices[(pos + 1) % enabledIndices.length];
      setActiveIndex(next);
      itemRefs.current[next]?.focus();
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      const pos = enabledIndices.indexOf(activeIndex);
      const prev =
        pos <= 0
          ? enabledIndices[enabledIndices.length - 1]
          : enabledIndices[pos - 1];
      setActiveIndex(prev);
      itemRefs.current[prev]?.focus();
      return;
    }

    if (e.key === "Home") {
      e.preventDefault();
      const first = enabledIndices[0];
      setActiveIndex(first);
      itemRefs.current[first]?.focus();
      return;
    }

    if (e.key === "End") {
      e.preventDefault();
      const last = enabledIndices[enabledIndices.length - 1];
      setActiveIndex(last);
      itemRefs.current[last]?.focus();
      return;
    }

    if (e.key === "Enter" || e.key === " ") {
      if (activeIndex >= 0 && items[activeIndex]) {
        e.preventDefault();
        selectItem(items[activeIndex]);
      }
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      anchorRef={anchorRef}
      align={align}
      side={side}
      positionKey={positionKey}
      closeOnScroll={closeOnScroll}
      role="menu"
      ariaLabel={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn("min-w-[180px] p-1.5", className)}
    >
      <div className="flex flex-col gap-0.5">
        {items.map((item, idx) => {
          const isActive = idx === activeIndex;
          return (
            <div key={item.id}>
              {item.separator && (
                <div
                  role="separator"
                  className="my-1 h-px"
                  style={{ backgroundColor: "var(--border-hairline)" }}
                />
              )}
              {item.label && (
                <button
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  title={item.disabled ? item.disabledReason : undefined}
                  onMouseEnter={() => {
                    if (!item.disabled) setActiveIndex(idx);
                  }}
                  onClick={() => selectItem(item)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors outline-none",
                    item.disabled && "cursor-not-allowed opacity-45",
                  )}
                  style={{
                    backgroundColor:
                      isActive && !item.disabled
                        ? item.danger
                          ? "var(--danger-soft)"
                          : "var(--bg-hover)"
                        : "transparent",
                    color: item.danger ? "var(--danger)" : "var(--text-primary)",
                  }}
                >
                  {item.checked !== undefined ? (
                    <span className="flex size-3.5 shrink-0 items-center justify-center">
                      {item.checked && (
                        <Check className="size-3.5" aria-hidden="true" />
                      )}
                    </span>
                  ) : (
                    item.icon && (
                      <span
                        className="flex size-3.5 shrink-0 items-center justify-center"
                        style={{
                          color: item.danger
                            ? "var(--danger)"
                            : "var(--text-secondary)",
                        }}
                      >
                        {item.icon}
                      </span>
                    )
                  )}
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.shortcut && (
                    <kbd
                      className="ml-2 shrink-0 text-[10.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {item.shortcut}
                    </kbd>
                  )}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </Popover>
  );
}

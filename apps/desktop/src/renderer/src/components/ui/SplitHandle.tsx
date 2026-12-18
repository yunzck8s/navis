import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/utils";

export interface SplitHandleProps {
  orientation?: "vertical" | "horizontal";
  onResizeDelta: (deltaPx: number) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onReset?: () => void;
  /** Highlights the rail when a panel crosses its magnetic snap-collapse threshold. */
  snapActive?: boolean;
  className?: string;
  ariaLabel?: string;
}

const HOVER_DWELL_MS = 80;

/**
 * GPU-composited resizable pane divider with a 6px hit target, 1px hairline rest state,
 * 80ms hover-dwell / instant drag 2px scaleX/scaleY accent bar, body cursor lock,
 * snap-collapse feedback, and double-click reset support.
 */
export function SplitHandle({
  orientation = "vertical",
  onResizeDelta,
  onDragStart,
  onDragEnd,
  onReset,
  snapActive = false,
  className,
  ariaLabel = "调整面板尺寸",
}: SplitHandleProps) {
  const [hoverArmed, setHoverArmed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPosRef = useRef<number>(0);
  const onResizeDeltaRef = useRef(onResizeDelta);
  const onDragEndRef = useRef(onDragEnd);
  onResizeDeltaRef.current = onResizeDelta;
  onDragEndRef.current = onDragEnd;

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) {
        clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!dragging) return undefined;

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor =
      orientation === "vertical" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";

    const handlePointerMove = (e: PointerEvent) => {
      const current = orientation === "vertical" ? e.clientX : e.clientY;
      const delta = current - lastPosRef.current;
      if (delta !== 0) {
        lastPosRef.current = current;
        onResizeDeltaRef.current(delta);
      }
    };

    const handlePointerUp = () => {
      setDragging(false);
      onDragEndRef.current?.();
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [dragging, orientation]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    lastPosRef.current = orientation === "vertical" ? e.clientX : e.clientY;
    onDragStart?.();
    setDragging(true);
  };

  const handleMouseEnter = () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => {
      setHoverArmed(true);
    }, HOVER_DWELL_MS);
  };

  const handleMouseLeave = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverArmed(false);
  };

  const isActive = hoverArmed || dragging || snapActive;
  const isVertical = orientation === "vertical";

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={ariaLabel}
      data-dragging={dragging ? "true" : "false"}
      data-snap-active={snapActive ? "true" : "false"}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className={cn(
        "relative flex shrink-0 items-center justify-center select-none outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]",
        isVertical
          ? "h-full w-[6px] cursor-col-resize"
          : "h-[6px] w-full cursor-row-resize",
        className,
      )}
    >
      {/* Static 1px hairline track */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none",
          isVertical ? "h-full w-px" : "h-px w-full",
        )}
        style={{ backgroundColor: "var(--border-hairline)" }}
      />
      {/* GPU-composited 2px accent indicator (transform + opacity only) */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute transition-[transform,opacity] duration-120 ease-[cubic-bezier(0.23,1,0.32,1)]",
          isVertical ? "inset-y-0 w-[2px]" : "inset-x-0 h-[2px]",
        )}
        style={{
          backgroundColor: snapActive ? "var(--sem-warning)" : "var(--accent)",
          opacity: isActive ? 1 : 0,
          transform: isVertical
            ? `scaleX(${isActive ? 1 : 0})`
            : `scaleY(${isActive ? 1 : 0})`,
        }}
      />
    </div>
  );
}

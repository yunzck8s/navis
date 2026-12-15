import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/utils";

export interface SplitHandleProps {
  orientation?: "vertical" | "horizontal";
  onResizeDelta: (deltaPx: number) => void;
  onReset?: () => void;
  className?: string;
  ariaLabel?: string;
}

/**
 * Resizable pane divider with a 6px hit target, 1px hairline rest state,
 * 2px accent active indicator, and double-click reset support.
 */
export function SplitHandle({
  orientation = "vertical",
  onResizeDelta,
  onReset,
  className,
  ariaLabel = "调整面板尺寸",
}: SplitHandleProps) {
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const lastPosRef = useRef<number>(0);
  const onResizeDeltaRef = useRef(onResizeDelta);
  onResizeDeltaRef.current = onResizeDelta;

  useEffect(() => {
    if (!dragging) return undefined;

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
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [dragging, orientation]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    lastPosRef.current = orientation === "vertical" ? e.clientX : e.clientY;
    setDragging(true);
  };

  const isActive = hovered || dragging;
  const isVertical = orientation === "vertical";

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={ariaLabel}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={cn(
        "relative flex shrink-0 items-center justify-center select-none outline-none",
        isVertical
          ? "h-full w-[6px] cursor-col-resize"
          : "h-[6px] w-full cursor-row-resize",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none transition-all duration-100"
        style={{
          ...(isVertical
            ? {
                width: isActive ? "2px" : "1px",
                height: "100%",
              }
            : {
                height: isActive ? "2px" : "1px",
                width: "100%",
              }),
          backgroundColor: isActive
            ? "var(--accent)"
            : "var(--border-hairline)",
        }}
      />
    </div>
  );
}

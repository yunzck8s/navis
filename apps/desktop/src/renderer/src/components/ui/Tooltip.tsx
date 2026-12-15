import type * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type TooltipSide = "top" | "bottom" | "left" | "right";

export interface TooltipProps {
  content: React.ReactNode;
  shortcut?: string;
  side?: TooltipSide;
  delayMs?: number;
  disabled?: boolean;
  children: React.ReactNode;
}

function computeTooltipCoords(
  anchorEl: HTMLElement | null,
  tipEl: HTMLElement | null,
  side: TooltipSide,
): { top: number; left: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const gap = 6;
  const margin = 8;

  if (!anchorEl) return { top: margin, left: margin };
  const a = anchorEl.getBoundingClientRect();
  if (a.width === 0 && a.height === 0 && a.top === 0 && a.left === 0) {
    return { top: margin, left: margin };
  }

  const t = tipEl?.getBoundingClientRect();
  const tw = t && t.width > 0 ? t.width : 120;
  const th = t && t.height > 0 ? t.height : 28;

  let top = 0;
  let left = 0;
  if (side === "top") {
    top = a.top - th - gap;
    left = a.left + (a.width - tw) / 2;
  } else if (side === "bottom") {
    top = a.bottom + gap;
    left = a.left + (a.width - tw) / 2;
  } else if (side === "left") {
    top = a.top + (a.height - th) / 2;
    left = a.left - tw - gap;
  } else {
    top = a.top + (a.height - th) / 2;
    left = a.right + gap;
  }

  return {
    top: Math.min(Math.max(margin, top), Math.max(margin, vh - th - margin)),
    left: Math.min(Math.max(margin, left), Math.max(margin, vw - tw - margin)),
  };
}

/**
 * Portal-rendered CDS tooltip with 350ms hover-intent delay and optional shortcut badge.
 */
export function Tooltip({
  content,
  shortcut,
  side = "top",
  delayMs = 350,
  disabled = false,
  children,
}: TooltipProps) {
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState({ top: 8, left: 8 });
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => clearTimer, []);

  useEffect(() => {
    if (disabled && visible) {
      setVisible(false);
    }
  }, [disabled, visible]);

  useLayoutEffect(() => {
    if (!visible) return;
    setCoords(computeTooltipCoords(anchorRef.current, tipRef.current, side));
  }, [visible, side, content]);

  const handleMouseEnter = () => {
    if (disabled || !content) return;
    clearTimer();
    if (delayMs <= 0) {
      setVisible(true);
      return;
    }
    timerRef.current = setTimeout(() => {
      setVisible(true);
    }, delayMs);
  };

  const handleMouseLeave = () => {
    clearTimer();
    setVisible(false);
  };

  const handleFocus = () => {
    if (disabled || !content) return;
    clearTimer();
    setVisible(true);
  };

  const handleBlur = () => {
    clearTimer();
    setVisible(false);
  };

  return (
    <span
      ref={anchorRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className="inline-flex"
    >
      {children}
      {visible &&
        !disabled &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            className="cds-popover-panel pointer-events-none fixed z-[85] flex items-center gap-2 rounded-lg px-2.5 py-1 text-[11.5px] leading-tight"
            style={{
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              color: "var(--text-primary)",
            }}
          >
            <span>{content}</span>
            {shortcut && (
              <kbd
                className="rounded px-1 py-0.5 text-[10px]"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--text-muted)",
                }}
              >
                {shortcut}
              </kbd>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
}

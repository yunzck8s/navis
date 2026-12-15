import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type ToastItem,
  type ToastTone,
  useToastStore,
} from "../../store/useToastStore";
import { Button } from "./Button";

const TONE_ACCENT_VAR: Record<ToastTone, string> = {
  loading: "var(--accent)",
  info: "var(--accent)",
  success: "var(--success)",
  warning: "var(--warning)",
  error: "var(--danger)",
};

function ToastIcon({ tone }: { tone: ToastTone }) {
  const color = TONE_ACCENT_VAR[tone];
  switch (tone) {
    case "loading":
      return (
        <Loader2
          className="size-4 shrink-0 animate-spin"
          style={{ color }}
          aria-hidden="true"
        />
      );
    case "success":
      return (
        <CheckCircle2
          className="size-4 shrink-0"
          style={{ color }}
          aria-hidden="true"
        />
      );
    case "warning":
      return (
        <AlertTriangle
          className="size-4 shrink-0"
          style={{ color }}
          aria-hidden="true"
        />
      );
    case "error":
      return (
        <XCircle
          className="size-4 shrink-0"
          style={{ color }}
          aria-hidden="true"
        />
      );
    default:
      return (
        <Info className="size-4 shrink-0" style={{ color }} aria-hidden="true" />
      );
  }
}

interface ToastCardProps {
  item: ToastItem;
  onDismiss: (id: string) => void;
}

function ToastCard({ item, onDismiss }: ToastCardProps) {
  const [hovered, setHovered] = useState(false);
  const remainingRef = useRef<number>(item.durationMs);
  const startedAtRef = useRef<number>(Date.now());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    remainingRef.current = item.durationMs;
  }, [item.durationMs, item.createdAt]);

  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!Number.isFinite(item.durationMs)) {
      return undefined;
    }
    if (hovered) {
      return undefined;
    }
    const delay = Math.max(0, remainingRef.current);
    startedAtRef.current = Date.now();
    timerRef.current = setTimeout(() => {
      onDismiss(item.id);
    }, delay);

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const elapsed = Date.now() - startedAtRef.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    };
  }, [item.id, item.durationMs, item.createdAt, hovered, onDismiss]);

  return (
    <div
      role={item.tone === "error" ? "alert" : "status"}
      data-testid="toast-item"
      data-toast-tone={item.tone}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="cds-popover-panel cds-toast-in pointer-events-auto relative flex items-start gap-2.5 overflow-hidden rounded-xl py-2.5 pr-2.5 pl-3.5 text-[12.5px]"
      style={{ color: "var(--text-primary)" }}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-[3px]"
        style={{ backgroundColor: TONE_ACCENT_VAR[item.tone] }}
      />
      <div className="mt-0.5 shrink-0">
        <ToastIcon tone={item.tone} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="leading-snug font-medium break-words">
          {item.title}
        </div>
        {item.description && (
          <div
            className="mt-0.5 text-[11.5px] leading-snug break-words"
            style={{ color: "var(--text-secondary)" }}
          >
            {item.description}
          </div>
        )}
        {item.meta && (
          <div
            className="mt-1 font-mono text-[10.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            {item.meta}
          </div>
        )}
        {item.actions && item.actions.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {item.actions.map((action, idx) => (
              <Button
                key={`${action.label}-${idx}`}
                variant={action.variant === "ai" ? "ai" : "secondary"}
                size="xs"
                onClick={action.onClick}
              >
                {action.label}
              </Button>
            ))}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(item.id)}
        className="cds-ghost-btn shrink-0 rounded-md p-1"
        style={{ color: "var(--text-muted)" }}
        aria-label="关闭提示"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Portal-rendered notification viewport reading from `useToastStore`.
 */
export function ToastViewport() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);

  if (typeof document === "undefined" || toasts.length === 0) {
    return null;
  }

  return createPortal(
    <div
      data-testid="toast-viewport"
      className="pointer-events-none fixed right-5 z-[70] flex w-[360px] max-w-[calc(100vw-2.5rem)] flex-col gap-2"
      style={{ bottom: "var(--navis-toast-bottom, 20px)" }}
    >
      {toasts.map((item) => (
        <ToastCard key={item.id} item={item} onDismiss={dismiss} />
      ))}
    </div>,
    document.body,
  );
}

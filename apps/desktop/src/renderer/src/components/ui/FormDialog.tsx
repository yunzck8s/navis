import { AlertCircle, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type * as React from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  backdropVariants,
  dialogPanelVariants,
} from "../../lib/motion/variants";
import { cn } from "../../lib/utils";
import { Button, type ButtonVariant } from "./Button";
import { NavisIcon } from "./NavisIcon";

const supportsExitPresence =
  typeof Element !== "undefined" &&
  typeof Element.prototype.animate === "function";

export type FormDialogResult = void | { ok?: boolean; error?: string };

export interface FormDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: () => Promise<FormDialogResult> | FormDialogResult;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  maxWidthClass?: string;
  submitLabel?: string;
  cancelLabel?: string;
  submitVariant?: ButtonVariant;
  submitDisabled?: boolean;
  error?: string | null;
  footerExtra?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Shared form modal with hairline header, scrollable body, inline error banner,
 * async submit lock, Motion sheet transitions, and Escape/backdrop close guards.
 */
export function FormDialog({
  open,
  onClose,
  onSubmit,
  title,
  subtitle,
  icon,
  maxWidthClass = "max-w-[480px]",
  submitLabel = "确定",
  cancelLabel = "取消",
  submitVariant = "primary",
  submitDisabled = false,
  error: externalError,
  footerExtra,
  children,
}: FormDialogProps) {
  const titleId = useId();
  const [pending, setPending] = useState(false);
  const [internalError, setInternalError] = useState<string | null>(null);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      prevFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setInternalError(null);
      setPending(false);
      submittingRef.current = false;
    } else if (!open && wasOpenRef.current) {
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!pending) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, pending, onClose]);

  const handleSubmit = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (pending || submitDisabled || submittingRef.current) return;
      submittingRef.current = true;
      setPending(true);
      setInternalError(null);
      try {
        const result = await onSubmit();
        if (!mountedRef.current) return;
        if (result && typeof result === "object" && result.ok === false) {
          setInternalError(result.error?.trim() || "提交失败，请重试");
          submittingRef.current = false;
          setPending(false);
          return;
        }
        submittingRef.current = false;
        setPending(false);
        onClose();
      } catch (err) {
        if (!mountedRef.current) return;
        const msg =
          err instanceof Error ? err.message : String(err ?? "提交失败");
        setInternalError(msg || "提交失败");
        submittingRef.current = false;
        setPending(false);
      }
    },
    [pending, submitDisabled, onSubmit, onClose],
  );

  if (typeof document === "undefined") {
    return null;
  }

  const displayError = externalError ?? internalError;

  const dialogNode = open ? (
    <motion.div
      key="form-dialog-backdrop"
      variants={backdropVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      className="fixed inset-0 z-[80] flex items-center justify-center p-4"
      style={{
        backgroundColor: "var(--bg-scrim)",
        backdropFilter: "blur(3px)",
      }}
      onMouseDown={(e) => {
        if (!pending && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <motion.div
        ref={panelRef}
        variants={dialogPanelVariants}
        initial="initial"
        animate="animate"
        exit="exit"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn(
          "flex max-h-[85vh] w-full flex-col overflow-hidden rounded-2xl border border-[var(--border-default)]",
          maxWidthClass,
        )}
        style={{
          backgroundColor: "var(--bg-elevated)",
          color: "var(--ink-primary)",
          boxShadow: "var(--shadow-lg), var(--specular-popover)",
        }}
      >
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex min-h-0 flex-1 flex-col"
        >
          {/* Hairline Header */}
          <div
            className="flex items-start gap-3 px-5 pt-4 pb-3.5"
            style={{ borderBottom: "1px solid var(--border-hairline)" }}
          >
            {icon && <div className="mt-0.5 shrink-0">{icon}</div>}
            <div className="min-w-0 flex-1">
              <h2
                id={titleId}
                className="text-[14.5px] leading-snug font-semibold"
              >
                {title}
              </h2>
              {subtitle && (
                <p
                  className="mt-0.5 text-[12px] leading-snug"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  {subtitle}
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={pending}
              onClick={onClose}
              aria-label="关闭对话框"
              className="cds-ghost-btn rounded-lg p-1"
              style={{ color: "var(--ink-tertiary)" }}
            >
              <NavisIcon icon={X} scale="md" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
            {children}
          </div>

          {/* Hairline Footer */}
          <div
            className="space-y-2.5 px-5 py-3.5"
            style={{ borderTop: "1px solid var(--border-hairline)" }}
          >
            {displayError && (
              <div
                role="alert"
                data-testid="form-dialog-error"
                className="flex items-start gap-2 rounded-xl px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: "var(--sem-danger-soft)",
                  color: "var(--sem-danger)",
                  border: "1px solid var(--sem-danger-border)",
                }}
              >
                <NavisIcon icon={AlertCircle} scale="sm" className="mt-0.5" />
                <span className="min-w-0 flex-1 break-words">
                  {displayError}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">{footerExtra}</div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={pending}
                  onClick={onClose}
                >
                  {cancelLabel}
                </Button>
                {submitLabel && <Button
                  type="submit"
                  variant={submitVariant}
                  size="sm"
                  loading={pending}
                  disabled={submitDisabled}
                >
                  {submitLabel}
                </Button>}
              </div>
            </div>
          </div>
        </form>
      </motion.div>
    </motion.div>
  ) : null;

  if (!supportsExitPresence && !open) {
    return null;
  }

  return createPortal(
    supportsExitPresence ? (
      <AnimatePresence>{dialogNode}</AnimatePresence>
    ) : (
      dialogNode
    ),
    document.body,
  );
}

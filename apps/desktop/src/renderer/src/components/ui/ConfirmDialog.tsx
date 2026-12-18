import {
  AlertCircle,
  AlertTriangle,
  Info,
  ShieldAlert,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type * as React from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  backdropVariants,
  dialogPanelVariants,
} from "../../lib/motion/variants";
import { cn } from "../../lib/utils";
import { Button } from "./Button";
import { NavisIcon } from "./NavisIcon";

const supportsExitPresence =
  typeof Element !== "undefined" &&
  typeof Element.prototype.animate === "function";

export type ConfirmDialogTone = "info" | "warning" | "danger";

export interface ConfirmDialogTarget {
  cluster?: string;
  namespace?: string;
  kind?: string;
  name: string;
}

export interface ConfirmDialogCheckbox {
  id: string;
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export type ConfirmResult = void | { ok?: boolean; error?: string };

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => Promise<ConfirmResult> | ConfirmResult;
  tone?: ConfirmDialogTone;
  title: string;
  description?: string;
  target?: ConfirmDialogTarget;
  impactNote?: string;
  checkboxes?: ConfirmDialogCheckbox[];
  confirmPhrase?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  children?: React.ReactNode;
}

function ToneIcon({ tone }: { tone: ConfirmDialogTone }) {
  if (tone === "danger") {
    return (
      <div
        className="flex size-8 shrink-0 items-center justify-center rounded-xl"
        style={{
          backgroundColor: "var(--sem-danger-soft)",
          color: "var(--sem-danger)",
        }}
      >
        <NavisIcon icon={ShieldAlert} scale="md" />
      </div>
    );
  }
  if (tone === "warning") {
    return (
      <div
        className="flex size-8 shrink-0 items-center justify-center rounded-xl"
        style={{
          backgroundColor: "var(--sem-warning-soft)",
          color: "var(--sem-warning)",
        }}
      >
        <NavisIcon icon={AlertTriangle} scale="md" />
      </div>
    );
  }
  return (
    <div
      className="flex size-8 shrink-0 items-center justify-center rounded-xl"
      style={{
        backgroundColor: "var(--accent-soft)",
        color: "var(--accent)",
      }}
    >
      <NavisIcon icon={Info} scale="md" />
    </div>
  );
}

/**
 * Shared confirmation dialog supporting target metadata, impact notes,
 * typed confirmation phrases, async lock, inline error recovery, Motion sheet
 * transitions, and focus restore.
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  tone = "warning",
  title,
  description,
  target,
  impactNote,
  checkboxes,
  confirmPhrase,
  confirmLabel,
  cancelLabel = "取消",
  children,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();
  const [typedPhrase, setTypedPhrase] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const phraseInputRef = useRef<HTMLInputElement | null>(null);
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
      setTypedPhrase("");
      setError(null);
      setPending(false);
      submittingRef.current = false;
      queueMicrotask(() => {
        if (!mountedRef.current) return;
        if (confirmPhrase && phraseInputRef.current) {
          phraseInputRef.current.focus();
        } else {
          panelRef.current?.focus();
        }
      });
    } else if (!open && wasOpenRef.current) {
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    }
    wasOpenRef.current = open;
  }, [open, confirmPhrase]);

  const phraseMatches = !confirmPhrase || typedPhrase === confirmPhrase;
  const canConfirm = phraseMatches && !pending;

  const handleConfirm = useCallback(async () => {
    if (!canConfirm || submittingRef.current) return;
    submittingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await onConfirm();
      if (!mountedRef.current) return;
      if (result && typeof result === "object" && result.ok === false) {
        setError(result.error?.trim() || "操作执行失败，请重试");
        submittingRef.current = false;
        setPending(false);
        return;
      }
      submittingRef.current = false;
      setPending(false);
      onClose();
    } catch (err) {
      if (!mountedRef.current) return;
      const message =
        err instanceof Error ? err.message : String(err ?? "操作执行失败");
      setError(message || "操作执行失败");
      submittingRef.current = false;
      setPending(false);
    }
  }, [canConfirm, onConfirm, onClose]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (pending) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === "Enter" && !e.repeat && !e.shiftKey && !e.isComposing) {
        const active = document.activeElement;
        if (
          active &&
          active !== document.body &&
          !panelRef.current?.contains(active)
        ) {
          return;
        }
        const tag = active?.tagName?.toLowerCase();
        if (
          tag === "button" ||
          tag === "textarea" ||
          tag === "a" ||
          tag === "select" ||
          (active instanceof HTMLElement && active.isContentEditable)
        ) {
          return;
        }
        if (
          active instanceof HTMLInputElement &&
          active.type === "checkbox"
        ) {
          return;
        }
        if (canConfirm && !submittingRef.current) {
          e.preventDefault();
          void handleConfirm();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, pending, canConfirm, onClose, handleConfirm]);

  if (typeof document === "undefined") {
    return null;
  }

  const resolvedConfirmLabel =
    confirmLabel ?? (tone === "danger" ? "确认删除" : "确认");

  const dialogNode = open ? (
    <motion.div
      key="confirm-dialog-backdrop"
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
        tabIndex={-1}
        role={
          tone === "danger" || tone === "warning" ? "alertdialog" : "dialog"
        }
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        className="flex max-h-[85vh] w-full max-w-[440px] flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] outline-none"
        style={{
          backgroundColor: "var(--bg-elevated)",
          color: "var(--ink-primary)",
          boxShadow: "var(--shadow-lg), var(--specular-popover)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-start gap-3 px-5 pt-5 pb-3.5"
          style={{ borderBottom: "1px solid var(--border-hairline)" }}
        >
          <ToneIcon tone={tone} />
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="text-[14.5px] leading-snug font-semibold"
            >
              {title}
            </h2>
            {description && (
              <p
                id={descId}
                className="mt-1 text-[12.5px] leading-relaxed"
                style={{ color: "var(--ink-secondary)" }}
              >
                {description}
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

        {/* Body */}
        <div className="space-y-3 overflow-y-auto px-5 py-4 text-[12.5px]">
          {target && (
            <div
              className="flex flex-wrap items-center gap-1.5 rounded-xl px-3 py-2 font-mono text-[11.5px]"
              style={{
                backgroundColor: "var(--bg-canvas)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {target.cluster && (
                <span
                  className="rounded px-1.5 py-0.5 text-[10.5px]"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  {target.cluster}
                </span>
              )}
              {target.namespace && (
                <span style={{ color: "var(--ink-tertiary)" }}>
                  {target.namespace}/
                </span>
              )}
              {target.kind && (
                <span style={{ color: "var(--ink-secondary)" }}>
                  {target.kind}
                </span>
              )}
              <span
                className="font-semibold"
                style={{ color: "var(--ink-primary)" }}
              >
                {target.name}
              </span>
            </div>
          )}

          {impactNote && (
            <div
              className="rounded-xl px-3 py-2 text-[12px] leading-relaxed"
              style={{
                backgroundColor:
                  tone === "danger"
                    ? "var(--sem-danger-soft)"
                    : tone === "warning"
                      ? "var(--sem-warning-soft)"
                      : "var(--accent-soft)",
                color:
                  tone === "danger"
                    ? "var(--sem-danger)"
                    : tone === "warning"
                      ? "var(--sem-warning)"
                      : "var(--accent)",
              }}
            >
              {impactNote}
            </div>
          )}

          {checkboxes && checkboxes.length > 0 && (
            <div className="space-y-2">
              {checkboxes.map((cb) => (
                <label
                  key={cb.id}
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2",
                    pending && "cursor-not-allowed opacity-60",
                  )}
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={cb.checked}
                    disabled={pending}
                    onChange={(e) => cb.onChange(e.target.checked)}
                    className="mt-0.5 size-3.5 accent-[var(--accent-solid)]"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12px] font-medium">
                      {cb.label}
                    </span>
                    {cb.description && (
                      <span
                        className="mt-0.5 block text-[11px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {cb.description}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          )}

          {children}

          {confirmPhrase && (
            <div className="space-y-1.5">
              <label
                htmlFor={`${titleId}-phrase`}
                className="block text-[12px]"
                style={{ color: "var(--ink-secondary)" }}
              >
                请输入{" "}
                <code
                  className="rounded px-1.5 py-0.5 text-[11.5px] font-semibold"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    color: "var(--ink-primary)",
                  }}
                >
                  {confirmPhrase}
                </code>{" "}
                以确认操作
              </label>
              <input
                ref={phraseInputRef}
                id={`${titleId}-phrase`}
                type="text"
                value={typedPhrase}
                disabled={pending}
                onChange={(e) => setTypedPhrase(e.target.value)}
                placeholder={confirmPhrase}
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-lg px-3 py-1.5 font-mono text-[12.5px] outline-none focus-visible:border-[var(--border-focus)]"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--ink-primary)",
                  border: "1px solid var(--border-default)",
                }}
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="confirm-dialog-error"
              className="flex items-start gap-2 rounded-xl px-3 py-2 text-[12px]"
              style={{
                backgroundColor: "var(--sem-danger-soft)",
                color: "var(--sem-danger)",
                border: "1px solid var(--sem-danger-border)",
              }}
            >
              <NavisIcon icon={AlertCircle} scale="sm" className="mt-0.5" />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-end gap-2 px-5 py-3.5"
          style={{ borderTop: "1px solid var(--border-hairline)" }}
        >
          <Button
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={onClose}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={tone === "danger" ? "danger" : "primary"}
            size="sm"
            loading={pending}
            disabled={!phraseMatches}
            onClick={() => void handleConfirm()}
          >
            {error ? "重试" : resolvedConfirmLabel}
          </Button>
        </div>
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

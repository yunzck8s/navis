import type { UploadedFile } from "@navis/ipc-contract";
import { ImageOff, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { imageMimeType } from "../../../shared/imageAttachments";
import { backdropVariants, dialogPanelVariants } from "../lib/motion/variants";
import { cn, formatBytes } from "../lib/utils";

interface AttachmentImagePreviewProps {
  sessionId: string;
  file: Pick<UploadedFile, "name" | "relativePath" | "sizeBytes"> & { dataBase64?: string };
  compact?: boolean;
}

export function AttachmentImagePreview({ sessionId, file, compact }: AttachmentImagePreviewProps) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const sizeLabel = file.sizeBytes > 0 ? formatBytes(file.sizeBytes) : "";
  const url = file.dataBase64
    ? `data:${imageMimeType(file.name)};base64,${file.dataBase64}`
    : `navis-file://${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(file.relativePath)}`;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      trigger.current?.focus({ preventScroll: true });
    };
  }, [open]);

  if (failed) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-xs" title="无法预览图片">
        <ImageOff className="size-4 shrink-0" />
        {!compact && <span className="truncate">{file.name}</span>}
      </span>
    );
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-testid={`attachment-image-thumb-${file.name}`}
        aria-label={`放大预览 ${file.name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        title={`点击放大预览 ${file.name}`}
        className={cn(
          "cursor-zoom-in overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]",
          compact ? "shrink-0" : "max-w-full",
        )}
        style={compact ? { width: 40, height: 40 } : undefined}
      >
        <img
          src={url}
          alt={file.name}
          loading={compact ? "eager" : "lazy"}
          onError={() => setFailed(true)}
          className={compact ? "size-full object-cover" : "h-32 w-48 max-w-full object-contain"}
        />
      </button>
      {createPortal(
        <AnimatePresence>
          {open && (
            <motion.div
              key="attachment-lightbox-backdrop"
              variants={backdropVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              onClick={() => setOpen(false)}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
            >
              <motion.div
                key="attachment-lightbox-panel"
                role="dialog"
                aria-modal="true"
                aria-label={`图片预览：${file.name}`}
                data-testid="attachment-lightbox"
                variants={dialogPanelVariants}
                initial="initial"
                animate="animate"
                exit="exit"
                onClick={(e) => e.stopPropagation()}
                className="relative flex max-h-[85vh] max-w-[85vw] flex-col overflow-hidden rounded-2xl border p-3"
                style={{
                  backgroundColor: "var(--bg-popover)",
                  borderColor: "var(--border-machined)",
                  boxShadow: "var(--shadow-popover)",
                }}
              >
                <div className="mb-2 flex items-center justify-between gap-4">
                  <div className="flex min-w-0 items-center gap-2 text-[12.5px] font-medium">
                    <span className="truncate">{file.name}</span>
                    {sizeLabel && (
                      <span
                        className="font-mono text-[11px]"
                        style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                      >
                        {sizeLabel}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    autoFocus
                    data-testid="attachment-lightbox-close"
                    aria-label="关闭大图预览"
                    onClick={() => setOpen(false)}
                    className="cds-ghost-btn flex size-7 shrink-0 items-center justify-center rounded-lg"
                  >
                    <X className="size-4" />
                  </button>
                </div>
                <img
                  src={url}
                  alt={file.name}
                  className="max-h-[72vh] max-w-[78vw] rounded-xl object-contain"
                />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}

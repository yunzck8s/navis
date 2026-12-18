import type {
  CoworkSession,
  MountMode,
  UploadedFile,
} from "@navis/ipc-contract";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  FileText,
  Folder,
  Loader2,
  Paperclip,
  Trash2,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import {
  getMountModeShortLabel,
  MOUNT_MODE_OPTIONS,
} from "../../lib/modelConfig";
import { backdropVariants, dialogPanelVariants } from "../../lib/motion/variants";
import { cn } from "../../lib/utils";

type MountFolder = CoworkSession["mounts"][number];

export type PdfDisplayStatus =
  | "ok"
  | "pending"
  | "encrypted"
  | "too_large"
  | "corrupt"
  | "error";

export type ExtendedUploadedFile = Omit<UploadedFile, "pdfStatus"> & {
  pdfStatus?:
    | UploadedFile["pdfStatus"]
    | "ok"
    | "encrypted"
    | "too_large"
    | "corrupt";
};

function guessMimeType(file: ExtendedUploadedFile): string {
  if (file.mimeType) return file.mimeType;
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}

function isImageFile(file: ExtendedUploadedFile): boolean {
  return guessMimeType(file).startsWith("image/");
}

function isPdfFile(file: ExtendedUploadedFile): boolean {
  return (
    guessMimeType(file) === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf")
  );
}

function resolvePdfDisplayStatus(file: ExtendedUploadedFile): PdfDisplayStatus {
  if (file.pdfStatus === "pending") return "pending";
  if (file.pdfStatus === "encrypted") return "encrypted";
  if (file.pdfStatus === "too_large") return "too_large";
  if (file.pdfStatus === "corrupt") return "corrupt";
  if (file.pdfStatus === "ok" || file.pdfStatus === "ready") return "ok";
  if (file.pdfStatus === "error" || file.pdfError) {
    const err = (file.pdfError ?? "").toLowerCase();
    if (/encrypt|password|locked|加密|密码/.test(err)) return "encrypted";
    if (/too.?large|limit|size|过大|超过/.test(err)) return "too_large";
    if (/corrupt|invalid|malformed|damaged|损坏/.test(err)) return "corrupt";
    return "error";
  }
  return "ok";
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildUploadPreviewUrl(
  sessionId: string,
  file: ExtendedUploadedFile,
): string {
  const withBase64 = file as ExtendedUploadedFile & { dataBase64?: string };
  if (withBase64.dataBase64) {
    return `data:${guessMimeType(file)};base64,${withBase64.dataBase64}`;
  }
  return `navis-file://${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(file.relativePath)}`;
}

interface ComposerAttachmentsBarProps {
  sessionId: string;
  activeMounts: MountFolder[];
  pendingUploads: ExtendedUploadedFile[];
  openMountId: string | null;
  centered: boolean;
  onToggleMountMenu: (mountId: string) => void;
  onUpdateMountMode: (mountId: string, mode: MountMode) => void;
  onCloseMenu: () => void;
  onRemoveAttachment: (filename: string) => void;
}

export function ComposerAttachmentsBar({
  sessionId,
  activeMounts,
  pendingUploads,
  openMountId,
  centered,
  onToggleMountMenu,
  onUpdateMountMode,
  onCloseMenu,
  onRemoveAttachment,
}: ComposerAttachmentsBarProps) {
  const [lightboxImage, setLightboxImage] = useState<{
    name: string;
    url: string;
    sizeLabel: string;
  } | null>(null);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setLightboxImage(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [lightboxImage]);

  if (activeMounts.length === 0 && pendingUploads.length === 0) {
    return null;
  }

  return (
    <>
      <div
        data-testid="composer-attachments-bar"
        className="flex flex-wrap items-center gap-1.5 px-3.5 pt-3 pb-1.5"
        style={{ borderBottom: "1px solid var(--border-hairline)" }}
      >
        {activeMounts.map((mount) => {
          const isOpen = openMountId === mount.id;
          const isRwd = mount.mode === "rwd";

          return (
            <div
              key={mount.id}
              data-popover-root={`mount:${mount.id}`}
              className="relative"
            >
              <button
                type="button"
                data-open={isOpen}
                onClick={() => onToggleMountMenu(mount.id)}
                className="cds-chip-in navis-row-hover flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px]"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  boxShadow: isOpen
                    ? "inset 0 0 0 1px var(--accent)"
                    : "inset 0 0 0 1px var(--border-hairline)",
                  color: "var(--ink-primary, var(--text-primary))",
                }}
                title={`${mount.hostPath}（点击切换目录权限）`}
              >
                <Folder
                  className="size-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span className="max-w-[140px] truncate font-medium">
                  {mount.name}
                </span>
                <span
                  className="rounded px-1 py-0.5 text-[10px] font-medium"
                  style={{
                    backgroundColor: isRwd
                      ? "var(--sem-danger-soft, var(--danger-soft))"
                      : "var(--bg-hover)",
                    color: isRwd
                      ? "var(--sem-danger, var(--danger))"
                      : "var(--ink-tertiary, var(--text-muted))",
                  }}
                >
                  {getMountModeShortLabel(mount.mode)}
                </span>
                <ChevronDown
                  className="cds-chevron size-3"
                  style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                />
              </button>

              {isOpen && (
                <div
                  className={cn(
                    "cds-popover-panel absolute left-0 z-30 w-56 rounded-2xl p-1.5",
                    centered
                      ? "top-full mt-1.5 origin-top-left"
                      : "bottom-full mb-1.5 origin-bottom-left",
                  )}
                >
                  <div
                    className="truncate px-2.5 py-1 font-mono text-[10.5px]"
                    style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                    title={mount.hostPath}
                  >
                    {mount.hostPath}
                  </div>
                  <div
                    className="my-1 border-t"
                    style={{ borderColor: "var(--border-hairline)" }}
                  />
                  {MOUNT_MODE_OPTIONS.map((opt) => {
                    const active = mount.mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          onUpdateMountMode(mount.id, opt.id as MountMode);
                          onCloseMenu();
                        }}
                        className="navis-row-hover flex w-full items-start justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left"
                        style={
                          active
                            ? { backgroundColor: "var(--bg-active)" }
                            : undefined
                        }
                      >
                        <div>
                          <div
                            className="text-[12.5px] font-medium"
                            style={{
                              color:
                                opt.id === "rwd"
                                  ? "var(--sem-danger, var(--danger))"
                                  : "var(--ink-primary, var(--text-primary))",
                            }}
                          >
                            {opt.label}
                          </div>
                          <div
                            className="text-[11px]"
                            style={{
                              color: "var(--ink-tertiary, var(--text-muted))",
                            }}
                          >
                            {opt.description}
                          </div>
                        </div>
                        {active && (
                          <Check
                            className="mt-0.5 size-3.5 shrink-0"
                            style={{ color: "var(--accent)" }}
                          />
                        )}
                      </button>
                    );
                  })}
                  <div
                    className="my-1 border-t"
                    style={{ borderColor: "var(--border-hairline)" }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateMountMode(mount.id, "off");
                      onCloseMenu();
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] transition-colors hover:bg-red-500/10"
                    style={{ color: "var(--sem-danger, var(--danger))" }}
                  >
                    <Trash2 className="size-3.5" />
                    <span>移除文件夹</span>
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {pendingUploads.map((file) => {
          const sizeLabel = formatByteSize(file.sizeBytes);

          if (isImageFile(file)) {
            const url = buildUploadPreviewUrl(sessionId, file);
            return (
              <div
                key={file.id}
                data-testid={`pending-attachment-${file.name}`}
                className="cds-chip-in group relative flex items-center gap-2 rounded-xl border p-1 pr-2"
                style={{
                  borderColor: "var(--border-hairline)",
                  backgroundColor: "var(--bg-canvas)",
                }}
              >
                <button
                  type="button"
                  data-testid={`attachment-image-thumb-${file.name}`}
                  onClick={() =>
                    setLightboxImage({ name: file.name, url, sizeLabel })
                  }
                  title={`点击放大预览 ${file.name}`}
                  className="relative size-10 shrink-0 overflow-hidden rounded-lg border focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  style={{
                    width: 40,
                    height: 40,
                    borderColor: "var(--border-hairline)",
                    backgroundColor: "var(--bg-elevated)",
                  }}
                >
                  <img
                    src={url}
                    alt={file.name}
                    className="size-full object-cover"
                  />
                </button>
                <div className="min-w-0 max-w-[130px]">
                  <div
                    className="truncate text-[11.5px] font-medium"
                    style={{ color: "var(--ink-primary, var(--text-primary))" }}
                  >
                    {file.name}
                  </div>
                  {sizeLabel && (
                    <div
                      className="font-mono text-[10px] tabular-nums"
                      style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                    >
                      {sizeLabel}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  data-testid={`remove-attachment-${file.name}`}
                  aria-label={`移除附件 ${file.name}`}
                  onClick={() => onRemoveAttachment(file.name)}
                  className="cds-ghost-btn flex size-5 shrink-0 items-center justify-center rounded-md hover:text-[var(--sem-danger,var(--danger))]"
                  style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                >
                  <X className="size-3" />
                </button>
              </div>
            );
          }

          if (isPdfFile(file)) {
            const pdfStatus = resolvePdfDisplayStatus(file);
            const isErrorStatus =
              pdfStatus === "encrypted" ||
              pdfStatus === "too_large" ||
              pdfStatus === "corrupt" ||
              pdfStatus === "error";
            const statusText =
              pdfStatus === "pending"
                ? "解析中…"
                : pdfStatus === "encrypted"
                  ? "已加密"
                  : pdfStatus === "too_large"
                    ? "文件过大"
                    : pdfStatus === "corrupt"
                      ? "文件损坏"
                      : pdfStatus === "error"
                        ? "解析失败"
                        : file.pageCount
                          ? `${file.pageCount} 页`
                          : "PDF";

            return (
              <div
                key={file.id}
                data-testid={`attachment-pdf-pill-${file.name}`}
                data-pdf-status={pdfStatus}
                title={
                  file.pdfError
                    ? `${file.name}：${file.pdfError}`
                    : `${file.name}${file.pageCount ? ` (${file.pageCount} 页)` : ""}`
                }
                className="cds-chip-in flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[12px]"
                style={{
                  borderColor: isErrorStatus
                    ? "color-mix(in srgb, var(--sem-danger, var(--danger)) 40%, transparent)"
                    : "var(--border-hairline)",
                  backgroundColor: isErrorStatus
                    ? "var(--sem-danger-soft, var(--danger-soft))"
                    : "var(--bg-canvas)",
                  color: isErrorStatus
                    ? "var(--sem-danger, var(--danger))"
                    : "var(--ink-primary, var(--text-primary))",
                }}
              >
                {pdfStatus === "pending" ? (
                  <Loader2 className="size-3.5 shrink-0 animate-spin" />
                ) : isErrorStatus ? (
                  <AlertTriangle className="size-3.5 shrink-0" />
                ) : (
                  <FileText
                    className="size-3.5 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                )}
                <span className="max-w-[140px] truncate font-medium">
                  {file.name}
                </span>
                <span
                  data-testid={`pdf-status-badge-${file.name}`}
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums"
                  style={{
                    backgroundColor: isErrorStatus
                      ? "color-mix(in srgb, var(--sem-danger, var(--danger)) 16%, transparent)"
                      : "var(--bg-hover)",
                    color: isErrorStatus
                      ? "var(--sem-danger, var(--danger))"
                      : "var(--ink-secondary, var(--text-secondary))",
                  }}
                >
                  {statusText}
                </span>
                {sizeLabel && (
                  <span
                    className="font-mono text-[10px] tabular-nums"
                    style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                  >
                    {sizeLabel}
                  </span>
                )}
                <button
                  type="button"
                  data-testid={`remove-attachment-${file.name}`}
                  aria-label={`移除附件 ${file.name}`}
                  onClick={() => onRemoveAttachment(file.name)}
                  className="cds-ghost-btn ml-0.5 flex size-4 shrink-0 items-center justify-center rounded hover:text-[var(--sem-danger,var(--danger))]"
                >
                  <X className="size-3" />
                </button>
              </div>
            );
          }

          return (
            <div
              key={file.id}
              data-testid={`pending-attachment-${file.name}`}
              className="cds-chip-in flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-hairline)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--ink-secondary, var(--text-secondary))",
              }}
            >
              <Paperclip className="size-3 shrink-0" />
              <span className="max-w-[140px] truncate">{file.name}</span>
              {sizeLabel && (
                <span
                  className="font-mono text-[10px] tabular-nums"
                  style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                >
                  {sizeLabel}
                </span>
              )}
              <button
                type="button"
                data-testid={`remove-attachment-${file.name}`}
                aria-label={`移除附件 ${file.name}`}
                onClick={() => onRemoveAttachment(file.name)}
                className="cds-ghost-btn flex size-4 shrink-0 items-center justify-center rounded hover:text-[var(--sem-danger,var(--danger))]"
              >
                <X className="size-3" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Image Lightbox Modal */}
      <AnimatePresence>
        {lightboxImage && (
          <motion.div
            key="attachment-lightbox-backdrop"
            variants={backdropVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            onClick={() => setLightboxImage(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
          >
            <motion.div
              key="attachment-lightbox-panel"
              role="dialog"
              aria-modal="true"
              aria-label={`图片预览：${lightboxImage.name}`}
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
                <div className="flex items-center gap-2 text-[12.5px] font-medium">
                  <span className="truncate">{lightboxImage.name}</span>
                  {lightboxImage.sizeLabel && (
                    <span
                      className="font-mono text-[11px]"
                      style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                    >
                      {lightboxImage.sizeLabel}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="attachment-lightbox-close"
                  aria-label="关闭大图预览"
                  onClick={() => setLightboxImage(null)}
                  className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg"
                >
                  <X className="size-4" />
                </button>
              </div>
              <img
                src={lightboxImage.url}
                alt={lightboxImage.name}
                className="max-h-[72vh] max-w-[78vw] rounded-xl object-contain"
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

import type {
  CoworkSession,
  MountMode,
  UploadedFile,
} from "@navis/ipc-contract";
import { Check, ChevronDown, Folder, Trash2 } from "lucide-react";
import {
  getMountModeShortLabel,
  MOUNT_MODE_OPTIONS,
} from "../../lib/modelConfig";
import { cn } from "../../lib/utils";

type MountFolder = CoworkSession["mounts"][number];

import {
  Attachment,
  type AttachmentData,
  AttachmentInfo,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
} from "../ai-elements/attachments";

function guessMimeType(file: UploadedFile): string {
  if (file.mimeType) return file.mimeType;
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}

interface ComposerAttachmentsBarProps {
  sessionId: string;
  activeMounts: MountFolder[];
  pendingUploads: UploadedFile[];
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
  if (activeMounts.length === 0 && pendingUploads.length === 0) {
    return null;
  }

  return (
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
                color: "var(--text-primary)",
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
                    ? "var(--danger-soft)"
                    : "var(--bg-hover)",
                  color: isRwd ? "var(--danger)" : "var(--text-muted)",
                }}
              >
                {getMountModeShortLabel(mount.mode)}
              </span>
              <ChevronDown
                className="cds-chevron size-3"
                style={{ color: "var(--text-muted)" }}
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
                  style={{ color: "var(--text-muted)" }}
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
                                ? "var(--danger)"
                                : "var(--text-primary)",
                          }}
                        >
                          {opt.label}
                        </div>
                        <div
                          className="text-[11px]"
                          style={{ color: "var(--text-muted)" }}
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
                  style={{ color: "var(--danger)" }}
                >
                  <Trash2 className="size-3.5" />
                  <span>移除挂载</span>
                </button>
              </div>
            )}
          </div>
        );
      })}

      {pendingUploads.length > 0 && (
        <Attachments variant="inline" className="gap-1.5">
          {pendingUploads.map((file) => {
            const mediaType = guessMimeType(file);
            const url = `navis-file://${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(file.relativePath)}`;
            const attachmentData: AttachmentData = {
              id: file.id,
              type: "file",
              filename: file.name,
              mediaType,
              url,
            };
            return (
              <Attachment
                key={file.id}
                data={attachmentData}
                data-testid={`pending-attachment-${file.name}`}
                onRemove={() => onRemoveAttachment(file.name)}
                className="cds-chip-in border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
              >
                <AttachmentPreview />
                <AttachmentInfo />
                <AttachmentRemove
                  label={`移除附件 ${file.name}`}
                  data-testid={`remove-attachment-${file.name}`}
                />
              </Attachment>
            );
          })}
        </Attachments>
      )}
    </div>
  );
}

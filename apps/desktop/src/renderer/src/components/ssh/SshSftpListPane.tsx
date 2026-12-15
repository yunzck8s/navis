import type { SshSftpEntry } from "@navis/ipc-contract";
import { ArrowUp, MoreVertical } from "lucide-react";
import { useEffect, useRef } from "react";
import { EmptyState } from "../ui";
import {
  extractDroppedLocalPaths,
  formatBytes,
  formatOctalMode,
  parentRemotePath,
} from "./SshSftpHelpers";
import { SshSftpEntryIcon } from "./SshSftpTreeView";

export interface SshSftpListPaneProps {
  entries: SshSftpEntry[];
  panePath: string;
  isSecondary?: boolean;
  selectedPaths: ReadonlySet<string>;
  onNavigate: (path: string, isSecondary: boolean) => void;
  onToggleSelect: (path: string) => void;
  onActivateEntry: (entry: SshSftpEntry, isSecondary: boolean) => void;
  onContextMenu: (entry: SshSftpEntry, anchorEl: HTMLElement) => void;
  onDropUploadToDir: (localPaths: string[], targetDir: string) => void;
}

export function SshSftpListPane({
  entries,
  panePath,
  isSecondary = false,
  selectedPaths,
  onNavigate,
  onToggleSelect,
  onActivateEntry,
  onContextMenu,
  onDropUploadToDir,
}: SshSftpListPaneProps) {
  const dragDirTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (dragDirTimerRef.current) clearTimeout(dragDirTimerRef.current);
    };
  }, []);

  const clearDragTimer = () => {
    if (dragDirTimerRef.current) {
      clearTimeout(dragDirTimerRef.current);
      dragDirTimerRef.current = null;
    }
  };

  return (
    <div
      data-testid={isSecondary ? "sftp-dual-secondary-pane" : "sftp-list-view"}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {isSecondary && (
        <div
          className="flex items-center gap-1 border-b px-2 py-1 font-mono text-[11px]"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-hairline)",
            color: "var(--text-secondary)",
          }}
        >
          <button
            type="button"
            onClick={() => onNavigate(parentRemotePath(panePath), true)}
            className="cds-ghost-btn flex size-5 items-center justify-center rounded"
            title="上级目录"
          >
            <ArrowUp className="size-3" />
          </button>
          <span className="min-w-0 flex-1 truncate">{panePath}</span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto py-0.5">
        {entries.length === 0 ? (
          <EmptyState
            title="空目录"
            description="可拖拽本机文件到此处上传，或点击新建目录。"
            className="py-8"
          />
        ) : (
          entries.map((entry) => {
            const isSelected = !isSecondary && selectedPaths.has(entry.path);
            return (
              <div
                key={entry.path}
                data-testid={`sftp-row-${entry.name}`}
                onDoubleClick={() => onActivateEntry(entry, isSecondary)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onContextMenu(entry, e.currentTarget);
                }}
                onDragOver={(e) => {
                  if (entry.kind !== "dir") return;
                  e.preventDefault();
                  if (!dragDirTimerRef.current) {
                    dragDirTimerRef.current = setTimeout(() => {
                      dragDirTimerRef.current = null;
                      onNavigate(entry.path, isSecondary);
                    }, 1000);
                  }
                }}
                onDragLeave={clearDragTimer}
                onDrop={(e) => {
                  if (entry.kind !== "dir") return;
                  e.preventDefault();
                  e.stopPropagation();
                  clearDragTimer();
                  const paths = extractDroppedLocalPaths(e.dataTransfer.files);
                  if (paths.length > 0) onDropUploadToDir(paths, entry.path);
                }}
                className="navis-row-hover group flex h-7 cursor-pointer items-center gap-1.5 px-2 text-[12px]"
                style={{
                  backgroundColor: isSelected ? "var(--bg-active)" : undefined,
                }}
              >
                {!isSecondary && (
                  <input
                    type="checkbox"
                    checked={isSelected}
                    aria-label={`选择 ${entry.name}`}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => onToggleSelect(entry.path)}
                    className="size-3 shrink-0 accent-[var(--accent)]"
                  />
                )}
                <SshSftpEntryIcon entry={entry} />
                <span
                  className="min-w-0 flex-1 truncate"
                  style={{ color: "var(--text-primary)" }}
                  title={entry.path}
                >
                  {entry.name}
                </span>
                <span
                  className="hidden shrink-0 font-mono text-[10px] sm:inline"
                  style={{ color: "var(--text-muted)" }}
                >
                  {formatOctalMode(entry.mode)}
                </span>
                <span
                  className="shrink-0 font-mono text-[10.5px] tabular-nums"
                  style={{ color: "var(--text-muted)" }}
                >
                  {entry.kind === "dir" ? "DIR" : formatBytes(entry.size)}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onContextMenu(entry, e.currentTarget);
                  }}
                  aria-label={`操作 ${entry.name}`}
                  className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded opacity-0 hover:bg-[var(--bg-hover)] group-hover:opacity-100"
                  style={{ color: "var(--text-muted)" }}
                >
                  <MoreVertical className="size-3" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

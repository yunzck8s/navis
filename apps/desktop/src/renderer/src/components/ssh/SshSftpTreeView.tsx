import type { SshSftpEntry } from "@navis/ipc-contract";
import {
  Archive,
  ChevronRight,
  File,
  FileImage,
  Folder,
  FolderOpen,
  Link2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getNavisApi } from "../../lib/navisClient";
import { cn } from "../../lib/utils";
import {
  extractDroppedLocalPaths,
  formatBytes,
  isArchivePath,
  isImagePath,
} from "./SshSftpHelpers";

export interface SshSftpTreeViewProps {
  hostId: string;
  entries: SshSftpEntry[];
  showHidden: boolean;
  filterQuery: string;
  selectedPaths: Set<string>;
  onToggleSelect: (path: string) => void;
  onActivateEntry: (entry: SshSftpEntry) => void;
  onContextMenu: (entry: SshSftpEntry, anchorEl: HTMLElement) => void;
  onDropUploadToDir: (localPaths: string[], targetDir: string) => void;
}

export function SshSftpEntryIcon({ entry }: { entry: SshSftpEntry }) {
  if (entry.kind === "dir") {
    return (
      <Folder
        className="size-3.5 shrink-0"
        style={{ color: "#C68F3C" }}
      />
    );
  }
  if (entry.kind === "symlink") {
    return (
      <Link2
        className="size-3.5 shrink-0"
        style={{ color: "#4A98A0" }}
      />
    );
  }
  if (isImagePath(entry.name)) {
    return (
      <FileImage
        className="size-3.5 shrink-0"
        style={{ color: "#8B7BB8" }}
      />
    );
  }
  if (isArchivePath(entry.name)) {
    return (
      <Archive
        className="size-3.5 shrink-0"
        style={{ color: "#C96E54" }}
      />
    );
  }
  return (
    <File
      className="size-3.5 shrink-0"
      style={{ color: "var(--text-muted)" }}
    />
  );
}

export function SshSftpTreeView({
  hostId,
  entries,
  showHidden,
  filterQuery,
  selectedPaths,
  onToggleSelect,
  onActivateEntry,
  onContextMenu,
  onDropUploadToDir,
}: SshSftpTreeViewProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenByPath, setChildrenByPath] = useState<
    Record<string, SshSftpEntry[]>
  >({});
  const [dragHoverPath, setDragHoverPath] = useState<string | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const toggleExpand = async (dirPath: string) => {
    const next = !expanded[dirPath];
    setExpanded((prev) => ({ ...prev, [dirPath]: next }));
    if (next && !childrenByPath[dirPath]) {
      try {
        const res = await getNavisApi().ssh.sftpList({
          hostId,
          path: dirPath,
          showHidden,
        });
        setChildrenByPath((prev) => ({ ...prev, [dirPath]: res.entries }));
      } catch {
        // ignore sub-folder expand error
      }
    }
  };

  const handleDragOverDir = (e: React.DragEvent, dirPath: string) => {
    e.preventDefault();
    if (dragHoverPath !== dirPath) {
      setDragHoverPath(dirPath);
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      if (!expanded[dirPath]) {
        hoverTimerRef.current = setTimeout(() => {
          void toggleExpand(dirPath);
        }, 1000);
      }
    }
  };

  const handleDropDir = (e: React.DragEvent, dirPath: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragHoverPath(null);
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    const paths = extractDroppedLocalPaths(e.dataTransfer.files);
    if (paths.length > 0) {
      onDropUploadToDir(paths, dirPath);
    }
  };

  const q = filterQuery.trim().toLowerCase();

  const renderList = (list: SshSftpEntry[], depth: number) =>
    list
      .filter((entry) => {
        if (!showHidden && entry.isHidden) return false;
        if (q && !entry.name.toLowerCase().includes(q)) return false;
        return true;
      })
      .map((entry) => {
        const isDir = entry.kind === "dir";
        const isOpen = Boolean(expanded[entry.path]);
        const isSelected = selectedPaths.has(entry.path);
        const isDropTarget = dragHoverPath === entry.path;

        return (
          <div key={entry.path}>
            <div
              data-testid={`sftp-tree-row-${entry.name}`}
              onDoubleClick={() => onActivateEntry(entry)}
              onContextMenu={(e) => {
                e.preventDefault();
                onContextMenu(entry, e.currentTarget);
              }}
              onDragOver={
                isDir ? (e) => handleDragOverDir(e, entry.path) : undefined
              }
              onDragLeave={() => {
                if (dragHoverPath === entry.path) setDragHoverPath(null);
              }}
              onDrop={isDir ? (e) => handleDropDir(e, entry.path) : undefined}
              className={cn(
                "navis-row-hover flex h-7 cursor-pointer items-center gap-1.5 rounded-md pr-2 text-[12px]",
              )}
              style={{
                paddingLeft: `${8 + depth * 14}px`,
                backgroundColor: isDropTarget
                  ? "var(--accent-soft)"
                  : isSelected
                    ? "var(--bg-active)"
                    : undefined,
                outline: isDropTarget ? "1px dashed var(--accent)" : undefined,
              }}
            >
              <input
                type="checkbox"
                checked={isSelected}
                aria-label={`选择 ${entry.name}`}
                onClick={(e) => e.stopPropagation()}
                onChange={() => onToggleSelect(entry.path)}
                className="size-3 shrink-0 accent-[var(--accent)]"
              />

              {isDir ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleExpand(entry.path);
                  }}
                  aria-label={isOpen ? `折叠 ${entry.name}` : `展开 ${entry.name}`}
                  className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--text-muted)" }}
                >
                  <ChevronRight
                    className={cn(
                      "size-3 transition-transform duration-150",
                      isOpen && "rotate-90",
                    )}
                  />
                </button>
              ) : (
                <span className="size-4 shrink-0" />
              )}

              {isDir && isOpen ? (
                <FolderOpen
                  className="size-3.5 shrink-0"
                  style={{ color: "#C68F3C" }}
                />
              ) : (
                <SshSftpEntryIcon entry={entry} />
              )}

              <span
                className="min-w-0 flex-1 truncate"
                style={{ color: "var(--text-primary)" }}
                title={entry.path}
              >
                {entry.name}
              </span>

              {!isDir && (
                <span
                  className="shrink-0 font-mono text-[10.5px] tabular-nums"
                  style={{ color: "var(--text-muted)" }}
                >
                  {formatBytes(entry.size)}
                </span>
              )}
            </div>

            {isDir && isOpen && childrenByPath[entry.path] && (
              <div>{renderList(childrenByPath[entry.path], depth + 1)}</div>
            )}
          </div>
        );
      });

  return (
    <div data-testid="sftp-tree-view" className="min-h-0 flex-1 overflow-y-auto py-1">
      {renderList(entries, 0)}
    </div>
  );
}

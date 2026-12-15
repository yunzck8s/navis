import type { SshSftpEntry } from "@navis/ipc-contract";
import {
  Archive,
  ArrowRightLeft,
  Download,
  Pencil,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getNavisApi } from "../../lib/navisClient";
import { isProdEnv } from "../../lib/opsTheme";
import { parseSshError } from "../../lib/sshError";
import { cn } from "../../lib/utils";
import { useSshStore } from "../../store/useSshStore";
import { useToastStore } from "../../store/useToastStore";
import {
  DropdownMenu,
  type DropdownMenuItem,
  ErrorState,
} from "../ui";
import { SshChmodChownDialog } from "./SshChmodChownDialog";
import { SshSftpConfirmDialogs } from "./SshSftpConfirmDialogs";
import {
  SshSftpBookmarksPopover,
  SshSftpCrossTransferDialog,
  SshSftpMkdirDialog,
  SshSftpPrivilegeDialog,
  SshSftpRenameDialog,
} from "./SshSftpDialogs";
import {
  extractDroppedLocalPaths,
  isArchivePath,
  readSftpConflictPolicy,
  shellQuotePosix,
} from "./SshSftpHelpers";
import { SshSftpListPane } from "./SshSftpListPane";
import { SshSftpToolbar, type SshSftpViewMode } from "./SshSftpToolbar";
import { SshSftpTreeView } from "./SshSftpTreeView";
import {
  openRemoteEditorTab,
  sendInputToActiveTerminal,
  subscribeSshUiEvents,
} from "./sshUiEvents";

export type { SshSftpViewMode } from "./SshSftpToolbar";

export interface SshSftpPanelProps {
  hostId: string;
  activeCwd?: string;
  className?: string;
}

export function SshSftpPanel({
  hostId,
  activeCwd,
  className,
}: SshSftpPanelProps) {
  const host = useSshStore((s) => s.hosts.find((h) => h.id === hostId));
  const setRightRailTab = useSshStore((s) => s.setRightRailTab);
  const isProd = host ? isProdEnv(host) : false;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const bookmarkBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuAnchorRef = useRef<HTMLElement | null>(null);

  const [viewMode, setViewMode] = useState<SshSftpViewMode>("list");
  const [isNarrow, setIsNarrow] = useState(false);
  const [currentPath, setCurrentPath] = useState(activeCwd || ".");
  const [secondaryPath, setSecondaryPath] = useState("/");
  const [entries, setEntries] = useState<SshSftpEntry[]>([]);
  const [secondaryEntries, setSecondaryEntries] = useState<SshSftpEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [archiveMode, setArchiveMode] = useState(false);
  const [elevated, setElevated] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [dragOverRoot, setDragOverRoot] = useState(false);

  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<SshSftpEntry | null>(null);
  const [chmodTarget, setChmodTarget] = useState<SshSftpEntry | null>(null);
  const [privilegeOpen, setPrivilegeOpen] = useState(false);
  const [crossTransferPaths, setCrossTransferPaths] = useState<string[] | null>(
    null,
  );
  const [pendingDeleteEntries, setPendingDeleteEntries] = useState<
    SshSftpEntry[] | null
  >(null);
  const [pendingExtract, setPendingExtract] = useState<SshSftpEntry | null>(
    null,
  );
  const [contextMenuEntry, setContextMenuEntry] =
    useState<SshSftpEntry | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver((items) => {
      const w = items[0]?.contentRect.width ?? 600;
      setIsNarrow(w < 540);
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const loadDirectory = useCallback(
    async (targetPath: string, isSecondary = false) => {
      if (!isSecondary) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await getNavisApi().ssh.sftpList({
          hostId,
          path: targetPath,
          showHidden,
        });
        const sorted = [...res.entries].sort((a, b) => {
          if (a.kind === "dir" && b.kind !== "dir") return -1;
          if (a.kind !== "dir" && b.kind === "dir") return 1;
          return a.name.localeCompare(b.name);
        });
        if (isSecondary) {
          setSecondaryPath(res.realPath || res.path || targetPath);
          setSecondaryEntries(sorted);
        } else {
          setCurrentPath(res.realPath || res.path || targetPath);
          setEntries(sorted);
          setElevated(Boolean(res.elevated));
          setSelectedPaths(new Set());
        }
      } catch (err) {
        if (!isSecondary) setError(parseSshError(err).message);
      } finally {
        if (!isSecondary) setLoading(false);
      }
    },
    [hostId, showHidden],
  );

  const activeCwdRef = useRef(activeCwd);
  activeCwdRef.current = activeCwd;
  const prevHostIdRef = useRef(hostId);

  useEffect(() => {
    const hostChanged = prevHostIdRef.current !== hostId;
    prevHostIdRef.current = hostId;
    const nextPath = hostChanged ? activeCwdRef.current || "." : currentPath;
    if (hostChanged) {
      setCurrentPath(nextPath);
      setSecondaryPath("/");
      setEntries([]);
      setSecondaryEntries([]);
      setSelectedPaths(new Set());
    }
    void loadDirectory(nextPath);
  }, [hostId, showHidden]);

  useEffect(() => {
    if (viewMode === "dual") void loadDirectory(secondaryPath, true);
  }, [viewMode, hostId, showHidden]);

  useEffect(() => {
    return subscribeSshUiEvents((ev) => {
      if (ev.type === "navigate_sftp_path" && ev.hostId === hostId) {
        void loadDirectory(ev.path);
      }
    });
  }, [hostId, loadDirectory]);

  const filteredEntries = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return entries.filter((e) => {
      if (!showHidden && e.isHidden) return false;
      if (q && !e.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entries, showHidden, filterQuery]);

  const startUpload = useCallback(
    async (localPaths: string[], targetDir = currentPath) => {
      if (localPaths.length === 0) return;
      try {
        await getNavisApi().ssh.sftpStartUpload({
          hostId,
          localPaths,
          remoteDir: targetDir,
          mode: archiveMode ? "archive" : "file",
          conflictPolicy: readSftpConflictPolicy(),
          symlinkPolicy: "reject",
        });
        useToastStore.getState().push({
          tone: "success",
          title: `已加入上传队列 (${localPaths.length} 项)`,
          description: targetDir,
        });
        if (useSshStore.getState().rightRailTab !== "transfers") {
          setRightRailTab("transfers");
        }
      } catch (err) {
        useToastStore.getState().push({
          tone: "error",
          title: "发起 SFTP 上传失败",
          description: parseSshError(err).message,
        });
      }
    },
    [hostId, currentPath, archiveMode, setRightRailTab],
  );

  const handleUploadPick = async () => {
    const api = getNavisApi();
    if (archiveMode) {
      const folder = await api.window.selectFolder();
      if (folder) await startUpload([folder]);
      return;
    }
    const files = await api.window.selectFiles();
    if (files.length > 0) await startUpload(files);
  };

  const handleDownloadPaths = async (remotePaths: string[]) => {
    if (remotePaths.length === 0) return;
    const localDir = await getNavisApi().window.selectFolder();
    if (!localDir) return;
    try {
      await getNavisApi().ssh.sftpStartDownload({
        hostId,
        remotePaths,
        localDir,
        mode: archiveMode ? "archive" : "file",
        conflictPolicy: readSftpConflictPolicy(),
      });
      useToastStore.getState().push({
        tone: "success",
        title: `已加入下载队列 (${remotePaths.length} 项)`,
        description: localDir,
      });
      if (useSshStore.getState().rightRailTab !== "transfers") {
        setRightRailTab("transfers");
      }
    } catch (err) {
      useToastStore.getState().push({
        tone: "error",
        title: "发起 SFTP 下载失败",
        description: parseSshError(err).message,
      });
    }
  };

  const handleTogglePrivilege = async () => {
    if (elevated) {
      try {
        await getNavisApi().ssh.sftpSetPrivilege({ hostId, elevated: false });
        setElevated(false);
        useToastStore.getState().push({
          tone: "info",
          title: "已退出 SFTP Root 提权模式",
        });
        void loadDirectory(currentPath);
      } catch (err) {
        useToastStore.getState().push({
          tone: "error",
          title: "退出提权失败",
          description: parseSshError(err).message,
        });
      }
    } else {
      setPrivilegeOpen(true);
    }
  };

  const handleActivateEntry = (entry: SshSftpEntry, isSecondary = false) => {
    if (entry.kind === "dir") {
      void loadDirectory(entry.path, isSecondary);
      return;
    }
    if (isArchivePath(entry.name)) {
      setPendingExtract(entry);
      return;
    }
    openRemoteEditorTab({ hostId, path: entry.path, name: entry.name });
  };

  const toggleSelectPath = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const openEntryMenu = (entry: SshSftpEntry, anchorEl: HTMLElement) => {
    menuAnchorRef.current = anchorEl;
    setContextMenuEntry(entry);
  };

  const contextMenuItems = useMemo<DropdownMenuItem[]>(() => {
    if (!contextMenuEntry) return [];
    const entry = contextMenuEntry;
    const items: DropdownMenuItem[] = [
      {
        id: "open",
        label: entry.kind === "dir" ? "打开目录" : "在编辑器打开",
        onSelect: () => handleActivateEntry(entry),
      },
      {
        id: "download",
        label: "下载到本地",
        icon: <Download className="size-3.5" />,
        onSelect: () => void handleDownloadPaths([entry.path]),
      },
      {
        id: "rename",
        label: "重命名 / 移动",
        icon: <Pencil className="size-3.5" />,
        onSelect: () => setRenameTarget(entry),
      },
      {
        id: "chmod",
        label: "权限与属主 (chmod / chown)",
        icon: <SlidersHorizontal className="size-3.5" />,
        onSelect: () => setChmodTarget(entry),
      },
      {
        id: "cross",
        label: "跨机 SFTP 直传…",
        icon: <ArrowRightLeft className="size-3.5" />,
        onSelect: () => setCrossTransferPaths([entry.path]),
      },
    ];
    if (entry.kind === "file" && isArchivePath(entry.name)) {
      items.push({
        id: "extract",
        label: "在远端解压归档",
        icon: <Archive className="size-3.5" />,
        onSelect: () => setPendingExtract(entry),
      });
    }
    items.push({
      id: "delete",
      label: "删除",
      icon: <Trash2 className="size-3.5" />,
      danger: true,
      separator: true,
      onSelect: () => setPendingDeleteEntries([entry]),
    });
    return items;
  }, [contextMenuEntry]);

  const selectedEntries = useMemo(
    () => entries.filter((e) => selectedPaths.has(e.path)),
    [entries, selectedPaths],
  );

  return (
    <div
      ref={rootRef}
      data-testid="ssh-sftp-panel"
      data-keyboard-shortcut-scope="ssh-sftp"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOverRoot) setDragOverRoot(true);
      }}
      onDragLeave={() => setDragOverRoot(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOverRoot(false);
        const paths = extractDroppedLocalPaths(e.dataTransfer.files);
        if (paths.length > 0) void startUpload(paths, currentPath);
      }}
      onPaste={(e) => {
        const paths = extractDroppedLocalPaths(e.clipboardData?.files);
        if (paths.length > 0) {
          e.preventDefault();
          void startUpload(paths, currentPath);
        }
      }}
      className={cn(
        "relative flex h-full min-h-0 flex-1 flex-col overflow-hidden",
        className,
      )}
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      <SshSftpToolbar
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
        elevated={elevated}
        onTogglePrivilege={() => void handleTogglePrivilege()}
        activeCwd={activeCwd}
        onLocateCwd={() => activeCwd && void loadDirectory(activeCwd)}
        onCdTerminal={() =>
          sendInputToActiveTerminal({
            hostId,
            data: `cd ${shellQuotePosix(currentPath)}\n`,
          })
        }
        showHidden={showHidden}
        onToggleHidden={() => setShowHidden((v) => !v)}
        bookmarkBtnRef={bookmarkBtnRef}
        onToggleBookmarks={() => setBookmarksOpen((v) => !v)}
        loading={loading}
        onRefresh={() => void loadDirectory(currentPath)}
        currentPath={currentPath}
        onNavigate={(p) => void loadDirectory(p)}
        filterQuery={filterQuery}
        onChangeFilter={setFilterQuery}
        archiveMode={archiveMode}
        onToggleArchiveMode={() => setArchiveMode((v) => !v)}
        onUploadPick={() => void handleUploadPick()}
        onOpenMkdir={() => setMkdirOpen(true)}
        selectedEntries={selectedEntries}
        onBatchDownload={() =>
          void handleDownloadPaths(selectedEntries.map((e) => e.path))
        }
        onBatchCrossTransfer={() =>
          setCrossTransferPaths(selectedEntries.map((e) => e.path))
        }
        onBatchDelete={() => setPendingDeleteEntries(selectedEntries)}
      />

      {error ? (
        <ErrorState
          title="读取远端目录失败"
          message={error}
          onRetry={() => void loadDirectory(currentPath)}
          className="flex-1"
        />
      ) : viewMode === "tree" ? (
        <SshSftpTreeView
          hostId={hostId}
          entries={entries}
          showHidden={showHidden}
          filterQuery={filterQuery}
          selectedPaths={selectedPaths}
          onToggleSelect={toggleSelectPath}
          onActivateEntry={(e) => handleActivateEntry(e)}
          onContextMenu={openEntryMenu}
          onDropUploadToDir={(paths, dir) => void startUpload(paths, dir)}
        />
      ) : viewMode === "dual" ? (
        <div
          data-testid="sftp-dual-view"
          className={cn(
            "flex min-h-0 flex-1 overflow-hidden",
            isNarrow ? "flex-col" : "flex-row",
          )}
        >
          <div
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
              isNarrow ? "border-b" : "border-r",
            )}
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <SshSftpListPane
              entries={filteredEntries}
              panePath={currentPath}
              selectedPaths={selectedPaths}
              onNavigate={(p, sec) => void loadDirectory(p, sec)}
              onToggleSelect={toggleSelectPath}
              onActivateEntry={handleActivateEntry}
              onContextMenu={openEntryMenu}
              onDropUploadToDir={(paths, dir) => void startUpload(paths, dir)}
            />
          </div>
          <SshSftpListPane
            entries={secondaryEntries}
            panePath={secondaryPath}
            isSecondary
            selectedPaths={selectedPaths}
            onNavigate={(p, sec) => void loadDirectory(p, sec)}
            onToggleSelect={toggleSelectPath}
            onActivateEntry={handleActivateEntry}
            onContextMenu={openEntryMenu}
            onDropUploadToDir={(paths, dir) => void startUpload(paths, dir)}
          />
        </div>
      ) : (
        <SshSftpListPane
          entries={filteredEntries}
          panePath={currentPath}
          selectedPaths={selectedPaths}
          onNavigate={(p, sec) => void loadDirectory(p, sec)}
          onToggleSelect={toggleSelectPath}
          onActivateEntry={handleActivateEntry}
          onContextMenu={openEntryMenu}
          onDropUploadToDir={(paths, dir) => void startUpload(paths, dir)}
        />
      )}

      {dragOverRoot && (
        <div
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-dashed"
          style={{
            borderColor: "var(--accent)",
            backgroundColor: "var(--accent-soft)",
          }}
        >
          <span
            className="rounded-lg px-3 py-1.5 text-[12px] font-medium"
            style={{
              backgroundColor: "var(--bg-elevated)",
              color: "var(--accent)",
            }}
          >
            松开以上传至 {currentPath}
          </span>
        </div>
      )}

      <DropdownMenu
        open={contextMenuEntry !== null}
        onOpenChange={(open) => {
          if (!open) setContextMenuEntry(null);
        }}
        anchorRef={menuAnchorRef}
        align="end"
        items={contextMenuItems}
      />

      <SshSftpBookmarksPopover
        open={bookmarksOpen}
        onOpenChange={setBookmarksOpen}
        anchorRef={bookmarkBtnRef}
        hostId={hostId}
        currentPath={currentPath}
        onJump={(p) => void loadDirectory(p)}
      />

      <SshSftpMkdirDialog
        open={mkdirOpen}
        hostId={hostId}
        currentDir={currentPath}
        onClose={() => setMkdirOpen(false)}
        onDone={() => void loadDirectory(currentPath)}
      />

      <SshSftpRenameDialog
        open={renameTarget !== null}
        hostId={hostId}
        entry={renameTarget}
        onClose={() => setRenameTarget(null)}
        onDone={() => void loadDirectory(currentPath)}
      />

      <SshChmodChownDialog
        open={chmodTarget !== null}
        hostId={hostId}
        hostTitle={host?.title ?? hostId}
        isProd={isProd}
        entry={chmodTarget}
        onClose={() => setChmodTarget(null)}
        onSaved={() => void loadDirectory(currentPath)}
      />

      <SshSftpPrivilegeDialog
        open={privilegeOpen}
        hostId={hostId}
        onClose={() => setPrivilegeOpen(false)}
        onElevated={() => {
          setElevated(true);
          void loadDirectory(currentPath);
        }}
      />

      <SshSftpCrossTransferDialog
        open={crossTransferPaths !== null}
        sourceHostId={hostId}
        sourcePaths={crossTransferPaths ?? []}
        onClose={() => setCrossTransferPaths(null)}
      />

      <SshSftpConfirmDialogs
        hostId={hostId}
        hostTitle={host?.title}
        isProd={isProd}
        currentPath={currentPath}
        pendingExtract={pendingExtract}
        onCloseExtract={() => setPendingExtract(null)}
        pendingDeleteEntries={pendingDeleteEntries}
        onCloseDelete={() => setPendingDeleteEntries(null)}
        onRefreshDir={() => void loadDirectory(currentPath)}
      />
    </div>
  );
}

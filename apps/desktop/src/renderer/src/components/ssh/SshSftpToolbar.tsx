import type { SshSftpEntry } from "@navis/ipc-contract";
import {
  ArrowUp,
  Bookmark,
  Crosshair,
  Eye,
  EyeOff,
  FolderPlus,
  RefreshCw,
  Search,
  ShieldAlert,
  Terminal,
  Upload,
} from "lucide-react";
import type { RefObject } from "react";
import { cn } from "../../lib/utils";
import {
  Button,
  IconButton,
  SegmentedControl,
  type SegmentedControlOption,
  Tooltip,
} from "../ui";
import { parentRemotePath, splitBreadcrumbs } from "./SshSftpHelpers";

export type SshSftpViewMode = "tree" | "list" | "dual";

const VIEW_MODE_OPTIONS: readonly SegmentedControlOption<SshSftpViewMode>[] = [
  { value: "tree", label: "树形" },
  { value: "list", label: "列表" },
  { value: "dual", label: "双栏" },
];

export interface SshSftpToolbarProps {
  viewMode: SshSftpViewMode;
  onChangeViewMode: (mode: SshSftpViewMode) => void;
  elevated: boolean;
  onTogglePrivilege: () => void;
  activeCwd?: string;
  onLocateCwd: () => void;
  onCdTerminal: () => void;
  showHidden: boolean;
  onToggleHidden: () => void;
  bookmarkBtnRef: RefObject<HTMLButtonElement | null>;
  onToggleBookmarks: () => void;
  loading: boolean;
  onRefresh: () => void;
  currentPath: string;
  onNavigate: (path: string) => void;
  filterQuery: string;
  onChangeFilter: (value: string) => void;
  archiveMode: boolean;
  onToggleArchiveMode: () => void;
  onUploadPick: () => void;
  onOpenMkdir: () => void;
  selectedEntries: SshSftpEntry[];
  onBatchDownload: () => void;
  onBatchCrossTransfer: () => void;
  onBatchDelete: () => void;
}

export function SshSftpToolbar({
  viewMode,
  onChangeViewMode,
  elevated,
  onTogglePrivilege,
  activeCwd,
  onLocateCwd,
  onCdTerminal,
  showHidden,
  onToggleHidden,
  bookmarkBtnRef,
  onToggleBookmarks,
  loading,
  onRefresh,
  currentPath,
  onNavigate,
  filterQuery,
  onChangeFilter,
  archiveMode,
  onToggleArchiveMode,
  onUploadPick,
  onOpenMkdir,
  selectedEntries,
  onBatchDownload,
  onBatchCrossTransfer,
  onBatchDelete,
}: SshSftpToolbarProps) {
  const crumbs = splitBreadcrumbs(currentPath);

  return (
    <>
      {/* Top View & Privilege Row */}
      <div
        className="flex flex-wrap items-center justify-between gap-1.5 border-b px-2.5 py-1.5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <SegmentedControl
          options={VIEW_MODE_OPTIONS}
          value={viewMode}
          onChange={onChangeViewMode}
          ariaLabel="SFTP 视图模式"
        />

        <div className="flex items-center gap-1">
          <Tooltip
            content={
              elevated
                ? "当前处于 UID=0 sudo 提权模式，点击退出"
                : "开启 sudo sftp-server Root 提权"
            }
          >
            <button
              type="button"
              onClick={onTogglePrivilege}
              data-testid="sftp-sudo-toggle"
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-[10.5px] font-semibold"
              style={
                elevated
                  ? {
                      backgroundColor: "var(--danger-soft)",
                      borderColor:
                        "color-mix(in srgb, var(--danger) 35%, transparent)",
                      color: "var(--danger)",
                    }
                  : {
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }
              }
            >
              <ShieldAlert className="size-3" />
              <span>{elevated ? "ROOT" : "sudo"}</span>
            </button>
          </Tooltip>

          <Tooltip content="定位到终端当前 CWD">
            <IconButton
              size="xs"
              variant="ghost"
              aria-label="定位终端 CWD"
              disabled={!activeCwd}
              onClick={onLocateCwd}
              icon={<Crosshair className="size-3.5" />}
            />
          </Tooltip>
          <Tooltip content="在终端 cd 到此目录">
            <IconButton
              size="xs"
              variant="ghost"
              aria-label="终端 cd 到此目录"
              onClick={onCdTerminal}
              icon={<Terminal className="size-3.5" />}
            />
          </Tooltip>
          <Tooltip content={showHidden ? "隐藏 dotfiles" : "显示隐藏文件"}>
            <IconButton
              size="xs"
              variant="ghost"
              aria-label="切换隐藏文件"
              onClick={onToggleHidden}
              icon={
                showHidden ? (
                  <Eye className="size-3.5" />
                ) : (
                  <EyeOff className="size-3.5" />
                )
              }
            />
          </Tooltip>
          <IconButton
            ref={bookmarkBtnRef}
            size="xs"
            variant="ghost"
            aria-label="目录书签"
            title="目录书签"
            onClick={onToggleBookmarks}
            icon={<Bookmark className="size-3.5" />}
          />
          <IconButton
            size="xs"
            variant="ghost"
            aria-label="刷新目录"
            title="刷新目录"
            onClick={onRefresh}
            icon={
              <RefreshCw
                className={cn("size-3.5", loading && "animate-spin")}
              />
            }
          />
        </div>
      </div>

      {/* Breadcrumbs */}
      <div
        className="flex items-center gap-1 overflow-x-auto border-b px-2.5 py-1 font-mono text-[11px] whitespace-nowrap"
        style={{
          backgroundColor: "var(--bg-canvas)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <button
          type="button"
          onClick={() => onNavigate(parentRemotePath(currentPath))}
          aria-label="上级目录"
          className="cds-ghost-btn flex size-5 shrink-0 cursor-pointer items-center justify-center rounded"
          style={{ color: "var(--text-muted)" }}
        >
          <ArrowUp className="size-3" />
        </button>
        {crumbs.map((c, idx) => (
          <span key={c.path} className="inline-flex items-center gap-0.5">
            {idx > 0 && <span style={{ color: "var(--text-muted)" }}>/</span>}
            <button
              type="button"
              onClick={() => onNavigate(c.path)}
              className="cds-ghost-btn cursor-pointer rounded px-1 py-0.5"
              style={{
                color:
                  idx === crumbs.length - 1
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
              }}
            >
              {c.label}
            </button>
          </span>
        ))}
      </div>

      {/* Filter & Actions */}
      <div
        className="flex items-center gap-1.5 border-b px-2.5 py-1.5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => onChangeFilter(e.target.value)}
            placeholder="过滤文件名…"
            className="h-6 w-full rounded-md border pr-2 pl-6 text-[11.5px] outline-none"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          />
        </div>
        <button
          type="button"
          onClick={onToggleArchiveMode}
          data-active={archiveMode}
          className="cds-ghost-btn h-6 cursor-pointer rounded-md border px-1.5 font-mono text-[10.5px]"
          style={{ borderColor: "var(--border-subtle)" }}
          title="切换文件夹 tar 压缩流传输模式"
        >
          tar
        </button>
        <Button
          variant="secondary"
          size="xs"
          leftIcon={<Upload className="size-3" />}
          onClick={onUploadPick}
        >
          上传
        </Button>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label="新建文件夹"
          title="新建文件夹"
          onClick={onOpenMkdir}
          icon={<FolderPlus className="size-3.5" />}
        />
      </div>

      {/* Multi-select Batch Bar */}
      {selectedEntries.length > 0 && (
        <div
          className="flex items-center justify-between gap-2 border-b px-2.5 py-1 text-[11px]"
          style={{
            backgroundColor: "var(--accent-soft)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <span style={{ color: "var(--text-primary)" }}>
            已选 {selectedEntries.length} 项
          </span>
          <div className="flex items-center gap-1">
            <Button variant="secondary" size="xs" onClick={onBatchDownload}>
              下载
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={onBatchCrossTransfer}
            >
              跨机传
            </Button>
            <Button variant="danger" size="xs" onClick={onBatchDelete}>
              删除
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

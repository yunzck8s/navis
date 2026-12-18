import type { SshBookmark } from "@navis/ipc-contract";
import { Bookmark, FolderOpen, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { parseSshError } from "../../lib/sshError";
import { Button, EmptyState, IconButton } from "../ui";

export interface SshBookmarksRailPanelProps {
  hostId?: string;
  activeCwd?: string;
  onJumpToSftp: (hostId: string, path: string) => void;
}

export function SshBookmarksRailPanel({
  hostId,
  activeCwd,
  onJumpToSftp,
}: SshBookmarksRailPanelProps) {
  const [bookmarks, setBookmarks] = useState<SshBookmark[]>([]);
  const [loading, setLoading] = useState(false);

  const loadBookmarks = useCallback(async () => {
    setLoading(true);
    try {
      const list = await getNavisApi().ssh.listBookmarks(
        hostId ? { hostId } : undefined,
      );
      setBookmarks(list);
    } catch {
      // ignore initial error
    } finally {
      setLoading(false);
    }
  }, [hostId]);

  useEffect(() => {
    void loadBookmarks();
  }, [loadBookmarks]);

  const handleAddCurrentCwd = async () => {
    if (!hostId || !activeCwd) return;
    try {
      const label = activeCwd.split("/").filter(Boolean).pop() || activeCwd;
      await getNavisApi().ssh.saveBookmark({
        hostId,
        label,
        remotePath: activeCwd,
      });
      navisToast.success("已收藏当前目录书签", {
        id: `navis:ssh:bookmark:${hostId}:${activeCwd}`,
        description: activeCwd,
      });
      void loadBookmarks();
    } catch (err) {
      navisToast.error("保存书签失败", {
        id: `navis:ssh:bookmark:${hostId}:${activeCwd}`,
        description: parseSshError(err).message,
      });
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await getNavisApi().ssh.deleteBookmark({ bookmarkId: id });
      setBookmarks((prev) => prev.filter((b) => b.id !== id));
    } catch (err) {
      navisToast.error("删除书签失败", {
        id: `navis:ssh:bookmark:delete:${id}`,
        description: parseSshError(err).message,
      });
    }
  };

  return (
    <div
      data-testid="ssh-bookmarks-rail-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {hostId && activeCwd && (
        <div
          className="flex items-center justify-between gap-2 border-b px-2.5 py-2"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px]"
            style={{ color: "var(--text-secondary)" }}
            title={activeCwd}
          >
            {activeCwd}
          </span>
          <Button
            variant="secondary"
            size="xs"
            leftIcon={<Plus className="size-3" />}
            onClick={() => void handleAddCurrentCwd()}
          >
            收藏当前
          </Button>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        {bookmarks.length === 0 ? (
          <EmptyState
            icon={<Bookmark className="size-5" />}
            title={loading ? "正在加载目录书签…" : "暂无目录书签"}
            description="可在 SFTP 面板或此处一键收藏常用远端目录，点击即在 SFTP 打开。"
            className="py-8"
          />
        ) : (
          bookmarks.map((bm) => (
            <div
              key={bm.id}
              data-testid={`ssh-bookmark-row-${bm.id}`}
              className="navis-row-hover group flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <button
                type="button"
                onClick={() =>
                  onJumpToSftp(bm.hostId ?? hostId ?? "", bm.remotePath)
                }
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
              >
                <FolderOpen
                  className="size-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <div className="min-w-0 flex-1">
                  <div
                    className="truncate text-[12px] font-medium"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {bm.label}
                  </div>
                  <div
                    className="truncate font-mono text-[10.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {bm.remotePath}
                  </div>
                </div>
              </button>
              <IconButton
                size="xs"
                variant="ghost"
                aria-label={`删除书签 ${bm.label}`}
                onClick={() => void handleDelete(bm.id)}
                icon={<Trash2 className="size-3" />}
              />
            </div>
          ))
        )}
      </div>
    </div>
  );
}

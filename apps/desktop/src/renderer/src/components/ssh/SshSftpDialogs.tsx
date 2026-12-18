import type {
  SshBookmark,
  SshSftpEntry,
  SshTransferConflictPolicy,
} from "@navis/ipc-contract";
import {
  ArrowRightLeft,
  Bookmark,
  FolderPlus,
  Pencil,
  Plus,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type * as React from "react";
import { useEffect, useState } from "react";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { parseSshError } from "../../lib/sshError";
import { useSshStore } from "../../store/useSshStore";
import { Button, FormDialog, IconButton, Popover } from "../ui";
import { joinRemotePath, parentRemotePath } from "./SshSftpHelpers";

const INPUT_CLASS =
  "w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none";
const INPUT_STYLE = {
  backgroundColor: "var(--bg-canvas)",
  borderColor: "var(--border-default)",
  color: "var(--text-primary)",
};

export function SshSftpMkdirDialog({
  open,
  hostId,
  currentDir,
  onClose,
  onDone,
}: {
  open: boolean;
  hostId: string;
  currentDir: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  useEffect(() => {
    if (open) setName("");
  }, [open]);

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      onSubmit={async () => {
        if (!name.trim()) return { ok: false, error: "请输入文件夹名称" };
        try {
          await getNavisApi().ssh.sftpMkdir({
            hostId,
            path: joinRemotePath(currentDir, name.trim()),
            recursive: true,
          });
          navisToast.success("已新建远端文件夹", {
            id: `navis:sftp:mkdir:${hostId}:${name.trim()}`,
            description: name.trim(),
          });
          onDone();
          return { ok: true };
        } catch (err) {
          return { ok: false, error: parseSshError(err).message };
        }
      }}
      title="新建远端文件夹"
      subtitle={`位于 ${currentDir}`}
      icon={<FolderPlus className="size-4" />}
      submitLabel="创建"
    >
      <input
        type="text"
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="输入目录名（支持嵌套路径如 a/b）"
        className={INPUT_CLASS}
        style={INPUT_STYLE}
      />
    </FormDialog>
  );
}

export function SshSftpRenameDialog({
  open,
  hostId,
  entry,
  onClose,
  onDone,
}: {
  open: boolean;
  hostId: string;
  entry: SshSftpEntry | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [nextName, setNextName] = useState("");
  useEffect(() => {
    if (open && entry) setNextName(entry.name);
  }, [open, entry]);

  return (
    <FormDialog
      open={open && entry !== null}
      onClose={onClose}
      onSubmit={async () => {
        if (!entry || !nextName.trim()) {
          return { ok: false, error: "请输入新名称" };
        }
        const parent = parentRemotePath(entry.path);
        const newPath = nextName.startsWith("/")
          ? nextName.trim()
          : joinRemotePath(parent, nextName.trim());
        try {
          await getNavisApi().ssh.sftpRename({
            hostId,
            oldPath: entry.path,
            newPath,
          });
          navisToast.success("已重命名", {
            id: `navis:sftp:rename:${hostId}:${entry.path}`,
            description: `${entry.name} -> ${nextName.trim()}`,
          });
          onDone();
          return { ok: true };
        } catch (err) {
          return { ok: false, error: parseSshError(err).message };
        }
      }}
      title="重命名 / 移动"
      subtitle={entry?.path}
      icon={<Pencil className="size-4" />}
      submitLabel="确认重命名"
    >
      <input
        type="text"
        autoFocus
        value={nextName}
        onChange={(e) => setNextName(e.target.value)}
        className={INPUT_CLASS}
        style={INPUT_STYLE}
      />
    </FormDialog>
  );
}

export function SshSftpPrivilegeDialog({
  open,
  hostId,
  onClose,
  onElevated,
}: {
  open: boolean;
  hostId: string;
  onClose: () => void;
  onElevated: (uid?: number) => void;
}) {
  const [sudoPassword, setSudoPassword] = useState("");
  useEffect(() => {
    if (open) setSudoPassword("");
  }, [open]);

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      onSubmit={async () => {
        try {
          const res = await getNavisApi().ssh.sftpSetPrivilege({
            hostId,
            elevated: true,
            ...(sudoPassword ? { sudoPassword } : {}),
          });
          if (!res.elevated) {
            return { ok: false, error: "sudo sftp-server 提权未验证通过" };
          }
          navisToast.warning("已开启 SFTP Root 提权模式", {
            id: `navis:sftp:priv:${hostId}`,
            description: `已实证验证 UID=${res.verifiedUid ?? 0}`,
          });
          onElevated(res.verifiedUid);
          return { ok: true };
        } catch (err) {
          return { ok: false, error: parseSshError(err).message };
        }
      }}
      title="开启 sudo SFTP Root 提权"
      subtitle="将尝试以 sudo sftp-server 启动 UID=0 提权通道（密码仅在内存中短暂使用并立即清零）"
      icon={<ShieldAlert className="size-4" />}
      submitLabel="验证并提权"
      submitVariant="danger"
    >
      <div className="space-y-2.5 text-[12px]">
        <label className="block space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            sudo 密码（NOPASSWD 主机可留空）
          </span>
          <input
            type="password"
            autoFocus
            value={sudoPassword}
            onChange={(e) => setSudoPassword(e.target.value)}
            placeholder="输入当前用户的 sudo 密码"
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>
      </div>
    </FormDialog>
  );
}

export function SshSftpCrossTransferDialog({
  open,
  sourceHostId,
  sourcePaths,
  onClose,
}: {
  open: boolean;
  sourceHostId: string;
  sourcePaths: string[];
  onClose: () => void;
}) {
  const hosts = useSshStore((s) => s.hosts);
  const setRightRailTab = useSshStore((s) => s.setRightRailTab);
  const targetHosts = hosts.filter((h) => h.id !== sourceHostId);
  const [targetHostId, setTargetHostId] = useState("");
  const [targetDir, setTargetDir] = useState("/tmp");
  const [policy, setPolicy] = useState<SshTransferConflictPolicy>("ask");

  useEffect(() => {
    if (open) {
      setTargetHostId(targetHosts[0]?.id ?? "");
      setTargetDir("/tmp");
      setPolicy("ask");
    }
  }, [open, targetHosts.length]);

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      onSubmit={async () => {
        if (!targetHostId) return { ok: false, error: "请选择目标主机" };
        if (!targetDir.trim()) return { ok: false, error: "请输入目标目录" };
        try {
          await getNavisApi().ssh.sftpStartCrossTransfer({
            sourceHostId,
            sourcePaths,
            targetHostId,
            targetDir: targetDir.trim(),
            conflictPolicy: policy,
          });
          navisToast.success("已启动跨机 SFTP 直传任务", {
            id: `navis:sftp:batch:${sourceHostId}->${targetHostId}`,
            description: `${sourcePaths.length} 项 -> ${targetDir.trim()}`,
          });
          if (useSshStore.getState().rightRailTab !== "transfers") {
            setRightRailTab("transfers");
          }
          return { ok: true };
        } catch (err) {
          return { ok: false, error: parseSshError(err).message };
        }
      }}
      title="跨机 SFTP 直传"
      subtitle={`已选 ${sourcePaths.length} 个远端路径，直接流式传输，不落本机磁盘`}
      icon={<ArrowRightLeft className="size-4" />}
      submitLabel="开始直传"
    >
      <div className="space-y-3 text-[12px]">
        <label className="block space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            目标主机 *
          </span>
          <select
            value={targetHostId}
            onChange={(e) => setTargetHostId(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
            style={INPUT_STYLE}
          >
            <option value="">请选择目标主机…</option>
            {targetHosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.title} ({h.username}@{h.host})
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            目标目录 *
          </span>
          <input
            type="text"
            value={targetDir}
            onChange={(e) => setTargetDir(e.target.value)}
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>

        <label className="block space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            冲突处理策略
          </span>
          <select
            value={policy}
            onChange={(e) =>
              setPolicy(e.target.value as SshTransferConflictPolicy)
            }
            className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
            style={INPUT_STYLE}
          >
            <option value="ask">每次询问</option>
            <option value="overwrite">覆盖目标</option>
            <option value="skip">跳过同名</option>
            <option value="rename">自动重命名</option>
          </select>
        </label>
      </div>
    </FormDialog>
  );
}

export function SshSftpBookmarksPopover({
  open,
  onOpenChange,
  anchorRef,
  hostId,
  currentPath,
  onJump,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  hostId: string;
  currentPath: string;
  onJump: (path: string) => void;
}) {
  const [bookmarks, setBookmarks] = useState<SshBookmark[]>([]);
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async () => {
    try {
      const list = await getNavisApi().ssh.listBookmarks({ hostId });
      setBookmarks(list);
    } catch {
      // ignore bookmark load errors
    }
  };

  useEffect(() => {
    if (open) {
      void load();
      setLabel(currentPath.split("/").filter(Boolean).pop() || "/");
    }
  }, [open, hostId, currentPath]);

  const handleAdd = async () => {
    if (!label.trim() || !currentPath) return;
    setSaving(true);
    try {
      await getNavisApi().ssh.saveBookmark({
        hostId,
        label: label.trim(),
        remotePath: currentPath,
      });
      await load();
    } catch (err) {
      navisToast.error("保存书签失败", {
        id: `navis:ssh:bookmark:${hostId}:${currentPath}`,
        description: parseSshError(err).message,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (bookmarkId: string) => {
    try {
      await getNavisApi().ssh.deleteBookmark({ bookmarkId });
      setBookmarks((prev) => prev.filter((b) => b.id !== bookmarkId));
    } catch (err) {
      navisToast.error("删除书签失败", {
        id: `navis:ssh:bookmark:delete:${bookmarkId}`,
        description: parseSshError(err).message,
      });
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      anchorRef={anchorRef}
      align="end"
      ariaLabel="SFTP 目录书签"
      className="w-72 p-2.5"
    >
      <div className="space-y-2 text-[12px]">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="收藏当前路径备注…"
            className="min-w-0 flex-1 rounded-lg border px-2 py-1 text-[11.5px] outline-none"
            style={INPUT_STYLE}
          />
          <Button
            variant="primary"
            size="xs"
            loading={saving}
            leftIcon={<Plus className="size-3" />}
            onClick={() => void handleAdd()}
          >
            收藏
          </Button>
        </div>

        <div className="max-h-52 space-y-0.5 overflow-y-auto">
          {bookmarks.length === 0 ? (
            <div
              className="py-3 text-center text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              暂无目录书签
            </div>
          ) : (
            bookmarks.map((bm) => (
              <div
                key={bm.id}
                className="navis-row-hover group flex items-center gap-1.5 rounded-lg px-2 py-1"
              >
                <button
                  type="button"
                  onClick={() => {
                    onJump(bm.remotePath);
                    onOpenChange(false);
                  }}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                >
                  <Bookmark
                    className="size-3 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {bm.label}
                    </span>
                    <span
                      className="block truncate font-mono text-[10.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {bm.remotePath}
                    </span>
                  </span>
                </button>
                <IconButton
                  size="xs"
                  variant="danger-ghost"
                  aria-label={`删除书签 ${bm.label}`}
                  onClick={() => void handleDelete(bm.id)}
                  icon={<Trash2 className="size-3" />}
                />
              </div>
            ))
          )}
        </div>
      </div>
    </Popover>
  );
}

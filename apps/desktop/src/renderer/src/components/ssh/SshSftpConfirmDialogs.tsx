import type { SshSftpEntry } from "@navis/ipc-contract";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { parseSshError } from "../../lib/sshError";
import { ConfirmDialog } from "../ui";

export interface SshSftpConfirmDialogsProps {
  hostId: string;
  hostTitle?: string;
  isProd: boolean;
  currentPath: string;
  pendingExtract: SshSftpEntry | null;
  onCloseExtract: () => void;
  pendingDeleteEntries: SshSftpEntry[] | null;
  onCloseDelete: () => void;
  onRefreshDir: () => void;
}

export function SshSftpConfirmDialogs({
  hostId,
  hostTitle,
  isProd,
  currentPath,
  pendingExtract,
  onCloseExtract,
  pendingDeleteEntries,
  onCloseDelete,
  onRefreshDir,
}: SshSftpConfirmDialogsProps) {
  const deleteNeedsL3 = Boolean(
    pendingDeleteEntries &&
      (isProd || pendingDeleteEntries.some((e) => e.kind === "dir")),
  );

  return (
    <>
      <ConfirmDialog
        open={pendingExtract !== null}
        onClose={onCloseExtract}
        onConfirm={async () => {
          if (!pendingExtract) return;
          try {
            const res = await getNavisApi().ssh.sftpExtract({
              hostId,
              archivePath: pendingExtract.path,
              targetDir: currentPath,
            });
            navisToast.success("归档已解压", {
              id: `navis:sftp:extract:${hostId}:${pendingExtract.path}`,
              description: res.targetDir,
            });
            onRefreshDir();
            return { ok: true };
          } catch (err) {
            return { ok: false, error: parseSshError(err).message };
          }
        }}
        tone="info"
        title="解压远端归档文件"
        description={`将 ${pendingExtract?.name ?? ""} 解压至当前目录 ${currentPath}？`}
        confirmLabel="开始解压"
      />

      <ConfirmDialog
        open={pendingDeleteEntries !== null}
        onClose={onCloseDelete}
        onConfirm={async () => {
          if (!pendingDeleteEntries) return;
          const hasDir = pendingDeleteEntries.some((e) => e.kind === "dir");
          try {
            await getNavisApi().ssh.sftpDelete({
              hostId,
              paths: pendingDeleteEntries.map((e) => e.path),
              recursive: hasDir,
            });
            navisToast.success(`已删除 ${pendingDeleteEntries.length} 个远端项目`, {
              id: `navis:sftp:delete:${hostId}:${currentPath}`,
            });
            onRefreshDir();
            return { ok: true };
          } catch (err) {
            return { ok: false, error: parseSshError(err).message };
          }
        }}
        tone="danger"
        title={deleteNeedsL3 ? "高危确认：删除远端目录 / 生产文件" : "删除远端文件"}
        description={
          pendingDeleteEntries
            ? `确认永久删除 ${pendingDeleteEntries.map((e) => e.name).slice(0, 4).join("、")}？此操作不可撤销。`
            : undefined
        }
        confirmPhrase={
          deleteNeedsL3
            ? isProd
              ? hostTitle || "PROD"
              : pendingDeleteEntries?.[0]?.name
            : undefined
        }
        confirmLabel="确认删除"
      />
    </>
  );
}

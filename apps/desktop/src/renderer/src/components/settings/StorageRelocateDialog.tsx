import { useState } from "react";
import type { StorageTargetPickResult } from "@navis/ipc-contract";
import { AlertCircle, CheckCircle2, FolderOpen, HardDrive, X } from "lucide-react";
import { getNavisApi } from "../../lib/navisClient";
import { formatBytes } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";

export function StorageRelocateDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const storageInfo = useAppStore((s) => s.storageInfo);
  const storageMigrationProgress = useAppStore(
    (s) => s.storageMigrationProgress,
  );
  const relocateStorage = useAppStore((s) => s.relocateStorage);

  const [picked, setPicked] = useState<StorageTargetPickResult | null>(null);
  const [cleanupOld, setCleanupOld] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const handlePick = async () => {
    setErrorMsg(null);
    const res = await getNavisApi().storage.pickTargetFolder();
    if (!res.cancelled) {
      setPicked(res);
      if (!res.valid && res.error) {
        setErrorMsg(res.error);
      }
    }
  };

  const handleConfirm = async () => {
    if (!picked?.valid || !picked.path) return;
    setMigrating(true);
    setErrorMsg(null);
    try {
      const res = await relocateStorage({
        targetRootDir: picked.path,
        cleanupOld,
      });
      if (res.ok) {
        setPicked(null);
        onClose();
      } else {
        setErrorMsg(res.error || "迁移失败");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setMigrating(false);
    }
  };

  const progressPct =
    storageMigrationProgress && storageMigrationProgress.totalBytes > 0
      ? Math.min(
          100,
          Math.round(
            (storageMigrationProgress.copiedBytes /
              storageMigrationProgress.totalBytes) *
              100,
          ),
        )
      : 0;

  return (
    <div
      data-testid="storage-relocate-dialog"
      className="cds-dialog-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4"
      onClick={() => {
        if (!migrating) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="更改存储目录"
        className="cds-dialog-panel flex w-full max-w-[540px] flex-col overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: "var(--bg-canvas)",
          borderColor: "var(--border-machined)",
          boxShadow: "var(--shadow-popover)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div className="flex items-center gap-2">
            <HardDrive className="size-4" style={{ color: "var(--accent)" }} />
            <h3
              className="text-[15px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              更改存储根目录（统一换盘迁移）
            </h3>
          </div>
          <button
            type="button"
            disabled={migrating}
            onClick={onClose}
            aria-label="关闭迁移窗口"
            className="cds-ghost-btn flex size-7 items-center justify-center rounded-md disabled:opacity-40"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-[13px]">
          <p style={{ color: "var(--text-secondary)" }}>
            将 Navis 会话数据、SQLite 数据库与 Micro-VM 镜像统一迁移到其他磁盘根目录（例如{" "}
            <code className="font-mono text-[12px]">D:\Navis</code>）。迁移期间会自动暂停后台守护服务并校验复制完整性。
          </p>

          <div
            className="rounded-xl border p-3 text-[12px]"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div style={{ color: "var(--text-muted)" }}>当前存储根目录</div>
            <div
              className="mt-1 truncate font-mono"
              style={{ color: "var(--text-primary)" }}
              title={storageInfo?.rootDir}
            >
              {storageInfo?.rootDir || "—"}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div
                className="text-[12.5px] font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                目标根目录
              </div>
              <div
                className="mt-0.5 truncate font-mono text-[12px]"
                style={{
                  color: picked?.path
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
                }}
              >
                {picked?.path || "尚未选择目标文件夹"}
              </div>
            </div>
            <button
              type="button"
              disabled={migrating}
              onClick={() => void handlePick()}
              data-testid="pick-relocate-folder-btn"
              className="cds-ghost-btn inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <FolderOpen className="size-3.5" />
              <span>选择文件夹</span>
            </button>
          </div>

          {picked?.valid && picked.path && (
            <div
              className="space-y-1.5 rounded-xl border p-3 text-[12px]"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="flex items-center gap-1.5 text-[var(--success)]">
                <CheckCircle2 className="size-3.5 shrink-0" />
                <span>目标磁盘校验通过，迁移后目录结构：</span>
              </div>
              <div className="space-y-0.5 pl-5 font-mono text-[11.5px] text-[var(--text-secondary)]">
                <div>{picked.path}\data（会话、配置与数据库）</div>
                <div>{picked.path}\vm-bundle（Micro-VM 镜像与数据盘）</div>
              </div>
              {typeof picked.targetFreeBytes === "number" &&
                picked.targetFreeBytes > 0 && (
                  <div className="pl-5 text-[11.5px] text-[var(--text-muted)]">
                    待迁移：{formatBytes(picked.requiredBytes ?? 0)} · 目标盘可用：
                    {formatBytes(picked.targetFreeBytes)}
                  </div>
                )}
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2.5 text-[12.5px]">
            <input
              type="checkbox"
              checked={cleanupOld}
              disabled={migrating}
              onChange={(e) => setCleanupOld(e.target.checked)}
              className="size-4 rounded accent-[var(--accent)]"
            />
            <span style={{ color: "var(--text-secondary)" }}>
              迁移并校验完成后自动清理原目录中的旧文件（默认保留以防意外）
            </span>
          </label>

          {errorMsg && (
            <div
              className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px]"
              style={{
                borderColor: "var(--danger)",
                backgroundColor: "var(--danger-soft)",
                color: "var(--danger)",
              }}
            >
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {migrating && storageMigrationProgress && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-[12px]">
                <span style={{ color: "var(--text-secondary)" }}>
                  {storageMigrationProgress.message}
                </span>
                <span
                  className="font-mono"
                  style={{ color: "var(--text-primary)" }}
                >
                  {progressPct}%
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: "var(--bg-elevated)" }}
              >
                <div
                  className="h-full transition-[width]"
                  style={{
                    width: `${progressPct}%`,
                    backgroundColor: "var(--accent)",
                  }}
                />
              </div>
            </div>
          )}
        </div>

        <div
          className="flex items-center justify-end gap-2 border-t px-5 py-3"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <button
            type="button"
            disabled={migrating}
            onClick={onClose}
            className="cds-ghost-btn rounded-lg border px-3.5 py-1.5 text-[12.5px]"
            style={{
              borderColor: "var(--border-default)",
              color: "var(--text-secondary)",
            }}
          >
            取消
          </button>
          <button
            type="button"
            disabled={migrating || !picked?.valid}
            onClick={() => void handleConfirm()}
            data-testid="confirm-relocate-btn"
            className="navis-accent-btn rounded-lg px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-45"
          >
            {migrating ? "迁移中…" : "开始迁移"}
          </button>
        </div>
      </div>
    </div>
  );
}

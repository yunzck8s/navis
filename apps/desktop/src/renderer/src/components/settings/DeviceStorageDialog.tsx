import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  HardDrive,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { getNavisApi } from "../../lib/navisClient";
import { formatBytes } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";

export function DeviceStorageDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const storageBreakdown = useAppStore((s) => s.storageBreakdown);
  const storageLoading = useAppStore((s) => s.storageLoading);
  const refreshStorageBreakdown = useAppStore(
    (s) => s.refreshStorageBreakdown,
  );
  const refreshSessions = useAppStore((s) => s.refreshSessions);
  const showToast = useAppStore((s) => s.showToast);

  const [expanded, setExpanded] = useState<{
    cowork: boolean;
    runtime: boolean;
    caches: boolean;
  }>({ cowork: true, runtime: true, caches: false });
  const [pruning, setPruning] = useState(false);

  useEffect(() => {
    if (open) {
      void refreshStorageBreakdown();
    }
  }, [open, refreshStorageBreakdown]);

  if (!open) return null;

  const total = storageBreakdown?.totalBytes ?? 0;
  const coworkBytes = storageBreakdown?.coworkTasks.totalBytes ?? 0;
  const runtimeBytes = storageBreakdown?.runtime.totalBytes ?? 0;
  const cacheBytes = storageBreakdown?.cachesAndLogs.totalBytes ?? 0;
  const denom = Math.max(total, 1);

  const coworkPct = Math.round((coworkBytes / denom) * 100);
  const runtimePct = Math.round((runtimeBytes / denom) * 100);
  const cachePct = Math.max(0, 100 - coworkPct - runtimePct);

  const handleOpenFolder = () => {
    const target = storageBreakdown?.dataDir;
    if (target) {
      void getNavisApi().window.openPath({ path: target });
    }
  };

  const handlePruneInactive = async () => {
    setPruning(true);
    try {
      const res = await getNavisApi().settings.pruneInactiveSessions({
        olderThanDays: 30,
        dryRun: false,
      });
      await Promise.all([refreshStorageBreakdown(), refreshSessions()]);
      showToast(
        res.matchedCount > 0
          ? `已清理 ${res.matchedCount} 个超过 30 天未活跃的会话，释放 ${formatBytes(res.freedBytes)}`
          : "没有超过 30 天未活跃的会话需要清理",
      );
    } finally {
      setPruning(false);
    }
  };

  const handleClearCache = async () => {
    await getNavisApi().settings.clearCacheAndRestart();
  };

  return (
    <div
      data-testid="device-storage-dialog"
      className="cds-dialog-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="存储空间管理"
        className="cds-dialog-panel flex max-h-[85vh] w-full max-w-[660px] flex-col overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: "var(--bg-canvas)",
          borderColor: "var(--border-machined)",
          boxShadow: "var(--shadow-popover)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div>
            <h3
              className="text-[15px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              存储空间
            </h3>
            <p
              className="mt-0.5 text-[12.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              Navis 在当前设备占用的本地磁盘空间明细。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleOpenFolder}
              className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-hairline)",
                color: "var(--text-secondary)",
              }}
            >
              <FolderOpen className="size-3.5" />
              <span>打开目录</span>
            </button>
            <button
              type="button"
              onClick={() => void refreshStorageBreakdown()}
              disabled={storageLoading}
              className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-hairline)",
                color: "var(--text-secondary)",
              }}
            >
              <RefreshCw
                className={`size-3.5 ${storageLoading ? "animate-spin" : ""}`}
              />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭存储弹窗"
              className="cds-ghost-btn flex size-7 items-center justify-center rounded-md"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Summary stacked bar */}
          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <span
                className="text-[13px] font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                总计占用
              </span>
              <span
                className="font-mono text-[14px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {formatBytes(total)}
              </span>
            </div>

            <div
              className="flex h-2.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: "var(--bg-elevated)" }}
            >
              {total > 0 && (
                <>
                  <div
                    style={{
                      width: `${Math.max(coworkBytes > 0 ? 3 : 0, coworkPct)}%`,
                      backgroundColor: "var(--accent)",
                    }}
                    title={`Cowork 会话与产物: ${formatBytes(coworkBytes)}`}
                  />
                  <div
                    style={{
                      width: `${Math.max(runtimeBytes > 0 ? 3 : 0, runtimePct)}%`,
                      backgroundColor: "var(--claude, #d97757)",
                    }}
                    title={`运行环境与镜像: ${formatBytes(runtimeBytes)}`}
                  />
                  <div
                    style={{
                      width: `${Math.max(cacheBytes > 0 ? 3 : 0, cachePct)}%`,
                      backgroundColor: "var(--text-muted)",
                    }}
                    title={`应用缓存与日志: ${formatBytes(cacheBytes)}`}
                  />
                </>
              )}
            </div>

            <div
              className="mt-2 flex flex-wrap items-center gap-4 text-[11.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: "var(--accent)" }}
                />
                Cowork 任务 ({formatBytes(coworkBytes)})
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: "var(--claude, #d97757)" }}
                />
                运行环境 ({formatBytes(runtimeBytes)})
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: "var(--text-muted)" }}
                />
                缓存与日志 ({formatBytes(cacheBytes)})
              </span>
            </div>
          </div>

          <div
            className="divide-y border-y"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            {/* 1. Cowork Tasks */}
            <div className="py-3">
              <button
                type="button"
                onClick={() =>
                  setExpanded((e) => ({ ...e, cowork: !e.cowork }))
                }
                className="flex w-full items-center justify-between text-left"
              >
                <div className="flex items-center gap-2">
                  {expanded.cowork ? (
                    <ChevronDown className="size-4 text-[var(--text-muted)]" />
                  ) : (
                    <ChevronRight className="size-4 text-[var(--text-muted)]" />
                  )}
                  <div>
                    <div
                      className="text-[13.5px] font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      Cowork 会话与产物
                    </div>
                    <div
                      className="text-[12px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      共 {storageBreakdown?.coworkTasks.sessionCount ?? 0} 个会话
                      {storageBreakdown?.coworkTasks.inactive30dCount
                        ? ` · ${storageBreakdown.coworkTasks.inactive30dCount} 个超过 30 天未活跃（${formatBytes(storageBreakdown.coworkTasks.inactive30dBytes)}）`
                        : ""}
                    </div>
                  </div>
                </div>
                <span
                  className="font-mono text-[13px]"
                  style={{ color: "var(--text-primary)" }}
                >
                  {formatBytes(coworkBytes)}
                </span>
              </button>

              {expanded.cowork && storageBreakdown && (
                <div className="mt-2.5 space-y-1.5 pl-6 text-[12.5px]">
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>会话对话记录 (transcripts)</span>
                    <span className="font-mono">
                      {formatBytes(storageBreakdown.coworkTasks.transcriptsBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>上传附件 (uploads)</span>
                    <span className="font-mono">
                      {formatBytes(storageBreakdown.coworkTasks.uploadsBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>生成产物 (outputs)</span>
                    <span className="font-mono">
                      {formatBytes(storageBreakdown.coworkTasks.outputsBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>数据库与元数据 (SQLite / 配置)</span>
                    <span className="font-mono">
                      {formatBytes(
                        storageBreakdown.coworkTasks.metadataAndDbBytes,
                      )}
                    </span>
                  </div>
                  {storageBreakdown.coworkTasks.inactive30dCount > 0 && (
                    <div className="pt-1.5">
                      <button
                        type="button"
                        disabled={pruning}
                        onClick={() => void handlePruneInactive()}
                        className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
                        style={{
                          borderColor: "var(--border-default)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <Trash2 className="size-3.5" />
                        <span>
                          {pruning
                            ? "清理中…"
                            : `清理 ${storageBreakdown.coworkTasks.inactive30dCount} 个 30 天未活跃会话…`}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 2. Runtime / Micro-VM Bundle */}
            <div className="py-3" style={{ borderColor: "var(--border-hairline)" }}>
              <button
                type="button"
                onClick={() =>
                  setExpanded((e) => ({ ...e, runtime: !e.runtime }))
                }
                className="flex w-full items-center justify-between text-left"
              >
                <div className="flex items-center gap-2">
                  {expanded.runtime ? (
                    <ChevronDown className="size-4 text-[var(--text-muted)]" />
                  ) : (
                    <ChevronRight className="size-4 text-[var(--text-muted)]" />
                  )}
                  <div>
                    <div
                      className="text-[13.5px] font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      运行环境与镜像 (Runtime)
                    </div>
                    <div
                      className="max-w-[420px] truncate font-mono text-[11.5px]"
                      style={{ color: "var(--text-muted)" }}
                      title={storageBreakdown?.vmBundleDir}
                    >
                      {storageBreakdown?.vmBundleDir || "—"}
                    </div>
                  </div>
                </div>
                <span
                  className="font-mono text-[13px]"
                  style={{ color: "var(--text-primary)" }}
                >
                  {formatBytes(runtimeBytes)}
                </span>
              </button>

              {expanded.runtime && storageBreakdown && (
                <div className="mt-2.5 space-y-1.5 pl-6 text-[12.5px]">
                  {storageBreakdown.runtime.items.map((item) => (
                    <div
                      key={item.name}
                      className="flex items-center justify-between gap-3 text-[var(--text-secondary)]"
                    >
                      <span className="flex items-center gap-2 truncate">
                        <HardDrive className="size-3.5 shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[12px]">
                        {item.exists ? formatBytes(item.sizeBytes) : "未安装"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 3. App Caches and Logs */}
            <div className="py-3" style={{ borderColor: "var(--border-hairline)" }}>
              <button
                type="button"
                onClick={() =>
                  setExpanded((e) => ({ ...e, caches: !e.caches }))
                }
                className="flex w-full items-center justify-between text-left"
              >
                <div className="flex items-center gap-2">
                  {expanded.caches ? (
                    <ChevronDown className="size-4 text-[var(--text-muted)]" />
                  ) : (
                    <ChevronRight className="size-4 text-[var(--text-muted)]" />
                  )}
                  <div>
                    <div
                      className="text-[13.5px] font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      应用缓存与诊断日志
                    </div>
                    <div
                      className="text-[12px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      Chromium 缓存、调试日志与临时运行状态
                    </div>
                  </div>
                </div>
                <span
                  className="font-mono text-[13px]"
                  style={{ color: "var(--text-primary)" }}
                >
                  {formatBytes(cacheBytes)}
                </span>
              </button>

              {expanded.caches && storageBreakdown && (
                <div className="mt-2.5 space-y-1.5 pl-6 text-[12.5px]">
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>运行与诊断日志</span>
                    <span className="font-mono">
                      {formatBytes(storageBreakdown.cachesAndLogs.logsBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>浏览器缓存 (Web / Code Cache)</span>
                    <span className="font-mono">
                      {formatBytes(
                        storageBreakdown.cachesAndLogs.webCacheBytes,
                      )}
                    </span>
                  </div>
                  <div className="pt-1.5">
                    <button
                      type="button"
                      onClick={() => void handleClearCache()}
                      className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
                      style={{
                        borderColor: "var(--border-default)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <span>清理缓存并重启…</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

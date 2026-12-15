import { useState } from "react";
import { Download, ShieldCheck, Trash2 } from "lucide-react";
import { getNavisApi } from "../../../lib/navisClient";
import { formatBytes } from "../../../lib/utils";
import { useAppStore } from "../../../store/useAppStore";
import { SettingsRow, SettingsSection } from "../SettingsPrimitives";

export function PrivacyTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const refreshSessions = useAppStore((s) => s.refreshSessions);
  const showToast = useAppStore((s) => s.showToast);

  const [exporting, setExporting] = useState(false);
  const [prunePreview, setPrunePreview] = useState<{
    matchedCount: number;
    freedBytes: number;
  } | null>(null);
  const [pruning, setPruning] = useState(false);

  const handleExportAll = async () => {
    setExporting(true);
    try {
      const res = await getNavisApi().settings.exportAllSessions();
      if (res.ok) {
        showToast(
          `已导出 ${res.itemCount ?? 0} 个会话至 ${res.exportedPath ?? ""}`,
        );
      }
    } finally {
      setExporting(false);
    }
  };

  const handlePreviewPrune = async () => {
    const res = await getNavisApi().settings.pruneInactiveSessions({
      olderThanDays: 30,
      dryRun: true,
    });
    setPrunePreview({
      matchedCount: res.matchedCount,
      freedBytes: res.freedBytes,
    });
  };

  const handleConfirmPrune = async () => {
    setPruning(true);
    try {
      const res = await getNavisApi().settings.pruneInactiveSessions({
        olderThanDays: 30,
        dryRun: false,
      });
      setPrunePreview(null);
      await refreshSessions();
      showToast(
        `已清理 ${res.matchedCount} 个过期会话，释放 ${formatBytes(res.freedBytes)}`,
      );
    } finally {
      setPruning(false);
    }
  };

  const handleClearCache = async () => {
    await getNavisApi().settings.clearCacheAndRestart();
  };

  return (
    <div>
      <SettingsSection
        id="privacy-data"
        title="隐私保护机制"
        highlighted={highlightedAnchor === "privacy-data"}
      >
        <div
          className="flex items-start gap-3 rounded-xl border p-3.5 text-[12.5px]"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <ShieldCheck
            className="mt-0.5 size-4 shrink-0"
            style={{ color: "var(--success)" }}
          />
          <div className="space-y-1">
            <div className="font-medium" style={{ color: "var(--text-primary)" }}>
              本地优先与零遥测架构
            </div>
            <p style={{ color: "var(--text-secondary)" }}>
              所有对话记录、API 密钥（DPAPI 加密）、MCP 凭据与审计日志均保存在你的本地存储目录中。Navis 不采集用户聊天内容，也不抓取或代理官方 CLI 的 OAuth 令牌。
            </p>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection title="数据管理与导入导出">
        <SettingsRow
          title="导出全部会话记录"
          description="将所有本地 Cowork 会话元数据与时间线打包导出为单个 JSON 备份文件。"
          control={
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExportAll()}
              className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <Download className="size-3.5" />
              <span>{exporting ? "导出中…" : "导出 JSON"}</span>
            </button>
          }
        />

        <SettingsRow
          title="清理超过 30 天未活跃的历史会话"
          description="释放长期闲置任务的对话日志、上传附件与生成产物目录。"
          control={
            prunePreview ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPrunePreview(null)}
                  className="cds-ghost-btn rounded-lg border px-2.5 py-1 text-[12px]"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--text-secondary)",
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={pruning || prunePreview.matchedCount === 0}
                  onClick={() => void handleConfirmPrune()}
                  className="rounded-lg border px-2.5 py-1 text-[12px] font-medium disabled:opacity-45"
                  style={{
                    borderColor: "var(--danger)",
                    color: "var(--danger)",
                  }}
                >
                  {pruning
                    ? "清理中…"
                    : prunePreview.matchedCount === 0
                      ? "无可清理项"
                      : `确认删除 (${prunePreview.matchedCount} 个 · ${formatBytes(prunePreview.freedBytes)})`}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void handlePreviewPrune()}
                className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px]"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                <Trash2 className="size-3.5" />
                <span>扫描清理…</span>
              </button>
            )
          }
        />

        <SettingsRow
          title="清理应用缓存并重启"
          description="清除 Chromium HTTP/资源缓存并重载窗口（不会删除会话数据与模型配置）。"
          control={
            <button
              type="button"
              onClick={() => void handleClearCache()}
              className="cds-ghost-btn rounded-lg border px-3 py-1.5 text-[12.5px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              清理缓存并重启
            </button>
          }
        />
      </SettingsSection>
    </div>
  );
}

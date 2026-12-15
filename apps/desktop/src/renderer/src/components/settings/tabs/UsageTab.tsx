import { useState } from "react";
import { Activity, RefreshCw } from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { SettingsSection } from "../SettingsPrimitives";

export function UsageTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const usageSummary = useAppStore((s) => s.usageSummary);
  const refreshModelsAndAuth = useAppStore((s) => s.refreshModelsAndAuth);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshModelsAndAuth();
    } finally {
      setRefreshing(false);
    }
  };

  const totalTokens =
    (usageSummary?.totalInputTokens ?? 0) +
    (usageSummary?.totalOutputTokens ?? 0);

  return (
    <div className="space-y-6">
      <SettingsSection
        id="usage-summary"
        title="用量统计"
        description="本地记录的所有 API 密钥、编程套餐与外部网关请求次数、Token 消耗与估算费用。"
        highlighted={highlightedAnchor === "usage-summary"}
        rightSlot={
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
            style={{
              borderColor: "var(--border-hairline)",
              color: "var(--text-secondary)",
            }}
          >
            <RefreshCw
              className={`size-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            <span>刷新</span>
          </button>
        }
      >
        <div className="grid grid-cols-1 gap-3 py-3 sm:grid-cols-3">
          <div
            className="rounded-xl border px-4 py-3"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>
              累计请求次数
            </div>
            <div
              className="mt-1 font-mono text-[18px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              {(usageSummary?.totalRequests ?? 0).toLocaleString()}
            </div>
          </div>

          <div
            className="rounded-xl border px-4 py-3"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>
              累计 Token（入 / 出）
            </div>
            <div
              className="mt-1 font-mono text-[18px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              {totalTokens.toLocaleString()}
            </div>
            <div
              className="mt-0.5 font-mono text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              入 {(usageSummary?.totalInputTokens ?? 0).toLocaleString()} · 出{" "}
              {(usageSummary?.totalOutputTokens ?? 0).toLocaleString()}
            </div>
          </div>

          <div
            className="rounded-xl border px-4 py-3"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>
              估算费用
            </div>
            <div
              className="mt-1 font-mono text-[18px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              ${(usageSummary?.totalEstimatedCostUsd ?? 0).toFixed(4)}
            </div>
          </div>
        </div>

        {!usageSummary || usageSummary.byProfile.length === 0 ? (
          <div
            className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-10 text-center"
            style={{ borderColor: "var(--border-default)" }}
          >
            <Activity
              className="size-5"
              style={{ color: "var(--text-muted)" }}
            />
            <p className="text-[13px]" style={{ color: "var(--text-secondary)" }}>
              暂无调用记录
            </p>
            <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
              发起对话后，各模型配置的 Token 与估算费用将自动在此汇总。
            </p>
          </div>
        ) : (
          <div
            className="mt-2 overflow-hidden rounded-xl border text-[12.5px]"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div
              className="grid grid-cols-4 border-b px-4 py-2.5 text-[12px] font-medium"
              style={{
                borderColor: "var(--border-hairline)",
                color: "var(--text-muted)",
              }}
            >
              <span>模型配置</span>
              <span className="text-right">请求次数</span>
              <span className="text-right">Token（入 / 出）</span>
              <span className="text-right">估算费用</span>
            </div>
            {usageSummary.byProfile.map((row) => (
              <div
                key={row.profileId}
                className="navis-row-hover grid grid-cols-4 px-4 py-2.5"
              >
                <span className="truncate font-medium">{row.profileName}</span>
                <span className="text-right font-mono">{row.requests}</span>
                <span className="text-right font-mono">
                  {row.inputTokens.toLocaleString()} /{" "}
                  {row.outputTokens.toLocaleString()}
                </span>
                <span className="text-right font-mono">
                  ${row.estimatedCostUsd.toFixed(4)}
                </span>
              </div>
            ))}
          </div>
        )}
      </SettingsSection>
    </div>
  );
}

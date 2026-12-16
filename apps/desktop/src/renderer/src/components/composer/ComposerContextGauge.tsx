import type { LanguageModelUsage } from "ai";
import { Minimize2 } from "lucide-react";
import {
  Context,
  ContextCacheUsage,
  ContextContent,
  ContextContentBody,
  ContextContentFooter,
  ContextContentHeader,
  ContextInputUsage,
  ContextOutputUsage,
  ContextReasoningUsage,
  ContextTrigger,
} from "../ai-elements/context";

interface ComposerContextGaugeProps {
  usedTokens: number;
  maxTokens: number;
  usage?: LanguageModelUsage;
  modelId?: string;
  onCompact: () => void;
  disabled?: boolean;
}

export function ComposerContextGauge({
  usedTokens,
  maxTokens,
  usage,
  modelId,
  onCompact,
  disabled = false,
}: ComposerContextGaugeProps) {
  if (usedTokens <= 0 && !usage) return null;

  const safeMax = Math.max(1, maxTokens);

  return (
    <Context
      usedTokens={usedTokens}
      maxTokens={safeMax}
      usage={usage}
      modelId={modelId}
    >
      <ContextTrigger
        data-testid="composer-context-gauge"
        className="cds-ghost-btn h-7 gap-1.5 rounded-lg px-2 text-[11px]"
        title="查看上下文占用估算与最近一轮累计用量"
      />
      <ContextContent
        side="top"
        align="end"
        className="z-50 border-[var(--border-machined)] bg-[var(--bg-popover)] text-[var(--text-primary)]"
      >
        {usedTokens > 0 ? (
          <>
            <p className="px-3 pt-3 text-xs">上下文占用（估算）</p>
            <ContextContentHeader />
          </>
        ) : (
          <p className="p-3 text-xs">缺少单次请求数据，无法计算上下文占用</p>
        )}
        {usage && <ContextContentBody className="space-y-1.5">
          <p className="text-xs font-medium">最近一轮累计用量（含多次请求）</p>
          <ContextInputUsage />
          <ContextOutputUsage />
          <ContextReasoningUsage />
          <ContextCacheUsage />
          <p className="text-[11px] text-[var(--text-muted)]">缓存已计入输入，推理已计入输出</p>
        </ContextContentBody>}
        <ContextContentFooter className="bg-[var(--bg-elevated)]">
          <span className="text-[11px] text-[var(--text-muted)]">
            {modelId || "当前模型"}
          </span>
          <button
            type="button"
            data-testid="composer-compact-btn"
            disabled={disabled}
            onClick={onCompact}
            className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium disabled:opacity-40"
            style={{ color: "var(--accent)" }}
          >
            <Minimize2 className="size-3" />
            <span>压缩上下文</span>
          </button>
        </ContextContentFooter>
      </ContextContent>
    </Context>
  );
}

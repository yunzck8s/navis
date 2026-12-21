import type { ContextSnapshot } from "@navis/ipc-contract";
import type { LanguageModelUsage } from "ai";
import {
  Brain,
  ChevronRight,
  FileCode2,
  GitBranch,
  Minimize2,
  Sparkles,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatCompactTokens } from "../../lib/modelConfig";
import { MOTION_SPRING, MOTION_TRANSITION } from "../../lib/motion/presets";
import { createPopoverVariants } from "../../lib/motion/variants";
import { cn } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";

export interface ComposerContextGaugeProps {
  sessionId?: string;
  usedTokens: number;
  maxTokens: number;
  usage?: LanguageModelUsage;
  modelId?: string;
  snapshot?: ContextSnapshot | null;
  onCompact: (customInstructions?: string) => void;
  onOpenTree?: () => void;
  disabled?: boolean;
}

const SOFT_PRUNE_THRESHOLD = 70;
const AUTO_COMPACT_THRESHOLD = 82;

function formatPct(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0%";
  if (value < 1) return "<1%";
  return `${Math.round(value)}%`;
}

export function ComposerContextGauge({
  sessionId,
  usedTokens,
  maxTokens,
  usage,
  modelId,
  snapshot: snapshotProp,
  onCompact,
  onOpenTree,
  disabled = false,
}: ComposerContextGaugeProps) {
  const storeSnapshot = useAppStore((s) =>
    sessionId ? s.contextSnapshotBySession[sessionId] : undefined,
  );
  const refreshContextSnapshot = useAppStore((s) => s.refreshContextSnapshot);
  const setMemoryDrawerOpen = useAppStore((s) => s.setMemoryDrawerOpen);
  const [open, setOpen] = useState(false);
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [compactFocus, setCompactFocus] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);

  const snapshot = snapshotProp ?? storeSnapshot ?? null;

  useEffect(() => {
    if (!open || !sessionId || snapshotProp !== undefined) return;
    void refreshContextSnapshot(sessionId);
  }, [open, refreshContextSnapshot, sessionId, snapshotProp]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        rootRef.current &&
        e.target instanceof Node &&
        !rootRef.current.contains(e.target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const effectiveWindow = Math.max(
    1,
    snapshot && snapshot.contextWindow > 0 ? snapshot.contextWindow : maxTokens,
  );
  const effectiveUsed =
    snapshot && snapshot.totalTokens > 0 ? snapshot.totalTokens : usedTokens;

  const percent = useMemo(() => {
    if (snapshot && snapshot.contextWindow > 0) {
      return Math.min(100, Math.max(0, snapshot.percent));
    }
    if (effectiveUsed <= 0) return 0;
    return Math.min(100, (effectiveUsed / effectiveWindow) * 100);
  }, [effectiveUsed, effectiveWindow, snapshot]);

  if (effectiveUsed <= 0 && !usage && !snapshot) {
    return null;
  }

  const breakdown = snapshot?.breakdown ?? {
    systemAndRules: 0,
    history: effectiveUsed,
    toolCache: 0,
    reasoning: usage?.outputTokenDetails?.reasoningTokens ?? 0,
  };
  const systemTokens = Math.max(0, breakdown.systemAndRules);
  const historyTokens = Math.max(0, breakdown.history);
  const toolTokens = Math.max(0, breakdown.toolCache);
  const reasoningTokens = Math.max(0, breakdown.reasoning);
  const accountedUsed = systemTokens + historyTokens + toolTokens + reasoningTokens;
  const freeHeadroom = Math.max(
    0,
    effectiveWindow - Math.max(effectiveUsed, accountedUsed),
  );

  const segSystemPct = Math.min(100, (systemTokens / effectiveWindow) * 100);
  const segHistoryPct = Math.min(
    100 - segSystemPct,
    ((historyTokens + reasoningTokens) / effectiveWindow) * 100,
  );
  const segToolsPct = Math.min(
    100 - segSystemPct - segHistoryPct,
    (toolTokens / effectiveWindow) * 100,
  );
  const segFreePct = Math.max(0, 100 - segSystemPct - segHistoryPct - segToolsPct);

  const tier: "normal" | "soft_prune" | "auto_compact" =
    percent >= AUTO_COMPACT_THRESHOLD
      ? "auto_compact"
      : percent >= SOFT_PRUNE_THRESHOLD
        ? "soft_prune"
        : "normal";

  const ringColor =
    tier === "auto_compact"
      ? "var(--sem-danger, var(--danger))"
      : tier === "soft_prune"
        ? "var(--sem-warning, #d99b3a)"
        : "var(--accent)";

  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - Math.min(1, percent / 100));

  const loadedAgentsFiles = snapshot?.loadedAgentsFiles ?? [];
  const loadedMemoryFiles = snapshot?.loadedMemoryFiles ?? [];
  const activeSkills = snapshot?.activeSkills ?? [];
  const compactionAnchors = snapshot?.compactionAnchors ?? [];
  const hasRulesDetail =
    loadedAgentsFiles.length > 0 ||
    loadedMemoryFiles.length > 0 ||
    activeSkills.length > 0;

  const handleCompactClick = () => {
    const focus = compactFocus.trim() || undefined;
    setCompactFocus("");
    setOpen(false);
    onCompact(focus);
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        data-testid="composer-context-gauge"
        data-tier={tier}
        aria-expanded={open}
        aria-label="查看上下文占用与规则详情"
        title="查看上下文窗口占比、AGENTS.md / 技能与一键压缩"
        onClick={() => setOpen((v) => !v)}
        className="cds-ghost-btn inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11px] font-medium tabular-nums"
        style={{
          color:
            tier === "normal"
              ? "var(--ink-secondary, var(--text-secondary))"
              : ringColor,
        }}
      >
        <svg
          width={16}
          height={16}
          viewBox="0 0 18 18"
          className="-rotate-90 shrink-0"
          aria-hidden="true"
        >
          <circle
            cx={9}
            cy={9}
            r={radius}
            fill="none"
            stroke="var(--border-hairline)"
            strokeWidth={2}
          />
          <circle
            cx={9}
            cy={9}
            r={radius}
            fill="none"
            stroke={ringColor}
            strokeWidth={2}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <span className="font-mono">
          {effectiveUsed > 0 ? formatPct(percent) : "用量"}
        </span>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            key="context-gauge-popover"
            data-testid="context-gauge-popover"
            variants={createPopoverVariants("top")}
            initial="initial"
            animate="animate"
            exit="exit"
            className="absolute right-0 bottom-full z-50 mb-2 w-[316px] origin-bottom-right rounded-2xl border p-3 text-left"
            style={{
              backgroundColor: "var(--bg-popover)",
              borderColor: "var(--border-machined)",
              boxShadow: "var(--shadow-popover)",
              color: "var(--ink-primary, var(--text-primary))",
            }}
          >
            {/* Header */}
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[12px] font-semibold">上下文窗口占用</span>
              <span
                className="font-mono text-[11px] tabular-nums"
                style={{ color: ringColor }}
              >
                {formatCompactTokens(effectiveUsed) || "0"} /{" "}
                {formatCompactTokens(effectiveWindow) || effectiveWindow} (
                {formatPct(percent)})
              </span>
            </div>

            {/* 4-Segment Progress Bar + 70% Soft-Prune & 82% Auto-Compact Markers */}
            <div className="relative mt-2.5">
              <div
                data-testid="context-segments-bar"
                className="flex h-2.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: "var(--bg-hover)" }}
              >
                <div
                  data-testid="context-seg-system"
                  style={{
                    width: `${segSystemPct}%`,
                    backgroundColor: "var(--ws-k8s, #3b82f6)",
                  }}
                  title={`系统 / AGENTS.md / 技能：${formatCompactTokens(systemTokens) || 0}`}
                />
                <div
                  data-testid="context-seg-history"
                  style={{
                    width: `${segHistoryPct}%`,
                    backgroundColor: "var(--accent)",
                  }}
                  title={`对话历史：${formatCompactTokens(historyTokens) || 0}`}
                />
                <div
                  data-testid="context-seg-tools"
                  style={{
                    width: `${segToolsPct}%`,
                    backgroundColor: "var(--sem-warning, #d99b3a)",
                  }}
                  title={`工具输出缓存：${formatCompactTokens(toolTokens) || 0}`}
                />
                <div
                  data-testid="context-seg-free"
                  style={{
                    width: `${segFreePct}%`,
                    backgroundColor: "transparent",
                  }}
                  title={`可用余量：${formatCompactTokens(freeHeadroom) || 0}`}
                />
              </div>

              {/* 70% soft-prune & 82% auto-compact vertical markers */}
              <div
                data-testid="context-threshold-70"
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 w-px border-l border-dashed"
                style={{
                  left: `${SOFT_PRUNE_THRESHOLD}%`,
                  borderColor: "var(--sem-warning, #d99b3a)",
                }}
              />
              <div
                data-testid="context-threshold-82"
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 w-px border-l border-dashed"
                style={{
                  left: `${AUTO_COMPACT_THRESHOLD}%`,
                  borderColor: "var(--sem-danger, var(--danger))",
                }}
              />
            </div>

            <div
              className="mt-1 flex items-center justify-end gap-2 font-mono text-[9.5px]"
              style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
            >
              <span style={{ color: "var(--sem-warning, #d99b3a)" }}>
                ↑70% 软裁剪
              </span>
              <span style={{ color: "var(--sem-danger, var(--danger))" }}>
                ↑82% 自动压缩
              </span>
            </div>

            {/* 4-segment breakdown rows */}
            <div className="mt-2.5 space-y-1.5 text-[11.5px]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span
                    className="size-2 shrink-0 rounded-sm"
                    style={{ backgroundColor: "var(--ws-k8s, #3b82f6)" }}
                  />
                  <span>系统 / AGENTS.md / 技能</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[11px] tabular-nums">
                    {formatCompactTokens(systemTokens) || "0"}
                  </span>
                  {hasRulesDetail && (
                    <button
                      type="button"
                      data-testid="context-rules-toggle"
                      onClick={() => setRulesExpanded((v) => !v)}
                      className="cds-ghost-btn inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px]"
                      style={{ color: "var(--accent)" }}
                    >
                      <span>查看</span>
                      <ChevronRight
                        className={cn(
                          "size-3 transition-transform duration-150",
                          rulesExpanded && "rotate-90",
                        )}
                      />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span
                    className="size-2 shrink-0 rounded-sm"
                    style={{ backgroundColor: "var(--accent)" }}
                  />
                  <span>对话历史消息</span>
                </div>
                <span className="font-mono text-[11px] tabular-nums">
                  {formatCompactTokens(historyTokens) || "0"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span
                    className="size-2 shrink-0 rounded-sm"
                    style={{ backgroundColor: "var(--sem-warning, #d99b3a)" }}
                  />
                  <span>工具调用与输出缓存</span>
                </div>
                <span className="font-mono text-[11px] tabular-nums">
                  {formatCompactTokens(toolTokens) || "0"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span
                    className="size-2 shrink-0 rounded-sm border"
                    style={{
                      borderColor: "var(--border-hairline)",
                      backgroundColor: "var(--bg-hover)",
                    }}
                  />
                  <span style={{ color: "var(--ink-secondary, var(--text-secondary))" }}>
                    可用余量
                  </span>
                </div>
                <span
                  className="font-mono text-[11px] tabular-nums"
                  style={{ color: "var(--ink-secondary, var(--text-secondary))" }}
                >
                  {formatCompactTokens(freeHeadroom) || "0"}
                </span>
              </div>
            </div>

            {/* Expandable AGENTS.md / Active Skills Preview */}
            <AnimatePresence initial={false}>
              {rulesExpanded && hasRulesDetail && (
                <motion.div
                  key="context-rules-preview"
                  data-testid="context-rules-preview"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{
                    opacity: 0,
                    height: 0,
                    transition: MOTION_TRANSITION.exitFast,
                  }}
                  transition={MOTION_SPRING.listItem}
                  className="overflow-hidden"
                >
                  <div
                    className="mt-2 max-h-36 space-y-2 overflow-y-auto rounded-xl border p-2 text-[11px]"
                    style={{
                      borderColor: "var(--border-hairline)",
                      backgroundColor: "var(--bg-canvas)",
                    }}
                  >
                    {loadedAgentsFiles.length > 0 && (
                      <div className="space-y-1">
                        <div
                          className="flex items-center gap-1 font-medium"
                          style={{
                            color: "var(--ink-secondary, var(--text-secondary))",
                          }}
                        >
                          <FileCode2 className="size-3" />
                          <span>已加载 AGENTS.md ({loadedAgentsFiles.length})</span>
                        </div>
                        {loadedAgentsFiles.map((f) => (
                          <div
                            key={f.path}
                            className="rounded-lg p-1.5"
                            style={{ backgroundColor: "var(--bg-elevated)" }}
                          >
                            <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                              <span className="truncate">{f.path}</span>
                              <span
                                className="shrink-0"
                                style={{
                                  color: "var(--ink-tertiary, var(--text-muted))",
                                }}
                              >
                                {f.bytes} B
                              </span>
                            </div>
                            {f.preview && (
                              <p
                                className="mt-0.5 line-clamp-2 text-[10.5px]"
                                style={{
                                  color: "var(--ink-tertiary, var(--text-muted))",
                                }}
                              >
                                {f.preview}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {loadedMemoryFiles.length > 0 && (
                      <div className="space-y-1">
                        <div
                          className="flex items-center gap-1 font-medium"
                          style={{
                            color: "var(--ink-secondary, var(--text-secondary))",
                          }}
                        >
                          <Brain className="size-3" />
                          <span>已加载记忆 ({loadedMemoryFiles.length})</span>
                        </div>
                        {loadedMemoryFiles.map((m) => (
                          <button
                            key={`${m.scopeId}:${m.file}`}
                            type="button"
                            onClick={() => {
                              setOpen(false);
                              setMemoryDrawerOpen(true);
                            }}
                            className="w-full cursor-pointer rounded-lg p-1.5 text-left"
                            style={{ backgroundColor: "var(--bg-elevated)" }}
                          >
                            <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                              <span className="truncate">
                                {m.scopeLabel} / {m.file}
                              </span>
                              <span
                                className="shrink-0"
                                style={{
                                  color: m.truncated
                                    ? "#d97706"
                                    : "var(--ink-tertiary, var(--text-muted))",
                                }}
                              >
                                {m.bytes} B{m.truncated ? " · 已截断" : ""}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}

                    {activeSkills.length > 0 && (
                      <div className="space-y-1">
                        <div
                          className="flex items-center gap-1 font-medium"
                          style={{
                            color: "var(--ink-secondary, var(--text-secondary))",
                          }}
                        >
                          <Sparkles className="size-3" />
                          <span>已激活技能 ({activeSkills.length})</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {activeSkills.map((sk) => (
                            <span
                              key={sk.id}
                              title={sk.path}
                              className="rounded-md px-1.5 py-0.5 font-mono text-[10px]"
                              style={{
                                backgroundColor: "var(--accent-soft)",
                                color: "var(--accent)",
                              }}
                            >
                              {sk.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Recent turn usage & compaction summary */}
            {(usage || compactionAnchors.length > 0) && (
              <div
                className="mt-2.5 space-y-1 border-t pt-2 text-[11px]"
                style={{
                  borderColor: "var(--border-hairline)",
                  color: "var(--ink-secondary, var(--text-secondary))",
                }}
              >
                {usage && (
                  <div className="flex items-center justify-between font-mono tabular-nums">
                    <span>最近一轮用量</span>
                    <span>
                      ↑{formatCompactTokens(usage.inputTokens) || "0"} · ↓
                      {formatCompactTokens(usage.outputTokens) || "0"}
                    </span>
                  </div>
                )}
                {compactionAnchors.length > 0 && (
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span>已压缩锚点</span>
                    <span className="font-mono tabular-nums">
                      {compactionAnchors.length} 次
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* One-click /compact [focus] trigger */}
            <div
              className="mt-2.5 space-y-2 border-t pt-2.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <input
                type="text"
                data-testid="composer-compact-focus-input"
                value={compactFocus}
                onChange={(e) => setCompactFocus(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !disabled) {
                    e.preventDefault();
                    handleCompactClick();
                  }
                }}
                placeholder="可选：压缩保留焦点（如：保留 K8s YAML 结论）"
                className="w-full rounded-lg border px-2 py-1 text-[11px] outline-none select-text"
                style={{
                  borderColor: "var(--border-hairline)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--ink-primary, var(--text-primary))",
                }}
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="composer-compact-btn"
                  disabled={disabled}
                  onClick={handleCompactClick}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium disabled:opacity-40"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  <Minimize2 className="size-3" />
                  <span>立即压缩 (/compact)</span>
                </button>

                {onOpenTree ? (
                  <button
                    type="button"
                    data-testid="context-open-tree-btn"
                    onClick={() => {
                      setOpen(false);
                      onOpenTree();
                    }}
                    className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px]"
                    style={{
                      color: "var(--ink-secondary, var(--text-secondary))",
                    }}
                  >
                    <GitBranch className="size-3" />
                    <span>分支树</span>
                  </button>
                ) : (
                  <span
                    className="truncate font-mono text-[10.5px]"
                    style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                  >
                    {modelId || "当前模型"}
                  </span>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

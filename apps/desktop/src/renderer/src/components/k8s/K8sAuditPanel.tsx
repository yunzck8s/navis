import type { K8sAuditEntry } from "@navis/ipc-contract";
import { Check, Copy, RefreshCw, ScrollText, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getNavisApi } from "../../lib/navisClient";
import { useK8sStore } from "../../store/useK8sStore";
import { EmptyState, ErrorState, IconButton, SegmentedControl } from "../ui";

type AuditActorFilter = "all" | "ui" | "mcp";

const ACTOR_FILTER_OPTIONS = [
  { value: "all" as const, label: "全部" },
  { value: "ui" as const, label: "UI 操作" },
  { value: "mcp" as const, label: "AI MCP" },
];

const FAILURE_DECISIONS = new Set([
  "deny",
  "denied",
  "rejected",
  "error",
  "failed",
  "blocked",
]);

function isAuditFailure(entry: K8sAuditEntry): boolean {
  if (entry.errorText && entry.errorText.trim().length > 0) {
    return true;
  }
  return FAILURE_DECISIONS.has(entry.decision.trim().toLowerCase());
}

function getRiskTierStyle(riskTier: string): { bg: string; fg: string } {
  const tier = riskTier.trim().toLowerCase();
  if (tier === "destructive" || tier === "high" || tier === "critical") {
    return { bg: "var(--danger-soft)", fg: "var(--danger)" };
  }
  if (tier === "medium" || tier === "mutating" || tier === "write") {
    return { bg: "var(--warning-soft)", fg: "var(--warning)" };
  }
  return { bg: "var(--bg-hover)", fg: "var(--text-secondary)" };
}

function formatAuditTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function K8sAuditPanel() {
  const auditDrawerOpen = useK8sStore((s) => s.auditDrawerOpen);
  const setAuditDrawerOpen = useK8sStore((s) => s.setAuditDrawerOpen);
  const activeClusterId = useK8sStore((s) => s.activeClusterId);
  const clusters = useK8sStore((s) => s.clusters);

  const [entries, setEntries] = useState<K8sAuditEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actorFilter, setActorFilter] = useState<AuditActorFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const reqSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeCluster = useMemo(
    () =>
      activeClusterId !== null
        ? (clusters.find((c) => c.id === activeClusterId) ?? null)
        : null,
    [clusters, activeClusterId],
  );

  const loadLogs = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    const listAuditLogs = getNavisApi().k8s?.listAuditLogs;
    if (!listAuditLogs) {
      setEntries([]);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const rows = await listAuditLogs({
        clusterId: activeClusterId ?? undefined,
        limit: 100,
      });
      if (reqSeqRef.current !== seq) return;
      setEntries(Array.isArray(rows) ? rows : []);
    } catch (err) {
      if (reqSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : "加载审计日志失败");
    } finally {
      if (reqSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [activeClusterId]);

  useEffect(() => {
    if (!auditDrawerOpen) return;
    void loadLogs();
  }, [auditDrawerOpen, loadLogs]);

  useEffect(() => {
    if (!auditDrawerOpen) return undefined;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setAuditDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [auditDrawerOpen, setAuditDrawerOpen]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyEntry = useCallback(async (entry: K8sAuditEntry) => {
    const payload = JSON.stringify(entry, null, 2);
    try {
      await navigator.clipboard?.writeText(payload);
    } catch {
      // Clipboard may be unavailable in restricted or headless test environments
    }
    setCopiedId(entry.id);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedId((curr) => (curr === entry.id ? null : curr));
    }, 1400);
  }, []);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (actorFilter !== "all" && entry.actor !== actorFilter) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        entry.toolName,
        entry.argsSummary,
        entry.resultSummary,
        entry.errorText ?? "",
        entry.clusterId ?? "",
        entry.riskTier,
        entry.decision,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [entries, actorFilter, searchQuery]);

  if (!auditDrawerOpen || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      data-testid="k8s-audit-backdrop"
      className="cds-dialog-backdrop fixed inset-0 z-[58] flex justify-end"
      onClick={() => setAuditDrawerOpen(false)}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="K8s 统一审计日志"
        data-testid="k8s-audit-panel"
        onClick={(e) => e.stopPropagation()}
        className="cds-side-panel-in flex h-full w-full max-w-[560px] flex-col border-l"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-machined)",
          boxShadow: "var(--shadow-modal), var(--specular-popover)",
        }}
      >
        {/* Drawer Header */}
        <div
          className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex size-7 shrink-0 items-center justify-center rounded-lg"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              <ScrollText className="size-4" />
            </div>
            <div className="min-w-0">
              <h2
                className="truncate text-[13.5px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                K8s 操作审计日志
              </h2>
              <p
                className="truncate text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                {activeCluster
                  ? `当前集群: ${activeCluster.alias || activeCluster.name}`
                  : "全部集群 · UI 与 AI MCP 统一记录"}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="刷新审计日志"
              data-testid="k8s-audit-refresh-btn"
              loading={loading}
              onClick={() => void loadLogs()}
              icon={<RefreshCw className="size-3.5" />}
            />
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="关闭审计日志"
              data-testid="k8s-audit-close-btn"
              onClick={() => setAuditDrawerOpen(false)}
              icon={<X className="size-4" />}
            />
          </div>
        </div>

        {/* Filter Toolbar */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <SegmentedControl
            options={ACTOR_FILTER_OPTIONS}
            value={actorFilter}
            onChange={setActorFilter}
            size="sm"
            ariaLabel="按操作来源筛选审计日志"
          />

          <div
            className="flex min-w-[180px] flex-1 items-center gap-1.5 rounded-lg border px-2.5 py-1"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <Search
              className="size-3.5 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索工具、参数或结果..."
              aria-label="搜索审计日志"
              data-testid="k8s-audit-search-input"
              className="w-full bg-transparent text-[12px] outline-none"
              style={{ color: "var(--text-primary)" }}
            />
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {error ? (
            <ErrorState
              title="审计日志加载失败"
              message={error}
              onRetry={() => void loadLogs()}
            />
          ) : loading && entries.length === 0 ? (
            <div
              className="py-12 text-center text-[12px]"
              style={{ color: "var(--text-muted)" }}
            >
              正在加载审计记录…
            </div>
          ) : filteredEntries.length === 0 ? (
            <EmptyState
              icon={<ScrollText className="size-5" aria-hidden="true" />}
              title={
                entries.length === 0 ? "暂无审计记录" : "没有匹配的审计记录"
              }
              description={
                entries.length === 0
                  ? "在 K8s 控制台执行操作或通过 Cowork AI 调用 MCP 工具后，记录将统一显示在此处。"
                  : "尝试切换来源过滤或清空搜索关键词。"
              }
            />
          ) : (
            <div className="space-y-2.5" data-testid="k8s-audit-list">
              {filteredEntries.map((entry) => {
                const failed = isAuditFailure(entry);
                const riskStyle = getRiskTierStyle(entry.riskTier);
                const isMcp = entry.actor === "mcp";
                const isCopied = copiedId === entry.id;

                return (
                  <article
                    key={entry.id}
                    data-testid={`k8s-audit-entry-${entry.id}`}
                    className="rounded-xl border p-3 transition-colors"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          className="shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold"
                          style={
                            isMcp
                              ? {
                                  backgroundColor: "var(--ws-cowork-soft)",
                                  color: "var(--ws-cowork)",
                                }
                              : {
                                  backgroundColor: "var(--bg-hover)",
                                  color: "var(--text-secondary)",
                                }
                          }
                        >
                          {isMcp ? "AI MCP" : "UI"}
                        </span>

                        <span
                          className="truncate font-mono text-[12px] font-semibold select-text"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {entry.toolName}
                        </span>

                        <span
                          className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            backgroundColor: riskStyle.bg,
                            color: riskStyle.fg,
                          }}
                        >
                          {entry.riskTier}
                        </span>

                        <span
                          className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            backgroundColor: failed
                              ? "var(--danger-soft)"
                              : "var(--success-soft)",
                            color: failed ? "var(--danger)" : "var(--success)",
                          }}
                        >
                          {entry.decision}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className="font-mono text-[10.5px] tabular-nums"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {entry.durationMs} ms
                        </span>
                        <IconButton
                          size="xs"
                          variant="ghost"
                          aria-label="复制审计详情"
                          data-testid={`k8s-audit-copy-${entry.id}`}
                          onClick={() => void handleCopyEntry(entry)}
                          icon={
                            isCopied ? (
                              <Check
                                className="size-3"
                                style={{ color: "var(--success)" }}
                              />
                            ) : (
                              <Copy className="size-3" />
                            )
                          }
                        />
                      </div>
                    </div>

                    {entry.argsSummary && (
                      <div
                        className="mt-1.5 rounded-lg border px-2 py-1 font-mono text-[11px] break-all select-text"
                        style={{
                          backgroundColor: "var(--bg-code)",
                          borderColor: "var(--border-hairline)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {entry.argsSummary}
                      </div>
                    )}

                    {entry.resultSummary && (
                      <p
                        className="mt-1.5 text-[11.5px] leading-relaxed break-words select-text"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {entry.resultSummary}
                      </p>
                    )}

                    {entry.errorText && (
                      <div
                        className="mt-1.5 rounded-lg px-2 py-1 font-mono text-[11px] break-all select-text"
                        style={{
                          backgroundColor: "var(--danger-soft)",
                          color: "var(--danger)",
                        }}
                      >
                        {entry.errorText}
                      </div>
                    )}

                    <div
                      className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <span className="truncate font-mono">
                        {entry.clusterId ?? "global"}
                      </span>
                      <span
                        className="shrink-0 font-mono tabular-nums"
                        title={entry.createdAt}
                      >
                        {formatAuditTime(entry.createdAt)}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

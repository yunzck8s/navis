import type { SshCommandHistoryItem } from "@navis/ipc-contract";
import {
  Check,
  Copy,
  FolderOpen,
  History,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getNavisApi } from "../../lib/navisClient";
import { parseSshError } from "../../lib/sshError";
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  IconButton,
  SegmentedControl,
} from "../ui";

export interface SshCommandHistoryPanelProps {
  hostId?: string;
  isProdHost?: boolean;
  onSendCommand: (cmd: string, mode: "fill" | "exec") => void;
  onOpenCwdInSftp?: (cwd: string) => void;
  onDiagnoseCommand?: (item: SshCommandHistoryItem) => void;
}

type StatusFilter = "all" | "ok" | "failed";

const STATUS_FILTER_OPTIONS = [
  { value: "all" as const, label: "全部" },
  { value: "ok" as const, label: "成功" },
  { value: "failed" as const, label: "失败" },
];

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function SshCommandHistoryPanel({
  hostId,
  isProdHost = false,
  onSendCommand,
  onOpenCwdInSftp,
  onDiagnoseCommand,
}: SshCommandHistoryPanelProps) {
  const [items, setItems] = useState<SshCommandHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [rerunTarget, setRerunTarget] = useState<SshCommandHistoryItem | null>(
    null,
  );
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadHistory = useCallback(async () => {
    const api = getNavisApi().ssh;
    if (!api?.listCommandHistory) {
      setItems([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await api.listCommandHistory({
        hostId,
        limit: 200,
      });
      setItems(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(parseSshError(err).message);
    } finally {
      setLoading(false);
    }
  }, [hostId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      const hasCode = item.exitCode !== null && item.exitCode !== undefined;
      if (statusFilter === "ok" && item.exitCode !== 0) return false;
      if (statusFilter === "failed" && (!hasCode || item.exitCode === 0)) {
        return false;
      }
      if (!q) return true;
      return (
        item.commandText.toLowerCase().includes(q) ||
        (item.cwd ?? "").toLowerCase().includes(q)
      );
    });
  }, [items, query, statusFilter]);

  const handleCopy = async (item: SshCommandHistoryItem) => {
    try {
      await navigator.clipboard?.writeText(item.commandText);
    } catch {
      // clipboard unavailable
    }
    setCopiedId(item.id);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedId((cur) => (cur === item.id ? null : cur));
    }, 1400);
  };

  const handleRerunClick = (item: SshCommandHistoryItem) => {
    const isFailed =
      item.exitCode !== null &&
      item.exitCode !== undefined &&
      item.exitCode !== 0;
    if (isProdHost || isFailed) {
      setRerunTarget(item);
      return;
    }
    onSendCommand(item.commandText, "exec");
  };

  return (
    <div
      data-testid="ssh-command-history-panel"
      className="flex h-full min-h-0 flex-col"
    >
      <div
        className="shrink-0 space-y-2 border-b p-2.5"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <History className="size-3.5 shrink-0" style={{ color: "var(--accent)" }} />
            <span
              className="truncate text-[12.5px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              命令历史 (OSC 633)
            </span>
          </div>
          <IconButton
            size="xs"
            variant="ghost"
            aria-label="刷新命令历史"
            loading={loading}
            onClick={() => void loadHistory()}
            icon={<RefreshCw className="size-3" />}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <SegmentedControl
            options={STATUS_FILTER_OPTIONS}
            value={statusFilter}
            onChange={setStatusFilter}
            size="sm"
            ariaLabel="按退出码筛选命令历史"
          />
          <div
            className="flex min-w-[120px] flex-1 items-center gap-1.5 rounded-lg border px-2 py-1"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <Search className="size-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
            <input
              type="text"
              aria-label="搜索命令历史"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选命令或目录…"
              className="w-full bg-transparent text-[12px] outline-none"
              style={{ color: "var(--text-primary)" }}
            />
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {error ? (
          <ErrorState
            title="命令历史加载失败"
            message={error}
            onRetry={() => void loadHistory()}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<History className="size-5" aria-hidden="true" />}
            title={items.length === 0 ? "暂无结构化命令记录" : "没有匹配的命令"}
            description="开启 Shell Integration (OSC 633) 后，终端执行的每条命令、退出码与耗时将自动记录于此。"
          />
        ) : (
          <div className="space-y-1.5" data-testid="ssh-history-list">
            {filtered.map((item) => {
              const hasCode =
                item.exitCode !== null && item.exitCode !== undefined;
              const isOk = item.exitCode === 0;
              const isFailed = hasCode && !isOk;
              const duration = formatDuration(item.durationMs);
              return (
                <div
                  key={item.id}
                  data-testid={`ssh-history-item-${item.id}`}
                  className="rounded-xl border p-2.5"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div
                      className="min-w-0 flex-1 font-mono text-[11.5px] break-all select-text"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {item.commandText}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <IconButton
                        size="xs"
                        variant="ghost"
                        aria-label="复制命令"
                        onClick={() => void handleCopy(item)}
                        icon={
                          copiedId === item.id ? (
                            <Check className="size-3" style={{ color: "var(--success)" }} />
                          ) : (
                            <Copy className="size-3" />
                          )
                        }
                      />
                      <IconButton
                        size="xs"
                        variant="ghost"
                        aria-label="填入终端"
                        onClick={() => onSendCommand(item.commandText, "fill")}
                        icon={<Terminal className="size-3" />}
                      />
                      <IconButton
                        size="xs"
                        variant="ghost"
                        aria-label="重新执行"
                        onClick={() => handleRerunClick(item)}
                        icon={<Play className="size-3" />}
                      />
                      {onDiagnoseCommand && (
                        <IconButton
                          size="xs"
                          variant="ghost"
                          aria-label="AI 诊断此命令"
                          onClick={() => onDiagnoseCommand(item)}
                          icon={
                            <Sparkles
                              className="size-3"
                              style={{ color: isFailed ? "var(--ws-cowork)" : undefined }}
                            />
                          }
                        />
                      )}
                    </div>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                    {hasCode && (
                      <span
                        className="rounded px-1.5 py-0.5 font-mono font-medium"
                        style={
                          isOk
                            ? {
                                backgroundColor: "var(--success-soft)",
                                color: "var(--success)",
                              }
                            : {
                                backgroundColor: "var(--danger-soft)",
                                color: "var(--danger)",
                              }
                        }
                      >
                        exit {item.exitCode}
                      </span>
                    )}
                    {duration && (
                      <span
                        className="font-mono tabular-nums"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {duration}
                      </span>
                    )}
                    {item.cwd && (
                      <button
                        type="button"
                        disabled={!onOpenCwdInSftp}
                        onClick={() => onOpenCwdInSftp?.(item.cwd ?? "")}
                        className="cds-ghost-btn inline-flex max-w-[180px] items-center gap-1 truncate rounded px-1 py-0.5 font-mono"
                        style={{ color: "var(--text-secondary)" }}
                        title={
                          onOpenCwdInSftp
                            ? `在 SFTP 中打开 ${item.cwd}`
                            : item.cwd
                        }
                      >
                        <FolderOpen className="size-2.5 shrink-0" />
                        <span className="truncate">{item.cwd}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={rerunTarget !== null}
        onClose={() => setRerunTarget(null)}
        tone="warning"
        title="确认重新执行历史命令"
        description={
          isProdHost
            ? "当前为 PROD 生产主机，请核对命令内容后再重新执行。"
            : "该历史命令上次以非零状态退出，确认立即在终端重新执行？"
        }
        impactNote={rerunTarget?.commandText}
        confirmLabel="确认执行"
        onConfirm={() => {
          if (rerunTarget) {
            onSendCommand(rerunTarget.commandText, "exec");
          }
          return { ok: true };
        }}
      />
    </div>
  );
}

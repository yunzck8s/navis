import type { SshProcessItem } from "@navis/ipc-contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Activity,
  Lock,
  RefreshCw,
  Search,
  Skull,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { isProdEnv } from "../../lib/opsTheme";
import { parseSshError } from "../../lib/sshError";
import { cn } from "../../lib/utils";
import { useSshStore } from "../../store/useSshStore";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  IconButton,
  Tooltip,
} from "../ui";
import { formatBytes } from "./SshSftpHelpers";

type SortCol = "cpuPercent" | "memPercent" | "pid" | "user";

export interface SshProcessManagerModalProps {
  open: boolean;
  hostId: string | null;
  onClose: () => void;
}

export function SshProcessManagerModal({
  open,
  hostId,
  onClose,
}: SshProcessManagerModalProps) {
  const host = useSshStore((s) =>
    hostId ? s.hosts.find((h) => h.id === hostId) : undefined,
  );
  const sendToCoworkDiagnosis = useSshStore((s) => s.sendToCoworkDiagnosis);
  const isProd = host ? isProdEnv(host) : false;

  const [processes, setProcesses] = useState<SshProcessItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sortCol, setSortCol] = useState<SortCol>("cpuPercent");
  const [sortAsc, setSortAsc] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [pendingSignal, setPendingSignal] = useState<{
    proc: SshProcessItem;
    signal: "SIGTERM" | "SIGKILL";
  } | null>(null);
  const [signalUseSudo, setSignalUseSudo] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  const loadProcesses = useCallback(async () => {
    if (!hostId) return;
    setLoading(true);
    setError(null);
    try {
      const list = await getNavisApi().ssh.listProcesses({ hostId });
      setProcesses(list);
    } catch (err) {
      setError(parseSshError(err).message);
    } finally {
      setLoading(false);
    }
  }, [hostId]);

  useEffect(() => {
    if (!open || !hostId) return undefined;
    void loadProcesses();
    if (!autoRefresh) return undefined;
    const timer = setInterval(() => {
      void loadProcesses();
    }, 5_000);
    return () => clearInterval(timer);
  }, [open, hostId, autoRefresh, loadProcesses]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pendingSignal) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, pendingSignal, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? processes.filter(
          (p) =>
            String(p.pid).includes(q) ||
            p.user.toLowerCase().includes(q) ||
            p.command.toLowerCase().includes(q),
        )
      : processes;
    const mult = sortAsc ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortCol === "user") return a.user.localeCompare(b.user) * mult;
      return (a[sortCol] - b[sortCol]) * mult;
    });
  }, [processes, query, sortCol, sortAsc]);

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 34,
    overscan: 8,
    initialRect: { width: 880, height: 420 },
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const renderedRows =
    virtualRows.length > 0
      ? virtualRows
      : filtered.slice(0, 60).map((_, idx) => ({
          index: idx,
          start: idx * 34,
          size: 34,
        }));

  const toggleSort = (col: SortCol) => {
    if (sortCol === col) setSortAsc((v) => !v);
    else {
      setSortCol(col);
      setSortAsc(col === "user" || col === "pid");
    }
  };

  if (!open || !hostId || typeof document === "undefined") {
    return null;
  }

  const isKillProd = Boolean(
    pendingSignal && pendingSignal.signal === "SIGKILL" && isProd,
  );

  return createPortal(
    <>
      <div
        className="cds-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !pendingSignal) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="远端进程管理器"
          data-testid="ssh-process-manager-modal"
          className="cds-dialog-panel flex h-[80vh] w-full max-w-[960px] flex-col overflow-hidden rounded-2xl border"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-default)",
            boxShadow: "var(--shadow-modal)",
          }}
        >
          {/* Header */}
          <div
            className="flex items-center justify-between gap-3 border-b px-5 py-3"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center gap-2.5">
              <div
                className="flex size-8 items-center justify-center rounded-xl"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                <Activity className="size-4" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2
                    className="text-[14px] font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    进程管理器 · {host?.title ?? hostId}
                  </h2>
                  {isProd && (
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                      style={{
                        backgroundColor: "var(--danger-soft)",
                        color: "var(--danger)",
                      }}
                    >
                      PROD
                    </span>
                  )}
                </div>
                <p
                  className="text-[11.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  共 {filtered.length} 个进程 · PID ≤ 1 系统核心进程受强制锁定保护
                </p>
              </div>
            </div>
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="关闭进程管理器"
              onClick={onClose}
              icon={<X className="size-4" />}
            />
          </div>

          {/* Search & Refresh Controls */}
          <div
            className="flex items-center justify-between gap-2 border-b px-5 py-2"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="relative max-w-sm flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="按 PID、用户或命令行搜索…"
                aria-label="搜索进程"
                className="h-7 w-full rounded-lg border pr-3 pl-8 font-mono text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
            </div>

            <div className="flex items-center gap-2 text-[11.5px]">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                  className="size-3.5 accent-[var(--accent)]"
                />
                <span style={{ color: "var(--text-secondary)" }}>
                  自动刷新 (5s)
                </span>
              </label>
              <Button
                variant="secondary"
                size="xs"
                loading={loading}
                leftIcon={<RefreshCw className="size-3" />}
                onClick={() => void loadProcesses()}
              >
                刷新
              </Button>
            </div>
          </div>

          {/* Table Header */}
          <div
            className="grid shrink-0 items-center border-b px-4 py-1.5 text-[11px] font-medium select-none"
            style={{
              gridTemplateColumns:
                "74px 92px 62px 66px 86px 76px minmax(180px, 1fr) 156px",
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
              color: "var(--text-muted)",
            }}
          >
            <button
              type="button"
              onClick={() => toggleSort("pid")}
              className="cursor-pointer text-left hover:text-[var(--text-primary)]"
            >
              PID
            </button>
            <button
              type="button"
              onClick={() => toggleSort("user")}
              className="cursor-pointer text-left hover:text-[var(--text-primary)]"
            >
              USER
            </button>
            <span>STAT</span>
            <button
              type="button"
              onClick={() => toggleSort("cpuPercent")}
              className="cursor-pointer text-left hover:text-[var(--text-primary)]"
            >
              CPU%
            </button>
            <button
              type="button"
              onClick={() => toggleSort("memPercent")}
              className="cursor-pointer text-left hover:text-[var(--text-primary)]"
            >
              MEM
            </button>
            <span>START</span>
            <span>CMD</span>
            <span className="text-right">操作</span>
          </div>

          {/* Virtualized Body */}
          {error ? (
            <ErrorState
              title="获取远端进程列表失败"
              message={error}
              onRetry={() => void loadProcesses()}
              className="flex-1"
            />
          ) : filtered.length === 0 ? (
            <EmptyState title="未找到匹配进程" className="flex-1" />
          ) : (
            <div
              ref={scrollRef}
              className="min-h-0 flex-1 overflow-y-auto"
              style={{ backgroundColor: "var(--bg-canvas)" }}
            >
              <div
                className="relative w-full"
                style={{
                  height: `${Math.max(rowVirtualizer.getTotalSize(), renderedRows.length * 34)}px`,
                }}
              >
                {renderedRows.map((vRow) => {
                  const proc = filtered[vRow.index];
                  if (!proc) return null;
                  const isLocked = proc.pid <= 1;

                  return (
                    <div
                      key={proc.pid}
                      data-testid={`process-row-${proc.pid}`}
                      className="navis-row-hover absolute top-0 left-0 grid w-full items-center border-b px-4 font-mono text-[11.5px]"
                      style={{
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                        gridTemplateColumns:
                          "74px 92px 62px 66px 86px 76px minmax(180px, 1fr) 156px",
                        borderColor: "var(--border-hairline)",
                      }}
                    >
                      <span
                        className="flex items-center gap-1 tabular-nums"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {isLocked && (
                          <Lock
                            className="size-3 shrink-0"
                            style={{ color: "var(--warning)" }}
                          />
                        )}
                        {proc.pid}
                      </span>
                      <span
                        className="truncate pr-2"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {proc.user}
                      </span>
                      <span style={{ color: "var(--text-muted)" }}>
                        {proc.stat || "—"}
                      </span>
                      <span
                        className="tabular-nums"
                        style={{
                          color:
                            proc.cpuPercent >= 80
                              ? "var(--danger)"
                              : "var(--text-primary)",
                        }}
                      >
                        {proc.cpuPercent.toFixed(1)}%
                      </span>
                      <span
                        className="tabular-nums"
                        style={{ color: "var(--text-secondary)" }}
                        title={`${proc.memPercent.toFixed(1)}%`}
                      >
                        {formatBytes(proc.rssBytes)}
                      </span>
                      <span
                        className="truncate"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {proc.startTime || "—"}
                      </span>
                      <span
                        className="truncate pr-2"
                        style={{ color: "var(--text-primary)" }}
                        title={proc.command}
                      >
                        {proc.command}
                      </span>
                      <div className="flex items-center justify-end gap-1">
                        <Tooltip
                          content={
                            isLocked
                              ? "PID <= 1 系统核心进程受保护，禁止终止"
                              : "发送 SIGTERM 优雅退出"
                          }
                        >
                          <button
                            type="button"
                            disabled={isLocked}
                            onClick={() => {
                              setSignalUseSudo(false);
                              setPendingSignal({ proc, signal: "SIGTERM" });
                            }}
                            data-testid={`process-term-${proc.pid}`}
                            className={cn(
                              "cds-ghost-btn inline-flex h-5 cursor-pointer items-center gap-0.5 rounded border px-1.5 text-[10px]",
                              isLocked && "cursor-not-allowed opacity-40",
                            )}
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <Square className="size-2.5" />
                            <span>TERM</span>
                          </button>
                        </Tooltip>

                        <Tooltip
                          content={
                            isLocked
                              ? "PID <= 1 系统核心进程受保护，禁止强杀"
                              : "发送 SIGKILL 强制结束进程"
                          }
                        >
                          <button
                            type="button"
                            disabled={isLocked}
                            onClick={() => {
                              setSignalUseSudo(false);
                              setPendingSignal({ proc, signal: "SIGKILL" });
                            }}
                            data-testid={`process-kill-${proc.pid}`}
                            className={cn(
                              "cds-btn-danger-ghost inline-flex h-5 cursor-pointer items-center gap-0.5 rounded border px-1.5 text-[10px]",
                              isLocked && "cursor-not-allowed opacity-40",
                            )}
                            style={{
                              borderColor:
                                "color-mix(in srgb, var(--danger) 30%, transparent)",
                            }}
                          >
                            <Skull className="size-2.5" />
                            <span>KILL</span>
                          </button>
                        </Tooltip>

                        <IconButton
                          size="xs"
                          variant="ghost"
                          aria-label={`AI 诊断进程 ${proc.pid}`}
                          title="AI 诊断该进程"
                          onClick={() => {
                            void sendToCoworkDiagnosis({
                              hostId,
                              hostAlias: host?.title ?? hostId,
                              hostAddr: host
                                ? `${host.host}:${host.port}`
                                : undefined,
                              envTag: host?.envTag,
                              processContext: proc,
                              triggerSource: "process_row",
                              includeMetricsSnapshot: true,
                            });
                            onClose();
                          }}
                          icon={<Sparkles className="size-3" />}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Signal Confirmation (L1 SIGTERM / L2 SIGKILL / L3 PROD SIGKILL confirmPhrase) */}
      <ConfirmDialog
        open={pendingSignal !== null}
        onClose={() => setPendingSignal(null)}
        onConfirm={async () => {
          if (!pendingSignal) return;
          try {
            await getNavisApi().ssh.signalProcess({
              hostId,
              pid: pendingSignal.proc.pid,
              signal: pendingSignal.signal,
              useSudo: signalUseSudo,
            });
            navisToast.success(`已发送 ${pendingSignal.signal}`, {
              id: `navis:ssh:signal:${hostId}:${pendingSignal.proc.pid}`,
              description: `PID ${pendingSignal.proc.pid} (${pendingSignal.proc.command.slice(0, 48)})`,
            });
            void loadProcesses();
            return { ok: true };
          } catch (err) {
            return { ok: false, error: parseSshError(err).message };
          }
        }}
        tone={pendingSignal?.signal === "SIGKILL" ? "danger" : "warning"}
        title={
          isKillProd
            ? `高危强杀生产进程 (SIGKILL PID ${pendingSignal?.proc.pid})`
            : `确认发送 ${pendingSignal?.signal ?? "SIGTERM"}`
        }
        description={
          pendingSignal
            ? `目标进程：PID ${pendingSignal.proc.pid} (${pendingSignal.proc.user}) — ${pendingSignal.proc.command}`
            : undefined
        }
        checkboxes={[
          {
            id: "ssh-signal-sudo",
            label: "使用 sudo 提权发送信号",
            checked: signalUseSudo,
            onChange: setSignalUseSudo,
          },
        ]}
        confirmPhrase={
          isKillProd ? String(pendingSignal?.proc.pid ?? "") : undefined
        }
        confirmLabel={`确认发送 ${pendingSignal?.signal ?? ""}`}
      />
    </>,
    document.body,
  );
}

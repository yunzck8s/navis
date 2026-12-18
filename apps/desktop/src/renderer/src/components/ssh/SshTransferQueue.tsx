import type {
  SshTransferConflictPolicy,
  SshTransferJob,
} from "@navis/ipc-contract";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  Pause,
  Play,
  RotateCw,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { parseSshError } from "../../lib/sshError";
import {
  type SshTransferConflictEvent,
  sshWsClient,
} from "../../lib/sshWsClient";
import { Button, EmptyState, IconButton } from "../ui";
import { formatBps, formatBytes } from "./SshSftpHelpers";

const CONFLICT_POLICY_KEY = "navis.ssh.sftpConflictPolicy";

type TransferFilter = "all" | "upload" | "download" | "active" | "completed";

const FILTER_OPTIONS: ReadonlyArray<{ id: TransferFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "upload", label: "上传" },
  { id: "download", label: "下载" },
  { id: "active", label: "进行中" },
  { id: "completed", label: "已完成" },
];

function readPolicy(): SshTransferConflictPolicy {
  try {
    const val = window.localStorage?.getItem(CONFLICT_POLICY_KEY);
    if (
      val === "ask" ||
      val === "overwrite" ||
      val === "skip" ||
      val === "rename"
    ) {
      return val;
    }
  } catch {
    // ignore
  }
  return "ask";
}

export interface SshTransferQueueProps {
  hostId?: string;
}

export function SshTransferQueue({ hostId }: SshTransferQueueProps) {
  const [jobs, setJobs] = useState<SshTransferJob[]>([]);
  const [filter, setFilter] = useState<TransferFilter>("all");
  const [policy, setPolicy] = useState<SshTransferConflictPolicy>(readPolicy);
  const [conflicts, setConflicts] = useState<SshTransferConflictEvent[]>([]);
  const [applyAllConflict, setApplyAllConflict] = useState(false);

  const loadJobs = useCallback(async () => {
    try {
      const list = await getNavisApi().ssh.sftpListTransfers(
        hostId ? { hostId } : undefined,
      );
      setJobs(list);
    } catch {
      // ignore initial list failure
    }
  }, [hostId]);

  useEffect(() => {
    void loadJobs();
    const sub = sshWsClient.subscribeTransfers(hostId, {
      onProgress: (ev) => {
        setJobs((prev) => {
          const prevJob = prev.find((j) => j.id === ev.jobId);
          if (!prevJob) {
            void loadJobs();
            return prev;
          }
          const next = prev.map((j) =>
            j.id === ev.jobId
              ? {
                  ...j,
                  status: ev.status,
                  bytesDone: ev.bytesDone,
                  bytesTotal: ev.bytesTotal,
                  speedBps: ev.speedBps,
                  currentFile: ev.currentFile ?? j.currentFile,
                }
              : j,
          );
          // Scenario 11: emit summarized terminal toast only when a job finishes/fails (never per-chunk)
          if (prevJob.status !== ev.status) {
            const batchId = `navis:sftp:batch:${hostId ?? prevJob.hostId}`;
            if (ev.status === "completed") {
              const targetLocal = prevJob.localPath;
              navisToast.success(
                prevJob.direction === "download"
                  ? "SFTP 下载已完成"
                  : "SFTP 上传已完成",
                {
                  id: batchId,
                  description: prevJob.currentFile || prevJob.remotePath,
                  duration: 3500,
                  action:
                    prevJob.direction === "download" && targetLocal
                      ? {
                          label: "在文件夹中显示",
                          onClick: () =>
                            void getNavisApi().window.openPath({
                              path: targetLocal,
                              revealInFolder: true,
                            }),
                        }
                      : undefined,
                },
              );
            } else if (ev.status === "failed") {
              navisToast.error(
                prevJob.direction === "download"
                  ? "SFTP 下载失败"
                  : "SFTP 上传失败",
                {
                  id: batchId,
                  description:
                    prevJob.errorText ||
                    prevJob.currentFile ||
                    prevJob.remotePath,
                },
              );
            }
          }
          return next;
        });
      },
      onConflict: (ev) => {
        setConflicts((prev) =>
          prev.some((c) => c.conflictId === ev.conflictId)
            ? prev
            : [...prev, ev],
        );
      },
    });
    return () => sub.unsubscribe();
  }, [hostId, loadJobs]);

  const handlePolicyChange = (next: SshTransferConflictPolicy) => {
    setPolicy(next);
    try {
      window.localStorage?.setItem(CONFLICT_POLICY_KEY, next);
    } catch {
      // ignore
    }
  };

  const handleControl = async (
    jobId: string,
    action: "pause" | "resume" | "cancel" | "retry" | "remove",
  ) => {
    try {
      const res = await getNavisApi().ssh.sftpControlTransfer({
        jobId,
        action,
      });
      if (action === "remove") {
        setJobs((prev) => prev.filter((j) => j.id !== jobId));
      } else if (res.job) {
        const updated = res.job;
        setJobs((prev) => prev.map((j) => (j.id === jobId ? updated : j)));
      } else {
        void loadJobs();
      }
    } catch (err) {
      navisToast.error("控制传输任务失败", {
        id: `navis:sftp:transfer:${jobId}`,
        description: parseSshError(err).message,
      });
    }
  };

  const handleDecideConflict = (
    conflict: SshTransferConflictEvent,
    decision: "overwrite" | "skip" | "rename" | "cancel",
  ) => {
    sshWsClient.decideSftpConflict(
      conflict.conflictId,
      decision,
      applyAllConflict,
    );
    setConflicts((prev) =>
      prev.filter((c) => c.conflictId !== conflict.conflictId),
    );
    setApplyAllConflict(false);
  };

  const counts = useMemo(() => {
    let upload = 0;
    let download = 0;
    let active = 0;
    let completed = 0;
    for (const j of jobs) {
      if (j.direction === "upload") upload += 1;
      if (j.direction === "download") download += 1;
      if (
        j.status === "queued" ||
        j.status === "running" ||
        j.status === "paused" ||
        j.status === "conflict"
      ) {
        active += 1;
      }
      if (j.status === "completed") completed += 1;
    }
    return { all: jobs.length, upload, download, active, completed };
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    return jobs.filter((j) => {
      if (filter === "upload") return j.direction === "upload";
      if (filter === "download") return j.direction === "download";
      if (filter === "active") {
        return (
          j.status === "queued" ||
          j.status === "running" ||
          j.status === "paused" ||
          j.status === "conflict"
        );
      }
      if (filter === "completed") return j.status === "completed";
      return true;
    });
  }, [jobs, filter]);

  const activeConflict = conflicts[0] ?? null;

  return (
    <div
      data-testid="ssh-transfer-queue"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Filters & Default Conflict Policy */}
      <div
        className="space-y-2 border-b px-2.5 py-2"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex flex-wrap items-center gap-1">
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium"
                style={{
                  backgroundColor: active
                    ? "var(--bg-active)"
                    : "transparent",
                  color: active
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                }}
              >
                <span>{opt.label}</span>
                <span
                  className="font-mono text-[10px] tabular-nums"
                  style={{ color: "var(--text-muted)" }}
                >
                  {counts[opt.id]}
                </span>
              </button>
            );
          })}
        </div>

        <label className="flex items-center justify-between gap-2 text-[11px]">
          <span style={{ color: "var(--text-muted)" }}>默认冲突策略</span>
          <select
            value={policy}
            onChange={(e) =>
              handlePolicyChange(e.target.value as SshTransferConflictPolicy)
            }
            aria-label="默认冲突策略"
            className="rounded-md border px-2 py-0.5 text-[11px] outline-none"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <option value="ask">每次询问</option>
            <option value="overwrite">自动覆盖</option>
            <option value="skip">自动跳过</option>
            <option value="rename">自动重命名</option>
          </select>
        </label>
      </div>

      {/* Interactive Conflict Resolution Banner */}
      {activeConflict && (
        <div
          data-testid="sftp-transfer-conflict-card"
          className="space-y-2 border-b p-2.5 text-[11.5px]"
          style={{
            backgroundColor: "var(--warning-soft)",
            borderColor: "color-mix(in srgb, var(--warning) 30%, transparent)",
          }}
        >
          <div
            className="flex items-center gap-1.5 font-semibold"
            style={{ color: "var(--warning)" }}
          >
            <AlertTriangle className="size-3.5 shrink-0" />
            <span>目标文件已存在冲突</span>
          </div>
          <div
            className="truncate font-mono text-[11px]"
            style={{ color: "var(--text-primary)" }}
            title={activeConflict.path}
          >
            {activeConflict.path}
          </div>
          <div className="font-mono text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
            现有 {formatBytes(activeConflict.existingSize)} → 新文件{" "}
            {formatBytes(activeConflict.incomingSize)}
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px]">
            <input
              type="checkbox"
              checked={applyAllConflict}
              onChange={(e) => setApplyAllConflict(e.target.checked)}
              className="size-3 accent-[var(--accent)]"
            />
            <span style={{ color: "var(--text-primary)" }}>
              后续同类冲突均按此处理
            </span>
          </label>
          <div className="flex flex-wrap items-center gap-1">
            <Button
              variant="danger"
              size="xs"
              onClick={() => handleDecideConflict(activeConflict, "overwrite")}
            >
              覆盖
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => handleDecideConflict(activeConflict, "rename")}
            >
              重命名
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => handleDecideConflict(activeConflict, "skip")}
            >
              跳过
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => handleDecideConflict(activeConflict, "cancel")}
            >
              取消
            </Button>
          </div>
        </div>
      )}

      {/* Jobs List */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
        {filteredJobs.length === 0 ? (
          <EmptyState
            icon={<ArrowRightLeft className="size-5" />}
            title="暂无传输任务"
            description="在左侧 SFTP 面板拖拽上传、下载或跨机直传后，实时速率与断点续传状态将显示于此。"
            className="py-10"
          />
        ) : (
          filteredJobs.map((job) => {
            const pct =
              job.bytesTotal > 0
                ? Math.min(100, Math.round((job.bytesDone / job.bytesTotal) * 100))
                : job.status === "completed"
                  ? 100
                  : 0;
            const barColor =
              job.status === "completed"
                ? "var(--success)"
                : job.status === "failed" || job.status === "cancelled"
                  ? "var(--danger)"
                  : job.status === "paused" || job.status === "conflict"
                    ? "var(--warning)"
                    : "var(--accent)";

            return (
              <div
                key={job.id}
                data-testid={`transfer-job-${job.id}`}
                className="space-y-1.5 rounded-xl border p-2.5 text-[11.5px]"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {job.direction === "upload" ? (
                      <ArrowUp
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                    ) : job.direction === "download" ? (
                      <ArrowDown
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--success)" }}
                      />
                    ) : (
                      <ArrowRightLeft
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--ws-cowork)" }}
                      />
                    )}
                    <span
                      className="truncate font-mono font-medium"
                      style={{ color: "var(--text-primary)" }}
                      title={job.remotePath}
                    >
                      {job.currentFile ||
                        job.remotePath.split("/").pop() ||
                        job.remotePath}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {job.status === "running" && (
                      <IconButton
                        size="xs"
                        variant="ghost"
                        aria-label="暂停传输"
                        onClick={() => void handleControl(job.id, "pause")}
                        icon={<Pause className="size-3" />}
                      />
                    )}
                    {job.status === "paused" && (
                      <IconButton
                        size="xs"
                        variant="ghost"
                        aria-label="继续传输"
                        onClick={() => void handleControl(job.id, "resume")}
                        icon={<Play className="size-3" />}
                      />
                    )}
                    {(job.status === "failed" || job.status === "cancelled") && (
                      <IconButton
                        size="xs"
                        variant="ghost"
                        aria-label="重试传输"
                        onClick={() => void handleControl(job.id, "retry")}
                        icon={<RotateCw className="size-3" />}
                      />
                    )}
                    {(job.status === "running" ||
                      job.status === "queued" ||
                      job.status === "paused") && (
                      <IconButton
                        size="xs"
                        variant="danger-ghost"
                        aria-label="取消传输"
                        onClick={() => void handleControl(job.id, "cancel")}
                        icon={<X className="size-3" />}
                      />
                    )}
                    {(job.status === "completed" ||
                      job.status === "failed" ||
                      job.status === "cancelled") && (
                      <IconButton
                        size="xs"
                        variant="ghost"
                        aria-label="清除记录"
                        onClick={() => void handleControl(job.id, "remove")}
                        icon={<Trash2 className="size-3" />}
                      />
                    )}
                  </div>
                </div>

                {/* Progress Bar */}
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: "var(--bg-hover)" }}
                >
                  <div
                    className="h-full rounded-full transition-[width] duration-150"
                    style={{ width: `${pct}%`, backgroundColor: barColor }}
                  />
                </div>

                <div
                  className="flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums"
                  style={{ color: "var(--text-muted)" }}
                >
                  <span>
                    {formatBytes(job.bytesDone)} / {formatBytes(job.bytesTotal)}{" "}
                    ({pct}%)
                  </span>
                  <span>
                    {job.status === "running"
                      ? formatBps(job.speedBps)
                      : job.status}
                  </span>
                </div>

                {job.errorText && (
                  <div
                    className="truncate text-[11px]"
                    style={{ color: "var(--danger)" }}
                    title={job.errorText}
                  >
                    {job.errorText}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

import type {
  K8sCompactItem,
  K8sRolloutRevision,
} from "@navis/ipc-contract";
import {
  Clock,
  HardDrive,
  History,
  Link2,
  RotateCcw,
  Shield,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getNavisApi } from "../../../lib/navisClient";
import { formatFullTime } from "../../../lib/utils";
import { type K8sResourceRef, useK8sStore } from "../../../store/useK8sStore";
import { Accordion, Button, ConfirmDialog } from "../../ui";
import { isRbacVerbAllowed } from "../ResourceActionMenu";
import {
  asBoolean,
  asNumber,
  asRecord,
  asRecordArray,
  asString,
  describeCronSchedule,
  extractEnvInfo,
  extractPodSpecData,
  formatDurationBetween,
  formatProbeSummary,
  formatSelectorPills,
} from "./detailHelpers";

export interface WorkloadDetailSectionProps {
  clusterId: string;
  item: K8sCompactItem;
  onDrillInto: (ref: K8sResourceRef) => void;
  onActionComplete?: () => void;
}

export function WorkloadDetailSection({
  clusterId,
  item,
  onDrillInto,
  onActionComplete,
}: WorkloadDetailSectionProps) {
  const capabilities = useK8sStore((s) => s.capabilitiesByCluster[clusterId]);
  const executeResourceAction = useK8sStore((s) => s.executeResourceAction);
  const clusters = useK8sStore((s) => s.clusters);
  const cluster = clusters.find((c) => c.id === clusterId);
  const clusterLabel = cluster?.alias || cluster?.name || clusterId;

  const kindLower = item.kind.toLowerCase();
  const isDeployment = kindLower === "deployment";
  const isStatefulSet = kindLower === "statefulset";
  const isDaemonSet = kindLower === "daemonset";
  const isReplicaSet = kindLower === "replicaset";
  const isJob = kindLower === "job";
  const isCronJob = kindLower === "cronjob";

  const supportsReplicaSummary =
    isDeployment || isStatefulSet || isDaemonSet || isReplicaSet;
  const supportsRolloutHistory = isDeployment || isStatefulSet || isDaemonSet;

  const rawObj = (item.raw ?? {}) as Record<string, unknown>;
  const spec = asRecord(rawObj.spec) ?? {};
  const statusObj = asRecord(rawObj.status) ?? {};
  const summary = (item.summary ?? {}) as Record<string, unknown>;

  const [revisions, setRevisions] = useState<K8sRolloutRevision[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [rollbackTarget, setRollbackTarget] =
    useState<K8sRolloutRevision | null>(null);

  const canRollback =
    isRbacVerbAllowed(capabilities, item.gvr, "patch") ||
    isRbacVerbAllowed(capabilities, item.gvr, "update");

  const fetchRolloutHistory = useCallback(async () => {
    if (!supportsRolloutHistory || !item.namespace) return;
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.getRolloutHistory) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await k8sApi.getRolloutHistory({
        clusterId,
        gvr: item.gvr,
        namespace: item.namespace,
        name: item.name,
      });
      setRevisions(res?.revisions ?? []);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : String(err));
      setRevisions([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [clusterId, item.gvr, item.name, item.namespace, supportsRolloutHistory]);

  useEffect(() => {
    void fetchRolloutHistory();
  }, [fetchRolloutHistory, item.resourceVersion]);

  // Replica counters
  const replicaStats = useMemo(() => {
    if (isDaemonSet) {
      const desired =
        asNumber(statusObj.desiredNumberScheduled) ??
        asNumber(summary.desired) ??
        0;
      const current =
        asNumber(statusObj.currentNumberScheduled) ??
        asNumber(summary.current) ??
        0;
      const ready =
        asNumber(statusObj.numberReady) ?? asNumber(summary.readyCount) ?? 0;
      const updated =
        asNumber(statusObj.updatedNumberScheduled) ??
        asNumber(summary.updated) ??
        0;
      const available =
        asNumber(statusObj.numberAvailable) ??
        asNumber(summary.available) ??
        0;
      return { desired, current, ready, updated, available };
    }
    const desired =
      asNumber(spec.replicas) ??
      asNumber(summary.replicas) ??
      asNumber(summary.desired) ??
      0;
    const current =
      asNumber(statusObj.currentReplicas) ??
      asNumber(statusObj.replicas) ??
      asNumber(summary.current) ??
      0;
    const ready =
      asNumber(statusObj.readyReplicas) ?? asNumber(summary.readyCount) ?? 0;
    const updated =
      asNumber(statusObj.updatedReplicas) ?? asNumber(summary.updated) ?? 0;
    const available =
      asNumber(statusObj.availableReplicas) ??
      asNumber(summary.available) ??
      ready;
    return { desired, current, ready, updated, available };
  }, [isDaemonSet, spec.replicas, statusObj, summary]);

  const readyRatio =
    replicaStats.desired > 0
      ? Math.min(100, Math.round((replicaStats.ready / replicaStats.desired) * 100))
      : replicaStats.ready > 0
        ? 100
        : 0;

  // UpdateStrategy & StatefulSet specifics
  const strategyInfo = useMemo(() => {
    if (isDeployment) {
      const st = asRecord(spec.strategy);
      const ru = asRecord(st?.rollingUpdate);
      return {
        type: asString(st?.type) ?? "RollingUpdate",
        maxSurge:
          ru?.maxSurge !== undefined ? String(ru.maxSurge) : undefined,
        maxUnavailable:
          ru?.maxUnavailable !== undefined
            ? String(ru.maxUnavailable)
            : undefined,
        revisionHistoryLimit: asNumber(spec.revisionHistoryLimit),
      };
    }
    if (isStatefulSet) {
      const st = asRecord(spec.updateStrategy);
      const ru = asRecord(st?.rollingUpdate);
      return {
        type: asString(st?.type) ?? "RollingUpdate",
        partition:
          ru?.partition !== undefined ? String(ru.partition) : undefined,
        maxUnavailable:
          ru?.maxUnavailable !== undefined
            ? String(ru.maxUnavailable)
            : undefined,
        podManagementPolicy: asString(spec.podManagementPolicy) ?? "OrderedReady",
        serviceName: asString(spec.serviceName),
        revisionHistoryLimit: asNumber(spec.revisionHistoryLimit),
      };
    }
    if (isDaemonSet) {
      const st = asRecord(spec.updateStrategy);
      const ru = asRecord(st?.rollingUpdate);
      return {
        type: asString(st?.type) ?? "RollingUpdate",
        maxUnavailable:
          ru?.maxUnavailable !== undefined
            ? String(ru.maxUnavailable)
            : undefined,
        maxSurge:
          ru?.maxSurge !== undefined ? String(ru.maxSurge) : undefined,
        revisionHistoryLimit: asNumber(spec.revisionHistoryLimit),
      };
    }
    return null;
  }, [isDaemonSet, isDeployment, isStatefulSet, spec]);

  const selectorPills = useMemo(
    () => formatSelectorPills(spec.selector),
    [spec.selector],
  );

  // Pod Template extraction
  const podTemplateSpec = useMemo(() => {
    if (isCronJob) {
      const jt = asRecord(spec.jobTemplate);
      const jSpec = asRecord(jt?.spec);
      const tpl = asRecord(jSpec?.template);
      return asRecord(tpl?.spec);
    }
    const tpl = asRecord(spec.template);
    return asRecord(tpl?.spec);
  }, [isCronJob, spec]);

  const podData = useMemo(
    () => extractPodSpecData(podTemplateSpec),
    [podTemplateSpec],
  );

  const allTemplateContainers = [
    ...podData.initContainers.map((c) => ({ c, isInit: true })),
    ...podData.containers.map((c) => ({ c, isInit: false })),
  ];

  // VolumeClaimTemplates for StatefulSet
  const volumeClaimTemplates = useMemo(
    () => (isStatefulSet ? asRecordArray(spec.volumeClaimTemplates) : []),
    [isStatefulSet, spec.volumeClaimTemplates],
  );

  // Job / CronJob specifics
  const cronSchedule = asString(spec.schedule);
  const cronSuspend = asBoolean(spec.suspend) ?? false;
  const cronConcurrency = asString(spec.concurrencyPolicy) ?? "Allow";
  const cronLastSchedule = asString(statusObj.lastScheduleTime);
  const cronLastSuccess = asString(statusObj.lastSuccessfulTime);
  const cronActiveCount = Array.isArray(statusObj.active)
    ? statusObj.active.length
    : 0;

  const jobCompletions = asNumber(spec.completions);
  const jobParallelism = asNumber(spec.parallelism);
  const jobBackoffLimit = asNumber(spec.backoffLimit);
  const jobActive = asNumber(statusObj.active) ?? 0;
  const jobSucceeded = asNumber(statusObj.succeeded) ?? 0;
  const jobFailed = asNumber(statusObj.failed) ?? 0;
  const jobStartTime = asString(statusObj.startTime);
  const jobCompletionTime = asString(statusObj.completionTime);
  const jobDuration = formatDurationBetween(jobStartTime, jobCompletionTime);

  const handleConfirmRollback = async () => {
    if (!rollbackTarget) return { ok: false, error: "未选择回滚版本" };
    const res = await executeResourceAction(
      {
        clusterId,
        action: "rollout_undo",
        gvr: item.gvr,
        name: item.name,
        namespace: item.namespace,
        revision: rollbackTarget.revision,
      },
      { uid: item.uid, kind: item.kind },
    );
    if (!res.ok) {
      return {
        ok: false,
        error: res.message || res.parsedError?.message || "回滚版本失败",
      };
    }
    onActionComplete?.();
    await fetchRolloutHistory();
    return { ok: true };
  };

  return (
    <div className="space-y-3">
      {/* Replica & Health Summary Bar */}
      {supportsReplicaSummary && (
        <Accordion title="副本与更新策略" defaultOpen>
          <div className="space-y-3 pt-1">
            {/* Progress Bar */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                <span style={{ color: "var(--text-secondary)" }}>
                  就绪进度
                </span>
                <span
                  className="font-mono font-semibold tabular-nums"
                  style={{
                    color:
                      replicaStats.ready >= replicaStats.desired &&
                      replicaStats.desired > 0
                        ? "var(--success)"
                        : replicaStats.ready > 0
                          ? "var(--warning)"
                          : "var(--text-muted)",
                  }}
                >
                  {replicaStats.ready} / {replicaStats.desired} ({readyRatio}%)
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: "var(--bg-active)" }}
              >
                <div
                  className="h-full rounded-full transition-[width]"
                  style={{
                    width: `${readyRatio}%`,
                    backgroundColor:
                      replicaStats.ready >= replicaStats.desired &&
                      replicaStats.desired > 0
                        ? "var(--success)"
                        : "var(--warning)",
                  }}
                />
              </div>
            </div>

            {/* 5 Counters */}
            <div className="grid grid-cols-5 gap-1.5">
              {[
                { label: "Desired", val: replicaStats.desired },
                { label: "Current", val: replicaStats.current },
                { label: "Ready", val: replicaStats.ready },
                { label: "Updated", val: replicaStats.updated },
                { label: "Available", val: replicaStats.available },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-lg border px-2 py-1.5 text-center"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div
                    className="text-[10px] uppercase"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {stat.label}
                  </div>
                  <div
                    className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {stat.val}
                  </div>
                </div>
              ))}
            </div>

            {/* UpdateStrategy + StatefulSet serviceName */}
            {strategyInfo && (
              <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 text-[12px]">
                <dt style={{ color: "var(--text-muted)" }}>UpdateStrategy</dt>
                <dd className="flex flex-wrap items-center gap-1.5 font-mono">
                  <span
                    className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {strategyInfo.type}
                  </span>
                  {"partition" in strategyInfo &&
                    strategyInfo.partition !== undefined && (
                      <span
                        className="text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        partition={strategyInfo.partition}
                      </span>
                    )}
                  {"maxSurge" in strategyInfo &&
                    strategyInfo.maxSurge !== undefined && (
                      <span
                        className="text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        maxSurge={strategyInfo.maxSurge}
                      </span>
                    )}
                  {strategyInfo.maxUnavailable !== undefined && (
                    <span
                      className="text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      maxUnavailable={strategyInfo.maxUnavailable}
                    </span>
                  )}
                </dd>

                {"podManagementPolicy" in strategyInfo &&
                  strategyInfo.podManagementPolicy && (
                    <>
                      <dt style={{ color: "var(--text-muted)" }}>
                        Pod Management
                      </dt>
                      <dd className="font-mono text-[11.5px]">
                        {strategyInfo.podManagementPolicy}
                      </dd>
                    </>
                  )}

                {"serviceName" in strategyInfo && strategyInfo.serviceName && (
                  <>
                    <dt style={{ color: "var(--text-muted)" }}>
                      Headless Service
                    </dt>
                    <dd>
                      <button
                        type="button"
                        onClick={() =>
                          onDrillInto({
                            clusterId,
                            gvr: "v1/services",
                            name: strategyInfo.serviceName!,
                            namespace: item.namespace,
                            kind: "Service",
                          })
                        }
                        className="inline-flex items-center gap-1 font-mono text-[12px] hover:underline"
                        style={{ color: "var(--accent)" }}
                      >
                        <Link2 className="size-3" />
                        <span>{strategyInfo.serviceName}</span>
                      </button>
                    </dd>
                  </>
                )}
              </dl>
            )}

            {/* Selector Pills */}
            {selectorPills.length > 0 && (
              <div>
                <div
                  className="mb-1 text-[10.5px] font-semibold uppercase"
                  style={{ color: "var(--text-muted)" }}
                >
                  Selector
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectorPills.map((p) => (
                    <span
                      key={p.raw}
                      className="rounded-md px-2 py-0.5 font-mono text-[11px] select-text"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {p.raw}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Accordion>
      )}

      {/* CronJob / Job Card */}
      {(isCronJob || isJob) && (
        <Accordion
          title={isCronJob ? "CronJob 调度配置" : "Job 执行状态"}
          icon={<Clock className="size-3.5" />}
          defaultOpen
        >
          <div className="space-y-2.5 pt-1 text-[12px]">
            {isCronJob && (
              <dl className="grid grid-cols-[135px_1fr] gap-x-3 gap-y-1.5">
                <dt style={{ color: "var(--text-muted)" }}>Schedule</dt>
                <dd className="flex flex-wrap items-center gap-2">
                  <code
                    className="rounded px-1.5 py-0.5 font-mono text-[11.5px] font-semibold"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {cronSchedule || "—"}
                  </code>
                  {cronSchedule && (
                    <span
                      className="text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {describeCronSchedule(cronSchedule)}
                    </span>
                  )}
                </dd>

                <dt style={{ color: "var(--text-muted)" }}>调度状态</dt>
                <dd>
                  <span
                    className="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      backgroundColor: cronSuspend
                        ? "var(--warning-soft)"
                        : "var(--success-soft)",
                      color: cronSuspend ? "var(--warning)" : "var(--success)",
                    }}
                  >
                    {cronSuspend ? "已暂停 (Suspended)" : "运行中 (Active)"}
                  </span>
                </dd>

                <dt style={{ color: "var(--text-muted)" }}>Concurrency</dt>
                <dd className="font-mono">{cronConcurrency}</dd>

                <dt style={{ color: "var(--text-muted)" }}>Active Jobs</dt>
                <dd className="font-mono tabular-nums">{cronActiveCount}</dd>

                {cronLastSchedule && (
                  <>
                    <dt style={{ color: "var(--text-muted)" }}>上次调度</dt>
                    <dd>{formatFullTime(cronLastSchedule)}</dd>
                  </>
                )}
                {cronLastSuccess && (
                  <>
                    <dt style={{ color: "var(--text-muted)" }}>上次成功</dt>
                    <dd>{formatFullTime(cronLastSuccess)}</dd>
                  </>
                )}
              </dl>
            )}

            {isJob && (
              <>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    {
                      label: "Active",
                      val: jobActive,
                      color: "var(--accent)",
                    },
                    {
                      label: "Succeeded",
                      val: jobSucceeded,
                      color: "var(--success)",
                    },
                    {
                      label: "Failed",
                      val: jobFailed,
                      color:
                        jobFailed > 0 ? "var(--danger)" : "var(--text-primary)",
                    },
                  ].map((s) => (
                    <div
                      key={s.label}
                      className="rounded-lg border px-2 py-1.5 text-center"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div
                        className="text-[10px] uppercase"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {s.label}
                      </div>
                      <div
                        className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                        style={{ color: s.color }}
                      >
                        {s.val}
                      </div>
                    </div>
                  ))}
                </div>
                <dl className="grid grid-cols-[135px_1fr] gap-x-3 gap-y-1.5">
                  <dt style={{ color: "var(--text-muted)" }}>Completions</dt>
                  <dd className="font-mono tabular-nums">
                    {jobCompletions ?? 1}
                  </dd>

                  <dt style={{ color: "var(--text-muted)" }}>Parallelism</dt>
                  <dd className="font-mono tabular-nums">
                    {jobParallelism ?? 1}
                  </dd>

                  <dt style={{ color: "var(--text-muted)" }}>Backoff Limit</dt>
                  <dd className="font-mono tabular-nums">
                    {jobBackoffLimit ?? 6}
                  </dd>

                  {jobStartTime && (
                    <>
                      <dt style={{ color: "var(--text-muted)" }}>开始时间</dt>
                      <dd>{formatFullTime(jobStartTime)}</dd>
                    </>
                  )}
                  {jobCompletionTime && (
                    <>
                      <dt style={{ color: "var(--text-muted)" }}>完成时间</dt>
                      <dd>{formatFullTime(jobCompletionTime)}</dd>
                    </>
                  )}
                  {jobDuration && (
                    <>
                      <dt style={{ color: "var(--text-muted)" }}>耗时</dt>
                      <dd className="font-mono tabular-nums">{jobDuration}</dd>
                    </>
                  )}
                </dl>
              </>
            )}
          </div>
        </Accordion>
      )}

      {/* Rollout History Card */}
      {supportsRolloutHistory && (
        <Accordion
          title="发布历史 (Rollout History)"
          icon={<History className="size-3.5" />}
          badge={revisions.length}
          defaultOpen
        >
          <div className="space-y-2 pt-1">
            {historyLoading ? (
              <div
                className="text-[11.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                正在加载发布历史…
              </div>
            ) : historyError ? (
              <div
                className="rounded-lg px-2.5 py-2 text-[11.5px]"
                style={{
                  backgroundColor: "var(--danger-soft)",
                  color: "var(--danger)",
                }}
              >
                加载发布历史失败: {historyError}
              </div>
            ) : revisions.length === 0 ? (
              <div
                className="text-[11.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                暂无版本记录
              </div>
            ) : (
              revisions.map((rev) => (
                <div
                  key={rev.revision}
                  className="rounded-lg border p-2.5 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: rev.current
                      ? "color-mix(in srgb, var(--accent) 40%, transparent)"
                      : "var(--border-subtle)",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="font-mono font-semibold tabular-nums"
                        style={{ color: "var(--text-primary)" }}
                      >
                        Revision #{rev.revision}
                      </span>
                      {rev.current && (
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor: "var(--success-soft)",
                            color: "var(--success)",
                          }}
                        >
                          当前
                        </span>
                      )}
                      {rev.replicas !== undefined && (
                        <span
                          className="font-mono text-[10.5px] tabular-nums"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {rev.readyReplicas ?? 0}/{rev.replicas}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {rev.createdAt && (
                        <span
                          className="text-[10.5px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {formatFullTime(rev.createdAt)}
                        </span>
                      )}
                      {!rev.current && (
                        <Button
                          size="xs"
                          variant="secondary"
                          disabled={!canRollback}
                          leftIcon={<RotateCcw className="size-3" />}
                          onClick={() => setRollbackTarget(rev)}
                        >
                          回滚到此版本
                        </Button>
                      )}
                    </div>
                  </div>
                  {rev.images.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {rev.images.map((img) => (
                        <code
                          key={img}
                          className="rounded px-1.5 py-0.5 font-mono text-[11px] break-all select-text"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {img}
                        </code>
                      ))}
                    </div>
                  )}
                  {rev.changeCause && (
                    <div
                      className="mt-1 text-[11px] select-text"
                      style={{ color: "var(--text-muted)" }}
                    >
                      Change Cause: {rev.changeCause}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </Accordion>
      )}

      {/* VolumeClaimTemplates (StatefulSet) */}
      {volumeClaimTemplates.length > 0 && (
        <Accordion
          title="存储卷模板 (VolumeClaimTemplates)"
          icon={<HardDrive className="size-3.5" />}
          badge={volumeClaimTemplates.length}
          defaultOpen
        >
          <div className="space-y-2 pt-1">
            {volumeClaimTemplates.map((tpl, idx) => {
              const tplMeta = asRecord(tpl.metadata) ?? {};
              const tplSpec = asRecord(tpl.spec) ?? {};
              const tplName = asString(tplMeta.name) ?? `pvc-template-${idx}`;
              const storageClassName = asString(tplSpec.storageClassName);
              const accessModes = Array.isArray(tplSpec.accessModes)
                ? tplSpec.accessModes.map((m) => String(m))
                : [];
              const reqStorage = asString(
                asRecord(asRecord(tplSpec.resources)?.requests)?.storage,
              );

              return (
                <div
                  key={tplName}
                  className="rounded-lg border p-2.5 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className="font-mono font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {tplName}
                    </span>
                    {reqStorage && (
                      <span
                        className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                        style={{
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        {reqStorage}
                      </span>
                    )}
                  </div>
                  <dl className="mt-2 grid grid-cols-[120px_1fr] gap-x-2 gap-y-1 text-[11.5px]">
                    <dt style={{ color: "var(--text-muted)" }}>StorageClass</dt>
                    <dd>
                      {storageClassName ? (
                        <button
                          type="button"
                          onClick={() =>
                            onDrillInto({
                              clusterId,
                              gvr: "storage.k8s.io/v1/storageclasses",
                              name: storageClassName,
                              kind: "StorageClass",
                            })
                          }
                          className="inline-flex items-center gap-1 font-mono hover:underline"
                          style={{ color: "var(--accent)" }}
                        >
                          <Link2 className="size-3" />
                          <span>{storageClassName}</span>
                        </button>
                      ) : (
                        <span style={{ color: "var(--text-secondary)" }}>
                          默认 (Cluster Default)
                        </span>
                      )}
                    </dd>
                    <dt style={{ color: "var(--text-muted)" }}>AccessModes</dt>
                    <dd className="font-mono">
                      {accessModes.length > 0 ? accessModes.join(", ") : "—"}
                    </dd>
                  </dl>
                </div>
              );
            })}
          </div>
        </Accordion>
      )}

      {/* Pod Template Containers */}
      {allTemplateContainers.length > 0 && (
        <Accordion
          title="Pod 模板容器 (Pod Template)"
          badge={allTemplateContainers.length}
          defaultOpen
        >
          <div className="space-y-2.5 pt-1">
            {allTemplateContainers.map(({ c, isInit }, idx) => {
              const cName = asString(c.name) ?? `container-${idx}`;
              const cImage = asString(c.image) ?? "";
              const pullPolicy = asString(c.imagePullPolicy);
              const ports = asRecordArray(c.ports);
              const resources = asRecord(c.resources);
              const req = asRecord(resources?.requests);
              const lim = asRecord(resources?.limits);
              const envList = asRecordArray(c.env);
              const envFromList = asRecordArray(c.envFrom);
              const volumeMounts = asRecordArray(c.volumeMounts);
              const command = Array.isArray(c.command)
                ? c.command.map((x) => String(x))
                : [];
              const args = Array.isArray(c.args)
                ? c.args.map((x) => String(x))
                : [];

              const probes: Array<{
                label: string;
                data: Record<string, unknown>;
              }> = [];
              const liveness = asRecord(c.livenessProbe);
              if (liveness) probes.push({ label: "Liveness", data: liveness });
              const readiness = asRecord(c.readinessProbe);
              if (readiness)
                probes.push({ label: "Readiness", data: readiness });
              const startup = asRecord(c.startupProbe);
              if (startup) probes.push({ label: "Startup", data: startup });

              return (
                <div
                  key={`${isInit ? "init" : "main"}-${cName}`}
                  className="rounded-lg border p-3 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="font-semibold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {cName}
                      </span>
                      {isInit && (
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            backgroundColor: "var(--bg-hover)",
                            color: "var(--text-muted)",
                          }}
                        >
                          init
                        </span>
                      )}
                    </div>
                    {pullPolicy && (
                      <span
                        className="rounded px-1.5 py-0.5 font-mono text-[10.5px]"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          color: "var(--text-muted)",
                        }}
                      >
                        {pullPolicy}
                      </span>
                    )}
                  </div>

                  <div
                    className="mt-1 font-mono text-[11.5px] break-all select-text"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {cImage}
                  </div>

                  {/* Ports */}
                  {ports.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {ports.map((p, pIdx) => (
                        <span
                          key={`${cName}-port-${pIdx}`}
                          className="rounded px-1.5 py-0.5 font-mono text-[11px]"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {p.name ? `${String(p.name)}:` : ""}
                          {String(p.containerPort ?? "")}/
                          {String(p.protocol ?? "TCP")}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Resources */}
                  {(req || lim) && (
                    <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                      <div
                        className="rounded px-2 py-1"
                        style={{ backgroundColor: "var(--bg-elevated)" }}
                      >
                        <div
                          className="text-[10px] uppercase"
                          style={{ color: "var(--text-muted)" }}
                        >
                          Requests
                        </div>
                        <div className="font-mono">
                          CPU: {String(req?.cpu ?? "—")} · Mem:{" "}
                          {String(req?.memory ?? "—")}
                        </div>
                      </div>
                      <div
                        className="rounded px-2 py-1"
                        style={{ backgroundColor: "var(--bg-elevated)" }}
                      >
                        <div
                          className="text-[10px] uppercase"
                          style={{ color: "var(--text-muted)" }}
                        >
                          Limits
                        </div>
                        <div className="font-mono">
                          CPU: {String(lim?.cpu ?? "—")} · Mem:{" "}
                          {String(lim?.memory ?? "—")}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Command / Args */}
                  {(command.length > 0 || args.length > 0) && (
                    <div
                      className="mt-2 rounded px-2 py-1 font-mono text-[11px] break-all select-text"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {command.length > 0 && (
                        <div>command: {command.join(" ")}</div>
                      )}
                      {args.length > 0 && <div>args: {args.join(" ")}</div>}
                    </div>
                  )}

                  {/* Probes */}
                  {probes.length > 0 && (
                    <div className="mt-2 space-y-1">
                      <div
                        className="text-[10.5px] font-semibold uppercase"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Probes
                      </div>
                      {probes.map((p) => (
                        <div
                          key={p.label}
                          className="flex items-start gap-2 text-[11px]"
                        >
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 font-medium"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--accent)",
                            }}
                          >
                            {p.label}
                          </span>
                          <span
                            className="font-mono break-all select-text"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {formatProbeSummary(p.data)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* EnvFrom */}
                  {envFromList.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {envFromList.map((ef, efIdx) => {
                        const cmRef = asRecord(ef.configMapRef);
                        const secRef = asRecord(ef.secretRef);
                        const refName =
                          asString(cmRef?.name) ?? asString(secRef?.name);
                        const refKind = cmRef ? "ConfigMap" : "Secret";
                        if (!refName) return null;
                        return (
                          <button
                            key={`${refKind}-${refName}-${efIdx}`}
                            type="button"
                            onClick={() =>
                              onDrillInto({
                                clusterId,
                                gvr:
                                  refKind === "Secret"
                                    ? "v1/secrets"
                                    : "v1/configmaps",
                                name: refName,
                                namespace: item.namespace,
                                kind: refKind,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] hover:underline"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--accent)",
                            }}
                          >
                            <Link2 className="size-3" />
                            <span>
                              envFrom {refKind}/{refName}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Env */}
                  {envList.length > 0 && (
                    <div className="mt-2">
                      <div
                        className="mb-1 text-[10.5px] font-semibold uppercase"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Env ({envList.length})
                      </div>
                      <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                        {envList.map((env, eIdx) => {
                          const envName = String(env.name ?? `ENV_${eIdx}`);
                          const info = extractEnvInfo(env);
                          return (
                            <div
                              key={`${envName}-${eIdx}`}
                              className="flex items-baseline justify-between gap-2 rounded px-1.5 py-0.5 font-mono text-[11px]"
                              style={{
                                backgroundColor: "var(--bg-elevated)",
                              }}
                            >
                              <span
                                className="shrink-0 font-semibold select-text"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {envName}
                              </span>
                              {info.refKind && info.refName ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onDrillInto({
                                      clusterId,
                                      gvr:
                                        info.refKind === "Secret"
                                          ? "v1/secrets"
                                          : "v1/configmaps",
                                      name: info.refName!,
                                      namespace: item.namespace,
                                      kind: info.refKind,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 truncate hover:underline"
                                  style={{ color: "var(--accent)" }}
                                  title={info.text}
                                >
                                  <Link2 className="size-3 shrink-0" />
                                  <span className="truncate">{info.text}</span>
                                </button>
                              ) : (
                                <span
                                  className="truncate select-text"
                                  style={{ color: "var(--text-secondary)" }}
                                  title={info.text}
                                >
                                  {info.text}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* VolumeMounts */}
                  {volumeMounts.length > 0 && (
                    <div className="mt-2">
                      <div
                        className="mb-1 text-[10.5px] font-semibold uppercase"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Volume Mounts ({volumeMounts.length})
                      </div>
                      <div className="space-y-1">
                        {volumeMounts.map((vm, vmIdx) => (
                          <div
                            key={`${String(vm.name)}-${vmIdx}`}
                            className="flex items-center justify-between gap-2 rounded px-1.5 py-0.5 font-mono text-[11px]"
                            style={{ backgroundColor: "var(--bg-elevated)" }}
                          >
                            <span style={{ color: "var(--text-primary)" }}>
                              {String(vm.name ?? "")}
                            </span>
                            <span
                              className="truncate"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {String(vm.mountPath ?? "")}
                              {vm.readOnly ? " (ro)" : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Accordion>
      )}

      {/* Template Volumes */}
      {podData.volumes.length > 0 && (
        <Accordion title="模板存储卷 (Volumes)" badge={podData.volumes.length}>
          <div className="space-y-1.5 pt-1 text-[12px]">
            {podData.volumes.map((v, idx) => {
              const vName = asString(v.name) ?? `vol-${idx}`;
              const pvc = asRecord(v.persistentVolumeClaim);
              const cm = asRecord(v.configMap);
              const secret = asRecord(v.secret);
              const claimName = asString(pvc?.claimName);
              const cmName = asString(cm?.name);
              const secretName = asString(secret?.secretName);

              return (
                <div
                  key={vName}
                  className="flex items-center justify-between rounded-lg border px-3 py-2"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <span className="font-mono font-medium">{vName}</span>
                  {claimName ? (
                    <button
                      type="button"
                      onClick={() =>
                        onDrillInto({
                          clusterId,
                          gvr: "v1/persistentvolumeclaims",
                          name: claimName,
                          namespace: item.namespace,
                          kind: "PersistentVolumeClaim",
                        })
                      }
                      className="inline-flex items-center gap-1 font-mono hover:underline"
                      style={{ color: "var(--accent)" }}
                    >
                      <Link2 className="size-3" />
                      <span>PVC/{claimName}</span>
                    </button>
                  ) : cmName ? (
                    <button
                      type="button"
                      onClick={() =>
                        onDrillInto({
                          clusterId,
                          gvr: "v1/configmaps",
                          name: cmName,
                          namespace: item.namespace,
                          kind: "ConfigMap",
                        })
                      }
                      className="inline-flex items-center gap-1 font-mono hover:underline"
                      style={{ color: "var(--accent)" }}
                    >
                      <Link2 className="size-3" />
                      <span>ConfigMap/{cmName}</span>
                    </button>
                  ) : secretName ? (
                    <button
                      type="button"
                      onClick={() =>
                        onDrillInto({
                          clusterId,
                          gvr: "v1/secrets",
                          name: secretName,
                          namespace: item.namespace,
                          kind: "Secret",
                        })
                      }
                      className="inline-flex items-center gap-1 font-mono hover:underline"
                      style={{ color: "var(--accent)" }}
                    >
                      <Link2 className="size-3" />
                      <span>Secret/{secretName}</span>
                    </button>
                  ) : (
                    <span style={{ color: "var(--text-muted)" }}>
                      {Object.keys(v)
                        .filter((k) => k !== "name")
                        .join(", ")}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </Accordion>
      )}

      {/* NodeSelector & Tolerations */}
      {(Object.keys(podData.nodeSelector).length > 0 ||
        podData.tolerations.length > 0) && (
        <Accordion
          title="调度约束 (NodeSelector & Tolerations)"
          icon={<Shield className="size-3.5" />}
        >
          <div className="space-y-2.5 pt-1 text-[12px]">
            {Object.keys(podData.nodeSelector).length > 0 && (
              <div>
                <div
                  className="mb-1 text-[10.5px] font-semibold uppercase"
                  style={{ color: "var(--text-muted)" }}
                >
                  Node Selector
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(podData.nodeSelector).map(([k, v]) => (
                    <span
                      key={k}
                      className="rounded px-2 py-0.5 font-mono text-[11px]"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {k}={v}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {podData.tolerations.length > 0 && (
              <div>
                <div
                  className="mb-1 text-[10.5px] font-semibold uppercase"
                  style={{ color: "var(--text-muted)" }}
                >
                  Tolerations ({podData.tolerations.length})
                </div>
                <div className="space-y-1">
                  {podData.tolerations.map((tol, idx) => (
                    <div
                      key={idx}
                      className="rounded px-2 py-1 font-mono text-[11px]"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {asString(tol.key) ?? "*"} {asString(tol.operator) ?? "Equal"}{" "}
                      {asString(tol.value) ?? ""}{" "}
                      {tol.effect ? `:${String(tol.effect)}` : ""}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Accordion>
      )}

      {/* L2 Rollback ConfirmDialog */}
      <ConfirmDialog
        open={rollbackTarget !== null}
        onClose={() => setRollbackTarget(null)}
        onConfirm={handleConfirmRollback}
        tone="warning"
        title="确认回滚版本"
        target={{
          cluster: clusterLabel,
          namespace: item.namespace,
          kind: item.kind,
          name: item.name,
        }}
        impactNote={
          rollbackTarget
            ? `将把 ${item.kind}/${item.name} 回滚至 Revision #${rollbackTarget.revision}${rollbackTarget.images.length > 0 ? ` (${rollbackTarget.images.join(", ")})` : ""}，并触发新一轮滚动更新。`
            : undefined
        }
        confirmLabel="确认回滚"
      />
    </div>
  );
}

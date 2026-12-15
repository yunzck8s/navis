import type { K8sCompactItem } from "@navis/ipc-contract";
import {
  Boxes,
  Clock,
  HardDrive,
  Network,
  RefreshCw,
  ScrollText,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getNavisApi } from "../../../lib/navisClient";
import { formatShortTime } from "../../../lib/utils";
import { type K8sResourceRef, useK8sStore } from "../../../store/useK8sStore";
import { Button, EmptyState } from "../../ui";
import { isRbacVerbAllowed } from "../ResourceActionMenu";
import { ResourceStatusBadge } from "../ResourceStatusBadge";
import {
  asNumber,
  asRecord,
  asRecordArray,
  asString,
  formatSelectorString,
} from "./detailHelpers";

export interface RelatedResourcesTabProps {
  clusterId: string;
  item: K8sCompactItem;
  onDrillInto: (ref: K8sResourceRef) => void;
}

function getPodMetricsSummary(pod: K8sCompactItem): {
  readyText: string;
  restarts: number;
  nodeName?: string;
  containers: string[];
} {
  const raw = asRecord(pod.raw);
  const spec = asRecord(raw?.spec);
  const statusObj = asRecord(raw?.status);
  const containerSpecs = asRecordArray(spec?.containers);
  const containerStatuses = asRecordArray(statusObj?.containerStatuses);

  const totalCount =
    containerStatuses.length ||
    containerSpecs.length ||
    asNumber(pod.summary?.containersTotal) ||
    1;
  const readyCount =
    containerStatuses.length > 0
      ? containerStatuses.filter((c) => Boolean(c.ready)).length
      : (asNumber(pod.summary?.readyContainers) ?? 0);

  const restarts =
    containerStatuses.length > 0
      ? containerStatuses.reduce(
          (acc, c) => acc + (asNumber(c.restartCount) ?? 0),
          0,
        )
      : (asNumber(pod.summary?.restarts) ?? 0);

  const containers = containerSpecs
    .map((c) => asString(c.name))
    .filter((n): n is string => Boolean(n));

  return {
    readyText:
      typeof pod.summary?.ready === "string"
        ? pod.summary.ready
        : `${readyCount}/${totalCount}`,
    restarts,
    nodeName: asString(spec?.nodeName) ?? asString(pod.summary?.nodeName),
    containers,
  };
}

export function RelatedResourcesTab({
  clusterId,
  item,
  onDrillInto,
}: RelatedResourcesTabProps) {
  const capabilities = useK8sStore((s) => s.capabilitiesByCluster[clusterId]);
  const openDockTab = useK8sStore((s) => s.openDockTab);

  const kindLower = item.kind.toLowerCase();
  const isWorkloadWithPods =
    kindLower === "deployment" ||
    kindLower === "statefulset" ||
    kindLower === "daemonset" ||
    kindLower === "replicaset" ||
    kindLower === "job";
  const isService = kindLower === "service";
  const isCronJob = kindLower === "cronjob";
  const isNode = kindLower === "node";
  const isPvc = kindLower === "persistentvolumeclaim";

  const rawObj = (item.raw ?? {}) as Record<string, unknown>;
  const spec = asRecord(rawObj.spec) ?? {};

  const canLogs = isRbacVerbAllowed(capabilities, "v1/pods/log", "get");
  const canExec = isRbacVerbAllowed(capabilities, "v1/pods/exec", "create");

  const [pods, setPods] = useState<K8sCompactItem[]>([]);
  const [jobs, setJobs] = useState<K8sCompactItem[]>([]);
  const [endpointsItem, setEndpointsItem] = useState<K8sCompactItem | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const labelSelector = useMemo(() => {
    if (isWorkloadWithPods || isService) {
      const sel = formatSelectorString(spec.selector);
      if (sel) return sel;
      if (kindLower === "job") return `job-name=${item.name}`;
    }
    return null;
  }, [isService, isWorkloadWithPods, item.name, kindLower, spec.selector]);

  const fetchRelated = useCallback(async () => {
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.listResources) return;

    setLoading(true);
    setError(null);
    try {
      if ((isWorkloadWithPods || isService) && labelSelector) {
        const list = await k8sApi.listResources({
          clusterId,
          gvr: "v1/pods",
          namespaces: item.namespace ? [item.namespace] : undefined,
          labelSelector,
        });
        setPods(list ?? []);
      } else if (isNode) {
        const list = await k8sApi.listResources({
          clusterId,
          gvr: "v1/pods",
          fieldSelector: `spec.nodeName=${item.name}`,
        });
        setPods(list ?? []);
      } else if (isPvc) {
        const list = await k8sApi.listResources({
          clusterId,
          gvr: "v1/pods",
          namespaces: item.namespace ? [item.namespace] : undefined,
        });
        const mounted = (list ?? []).filter((p) => {
          const pvcNames = p.summary?.pvcNames;
          if (Array.isArray(pvcNames)) {
            if (pvcNames.some((n) => String(n) === item.name)) {
              return true;
            }
            if (pvcNames.length > 0 || !p.raw) {
              return false;
            }
          }
          const pSpec = asRecord(asRecord(p.raw)?.spec);
          const vols = asRecordArray(pSpec?.volumes);
          return vols.some(
            (v) =>
              asString(asRecord(v.persistentVolumeClaim)?.claimName) ===
              item.name,
          );
        });
        setPods(mounted);
      } else {
        setPods([]);
      }

      if (isCronJob) {
        const list = await k8sApi.listResources({
          clusterId,
          gvr: "batch/v1/jobs",
          namespaces: item.namespace ? [item.namespace] : undefined,
        });
        const childJobs = (list ?? []).filter((j) => {
          const summaryOwners = asRecordArray(j.summary?.ownerRefs);
          const meta = asRecord(asRecord(j.raw)?.metadata);
          const rawOwners = asRecordArray(meta?.ownerReferences);
          const owners = summaryOwners.length > 0 ? summaryOwners : rawOwners;
          return owners.some(
            (o) =>
              (asString(o.uid) && item.uid && asString(o.uid) === item.uid) ||
              (asString(o.kind) === "CronJob" &&
                asString(o.name) === item.name),
          );
        });
        setJobs(childJobs);
      } else {
        setJobs([]);
      }

      if (isService && k8sApi.getResource) {
        const ep = await k8sApi.getResource({
          clusterId,
          gvr: "v1/endpoints",
          name: item.name,
          namespace: item.namespace,
        });
        setEndpointsItem(ep ?? null);
      } else {
        setEndpointsItem(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [
    clusterId,
    isCronJob,
    isNode,
    isPvc,
    isService,
    isWorkloadWithPods,
    item.name,
    item.namespace,
    item.uid,
    labelSelector,
  ]);

  useEffect(() => {
    void fetchRelated();
  }, [fetchRelated]);

  // Endpoints summary for Service
  const endpointSubsets = useMemo(() => {
    if (!endpointsItem?.raw) return [];
    return asRecordArray(asRecord(endpointsItem.raw)?.subsets);
  }, [endpointsItem]);

  const podSectionTitle = isNode
    ? "调度到此节点的 Pods"
    : isPvc
      ? "挂载此 PVC 的 Pods"
      : "关联 Pods";

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span
          className="text-[12px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          实时查询集群关联资源
        </span>
        <Button
          size="xs"
          variant="ghost"
          loading={loading}
          leftIcon={<RefreshCw className="size-3" />}
          onClick={() => void fetchRelated()}
        >
          刷新
        </Button>
      </div>

      {error && (
        <div
          className="rounded-xl border px-3 py-2 text-[12px]"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor:
              "color-mix(in srgb, var(--danger) 28%, transparent)",
            color: "var(--danger)",
          }}
        >
          关联资源加载失败: {error}
        </div>
      )}

      {/* Service Endpoints Summary */}
      {isService && (
        <div
          className="rounded-xl border p-3"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold">
            <Network className="size-3.5" style={{ color: "var(--accent)" }} />
            <span>Endpoints (v1/endpoints)</span>
          </div>
          {endpointSubsets.length === 0 ? (
            <div
              className="text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              暂无可用后端地址 (0 endpoints)
            </div>
          ) : (
            <div className="space-y-2 text-[11.5px]">
              {endpointSubsets.map((sub, idx) => {
                const readyAddrs = asRecordArray(sub.addresses);
                const notReadyAddrs = asRecordArray(sub.notReadyAddresses);
                const ports = asRecordArray(sub.ports);
                const portStr = ports
                  .map((p) => `${String(p.port ?? "")}/${String(p.protocol ?? "TCP")}`)
                  .join(", ");
                return (
                  <div key={idx} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                        style={{
                          backgroundColor: "var(--success-soft)",
                          color: "var(--success)",
                        }}
                      >
                        Ready: {readyAddrs.length}
                      </span>
                      {notReadyAddrs.length > 0 && (
                        <span
                          className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                          style={{
                            backgroundColor: "var(--warning-soft)",
                            color: "var(--warning)",
                          }}
                        >
                          NotReady: {notReadyAddrs.length}
                        </span>
                      )}
                      {portStr && (
                        <span
                          className="font-mono text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          Ports: {portStr}
                        </span>
                      )}
                    </div>
                    {readyAddrs.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {readyAddrs.map((a, aIdx) => (
                          <span
                            key={`${asString(a.ip)}-${aIdx}`}
                            className="rounded px-1.5 py-0.5 font-mono text-[11px] select-text"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {asString(a.ip)}
                            {a.nodeName ? ` (${String(a.nodeName)})` : ""}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* CronJob Child Jobs */}
      {isCronJob && (
        <div
          className="rounded-xl border p-3"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="mb-2 flex items-center justify-between text-[12px] font-semibold">
            <span className="flex items-center gap-1.5">
              <Clock className="size-3.5" style={{ color: "var(--accent)" }} />
              <span>关联 Jobs ({jobs.length})</span>
            </span>
          </div>
          {loading && jobs.length === 0 ? (
            <div
              className="text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              正在加载 Jobs…
            </div>
          ) : jobs.length === 0 ? (
            <div
              className="text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              暂无由该 CronJob 创建的 Job
            </div>
          ) : (
            <div className="space-y-1.5">
              {jobs.map((job) => (
                <button
                  key={job.uid || job.name}
                  type="button"
                  onClick={() =>
                    onDrillInto({
                      clusterId,
                      gvr: "batch/v1/jobs",
                      name: job.name,
                      namespace: job.namespace,
                      kind: "Job",
                      uid: job.uid,
                    })
                  }
                  className="navis-row-hover flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <ResourceStatusBadge status={job.status} compact />
                    <span className="truncate font-mono font-medium">
                      {job.name}
                    </span>
                  </div>
                  <span
                    className="shrink-0 text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {job.creationTimestamp
                      ? formatShortTime(job.creationTimestamp)
                      : "—"}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Related Pods List */}
      {(isWorkloadWithPods || isService || isNode || isPvc) && (
        <div
          className="rounded-xl border p-3"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="mb-2 flex items-center justify-between text-[12px] font-semibold">
            <span className="flex items-center gap-1.5">
              {isPvc ? (
                <HardDrive
                  className="size-3.5"
                  style={{ color: "var(--accent)" }}
                />
              ) : (
                <Boxes
                  className="size-3.5"
                  style={{ color: "var(--accent)" }}
                />
              )}
              <span>
                {podSectionTitle} ({pods.length})
              </span>
            </span>
          </div>

          {loading && pods.length === 0 ? (
            <div
              className="text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              正在加载关联 Pods…
            </div>
          ) : pods.length === 0 ? (
            <div
              className="text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              暂无匹配的关联 Pod
            </div>
          ) : (
            <div className="space-y-1.5">
              {pods.map((pod) => {
                const info = getPodMetricsSummary(pod);
                return (
                  <div
                    key={pod.uid || pod.name}
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      onDrillInto({
                        clusterId,
                        gvr: "v1/pods",
                        name: pod.name,
                        namespace: pod.namespace,
                        kind: "Pod",
                        uid: pod.uid,
                      })
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onDrillInto({
                          clusterId,
                          gvr: "v1/pods",
                          name: pod.name,
                          namespace: pod.namespace,
                          kind: "Pod",
                          uid: pod.uid,
                        });
                      }
                    }}
                    className="navis-row-hover flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <ResourceStatusBadge status={pod.status} compact />
                        <span className="truncate font-mono font-medium">
                          {pod.name}
                        </span>
                      </div>
                      <div
                        className="mt-1 flex flex-wrap items-center gap-2.5 font-mono text-[10.5px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {isNode && pod.namespace && (
                          <span>ns: {pod.namespace}</span>
                        )}
                        <span>Ready: {info.readyText}</span>
                        <span>Restarts: {info.restarts}</span>
                        {info.nodeName && <span>Node: {info.nodeName}</span>}
                        {pod.creationTimestamp && (
                          <span>{formatShortTime(pod.creationTimestamp)}</span>
                        )}
                      </div>
                    </div>

                    <div
                      className="flex shrink-0 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={!canLogs}
                        onClick={() =>
                          openDockTab({
                            type: "pod-logs",
                            clusterId,
                            title: `Logs: ${pod.name}`,
                            namespace: pod.namespace ?? "default",
                            pod: pod.name,
                            containers: info.containers,
                          })
                        }
                        className="cds-ghost-btn inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] disabled:opacity-45"
                      >
                        <ScrollText className="size-3" />
                        <span>Logs</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canExec}
                        onClick={() =>
                          openDockTab({
                            type: "pod-exec",
                            clusterId,
                            title: `Exec: ${pod.name}`,
                            namespace: pod.namespace ?? "default",
                            pod: pod.name,
                            container: info.containers[0],
                          })
                        }
                        className="cds-ghost-btn inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] disabled:opacity-45"
                      >
                        <Terminal className="size-3" />
                        <span>Shell</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!isWorkloadWithPods &&
        !isService &&
        !isCronJob &&
        !isNode &&
        !isPvc && (
          <EmptyState
            title="暂无可自动查询的下游关联资源"
            description="请查看「概览」中的 Controlled By 或关联引用链接进行跳转。"
          />
        )}
    </div>
  );
}

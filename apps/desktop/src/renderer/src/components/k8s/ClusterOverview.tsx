import type {
  K8sClusterOverview,
  K8sCompactItem,
} from "@navis/ipc-contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Activity,
  AlertTriangle,
  Box,
  Check,
  Copy,
  Cpu,
  Database,
  HardDrive,
  Layers,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Workflow,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getClusterEnvTag, resolveClusterAccent } from "../../lib/k8sTheme";
import { makeWatchSubKey } from "../../lib/k8sWsClient";
import { getNavisApi } from "../../lib/navisClient";
import { cn, formatBytes, formatShortTime } from "../../lib/utils";
import { useK8sStore } from "../../store/useK8sStore";
import {
  Button,
  IconButton,
  SegmentedControl,
  type SegmentedControlOption,
} from "../ui";
import { ClusterStatusLed } from "./ResourceStatusBadge";

const EMPTY_ITEMS_MAP: Record<string, K8sCompactItem> = {};

function formatRatioPercent(used?: number, total?: number): number {
  if (!total || total <= 0 || used === undefined || used < 0) return 0;
  return Math.min(100, Math.round((used / total) * 100));
}

function getEventInvolvedRef(item: K8sCompactItem): {
  kind: string;
  name: string;
  namespace?: string;
  gvr: string;
} | null {
  const raw = item.raw as
    | {
        involvedObject?: {
          kind?: string;
          name?: string;
          namespace?: string;
          apiVersion?: string;
        };
      }
    | undefined;
  const inv = raw?.involvedObject;
  const sumInvObj = item.summary?.involvedObject;
  let parsedKind = "";
  let parsedName = "";
  let parsedNs: string | undefined;

  if (typeof sumInvObj === "string" && sumInvObj.trim()) {
    const parts = sumInvObj.trim().split("/");
    if (parts.length === 2) {
      [parsedKind, parsedName] = parts;
    } else if (parts.length >= 3) {
      [parsedKind, parsedNs, parsedName] = parts;
    } else {
      parsedName = sumInvObj.trim();
    }
  } else if (sumInvObj && typeof sumInvObj === "object") {
    const obj = sumInvObj as {
      kind?: string;
      name?: string;
      namespace?: string;
    };
    parsedKind = obj.kind ?? "";
    parsedName = obj.name ?? "";
    parsedNs = obj.namespace;
  }

  const kind =
    inv?.kind ||
    (typeof item.summary?.involvedKind === "string"
      ? item.summary.involvedKind
      : "") ||
    parsedKind;
  const name =
    inv?.name ||
    (typeof item.summary?.involvedName === "string"
      ? item.summary.involvedName
      : "") ||
    parsedName;
  const namespace = inv?.namespace ?? parsedNs ?? item.namespace;
  if (!kind || !name) return null;

  const kindMap: Record<string, string> = {
    Pod: "v1/pods",
    Node: "v1/nodes",
    Deployment: "apps/v1/deployments",
    StatefulSet: "apps/v1/statefulsets",
    DaemonSet: "apps/v1/daemonsets",
    ReplicaSet: "apps/v1/replicasets",
    Job: "batch/v1/jobs",
    CronJob: "batch/v1/cronjobs",
    Service: "v1/services",
    Ingress: "networking.k8s.io/v1/ingresses",
    ConfigMap: "v1/configmaps",
    Secret: "v1/secrets",
    PersistentVolumeClaim: "v1/persistentvolumeclaims",
    PersistentVolume: "v1/persistentvolumes",
    ServiceAccount: "v1/serviceaccounts",
    Namespace: "v1/namespaces",
    HorizontalPodAutoscaler: "autoscaling/v2/horizontalpodautoscalers",
  };
  const gvr = kindMap[kind] ?? `v1/${kind.toLowerCase()}s`;
  return { kind, name, namespace, gvr };
}

function getEventMessage(item: K8sCompactItem): string {
  const raw = item.raw as
    | { message?: string; reason?: string }
    | undefined;
  const reason =
    raw?.reason ||
    (typeof item.summary?.reason === "string" ? item.summary.reason : "");
  const msg =
    raw?.message ||
    (typeof item.summary?.message === "string" ? item.summary.message : "");
  if (reason && msg) return `[${reason}] ${msg}`;
  return msg || reason || item.name;
}

function getEventTimestamp(item: K8sCompactItem): string {
  const raw = item.raw as
    | { lastTimestamp?: string; eventTime?: string }
    | undefined;
  return (
    raw?.lastTimestamp ||
    raw?.eventTime ||
    (typeof item.summary?.lastTimestamp === "string"
      ? item.summary.lastTimestamp
      : "") ||
    (typeof item.summary?.lastSeen === "string" ? item.summary.lastSeen : "") ||
    item.creationTimestamp
  );
}

function getEventCount(item: K8sCompactItem): number {
  const raw = item.raw as { count?: number } | undefined;
  const val = raw?.count ?? item.summary?.count;
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const parsed = Number.parseInt(val, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 1;
}

function getUtilizationBarColor(
  pct: number,
  metric: "cpu" | "memory" = "cpu",
): string {
  if (pct >= 90) return "var(--danger)";
  if (pct >= 75) return "var(--warning)";
  return metric === "memory" ? "var(--ws-cowork)" : "var(--accent)";
}

type TopMetricMode = "cpu" | "memory";
type EventFilterMode = "warning" | "all";

const TOP_METRIC_OPTIONS: readonly SegmentedControlOption<TopMetricMode>[] = [
  { value: "cpu", label: "CPU" },
  { value: "memory", label: "Memory" },
];

const EVENT_FILTER_OPTIONS: readonly SegmentedControlOption<EventFilterMode>[] =
  [
    { value: "warning", label: "仅 Warning" },
    { value: "all", label: "全部事件" },
  ];

interface WorkloadKindSpec {
  gvr: string;
  title: string;
  label: string;
}

const WORKLOAD_KINDS: readonly WorkloadKindSpec[] = [
  { gvr: "apps/v1/deployments", title: "Deployments", label: "Deployments" },
  { gvr: "apps/v1/statefulsets", title: "StatefulSets", label: "StatefulSets" },
  { gvr: "apps/v1/daemonsets", title: "DaemonSets", label: "DaemonSets" },
  { gvr: "batch/v1/jobs", title: "Jobs", label: "Jobs" },
];

interface WorkloadHealthSummary extends WorkloadKindSpec {
  healthy: number;
  total: number;
  degraded: number;
  hasDanger: boolean;
  unavailable: boolean;
}

function isWorkloadItemHealthy(
  gvr: string,
  item: K8sCompactItem,
): { healthy: boolean; danger: boolean } {
  const status = item.status.trim().toLowerCase();
  const hasWarnings = item.warnings.length > 0;
  if (gvr === "batch/v1/jobs") {
    const danger = status === "failed" || status === "error";
    const healthy =
      !danger &&
      !hasWarnings &&
      (status === "complete" ||
        status === "completed" ||
        status === "succeeded" ||
        status === "running" ||
        status === "active");
    return { healthy, danger };
  }
  const danger =
    status === "degraded" ||
    status === "failed" ||
    status === "error" ||
    status === "notready";
  const healthy =
    !danger &&
    !hasWarnings &&
    (status === "available" ||
      status === "ready" ||
      status === "healthy" ||
      status === "scaledtozero" ||
      status === "idle");
  return { healthy, danger };
}

function summarizeWorkloads(
  spec: WorkloadKindSpec,
  items: K8sCompactItem[],
): WorkloadHealthSummary {
  let healthy = 0;
  let hasDanger = false;
  for (const item of items) {
    const res = isWorkloadItemHealthy(spec.gvr, item);
    if (res.healthy) {
      healthy += 1;
    }
    if (res.danger) {
      hasDanger = true;
    }
  }
  return {
    ...spec,
    healthy,
    total: items.length,
    degraded: items.length - healthy,
    hasDanger,
    unavailable: false,
  };
}

function renderWorkloadIcon(gvr: string) {
  if (gvr === "apps/v1/statefulsets") return <Database className="size-3.5" />;
  if (gvr === "apps/v1/daemonsets") return <Cpu className="size-3.5" />;
  if (gvr === "batch/v1/jobs") return <Workflow className="size-3.5" />;
  return <Layers className="size-3.5" />;
}

function formatCpuUsage(cores: number): string {
  if (!Number.isFinite(cores) || cores < 0) return "0m";
  if (cores < 1) return `${Math.round(cores * 1000)}m`;
  return `${cores.toFixed(2)} cores`;
}

function parsePodSnapshotKey(key: string): {
  namespace?: string;
  name: string;
} {
  const idx = key.indexOf("/");
  if (idx > 0) {
    return {
      namespace: key.slice(0, idx),
      name: key.slice(idx + 1),
    };
  }
  return { name: key };
}

function getEventType(ev: K8sCompactItem): string {
  const raw = ev.raw as { type?: string } | undefined;
  return (
    raw?.type ||
    (typeof ev.summary?.type === "string" ? ev.summary.type : ev.status)
  );
}

function getEventReason(ev: K8sCompactItem): string {
  const raw = ev.raw as { reason?: string } | undefined;
  return (
    raw?.reason ||
    (typeof ev.summary?.reason === "string" ? ev.summary.reason : "")
  );
}

export interface ClusterOverviewProps {
  clusterId: string;
  tabId: string;
  renderMetricsSlot?: (overview: K8sClusterOverview) => ReactNode;
  className?: string;
}

export function ClusterOverview({
  clusterId,
  tabId,
  renderMetricsSlot,
  className,
}: ClusterOverviewProps) {
  const cluster = useK8sStore((s) =>
    s.clusters.find((c) => c.id === clusterId),
  );
  const overview = useK8sStore((s) => s.overviewsByCluster[clusterId]);
  const metricsSnapshot = useK8sStore(
    (s) => s.metricsSnapshotByCluster[clusterId],
  );
  const fetchOverview = useK8sStore((s) => s.fetchOverview);
  const fetchMetricsSnapshot = useK8sStore((s) => s.fetchMetricsSnapshot);
  const connectCluster = useK8sStore((s) => s.connectCluster);
  const acquireWatch = useK8sStore((s) => s.acquireWatch);
  const openResourceDetail = useK8sStore((s) => s.openResourceDetail);
  const openResourceTab = useK8sStore((s) => s.openResourceTab);
  const sendToCoworkDiagnosis = useK8sStore((s) => s.sendToCoworkDiagnosis);

  const subKey = makeWatchSubKey(clusterId, "v1/events");
  const watchedEventsMap = useK8sStore(
    (s) => s.resourcesBySubKey[subKey] ?? EMPTY_ITEMS_MAP,
  );

  const [refreshing, setRefreshing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [diagnosingKey, setDiagnosingKey] = useState<string | null>(null);
  const [topMetric, setTopMetric] = useState<TopMetricMode>("cpu");
  const [workloadTiles, setWorkloadTiles] = useState<WorkloadHealthSummary[]>(
    [],
  );
  const [eventFilterMode, setEventFilterMode] =
    useState<EventFilterMode>("warning");
  const [eventSearch, setEventSearch] = useState("");
  const [listedEvents, setListedEvents] = useState<K8sCompactItem[]>([]);
  const [copiedEventKey, setCopiedEventKey] = useState<string | null>(null);
  const eventsContainerRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const fetchWorkloadSummaries = useCallback(async () => {
    if (!clusterId) return;
    const listResources = getNavisApi().k8s?.listResources;
    if (!listResources) {
      setWorkloadTiles(
        WORKLOAD_KINDS.map((spec) => ({
          ...spec,
          healthy: 0,
          total: 0,
          degraded: 0,
          hasDanger: false,
          unavailable: true,
        })),
      );
      return;
    }

    const settled = await Promise.allSettled(
      WORKLOAD_KINDS.map((spec) =>
        listResources({ clusterId, gvr: spec.gvr }),
      ),
    );
    setWorkloadTiles(
      WORKLOAD_KINDS.map((spec, idx) => {
        const res = settled[idx];
        if (res?.status === "fulfilled" && Array.isArray(res.value)) {
          return summarizeWorkloads(spec, res.value);
        }
        return {
          ...spec,
          healthy: 0,
          total: 0,
          degraded: 0,
          hasDanger: false,
          unavailable: true,
        };
      }),
    );
  }, [clusterId]);

  const fetchAllEventsList = useCallback(async () => {
    if (!clusterId) return;
    const listResources = getNavisApi().k8s?.listResources;
    if (!listResources) return;
    try {
      const items = await listResources({ clusterId, gvr: "v1/events" });
      if (Array.isArray(items)) {
        setListedEvents(items);
      }
    } catch {
      // gracefully skip if unavailable or RBAC denied
    }
  }, [clusterId]);

  useEffect(() => {
    if (!clusterId) return;
    void fetchOverview(clusterId);
    void fetchMetricsSnapshot(clusterId, "nodes");
    void fetchMetricsSnapshot(clusterId, "pods");
    void fetchWorkloadSummaries();
    const timer = setInterval(() => {
      void fetchOverview(clusterId);
      void fetchMetricsSnapshot(clusterId, "nodes");
      void fetchMetricsSnapshot(clusterId, "pods");
    }, 30_000);
    return () => clearInterval(timer);
  }, [
    clusterId,
    fetchOverview,
    fetchMetricsSnapshot,
    fetchWorkloadSummaries,
  ]);

  useEffect(() => {
    if (!clusterId || eventFilterMode !== "all") return;
    void fetchAllEventsList();
  }, [clusterId, eventFilterMode, fetchAllEventsList]);

  useEffect(() => {
    if (!clusterId || cluster?.status !== "access_granted") return;
    return acquireWatch(clusterId, "v1/events");
  }, [clusterId, cluster?.status, acquireWatch]);

  const warningEvents = useMemo(() => {
    const liveWarnings = Object.values(watchedEventsMap).filter(
      (ev) => getEventType(ev).toLowerCase() === "warning",
    );

    const combinedMap = new Map<string, K8sCompactItem>();
    for (const w of overview?.recentWarnings ?? []) {
      combinedMap.set(w.uid || `${w.namespace}/${w.name}`, w);
    }
    for (const w of liveWarnings) {
      combinedMap.set(w.uid || `${w.namespace}/${w.name}`, w);
    }

    return Array.from(combinedMap.values()).sort((a, b) => {
      const ta = Date.parse(getEventTimestamp(a)) || 0;
      const tb = Date.parse(getEventTimestamp(b)) || 0;
      return tb - ta;
    });
  }, [watchedEventsMap, overview?.recentWarnings]);

  const allCombinedEvents = useMemo(() => {
    const combinedMap = new Map<string, K8sCompactItem>();
    for (const w of overview?.recentWarnings ?? []) {
      combinedMap.set(w.uid || `${w.namespace}/${w.name}`, w);
    }
    for (const ev of listedEvents) {
      combinedMap.set(ev.uid || `${ev.namespace}/${ev.name}`, ev);
    }
    for (const ev of Object.values(watchedEventsMap)) {
      combinedMap.set(ev.uid || `${ev.namespace}/${ev.name}`, ev);
    }
    return Array.from(combinedMap.values()).sort((a, b) => {
      const ta = Date.parse(getEventTimestamp(a)) || 0;
      const tb = Date.parse(getEventTimestamp(b)) || 0;
      return tb - ta;
    });
  }, [watchedEventsMap, listedEvents, overview?.recentWarnings]);

  const displayedEvents = useMemo(() => {
    const source =
      eventFilterMode === "warning" ? warningEvents : allCombinedEvents;
    const q = eventSearch.trim().toLowerCase();
    if (!q) return source;
    return source.filter((ev) => {
      const inv = getEventInvolvedRef(ev);
      const reason = getEventReason(ev);
      const msg = getEventMessage(ev);
      const invLabel = inv
        ? `${inv.kind}/${inv.namespace ? `${inv.namespace}/` : ""}${inv.name}`
        : "";
      return (
        reason.toLowerCase().includes(q) ||
        msg.toLowerCase().includes(q) ||
        invLabel.toLowerCase().includes(q) ||
        ev.name.toLowerCase().includes(q) ||
        (ev.namespace ?? "").toLowerCase().includes(q)
      );
    });
  }, [eventFilterMode, warningEvents, allCombinedEvents, eventSearch]);

  const topNodes = useMemo(() => {
    const snap = metricsSnapshot?.nodes;
    if (!snap || snap.source === "none") return [];
    const entries = Object.entries(snap.items);
    if (entries.length === 0) return [];
    return entries
      .map(([name, item]) => ({ name, ...item }))
      .sort((a, b) =>
        topMetric === "cpu"
          ? b.cpuCores - a.cpuCores
          : b.memoryBytes - a.memoryBytes,
      )
      .slice(0, 5);
  }, [metricsSnapshot?.nodes, topMetric]);

  const topPods = useMemo(() => {
    const snap = metricsSnapshot?.pods;
    if (!snap || snap.source === "none") return [];
    const entries = Object.entries(snap.items);
    if (entries.length === 0) return [];
    return entries
      .map(([key, item]) => ({
        key,
        ...parsePodSnapshotKey(key),
        ...item,
      }))
      .sort((a, b) =>
        topMetric === "cpu"
          ? b.cpuCores - a.cpuCores
          : b.memoryBytes - a.memoryBytes,
      )
      .slice(0, 5);
  }, [metricsSnapshot?.pods, topMetric]);

  const hasMetricsSnapshot = topNodes.length > 0 || topPods.length > 0;
  const snapshotSource =
    metricsSnapshot?.nodes?.source && metricsSnapshot.nodes.source !== "none"
      ? metricsSnapshot.nodes.source
      : metricsSnapshot?.pods?.source && metricsSnapshot.pods.source !== "none"
        ? metricsSnapshot.pods.source
        : "none";

  const rowVirtualizer = useVirtualizer({
    count: displayedEvents.length,
    getScrollElement: () => eventsContainerRef.current,
    estimateSize: () => 56,
    overscan: 5,
  });

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        fetchOverview(clusterId),
        fetchMetricsSnapshot(clusterId, "nodes"),
        fetchMetricsSnapshot(clusterId, "pods"),
        fetchWorkloadSummaries(),
        ...(eventFilterMode === "all" ? [fetchAllEventsList()] : []),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopyEvent = (evKey: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedEventKey(evKey);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedEventKey((cur) => (cur === evKey ? null : cur));
    }, 1400);
  };

  const handleConnect = async () => {
    setConnecting(true);
    try {
      await connectCluster(clusterId);
    } finally {
      setConnecting(false);
    }
  };

  if (!cluster) {
    return (
      <div
        className={cn(
          "flex h-full items-center justify-center p-6 text-[13px]",
          className,
        )}
        style={{
          backgroundColor: "var(--bg-canvas)",
          color: "var(--text-muted)",
        }}
      >
        未找到集群信息
      </div>
    );
  }

  if (cluster.status !== "access_granted" && !overview) {
    return (
      <div
        className={cn(
          "flex h-full flex-col items-center justify-center p-8 text-center",
          className,
        )}
        style={{ backgroundColor: "var(--bg-canvas)" }}
      >
        <ClusterStatusLed status={cluster.status} size="md" showLabel />
        <h2
          className="mt-3 text-[15px] font-semibold"
          style={{ color: "var(--text-primary)" }}
        >
          {cluster.alias || cluster.name}
        </h2>
        <p
          className="mt-1 max-w-md text-[12.5px]"
          style={{ color: "var(--text-secondary)" }}
        >
          {cluster.statusMessage || "尚未连接到该集群 API Server"}
        </p>
        <Button
          variant="primary"
          size="md"
          loading={connecting}
          onClick={() => void handleConnect()}
          className="mt-4"
        >
          连接集群
        </Button>
      </div>
    );
  }

  const cpuPct = formatRatioPercent(
    overview?.cpuUsageCores ?? overview?.cpuRequestsCores,
    overview?.cpuAllocatableCores ?? overview?.cpuCapacityCores,
  );
  const memPct = formatRatioPercent(
    overview?.memoryUsageBytes ?? overview?.memoryRequestsBytes,
    overview?.memoryAllocatableBytes ?? overview?.memoryCapacityBytes,
  );
  const nodeReadyPct = formatRatioPercent(
    overview?.nodesReady,
    overview?.nodesTotal,
  );
  const clusterAccent = resolveClusterAccent(cluster);
  const envTag = getClusterEnvTag(cluster);
  const hasPodIssues =
    (overview?.podsPending ?? 0) > 0 || (overview?.podsFailed ?? 0) > 0;

  return (
    <div
      data-testid="k8s-cluster-overview"
      className={cn("flex h-full flex-col overflow-hidden", className)}
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Top Warm-Neutral Machined Header Strip */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-hairline)",
          boxShadow: "var(--specular-top)",
        }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span
              className="h-4 w-[2px] rounded-full"
              style={{ backgroundColor: clusterAccent }}
            />
            <ClusterStatusLed status={cluster.status} size="sm" />
            <h1
              className="text-[14.5px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              {cluster.alias || cluster.name}
            </h1>
          </div>

          {envTag && (
            <span
              className="rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold"
              style={{
                backgroundColor:
                  envTag.tone === "danger"
                    ? "var(--danger-soft)"
                    : envTag.tone === "warning"
                      ? "var(--warning-soft)"
                      : "var(--bg-hover)",
                color:
                  envTag.tone === "danger"
                    ? "var(--danger)"
                    : envTag.tone === "warning"
                      ? "var(--warning)"
                      : "var(--text-secondary)",
              }}
            >
              {envTag.label}
            </span>
          )}

          <span
            className="rounded-md px-2 py-0.5 font-mono text-[11.5px] tabular-nums"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-secondary)",
            }}
          >
            {overview?.k8sVersion || cluster.k8sVersion || "—"}
          </span>

          {(overview?.distribution || cluster.distribution) && (
            <span
              className="rounded-md px-2 py-0.5 text-[11.5px] font-medium"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              {overview?.distribution || cluster.distribution}
            </span>
          )}

          {overview &&
            Object.entries(overview.nodeRoles).map(([role, count]) => (
              <span
                key={role}
                className="rounded-md px-2 py-0.5 font-mono text-[11px] tabular-nums"
                style={{
                  backgroundColor: "var(--bg-code)",
                  color: "var(--text-muted)",
                }}
              >
                {role}: {count}
              </span>
            ))}

          {overview?.versionSkewDetected && (
            <span
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium"
              style={{
                backgroundColor: "var(--warning-soft)",
                color: "var(--warning)",
              }}
              title={`检测到 Kubelet 版本不一致: ${overview.kubeletVersions.join(", ")}`}
            >
              <AlertTriangle className="size-3.5" />
              <span>
                Kubelet 版本偏差 ({overview.kubeletVersions.join(" / ")})
              </span>
            </span>
          )}
        </div>

        <Button
          variant="secondary"
          size="sm"
          loading={refreshing}
          onClick={() => void handleRefresh()}
          leftIcon={<RefreshCw className="size-3.5" />}
        >
          刷新
        </Button>
      </div>

      {/* Main Content */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
        {/* 5-Card Warm-Neutral KPI Strip */}
        <div className="grid shrink-0 grid-cols-2 gap-3 lg:grid-cols-5">
          {/* Nodes Card */}
          <button
            type="button"
            onClick={() => openResourceTab(clusterId, "v1/nodes", "Nodes")}
            className="navis-elevated-hover cursor-pointer rounded-xl border p-3.5 text-left"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <div className="mb-2 flex items-center justify-between">
              <span
                className="flex size-7 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--text-muted)",
                }}
              >
                <Server className="size-3.5" />
              </span>
              <span
                className="font-mono text-[11px] font-semibold tabular-nums"
                style={{
                  color:
                    nodeReadyPct < 100 && (overview?.nodesTotal ?? 0) > 0
                      ? "var(--warning)"
                      : "var(--text-secondary)",
                }}
              >
                {nodeReadyPct}%
              </span>
            </div>
            <div
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              Nodes Ready
            </div>
            <div
              className="mt-0.5 font-mono text-[16px] font-semibold tabular-nums"
              style={{ color: "var(--text-primary)" }}
            >
              {overview?.nodesReady ?? 0} / {overview?.nodesTotal ?? 0}
            </div>
          </button>

          {/* CPU Card */}
          <div
            className="rounded-xl border p-3.5"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <div className="mb-2 flex items-center justify-between">
              <span
                className="flex size-7 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--text-muted)",
                }}
              >
                <Cpu className="size-3.5" />
              </span>
              <span
                className="font-mono text-[12px] font-semibold tabular-nums"
                style={{ color: "var(--text-secondary)" }}
              >
                {cpuPct}%
              </span>
            </div>
            <div
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              CPU
            </div>
            <div
              className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full"
              style={{
                backgroundColor:
                  "color-mix(in srgb, var(--accent) 12%, var(--bg-code))",
              }}
            >
              <div
                className="h-full rounded-full transition-[width] duration-300"
                style={{
                  width: `${cpuPct}%`,
                  backgroundColor: getUtilizationBarColor(cpuPct, "cpu"),
                }}
              />
            </div>
            <div
              className="mt-1.5 truncate font-mono text-[10.5px] tabular-nums"
              style={{ color: "var(--text-muted)" }}
            >
              {overview?.cpuUsageCores !== undefined
                ? `${overview.cpuUsageCores.toFixed(2)}`
                : `${(overview?.cpuRequestsCores ?? 0).toFixed(2)} req`}{" "}
              / {(overview?.cpuAllocatableCores ?? 0).toFixed(2)} cores
            </div>
          </div>

          {/* Memory Card */}
          <div
            className="rounded-xl border p-3.5"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <div className="mb-2 flex items-center justify-between">
              <span
                className="flex size-7 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--text-muted)",
                }}
              >
                <HardDrive className="size-3.5" />
              </span>
              <span
                className="font-mono text-[12px] font-semibold tabular-nums"
                style={{ color: "var(--text-secondary)" }}
              >
                {memPct}%
              </span>
            </div>
            <div
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              Memory
            </div>
            <div
              className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full"
              style={{
                backgroundColor:
                  "color-mix(in srgb, var(--ws-cowork) 12%, var(--bg-code))",
              }}
            >
              <div
                className="h-full rounded-full transition-[width] duration-300"
                style={{
                  width: `${memPct}%`,
                  backgroundColor: getUtilizationBarColor(memPct, "memory"),
                }}
              />
            </div>
            <div
              className="mt-1.5 truncate font-mono text-[10.5px] tabular-nums"
              style={{ color: "var(--text-muted)" }}
            >
              {overview?.memoryUsageBytes !== undefined
                ? formatBytes(overview.memoryUsageBytes)
                : `${formatBytes(overview?.memoryRequestsBytes ?? 0)} req`}{" "}
              / {formatBytes(overview?.memoryAllocatableBytes ?? 0)}
            </div>
          </div>

          {/* Pods Card */}
          <button
            type="button"
            onClick={() => openResourceTab(clusterId, "v1/pods", "Pods")}
            className="navis-elevated-hover cursor-pointer rounded-xl border p-3.5 text-left"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <div className="mb-2 flex items-center justify-between">
              <span
                className="flex size-7 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--text-muted)",
                }}
              >
                <Box className="size-3.5" />
              </span>
              <span
                className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                <Layers className="size-3" />
                <span>{overview?.namespaceCount ?? 0} ns</span>
              </span>
            </div>
            <div
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              Pods Running
            </div>
            <div className="mt-0.5 flex items-baseline justify-between gap-2">
              <span
                className="font-mono text-[16px] font-semibold tabular-nums"
                style={{ color: "var(--text-primary)" }}
              >
                {overview?.podsRunning ?? 0} / {overview?.podCount ?? 0}
              </span>
              {hasPodIssues && (
                <span
                  className="font-mono text-[10.5px] tabular-nums"
                  style={{
                    color:
                      (overview?.podsFailed ?? 0) > 0
                        ? "var(--danger)"
                        : "var(--warning)",
                  }}
                >
                  {overview?.podsPending ?? 0}P · {overview?.podsFailed ?? 0}F
                </span>
              )}
            </div>
          </button>

          {/* Warnings Card */}
          <button
            type="button"
            onClick={() => openResourceTab(clusterId, "v1/events", "Events")}
            className="navis-elevated-hover cursor-pointer rounded-xl border p-3.5 text-left"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor:
                warningEvents.length > 0
                  ? "color-mix(in srgb, var(--warning) 32%, transparent)"
                  : "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <div className="mb-2 flex items-center justify-between">
              <span
                className="flex size-7 items-center justify-center rounded-lg"
                style={{
                  backgroundColor:
                    warningEvents.length > 0
                      ? "var(--warning-soft)"
                      : "var(--bg-hover)",
                  color:
                    warningEvents.length > 0
                      ? "var(--warning)"
                      : "var(--text-muted)",
                }}
              >
                <AlertTriangle className="size-3.5" />
              </span>
              <span
                className="text-[10.5px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                Events →
              </span>
            </div>
            <div
              className="text-[11px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              Warning Events
            </div>
            <div
              className="mt-0.5 font-mono text-[16px] font-semibold tabular-nums"
              style={{
                color:
                  warningEvents.length > 0
                    ? "var(--warning)"
                    : "var(--text-primary)",
              }}
            >
              {warningEvents.length}
            </div>
          </button>
        </div>

        {/* Live Metrics Slot */}
        {overview && renderMetricsSlot ? (
          <div className="shrink-0">{renderMetricsSlot(overview)}</div>
        ) : null}

        {/* Workload Health Breakdown Card */}
        <div
          data-testid="k8s-workload-health-card"
          className="shrink-0 rounded-xl border p-4"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
            boxShadow: "var(--specular-top)",
          }}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers
                className="size-4"
                style={{ color: "var(--text-muted)" }}
              />
              <span
                className="text-[13px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                Workload Health Breakdown
              </span>
            </div>
            <span
              className="text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              点击进入对应资源列表
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            {(workloadTiles.length > 0
              ? workloadTiles
              : WORKLOAD_KINDS.map((spec) => ({
                  ...spec,
                  healthy: 0,
                  total: 0,
                  degraded: 0,
                  hasDanger: false,
                  unavailable: true,
                }))
            ).map((tile) => {
              const healthPct =
                !tile.unavailable && tile.total > 0
                  ? Math.round((tile.healthy / tile.total) * 100)
                  : 0;
              const healthBarColor =
                tile.degraded === 0
                  ? "var(--success)"
                  : tile.hasDanger
                    ? "var(--danger)"
                    : "var(--warning)";
              return (
                <button
                  key={tile.gvr}
                  type="button"
                  data-testid={`k8s-workload-tile-${tile.gvr}`}
                  onClick={() => openResourceTab(clusterId, tile.gvr, tile.title)}
                  className="navis-elevated-hover flex cursor-pointer flex-col justify-between gap-2 rounded-lg border px-3 py-2.5 text-left"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor:
                      !tile.unavailable && tile.degraded > 0
                        ? tile.hasDanger
                          ? "color-mix(in srgb, var(--danger) 28%, transparent)"
                          : "color-mix(in srgb, var(--warning) 28%, transparent)"
                        : "var(--border-subtle)",
                  }}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span style={{ color: "var(--text-muted)" }}>
                          {renderWorkloadIcon(tile.gvr)}
                        </span>
                        <span
                          className="truncate text-[11.5px] font-medium"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {tile.label}
                        </span>
                      </div>
                      <div
                        className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {tile.unavailable
                          ? "—"
                          : `${tile.healthy} / ${tile.total}`}
                      </div>
                    </div>

                    {!tile.unavailable && tile.degraded > 0 ? (
                      <span
                        className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums"
                        style={{
                          backgroundColor: tile.hasDanger
                            ? "var(--danger-soft)"
                            : "var(--warning-soft)",
                          color: tile.hasDanger
                            ? "var(--danger)"
                            : "var(--warning)",
                        }}
                      >
                        {tile.degraded} degraded
                      </span>
                    ) : !tile.unavailable && tile.total > 0 ? (
                      <span
                        className="shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                        style={{
                          backgroundColor: "var(--success-soft)",
                          color: "var(--success)",
                        }}
                      >
                        Healthy
                      </span>
                    ) : null}
                  </div>
                  {!tile.unavailable && tile.total > 0 && (
                    <div
                      className="h-[3px] w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: "var(--bg-code)" }}
                    >
                      <div
                        className="h-full rounded-full transition-[width] duration-300"
                        style={{
                          width: `${healthPct}%`,
                          backgroundColor: healthBarColor,
                        }}
                      />
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Top CPU / Memory Nodes & Pods Card */}
        <div
          data-testid="k8s-top-metrics-card"
          className="shrink-0 rounded-xl border p-4"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
            boxShadow: "var(--specular-top)",
          }}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {topMetric === "cpu" ? (
                <Cpu className="size-4" style={{ color: "var(--accent)" }} />
              ) : (
                <HardDrive
                  className="size-4"
                  style={{ color: "var(--ws-cowork)" }}
                />
              )}
              <span
                className="text-[13px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                Top Resource Consumers
              </span>
              {snapshotSource !== "none" && (
                <span
                  className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px]"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    color: "var(--text-muted)",
                  }}
                >
                  {snapshotSource}
                </span>
              )}
            </div>

            <SegmentedControl
              options={TOP_METRIC_OPTIONS}
              value={topMetric}
              onChange={setTopMetric}
              size="sm"
              ariaLabel="切换资源排序指标"
            />
          </div>

          {!hasMetricsSnapshot ? (
            <div
              className="rounded-lg border px-3 py-5 text-center text-[12px]"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-muted)",
              }}
            >
              未检测到 metrics-server / Prometheus 快照
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Top 5 Nodes */}
              <div className="space-y-2">
                <div
                  className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  <span>Top 5 Nodes</span>
                  <span>{topMetric === "cpu" ? "CPU" : "Memory"}</span>
                </div>
                {topNodes.length === 0 ? (
                  <div
                    className="rounded-lg border px-3 py-4 text-center text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-muted)",
                    }}
                  >
                    暂无节点指标数据
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {(() => {
                      const peak =
                        topMetric === "cpu"
                          ? Math.max(...topNodes.map((n) => n.cpuCores), 0)
                          : Math.max(...topNodes.map((n) => n.memoryBytes), 0);
                      return topNodes.map((node) => {
                        const val =
                          topMetric === "cpu" ? node.cpuCores : node.memoryBytes;
                        const pct =
                          peak > 0
                            ? Math.min(100, Math.max(4, Math.round((val / peak) * 100)))
                            : 0;
                        return (
                          <button
                            key={node.name}
                            type="button"
                            onClick={() =>
                              void openResourceDetail(tabId, {
                                clusterId,
                                gvr: "v1/nodes",
                                kind: "Node",
                                name: node.name,
                              })
                            }
                            className="navis-row-hover w-full cursor-pointer rounded-lg border px-3 py-2 text-left"
                            style={{
                              backgroundColor: "var(--bg-canvas)",
                              borderColor: "var(--border-hairline)",
                            }}
                          >
                            <div className="flex items-center justify-between gap-2 text-[12px]">
                              <span
                                className="truncate font-medium"
                                style={{ color: "var(--text-primary)" }}
                                title={node.name}
                              >
                                {node.name}
                              </span>
                              <span
                                className="shrink-0 font-mono text-[11.5px] font-medium tabular-nums"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {topMetric === "cpu"
                                  ? formatCpuUsage(node.cpuCores)
                                  : formatBytes(node.memoryBytes)}
                              </span>
                            </div>
                            <div
                              className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full"
                              style={{
                                backgroundColor:
                                  topMetric === "cpu"
                                    ? "color-mix(in srgb, var(--accent) 12%, var(--bg-code))"
                                    : "color-mix(in srgb, var(--ws-cowork) 12%, var(--bg-code))",
                              }}
                            >
                              <div
                                className="h-full rounded-full transition-[width] duration-300"
                                style={{
                                  width: `${pct}%`,
                                  background:
                                    topMetric === "cpu"
                                      ? "linear-gradient(90deg, color-mix(in srgb, var(--accent) 72%, transparent), var(--accent))"
                                      : "linear-gradient(90deg, color-mix(in srgb, var(--ws-cowork) 72%, transparent), var(--ws-cowork))",
                                }}
                              />
                            </div>
                          </button>
                        );
                      });
                    })()}
                  </div>
                )}
              </div>

              {/* Top 5 Pods */}
              <div className="space-y-2">
                <div
                  className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  <span>Top 5 Pods</span>
                  <span>{topMetric === "cpu" ? "CPU" : "Memory"}</span>
                </div>
                {topPods.length === 0 ? (
                  <div
                    className="rounded-lg border px-3 py-4 text-center text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-muted)",
                    }}
                  >
                    暂无 Pod 指标数据
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {(() => {
                      const peak =
                        topMetric === "cpu"
                          ? Math.max(...topPods.map((p) => p.cpuCores), 0)
                          : Math.max(...topPods.map((p) => p.memoryBytes), 0);
                      return topPods.map((pod) => {
                        const val =
                          topMetric === "cpu" ? pod.cpuCores : pod.memoryBytes;
                        const pct =
                          peak > 0
                            ? Math.min(100, Math.max(4, Math.round((val / peak) * 100)))
                            : 0;
                        return (
                          <button
                            key={pod.key}
                            type="button"
                            onClick={() =>
                              void openResourceDetail(tabId, {
                                clusterId,
                                gvr: "v1/pods",
                                kind: "Pod",
                                name: pod.name,
                                namespace: pod.namespace,
                              })
                            }
                            className="navis-row-hover w-full cursor-pointer rounded-lg border px-3 py-2 text-left"
                            style={{
                              backgroundColor: "var(--bg-canvas)",
                              borderColor: "var(--border-hairline)",
                            }}
                          >
                            <div className="flex items-center justify-between gap-2 text-[12px]">
                              <div className="flex min-w-0 items-center gap-1.5">
                                {pod.namespace && (
                                  <span
                                    className="shrink-0 rounded px-1 py-0.2 font-mono text-[10px]"
                                    style={{
                                      backgroundColor: "var(--bg-code)",
                                      color: "var(--text-muted)",
                                    }}
                                  >
                                    {pod.namespace}
                                  </span>
                                )}
                                <span
                                  className="truncate font-medium"
                                  style={{ color: "var(--text-primary)" }}
                                  title={pod.key}
                                >
                                  {pod.name}
                                </span>
                              </div>
                              <span
                                className="shrink-0 font-mono text-[11.5px] font-medium tabular-nums"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {topMetric === "cpu"
                                  ? formatCpuUsage(pod.cpuCores)
                                  : formatBytes(pod.memoryBytes)}
                              </span>
                            </div>
                            <div
                              className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full"
                              style={{
                                backgroundColor:
                                  topMetric === "cpu"
                                    ? "color-mix(in srgb, var(--accent) 12%, var(--bg-code))"
                                    : "color-mix(in srgb, var(--ws-cowork) 12%, var(--bg-code))",
                              }}
                            >
                              <div
                                className="h-full rounded-full transition-[width] duration-300"
                                style={{
                                  width: `${pct}%`,
                                  background:
                                    topMetric === "cpu"
                                      ? "linear-gradient(90deg, color-mix(in srgb, var(--accent) 72%, transparent), var(--accent))"
                                      : "linear-gradient(90deg, color-mix(in srgb, var(--ws-cowork) 72%, transparent), var(--ws-cowork))",
                                }}
                              />
                            </div>
                          </button>
                        );
                      });
                    })()}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Cluster Issues (Virtualized Events Feed) */}
        <div
          className="flex min-h-[240px] flex-1 flex-col overflow-hidden rounded-xl border"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
            boxShadow: "var(--specular-top)",
          }}
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center gap-2">
              <Activity
                className="size-4"
                style={{
                  color:
                    warningEvents.length > 0
                      ? "var(--warning)"
                      : "var(--text-muted)",
                }}
              />
              <span
                className="text-[13px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {eventFilterMode === "warning"
                  ? "Cluster Issues (Warning Events)"
                  : "Cluster Events"}
              </span>
              <span
                className="rounded-full px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums"
                style={{
                  backgroundColor:
                    eventFilterMode === "warning" && displayedEvents.length > 0
                      ? "var(--warning-soft)"
                      : "var(--bg-code)",
                  color:
                    eventFilterMode === "warning" && displayedEvents.length > 0
                      ? "var(--warning)"
                      : "var(--text-muted)",
                }}
              >
                {displayedEvents.length}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                className="flex h-7 w-48 items-center gap-1.5 rounded-lg border px-2"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                }}
              >
                <Search
                  className="size-3 shrink-0"
                  style={{ color: "var(--text-muted)" }}
                />
                <input
                  type="text"
                  value={eventSearch}
                  onChange={(e) => setEventSearch(e.target.value)}
                  placeholder="过滤事件原因 / 对象 / 消息..."
                  className="w-full bg-transparent text-[11.5px] outline-none placeholder:text-[var(--text-muted)]"
                  style={{ color: "var(--text-primary)" }}
                />
              </div>

              <SegmentedControl
                options={EVENT_FILTER_OPTIONS}
                value={eventFilterMode}
                onChange={setEventFilterMode}
                size="sm"
                ariaLabel="切换事件过滤级别"
              />

              <button
                type="button"
                onClick={() => openResourceTab(clusterId, "v1/events", "Events")}
                className="cursor-pointer text-[11.5px] font-medium hover:underline"
                style={{ color: "var(--accent)" }}
              >
                全部事件 →
              </button>
            </div>
          </div>

          {displayedEvents.length === 0 ? (
            <div
              className="flex flex-1 items-center justify-center py-10 text-[12.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              {eventSearch.trim()
                ? "没有匹配当前过滤条件的事件"
                : eventFilterMode === "warning"
                  ? "当前无 Warning 级别异常事件"
                  : "暂无集群事件"}
            </div>
          ) : (
            <div
              ref={eventsContainerRef}
              className="min-h-0 flex-1 overflow-y-auto"
            >
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  position: "relative",
                  width: "100%",
                }}
              >
                {rowVirtualizer.getVirtualItems().map((vRow) => {
                  const ev = displayedEvents[vRow.index];
                  if (!ev) return null;
                  const evKey = ev.uid || `${ev.namespace}/${ev.name}`;
                  const inv = getEventInvolvedRef(ev);
                  const msg = getEventMessage(ev);
                  const ts = getEventTimestamp(ev);
                  const count = getEventCount(ev);
                  const isWarning = getEventType(ev).toLowerCase() === "warning";
                  const copyText = [
                    inv
                      ? `${inv.kind}/${inv.namespace ? `${inv.namespace}/` : ""}${inv.name}`
                      : ev.name,
                    msg,
                    ev.namespace ? `ns=${ev.namespace}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ");

                  return (
                    <div
                      key={ev.uid || vRow.key}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                        borderColor: "var(--border-hairline)",
                      }}
                      className="navis-row-hover flex items-center justify-between gap-3 border-b px-4"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (inv) {
                            void openResourceDetail(tabId, {
                              clusterId,
                              gvr: inv.gvr,
                              name: inv.name,
                              namespace: inv.namespace,
                              kind: inv.kind,
                            });
                          } else {
                            void openResourceDetail(tabId, {
                              clusterId,
                              gvr: "v1/events",
                              name: ev.name,
                              namespace: ev.namespace,
                              kind: "Event",
                              uid: ev.uid,
                            });
                          }
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                      >
                        {isWarning ? (
                          <AlertTriangle
                            className="size-4 shrink-0"
                            style={{ color: "var(--warning)" }}
                          />
                        ) : (
                          <Activity
                            className="size-4 shrink-0"
                            style={{ color: "var(--text-muted)" }}
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {inv && (
                              <span
                                className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium"
                                style={{
                                  backgroundColor: "var(--bg-code)",
                                  color: "var(--text-primary)",
                                }}
                              >
                                {inv.kind}/{inv.namespace ? `${inv.namespace}/` : ""}
                                {inv.name}
                              </span>
                            )}
                            <span
                              className="truncate text-[12px]"
                              style={{ color: "var(--text-primary)" }}
                              title={msg}
                            >
                              {msg}
                            </span>
                            {count > 1 && (
                              <span
                                className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums"
                                style={{
                                  backgroundColor: isWarning
                                    ? "var(--warning-soft)"
                                    : "var(--bg-code)",
                                  color: isWarning
                                    ? "var(--warning)"
                                    : "var(--text-muted)",
                                }}
                              >
                                ×{count}
                              </span>
                            )}
                          </div>
                          <div
                            className="mt-0.5 text-[10.5px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {ts ? formatShortTime(ts) : "刚刚"}
                            {ev.namespace ? ` · ns: ${ev.namespace}` : ""}
                          </div>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <IconButton
                          size="xs"
                          variant="ghost"
                          aria-label={`复制事件 ${evKey}`}
                          title={copiedEventKey === evKey ? "已复制" : "复制事件详情"}
                          onClick={() => handleCopyEvent(evKey, copyText)}
                          icon={
                            copiedEventKey === evKey ? (
                              <Check
                                className="size-3"
                                style={{ color: "var(--success)" }}
                              />
                            ) : (
                              <Copy className="size-3" />
                            )
                          }
                        />

                        <Button
                          variant="ai"
                          size="xs"
                          loading={diagnosingKey === evKey}
                          leftIcon={<Sparkles className="size-3" />}
                          onClick={async () => {
                            const target = inv ?? {
                              kind: ev.kind,
                              name: ev.name,
                              namespace: ev.namespace,
                              gvr: ev.gvr,
                            };
                            const contextParts = [
                              inv ? `${inv.kind}/${inv.name}` : ev.name,
                              msg,
                              count > 1 ? `count=${count}` : "",
                              ts ? `lastSeen=${ts}` : "",
                            ].filter(Boolean);
                            setDiagnosingKey(evKey);
                            try {
                              await sendToCoworkDiagnosis({
                                clusterId,
                                clusterName: cluster.alias || cluster.name,
                                gvr: target.gvr,
                                kind: target.kind,
                                name: target.name,
                                namespace: target.namespace,
                                warningSummary: contextParts.join(" · "),
                              });
                            } finally {
                              setDiagnosingKey((prev) =>
                                prev === evKey ? null : prev,
                              );
                            }
                          }}
                        >
                          AI 诊断
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

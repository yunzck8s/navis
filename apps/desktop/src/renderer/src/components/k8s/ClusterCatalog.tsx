import type { K8sClusterSummary } from "@navis/ipc-contract";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronsUpDown,
  ChevronUp,
  Layers,
  Pin,
  PinOff,
  Plug,
  Plus,
  PowerOff,
  RefreshCw,
  Search,
  Server,
  Settings,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { getClusterEnvTag, resolveClusterAccent } from "../../lib/k8sTheme";
import { cn } from "../../lib/utils";
import { useK8sStore } from "../../store/useK8sStore";
import {
  Button,
  ConfirmDialog,
  IconButton,
  SegmentedControl,
  type SegmentedControlOption,
} from "../ui";
import { ClusterStatusLed } from "./ResourceStatusBadge";

export interface ClusterCatalogProps {
  tabId?: string;
  className?: string;
}

type SourceFilter = "all" | "default" | "custom" | "env";
type EnvFilter = "all" | "prod" | "staging" | "dev";
type CatalogSortKey = "name" | "status" | "version";
type CatalogSortDir = "asc" | "desc";

const SOURCE_FILTER_OPTIONS: readonly SegmentedControlOption<SourceFilter>[] = [
  { value: "all", label: "全部" },
  { value: "default", label: "Default" },
  { value: "custom", label: "Custom" },
  { value: "env", label: "Env" },
];

const ENV_FILTER_OPTIONS: readonly { value: EnvFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "prod", label: "PROD" },
  { value: "staging", label: "STAGING" },
  { value: "dev", label: "DEV" },
];

const STATUS_SORT_RANK: Record<K8sClusterSummary["status"], number> = {
  access_granted: 0,
  connecting: 1,
  disconnected: 2,
  offline: 3,
  access_denied: 4,
  error: 5,
};

function matchesEnvFilter(
  cluster: K8sClusterSummary,
  filter: EnvFilter,
): boolean {
  if (filter === "all") return true;
  const tag = getClusterEnvTag(cluster);
  if (!tag) return false;
  if (filter === "prod") return tag.label === "PROD";
  if (filter === "staging") {
    return (
      tag.label === "STAGING" ||
      tag.label === "STAGE" ||
      tag.label === "UAT"
    );
  }
  return tag.label === "DEV" || tag.label === "TEST";
}

function parseK8sVersionParts(
  ver?: string,
): [number, number, number] | null {
  if (!ver) return null;
  const m = /v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(ver.trim());
  if (!m) return null;
  return [
    Number.parseInt(m[1], 10),
    Number.parseInt(m[2], 10),
    m[3] ? Number.parseInt(m[3], 10) : 0,
  ];
}

function compareClusters(
  a: K8sClusterSummary,
  b: K8sClusterSummary,
  key: CatalogSortKey,
  dir: CatalogSortDir,
): number {
  const mult = dir === "asc" ? 1 : -1;
  let cmp = 0;
  if (key === "name") {
    cmp = (a.alias || a.name).localeCompare(b.alias || b.name, undefined, {
      sensitivity: "base",
    });
  } else if (key === "status") {
    cmp =
      (STATUS_SORT_RANK[a.status] ?? 99) - (STATUS_SORT_RANK[b.status] ?? 99);
  } else {
    const va = parseK8sVersionParts(a.k8sVersion);
    const vb = parseK8sVersionParts(b.k8sVersion);
    if (!va && !vb) {
      cmp = (a.k8sVersion ?? "").localeCompare(b.k8sVersion ?? "");
    } else if (!va) {
      return 1;
    } else if (!vb) {
      return -1;
    } else {
      cmp = va[0] - vb[0] || va[1] - vb[1] || va[2] - vb[2];
    }
  }
  if (cmp !== 0) return cmp * mult;
  return (a.alias || a.name).localeCompare(b.alias || b.name, undefined, {
    sensitivity: "base",
  });
}

function getClusterMonogram(cluster: K8sClusterSummary): string {
  const label = (cluster.alias || cluster.name || "K8").trim();
  const parts = label.split(/[-_\s.]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
  }
  return label.slice(0, 2).toUpperCase();
}

export function ClusterCatalog({ className }: ClusterCatalogProps) {
  const clusters = useK8sStore((s) => s.clusters);
  const clustersLoading = useK8sStore((s) => s.clustersLoading);
  const activeClusterId = useK8sStore((s) => s.activeClusterId);
  const openedClusterIds = useK8sStore((s) => s.openedClusterIds);
  const bootstrapK8s = useK8sStore((s) => s.bootstrapK8s);
  const selectCluster = useK8sStore((s) => s.selectCluster);
  const connectCluster = useK8sStore((s) => s.connectCluster);
  const disconnectCluster = useK8sStore((s) => s.disconnectCluster);
  const updateClusterPrefs = useK8sStore((s) => s.updateClusterPrefs);
  const rescanKubeconfigSources = useK8sStore(
    (s) => s.rescanKubeconfigSources,
  );
  const openClusterSettings = useK8sStore((s) => s.openClusterSettings);

  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [envFilter, setEnvFilter] = useState<EnvFilter>("all");
  const [sortKey, setSortKey] = useState<CatalogSortKey | null>(null);
  const [sortDir, setSortDir] = useState<CatalogSortDir>("asc");
  const [rescanning, setRescanning] = useState(false);
  const [pendingActionByCluster, setPendingActionByCluster] = useState<
    Record<string, "connect" | "disconnect" | undefined>
  >({});
  const [disconnectTarget, setDisconnectTarget] =
    useState<K8sClusterSummary | null>(null);

  useEffect(() => {
    void bootstrapK8s();
  }, [bootstrapK8s]);

  const openedSet = useMemo(
    () => new Set(openedClusterIds),
    [openedClusterIds],
  );

  const kpiStats = useMemo(() => {
    let connected = 0;
    let issues = 0;
    for (const c of clusters) {
      if (c.status === "access_granted") {
        connected += 1;
      } else if (
        c.status === "error" ||
        c.status === "offline" ||
        c.status === "access_denied"
      ) {
        issues += 1;
      }
    }
    return {
      total: clusters.length,
      connected,
      opened: openedClusterIds.filter((id) =>
        clusters.some((c) => c.id === id),
      ).length,
      issues,
    };
  }, [clusters, openedClusterIds]);

  const filteredClusters = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = clusters.filter((c) => {
      if (sourceFilter !== "all") {
        const srcType = c.sourceType as string;
        if (sourceFilter === "custom") {
          if (
            srcType !== "custom" &&
            srcType !== "file" &&
            srcType !== "directory"
          ) {
            return false;
          }
        } else if (srcType !== sourceFilter) {
          return false;
        }
      }
      if (!matchesEnvFilter(c, envFilter)) {
        return false;
      }
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.alias ?? "").toLowerCase().includes(q) ||
        c.contextName.toLowerCase().includes(q) ||
        c.serverUrl.toLowerCase().includes(q) ||
        c.sourcePath.toLowerCase().includes(q)
      );
    });
    if (sortKey) {
      return [...filtered].sort((a, b) =>
        compareClusters(a, b, sortKey, sortDir),
      );
    }
    return [...filtered].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [clusters, query, sourceFilter, envFilter, sortKey, sortDir]);

  const handleToggleSort = (key: CatalogSortKey) => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortKey(null);
      setSortDir("asc");
    }
  };

  const renderSortIcon = (key: CatalogSortKey) => {
    if (sortKey !== key) {
      return <ChevronsUpDown className="size-3 opacity-45" />;
    }
    return sortDir === "asc" ? (
      <ChevronUp className="size-3" />
    ) : (
      <ChevronDown className="size-3" />
    );
  };

  const handleRescan = async () => {
    setRescanning(true);
    try {
      await rescanKubeconfigSources();
    } finally {
      setRescanning(false);
    }
  };

  const handleTogglePin = (cluster: K8sClusterSummary) => {
    void updateClusterPrefs({
      clusterId: cluster.id,
      pinned: !cluster.pinned,
    });
  };

  const handleConnectRow = async (clusterId: string) => {
    setPendingActionByCluster((prev) => ({ ...prev, [clusterId]: "connect" }));
    try {
      await connectCluster(clusterId);
    } finally {
      setPendingActionByCluster((prev) => ({
        ...prev,
        [clusterId]: undefined,
      }));
    }
  };

  return (
    <div
      data-testid="k8s-cluster-catalog"
      className={cn("flex h-full flex-col overflow-hidden", className)}
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Header & Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-hairline)",
          boxShadow: "var(--specular-top)",
        }}
      >
        <div>
          <h1
            className="text-[15px] font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            Kubernetes 集群首页
          </h1>
          <p
            className="text-[12px]"
            style={{ color: "var(--text-secondary)" }}
          >
            点击任意集群将在左侧栏打开工作区（凭证仅保留在宿主机安全内存）
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex h-8 w-56 items-center gap-1.5 rounded-lg border px-2.5"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-default)",
            }}
          >
            <Search
              className="size-3.5 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索集群 / Context / Endpoint..."
              className="w-full bg-transparent text-[12px] outline-none placeholder:text-[var(--text-muted)]"
              style={{ color: "var(--text-primary)" }}
            />
          </div>

          <SegmentedControl
            options={SOURCE_FILTER_OPTIONS}
            value={sourceFilter}
            onChange={setSourceFilter}
            size="sm"
            ariaLabel="过滤集群来源"
          />

          <div
            role="group"
            aria-label="按环境过滤"
            data-testid="k8s-catalog-env-filter"
            className="inline-flex items-center gap-1"
          >
            {ENV_FILTER_OPTIONS.map((opt) => {
              const active = envFilter === opt.value;
              const pillStyle = active
                ? opt.value === "prod"
                  ? {
                      backgroundColor: "var(--danger-soft)",
                      borderColor:
                        "color-mix(in srgb, var(--danger) 30%, transparent)",
                      color: "var(--danger)",
                    }
                  : opt.value === "staging"
                    ? {
                        backgroundColor: "var(--warning-soft)",
                        borderColor:
                          "color-mix(in srgb, var(--warning) 30%, transparent)",
                        color: "var(--warning)",
                      }
                    : {
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-default)",
                        color: "var(--text-primary)",
                      }
                : {
                    backgroundColor: "transparent",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  };
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setEnvFilter(opt.value)}
                  className="h-7 cursor-pointer rounded-full border px-2.5 text-[11px] font-semibold transition-colors hover:bg-[var(--bg-hover)]"
                  style={pillStyle}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <Button
            variant="secondary"
            size="md"
            loading={rescanning || clustersLoading}
            onClick={() => void handleRescan()}
            leftIcon={<RefreshCw className="size-3.5" />}
          >
            重新扫描
          </Button>

          <Button
            variant="primary"
            size="md"
            data-testid="k8s-catalog-add-config-btn"
            onClick={() => openClusterSettings(null)}
            leftIcon={<Plus className="size-3.5" />}
          >
            新增集群配置
          </Button>
        </div>
      </div>

      {/* Content */}
      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
        {/* Warm-neutral 4-Card KPI Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div
            className="navis-elevated-hover flex items-center justify-between rounded-xl border px-3.5 py-2.5"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <div className="flex items-center gap-2">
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
                className="text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                总集群
              </span>
            </div>
            <span
              className="font-mono text-[16px] font-semibold tabular-nums"
              style={{ color: "var(--text-primary)" }}
            >
              {kpiStats.total}
            </span>
          </div>

          <div
            className="navis-elevated-hover flex items-center justify-between rounded-xl border px-3.5 py-2.5"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <div className="flex items-center gap-2">
              <span
                className="flex size-7 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--text-muted)",
                }}
              >
                <CheckCircle2 className="size-3.5" />
              </span>
              <span
                className="text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                已连接
              </span>
            </div>
            <span
              className="font-mono text-[16px] font-semibold tabular-nums"
              style={{
                color:
                  kpiStats.connected > 0
                    ? "var(--success)"
                    : "var(--text-primary)",
              }}
            >
              {kpiStats.connected}
            </span>
          </div>

          <div
            className="navis-elevated-hover flex items-center justify-between rounded-xl border px-3.5 py-2.5"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <div className="flex items-center gap-2">
              <span
                className="flex size-7 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--text-muted)",
                }}
              >
                <Layers className="size-3.5" />
              </span>
              <span
                className="text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                已打开
              </span>
            </div>
            <span
              className="font-mono text-[16px] font-semibold tabular-nums"
              style={{ color: "var(--text-primary)" }}
            >
              {kpiStats.opened}
            </span>
          </div>

          <div
            className="navis-elevated-hover flex items-center justify-between rounded-xl border px-3.5 py-2.5"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor:
                kpiStats.issues > 0
                  ? "color-mix(in srgb, var(--danger) 28%, transparent)"
                  : "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <div className="flex items-center gap-2">
              <span
                className="flex size-7 items-center justify-center rounded-lg"
                style={{
                  backgroundColor:
                    kpiStats.issues > 0
                      ? "var(--danger-soft)"
                      : "var(--bg-hover)",
                  color:
                    kpiStats.issues > 0
                      ? "var(--danger)"
                      : "var(--text-muted)",
                }}
              >
                <AlertTriangle className="size-3.5" />
              </span>
              <span
                className="text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                异常离线
              </span>
            </div>
            <span
              className="font-mono text-[16px] font-semibold tabular-nums"
              style={{
                color:
                  kpiStats.issues > 0 ? "var(--danger)" : "var(--text-muted)",
              }}
            >
              {kpiStats.issues}
            </span>
          </div>
        </div>

        {/* Table Content */}
        {filteredClusters.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center rounded-2xl border py-16 text-center"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <Server
              className="mb-3 size-9"
              style={{ color: "var(--text-muted)" }}
            />
            <p
              className="text-[13.5px] font-medium"
              style={{ color: "var(--text-primary)" }}
            >
              未找到匹配的 Kubernetes 集群
            </p>
            <p
              className="mt-1 max-w-md text-[12px]"
              style={{ color: "var(--text-secondary)" }}
            >
              请检查 ~/.kube/config，或点击右上角「+ 新增集群配置」导入 Kubeconfig YAML / 文件 / 目录。
            </p>
          </div>
        ) : (
          <div
            className="overflow-hidden rounded-xl border"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              boxShadow: "var(--specular-top)",
            }}
          >
            <table className="w-full border-collapse text-left text-[12.5px]">
              <thead>
                <tr
                  className="border-b text-[11px] font-semibold uppercase tracking-wider"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-muted)",
                  }}
                >
                  <th
                    className="px-3.5 py-2.5"
                    aria-sort={
                      sortKey === "name"
                        ? sortDir === "asc"
                          ? "ascending"
                          : "descending"
                        : "none"
                    }
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleSort("name")}
                      className="inline-flex cursor-pointer items-center gap-1 uppercase transition-colors hover:text-[var(--text-primary)]"
                    >
                      <span>名称</span>
                      {renderSortIcon("name")}
                    </button>
                  </th>
                  <th
                    className="px-3 py-2.5"
                    aria-sort={
                      sortKey === "status"
                        ? sortDir === "asc"
                          ? "ascending"
                          : "descending"
                        : "none"
                    }
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleSort("status")}
                      className="inline-flex cursor-pointer items-center gap-1 uppercase transition-colors hover:text-[var(--text-primary)]"
                    >
                      <span>状态</span>
                      {renderSortIcon("status")}
                    </button>
                  </th>
                  <th
                    className="px-3 py-2.5"
                    aria-sort={
                      sortKey === "version"
                        ? sortDir === "asc"
                          ? "ascending"
                          : "descending"
                        : "none"
                    }
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleSort("version")}
                      className="inline-flex cursor-pointer items-center gap-1 uppercase transition-colors hover:text-[var(--text-primary)]"
                    >
                      <span>版本 / 发行版</span>
                      {renderSortIcon("version")}
                    </button>
                  </th>
                  <th className="px-3 py-2.5">来源</th>
                  <th className="px-3 py-2.5">Endpoint</th>
                  <th className="px-3.5 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredClusters.map((c) => {
                  const isActive = c.id === activeClusterId;
                  const isOpened = openedSet.has(c.id);
                  const accent = resolveClusterAccent(c);
                  const displayName = c.alias || c.name;
                  const envTag = getClusterEnvTag(c);
                  const pendingAction = pendingActionByCluster[c.id];
                  return (
                    <tr
                      key={c.id}
                      data-testid={`k8s-catalog-row-${c.id}`}
                      onClick={() => void selectCluster(c.id)}
                      className="navis-row-hover relative cursor-pointer border-b last:border-b-0"
                      style={{
                        borderColor: "var(--border-hairline)",
                        backgroundColor: isActive
                          ? "var(--bg-active)"
                          : undefined,
                      }}
                    >
                      <td className="relative px-3.5 py-2.5">
                        {isActive && (
                          <span
                            className="absolute top-1.5 bottom-1.5 left-0 w-[2px] rounded-r-full"
                            style={{ backgroundColor: accent }}
                          />
                        )}
                        <div className="flex items-center gap-2.5 pl-1">
                          <span
                            className="relative flex size-8 shrink-0 items-center justify-center rounded-lg border text-[11px] font-semibold"
                            style={{
                              backgroundColor: "var(--bg-hover)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {getClusterMonogram(c)}
                            <span
                              className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full"
                              style={{ backgroundColor: accent }}
                            />
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="truncate font-semibold"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {displayName}
                              </span>
                              {c.pinned && (
                                <Pin
                                  aria-label="已置顶"
                                  className="size-3 shrink-0"
                                  style={{ color: "var(--text-muted)" }}
                                />
                              )}
                              {envTag && (
                                <span
                                  className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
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
                              {isOpened && (
                                <span
                                  className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                                  style={{
                                    backgroundColor: "var(--bg-hover)",
                                    color: "var(--text-secondary)",
                                  }}
                                >
                                  已在左侧打开
                                </span>
                              )}
                            </div>
                            <div
                              className="truncate text-[11px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {c.contextName}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <div>
                          <ClusterStatusLed status={c.status} showLabel />
                          {c.statusMessage &&
                            !(
                              c.status === "access_granted" &&
                              c.statusMessage.trim().toLowerCase() ===
                                "connected"
                            ) && (
                              <div
                                className="mt-0.5 max-w-[220px] truncate text-[11px]"
                                style={{
                                  color:
                                    c.status === "error" ||
                                    c.status === "access_denied"
                                      ? "var(--danger)"
                                      : c.status === "offline"
                                        ? "var(--warning)"
                                        : "var(--text-muted)",
                                }}
                                title={c.statusMessage}
                              >
                                {c.statusMessage}
                              </div>
                            )}
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="rounded-md px-1.5 py-0.5 font-mono text-[11.5px] tabular-nums"
                            style={{
                              backgroundColor: "var(--bg-code)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {c.k8sVersion || "—"}
                          </span>
                          {c.distribution && (
                            <span
                              className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                              style={{
                                backgroundColor: "var(--bg-hover)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              {c.distribution}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <div
                          className="flex items-center gap-1.5"
                          title={c.sourcePath}
                        >
                          <span
                            className="inline-block rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                            style={{
                              backgroundColor: "var(--bg-code)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {c.sourceType}
                          </span>
                          {c.sourcePath && (
                            <span
                              className="max-w-[110px] truncate font-mono text-[11px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {c.sourcePath.split(/[/\\]/).pop()}
                            </span>
                          )}
                        </div>
                      </td>

                      <td
                        className="max-w-[240px] truncate px-3 py-2.5 font-mono text-[11.5px]"
                        style={{ color: "var(--text-secondary)" }}
                        title={c.serverUrl}
                      >
                        {c.serverUrl}
                      </td>

                      <td
                        className="px-3.5 py-2.5 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          <IconButton
                            size="sm"
                            variant="ghost"
                            onClick={() => handleTogglePin(c)}
                            title={c.pinned ? "取消收藏置顶" : "收藏置顶"}
                            aria-label={c.pinned ? "取消收藏置顶" : "收藏置顶"}
                            icon={
                              c.pinned ? (
                                <Pin
                                  className="size-3.5"
                                  style={{ color: "var(--text-primary)" }}
                                />
                              ) : (
                                <PinOff className="size-3.5" />
                              )
                            }
                          />

                          {c.status === "access_granted" ? (
                            <IconButton
                              size="sm"
                              variant="ghost"
                              loading={pendingAction === "disconnect"}
                              data-testid={`k8s-catalog-disconnect-${c.id}`}
                              onClick={() => setDisconnectTarget(c)}
                              title="断开连接"
                              aria-label={`断开连接 ${displayName}`}
                              icon={<PowerOff className="size-3.5" />}
                            />
                          ) : (
                            <IconButton
                              size="sm"
                              variant="ghost"
                              loading={pendingAction === "connect"}
                              data-testid={`k8s-catalog-connect-${c.id}`}
                              onClick={() => void handleConnectRow(c.id)}
                              title="连接集群"
                              aria-label={`连接集群 ${displayName}`}
                              icon={<Plug className="size-3.5" />}
                            />
                          )}

                          <IconButton
                            size="sm"
                            variant="ghost"
                            onClick={() => openClusterSettings(c.id)}
                            title="集群设置"
                            aria-label={`集群设置 ${displayName}`}
                            icon={<Settings className="size-3.5" />}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={disconnectTarget !== null}
        onClose={() => setDisconnectTarget(null)}
        tone="warning"
        title="断开集群连接"
        description="断开后将关闭该集群的 API 会话与实时 Watch 订阅。"
        target={
          disconnectTarget
            ? {
                cluster: disconnectTarget.alias || disconnectTarget.name,
                name: disconnectTarget.contextName,
              }
            : undefined
        }
        impactNote="您可以随时在集群目录或左侧导轨重新连接该集群。"
        confirmLabel="断开连接"
        onConfirm={async () => {
          if (!disconnectTarget) return;
          const targetId = disconnectTarget.id;
          setPendingActionByCluster((prev) => ({
            ...prev,
            [targetId]: "disconnect",
          }));
          try {
            const updated = await disconnectCluster(targetId);
            if (!updated) {
              return { ok: false, error: "断开集群连接失败，请重试" };
            }
            return { ok: true };
          } finally {
            setPendingActionByCluster((prev) => ({
              ...prev,
              [targetId]: undefined,
            }));
          }
        }}
      />
    </div>
  );
}

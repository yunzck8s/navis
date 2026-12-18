import type { K8sClusterSummary, K8sCrdDescriptor } from "@navis/ipc-contract";
import {
  Activity,
  Box,
  Boxes,
  ChevronRight,
  Clock,
  Cpu,
  Database,
  FileKey,
  FileText,
  FolderPlus,
  Gauge,
  Globe,
  HardDrive,
  Hexagon,
  History,
  Home,
  KeyRound,
  Layers,
  LayoutDashboard,
  Network,
  Package,
  Pin,
  Plug,
  Plus,
  PowerOff,
  RefreshCw,
  Search,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  Ship,
  SlidersHorizontal,
  Users,
  Workflow,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  getCategoryAccentVar,
  getClusterEnvTag,
  isProdCluster,
  resolveClusterAccent,
} from "../../lib/k8sTheme";
import { cn } from "../../lib/utils";
import { type K8sHelmSubTab, useK8sStore } from "../../store/useK8sStore";
import { Accordion, Button, ConfirmDialog, IconButton, Tooltip } from "../ui";
import { NavisIcon } from "../ui/NavisIcon";
import { isRbacVerbAllowed } from "./ResourceActionMenu";
import { ClusterStatusLed } from "./ResourceStatusBadge";

interface NavResourceLeaf {
  id: string;
  label: string;
  gvr?: string;
  keywords?: string;
  tabType:
    | "overview"
    | "resources"
    | "port-forwards"
    | "helm-releases"
    | "helm-charts";
  helmSubTab?: K8sHelmSubTab;
  icon: typeof Box;
  crd?: K8sCrdDescriptor;
}

const NAV_EXPANDED_GROUPS_KEY = "navis.k8s.navExpandedGroups";

const DEFAULT_EXPANDED_GROUPS: Record<string, boolean> = {
  workloads: true,
  config: false,
  network: false,
  storage: false,
  access: false,
  helm: false,
  crds: false,
};

function readExpandedGroups(): Record<string, boolean> {
  try {
    const raw = window.localStorage?.getItem(NAV_EXPANDED_GROUPS_KEY);
    if (!raw) return { ...DEFAULT_EXPANDED_GROUPS };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_EXPANDED_GROUPS };
    }
    return {
      ...DEFAULT_EXPANDED_GROUPS,
      ...(parsed as Record<string, boolean>),
    };
  } catch {
    return { ...DEFAULT_EXPANDED_GROUPS };
  }
}

interface NavGroup {
  id: string;
  label: string;
  icon: typeof Box;
  items: NavResourceLeaf[];
}

const CLUSTER_STATUS_LABELS: Record<K8sClusterSummary["status"], string> = {
  disconnected: "未连接",
  connecting: "连接中",
  access_granted: "已连接",
  access_denied: "认证拒绝",
  offline: "离线",
  error: "错误",
};

function getClusterMonogram(cluster: K8sClusterSummary): string {
  const label = (cluster.alias || cluster.name || "K8").trim();
  const parts = label.split(/[-_\s.]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
  }
  return label.slice(0, 2).toUpperCase();
}

export interface K8sNavigatorProps {
  className?: string;
}

export function K8sNavigator({ className }: K8sNavigatorProps) {
  const clusters = useK8sStore((s) => s.clusters);
  const activeClusterId = useK8sStore((s) => s.activeClusterId);
  const activeRailView = useK8sStore((s) => s.activeRailView);
  const openedClusterIds = useK8sStore((s) => s.openedClusterIds);
  const capabilitiesByCluster = useK8sStore((s) => s.capabilitiesByCluster);
  const mainTabs = useK8sStore((s) => s.mainTabs);
  const activeMainTabId = useK8sStore((s) => s.activeMainTabId);

  const bootstrapK8s = useK8sStore((s) => s.bootstrapK8s);
  const selectCluster = useK8sStore((s) => s.selectCluster);
  const openHomeView = useK8sStore((s) => s.openHomeView);
  const closeClusterFromRail = useK8sStore((s) => s.closeClusterFromRail);
  const connectCluster = useK8sStore((s) => s.connectCluster);
  const disconnectCluster = useK8sStore((s) => s.disconnectCluster);
  const rescanKubeconfigSources = useK8sStore(
    (s) => s.rescanKubeconfigSources,
  );
  const openOverviewTab = useK8sStore((s) => s.openOverviewTab);
  const openResourceTab = useK8sStore((s) => s.openResourceTab);
  const openMainTab = useK8sStore((s) => s.openMainTab);
  const openClusterSelector = useK8sStore((s) => s.openClusterSelector);
  const openClusterSettings = useK8sStore((s) => s.openClusterSettings);
  const helmInitialSubTab = useK8sStore((s) => s.helmInitialSubTab);
  const setHelmInitialSubTab = useK8sStore((s) => s.setHelmInitialSubTab);
  const setAuditDrawerOpen = useK8sStore((s) => s.setAuditDrawerOpen);

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    () => readExpandedGroups(),
  );
  const [navSearchQuery, setNavSearchQuery] = useState("");
  const [rescanning, setRescanning] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectConfirmOpen, setDisconnectConfirmOpen] = useState(false);

  useEffect(() => {
    void bootstrapK8s();
  }, [bootstrapK8s]);

  useEffect(() => {
    try {
      window.localStorage?.setItem(
        NAV_EXPANDED_GROUPS_KEY,
        JSON.stringify(expandedGroups),
      );
    } catch {
      // ignore storage errors
    }
  }, [expandedGroups]);

  // Pinned clusters appear at top of rail even before manual open, followed by remaining opened clusters
  const railClusters = useMemo(() => {
    const byId = new Map(clusters.map((c) => [c.id, c]));
    const pinned = clusters.filter((c) => c.pinned);
    const seen = new Set(pinned.map((c) => c.id));
    const openedRest = openedClusterIds
      .map((id) => byId.get(id))
      .filter((c): c is K8sClusterSummary => Boolean(c && !seen.has(c.id)));
    return [...pinned, ...openedRest];
  }, [clusters, openedClusterIds]);

  const openedSet = useMemo(
    () => new Set(openedClusterIds),
    [openedClusterIds],
  );

  const activeCluster = useMemo(
    () => clusters.find((c) => c.id === activeClusterId) ?? null,
    [clusters, activeClusterId],
  );

  const capabilities = activeClusterId
    ? capabilitiesByCluster[activeClusterId]
    : undefined;

  const activeTab = useMemo(
    () => mainTabs.find((t) => t.id === activeMainTabId) ?? null,
    [mainTabs, activeMainTabId],
  );

  const connectedCount = useMemo(
    () => clusters.filter((c) => c.status === "access_granted").length,
    [clusters],
  );

  const hasExplicitRbac = useMemo(
    () =>
      Boolean(
        capabilities &&
          !capabilities.rulesReviewSkipped &&
          Object.keys(capabilities.allowedActions ?? {}).length > 0,
      ),
    [capabilities],
  );

  const isLeafDimmed = (gvr?: string): boolean =>
    Boolean(
      hasExplicitRbac && gvr && !isRbacVerbAllowed(capabilities, gvr, "list"),
    );

  const normalizedNavQuery = navSearchQuery.trim().toLowerCase();

  const navGroups = useMemo<NavGroup[]>(() => {
    const coreGroups: NavGroup[] = [
      {
        id: "workloads",
        label: "Workloads",
        icon: Boxes,
        items: [
          {
            id: "pods",
            label: "Pods",
            gvr: "v1/pods",
            tabType: "resources",
            icon: Box,
          },
          {
            id: "deployments",
            label: "Deployments",
            gvr: "apps/v1/deployments",
            tabType: "resources",
            icon: Layers,
          },
          {
            id: "statefulsets",
            label: "StatefulSets",
            gvr: "apps/v1/statefulsets",
            tabType: "resources",
            icon: Database,
          },
          {
            id: "daemonsets",
            label: "DaemonSets",
            gvr: "apps/v1/daemonsets",
            tabType: "resources",
            icon: Cpu,
          },
          {
            id: "replicasets",
            label: "ReplicaSets",
            gvr: "apps/v1/replicasets",
            keywords: "rs replicaset",
            tabType: "resources",
            icon: Layers,
          },
          {
            id: "jobs",
            label: "Jobs",
            gvr: "batch/v1/jobs",
            tabType: "resources",
            icon: Workflow,
          },
          {
            id: "cronjobs",
            label: "CronJobs",
            gvr: "batch/v1/cronjobs",
            keywords: "cj cronjob",
            tabType: "resources",
            icon: Clock,
          },
        ],
      },
      {
        id: "config",
        label: "Config & Autoscaling",
        icon: SlidersHorizontal,
        items: [
          {
            id: "configmaps",
            label: "ConfigMaps",
            gvr: "v1/configmaps",
            keywords: "cm configmap",
            tabType: "resources",
            icon: FileText,
          },
          {
            id: "secrets",
            label: "Secrets",
            gvr: "v1/secrets",
            tabType: "resources",
            icon: FileKey,
          },
          {
            id: "hpas",
            label: "HPAs",
            gvr: "autoscaling/v2/horizontalpodautoscalers",
            keywords: "hpa horizontalpodautoscaler autoscaling",
            tabType: "resources",
            icon: Gauge,
          },
          {
            id: "pdbs",
            label: "PDBs",
            gvr: "policy/v1/poddisruptionbudgets",
            keywords: "pdb poddisruptionbudget policy",
            tabType: "resources",
            icon: ShieldCheck,
          },
          {
            id: "resourcequotas",
            label: "ResourceQuotas",
            gvr: "v1/resourcequotas",
            keywords: "rq resourcequota quota",
            tabType: "resources",
            icon: SlidersHorizontal,
          },
          {
            id: "limitranges",
            label: "LimitRanges",
            gvr: "v1/limitranges",
            keywords: "lr limitrange",
            tabType: "resources",
            icon: SlidersHorizontal,
          },
        ],
      },
      {
        id: "network",
        label: "Network",
        icon: Network,
        items: [
          {
            id: "services",
            label: "Services",
            gvr: "v1/services",
            keywords: "svc service",
            tabType: "resources",
            icon: Network,
          },
          {
            id: "ingresses",
            label: "Ingresses",
            gvr: "networking.k8s.io/v1/ingresses",
            keywords: "ing ingress",
            tabType: "resources",
            icon: Globe,
          },
          {
            id: "endpoints",
            label: "Endpoints",
            gvr: "v1/endpoints",
            keywords: "ep endpoint",
            tabType: "resources",
            icon: Network,
          },
          {
            id: "networkpolicies",
            label: "NetworkPolicies",
            gvr: "networking.k8s.io/v1/networkpolicies",
            keywords: "netpol networkpolicy",
            tabType: "resources",
            icon: Shield,
          },
          {
            id: "ingressclasses",
            label: "IngressClasses",
            gvr: "networking.k8s.io/v1/ingressclasses",
            keywords: "ingressclass",
            tabType: "resources",
            icon: Globe,
          },
          {
            id: "port-forwards",
            label: "Port-Forwards",
            keywords: "port forward",
            tabType: "port-forwards",
            icon: Plug,
          },
        ],
      },
      {
        id: "storage",
        label: "Storage",
        icon: HardDrive,
        items: [
          {
            id: "pvs",
            label: "PersistentVolumes",
            gvr: "v1/persistentvolumes",
            keywords: "pv persistentvolume",
            tabType: "resources",
            icon: HardDrive,
          },
          {
            id: "pvcs",
            label: "PersistentVolumeClaims",
            gvr: "v1/persistentvolumeclaims",
            keywords: "pvc persistentvolumeclaim",
            tabType: "resources",
            icon: HardDrive,
          },
          {
            id: "storageclasses",
            label: "StorageClasses",
            gvr: "storage.k8s.io/v1/storageclasses",
            keywords: "sc storageclass",
            tabType: "resources",
            icon: Database,
          },
        ],
      },
      {
        id: "access",
        label: "Access Control",
        icon: KeyRound,
        items: [
          {
            id: "serviceaccounts",
            label: "ServiceAccounts",
            gvr: "v1/serviceaccounts",
            keywords: "sa serviceaccount",
            tabType: "resources",
            icon: Users,
          },
          {
            id: "roles",
            label: "Roles",
            gvr: "rbac.authorization.k8s.io/v1/roles",
            keywords: "rbac role",
            tabType: "resources",
            icon: Shield,
          },
          {
            id: "rolebindings",
            label: "RoleBindings",
            gvr: "rbac.authorization.k8s.io/v1/rolebindings",
            keywords: "rbac rolebinding rb",
            tabType: "resources",
            icon: KeyRound,
          },
          {
            id: "clusterroles",
            label: "ClusterRoles",
            gvr: "rbac.authorization.k8s.io/v1/clusterroles",
            keywords: "rbac clusterrole cr",
            tabType: "resources",
            icon: ShieldCheck,
          },
          {
            id: "clusterrolebindings",
            label: "ClusterRoleBindings",
            gvr: "rbac.authorization.k8s.io/v1/clusterrolebindings",
            keywords: "rbac clusterrolebinding crb",
            tabType: "resources",
            icon: KeyRound,
          },
        ],
      },
      {
        id: "helm",
        label: "Helm",
        icon: Ship,
        items: [
          {
            id: "helm-releases",
            label: "Releases",
            keywords: "helm release",
            tabType: "helm-releases",
            helmSubTab: "releases",
            icon: Package,
          },
          {
            id: "helm-charts",
            label: "Charts",
            keywords: "helm chart",
            tabType: "helm-charts",
            helmSubTab: "charts",
            icon: Ship,
          },
          {
            id: "helm-repos",
            label: "Repositories",
            keywords: "helm repo repository",
            tabType: "helm-releases",
            helmSubTab: "repos",
            icon: Database,
          },
        ],
      },
    ];

    if (!normalizedNavQuery) return coreGroups;
    return coreGroups
      .map((group) => {
        if (group.label.toLowerCase().includes(normalizedNavQuery)) {
          return group;
        }
        return {
          ...group,
          items: group.items.filter(
            (item) =>
              item.label.toLowerCase().includes(normalizedNavQuery) ||
              (item.gvr ?? "").toLowerCase().includes(normalizedNavQuery) ||
              (item.keywords ?? "").toLowerCase().includes(normalizedNavQuery),
          ),
        };
      })
      .filter((group) => group.items.length > 0);
  }, [normalizedNavQuery]);

  const crdGroups = useMemo(() => {
    const crds = capabilities?.crds ?? [];
    const grouped = new Map<string, K8sCrdDescriptor[]>();
    for (const crd of crds) {
      const gvr = `${crd.group}/${crd.version}/${crd.plural}`;
      if (normalizedNavQuery) {
        const matches =
          crd.kind.toLowerCase().includes(normalizedNavQuery) ||
          crd.plural.toLowerCase().includes(normalizedNavQuery) ||
          crd.group.toLowerCase().includes(normalizedNavQuery) ||
          gvr.toLowerCase().includes(normalizedNavQuery);
        if (!matches) continue;
      }
      const list = grouped.get(crd.group) ?? [];
      list.push(crd);
      grouped.set(crd.group, list);
    }
    return Array.from(grouped.entries()).sort(([a], [b]) =>
      a.localeCompare(b),
    );
  }, [capabilities, normalizedNavQuery]);

  const setGroupOpen = (groupId: string, next: boolean) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: next }));
  };

  const toggleGroup = (groupId: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const handleOpenLeaf = (leaf: NavResourceLeaf) => {
    if (!activeClusterId) return;
    if (leaf.tabType === "overview") {
      openOverviewTab(activeClusterId);
      return;
    }
    if (leaf.tabType === "resources" && leaf.gvr) {
      openResourceTab(activeClusterId, leaf.gvr, leaf.label, leaf.crd);
      return;
    }
    if (leaf.helmSubTab) {
      setHelmInitialSubTab(leaf.helmSubTab);
    }
    openMainTab({
      type: leaf.tabType,
      clusterId: activeClusterId,
      title: leaf.id === "helm-repos" ? "Helm" : leaf.label,
    });
  };

  const handleRescan = async () => {
    setRescanning(true);
    try {
      await rescanKubeconfigSources();
    } finally {
      setRescanning(false);
    }
  };

  const handleConnectActive = async () => {
    if (!activeCluster) return;
    setConnecting(true);
    try {
      await connectCluster(activeCluster.id);
    } finally {
      setConnecting(false);
    }
  };

  const nodesDimmed = isLeafDimmed("v1/nodes");
  const namespacesDimmed = isLeafDimmed("v1/namespaces");
  const eventsDimmed = isLeafDimmed("v1/events");
  const showOverview =
    !normalizedNavQuery || "overview".includes(normalizedNavQuery);
  const showNodes =
    !normalizedNavQuery ||
    "nodes".includes(normalizedNavQuery) ||
    "v1/nodes".includes(normalizedNavQuery);
  const showNamespaces =
    !normalizedNavQuery ||
    "namespaces".includes(normalizedNavQuery) ||
    "v1/namespaces".includes(normalizedNavQuery);
  const showEvents =
    !normalizedNavQuery ||
    "events".includes(normalizedNavQuery) ||
    "v1/events".includes(normalizedNavQuery);
  const showCrdDefinitions =
    !normalizedNavQuery ||
    "crd definitions".includes(normalizedNavQuery) ||
    "custom resources".includes(normalizedNavQuery);
  const showCustomResourcesSection =
    !normalizedNavQuery || showCrdDefinitions || crdGroups.length > 0;
  const activeEnvTag = activeCluster ? getClusterEnvTag(activeCluster) : null;
  const activeClusterIsProd = isProdCluster(activeCluster);

  return (
    <div
      data-testid="k8s-navigator"
      data-density="compact"
      data-prod-cluster={
        activeRailView === "cluster" && activeClusterIsProd ? "true" : undefined
      }
      className={cn("flex min-h-0 flex-1 overflow-hidden", className)}
    >
      {/* Left Cluster Rail (w-[52px], zero scrollbars) */}
      <div
        data-testid="k8s-cluster-rail"
        className="flex w-[52px] shrink-0 flex-col items-center border-r py-2 select-none"
        style={{
          backgroundColor: "var(--bg-sidebar)",
          borderColor: "var(--border-hairline)",
        }}
      >
        {/* Top fixed Home button */}
        <div className="relative flex w-full shrink-0 items-center justify-center">
          {activeRailView === "home" && (
            <span
              className="absolute top-2 bottom-2 left-0 w-[2px] rounded-r-full"
              style={{ backgroundColor: "var(--accent)" }}
            />
          )}
          <Tooltip content="首页 · 全部集群" side="right">
            <button
              type="button"
              data-testid="k8s-rail-home-btn"
              onClick={() => openHomeView()}
              aria-label="首页 · 全部集群"
              className={cn(
                "cds-icon-press flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border transition-colors",
                activeRailView !== "home" && "hover:bg-[var(--bg-hover)]",
              )}
              style={
                activeRailView === "home"
                  ? {
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-machined)",
                      boxShadow: "var(--specular-top)",
                      color: "var(--text-primary)",
                    }
                  : {
                      backgroundColor: "transparent",
                      borderColor: "transparent",
                      color: "var(--text-secondary)",
                    }
              }
            >
              <Home className="size-4" />
            </button>
          </Tooltip>
        </div>

        {/* Hairline divider */}
        <div
          className="my-2 h-px w-6 shrink-0"
          style={{ backgroundColor: "var(--border-subtle)" }}
        />

        {/* Scrollable pinned + opened clusters */}
        <div className="k8s-rail-scroll flex min-h-0 w-full flex-1 flex-col items-center gap-2 py-0.5">
          {railClusters.map((c) => {
            const isActive =
              activeRailView === "cluster" && c.id === activeClusterId;
            const clusterIsProd = isProdCluster(c);
            const accent = clusterIsProd
              ? "var(--sem-danger)"
              : resolveClusterAccent(c);
            const label = c.alias || c.name;
            const statusText = CLUSTER_STATUS_LABELS[c.status] ?? c.status;
            const tooltipContent = (
              <div className="space-y-0.5">
                <div className="font-medium">
                  {label} · {statusText}
                </div>
                <div
                  className="max-w-[220px] truncate font-mono text-[10.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {c.serverUrl || c.contextName}
                </div>
              </div>
            );
            const showClose = openedSet.has(c.id) && !c.pinned;
            return (
              <div
                key={c.id}
                className="group relative flex w-full shrink-0 items-center justify-center"
              >
                {isActive && (
                  <span
                    className="absolute top-2 bottom-2 left-0 w-[2px] rounded-r-full"
                    style={{ backgroundColor: accent }}
                  />
                )}
                <Tooltip content={tooltipContent} side="right">
                  <button
                    type="button"
                    data-testid={`k8s-rail-cluster-${c.id}`}
                    onClick={() => void selectCluster(c.id)}
                    aria-label={label}
                    className={cn(
                      "cds-icon-press relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border text-[11px] font-semibold tracking-tight transition-colors",
                      !isActive && "hover:bg-[var(--bg-hover)]",
                    )}
                    style={
                      isActive
                        ? {
                            backgroundColor: "var(--bg-elevated)",
                            borderColor: "var(--border-machined)",
                            boxShadow: "var(--specular-top)",
                            color: "var(--text-primary)",
                          }
                        : {
                            backgroundColor: "transparent",
                            borderColor: "transparent",
                            color: "var(--text-secondary)",
                          }
                    }
                  >
                    {c.pinned && (
                      <Pin
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1 left-1 size-2.5 opacity-60"
                        style={{ color: "var(--text-muted)" }}
                      />
                    )}
                    <span>{getClusterMonogram(c)}</span>
                    <span className="pointer-events-none absolute right-1 bottom-1">
                      <span
                        className="block size-1.5 rounded-full"
                        style={{
                          backgroundColor:
                            c.status === "access_granted"
                              ? accent
                              : c.status === "connecting"
                                ? "var(--sem-warning)"
                                : c.status === "error" ||
                                    c.status === "offline" ||
                                    c.status === "access_denied"
                                  ? "var(--sem-danger)"
                                  : "var(--ink-muted)",
                        }}
                      />
                    </span>
                  </button>
                </Tooltip>
                {showClose && (
                  <button
                    type="button"
                    data-testid={`k8s-rail-close-${c.id}`}
                    onClick={() => closeClusterFromRail(c.id)}
                    title={`从左侧栏关闭 ${label}`}
                    aria-label={`关闭 ${label}`}
                    className="pointer-events-none absolute top-0 right-1 flex size-4 cursor-pointer items-center justify-center rounded-full border opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 focus:pointer-events-auto focus:opacity-100"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <X className="size-2.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Bottom + Add cluster config button */}
        <div className="flex w-full shrink-0 flex-col items-center pt-2">
          <Tooltip content="新增集群配置" side="right">
            <button
              type="button"
              data-testid="k8s-rail-add-btn"
              onClick={() => openClusterSettings(null)}
              className="cds-ghost-btn cds-icon-press flex size-9 cursor-pointer items-center justify-center rounded-xl border"
              style={{ borderColor: "var(--border-subtle)" }}
              aria-label="新增集群配置"
            >
              <Plus className="size-4" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Right Pane: Home Sidebar OR Active Cluster Resource Tree */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {activeRailView === "home" ? (
          <div
            data-testid="k8s-navigator-home-panel"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {/* Neutral machined header */}
            <div
              className="border-b px-3 py-2.5"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-hairline)",
                boxShadow: "var(--specular-top)",
              }}
            >
              <div className="flex items-center gap-2">
                <span
                  className="flex size-6 shrink-0 items-center justify-center rounded-lg"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <Hexagon className="size-3.5" />
                </span>
                <span
                  className="text-[12.5px] font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  集群中心
                </span>
              </div>

              <div className="mt-2 flex flex-wrap gap-1.5 text-[10.5px]">
                <span
                  className="rounded-md px-1.5 py-0.5 font-mono font-medium tabular-nums"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--text-secondary)",
                  }}
                >
                  总计 {clusters.length}
                </span>
                <span
                  className="rounded-md px-1.5 py-0.5 font-mono font-medium tabular-nums"
                  style={{
                    backgroundColor:
                      connectedCount > 0
                        ? "var(--sem-success-soft)"
                        : "var(--bg-hover)",
                    color:
                      connectedCount > 0
                        ? "var(--sem-success)"
                        : "var(--text-secondary)",
                  }}
                >
                  已连 {connectedCount}
                </span>
                <span
                  className="rounded-md px-1.5 py-0.5 font-mono font-medium tabular-nums"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--text-secondary)",
                  }}
                >
                  已开 {railClusters.length}
                </span>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2.5 py-3">
              {/* Quick Actions */}
              <div className="space-y-1.5">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => openClusterSettings(null)}
                  leftIcon={<FolderPlus className="size-3.5 shrink-0" />}
                  className="w-full"
                >
                  + 新增集群配置
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={rescanning}
                  onClick={() => void handleRescan()}
                  leftIcon={<RefreshCw className="size-3.5 shrink-0" />}
                  className="w-full"
                >
                  重新扫描 ~/.kube
                </Button>
              </div>

              {/* Opened / pinned clusters quick jump */}
              <div>
                <div
                  className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  已打开集群 ({railClusters.length})
                </div>
                {railClusters.length === 0 ? (
                  <div
                    className="rounded-xl border px-2.5 py-3 text-[11.5px] leading-relaxed"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-muted)",
                    }}
                  >
                    选择集群即可打开并固定到侧栏。
                  </div>
                ) : (
                  <div className="space-y-1">
                    {railClusters.map((c) => {
                      const accent = resolveClusterAccent(c);
                      const label = c.alias || c.name;
                      const canClose = openedSet.has(c.id) && !c.pinned;
                      return (
                        <div
                          key={c.id}
                          className="navis-row-hover group flex items-center gap-1 rounded-lg px-1.5 py-1"
                        >
                          <button
                            type="button"
                            onClick={() => void selectCluster(c.id)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                          >
                            <span
                              className="flex size-5 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold"
                              style={{
                                backgroundColor: "var(--bg-hover)",
                                color: "var(--text-primary)",
                              }}
                            >
                              {getClusterMonogram(c)}
                            </span>
                            <span
                              className="size-1.5 shrink-0 rounded-full"
                              style={{ backgroundColor: accent }}
                            />
                            <span
                              className="truncate text-[12px] font-medium"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {label}
                            </span>
                            <ClusterStatusLed status={c.status} size="sm" />
                          </button>
                          {canClose && (
                            <button
                              type="button"
                              onClick={() => closeClusterFromRail(c.id)}
                              className="cds-ghost-btn flex size-5 shrink-0 cursor-pointer items-center justify-center rounded opacity-60 hover:opacity-100"
                              title={`关闭 ${label}`}
                              aria-label={`关闭 ${label}`}
                            >
                              <X className="size-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : activeCluster ? (
          <>
            {/* PROD cluster 2px safety danger top hairline indicator */}
            {activeClusterIsProd && (
              <div
                data-testid="k8s-nav-prod-hairline"
                aria-hidden="true"
                className="h-[2px] w-full shrink-0"
                style={{ backgroundColor: "var(--sem-danger)" }}
              />
            )}
            {/* Flat integrated active cluster header matching Cowork Sidebar */}
            <div
              className="flex items-center justify-between gap-1.5 border-b px-2.5 py-2"
              style={{
                borderColor: "var(--border-hairline)",
              }}
            >
              <button
                type="button"
                onClick={() => openClusterSelector()}
                className="min-w-0 flex-1 cursor-pointer text-left"
                title={activeCluster.contextName}
              >
                <div className="flex items-center gap-1.5">
                  <ClusterStatusLed status={activeCluster.status} size="sm" />
                  <span
                    className="truncate text-[12.5px] font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {activeCluster.alias || activeCluster.name}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1 pl-3.5">
                  <span
                    className="truncate rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                    style={{
                      backgroundColor: "var(--bg-hover)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {activeCluster.k8sVersion ||
                      CLUSTER_STATUS_LABELS[activeCluster.status]}
                  </span>
                  {activeEnvTag && (
                    <span
                      className="rounded px-1.5 py-0.5 text-[9.5px] font-semibold"
                      style={{
                        backgroundColor:
                          activeEnvTag.tone === "danger"
                            ? "var(--sem-danger-soft)"
                            : activeEnvTag.tone === "warning"
                              ? "var(--sem-warning-soft)"
                              : "var(--bg-hover)",
                        color:
                          activeEnvTag.tone === "danger"
                            ? "var(--sem-danger)"
                            : activeEnvTag.tone === "warning"
                              ? "var(--sem-warning)"
                              : "var(--text-secondary)",
                      }}
                    >
                      {activeEnvTag.label}
                    </span>
                  )}
                </div>
              </button>

              <div className="flex shrink-0 items-center gap-0.5">
                {activeCluster.status === "access_granted" ? (
                  <IconButton
                    size="xs"
                    variant="ghost"
                    loading={disconnecting}
                    data-testid="k8s-nav-disconnect-btn"
                    onClick={() => setDisconnectConfirmOpen(true)}
                    title="断开集群连接"
                    aria-label="断开集群连接"
                    icon={<PowerOff className="size-3.5" />}
                  />
                ) : (
                  <IconButton
                    size="xs"
                    variant="ghost"
                    loading={connecting}
                    data-testid="k8s-nav-connect-btn"
                    onClick={() => void handleConnectActive()}
                    title="连接集群"
                    aria-label="连接集群"
                    icon={<RefreshCw className="size-3.5" />}
                  />
                )}
                <IconButton
                  size="xs"
                  variant="ghost"
                  data-testid="k8s-nav-settings-btn"
                  onClick={() => openClusterSettings(activeCluster.id)}
                  title="集群配置"
                  aria-label="集群配置"
                  icon={<Settings className="size-3.5" />}
                />
              </div>
            </div>

            {/* Resource Tree Search Input */}
            <div
              className="border-b px-2 py-1.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div
                className="flex h-7 items-center gap-1.5 rounded-lg border px-2"
                style={{
                  backgroundColor: "var(--bg-code)",
                  borderColor: "var(--border-default)",
                }}
              >
                <Search
                  className="size-3 shrink-0"
                  style={{ color: "var(--text-muted)" }}
                />
                <input
                  type="text"
                  data-testid="k8s-nav-search-input"
                  value={navSearchQuery}
                  onChange={(e) => setNavSearchQuery(e.target.value)}
                  placeholder="过滤资源 / CRD..."
                  aria-label="过滤资源 / CRD"
                  className="min-w-0 flex-1 bg-transparent text-[11.5px] outline-none placeholder:text-[var(--text-muted)]"
                  style={{ color: "var(--text-primary)" }}
                />
                {navSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setNavSearchQuery("")}
                    aria-label="清空资源过滤"
                    className="cds-ghost-btn rounded p-0.5"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            </div>

            {/* 4-Family Mineral Resource Tree */}
            <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 py-2">
              {showOverview && (
                <NavLeafRow
                  icon={LayoutDashboard}
                  label="Overview"
                  categoryColor={getCategoryAccentVar("overview")}
                  active={
                    activeTab?.type === "overview" &&
                    activeTab.clusterId === activeCluster.id
                  }
                  onClick={() => openOverviewTab(activeCluster.id)}
                />
              )}

              {showNodes && (
                <NavLeafRow
                  icon={Server}
                  label="Nodes"
                  categoryColor={getCategoryAccentVar("nodes")}
                  dimmed={nodesDimmed}
                  tooltip={nodesDimmed ? "缺少 list RBAC 权限" : undefined}
                  active={
                    activeTab?.type === "resources" &&
                    activeTab.clusterId === activeCluster.id &&
                    activeTab.gvr === "v1/nodes"
                  }
                  onClick={() =>
                    openResourceTab(activeCluster.id, "v1/nodes", "Nodes")
                  }
                />
              )}

              {navGroups.map((group) => {
                const expanded = normalizedNavQuery
                  ? true
                  : (expandedGroups[group.id] ?? false);
                const GroupIcon = group.icon;
                const groupColor = getCategoryAccentVar(group.id);
                return (
                  <Accordion
                    key={group.id}
                    variant="nav"
                    title={group.label}
                    icon={
                      <NavisIcon
                        icon={GroupIcon}
                        scale="sm"
                        style={{ color: groupColor }}
                      />
                    }
                    open={expanded}
                    onOpenChange={(next) => setGroupOpen(group.id, next)}
                    contentClassName="space-y-0.5"
                  >
                    {group.items.map((leaf) => {
                      const isActive =
                        activeTab?.clusterId === activeCluster.id &&
                        (leaf.tabType === "resources"
                          ? activeTab.type === "resources" &&
                            activeTab.gvr === leaf.gvr
                          : leaf.helmSubTab
                            ? (activeTab.type === "helm-releases" ||
                                activeTab.type === "helm-charts") &&
                              helmInitialSubTab === leaf.helmSubTab
                            : activeTab.type === leaf.tabType);
                      const dimmed = isLeafDimmed(leaf.gvr);
                      return (
                        <NavLeafRow
                          key={leaf.id}
                          icon={leaf.icon}
                          label={leaf.label}
                          categoryColor={groupColor}
                          dimmed={dimmed}
                          tooltip={dimmed ? "缺少 list RBAC 权限" : undefined}
                          active={isActive}
                          onClick={() => handleOpenLeaf(leaf)}
                        />
                      );
                    })}
                  </Accordion>
                );
              })}

              {showNamespaces && (
                <NavLeafRow
                  icon={Layers}
                  label="Namespaces"
                  categoryColor={getCategoryAccentVar("namespaces")}
                  dimmed={namespacesDimmed}
                  tooltip={namespacesDimmed ? "缺少 list RBAC 权限" : undefined}
                  active={
                    activeTab?.type === "resources" &&
                    activeTab.clusterId === activeCluster.id &&
                    activeTab.gvr === "v1/namespaces"
                  }
                  onClick={() =>
                    openResourceTab(
                      activeCluster.id,
                      "v1/namespaces",
                      "Namespaces",
                    )
                  }
                />
              )}

              {showEvents && (
                <NavLeafRow
                  icon={Activity}
                  label="Events"
                  categoryColor={getCategoryAccentVar("events")}
                  dimmed={eventsDimmed}
                  tooltip={eventsDimmed ? "缺少 list RBAC 权限" : undefined}
                  active={
                    activeTab?.type === "resources" &&
                    activeTab.clusterId === activeCluster.id &&
                    activeTab.gvr === "v1/events"
                  }
                  onClick={() =>
                    openResourceTab(activeCluster.id, "v1/events", "Events")
                  }
                />
              )}

              {/* Custom Resources */}
              {showCustomResourcesSection && (
                <Accordion
                  variant="nav"
                  title="Custom Resources"
                  icon={
                    <NavisIcon
                      icon={Hexagon}
                      scale="sm"
                      style={{ color: getCategoryAccentVar("crds") }}
                    />
                  }
                  badge={
                    crdGroups.length > 0
                      ? (capabilities?.crds.length ?? 0)
                      : undefined
                  }
                  open={
                    normalizedNavQuery
                      ? true
                      : (expandedGroups.crds ?? false)
                  }
                  onOpenChange={(next) => setGroupOpen("crds", next)}
                  contentClassName="space-y-1"
                >
                  {showCrdDefinitions && (
                    <NavLeafRow
                      icon={Hexagon}
                      label="CRD Definitions"
                      categoryColor={getCategoryAccentVar("crds")}
                      active={
                        activeTab?.type === "custom-resources" &&
                        activeTab.clusterId === activeCluster.id
                      }
                      onClick={() =>
                        openMainTab({
                          type: "custom-resources",
                          clusterId: activeCluster.id,
                          title: "Custom Resources",
                        })
                      }
                    />
                  )}
                  {crdGroups.map(([groupName, list]) => {
                    const groupKey = `crd:${groupName}`;
                    const isGroupOpen = normalizedNavQuery
                      ? true
                      : (expandedGroups[groupKey] ?? false);
                    return (
                      <div key={groupName}>
                        <button
                          type="button"
                          data-expanded={isGroupOpen ? "true" : "false"}
                          onClick={() => toggleGroup(groupKey)}
                          className="navis-row-hover flex w-full cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-left text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                          title={groupName}
                        >
                          <ChevronRight className="cds-chevron-right size-3 shrink-0" />
                          <span className="truncate">{groupName}</span>
                        </button>
                        <div
                          className="cds-accordion"
                          data-expanded={isGroupOpen ? "true" : "false"}
                        >
                          <div>
                            <div className="space-y-0.5 pl-3">
                              {list.map((crd) => {
                                const gvr = `${crd.group}/${crd.version}/${crd.plural}`;
                                const dimmed = isLeafDimmed(gvr);
                                return (
                                  <NavLeafRow
                                    key={crd.name}
                                    icon={Hexagon}
                                    label={crd.kind}
                                    categoryColor={getCategoryAccentVar("crds")}
                                    dimmed={dimmed}
                                    tooltip={
                                      dimmed
                                        ? "缺少 list RBAC 权限"
                                        : undefined
                                    }
                                    active={
                                      activeTab?.type === "resources" &&
                                      activeTab.clusterId === activeCluster.id &&
                                      activeTab.gvr === gvr
                                    }
                                    onClick={() =>
                                      openResourceTab(
                                        activeCluster.id,
                                        gvr,
                                        crd.kind,
                                        crd,
                                      )
                                    }
                                  />
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </Accordion>
              )}
            </div>

            {/* Bottom Cluster Audit Log Action */}
            <div
              className="shrink-0 border-t px-2 py-1.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <button
                type="button"
                data-testid="k8s-nav-audit-btn"
                onClick={() => setAuditDrawerOpen(true)}
                className="navis-row-hover flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px]"
                style={{ color: "var(--text-secondary)" }}
                title="查看 K8s 操作审计日志"
              >
                <History
                  className="size-3.5 shrink-0"
                  style={{ color: "var(--text-muted)" }}
                />
                <span className="truncate">操作审计</span>
              </button>
            </div>

            <ConfirmDialog
              open={disconnectConfirmOpen}
              onClose={() => setDisconnectConfirmOpen(false)}
              tone="warning"
              title="断开集群连接"
              description="断开后将停止该集群的实时资源监控与终端交互。"
              target={{
                cluster: activeCluster.alias || activeCluster.name,
                name: activeCluster.contextName,
              }}
              impactNote="将关闭当前集群 API 连接与 Watch 订阅，您可以随时在左侧栏重新连接。"
              confirmLabel="断开连接"
              onConfirm={async () => {
                setDisconnecting(true);
                try {
                  const updated = await disconnectCluster(activeCluster.id);
                  if (!updated) {
                    return { ok: false, error: "断开集群连接失败，请重试" };
                  }
                  return { ok: true };
                } finally {
                  setDisconnecting(false);
                }
              }}
            />
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center p-4 text-center">
            <Hexagon
              className="mb-2 size-7"
              style={{ color: "var(--text-muted)" }}
            />
            <p
              className="mb-3 text-[12px]"
              style={{ color: "var(--text-secondary)" }}
            >
              尚未选择集群
            </p>
            <Button
              variant="primary"
              size="sm"
              onClick={() => openHomeView()}
            >
              返回集群首页
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

interface NavLeafRowProps {
  icon: typeof Box;
  label: string;
  active: boolean;
  categoryColor?: string;
  dimmed?: boolean;
  tooltip?: string;
  onClick: () => void;
}

function NavLeafRow({
  icon: Icon,
  label,
  active,
  categoryColor,
  dimmed = false,
  tooltip,
  onClick,
}: NavLeafRowProps) {
  const button = (
    <button
      type="button"
      onClick={onClick}
      data-rbac-dimmed={dimmed ? "true" : undefined}
      className={cn(
        "navis-row-hover relative flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px]",
        active && "font-medium",
        dimmed && "opacity-45",
      )}
      style={
        active
          ? {
              backgroundColor: "var(--bg-active)",
              color: "var(--text-primary)",
            }
          : { color: "var(--text-secondary)" }
      }
      title={tooltip || label}
    >
      <NavisIcon
        icon={Icon}
        scale="sm"
        style={{
          color: active ? (categoryColor ?? "var(--text-primary)") : "var(--text-muted)",
        }}
      />
      <span className="truncate">{label}</span>
    </button>
  );

  if (!tooltip) return button;

  return (
    <div className="w-full [&>span]:w-full">
      <Tooltip content={tooltip} side="right">
        {button}
      </Tooltip>
    </div>
  );
}

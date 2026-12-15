import type { K8sCrdDescriptor } from "@navis/ipc-contract";
import {
  Blocks,
  Cable,
  CalendarClock,
  FolderPlus,
  HardDrive,
  Hexagon,
  History,
  KeyRound,
  LayoutGrid,
  MessageSquare,
  Moon,
  PanelBottom,
  Plus,
  Search,
  Server,
  Settings,
  Sliders,
  Sun,
  Table2,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatShortTime } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { type K8sResourceRef, useK8sStore } from "../store/useK8sStore";
import { ClusterStatusLed } from "./k8s/ResourceStatusBadge";

interface QuickActionItem {
  id: string;
  label: string;
  hint?: string;
  keywords: string;
  icon: typeof Plus;
  isK8s?: boolean;
  run: () => void;
}

interface K8sResourceEntry {
  id: string;
  label: string;
  gvr?: string;
  tabType: "resources" | "port-forwards" | "helm-releases" | "helm-charts";
  keywords: string;
  crd?: K8sCrdDescriptor;
}

const CORE_K8S_RESOURCES: K8sResourceEntry[] = [
  { id: "pods", label: "Pods", gvr: "v1/pods", tabType: "resources", keywords: "pod pods 容器组" },
  { id: "deployments", label: "Deployments", gvr: "apps/v1/deployments", tabType: "resources", keywords: "deployment deploy 部署" },
  { id: "statefulsets", label: "StatefulSets", gvr: "apps/v1/statefulsets", tabType: "resources", keywords: "statefulset sts" },
  { id: "daemonsets", label: "DaemonSets", gvr: "apps/v1/daemonsets", tabType: "resources", keywords: "daemonset ds" },
  { id: "replicasets", label: "ReplicaSets", gvr: "apps/v1/replicasets", tabType: "resources", keywords: "replicaset rs 副本集" },
  { id: "jobs", label: "Jobs", gvr: "batch/v1/jobs", tabType: "resources", keywords: "job batch" },
  { id: "cronjobs", label: "CronJobs", gvr: "batch/v1/cronjobs", tabType: "resources", keywords: "cronjob cj 定时任务" },
  { id: "nodes", label: "Nodes", gvr: "v1/nodes", tabType: "resources", keywords: "node nodes 节点" },
  { id: "namespaces", label: "Namespaces", gvr: "v1/namespaces", tabType: "resources", keywords: "namespace ns 命名空间" },
  { id: "events", label: "Events", gvr: "v1/events", tabType: "resources", keywords: "event events 事件" },
  { id: "configmaps", label: "ConfigMaps", gvr: "v1/configmaps", tabType: "resources", keywords: "configmap cm 配置" },
  { id: "secrets", label: "Secrets", gvr: "v1/secrets", tabType: "resources", keywords: "secret secrets 密钥" },
  { id: "hpas", label: "HPAs", gvr: "autoscaling/v2/horizontalpodautoscalers", tabType: "resources", keywords: "hpa horizontalpodautoscaler autoscaling 自动扩缩容" },
  { id: "pdbs", label: "PDBs", gvr: "policy/v1/poddisruptionbudgets", tabType: "resources", keywords: "pdb poddisruptionbudget 中断预算" },
  { id: "resourcequotas", label: "ResourceQuotas", gvr: "v1/resourcequotas", tabType: "resources", keywords: "resourcequota rq 资源配额" },
  { id: "limitranges", label: "LimitRanges", gvr: "v1/limitranges", tabType: "resources", keywords: "limitrange lr 限制范围" },
  { id: "services", label: "Services", gvr: "v1/services", tabType: "resources", keywords: "service svc 服务" },
  { id: "ingresses", label: "Ingresses", gvr: "networking.k8s.io/v1/ingresses", tabType: "resources", keywords: "ingress ing 路由" },
  { id: "endpoints", label: "Endpoints", gvr: "v1/endpoints", tabType: "resources", keywords: "endpoint endpoints ep 端点" },
  { id: "networkpolicies", label: "NetworkPolicies", gvr: "networking.k8s.io/v1/networkpolicies", tabType: "resources", keywords: "networkpolicy netpol 网络策略" },
  { id: "ingressclasses", label: "IngressClasses", gvr: "networking.k8s.io/v1/ingressclasses", tabType: "resources", keywords: "ingressclass 入口类" },
  { id: "pvs", label: "PersistentVolumes", gvr: "v1/persistentvolumes", tabType: "resources", keywords: "pv persistentvolume 持久卷" },
  { id: "pvcs", label: "PersistentVolumeClaims", gvr: "v1/persistentvolumeclaims", tabType: "resources", keywords: "pvc storage 存储" },
  { id: "storageclasses", label: "StorageClasses", gvr: "storage.k8s.io/v1/storageclasses", tabType: "resources", keywords: "storageclass sc 存储类" },
  { id: "serviceaccounts", label: "ServiceAccounts", gvr: "v1/serviceaccounts", tabType: "resources", keywords: "serviceaccount sa 服务账号" },
  { id: "roles", label: "Roles", gvr: "rbac.authorization.k8s.io/v1/roles", tabType: "resources", keywords: "role rbac 角色" },
  { id: "rolebindings", label: "RoleBindings", gvr: "rbac.authorization.k8s.io/v1/rolebindings", tabType: "resources", keywords: "rolebinding rb rbac 角色绑定" },
  { id: "clusterroles", label: "ClusterRoles", gvr: "rbac.authorization.k8s.io/v1/clusterroles", tabType: "resources", keywords: "clusterrole cr rbac 集群角色" },
  { id: "clusterrolebindings", label: "ClusterRoleBindings", gvr: "rbac.authorization.k8s.io/v1/clusterrolebindings", tabType: "resources", keywords: "clusterrolebinding crb rbac 集群角色绑定" },
  { id: "port-forwards", label: "Port-Forwards", tabType: "port-forwards", keywords: "port forward 端口转发" },
  { id: "helm-releases", label: "Helm Releases", tabType: "helm-releases", keywords: "helm release 发布" },
  { id: "helm-charts", label: "Helm Charts", tabType: "helm-charts", keywords: "helm chart 商店" },
];

export function CommandPalette() {
  const open = useAppStore((s) => s.commandPaletteOpen);
  const closeCommandPalette = useAppStore((s) => s.closeCommandPalette);
  const sessions = useAppStore((s) => s.sessions);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const searchHits = useAppStore((s) => s.searchHits);
  const searchTranscripts = useAppStore((s) => s.searchTranscripts);
  const selectSession = useAppStore((s) => s.selectSession);
  const createSession = useAppStore((s) => s.createSession);
  const addFolderMount = useAppStore((s) => s.addFolderMount);
  const openSettings = useAppStore((s) => s.openSettings);
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  const clusters = useK8sStore((s) => s.clusters);
  const activeClusterId = useK8sStore((s) => s.activeClusterId);
  const recentResources = useK8sStore((s) => s.recentResources);
  const capabilitiesByCluster = useK8sStore((s) => s.capabilitiesByCluster);
  const selectCluster = useK8sStore((s) => s.selectCluster);
  const openResourceTab = useK8sStore((s) => s.openResourceTab);
  const openResourceDetail = useK8sStore((s) => s.openResourceDetail);
  const openMainTab = useK8sStore((s) => s.openMainTab);
  const openDockTab = useK8sStore((s) => s.openDockTab);
  const openCatalogTab = useK8sStore((s) => s.openCatalogTab);
  const openClusterSelector = useK8sStore((s) => s.openClusterSelector);
  const openClusterSettings = useK8sStore((s) => s.openClusterSettings);
  const toggleDockCollapsed = useK8sStore((s) => s.toggleDockCollapsed);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setSelectedIndex(0);
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  const quickActions = useMemo<QuickActionItem[]>(
    () => [
      {
        id: "new-task",
        label: "新建任务",
        hint: "Ctrl+N",
        keywords: "新建 任务 对话 new",
        icon: Plus,
        run: () => {
          closeCommandPalette();
          void createSession();
        },
      },
      {
        id: "add-folder",
        label: "添加工作文件夹",
        keywords: "目录 文件夹 挂载 workspace folder",
        icon: FolderPlus,
        run: () => {
          closeCommandPalette();
          void addFolderMount();
        },
      },
      {
        id: "models-settings",
        label: "配置模型与订阅",
        keywords: "模型 订阅 api key claude deepseek kimi glm",
        icon: KeyRound,
        run: () => openSettings("models"),
      },
      {
        id: "open-settings",
        label: "打开设置",
        hint: "Ctrl+,",
        keywords: "设置 外观 个性化 settings",
        icon: Settings,
        run: () => openSettings("appearance"),
      },
      {
        id: "storage-settings",
        label: "存储空间与换盘迁移",
        keywords: "存储 换盘 磁盘 空间 迁移 storage relocate",
        icon: HardDrive,
        run: () => openSettings("desktop"),
      },
      {
        id: "developer-settings",
        label: "开发者与沙箱诊断",
        keywords: "开发者 日志 沙箱 vm diagnostics developer",
        icon: Sliders,
        run: () => openSettings("developer"),
      },
      {
        id: "toggle-theme",
        label:
          theme === "dark"
            ? "切换为浅色主题（象牙纸韵）"
            : "切换为深色主题（暖炭曜石）",
        keywords: "主题 深色 浅色 配色 theme",
        icon: theme === "dark" ? Sun : Moon,
        run: () => {
          toggleTheme();
          closeCommandPalette();
        },
      },
      {
        id: "nav-skills",
        label: "前往技能与工具",
        keywords: "技能 工具 skills mcp",
        icon: Blocks,
        run: () => {
          setActiveView("skills-mcp");
          closeCommandPalette();
        },
      },
      {
        id: "nav-schedules",
        label: "前往定时任务",
        keywords: "定时 计划 cron schedule",
        icon: CalendarClock,
        run: () => {
          setActiveView("schedules");
          closeCommandPalette();
        },
      },
      {
        id: "nav-k8s",
        label: "前往 K8s 多集群工作台",
        keywords: "k8s kubernetes 集群 多集群 工作台",
        icon: Hexagon,
        isK8s: true,
        run: () => {
          setActiveView("k8s");
          closeCommandPalette();
        },
      },
      {
        id: "k8s-catalog",
        label: "K8s: 打开 Cluster Catalog",
        keywords: "k8s cluster catalog 集群目录",
        icon: LayoutGrid,
        isK8s: true,
        run: () => {
          setActiveView("k8s");
          openCatalogTab();
          closeCommandPalette();
        },
      },
      {
        id: "k8s-cluster-selector",
        label: "K8s: Switch Cluster (切换集群)",
        hint: "Ctrl+P",
        keywords: "k8s switch cluster 切换 集群",
        icon: Server,
        isK8s: true,
        run: () => {
          setActiveView("k8s");
          closeCommandPalette();
          openClusterSelector();
        },
      },
      {
        id: "k8s-open-pod-terminal",
        label: "K8s: Open Pod Terminal (打开 Pod 终端)",
        keywords: "k8s open pod terminal exec shell 容器 终端",
        icon: Terminal,
        isK8s: true,
        run: () => {
          setActiveView("k8s");
          closeCommandPalette();
          const targetClusterId = activeClusterId ?? clusters[0]?.id;
          if (!targetClusterId) {
            openCatalogTab();
            return;
          }
          const recentPod = recentResources.find(
            (r) =>
              r.clusterId === targetClusterId &&
              (r.gvr.toLowerCase() === "v1/pods" ||
                r.kind?.toLowerCase() === "pod"),
          );
          if (recentPod) {
            openDockTab({
              type: "pod-exec",
              clusterId: targetClusterId,
              title: `Exec: ${recentPod.name}`,
              namespace: recentPod.namespace ?? "default",
              pod: recentPod.name,
            });
            return;
          }
          openResourceTab(targetClusterId, "v1/pods", "Pods");
        },
      },
      {
        id: "k8s-open-port-forwards",
        label: "K8s: Open Port-Forwards (打开端口转发)",
        keywords: "k8s open port-forwards port forward 端口转发",
        icon: Cable,
        isK8s: true,
        run: () => {
          setActiveView("k8s");
          closeCommandPalette();
          const targetClusterId = activeClusterId ?? clusters[0]?.id;
          if (!targetClusterId) {
            openCatalogTab();
            return;
          }
          openMainTab({
            type: "port-forwards",
            clusterId: targetClusterId,
            title: "Port-Forwards",
          });
        },
      },
      {
        id: "k8s-toggle-dock",
        label: "K8s: 切换底部 Dock (终端 / 日志 / YAML)",
        keywords: "k8s dock terminal logs yaml 终端 日志",
        icon: PanelBottom,
        isK8s: true,
        run: () => {
          setActiveView("k8s");
          toggleDockCollapsed();
          closeCommandPalette();
        },
      },
      {
        id: "k8s-settings",
        label: "K8s: Kubernetes 与同步源设置",
        keywords: "k8s kubernetes settings kubeconfig node shell terminal 设置",
        icon: Settings,
        isK8s: true,
        run: () => openSettings("k8s"),
      },
      {
        id: "k8s-cluster-settings",
        label: "K8s: 当前集群偏好与 Kubeconfig 源",
        keywords: "k8s kubeconfig settings 集群 设置",
        icon: Settings,
        isK8s: true,
        run: () => {
          setActiveView("k8s");
          closeCommandPalette();
          openClusterSettings(activeClusterId);
        },
      },
    ],
    [
      activeClusterId,
      addFolderMount,
      closeCommandPalette,
      clusters,
      createSession,
      openCatalogTab,
      openClusterSelector,
      openClusterSettings,
      openDockTab,
      openMainTab,
      openResourceTab,
      openSettings,
      recentResources,
      setActiveView,
      theme,
      toggleDockCollapsed,
      toggleTheme,
    ],
  );

  const rawTrimmed = searchQuery.trim();
  const mode: "all" | "actions" | "k8s" = rawTrimmed.startsWith(">")
    ? "actions"
    : rawTrimmed.toLowerCase().startsWith("@k8s")
      ? "k8s"
      : "all";
  const query =
    mode === "actions"
      ? rawTrimmed.slice(1).trim().toLowerCase()
      : mode === "k8s"
        ? rawTrimmed.slice(4).trim().toLowerCase()
        : rawTrimmed.toLowerCase();

  const filteredActions = useMemo(() => {
    const pool =
      mode === "k8s" ? quickActions.filter((a) => a.isK8s) : quickActions;
    if (!query) {
      return mode === "actions" || mode === "k8s" ? pool : pool.slice(0, 6);
    }
    return pool.filter(
      (a) =>
        a.label.toLowerCase().includes(query) ||
        a.keywords.toLowerCase().includes(query),
    );
  }, [mode, query, quickActions]);

  const filteredSessions = useMemo(() => {
    if (mode !== "all") return [];
    if (!query) return sessions.slice(0, 6);
    return sessions.filter((s) => s.title.toLowerCase().includes(query));
  }, [mode, query, sessions]);

  const filteredSearchHits = useMemo(() => {
    if (mode !== "all" || !query) return [];
    return searchHits;
  }, [mode, query, searchHits]);

  const filteredClusters = useMemo(() => {
    if (mode === "actions" || clusters.length === 0) return [];
    if (!query) return mode === "k8s" ? clusters.slice(0, 6) : clusters.slice(0, 3);
    return clusters.filter(
      (c) =>
        c.name.toLowerCase().includes(query) ||
        (c.alias ?? "").toLowerCase().includes(query) ||
        c.contextName.toLowerCase().includes(query) ||
        c.serverUrl.toLowerCase().includes(query) ||
        (c.k8sVersion ?? "").toLowerCase().includes(query),
    );
  }, [clusters, mode, query]);

  const filteredRecentResources = useMemo(() => {
    if (mode === "actions" || recentResources.length === 0) return [];
    if (!query) {
      return mode === "k8s"
        ? recentResources.slice(0, 8)
        : activeView === "k8s"
          ? recentResources.slice(0, 4)
          : [];
    }
    return recentResources
      .filter(
        (r) =>
          r.name.toLowerCase().includes(query) ||
          (r.kind ?? "").toLowerCase().includes(query) ||
          (r.namespace ?? "").toLowerCase().includes(query) ||
          r.gvr.toLowerCase().includes(query),
      )
      .slice(0, 8);
  }, [activeView, mode, query, recentResources]);

  const allK8sResources = useMemo<K8sResourceEntry[]>(() => {
    const crdEntries: K8sResourceEntry[] = [];
    const seenCrd = new Set<string>();
    const targetCaps = activeClusterId
      ? [capabilitiesByCluster[activeClusterId]].filter(Boolean)
      : Object.values(capabilitiesByCluster);
    for (const caps of targetCaps) {
      for (const crd of caps?.crds ?? []) {
        const gvr = `${crd.group}/${crd.version}/${crd.plural}`;
        if (seenCrd.has(gvr)) continue;
        seenCrd.add(gvr);
        crdEntries.push({
          id: `crd-${gvr}`,
          label: `${crd.kind} (${crd.group})`,
          gvr,
          tabType: "resources",
          keywords: `crd ${crd.kind} ${crd.plural} ${crd.group} ${gvr}`,
          crd,
        });
      }
    }
    return [...CORE_K8S_RESOURCES, ...crdEntries];
  }, [activeClusterId, capabilitiesByCluster]);

  const filteredK8sResources = useMemo(() => {
    if (mode === "actions") return [];
    if (!query) {
      if (mode === "k8s") return allK8sResources.slice(0, 8);
      return activeView === "k8s" ? allK8sResources.slice(0, 4) : [];
    }
    return allK8sResources
      .filter(
        (r) =>
          r.label.toLowerCase().includes(query) ||
          (r.gvr ?? "").toLowerCase().includes(query) ||
          r.keywords.toLowerCase().includes(query),
      )
      .slice(0, 12);
  }, [activeView, allK8sResources, mode, query]);

  const openK8sResourceEntry = (entry: K8sResourceEntry) => {
    setActiveView("k8s");
    closeCommandPalette();
    const targetClusterId = activeClusterId ?? clusters[0]?.id;
    if (!targetClusterId) {
      openCatalogTab();
      return;
    }
    if (entry.tabType === "resources" && entry.gvr) {
      openResourceTab(targetClusterId, entry.gvr, entry.label, entry.crd);
      return;
    }
    openMainTab({
      type: entry.tabType,
      clusterId: targetClusterId,
      title: entry.label,
    });
  };

  const openRecentResource = (ref: K8sResourceRef) => {
    setActiveView("k8s");
    closeCommandPalette();
    const label = ref.kind ? `${ref.kind}s` : ref.gvr;
    const tabId = openResourceTab(ref.clusterId, ref.gvr, label);
    void openResourceDetail(tabId, ref);
  };

  const selectableItems = useMemo(() => {
    const items: Array<{ key: string; run: () => void }> = [];
    for (const s of filteredSessions) {
      items.push({
        key: `sess-${s.id}`,
        run: () => void selectSession(s.id),
      });
    }
    for (let i = 0; i < filteredSearchHits.length; i++) {
      const hit = filteredSearchHits[i];
      items.push({
        key: `hit-${hit.sessionId}-${i}`,
        run: () => void selectSession(hit.sessionId),
      });
    }
    for (const c of filteredClusters) {
      items.push({
        key: `k8s-cluster-${c.id}`,
        run: () => {
          setActiveView("k8s");
          closeCommandPalette();
          void selectCluster(c.id, { openOverview: true });
        },
      });
    }
    for (const ref of filteredRecentResources) {
      items.push({
        key: `k8s-recent-${ref.clusterId}-${ref.gvr}-${ref.namespace ?? ""}-${ref.name}`,
        run: () => openRecentResource(ref),
      });
    }
    for (const res of filteredK8sResources) {
      items.push({
        key: `k8s-res-${res.id}`,
        run: () => openK8sResourceEntry(res),
      });
    }
    for (const a of filteredActions) {
      items.push({ key: `act-${a.id}`, run: a.run });
    }
    return items;
  }, [
    activeClusterId,
    closeCommandPalette,
    clusters,
    filteredActions,
    filteredClusters,
    filteredK8sResources,
    filteredRecentResources,
    filteredSearchHits,
    filteredSessions,
    openCatalogTab,
    openMainTab,
    openResourceDetail,
    openResourceTab,
    selectCluster,
    selectSession,
    setActiveView,
  ]);

  if (!open) return null;

  let runningIdx = 0;

  return (
    <div
      data-testid="command-palette"
      className="cds-dialog-backdrop fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      onClick={closeCommandPalette}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="cds-dialog-panel flex max-h-[68vh] w-full max-w-[560px] flex-col overflow-hidden rounded-[18px]"
        style={{
          backgroundColor: "var(--bg-elevated)",
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setSelectedIndex((prev) =>
              selectableItems.length === 0
                ? 0
                : (prev + 1) % selectableItems.length,
            );
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSelectedIndex((prev) =>
              selectableItems.length === 0
                ? 0
                : (prev - 1 + selectableItems.length) % selectableItems.length,
            );
          } else if (e.key === "Enter" && selectableItems[selectedIndex]) {
            e.preventDefault();
            selectableItems[selectedIndex].run();
          }
        }}
      >
        {/* Search Input */}
        <div
          className="flex items-center gap-3 border-b px-4 py-3.5"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <Search
            className="size-4 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
          {mode !== "all" && (
            <span
              data-testid="command-palette-mode-badge"
              className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              {mode === "actions" ? "操作" : "@k8s"}
            </span>
          )}
          <input
            ref={inputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSelectedIndex(0);
              const val = e.target.value;
              const t = val.trimStart();
              if (t.startsWith(">") || t.toLowerCase().startsWith("@k8s")) {
                useAppStore.setState({ searchQuery: val, searchHits: [] });
              } else {
                void searchTranscripts(val);
              }
            }}
            placeholder="搜索任务、K8s 集群/资源（输入 > 操作，@k8s 聚焦 K8s）…"
            aria-label="全局搜索"
            className="flex-1 bg-transparent text-[14px] outline-none select-text"
            style={{ color: "var(--text-primary)" }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => void searchTranscripts("")}
              className="navis-row-hover rounded-md p-1"
              style={{ color: "var(--text-muted)" }}
              aria-label="清空搜索"
            >
              <X className="size-3.5" />
            </button>
          )}
          <kbd
            className="rounded border px-1.5 py-0.5 text-[10px]"
            style={{
              borderColor: "var(--border-default)",
              color: "var(--text-muted)",
            }}
          >
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {filteredSessions.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                {query ? "匹配的任务" : "最近任务"}
              </div>
              {filteredSessions.map((sess) => {
                const idx = runningIdx++;
                const selected = idx === selectedIndex;
                return (
                  <button
                    key={sess.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => void selectSession(sess.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <MessageSquare
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      />
                      <span className="truncate">
                        {sess.title === "New Cowork Session"
                          ? "新任务"
                          : sess.title}
                      </span>
                    </span>
                    <span
                      className="shrink-0 text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {formatShortTime(sess.updatedAt)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {filteredSearchHits.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                对话记录匹配
              </div>
              {filteredSearchHits.map((hit, i) => {
                const idx = runningIdx++;
                const selected = idx === selectedIndex;
                return (
                  <button
                    key={`${hit.sessionId}-${i}`}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => void selectSession(hit.sessionId)}
                    className="block w-full rounded-lg px-2.5 py-2 text-left transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                    }}
                  >
                    <div
                      className="truncate text-[13px] font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {hit.sessionTitle === "New Cowork Session"
                        ? "新任务"
                        : hit.sessionTitle}
                    </div>
                    <div
                      className="mt-0.5 truncate text-[12px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {hit.snippet}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {filteredClusters.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                K8s 集群
              </div>
              {filteredClusters.map((c) => {
                const idx = runningIdx++;
                const selected = idx === selectedIndex;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      setActiveView("k8s");
                      closeCommandPalette();
                      void selectCluster(c.id, { openOverview: true });
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <ClusterStatusLed status={c.status} size="sm" />
                      <span className="truncate font-medium">
                        {c.alias || c.name}
                      </span>
                      <span
                        className="truncate text-[11.5px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {c.contextName}
                      </span>
                    </span>
                    <span
                      className="shrink-0 font-mono text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {c.k8sVersion || c.sourceType}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {filteredRecentResources.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                最近访问的 K8s 资源
              </div>
              {filteredRecentResources.map((ref) => {
                const idx = runningIdx++;
                const selected = idx === selectedIndex;
                return (
                  <button
                    key={`${ref.clusterId}-${ref.gvr}-${ref.namespace ?? ""}-${ref.name}`}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => openRecentResource(ref)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <History
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                      <span className="truncate font-medium">{ref.name}</span>
                      {ref.namespace && (
                        <span
                          className="truncate font-mono text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {ref.namespace}
                        </span>
                      )}
                    </span>
                    <span
                      className="shrink-0 font-mono text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {ref.kind || ref.gvr}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {filteredK8sResources.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                K8s 资源类型
              </div>
              {filteredK8sResources.map((res) => {
                const idx = runningIdx++;
                const selected = idx === selectedIndex;
                return (
                  <button
                    key={res.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => openK8sResourceEntry(res)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Table2
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                      <span className="truncate">{res.label}</span>
                    </span>
                    {res.gvr && (
                      <span
                        className="shrink-0 font-mono text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {res.gvr}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {filteredActions.length > 0 && (
            <div>
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                快捷操作
              </div>
              {filteredActions.map((act) => {
                const Icon = act.icon;
                const idx = runningIdx++;
                const selected = idx === selectedIndex;
                return (
                  <button
                    key={act.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={act.run}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--text-secondary)" }}
                      />
                      <span>{act.label}</span>
                    </span>
                    {act.hint && (
                      <span
                        className="text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {act.hint}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {selectableItems.length === 0 && (
            <div
              className="py-10 text-center text-[13px]"
              style={{ color: "var(--text-muted)" }}
            >
              未找到匹配的历史任务或操作
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

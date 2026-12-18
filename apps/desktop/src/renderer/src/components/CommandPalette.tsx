import type { K8sCrdDescriptor, SshQuickCommand } from "@navis/ipc-contract";
import {
  ArrowRightLeft,
  Bell,
  Blocks,
  Cable,
  CalendarClock,
  Compass,
  FolderPlus,
  HardDrive,
  Hexagon,
  History,
  KeyRound,
  Layers,
  LayoutGrid,
  MessageSquare,
  Moon,
  PanelBottom,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sliders,
  SquareTerminal,
  Sun,
  Table2,
  Terminal,
  X,
  Zap,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  backdropVariants,
  dialogPanelVariants,
} from "../lib/motion/variants";
import { getNavisApi } from "../lib/navisClient";
import {
  getEnvTag,
  opsTintBg,
  opsTintBorder,
  resolveOpsAccent,
} from "../lib/opsTheme";
import { formatShortcutForDisplay } from "../lib/shortcuts";
import { formatShortTime } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { type K8sResourceRef, useK8sStore } from "../store/useK8sStore";
import { parseQuickConnectExpr, useSshStore } from "../store/useSshStore";
import { ClusterStatusLed } from "./k8s/ResourceStatusBadge";
import {
  openCreateHostModal,
  openCredentialsDialog,
  sendInputToActiveTerminal,
} from "./ssh/sshUiEvents";
import { NavisIcon } from "./ui/NavisIcon";

const supportsExitPresence =
  typeof Element !== "undefined" &&
  typeof Element.prototype.animate === "function";

interface QuickActionItem {
  id: string;
  label: string;
  hint?: string;
  keywords: string;
  icon: typeof Plus;
  isK8s?: boolean;
  isSsh?: boolean;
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
  const startNewTask = useAppStore((s) => s.startNewTask);
  const addFolderMount = useAppStore((s) => s.addFolderMount);
  const openSettings = useAppStore((s) => s.openSettings);
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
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

  const sshHosts = useSshStore((s) => s.hosts);
  const sshGroups = useSshStore((s) => s.groups);
  const sshOpenTabs = useSshStore((s) => s.openTabs);
  const sshTunnels = useSshStore((s) => s.tunnels);
  const openHostTerminal = useSshStore((s) => s.openHostTerminal);
  const setActiveSshTab = useSshStore((s) => s.setActiveTab);
  const setSshWorkspaceMode = useSshStore((s) => s.setWorkspaceMode);
  const setSshRightRailTab = useSshStore((s) => s.setRightRailTab);
  const quickConnectSsh = useSshStore((s) => s.quickConnect);
  const rescanSshConfig = useSshStore((s) => s.rescanSshConfig);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [sshQuickCommands, setSshQuickCommands] = useState<SshQuickCommand[]>(
    [],
  );

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      prevFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setSelectedIndex(0);
      const id = requestAnimationFrame(() => inputRef.current?.focus());
      wasOpenRef.current = true;
      return () => cancelAnimationFrame(id);
    }
    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    }
    return undefined;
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
          void startNewTask();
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
        label: "配置模型供应商",
        keywords: "模型 供应商 api key claude openai gemini deepseek kimi glm",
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
            ? "切换为浅色主题（温润宣石）"
            : "切换为深色主题（哑光曜石）",
        keywords: "主题 深色 浅色 配色 theme",
        icon: theme === "dark" ? Sun : Moon,
        run: () => {
          toggleTheme();
          closeCommandPalette();
        },
      },
      {
        id: "toggle-solid-window-mode",
        label: "切换纯实色窗口模式（降低透明度）",
        keywords: "透明 实色 mica vibrancy reduce transparency solid 窗口 材质",
        icon: Layers,
        run: () => {
          try {
            const cur =
              window.localStorage?.getItem("navis.reduceTransparency") ===
              "true";
            const next = !cur;
            window.localStorage?.setItem(
              "navis.reduceTransparency",
              String(next),
            );
            window.dispatchEvent(
              new CustomEvent("navis:reduce-transparency-change", {
                detail: { reduceTransparency: next },
              }),
            );
          } catch {
            // ignore storage errors
          }
          closeCommandPalette();
        },
      },
      {
        id: "toggle-sidebar",
        label: "收起 / 展开侧边栏",
        hint: formatShortcutForDisplay("Mod+B"),
        keywords: "侧边栏 收起 展开 sidebar collapse toggle",
        icon: PanelLeft,
        run: () => {
          toggleSidebar();
          closeCommandPalette();
        },
      },
      {
        id: "focus-notifications",
        label: "聚焦通知中心 (Sonner)",
        hint: formatShortcutForDisplay("Alt+T"),
        keywords: "通知 提示 toast sonner notifications alert alt+t",
        icon: Bell,
        run: () => {
          closeCommandPalette();
          queueMicrotask(() => {
            const toaster = document.querySelector<HTMLElement>(
              "[data-sonner-toaster]",
            );
            if (toaster) {
              toaster.focus();
            }
            document.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "t",
                code: "KeyT",
                altKey: true,
                bubbles: true,
              }),
            );
          });
        },
      },
      {
        id: "nav-cowork",
        label: "前往 Cowork AI 协作工作区",
        hint: formatShortcutForDisplay("Mod+1"),
        keywords: "cowork ai 对话 协作 工作区 workspace",
        icon: Compass,
        run: () => {
          setActiveView("cowork");
          closeCommandPalette();
        },
      },
      {
        id: "nav-skills",
        label: "前往技能与工具",
        hint: formatShortcutForDisplay("Mod+4"),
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
        hint: formatShortcutForDisplay("Mod+5"),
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
        hint: formatShortcutForDisplay("Mod+2"),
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
      {
        id: "nav-ssh",
        label: "前往 SSH 运维工作台",
        hint: formatShortcutForDisplay("Mod+3"),
        keywords: "ssh linux terminal server sftp 终端 服务器 工作台",
        icon: SquareTerminal,
        isSsh: true,
        run: () => {
          setActiveView("ssh");
          closeCommandPalette();
        },
      },
      {
        id: "ssh-connection-center",
        label: "SSH: 打开连接中心",
        keywords: "ssh connection center hosts home 打开连接中心 主机列表",
        icon: Server,
        isSsh: true,
        run: () => {
          setActiveView("ssh");
          setSshWorkspaceMode("home");
          closeCommandPalette();
        },
      },
      {
        id: "ssh-new-host",
        label: "SSH: 新建 SSH 主机",
        keywords: "ssh new host add server create 新建 主机 添加 服务器",
        icon: Plus,
        isSsh: true,
        run: () => {
          setActiveView("ssh");
          setSshWorkspaceMode("home");
          closeCommandPalette();
          openCreateHostModal();
        },
      },
      {
        id: "ssh-rescan-config",
        label: "SSH: 刷新 ~/.ssh/config",
        keywords: "ssh config rescan refresh import 刷新 重扫 配置文件",
        icon: RefreshCw,
        isSsh: true,
        run: () => {
          setActiveView("ssh");
          closeCommandPalette();
          void rescanSshConfig();
        },
      },
      {
        id: "ssh-credentials",
        label: "SSH: 凭据与密钥库",
        keywords: "ssh credentials vault keys identity 凭据 密钥 密钥库",
        icon: ShieldCheck,
        isSsh: true,
        run: () => {
          setActiveView("ssh");
          closeCommandPalette();
          openCredentialsDialog();
        },
      },
      {
        id: "ssh-settings",
        label: "SSH: SSH 与终端设置",
        keywords: "ssh settings terminal sftp monitor vault 设置 终端",
        icon: Settings,
        isSsh: true,
        run: () => openSettings("ssh"),
      },
    ],
    [
      activeClusterId,
      addFolderMount,
      closeCommandPalette,
      clusters,
      startNewTask,
      openCatalogTab,
      openClusterSelector,
      openClusterSettings,
      openDockTab,
      openMainTab,
      openResourceTab,
      openSettings,
      recentResources,
      rescanSshConfig,
      setActiveView,
      setSshWorkspaceMode,
      theme,
      toggleDockCollapsed,
      toggleSidebar,
      toggleTheme,
    ],
  );

  const rawTrimmed = searchQuery.trim();
  const mode: "all" | "actions" | "k8s" | "ssh" = rawTrimmed.startsWith(">")
    ? "actions"
    : rawTrimmed.toLowerCase().startsWith("@k8s")
      ? "k8s"
      : rawTrimmed.toLowerCase().startsWith("@ssh")
        ? "ssh"
        : "all";
  const queryRaw =
    mode === "actions"
      ? rawTrimmed.slice(1).trim()
      : mode === "k8s" || mode === "ssh"
        ? rawTrimmed.slice(4).trim()
        : rawTrimmed;
  const query = queryRaw.toLowerCase();

  useEffect(() => {
    if (!open) return;
    if (mode !== "ssh" && activeView !== "ssh") return;
    const sshApi = getNavisApi().ssh;
    if (!sshApi?.listQuickCommands) return;
    let cancelled = false;
    void sshApi
      .listQuickCommands()
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setSshQuickCommands(list);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeView, mode, open]);

  const sshQuickConnectCandidate = useMemo(() => {
    if (mode === "actions" || mode === "k8s") return null;
    const candidateExpr = mode === "ssh" ? queryRaw : rawTrimmed;
    return parseQuickConnectExpr(candidateExpr);
  }, [mode, queryRaw, rawTrimmed]);

  const sshGroupNameById = useMemo(
    () => new Map(sshGroups.map((g) => [g.id, g.name])),
    [sshGroups],
  );

  const sshHostById = useMemo(
    () => new Map(sshHosts.map((h) => [h.id, h])),
    [sshHosts],
  );

  const filteredActions = useMemo(() => {
    const pool =
      mode === "k8s"
        ? quickActions.filter((a) => a.isK8s)
        : mode === "ssh"
          ? quickActions.filter((a) => a.isSsh)
          : quickActions;
    if (!query) {
      return mode === "actions" || mode === "k8s" || mode === "ssh"
        ? pool
        : pool.slice(0, 6);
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

  const filteredSshTabs = useMemo(() => {
    if (mode === "actions" || mode === "k8s" || sshOpenTabs.length === 0) {
      return [];
    }
    if (!query) {
      return mode === "ssh"
        ? sshOpenTabs.slice(0, 6)
        : activeView === "ssh"
          ? sshOpenTabs.slice(0, 4)
          : [];
    }
    return sshOpenTabs
      .filter((tab) => {
        const host = sshHostById.get(tab.hostId);
        return (
          tab.title.toLowerCase().includes(query) ||
          (tab.cwd ?? "").toLowerCase().includes(query) ||
          (host?.host ?? "").toLowerCase().includes(query) ||
          (host?.username ?? "").toLowerCase().includes(query)
        );
      })
      .slice(0, 6);
  }, [activeView, mode, query, sshHostById, sshOpenTabs]);

  const filteredSshHosts = useMemo(() => {
    if (mode === "actions" || mode === "k8s" || sshHosts.length === 0) {
      return [];
    }
    if (!query) {
      return mode === "ssh"
        ? sshHosts.slice(0, 10)
        : activeView === "ssh"
          ? sshHosts.slice(0, 5)
          : sshHosts.slice(0, 3);
    }
    return sshHosts
      .filter((h) => {
        const groupName = h.groupId ? (sshGroupNameById.get(h.groupId) ?? "") : "";
        return (
          h.title.toLowerCase().includes(query) ||
          h.host.toLowerCase().includes(query) ||
          h.username.toLowerCase().includes(query) ||
          (h.note ?? "").toLowerCase().includes(query) ||
          (h.envTag ?? "").toLowerCase().includes(query) ||
          groupName.toLowerCase().includes(query)
        );
      })
      .slice(0, 10);
  }, [activeView, mode, query, sshGroupNameById, sshHosts]);

  const filteredSshTunnels = useMemo(() => {
    if (mode === "actions" || mode === "k8s" || sshTunnels.length === 0) {
      return [];
    }
    if (!query) {
      return mode === "ssh"
        ? sshTunnels.slice(0, 6)
        : activeView === "ssh"
          ? sshTunnels.slice(0, 3)
          : [];
    }
    return sshTunnels
      .filter((t) => {
        const host = sshHostById.get(t.hostId);
        return (
          t.name.toLowerCase().includes(query) ||
          t.direction.toLowerCase().includes(query) ||
          t.localAddr.toLowerCase().includes(query) ||
          String(t.localPort).includes(query) ||
          t.remoteAddr.toLowerCase().includes(query) ||
          String(t.remotePort).includes(query) ||
          (host?.title ?? "").toLowerCase().includes(query)
        );
      })
      .slice(0, 6);
  }, [activeView, mode, query, sshHostById, sshTunnels]);

  const filteredSshQuickCommands = useMemo(() => {
    if (
      mode === "actions" ||
      mode === "k8s" ||
      sshQuickCommands.length === 0
    ) {
      return [];
    }
    if (!query) {
      return mode === "ssh"
        ? sshQuickCommands.slice(0, 6)
        : activeView === "ssh"
          ? sshQuickCommands.slice(0, 3)
          : [];
    }
    return sshQuickCommands
      .filter(
        (cmd) =>
          cmd.name.toLowerCase().includes(query) ||
          cmd.content.toLowerCase().includes(query) ||
          cmd.note.toLowerCase().includes(query) ||
          cmd.execMode.toLowerCase().includes(query),
      )
      .slice(0, 6);
  }, [activeView, mode, query, sshQuickCommands]);

  const filteredClusters = useMemo(() => {
    if (mode === "actions" || mode === "ssh" || clusters.length === 0) return [];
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
    if (mode === "actions" || mode === "ssh" || recentResources.length === 0) {
      return [];
    }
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
    if (mode === "actions" || mode === "ssh") return [];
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
    if (sshQuickConnectCandidate) {
      items.push({
        key: "ssh-quick-connect",
        run: () => {
          setActiveView("ssh");
          closeCommandPalette();
          void quickConnectSsh(sshQuickConnectCandidate.raw);
        },
      });
    }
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
    for (const tab of filteredSshTabs) {
      items.push({
        key: `ssh-tab-${tab.tabId}`,
        run: () => {
          setActiveView("ssh");
          setSshWorkspaceMode("workspace");
          setActiveSshTab(tab.tabId);
          closeCommandPalette();
        },
      });
    }
    for (const host of filteredSshHosts) {
      items.push({
        key: `ssh-host-${host.id}`,
        run: () => {
          setActiveView("ssh");
          openHostTerminal(host.id);
          closeCommandPalette();
        },
      });
    }
    for (const tunnel of filteredSshTunnels) {
      items.push({
        key: `ssh-tunnel-${tunnel.id}`,
        run: () => {
          setActiveView("ssh");
          openHostTerminal(tunnel.hostId);
          setSshRightRailTab("tunnels");
          closeCommandPalette();
        },
      });
    }
    for (const cmd of filteredSshQuickCommands) {
      items.push({
        key: `ssh-cmd-${cmd.id}`,
        run: () => {
          setActiveView("ssh");
          setSshWorkspaceMode("workspace");
          closeCommandPalette();
          sendInputToActiveTerminal({
            data: cmd.execMode === "exec" ? `${cmd.content}\r` : cmd.content,
          });
        },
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
    filteredSshHosts,
    filteredSshQuickCommands,
    filteredSshTabs,
    filteredSshTunnels,
    openCatalogTab,
    openHostTerminal,
    openMainTab,
    openResourceDetail,
    openResourceTab,
    quickConnectSsh,
    selectCluster,
    selectSession,
    setActiveSshTab,
    setActiveView,
    setSshRightRailTab,
    setSshWorkspaceMode,
    sshQuickConnectCandidate,
  ]);

  if (!supportsExitPresence && !open) return null;

  const safeSelectedIndex =
    selectableItems.length === 0
      ? 0
      : Math.min(selectedIndex, selectableItems.length - 1);

  let runningIdx = 0;

  const paletteNode = open ? (
    <motion.div
      key="command-palette-backdrop"
      data-testid="command-palette"
      variants={backdropVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      style={{
        backgroundColor: "var(--bg-scrim)",
        backdropFilter: "blur(3px)",
      }}
      onClick={closeCommandPalette}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        variants={dialogPanelVariants}
        initial="initial"
        animate="animate"
        exit="exit"
        className="flex max-h-[68vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-[var(--border-default)]"
        style={{
          backgroundColor: "var(--bg-elevated)",
          boxShadow: "var(--shadow-lg), var(--specular-popover)",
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
          } else if (e.key === "Enter" && selectableItems[safeSelectedIndex]) {
            e.preventDefault();
            selectableItems[safeSelectedIndex].run();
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
              {mode === "actions" ? "操作" : mode === "k8s" ? "@k8s" : "@ssh"}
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
              const lower = t.toLowerCase();
              if (
                t.startsWith(">") ||
                lower.startsWith("@k8s") ||
                lower.startsWith("@ssh") ||
                parseQuickConnectExpr(t) !== null
              ) {
                useAppStore.setState({ searchQuery: val, searchHits: [] });
              } else {
                void searchTranscripts(val);
              }
            }}
            placeholder="搜索任务、集群或主机"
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
          {sshQuickConnectCandidate && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                SSH 快速连接
              </div>
              {(() => {
                const idx = runningIdx++;
                const selected = idx === safeSelectedIndex;
                const endpoint = `${sshQuickConnectCandidate.username ? `${sshQuickConnectCandidate.username}@` : ""}${sshQuickConnectCandidate.host}:${sshQuickConnectCandidate.port}`;
                return (
                  <button
                    key="ssh-quick-connect"
                    type="button"
                    data-testid="command-palette-ssh-quick-connect"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      setActiveView("ssh");
                      closeCommandPalette();
                      void quickConnectSsh(sshQuickConnectCandidate.raw);
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Zap
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                      <span className="truncate font-medium">
                        快速连接 SSH：{endpoint}
                      </span>
                    </span>
                    <span
                      className="shrink-0 font-mono text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      Enter 直连
                    </span>
                  </button>
                );
              })()}
            </div>
          )}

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
                const selected = idx === safeSelectedIndex;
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
                const selected = idx === safeSelectedIndex;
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

          {filteredSshTabs.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                活跃 SSH 会话标签
              </div>
              {filteredSshTabs.map((tab) => {
                const idx = runningIdx++;
                const selected = idx === safeSelectedIndex;
                return (
                  <button
                    key={tab.tabId}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      setActiveView("ssh");
                      setSshWorkspaceMode("workspace");
                      setActiveSshTab(tab.tabId);
                      closeCommandPalette();
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Terminal
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                      <span className="truncate font-medium">{tab.title}</span>
                      {tab.cwd && (
                        <span
                          className="truncate font-mono text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {tab.cwd}
                        </span>
                      )}
                    </span>
                    <span
                      className="shrink-0 text-[11px]"
                      style={{
                        color:
                          tab.status === "connected"
                            ? "var(--success)"
                            : tab.status === "error"
                              ? "var(--danger)"
                              : "var(--text-muted)",
                      }}
                    >
                      {tab.status}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {filteredSshHosts.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                SSH 主机
              </div>
              {filteredSshHosts.map((host) => {
                const idx = runningIdx++;
                const selected = idx === safeSelectedIndex;
                const accent = resolveOpsAccent(host);
                const envTag = getEnvTag(host);
                const groupName = host.groupId
                  ? sshGroupNameById.get(host.groupId)
                  : undefined;
                return (
                  <button
                    key={host.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      setActiveView("ssh");
                      openHostTerminal(host.id);
                      closeCommandPalette();
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: accent }}
                      />
                      <span className="truncate font-medium">{host.title}</span>
                      {envTag && (
                        <span
                          className="shrink-0 rounded border px-1 py-0.5 text-[10px] font-semibold leading-none"
                          style={
                            envTag.tone === "danger"
                              ? {
                                  color: "var(--danger)",
                                  backgroundColor:
                                    "color-mix(in srgb, var(--danger) 12%, transparent)",
                                  borderColor:
                                    "color-mix(in srgb, var(--danger) 32%, transparent)",
                                }
                              : envTag.tone === "warning"
                                ? {
                                    color: "var(--warning)",
                                    backgroundColor:
                                      "color-mix(in srgb, var(--warning) 12%, transparent)",
                                    borderColor:
                                      "color-mix(in srgb, var(--warning) 32%, transparent)",
                                  }
                                : {
                                    color: "var(--text-secondary)",
                                    backgroundColor: opsTintBg(accent, 10),
                                    borderColor: opsTintBorder(accent, 28),
                                  }
                          }
                        >
                          {envTag.label}
                        </span>
                      )}
                      {groupName && (
                        <span
                          className="truncate text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {groupName}
                        </span>
                      )}
                    </span>
                    <span
                      className="shrink-0 font-mono text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {host.username}@{host.host}
                      {host.port !== 22 ? `:${host.port}` : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {filteredSshTunnels.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                SSH 端口转发隧道
              </div>
              {filteredSshTunnels.map((tunnel) => {
                const idx = runningIdx++;
                const selected = idx === safeSelectedIndex;
                const endpoint =
                  tunnel.direction === "dynamic"
                    ? `${tunnel.localAddr}:${tunnel.localPort} (SOCKS5)`
                    : `${tunnel.localAddr}:${tunnel.localPort} → ${tunnel.remoteAddr || "127.0.0.1"}:${tunnel.remotePort}`;
                return (
                  <button
                    key={tunnel.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      setActiveView("ssh");
                      openHostTerminal(tunnel.hostId);
                      setSshRightRailTab("tunnels");
                      closeCommandPalette();
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <ArrowRightLeft
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                      <span className="truncate font-medium">{tunnel.name}</span>
                    </span>
                    <span
                      className="shrink-0 font-mono text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {endpoint}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {filteredSshQuickCommands.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                SSH 快捷命令
              </div>
              {filteredSshQuickCommands.map((cmd) => {
                const idx = runningIdx++;
                const selected = idx === safeSelectedIndex;
                return (
                  <button
                    key={cmd.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      setActiveView("ssh");
                      setSshWorkspaceMode("workspace");
                      closeCommandPalette();
                      sendInputToActiveTerminal({
                        data:
                          cmd.execMode === "exec"
                            ? `${cmd.content}\r`
                            : cmd.content,
                      });
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Terminal
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--text-secondary)" }}
                      />
                      <span className="truncate font-medium">{cmd.name}</span>
                    </span>
                    <span
                      className="max-w-[220px] truncate font-mono text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {cmd.content}
                    </span>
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
                const selected = idx === safeSelectedIndex;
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
                const selected = idx === safeSelectedIndex;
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
                const selected = idx === safeSelectedIndex;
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
                const selected = idx === safeSelectedIndex;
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
                      <NavisIcon
                        icon={Icon}
                        scale="sm"
                        style={{ color: "var(--ink-secondary)" }}
                      />
                      <span>{act.label}</span>
                    </span>
                    {act.hint && (
                      <kbd
                        className="rounded border px-1.5 py-0.5 font-mono text-[10.5px]"
                        style={{
                          borderColor: "var(--border-subtle)",
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        {act.hint}
                      </kbd>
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] px-4 py-2 text-[11px] text-[var(--ink-tertiary)]">
          <div className="flex gap-3">
            <span>&gt; 操作</span>
            <span>@k8s 集群</span>
            <span>@ssh 主机</span>
          </div>
          <span>↑↓ 选择 · ↵ 执行 · Esc 关闭</span>
        </div>
      </motion.div>
    </motion.div>
  ) : null;

  return supportsExitPresence ? (
    <AnimatePresence>{paletteNode}</AnimatePresence>
  ) : (
    paletteNode
  );
}

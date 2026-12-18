import type {
  K8sActionRequest,
  K8sActionResult,
  K8sAddKubeconfigSourceRequest,
  K8sCapabilities,
  K8sClusterOverview,
  K8sClusterPrefsUpdate,
  K8sClusterStateEvent,
  K8sClusterSummary,
  K8sCompactItem,
  K8sCrdDescriptor,
  K8sDiagnosisRequest,
  K8sDiagnosisResult,
  K8sKubeconfigSource,
  K8sMetricsSnapshotResult,
  K8sPortForward,
  K8sStartPortForwardRequest,
} from "@navis/ipc-contract";
import { create } from "zustand";
import {
  type NavisToastAction,
  navisToast,
} from "../lib/feedback/toast";
import { type ParsedK8sError, parseK8sError } from "../lib/k8sError";
import {
  type K8sWsConnectionState,
  k8sWsClient,
  makeWatchSubKey,
} from "../lib/k8sWsClient";
import { getNavisApi } from "../lib/navisClient";
import { useAppStore } from "./useAppStore";

export type K8sMainTabType =
  | "catalog"
  | "overview"
  | "resources"
  | "port-forwards"
  | "helm-releases"
  | "helm-charts"
  | "custom-resources"
  | "dock-tab";

export interface K8sMainTab {
  id: string;
  type: K8sMainTabType;
  clusterId: string;
  gvr?: string;
  title: string;
  dockTabId?: string;
  crd?: K8sCrdDescriptor;
}

export interface K8sResourceRef {
  clusterId: string;
  gvr: string;
  name: string;
  namespace?: string;
  kind?: string;
  uid?: string;
}

export interface K8sDetailHistoryStack {
  items: K8sResourceRef[];
  index: number;
}

export type K8sDockTabType =
  | "pod-logs"
  | "pod-exec"
  | "node-shell"
  | "yaml-editor"
  | "helm-action";

export interface K8sDockTab {
  id: string;
  type: K8sDockTabType;
  clusterId: string;
  title: string;
  namespace?: string;
  pod?: string;
  container?: string;
  containers?: string[];
  nodeName?: string;
  gvr?: string;
  resourceName?: string;
  initialYaml?: string;
  isNewResource?: boolean;
  helmMode?: "install" | "upgrade";
  helmReleaseName?: string;
  helmChart?: string;
  helmVersion?: string;
  detached?: boolean;
  dirty?: boolean;
}

export interface K8sWatchStatus {
  loading: boolean;
  error?: string;
  backpressureCount?: number;
  resourceVersion?: string;
  state?: "live" | "reconnecting" | "degraded" | "stale";
  attempt?: number;
  reason?: string;
  lastEventAt?: string;
}

const RECENT_CLUSTERS_KEY = "navis.k8s.recentClusters";
const OPENED_CLUSTERS_KEY = "navis.k8s.openedClusters";
const RECENT_RESOURCES_KEY = "navis.k8s.recentResources";
const DOCK_HEIGHT_KEY = "navis.k8s.dockHeight";
const SELECTED_NS_KEY = "navis.k8s.selectedNamespaces";
const RETURN_REFS_KEY = "navis.k8s.returnRefs";
const MAX_RETURN_REFS = 30;

export type K8sReturnResourceRef = K8sResourceRef & { clusterName?: string };
export type K8sHelmSubTab = "releases" | "charts" | "repos";

const FALLBACK_KIND_TO_GVR: Record<string, string> = {
  pod: "v1/pods",
  node: "v1/nodes",
  namespace: "v1/namespaces",
  event: "v1/events",
  service: "v1/services",
  configmap: "v1/configmaps",
  secret: "v1/secrets",
  persistentvolumeclaim: "v1/persistentvolumeclaims",
  serviceaccount: "v1/serviceaccounts",
  deployment: "apps/v1/deployments",
  statefulset: "apps/v1/statefulsets",
  daemonset: "apps/v1/daemonsets",
  replicaset: "apps/v1/replicasets",
  job: "batch/v1/jobs",
  cronjob: "batch/v1/cronjobs",
  ingress: "networking.k8s.io/v1/ingresses",
};

function inferReturnGvr(kind: string): string {
  const key = kind.trim().toLowerCase();
  return FALLBACK_KIND_TO_GVR[key] ?? `v1/${key}s`;
}

function capReturnRefsMap(
  map: Record<string, K8sReturnResourceRef>,
): Record<string, K8sReturnResourceRef> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_RETURN_REFS) return map;
  return Object.fromEntries(entries.slice(entries.length - MAX_RETURN_REFS));
}

export type K8sRailView = "home" | "cluster";

export interface K8sImportYamlResult {
  ok: boolean;
  error?: string;
  clusterCount?: number;
  parsedError?: ParsedK8sError;
}

export interface K8sStoreOpResult {
  ok: boolean;
  message?: string;
  warnings?: string[];
  parsedError?: ParsedK8sError;
}

export interface K8sActionExecutionResult extends K8sActionResult {
  parsedError?: ParsedK8sError;
}

export interface K8sDiagnosisExecutionResult extends K8sDiagnosisResult {
  parsedError?: ParsedK8sError;
}

export interface MutatedResourceMarker {
  uid?: string;
  key: string;
  at: number;
}

function readJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage?.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key: string, value: unknown): void {
  try {
    window.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage errors
  }
}

function readOpenedClustersStorage(): string[] {
  const raw = readJsonStorage<unknown>(OPENED_CLUSTERS_KEY, []);
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim() && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

function makeDetailCacheKey(ref: K8sResourceRef): string {
  return `${ref.clusterId}::${ref.gvr}::${ref.namespace ?? ""}::${ref.name}`;
}

function isSecretRef(ref: Pick<K8sResourceRef, "gvr" | "kind">): boolean {
  return ref.gvr === "v1/secrets" || ref.kind?.toLowerCase() === "secret";
}

function stripSensitiveSecretAnnotationsMap(
  annotations: Record<string, string>,
): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(annotations)) {
    const low = k.toLowerCase();
    if (
      k === "kubectl.kubernetes.io/last-applied-configuration" ||
      low.includes("last-applied") ||
      low.includes("token-secret")
    ) {
      continue;
    }
    cleaned[k] = v;
  }
  return cleaned;
}

function redactSecretItemInPlace(item: K8sCompactItem): K8sCompactItem {
  const raw = item.raw
    ? (JSON.parse(JSON.stringify(item.raw)) as Record<string, unknown>)
    : undefined;
  if (raw) {
    for (const sectionKey of ["data", "stringData"]) {
      const section = raw[sectionKey];
      if (section && typeof section === "object" && !Array.isArray(section)) {
        const masked: Record<string, string> = {};
        for (const k of Object.keys(section as Record<string, unknown>)) {
          masked[k] = "<REDACTED>";
        }
        raw[sectionKey] = masked;
      }
    }
    const meta = raw.metadata;
    if (meta && typeof meta === "object" && !Array.isArray(meta)) {
      const metaObj = meta as Record<string, unknown>;
      if (
        metaObj.annotations &&
        typeof metaObj.annotations === "object" &&
        !Array.isArray(metaObj.annotations)
      ) {
        metaObj.annotations = stripSensitiveSecretAnnotationsMap(
          metaObj.annotations as Record<string, string>,
        );
      }
    }
  }
  return {
    ...item,
    annotations: stripSensitiveSecretAnnotationsMap(item.annotations ?? {}),
    summary: {
      ...(item.summary ?? {}),
      secretRedacted: true,
    },
    ...(raw ? { raw } : {}),
  };
}

interface WatchRefEntry {
  count: number;
  unsubscribe: () => void;
}

const watchRefRegistry = new Map<string, WatchRefEntry>();
let clusterStateUnsubscribe: (() => void) | null = null;
let wsStateUnsubscribe: (() => void) | null = null;
let watchStatusUnsubscribe: (() => void) | null = null;
let coworkSyncTimer: ReturnType<typeof setTimeout> | null = null;
let bootstrapInFlight: Promise<void> | null = null;
let mutatedClearTimer: ReturnType<typeof setTimeout> | null = null;

const ACTION_LABELS: Record<K8sActionRequest["action"], string> = {
  restart: "滚动重启",
  scale: "扩缩容",
  cordon: "停止调度 (Cordon)",
  uncordon: "恢复调度 (Uncordon)",
  drain: "排空节点 (Drain)",
  delete: "删除",
  force_delete: "强制删除",
  force_finalize: "Force Finalize",
  evict: "驱逐 Pod (Evict)",
  cronjob_trigger: "手动触发 CronJob",
  cronjob_suspend: "暂停 CronJob",
  cronjob_resume: "恢复 CronJob",
  rollout_pause: "暂停发布 (Pause)",
  rollout_resume: "恢复发布 (Resume)",
  rollout_undo: "回滚版本 (Undo)",
};

function formatClusterLabel(
  clusters: K8sClusterSummary[],
  clusterId?: string,
): string | undefined {
  if (!clusterId) return undefined;
  const found = clusters.find((c) => c.id === clusterId);
  return found?.alias || found?.name || clusterId;
}

function formatResourceMeta(
  clusters: K8sClusterSummary[],
  clusterId: string,
  namespace?: string,
  name?: string,
): string {
  const clusterName = formatClusterLabel(clusters, clusterId) ?? clusterId;
  if (!name) return clusterName;
  const target = namespace ? `${namespace}/${name}` : name;
  return `${clusterName} · ${target}`;
}

export function makeResourceMutationKey(
  clusterId: string,
  gvr: string,
  namespace: string | undefined,
  name: string,
): string {
  return `${clusterId}::${gvr}::${namespace ?? ""}::${name}`;
}

interface K8sState {
  initialized: boolean;
  clustersLoading: boolean;
  clusters: K8sClusterSummary[];
  kubeconfigSources: K8sKubeconfigSource[];
  activeClusterId: string | null;
  activeRailView: K8sRailView;
  openedClusterIds: string[];
  recentClusterIds: string[];
  clusterSelectorOpen: boolean;
  clusterSettingsClusterId: string | null;
  clusterSettingsOpen: boolean;

  capabilitiesByCluster: Record<string, K8sCapabilities>;
  overviewsByCluster: Record<string, K8sClusterOverview>;
  metricsSnapshotByCluster: Record<
    string,
    { nodes?: K8sMetricsSnapshotResult; pods?: K8sMetricsSnapshotResult }
  >;
  namespacesByCluster: Record<string, string[]>;
  selectedNamespacesByCluster: Record<string, string[]>;
  k8sReturnRefBySessionId: Record<string, K8sReturnResourceRef>;
  auditDrawerOpen: boolean;
  helmInitialSubTab: K8sHelmSubTab;

  mainTabs: K8sMainTab[];
  activeMainTabId: string | null;

  resourcesBySubKey: Record<string, Record<string, K8sCompactItem>>;
  watchStatusBySubKey: Record<string, K8sWatchStatus>;

  detailDrawersByTab: Record<string, K8sDetailHistoryStack>;
  detailDrawerOpenByTab: Record<string, boolean>;
  detailItemsCache: Record<string, K8sCompactItem>;

  dockTabs: K8sDockTab[];
  activeDockTabId: string | null;
  dockCollapsed: boolean;
  dockHeight: number;
  detachedDockTabIds: string[];

  portForwards: K8sPortForward[];
  wsConnectionState: K8sWsConnectionState;
  splitRequestSeq: number;
  recentResources: K8sResourceRef[];
  lastMutatedResource: MutatedResourceMarker | null;
  helmRefreshSeq: number;

  markResourceMutated(uid: string | undefined, key: string): void;
  notifyHelmChanged(): void;
  bootstrapK8s(): Promise<void>;
  requestSplitRight(): void;
  refreshClusters(): Promise<void>;
  connectCluster(clusterId: string): Promise<K8sClusterSummary | null>;
  disconnectCluster(clusterId: string): Promise<K8sClusterSummary | null>;
  selectCluster(
    clusterId: string,
    opts?: { openOverview?: boolean; newTab?: boolean },
  ): Promise<void>;
  openHomeView(): void;
  closeClusterFromRail(clusterId: string): void;
  importKubeconfigYaml(req: {
    name: string;
    yaml: string;
  }): Promise<K8sImportYamlResult>;
  updateClusterPrefs(
    req: K8sClusterPrefsUpdate,
  ): Promise<K8sClusterSummary | null>;

  refreshKubeconfigSources(): Promise<void>;
  addKubeconfigSource(
    req: K8sAddKubeconfigSourceRequest,
  ): Promise<K8sKubeconfigSource | null>;
  removeKubeconfigSource(sourceId: string): Promise<K8sStoreOpResult>;
  rescanKubeconfigSources(): Promise<
    K8sStoreOpResult & { clusterCount?: number }
  >;

  openClusterSelector(): void;
  closeClusterSelector(): void;
  toggleClusterSelector(): void;
  openClusterSettings(clusterId?: string | null): void;
  closeClusterSettings(): void;

  fetchCapabilities(
    clusterId: string,
    forceRefresh?: boolean,
  ): Promise<K8sCapabilities | null>;
  fetchOverview(clusterId: string): Promise<K8sClusterOverview | null>;
  fetchMetricsSnapshot(
    clusterId: string,
    scope: "nodes" | "pods",
    namespace?: string,
  ): Promise<K8sMetricsSnapshotResult | null>;
  fetchNamespaces(clusterId: string): Promise<string[]>;
  setSelectedNamespaces(clusterId: string, namespaces: string[]): void;
  setAuditDrawerOpen(open: boolean): void;
  setHelmInitialSubTab(tab: K8sHelmSubTab): void;
  returnToK8sFromSession(sessionId: string): Promise<void>;

  openMainTab(
    tab: Omit<K8sMainTab, "id"> & { id?: string },
    opts?: { activate?: boolean; allowDuplicate?: boolean },
  ): string;
  closeMainTab(tabId: string): void;
  setActiveMainTab(tabId: string): void;
  openCatalogTab(): string;
  openOverviewTab(clusterId: string): string;
  openResourceTab(
    clusterId: string,
    gvr: string,
    title: string,
    crd?: K8sCrdDescriptor,
  ): string;

  acquireWatch(
    clusterId: string,
    gvr: string,
    namespaces?: string[],
  ): () => void;

  openResourceDetail(
    tabId: string,
    ref: K8sResourceRef,
    opts?: { revealSecrets?: boolean },
  ): Promise<void>;
  closeResourceDetail(tabId: string): void;
  navigateDetailBack(tabId: string): void;
  navigateDetailForward(tabId: string): void;
  refreshResourceDetail(
    ref: K8sResourceRef,
    opts?: { revealSecrets?: boolean },
  ): Promise<K8sCompactItem | null>;
  revealSecretDetail(tabId: string): Promise<K8sCompactItem | null>;
  redactSecretDetail(tabId: string): Promise<void>;

  openDockTab(tab: Omit<K8sDockTab, "id"> & { id?: string }): string;
  closeDockTab(dockTabId: string): void;
  setActiveDockTab(dockTabId: string): void;
  setDockTabDirty(tabId: string, dirty: boolean): void;
  setDockCollapsed(collapsed: boolean): void;
  toggleDockCollapsed(): void;
  setDockHeight(height: number): void;
  detachDockTabToMain(dockTabId: string): void;
  reattachDockTabToBottom(dockTabId: string): void;

  refreshPortForwards(clusterId?: string): Promise<void>;
  startPortForward(
    req: K8sStartPortForwardRequest,
  ): Promise<K8sPortForward | null>;
  stopPortForward(forwardId: string): Promise<K8sStoreOpResult>;

  executeResourceAction(
    req: K8sActionRequest,
    opts?: { silentToast?: boolean; uid?: string; kind?: string },
  ): Promise<K8sActionExecutionResult>;
  scheduleSyncCoworkContext(): void;
  syncCoworkContextNow(): Promise<void>;
  sendToCoworkDiagnosis(
    req: K8sDiagnosisRequest,
  ): Promise<K8sDiagnosisExecutionResult>;

  applyClusterStateEvent(event: K8sClusterStateEvent): void;
}

export const useK8sStore = create<K8sState>((set, get) => ({
  initialized: false,
  clustersLoading: false,
  clusters: [],
  kubeconfigSources: [],
  activeClusterId: null,
  activeRailView: "home",
  openedClusterIds: readOpenedClustersStorage(),
  recentClusterIds: readJsonStorage<string[]>(RECENT_CLUSTERS_KEY, []),
  clusterSelectorOpen: false,
  clusterSettingsClusterId: null,
  clusterSettingsOpen: false,

  capabilitiesByCluster: {},
  overviewsByCluster: {},
  metricsSnapshotByCluster: {},
  namespacesByCluster: {},
  selectedNamespacesByCluster: readJsonStorage<Record<string, string[]>>(
    SELECTED_NS_KEY,
    {},
  ),
  k8sReturnRefBySessionId: capReturnRefsMap(
    readJsonStorage<Record<string, K8sReturnResourceRef>>(RETURN_REFS_KEY, {}),
  ),
  auditDrawerOpen: false,
  helmInitialSubTab: "releases",

  mainTabs: [],
  activeMainTabId: null,

  resourcesBySubKey: {},
  watchStatusBySubKey: {},

  detailDrawersByTab: {},
  detailDrawerOpenByTab: {},
  detailItemsCache: {},

  dockTabs: [],
  activeDockTabId: null,
  dockCollapsed: true,
  dockHeight: readJsonStorage<number>(DOCK_HEIGHT_KEY, 280),
  detachedDockTabIds: [],

  portForwards: [],
  wsConnectionState: "disconnected",
  splitRequestSeq: 0,
  recentResources: readJsonStorage<K8sResourceRef[]>(RECENT_RESOURCES_KEY, []),
  lastMutatedResource: null,
  helmRefreshSeq: 0,

  markResourceMutated: (uid, key) => {
    const at = Date.now();
    if (mutatedClearTimer !== null) {
      clearTimeout(mutatedClearTimer);
    }
    set({ lastMutatedResource: { uid, key, at } });
    mutatedClearTimer = setTimeout(() => {
      mutatedClearTimer = null;
      const cur = get().lastMutatedResource;
      if (cur && cur.at === at) {
        set({ lastMutatedResource: null });
      }
    }, 2200);
  },

  notifyHelmChanged: () => {
    set((s) => ({ helmRefreshSeq: s.helmRefreshSeq + 1 }));
  },

  requestSplitRight: () => {
    set((s) => ({ splitRequestSeq: s.splitRequestSeq + 1 }));
  },

  bootstrapK8s: async () => {
    const api = getNavisApi();
    if (!wsStateUnsubscribe) {
      wsStateUnsubscribe = k8sWsClient.subscribeConnectionState((wsState) => {
        set({ wsConnectionState: wsState });
      });
    }
    if (!watchStatusUnsubscribe) {
      watchStatusUnsubscribe = k8sWsClient.subscribeWatchStatus(
        (subKey, status) => {
          set((s) => {
            const prev = s.watchStatusBySubKey[subKey] ?? { loading: false };
            return {
              watchStatusBySubKey: {
                ...s.watchStatusBySubKey,
                [subKey]: {
                  ...prev,
                  ...(status.state === "live"
                    ? { loading: false, error: undefined }
                    : {}),
                  state: status.state,
                  attempt: status.attempt,
                  reason: status.reason,
                  lastEventAt: status.lastEventAt ?? prev.lastEventAt,
                },
              },
            };
          });
        },
      );
    }
    if (!clusterStateUnsubscribe && api.k8s?.onClusterStateChanged) {
      clusterStateUnsubscribe = api.k8s.onClusterStateChanged((event) => {
        get().applyClusterStateEvent(event);
      });
    }

    if (get().initialized) return;
    if (bootstrapInFlight) return bootstrapInFlight;

    set({ initialized: true });
    bootstrapInFlight = (async () => {
      await Promise.allSettled([
        get().refreshClusters(),
        get().refreshKubeconfigSources(),
        get().refreshPortForwards(),
      ]);

      const { clusters, activeClusterId, openedClusterIds } = get();
      if (!activeClusterId && openedClusterIds.length > 0) {
        const firstOpened = clusters.find((c) => c.id === openedClusterIds[0]);
        if (firstOpened) {
          set({ activeClusterId: firstOpened.id });
        }
      }
    })().finally(() => {
      bootstrapInFlight = null;
    });

    return bootstrapInFlight;
  },

  refreshClusters: async () => {
    const api = getNavisApi();
    if (!api.k8s?.listClusters) return;
    set({ clustersLoading: true });
    try {
      const clusters = await api.k8s.listClusters();
      const validIds = new Set(clusters.map((c) => c.id));
      const prevOpened = get().openedClusterIds;
      const nextOpened = prevOpened.filter((id) => validIds.has(id));
      if (nextOpened.length !== prevOpened.length) {
        writeJsonStorage(OPENED_CLUSTERS_KEY, nextOpened);
      }
      set({
        clusters,
        clustersLoading: false,
        openedClusterIds: nextOpened,
      });
    } catch {
      set({ clustersLoading: false });
    }
  },

  connectCluster: async (clusterId) => {
    const api = getNavisApi();
    const meta = formatClusterLabel(get().clusters, clusterId);
    const toastId = `navis:k8s:connect:${clusterId}`;
    if (!api.k8s?.connectCluster) {
      const parsed = parseK8sError("K8s 集群连接通道尚未就绪");
      navisToast.error("连接集群失败", {
        id: toastId,
        description: `${parsed.message} · ${meta}`,
      });
      return null;
    }
    navisToast.loading(`正在连接集群 ${meta}…`, { id: toastId });
    try {
      const updated = await api.k8s.connectCluster({ clusterId });
      set((s) => ({
        clusters: s.clusters.some((c) => c.id === updated.id)
          ? s.clusters.map((c) => (c.id === updated.id ? updated : c))
          : [...s.clusters, updated],
      }));
      const nextMeta = updated.alias || updated.name || meta;
      if (updated.status === "access_granted") {
        navisToast.success("已连接集群", {
          id: toastId,
          description: updated.k8sVersion
            ? `${nextMeta} · Kubernetes ${updated.k8sVersion}`
            : nextMeta,
        });
        void Promise.allSettled([
          get().fetchCapabilities(clusterId),
          get().fetchNamespaces(clusterId),
          get().fetchOverview(clusterId),
        ]).then((results) => {
          const failed = results.filter((r) => r.status === "rejected");
          if (failed.length > 0) {
            navisToast.warning("集群元数据部分加载失败", {
              id: `navis:k8s:meta:${clusterId}`,
              description: `${nextMeta}：Capabilities 或命名空间列表未能完整同步，请稍后刷新。`,
            });
          }
        });
      } else {
        const parsed = updated.statusMessage
          ? parseK8sError(updated.statusMessage)
          : null;
        const isErr =
          updated.status === "offline" ||
          updated.status === "error" ||
          updated.status === "access_denied";
        const title = parsed?.title ?? "集群暂未就绪";
        const desc = `${parsed?.message ?? (updated.statusMessage || `当前状态：${updated.status}`)} · ${nextMeta}`;
        const opts = {
          id: toastId,
          description: desc,
          action: {
            label: "重试",
            onClick: () => void get().connectCluster(clusterId),
          },
        };
        if (isErr) {
          navisToast.error(title, opts);
        } else {
          navisToast.warning(title, opts);
        }
      }
      return updated;
    } catch (err) {
      const parsed = parseK8sError(err);
      navisToast.error(parsed.title, {
        id: toastId,
        description: `${parsed.message} · ${meta}`,
        action:
          parsed.actionHint === "retry" || parsed.actionHint === "reconnect"
            ? {
                label: "重试",
                onClick: () => void get().connectCluster(clusterId),
              }
            : undefined,
      });
      return null;
    }
  },

  disconnectCluster: async (clusterId) => {
    const api = getNavisApi();
    const meta = formatClusterLabel(get().clusters, clusterId);
    const toastId = `navis:k8s:connect:${clusterId}`;
    if (!api.k8s?.disconnectCluster) {
      navisToast.error("断开集群失败", {
        id: toastId,
        description: `K8s 集群断开通道尚未就绪 · ${meta}`,
      });
      return null;
    }
    navisToast.loading(`正在断开集群 ${meta}…`, { id: toastId });
    try {
      const updated = await api.k8s.disconnectCluster({ clusterId });
      set((s) => {
        const nextDetailCache = { ...s.detailItemsCache };
        const clusterSecretPrefix = `${clusterId}::v1/secrets::`;
        for (const key of Object.keys(nextDetailCache)) {
          if (key.startsWith(clusterSecretPrefix)) {
            delete nextDetailCache[key];
          }
        }
        return {
          clusters: s.clusters.map((c) => (c.id === updated.id ? updated : c)),
          detailItemsCache: nextDetailCache,
        };
      });
      navisToast.info("已断开集群连接", {
        id: toastId,
        description: updated.alias || updated.name || meta,
      });
      return updated;
    } catch (err) {
      const parsed = parseK8sError(err);
      navisToast.error(parsed.title, {
        id: toastId,
        description: `${parsed.message} · ${meta}`,
        action:
          parsed.actionHint === "retry"
            ? {
                label: "重试",
                onClick: () => void get().disconnectCluster(clusterId),
              }
            : undefined,
      });
      return null;
    }
  },

  selectCluster: async (clusterId, opts) => {
    const prevRecents = get().recentClusterIds.filter((id) => id !== clusterId);
    const nextRecents = [clusterId, ...prevRecents].slice(0, 12);
    writeJsonStorage(RECENT_CLUSTERS_KEY, nextRecents);

    const prevOpened = get().openedClusterIds;
    const nextOpened = prevOpened.includes(clusterId)
      ? prevOpened
      : [...prevOpened, clusterId];
    if (nextOpened !== prevOpened) {
      writeJsonStorage(OPENED_CLUSTERS_KEY, nextOpened);
    }

    set({
      activeClusterId: clusterId,
      activeRailView: "cluster",
      openedClusterIds: nextOpened,
      recentClusterIds: nextRecents,
    });

    const cluster = get().clusters.find((c) => c.id === clusterId);
    if (
      cluster &&
      (cluster.status === "disconnected" || cluster.status === "offline")
    ) {
      void get().connectCluster(clusterId);
    } else if (cluster?.status === "access_granted") {
      if (!get().capabilitiesByCluster[clusterId]) {
        void get().fetchCapabilities(clusterId);
      }
      if (!get().namespacesByCluster[clusterId]) {
        void get().fetchNamespaces(clusterId);
      }
    }

    if (opts?.openOverview !== false) {
      const hasClusterTab = get().mainTabs.some(
        (t) => t.clusterId === clusterId && t.type !== "catalog",
      );
      if (!hasClusterTab || opts?.newTab) {
        get().openOverviewTab(clusterId);
      } else {
        const existing = get().mainTabs.find(
          (t) => t.clusterId === clusterId && t.type !== "catalog",
        );
        if (existing) {
          set({ activeMainTabId: existing.id });
        }
      }
    }

    get().scheduleSyncCoworkContext();
  },

  openHomeView: () => {
    set({ activeRailView: "home" });
  },

  closeClusterFromRail: (clusterId) => {
    const state = get();
    const removedIdx = state.openedClusterIds.indexOf(clusterId);
    const nextOpened = state.openedClusterIds.filter((id) => id !== clusterId);
    writeJsonStorage(OPENED_CLUSTERS_KEY, nextOpened);

    const closedTabIds = new Set(
      state.mainTabs
        .filter((t) => t.clusterId === clusterId && t.type !== "catalog")
        .map((t) => t.id),
    );
    const nextMainTabs = state.mainTabs.filter((t) => !closedTabIds.has(t.id));
    const nextDrawers = { ...state.detailDrawersByTab };
    const nextDrawerOpen = { ...state.detailDrawerOpenByTab };
    const nextDetailCache = { ...state.detailItemsCache };
    const clusterSecretPrefix = `${clusterId}::v1/secrets::`;
    for (const key of Object.keys(nextDetailCache)) {
      if (key.startsWith(clusterSecretPrefix)) {
        delete nextDetailCache[key];
      }
    }
    for (const tid of closedTabIds) {
      delete nextDrawers[tid];
      delete nextDrawerOpen[tid];
    }

    let nextActiveClusterId = state.activeClusterId;
    let nextRailView = state.activeRailView;
    let nextActiveMainTabId = state.activeMainTabId;

    if (state.activeClusterId === clusterId) {
      if (nextOpened.length > 0) {
        const fallbackIdx =
          removedIdx >= 0 ? Math.min(removedIdx, nextOpened.length - 1) : 0;
        nextActiveClusterId = nextOpened[fallbackIdx] ?? null;
      } else {
        nextActiveClusterId = null;
        nextRailView = "home";
      }
    }

    if (nextActiveMainTabId && closedTabIds.has(nextActiveMainTabId)) {
      const fallbackTab = nextActiveClusterId
        ? nextMainTabs.find((t) => t.clusterId === nextActiveClusterId)
        : undefined;
      nextActiveMainTabId = fallbackTab?.id ?? nextMainTabs[0]?.id ?? null;
    }

    set({
      openedClusterIds: nextOpened,
      activeClusterId: nextActiveClusterId,
      activeRailView: nextRailView,
      mainTabs: nextMainTabs,
      activeMainTabId: nextActiveMainTabId,
      detailDrawersByTab: nextDrawers,
      detailDrawerOpenByTab: nextDrawerOpen,
      detailItemsCache: nextDetailCache,
    });

    if (
      nextRailView === "cluster" &&
      nextActiveClusterId &&
      !nextMainTabs.some(
        (t) => t.clusterId === nextActiveClusterId && t.type !== "catalog",
      )
    ) {
      get().openOverviewTab(nextActiveClusterId);
    }

    get().scheduleSyncCoworkContext();
  },

  importKubeconfigYaml: async (req) => {
    const api = getNavisApi();
    const importFn = api.k8s?.importKubeconfigYaml;
    const toastId = "navis:k8s:kubeconfig:import";
    if (!importFn) {
      const msg = "当前版本暂不支持 YAML 直接导入";
      navisToast.error("导入 Kubeconfig 失败", { id: toastId, description: msg });
      return { ok: false, error: msg };
    }
    const nameLabel = req.name.trim() || undefined;
    try {
      const clusterCount = await navisToast.runAsync(
        toastId,
        "正在导入 Kubeconfig…",
        async () => {
          const res = await importFn({
            name: req.name.trim(),
            yaml: req.yaml,
          });
          if (Array.isArray(res?.clusters)) {
            set({ clusters: res.clusters });
          } else {
            await get().refreshClusters();
          }
          await get().refreshKubeconfigSources();
          return res?.source?.clusterCount ?? 0;
        },
        {
          onSuccess: (count) => ({
            title: "已导入 Kubeconfig",
            opts: {
              description: nameLabel
                ? `${nameLabel} · 发现 ${count} 个集群`
                : `发现 ${count} 个集群`,
            },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            return {
              title: parsed.title,
              opts: { description: parsed.message },
            };
          },
        },
      );
      return { ok: true, clusterCount };
    } catch (err) {
      const parsed = parseK8sError(err);
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  updateClusterPrefs: async (req) => {
    const api = getNavisApi();
    const meta = formatClusterLabel(get().clusters, req.clusterId);
    const toastId = `navis:k8s:prefs:${req.clusterId}`;
    if (!api.k8s?.updateClusterPrefs) {
      navisToast.error("更新集群配置失败", {
        id: toastId,
        description: `K8s 配置通道尚未就绪 · ${meta}`,
      });
      return null;
    }
    try {
      const updated = await api.k8s.updateClusterPrefs(req);
      set((s) => ({
        clusters: s.clusters.map((c) => (c.id === updated.id ? updated : c)),
      }));
      navisToast.success("已保存集群配置", {
        id: toastId,
        description: updated.alias || updated.name || meta,
      });
      return updated;
    } catch (err) {
      const parsed = parseK8sError(err);
      navisToast.error("更新集群配置失败", {
        id: toastId,
        description: `${parsed.message} · ${meta}`,
      });
      return null;
    }
  },

  refreshKubeconfigSources: async () => {
    const api = getNavisApi();
    if (!api.k8s?.listKubeconfigSources) return;
    const sources = await api.k8s.listKubeconfigSources();
    set({ kubeconfigSources: sources });
  },

  addKubeconfigSource: async (req) => {
    const api = getNavisApi();
    const toastId = `navis:k8s:kubeconfig:add:${req.path}`;
    if (!api.k8s?.addKubeconfigSource) {
      navisToast.error("添加 Kubeconfig 源失败", {
        id: toastId,
        description: "K8s Kubeconfig 管理通道尚未就绪",
      });
      return null;
    }
    try {
      return await navisToast.runAsync(
        toastId,
        "正在添加 Kubeconfig 源…",
        async () => {
          const added = await api.k8s.addKubeconfigSource(req);
          await Promise.all([
            get().refreshKubeconfigSources(),
            get().refreshClusters(),
          ]);
          return added;
        },
        {
          onSuccess: (added) => ({
            title: "已添加 Kubeconfig 源",
            opts: { description: added.label || added.path },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            return {
              title: "添加 Kubeconfig 源失败",
              opts: { description: parsed.message },
            };
          },
        },
      );
    } catch {
      return null;
    }
  },

  removeKubeconfigSource: async (sourceId) => {
    const api = getNavisApi();
    const src = get().kubeconfigSources.find((s) => s.id === sourceId);
    const meta = src?.label || src?.path || sourceId;
    const toastId = `navis:k8s:kubeconfig:remove:${sourceId}`;
    if (!api.k8s?.removeKubeconfigSource) {
      const msg = "K8s Kubeconfig 管理通道尚未就绪";
      navisToast.error("移除 Kubeconfig 源失败", {
        id: toastId,
        description: `${msg} · ${meta}`,
      });
      return { ok: false, message: msg };
    }
    try {
      await navisToast.runAsync(
        toastId,
        "正在移除 Kubeconfig 源…",
        async () => {
          await api.k8s.removeKubeconfigSource({ sourceId });
          await Promise.all([
            get().refreshKubeconfigSources(),
            get().refreshClusters(),
          ]);
        },
        {
          onSuccess: () => ({
            title: "已移除 Kubeconfig 源",
            opts: { description: meta },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            return {
              title: "移除 Kubeconfig 源失败",
              opts: { description: `${parsed.message} · ${meta}` },
            };
          },
        },
      );
      return { ok: true };
    } catch (err) {
      const parsed = parseK8sError(err);
      return { ok: false, message: parsed.message, parsedError: parsed };
    }
  },

  rescanKubeconfigSources: async () => {
    const api = getNavisApi();
    const toastId = "navis:k8s:kubeconfig:rescan";
    if (!api.k8s?.rescanKubeconfigSources) {
      const msg = "K8s Kubeconfig 扫描通道尚未就绪";
      navisToast.error("扫描 Kubeconfig 失败", { id: toastId, description: msg });
      return { ok: false, message: msg };
    }
    try {
      const clusters = await navisToast.runAsync(
        toastId,
        "正在重新扫描 Kubeconfig…",
        async () => {
          const list = await api.k8s.rescanKubeconfigSources();
          set({ clusters: list });
          await get().refreshKubeconfigSources();
          return list;
        },
        {
          onSuccess: (list) => ({
            title: "Kubeconfig 扫描完成",
            opts: { description: `共发现 ${list.length} 个集群` },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            return {
              title: "扫描 Kubeconfig 失败",
              opts: {
                description: parsed.message,
                action: {
                  label: "重试",
                  onClick: () => void get().rescanKubeconfigSources(),
                },
              },
            };
          },
        },
      );
      return { ok: true, clusterCount: clusters.length };
    } catch (err) {
      const parsed = parseK8sError(err);
      return { ok: false, message: parsed.message, parsedError: parsed };
    }
  },

  openClusterSelector: () => set({ clusterSelectorOpen: true }),
  closeClusterSelector: () => set({ clusterSelectorOpen: false }),
  toggleClusterSelector: () =>
    set((s) => ({ clusterSelectorOpen: !s.clusterSelectorOpen })),

  openClusterSettings: (clusterId) =>
    set({
      clusterSettingsClusterId: clusterId ?? get().activeClusterId,
      clusterSettingsOpen: true,
    }),

  closeClusterSettings: () => set({ clusterSettingsOpen: false }),

  fetchCapabilities: async (clusterId, forceRefresh) => {
    const api = getNavisApi();
    if (!api.k8s?.getCapabilities) return null;
    try {
      const caps = await api.k8s.getCapabilities({ clusterId, forceRefresh });
      set((s) => ({
        capabilitiesByCluster: {
          ...s.capabilitiesByCluster,
          [clusterId]: caps,
        },
      }));
      return caps;
    } catch {
      return null;
    }
  },

  fetchOverview: async (clusterId) => {
    const api = getNavisApi();
    if (!api.k8s?.getClusterOverview) return null;
    try {
      const overview = await api.k8s.getClusterOverview({ clusterId });
      set((s) => ({
        overviewsByCluster: {
          ...s.overviewsByCluster,
          [clusterId]: overview,
        },
      }));
      return overview;
    } catch {
      return null;
    }
  },

  fetchMetricsSnapshot: async (clusterId, scope, _namespace) => {
    const api = getNavisApi();
    if (!api.k8s?.getMetricsSnapshot) return null;
    try {
      const snap = await api.k8s.getMetricsSnapshot({
        clusterId,
        scope,
        namespace: scope === "pods" ? undefined : _namespace,
      });
      set((s) => ({
        metricsSnapshotByCluster: {
          ...s.metricsSnapshotByCluster,
          [clusterId]: {
            ...(s.metricsSnapshotByCluster[clusterId] ?? {}),
            [scope]: snap,
          },
        },
      }));
      return snap;
    } catch {
      return null;
    }
  },

  setAuditDrawerOpen: (open) => set({ auditDrawerOpen: open }),
  setHelmInitialSubTab: (tab) => set({ helmInitialSubTab: tab }),

  returnToK8sFromSession: async (sessionId) => {
    const ref = get().k8sReturnRefBySessionId[sessionId];
    if (!ref) return;

    useAppStore.getState().setActiveView("k8s");

    if (!get().initialized) {
      await get().bootstrapK8s();
    }

    const prevOpened = get().openedClusterIds;
    const nextOpened = prevOpened.includes(ref.clusterId)
      ? prevOpened
      : [...prevOpened, ref.clusterId];
    if (nextOpened !== prevOpened) {
      writeJsonStorage(OPENED_CLUSTERS_KEY, nextOpened);
    }
    set({
      activeClusterId: ref.clusterId,
      activeRailView: "cluster",
      openedClusterIds: nextOpened,
    });

    const cluster = get().clusters.find((c) => c.id === ref.clusterId);
    if (!cluster || cluster.status !== "access_granted") {
      await get().connectCluster(ref.clusterId);
    } else {
      if (!get().capabilitiesByCluster[ref.clusterId]) {
        void get().fetchCapabilities(ref.clusterId);
      }
      if (!get().namespacesByCluster[ref.clusterId]) {
        void get().fetchNamespaces(ref.clusterId);
      }
    }

    const tabId = get().openResourceTab(
      ref.clusterId,
      ref.gvr,
      ref.kind || ref.gvr.split("/").pop() || "Resource",
    );
    await get().openResourceDetail(tabId, ref);
  },

  fetchNamespaces: async (clusterId) => {
    const api = getNavisApi();
    if (!api.k8s?.listNamespaces) return [];
    try {
      const namespaces = await api.k8s.listNamespaces({ clusterId });
      set((s) => ({
        namespacesByCluster: {
          ...s.namespacesByCluster,
          [clusterId]: namespaces,
        },
      }));
      return namespaces;
    } catch {
      return [];
    }
  },

  setSelectedNamespaces: (clusterId, namespaces) => {
    const cleaned = Array.from(new Set(namespaces.filter(Boolean)));
    set((s) => {
      const nextMap = {
        ...s.selectedNamespacesByCluster,
        [clusterId]: cleaned,
      };
      writeJsonStorage(SELECTED_NS_KEY, nextMap);
      return { selectedNamespacesByCluster: nextMap };
    });
    get().scheduleSyncCoworkContext();
  },

  openMainTab: (tab, opts) => {
    const activate = opts?.activate !== false;
    const allowDuplicate = opts?.allowDuplicate === true;

    if (!allowDuplicate) {
      const existing = get().mainTabs.find(
        (t) =>
          t.type === tab.type &&
          t.clusterId === tab.clusterId &&
          t.gvr === tab.gvr &&
          t.dockTabId === tab.dockTabId,
      );
      if (existing) {
        if (activate) {
          const prevOpened = get().openedClusterIds;
          const nextOpened =
            existing.clusterId &&
            existing.type !== "catalog" &&
            !prevOpened.includes(existing.clusterId)
              ? [...prevOpened, existing.clusterId]
              : prevOpened;
          if (nextOpened !== prevOpened) {
            writeJsonStorage(OPENED_CLUSTERS_KEY, nextOpened);
          }
          set({
            activeMainTabId: existing.id,
            openedClusterIds: nextOpened,
            ...(existing.type === "catalog"
              ? { activeRailView: "home" as const }
              : existing.clusterId
                ? {
                    activeClusterId: existing.clusterId,
                    activeRailView: "cluster" as const,
                  }
                : {}),
          });
          get().scheduleSyncCoworkContext();
        }
        return existing.id;
      }
    }

    const id =
      tab.id ??
      `tab-${tab.type}-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 6)}`;
    const newTab: K8sMainTab = { ...tab, id };
    set((s) => {
      const nextOpened =
        activate &&
        newTab.clusterId &&
        newTab.type !== "catalog" &&
        !s.openedClusterIds.includes(newTab.clusterId)
          ? [...s.openedClusterIds, newTab.clusterId]
          : s.openedClusterIds;
      if (nextOpened !== s.openedClusterIds) {
        writeJsonStorage(OPENED_CLUSTERS_KEY, nextOpened);
      }
      return {
        mainTabs: [...s.mainTabs, newTab],
        openedClusterIds: nextOpened,
        ...(activate ? { activeMainTabId: id } : {}),
        ...(activate && newTab.type === "catalog"
          ? { activeRailView: "home" as const }
          : activate && newTab.clusterId
            ? {
                activeClusterId: newTab.clusterId,
                activeRailView: "cluster" as const,
              }
            : {}),
      };
    });
    if (activate) {
      get().scheduleSyncCoworkContext();
    }
    return id;
  },

  closeMainTab: (tabId) => {
    const tab = get().mainTabs.find((t) => t.id === tabId);
    if (tab?.type === "dock-tab" && tab.dockTabId) {
      get().reattachDockTabToBottom(tab.dockTabId);
      return;
    }

    set((s) => {
      const idx = s.mainTabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return s;
      const nextTabs = s.mainTabs.filter((t) => t.id !== tabId);
      let nextActiveId = s.activeMainTabId;
      if (s.activeMainTabId === tabId) {
        const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
        nextActiveId = fallback?.id ?? null;
      }
      const nextDrawers = { ...s.detailDrawersByTab };
      const nextDrawerOpen = { ...s.detailDrawerOpenByTab };
      const nextDetailCache = { ...s.detailItemsCache };
      const closedStack = nextDrawers[tabId];
      if (closedStack) {
        for (const itemRef of closedStack.items) {
          if (isSecretRef(itemRef)) {
            delete nextDetailCache[makeDetailCacheKey(itemRef)];
          }
        }
      }
      delete nextDrawers[tabId];
      delete nextDrawerOpen[tabId];
      return {
        mainTabs: nextTabs,
        activeMainTabId: nextActiveId,
        detailDrawersByTab: nextDrawers,
        detailDrawerOpenByTab: nextDrawerOpen,
        detailItemsCache: nextDetailCache,
      };
    });
    get().scheduleSyncCoworkContext();
  },

  setActiveMainTab: (tabId) => {
    const tab = get().mainTabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (tab.type === "catalog") {
      set({ activeMainTabId: tabId, activeRailView: "home" });
    } else if (tab.clusterId) {
      const prevOpened = get().openedClusterIds;
      const nextOpened = prevOpened.includes(tab.clusterId)
        ? prevOpened
        : [...prevOpened, tab.clusterId];
      if (nextOpened !== prevOpened) {
        writeJsonStorage(OPENED_CLUSTERS_KEY, nextOpened);
      }
      set({
        activeMainTabId: tabId,
        activeClusterId: tab.clusterId,
        activeRailView: "cluster",
        openedClusterIds: nextOpened,
      });
    } else {
      set({ activeMainTabId: tabId });
    }
    get().scheduleSyncCoworkContext();
  },

  openCatalogTab: () => {
    set({ activeRailView: "home" });
    return "k8s-catalog";
  },

  openOverviewTab: (clusterId) => {
    const cluster = get().clusters.find((c) => c.id === clusterId);
    const label = cluster?.alias || cluster?.name || clusterId;
    return get().openMainTab({
      type: "overview",
      clusterId,
      title: `${label} · Overview`,
    });
  },

  openResourceTab: (clusterId, gvr, title, crd) =>
    get().openMainTab({
      type: "resources",
      clusterId,
      gvr,
      title,
      crd,
    }),

  acquireWatch: (clusterId, gvr, namespaces) => {
    const subKey = makeWatchSubKey(clusterId, gvr, namespaces);
    const existing = watchRefRegistry.get(subKey);
    if (existing) {
      existing.count += 1;
      return () => {
        const entry = watchRefRegistry.get(subKey);
        if (!entry) return;
        entry.count -= 1;
        if (entry.count <= 0) {
          watchRefRegistry.delete(subKey);
          entry.unsubscribe();
        }
      };
    }

    set((s) => ({
      watchStatusBySubKey: {
        ...s.watchStatusBySubKey,
        [subKey]: {
          ...(s.watchStatusBySubKey[subKey] ?? {}),
          loading: true,
          error: undefined,
        },
      },
    }));

    if (!watchStatusUnsubscribe) {
      watchStatusUnsubscribe = k8sWsClient.subscribeWatchStatus(
        (subKey, status) => {
          set((s) => {
            const prev = s.watchStatusBySubKey[subKey] ?? { loading: false };
            return {
              watchStatusBySubKey: {
                ...s.watchStatusBySubKey,
                [subKey]: {
                  ...prev,
                  ...(status.state === "live"
                    ? { loading: false, error: undefined }
                    : {}),
                  state: status.state,
                  attempt: status.attempt,
                  reason: status.reason,
                  lastEventAt: status.lastEventAt ?? prev.lastEventAt,
                },
              },
            };
          });
        },
      );
    }

    const sub = k8sWsClient.subscribeWatch(
      { clusterId, gvr, namespaces },
      {
        onSnapshot: (items, resourceVersion) => {
          const map: Record<string, K8sCompactItem> = {};
          for (const item of items ?? []) {
            map[item.uid] = item;
          }
          set((s) => ({
            resourcesBySubKey: {
              ...s.resourcesBySubKey,
              [subKey]: map,
            },
            watchStatusBySubKey: {
              ...s.watchStatusBySubKey,
              [subKey]: {
                loading: false,
                error: undefined,
                backpressureCount: 0,
                resourceVersion,
                state: "live",
                attempt: 0,
                lastEventAt: new Date().toISOString(),
              },
            },
          }));
        },
        onDelta: (delta) => {
          const nowIso = new Date().toISOString();
          set((s) => {
            const current = { ...(s.resourcesBySubKey[subKey] ?? {}) };
            for (const uid of delta.deletedUids ?? []) {
              delete current[uid];
            }
            for (const item of delta.added ?? []) {
              current[item.uid] = item;
            }
            for (const item of delta.modified ?? []) {
              current[item.uid] = item;
            }
            const prevStatus = s.watchStatusBySubKey[subKey] ?? {
              loading: false,
            };
            return {
              resourcesBySubKey: {
                ...s.resourcesBySubKey,
                [subKey]: current,
              },
              watchStatusBySubKey: {
                ...s.watchStatusBySubKey,
                [subKey]: {
                  ...prevStatus,
                  state: "live",
                  lastEventAt: nowIso,
                },
              },
            };
          });
        },
        onRelistRequired: () => {
          set((s) => ({
            watchStatusBySubKey: {
              ...s.watchStatusBySubKey,
              [subKey]: {
                ...(s.watchStatusBySubKey[subKey] ?? { loading: true }),
                loading: true,
              },
            },
          }));
        },
        onError: (code, message) => {
          set((s) => ({
            watchStatusBySubKey: {
              ...s.watchStatusBySubKey,
              [subKey]: {
                ...(s.watchStatusBySubKey[subKey] ?? {}),
                loading: false,
                error: `${code}: ${message}`,
              },
            },
          }));
        },
        onBackpressure: (droppedCount) => {
          set((s) => ({
            watchStatusBySubKey: {
              ...s.watchStatusBySubKey,
              [subKey]: {
                ...(s.watchStatusBySubKey[subKey] ?? { loading: false }),
                backpressureCount:
                  (s.watchStatusBySubKey[subKey]?.backpressureCount ?? 0) +
                  droppedCount,
              },
            },
          }));
        },
      },
    );

    watchRefRegistry.set(subKey, {
      count: 1,
      unsubscribe: sub.unsubscribe,
    });

    return () => {
      const entry = watchRefRegistry.get(subKey);
      if (!entry) return;
      entry.count -= 1;
      if (entry.count <= 0) {
        watchRefRegistry.delete(subKey);
        entry.unsubscribe();
      }
    };
  },

  openResourceDetail: async (tabId, ref, opts) => {
    set((s) => {
      const stack = s.detailDrawersByTab[tabId] ?? { items: [], index: -1 };
      const current = stack.items[stack.index];
      const isSame =
        current &&
        current.clusterId === ref.clusterId &&
        current.gvr === ref.gvr &&
        current.name === ref.name &&
        current.namespace === ref.namespace;

      const nextStack: K8sDetailHistoryStack = isSame
        ? stack
        : {
            items: [...stack.items.slice(0, stack.index + 1), ref].slice(-30),
            index: Math.min(stack.index + 1, 29),
          };

      const nextRecents = [
        ref,
        ...s.recentResources.filter(
          (r) =>
            !(
              r.clusterId === ref.clusterId &&
              r.gvr === ref.gvr &&
              r.name === ref.name &&
              (r.namespace ?? "") === (ref.namespace ?? "")
            ),
        ),
      ].slice(0, 10);
      writeJsonStorage(RECENT_RESOURCES_KEY, nextRecents);

      return {
        detailDrawersByTab: {
          ...s.detailDrawersByTab,
          [tabId]: nextStack,
        },
        detailDrawerOpenByTab: {
          ...s.detailDrawerOpenByTab,
          [tabId]: true,
        },
        recentResources: nextRecents,
      };
    });

    get().scheduleSyncCoworkContext();
    await get().refreshResourceDetail(ref, opts);
  },

  closeResourceDetail: (tabId) => {
    set((s) => {
      const stack = s.detailDrawersByTab[tabId];
      const nextDetailCache = { ...s.detailItemsCache };
      if (stack) {
        for (const itemRef of stack.items) {
          if (isSecretRef(itemRef)) {
            delete nextDetailCache[makeDetailCacheKey(itemRef)];
          }
        }
      }
      return {
        detailDrawerOpenByTab: {
          ...s.detailDrawerOpenByTab,
          [tabId]: false,
        },
        detailItemsCache: nextDetailCache,
      };
    });
    get().scheduleSyncCoworkContext();
  },

  navigateDetailBack: (tabId) => {
    const stack = get().detailDrawersByTab[tabId];
    if (!stack || stack.index <= 0) return;
    const nextIndex = stack.index - 1;
    const nextRef = stack.items[nextIndex];
    set((s) => ({
      detailDrawersByTab: {
        ...s.detailDrawersByTab,
        [tabId]: { ...stack, index: nextIndex },
      },
    }));
    if (nextRef) {
      void get().refreshResourceDetail(nextRef);
      get().scheduleSyncCoworkContext();
    }
  },

  navigateDetailForward: (tabId) => {
    const stack = get().detailDrawersByTab[tabId];
    if (!stack || stack.index >= stack.items.length - 1) return;
    const nextIndex = stack.index + 1;
    const nextRef = stack.items[nextIndex];
    set((s) => ({
      detailDrawersByTab: {
        ...s.detailDrawersByTab,
        [tabId]: { ...stack, index: nextIndex },
      },
    }));
    if (nextRef) {
      void get().refreshResourceDetail(nextRef);
      get().scheduleSyncCoworkContext();
    }
  },

  refreshResourceDetail: async (ref, opts) => {
    const api = getNavisApi();
    if (!api.k8s?.getResource) return null;
    try {
      const item = await api.k8s.getResource({
        clusterId: ref.clusterId,
        gvr: ref.gvr,
        name: ref.name,
        namespace: ref.namespace,
        revealSecrets: opts?.revealSecrets ?? false,
      });
      if (item) {
        const cacheKey = makeDetailCacheKey(ref);
        set((s) => ({
          detailItemsCache: {
            ...s.detailItemsCache,
            [cacheKey]: item,
          },
        }));
      }
      return item;
    } catch {
      return null;
    }
  },

  revealSecretDetail: async (tabId) => {
    const stack = get().detailDrawersByTab[tabId];
    const activeRef =
      stack && stack.index >= 0 ? stack.items[stack.index] : undefined;
    if (!activeRef) return null;
    return await get().refreshResourceDetail(activeRef, {
      revealSecrets: true,
    });
  },

  redactSecretDetail: async (tabId) => {
    const stack = get().detailDrawersByTab[tabId];
    const activeRef =
      stack && stack.index >= 0 ? stack.items[stack.index] : undefined;
    if (!activeRef || !isSecretRef(activeRef)) return;
    const cacheKey = makeDetailCacheKey(activeRef);
    const prevItem = get().detailItemsCache[cacheKey];
    set((s) => {
      if (!(cacheKey in s.detailItemsCache)) return s;
      const nextCache = { ...s.detailItemsCache };
      delete nextCache[cacheKey];
      return { detailItemsCache: nextCache };
    });
    const refreshed = await get().refreshResourceDetail(activeRef, {
      revealSecrets: false,
    });
    if (!refreshed && prevItem && get().detailDrawerOpenByTab[tabId]) {
      const redacted = redactSecretItemInPlace(prevItem);
      set((s) => ({
        detailItemsCache: {
          ...s.detailItemsCache,
          [cacheKey]: redacted,
        },
      }));
    }
  },

  openDockTab: (tab) => {
    const existing = get().dockTabs.find(
      (t) =>
        t.type === tab.type &&
        t.clusterId === tab.clusterId &&
        t.namespace === tab.namespace &&
        t.pod === tab.pod &&
        t.nodeName === tab.nodeName &&
        t.gvr === tab.gvr &&
        t.resourceName === tab.resourceName &&
        t.helmReleaseName === tab.helmReleaseName,
    );
    if (existing) {
      if (existing.detached) {
        const mainTab = get().mainTabs.find((m) => m.dockTabId === existing.id);
        if (mainTab) {
          set({ activeMainTabId: mainTab.id });
        }
      } else {
        set({ activeDockTabId: existing.id, dockCollapsed: false });
      }
      return existing.id;
    }

    const id =
      tab.id ??
      `dock-${tab.type}-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 6)}`;
    const nextTab: K8sDockTab = { ...tab, id, detached: false };
    set((s) => ({
      dockTabs: [...s.dockTabs, nextTab],
      activeDockTabId: id,
      dockCollapsed: false,
    }));
    return id;
  },

  closeDockTab: (dockTabId) => {
    set((s) => {
      const idx = s.dockTabs.findIndex((t) => t.id === dockTabId);
      const nextDockTabs = s.dockTabs.filter((t) => t.id !== dockTabId);
      const nextDetached = s.detachedDockTabIds.filter((id) => id !== dockTabId);
      const nextMainTabs = s.mainTabs.filter((m) => m.dockTabId !== dockTabId);

      let nextActiveDockId = s.activeDockTabId;
      if (s.activeDockTabId === dockTabId) {
        const attached = nextDockTabs.filter((t) => !t.detached);
        const fallback = attached[Math.min(idx, attached.length - 1)] ?? null;
        nextActiveDockId = fallback?.id ?? null;
      }

      let nextActiveMainId = s.activeMainTabId;
      if (
        nextActiveMainId &&
        !nextMainTabs.some((m) => m.id === nextActiveMainId)
      ) {
        nextActiveMainId = nextMainTabs[0]?.id ?? null;
      }

      return {
        dockTabs: nextDockTabs,
        detachedDockTabIds: nextDetached,
        activeDockTabId: nextActiveDockId,
        dockCollapsed:
          nextDockTabs.filter((t) => !t.detached).length === 0
            ? true
            : s.dockCollapsed,
        mainTabs: nextMainTabs,
        activeMainTabId: nextActiveMainId,
      };
    });
  },

  setActiveDockTab: (dockTabId) => {
    set({ activeDockTabId: dockTabId, dockCollapsed: false });
  },

  setDockTabDirty: (tabId, dirty) => {
    set((s) => ({
      dockTabs: s.dockTabs.map((t) =>
        t.id === tabId ? { ...t, dirty } : t,
      ),
    }));
  },

  setDockCollapsed: (collapsed) => set({ dockCollapsed: collapsed }),

  toggleDockCollapsed: () =>
    set((s) => ({ dockCollapsed: !s.dockCollapsed })),

  setDockHeight: (height) => {
    if (height < 80) {
      set({ dockCollapsed: true });
      return;
    }
    const clamped = Math.min(720, Math.max(140, Math.round(height)));
    writeJsonStorage(DOCK_HEIGHT_KEY, clamped);
    set({ dockHeight: clamped, dockCollapsed: false });
  },

  detachDockTabToMain: (dockTabId) => {
    const dockTab = get().dockTabs.find((t) => t.id === dockTabId);
    if (!dockTab) return;

    set((s) => {
      const nextDockTabs = s.dockTabs.map((t) =>
        t.id === dockTabId ? { ...t, detached: true } : t,
      );
      const remainingAttached = nextDockTabs.filter((t) => !t.detached);
      const nextActiveDock =
        s.activeDockTabId === dockTabId
          ? (remainingAttached[0]?.id ?? null)
          : s.activeDockTabId;
      return {
        dockTabs: nextDockTabs,
        activeDockTabId: nextActiveDock,
        detachedDockTabIds: s.detachedDockTabIds.includes(dockTabId)
          ? s.detachedDockTabIds
          : [...s.detachedDockTabIds, dockTabId],
      };
    });

    get().openMainTab({
      id: `main-dock-${dockTabId}`,
      type: "dock-tab",
      clusterId: dockTab.clusterId,
      title: dockTab.title,
      dockTabId,
    });
  },

  reattachDockTabToBottom: (dockTabId) => {
    set((s) => {
      const nextMainTabs = s.mainTabs.filter((m) => m.dockTabId !== dockTabId);
      const closedActive =
        s.activeMainTabId &&
        !nextMainTabs.some((m) => m.id === s.activeMainTabId);
      return {
        dockTabs: s.dockTabs.map((t) =>
          t.id === dockTabId ? { ...t, detached: false } : t,
        ),
        detachedDockTabIds: s.detachedDockTabIds.filter(
          (id) => id !== dockTabId,
        ),
        activeDockTabId: dockTabId,
        dockCollapsed: false,
        mainTabs: nextMainTabs,
        activeMainTabId: closedActive
          ? (nextMainTabs[0]?.id ?? null)
          : s.activeMainTabId,
      };
    });
  },

  refreshPortForwards: async (clusterId) => {
    const api = getNavisApi();
    if (!api.k8s?.listPortForwards) return;
    try {
      const list = await api.k8s.listPortForwards(
        clusterId ? { clusterId } : undefined,
      );
      set({ portForwards: list });
    } catch {
      // ignore
    }
  },

  startPortForward: async (req) => {
    const api = getNavisApi();
    const meta = formatResourceMeta(
      get().clusters,
      req.clusterId,
      req.namespace,
      req.targetName,
    );
    const toastId = `navis:k8s:pf:${req.clusterId}:${req.namespace ?? "_"}:${req.targetName}:${req.remotePort}`;
    if (!api.k8s?.startPortForward) {
      navisToast.error("端口转发启动失败", {
        id: toastId,
        description: `端口转发通道尚未就绪 · ${meta}`,
      });
      return null;
    }
    try {
      return await navisToast.runAsync(
        toastId,
        "正在建立端口转发…",
        async () => {
          const pf = await api.k8s.startPortForward(req);
          set((s) => ({
            portForwards: [
              pf,
              ...s.portForwards.filter((item) => item.id !== pf.id),
            ],
          }));
          return pf;
        },
        {
          onSuccess: (pf) => ({
            title: "端口转发已启动",
            opts: {
              description: `${pf.localHost}:${pf.localPort} → ${pf.remotePort} · ${meta}`,
              duration: 4500,
              action: {
                label: "复制地址",
                onClick: () => {
                  const addr = `${pf.localHost}:${pf.localPort}`;
                  void navigator.clipboard?.writeText(addr);
                  navisToast.micro("已复制端口转发地址", {
                    id: "navis:clipboard:copy",
                    description: addr,
                  });
                },
              },
            },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            let action: NavisToastAction | undefined;
            if (parsed.actionHint === "retry") {
              action = {
                label: "重试",
                onClick: () => void get().startPortForward(req),
              };
            } else if (parsed.actionHint === "diagnose") {
              action = {
                label: "AI 诊断",
                onClick: () =>
                  void get().sendToCoworkDiagnosis({
                    clusterId: req.clusterId,
                    clusterName: formatClusterLabel(
                      get().clusters,
                      req.clusterId,
                    ),
                    gvr:
                      req.targetType === "service"
                        ? "v1/services"
                        : "v1/pods",
                    kind: req.targetType === "service" ? "Service" : "Pod",
                    name: req.targetName,
                    namespace: req.namespace,
                    warningSummary: parsed.message,
                    triggerSource: "mutation_error",
                    failedOperation: {
                      action: "port_forward_start",
                      errorCode: parsed.code,
                      errorMessage: parsed.rawMessage || parsed.message,
                    },
                  }),
              };
            }
            return {
              title: parsed.title,
              opts: {
                description: `${parsed.message} · ${meta}`,
                action,
              },
            };
          },
        },
      );
    } catch {
      return null;
    }
  },

  stopPortForward: async (forwardId) => {
    const api = getNavisApi();
    const targetPf = get().portForwards.find((pf) => pf.id === forwardId);
    const meta = targetPf
      ? formatResourceMeta(
          get().clusters,
          targetPf.clusterId,
          targetPf.namespace,
          targetPf.targetName,
        )
      : undefined;
    const toastId = `navis:k8s:pf:stop:${forwardId}`;
    if (!api.k8s?.stopPortForward) {
      const msg = "端口转发通道尚未就绪";
      navisToast.error("停止端口转发失败", {
        id: toastId,
        description: meta ? `${msg} · ${meta}` : msg,
      });
      return { ok: false, message: msg };
    }
    try {
      await api.k8s.stopPortForward({ forwardId });
      set((s) => ({
        portForwards: s.portForwards.filter((pf) => pf.id !== forwardId),
      }));
      navisToast.info("已停止端口转发", {
        id: toastId,
        description: targetPf
          ? `${targetPf.localHost}:${targetPf.localPort} → ${targetPf.remotePort}`
          : meta,
      });
      return { ok: true };
    } catch (err) {
      const parsed = parseK8sError(err);
      navisToast.error(parsed.title, {
        id: toastId,
        description: meta ? `${parsed.message} · ${meta}` : parsed.message,
      });
      return { ok: false, message: parsed.message, parsedError: parsed };
    }
  },

  executeResourceAction: async (req, opts) => {
    const api = getNavisApi();
    const silent = opts?.silentToast === true;
    const actionLabel = ACTION_LABELS[req.action] ?? req.action;
    const meta = formatResourceMeta(
      get().clusters,
      req.clusterId,
      req.namespace,
      req.name,
    );
    const kindLabel = opts?.kind || req.gvr.split("/").pop() || "Resource";
    const entityKey =
      opts?.uid ?? `${req.gvr}:${req.namespace ?? "_"}:${req.name}`;
    const toastId =
      req.action === "delete"
        ? `navis:k8s:delete:${req.clusterId}:${entityKey}`
        : `navis:k8s:op:${req.clusterId}:${entityKey}`;

    if (!api.k8s?.executeAction) {
      const msg = "K8s 操作通道尚未就绪";
      if (!silent) {
        navisToast.error(`${actionLabel}失败`, {
          id: toastId,
          description: `${msg} · ${meta}`,
        });
      }
      return { ok: false, message: msg };
    }

    const buildToastActions = (
      parsed: ParsedK8sError,
    ): { action: NavisToastAction; cancel?: NavisToastAction } => {
      const diagnoseAction: NavisToastAction = {
        label: "AI 诊断",
        onClick: () =>
          void get().sendToCoworkDiagnosis({
            clusterId: req.clusterId,
            clusterName: formatClusterLabel(get().clusters, req.clusterId),
            gvr: req.gvr,
            kind: kindLabel,
            name: req.name,
            namespace: req.namespace,
            warningSummary: parsed.message,
            triggerSource: "mutation_error",
            failedOperation: {
              action: req.action,
              errorCode: parsed.code,
              errorMessage: parsed.message,
            },
          }),
      };
      let secondaryAction: NavisToastAction | undefined;
      if (parsed.actionHint === "retry") {
        secondaryAction = {
          label: "重试",
          onClick: () => void get().executeResourceAction(req, opts),
        };
      } else if (parsed.actionHint === "reconnect") {
        secondaryAction = {
          label: "重连集群",
          onClick: () => void get().connectCluster(req.clusterId),
        };
      }
      return { action: diagnoseAction, cancel: secondaryAction };
    };

    const runAction = async (): Promise<K8sActionResult> => {
      const res = await api.k8s.executeAction(req);
      if (res.ok) {
        if (
          req.action === "restart" ||
          req.action === "scale" ||
          req.action === "cordon" ||
          req.action === "uncordon" ||
          req.action === "cronjob_suspend" ||
          req.action === "cronjob_resume" ||
          req.action === "rollout_pause" ||
          req.action === "rollout_resume" ||
          req.action === "rollout_undo"
        ) {
          get().markResourceMutated(
            opts?.uid,
            makeResourceMutationKey(
              req.clusterId,
              req.gvr,
              req.namespace,
              req.name,
            ),
          );
        }
        return res;
      }
      throw { __k8sActionFailedResult: res };
    };

    if (silent) {
      try {
        return await runAction();
      } catch (err) {
        if (
          typeof err === "object" &&
          err !== null &&
          "__k8sActionFailedResult" in err
        ) {
          const failedRes = (err as { __k8sActionFailedResult: K8sActionResult })
            .__k8sActionFailedResult;
          const parsed = parseK8sError(
            failedRes.message || `${actionLabel}失败`,
          );
          return {
            ...failedRes,
            message: failedRes.message || parsed.message,
            parsedError: parsed,
          };
        }
        const parsed = parseK8sError(err);
        return { ok: false, message: parsed.message, parsedError: parsed };
      }
    }

    try {
      const res = await navisToast.runAsync(
        toastId,
        `正在${actionLabel} ${req.name}…`,
        runAction,
        {
          onSuccess: (okRes) => {
            const hasWarnings =
              Array.isArray(okRes.warnings) && okRes.warnings.length > 0;
            if (hasWarnings) {
              return {
                title: `${actionLabel}已完成（含提示）`,
                opts: {
                  description: okRes.warnings!.join("\n"),
                  duration: 6000,
                },
              };
            }
            return {
              title: `${actionLabel}成功`,
              opts: {
                description:
                  okRes.message || `${req.name} 已完成${actionLabel}`,
                duration: req.action === "delete" ? 4000 : 3500,
              },
            };
          },
          onError: (err) => {
            if (
              typeof err === "object" &&
              err !== null &&
              "__k8sActionFailedResult" in err
            ) {
              const failedRes = (
                err as { __k8sActionFailedResult: K8sActionResult }
              ).__k8sActionFailedResult;
              const parsed = parseK8sError(
                failedRes.message || `${actionLabel}失败`,
              );
              const { action, cancel } = buildToastActions(parsed);
              return {
                title: parsed.title,
                opts: {
                  description: failedRes.message || parsed.message,
                  action,
                  cancel,
                },
              };
            }
            const parsed = parseK8sError(err);
            const { action, cancel } = buildToastActions(parsed);
            return {
              title: parsed.title,
              opts: {
                description: parsed.message,
                action,
                cancel,
              },
            };
          },
        },
      );
      return res;
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "__k8sActionFailedResult" in err
      ) {
        const failedRes = (err as { __k8sActionFailedResult: K8sActionResult })
          .__k8sActionFailedResult;
        const parsed = parseK8sError(
          failedRes.message || `${actionLabel}失败`,
        );
        return {
          ...failedRes,
          message: failedRes.message || parsed.message,
          parsedError: parsed,
        };
      }
      const parsed = parseK8sError(err);
      return { ok: false, message: parsed.message, parsedError: parsed };
    }
  },

  scheduleSyncCoworkContext: () => {
    if (coworkSyncTimer !== null) {
      clearTimeout(coworkSyncTimer);
    }
    coworkSyncTimer = setTimeout(() => {
      coworkSyncTimer = null;
      void get().syncCoworkContextNow();
    }, 300);
  },

  syncCoworkContextNow: async () => {
    const api = getNavisApi();
    if (!api.k8s?.syncCoworkContext) return;
    const state = get();
    const clusterId = state.activeClusterId ?? undefined;
    const cluster = clusterId
      ? state.clusters.find((c) => c.id === clusterId)
      : undefined;
    const activeNamespaces = clusterId
      ? (state.selectedNamespacesByCluster[clusterId] ?? [])
      : [];

    let selectedResource:
      | {
          kind: string;
          apiVersion?: string;
          gvr?: string;
          name: string;
          namespace?: string;
          status?: string;
        }
      | undefined;

    if (
      state.activeMainTabId &&
      state.detailDrawerOpenByTab[state.activeMainTabId]
    ) {
      const stack = state.detailDrawersByTab[state.activeMainTabId];
      const ref = stack && stack.index >= 0 ? stack.items[stack.index] : null;
      if (ref) {
        const cached = state.detailItemsCache[makeDetailCacheKey(ref)];
        selectedResource = {
          kind: cached?.kind ?? ref.kind ?? ref.gvr.split("/").pop() ?? "Resource",
          apiVersion: cached?.apiVersion,
          gvr: ref.gvr,
          name: ref.name,
          namespace: ref.namespace,
          status: cached?.status,
        };
      }
    }

    const sessionId = useAppStore.getState().activeSessionId ?? undefined;
    try {
      await api.k8s.syncCoworkContext({
        clusterId,
        clusterName: cluster?.alias || cluster?.name,
        activeNamespaces,
        selectedResource,
        sessionId,
      });
    } catch {
      // non-fatal background sync
    }
  },

  sendToCoworkDiagnosis: async (req) => {
    const api = getNavisApi();
    const meta = formatResourceMeta(
      get().clusters,
      req.clusterId,
      req.namespace,
      req.name,
    );
    const toastId = `navis:k8s:diagnose:${req.clusterId}:${req.namespace ?? "_"}:${req.name}`;
    if (!api.k8s?.sendToCoworkDiagnosis) {
      const msg = "K8s 诊断通道不可用";
      navisToast.error("发起诊断失败", {
        id: toastId,
        description: `${msg} · ${meta}`,
      });
      return { ok: false, sessionId: "", error: msg };
    }
    navisToast.loading("正在发送至 Cowork AI 诊断…", {
      id: toastId,
      description: meta,
    });
    const appStore = useAppStore.getState();
    const mode = req.mode ?? "new_session";
    const resolvedSessionId =
      mode === "current_session"
        ? (req.sessionId ?? appStore.activeSessionId ?? undefined)
        : undefined;
    try {
      const result = await api.k8s.sendToCoworkDiagnosis({
        ...req,
        mode,
        sessionId: resolvedSessionId,
      });
      if (result.ok && result.sessionId) {
        const returnRef: K8sReturnResourceRef = {
          clusterId: req.clusterId,
          clusterName:
            req.clusterName ?? formatClusterLabel(get().clusters, req.clusterId),
          gvr: req.gvr || inferReturnGvr(req.kind),
          name: req.name,
          namespace: req.namespace,
          kind: req.kind,
        };
        set((s) => {
          const updated = capReturnRefsMap({
            ...s.k8sReturnRefBySessionId,
            [result.sessionId]: returnRef,
          });
          writeJsonStorage(RETURN_REFS_KEY, updated);
          return { k8sReturnRefBySessionId: updated };
        });

        appStore.setActiveView("cowork");
        await appStore.selectSession(result.sessionId);
        navisToast.success("已发送至 Cowork AI 诊断", {
          id: toastId,
          description: `${req.kind}/${req.name}`,
        });
        return result;
      }
      const parsed = parseK8sError(result.error || "发起诊断失败");
      navisToast.error("发起诊断失败", {
        id: toastId,
        description: result.error || parsed.message,
      });
      return { ...result, parsedError: parsed };
    } catch (err) {
      const parsed = parseK8sError(err);
      navisToast.error(parsed.title, {
        id: toastId,
        description: parsed.message,
      });
      return {
        ok: false,
        sessionId: "",
        error: parsed.message,
        parsedError: parsed,
      };
    }
  },

  applyClusterStateEvent: (event) => {
    switch (event.type) {
      case "cluster.status": {
        set((s) => ({
          clusters: s.clusters.some((c) => c.id === event.cluster.id)
            ? s.clusters.map((c) =>
                c.id === event.cluster.id ? event.cluster : c,
              )
            : [...s.clusters, event.cluster],
        }));
        if (event.cluster.status === "access_granted") {
          if (!get().capabilitiesByCluster[event.cluster.id]) {
            void get().fetchCapabilities(event.cluster.id);
          }
          if (!get().namespacesByCluster[event.cluster.id]) {
            void get().fetchNamespaces(event.cluster.id);
          }
        }
        break;
      }
      case "clusters.reloaded": {
        const validIds = new Set(event.clusters.map((c) => c.id));
        const prevOpened = get().openedClusterIds;
        const nextOpened = prevOpened.filter((id) => validIds.has(id));
        if (nextOpened.length !== prevOpened.length) {
          writeJsonStorage(OPENED_CLUSTERS_KEY, nextOpened);
        }
        const prevActive = get().activeClusterId;
        const activeStillValid = prevActive ? validIds.has(prevActive) : false;
        const nextActive = activeStillValid
          ? prevActive
          : (nextOpened[0] ?? null);
        set({
          clusters: event.clusters,
          openedClusterIds: nextOpened,
          activeClusterId: nextActive,
          ...(nextOpened.length === 0 && !activeStillValid
            ? { activeRailView: "home" as const }
            : {}),
        });
        break;
      }
      case "sources.updated": {
        set({ kubeconfigSources: event.sources });
        break;
      }
      case "portforward.updated": {
        set({ portForwards: event.portForwards });
        break;
      }
    }
  },
}));

export function getDetailCacheKey(ref: K8sResourceRef): string {
  return makeDetailCacheKey(ref);
}

import type {
  K8sActionRequest,
  K8sActionResult,
  K8sAddHelmRepoRequest,
  K8sAddKubeconfigSourceRequest,
  K8sApplyYamlRequest,
  K8sApplyYamlResult,
  K8sAuditEntry,
  K8sCapabilities,
  K8sCapabilitiesRequest,
  K8sClusterOverview,
  K8sClusterPrefsUpdate,
  K8sClusterStateEvent,
  K8sClusterSummary,
  K8sCompactItem,
  K8sGetResourceRequest,
  K8sHelmChart,
  K8sHelmDiffResult,
  K8sHelmInstallRequest,
  K8sHelmRelease,
  K8sHelmReleaseDetail,
  K8sHelmReleaseRefRequest,
  K8sHelmRepo,
  K8sHelmRevisionDetail,
  K8sHelmRevisionDetailRequest,
  K8sHelmRollbackRequest,
  K8sHelmUpgradeRequest,
  K8sImportKubeconfigYamlRequest,
  K8sImportKubeconfigYamlResult,
  K8sIssueStreamLeaseRequest,
  K8sKubeconfigSource,
  K8sListAuditLogsRequest,
  K8sListHelmChartsRequest,
  K8sListHelmReleasesRequest,
  K8sListPortForwardsRequest,
  K8sListResourcesRequest,
  K8sMetricsQuery,
  K8sMetricsQueryResult,
  K8sMetricsSnapshotRequest,
  K8sMetricsSnapshotResult,
  K8sPodLogsRequest,
  K8sPodLogsResponse,
  K8sPortForward,
  K8sRemoveHelmRepoRequest,
  K8sRolloutHistoryRequest,
  K8sRolloutHistoryResponse,
  K8sRolloutRevision,
  K8sSsaDiffRequest,
  K8sSsaDiffResult,
  K8sStartPortForwardRequest,
  K8sStreamLease,
  K8sUpdateHelmReposResult,
  K8sWsLogEntry,
} from "@navis/ipc-contract";

export interface K8sDaemonTransport {
  isConnected(): boolean;
  requestJson<T = unknown>(
    method: string,
    endpoint: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<T>;
}

/**
 * Normalizes `k8s.cluster.state` WebSocket payloads (including `kubeconfig_sync`
 * added/updated/deleted delta events) into discriminated `K8sClusterStateEvent` objects.
 */
export function normalizeK8sClusterStateEvent(
  rawPayload: unknown,
  fallbackTimestamp: string,
): K8sClusterStateEvent | null {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }
  const p = rawPayload as Record<string, unknown>;
  const ts =
    typeof p.timestamp === "string" && p.timestamp
      ? p.timestamp
      : fallbackTimestamp;

  if (p.type === "cluster.status" && p.cluster && typeof p.cluster === "object") {
    return {
      type: "cluster.status",
      cluster: p.cluster as K8sClusterSummary,
      timestamp: ts,
    };
  }
  if (p.type === "sources.updated" && Array.isArray(p.sources)) {
    return {
      type: "sources.updated",
      sources: p.sources as K8sKubeconfigSource[],
      timestamp: ts,
    };
  }
  if (
    p.type === "clusters.reloaded" ||
    p.reason === "kubeconfig_sync" ||
    Array.isArray(p.clusters) ||
    (typeof p.reason === "string" &&
      (Array.isArray(p.added) ||
        Array.isArray(p.updated) ||
        Array.isArray(p.deleted)))
  ) {
    return {
      type: "clusters.reloaded",
      clusters: Array.isArray(p.clusters)
        ? (p.clusters as K8sClusterSummary[])
        : [],
      timestamp: ts,
    };
  }
  if (Array.isArray(p.sources)) {
    return {
      type: "sources.updated",
      sources: p.sources as K8sKubeconfigSource[],
      timestamp: ts,
    };
  }
  if (p.cluster && typeof p.cluster === "object") {
    return {
      type: "cluster.status",
      cluster: p.cluster as K8sClusterSummary,
      timestamp: ts,
    };
  }
  if (typeof p.id === "string" && typeof p.contextName === "string") {
    return {
      type: "cluster.status",
      cluster: rawPayload as K8sClusterSummary,
      timestamp: ts,
    };
  }
  return null;
}

/**
 * Normalizes `k8s.portforward.state` WebSocket payloads into `portforward.updated` events.
 */
export function normalizeK8sPortForwardStateEvent(
  rawPayload: unknown,
  fallbackTimestamp: string,
): K8sClusterStateEvent | null {
  if (Array.isArray(rawPayload)) {
    return {
      type: "portforward.updated",
      portForwards: rawPayload as K8sPortForward[],
      timestamp: fallbackTimestamp,
    };
  }
  if (!rawPayload || typeof rawPayload !== "object") {
    return null;
  }
  const p = rawPayload as Record<string, unknown>;
  const ts =
    typeof p.timestamp === "string" && p.timestamp
      ? p.timestamp
      : fallbackTimestamp;
  if (Array.isArray(p.portForwards)) {
    return {
      type: "portforward.updated",
      portForwards: p.portForwards as K8sPortForward[],
      timestamp: ts,
    };
  }
  if (typeof p.id === "string" && typeof p.localPort === "number") {
    return {
      type: "portforward.updated",
      portForwards: [rawPayload as K8sPortForward],
      timestamp: ts,
    };
  }
  return null;
}

/**
 * Kubernetes Multi-Cluster Control & Metadata REST client backed by `navis-ops-daemon`.
 */
export class K8sDaemonClient {
  private readonly transport: K8sDaemonTransport;

  constructor(transport: K8sDaemonTransport) {
    this.transport = transport;
  }

  async listClusters(): Promise<K8sClusterSummary[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      K8sClusterSummary[] | { clusters?: K8sClusterSummary[] }
    >("GET", "/api/k8s/clusters");
    return Array.isArray(res) ? res : (res?.clusters ?? []);
  }

  async connectCluster(clusterId: string): Promise<K8sClusterSummary> {
    return await this.transport.requestJson<K8sClusterSummary>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(clusterId)}/connect`,
      undefined,
      30_000,
    );
  }

  async disconnectCluster(clusterId: string): Promise<K8sClusterSummary> {
    return await this.transport.requestJson<K8sClusterSummary>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(clusterId)}/disconnect`,
    );
  }

  async updateClusterPrefs(
    req: K8sClusterPrefsUpdate,
  ): Promise<K8sClusterSummary> {
    const { clusterId, ...prefs } = req;
    return await this.transport.requestJson<K8sClusterSummary>(
      "PUT",
      `/api/k8s/clusters/${encodeURIComponent(clusterId)}/prefs`,
      prefs,
    );
  }

  async listSources(): Promise<K8sKubeconfigSource[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      K8sKubeconfigSource[] | { sources?: K8sKubeconfigSource[] }
    >("GET", "/api/k8s/sources");
    return Array.isArray(res) ? res : (res?.sources ?? []);
  }

  async addSource(
    req: K8sAddKubeconfigSourceRequest,
  ): Promise<K8sKubeconfigSource> {
    return await this.transport.requestJson<K8sKubeconfigSource>(
      "POST",
      "/api/k8s/sources",
      req,
    );
  }

  async importKubeconfigYaml(
    req: K8sImportKubeconfigYamlRequest,
  ): Promise<K8sImportKubeconfigYamlResult> {
    return await this.transport.requestJson<K8sImportKubeconfigYamlResult>(
      "POST",
      "/api/k8s/sources/import",
      req,
      15_000,
    );
  }

  async removeSource(sourceId: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{ ok?: boolean; deleted?: boolean }>(
      "DELETE",
      `/api/k8s/sources/${encodeURIComponent(sourceId)}`,
    );
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  async rescanSources(): Promise<K8sClusterSummary[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      K8sClusterSummary[] | { clusters?: K8sClusterSummary[] }
    >("POST", "/api/k8s/sources/rescan", undefined, 15_000);
    return Array.isArray(res) ? res : (res?.clusters ?? []);
  }

  async issueStreamLease(
    req?: K8sIssueStreamLeaseRequest,
  ): Promise<K8sStreamLease> {
    return await this.transport.requestJson<K8sStreamLease>(
      "POST",
      "/api/k8s/stream-leases",
      req ?? {},
    );
  }

  async reestablish(): Promise<{ ok: boolean }> {
    if (!this.transport.isConnected()) return { ok: false };
    try {
      const res = await this.transport.requestJson<{ ok?: boolean }>(
        "POST",
        "/api/k8s/reestablish",
        {},
        15_000,
      );
      return { ok: Boolean(res?.ok ?? true) };
    } catch {
      return { ok: false };
    }
  }

  async getClusterOverview(clusterId: string): Promise<K8sClusterOverview> {
    return await this.transport.requestJson<K8sClusterOverview>(
      "GET",
      `/api/k8s/clusters/${encodeURIComponent(clusterId)}/overview`,
      undefined,
      15_000,
    );
  }

  async getCapabilities(req: K8sCapabilitiesRequest): Promise<K8sCapabilities> {
    const qs = req.forceRefresh ? "?forceRefresh=true" : "";
    return await this.transport.requestJson<K8sCapabilities>(
      "GET",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/capabilities${qs}`,
      undefined,
      20_000,
    );
  }

  async listNamespaces(clusterId: string): Promise<string[]> {
    const res = await this.transport.requestJson<
      string[] | { namespaces?: string[] }
    >("GET", `/api/k8s/clusters/${encodeURIComponent(clusterId)}/namespaces`);
    return Array.isArray(res) ? res : (res?.namespaces ?? []);
  }

  async listResources(req: K8sListResourcesRequest): Promise<K8sCompactItem[]> {
    const res = await this.transport.requestJson<
      K8sCompactItem[] | { items?: K8sCompactItem[] }
    >(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/resources/list`,
      {
        gvr: req.gvr,
        namespaces: req.namespaces,
        ...(req.fieldSelector !== undefined
          ? { fieldSelector: req.fieldSelector }
          : {}),
        ...(req.labelSelector !== undefined
          ? { labelSelector: req.labelSelector }
          : {}),
      },
      20_000,
    );
    return Array.isArray(res) ? res : (res?.items ?? []);
  }

  async getResource(
    req: K8sGetResourceRequest,
  ): Promise<K8sCompactItem | null> {
    const res = await this.transport.requestJson<
      K8sCompactItem | { item?: K8sCompactItem | null } | null
    >(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/resources/get`,
      {
        gvr: req.gvr,
        name: req.name,
        namespace: req.namespace,
        ...(req.revealSecrets !== undefined
          ? { revealSecrets: req.revealSecrets }
          : {}),
      },
      15_000,
    );
    if (!res) return null;
    if (typeof res === "object" && "item" in res) {
      return res.item ?? null;
    }
    return res as K8sCompactItem;
  }

  async getPodLogs(
    clusterId: string,
    namespace: string,
    pod: string,
    opts?: K8sPodLogsRequest,
  ): Promise<K8sPodLogsResponse> {
    if (!this.transport.isConnected()) {
      return { entries: [] };
    }
    const res = await this.transport.requestJson<{
      entries?: K8sWsLogEntry[] | null;
    }>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(clusterId)}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(pod)}/logs`,
      {
        ...(opts?.container !== undefined ? { container: opts.container } : {}),
        ...(opts?.tailLines !== undefined ? { tailLines: opts.tailLines } : {}),
        ...(opts?.previous !== undefined ? { previous: opts.previous } : {}),
      },
      15_000,
    );
    return {
      entries: Array.isArray(res?.entries) ? res.entries : [],
    };
  }

  async previewApplyDiff(req: K8sSsaDiffRequest): Promise<K8sSsaDiffResult> {
    return await this.transport.requestJson<K8sSsaDiffResult>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/ssa-diff`,
      req,
      20_000,
    );
  }

  async applyYaml(req: K8sApplyYamlRequest): Promise<K8sApplyYamlResult> {
    return await this.transport.requestJson<K8sApplyYamlResult>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/apply`,
      req,
      30_000,
    );
  }

  async executeAction(req: K8sActionRequest): Promise<K8sActionResult> {
    return await this.transport.requestJson<K8sActionResult>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/actions`,
      req,
      req.action === "drain" ? 310_000 : 30_000,
    );
  }

  async getRolloutHistory(
    req: K8sRolloutHistoryRequest,
  ): Promise<K8sRolloutHistoryResponse> {
    const res = await this.transport.requestJson<{
      revisions?: K8sRolloutRevision[] | null;
    }>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/rollout-history`,
      {
        gvr: req.gvr,
        namespace: req.namespace,
        name: req.name,
      },
      15_000,
    );
    return {
      revisions: Array.isArray(res?.revisions) ? res.revisions : [],
    };
  }

  async listPortForwards(
    req?: K8sListPortForwardsRequest,
  ): Promise<K8sPortForward[]> {
    if (!this.transport.isConnected()) return [];
    const qs = req?.clusterId
      ? `?clusterId=${encodeURIComponent(req.clusterId)}`
      : "";
    const res = await this.transport.requestJson<
      | K8sPortForward[]
      | { portForwards?: K8sPortForward[]; items?: K8sPortForward[] }
    >("GET", `/api/k8s/port-forwards${qs}`);
    if (Array.isArray(res)) return res;
    return res?.portForwards ?? res?.items ?? [];
  }

  async startPortForward(
    req: K8sStartPortForwardRequest,
  ): Promise<K8sPortForward> {
    return await this.transport.requestJson<K8sPortForward>(
      "POST",
      "/api/k8s/port-forwards",
      req,
      15_000,
    );
  }

  async stopPortForward(forwardId: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      stopped?: boolean;
      deleted?: boolean;
    }>("DELETE", `/api/k8s/port-forwards/${encodeURIComponent(forwardId)}`);
    return { ok: Boolean(res?.ok ?? res?.stopped ?? res?.deleted ?? true) };
  }

  async listHelmReleases(
    req: K8sListHelmReleasesRequest,
  ): Promise<K8sHelmRelease[]> {
    const qs = req.namespace
      ? `?namespace=${encodeURIComponent(req.namespace)}`
      : "";
    const res = await this.transport.requestJson<
      K8sHelmRelease[] | { releases?: K8sHelmRelease[] }
    >(
      "GET",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/helm/releases${qs}`,
      undefined,
      20_000,
    );
    return Array.isArray(res) ? res : (res?.releases ?? []);
  }

  async getHelmReleaseDetail(
    req: K8sHelmReleaseRefRequest,
  ): Promise<K8sHelmReleaseDetail> {
    return await this.transport.requestJson<K8sHelmReleaseDetail>(
      "GET",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/helm/releases/${encodeURIComponent(req.namespace)}/${encodeURIComponent(req.releaseName)}`,
      undefined,
      20_000,
    );
  }

  async installHelmChart(req: K8sHelmInstallRequest): Promise<K8sHelmRelease> {
    return await this.transport.requestJson<K8sHelmRelease>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/helm/install`,
      req,
      req.wait ? 310_000 : 60_000,
    );
  }

  async upgradeHelmRelease(
    req: K8sHelmUpgradeRequest,
  ): Promise<K8sHelmRelease> {
    return await this.transport.requestJson<K8sHelmRelease>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/helm/upgrade`,
      req,
      req.wait ? 310_000 : 60_000,
    );
  }

  async rollbackHelmRelease(
    req: K8sHelmRollbackRequest,
  ): Promise<K8sHelmRelease> {
    return await this.transport.requestJson<K8sHelmRelease>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/helm/rollback`,
      req,
      req.wait ? 310_000 : 60_000,
    );
  }

  async uninstallHelmRelease(
    req: K8sHelmReleaseRefRequest,
  ): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      uninstalled?: boolean;
      deleted?: boolean;
    }>(
      "DELETE",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/helm/releases/${encodeURIComponent(req.namespace)}/${encodeURIComponent(req.releaseName)}`,
      undefined,
      60_000,
    );
    return {
      ok: Boolean(res?.ok ?? res?.uninstalled ?? res?.deleted ?? true),
    };
  }

  async listHelmCharts(
    req?: K8sListHelmChartsRequest,
  ): Promise<K8sHelmChart[]> {
    const clusterSeg = encodeURIComponent(req?.clusterId || "_");
    const qs = req?.query ? `?query=${encodeURIComponent(req.query)}` : "";
    const res = await this.transport.requestJson<
      K8sHelmChart[] | { charts?: K8sHelmChart[] }
    >(
      "GET",
      `/api/k8s/clusters/${clusterSeg}/helm/charts${qs}`,
      undefined,
      20_000,
    );
    return Array.isArray(res) ? res : (res?.charts ?? []);
  }

  async queryMetrics(req: K8sMetricsQuery): Promise<K8sMetricsQueryResult> {
    return await this.transport.requestJson<K8sMetricsQueryResult>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/metrics`,
      req,
      20_000,
    );
  }

  async getMetricsSnapshot(
    req: K8sMetricsSnapshotRequest,
  ): Promise<K8sMetricsSnapshotResult> {
    if (!this.transport.isConnected()) {
      return {
        source: "none",
        sampledAt: new Date().toISOString(),
        items: {},
      };
    }
    const params = new URLSearchParams({ scope: req.scope });
    if (req.namespace) {
      params.set("namespace", req.namespace);
    }
    return await this.transport.requestJson<K8sMetricsSnapshotResult>(
      "GET",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/metrics/snapshot?${params.toString()}`,
      undefined,
      15_000,
    );
  }

  async previewHelmUpgradeDiff(
    req: K8sHelmUpgradeRequest,
  ): Promise<K8sHelmDiffResult> {
    return await this.transport.requestJson<K8sHelmDiffResult>(
      "POST",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/helm/diff`,
      req,
      60_000,
    );
  }

  async getHelmRevisionDetail(
    req: K8sHelmRevisionDetailRequest,
  ): Promise<K8sHelmRevisionDetail> {
    return await this.transport.requestJson<K8sHelmRevisionDetail>(
      "GET",
      `/api/k8s/clusters/${encodeURIComponent(req.clusterId)}/helm/releases/${encodeURIComponent(req.namespace)}/${encodeURIComponent(req.releaseName)}/revisions/${req.revision}`,
      undefined,
      20_000,
    );
  }

  async listHelmRepos(): Promise<K8sHelmRepo[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      K8sHelmRepo[] | { repos?: K8sHelmRepo[] }
    >("GET", "/api/k8s/helm/repos");
    return Array.isArray(res) ? res : (res?.repos ?? []);
  }

  async addHelmRepo(req: K8sAddHelmRepoRequest): Promise<K8sHelmRepo> {
    return await this.transport.requestJson<K8sHelmRepo>(
      "POST",
      "/api/k8s/helm/repos",
      req,
      30_000,
    );
  }

  async removeHelmRepo(
    req: K8sRemoveHelmRepoRequest,
  ): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      deleted?: boolean;
    }>("DELETE", `/api/k8s/helm/repos/${encodeURIComponent(req.name)}`);
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  async updateHelmRepos(): Promise<K8sUpdateHelmReposResult> {
    const res = await this.transport.requestJson<K8sUpdateHelmReposResult>(
      "POST",
      "/api/k8s/helm/repos/update",
      undefined,
      60_000,
    );
    return {
      ok: Boolean(res?.ok ?? true),
      updated: Array.isArray(res?.updated) ? res.updated : [],
      ...(res?.errors ? { errors: res.errors } : {}),
    };
  }

  async listAuditLogs(req?: K8sListAuditLogsRequest): Promise<K8sAuditEntry[]> {
    if (!this.transport.isConnected()) return [];
    const params = new URLSearchParams();
    if (req?.clusterId) params.set("clusterId", req.clusterId);
    if (req?.limit !== undefined) params.set("limit", String(req.limit));
    const qs = params.toString();
    const res = await this.transport.requestJson<
      K8sAuditEntry[] | { entries?: K8sAuditEntry[] }
    >("GET", `/api/k8s/audit${qs ? `?${qs}` : ""}`);
    return Array.isArray(res) ? res : (res?.entries ?? []);
  }
}

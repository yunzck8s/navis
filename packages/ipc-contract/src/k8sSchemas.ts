import { z } from "zod";

/* -------------------------------------------------------------------------- */
/*  navis.k8s                                                                 */
/* -------------------------------------------------------------------------- */

export const K8sClusterStatusSchema = z.enum([
  "disconnected",
  "connecting",
  "access_granted",
  "access_denied",
  "offline",
  "error",
]);
export type K8sClusterStatus = z.infer<typeof K8sClusterStatusSchema>;

export const K8sClusterSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  alias: z.string().optional(),
  sourceId: z.string().optional(),
  sourcePath: z.string(),
  sourceType: z.enum(["default", "custom", "env"]).default("default"),
  contextName: z.string(),
  serverUrl: z.string(),
  status: K8sClusterStatusSchema,
  statusMessage: z.string().optional(),
  k8sVersion: z.string().optional(),
  distribution: z.string().optional(),
  nodeCount: z.number().int().nonnegative().optional(),
  pinned: z.boolean().default(false),
  keepAlive: z.boolean().default(false),
  colorAccent: z.string().optional(),
  defaultNamespace: z.string().optional(),
  accessibleNamespaces: z.array(z.string()).default([]),
  customLabels: z.record(z.string()).default({}),
  nodeShellImage: z.string().optional(),
  metricsOverride: z.string().optional(),
  skipRulesReview: z.boolean().default(false),
  insecureSkipVerify: z.boolean().default(false),
  proxyUrl: z.string().optional(),
  lastConnectedAt: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type K8sClusterSummary = z.infer<typeof K8sClusterSummarySchema>;

export const K8sClusterIdRequestSchema = z.object({
  clusterId: z.string().min(1),
});
export type K8sClusterIdRequest = z.infer<typeof K8sClusterIdRequestSchema>;

export const K8sClusterPrefsUpdateSchema = z.object({
  clusterId: z.string().min(1),
  alias: z.string().max(120).optional(),
  pinned: z.boolean().optional(),
  keepAlive: z.boolean().optional(),
  colorAccent: z.string().max(32).optional(),
  defaultNamespace: z.string().max(253).optional(),
  accessibleNamespaces: z.array(z.string()).optional(),
  customLabels: z.record(z.string()).optional(),
  nodeShellImage: z.string().max(256).optional(),
  metricsOverride: z.string().max(256).optional(),
  skipRulesReview: z.boolean().optional(),
  insecureSkipVerify: z.boolean().optional(),
  proxyUrl: z.string().max(512).optional(),
});
export type K8sClusterPrefsUpdate = z.infer<typeof K8sClusterPrefsUpdateSchema>;

export const K8sKubeconfigSourceSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["default", "file", "directory", "env"]),
  path: z.string().min(1),
  label: z.string().optional(),
  enabled: z.boolean().default(true),
  clusterCount: z.number().int().nonnegative().default(0),
  lastScannedAt: z.string().optional(),
  lastError: z.string().optional(),
  createdAt: z.string().optional(),
});
export type K8sKubeconfigSource = z.infer<typeof K8sKubeconfigSourceSchema>;

export const K8sAddKubeconfigSourceRequestSchema = z.object({
  kind: z.enum(["file", "directory"]),
  path: z.string().min(1),
  label: z.string().max(120).optional(),
});
export type K8sAddKubeconfigSourceRequest = z.infer<
  typeof K8sAddKubeconfigSourceRequestSchema
>;

export const K8sImportKubeconfigYamlRequestSchema = z.object({
  name: z.string().min(1),
  yaml: z.string().min(1),
});
export type K8sImportKubeconfigYamlRequest = z.infer<
  typeof K8sImportKubeconfigYamlRequestSchema
>;

export const K8sImportKubeconfigYamlResultSchema = z.object({
  source: K8sKubeconfigSourceSchema,
  clusters: z.array(K8sClusterSummarySchema),
});
export type K8sImportKubeconfigYamlResult = z.infer<
  typeof K8sImportKubeconfigYamlResultSchema
>;

export const K8sRemoveKubeconfigSourceRequestSchema = z.object({
  sourceId: z.string().min(1),
});
export type K8sRemoveKubeconfigSourceRequest = z.infer<
  typeof K8sRemoveKubeconfigSourceRequestSchema
>;

export const K8sIssueStreamLeaseRequestSchema = z.object({
  clusterId: z.string().min(1).optional(),
});
export type K8sIssueStreamLeaseRequest = z.infer<
  typeof K8sIssueStreamLeaseRequestSchema
>;

export const K8sStreamLeaseSchema = z.object({
  wsUrl: z.string().min(1),
  streamToken: z.string().min(1),
  expiresAt: z.string().min(1),
  clusterId: z.string().optional(),
});
export type K8sStreamLease = z.infer<typeof K8sStreamLeaseSchema>;

export const K8sGvrSchema = z.object({
  group: z.string(),
  version: z.string().min(1),
  resource: z.string().min(1),
  kind: z.string().optional(),
  namespaced: z.boolean().default(true),
});
export type K8sGvr = z.infer<typeof K8sGvrSchema>;

export const K8sPrinterColumnSchema = z.object({
  name: z.string(),
  type: z.string(),
  description: z.string().optional(),
  jsonPath: z.string(),
  priority: z.number().int().optional(),
  format: z.string().optional(),
});
export type K8sPrinterColumn = z.infer<typeof K8sPrinterColumnSchema>;

export const K8sCrdDescriptorSchema = z.object({
  name: z.string(),
  group: z.string(),
  version: z.string(),
  plural: z.string(),
  singular: z.string().optional(),
  kind: z.string(),
  scope: z.enum(["Namespaced", "Cluster"]),
  categories: z.array(z.string()).default([]),
  shortNames: z.array(z.string()).default([]),
  printerColumns: z.array(K8sPrinterColumnSchema).default([]),
});
export type K8sCrdDescriptor = z.infer<typeof K8sCrdDescriptorSchema>;

export const K8sApiResourceSchema = z.object({
  gvr: K8sGvrSchema,
  verbs: z.array(z.string()).default([]),
  shortNames: z.array(z.string()).default([]),
  categories: z.array(z.string()).default([]),
  allowedVerbs: z.array(z.string()).optional(),
});
export type K8sApiResource = z.infer<typeof K8sApiResourceSchema>;

export const K8sCapabilitiesRequestSchema = z.object({
  clusterId: z.string().min(1),
  forceRefresh: z.boolean().optional(),
});
export type K8sCapabilitiesRequest = z.infer<
  typeof K8sCapabilitiesRequestSchema
>;

export const K8sCapabilitiesSchema = z.object({
  clusterId: z.string(),
  serverVersion: z.string().optional(),
  apiResources: z.array(K8sApiResourceSchema).default([]),
  crds: z.array(K8sCrdDescriptorSchema).default([]),
  allowedActions: z.record(z.array(z.string())).default({}),
  rulesReviewSkipped: z.boolean().default(false),
  discoveredAt: z.string(),
});
export type K8sCapabilities = z.infer<typeof K8sCapabilitiesSchema>;

export const K8sCompactItemSchema = z.object({
  uid: z.string(),
  name: z.string(),
  namespace: z.string().optional(),
  kind: z.string(),
  apiVersion: z.string(),
  gvr: z.string(),
  resourceVersion: z.string().optional(),
  creationTimestamp: z.string(),
  labels: z.record(z.string()).default({}),
  annotations: z.record(z.string()).default({}),
  status: z.string().default(""),
  summary: z.record(z.unknown()).default({}),
  warnings: z.array(z.string()).default([]),
  raw: z.record(z.unknown()).optional(),
});
export type K8sCompactItem = z.infer<typeof K8sCompactItemSchema>;

export const K8sClusterOverviewSchema = z.object({
  clusterId: z.string(),
  k8sVersion: z.string(),
  distribution: z.string().optional(),
  nodesReady: z.number().int().nonnegative(),
  nodesTotal: z.number().int().nonnegative(),
  nodeRoles: z.record(z.number().int().nonnegative()).default({}),
  kubeletVersions: z.array(z.string()).default([]),
  versionSkewDetected: z.boolean().default(false),
  podCount: z.number().int().nonnegative().default(0),
  podsRunning: z.number().int().nonnegative().default(0),
  podsPending: z.number().int().nonnegative().default(0),
  podsFailed: z.number().int().nonnegative().default(0),
  namespaceCount: z.number().int().nonnegative().default(0),
  cpuCapacityCores: z.number().nonnegative().optional(),
  cpuAllocatableCores: z.number().nonnegative().optional(),
  cpuUsageCores: z.number().nonnegative().optional(),
  cpuRequestsCores: z.number().nonnegative().optional(),
  cpuLimitsCores: z.number().nonnegative().optional(),
  memoryCapacityBytes: z.number().nonnegative().optional(),
  memoryAllocatableBytes: z.number().nonnegative().optional(),
  memoryUsageBytes: z.number().nonnegative().optional(),
  memoryRequestsBytes: z.number().nonnegative().optional(),
  memoryLimitsBytes: z.number().nonnegative().optional(),
  metricsSource: z.enum(["prometheus", "metrics-server", "none"]).default("none"),
  recentWarnings: z.array(K8sCompactItemSchema).default([]),
  updatedAt: z.string(),
});
export type K8sClusterOverview = z.infer<typeof K8sClusterOverviewSchema>;

export const K8sGetResourceRequestSchema = z.object({
  clusterId: z.string().min(1),
  gvr: z.string().min(1),
  name: z.string().min(1),
  namespace: z.string().optional(),
  revealSecrets: z.boolean().optional(),
});
export type K8sGetResourceRequest = z.infer<typeof K8sGetResourceRequestSchema>;

export const K8sListResourcesRequestSchema = z.object({
  clusterId: z.string().min(1),
  gvr: z.string().min(1),
  namespaces: z.array(z.string()).optional(),
  fieldSelector: z.string().optional(),
  labelSelector: z.string().optional(),
});
export type K8sListResourcesRequest = z.infer<
  typeof K8sListResourcesRequestSchema
>;

export const K8sSsaDiffRequestSchema = z.object({
  clusterId: z.string().min(1),
  yaml: z.string().min(1),
  namespace: z.string().optional(),
  fieldManager: z.string().default("navis"),
  force: z.boolean().default(false),
  includeManagedFields: z.boolean().default(false),
});
export type K8sSsaDiffRequest = z.infer<typeof K8sSsaDiffRequestSchema>;

export const K8sSsaDiffResultSchema = z.object({
  beforeYaml: z.string(),
  afterYaml: z.string(),
  unifiedDiff: z.string().optional(),
  conflicts: z.array(z.string()).default([]),
  warnings: z.array(z.string()).default([]),
  isNewResource: z.boolean().default(false),
  kind: z.string().optional(),
  name: z.string().optional(),
  namespace: z.string().optional(),
});
export type K8sSsaDiffResult = z.infer<typeof K8sSsaDiffResultSchema>;

export const K8sApplyYamlRequestSchema = z.object({
  clusterId: z.string().min(1),
  yaml: z.string().min(1),
  namespace: z.string().optional(),
  fieldManager: z.string().default("navis"),
  force: z.boolean().default(false),
});
export type K8sApplyYamlRequest = z.infer<typeof K8sApplyYamlRequestSchema>;

export const K8sApplyYamlResultSchema = z.object({
  ok: z.boolean(),
  appliedResources: z
    .array(
      z.object({
        kind: z.string(),
        apiVersion: z.string(),
        name: z.string(),
        namespace: z.string().optional(),
        action: z.enum(["created", "updated", "unchanged"]).optional(),
      }),
    )
    .default([]),
  warnings: z.array(z.string()).default([]),
  error: z.string().optional(),
});
export type K8sApplyYamlResult = z.infer<typeof K8sApplyYamlResultSchema>;

export const K8sActionKindSchema = z.enum([
  "scale",
  "restart",
  "cordon",
  "uncordon",
  "drain",
  "delete",
  "force_delete",
  "force_finalize",
  "evict",
  "cronjob_trigger",
  "cronjob_suspend",
  "cronjob_resume",
  "rollout_pause",
  "rollout_resume",
  "rollout_undo",
]);
export type K8sActionKind = z.infer<typeof K8sActionKindSchema>;

export const K8sActionRequestSchema = z.object({
  clusterId: z.string().min(1),
  action: K8sActionKindSchema,
  gvr: z.string().min(1),
  name: z.string().min(1),
  namespace: z.string().optional(),
  replicas: z.number().int().nonnegative().optional(),
  gracePeriodSeconds: z.number().int().nonnegative().optional(),
  deleteEmptyDirData: z.boolean().optional(),
  ignoreDaemonSets: z.boolean().optional(),
  force: z.boolean().optional(),
  revision: z.number().int().positive().optional(),
});
export type K8sActionRequest = z.infer<typeof K8sActionRequestSchema>;

export const K8sRolloutHistoryRequestSchema = z.object({
  clusterId: z.string().min(1),
  gvr: z.string().min(1),
  namespace: z.string().min(1),
  name: z.string().min(1),
});
export type K8sRolloutHistoryRequest = z.infer<
  typeof K8sRolloutHistoryRequestSchema
>;

export const K8sRolloutRevisionSchema = z.object({
  revision: z.number().int().nonnegative(),
  createdAt: z.string(),
  changeCause: z.string().optional(),
  images: z.array(z.string()).default([]),
  current: z.boolean().default(false),
  replicas: z.number().int().nonnegative().optional(),
  readyReplicas: z.number().int().nonnegative().optional(),
});
export type K8sRolloutRevision = z.infer<typeof K8sRolloutRevisionSchema>;

export const K8sRolloutHistoryResponseSchema = z.object({
  revisions: z.array(K8sRolloutRevisionSchema).default([]),
});
export type K8sRolloutHistoryResponse = z.infer<
  typeof K8sRolloutHistoryResponseSchema
>;

export const K8sActionResultSchema = z.object({
  ok: z.boolean(),
  message: z.string().optional(),
  evictedPods: z.number().int().nonnegative().optional(),
  warnings: z.array(z.string()).optional(),
});
export type K8sActionResult = z.infer<typeof K8sActionResultSchema>;

export const K8sErrorCodeSchema = z.enum([
  "FORBIDDEN",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "CONFLICT",
  "ALREADY_EXISTS",
  "INVALID",
  "RATE_LIMITED",
  "PDB_BLOCKED",
  "TIMEOUT",
  "CLUSTER_OFFLINE",
  "DAEMON_DISCONNECTED",
  "INTERNAL",
]);
export type K8sErrorCode = z.infer<typeof K8sErrorCodeSchema>;

export const K8sErrorEnvelopeSchema = z.object({
  code: K8sErrorCodeSchema,
  httpStatus: z.number().int().optional(),
  k8sReason: z.string().optional(),
  message: z.string(),
  details: z.array(z.string()).optional(),
  retryable: z.boolean(),
});
export type K8sErrorEnvelope = z.infer<typeof K8sErrorEnvelopeSchema>;

export const K8sPortForwardStatusSchema = z.enum([
  "starting",
  "active",
  "reconnecting",
  "stopped",
  "error",
]);
export type K8sPortForwardStatus = z.infer<typeof K8sPortForwardStatusSchema>;

export const K8sPortForwardSchema = z.object({
  id: z.string().min(1),
  clusterId: z.string().min(1),
  namespace: z.string().min(1),
  targetType: z.enum(["pod", "service"]),
  targetName: z.string().min(1),
  remotePort: z.number().int().min(1).max(65535),
  localPort: z.number().int().min(1).max(65535),
  localHost: z.string().default("127.0.0.1"),
  status: K8sPortForwardStatusSchema,
  error: z.string().optional(),
  createdAt: z.string(),
});
export type K8sPortForward = z.infer<typeof K8sPortForwardSchema>;

export const K8sListPortForwardsRequestSchema = z.object({
  clusterId: z.string().min(1).optional(),
});
export type K8sListPortForwardsRequest = z.infer<
  typeof K8sListPortForwardsRequestSchema
>;

export const K8sStartPortForwardRequestSchema = z.object({
  clusterId: z.string().min(1),
  namespace: z.string().min(1),
  targetType: z.enum(["pod", "service"]),
  targetName: z.string().min(1),
  remotePort: z.number().int().min(1).max(65535),
  localPort: z.number().int().min(0).max(65535).default(0),
});
export type K8sStartPortForwardRequest = z.infer<
  typeof K8sStartPortForwardRequestSchema
>;

export const K8sStopPortForwardRequestSchema = z.object({
  forwardId: z.string().min(1),
});
export type K8sStopPortForwardRequest = z.infer<
  typeof K8sStopPortForwardRequestSchema
>;

export const K8sHelmReleaseSchema = z.object({
  name: z.string(),
  namespace: z.string(),
  clusterId: z.string(),
  revision: z.number().int().nonnegative(),
  status: z.string(),
  chart: z.string(),
  chartVersion: z.string(),
  appVersion: z.string().optional(),
  updated: z.string(),
  description: z.string().optional(),
});
export type K8sHelmRelease = z.infer<typeof K8sHelmReleaseSchema>;

export const K8sHelmRevisionSchema = z.object({
  revision: z.number().int().nonnegative(),
  status: z.string(),
  chart: z.string(),
  chartVersion: z.string(),
  appVersion: z.string().optional(),
  updated: z.string(),
  description: z.string().optional(),
});
export type K8sHelmRevision = z.infer<typeof K8sHelmRevisionSchema>;

export const K8sHelmReleaseDetailSchema = K8sHelmReleaseSchema.extend({
  values: z.record(z.unknown()).default({}),
  valuesYaml: z.string().default(""),
  manifest: z.string().default(""),
  notes: z.string().default(""),
  history: z.array(K8sHelmRevisionSchema).default([]),
});
export type K8sHelmReleaseDetail = z.infer<typeof K8sHelmReleaseDetailSchema>;

export const K8sHelmChartSchema = z.object({
  name: z.string(),
  repo: z.string(),
  version: z.string(),
  appVersion: z.string().optional(),
  description: z.string().optional(),
  icon: z.string().optional(),
  home: z.string().optional(),
  keywords: z.array(z.string()).default([]),
  versions: z.array(z.string()).default([]),
});
export type K8sHelmChart = z.infer<typeof K8sHelmChartSchema>;

export const K8sListHelmReleasesRequestSchema = z.object({
  clusterId: z.string().min(1),
  namespace: z.string().optional(),
});
export type K8sListHelmReleasesRequest = z.infer<
  typeof K8sListHelmReleasesRequestSchema
>;

export const K8sHelmReleaseRefRequestSchema = z.object({
  clusterId: z.string().min(1),
  releaseName: z.string().min(1),
  namespace: z.string().min(1),
});
export type K8sHelmReleaseRefRequest = z.infer<
  typeof K8sHelmReleaseRefRequestSchema
>;

export const K8sHelmInstallRequestSchema = z.object({
  clusterId: z.string().min(1),
  releaseName: z.string().min(1),
  namespace: z.string().min(1),
  chart: z.string().min(1),
  version: z.string().optional(),
  repoUrl: z.string().optional(),
  valuesYaml: z.string().optional(),
  createNamespace: z.boolean().default(true),
  wait: z.boolean().default(false),
});
export type K8sHelmInstallRequest = z.infer<typeof K8sHelmInstallRequestSchema>;

export const K8sHelmUpgradeRequestSchema = z.object({
  clusterId: z.string().min(1),
  releaseName: z.string().min(1),
  namespace: z.string().min(1),
  chart: z.string().min(1),
  version: z.string().optional(),
  repoUrl: z.string().optional(),
  valuesYaml: z.string().optional(),
  reuseValues: z.boolean().default(false),
  wait: z.boolean().default(false),
});
export type K8sHelmUpgradeRequest = z.infer<typeof K8sHelmUpgradeRequestSchema>;

export const K8sHelmRollbackRequestSchema = z.object({
  clusterId: z.string().min(1),
  releaseName: z.string().min(1),
  namespace: z.string().min(1),
  revision: z.number().int().positive(),
  wait: z.boolean().default(false),
});
export type K8sHelmRollbackRequest = z.infer<
  typeof K8sHelmRollbackRequestSchema
>;

export const K8sListHelmChartsRequestSchema = z.object({
  clusterId: z.string().min(1).optional(),
  query: z.string().optional(),
});
export type K8sListHelmChartsRequest = z.infer<
  typeof K8sListHelmChartsRequestSchema
>;

export const K8sHelmDiffResultSchema = z.object({
  beforeManifest: z.string(),
  afterManifest: z.string(),
  unifiedDiff: z.string(),
});
export type K8sHelmDiffResult = z.infer<typeof K8sHelmDiffResultSchema>;

export const K8sHelmRevisionDetailRequestSchema = z.object({
  clusterId: z.string().min(1),
  releaseName: z.string().min(1),
  namespace: z.string().min(1),
  revision: z.number().int().positive(),
});
export type K8sHelmRevisionDetailRequest = z.infer<
  typeof K8sHelmRevisionDetailRequestSchema
>;

export const K8sHelmRevisionDetailSchema = z.object({
  revision: z.number().int().nonnegative(),
  status: z.string(),
  chart: z.string(),
  appVersion: z.string().optional(),
  description: z.string().optional(),
  updated: z.string(),
  valuesYaml: z.string().default(""),
  manifest: z.string().default(""),
  notes: z.string().default(""),
});
export type K8sHelmRevisionDetail = z.infer<typeof K8sHelmRevisionDetailSchema>;

export const K8sHelmRepoSchema = z.object({
  name: z.string(),
  url: z.string(),
});
export type K8sHelmRepo = z.infer<typeof K8sHelmRepoSchema>;

export const K8sAddHelmRepoRequestSchema = z.object({
  name: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  url: z.string().min(1),
  username: z.string().optional(),
  password: z.string().optional(),
  insecureSkipTls: z.boolean().optional(),
});
export type K8sAddHelmRepoRequest = z.infer<typeof K8sAddHelmRepoRequestSchema>;

export const K8sRemoveHelmRepoRequestSchema = z.object({
  name: z.string().min(1),
});
export type K8sRemoveHelmRepoRequest = z.infer<
  typeof K8sRemoveHelmRepoRequestSchema
>;

export const K8sUpdateHelmReposResultSchema = z.object({
  ok: z.boolean(),
  updated: z.array(z.string()).default([]),
  errors: z.record(z.string()).optional(),
});
export type K8sUpdateHelmReposResult = z.infer<
  typeof K8sUpdateHelmReposResultSchema
>;

export const K8sListAuditLogsRequestSchema = z.object({
  clusterId: z.string().min(1).optional(),
  limit: z.number().int().positive().max(500).optional(),
});
export type K8sListAuditLogsRequest = z.infer<
  typeof K8sListAuditLogsRequestSchema
>;

export const K8sAuditEntrySchema = z.object({
  id: z.number().int(),
  actor: z.enum(["ui", "mcp"]),
  clusterId: z.string().optional(),
  toolName: z.string(),
  riskTier: z.string(),
  decision: z.string(),
  argsSummary: z.string(),
  resultSummary: z.string(),
  errorText: z.string().optional(),
  durationMs: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type K8sAuditEntry = z.infer<typeof K8sAuditEntrySchema>;

export const K8sMetricsQuerySchema = z.object({
  clusterId: z.string().min(1),
  scope: z.enum(["cluster", "node", "pod"]),
  namespace: z.string().optional(),
  targetName: z.string().optional(),
  container: z.string().optional(),
  metric: z.enum(["cpu", "memory", "both"]).default("both"),
  rangeSeconds: z.number().int().positive().max(7 * 86400).default(3600),
  stepSeconds: z.number().int().positive().max(3600).default(30),
});
export type K8sMetricsQuery = z.infer<typeof K8sMetricsQuerySchema>;

export const K8sMetricsPointSchema = z.object({
  tsMs: z.number().nonnegative(),
  value: z.number(),
});
export type K8sMetricsPoint = z.infer<typeof K8sMetricsPointSchema>;

export const K8sMetricsSeriesSchema = z.object({
  name: z.string(),
  unit: z.enum(["cores", "bytes", "percent", "count"]),
  source: z.enum(["prometheus", "metrics-server", "none"]),
  points: z.array(K8sMetricsPointSchema).default([]),
});
export type K8sMetricsSeries = z.infer<typeof K8sMetricsSeriesSchema>;

export const K8sMetricsQueryResultSchema = z.object({
  source: z.enum(["prometheus", "metrics-server", "none"]),
  series: z.array(K8sMetricsSeriesSchema).default([]),
  sampledAt: z.string(),
});
export type K8sMetricsQueryResult = z.infer<typeof K8sMetricsQueryResultSchema>;

export const K8sMetricsSnapshotRequestSchema = z.object({
  clusterId: z.string().min(1),
  scope: z.enum(["nodes", "pods"]),
  namespace: z.string().optional(),
});
export type K8sMetricsSnapshotRequest = z.infer<
  typeof K8sMetricsSnapshotRequestSchema
>;

export const K8sMetricsSnapshotItemSchema = z.object({
  cpuCores: z.number(),
  memoryBytes: z.number(),
  tsMs: z.number(),
});
export type K8sMetricsSnapshotItem = z.infer<
  typeof K8sMetricsSnapshotItemSchema
>;

export const K8sMetricsSnapshotResultSchema = z.object({
  source: z.enum(["prometheus", "metrics-server", "none"]),
  sampledAt: z.string(),
  items: z.record(K8sMetricsSnapshotItemSchema).default({}),
});
export type K8sMetricsSnapshotResult = z.infer<
  typeof K8sMetricsSnapshotResultSchema
>;

export const K8sActiveContextSchema = z.object({
  clusterId: z.string().optional(),
  clusterName: z.string().optional(),
  activeNamespaces: z.array(z.string()).default([]),
  selectedResource: z
    .object({
      kind: z.string(),
      apiVersion: z.string().optional(),
      gvr: z.string().optional(),
      name: z.string(),
      namespace: z.string().optional(),
      status: z.string().optional(),
    })
    .optional(),
  sessionId: z.string().optional(),
});
export type K8sActiveContext = z.infer<typeof K8sActiveContextSchema>;

export const K8sDiagnosisRequestSchema = z.object({
  clusterId: z.string().min(1),
  clusterName: z.string().optional(),
  gvr: z.string().optional(),
  kind: z.string().min(1),
  name: z.string().min(1),
  namespace: z.string().optional(),
  container: z.string().optional(),
  logSnippet: z.string().optional(),
  logExcerpt: z.string().optional(),
  warningSummary: z.string().optional(),
  sessionId: z.string().optional(),
  mode: z.enum(["new_session", "current_session"]).optional(),
  triggerSource: z
    .enum([
      "drawer",
      "table_warning",
      "overview_event",
      "logs",
      "mutation_error",
      "yaml_conflict",
      "helm_failure",
      "terminal_error",
    ])
    .optional(),
  failedOperation: z
    .object({
      action: z.string(),
      errorCode: z.string().optional(),
      errorMessage: z.string(),
      ssaDiff: z.string().optional(),
      conflicts: z.array(z.string()).optional(),
    })
    .optional(),
  helmContext: z
    .object({
      releaseName: z.string(),
      namespace: z.string(),
      revision: z.number().int().optional(),
      status: z.string().optional(),
      chart: z.string().optional(),
      notes: z.string().optional(),
    })
    .optional(),
  includeRelatedPods: z.boolean().optional(),
});
export type K8sDiagnosisRequest = z.infer<typeof K8sDiagnosisRequestSchema>;

export const K8sDiagnosisResultSchema = z.object({
  ok: z.boolean(),
  sessionId: z.string(),
  error: z.string().optional(),
});
export type K8sDiagnosisResult = z.infer<typeof K8sDiagnosisResultSchema>;

export const K8sClusterStateEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("cluster.status"),
    cluster: K8sClusterSummarySchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal("clusters.reloaded"),
    clusters: z.array(K8sClusterSummarySchema),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal("sources.updated"),
    sources: z.array(K8sKubeconfigSourceSchema),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal("portforward.updated"),
    portForwards: z.array(K8sPortForwardSchema),
    timestamp: z.string(),
  }),
]);
export type K8sClusterStateEvent = z.infer<typeof K8sClusterStateEventSchema>;

export const K8sWsLogEntrySchema = z.object({
  tsMs: z.number(),
  container: z.string(),
  line: z.string(),
});
export type K8sWsLogEntry = z.infer<typeof K8sWsLogEntrySchema>;

export const K8sPodLogsRequestSchema = z.object({
  container: z.string().optional(),
  tailLines: z.number().int().positive().max(10_000).optional(),
  previous: z.boolean().optional(),
});
export type K8sPodLogsRequest = z.infer<typeof K8sPodLogsRequestSchema>;

export const K8sPodLogsResponseSchema = z.object({
  entries: z.array(K8sWsLogEntrySchema),
});
export type K8sPodLogsResponse = z.infer<typeof K8sPodLogsResponseSchema>;

export const K8sWsClientFrameSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("sub.watch"),
    reqId: z.string().min(1),
    clusterId: z.string().min(1),
    gvr: z.string().min(1),
    namespaces: z.array(z.string()).optional(),
  }),
  z.object({
    op: z.literal("unsub.watch"),
    reqId: z.string().min(1),
  }),
  z.object({
    op: z.literal("sub.logs"),
    reqId: z.string().min(1),
    clusterId: z.string().min(1),
    namespace: z.string().min(1),
    pod: z.string().min(1),
    containers: z.array(z.string()),
    follow: z.boolean(),
    previous: z.boolean().optional(),
    tailLines: z.number().int().nonnegative().optional(),
    sinceSeconds: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal("unsub.logs"),
    reqId: z.string().min(1),
  }),
  z.object({
    op: z.literal("pty.open"),
    reqId: z.string().min(1),
    kind: z.enum(["pod_exec", "node_shell"]),
    clusterId: z.string().min(1),
    namespace: z.string().optional(),
    pod: z.string().optional(),
    container: z.string().optional(),
    nodeName: z.string().optional(),
    nodeShellImage: z.string().optional(),
    shell: z.string().optional(),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  z.object({
    op: z.literal("pty.in"),
    reqId: z.string().min(1),
    dataBase64: z.string(),
  }),
  z.object({
    op: z.literal("pty.resize"),
    reqId: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  z.object({
    op: z.literal("pty.close"),
    reqId: z.string().min(1),
  }),
  z.object({
    op: z.literal("auth.refresh"),
    reqId: z.string().min(1),
    streamToken: z.string().min(1),
  }),
]);
export type K8sWsClientFrame = z.infer<typeof K8sWsClientFrameSchema>;

export const K8sWsServerFrameSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("watch.snapshot"),
    reqId: z.string(),
    resourceVersion: z.string(),
    items: z.array(K8sCompactItemSchema),
  }),
  z.object({
    op: z.literal("watch.delta"),
    reqId: z.string(),
    seq: z.number().int().nonnegative(),
    added: z.array(K8sCompactItemSchema),
    modified: z.array(K8sCompactItemSchema),
    deletedUids: z.array(z.string()),
  }),
  z.object({
    op: z.literal("watch.relist_required"),
    reqId: z.string(),
    reason: z.string(),
  }),
  z.object({
    op: z.literal("watch.status"),
    reqId: z.string(),
    watchState: z.enum(["live", "reconnecting", "degraded", "stale"]),
    attempt: z.number().int().nonnegative().optional(),
    reason: z.string().optional(),
    lastEventAt: z.string().optional(),
  }),
  z.object({
    op: z.literal("watch.error"),
    reqId: z.string(),
    code: z.string(),
    message: z.string(),
  }),
  z.object({
    op: z.literal("auth.refreshed"),
    reqId: z.string(),
    expiresAt: z.string(),
  }),
  z.object({
    op: z.literal("log.chunk"),
    reqId: z.string(),
    entries: z.array(K8sWsLogEntrySchema),
  }),
  z.object({
    op: z.literal("pty.out"),
    reqId: z.string(),
    dataBase64: z.string(),
  }),
  z.object({
    op: z.literal("pty.exit"),
    reqId: z.string(),
    exitCode: z.number().int(),
    reason: z.string().optional(),
  }),
  z.object({
    op: z.literal("backpressure"),
    reqId: z.string(),
    droppedCount: z.number().int().nonnegative(),
  }),
]);
export type K8sWsServerFrame = z.infer<typeof K8sWsServerFrameSchema>;

import type { CoworkEvent } from "./events.js";
import type {
  AddFolderMountRequest,
  AddMcpServerRequest,
  AgentModelConfig,
  AnswerDialogRequest,
  ApprovalDecideRequest,
  AppSettings,
  AppSettingsPatch,
  AuthStatus,
  CoworkSession,
  CoworkSessionSummary,
  CreateScheduleRequest,
  CreateSessionRequest,
  DeleteModelProfileRequest,
  ExecutionMode,
  ExportDataResult,
  ExportOutputRequest,
  FetchProfileModelsRequest,
  FetchProfileModelsResult,
  FolderMount,
  K8sActionRequest,
  K8sActionResult,
  K8sActiveContext,
  K8sAddHelmRepoRequest,
  K8sAddKubeconfigSourceRequest,
  K8sApplyYamlRequest,
  K8sApplyYamlResult,
  K8sAuditEntry,
  K8sCapabilities,
  K8sCapabilitiesRequest,
  K8sClusterIdRequest,
  K8sClusterOverview,
  K8sClusterPrefsUpdate,
  K8sClusterStateEvent,
  K8sClusterSummary,
  K8sCompactItem,
  K8sDiagnosisRequest,
  K8sDiagnosisResult,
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
  K8sPortForward,
  K8sRemoveHelmRepoRequest,
  K8sRemoveKubeconfigSourceRequest,
  K8sRolloutHistoryRequest,
  K8sRolloutHistoryResponse,
  K8sSsaDiffRequest,
  K8sSsaDiffResult,
  K8sStartPortForwardRequest,
  K8sStopPortForwardRequest,
  K8sStreamLease,
  K8sUpdateHelmReposResult,
  ListPendingApprovalsResponse,
  McpServerConfig,
  ModelProfile,
  OpenConfigFileRequest,
  OpenPathRequest,
  OutputArtifact,
  OutputPreview,
  PlatformInfo,
  PruneInactiveSessionsRequest,
  PruneInactiveSessionsResult,
  ReadOutputPreviewRequest,
  ReloadMcpServerRequest,
  RemoveMcpServerRequest,
  SaveModelProfileRequest,
  ScheduleIdRequest,
  ScheduleItem,
  SelectFilesRequest,
  SelectFolderRequest,
  SendMessageRequest,
  SessionIdRequest,
  SetExecutionModeRequest,
  SetPermissionModeRequest,
  SetSessionModelRequest,
  SetThinkingConfigRequest,
  SkillInfo,
  StorageBreakdown,
  StorageInfo,
  StorageMigrationProgress,
  StorageRelocateRequest,
  StorageRelocateResult,
  StorageResetRequest,
  StorageTargetPickResult,
  TestModelProfileRequest,
  TestModelProfileResult,
  ToggleMcpServerRequest,
  ToggleScheduleRequest,
  ToggleSkillRequest,
  TranscriptSearchHit,
  TranscriptSearchRequest,
  TriggerOfficialLoginRequest,
  TriggerOfficialLoginResult,
  UpdateFolderMountModeRequest,
  UploadedFile,
  UploadFilesRequest,
  UsageSummary,
  VmConfigureRequest,
  VmRefreshProxyRequest,
  VmStatus,
} from "./schemas.js";

export interface NavisPreloadApi {
  window: {
    minimize(): Promise<void>;
    maximize(): Promise<boolean>;
    close(): Promise<void>;
    isMaximized(): Promise<boolean>;
    getPlatformInfo(): Promise<PlatformInfo>;
    openPath(req: OpenPathRequest): Promise<{ ok: boolean; error?: string }>;
    selectFolder(req?: SelectFolderRequest): Promise<string | null>;
    selectFiles(req?: SelectFilesRequest): Promise<string[]>;
  };
  cowork: {
    listSessions(): Promise<CoworkSessionSummary[]>;
    createSession(req?: CreateSessionRequest): Promise<CoworkSession>;
    getSession(req: SessionIdRequest): Promise<CoworkSession | null>;
    deleteSession(req: SessionIdRequest): Promise<{ ok: boolean }>;
    sendMessage(req: SendMessageRequest): Promise<{ ok: boolean }>;
    interruptSession(req: SessionIdRequest): Promise<{ ok: boolean }>;
    setModel(req: SetSessionModelRequest): Promise<CoworkSession>;
    setPermissionMode(req: SetPermissionModeRequest): Promise<CoworkSession>;
    setThinkingConfig(req: SetThinkingConfigRequest): Promise<CoworkSession>;
    addFolderMount(req: AddFolderMountRequest): Promise<FolderMount>;
    updateFolderMountMode(req: UpdateFolderMountModeRequest): Promise<FolderMount>;
    uploadFiles(req: UploadFilesRequest): Promise<UploadedFile[]>;
    listOutputs(req: SessionIdRequest): Promise<OutputArtifact[]>;
    readOutputPreview(req: ReadOutputPreviewRequest): Promise<OutputPreview>;
    exportOutput(
      req: ExportOutputRequest,
    ): Promise<{ ok: boolean; exportedPath?: string; cancelled?: boolean }>;
    searchTranscripts(
      req: TranscriptSearchRequest,
    ): Promise<TranscriptSearchHit[]>;
    onEvent(listener: (event: CoworkEvent) => void): () => void;
  };
  approval: {
    listPending(): Promise<ListPendingApprovalsResponse>;
    decide(req: ApprovalDecideRequest): Promise<{ ok: boolean }>;
    answerDialog(req: AnswerDialogRequest): Promise<{ ok: boolean }>;
  };
  models: {
    listProfiles(): Promise<ModelProfile[]>;
    saveProfile(req: SaveModelProfileRequest): Promise<ModelProfile>;
    deleteProfile(req: DeleteModelProfileRequest): Promise<{ ok: boolean }>;
    testProfile(req: TestModelProfileRequest): Promise<TestModelProfileResult>;
    fetchModels(req: FetchProfileModelsRequest): Promise<FetchProfileModelsResult>;
    getAgentConfig(): Promise<AgentModelConfig>;
    saveAgentConfig(config: AgentModelConfig): Promise<AgentModelConfig>;
    getAuthStatus(): Promise<AuthStatus>;
    triggerOfficialLogin(
      req: TriggerOfficialLoginRequest,
    ): Promise<TriggerOfficialLoginResult>;
    getUsageSummary(): Promise<UsageSummary>;
  };
  vm: {
    getStatus(): Promise<VmStatus>;
    startVM(): Promise<VmStatus>;
    stopVM(): Promise<VmStatus>;
    getExecutionMode(): Promise<{ mode: ExecutionMode; localExecConsented: boolean }>;
    setExecutionMode(req: SetExecutionModeRequest): Promise<VmStatus>;
    configure(req: VmConfigureRequest): Promise<VmStatus>;
    refreshProxy(req?: VmRefreshProxyRequest): Promise<{ ok: boolean; error?: string }>;
  };
  skills: {
    listSkills(): Promise<SkillInfo[]>;
    toggleSkill(req: ToggleSkillRequest): Promise<SkillInfo>;
  };
  mcp: {
    listServers(): Promise<McpServerConfig[]>;
    addServer(req: AddMcpServerRequest): Promise<McpServerConfig>;
    removeServer(req: RemoveMcpServerRequest): Promise<{ ok: boolean }>;
    toggleServer(req: ToggleMcpServerRequest): Promise<McpServerConfig>;
    reloadServer(req: ReloadMcpServerRequest): Promise<McpServerConfig>;
  };
  schedules: {
    listSchedules(): Promise<ScheduleItem[]>;
    createSchedule(req: CreateScheduleRequest): Promise<ScheduleItem>;
    toggleSchedule(req: ToggleScheduleRequest): Promise<ScheduleItem>;
    deleteSchedule(req: ScheduleIdRequest): Promise<{ ok: boolean }>;
    runNow(req: ScheduleIdRequest): Promise<{ ok: boolean; sessionId?: string }>;
  };
  settings: {
    get(): Promise<AppSettings>;
    update(patch: AppSettingsPatch): Promise<AppSettings>;
    resetShortcuts(): Promise<AppSettings>;
    openConfigFile(
      req: OpenConfigFileRequest,
    ): Promise<{ ok: boolean; path?: string; error?: string }>;
    openDevTools(): Promise<{ ok: boolean }>;
    restartOpsDaemon(): Promise<{ ok: boolean; error?: string }>;
    exportDiagnostics(): Promise<ExportDataResult>;
    clearCacheAndRestart(): Promise<{ ok: boolean }>;
    exportAllSessions(): Promise<ExportDataResult>;
    pruneInactiveSessions(
      req?: PruneInactiveSessionsRequest,
    ): Promise<PruneInactiveSessionsResult>;
    testNotification(): Promise<{ ok: boolean }>;
  };
  storage: {
    getInfo(): Promise<StorageInfo>;
    getBreakdown(): Promise<StorageBreakdown>;
    pickTargetFolder(): Promise<StorageTargetPickResult>;
    relocate(req: StorageRelocateRequest): Promise<StorageRelocateResult>;
    resetToDefault(req?: StorageResetRequest): Promise<StorageRelocateResult>;
    onProgress(
      listener: (progress: StorageMigrationProgress) => void,
    ): () => void;
  };
  k8s: {
    listClusters(): Promise<K8sClusterSummary[]>;
    connectCluster(req: K8sClusterIdRequest): Promise<K8sClusterSummary>;
    disconnectCluster(req: K8sClusterIdRequest): Promise<K8sClusterSummary>;
    updateClusterPrefs(req: K8sClusterPrefsUpdate): Promise<K8sClusterSummary>;
    listKubeconfigSources(): Promise<K8sKubeconfigSource[]>;
    addKubeconfigSource(
      req: K8sAddKubeconfigSourceRequest,
    ): Promise<K8sKubeconfigSource>;
    importKubeconfigYaml(
      req: K8sImportKubeconfigYamlRequest,
    ): Promise<K8sImportKubeconfigYamlResult>;
    removeKubeconfigSource(
      req: K8sRemoveKubeconfigSourceRequest,
    ): Promise<{ ok: boolean }>;
    rescanKubeconfigSources(): Promise<K8sClusterSummary[]>;
    issueStreamLease(req?: K8sIssueStreamLeaseRequest): Promise<K8sStreamLease>;
    getClusterOverview(req: K8sClusterIdRequest): Promise<K8sClusterOverview>;
    getCapabilities(req: K8sCapabilitiesRequest): Promise<K8sCapabilities>;
    listNamespaces(req: K8sClusterIdRequest): Promise<string[]>;
    getResource(req: K8sGetResourceRequest): Promise<K8sCompactItem | null>;
    listResources(req: K8sListResourcesRequest): Promise<K8sCompactItem[]>;
    previewApplyDiff(req: K8sSsaDiffRequest): Promise<K8sSsaDiffResult>;
    applyYaml(req: K8sApplyYamlRequest): Promise<K8sApplyYamlResult>;
    executeAction(req: K8sActionRequest): Promise<K8sActionResult>;
    getRolloutHistory(
      req: K8sRolloutHistoryRequest,
    ): Promise<K8sRolloutHistoryResponse>;
    listPortForwards(
      req?: K8sListPortForwardsRequest,
    ): Promise<K8sPortForward[]>;
    startPortForward(
      req: K8sStartPortForwardRequest,
    ): Promise<K8sPortForward>;
    stopPortForward(
      req: K8sStopPortForwardRequest,
    ): Promise<{ ok: boolean }>;
    listHelmReleases(
      req: K8sListHelmReleasesRequest,
    ): Promise<K8sHelmRelease[]>;
    getHelmReleaseDetail(
      req: K8sHelmReleaseRefRequest,
    ): Promise<K8sHelmReleaseDetail>;
    installHelmChart(req: K8sHelmInstallRequest): Promise<K8sHelmRelease>;
    upgradeHelmRelease(req: K8sHelmUpgradeRequest): Promise<K8sHelmRelease>;
    rollbackHelmRelease(req: K8sHelmRollbackRequest): Promise<K8sHelmRelease>;
    uninstallHelmRelease(
      req: K8sHelmReleaseRefRequest,
    ): Promise<{ ok: boolean }>;
    listHelmCharts(req?: K8sListHelmChartsRequest): Promise<K8sHelmChart[]>;
    previewHelmUpgradeDiff(
      req: K8sHelmUpgradeRequest,
    ): Promise<K8sHelmDiffResult>;
    getHelmRevisionDetail(
      req: K8sHelmRevisionDetailRequest,
    ): Promise<K8sHelmRevisionDetail>;
    listHelmRepos(): Promise<K8sHelmRepo[]>;
    addHelmRepo(req: K8sAddHelmRepoRequest): Promise<K8sHelmRepo>;
    removeHelmRepo(req: K8sRemoveHelmRepoRequest): Promise<{ ok: boolean }>;
    updateHelmRepos(): Promise<K8sUpdateHelmReposResult>;
    queryMetrics(req: K8sMetricsQuery): Promise<K8sMetricsQueryResult>;
    getMetricsSnapshot(
      req: K8sMetricsSnapshotRequest,
    ): Promise<K8sMetricsSnapshotResult>;
    listAuditLogs(req?: K8sListAuditLogsRequest): Promise<K8sAuditEntry[]>;
    syncCoworkContext(req: K8sActiveContext): Promise<{ ok: boolean }>;
    sendToCoworkDiagnosis(
      req: K8sDiagnosisRequest,
    ): Promise<K8sDiagnosisResult>;
    onClusterStateChanged(
      listener: (event: K8sClusterStateEvent) => void,
    ): () => void;
  };
}

export type NavisDesktopApi = NavisPreloadApi;

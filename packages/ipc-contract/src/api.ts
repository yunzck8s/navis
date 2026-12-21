import type { CoworkEvent } from "./events.js";
import type {
  AddFolderMountRequest,
  AddMcpServerRequest,
  AgentModelConfig,
  AnswerDialogRequest,
  AppSettings,
  AppSettingsPatch,
  CompactSessionRequest,
  CompactSessionResult,
  ContextSnapshot,
  CoworkSession,
  CoworkSessionSummary,
  CreateScheduleRequest,
  CreateSessionRequest,
  DecideApprovalRequest,
  DecideApprovalResult,
  DeleteModelProfileRequest,
  DispatchNextQueuedRequest,
  DispatchNextQueuedResult,
  EnqueueFollowUpRequest,
  EditAndResendRequest,
  ExecutionMode,
  ExportDataResult,
  ExportOutputRequest,
  FetchProfileModelsRequest,
  FetchProfileModelsResult,
  FolderMount,
  ForkSessionRequest,
  ForkSessionResult,
  GatewayStatus,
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
  NavigateBranchRequest,
  NavigateBranchResult,
  OpenConfigFileRequest,
  OpenExternalUrlRequest,
  OpenPathRequest,
  OutputArtifact,
  OutputPreview,
  PlatformInfo,
  PromoteQueuedToSteerRequest,
  PruneInactiveSessionsRequest,
  PruneInactiveSessionsResult,
  QueueMutationResult,
  ReadOutputPreviewRequest,
  RegenerateTurnRequest,
  ReloadMcpServerRequest,
  RemoveMcpServerRequest,
  RemoveQueuedRequest,
  RemoveUploadedFileRequest,
  ReorderQueueRequest,
  ResumeQueueRequest,
  SaveModelProfileRequest,
  ScheduleIdRequest,
  ScheduleItem,
  SelectFilesRequest,
  SelectFolderRequest,
  SendMessageRequest,
  WorkspaceDiffRequest,
  SessionIdRequest,
  SessionTreeSnapshot,
  SetExecutionModeRequest,
  SetPermissionModeRequest,
  SetSessionModelRequest,
  SetThinkingConfigRequest,
  SkillInfo,
  SteerMessageRequest,
  BackgroundTask,
  StopSubagentRequest,
  SshActiveContext,
  SshAuditEntry,
  SshBookmark,
  SshBookmarkIdRequest,
  SshBookmarkSaveInput,
  SshCloseLocalShellRequest,
  SshCommandHistoryItem,
  SshConfigSource,
  SshDiagnosisRequest,
  SshDiagnosisResult,
  SshDuplicateHostRequest,
  SshExportHostsRequest,
  SshExportHostsResult,
  SshGenerateKeyPairRequest,
  SshGroup,
  SshGroupDeleteRequest,
  SshGroupReorderRequest,
  SshGroupSaveInput,
  SshHostIdRequest,
  SshHostSaveInput,
  SshHostStateEvent,
  SshHostSummary,
  SshIdentityIdRequest,
  SshIdentitySaveInput,
  SshIdentitySummary,
  SshImportHostsRequest,
  SshImportHostsResult,
  SshIssueStreamLeaseRequest,
  SshKeyPairResult,
  SshKnownHost,
  SshListAuditLogsRequest,
  SshListBookmarksRequest,
  SshListCommandHistoryRequest,
  SshListProcessesRequest,
  SshListTunnelsRequest,
  SshLocalShellEvent,
  SshLocalShellInfo,
  SshOpenLocalShellRequest,
  SshOpenLocalShellResult,
  SshPingHostsRequest,
  SshPingHostsResult,
  SshProcessItem,
  SshQuickCommand,
  SshQuickCommandIdRequest,
  SshQuickCommandSaveInput,
  SshReestablishAllResult,
  SshRemoveKnownHostRequest,
  SshSftpChmodChownRequest,
  SshSftpControlTransferRequest,
  SshSftpControlTransferResult,
  SshSftpDeleteRequest,
  SshSftpEntry,
  SshSftpExtractRequest,
  SshSftpListRequest,
  SshSftpListResult,
  SshSftpListTransfersRequest,
  SshSftpMkdirRequest,
  SshSftpPrivilegeStatus,
  SshSftpReadFileRequest,
  SshSftpReadFileResult,
  SshSftpRenameRequest,
  SshSftpSetPrivilegeRequest,
  SshSftpStartCrossTransferRequest,
  SshSftpStartDownloadRequest,
  SshSftpStartUploadRequest,
  SshSftpStatRequest,
  SshSftpWriteFileRequest,
  SshSftpWriteFileResult,
  SshSignalProcessRequest,
  SshStreamLease,
  SshTestConnectionRequest,
  SshTestConnectionResult,
  SshTransferJob,
  SshTunnel,
  SshTunnelIdRequest,
  SshTunnelSaveInput,
  SshWriteLocalShellRequest,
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
  UpdateFolderMountModeRequest,
  UpdateQueuedRequest,
  UploadedFile,
  UploadFilesRequest,
  UploadPastedFileRequest,
  UsageSummary,
  VmConfigureRequest,
  VmRefreshProxyRequest,
  VmStatus,
} from "./schemas.js";

export interface DroppedFileLike {
  readonly name: string;
  readonly size?: number;
  readonly type?: string;
  readonly path?: string;
}

export interface AppUpdateState {
  status: "disabled" | "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "installing" | "error";
  currentVersion: string;
  version?: string;
  progress?: number;
  message?: string;
  platform: "win32" | "darwin" | "other";
}

export interface NavisPreloadApi {
  updates: {
    getState(): Promise<AppUpdateState>;
    check(): Promise<AppUpdateState>;
    download(): Promise<AppUpdateState>;
    install(): Promise<AppUpdateState>;
    onChanged(listener: (state: AppUpdateState) => void): () => void;
  };
  window: {
    minimize(): Promise<void>;
    maximize(): Promise<boolean>;
    close(): Promise<void>;
    isMaximized(): Promise<boolean>;
    getPlatformInfo(): Promise<PlatformInfo>;
    openPath(req: OpenPathRequest): Promise<{ ok: boolean; error?: string }>;
    openExternal(
      req: OpenExternalUrlRequest,
    ): Promise<{ ok: boolean; error?: string }>;
    selectFolder(req?: SelectFolderRequest): Promise<string | null>;
    selectFiles(req?: SelectFilesRequest): Promise<string[]>;
    /** Resolves an absolute filesystem path for a dropped DOM `File` via Electron `webUtils.getPathForFile`. */
    getPathForFile?: (file: DroppedFileLike) => string;
  };
  cowork: {
    onAgentRunsChanged?(listener:(sessionId:string)=>void):()=>void;
    managedTool(request: import("./agentRuns.js").ManagedToolRequest): Promise<import("./agentRuns.js").ManagedToolResult>;
    agentRuns(command: import("./agentRuns.js").AgentRunCommand): Promise<import("./agentRuns.js").AgentRunResponse>;
    listSessions(): Promise<CoworkSessionSummary[]>;
    createSession(req?: CreateSessionRequest): Promise<CoworkSession>;
    getSession(req: SessionIdRequest): Promise<CoworkSession | null>;
    renameSession(req: SessionIdRequest & { title: string }): Promise<void>;
    deleteSession(req: SessionIdRequest): Promise<{ ok: boolean }>;
    sendMessage(req: SendMessageRequest): Promise<{ ok: boolean }>;
    interruptSession(req: SessionIdRequest): Promise<{ ok: boolean }>;
    setModel(req: SetSessionModelRequest): Promise<CoworkSession>;
    setPermissionMode(req: SetPermissionModeRequest): Promise<CoworkSession>;
    setThinkingConfig(req: SetThinkingConfigRequest): Promise<CoworkSession>;
    setMemoryEnabled(req: import("./memory.js").SetSessionMemoryEnabledRequest): Promise<CoworkSession>;
    addFolderMount(req: AddFolderMountRequest): Promise<FolderMount>;
    updateFolderMountMode(req: UpdateFolderMountModeRequest): Promise<FolderMount>;
    uploadFiles(req: UploadFilesRequest): Promise<UploadedFile[]>;
    removeUploadedFile(
      req: RemoveUploadedFileRequest,
    ): Promise<{ ok: boolean }>;
    uploadPastedFile(req: UploadPastedFileRequest): Promise<UploadedFile>;
    regenerateTurn(req: RegenerateTurnRequest): Promise<{ ok: boolean; error?: string }>;
    editAndResend(req: EditAndResendRequest): Promise<{ ok: boolean; error?: string }>;
    steerMessage(
      req: SteerMessageRequest,
    ): Promise<{ ok: boolean; delivered?: boolean }>;
    listBackgroundTasks(req: { sessionId?: string }): Promise<BackgroundTask[]>;
    stopBackgroundTask(req: StopSubagentRequest): Promise<{ ok: boolean }>;
    stopSubagent(req: StopSubagentRequest): Promise<{ ok: boolean }>;
    workspaceDiff(req: WorkspaceDiffRequest): Promise<string>;
    listOutputs(req: SessionIdRequest): Promise<OutputArtifact[]>;
    readOutputPreview(req: ReadOutputPreviewRequest): Promise<OutputPreview>;
    exportOutput(
      req: ExportOutputRequest,
    ): Promise<{ ok: boolean; exportedPath?: string; cancelled?: boolean }>;
    searchTranscripts(
      req: TranscriptSearchRequest,
    ): Promise<TranscriptSearchHit[]>;
    compactSession(req: CompactSessionRequest): Promise<CompactSessionResult>;
    enqueueFollowUp(req: EnqueueFollowUpRequest): Promise<QueueMutationResult>;
    dispatchNextQueued(
      req: DispatchNextQueuedRequest,
    ): Promise<DispatchNextQueuedResult>;
    reorderQueue(req: ReorderQueueRequest): Promise<QueueMutationResult>;
    updateQueued(req: UpdateQueuedRequest): Promise<QueueMutationResult>;
    promoteQueuedToSteer(
      req: PromoteQueuedToSteerRequest,
    ): Promise<QueueMutationResult>;
    resumeQueue(req: ResumeQueueRequest): Promise<QueueMutationResult>;
    removeQueued(req: RemoveQueuedRequest): Promise<QueueMutationResult>;
    getContextSnapshot(req: SessionIdRequest): Promise<ContextSnapshot>;
    getSessionTree(req: SessionIdRequest): Promise<SessionTreeSnapshot>;
    navigateBranch(req: NavigateBranchRequest): Promise<NavigateBranchResult>;
    forkSession(req: ForkSessionRequest): Promise<ForkSessionResult>;
    onEvent(listener: (event: CoworkEvent) => void): () => void;
  };
  approval: {
    listPending(): Promise<ListPendingApprovalsResponse>;
    decide(req: DecideApprovalRequest): Promise<DecideApprovalResult>;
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
    getGatewayStatus(): Promise<GatewayStatus>;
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
  library: import("./library.js").LibraryApi;
  memory: import("./memory.js").MemoryApi;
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
  ssh: {
    /** Lists saved and `~/.ssh/config`-discovered hosts (never returns plaintext secrets). */
    listHosts(): Promise<SshHostSummary[]>;
    /** Creates or updates a managed SSH host; secrets are encrypted in the OS-backed vault. */
    saveHost(req: SshHostSaveInput): Promise<SshHostSummary>;
    /** Soft-deletes a managed SSH host by ID. */
    deleteHost(req: SshHostIdRequest): Promise<{ ok: boolean }>;
    /** Clones an existing SSH host configuration without exposing plaintext secrets. */
    duplicateHost(req: SshDuplicateHostRequest): Promise<SshHostSummary>;
    /** Probes SSH reachability and authentication for a saved host or unsaved draft. */
    testConnection(
      req: SshTestConnectionRequest,
    ): Promise<SshTestConnectionResult>;
    /** Concurrently measures TCP latency across hosts. */
    pingHosts(req?: SshPingHostsRequest): Promise<SshPingHostsResult>;
    /** Lists nested SSH host folder groups. */
    listGroups(): Promise<SshGroup[]>;
    /** Creates or updates an SSH host folder group. */
    saveGroup(req: SshGroupSaveInput): Promise<SshGroup>;
    /** Deletes an SSH host folder group. */
    deleteGroup(req: SshGroupDeleteRequest): Promise<{ ok: boolean }>;
    /** Persists drag-and-drop folder hierarchy and sort order. */
    reorderGroups(req: SshGroupReorderRequest): Promise<SshGroup[]>;
    /** Lists reusable SSH identities (never returns plaintext secrets). */
    listIdentities(): Promise<SshIdentitySummary[]>;
    /** Creates or updates a reusable SSH identity. */
    saveIdentity(req: SshIdentitySaveInput): Promise<SshIdentitySummary>;
    /** Deletes a reusable SSH identity. */
    deleteIdentity(req: SshIdentityIdRequest): Promise<{ ok: boolean }>;
    /** Generates an Ed25519 or RSA-4096 keypair, sealing the private key directly into the vault. */
    generateKeyPair(req: SshGenerateKeyPairRequest): Promise<SshKeyPairResult>;
    /** Lists trusted `known_hosts` host-key fingerprints. */
    listKnownHosts(): Promise<SshKnownHost[]>;
    /** Removes a trusted `known_hosts` entry by `host:port`. */
    removeKnownHost(req: SshRemoveKnownHostRequest): Promise<{ ok: boolean }>;
    /** Lists monitored `~/.ssh/config` and `Include` discovery sources. */
    listSshConfigSources(): Promise<SshConfigSource[]>;
    /** Forces an immediate rescan of all `~/.ssh/config` sources. */
    rescanSshConfig(): Promise<SshHostSummary[]>;
    /** Imports hosts from OpenSSH config text or JSON payload. */
    importHosts(req: SshImportHostsRequest): Promise<SshImportHostsResult>;
    /** Exports hosts as redacted OpenSSH config or JSON (never includes plaintext secrets). */
    exportHosts(req?: SshExportHostsRequest): Promise<SshExportHostsResult>;
    /** Issues a 15-minute single-use `/ws/ssh` stream lease (never exposes daemon master token). */
    issueStreamLease(req?: SshIssueStreamLeaseRequest): Promise<SshStreamLease>;
    /** Explicitly disconnects active pooled SSH sessions for a host. */
    disconnectHost(req: SshHostIdRequest): Promise<{ ok: boolean }>;
    /** Re-establishes active SSH connections and tunnels after OS sleep or network recovery. */
    reestablishAll(): Promise<SshReestablishAllResult>;
    /** Lists directory entries over SFTP. */
    sftpList(req: SshSftpListRequest): Promise<SshSftpListResult>;
    /** Retrieves SFTP metadata for a single remote path. */
    sftpStat(req: SshSftpStatRequest): Promise<SshSftpEntry>;
    /** Creates a remote directory over SFTP. */
    sftpMkdir(
      req: SshSftpMkdirRequest,
    ): Promise<{ ok: boolean; path: string }>;
    /** Renames or moves a remote file or directory over SFTP. */
    sftpRename(req: SshSftpRenameRequest): Promise<{ ok: boolean }>;
    /** Deletes one or more remote files or directories over SFTP. */
    sftpDelete(
      req: SshSftpDeleteRequest,
    ): Promise<{ ok: boolean; deletedCount: number }>;
    /** Updates POSIX permissions and/or ownership (`chmod`/`chown`) on a remote path. */
    sftpChmodChown(req: SshSftpChmodChownRequest): Promise<{ ok: boolean }>;
    /** Reads a remote text/config file (up to 10 MiB) for inline Monaco editing. */
    sftpReadFile(req: SshSftpReadFileRequest): Promise<SshSftpReadFileResult>;
    /** Atomically writes a remote file via temp staging and `posix-rename@openssh.com`. */
    sftpWriteFile(
      req: SshSftpWriteFileRequest,
    ): Promise<SshSftpWriteFileResult>;
    /** Extracts a remote archive on the target host. */
    sftpExtract(
      req: SshSftpExtractRequest,
    ): Promise<{ ok: boolean; targetDir: string }>;
    /** Enables or disables UID=0 verified `sudo sftp-server` elevation for a host. */
    sftpSetPrivilege(
      req: SshSftpSetPrivilegeRequest,
    ): Promise<SshSftpPrivilegeStatus>;
    /** Starts an SFTP file or streaming `tar` archive upload job. */
    sftpStartUpload(req: SshSftpStartUploadRequest): Promise<SshTransferJob>;
    /** Starts an SFTP file or streaming `tar` archive download job. */
    sftpStartDownload(
      req: SshSftpStartDownloadRequest,
    ): Promise<SshTransferJob>;
    /** Starts a direct server-to-server SFTP copy job without staging on host disk. */
    sftpStartCrossTransfer(
      req: SshSftpStartCrossTransferRequest,
    ): Promise<SshTransferJob>;
    /** Pauses, resumes, cancels, retries, or removes a transfer job. */
    sftpControlTransfer(
      req: SshSftpControlTransferRequest,
    ): Promise<SshSftpControlTransferResult>;
    /** Lists persisted and active SFTP transfer jobs. */
    sftpListTransfers(
      req?: SshSftpListTransfersRequest,
    ): Promise<SshTransferJob[]>;
    /** Lists all remote host processes for the Process Manager modal. */
    listProcesses(req: SshListProcessesRequest): Promise<SshProcessItem[]>;
    /** Sends a POSIX signal to a remote process (PID <= 1 is rejected). */
    signalProcess(req: SshSignalProcessRequest): Promise<{ ok: boolean }>;
    /** Lists configured SSH port-forwarding tunnels (`-L`/`-R`/`-D`). */
    listTunnels(req?: SshListTunnelsRequest): Promise<SshTunnel[]>;
    /** Creates or updates an SSH tunnel rule. */
    saveTunnel(req: SshTunnelSaveInput): Promise<SshTunnel>;
    /** Deletes an SSH tunnel rule. */
    deleteTunnel(req: SshTunnelIdRequest): Promise<{ ok: boolean }>;
    /** Starts an SSH tunnel listener. */
    startTunnel(req: SshTunnelIdRequest): Promise<SshTunnel>;
    /** Stops a running SSH tunnel listener. */
    stopTunnel(req: SshTunnelIdRequest): Promise<SshTunnel>;
    /** Lists parameterized quick commands. */
    listQuickCommands(): Promise<SshQuickCommand[]>;
    /** Creates or updates a parameterized quick command. */
    saveQuickCommand(req: SshQuickCommandSaveInput): Promise<SshQuickCommand>;
    /** Deletes a quick command. */
    deleteQuickCommand(
      req: SshQuickCommandIdRequest,
    ): Promise<{ ok: boolean }>;
    /** Lists SFTP directory bookmarks (global or host-scoped). */
    listBookmarks(req?: SshListBookmarksRequest): Promise<SshBookmark[]>;
    /** Creates or updates an SFTP directory bookmark. */
    saveBookmark(req: SshBookmarkSaveInput): Promise<SshBookmark>;
    /** Deletes an SFTP directory bookmark. */
    deleteBookmark(req: SshBookmarkIdRequest): Promise<{ ok: boolean }>;
    /** Queries structured OSC 633 / terminal command history. */
    listCommandHistory(
      req?: SshListCommandHistoryRequest,
    ): Promise<SshCommandHistoryItem[]>;
    /** Lists unified SSH UI and MCP audit log entries. */
    listAuditLogs(req?: SshListAuditLogsRequest): Promise<SshAuditEntry[]>;
    /** Syncs the active SSH host/CWD/file context to Cowork for AI awareness. */
    syncCoworkContext(req: SshActiveContext): Promise<{ ok: boolean }>;
    /** Opens or sends an SSH failure/selection/metric alert to Cowork AI diagnosis. */
    sendToCoworkDiagnosis(
      req: SshDiagnosisRequest,
    ): Promise<SshDiagnosisResult>;
    /** Subscribes to low-frequency host, tunnel, vault, and `~/.ssh/config` state events. */
    onHostStateChanged(
      listener: (event: SshHostStateEvent) => void,
    ): () => void;
    /** Lists allowlisted host local shells (`pwsh`, `powershell`, `cmd`, `wsl`, `zsh`, `bash`, `sh`). */
    listLocalShells(): Promise<SshLocalShellInfo[]>;
    /** Opens an isolated local shell session inside the Utility Process PTY worker. */
    openLocalShell(
      req?: SshOpenLocalShellRequest,
    ): Promise<SshOpenLocalShellResult>;
    /** Writes Base64-encoded UTF-8 input bytes to a running local shell session. */
    writeLocalShell(req: SshWriteLocalShellRequest): Promise<{ ok: boolean }>;
    /** Closes a running local shell session and terminates its child process tree. */
    closeLocalShell(req: SshCloseLocalShellRequest): Promise<{ ok: boolean }>;
    /** Subscribes to stdout/stderr data, exit, and error events from local shell sessions. */
    onLocalShellEvent(listener: (event: SshLocalShellEvent) => void): () => void;
  };
}

export type NavisDesktopApi = NavisPreloadApi;

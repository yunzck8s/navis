import type { CoworkEvent } from "./events.js";
import type {
  AddFolderMountRequest,
  AddMcpServerRequest,
  AgentModelConfig,
  AnswerDialogRequest,
  ApprovalDecideRequest,
  AuthStatus,
  CoworkSession,
  CoworkSessionSummary,
  CreateScheduleRequest,
  CreateSessionRequest,
  DeleteModelProfileRequest,
  ExecutionMode,
  ExportOutputRequest,
  FetchProfileModelsRequest,
  FetchProfileModelsResult,
  FolderMount,
  ListPendingApprovalsResponse,
  McpServerConfig,
  ModelProfile,
  OpenPathRequest,
  OutputArtifact,
  OutputPreview,
  PlatformInfo,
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
}

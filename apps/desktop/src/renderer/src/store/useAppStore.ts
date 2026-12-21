import {
  type AddMcpServerRequest,
  AgentModelConfig,
  ApprovalDecision,
  type ApprovalResolvedOutcome,
  AppSettings,
  AppSettingsPatch,
  CompactSessionResult,
  type ContextSnapshot,
  CoworkEvent,
  CoworkSession,
  CoworkSessionSummary,
  CoworkSessionSummarySchema,
  CreateScheduleRequest,
  CreateSessionRequest,
  DEFAULT_APP_SETTINGS,
  type DecideApprovalRequest,
  FetchProfileModelsRequest,
  FetchProfileModelsResult,
  type ForkSessionResult,
  GatewayStatus,
  McpServerConfig,
  ModelProfile,
  MountMode,
  type NavigateBranchResult,
  normalizePermissionMode,
  OutputPreview,
  PendingApproval,
  PendingDialog,
  PermissionMode,
  PlatformInfo,
  type QueuedMessageItem,
  SaveModelProfileRequest,
  ScheduleItem,
  type SessionTreeSnapshot,
  SetExecutionModeRequest,
  SkillInfo,
  StorageBreakdown,
  StorageInfo,
  StorageMigrationProgress,
  StorageRelocateRequest,
  StorageRelocateResult,
  StorageResetRequest,
  TestModelProfileResult,
  ThemeMode,
  TimelineEntry,
  TranscriptSearchHit,
  UploadedFile,
  UsageSummary,
  VmStatus,
} from "@navis/ipc-contract";
import { uniqueImageName } from "../../../shared/imageAttachments";
import { resolveProfileModel } from "../../../shared/modelSelection";
import { fallbackTitle, isPlaceholderTitle } from "../../../shared/sessionTitle";
import { findPendingApprovalForResolution } from "../../../shared/approvalResolution";
import { create } from "zustand";
import { turnExpansionStore } from "../components/turnStatus/turnExpansionStore";
import {
  disposeSessionChat,
  forceSyncSessionChat,
  getSessionChat,
  markToolCallDenied,
  resetAllSessionChats,
  scheduleQueueDispatch,
} from "../lib/chat/sessionChatRegistry";
import { navisToast, TOAST_DURATION } from "../lib/feedback/toast";
import {
  formatCompactTokens,
  getConfiguredProfiles,
  getProfileDisplayName,
} from "../lib/modelConfig";
import { getNavisApi } from "../lib/navisClient";

export type NavView = "cowork" | "k8s" | "ssh" | "skills-mcp" | "schedules" | "memory";
export type SettingsTab =
  | "models"
  | "usage"
  | "agents"
  | "appearance"
  | "personalization"
  | "capabilities"
  | "notifications"
  | "privacy"
  | "cowork"
  | "customize"
  | "k8s"
  | "ssh"
  | "desktop"
  | "developer";
export type InspectorTab = "workspace" | "outputs" | "changes" | "tasks" | "context";
export type ThinkingEffort = "min" | "low" | "med" | "high" | "max";

export type QueuedDraftItem = QueuedMessageItem;

export interface SessionQueueState {
  steering: QueuedMessageItem[];
  followUp: QueuedMessageItem[];
  paused: boolean;
  pauseReason: string | null;
  unwinding: boolean;
  canResume: boolean;
}

export type StorePendingApproval = PendingApproval & {
  editedInput?: Record<string, unknown>;
  requiresReconfirm?: boolean;
  allowAlwaysAllowed?: boolean;
};

export interface ResolvedApprovalRecord {
  approvalId: string;
  sessionId: string;
  outcome: ApprovalResolvedOutcome;
  toolCallId?: string;
  invocationId?: string;
  reason?: string;
  edited?: boolean;
  originalInput?: Record<string, unknown>;
  editedInput?: Record<string, unknown>;
  resolvedAt: string;
}

export interface DecideApprovalOptions {
  action?: "approve" | "deny" | "reject" | "edit_and_approve" | "reconfirm";
  reason?: string;
  revision?: number;
  editedInput?: Record<string, unknown>;
  updatedInput?: Record<string, unknown>;
  confirmToken?: string;
}

export interface ToolDeltaState {
  toolCallId: string;
  toolName?: string;
  stdout: string;
  stderr: string;
  output: string;
  page?: number;
  totalPages?: number;
  pageRange?: string;
  phase?: string;
  updatedAt: string;
}

export interface ActivatedSkillRecord {
  skillName: string;
  skillPath: string;
  skillId?: string;
  toolCallId?: string;
  source?: string;
  timestamp: string;
}

export interface CompactionState {
  phase: "started" | "completed" | "failed";
  reason?: "manual" | "threshold" | "overflow";
  tokensBefore?: number;
  tokensAfter?: number;
  summary?: string;
  error?: string;
  updatedAt: string;
}

export interface ForkOriginInfo {
  sourceSessionId: string;
  sourceTitle: string;
}

export function createEmptyQueueState(): SessionQueueState {
  return {
    steering: [],
    followUp: [],
    paused: false,
    pauseReason: null,
    unwinding: false,
    canResume: true,
  };
}

function computeAllowAlwaysAllowed(approval: StorePendingApproval): boolean {
  if (approval.riskLevel === "destructive") return false;
  if (approval.isProdTarget) return false;
  if (approval.requiresReconfirmation || approval.requiresReconfirm) return false;
  if (approval.originalInput !== undefined || approval.editedInput !== undefined) {
    return false;
  }
  return true;
}

function readStoredTheme(): ThemeMode {
  try {
    const val = window.localStorage?.getItem("navis.theme");
    if (val === "light" || val === "dark" || val === "system") return val;
  } catch {
    // ignore storage errors
  }
  return "dark";
}

function writeStoredTheme(theme: ThemeMode): void {
  try {
    window.localStorage?.setItem("navis.theme", theme);
  } catch {
    // ignore storage errors
  }
}

function readStoredPermissionMode(): PermissionMode {
  try {
    const val = window.localStorage?.getItem("navis.defaultPermissionMode");
    if (val) return normalizePermissionMode(val);
  } catch {
    // ignore
  }
  return "auto";
}

function writeStoredPermissionMode(mode: PermissionMode): void {
  try {
    window.localStorage?.setItem("navis.defaultPermissionMode", mode);
  } catch {
    // ignore
  }
}

function readStoredThinkingEnabled(): boolean {
  try {
    const val = window.localStorage?.getItem("navis.thinkingEnabled");
    if (val === "false") return false;
  } catch {
    // ignore
  }
  return true;
}

function writeStoredThinkingEnabled(enabled: boolean): void {
  try {
    window.localStorage?.setItem("navis.thinkingEnabled", String(enabled));
  } catch {
    // ignore
  }
}

function readStoredThinkingEffort(): ThinkingEffort {
  try {
    const val = window.localStorage?.getItem("navis.thinkingEffort");
    if (
      val === "min" ||
      val === "low" ||
      val === "med" ||
      val === "high" ||
      val === "max"
    ) {
      return val;
    }
  } catch {
    // ignore
  }
  return "high";
}

function writeStoredThinkingEffort(effort: ThinkingEffort): void {
  try {
    window.localStorage?.setItem("navis.thinkingEffort", effort);
  } catch {
    // ignore
  }
}

function joinHostPath(baseDir: string, ...segments: string[]): string {
  const sep = baseDir.includes("\\") ? "\\" : "/";
  const trimmedBase = baseDir.replace(/[\\/]+$/, "");
  const cleaned = segments
    .flatMap((s) => s.split(/[\\/]+/))
    .filter(Boolean);
  return [trimmedBase, ...cleaned].join(sep);
}

type DraftUpload = UploadedFile & ({ path: string } | { dataBase64: string });
type DraftSession = Omit<CoworkSession, "uploads"> & { key: string; uploads: DraftUpload[] };

function emptyDraft(permissionMode: PermissionMode): DraftSession {
  return {
    key: crypto.randomUUID(),
    id: "", title: "新任务", createdAt: "", updatedAt: "",
    profileId: "", model: "", permissionMode, executionMode: "local",
    mountCount: 0, outputCount: 0, workspaceDir: "", status: "idle",
    mounts: [], uploads: [], outputs: [], timeline: [], pendingApprovals: 0,
  };
}

interface AppState {
  draftSession: DraftSession;
  sendingDraft: boolean;
  unreadSessions: Record<string, boolean>;
  backgroundSessions: Set<string>;
  startNewTask(): void;
  initialized: boolean;
  activeView: NavView;
  theme: ThemeMode;
  appSettings: AppSettings;
  storageInfo: StorageInfo | null;
  storageBreakdown: StorageBreakdown | null;
  storageLoading: boolean;
  storageMigrationProgress: StorageMigrationProgress | null;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  memoryDrawerOpen: boolean;
  commandPaletteOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  settingsPrewarmedAt: number;
  defaultPermissionMode: PermissionMode;
  thinkingEnabled: boolean;
  thinkingEffort: ThinkingEffort;
  isMaximized: boolean;
  platformInfo: PlatformInfo | null;

  sessions: CoworkSessionSummary[];
  activeSessionId: string | null;
  activeSession: CoworkSession | null;
  pendingApprovals: StorePendingApproval[];
  submittingApprovalIds: Record<string, boolean>;
  resolvedApprovalsById: Record<string, ResolvedApprovalRecord>;
  pendingDialogs: PendingDialog[];
  queueBySession: Record<string, SessionQueueState>;
  sessionTreeBySession: Record<string, SessionTreeSnapshot>;
  contextSnapshotBySession: Record<string, ContextSnapshot>;
  compactionBySession: Record<string, CompactionState>;
  activatedSkillsBySession: Record<string, ActivatedSkillRecord[]>;
  toolDeltasByToolId: Record<string, ToolDeltaState>;
  forkOriginBySession: Record<string, ForkOriginInfo>;

  profiles: ModelProfile[];
  gatewayStatus: GatewayStatus | null;
  agentModelConfig: AgentModelConfig;
  usageSummary: UsageSummary | null;
  vmStatus: VmStatus | null;
  skills: SkillInfo[];
  mcpServers: McpServerConfig[];
  schedules: ScheduleItem[];

  previewArtifact: OutputPreview | null;
  previewModalOpen: boolean;
  searchQuery: string;
  searchHits: TranscriptSearchHit[];
  toastMessage: string | null;

  setActiveView(view: NavView): void;
  setTheme(theme: ThemeMode): void;
  toggleTheme(): void;
  loadAppSettings(): Promise<void>;
  updateAppSettings(patch: AppSettingsPatch): Promise<AppSettings>;
  resetAppShortcuts(): Promise<AppSettings>;
  refreshStorageInfo(): Promise<void>;
  refreshStorageBreakdown(): Promise<void>;
  relocateStorage(req: StorageRelocateRequest): Promise<StorageRelocateResult>;
  resetStorageToDefault(
    req?: StorageResetRequest,
  ): Promise<StorageRelocateResult>;
  setStorageMigrationProgress(progress: StorageMigrationProgress | null): void;
  toggleSidebar(): void;
  setSidebarOpen(open: boolean): void;
  toggleInspector(): void;
  setInspectorOpen(open: boolean): void;
  setInspectorTab(tab: InspectorTab): void;
  setMemoryDrawerOpen(open: boolean): void;
  setSessionMemoryEnabled(sessionId: string, enabled: boolean): Promise<void>;
  openCommandPalette(): void;
  closeCommandPalette(): void;
  toggleCommandPalette(): void;
  openSettings(tab?: SettingsTab): void;
  closeSettings(): void;
  setSettingsTab(tab: SettingsTab): void;
  prewarmSettings(): void;
  setDefaultPermissionMode(mode: PermissionMode): void;
  setThinkingEnabled(enabled: boolean): void;
  setThinkingEffort(effort: ThinkingEffort): void;
  clearToast(): void;
  showToast(msg: string): void;
  closePreview(): void;
  setPreviewModalOpen(open: boolean): void;

  bootstrap(): Promise<void>;
  refreshSessions(): Promise<void>;
  selectSession(sessionId: string): Promise<void>;
  createSession(req?: CreateSessionRequest): Promise<CoworkSession | null>;
  deleteSession(sessionId: string): Promise<void>;
  queuedBySession: Record<string, QueuedDraftItem[]>;
  updateQueue(
    sessionId: string,
    update: (items: QueuedDraftItem[]) => QueuedDraftItem[],
  ): void;
  enqueueFollowUp(
    sessionId: string,
    item: { id?: string; text: string; attachments?: string[] },
  ): Promise<boolean>;
  dispatchNextQueued(
    sessionId: string,
    expectedItemId?: string,
    turnId?: string,
  ): Promise<boolean>;
  reorderQueue(sessionId: string, orderedIds: string[]): Promise<boolean>;
  updateQueued(
    sessionId: string,
    itemId: string,
    text: string,
    attachments?: string[],
  ): Promise<boolean>;
  promoteQueuedToSteer(sessionId: string, itemId: string): Promise<boolean>;
  resumeQueue(sessionId: string): Promise<boolean>;
  removeQueued(sessionId: string, itemId: string): Promise<boolean>;
  refreshSessionTree(sessionId?: string): Promise<SessionTreeSnapshot | null>;
  navigateBranch(
    sessionId: string,
    targetEntryId: string,
  ): Promise<NavigateBranchResult>;
  forkSession(
    sessionId: string,
    fromEntryId: string,
    title?: string,
  ): Promise<ForkSessionResult>;
  refreshContextSnapshot(sessionId?: string): Promise<ContextSnapshot | null>;
  prepareSessionForSend(
    text: string,
    attachments?: string[],
  ): Promise<CoworkSession | null>;
  sendMessage(text: string, attachments?: string[]): Promise<void>;
  interruptActiveSession(): Promise<void>;
  compactSession(
    sessionId?: string,
    customInstructions?: string,
  ): Promise<CompactSessionResult | null>;
  setSessionModel(profileId: string, model?: string): Promise<void>;
  setSessionPermissionMode(mode: PermissionMode): Promise<void>;
  addFolderMount(hostPath?: string, mode?: MountMode): Promise<void>;
  updateFolderMountMode(mountId: string, mode: MountMode): Promise<void>;
  uploadFiles(filePaths?: string[]): Promise<void>;
  removeUploadedFile(sessionId: string, filename: string): Promise<boolean>;
  uploadPastedFile(
    sessionId: string,
    name: string,
    mimeType: string,
    dataBase64: string,
  ): Promise<UploadedFile | null>;
  steerMessage(
    sessionId: string,
    text: string,
    attachments?: string[],
    interrupt?: boolean,
  ): Promise<boolean>;
  stopSubagent(sessionId: string, taskId: string): Promise<void>;
  openArtifactPreview(relativePath: string, openModal?: boolean): Promise<void>;
  exportArtifact(relativePath: string): Promise<void>;
  revealPath(targetPath: string): Promise<void>;
  revealOutputArtifact(relativePath: string): Promise<void>;
  searchTranscripts(query: string): Promise<void>;

  decideApproval(
    approvalId: string,
    decision: ApprovalDecision,
    reasonOrOptions?: string | DecideApprovalOptions,
    updatedInput?: Record<string, unknown>,
  ): Promise<void>;
  answerDialog(
    dialogId: string,
    answer: {
      selectedValues?: string[];
      customText?: string;
      cancelled?: boolean;
    },
  ): Promise<void>;

  refreshModelsAndAuth(): Promise<void>;
  saveModelProfile(req: SaveModelProfileRequest): Promise<ModelProfile>;
  deleteModelProfile(id: string): Promise<void>;
  testModelProfile(id: string): Promise<TestModelProfileResult>;
  fetchProfileModels(
    req: FetchProfileModelsRequest,
  ): Promise<FetchProfileModelsResult>;
  saveAgentModelConfig(config: AgentModelConfig): Promise<AgentModelConfig>;

  refreshVmStatus(): Promise<void>;
  startVm(): Promise<void>;
  stopVm(): Promise<void>;
  setExecutionMode(req: SetExecutionModeRequest): Promise<void>;

  toggleSkill(skillId: string, enabled: boolean): Promise<void>;
  addMcpServer(req: AddMcpServerRequest): Promise<void>;
  removeMcpServer(serverId: string): Promise<void>;
  toggleMcpServer(serverId: string, enabled: boolean): Promise<void>;
  reloadMcpServer(serverId: string): Promise<void>;

  createSchedule(req: CreateScheduleRequest): Promise<void>;
  toggleSchedule(scheduleId: string, enabled: boolean): Promise<void>;
  deleteSchedule(scheduleId: string): Promise<void>;
  runScheduleNow(scheduleId: string): Promise<void>;

  applyCoworkEvent(event: CoworkEvent): void;
}

function finalizeTimelineStreaming(
  entries: TimelineEntry[],
  endTimestamp: string,
): TimelineEntry[] {
  const endMs = Date.parse(endTimestamp);
  let changed = false;
  const out = entries.map((e) => {
    if (e.kind === "thinking" && e.streaming) {
      changed = true;
      let durationMs = e.durationMs;
      if (durationMs === undefined) {
        const startMs = Date.parse(e.startedAt ?? e.timestamp);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
          durationMs = endMs - startMs;
        }
      }
      return { ...e, streaming: false, ...(durationMs !== undefined ? { durationMs } : {}) };
    }
    if (e.kind === "text" && e.streaming) {
      changed = true;
      return { ...e, streaming: false };
    }
    return e;
  });
  return changed ? out : entries;
}

function foldTimeline(
  timeline: TimelineEntry[],
  event: CoworkEvent,
): TimelineEntry[] {
  const next = [...timeline];
  const last = next[next.length - 1];

  switch (event.type) {
    case "session.init":
      return [
        ...next,
        {
          id: `init-${Date.now()}-${Math.random()}`,
          kind: "session_init",
          engine: event.engine,
          provider: event.provider,
          model: event.model,
          mcpStatus: event.mcpStatus,
          timestamp: event.timestamp,
        },
      ];
    case "text.delta": {
      if (last && last.kind === "text") {
        next[next.length - 1] = {
          ...last,
          text: last.text + event.delta,
          streaming: true,
        };
        return next;
      }
      const finalized = finalizeTimelineStreaming(next, event.timestamp);
      return [
        ...finalized,
        {
          id: `txt-${Date.now()}-${Math.random()}`,
          kind: "text",
          text: event.delta,
          streaming: true,
          timestamp: event.timestamp,
        },
      ];
    }
    case "thinking.delta":
      if (last && last.kind === "thinking") {
        next[next.length - 1] = {
          ...last,
          text: last.text + event.delta,
          streaming: true,
        };
        return next;
      }
      return [
        ...next,
        {
          id: `thk-${Date.now()}-${Math.random()}`,
          kind: "thinking",
          text: event.delta,
          streaming: true,
          startedAt: event.timestamp,
          timestamp: event.timestamp,
        },
      ];
    case "tool.call":
      return [
        ...finalizeTimelineStreaming(next, event.timestamp),
        {
          id: `tl-${event.toolId}`,
          kind: "tool",
          toolId: event.toolId,
          toolName: event.toolName,
          input: event.input,
          status: "running",
          timestamp: event.timestamp,
        },
      ];
    case "tool.result":
      return next.map((e) =>
        e.kind === "tool" && e.toolId === event.toolId
          ? {
              ...e,
              output: event.output,
              isError: event.isError,
              status:
                e.status === "denied"
                  ? "denied"
                  : event.isError
                    ? "error"
                    : "done",
            }
          : e,
      );
    case "approval.requested": {
      let targetIdx = -1;
      if (event.approval.toolCallId) {
        for (let i = next.length - 1; i >= 0; i--) {
          const entry = next[i];
          if (
            entry.kind === "tool" &&
            entry.toolId === event.approval.toolCallId &&
            entry.status === "running"
          ) {
            targetIdx = i;
            break;
          }
        }
      }
      if (targetIdx === -1) {
        for (let i = next.length - 1; i >= 0; i--) {
          const entry = next[i];
          if (entry.kind === "tool" && entry.status === "running") {
            if (entry.toolName === event.approval.toolName) {
              targetIdx = i;
              break;
            }
            if (targetIdx === -1) {
              targetIdx = i;
            }
          }
        }
      }
      if (targetIdx === -1) return next;
      const targetEntry = next[targetIdx];
      if (targetEntry && targetEntry.kind === "tool") {
        next[targetIdx] = {
          ...targetEntry,
          status: "awaiting_approval",
        };
      }
      return next;
    }
    case "subagent.started":
      return [
        ...next,
        {
          id: `sub-${event.taskId}`,
          kind: "subagent",
          taskId: event.taskId,
          title: event.title,
          description: event.description,
          role: event.role,
          provider: event.provider,
          model: event.model,
          effort: event.effort,
          parentToolCallId: event.parentToolCallId,
          startedAt: event.timestamp,
          status: "running",
          progress: [],
          steps: [],
          toolCount: 0,
          timestamp: event.timestamp,
        },
      ];
    case "subagent.progress":
      return next.map((e) => {
        if (e.kind !== "subagent" || e.taskId !== event.taskId) return e;
        const prevSteps = (e.steps ?? []).map((st) =>
          st.status === "running" ? { ...st, status: "done" as const } : st,
        );
        const nextSteps = [
          ...prevSteps,
          {
            id: `step-${prevSteps.length + 1}`,
            tool: event.tool || "Step",
            arg: event.arg || event.message,
            status: event.stepStatus ?? ("running" as const),
            summary: event.message,
            timestamp: event.timestamp,
          },
        ];
        return {
          ...e,
          progress: [...e.progress, event.message],
          steps: nextSteps,
          toolCount:
            event.toolCount ?? Math.max(e.toolCount ?? 0, nextSteps.length),
          tokens: event.tokens ?? e.tokens,
        };
      });
    case "subagent.done":
      return next.map((e) => {
        if (e.kind !== "subagent" || e.taskId !== event.taskId) return e;
        const elapsed =
          event.durationMs !== undefined
            ? event.durationMs
            : e.startedAt
              ? Math.max(
                  0,
                  Date.parse(event.timestamp) - Date.parse(e.startedAt),
                )
              : e.durationMs;
        return {
          ...e,
          status: event.status,
          summary: event.summary ?? e.summary,
          steps: e.steps?.map((st) =>
            st.status === "running"
              ? {
                  ...st,
                  status: event.status,
                }
              : st,
          ),
          durationMs: elapsed,
          toolCount: event.toolCount ?? e.toolCount,
          tokens: event.tokens ?? e.tokens,
          costUsd: event.costUsd ?? e.costUsd,
          truncated:
            event.truncated ??
            (event.status === "truncated" ? true : e.truncated),
          incomplete:
            event.incomplete ??
            (event.status === "truncated" ? true : e.incomplete),
          stopReason: event.stopReason ?? e.stopReason,
        };
      });
    case "approval.resolved": {
      if (!event.toolCallId) return next;
      return next.map((e) => {
        if (e.kind !== "tool" || e.toolId !== event.toolCallId) return e;
        if (event.outcome === "rejected") {
          return { ...e, status: "denied" as const };
        }
        if (event.outcome === "approved") {
          return {
            ...e,
            ...(event.editedInput !== undefined
              ? { input: event.editedInput }
              : {}),
            status:
              e.status === "awaiting_approval" ? ("running" as const) : e.status,
          };
        }
        if (
          event.outcome === "cancelled" ||
          event.outcome === "timed_out"
        ) {
          return e.status === "awaiting_approval"
            ? {
                ...e,
                status: "error" as const,
                isError: true,
                ...(event.reason ? { output: event.reason } : {}),
              }
            : e;
        }
        return e;
      });
    }
    case "queue.started":
    case "user.steered":
      return [
        ...next,
        {
          id: event.entryId,
          kind: "user",
          text: event.text,
          attachments: event.attachments,
          timestamp: event.timestamp,
        },
      ];
    case "source.added":
      return [
        ...next,
        {
          id: `src-${Date.now()}-${Math.random()}`,
          kind: "source",
          sourceId: event.sourceId,
          sourceType: event.sourceType,
          url: event.url,
          title: event.title,
          mediaType: event.mediaType,
          filename: event.filename,
          timestamp: event.timestamp,
        },
      ];
    case "turn.done":
      return [
        ...finalizeTimelineStreaming(next, event.timestamp),
        {
          id: `done-${Date.now()}-${Math.random()}`,
          kind: "turn_done",
          ...(event.turnId ? { turnId: event.turnId } : {}),
          ...(event.status ? { status: event.status } : {}),
          ...(event.error ? { error: event.error } : {}),
          durationMs: event.durationMs,
          costUsd: event.costUsd,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          ...(event.reasoningTokens !== undefined
            ? { reasoningTokens: event.reasoningTokens }
            : {}),
          ...(event.cacheReadTokens !== undefined
            ? { cacheReadTokens: event.cacheReadTokens }
            : {}),
          ...(event.cacheWriteTokens !== undefined
            ? { cacheWriteTokens: event.cacheWriteTokens }
            : {}),
          ...(event.contextWindow !== undefined
            ? { contextWindow: event.contextWindow }
            : {}),
          ...(event.model ? { model: event.model } : {}),
          isError: event.isError,
          timestamp: event.timestamp,
        },
      ];
    case "error":
      return [
        ...finalizeTimelineStreaming(next, event.timestamp),
        {
          id: `err-${Date.now()}-${Math.random()}`,
          kind: "error",
          message: event.message,
          code: event.code,
          timestamp: event.timestamp,
        },
      ];
    default:
      return next;
  }
}

let selectionVersion = 0;
let lastBridgedToastId: string | number | null = null;

type InferredToastTone = "error" | "success" | "micro" | "info";

function inferToastTone(msg: string): InferredToastTone {
  if (/失败|错误|error|failed/i.test(msg)) return "error";
  if (/已复制|路径已复制/.test(msg)) return "micro";
  if (/成功|已保存|已完成|已导出|已迁移|已恢复|已创建|已删除|已添加|已移除|已上传|已切换|已更新/.test(msg)) {
    return "success";
  }
  return "info";
}

async function safeIpcCall<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

export function optimisticTurnState(
  session: CoworkSession,
  entry: Extract<TimelineEntry, { kind: "user" }>,
  sessions: CoworkSessionSummary[],
) {
  const firstUserMessage = !session.timeline.some((item) => item.kind === "user");
  const activeSession: CoworkSession = {
    ...session,
    title: firstUserMessage && isPlaceholderTitle(session.title)
      ? fallbackTitle(entry.text, entry.attachments)
      : session.title,
    updatedAt: entry.timestamp,
    status: "running",
    timeline: [...session.timeline, entry],
  };
  return {
    activeSession,
    sessions: [
      CoworkSessionSummarySchema.parse(activeSession),
      ...sessions.filter((item) => item.id !== session.id),
    ],
  };
}

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  draftSession: emptyDraft(readStoredPermissionMode()),
  sendingDraft: false,
  unreadSessions: {},
  backgroundSessions: new Set(),
  startNewTask() {
    selectionVersion++;
    set({
      activeSession: null, activeSessionId: null, activeView: "cowork",
      draftSession: emptyDraft(get().defaultPermissionMode),
      inspectorOpen: false, inspectorTab: "workspace",
      previewArtifact: null, previewModalOpen: false, commandPaletteOpen: false,
    });
  },
  activeView: "cowork",
  theme: readStoredTheme(),
  appSettings: { ...DEFAULT_APP_SETTINGS, theme: readStoredTheme() },
  storageInfo: null,
  storageBreakdown: null,
  storageLoading: false,
  storageMigrationProgress: null,
  sidebarOpen: true,
  inspectorOpen: false,
  inspectorTab: "workspace",
  memoryDrawerOpen: false,
  commandPaletteOpen: false,
  settingsOpen: false,
  settingsTab: "models",
  settingsPrewarmedAt: 0,
  defaultPermissionMode: readStoredPermissionMode(),
  thinkingEnabled: readStoredThinkingEnabled(),
  thinkingEffort: readStoredThinkingEffort(),
  isMaximized: false,
  platformInfo: null,

  sessions: [],
  queuedBySession: {},
  queueBySession: {},
  sessionTreeBySession: {},
  contextSnapshotBySession: {},
  compactionBySession: {},
  activatedSkillsBySession: {},
  toolDeltasByToolId: {},
  forkOriginBySession: {},
  activeSessionId: null,
  activeSession: null,
  pendingApprovals: [],
  submittingApprovalIds: {},
  resolvedApprovalsById: {},
  pendingDialogs: [],

  profiles: [],
  gatewayStatus: null,
  agentModelConfig: {
    subagentDefault: { followMain: true },
    enableRoleOverrides: false,
    roleOverrides: {},
  },
  usageSummary: null,
  vmStatus: null,
  skills: [],
  mcpServers: [],
  schedules: [],

  previewArtifact: null,
  previewModalOpen: false,
  searchQuery: "",
  searchHits: [],
  toastMessage: null,

  setActiveView: (view) => set({ activeView: view }),
  setTheme: (theme) => {
    writeStoredTheme(theme);
    set((s) => ({
      theme,
      appSettings: { ...s.appSettings, theme },
    }));
    void getNavisApi().settings.update({ theme }).catch(() => undefined);
  },
  toggleTheme: () => {
    const s = get();
    const isDarkNow =
      s.theme === "dark" ||
      (s.theme === "system" &&
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);
    const next: ThemeMode = isDarkNow ? "light" : "dark";
    s.setTheme(next);
  },
  async loadAppSettings() {
    try {
      const next = await getNavisApi().settings.get();
      writeStoredTheme(next.theme);
      writeStoredPermissionMode(next.defaultPermissionMode);
      writeStoredThinkingEnabled(next.defaultThinkingEnabled);
      const effort = next.defaultThinkingEffort === "off" ? "high" : next.defaultThinkingEffort;
      writeStoredThinkingEffort(effort);
      set({
        appSettings: next,
        theme: next.theme,
        defaultPermissionMode: next.defaultPermissionMode,
        thinkingEnabled: next.defaultThinkingEnabled,
        thinkingEffort: effort,
      });
    } catch {
      // ignore fallback errors
    }
  },
  async updateAppSettings(patch) {
    const prev = get().appSettings;
    const optimistic = { ...prev, ...patch };
    set({
      appSettings: optimistic,
      ...(patch.theme ? { theme: patch.theme } : {}),
      ...(patch.defaultPermissionMode
        ? { defaultPermissionMode: patch.defaultPermissionMode }
        : {}),
      ...(patch.defaultThinkingEnabled !== undefined
        ? { thinkingEnabled: patch.defaultThinkingEnabled }
        : {}),
      ...(patch.defaultThinkingEffort && patch.defaultThinkingEffort !== "off"
        ? { thinkingEffort: patch.defaultThinkingEffort }
        : {}),
    });
    if (patch.theme) writeStoredTheme(patch.theme);
    if (patch.defaultPermissionMode) {
      writeStoredPermissionMode(patch.defaultPermissionMode);
    }
    if (patch.defaultThinkingEnabled !== undefined) {
      writeStoredThinkingEnabled(patch.defaultThinkingEnabled);
    }
    if (patch.defaultThinkingEffort && patch.defaultThinkingEffort !== "off") {
      writeStoredThinkingEffort(patch.defaultThinkingEffort);
    }
    try {
      const saved = await getNavisApi().settings.update(patch);
      set({ appSettings: saved });
      return saved;
    } catch (err) {
      set({ appSettings: prev });
      throw err;
    }
  },
  async resetAppShortcuts() {
    const saved = await getNavisApi().settings.resetShortcuts();
    set({ appSettings: saved });
    return saved;
  },
  async refreshStorageInfo() {
    try {
      const storageInfo = await getNavisApi().storage.getInfo();
      set({ storageInfo });
    } catch {
      // ignore
    }
  },
  async refreshStorageBreakdown() {
    set({ storageLoading: true });
    try {
      const storageBreakdown = await getNavisApi().storage.getBreakdown();
      set({ storageBreakdown });
    } finally {
      set({ storageLoading: false });
    }
  },
  async relocateStorage(req) {
    set({ storageMigrationProgress: null });
    const res = await getNavisApi().storage.relocate(req);
    if (res.ok) {
      await Promise.all([
        get().refreshStorageInfo(),
        get().refreshSessions(),
        get().refreshVmStatus(),
        get().loadAppSettings(),
      ]);
      const rootDir = res.rootDir;
      const msg = `存储目录已迁移至 ${rootDir ?? ""}`;
      navisToast.success("存储目录已迁移", {
        id: "navis:storage:relocate",
        description: rootDir,
        duration: 5000,
        action: rootDir
          ? {
              label: "打开目录",
              onClick: () => void get().revealPath(rootDir),
            }
          : undefined,
      });
      set({ toastMessage: msg });
    }
    return res;
  },
  async resetStorageToDefault(req) {
    set({ storageMigrationProgress: null });
    const res = await getNavisApi().storage.resetToDefault(req);
    if (res.ok) {
      await Promise.all([
        get().refreshStorageInfo(),
        get().refreshSessions(),
        get().refreshVmStatus(),
        get().loadAppSettings(),
      ]);
      const rootDir = res.rootDir;
      const msg = "已恢复默认存储目录";
      navisToast.success(msg, {
        id: "navis:storage:relocate",
        description: rootDir,
        duration: 5000,
        action: rootDir
          ? {
              label: "打开目录",
              onClick: () => void get().revealPath(rootDir),
            }
          : undefined,
      });
      set({ toastMessage: msg });
    }
    return res;
  },
  setStorageMigrationProgress: (progress) =>
    set({ storageMigrationProgress: progress }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  setInspectorOpen: (open) => set({ inspectorOpen: open }),
  setInspectorTab: (tab) => set({ inspectorTab: tab }),
  setMemoryDrawerOpen: (open) => set({ memoryDrawerOpen: open }),
  setSessionMemoryEnabled: async (sessionId, enabled) => {
    try {
      const updated = await getNavisApi().cowork.setMemoryEnabled({
        sessionId,
        enabled,
      });
      set((s) => ({
        activeSession:
          s.activeSession?.id === sessionId
            ? { ...s.activeSession, memoryEnabled: updated.memoryEnabled }
            : s.activeSession,
      }));
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },
  openCommandPalette: () =>
    set({ commandPaletteOpen: true, searchQuery: "", searchHits: [] }),
  closeCommandPalette: () =>
    set({ commandPaletteOpen: false, searchQuery: "", searchHits: [] }),
  toggleCommandPalette: () =>
    set((s) => ({
      commandPaletteOpen: !s.commandPaletteOpen,
      searchQuery: "",
      searchHits: [],
    })),
  openSettings: (tab) => {
    set((s) => ({
      settingsOpen: true,
      settingsTab: tab ?? s.settingsTab,
      commandPaletteOpen: false,
    }));
    get().prewarmSettings();
  },
  closeSettings: () => set({ settingsOpen: false }),
  setSettingsTab: (tab) => set({ settingsTab: tab }),
  prewarmSettings: () => {
    const now = Date.now();
    const s = get();
    if (!s.initialized) return;
    if (now - s.settingsPrewarmedAt < 15_000) return;
    set({ settingsPrewarmedAt: now });
    void Promise.all([s.refreshModelsAndAuth(), s.refreshVmStatus()]).catch(
      () => undefined,
    );
  },
  setDefaultPermissionMode: (mode) => {
    writeStoredPermissionMode(mode);
    set((s) => ({
      defaultPermissionMode: mode,
      appSettings: { ...s.appSettings, defaultPermissionMode: mode },
    }));
    void getNavisApi()
      .settings.update({ defaultPermissionMode: mode })
      .catch(() => undefined);
  },
  setThinkingEnabled: (enabled) => {
    writeStoredThinkingEnabled(enabled);
    set((s) => ({
      thinkingEnabled: enabled,
      appSettings: { ...s.appSettings, defaultThinkingEnabled: enabled },
    }));
    void getNavisApi()
      .settings.update({ defaultThinkingEnabled: enabled })
      .catch(() => undefined);
    const sessionId = get().activeSessionId;
    if (sessionId) {
      void getNavisApi()
        .cowork.setThinkingConfig({
          sessionId,
          thinkingEnabled: enabled,
          thinkingEffort: get().thinkingEffort,
        })
        .catch(() => undefined);
    }
  },
  setThinkingEffort: (effort) => {
    writeStoredThinkingEffort(effort);
    set((s) => ({
      thinkingEnabled: true,
      thinkingEffort: effort,
      appSettings: {
        ...s.appSettings,
        defaultThinkingEnabled: true,
        defaultThinkingEffort: effort,
      },
    }));
    void getNavisApi()
      .settings.update({
        defaultThinkingEnabled: true,
        defaultThinkingEffort: effort,
      })
      .catch(() => undefined);
    const sessionId = get().activeSessionId;
    if (sessionId) {
      void getNavisApi()
        .cowork.setThinkingConfig({
          sessionId,
          thinkingEnabled: true,
          thinkingEffort: effort,
        })
        .catch(() => undefined);
    }
  },
  clearToast: () => {
    if (lastBridgedToastId !== null) {
      navisToast.dismiss(lastBridgedToastId);
      lastBridgedToastId = null;
    }
    set({ toastMessage: null });
  },
  showToast: (msg) => {
    const tone = inferToastTone(msg);
    if (tone === "micro") {
      lastBridgedToastId = navisToast.micro(msg, {
        id: "navis:clipboard:copy",
      });
    } else if (tone === "error") {
      lastBridgedToastId = navisToast.error(msg);
    } else if (tone === "success") {
      lastBridgedToastId = navisToast.success(msg);
    } else {
      lastBridgedToastId = navisToast.info(msg);
    }
    set({ toastMessage: msg });
  },
  closePreview: () => set({ previewArtifact: null, previewModalOpen: false }),
  setPreviewModalOpen: (open) => set({ previewModalOpen: open }),

  async bootstrap() {
    set({
      queuedBySession: {},
      queueBySession: {},
      sessionTreeBySession: {},
      contextSnapshotBySession: {},
      compactionBySession: {},
      activatedSkillsBySession: {},
      toolDeltasByToolId: {},
      submittingApprovalIds: {},
      resolvedApprovalsById: {},
    });
    resetAllSessionChats();
    turnExpansionStore.reset();
    const api = getNavisApi();
    const state = get();
    const [
      platformInfo,
      isMaximized,
      sessions,
      pending,
      profiles,
      gatewayStatus,
      agentModelConfig,
      usageSummary,
      vmStatus,
      skills,
      mcpServers,
      schedules,
      appSettings,
      storageInfo,
    ] = await Promise.all([
      safeIpcCall(() => api.window.getPlatformInfo(), state.platformInfo),
      safeIpcCall(() => api.window.isMaximized(), false),
      safeIpcCall(() => api.cowork.listSessions(), []),
      safeIpcCall(() => api.approval.listPending(), { approvals: [], dialogs: [] }),
      safeIpcCall(() => api.models.listProfiles(), []),
      safeIpcCall(() => api.models.getGatewayStatus(), state.gatewayStatus),
      safeIpcCall(() => api.models.getAgentConfig(), state.agentModelConfig),
      safeIpcCall(() => api.models.getUsageSummary(), state.usageSummary),
      safeIpcCall(() => api.vm.getStatus(), state.vmStatus),
      safeIpcCall(() => api.skills.listSkills(), []),
      safeIpcCall(() => api.mcp.listServers(), []),
      safeIpcCall(() => api.schedules.listSchedules(), []),
      safeIpcCall(() => api.settings.get(), state.appSettings),
      safeIpcCall(() => api.storage.getInfo(), null),
    ]);

    const effort =
      appSettings.defaultThinkingEffort === "off"
        ? state.thinkingEffort
        : appSettings.defaultThinkingEffort;
    writeStoredTheme(appSettings.theme);
    writeStoredPermissionMode(appSettings.defaultPermissionMode);
    writeStoredThinkingEnabled(appSettings.defaultThinkingEnabled);
    writeStoredThinkingEffort(effort);

    set({
      initialized: true,
      platformInfo,
      isMaximized,
      sessions,
      activeView: "cowork",
      activeSessionId: null,
      activeSession: null,
      draftSession: emptyDraft(appSettings.defaultPermissionMode),
      unreadSessions: {},
  backgroundSessions: new Set(),
      pendingApprovals: pending.approvals,
      pendingDialogs: pending.dialogs,
      profiles,
      gatewayStatus,
      agentModelConfig,
      usageSummary,
      vmStatus,
      skills,
      mcpServers,
      schedules,
      appSettings,
      theme: appSettings.theme,
      defaultPermissionMode: appSettings.defaultPermissionMode,
      thinkingEnabled: appSettings.defaultThinkingEnabled,
      thinkingEffort: effort,
      storageInfo,
    });
  },

  async refreshSessions() {
    const api = getNavisApi();
    const sessions = await api.cowork.listSessions();
    set({ sessions });
  },

  async selectSession(sessionId) {
    const api = getNavisApi();
    const version = ++selectionVersion;
    const session = await api.cowork.getSession({ sessionId });
    if (!session || version !== selectionVersion) return;
    forceSyncSessionChat(session, get().pendingApprovals);
    // SSH and K8s can start a session in Main without going through the composer.
    const { sessions } = get();
    const emptyDraft =
      isPlaceholderTitle(session.title) && session.status === "idle" &&
      !session.timeline.length && !session.outputs.length;
    const addToRecents = !emptyDraft && !sessions.some((item) => item.id === sessionId);
    set({
      activeView: "cowork",
      activeSessionId: sessionId,
      unreadSessions: { ...get().unreadSessions, [sessionId]: false },
      activeSession: session,
      sessions: addToRecents
        ? [CoworkSessionSummarySchema.parse(session), ...sessions].sort(
            (a, b) => b.updatedAt.localeCompare(a.updatedAt),
          )
        : sessions,
      previewArtifact: null,
      previewModalOpen: false,
      commandPaletteOpen: false,
    });
    void get().refreshSessionTree(sessionId);
    void get().refreshContextSnapshot(sessionId);
  },

  async createSession(req) {
    const api = getNavisApi();
    try {
      const state = get();
      const configured = getConfiguredProfiles(state.profiles);
      const firstConfigured = configured[0];
      const payload: CreateSessionRequest = {
        permissionMode: state.defaultPermissionMode,
        thinkingEnabled: state.thinkingEnabled,
        thinkingEffort: state.thinkingEffort,
        ...(firstConfigured
          ? {
              profileId: firstConfigured.id,
              model: firstConfigured.model,
            }
          : {}),
        ...req,
      };
      const session = await api.cowork.createSession(payload);
      const sessions = await api.cowork.listSessions();
      set({
        activeView: "cowork",
        activeSessionId: session.id,
        activeSession: session,
        sessions,
        previewArtifact: null,
        previewModalOpen: false,
        commandPaletteOpen: false,
      });
      return session;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return null;
    }
  },

  async deleteSession(sessionId) {
    const api = getNavisApi();
    await api.cowork.deleteSession({ sessionId });
    disposeSessionChat(sessionId);
    get().updateQueue(sessionId, () => []);
    turnExpansionStore.clearSession(sessionId);
    const sessions = await api.cowork.listSessions();
    const state = get();
    if (state.activeSessionId === sessionId) {
      get().startNewTask();
    }
    set({ sessions });
  },

  updateQueue(sessionId, update) {
    set((s) => {
      const prevState = s.queueBySession[sessionId] ?? createEmptyQueueState();
      const items = update(prevState.followUp);
      const nextQueueBySession = { ...s.queueBySession };
      const nextQueuedBySession = { ...s.queuedBySession };
      if (items.length > 0 || prevState.steering.length > 0) {
        nextQueueBySession[sessionId] = {
          ...prevState,
          followUp: items,
          paused: items.length > 0 ? prevState.paused : false,
        };
      } else {
        delete nextQueueBySession[sessionId];
      }
      if (items.length > 0) {
        nextQueuedBySession[sessionId] = items;
      } else {
        delete nextQueuedBySession[sessionId];
      }
      return {
        queueBySession: nextQueueBySession,
        queuedBySession: nextQueuedBySession,
      };
    });
  },

  async enqueueFollowUp(sessionId, item) {
    const text = item.text.trim();
    if (!text) return false;
    try {
      const res = await getNavisApi().cowork.enqueueFollowUp({
        sessionId,
        itemId: item.id ?? `queued-${crypto.randomUUID()}`,
        text,
        attachments: item.attachments,
      });
      if (!res.ok) get().showToast(res.error ?? "消息未加入队列");
      return res.ok;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  async dispatchNextQueued(sessionId, expectedItemId, turnId) {
    const state = get();
    const qState = state.queueBySession[sessionId];
    const head = qState?.followUp[0];
    const targetItemId = expectedItemId ?? head?.id;
    if (!targetItemId) return false;
    if (qState && (qState.paused || qState.unwinding || !qState.canResume)) {
      return false;
    }
    const nextTurnId = turnId ?? `turn-${crypto.randomUUID().slice(0, 8)}`;
    const chat = getSessionChat(sessionId);
    if (chat && chat.status === "ready" && head?.status === "queued" && head.id === targetItemId) {
      const ts = new Date().toISOString();
      void chat.sendMessage(
        {
          id: head.id,
          role: "user",
          parts: [{ type: "text", text: head.text }],
          metadata: {
            timestamp: ts,
            timelineEntryId: head.id,
            ...(head.attachments?.length
              ? { attachments: head.attachments }
              : {}),
          },
        },
        {
          body: {
            attachments: head.attachments,
            dispatchQueued: {
              expectedItemId: targetItemId,
              turnId: nextTurnId,
            },
          },
        },
      );
      return true;
    }
    return false;
  },

  async reorderQueue(sessionId, orderedIds) {
    const prev = get().queueBySession[sessionId];
    if (prev) {
      // R11: Locked starting/steering items must remain pinned at their front indices
      const locked = prev.followUp.filter(
        (it) => it.status === "starting" || it.status === "steering" || Boolean(it.steering),
      );
      const lockedIds = new Set(locked.map((it) => it.id));
      const movableMap = new Map(
        prev.followUp
          .filter((it) => !lockedIds.has(it.id))
          .map((it) => [it.id, it] as const),
      );
      const reorderedMovable = orderedIds
        .filter((id) => movableMap.has(id))
        .map((id) => movableMap.get(id)!);
      for (const [id, item] of movableMap) {
        if (!reorderedMovable.some((r) => r.id === id)) {
          reorderedMovable.push(item);
        }
      }
      const nextItems = [...locked, ...reorderedMovable];
      const sanitizedIds = nextItems.map((i) => i.id);
      try {
        const res = await getNavisApi().cowork.reorderQueue({
          sessionId,
          orderedIds: sanitizedIds,
        });
        if (res.ok && get().queueBySession[sessionId] === prev) {
          get().updateQueue(sessionId, () => res.items ?? nextItems);
        }
        return res.ok;
      } catch {
        return false;
      }
    }
    try {
      const res = await getNavisApi().cowork.reorderQueue({
        sessionId,
        orderedIds,
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  async updateQueued(sessionId, itemId, text, attachments) {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const prev = get().queueBySession[sessionId];
    const target = prev?.followUp.find((i) => i.id === itemId);
    if (target && target.status !== "queued") return false;
    try {
      const res = await getNavisApi().cowork.updateQueued({
        sessionId,
        itemId,
        text: trimmed,
        ...(attachments !== undefined ? { attachments } : {}),
      });
      if (res.ok && res.items && get().queueBySession[sessionId] === prev) {
        get().updateQueue(sessionId, () => res.items!);
      }
      return res.ok;
    } catch {
      return false;
    }
  },

  async promoteQueuedToSteer(sessionId, itemId) {
    const state = get();
    const session =
      state.activeSession?.id === sessionId
        ? state.activeSession
        : state.sessions.find((s) => s.id === sessionId);
    const isStreaming =
      session?.status === "running" ||
      session?.status === "waiting_approval" ||
      session?.status === "waiting_dialog";
    if (!isStreaming) {
      get().showToast("当前无运行中回合，无法转为立即引导");
      return false;
    }
    const target = state.queueBySession[sessionId]?.followUp.find(
      (i) => i.id === itemId,
    );
    if (target && target.status !== "queued") return false;
    try {
      const res = await getNavisApi().cowork.promoteQueuedToSteer({
        sessionId,
        itemId,
      });
      if (res.ok) {
        if (get().queueBySession[sessionId] !== state.queueBySession[sessionId]) return true;
        if (res.items) {
          get().updateQueue(sessionId, () => res.items!);
        } else {
          get().updateQueue(sessionId, (items) =>
            items.filter((i) => i.id !== itemId),
          );
        }
        return true;
      }
      if (res.error) get().showToast(res.error);
      return false;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  async resumeQueue(sessionId) {
    const qState = get().queueBySession[sessionId];
    if (qState && (qState.unwinding || !qState.canResume)) {
      return false;
    }
    try {
      const res = await getNavisApi().cowork.resumeQueue({ sessionId });
      if (!res.ok) {
        if (res.error) get().showToast(res.error);
        return false;
      }
      // The coordinator publishes the resumed head via queue.updated.
      return true;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  async removeQueued(sessionId, itemId) {
    const prev = get().queueBySession[sessionId];
    const target = prev?.followUp.find(
      (i) => i.id === itemId,
    );
    if (target && target.status !== "queued") return false;
    try {
      const res = await getNavisApi().cowork.removeQueued({
        sessionId,
        itemId,
      });
      if (res.ok && get().queueBySession[sessionId] === prev) {
        get().updateQueue(sessionId, (items) =>
          res.items ?? items.filter((i) => i.id !== itemId),
        );
      }
      return res.ok;
    } catch {
      return false;
    }
  },

  async refreshSessionTree(sessionId) {
    const targetId = sessionId ?? get().activeSessionId;
    if (!targetId) return null;
    try {
      const api = getNavisApi();
      if (typeof api.cowork.getSessionTree !== "function") return null;
      const snap = await api.cowork.getSessionTree({ sessionId: targetId });
      set((s) => ({
        sessionTreeBySession: {
          ...s.sessionTreeBySession,
          [targetId]: snap,
        },
        activeSession:
          s.activeSession?.id === targetId && snap.activeLeafId !== undefined
            ? { ...s.activeSession, activeLeafId: snap.activeLeafId }
            : s.activeSession,
      }));
      return snap;
    } catch {
      return null;
    }
  },

  async navigateBranch(sessionId, targetEntryId) {
    try {
      const api = getNavisApi();
      const res = await api.cowork.navigateBranch({
        sessionId,
        targetEntryId,
      });
      if (!res.ok) {
        if (res.error) get().showToast(res.error);
        return res;
      }
      const [refreshedSession, refreshedTree] = await Promise.all([
        safeIpcCall(() => api.cowork.getSession({ sessionId }), null),
        safeIpcCall(() => api.cowork.getSessionTree({ sessionId }), null),
      ]);
      if (refreshedSession) {
        forceSyncSessionChat(refreshedSession, get().pendingApprovals);
      }
      set((s) => ({
        activeSession:
          refreshedSession && s.activeSessionId === sessionId
            ? refreshedSession
            : s.activeSession?.id === sessionId && res.activeLeafId !== undefined
              ? { ...s.activeSession, activeLeafId: res.activeLeafId }
              : s.activeSession,
        sessionTreeBySession: refreshedTree
          ? { ...s.sessionTreeBySession, [sessionId]: refreshedTree }
          : s.sessionTreeBySession,
      }));
      void get().refreshContextSnapshot(sessionId);
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      get().showToast(msg);
      return { ok: false, error: msg };
    }
  },

  async forkSession(sessionId, fromEntryId, title) {
    try {
      const api = getNavisApi();
      const sourceTitle =
        get().activeSession?.id === sessionId
          ? get().activeSession!.title
          : (get().sessions.find((s) => s.id === sessionId)?.title ?? "原会话");
      const res = await api.cowork.forkSession({
        sessionId,
        fromEntryId,
        ...(title ? { title } : {}),
      });
      if (!res.ok || !res.session) {
        get().showToast(res.error || "分叉会话失败");
        return res;
      }
      const forked = res.session;
      const sessions = await safeIpcCall(
        () => api.cowork.listSessions(),
        [forked, ...get().sessions],
      );
      forceSyncSessionChat(forked, get().pendingApprovals);
      set((s) => ({
        activeView: "cowork",
        activeSessionId: forked.id,
        activeSession: forked,
        sessions,
        forkOriginBySession: {
          ...s.forkOriginBySession,
          [forked.id]: {
            sourceSessionId: sessionId,
            sourceTitle,
          },
        },
        previewArtifact: null,
        previewModalOpen: false,
      }));
      void get().refreshSessionTree(forked.id);
      void get().refreshContextSnapshot(forked.id);
      const forkMsg = `已从当前节点分叉至新会话「${forked.title}」`;
      navisToast.success(forkMsg, {
        id: `navis:cowork:branch:${sessionId}`,
        duration: TOAST_DURATION.actionable,
        cancel: {
          label: "返回原会话",
          onClick: () => void get().selectSession(sessionId),
        },
      });
      set({ toastMessage: forkMsg });
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      get().showToast(msg);
      return { ok: false, error: msg };
    }
  },

  async refreshContextSnapshot(sessionId) {
    const targetId = sessionId ?? get().activeSessionId;
    if (!targetId) return null;
    try {
      const api = getNavisApi();
      if (typeof api.cowork.getContextSnapshot !== "function") return null;
      const snap = await api.cowork.getContextSnapshot({ sessionId: targetId });
      set((s) => ({
        contextSnapshotBySession: {
          ...s.contextSnapshotBySession,
          [targetId]: snap,
        },
      }));
      return snap;
    } catch {
      return null;
    }
  },

  async prepareSessionForSend(text, attachments) {
    const api = getNavisApi();
    const state = get();
    const configured = getConfiguredProfiles(state.profiles);
    if (configured.length === 0) {
      get().showToast("尚未配置可用模型，请先添加 API 密钥或外部网关。");
      set({ settingsOpen: true, settingsTab: "models" });
      return null;
    }

    let session = state.activeSession;
    if (!session) {
      if (state.sendingDraft) return null;
      set({ sendingDraft: true });
      const draft = state.draftSession;
      try {
        const profile = configured.find((p) => p.id === draft.profileId) ?? configured[0];
        session = await api.cowork.createSession({
          profileId: profile.id,
          model: resolveProfileModel(profile, draft.profileId === profile.id ? draft.model : undefined),
          permissionMode: state.defaultPermissionMode,
          thinkingEnabled: state.thinkingEnabled,
          thinkingEffort: state.thinkingEffort,
        });
        const sessionId = session.id;
        for (const mount of draft.mounts) {
          if (mount.mode !== "off") await api.cowork.addFolderMount({ sessionId, hostPath: mount.hostPath, mode: mount.mode });
        }
        for (const file of draft.uploads) {
          if ("path" in file) {
            const added = await api.cowork.uploadFiles({ sessionId, filePaths: [file.path] });
            if (!added.length) throw new Error("无法读取附件：" + file.name);
          } else {
            await api.cowork.uploadPastedFile({ sessionId, name: file.name, mimeType: file.mimeType, dataBase64: file.dataBase64 });
          }
        }
        if (draft.mounts.length || draft.uploads.length) {
          session = await api.cowork.getSession({ sessionId });
          if (!session) throw new Error("任务已关闭");
        }
        if (get().draftSession !== draft || get().activeSession) {
          session = null;
          await api.cowork.deleteSession({ sessionId });
          return null;
        }
        set({ activeSession: session, activeSessionId: sessionId, draftSession: emptyDraft(state.defaultPermissionMode) });
      } catch (err) {
        if (session) await api.cowork.deleteSession({ sessionId: session.id });
        get().showToast(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        set({ sendingDraft: false });
      }
    }

    const activeProfileValid = configured.some(
      (p) => p.id === session!.profileId,
    );
    if (!activeProfileValid && configured[0]) {
      try {
        session = await api.cowork.setModel({
          sessionId: session.id,
          profileId: configured[0].id,
          model: configured[0].model,
        });
        if (get().activeSessionId !== session.id) return null;
        set({ activeSession: session });
      } catch {
        // continue and let backend handle if needed
      }
    }

    const optimisticEntry: TimelineEntry = {
      id: `user-${crypto.randomUUID()}`,
      kind: "user",
      text,
      attachments,
      timestamp: new Date().toISOString(),
    };
    if (get().activeSessionId !== session.id) return null;
    const ready = optimisticTurnState(session, optimisticEntry, get().sessions);
    set(ready);
    return ready.activeSession;
  },

  async sendMessage(text, attachments) {
    const api = getNavisApi();
    const session = await get().prepareSessionForSend(text, attachments);
    if (!session) return;
    const optimisticEntry = session.timeline[session.timeline.length - 1];
    try {
      await api.cowork.sendMessage({
        sessionId: session.id,
        entryId: optimisticEntry.id,
        text,
        attachments,
        thinkingEnabled: get().thinkingEnabled,
        thinkingEffort: get().thinkingEffort,
      });
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      set((s) => ({
        activeSession: s.activeSession
          ? { ...s.activeSession, status: "error" }
          : null,
      }));
    }
    await get().refreshSessions();
  },

  async interruptActiveSession() {
    const id = get().activeSessionId;
    if (!id) return;
    scheduleQueueDispatch(id);
    // R11: Stopping an active turn pauses any non-empty follow-up queue immediately
    set((s) => {
      const q = s.queueBySession[id];
      const nextQueueBySession =
        q && q.followUp.length > 0
          ? {
              ...s.queueBySession,
              [id]: {
                ...q,
                paused: true,
              },
            }
          : s.queueBySession;
      return {
        queueBySession: nextQueueBySession,
      };
    });
    await getNavisApi().cowork.interruptSession({ sessionId: id });
    set((s) => ({
      activeSession: s.activeSession
        ? { ...s.activeSession, status: "idle" }
        : null,
    }));
    await get().refreshSessions();
  },

  async compactSession(sessionId, customInstructions) {
    const targetId = sessionId ?? get().activeSessionId;
    if (!targetId) {
      get().showToast("当前暂无活动会话，无需压缩上下文");
      return null;
    }
    const active = get().activeSession;
    if (active && active.id === targetId && active.status === "running") {
      get().showToast("当前回合正在执行，请等待结束后再压缩上下文");
      return null;
    }
    const toastId = `navis:cowork:compact:${targetId}`;
    navisToast.loading("正在压缩会话上下文…", { id: toastId });
    try {
      const trimmedFocus = customInstructions?.trim();
      const res = await getNavisApi().cowork.compactSession({
        sessionId: targetId,
        ...(trimmedFocus ? { customInstructions: trimmedFocus } : {}),
      });
      if (!res.ok) {
        const errMsg = res.message || "压缩会话上下文失败";
        navisToast.error(errMsg, { id: toastId });
        set({ toastMessage: errMsg });
        return res;
      }
      if (!res.compacted) {
        const infoMsg = res.message || "当前上下文较精简，暂无需压缩";
        navisToast.info(infoMsg, { id: toastId });
        set({ toastMessage: infoMsg });
        return res;
      }
      set((s) =>
        s.activeSession?.id === targetId
          ? {
              activeSession: {
                ...s.activeSession,
                contextTokens: res.afterTokens,
              },
            }
          : s,
      );
      void get().refreshContextSnapshot(targetId);
      void get().refreshSessionTree(targetId);
      const beforeLabel =
        formatCompactTokens(res.beforeTokens) || String(res.beforeTokens);
      const afterLabel =
        formatCompactTokens(res.afterTokens) || String(res.afterTokens);
      const tokenDetail =
        res.beforeTokens > 0 ? `（${beforeLabel} → ${afterLabel} tokens）` : "";
      const doneMsg =
        res.message && /token/i.test(res.message)
          ? res.message
          : `已完成上下文压缩${tokenDetail}`;
      navisToast.success(doneMsg, { id: toastId, duration: 4500 });
      set({ toastMessage: doneMsg });
      return res;
    } catch (err) {
      const errMsg = `压缩上下文失败：${err instanceof Error ? err.message : String(err)}`;
      navisToast.error("压缩上下文失败", {
        id: toastId,
        description: err instanceof Error ? err.message : String(err),
      });
      set({ toastMessage: errMsg });
      return null;
    }
  },

  async setSessionModel(profileId, model) {
    const chosen = get().profiles.find((p) => p.id === profileId);
    const session = get().activeSession;
    const targetModel = model ?? chosen?.model ?? "";
    if (!session) {
      set({ draftSession: { ...get().draftSession, profileId, model: targetModel } });
      return;
    }

    const prevSession = session;
    const prevSessions = get().sessions;
    set((s) => ({
      activeSession:
        s.activeSession?.id === session.id
          ? {
              ...s.activeSession,
              profileId,
              model: targetModel || s.activeSession.model,
            }
          : s.activeSession,
      sessions: s.sessions.map((item) =>
        item.id === session.id
          ? {
              ...item,
              profileId,
              model: targetModel || item.model,
            }
          : item,
      ),
    }));

    try {
      const updated = await getNavisApi().cowork.setModel({
        sessionId: session.id,
        profileId,
        model: targetModel || undefined,
      });
      // Only sync backend response if user hasn't switched to a newer model in the meantime
      set((s) => {
        if (
          s.activeSession?.id === session.id &&
          s.activeSession.profileId === profileId &&
          (!targetModel || s.activeSession.model === targetModel)
        ) {
          return { activeSession: updated };
        }
        return {};
      });
      void get().refreshSessions();
    } catch (err) {
      if (get().activeSessionId === session.id) set({ activeSession: prevSession, sessions: prevSessions });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async setSessionPermissionMode(mode) {
    writeStoredPermissionMode(mode);
    const session = get().activeSession;
    if (!session) {
      set({ defaultPermissionMode: mode, draftSession: { ...get().draftSession, permissionMode: mode } });
      return;
    }

    const prevSession = session;
    const prevSessions = get().sessions;
    const prevDefault = get().defaultPermissionMode;
    set((s) => ({
      defaultPermissionMode: mode,
      activeSession:
        s.activeSession?.id === session.id
          ? { ...s.activeSession, permissionMode: mode }
          : s.activeSession,
      sessions: s.sessions.map((item) =>
        item.id === session.id ? { ...item, permissionMode: mode } : item,
      ),
    }));

    try {
      const updated = await getNavisApi().cowork.setPermissionMode({
        sessionId: session.id,
        mode,
      });
      set((s) => {
        if (
          s.activeSession?.id === session.id &&
          s.activeSession.permissionMode === mode
        ) {
          return { activeSession: updated };
        }
        return {};
      });
    } catch (err) {
      if (get().activeSessionId === session.id) set({
        activeSession: prevSession,
        sessions: prevSessions,
        defaultPermissionMode: prevDefault,
      });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async addFolderMount(hostPath, mode = "rw") {
    const api = getNavisApi();
    const version = selectionVersion;
    let folder = hostPath;
    if (!folder) {
      const picked = await api.window.selectFolder({
        title: "选择工作文件夹",
      });
      if (!picked || version !== selectionVersion) return;
      folder = picked;
    }

    let session = get().activeSession;
    if (!session) {
      const draft = get().draftSession;
      const mount = {
        id: crypto.randomUUID(), name: folder.split(/[\\/]/).pop() || folder,
        hostPath: folder, vmPath: "", mode, addedAt: new Date().toISOString(),
      };
      set({ draftSession: { ...draft, mounts: [...draft.mounts.filter((m) => m.hostPath !== folder), mount] } });
      return;
    }

    try {
      await api.cowork.addFolderMount({
        sessionId: session.id,
        hostPath: folder,
        mode,
      });
      const refreshed = await api.cowork.getSession({ sessionId: session.id });
      if (get().activeSessionId === session.id) set({ activeSession: refreshed });
      await get().refreshSessions();
      const addedMount = refreshed?.mounts.find((m) => m.hostPath === folder);
      const mountName = addedMount?.name ?? folder.split(/[\\/]/).pop() ?? folder;
      const mountKey = addedMount?.id ?? folder;
      if (mode === "rwd") {
        navisToast.warning("已启用可写可删权限（rwd）", {
          id: `navis:mount:${mountKey}`,
          description: mountName,
          duration: 5000,
          action: addedMount
            ? {
                label: "降回禁删 (rw)",
                onClick: () =>
                  void get().updateFolderMountMode(addedMount.id, "rw"),
              }
            : undefined,
        });
      } else if (mode !== "off") {
        navisToast.success(
          `已授权目录 ${mountName}（${mode === "ro" ? "只读" : "可读写"}）`,
          {
            id: `navis:mount:${mountKey}`,
            duration: 3500,
          },
        );
      }
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async updateFolderMountMode(mountId, mode) {
    const session = get().activeSession;
    if (!session) {
      const draft = get().draftSession;
      set({ draftSession: { ...draft, mounts: draft.mounts.map((m) => m.id === mountId ? { ...m, mode } : m) } });
      return;
    }
    const prevSession = session;
    set((s) => ({
      activeSession:
        s.activeSession?.id === session.id
          ? {
              ...s.activeSession,
              mounts: s.activeSession.mounts.map((m) =>
                m.id === mountId ? { ...m, mode } : m,
              ),
            }
          : s.activeSession,
    }));

    const api = getNavisApi();
    try {
      await api.cowork.updateFolderMountMode({
        sessionId: session.id,
        mountId,
        mode,
      });
      const refreshed = await api.cowork.getSession({ sessionId: session.id });
      if (get().activeSessionId === session.id) set({ activeSession: refreshed });
      void get().refreshSessions();
      const targetMount =
        refreshed?.mounts.find((m) => m.id === mountId) ??
        prevSession.mounts.find((m) => m.id === mountId);
      const mountName = targetMount?.name ?? mountId;
      if (mode === "rwd") {
        navisToast.warning("已启用可写可删权限（rwd）", {
          id: `navis:mount:${mountId}`,
          description: mountName,
          duration: 5000,
          action: {
            label: "降回禁删 (rw)",
            onClick: () => void get().updateFolderMountMode(mountId, "rw"),
          },
        });
      } else if (mode === "ro" || mode === "rw") {
        navisToast.success(
          `已授权目录 ${mountName}（${mode === "ro" ? "只读" : "可读写"}）`,
          {
            id: `navis:mount:${mountId}`,
            duration: 3500,
          },
        );
      }
    } catch (err) {
      if (get().activeSessionId === session.id) set({ activeSession: prevSession });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async uploadFiles(filePaths) {
    const api = getNavisApi();
    const version = selectionVersion;
    let files = filePaths;
    if (!files || files.length === 0) {
      files = await api.window.selectFiles({
        title: "选择文件",
        multiple: true,
      });
      if (files.length === 0 || version !== selectionVersion) return;
    }
    const session = get().activeSession;
    if (!session) {
      const draft = get().draftSession;
      const uploads = new Map(draft.uploads.map((u) => [u.name, u]));
      for (const path of files) {
        const name = path.split(/[\\/]/).pop()!.replace(/[<>:"/\\|?*]/g, "_");
        uploads.set(name, {
          id: crypto.randomUUID(), name, relativePath: name, path,
          sizeBytes: 0, mimeType: "", uploadedAt: new Date().toISOString(),
        });
      }
      set({ draftSession: { ...draft, uploads: Array.from(uploads.values()) } });
      return;
    }
    await api.cowork.uploadFiles({ sessionId: session.id, filePaths: files });
    const refreshed = await api.cowork.getSession({ sessionId: session.id });
    if (get().activeSessionId === session.id) set({ activeSession: refreshed });
    get().showToast(`已上传 ${files.length} 个文件`);
  },

  async removeUploadedFile(sessionId, filename) {
    if (!sessionId) {
      const draft = get().draftSession;
      set({ draftSession: { ...draft, uploads: draft.uploads.filter((u) => u.name !== filename) } });
      return true;
    }
    try {
      const { ok } = await getNavisApi().cowork.removeUploadedFile({ sessionId, filename });
      if (!ok) throw new Error("移除附件失败");
      set((s) => ({
        activeSession:
          s.activeSession && s.activeSession.id === sessionId
            ? {
                ...s.activeSession,
                uploads: s.activeSession.uploads.filter(
                  (u) => u.name !== filename,
                ),
              }
            : s.activeSession,
      }));
      return true;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  async uploadPastedFile(sessionId, name, mimeType, dataBase64) {
    if (!sessionId) {
      const draft = get().draftSession;
      name = uniqueImageName(name, draft.uploads);
      const upload = {
        id: crypto.randomUUID(), name, relativePath: name, mimeType, dataBase64,
        uploadedAt: new Date().toISOString(), sizeBytes: Math.floor(dataBase64.length * 0.75),
      };
      set({ draftSession: { ...draft, uploads: [...draft.uploads.filter((u) => u.name !== name), upload] } });
      return upload;
    }
    try {
      const uploaded = await getNavisApi().cowork.uploadPastedFile({
        sessionId,
        name: uniqueImageName(name, []),
        mimeType,
        dataBase64,
      });
      set((s) => {
        if (!s.activeSession || s.activeSession.id !== sessionId) return s;
        const filtered = s.activeSession.uploads.filter(
          (u) => u.name !== uploaded.name,
        );
        return {
          activeSession: {
            ...s.activeSession,
            uploads: [...filtered, uploaded],
          },
        };
      });
      return uploaded;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return null;
    }
  },

  async steerMessage(sessionId, text, attachments, interrupt) {
    try {
      const res = await getNavisApi().cowork.steerMessage({
        sessionId,
        text,
        attachments,
        interrupt,
      });
      if (!res.ok || !res.delivered) {
        get().showToast("补充指令未送达，已保留原内容");
        return false;
      }
      return true;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  async stopSubagent(sessionId, taskId) {
    try {
      await getNavisApi().cowork.stopSubagent({ sessionId, taskId });
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async openArtifactPreview(relativePath, openModal = false) {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      const preview = await getNavisApi().cowork.readOutputPreview({
        sessionId,
        relativePath,
      });
      if (get().activeSessionId !== sessionId) return;
      set({
        inspectorOpen: true,
        previewArtifact: preview,
        previewModalOpen: openModal,
        inspectorTab: "outputs",
      });
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async exportArtifact(relativePath) {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    const res = await getNavisApi().cowork.exportOutput({
      sessionId,
      relativePath,
    });
    if (res.ok && res.exportedPath) {
      const exportedPath = res.exportedPath;
      const fileName = relativePath.split(/[\\/]/).pop() || relativePath;
      navisToast.success(`已导出 ${fileName}`, {
        id: `navis:artifact:export:${relativePath}`,
        description: exportedPath,
        duration: 5000,
        action: {
          label: "在文件夹中显示",
          onClick: () => void get().revealPath(exportedPath),
        },
      });
      set({ toastMessage: `已导出至 ${exportedPath}` });
    }
  },

  async revealPath(targetPath) {
    const res = await getNavisApi().window.openPath({
      path: targetPath,
      revealInFolder: true,
    });
    if (!res.ok && res.error) {
      get().showToast(res.error);
    }
  },

  async revealOutputArtifact(relativePath) {
    const session = get().activeSession;
    if (!session?.workspaceDir) return;
    const fullPath = joinHostPath(session.workspaceDir, "outputs", relativePath);
    await get().revealPath(fullPath);
  },

  async searchTranscripts(query) {
    set({ searchQuery: query });
    if (!query.trim()) {
      set({ searchHits: [] });
      return;
    }
    try {
      const hits = await getNavisApi().cowork.searchTranscripts({
        query,
        limit: 15,
      });
      if (get().searchQuery === query) {
        set({ searchHits: hits });
      }
    } catch {
      // ignore transient search errors
    }
  },

  async decideApproval(approvalId, decision, reasonOrOptions, updatedInput) {
    const api = getNavisApi();
    const target = get().pendingApprovals.find((a) => a.id === approvalId);
    const opts: DecideApprovalOptions =
      typeof reasonOrOptions === "string"
        ? { reason: reasonOrOptions, updatedInput }
        : {
            ...(reasonOrOptions ?? {}),
            ...(updatedInput !== undefined ? { updatedInput } : {}),
          };
    const effectiveEditedInput = opts.editedInput ?? opts.updatedInput;

    // R06: NEVER optimistically delete approval cards from `pendingApprovals`.
    // Keep the card mounted in submitting state and wait for authoritative
    // `approval.updated` (in-place) or `approval.resolved` (removal/resolution).
    set((s) => ({
      submittingApprovalIds: {
        ...s.submittingApprovalIds,
        [approvalId]: true,
      },
    }));

    const isVersionedChannelB =
      opts.action !== undefined ||
      (target?.kind === "can_use_tool" &&
        (opts.revision !== undefined || target.revision !== undefined) &&
        (opts.confirmToken !== undefined || target.confirmToken !== undefined));

    let payload: DecideApprovalRequest;
    if (isVersionedChannelB) {
      const revision = opts.revision ?? target?.revision ?? 1;
      const confirmToken = opts.confirmToken ?? target?.confirmToken ?? "";
      if (
        opts.action === "deny" ||
        opts.action === "reject" ||
        decision === "deny"
      ) {
        payload = {
          approvalId,
          action: "reject",
          decision: "deny",
          revision,
          confirmToken,
          ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
        };
      } else if (
        opts.action === "reconfirm" ||
        ((target?.requiresReconfirmation || target?.requiresReconfirm) &&
          effectiveEditedInput === undefined)
      ) {
        payload = {
          approvalId,
          action: "reconfirm",
          decision: "allow",
          revision,
          confirmToken,
          ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
        };
      } else if (
        opts.action === "edit_and_approve" ||
        effectiveEditedInput !== undefined
      ) {
        // R06: Edited input MUST ban `allow_always` -> force single-use `"allow"`
        payload = {
          approvalId,
          action: "edit_and_approve",
          decision: "allow",
          revision,
          confirmToken,
          updatedInput: effectiveEditedInput ?? {},
          ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
        };
      } else {
        payload = {
          approvalId,
          action: "approve",
          decision: decision === "allow_always" ? "allow_always" : "allow",
          revision,
          confirmToken,
          ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
        };
      }
    } else {
      payload = {
        approvalId,
        decision,
        ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
        ...(effectiveEditedInput !== undefined
          ? { updatedInput: effectiveEditedInput }
          : {}),
        ...(opts.revision !== undefined ? { revision: opts.revision } : {}),
        ...(opts.confirmToken !== undefined
          ? { confirmToken: opts.confirmToken }
          : {}),
      };
    }

    try {
      const res = await api.approval.decide(payload);
      if (res && res.ok === false) {
        set((s) => {
          const nextSubmitting = { ...s.submittingApprovalIds };
          delete nextSubmitting[approvalId];
          return {
            submittingApprovalIds: nextSubmitting,
            pendingApprovals: s.pendingApprovals.map((a) =>
              a.id === approvalId
                ? {
                    ...a,
                    validationError: res.error ?? "审批提交被拒绝，请核对后重试",
                  }
                : a,
            ),
          };
        });
        if (res.error) get().showToast(res.error);
        return;
      }
      set((s) => {
        const nextSubmitting = { ...s.submittingApprovalIds };
        delete nextSubmitting[approvalId];
        return { submittingApprovalIds: nextSubmitting };
      });
      void get().refreshSessions();
    } catch {
      set((s) => {
        const nextSubmitting = { ...s.submittingApprovalIds };
        delete nextSubmitting[approvalId];
        return { submittingApprovalIds: nextSubmitting };
      });
      get().showToast("提交审批结果失败，请重试");
    }
  },

  async answerDialog(dialogId, answer) {
    const api = getNavisApi();
    const targetDialog = get().pendingDialogs.find((d) => d.id === dialogId);
    await api.approval.answerDialog({ dialogId, ...answer });
    set((s) => {
      const nextDialogs = s.pendingDialogs.filter((d) => d.id !== dialogId);
      const targetSessionId = targetDialog?.sessionId ?? s.activeSession?.id;
      const remainingForSession = targetSessionId
        ? nextDialogs.filter((d) => d.sessionId === targetSessionId).length
        : 0;
      const shouldResume = remainingForSession === 0;
      const nextActive =
        shouldResume &&
        s.activeSession &&
        (!targetDialog || s.activeSession.id === targetDialog.sessionId) &&
        s.activeSession.status === "waiting_dialog"
          ? { ...s.activeSession, status: "running" as const }
          : s.activeSession;
      const nextSessions =
        shouldResume && targetSessionId
          ? s.sessions.map((sess) =>
              sess.id === targetSessionId && sess.status === "waiting_dialog"
                ? { ...sess, status: "running" as const }
                : sess,
            )
          : s.sessions;
      return {
        pendingDialogs: nextDialogs,
        activeSession: nextActive,
        sessions: nextSessions,
      };
    });
  },

  async refreshModelsAndAuth() {
    const api = getNavisApi();
    const prev = get();
    const [profiles, gatewayStatus, agentModelConfig, usageSummary] =
      await Promise.all([
        safeIpcCall(() => api.models.listProfiles(), prev.profiles),
        safeIpcCall(() => api.models.getGatewayStatus(), prev.gatewayStatus),
        safeIpcCall(() => api.models.getAgentConfig(), prev.agentModelConfig),
        safeIpcCall(() => api.models.getUsageSummary(), prev.usageSummary),
      ]);
    set({ profiles, gatewayStatus, agentModelConfig, usageSummary });
  },

  async saveModelProfile(req) {
    const saved = await getNavisApi().models.saveProfile(req);
    await get().refreshModelsAndAuth();
    get().showToast(`已保存模型「${getProfileDisplayName(saved)}」`);
    return saved;
  },

  async deleteModelProfile(id) {
    await getNavisApi().models.deleteProfile({ id });
    await get().refreshModelsAndAuth();
    get().showToast("已移除该模型配置");
  },

  async testModelProfile(id) {
    return getNavisApi().models.testProfile({ id });
  },

  async fetchProfileModels(req) {
    const res = await getNavisApi().models.fetchModels(req);
    if (res.ok && req.persist !== false && req.id) {
      await get().refreshModelsAndAuth();
    }
    return res;
  },

  async saveAgentModelConfig(config) {
    const saved = await getNavisApi().models.saveAgentConfig(config);
    set({ agentModelConfig: saved });
    get().showToast("已保存 Agent 调度模型配置");
    return saved;
  },

  async refreshVmStatus() {
    const vmStatus = await getNavisApi().vm.getStatus();
    set({ vmStatus });
  },

  async startVm() {
    const startedAt = Date.now();
    try {
      const vmStatus = await navisToast.runAsync(
        "navis:vm:lifecycle",
        "正在启动 Micro-VM 沙箱…",
        () => getNavisApi().vm.startVM(),
        {
          onSuccess: () => {
            const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
            return {
              title: `Micro-VM 沙箱已就绪（${secs}s）`,
              opts: { duration: 3500 },
            };
          },
          onError: (err) => ({
            title: "Micro-VM 沙箱启动失败",
            opts: {
              description: err instanceof Error ? err.message : String(err),
            },
          }),
        },
      );
      set({ vmStatus, toastMessage: "Micro-VM 沙箱已启动" });
    } catch (err) {
      set({ toastMessage: err instanceof Error ? err.message : String(err) });
      await get().refreshVmStatus();
    }
  },

  async stopVm() {
    try {
      const vmStatus = await getNavisApi().vm.stopVM();
      set({ vmStatus, toastMessage: "Micro-VM 沙箱已停止" });
      navisToast.info("Micro-VM 沙箱已停止", {
        id: "navis:vm:lifecycle",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      navisToast.error("Micro-VM 沙箱停止失败", {
        id: "navis:vm:lifecycle",
        description: msg,
      });
      set({ toastMessage: msg });
      await get().refreshVmStatus();
    }
  },

  async setExecutionMode(req) {
    try {
      const vmStatus = await getNavisApi().vm.setExecutionMode(req);
      set({ vmStatus });
      get().showToast(
        req.mode === "vm" ? "已切换为自动 VM 沙箱托管" : "已切换为本地隔离工作区模式",
      );
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async toggleSkill(skillId, enabled) {
    const prevSkills = get().skills;
    set((s) => ({
      skills: s.skills.map((sk) =>
        sk.id === skillId ? { ...sk, enabled } : sk,
      ),
    }));
    try {
      await getNavisApi().skills.toggleSkill({ skillId, enabled });
      const skills = await getNavisApi().skills.listSkills();
      set({ skills });
    } catch (err) {
      set({ skills: prevSkills });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async addMcpServer(req) {
    await getNavisApi().mcp.addServer(req);
    const mcpServers = await getNavisApi().mcp.listServers();
    set({ mcpServers });
    get().showToast(`已添加 MCP 服务「${req.name}」`);
  },

  async removeMcpServer(serverId) {
    await getNavisApi().mcp.removeServer({ serverId });
    const mcpServers = await getNavisApi().mcp.listServers();
    set({ mcpServers });
    get().showToast("已移除 MCP 服务");
  },

  async toggleMcpServer(serverId, enabled) {
    await getNavisApi().mcp.toggleServer({ serverId, enabled });
    const mcpServers = await getNavisApi().mcp.listServers();
    set({ mcpServers });
  },

  async reloadMcpServer(serverId) {
    const serverName =
      get().mcpServers.find((srv) => srv.id === serverId)?.name ?? serverId;
    try {
      const mcpServers = await navisToast.runAsync(
        `navis:mcp:${serverId}`,
        `正在重连 MCP ${serverName}…`,
        async () => {
          await getNavisApi().mcp.reloadServer({ serverId });
          return getNavisApi().mcp.listServers();
        },
        {
          onSuccess: (servers) => {
            const refreshed = servers.find((srv) => srv.id === serverId);
            const toolCount = refreshed?.toolCount ?? 0;
            return {
              title:
                toolCount > 0
                  ? `已重连 ${serverName} · 可用 ${toolCount} 个工具`
                  : `已触发 MCP ${serverName} 重连`,
              opts: { duration: 3500 },
            };
          },
          onError: (err) => ({
            title: `MCP ${serverName} 重连失败`,
            opts: {
              description: err instanceof Error ? err.message : String(err),
            },
          }),
        },
      );
      set({ mcpServers, toastMessage: "已触发 MCP 服务重连" });
    } catch {
      // error toast already emitted by navisToast.runAsync
    }
  },

  async createSchedule(req) {
    await getNavisApi().schedules.createSchedule(req);
    const schedules = await getNavisApi().schedules.listSchedules();
    set({ schedules });
    get().showToast(`已创建定时任务「${req.name}」`);
  },

  async toggleSchedule(scheduleId, enabled) {
    await getNavisApi().schedules.toggleSchedule({ scheduleId, enabled });
    const schedules = await getNavisApi().schedules.listSchedules();
    set({ schedules });
  },

  async deleteSchedule(scheduleId) {
    await getNavisApi().schedules.deleteSchedule({ scheduleId });
    const schedules = await getNavisApi().schedules.listSchedules();
    set({ schedules });
    get().showToast("已删除定时任务");
  },

  async runScheduleNow(scheduleId) {
    const res = await getNavisApi().schedules.runNow({ scheduleId });
    const schedules = await getNavisApi().schedules.listSchedules();
    set({ schedules });
    if (res.sessionId) {
      await get().refreshSessions();
      await get().selectSession(res.sessionId);
    }
  },

  applyCoworkEvent(event) {
    if (
      event.type === "approval.resolved" &&
      Object.hasOwn(get().resolvedApprovalsById, event.approvalId)
    ) {
      return;
    }
    if (event.type === "approval.resolved" && event.outcome === "rejected" && event.toolCallId) {
      markToolCallDenied(event.sessionId, event.toolCallId);
    }

    set((state) => {
      if (event.type === "session.title") {
        return {
          activeSession:
            state.activeSession?.id === event.sessionId
              ? { ...state.activeSession, title: event.title }
              : state.activeSession,
          sessions: state.sessions.map((s) =>
            s.id === event.sessionId ? { ...s, title: event.title } : s,
          ),
        };
      }
      if (event.type === "mcp.status") {
        return {
          mcpServers: state.mcpServers.map((srv) =>
            srv.id === event.serverId
              ? {
                  ...srv,
                  status: event.status,
                  toolCount: event.toolCount,
                  tools: event.tools,
                  lastError: event.lastError,
                }
              : srv,
          ),
        };
      }

      if (event.type === "queue.updated") {
        const prevQ =
          state.queueBySession[event.sessionId] ?? createEmptyQueueState();
        const pauseReason = event.paused
          ? (event.followUp[0]?.lastStartError ?? prevQ.pauseReason ?? null)
          : null;
        const nextQueueState: SessionQueueState = {
          steering: event.steering,
          followUp: event.followUp,
          paused: event.paused,
          pauseReason,
          unwinding: event.unwinding,
          canResume: event.canResume,
        };
        const nextQueueBySession = { ...state.queueBySession };
        const nextQueuedBySession = { ...state.queuedBySession };
        if (
          event.followUp.length > 0 ||
          event.steering.length > 0 ||
          event.paused ||
          event.unwinding
        ) {
          nextQueueBySession[event.sessionId] = nextQueueState;
        } else {
          delete nextQueueBySession[event.sessionId];
        }
        if (event.followUp.length > 0) {
          nextQueuedBySession[event.sessionId] = event.followUp;
        } else {
          delete nextQueuedBySession[event.sessionId];
        }
        return {
          queueBySession: nextQueueBySession,
          queuedBySession: nextQueuedBySession,
        };
      }

      if (event.type === "session.tree.updated") {
        const prevTree = state.sessionTreeBySession[event.sessionId];
        const nextTree: SessionTreeSnapshot = {
          sessionId: event.sessionId,
          activeLeafId: event.activeLeafId,
          branchCount: event.branchCount ?? prevTree?.branchCount ?? 0,
          nodes: event.nodes ?? prevTree?.nodes ?? [],
        };
        return {
          sessionTreeBySession: {
            ...state.sessionTreeBySession,
            [event.sessionId]: nextTree,
          },
          activeSession:
            state.activeSession?.id === event.sessionId
              ? { ...state.activeSession, activeLeafId: event.activeLeafId }
              : state.activeSession,
        };
      }

      if (event.type === "compaction.status") {
        const nextCompaction: CompactionState = {
          phase: event.phase,
          reason: event.reason,
          tokensBefore: event.tokensBefore,
          tokensAfter: event.tokensAfter,
          summary: event.summary,
          error: event.error,
          updatedAt: event.timestamp,
        };
        return {
          compactionBySession: {
            ...state.compactionBySession,
            [event.sessionId]: nextCompaction,
          },
          activeSession:
            state.activeSession?.id === event.sessionId &&
            event.phase === "completed" &&
            event.tokensAfter !== undefined
              ? { ...state.activeSession, contextTokens: event.tokensAfter }
              : state.activeSession,
        };
      }

      if (event.type === "skill.activated") {
        const prevList = state.activatedSkillsBySession[event.sessionId] ?? [];
        const record: ActivatedSkillRecord = {
          skillName: event.skillName,
          skillPath: event.skillPath,
          skillId: event.skillId,
          toolCallId: event.toolCallId,
          source: event.source,
          timestamp: event.timestamp,
        };
        const deduped = prevList.filter(
          (item) =>
            !(
              item.skillPath === record.skillPath &&
              item.toolCallId === record.toolCallId
            ),
        );
        return {
          activatedSkillsBySession: {
            ...state.activatedSkillsBySession,
            [event.sessionId]: [...deduped, record],
          },
        };
      }

      if (event.type === "tool.delta") {
        const prev = state.toolDeltasByToolId[event.toolCallId] ?? {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          stdout: "",
          stderr: "",
          output: "",
          updatedAt: event.timestamp,
        };
        const text = event.chunk ?? event.delta ?? "";
        const nextStdout =
          event.stream === "stdout" || !event.stream
            ? prev.stdout + text
            : prev.stdout;
        const nextStderr =
          event.stream === "stderr" ? prev.stderr + text : prev.stderr;
        const nextOutput =
          event.stream === "progress" ? prev.output : prev.output + text;
        return {
          toolDeltasByToolId: {
            ...state.toolDeltasByToolId,
            [event.toolCallId]: {
              ...prev,
              toolName: event.toolName ?? prev.toolName,
              stdout: nextStdout,
              stderr: nextStderr,
              output: nextOutput,
              page: event.progress?.currentPage ?? event.page ?? prev.page,
              totalPages:
                event.progress?.totalPages ??
                event.totalPages ??
                prev.totalPages,
              pageRange: event.progress?.pageRange ?? prev.pageRange,
              phase: event.progress?.phase ?? prev.phase,
              updatedAt: event.timestamp,
            },
          },
        };
      }

      let pendingApprovals = state.pendingApprovals;
      let submittingApprovalIds = state.submittingApprovalIds;
      let resolvedApprovalsById = state.resolvedApprovalsById;
      let pendingDialogs = state.pendingDialogs;
      let queueBySession = state.queueBySession;

      if (event.type === "approval.requested") {
        const enriched: StorePendingApproval = {
          ...event.approval,
          requiresReconfirm: event.approval.requiresReconfirmation,
          allowAlwaysAllowed: computeAllowAlwaysAllowed(event.approval),
        };
        pendingApprovals = [
          ...pendingApprovals.filter((a) => a.id !== event.approval.id),
          enriched,
        ];
      } else if (event.type === "approval.updated") {
        // R06: Update Channel B approval card in-place without unmounting!
        if (submittingApprovalIds[event.approvalId]) {
          const copy = { ...submittingApprovalIds };
          delete copy[event.approvalId];
          submittingApprovalIds = copy;
        }
        pendingApprovals = pendingApprovals.map((existing) => {
          if (existing.id !== event.approvalId) return existing;
          const nextRequiresReconfirm =
            event.requiresReconfirmation ??
            (event.status === "reconfirm_required"
              ? true
              : event.status === "validation_error"
                ? existing.requiresReconfirmation
                : existing.requiresReconfirmation);
          const nextRiskLevel = event.riskLevel ?? existing.riskLevel;
          const nextEditedInput = event.input ?? existing.editedInput;
          const nextOriginalInput =
            event.originalInput ?? existing.originalInput;
          const updated: StorePendingApproval = {
            ...existing,
            revision: event.revision,
            confirmToken: event.confirmToken,
            validationError: event.validationError,
            riskLevel: nextRiskLevel,
            ...(event.riskReason !== undefined
              ? { riskReason: event.riskReason }
              : {}),
            ...(event.title !== undefined ? { title: event.title } : {}),
            ...(event.summary !== undefined ? { summary: event.summary } : {}),
            ...(event.input !== undefined ? { input: event.input } : {}),
            ...(nextEditedInput !== undefined
              ? { editedInput: nextEditedInput }
              : {}),
            ...(event.diffPreview !== undefined
              ? { diffPreview: event.diffPreview }
              : {}),
            ...(nextOriginalInput !== undefined
              ? { originalInput: nextOriginalInput }
              : {}),
            ...(event.editableInput !== undefined
              ? { editableInput: event.editableInput }
              : {}),
            requiresReconfirmation: nextRequiresReconfirm,
            requiresReconfirm: nextRequiresReconfirm,
          };
          updated.allowAlwaysAllowed = computeAllowAlwaysAllowed(updated);
          return updated;
        });
      } else if (event.type === "approval.resolved") {
        // R06 & R07: Authoritative card removal & terminal outcome convergence
        const matched = findPendingApprovalForResolution(pendingApprovals, event);
        const canonicalId = matched?.id ?? event.approvalId;
        if (matched) {
          pendingApprovals = pendingApprovals.filter((card) => card !== matched);
        }
        if (submittingApprovalIds[canonicalId]) {
          const copy = { ...submittingApprovalIds };
          delete copy[canonicalId];
          submittingApprovalIds = copy;
        }
        const record: ResolvedApprovalRecord = {
          approvalId: canonicalId,
          sessionId: event.sessionId,
          outcome: event.outcome,
          toolCallId: event.toolCallId ?? matched?.toolCallId,
          invocationId: event.invocationId ?? matched?.invocationId,
          reason: event.reason,
          edited: event.edited,
          originalInput: event.originalInput ?? matched?.originalInput,
          editedInput: event.editedInput ?? matched?.editedInput,
          resolvedAt: event.timestamp,
        };
        resolvedApprovalsById = {
          ...resolvedApprovalsById,
          [canonicalId]: record,
        };
      } else if (event.type === "dialog.requested") {
        pendingDialogs = [
          ...pendingDialogs.filter((d) => d.id !== event.dialog.id),
          event.dialog,
        ];
      }

      if (
        event.type === "turn.done" &&
        (event.status === "cancelled" || event.status === "failed" || event.isError)
      ) {
        const curQ = queueBySession[event.sessionId];
        if (curQ && curQ.followUp.length > 0) {
          queueBySession = {
            ...queueBySession,
            [event.sessionId]: {
              ...curQ,
              paused: true,
              pauseReason: event.error ?? curQ.pauseReason,
            },
          };
        }
      }

      let activeSession = state.activeSession;
      let inspectorOpen = state.inspectorOpen;
      let inspectorTab = state.inspectorTab;

      if (activeSession && activeSession.id === event.sessionId) {
        const nextTimeline = foldTimeline(activeSession.timeline, event);
        const nextOutputs =
          event.type === "output.updated"
            ? event.outputs
            : activeSession.outputs;
        const nextMounts =
          event.type === "mounts.updated"
            ? event.mounts
            : activeSession.mounts;
        if (
          state.appSettings.autoOpenOutputs &&
          event.type === "output.updated" &&
          event.presentedPaths &&
          event.presentedPaths.length > 0
        ) {
          inspectorOpen = true;
          inspectorTab = "outputs";
        }
        const remainingApprovals = pendingApprovals.filter(
          (a) => a.sessionId === activeSession!.id,
        ).length;
        const nextStatus =
          event.type === "queue.started"
            ? "running"
            : event.type === "approval.requested"
            ? "waiting_approval"
            : event.type === "approval.resolved"
              ? remainingApprovals === 0 &&
                activeSession.status === "waiting_approval"
                ? "running"
                : activeSession.status
              : event.type === "dialog.requested"
                ? "waiting_dialog"
                : event.type === "turn.done"
                  ? event.isError || event.status === "failed"
                    ? "error"
                    : "idle"
                  : event.type === "error"
                    ? "error"
                    : activeSession.status;

        activeSession = {
          ...activeSession,
          status: nextStatus,
          ...(event.type === "output.updated" && event.presentedByTurn
            ? { presentedByTurn: event.presentedByTurn }
            : {}),
          ...(event.type === "turn.done"
            ? { contextTokens: event.contextTokens }
            : {}),
          mounts: nextMounts,
          mountCount: nextMounts.filter((m) => m.mode !== "off").length,
          outputs: nextOutputs,
          outputCount: nextOutputs.length,
          timeline: nextTimeline,
          pendingApprovals: remainingApprovals,
        };
      }

      const sessions = state.sessions.map((s) => {
        if (s.id !== event.sessionId) return s;
        const remainingForSess = pendingApprovals.filter(
          (a) => a.sessionId === s.id,
        ).length;
        return {
          ...s,
          status:
            event.type === "queue.started"
              ? "running"
              : event.type === "approval.requested"
              ? "waiting_approval"
              : event.type === "approval.resolved"
                ? remainingForSess === 0 && s.status === "waiting_approval"
                  ? "running"
                  : s.status
                : event.type === "dialog.requested"
                  ? "waiting_dialog"
                  : event.type === "turn.done"
                    ? event.isError || event.status === "failed"
                      ? "error"
                      : "idle"
                    : event.type === "error"
                      ? "error"
                      : s.status,
          mountCount:
            event.type === "mounts.updated"
              ? event.mounts.filter((m) => m.mode !== "off").length
              : s.mountCount,
          outputCount:
            event.type === "output.updated"
              ? event.outputs.length
              : s.outputCount,
          pendingApprovals: remainingForSess,
          updatedAt: event.timestamp,
        };
      });

      return {
        unreadSessions:
          event.type === "turn.done" &&
          !event.isError &&
          (activeSession?.id !== event.sessionId ||
            state.activeView !== "cowork")
            ? { ...state.unreadSessions, [event.sessionId]: true }
            : state.unreadSessions,
        pendingApprovals,
        submittingApprovalIds,
        resolvedApprovalsById,
        pendingDialogs,
        queueBySession,
        activeSession,
        sessions,
        inspectorOpen,
        inspectorTab,
      };
    });
    if (event.type === "queue.updated") {
      const head = event.followUp[0];
      scheduleQueueDispatch(
        event.sessionId,
        event.readyForDispatch && head
          ? () => { void get().dispatchNextQueued(event.sessionId, head.id); }
          : undefined,
      );
    }

    // Scenario 18: Cross-workspace background Cowork notifications (K8s/SSH -> Cowork jump)
    const afterState = get();
    if (afterState.activeView !== "cowork") {
      if (event.type === "approval.requested") {
        navisToast.warning(`后台任务等待审批：${event.approval.title}`, {
          id: `navis:bg:${event.sessionId}`,
          duration: TOAST_DURATION.persistent,
          action: {
            label: "立即处理",
            onClick: () => {
              get().setActiveView("cowork");
              void get().selectSession(event.sessionId);
            },
          },
        });
      } else if (event.type === "turn.done" && !event.isError) {
        const sessTitle =
          afterState.sessions.find((s) => s.id === event.sessionId)?.title ??
          "后台会话";
        navisToast.info("后台任务已完成", {
          id: `navis:bg:${event.sessionId}`,
          description: sessTitle,
          duration: TOAST_DURATION.actionable,
          action: {
            label: "立即处理",
            onClick: () => {
              get().setActiveView("cowork");
              void get().selectSession(event.sessionId);
            },
          },
        });
      }
    }
    if (event.type === "approval.resolved") {
      const stillPending = afterState.pendingApprovals.some(
        (a) => a.sessionId === event.sessionId,
      );
      if (!stillPending) {
        navisToast.dismiss(`navis:bg:${event.sessionId}`);
      }
    }
    // Scenario 14: Surface API lease / upstream rate-limit / gateway errors with dedup
    if (
      event.type === "error" &&
      (event.code === "PROXY_LEASE_UNAVAILABLE" ||
        /429|rate.?limit|lease|5\d\d|ECONN|network|网关|限流/i.test(event.message ?? ""))
    ) {
      const profileId =
        afterState.activeSession?.profileId ??
        afterState.sessions.find((s) => s.id === event.sessionId)?.profileId ??
        "default";
      const leaseUnavailable = event.code === "PROXY_LEASE_UNAVAILABLE";
      navisToast.error("模型网关连接异常", {
        id: `navis:llm:error:${profileId}`,
        description: event.message,
        action: {
          label: leaseUnavailable ? "开发者设置" : "模型设置",
          onClick: () => get().openSettings(leaseUnavailable ? "developer" : "models"),
        },
      });
    }
  },
}));

import {
  type AddMcpServerRequest,
  AgentModelConfig,
  ApprovalDecision,
  AppSettings,
  AppSettingsPatch,
  CompactSessionResult,
  CoworkEvent,
  CoworkSession,
  CoworkSessionSummary,
  CreateScheduleRequest,
  CreateSessionRequest,
  DEFAULT_APP_SETTINGS,
  FetchProfileModelsRequest,
  FetchProfileModelsResult,
  GatewayStatus,
  McpServerConfig,
  ModelProfile,
  MountMode,
  normalizePermissionMode,
  OutputPreview,
  PendingApproval,
  PendingDialog,
  PermissionMode,
  PlatformInfo,
  SaveModelProfileRequest,
  ScheduleItem,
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
import { create } from "zustand";
import { turnExpansionStore } from "../components/turnStatus/turnExpansionStore";
import {
  disposeSessionChat,
  forceSyncSessionChat,
  getSessionChat,
  markToolCallDenied,
  resetAllSessionChats,
} from "../lib/chat/sessionChatRegistry";
import {
  formatCompactTokens,
  getConfiguredProfiles,
  getProfileDisplayName,
} from "../lib/modelConfig";
import { getNavisApi } from "../lib/navisClient";
import { type ToastTone, useToastStore } from "./useToastStore";

export type NavView = "cowork" | "k8s" | "ssh" | "skills-mcp" | "schedules";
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
export type InspectorTab = "workspace" | "outputs";
export type ThinkingEffort = "min" | "low" | "med" | "high" | "max";

export interface QueuedDraftItem {
  id: string;
  text: string;
  attachments: string[];
  thinkingEnabled: boolean;
  thinkingEffort: ThinkingEffort;
  steering?: Promise<boolean>;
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

interface AppState {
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
  pendingApprovals: PendingApproval[];
  pendingDialogs: PendingDialog[];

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
  updateQueue(sessionId: string, update: (items: QueuedDraftItem[]) => QueuedDraftItem[]): void;
  sendNextQueued(sessionId: string): void;
  prepareSessionForSend(
    text: string,
    attachments?: string[],
  ): Promise<CoworkSession | null>;
  sendMessage(text: string, attachments?: string[]): Promise<void>;
  interruptActiveSession(): Promise<void>;
  compactSession(sessionId?: string): Promise<CompactSessionResult | null>;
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
    reason?: string,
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
              ? Math.max(0, Date.parse(event.timestamp) - Date.parse(e.startedAt))
              : e.durationMs;
        return {
          ...e,
          status: event.status,
          summary: event.summary,
          steps: e.steps?.map((st) =>
            st.status === "running"
              ? {
                  ...st,
                  status:
                    event.status === "error" ? ("error" as const) : ("done" as const),
                }
              : st,
          ),
          durationMs: elapsed,
          toolCount: event.toolCount ?? e.toolCount,
          tokens: event.tokens ?? e.tokens,
        };
      });
    case "user.steered":
      return [...next, {
        id: event.entryId,
        kind: "user",
        text: event.text,
        attachments: event.attachments,
        timestamp: event.timestamp,
      }];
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

let lastBridgedToastId: string | null = null;

function inferToastTone(msg: string): ToastTone {
  if (/失败|错误|error|failed/i.test(msg)) return "error";
  if (/成功|已保存|已复制|已完成/.test(msg)) return "success";
  return "info";
}

async function safeIpcCall<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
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
  activeSessionId: null,
  activeSession: null,
  pendingApprovals: [],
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
      get().showToast(`存储目录已迁移至 ${res.rootDir}`);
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
      get().showToast("已恢复默认存储目录");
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
    if (lastBridgedToastId) {
      useToastStore.getState().dismiss(lastBridgedToastId);
      lastBridgedToastId = null;
    }
    set({ toastMessage: null });
  },
  showToast: (msg) => {
    lastBridgedToastId = useToastStore.getState().push({
      tone: inferToastTone(msg),
      title: msg,
    });
    set({ toastMessage: msg });
  },
  closePreview: () => set({ previewArtifact: null, previewModalOpen: false }),
  setPreviewModalOpen: (open) => set({ previewModalOpen: open }),

  async bootstrap() {
    set({ queuedBySession: {} });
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

    let activeSession: CoworkSession | null = null;
    let activeSessionId: string | null = null;
    if (sessions.length > 0) {
      activeSessionId = sessions[0].id;
      activeSession = await safeIpcCall(
        () => api.cowork.getSession({ sessionId: activeSessionId! }),
        null,
      );
    }

    set({
      initialized: true,
      platformInfo,
      isMaximized,
      sessions,
      activeSessionId,
      activeSession,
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
    const session = await api.cowork.getSession({ sessionId });
    if (session) {
      forceSyncSessionChat(session, get().pendingApprovals);
    }
    set({
      activeView: "cowork",
      activeSessionId: sessionId,
      activeSession: session,
      previewArtifact: null,
      previewModalOpen: false,
      commandPaletteOpen: false,
    });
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
      const nextId = sessions[0]?.id ?? null;
      const nextSession = nextId
        ? await api.cowork.getSession({ sessionId: nextId })
        : null;
      set({
        sessions,
        activeSessionId: nextId,
        activeSession: nextSession,
        previewArtifact: null,
        previewModalOpen: false,
      });
    } else {
      set({ sessions });
    }
  },

  updateQueue(sessionId, update) {
    set((s) => {
      const queuedBySession = { ...s.queuedBySession };
      const items = update(queuedBySession[sessionId] ?? []);
      if (items.length) queuedBySession[sessionId] = items;
      else delete queuedBySession[sessionId];
      return { queuedBySession };
    });
  },

  sendNextQueued(sessionId) {
    const state = get();
    const head = state.queuedBySession[sessionId]?.[0];
    const chat = getSessionChat(sessionId);
    const session = state.activeSession?.id === sessionId
      ? state.activeSession
      : state.sessions.find((s) => s.id === sessionId);
    if (
      !head || head.steering || !chat || !session ||
      (session.status !== "idle" && session.status !== "error") ||
      state.pendingApprovals.some((a) => a.sessionId === sessionId) ||
      state.pendingDialogs.some((d) => d.sessionId === sessionId)
    ) return;

    const { id, text, attachments, thinkingEnabled, thinkingEffort } = head;
    const timestamp = new Date().toISOString();
    const entry: TimelineEntry = { id, kind: "user", text, attachments, timestamp };
    state.updateQueue(sessionId, (items) => items.slice(1));
    set((s) => ({
      sessions: s.sessions.map((item) =>
        item.id === sessionId ? { ...item, status: "running" } : item,
      ),
      activeSession: s.activeSession?.id === sessionId
        ? {
            ...s.activeSession,
            status: "running",
            timeline: [...s.activeSession.timeline, entry],
          }
        : s.activeSession,
    }));
    void chat.sendMessage(
      {
        id,
        role: "user",
        parts: [{ type: "text", text }],
        metadata: { timestamp, timelineEntryId: id, attachments },
      },
      { body: { attachments, thinkingEnabled, thinkingEffort } },
    );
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

    let session = get().activeSession;
    if (!session) {
      session = await get().createSession();
      if (!session) return null;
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
    const trimmedTitle = text.trim().slice(0, 36);
    set((s) => ({
      activeSession: s.activeSession
        ? {
            ...s.activeSession,
            title:
              s.activeSession.timeline.length === 0 &&
              (s.activeSession.title === "New Cowork Session" ||
                s.activeSession.title === "新任务") &&
              trimmedTitle
                ? trimmedTitle
                : s.activeSession.title,
            status: "running",
            timeline: [...s.activeSession.timeline, optimisticEntry],
          }
        : null,
    }));

    return get().activeSession ?? session;
  },

  async sendMessage(text, attachments) {
    const api = getNavisApi();
    const state = get();
    const configured = getConfiguredProfiles(state.profiles);
    if (configured.length === 0) {
      get().showToast("尚未配置可用模型，请先添加 API 密钥或外部网关。");
      set({ settingsOpen: true, settingsTab: "models" });
      return;
    }

    let session = get().activeSession;
    if (!session) {
      session = await get().createSession();
      if (!session) return;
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

    set((s) => ({
      activeSession: s.activeSession
        ? {
            ...s.activeSession,
            title:
              s.activeSession.timeline.length === 0 &&
              (s.activeSession.title === "New Cowork Session" ||
                s.activeSession.title === "新任务")
                ? text.trim().slice(0, 36)
                : s.activeSession.title,
            status: "running",
            timeline: [...s.activeSession.timeline, optimisticEntry],
          }
        : null,
    }));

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
    await getNavisApi().cowork.interruptSession({ sessionId: id });
    set((s) => ({
      activeSession: s.activeSession
        ? { ...s.activeSession, status: "idle" }
        : null,
    }));
    await get().refreshSessions();
  },

  async compactSession(sessionId) {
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
    try {
      const res = await getNavisApi().cowork.compactSession({
        sessionId: targetId,
      });
      if (!res.ok) {
        get().showToast(res.message || "压缩会话上下文失败");
        return res;
      }
      if (!res.compacted) {
        get().showToast(res.message || "当前上下文较精简，暂无需压缩");
        return res;
      }
      set((s) => s.activeSession?.id === targetId
        ? { activeSession: { ...s.activeSession, contextTokens: res.afterTokens } }
        : s,
      );
      const beforeLabel =
        formatCompactTokens(res.beforeTokens) || String(res.beforeTokens);
      const afterLabel =
        formatCompactTokens(res.afterTokens) || String(res.afterTokens);
      const tokenDetail =
        res.beforeTokens > 0 ? `（${beforeLabel} → ${afterLabel} tokens）` : "";
      get().showToast(
        res.message && /token/i.test(res.message)
          ? res.message
          : `已完成上下文压缩${tokenDetail}`,
      );
      return res;
    } catch (err) {
      get().showToast(
        `压缩上下文失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  },

  async setSessionModel(profileId, model) {
    const chosen = get().profiles.find((p) => p.id === profileId);
    const session = get().activeSession;
    const targetModel = model ?? chosen?.model ?? "";
    if (!session) {
      await get().createSession({
        profileId,
        model: targetModel || undefined,
      });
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
      set({ activeSession: prevSession, sessions: prevSessions });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async setSessionPermissionMode(mode) {
    writeStoredPermissionMode(mode);
    const session = get().activeSession;
    if (!session) {
      set({ defaultPermissionMode: mode });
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
      set({
        activeSession: prevSession,
        sessions: prevSessions,
        defaultPermissionMode: prevDefault,
      });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async addFolderMount(hostPath, mode = "rw") {
    const api = getNavisApi();
    let folder = hostPath;
    if (!folder) {
      const picked = await api.window.selectFolder({
        title: "选择要挂载的工作文件夹",
      });
      if (!picked) return;
      folder = picked;
    }

    let session = get().activeSession;
    if (!session) {
      await get().createSession({
        initialFolderPath: folder,
        initialFolderMode: mode,
      });
      return;
    }

    try {
      await api.cowork.addFolderMount({
        sessionId: session.id,
        hostPath: folder,
        mode,
      });
      const refreshed = await api.cowork.getSession({ sessionId: session.id });
      set({ activeSession: refreshed });
      await get().refreshSessions();
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async updateFolderMountMode(mountId, mode) {
    const session = get().activeSession;
    if (!session) return;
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
      set({ activeSession: refreshed });
      void get().refreshSessions();
    } catch (err) {
      set({ activeSession: prevSession });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async uploadFiles(filePaths) {
    const api = getNavisApi();
    let files = filePaths;
    if (!files || files.length === 0) {
      files = await api.window.selectFiles({
        title: "选择要上传到当前任务的文件",
        multiple: true,
      });
      if (files.length === 0) return;
    }
    let session = get().activeSession;
    if (!session) {
      session = await get().createSession();
      if (!session) return;
    }
    await api.cowork.uploadFiles({ sessionId: session.id, filePaths: files });
    const refreshed = await api.cowork.getSession({ sessionId: session.id });
    set({ activeSession: refreshed });
    get().showToast(`已上传 ${files.length} 个文件`);
  },

  async removeUploadedFile(sessionId, filename) {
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
    try {
      const uploaded = await getNavisApi().cowork.uploadPastedFile({
        sessionId,
        name,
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
      set({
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
      get().showToast(`已导出至 ${res.exportedPath}`);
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

  async decideApproval(approvalId, decision, reason, updatedInput) {
    const api = getNavisApi();
    const target = get().pendingApprovals.find((a) => a.id === approvalId);

    // Optimistic UI update: immediately dismiss the approval card and transition
    // the matching timeline tool step out of `awaiting_approval` without waiting
    // for IPC round-trips or overwriting live streaming state with getSession().
    set((s) => {
      const nextApprovals = s.pendingApprovals.filter((a) => a.id !== approvalId);
      let nextActive = s.activeSession;
      if (nextActive && (!target || nextActive.id === target.sessionId)) {
        const nextTimeline = [...nextActive.timeline];
        let matchedIdx = -1;
        if (target?.toolCallId) {
          for (let i = nextTimeline.length - 1; i >= 0; i--) {
            const entry = nextTimeline[i];
            if (
              entry.kind === "tool" &&
              entry.toolId === target.toolCallId &&
              entry.status === "awaiting_approval"
            ) {
              matchedIdx = i;
              break;
            }
          }
        }
        if (matchedIdx === -1) {
          for (let i = nextTimeline.length - 1; i >= 0; i--) {
            const entry = nextTimeline[i];
            if (entry.kind === "tool" && entry.status === "awaiting_approval") {
              if (!target || entry.toolName === target.toolName) {
                matchedIdx = i;
                break;
              }
              if (matchedIdx === -1) {
                matchedIdx = i;
              }
            }
          }
        }
        if (matchedIdx !== -1) {
          const matched = nextTimeline[matchedIdx];
          if (matched.kind === "tool") {
            if (decision === "deny") {
              markToolCallDenied(nextActive.id, matched.toolId);
            }
            nextTimeline[matchedIdx] = {
              ...matched,
              status: decision === "deny" ? "denied" : "running",
            };
          }
        }
        if (decision === "deny" && target?.toolCallId) {
          markToolCallDenied(nextActive.id, target.toolCallId);
        }
        const remainingForSession = nextApprovals.filter(
          (a) => a.sessionId === nextActive!.id,
        ).length;
        nextActive = {
          ...nextActive,
          timeline: nextTimeline,
          pendingApprovals: remainingForSession,
          status:
            remainingForSession === 0 && nextActive.status === "waiting_approval"
              ? "running"
              : nextActive.status,
        };
      }
      return {
        pendingApprovals: nextApprovals,
        activeSession: nextActive,
      };
    });

    try {
      await api.approval.decide({
        approvalId,
        decision,
        reason,
        ...(updatedInput !== undefined ? { updatedInput } : {}),
      });
      void get().refreshSessions();
    } catch {
      if (target) {
        set((s) => ({
          pendingApprovals: s.pendingApprovals.some((a) => a.id === approvalId)
            ? s.pendingApprovals
            : [...s.pendingApprovals, target],
        }));
      }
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
    try {
      const vmStatus = await getNavisApi().vm.startVM();
      set({ vmStatus });
      get().showToast("Micro-VM 沙箱已启动");
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      await get().refreshVmStatus();
    }
  },

  async stopVm() {
    try {
      const vmStatus = await getNavisApi().vm.stopVM();
      set({ vmStatus });
      get().showToast("Micro-VM 沙箱已停止");
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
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
    await getNavisApi().mcp.reloadServer({ serverId });
    const mcpServers = await getNavisApi().mcp.listServers();
    set({ mcpServers });
    get().showToast("已触发 MCP 服务重连");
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
    set((state) => {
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

      let pendingApprovals = state.pendingApprovals;
      let pendingDialogs = state.pendingDialogs;

      if (event.type === "approval.requested") {
        pendingApprovals = [
          ...pendingApprovals.filter((a) => a.id !== event.approval.id),
          event.approval,
        ];
      } else if (event.type === "dialog.requested") {
        pendingDialogs = [
          ...pendingDialogs.filter((d) => d.id !== event.dialog.id),
          event.dialog,
        ];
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
        const nextStatus =
          event.type === "approval.requested"
            ? "waiting_approval"
            : event.type === "dialog.requested"
              ? "waiting_dialog"
              : event.type === "turn.done"
                ? event.isError
                  ? "error"
                  : "idle"
                : event.type === "error"
                  ? "error"
                  : activeSession.status;

        activeSession = {
          ...activeSession,
          status: nextStatus,
          ...(event.type === "turn.done" ? { contextTokens: event.contextTokens } : {}),
          mounts: nextMounts,
          mountCount: nextMounts.filter((m) => m.mode !== "off").length,
          outputs: nextOutputs,
          outputCount: nextOutputs.length,
          timeline: nextTimeline,
          pendingApprovals: pendingApprovals.filter(
            (a) => a.sessionId === activeSession!.id,
          ).length,
        };
      }

      const sessions = state.sessions.map((s) => {
        if (s.id !== event.sessionId) return s;
        return {
          ...s,
          status:
            event.type === "approval.requested"
              ? "waiting_approval"
              : event.type === "dialog.requested"
                ? "waiting_dialog"
                : event.type === "turn.done"
                  ? event.isError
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
          pendingApprovals: pendingApprovals.filter(
            (a) => a.sessionId === s.id,
          ).length,
          updatedAt: event.timestamp,
        };
      });

      return {
        pendingApprovals,
        pendingDialogs,
        activeSession,
        sessions,
        inspectorOpen,
        inspectorTab,
      };
    });
    if (event.type === "turn.done" && get().queuedBySession[event.sessionId]) {
      // Let the previous transport consume its finish chunk before reusing Chat.
      setTimeout(async () => {
        const queue = get().queuedBySession[event.sessionId] ?? [];
        await Promise.all(queue.map((item) => item.steering));
        get().sendNextQueued(event.sessionId);
      }, 0);
    }
  },
}));

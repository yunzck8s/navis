import { create } from "zustand";
import type {
  AddMcpServerRequest,
  ApprovalDecision,
  AuthStatus,
  CoworkEvent,
  CoworkSession,
  CoworkSessionSummary,
  CreateScheduleRequest,
  CreateSessionRequest,
  McpServerConfig,
  ModelProfile,
  MountMode,
  OutputPreview,
  PendingApproval,
  PendingDialog,
  PermissionMode,
  PlatformInfo,
  SaveModelProfileRequest,
  ScheduleItem,
  SetExecutionModeRequest,
  SkillInfo,
  TestModelProfileResult,
  TimelineEntry,
  TranscriptSearchHit,
  UsageSummary,
  VmStatus,
} from "@navis/ipc-contract";
import { getNavisApi } from "../lib/navisClient";

export type NavView = "cowork" | "models" | "vm" | "skills-mcp" | "schedules";

interface AppState {
  initialized: boolean;
  activeView: NavView;
  theme: "dark" | "light";
  inspectorOpen: boolean;
  isMaximized: boolean;
  platformInfo: PlatformInfo | null;

  sessions: CoworkSessionSummary[];
  activeSessionId: string | null;
  activeSession: CoworkSession | null;
  pendingApprovals: PendingApproval[];
  pendingDialogs: PendingDialog[];

  profiles: ModelProfile[];
  authStatus: AuthStatus | null;
  usageSummary: UsageSummary | null;
  vmStatus: VmStatus | null;
  skills: SkillInfo[];
  mcpServers: McpServerConfig[];
  schedules: ScheduleItem[];

  previewArtifact: OutputPreview | null;
  searchQuery: string;
  searchHits: TranscriptSearchHit[];
  toastMessage: string | null;

  setActiveView(view: NavView): void;
  toggleTheme(): void;
  toggleInspector(): void;
  clearToast(): void;
  showToast(msg: string): void;
  closePreview(): void;

  bootstrap(): Promise<void>;
  refreshSessions(): Promise<void>;
  selectSession(sessionId: string): Promise<void>;
  createSession(req?: CreateSessionRequest): Promise<CoworkSession | null>;
  deleteSession(sessionId: string): Promise<void>;
  sendMessage(text: string, attachments?: string[]): Promise<void>;
  interruptActiveSession(): Promise<void>;
  setSessionModel(profileId: string, model?: string): Promise<void>;
  setSessionPermissionMode(mode: PermissionMode): Promise<void>;
  addFolderMount(hostPath?: string, mode?: MountMode): Promise<void>;
  updateFolderMountMode(mountId: string, mode: MountMode): Promise<void>;
  uploadFiles(filePaths?: string[]): Promise<void>;
  openArtifactPreview(relativePath: string): Promise<void>;
  exportArtifact(relativePath: string): Promise<void>;
  searchTranscripts(query: string): Promise<void>;

  decideApproval(approvalId: string, decision: ApprovalDecision, reason?: string): Promise<void>;
  answerDialog(
    dialogId: string,
    answer: { selectedValues?: string[]; customText?: string; cancelled?: boolean },
  ): Promise<void>;

  refreshModelsAndAuth(): Promise<void>;
  saveModelProfile(req: SaveModelProfileRequest): Promise<ModelProfile>;
  deleteModelProfile(id: string): Promise<void>;
  testModelProfile(id: string): Promise<TestModelProfileResult>;
  triggerOfficialLogin(provider: "claude" | "codex"): Promise<string>;

  refreshVmStatus(): Promise<void>;
  startVm(): Promise<void>;
  stopVm(): Promise<void>;
  setExecutionMode(req: SetExecutionModeRequest): Promise<void>;

  toggleSkill(skillId: string, enabled: boolean): Promise<void>;
  addMcpServer(req: AddMcpServerRequest): Promise<void>;
  removeMcpServer(serverId: string): Promise<void>;
  toggleMcpServer(serverId: string, enabled: boolean): Promise<void>;

  createSchedule(req: CreateScheduleRequest): Promise<void>;
  toggleSchedule(scheduleId: string, enabled: boolean): Promise<void>;
  deleteSchedule(scheduleId: string): Promise<void>;
  runScheduleNow(scheduleId: string): Promise<void>;

  applyCoworkEvent(event: CoworkEvent): void;
}

function foldTimeline(timeline: TimelineEntry[], event: CoworkEvent): TimelineEntry[] {
  const next = [...timeline];
  const last = next[next.length - 1];

  switch (event.type) {
    case "session.init":
      return [
        ...next,
        {
          id: `init-${Date.now()}-${Math.random()}`,
          kind: "session_init",
          harness: event.harness,
          model: event.model,
          cliSessionId: event.cliSessionId,
          mcpStatus: event.mcpStatus,
          timestamp: event.timestamp,
        },
      ];
    case "text.delta":
      if (last && last.kind === "text") {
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
          id: `txt-${Date.now()}-${Math.random()}`,
          kind: "text",
          text: event.delta,
          streaming: true,
          timestamp: event.timestamp,
        },
      ];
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
          timestamp: event.timestamp,
        },
      ];
    case "tool.call":
      return [
        ...next.map((e) =>
          (e.kind === "text" || e.kind === "thinking") && e.streaming
            ? { ...e, streaming: false }
            : e,
        ),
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
              status: event.isError ? "error" : "done",
            }
          : e,
      );
    case "subagent.started":
      return [
        ...next,
        {
          id: `sub-${event.taskId}`,
          kind: "subagent",
          taskId: event.taskId,
          title: event.title,
          description: event.description,
          status: "running",
          progress: [],
          timestamp: event.timestamp,
        },
      ];
    case "subagent.progress":
      return next.map((e) =>
        e.kind === "subagent" && e.taskId === event.taskId
          ? { ...e, progress: [...e.progress, event.message] }
          : e,
      );
    case "subagent.done":
      return next.map((e) =>
        e.kind === "subagent" && e.taskId === event.taskId
          ? { ...e, status: event.status, summary: event.summary }
          : e,
      );
    case "turn.done":
      return [
        ...next.map((e) =>
          (e.kind === "text" || e.kind === "thinking") && e.streaming
            ? { ...e, streaming: false }
            : e,
        ),
        {
          id: `done-${Date.now()}-${Math.random()}`,
          kind: "turn_done",
          durationMs: event.durationMs,
          costUsd: event.costUsd,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          isError: event.isError,
          timestamp: event.timestamp,
        },
      ];
    case "error":
      return [
        ...next.map((e) =>
          (e.kind === "text" || e.kind === "thinking") && e.streaming
            ? { ...e, streaming: false }
            : e,
        ),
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

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  activeView: "cowork",
  theme: "dark",
  inspectorOpen: true,
  isMaximized: false,
  platformInfo: null,

  sessions: [],
  activeSessionId: null,
  activeSession: null,
  pendingApprovals: [],
  pendingDialogs: [],

  profiles: [],
  authStatus: null,
  usageSummary: null,
  vmStatus: null,
  skills: [],
  mcpServers: [],
  schedules: [],

  previewArtifact: null,
  searchQuery: "",
  searchHits: [],
  toastMessage: null,

  setActiveView: (view) => set({ activeView: view }),
  toggleTheme: () =>
    set((s) => ({ theme: s.theme === "dark" ? "light" : "dark" })),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  clearToast: () => set({ toastMessage: null }),
  showToast: (msg) => set({ toastMessage: msg }),
  closePreview: () => set({ previewArtifact: null }),

  async bootstrap() {
    const api = getNavisApi();
    const [
      platformInfo,
      isMaximized,
      sessions,
      pending,
      profiles,
      authStatus,
      usageSummary,
      vmStatus,
      skills,
      mcpServers,
      schedules,
    ] = await Promise.all([
      api.window.getPlatformInfo(),
      api.window.isMaximized(),
      api.cowork.listSessions(),
      api.approval.listPending(),
      api.models.listProfiles(),
      api.models.getAuthStatus(),
      api.models.getUsageSummary(),
      api.vm.getStatus(),
      api.skills.listSkills(),
      api.mcp.listServers(),
      api.schedules.listSchedules(),
    ]);

    let activeSession: CoworkSession | null = null;
    let activeSessionId: string | null = null;
    if (sessions.length > 0) {
      activeSessionId = sessions[0].id;
      activeSession = await api.cowork.getSession({ sessionId: activeSessionId });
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
      authStatus,
      usageSummary,
      vmStatus,
      skills,
      mcpServers,
      schedules,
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
    set({
      activeView: "cowork",
      activeSessionId: sessionId,
      activeSession: session,
      previewArtifact: null,
    });
  },

  async createSession(req) {
    const api = getNavisApi();
    try {
      const session = await api.cowork.createSession(req);
      const sessions = await api.cowork.listSessions();
      set({
        activeView: "cowork",
        activeSessionId: session.id,
        activeSession: session,
        sessions,
        previewArtifact: null,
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
      });
    } else {
      set({ sessions });
    }
  },

  async sendMessage(text, attachments) {
    const api = getNavisApi();
    let session = get().activeSession;
    if (!session) {
      session = await get().createSession();
      if (!session) return;
    }

    const optimisticEntry: TimelineEntry = {
      id: `user-${Date.now()}`,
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
              s.activeSession.title === "New Cowork Session"
                ? text.trim().slice(0, 52)
                : s.activeSession.title,
            status: "running",
            timeline: [...s.activeSession.timeline, optimisticEntry],
          }
        : null,
    }));

    await api.cowork.sendMessage({
      sessionId: session.id,
      text,
      attachments,
    });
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

  async setSessionModel(profileId, model) {
    const session = get().activeSession;
    if (!session) {
      await get().createSession({ profileId, model });
      return;
    }
    const updated = await getNavisApi().cowork.setModel({
      sessionId: session.id,
      profileId,
      model,
    });
    set({ activeSession: updated });
    await get().refreshSessions();
  },

  async setSessionPermissionMode(mode) {
    const session = get().activeSession;
    if (!session) return;
    const updated = await getNavisApi().cowork.setPermissionMode({
      sessionId: session.id,
      mode,
    });
    set({ activeSession: updated });
  },

  async addFolderMount(hostPath, mode = "rw") {
    const api = getNavisApi();
    let folder = hostPath;
    if (!folder) {
      const picked = await api.window.selectFolder({
        title: "Mount Host Folder into Cowork Session",
      });
      if (!picked) return;
      folder = picked;
    }

    let session = get().activeSession;
    if (!session) {
      session = await get().createSession({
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
    const api = getNavisApi();
    await api.cowork.updateFolderMountMode({
      sessionId: session.id,
      mountId,
      mode,
    });
    const refreshed = await api.cowork.getSession({ sessionId: session.id });
    set({ activeSession: refreshed });
    await get().refreshSessions();
  },

  async uploadFiles(filePaths) {
    const api = getNavisApi();
    let files = filePaths;
    if (!files || files.length === 0) {
      files = await api.window.selectFiles({ multiple: true });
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
    get().showToast(`Uploaded ${files.length} file(s) to session uploads/`);
  },

  async openArtifactPreview(relativePath) {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      const preview = await getNavisApi().cowork.readOutputPreview({
        sessionId,
        relativePath,
      });
      set({ previewArtifact: preview });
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
      get().showToast(`Exported to ${res.exportedPath}`);
    }
  },

  async searchTranscripts(query) {
    set({ searchQuery: query });
    if (!query.trim()) {
      set({ searchHits: [] });
      return;
    }
    const hits = await getNavisApi().cowork.searchTranscripts({
      query,
      limit: 15,
    });
    set({ searchHits: hits });
  },

  async decideApproval(approvalId, decision, reason) {
    const api = getNavisApi();
    await api.approval.decide({ approvalId, decision, reason });
    set((s) => ({
      pendingApprovals: s.pendingApprovals.filter((a) => a.id !== approvalId),
    }));
    const activeId = get().activeSessionId;
    if (activeId) {
      const refreshed = await api.cowork.getSession({ sessionId: activeId });
      set({ activeSession: refreshed });
    }
    await get().refreshSessions();
  },

  async answerDialog(dialogId, answer) {
    const api = getNavisApi();
    await api.approval.answerDialog({ dialogId, ...answer });
    set((s) => ({
      pendingDialogs: s.pendingDialogs.filter((d) => d.id !== dialogId),
    }));
  },

  async refreshModelsAndAuth() {
    const api = getNavisApi();
    const [profiles, authStatus, usageSummary] = await Promise.all([
      api.models.listProfiles(),
      api.models.getAuthStatus(),
      api.models.getUsageSummary(),
    ]);
    set({ profiles, authStatus, usageSummary });
  },

  async saveModelProfile(req) {
    const saved = await getNavisApi().models.saveProfile(req);
    await get().refreshModelsAndAuth();
    get().showToast(`Saved profile "${saved.name}"`);
    return saved;
  },

  async deleteModelProfile(id) {
    await getNavisApi().models.deleteProfile({ id });
    await get().refreshModelsAndAuth();
  },

  async testModelProfile(id) {
    return getNavisApi().models.testProfile({ id });
  },

  async triggerOfficialLogin(provider) {
    const res = await getNavisApi().models.triggerOfficialLogin({ provider });
    get().showToast(res.instructions);
    return res.instructions;
  },

  async refreshVmStatus() {
    const vmStatus = await getNavisApi().vm.getStatus();
    set({ vmStatus });
  },

  async startVm() {
    try {
      const vmStatus = await getNavisApi().vm.startVM();
      set({ vmStatus });
      get().showToast("Micro-VM started.");
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      await get().refreshVmStatus();
    }
  },

  async stopVm() {
    try {
      const vmStatus = await getNavisApi().vm.stopVM();
      set({ vmStatus });
      get().showToast("Micro-VM stopped.");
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
        req.mode === "local"
          ? "Switched to Local Execution Mode (consent recorded)."
          : "Switched to Micro-VM Sandbox Mode.",
      );
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  async toggleSkill(skillId, enabled) {
    await getNavisApi().skills.toggleSkill({ skillId, enabled });
    const skills = await getNavisApi().skills.listSkills();
    set({ skills });
  },

  async addMcpServer(req) {
    await getNavisApi().mcp.addServer(req);
    const mcpServers = await getNavisApi().mcp.listServers();
    set({ mcpServers });
    get().showToast(`Added MCP server "${req.name}"`);
  },

  async removeMcpServer(serverId) {
    await getNavisApi().mcp.removeServer({ serverId });
    const mcpServers = await getNavisApi().mcp.listServers();
    set({ mcpServers });
  },

  async toggleMcpServer(serverId, enabled) {
    await getNavisApi().mcp.toggleServer({ serverId, enabled });
    const mcpServers = await getNavisApi().mcp.listServers();
    set({ mcpServers });
  },

  async createSchedule(req) {
    await getNavisApi().schedules.createSchedule(req);
    const schedules = await getNavisApi().schedules.listSchedules();
    set({ schedules });
    get().showToast(`Created schedule "${req.name}"`);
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
      if (activeSession && activeSession.id === event.sessionId) {
        const nextTimeline = foldTimeline(activeSession.timeline, event);
        const nextOutputs =
          event.type === "output.updated"
            ? event.outputs
            : activeSession.outputs;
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
          pendingApprovals: pendingApprovals.filter((a) => a.sessionId === s.id)
            .length,
          outputCount:
            event.type === "output.updated" ? event.outputs.length : s.outputCount,
          updatedAt: event.timestamp,
        };
      });

      return { pendingApprovals, pendingDialogs, activeSession, sessions };
    });
  },
}));

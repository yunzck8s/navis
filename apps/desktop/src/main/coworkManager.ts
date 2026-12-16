import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  normalizePermissionMode,
  type AddFolderMountRequest,
  type AddMcpServerRequest,
  type AgentModelConfig,
  type AnswerDialogRequest,
  type ApprovalDecideRequest,
  type ApprovalDecision,
  type CompactSessionResult,
  type CoworkEvent,
  type CoworkSession,
  type CoworkSessionSummary,
  type CreateScheduleRequest,
  type CreateSessionRequest,
  type EditAndResendRequest,
  type ExecutionMode,
  type ExportOutputRequest,
  type FolderMount,
  type K8sActiveContext,
  type ListPendingApprovalsResponse,
  type McpServerConfig,
  type OutputArtifact,
  type OutputPreview,
  type PendingApproval,
  type PendingDialog,
  type ReadOutputPreviewRequest,
  type RegenerateTurnRequest,
  type RemoveUploadedFileRequest,
  type ScheduleItem,
  type SendMessageRequest,
  type SetPermissionModeRequest,
  type SetSessionModelRequest,
  type SetThinkingConfigRequest,
  type SshActiveContext,
  type SteerMessageRequest,
  type StopSubagentRequest,
  type TimelineEntry,
  type TranscriptSearchHit,
  type TranscriptSearchRequest,
  type UpdateFolderMountModeRequest,
  type UploadedFile,
  type UploadFilesRequest,
  type UploadPastedFileRequest,
} from "@navis/ipc-contract";
import {
  acquireLeasedModelEndpoint,
  isLegacySubscriptionProfile,
  isModelProfileConfigured,
  LEGACY_SUBSCRIPTION_PROFILE_IDS,
} from "./modelPresets.js";
import { getNativeBridge } from "./nativeBridge.js";
import type { OpsDaemonClient } from "./opsDaemonClient.js";
import { formatK8sActiveContextPrompt } from "./k8sBridge.js";
import { formatSshActiveContextPrompt } from "./sshBridge.js";
import {
  buildVmMountPath,
  isBlockedSystemPath,
  sanitizeMountName,
  SessionPathTranslator,
} from "./pathSecurity.js";
import type { SkillLoader } from "./skillLoader.js";
import type { SettingsStore } from "./settingsStore.js";
import type { VmClient } from "./vmClient.js";
import { createCoworkInternalServers } from "./internalMcp/coworkSdkServer.js";
import {
  RESERVED_INTERNAL_MCP_NAMES,
  type SdkMcpRegistry,
} from "./internalMcp/sdkMcpHost.js";
import { searchSessionTranscripts } from "../workers/transcriptSearchWorker.js";
import type {
  AgentWorkerInboundMessage,
  TurnHistoryEntry,
  AgentWorkerOutboundMessage,
  McpWorkerInboundMessage,
  McpWorkerOutboundMessage,
  SearchWorkerInboundMessage,
  SearchWorkerOutboundMessage,
  SessionMcpRuntimeConfig,
} from "../workers/workerMessages.js";

export { isModelProfileConfigured };

export interface WorkerPortLike<TIn, TOut> {
  postMessage(msg: TIn): void;
  onMessage(handler: (msg: TOut) => void): void;
  onExit?(handler: () => void): void;
}

export interface CoworkManagerDeps {
  dataDir: string;
  opsDaemon: OpsDaemonClient;
  vmClient: VmClient;
  skillLoader: SkillLoader;
  agentWorker?: WorkerPortLike<
    AgentWorkerInboundMessage,
    AgentWorkerOutboundMessage
  >;
  mcpWorker?: WorkerPortLike<McpWorkerInboundMessage, McpWorkerOutboundMessage>;
  searchWorker?: WorkerPortLike<
    SearchWorkerInboundMessage,
    SearchWorkerOutboundMessage
  >;
  settingsStore?: SettingsStore;
  onNotify?: (payload: {
    kind: "turn_complete" | "approval_needed" | "schedule_run";
    title: string;
    body: string;
  }) => void;
  selectFolder?: (opts?: {
    title?: string;
    defaultPath?: string;
  }) => Promise<string | null>;
  getActiveK8sContext?: () => K8sActiveContext | null;
  getActiveSshContext?: () => SshActiveContext | null;
  broadcastEvent: (event: CoworkEvent) => void;
}

const DEFAULT_SESSION_TITLE = "新任务";
const NO_CONFIGURED_MODEL_MESSAGE =
  "尚未配置可用模型，请先在「设置 → 模型供应商」中配置 API 密钥、本地模型或外部网关。";

function localizeApproval(approval: PendingApproval): PendingApproval {
  let title = approval.title;
  let summary = approval.summary;

  if (approval.kind === "can_use_tool") {
    const toolMatch = title.match(/^Approve tool:\s*(.+)$/i);
    if (toolMatch) {
      const rawTool = toolMatch[1];
      if (rawTool.startsWith("mcp__cowork__")) {
        title = `审批 Cowork 操作：${rawTool.slice("mcp__cowork__".length)}`;
      } else if (rawTool.startsWith("mcp__scheduled-tasks__")) {
        title = `审批定时任务操作：${rawTool.slice("mcp__scheduled-tasks__".length)}`;
      } else {
        title = `审批工具调用：${rawTool}`;
      }
    }
    if (summary.startsWith("Command: ")) {
      summary = `执行命令：${summary.slice("Command: ".length)}`;
    } else if (summary.startsWith("Target: ")) {
      summary = `目标路径：${summary.slice("Target: ".length)}`;
    }
  } else if (approval.kind === "mcp_mutating") {
    if (!title || /^Approve Mutating MCP Tool/i.test(title)) {
      title = `审批变更类 MCP 工具（${approval.toolName}）`;
    }
  }

  return { ...approval, title, summary };
}

function localizeDialog(dialog: PendingDialog): PendingDialog {
  const title =
    !dialog.title || dialog.title === "Clarification requested"
      ? "需要您的确认"
      : dialog.title;
  const prompt =
    !dialog.prompt || dialog.prompt === "Please provide input to continue."
      ? "请提供补充信息以继续执行。"
      : dialog.prompt;
  return { ...dialog, title, prompt };
}

function localizeWorkerError(_code: string | undefined, message: string): string {
  return message;
}

const MIME_BY_EXT: Record<string, string> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".html": "text/html",
  ".xml": "application/xml",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".js": "text/javascript",
  ".py": "text/x-python",
  ".sh": "text/x-shellscript",
  ".sql": "text/x-sql",
  ".log": "text/plain",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx":
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function guessMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function isTextMime(mime: string): boolean {
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "image/svg+xml"
  );
}

function isImageMime(mime: string): boolean {
  return mime.startsWith("image/") && mime !== "image/svg+xml";
}

function buildPreviewUrl(sessionId: string, relativePath: string): string {
  const encodedRel = relativePath
    .split(/[\\/]+/)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `navis-file://${encodeURIComponent(sessionId)}/outputs/${encodedRel}`;
}

export class CoworkManager {
  sessionsDir: string;
  private mcpStatePath: string;
  private schedulesStatePath: string;
  private readonly deps: CoworkManagerDeps;
  private readonly native = getNativeBridge();

  private readonly sessions = new Map<string, CoworkSession>();
  private readonly activeAgentSessions = new Map<
    string,
    { executionMode: ExecutionMode; profileId: string }
  >();
  private readonly sessionLeaseTokens = new Map<string, Set<string>>();
  private readonly sessionMcpEndpoints = new Map<
    string,
    { url: string; token: string }
  >();
  private readonly vmProcessToSession = new Map<string, string>();
  private readonly outputWatchers = new Map<string, fs.FSWatcher>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly pendingSteers = new Map<
    string,
    { sessionId: string; resolve: (delivered: boolean) => void }
  >();
  private agentExited = false;
  private readonly pendingHostApprovals = new Map<
    string,
    (res: { decision: ApprovalDecision; reason?: string }) => void
  >();
  private readonly pendingMcpWorkerRpcs = new Map<
    string,
    {
      resolve: (response: unknown) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly pendingCompactions = new Map<
    string,
    {
      resolve: (result: CompactSessionResult) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly pendingDialogs = new Map<string, PendingDialog>();
  private readonly mcpServers = new Map<string, McpServerConfig>();
  private readonly mcpSecrets = new Map<string, Record<string, string>>();
  private readonly internalMcp: SdkMcpRegistry;
  private readonly schedules = new Map<string, ScheduleItem>();
  private readonly pendingSearches = new Map<
    string,
    (hits: TranscriptSearchHit[]) => void
  >();
  private scheduleTicker: NodeJS.Timeout | null = null;

  constructor(deps: CoworkManagerDeps) {
    this.deps = deps;
    this.sessionsDir = path.join(deps.dataDir, "sessions");
    this.mcpStatePath = path.join(deps.dataDir, "mcp-servers.json");
    this.schedulesStatePath = path.join(deps.dataDir, "schedules.json");

    this.internalMcp = createCoworkInternalServers({
      getSession: (id) => this.getSession(id),
      addFolderMount: (req) => this.addFolderMount(req),
      updateFolderMountMode: (req) => this.updateFolderMountMode(req),
      pickHostFolder: deps.selectFolder,
      requestHostApproval: (approval) => this.requestHostApproval(approval),
      onFilesPresented: (sessionId, presentedPaths) =>
        this.handleFilesPresented(sessionId, presentedPaths),
      listSchedules: () => this.listSchedules(),
      createSchedule: (req) => this.createSchedule(req),
      toggleSchedule: (scheduleId, enabled) =>
        this.toggleSchedule(scheduleId, enabled),
      listSkills: () => this.deps.skillLoader.listSkills(),
    });

    fs.mkdirSync(this.sessionsDir, { recursive: true });
    this.loadSessionsFromDisk();
    this.loadMcpServers();
    this.loadSchedules();
    this.bindWorkers();
    this.startScheduleLoop();
  }

  private bindWorkers(): void {
    this.deps.agentWorker?.onExit?.(() => {
      this.agentExited = true;
      this.cancelPendingSteers();
    });
    this.deps.agentWorker?.onMessage((msg) => {
      if (msg.type === "steer_result") {
        const pending = this.pendingSteers.get(msg.requestId);
        if (pending?.sessionId === msg.sessionId) {
          this.pendingSteers.delete(msg.requestId);
          pending.resolve(msg.delivered);
        }
        return;
      }
      if (msg.type === "event") {
        this.handleIncomingEvent(msg.event);
        return;
      }
      if (msg.type === "compact_result") {
        const pending = this.pendingCompactions.get(msg.requestId);
        if (pending) {
          this.pendingCompactions.delete(msg.requestId);
          clearTimeout(pending.timer);
          const session = this.sessions.get(msg.sessionId);
          if (session && msg.ok && msg.compacted) {
            session.contextTokens = msg.afterTokens;
            this.persistSession(session);
          }
          pending.resolve({
            ok: msg.ok,
            compacted: msg.compacted,
            beforeTokens: msg.beforeTokens,
            afterTokens: msg.afterTokens,
            summary: msg.summary,
            message: msg.message,
          });
        }
        return;
      }
      if (msg.type === "host_rpc_request") {
        void this.handleAgentHostRpc(msg);
      }
    });

    this.deps.mcpWorker?.onMessage((msg) => {
      if (msg.type === "ready") {
        for (const srv of this.mcpServers.values()) {
          if (!srv.enabled) continue;
          srv.status = "starting";
          this.deps.mcpWorker?.postMessage({
            type: "start_server",
            serverId: srv.id,
            name: srv.name,
            transport: srv.transport,
            command: srv.command,
            args: srv.args,
            url: srv.url,
            env: this.mcpSecrets.get(srv.id),
          });
        }
        return;
      }
      if (msg.type === "server_status") {
        const srv = this.mcpServers.get(msg.serverId);
        if (srv) {
          srv.status = msg.status;
          srv.toolCount = msg.toolCount;
          srv.tools = msg.tools ?? [];
          srv.lastError = msg.lastError;
          this.deps.broadcastEvent({
            type: "mcp.status",
            sessionId: "",
            timestamp: new Date().toISOString(),
            serverId: msg.serverId,
            status: msg.status,
            toolCount: msg.toolCount,
            tools: msg.tools ?? [],
            lastError: msg.lastError,
          });
        }
        return;
      }
      if (msg.type === "mcp_rpc_response") {
        const pending = this.pendingMcpWorkerRpcs.get(msg.rpcId);
        if (pending) {
          this.pendingMcpWorkerRpcs.delete(msg.rpcId);
          clearTimeout(pending.timer);
          if (msg.error) {
            pending.reject(new Error(msg.error));
          } else {
            pending.resolve(msg.response);
          }
        }
      }
    });

    this.deps.searchWorker?.onMessage((msg) => {
      if (msg.type === "search_result") {
        const resolver = this.pendingSearches.get(msg.requestId);
        if (resolver) {
          this.pendingSearches.delete(msg.requestId);
          resolver(msg.hits);
        }
      }
    });
  }

  /* ------------------------------------------------------------------------ */
  /*  Sessions CRUD                                                           */
  /* ------------------------------------------------------------------------ */

  listSessions(): CoworkSessionSummary[] {
    return Array.from(this.sessions.values())
      .map((s) => this.toSummary(s))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  hasActiveSessions(): boolean {
    if (this.activeAgentSessions.size > 0) {
      return true;
    }
    for (const session of this.sessions.values()) {
      if (
        session.status === "running" ||
        session.status === "waiting_approval" ||
        session.status === "waiting_dialog"
      ) {
        return true;
      }
    }
    return false;
  }

  pauseWatchers(): void {
    for (const watcher of this.outputWatchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.outputWatchers.clear();
  }

  rebindDataDir(newDataDir: string): void {
    this.pauseWatchers();
    this.sessionsDir = path.join(newDataDir, "sessions");
    this.mcpStatePath = path.join(newDataDir, "mcp-servers.json");
    this.schedulesStatePath = path.join(newDataDir, "schedules.json");
    this.sessions.clear();
    this.loadSessionsFromDisk();
    this.mcpServers.clear();
    this.loadMcpServers();
    this.schedules.clear();
    this.loadSchedules();
  }

  exportAllSessions(destFilePath: string): number {
    const all = Array.from(this.sessions.values());
    const payload = {
      exportedAt: new Date().toISOString(),
      version: 1,
      sessionCount: all.length,
      sessions: all,
    };
    fs.mkdirSync(path.dirname(destFilePath), { recursive: true });
    fs.writeFileSync(destFilePath, JSON.stringify(payload, null, 2), "utf8");
    return all.length;
  }

  async pruneInactiveSessions(
    olderThanDays = 30,
    dryRun = false,
  ): Promise<{
    ok: boolean;
    matchedCount: number;
    freedBytes: number;
    deletedIds: string[];
  }> {
    const cutoff = Date.now() - olderThanDays * 24 * 60 * 60 * 1000;
    const matchedIds: string[] = [];
    let freedBytes = 0;

    for (const session of this.sessions.values()) {
      if (
        session.status === "running" ||
        session.status === "waiting_approval" ||
        session.status === "waiting_dialog"
      ) {
        continue;
      }
      const updatedMs = Date.parse(session.updatedAt || session.createdAt || "");
      if (Number.isFinite(updatedMs) && updatedMs < cutoff) {
        matchedIds.push(session.id);
        freedBytes += measureDirBytes(session.workspaceDir);
      }
    }

    if (!dryRun) {
      for (const id of matchedIds) {
        await this.deleteSession(id);
      }
    }

    return {
      ok: true,
      matchedCount: matchedIds.length,
      freedBytes,
      deletedIds: dryRun ? [] : matchedIds,
    };
  }

  getSession(sessionId: string): CoworkSession | null {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    s.outputs = this.scanOutputs(sessionId);
    return { ...s };
  }

  async createSession(req: CreateSessionRequest = {}): Promise<CoworkSession> {
    const id = `cw-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const workspaceDir = path.join(this.sessionsDir, id);
    fs.mkdirSync(path.join(workspaceDir, "uploads"), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, "outputs"), { recursive: true });

    const profiles = await this.deps.opsDaemon.listProfiles();
    const configuredProfiles = profiles.filter((p) =>
      isModelProfileConfigured(p),
    );

    const requestedProfile =
      req.profileId && !LEGACY_SUBSCRIPTION_PROFILE_IDS.has(req.profileId)
        ? profiles.find((p) => p.id === req.profileId)
        : undefined;
    const chosenProfile = requestedProfile ?? configuredProfiles[0];

    const execMode = this.deps.vmClient.getExecutionMode().mode;
    const session: CoworkSession = {
      id,
      title: req.title?.trim() || DEFAULT_SESSION_TITLE,
      profileId: chosenProfile?.id ?? "",
      model: req.model ?? chosenProfile?.model ?? "",
      permissionMode: req.permissionMode
        ? normalizePermissionMode(req.permissionMode)
        : "auto",
      thinkingEnabled: req.thinkingEnabled ?? true,
      thinkingEffort: req.thinkingEffort ?? "med",
      executionMode: execMode,
      status: "idle",
      pendingApprovals: 0,
      mountCount: 0,
      outputCount: 0,
      workspaceDir,
      uploads: [],
      mounts: [],
      outputs: [],
      timeline: [],
      createdAt: now,
      updatedAt: now,
    };

    this.sessions.set(id, session);

    if (req.initialFolderPath) {
      await this.addFolderMount({
        sessionId: id,
        hostPath: req.initialFolderPath,
        mode: req.initialFolderMode ?? "rw",
      });
    }

    this.persistSession(session);
    this.watchOutputs(id);
    return { ...session };
  }

  async deleteSession(sessionId: string): Promise<{ ok: boolean }> {
    this.cancelPendingSteers(sessionId);
    this.deps.agentWorker?.postMessage({ type: "stop_session", sessionId });
    this.activeAgentSessions.delete(sessionId);
    this.revokeSessionLeases(sessionId);
    await this.killVmProcessesForSession(sessionId);
    const watcher = this.outputWatchers.get(sessionId);
    if (watcher) {
      watcher.close();
      this.outputWatchers.delete(sessionId);
    }

    // Clear pending approvals/dialogs for session
    for (const [k, v] of this.pendingApprovals.entries()) {
      if (v.sessionId === sessionId) {
        this.pendingApprovals.delete(k);
        const hostResolver = this.pendingHostApprovals.get(k);
        if (hostResolver) {
          this.pendingHostApprovals.delete(k);
          hostResolver({ decision: "deny", reason: "会话已关闭" });
        }
      }
    }
    for (const [k, v] of this.pendingDialogs.entries()) {
      if (v.sessionId === sessionId) this.pendingDialogs.delete(k);
    }

    this.sessions.delete(sessionId);
    try {
      this.native.safeDeletePath(this.sessionsDir, sessionId);
    } catch {
      // ignore if already gone
    }
    return { ok: true };
  }

  /* ------------------------------------------------------------------------ */
  /*  Messaging, Compaction & Turn Orchestration                              */
  /* ------------------------------------------------------------------------ */

  async sendMessage(req: SendMessageRequest): Promise<{ ok: boolean }> {
    const session = this.sessions.get(req.sessionId);
    if (!session) {
      throw new Error(`未找到会话：${req.sessionId}`);
    }

    if (req.entryId && session.timeline.some((e) => e.id === req.entryId)) {
      throw new Error("消息 ID 重复");
    }
    const { thinkingEnabled, thinkingEffort, thinkingChanged } =
      this.applyTurnThinking(session, req);

    const priorTimeline = session.timeline.slice();
    const now = new Date().toISOString();
    // Auto-title on first user prompt
    if (
      session.timeline.length === 0 &&
      (session.title === DEFAULT_SESSION_TITLE ||
        session.title === "New Cowork Session")
    ) {
      session.title = req.text.trim().slice(0, 52);
    }

    const userEntry: TimelineEntry = {
      id: req.entryId ?? `msg-${randomUUID().slice(0, 8)}`,
      kind: "user",
      text: req.text,
      attachments: req.attachments,
      timestamp: now,
    };
    session.timeline.push(userEntry);
    session.status = "running";
    session.updatedAt = now;
    this.appendTranscript(session.id, userEntry);
    this.persistSession(session);

    const activeRuntimeMode = await this.ensureAgentReadyForTurn(
      session,
      priorTimeline,
      thinkingChanged,
    );
    if (!activeRuntimeMode) {
      return { ok: false };
    }

    this.deps.agentWorker?.postMessage({
      type: "send_message",
      entryId: userEntry.id,
      sessionId: session.id,
      text: req.text,
      attachments: req.attachments,
      thinkingEnabled,
      thinkingEffort,
      systemPrompt: this.buildCoworkSystemPrompt(session, activeRuntimeMode),
    });

    return { ok: true };
  }

  private async ensureAgentReadyForTurn(
    session: CoworkSession,
    priorTimeline: TimelineEntry[],
    thinkingChanged: boolean,
  ): Promise<ExecutionMode | null> {
    const thinkingEnabled = session.thinkingEnabled ?? true;
    const thinkingEffort = session.thinkingEffort ?? "med";

    const profiles = await this.deps.opsDaemon.listProfiles();
    const configuredProfiles = profiles.filter((p) =>
      isModelProfileConfigured(p),
    );

    let profile =
      session.profileId && !LEGACY_SUBSCRIPTION_PROFILE_IDS.has(session.profileId)
        ? profiles.find((p) => p.id === session.profileId)
        : undefined;

    if (
      (!profile || !isModelProfileConfigured(profile)) &&
      (!session.profileId || LEGACY_SUBSCRIPTION_PROFILE_IDS.has(session.profileId)) &&
      configuredProfiles.length > 0
    ) {
      profile = configuredProfiles[0];
      session.profileId = profile.id;
      session.model = profile.model;
      this.persistSession(session);
    }

    if (!profile || !isModelProfileConfigured(profile)) {
      this.handleIncomingEvent({
        type: "error",
        sessionId: session.id,
        timestamp: new Date().toISOString(),
        code: "NO_CONFIGURED_MODEL",
        message: NO_CONFIGURED_MODEL_MESSAGE,
      });
      session.status = "idle";
      this.persistSession(session);
      return null;
    }

    if (!this.deps.agentWorker) {
      this.handleIncomingEvent({
        type: "error",
        sessionId: session.id,
        timestamp: new Date().toISOString(),
        code: "WORKER_UNAVAILABLE",
        message: "Agent 运行时工作进程尚未初始化。",
      });
      session.status = "idle";
      this.persistSession(session);
      return null;
    }

    const execMode = this.deps.vmClient.getExecutionMode().mode;
    session.executionMode = execMode;

    if (!this.activeAgentSessions.has(session.id)) {
      const effectiveMode = await this.resolveEffectiveExecutionMode(execMode);
      const started = await this.startOrUpdateAgentSession(
        session,
        profile.id,
        effectiveMode,
        priorTimeline,
      );
      if (!started.ok) {
        this.handleIncomingEvent({
          type: "error",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          code: "PROXY_LEASE_UNAVAILABLE",
          message:
            started.error ??
            "ops-daemon 本地网关租约暂不可用，无法启动安全代理会话。",
        });
        session.status = "idle";
        this.persistSession(session);
        return null;
      }
    } else if (thinkingChanged) {
      this.deps.agentWorker.postMessage({
        type: "update_thinking_config",
        sessionId: session.id,
        thinkingEnabled,
        thinkingEffort,
      });
    }

    return this.activeAgentSessions.get(session.id)?.executionMode ?? "local";
  }

  private applyTurnThinking(
    session: CoworkSession,
    req: Pick<SendMessageRequest, "thinkingEnabled" | "thinkingEffort">,
  ) {
    const prevThinkingEnabled = session.thinkingEnabled ?? true;
    const prevThinkingEffort = session.thinkingEffort ?? "med";
    if (req.thinkingEnabled !== undefined) {
      session.thinkingEnabled = req.thinkingEnabled;
    }
    if (req.thinkingEffort !== undefined) {
      session.thinkingEffort = req.thinkingEffort;
    }
    const thinkingEnabled = session.thinkingEnabled ?? true;
    const thinkingEffort = session.thinkingEffort ?? "med";
    const thinkingChanged =
      thinkingEnabled !== prevThinkingEnabled ||
      thinkingEffort !== prevThinkingEffort;

    return { thinkingEnabled, thinkingEffort, thinkingChanged };
  }

  async regenerateTurn(req: RegenerateTurnRequest): Promise<{ ok: boolean }> {
    return this.replayTurn(req, req.fromTimelineEntryId);
  }

  async editAndResend(req: EditAndResendRequest): Promise<{ ok: boolean }> {
    return this.replayTurn(req, req.entryId);
  }

  private async replayTurn(
    req: RegenerateTurnRequest | EditAndResendRequest,
    entryId: string | undefined,
  ): Promise<{ ok: boolean }> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);
    if (["running", "waiting_approval", "waiting_dialog"].includes(session.status)) {
      throw new Error("当前轮次尚未结束，无法修改历史消息");
    }
    const targetIdx = entryId === undefined
      ? session.timeline.map((e) => e.kind).lastIndexOf("user")
      : session.timeline.findIndex((e) => e.id === entryId);
    const target = session.timeline[targetIdx];
    if (target?.kind !== "user") throw new Error("未找到指定的用户消息");

    const { thinkingEnabled, thinkingEffort, thinkingChanged } =
      this.applyTurnThinking(session, req);
    const priorTimeline = session.timeline.slice(0, targetIdx + 1);
    session.status = "running";
    const activeRuntimeMode = await this.ensureAgentReadyForTurn(
      session,
      priorTimeline,
      thinkingChanged,
    );
    if (!activeRuntimeMode) return { ok: false };

    const now = new Date().toISOString();
    if ("text" in req) {
      const updated = { ...target, text: req.text, attachments: req.attachments, timestamp: now };
      priorTimeline[targetIdx] = updated;
      this.appendTranscript(session.id, updated);
    }
    session.timeline = priorTimeline;
    session.updatedAt = now;
    this.persistSession(session);

    // Legacy and compacted model histories may lack this timeline anchor.
    const history: TurnHistoryEntry[] = [];
    for (const e of priorTimeline) {
      if (e.kind === "user") {
        history.push({ id: e.id, role: "user", text: e.text, attachments: e.attachments });
      } else if (e.kind === "text" && e.text.trim()) {
        history.push({ id: e.id, role: "assistant", text: e.text });
      }
    }
    const common = {
      sessionId: session.id,
      entryId: target.id,
      history,
      thinkingEnabled,
      thinkingEffort,
      systemPrompt: this.buildCoworkSystemPrompt(session, activeRuntimeMode),
    };
    this.deps.agentWorker?.postMessage(
      "text" in req
        ? { ...common, type: "edit_and_resend", text: req.text, attachments: req.attachments }
        : { ...common, type: "regenerate_turn" },
    );
    return { ok: true };
  }

  private cancelPendingSteers(sessionId?: string): void {
    for (const [id, pending] of this.pendingSteers) {
      if (sessionId && pending.sessionId !== sessionId) continue;
      this.pendingSteers.delete(id);
      pending.resolve(false);
    }
  }

  async steerMessage(
    req: SteerMessageRequest,
  ): Promise<{ ok: boolean; delivered?: boolean }> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);
    const worker = this.deps.agentWorker;
    if (!worker || this.agentExited) {
      return { ok: false, delivered: false };
    }
    const requestId = `msg-${randomUUID()}`;
    try {
      const delivered = await new Promise<boolean>((resolve) => {
        this.pendingSteers.set(requestId, { sessionId: session.id, resolve });
        worker.postMessage({ ...req, type: "steer_message", requestId });
      });
      if (delivered) {
        this.handleIncomingEvent({
          type: "user.steered",
          sessionId: session.id,
          entryId: requestId,
          text: req.text,
          attachments: req.attachments,
          timestamp: new Date().toISOString(),
        });
      }
      return { ok: delivered, delivered };
    } finally {
      this.pendingSteers.delete(requestId);
    }
  }

  async stopSubagent(req: StopSubagentRequest): Promise<{ ok: boolean }> {
    const session = this.sessions.get(req.sessionId);
    if (!session || !this.deps.agentWorker) {
      return { ok: false };
    }
    this.deps.agentWorker.postMessage({
      type: "stop_subagent",
      sessionId: session.id,
      taskId: req.taskId,
    });
    return { ok: true };
  }

  async compactSession(sessionId: string): Promise<CompactSessionResult> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return {
        ok: false,
        compacted: false,
        beforeTokens: 0,
        afterTokens: 0,
        message: `未找到会话：${sessionId}`,
      };
    }
    if (!this.deps.agentWorker) {
      return {
        ok: false,
        compacted: false,
        beforeTokens: 0,
        afterTokens: 0,
        message: "Agent 运行时工作进程尚未初始化。",
      };
    }

    if (!this.activeAgentSessions.has(sessionId)) {
      const hasSavedMessages = fs.existsSync(
        path.join(session.workspaceDir, "agent-messages.jsonl"),
      );
      if (!hasSavedMessages && session.timeline.length === 0) {
        return {
          ok: true,
          compacted: false,
          beforeTokens: 0,
          afterTokens: 0,
          message: "当前会话暂无可压缩的上下文。",
        };
      }
      const profiles = await this.deps.opsDaemon.listProfiles();
      const configured = profiles.filter((p) => isModelProfileConfigured(p));
      const targetProfile =
        (session.profileId && !LEGACY_SUBSCRIPTION_PROFILE_IDS.has(session.profileId)
          ? configured.find((p) => p.id === session.profileId)
          : undefined) ?? configured[0];
      if (!targetProfile) {
        return {
          ok: false,
          compacted: false,
          beforeTokens: 0,
          afterTokens: 0,
          message: NO_CONFIGURED_MODEL_MESSAGE,
        };
      }
      const execMode = this.deps.vmClient.getExecutionMode().mode;
      const effectiveMode = await this.resolveEffectiveExecutionMode(execMode);
      const started = await this.startOrUpdateAgentSession(
        session,
        targetProfile.id,
        effectiveMode,
        session.timeline,
      );
      if (!started.ok) {
        return {
          ok: false,
          compacted: false,
          beforeTokens: 0,
          afterTokens: 0,
          message: started.error ?? "无法初始化会话上下文以执行压缩。",
        };
      }
    }

    const requestId = `cmp-${randomUUID()}`;
    return new Promise<CompactSessionResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCompactions.delete(requestId);
        resolve({
          ok: false,
          compacted: false,
          beforeTokens: 0,
          afterTokens: 0,
          message: "压缩上下文超时，请稍后重试。",
        });
      }, 60_000);

      this.pendingCompactions.set(requestId, { resolve, timer });
      this.deps.agentWorker!.postMessage({
        type: "compact_session",
        requestId,
        sessionId,
      });
    });
  }

  async interruptSession(sessionId: string): Promise<{ ok: boolean }> {
    const session = this.sessions.get(sessionId);
    if (!session) return { ok: false };
    this.deps.agentWorker?.postMessage({ type: "interrupt", sessionId });
    session.status = "idle";
    this.persistSession(session);
    return { ok: true };
  }

  async setModel(req: SetSessionModelRequest): Promise<CoworkSession> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    const profiles = await this.deps.opsDaemon.listProfiles();
    const profile = profiles.find((p) => p.id === req.profileId);

    session.profileId = req.profileId;
    session.model = req.model ?? profile?.model ?? session.model;
    session.updatedAt = new Date().toISOString();

    const active = this.activeAgentSessions.get(session.id);
    if (active && this.deps.agentWorker) {
      if (profile && isModelProfileConfigured(profile)) {
        try {
          const acquired = await acquireLeasedModelEndpoint({
            sessionId: session.id,
            profileId: profile.id,
            modelOverride: session.model || undefined,
            leaseClient: this.deps.opsDaemon,
            onLeaseIssued: (tok) => this.trackSessionLease(session.id, tok),
          });
          active.profileId = profile.id;
          this.deps.agentWorker.postMessage({
            type: "update_model",
            sessionId: session.id,
            endpoint: acquired.endpoint,
          });
        } catch {
          // If lease cannot be acquired now, tear down active session so next turn retries cleanly
          this.deps.agentWorker.postMessage({
            type: "stop_session",
            sessionId: session.id,
          });
          this.activeAgentSessions.delete(session.id);
          this.revokeSessionLeases(session.id);
        }
      } else {
        this.deps.agentWorker.postMessage({
          type: "stop_session",
          sessionId: session.id,
        });
        this.activeAgentSessions.delete(session.id);
        this.revokeSessionLeases(session.id);
      }
    }

    this.persistSession(session);
    return { ...session };
  }

  async setPermissionMode(
    req: SetPermissionModeRequest,
  ): Promise<CoworkSession> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    session.permissionMode = req.mode;
    session.updatedAt = new Date().toISOString();
    if (this.activeAgentSessions.has(session.id)) {
      this.deps.agentWorker?.postMessage({
        type: "update_permission_mode",
        sessionId: session.id,
        mode: req.mode,
      });
    }
    this.persistSession(session);
    return { ...session };
  }

  async setThinkingConfig(
    req: SetThinkingConfigRequest,
  ): Promise<CoworkSession> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    session.thinkingEnabled = req.thinkingEnabled;
    session.thinkingEffort = req.thinkingEffort;
    session.updatedAt = new Date().toISOString();

    if (this.activeAgentSessions.has(session.id)) {
      this.deps.agentWorker?.postMessage({
        type: "update_thinking_config",
        sessionId: session.id,
        thinkingEnabled: req.thinkingEnabled,
        thinkingEffort: req.thinkingEffort,
      });
    }
    this.persistSession(session);
    return { ...session };
  }

  syncAgentModelConfig(config: AgentModelConfig): void {
    for (const sessionId of this.activeAgentSessions.keys()) {
      this.deps.agentWorker?.postMessage({
        type: "update_agent_model_config",
        sessionId,
        agentModelConfig: config,
      });
    }
  }

  syncHideGlobs(hideGlobs: string[]): void {
    for (const sessionId of this.activeAgentSessions.keys()) {
      const session = this.sessions.get(sessionId);
      if (!session) continue;
      this.deps.agentWorker?.postMessage({
        type: "update_mounts",
        sessionId,
        mounts: [...session.mounts],
        hideGlobs: [...hideGlobs],
      });
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Mounts, Uploads, Outputs                                                */
  /* ------------------------------------------------------------------------ */

  async addFolderMount(req: AddFolderMountRequest): Promise<FolderMount> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    const resolvedHost = path.resolve(req.hostPath);
    if (isBlockedSystemPath(resolvedHost)) {
      throw new Error(`安全策略已拦截：禁止挂载系统目录「${resolvedHost}」`);
    }
    if (!fs.existsSync(resolvedHost) || !fs.statSync(resolvedHost).isDirectory()) {
      throw new Error(`目录不存在：${resolvedHost}`);
    }

    const existing = session.mounts.find(
      (m) => path.resolve(m.hostPath).toLowerCase() === resolvedHost.toLowerCase(),
    );
    if (existing) {
      existing.mode = req.mode;
      session.mountCount = session.mounts.filter((m) => m.mode !== "off").length;
      session.updatedAt = new Date().toISOString();
      this.persistSession(session);
      const hideGlobs = this.deps.settingsStore?.get().hideGlobs;
      if (
        this.deps.vmClient.getExecutionMode().mode === "vm" &&
        (typeof this.deps.vmClient.isConnected !== "function" ||
          this.deps.vmClient.isConnected())
      ) {
        await this.deps.vmClient.mountPath(session.id, existing, hideGlobs).catch(() => undefined);
      }
      if (this.activeAgentSessions.has(session.id)) {
        this.deps.agentWorker?.postMessage({
          type: "update_mounts",
          sessionId: session.id,
          mounts: [...session.mounts],
          ...(hideGlobs ? { hideGlobs: [...hideGlobs] } : {}),
        });
      }
      this.deps.broadcastEvent({
        type: "mounts.updated",
        sessionId: session.id,
        timestamp: session.updatedAt,
        mounts: [...session.mounts],
      });
      return { ...existing };
    }

    const names = new Set(session.mounts.map((m) => m.name));
    const name = sanitizeMountName(resolvedHost, names);
    const mount: FolderMount = {
      id: `mnt-${randomUUID().slice(0, 8)}`,
      name,
      hostPath: resolvedHost,
      vmPath: buildVmMountPath(session.id, name),
      mode: req.mode,
      addedAt: new Date().toISOString(),
    };

    session.mounts.push(mount);
    session.mountCount = session.mounts.filter((m) => m.mode !== "off").length;
    session.updatedAt = new Date().toISOString();
    this.persistSession(session);

    const hideGlobs = this.deps.settingsStore?.get().hideGlobs;
    // Sync to VM if VM mode is active & connected
    if (
      this.deps.vmClient.getExecutionMode().mode === "vm" &&
      (typeof this.deps.vmClient.isConnected !== "function" ||
        this.deps.vmClient.isConnected())
    ) {
      await this.deps.vmClient.mountPath(session.id, mount, hideGlobs).catch(() => undefined);
    }
    if (this.activeAgentSessions.has(session.id)) {
      this.deps.agentWorker?.postMessage({
        type: "update_mounts",
        sessionId: session.id,
        mounts: [...session.mounts],
        ...(hideGlobs ? { hideGlobs: [...hideGlobs] } : {}),
      });
    }

    this.deps.broadcastEvent({
      type: "mounts.updated",
      sessionId: session.id,
      timestamp: session.updatedAt,
      mounts: [...session.mounts],
    });

    return { ...mount };
  }

  async updateFolderMountMode(
    req: UpdateFolderMountModeRequest,
  ): Promise<FolderMount> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    const mount = session.mounts.find((m) => m.id === req.mountId);
    if (!mount) throw new Error(`未找到已挂载目录：${req.mountId}`);

    mount.mode = req.mode;
    session.mountCount = session.mounts.filter((m) => m.mode !== "off").length;
    session.updatedAt = new Date().toISOString();
    this.persistSession(session);

    const hideGlobs = this.deps.settingsStore?.get().hideGlobs;
    if (
      this.deps.vmClient.getExecutionMode().mode === "vm" &&
      (typeof this.deps.vmClient.isConnected !== "function" ||
        this.deps.vmClient.isConnected())
    ) {
      await this.deps.vmClient.mountPath(session.id, mount, hideGlobs).catch(() => undefined);
    }
    if (this.activeAgentSessions.has(session.id)) {
      this.deps.agentWorker?.postMessage({
        type: "update_mounts",
        sessionId: session.id,
        mounts: [...session.mounts],
        ...(hideGlobs ? { hideGlobs: [...hideGlobs] } : {}),
      });
    }

    this.deps.broadcastEvent({
      type: "mounts.updated",
      sessionId: session.id,
      timestamp: session.updatedAt,
      mounts: [...session.mounts],
    });

    return { ...mount };
  }

  async uploadFiles(req: UploadFilesRequest): Promise<UploadedFile[]> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    const uploadsDir = path.join(session.workspaceDir, "uploads");
    fs.mkdirSync(uploadsDir, { recursive: true });

    const added: UploadedFile[] = [];
    for (const srcPath of req.filePaths) {
      if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) {
        continue;
      }
      const baseName = path.basename(srcPath).replace(/[<>:"/\\|?*]/g, "_");
      const content = fs.readFileSync(srcPath);
      this.native.writeSafeFile(uploadsDir, baseName, content, true);

      const entry: UploadedFile = {
        id: `up-${randomUUID().slice(0, 8)}`,
        name: baseName,
        relativePath: baseName,
        sizeBytes: content.byteLength,
        mimeType: guessMimeType(baseName),
        uploadedAt: new Date().toISOString(),
      };
      session.uploads = [
        ...session.uploads.filter((u) => u.relativePath !== baseName),
        entry,
      ];
      added.push(entry);
    }

    session.updatedAt = new Date().toISOString();
    this.persistSession(session);
    return added;
  }

  async removeUploadedFile(
    req: RemoveUploadedFileRequest,
  ): Promise<{ ok: boolean }> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    const upload = session.uploads.find(
      (u) => u.name === req.filename && u.relativePath === req.filename,
    );
    if (!upload || /[/\\:]/.test(req.filename) || [".", ".."].includes(req.filename)) {
      throw new Error("未找到已登记的附件");
    }
    // Missing files are already removed. Other failures must preserve the record.
    this.native.safeDeleteFile(session.workspaceDir, path.join("uploads", upload.relativePath));
    session.uploads = session.uploads.filter((u) => u.id !== upload.id);
    session.updatedAt = new Date().toISOString();
    this.persistSession(session);
    return { ok: true };
  }

  async uploadPastedFile(req: UploadPastedFileRequest): Promise<UploadedFile> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    const cleanBase =
      path.basename(req.name).replace(/[<>:"/\\|?*]/g, "_").trim() ||
      `paste-${Date.now()}.png`;
    const buf = Buffer.from(req.dataBase64, "base64");
    const MAX_PASTE_BYTES = 20 * 1024 * 1024;
    if (buf.byteLength === 0 || buf.byteLength > MAX_PASTE_BYTES) {
      throw new Error("粘贴文件大小超出允许范围（最大 20 MiB）");
    }

    const uploadsDir = path.join(session.workspaceDir, "uploads");
    fs.mkdirSync(uploadsDir, { recursive: true });
    this.native.writeSafeFile(uploadsDir, cleanBase, buf, true);

    const entry: UploadedFile = {
      id: `up-${randomUUID().slice(0, 8)}`,
      name: cleanBase,
      relativePath: cleanBase,
      sizeBytes: buf.byteLength,
      mimeType: req.mimeType || guessMimeType(cleanBase),
      uploadedAt: new Date().toISOString(),
    };
    session.uploads = [
      ...session.uploads.filter((u) => u.relativePath !== cleanBase),
      entry,
    ];
    session.updatedAt = new Date().toISOString();
    this.persistSession(session);
    return entry;
  }

  listOutputs(sessionId: string): OutputArtifact[] {
    const outputs = this.scanOutputs(sessionId);
    const session = this.sessions.get(sessionId);
    if (session) {
      session.outputs = outputs;
      session.outputCount = outputs.length;
    }
    return outputs;
  }

  resolveSafeOutputFilePath(sessionId: string, relativePath: string): string {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`未找到会话：${sessionId}`);
    }
    const outputsDir = path.join(session.workspaceDir, "outputs");
    return this.native.validatePathWithinRoot(outputsDir, relativePath);
  }

  readOutputPreview(req: ReadOutputPreviewRequest): OutputPreview {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    const outputsDir = path.join(session.workspaceDir, "outputs");
    const maxBytes = req.maxBytes ?? 512 * 1024;
    const safePath = this.native.validatePathWithinRoot(
      outputsDir,
      req.relativePath,
    );
    const lstat = fs.lstatSync(safePath);
    if (lstat.isSymbolicLink()) {
      const real = fs.realpathSync(safePath);
      this.native.validatePathWithinRoot(outputsDir, real);
    }
    const stat = fs.statSync(safePath);

    let buf: Buffer;
    if (stat.size <= maxBytes) {
      buf = this.native.readSafeFile(outputsDir, req.relativePath, maxBytes);
    } else {
      // Bounded slice read so files > maxBytes preview cleanly even when
      // Rust `@navis/native` readSafeFile enforces a hard maxBytes throw.
      const flags =
        fs.constants.O_RDONLY |
        (process.platform !== "win32" && typeof fs.constants.O_NOFOLLOW === "number"
          ? fs.constants.O_NOFOLLOW
          : 0);
      const fd = fs.openSync(safePath, flags);
      try {
        const slice = Buffer.alloc(maxBytes);
        const bytesRead = fs.readSync(fd, slice, 0, maxBytes, 0);
        buf = slice.subarray(0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
    }

    const mimeType = guessMimeType(req.relativePath);
    const asText = isTextMime(mimeType);

    return {
      relativePath: req.relativePath,
      name: path.basename(req.relativePath),
      mimeType,
      sizeBytes: stat.size,
      encoding: asText ? "utf8" : "base64",
      content: asText ? buf.toString("utf8") : buf.toString("base64"),
      truncated: stat.size > maxBytes,
      previewUrl: buildPreviewUrl(req.sessionId, req.relativePath),
    };
  }

  exportOutput(
    req: ExportOutputRequest,
    destinationDir: string,
  ): { ok: boolean; exportedPath: string } {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    const outputsDir = path.join(session.workspaceDir, "outputs");
    const content = this.native.readSafeFile(outputsDir, req.relativePath);
    const destName = path.basename(req.relativePath);
    const exportedPath = this.native.writeSafeFile(
      destinationDir,
      destName,
      content,
      true,
    );
    return { ok: true, exportedPath };
  }

  async searchTranscripts(
    req: TranscriptSearchRequest,
  ): Promise<TranscriptSearchHit[]> {
    const titles: Record<string, string> = {};
    for (const s of this.sessions.values()) {
      titles[s.id] = s.title;
    }
    const limit = req.limit ?? 20;

    if (this.deps.searchWorker) {
      const requestId = randomUUID();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.pendingSearches.delete(requestId);
          resolve(
            searchSessionTranscripts(this.sessionsDir, req.query, limit, titles),
          );
        }, 3000);
        this.pendingSearches.set(requestId, (hits) => {
          clearTimeout(timer);
          resolve(hits);
        });
        this.deps.searchWorker?.postMessage({
          type: "search",
          requestId,
          sessionsDir: this.sessionsDir,
          query: req.query,
          limit,
          sessionTitles: titles,
        });
      });
    }

    return searchSessionTranscripts(this.sessionsDir, req.query, limit, titles);
  }

  /* ------------------------------------------------------------------------ */
  /*  HITL Approvals & Elicitation Dialogs                                    */
  /* ------------------------------------------------------------------------ */

  listPendingApprovals(): ListPendingApprovalsResponse {
    return {
      approvals: Array.from(this.pendingApprovals.values()),
      dialogs: Array.from(this.pendingDialogs.values()),
    };
  }

  registerExternalMcpApproval(approval: PendingApproval): void {
    const localized = localizeApproval(approval);
    this.pendingApprovals.set(localized.id, localized);
    const session = this.sessions.get(localized.sessionId);
    if (session) {
      session.pendingApprovals = this.countPendingForSession(session.id);
      session.status = "waiting_approval";
      this.persistSession(session);
    }
    this.deps.broadcastEvent({
      type: "approval.requested",
      sessionId: localized.sessionId,
      timestamp: localized.createdAt,
      approval: localized,
    });
    this.deps.onNotify?.({
      kind: "approval_needed",
      title: "Navis 需要您的审批",
      body: localized.title || localized.toolName,
    });
  }

  async decideApproval(req: ApprovalDecideRequest): Promise<{ ok: boolean }> {
    const approval = this.pendingApprovals.get(req.approvalId);
    if (!approval) {
      return { ok: false };
    }
    if (
      approval.riskLevel === "destructive" &&
      req.decision === "allow_always"
    ) {
      return { ok: false };
    }

    const hostResolver = this.pendingHostApprovals.get(approval.id);
    if (hostResolver) {
      this.pendingApprovals.delete(req.approvalId);
      this.pendingHostApprovals.delete(approval.id);
      hostResolver({ decision: req.decision, reason: req.reason });
    } else {
      // Handle rw -> rwd folder upgrade FIRST (vmClient.mountPath + worker update_mounts)
      // BEFORE forwarding approval_decision so resumed tool execution sees RWD immediately.
      if (
        req.decision === "upgrade_rwd" ||
        (approval.kind === "upgrade_rwd" && req.decision === "allow")
      ) {
        const targetMountId =
          approval.mountId ??
          this.findMountIdForApproval(approval.sessionId, approval.targetPath);
        if (targetMountId) {
          await this.updateFolderMountMode({
            sessionId: approval.sessionId,
            mountId: targetMountId,
            mode: "rwd",
          }).catch(() => undefined);
        }
      }

      if (approval.kind === "mcp_mutating") {
        const decided = await this.deps.opsDaemon.decideMcpApproval(
          approval.id,
          req.decision,
          req.reason,
        );
        if (!decided) {
          return { ok: false };
        }
        this.pendingApprovals.delete(req.approvalId);
      } else {
        this.pendingApprovals.delete(req.approvalId);
        this.deps.agentWorker?.postMessage({
          type: "approval_decision",
          sessionId: approval.sessionId,
          approvalId: approval.id,
          decision: req.decision,
          reason: req.reason,
          updatedInput: req.updatedInput,
        });
      }
    }

    const session = this.sessions.get(approval.sessionId);
    if (session) {
      if (req.decision === "deny" && approval.toolCallId) {
        const targetTool = [...session.timeline]
          .reverse()
          .find(
            (e) => e.kind === "tool" && e.toolId === approval.toolCallId,
          );
        if (targetTool && targetTool.kind === "tool") {
          targetTool.status = "denied";
        }
      }
      session.pendingApprovals = this.countPendingForSession(session.id);
      if (session.pendingApprovals === 0 && session.status === "waiting_approval") {
        session.status = "running";
      }
      this.persistSession(session);
    }
    return { ok: true };
  }

  async answerDialog(req: AnswerDialogRequest): Promise<{ ok: boolean }> {
    const dialog = this.pendingDialogs.get(req.dialogId);
    if (!dialog) {
      return { ok: false };
    }
    this.pendingDialogs.delete(req.dialogId);

    this.deps.agentWorker?.postMessage({
      type: "dialog_answer",
      sessionId: dialog.sessionId,
      dialogId: dialog.id,
      selectedValues: req.selectedValues,
      customText: req.customText,
      cancelled: req.cancelled,
    });

    const session = this.sessions.get(dialog.sessionId);
    if (session && session.status === "waiting_dialog") {
      session.status = "running";
      this.persistSession(session);
    }
    return { ok: true };
  }

  /* ------------------------------------------------------------------------ */
  /*  MCP Servers                                                             */
  /* ------------------------------------------------------------------------ */

  listMcpServers(): McpServerConfig[] {
    return Array.from(this.mcpServers.values());
  }

  addMcpServer(req: AddMcpServerRequest): McpServerConfig {
    const trimmedName = req.name.trim();
    if (!trimmedName) {
      throw new Error("MCP 服务名称不能为空");
    }
    if (RESERVED_INTERNAL_MCP_NAMES.has(trimmedName.toLowerCase())) {
      throw new Error(
        `名称「${trimmedName}」为系统保留标识，请更换其他服务名称`,
      );
    }
    for (const existing of this.mcpServers.values()) {
      if (existing.name.toLowerCase() === trimmedName.toLowerCase()) {
        throw new Error(`已存在同名 MCP 服务：${trimmedName}`);
      }
    }

    const id = `mcp-${randomUUID().slice(0, 8)}`;
    const srv: McpServerConfig = {
      id,
      name: trimmedName,
      transport: req.transport,
      command: req.command,
      args: req.args,
      url: req.url,
      envKeys: Object.keys(req.env ?? {}),
      enabled: true,
      builtIn: false,
      status: "starting",
      toolCount: 0,
      tools: [],
    };
    this.mcpServers.set(id, srv);
    if (req.env && Object.keys(req.env).length > 0) {
      this.mcpSecrets.set(id, req.env);
    }
    this.saveMcpServers();

    this.deps.mcpWorker?.postMessage({
      type: "start_server",
      serverId: id,
      name: srv.name,
      transport: srv.transport,
      command: srv.command,
      args: srv.args,
      url: srv.url,
      env: req.env,
    });
    void this.syncExternalMcpServersToLiveSessions();
    return { ...srv };
  }

  removeMcpServer(serverId: string): { ok: boolean } {
    this.deps.mcpWorker?.postMessage({ type: "stop_server", serverId });
    this.mcpServers.delete(serverId);
    this.mcpSecrets.delete(serverId);
    this.saveMcpServers();
    void this.syncExternalMcpServersToLiveSessions();
    return { ok: true };
  }

  toggleMcpServer(serverId: string, enabled: boolean): McpServerConfig {
    const srv = this.mcpServers.get(serverId);
    if (!srv) throw new Error(`未找到 MCP 服务：${serverId}`);
    srv.enabled = enabled;
    if (enabled) {
      srv.status = "starting";
      srv.lastError = undefined;
      this.deps.mcpWorker?.postMessage({
        type: "start_server",
        serverId: srv.id,
        name: srv.name,
        transport: srv.transport,
        command: srv.command,
        args: srv.args,
        url: srv.url,
        env: this.mcpSecrets.get(srv.id),
      });
    } else {
      srv.status = "stopped";
      srv.toolCount = 0;
      srv.tools = [];
      srv.lastError = undefined;
      this.deps.mcpWorker?.postMessage({ type: "stop_server", serverId: srv.id });
    }
    this.saveMcpServers();
    void this.syncExternalMcpServersToLiveSessions();
    return { ...srv };
  }

  reloadMcpServer(serverId: string): McpServerConfig {
    const srv = this.mcpServers.get(serverId);
    if (!srv) throw new Error(`未找到 MCP 服务：${serverId}`);
    srv.enabled = true;
    srv.status = "starting";
    srv.toolCount = 0;
    srv.tools = [];
    srv.lastError = undefined;
    this.deps.mcpWorker?.postMessage({
      type: "reload_server",
      serverId: srv.id,
      name: srv.name,
      transport: srv.transport,
      command: srv.command,
      args: srv.args,
      url: srv.url,
      env: this.mcpSecrets.get(srv.id),
    });
    this.saveMcpServers();
    void this.syncExternalMcpServersToLiveSessions();
    return { ...srv };
  }

  /* ------------------------------------------------------------------------ */
  /*  Scheduled Cowork Tasks                                                  */
  /* ------------------------------------------------------------------------ */

  listSchedules(): ScheduleItem[] {
    return Array.from(this.schedules.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }

  createSchedule(req: CreateScheduleRequest): ScheduleItem {
    const firstConfigured = this.deps.opsDaemon.getFirstConfiguredProfile();
    const rawProfileId = req.profileId?.trim() ?? "";
    const resolvedProfileId =
      rawProfileId && !LEGACY_SUBSCRIPTION_PROFILE_IDS.has(rawProfileId)
        ? rawProfileId
        : (firstConfigured?.id ?? "");
    const resolvedModel =
      req.model?.trim() ||
      (resolvedProfileId === firstConfigured?.id
        ? firstConfigured?.model
        : undefined);

    const item: ScheduleItem = {
      id: `sch-${randomUUID().slice(0, 8)}`,
      name: req.name,
      cron: req.cron,
      prompt: req.prompt,
      profileId: resolvedProfileId,
      ...(resolvedModel ? { model: resolvedModel } : {}),
      readOnly: req.readOnly,
      enabled: true,
      lastStatus: "never",
      createdAt: new Date().toISOString(),
    };
    this.schedules.set(item.id, item);
    this.saveSchedules();
    void this.deps.opsDaemon.syncSchedule(item).catch(() => undefined);
    return { ...item };
  }

  toggleSchedule(scheduleId: string, enabled: boolean): ScheduleItem {
    const item = this.schedules.get(scheduleId);
    if (!item) throw new Error(`未找到定时任务：${scheduleId}`);
    item.enabled = enabled;
    this.saveSchedules();
    void this.deps.opsDaemon.syncSchedule(item).catch(() => undefined);
    return { ...item };
  }

  deleteSchedule(scheduleId: string): { ok: boolean } {
    this.schedules.delete(scheduleId);
    this.saveSchedules();
    void this.deps.opsDaemon.deleteDaemonSchedule(scheduleId).catch(() => undefined);
    return { ok: true };
  }

  async runScheduleNow(
    scheduleId: string,
  ): Promise<{ ok: boolean; sessionId?: string }> {
    const item = this.schedules.get(scheduleId);
    if (!item) throw new Error(`未找到定时任务：${scheduleId}`);

    item.lastRunAt = new Date().toISOString();
    item.lastStatus = "running";
    const usableProfileId =
      item.profileId && !LEGACY_SUBSCRIPTION_PROFILE_IDS.has(item.profileId)
        ? item.profileId
        : undefined;
    const session = await this.createSession({
      title: `[定时任务] ${item.name}`,
      profileId: usableProfileId,
      model: item.model,
      permissionMode: item.readOnly ? "ask" : "auto",
    });
    if (!usableProfileId && session.profileId) {
      item.profileId = session.profileId;
      if (session.model) item.model = session.model;
    }
    item.lastSessionId = session.id;
    this.saveSchedules();

    const sent = await this.sendMessage({
      sessionId: session.id,
      text: item.prompt,
    });
    item.lastStatus = sent.ok ? "ok" : "error";
    this.saveSchedules();
    this.deps.onNotify?.({
      kind: "schedule_run",
      title: `定时任务已触发：${item.name}`,
      body: sent.ok ? "已开始执行定时任务。" : "定时任务启动失败。",
    });
    return { ok: sent.ok, sessionId: session.id };
  }

  /**
   * Handles real-time `vmproto` notifications pushed by `navis-cowork-svc` /
   * `navis-guestd` (`stdout`, `stderr`, `exit`, `fs_delete_blocked`).
   */
  handleVmEvent(method: string, params: Record<string, unknown>): void {
    const processId = String(params.processId ?? params.id ?? "");
    const paramSessionId = String(params.sessionId ?? "");

    if (method === "stdout" || method === "stderr") {
      if (!processId) return;
      const rawData =
        typeof params.data === "string"
          ? params.data
          : typeof params.chunk === "string"
            ? params.chunk
            : "";
      if (!rawData) return;
      this.deps.agentWorker?.postMessage({
        type: "vm_proc_event",
        processId,
        kind: method,
        data: rawData,
      });
      return;
    }

    if (method === "exit") {
      if (!processId) return;
      this.vmProcessToSession.delete(processId);
      const exitCode =
        typeof params.exitCode === "number"
          ? params.exitCode
          : typeof params.code === "number"
            ? params.code
            : 0;
      this.deps.agentWorker?.postMessage({
        type: "vm_proc_event",
        processId,
        kind: "exit",
        exitCode,
      });
      return;
    }

    if (method === "fs_delete_blocked") {
      const targetPath = String(
        params.path ?? params.targetPath ?? params.relativePath ?? "",
      );
      const shareName = String(params.shareName ?? params.mountName ?? "");
      const session =
        (paramSessionId ? this.sessions.get(paramSessionId) : undefined) ??
        Array.from(this.sessions.values()).find((s) =>
          s.mounts.some(
            (m) =>
              (shareName && m.name === shareName) ||
              (targetPath && targetPath.startsWith(m.vmPath)),
          ),
        );
      if (!session) return;

      const mount = session.mounts.find(
        (m) =>
          (shareName && m.name === shareName) ||
          (targetPath && targetPath.startsWith(m.vmPath)),
      );
      const now = new Date().toISOString();
      const approval: PendingApproval = {
        id: `apr-rwd-${randomUUID().slice(0, 8)}`,
        sessionId: session.id,
        requestId: `fs-delete-blocked-${randomUUID().slice(0, 8)}`,
        kind: "upgrade_rwd",
        toolName: "fsguard",
        title: mount
          ? `升级目录「${mount.name}」为允许删除（RWD）`
          : "升级挂载目录权限为允许删除（RWD）",
        summary: `沙箱文件保护已拦截对禁删目录（RW）中「${targetPath || shareName}」的删除操作。`,
        input: params,
        riskLevel: "high",
        mountId: mount?.id,
        targetPath: targetPath || undefined,
        createdAt: now,
      };
      this.pendingApprovals.set(approval.id, approval);
      session.pendingApprovals = this.countPendingForSession(session.id);
      session.status = "waiting_approval";
      this.persistSession(session);
      this.deps.broadcastEvent({
        type: "approval.requested",
        sessionId: session.id,
        timestamp: now,
        approval,
      });
    }
  }

  private async killVmProcessesForSession(sessionId: string): Promise<void> {
    const procIds: string[] = [];
    for (const [procId, sid] of this.vmProcessToSession.entries()) {
      if (sid === sessionId) {
        procIds.push(procId);
        this.vmProcessToSession.delete(procId);
      }
    }
    for (const procId of procIds) {
      await this.deps.vmClient.killInVm(procId).catch(() => undefined);
    }
  }

  dispose(): void {
    this.cancelPendingSteers();
    if (this.scheduleTicker) {
      clearInterval(this.scheduleTicker);
      this.scheduleTicker = null;
    }
    for (const [id, resolve] of this.pendingHostApprovals.entries()) {
      this.pendingHostApprovals.delete(id);
      resolve({ decision: "deny", reason: "Navis 正在退出" });
    }
    for (const [rpcId, pending] of this.pendingMcpWorkerRpcs.entries()) {
      this.pendingMcpWorkerRpcs.delete(rpcId);
      clearTimeout(pending.timer);
      pending.reject(new Error("Navis 正在退出"));
    }
    for (const [reqId, pending] of this.pendingCompactions.entries()) {
      this.pendingCompactions.delete(reqId);
      clearTimeout(pending.timer);
      pending.resolve({
        ok: false,
        compacted: false,
        beforeTokens: 0,
        afterTokens: 0,
        message: "Navis 正在退出",
      });
    }
    for (const watcher of this.outputWatchers.values()) {
      watcher.close();
    }
    this.outputWatchers.clear();
    for (const sessionId of this.activeAgentSessions.keys()) {
      this.deps.agentWorker?.postMessage({ type: "stop_session", sessionId });
      this.revokeSessionLeases(sessionId);
    }
    this.activeAgentSessions.clear();
    for (const procId of Array.from(this.vmProcessToSession.keys())) {
      this.vmProcessToSession.delete(procId);
      void this.deps.vmClient.killInVm(procId).catch(() => undefined);
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Internal Event Folding & Persistence                                    */
  /* ------------------------------------------------------------------------ */

  private handleIncomingEvent(event: CoworkEvent): void {
    const session = this.sessions.get(event.sessionId);
    if (session) {
      this.foldEventIntoSession(session, event);
      this.persistSession(session);
    }
    this.deps.broadcastEvent(event);
  }

  private foldEventIntoSession(
    session: CoworkSession,
    event: CoworkEvent,
  ): void {
    session.updatedAt = event.timestamp;
    const last = session.timeline[session.timeline.length - 1];

    switch (event.type) {
      case "session.init": {
        if (event.model) {
          session.model = event.model;
        }
        const entry: TimelineEntry = {
          id: `init-${randomUUID().slice(0, 8)}`,
          kind: "session_init",
          engine: event.engine ?? "ai-sdk",
          provider: event.provider,
          model: event.model,
          mcpStatus: event.mcpStatus,
          timestamp: event.timestamp,
        };
        session.timeline.push(entry);
        this.appendTranscript(session.id, entry);
        return;
      }
      case "text.delta": {
        if (last && last.kind === "thinking" && last.streaming) {
          this.finalizeStreamingEntries(session, event.timestamp);
        }
        if (last && last.kind === "text") {
          last.text += event.delta;
          last.streaming = true;
        } else {
          session.timeline.push({
            id: `txt-${randomUUID().slice(0, 8)}`,
            kind: "text",
            text: event.delta,
            streaming: true,
            timestamp: event.timestamp,
          });
        }
        return;
      }
      case "thinking.delta": {
        if (last && last.kind === "thinking") {
          last.text += event.delta;
          last.streaming = true;
        } else {
          session.timeline.push({
            id: `thk-${randomUUID().slice(0, 8)}`,
            kind: "thinking",
            text: event.delta,
            streaming: true,
            startedAt: event.timestamp,
            timestamp: event.timestamp,
          });
        }
        return;
      }
      case "tool.call": {
        this.finalizeStreamingEntries(session, event.timestamp);
        const entry: TimelineEntry = {
          id: `tl-${randomUUID().slice(0, 8)}`,
          kind: "tool",
          toolId: event.toolId,
          toolName: event.toolName,
          input: event.input,
          status: "running",
          timestamp: event.timestamp,
        };
        session.timeline.push(entry);
        this.appendTranscript(session.id, entry);
        return;
      }
      case "tool.result": {
        const target = [...session.timeline]
          .reverse()
          .find((e) => e.kind === "tool" && e.toolId === event.toolId);
        if (target && target.kind === "tool") {
          target.output = event.output;
          target.isError = event.isError;
          if (target.status !== "denied") {
            target.status = event.isError ? "error" : "done";
          }
          this.appendTranscript(session.id, target);
        }
        return;
      }
      case "approval.requested": {
        // Also inspect folder mount policies for `rw -> rwd` upgrade detection
        const enriched = localizeApproval(
          this.enrichApprovalWithMountPolicy(session, event.approval),
        );
        this.pendingApprovals.set(enriched.id, enriched);
        event.approval = enriched;
        session.pendingApprovals = this.countPendingForSession(session.id);
        session.status = "waiting_approval";
        this.deps.onNotify?.({
          kind: "approval_needed",
          title: "Navis 需要您的审批",
          body: enriched.title || enriched.toolName,
        });
        return;
      }
      case "dialog.requested": {
        const localized = localizeDialog(event.dialog);
        event.dialog = localized;
        this.pendingDialogs.set(localized.id, localized);
        session.status = "waiting_dialog";
        this.deps.onNotify?.({
          kind: "approval_needed",
          title: "Navis 需要您的确认",
          body: localized.title || localized.prompt,
        });
        return;
      }
      case "subagent.started": {
        const entry: TimelineEntry = {
          id: `sub-${randomUUID().slice(0, 8)}`,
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
        };
        session.timeline.push(entry);
        return;
      }
      case "subagent.progress": {
        const sub = [...session.timeline]
          .reverse()
          .find((e) => e.kind === "subagent" && e.taskId === event.taskId);
        if (sub && sub.kind === "subagent") {
          sub.progress.push(event.message);
          const steps = [...(sub.steps ?? [])];
          // Mark any previous running step as done when a new tool step arrives
          for (let i = 0; i < steps.length; i++) {
            if (steps[i].status === "running") {
              steps[i] = { ...steps[i], status: "done" };
            }
          }
          steps.push({
            id: `step-${steps.length + 1}`,
            tool: event.tool || "Step",
            arg: event.arg || event.message,
            status: event.stepStatus ?? "running",
            summary: event.message,
            timestamp: event.timestamp,
          });
          sub.steps = steps;
          sub.toolCount =
            event.toolCount ?? Math.max(sub.toolCount ?? 0, steps.length);
          if (event.tokens !== undefined) {
            sub.tokens = event.tokens;
          }
        }
        return;
      }
      case "subagent.done": {
        const sub = [...session.timeline]
          .reverse()
          .find((e) => e.kind === "subagent" && e.taskId === event.taskId);
        if (sub && sub.kind === "subagent") {
          sub.status = event.status;
          sub.summary = event.summary;
          if (sub.steps) {
            sub.steps = sub.steps.map((st) =>
              st.status === "running"
                ? { ...st, status: event.status === "error" ? "error" : "done" }
                : st,
            );
          }
          if (event.durationMs !== undefined) {
            sub.durationMs = event.durationMs;
          } else if (sub.startedAt) {
            const elapsed =
              Date.parse(event.timestamp) - Date.parse(sub.startedAt);
            if (Number.isFinite(elapsed) && elapsed >= 0) {
              sub.durationMs = elapsed;
            }
          }
          if (event.toolCount !== undefined) sub.toolCount = event.toolCount;
          if (event.tokens !== undefined) sub.tokens = event.tokens;
          this.appendTranscript(session.id, sub);
        }
        return;
      }
      case "user.steered": {
        const entry: TimelineEntry = {
          id: event.entryId,
          kind: "user",
          text: event.text,
          attachments: event.attachments,
          timestamp: event.timestamp,
        };
        session.timeline.push(entry);
        this.appendTranscript(session.id, entry);
        return;
      }
      case "source.added": {
        const entry: TimelineEntry = {
          id: `src-${randomUUID().slice(0, 8)}`,
          kind: "source",
          sourceId: event.sourceId,
          sourceType: event.sourceType,
          url: event.url,
          title: event.title,
          mediaType: event.mediaType,
          filename: event.filename,
          timestamp: event.timestamp,
        };
        session.timeline.push(entry);
        this.appendTranscript(session.id, entry);
        return;
      }
      case "output.updated": {
        session.outputs = event.outputs;
        session.outputCount = event.outputs.length;
        return;
      }
      case "turn.done": {
        session.contextTokens = event.contextTokens;
        this.finalizeStreamingEntries(session, event.timestamp);
        // Append finalized assistant text blocks to transcript
        for (const item of session.timeline.slice(-3)) {
          if (item.kind === "text") {
            this.appendTranscript(session.id, item);
          }
        }
        const entry: TimelineEntry = {
          id: `done-${randomUUID().slice(0, 8)}`,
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
        };
        session.timeline.push(entry);
        session.status = event.isError ? "error" : "idle";
        session.outputs = this.scanOutputs(session.id);
        session.outputCount = session.outputs.length;

        if (event.inputTokens || event.outputTokens || event.costUsd) {
          this.deps.opsDaemon.recordUsage(
            session.profileId,
            event.inputTokens ?? 0,
            event.outputTokens ?? 0,
            event.costUsd ?? 0,
          );
        }
        this.deps.onNotify?.({
          kind: "turn_complete",
          title: event.isError ? "任务执行异常" : "Navis 已完成回复",
          body: session.title,
        });
        return;
      }
      case "error": {
        this.finalizeStreamingEntries(session, event.timestamp);
        const localizedMessage = localizeWorkerError(event.code, event.message);
        event.message = localizedMessage;
        const entry: TimelineEntry = {
          id: `err-${randomUUID().slice(0, 8)}`,
          kind: "error",
          message: localizedMessage,
          code: event.code,
          timestamp: event.timestamp,
        };
        session.timeline.push(entry);
        this.appendTranscript(session.id, entry);
        session.status = "error";
      }
    }
  }

  private isDeleteApprovalRequest(approval: PendingApproval): boolean {
    if (approval.kind === "upgrade_rwd") {
      return true;
    }
    const lowerTool = approval.toolName.trim().toLowerCase();
    // Strictly exclude read/search/write/edit tools from triggering `rw -> rwd` upgrade
    if (
      lowerTool === "read" ||
      lowerTool === "read_file" ||
      lowerTool === "view" ||
      lowerTool === "glob" ||
      lowerTool === "grep" ||
      lowerTool === "ls" ||
      lowerTool === "find" ||
      lowerTool === "write" ||
      lowerTool === "write_file" ||
      lowerTool === "edit" ||
      lowerTool === "edit_file" ||
      lowerTool === "multiedit" ||
      lowerTool === "notebookedit"
    ) {
      return false;
    }
    if (approval.riskLevel === "destructive") {
      return true;
    }
    if (
      /\b(delete|remove|unlink|rmdir|rm|trash|purge|wipe)\b|delete/i.test(
        lowerTool,
      )
    ) {
      return true;
    }
    if (
      lowerTool === "bash" ||
      lowerTool === "shell" ||
      lowerTool === "run_command"
    ) {
      const inputObj =
        approval.input && typeof approval.input === "object"
          ? (approval.input as Record<string, unknown>)
          : undefined;
      const command =
        typeof inputObj?.command === "string" ? inputObj.command : "";
      if (
        /\b(rm|rmdir|unlink|del|erase|remove-item|shred)\b|\bgit\s+(rm|clean)\b/i.test(
          command,
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private enrichApprovalWithMountPolicy(
    session: CoworkSession,
    approval: PendingApproval,
  ): PendingApproval {
    if (
      !approval.targetPath ||
      session.mounts.length === 0 ||
      !this.isDeleteApprovalRequest(approval)
    ) {
      return approval;
    }
    const translator = new SessionPathTranslator(
      session.id,
      session.workspaceDir,
      session.mounts,
    );
    const guard = translator.checkAccess(approval.targetPath, "delete");
    if (guard.requiresUpgradeRwd && guard.mount) {
      return {
        ...approval,
        kind: "upgrade_rwd",
        riskLevel: "high",
        mountId: guard.mount.id,
        title: `升级目录「${guard.mount.name}」为允许删除（RWD）`,
        summary:
          guard.reason ||
          `工具 ${approval.toolName} 请求删除禁删目录「${guard.mount.name}」中的文件。`,
      };
    }
    return approval;
  }

  private finalizeStreamingEntries(
    session: CoworkSession,
    endTimestamp?: string,
  ): void {
    const endMs = endTimestamp ? Date.parse(endTimestamp) : Date.now();
    for (const item of session.timeline) {
      if (item.kind === "thinking" && item.streaming) {
        item.streaming = false;
        if (item.durationMs === undefined) {
          const startMs = Date.parse(item.startedAt ?? item.timestamp);
          if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
            item.durationMs = endMs - startMs;
          }
        }
      } else if (item.kind === "text" && item.streaming) {
        item.streaming = false;
      }
    }
  }

  private countPendingForSession(sessionId: string): number {
    let count = 0;
    for (const a of this.pendingApprovals.values()) {
      if (a.sessionId === sessionId) count += 1;
    }
    return count;
  }

  private buildCoworkSystemPrompt(
    session: CoworkSession,
    runtimeMode: ExecutionMode = session.executionMode,
  ): string {
    const mountLines =
      session.mounts.length > 0
        ? session.mounts
            .filter((m) => m.mode !== "off")
            .map(
              (m) =>
                `- ${m.name}: ${runtimeMode === "vm" ? m.vmPath : m.hostPath} (mode: ${m.mode.toUpperCase()})`,
            )
            .join("\n")
        : "- None mounted yet";

    const outDir =
      runtimeMode === "vm"
        ? `/sessions/${session.id}/outputs`
        : path.join(session.workspaceDir, "outputs");
    const upDir =
      runtimeMode === "vm"
        ? `/sessions/${session.id}/uploads`
        : path.join(session.workspaceDir, "uploads");

    const lines = [
      "You are running inside a Navis Cowork Workspace session.",
      `- Session Uploads (read-only user attachments): ${upDir}`,
      `- Session Outputs (place final user deliverables here): ${outDir}`,
      "- Mounted Host Folders:",
      mountLines,
      "Respect mount modes strictly: RO = read-only, RW = read/write without delete, RWD = full read/write/delete.",
      "- Built-in Cowork Tools: call `present_files` to surface final deliverables in the user's Outputs drawer; call `request_cowork_directory` when you need access to a new host folder; call `allow_cowork_file_delete` before deleting files in an RW mount.",
    ];

    const settings = this.deps.settingsStore?.get();
    if (settings) {
      const profileBits: string[] = [];
      if (settings.displayName.trim()) {
        profileBits.push(`User Name: ${settings.displayName.trim()}`);
      }
      if (settings.workRole.trim()) {
        profileBits.push(`User Role / Domain: ${settings.workRole.trim()}`);
      }
      if (profileBits.length > 0) {
        lines.push("", "## User Profile", ...profileBits);
      }
      if (settings.globalInstructions.trim()) {
        lines.push("", "## User Global Instructions", settings.globalInstructions.trim());
      }
    }

    const k8sSummary = formatK8sActiveContextPrompt(
      this.deps.getActiveK8sContext?.(),
    );
    if (k8sSummary) {
      lines.push("", k8sSummary);
    }

    const sshSummary = formatSshActiveContextPrompt(
      this.deps.getActiveSshContext?.(),
    );
    if (sshSummary) {
      lines.push("", sshSummary);
    }

    return lines.join("\n");
  }

  private async resolveEffectiveExecutionMode(
    configuredMode: ExecutionMode,
  ): Promise<ExecutionMode> {
    if (configuredMode !== "vm") {
      return "local";
    }
    let serviceReachable = true;
    if (typeof this.deps.vmClient.isConnected === "function") {
      serviceReachable = this.deps.vmClient.isConnected();
      if (
        !serviceReachable &&
        typeof this.deps.vmClient.tryConnectQuietly === "function"
      ) {
        serviceReachable = await this.deps.vmClient.tryConnectQuietly(300);
      }
    }
    if (!serviceReachable) {
      return "local";
    }
    const vmStatus = await this.deps.vmClient.getStatus().catch(() => null);
    const connected =
      Boolean(vmStatus?.serviceConnected) &&
      (typeof this.deps.vmClient.isConnected === "function"
        ? this.deps.vmClient.isConnected()
        : true);
    if (connected && vmStatus?.vmRunning) {
      return "vm";
    }
    if (connected && vmStatus?.bundleReady) {
      const started = await this.deps.vmClient.startVM().catch(() => null);
      if (started?.vmRunning) {
        return "vm";
      }
    }
    return "local";
  }

  private async startOrUpdateAgentSession(
    session: CoworkSession,
    profileId: string,
    executionMode: ExecutionMode,
    priorTimeline: TimelineEntry[],
  ): Promise<{ ok: boolean; error?: string }> {
    if (!this.deps.agentWorker) {
      return { ok: false, error: "Agent 运行时工作进程尚未初始化。" };
    }
    try {
      const acquired = await acquireLeasedModelEndpoint({
        sessionId: session.id,
        profileId,
        modelOverride: session.model || undefined,
        leaseClient: this.deps.opsDaemon,
        onLeaseIssued: (tok) => this.trackSessionLease(session.id, tok),
      });

      let mcpEndpoint: { url: string; token: string } | null =
        acquired.mcpEndpoint ?? null;
      if (!mcpEndpoint) {
        const mcpLease = await this.deps.opsDaemon.createMcpLease(
          session.id,
          "local",
        );
        if (mcpLease) {
          this.trackSessionLease(session.id, mcpLease.token);
          mcpEndpoint = mcpLease;
        }
      }
      if (mcpEndpoint) {
        this.sessionMcpEndpoints.set(session.id, mcpEndpoint);
      }

      const hideGlobs = this.deps.settingsStore?.get().hideGlobs ?? [];
      if (executionMode === "vm") {
        for (const mount of session.mounts) {
          if (mount.mode !== "off") {
            await this.deps.vmClient
              .mountPath(session.id, mount, hideGlobs)
              .catch(() => undefined);
          }
        }
      }

      const legacyTimelineSeed = this.buildLegacyTimelineSeed(
        session.workspaceDir,
        priorTimeline,
      );

      this.deps.agentWorker.postMessage({
        type: "start_or_update_session",
        sessionId: session.id,
        workspaceDir: session.workspaceDir,
        executionMode,
        mounts: [...session.mounts],
        hideGlobs: [...hideGlobs],
        permissionMode: session.permissionMode,
        thinkingEnabled: session.thinkingEnabled ?? true,
        thinkingEffort: session.thinkingEffort ?? "med",
        systemPrompt: this.buildCoworkSystemPrompt(session, executionMode),
        skillsPrompt: this.deps.skillLoader.buildActiveSkillsPrompt(),
        endpoint: acquired.endpoint,
        agentModelConfig: this.deps.opsDaemon.getAgentModelConfig(),
        mcpConfig: this.buildSessionMcpRuntimeConfig(mcpEndpoint),
        ...(legacyTimelineSeed.length > 0 ? { legacyTimelineSeed } : {}),
      });
      this.activeAgentSessions.set(session.id, {
        executionMode,
        profileId: acquired.profile.id,
      });
      return { ok: true };
    } catch (err) {
      this.revokeSessionLeases(session.id);
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private buildLegacyTimelineSeed(
    workspaceDir: string,
    priorTimeline: TimelineEntry[],
  ): Array<{ role: "user" | "assistant"; text: string }> {
    const messagesFile = path.join(workspaceDir, "agent-messages.jsonl");
    if (fs.existsSync(messagesFile)) {
      try {
        if (fs.statSync(messagesFile).size > 0) {
          return [];
        }
      } catch {
        // ignore stat errors
      }
    }
    const seed: Array<{ role: "user" | "assistant"; text: string }> = [];
    for (const entry of priorTimeline) {
      if (entry.kind === "user" && entry.text.trim()) {
        seed.push({ role: "user", text: entry.text });
      } else if (entry.kind === "text" && entry.text.trim()) {
        const prev = seed[seed.length - 1];
        if (prev && prev.role === "assistant") {
          prev.text = `${prev.text}\n${entry.text}`;
        } else {
          seed.push({ role: "assistant", text: entry.text });
        }
      }
    }
    return seed;
  }

  private async handleAgentHostRpc(
    msg: Extract<AgentWorkerOutboundMessage, { type: "host_rpc_request" }>,
  ): Promise<void> {
    const reply = (payload: { result?: unknown; error?: string }) => {
      this.deps.agentWorker?.postMessage({
        type: "host_rpc_response",
        requestId: msg.requestId,
        ...payload,
      });
    };

    try {
      const p = msg.params ?? {};
      switch (msg.method) {
        case "acquire_model_lease": {
          const profileId = String(p.profileId ?? "").trim();
          const modelOverride =
            typeof p.modelOverride === "string" && p.modelOverride.trim()
              ? p.modelOverride.trim()
              : typeof p.model === "string" && p.model.trim()
                ? p.model.trim()
                : undefined;
          if (!profileId) {
            throw new Error("acquire_model_lease requires profileId");
          }
          const acquired = await acquireLeasedModelEndpoint({
            sessionId: msg.sessionId,
            profileId,
            modelOverride,
            leaseClient: this.deps.opsDaemon,
            onLeaseIssued: (tok) => this.trackSessionLease(msg.sessionId, tok),
          });
          reply({ result: acquired.endpoint });
          return;
        }
        case "mcp_rpc": {
          const serverName = String(p.serverName ?? "").trim();
          const rpcMessage = p.message ?? p.rpcMessage;
          if (!serverName) {
            throw new Error("mcp_rpc requires serverName");
          }
          const response = await this.handleSessionMcpMessage(
            msg.sessionId,
            serverName,
            rpcMessage,
          );
          reply({ result: response });
          return;
        }
        case "vm_exec": {
          const command = String(p.command ?? "").trim();
          if (!command) {
            throw new Error("vm_exec requires command");
          }
          const args = Array.isArray(p.args) ? p.args.map(String) : [];
          const cwd = typeof p.cwd === "string" ? p.cwd : undefined;
          const env =
            p.env && typeof p.env === "object" && !Array.isArray(p.env)
              ? (p.env as Record<string, string>)
              : undefined;
          const res = await this.deps.vmClient.execInVm({
            sessionId: msg.sessionId,
            command,
            args,
            cwd,
            env,
            stdin: typeof p.stdin === "string" ? p.stdin : undefined,
            stdinEncoding:
              p.stdinEncoding === "base64"
                ? "base64"
                : p.stdinEncoding === "utf8"
                  ? "utf8"
                  : undefined,
            timeoutMs:
              typeof p.timeoutMs === "number" ? p.timeoutMs : undefined,
            maxOutputBytes:
              typeof p.maxOutputBytes === "number"
                ? p.maxOutputBytes
                : undefined,
          });
          reply({ result: res });
          return;
        }
        case "vm_fs_read": {
          const targetPath = String(p.path ?? "").trim();
          if (!targetPath) {
            throw new Error("vm_fs_read requires path");
          }
          const res = await this.deps.vmClient.fsReadInVm({
            sessionId: msg.sessionId,
            path: targetPath,
            offset: typeof p.offset === "number" ? p.offset : undefined,
            maxBytes: typeof p.maxBytes === "number" ? p.maxBytes : undefined,
          });
          reply({ result: res });
          return;
        }
        case "vm_fs_write": {
          const targetPath = String(p.path ?? "").trim();
          if (!targetPath) {
            throw new Error("vm_fs_write requires path");
          }
          const content = typeof p.content === "string" ? p.content : "";
          const res = await this.deps.vmClient.fsWriteInVm({
            sessionId: msg.sessionId,
            path: targetPath,
            content,
            encoding:
              p.encoding === "base64"
                ? "base64"
                : p.encoding === "utf8"
                  ? "utf8"
                  : undefined,
            createDirs:
              typeof p.createDirs === "boolean" ? p.createDirs : undefined,
            allowOverwrite:
              typeof p.allowOverwrite === "boolean"
                ? p.allowOverwrite
                : undefined,
          });
          reply({ result: res });
          return;
        }
        case "vm_spawn": {
          const command = String(p.command ?? "").trim();
          if (!command) {
            throw new Error("vm_spawn requires command");
          }
          const args = Array.isArray(p.args) ? p.args.map(String) : [];
          const cwd =
            typeof p.cwd === "string" && p.cwd.trim()
              ? p.cwd
              : `/sessions/${msg.sessionId}`;
          const env =
            p.env && typeof p.env === "object" && !Array.isArray(p.env)
              ? (p.env as Record<string, string>)
              : undefined;
          const res = await this.deps.vmClient.spawnInVm({
            sessionId: msg.sessionId,
            command,
            args,
            cwd,
            env,
          });
          this.vmProcessToSession.set(res.processId, msg.sessionId);
          reply({ result: res });
          return;
        }
        case "vm_kill": {
          const processId = String(p.processId ?? "").trim();
          if (!processId) {
            throw new Error("vm_kill requires processId");
          }
          const signal = typeof p.signal === "string" ? p.signal : undefined;
          await this.deps.vmClient.killInVm(processId, signal);
          this.vmProcessToSession.delete(processId);
          reply({ result: { ok: true } });
          return;
        }
        default: {
          const unknownMethod: never = msg.method;
          throw new Error(`Unsupported host RPC method: ${String(unknownMethod)}`);
        }
      }
    } catch (err) {
      reply({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private findMountIdForApproval(
    sessionId: string,
    targetPath?: string,
  ): string | undefined {
    if (!targetPath) return undefined;
    const session = this.sessions.get(sessionId);
    if (!session || session.mounts.length === 0) return undefined;
    const translator = new SessionPathTranslator(
      session.id,
      session.workspaceDir,
      session.mounts,
    );
    const guard = translator.checkAccess(targetPath, "delete");
    return guard.mount?.id;
  }

  private getEnabledExternalMcpServerNames(): string[] {
    const names: string[] = [];
    for (const srv of this.mcpServers.values()) {
      if (srv.enabled) {
        names.push(srv.name);
      }
    }
    return names;
  }

  private buildSessionMcpRuntimeConfig(
    navisMcp?: { url: string; token: string } | null,
  ): SessionMcpRuntimeConfig {
    return {
      ...(navisMcp?.url && navisMcp?.token ? { navisMcp } : {}),
      internalHostServers: this.internalMcp.listServerNames(),
      externalMcpServers: this.getEnabledExternalMcpServerNames(),
    };
  }

  private trackSessionLease(sessionId: string, token?: string | null): void {
    if (!token) return;
    let tokens = this.sessionLeaseTokens.get(sessionId);
    if (!tokens) {
      tokens = new Set();
      this.sessionLeaseTokens.set(sessionId, tokens);
    }
    tokens.add(token);
  }

  private revokeSessionLeases(sessionId: string): void {
    this.sessionMcpEndpoints.delete(sessionId);
    const tokens = this.sessionLeaseTokens.get(sessionId);
    if (!tokens) return;
    this.sessionLeaseTokens.delete(sessionId);
    for (const tok of tokens) {
      void this.deps.opsDaemon.revokeLease(tok).catch(() => undefined);
    }
  }

  private syncExternalMcpServersToLiveSessions(): void {
    const resolveOrLeaseMcp = async (
      sessionId: string,
    ): Promise<{ url: string; token: string } | null> => {
      const leased = await this.deps.opsDaemon.createMcpLease(
        sessionId,
        "local",
      );
      if (leased) {
        this.trackSessionLease(sessionId, leased.token);
        this.sessionMcpEndpoints.set(sessionId, leased);
        return leased;
      }
      return null;
    };

    for (const sessionId of this.activeAgentSessions.keys()) {
      const cached = this.sessionMcpEndpoints.get(sessionId) ?? null;
      if (cached || !this.deps.opsDaemon.isConnected) {
        this.deps.agentWorker?.postMessage({
          type: "update_mcp_config",
          sessionId,
          mcpConfig: this.buildSessionMcpRuntimeConfig(cached),
        });
      } else {
        void resolveOrLeaseMcp(sessionId).then((endpoint) => {
          if (!this.activeAgentSessions.has(sessionId)) {
            this.revokeSessionLeases(sessionId);
            return;
          }
          this.deps.agentWorker?.postMessage({
            type: "update_mcp_config",
            sessionId,
            mcpConfig: this.buildSessionMcpRuntimeConfig(endpoint),
          });
        });
      }
    }
  }

  private requestHostApproval(
    approval: PendingApproval,
  ): Promise<{ decision: ApprovalDecision; reason?: string }> {
    const session = this.sessions.get(approval.sessionId);
    if (!session) {
      return Promise.resolve({ decision: "deny", reason: "会话不存在" });
    }
    const localized = localizeApproval(approval);
    return new Promise((resolve) => {
      this.pendingApprovals.set(localized.id, localized);
      this.pendingHostApprovals.set(localized.id, resolve);
      session.pendingApprovals = this.countPendingForSession(session.id);
      session.status = "waiting_approval";
      this.persistSession(session);
      this.deps.broadcastEvent({
        type: "approval.requested",
        sessionId: localized.sessionId,
        timestamp: localized.createdAt,
        approval: localized,
      });
      this.deps.onNotify?.({
        kind: "approval_needed",
        title: "Navis 需要您的审批",
        body: localized.title || localized.toolName,
      });
    });
  }

  private handleFilesPresented(
    sessionId: string,
    presentedPaths: string[],
  ): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const outputs = this.scanOutputs(sessionId);
    session.outputs = outputs;
    session.outputCount = outputs.length;
    session.updatedAt = new Date().toISOString();
    this.persistSession(session);
    this.deps.broadcastEvent({
      type: "output.updated",
      sessionId,
      timestamp: session.updatedAt,
      outputs,
      presentedPaths,
    });
  }

  async handleSessionMcpMessage(
    sessionId: string,
    serverName: string,
    message: unknown,
  ): Promise<unknown> {
    if (this.internalMcp.has(serverName)) {
      return this.internalMcp.dispatch({ sessionId }, serverName, message);
    }

    const external = Array.from(this.mcpServers.values()).find(
      (s) => s.enabled && s.name === serverName,
    );
    const reqId =
      message && typeof message === "object" && "id" in message
        ? ((message as { id?: unknown }).id ?? null)
        : null;

    if (!external || !this.deps.mcpWorker) {
      return {
        jsonrpc: "2.0",
        id: reqId,
        error: {
          code: -32601,
          message: `MCP server "${serverName}" is not available`,
        },
      };
    }

    const rpcId = `mcp-rpc-${randomUUID()}`;
    const rpcPayload =
      message && typeof message === "object"
        ? (message as Record<string, unknown>)
        : {};

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingMcpWorkerRpcs.delete(rpcId);
        reject(new Error(`MCP proxy timeout on "${serverName}"`));
      }, 35_000);

      this.pendingMcpWorkerRpcs.set(rpcId, { resolve, reject, timer });
      this.deps.mcpWorker!.postMessage({
        type: "mcp_rpc",
        rpcId,
        serverId: external.id,
        message: rpcPayload,
      });
    });
  }

  private scanOutputs(sessionId: string): OutputArtifact[] {
    const session = this.sessions.get(sessionId);
    if (!session) return [];
    const outputsDir = path.join(session.workspaceDir, "outputs");
    if (!fs.existsSync(outputsDir)) return [];

    const results: OutputArtifact[] = [];
    const walk = (dir: string, prefix: string) => {
      for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${dirent.name}` : dirent.name;
        const full = path.join(dir, dirent.name);
        if (dirent.isDirectory()) {
          walk(full, rel);
        } else if (dirent.isFile()) {
          const st = fs.statSync(full);
          const mimeType = guessMimeType(dirent.name);
          results.push({
            relativePath: rel,
            name: dirent.name,
            sizeBytes: st.size,
            mimeType,
            modifiedAt: st.mtime.toISOString(),
            previewUrl: buildPreviewUrl(sessionId, rel),
            isPreviewableText: isTextMime(mimeType),
            isPreviewableImage: isImageMime(mimeType),
          });
        }
      }
    };
    walk(outputsDir, "");
    return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  private watchOutputs(sessionId: string): void {
    if (this.outputWatchers.has(sessionId)) return;
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const outputsDir = path.join(session.workspaceDir, "outputs");
    if (!fs.existsSync(outputsDir)) return;

    let debounce: NodeJS.Timeout | null = null;
    try {
      const watcher = fs.watch(outputsDir, { recursive: true }, () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => {
          const outputs = this.scanOutputs(sessionId);
          this.handleIncomingEvent({
            type: "output.updated",
            sessionId,
            timestamp: new Date().toISOString(),
            outputs,
          });
        }, 250);
      });
      this.outputWatchers.set(sessionId, watcher);
    } catch {
      // recursive fs.watch may not be supported on some minimal FS environments
    }
  }

  private toSummary(s: CoworkSession): CoworkSessionSummary {
    return {
      id: s.id,
      title: s.title,
      profileId: s.profileId,
      model: s.model,
      permissionMode: s.permissionMode,
      executionMode: s.executionMode,
      status: s.status,
      pendingApprovals: this.countPendingForSession(s.id),
      mountCount: s.mounts.filter((m) => m.mode !== "off").length,
      outputCount: s.outputs.length,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    };
  }

  private appendTranscript(sessionId: string, entry: TimelineEntry): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    try {
      const file = path.join(session.workspaceDir, "transcript.jsonl");
      fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");
    } catch {
      // ignore
    }
  }

  private persistSession(session: CoworkSession): void {
    try {
      fs.mkdirSync(session.workspaceDir, { recursive: true });
      fs.writeFileSync(
        path.join(session.workspaceDir, "session.json"),
        JSON.stringify(session, null, 2),
        "utf8",
      );
    } catch {
      // ignore
    }
  }

  private loadSessionsFromDisk(): void {
    if (!fs.existsSync(this.sessionsDir)) return;
    const firstConfigured = this.deps.opsDaemon.getFirstConfiguredProfile();
    for (const dirent of fs.readdirSync(this.sessionsDir, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const metaPath = path.join(this.sessionsDir, dirent.name, "session.json");
      if (!fs.existsSync(metaPath)) continue;
      try {
        const raw = JSON.parse(
          fs.readFileSync(metaPath, "utf8"),
        ) as Record<string, unknown>;
        if (!raw || typeof raw.id !== "string" || !raw.id) continue;

        let migrated = false;
        if ("harness" in raw || "cliSessionId" in raw) {
          delete raw.harness;
          delete raw.cliSessionId;
          migrated = true;
        }

        const rawProfileId =
          typeof raw.profileId === "string" ? raw.profileId : "";
        let profileId = rawProfileId;
        let model = typeof raw.model === "string" ? raw.model : "";
        if (isLegacySubscriptionProfile({ id: rawProfileId })) {
          profileId = firstConfigured?.id ?? "";
          model = firstConfigured?.model ?? "";
          migrated = true;
        }

        const rawTimeline = Array.isArray(raw.timeline) ? raw.timeline : [];
        const timeline: TimelineEntry[] = rawTimeline.map((item) => {
          if (
            item &&
            typeof item === "object" &&
            (item as { kind?: unknown }).kind === "session_init"
          ) {
            const initItem = { ...(item as Record<string, unknown>) };
            if ("harness" in initItem || "cliSessionId" in initItem) {
              delete initItem.harness;
              delete initItem.cliSessionId;
              migrated = true;
            }
            if (typeof initItem.engine !== "string") {
              initItem.engine = "ai-sdk";
            }
            return initItem as unknown as TimelineEntry;
          }
          return item as TimelineEntry;
        });

        const parsed: CoworkSession = {
          ...(raw as unknown as CoworkSession),
          profileId,
          model,
          workspaceDir: path.join(this.sessionsDir, dirent.name),
          permissionMode: normalizePermissionMode(raw.permissionMode),
          status: "idle",
          pendingApprovals: 0,
          timeline,
        };
        this.sessions.set(parsed.id, parsed);
        parsed.outputs = this.scanOutputs(parsed.id);
        parsed.outputCount = parsed.outputs.length;
        if (migrated) {
          this.persistSession(parsed);
        }
        this.watchOutputs(parsed.id);
      } catch {
        // ignore corrupted session file
      }
    }
  }

  private loadMcpServers(): void {
    if (!fs.existsSync(this.mcpStatePath)) return;
    try {
      const list = JSON.parse(
        fs.readFileSync(this.mcpStatePath, "utf8"),
      ) as McpServerConfig[];
      for (const srv of list) {
        if (srv?.id && !srv.builtIn) {
          this.mcpServers.set(srv.id, {
            ...srv,
            tools: Array.isArray(srv.tools) ? srv.tools : [],
            status: "stopped",
          });
        }
      }
    } catch {
      // ignore
    }
  }

  private saveMcpServers(): void {
    try {
      fs.mkdirSync(path.dirname(this.mcpStatePath), { recursive: true });
      fs.writeFileSync(
        this.mcpStatePath,
        JSON.stringify(Array.from(this.mcpServers.values()), null, 2),
        "utf8",
      );
    } catch {
      // ignore
    }
  }

  private loadSchedules(): void {
    if (!fs.existsSync(this.schedulesStatePath)) return;
    const firstConfigured = this.deps.opsDaemon.getFirstConfiguredProfile();
    let migrated = false;
    try {
      const list = JSON.parse(
        fs.readFileSync(this.schedulesStatePath, "utf8"),
      ) as Array<Record<string, unknown>>;
      for (const raw of list) {
        if (!raw || typeof raw.id !== "string" || !raw.id) continue;
        const copy = { ...raw };
        if ("harness" in copy) {
          delete copy.harness;
          migrated = true;
        }
        const rawProfileId =
          typeof copy.profileId === "string" ? copy.profileId : "";
        let profileId = rawProfileId;
        let model = typeof copy.model === "string" ? copy.model : undefined;
        if (isLegacySubscriptionProfile({ id: rawProfileId })) {
          profileId = firstConfigured?.id ?? "";
          model = firstConfigured?.model;
          migrated = true;
        }
        const item: ScheduleItem = {
          ...(copy as unknown as ScheduleItem),
          profileId,
          ...(model ? { model } : {}),
        };
        this.schedules.set(item.id, item);
      }
      if (migrated) {
        this.saveSchedules();
      }
    } catch {
      // ignore
    }
  }

  private saveSchedules(): void {
    try {
      fs.mkdirSync(path.dirname(this.schedulesStatePath), { recursive: true });
      fs.writeFileSync(
        this.schedulesStatePath,
        JSON.stringify(Array.from(this.schedules.values()), null, 2),
        "utf8",
      );
    } catch {
      // ignore
    }
  }

  private startScheduleLoop(): void {
    // Lightweight minute-granularity check for fallback cron execution when ops-daemon isn't attached
    this.scheduleTicker = setInterval(() => {
      if (this.deps.opsDaemon.isConnected) return;
      const now = new Date();
      for (const item of this.schedules.values()) {
        if (!item.enabled) continue;
        if (item.lastRunAt) {
          const elapsedMs = now.getTime() - new Date(item.lastRunAt).getTime();
          if (elapsedMs < 55_000) continue;
        }
        if (matchesSimpleCron(item.cron, now)) {
          void this.runScheduleNow(item.id).catch(() => undefined);
        }
      }
    }, 30_000);
    this.scheduleTicker.unref?.();
  }
}

function matchesSimpleCron(expr: string, date: Date): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [min, hour, dom, month, dow] = parts;
  const check = (field: string, value: number): boolean => {
    if (field === "*") return true;
    if (field.startsWith("*/")) {
      const step = Number.parseInt(field.slice(2), 10);
      return Number.isFinite(step) && step > 0 && value % step === 0;
    }
    return field.split(",").some((part) => Number.parseInt(part, 10) === value);
  };
  return (
    check(min, date.getMinutes()) &&
    check(hour, date.getHours()) &&
    check(dom, date.getDate()) &&
    check(month, date.getMonth() + 1) &&
    check(dow, date.getDay())
  );
}

function measureDirBytes(dirPath: string): number {
  if (!dirPath || !fs.existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    try {
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          total += fs.statSync(full).size;
        }
      }
    } catch {
      // ignore
    }
  }
  return total;
}

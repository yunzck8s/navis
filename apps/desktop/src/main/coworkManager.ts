import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  normalizePermissionMode,
  type AddFolderMountRequest,
  AddMcpServerRequest,
  AnswerDialogRequest,
  ApprovalDecideRequest,
  ApprovalDecision,
  AuthStatus,
  CoworkEvent,
  CoworkSession,
  CoworkSessionSummary,
  CreateScheduleRequest,
  CreateSessionRequest,
  ExecutionMode,
  ExportOutputRequest,
  FolderMount,
  K8sActiveContext,
  ListPendingApprovalsResponse,
  McpServerConfig,
  OutputArtifact,
  OutputPreview,
  PendingApproval,
  PendingDialog,
  ReadOutputPreviewRequest,
  ScheduleItem,
  SendMessageRequest,
  SetPermissionModeRequest,
  SetSessionModelRequest,
  SetThinkingConfigRequest,
  SshActiveContext,
  TimelineEntry,
  TranscriptSearchHit,
  TranscriptSearchRequest,
  UpdateFolderMountModeRequest,
  UploadedFile,
  UploadFilesRequest,
} from "@navis/ipc-contract";
import {
  buildSessionHarnessEnv,
  detectCliAuthStatus,
  isModelProfileConfigured,
} from "./authEnvBuilder.js";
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
  INTERNAL_AUTO_ALLOW_MCP_TOOLS,
  RESERVED_INTERNAL_MCP_NAMES,
  type SdkMcpRegistry,
} from "./internalMcp/sdkMcpHost.js";
import {
  buildClaudeCliArgs,
  ClaudeControlProtocol,
} from "../workers/protocol/claudeControlProtocol.js";
import {
  buildCodexAppServerArgs,
  CodexAppServerProtocol,
  mapEffortToCodex,
} from "../workers/protocol/codexAppServerProtocol.js";
import { searchSessionTranscripts } from "../workers/transcriptSearchWorker.js";
import type {
  CliWorkerInboundMessage,
  CliWorkerOutboundMessage,
  McpWorkerInboundMessage,
  McpWorkerOutboundMessage,
  SearchWorkerInboundMessage,
  SearchWorkerOutboundMessage,
} from "../workers/workerMessages.js";

export { isModelProfileConfigured };

export interface WorkerPortLike<TIn, TOut> {
  postMessage(msg: TIn): void;
  onMessage(handler: (msg: TOut) => void): void;
}

export interface CoworkManagerDeps {
  dataDir: string;
  opsDaemon: OpsDaemonClient;
  vmClient: VmClient;
  skillLoader: SkillLoader;
  cliWorker?: WorkerPortLike<CliWorkerInboundMessage, CliWorkerOutboundMessage>;
  mcpWorker?: WorkerPortLike<McpWorkerInboundMessage, McpWorkerOutboundMessage>;
  searchWorker?: WorkerPortLike<
    SearchWorkerInboundMessage,
    SearchWorkerOutboundMessage
  >;
  getAuthStatus?: () => AuthStatus;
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
  "尚未配置可用模型，请先在「设置 → 模型与订阅」中添加 API 密钥或登录官方订阅。";

function localizeApproval(approval: PendingApproval): PendingApproval {
  let title = approval.title;
  let summary = approval.summary;

  if (approval.kind === "can_use_tool") {
    const claudeMatch = title.match(/^Approve tool:\s*(.+)$/i);
    const codexMatch = title.match(/^Approve Codex action:\s*(.+)$/i);
    if (claudeMatch) {
      const rawTool = claudeMatch[1];
      if (rawTool.startsWith("mcp__cowork__")) {
        title = `审批 Cowork 操作：${rawTool.slice("mcp__cowork__".length)}`;
      } else if (rawTool.startsWith("mcp__scheduled-tasks__")) {
        title = `审批定时任务操作：${rawTool.slice("mcp__scheduled-tasks__".length)}`;
      } else {
        title = `审批工具调用：${rawTool}`;
      }
    } else if (codexMatch) {
      title = `审批 Codex 操作：${codexMatch[1]}`;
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

function localizeWorkerError(code: string | undefined, message: string): string {
  if (code === "CLI_NOT_FOUND") {
    if (/claude/i.test(message)) {
      return "未在系统 PATH 中找到 Claude Code CLI（claude）。请先执行 npm install -g @anthropic-ai/claude-code 安装。";
    }
    if (/codex/i.test(message)) {
      return "未在系统 PATH 中找到 OpenAI Codex CLI（codex）。请先执行 npm install -g @openai/codex 安装。";
    }
  }
  if (code === "INIT_WARN" && message.startsWith("Initialize handshake warning: ")) {
    return `初始化握手提示：${message.slice("Initialize handshake warning: ".length)}`;
  }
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
  private readonly runningCliSessions = new Set<string>();
  private readonly sessionLeaseTokens = new Map<string, Set<string>>();
  private readonly sessionMcpEndpoints = new Map<
    string,
    { url: string; token: string }
  >();
  private readonly vmSessions = new Map<
    string,
    {
      sessionId: string;
      processId: string;
      harness: "claude" | "codex";
      claude?: ClaudeControlProtocol;
      codex?: CodexAppServerProtocol;
      stdoutBuffer: string;
      stderr: string;
      initReady: Promise<void>;
    }
  >();
  private readonly outputWatchers = new Map<string, fs.FSWatcher>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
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
    this.deps.cliWorker?.onMessage((msg) => {
      if (msg.type === "event") {
        this.handleIncomingEvent(msg.event);
      } else if (msg.type === "mcp_request") {
        void this.handleSessionMcpMessage(
          msg.sessionId,
          msg.serverName,
          msg.message,
        )
          .then((response) => {
            this.deps.cliWorker?.postMessage({
              type: "mcp_response",
              requestId: msg.requestId,
              sessionId: msg.sessionId,
              response,
            });
          })
          .catch((err) => {
            this.deps.cliWorker?.postMessage({
              type: "mcp_response",
              requestId: msg.requestId,
              sessionId: msg.sessionId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
      } else if (msg.type === "session_exited") {
        this.runningCliSessions.delete(msg.sessionId);
        this.revokeSessionLeases(msg.sessionId);
        const session = this.sessions.get(msg.sessionId);
        if (session && session.status === "running") {
          session.status = msg.code && msg.code !== 0 ? "error" : "idle";
          if (msg.code && msg.code !== 0 && msg.stderr) {
            this.handleIncomingEvent({
              type: "error",
              sessionId: msg.sessionId,
              timestamp: new Date().toISOString(),
              message: msg.stderr.slice(0, 600),
              code: `EXIT_${msg.code}`,
            });
          } else {
            this.persistSession(session);
          }
        }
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
    if (this.runningCliSessions.size > 0 || this.vmSessions.size > 0) {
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

  private getAuthStatus(): AuthStatus {
    if (this.deps.getAuthStatus) {
      return this.deps.getAuthStatus();
    }
    const settings = this.deps.settingsStore?.get();
    return detectCliAuthStatus({
      opsDaemonConnected: this.deps.opsDaemon.isConnected,
      opsDaemonAddr: this.deps.opsDaemon.daemonAddr,
      claudeBinPath: settings?.claudeBinPath || undefined,
      codexBinPath: settings?.codexBinPath || undefined,
    });
  }

  async createSession(req: CreateSessionRequest = {}): Promise<CoworkSession> {
    const id = `cw-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const workspaceDir = path.join(this.sessionsDir, id);
    fs.mkdirSync(path.join(workspaceDir, "uploads"), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, "outputs"), { recursive: true });

    const profiles = await this.deps.opsDaemon.listProfiles();
    const authStatus = this.getAuthStatus();
    const disabledSubs = this.deps.opsDaemon.getDisabledSubscriptionIds();
    const configuredProfiles = profiles.filter((p) =>
      isModelProfileConfigured(p, authStatus, disabledSubs),
    );

    const chosenProfile = req.profileId
      ? profiles.find((p) => p.id === req.profileId)
      : req.harness
        ? (configuredProfiles.find((p) => p.harness === req.harness) ??
          configuredProfiles[0])
        : configuredProfiles[0];

    const execMode = this.deps.vmClient.getExecutionMode().mode;
    const session: CoworkSession = {
      id,
      title: req.title?.trim() || DEFAULT_SESSION_TITLE,
      harness: req.harness ?? chosenProfile?.harness ?? "claude",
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
    this.deps.cliWorker?.postMessage({ type: "stop_session", sessionId });
    this.runningCliSessions.delete(sessionId);
    this.revokeSessionLeases(sessionId);
    await this.stopVmSession(sessionId);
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
  /*  Messaging & Turn Orchestration                                          */
  /* ------------------------------------------------------------------------ */

  async sendMessage(req: SendMessageRequest): Promise<{ ok: boolean }> {
    const session = this.sessions.get(req.sessionId);
    if (!session) {
      throw new Error(`未找到会话：${req.sessionId}`);
    }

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
      id: `msg-${randomUUID().slice(0, 8)}`,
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

    // Ensure session uses a genuinely configured model before launching any harness
    const profiles = await this.deps.opsDaemon.listProfiles();
    const authStatus = this.getAuthStatus();
    const disabledSubs = this.deps.opsDaemon.getDisabledSubscriptionIds();
    const configuredProfiles = profiles.filter((p) =>
      isModelProfileConfigured(p, authStatus, disabledSubs),
    );

    let profile = session.profileId
      ? profiles.find((p) => p.id === session.profileId)
      : undefined;

    if (!session.profileId && configuredProfiles.length > 0) {
      profile = configuredProfiles[0];
      session.profileId = profile.id;
      session.harness = profile.harness;
      session.model = profile.model;
      this.persistSession(session);
    }

    if (!profile || !isModelProfileConfigured(profile, authStatus, disabledSubs)) {
      this.handleIncomingEvent({
        type: "error",
        sessionId: session.id,
        timestamp: new Date().toISOString(),
        code: "NO_CONFIGURED_MODEL",
        message: NO_CONFIGURED_MODEL_MESSAGE,
      });
      session.status = "idle";
      this.persistSession(session);
      return { ok: false };
    }

    const execMode = this.deps.vmClient.getExecutionMode().mode;
    session.executionMode = execMode;

    // Transparent Auto-Sandbox:
    // Prefer Hyper-V Micro-VM when VM service is connected and VM is running or
    // bundleReady (startable). Otherwise seamlessly execute inside an isolated
    // per-session workspace via cliSpawnHostWorker + safe_fs + JobObject + mount guards
    // without EVER blocking the user with a LocalExecConsent wall!
    let useVmExecution = false;
    if (execMode === "vm" && !this.runningCliSessions.has(session.id)) {
      if (this.vmSessions.has(session.id)) {
        useVmExecution = true;
      } else {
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
        if (serviceReachable) {
          const vmStatus = await this.deps.vmClient.getStatus().catch(() => null);
          const connected =
            Boolean(vmStatus?.serviceConnected) &&
            (typeof this.deps.vmClient.isConnected === "function"
              ? this.deps.vmClient.isConnected()
              : true);
          if (connected && vmStatus?.vmRunning) {
            useVmExecution = true;
          } else if (connected && vmStatus?.bundleReady) {
            const started = await this.deps.vmClient.startVM().catch(() => null);
            if (started?.vmRunning) {
              useVmExecution = true;
            }
          }
        }
      }
    }

    if (useVmExecution) {
      // Spawn or reuse live bidirectional protocol driver inside VM via `vmproto`
      let vmDriver = this.vmSessions.get(session.id);
      if (!vmDriver) {
        try {
          const { lease, mcpEndpoint } = await this.acquireSessionLeases(
            session.id,
            profile.id,
            "vm",
          );

          const builtEnv = buildSessionHarnessEnv({
            profile,
            executionMode: "vm",
            proxyBaseUrl: lease?.proxyBaseUrl,
            ephemeralLeaseToken: lease?.leaseToken,
            mcpBearerToken: mcpEndpoint?.token,
            agentModelConfig: this.deps.opsDaemon.getAgentModelConfig(),
          });

          const isCodex = session.harness === "codex";
          const claudeMcp = isCodex
            ? null
            : this.buildClaudeMcpLaunchConfig(mcpEndpoint, session.id);
          const systemPrompt = this.buildCoworkSystemPrompt(session, "vm");
          const skillsPrompt = this.deps.skillLoader.buildActiveSkillsPrompt();

          const cliArgs = isCodex
            ? buildCodexAppServerArgs({
                mcpUrl: mcpEndpoint?.url,
                mcpBearerEnvVar: mcpEndpoint ? "NAVIS_MCP_TOKEN" : undefined,
              })
            : buildClaudeCliArgs({
                model: session.model,
                permissionMode: session.permissionMode,
                resumeSessionId: session.cliSessionId,
                thinkingEnabled,
                thinkingEffort,
                appendSystemPrompt: [systemPrompt, skillsPrompt]
                  .filter(Boolean)
                  .join("\n\n"),
              });

          const hideGlobs = this.deps.settingsStore?.get().hideGlobs;
          for (const mount of session.mounts) {
            if (mount.mode !== "off") {
              await this.deps.vmClient
                .mountPath(session.id, mount, hideGlobs)
                .catch(() => undefined);
            }
          }

          const proc = await this.deps.vmClient.spawnInVm({
            sessionId: session.id,
            command: isCodex ? "codex" : "claude",
            args: cliArgs,
            cwd: `/sessions/${session.id}`,
            env: builtEnv.env,
          });

          const writeLine = (line: string) => {
            void this.deps.vmClient
              .writeStdinToVm(proc.processId, `${line}\n`)
              .catch(() => undefined);
          };

          if (isCodex) {
            const codex = new CodexAppServerProtocol(session.id, {
              writeLine,
              emitEvent: (ev) => this.handleIncomingEvent(ev),
            });
            vmDriver = {
              sessionId: session.id,
              processId: proc.processId,
              harness: "codex",
              codex,
              stdoutBuffer: "",
              stderr: "",
              initReady: Promise.resolve(),
            };
            // Register driver BEFORE sending initialize so fast responses are never missed
            this.vmSessions.set(session.id, vmDriver);
            vmDriver.initReady = codex
              .initialize({
                model: session.model,
                permissionMode: session.permissionMode,
                cwd: `/sessions/${session.id}`,
              })
              .then(() => undefined);
          } else {
            const claude = new ClaudeControlProtocol(session.id, {
              writeLine,
              emitEvent: (ev) => this.handleIncomingEvent(ev),
              initialPermissionMode: session.permissionMode,
              autoAllowTools: INTERNAL_AUTO_ALLOW_MCP_TOOLS,
              handleMcpMessage: (serverName, message) =>
                this.handleSessionMcpMessage(session.id, serverName, message),
            });
            vmDriver = {
              sessionId: session.id,
              processId: proc.processId,
              harness: "claude",
              claude,
              stdoutBuffer: "",
              stderr: "",
              initReady: Promise.resolve(),
            };
            // Register driver BEFORE sending initialize so fast responses are never missed
            this.vmSessions.set(session.id, vmDriver);
            vmDriver.initReady = claude
              .sendInitialize({
                sdkMcpServers: claudeMcp?.sdkMcpServers,
                sdkMcpServerManifests: claudeMcp?.sdkMcpServerManifests,
                mcpServers: claudeMcp?.fallbackMcpServers,
                appendSystemPrompt: systemPrompt,
                skillsPrompt,
                permissionMode: session.permissionMode,
              })
              .then(() => undefined);
          }
        } catch (err) {
          if (!this.vmSessions.has(session.id)) {
            this.revokeSessionLeases(session.id);
          }
          throw err;
        }
      }

      await vmDriver.initReady;
      if (vmDriver.claude) {
        if (thinkingChanged) {
          await vmDriver.claude
            .sendThinkingConfig(thinkingEnabled, thinkingEffort)
            .catch(() => undefined);
        }
        vmDriver.claude.sendUserMessage(req.text, req.attachments);
      } else if (vmDriver.codex) {
        await vmDriver.codex.sendTurn(req.text, {
          effort: mapEffortToCodex(thinkingEnabled, thinkingEffort),
        });
      }
      return { ok: true };
    }

    // Isolated per-session workspace execution (auto-sandbox fallback or explicit local mode)
    if (!this.deps.cliWorker) {
      this.handleIncomingEvent({
        type: "error",
        sessionId: session.id,
        timestamp: new Date().toISOString(),
        code: "WORKER_UNAVAILABLE",
        message: "CLI 执行工作进程尚未初始化。",
      });
      session.status = "idle";
      this.persistSession(session);
      return { ok: false };
    }

    if (!this.runningCliSessions.has(session.id)) {
      const { lease, mcpEndpoint } = await this.acquireSessionLeases(
        session.id,
        profile.id,
        "local",
      );
      const isCodex = session.harness === "codex";

      const builtEnv = buildSessionHarnessEnv({
        profile,
        executionMode: "local",
        proxyBaseUrl: lease?.proxyBaseUrl,
        ephemeralLeaseToken: lease?.leaseToken,
        mcpBearerToken: mcpEndpoint?.token,
        customGatewayVirtualKey: this.deps.opsDaemon.getCustomGatewayVirtualKey(
          profile.id,
        ),
        agentModelConfig: this.deps.opsDaemon.getAgentModelConfig(),
      });

      const claudeMcp = isCodex
        ? null
        : this.buildClaudeMcpLaunchConfig(mcpEndpoint, session.id);

      const settings = this.deps.settingsStore?.get();
      this.runningCliSessions.add(session.id);
      this.deps.cliWorker.postMessage({
        type: "start_session",
        sessionId: session.id,
        harness: session.harness,
        cwd: session.workspaceDir,
        model: session.model,
        permissionMode: session.permissionMode,
        resumeSessionId: session.cliSessionId,
        env: builtEnv.env,
        unsetKeys: builtEnv.unsetKeys,
        mcpServers: isCodex
          ? this.buildSessionMcpConfig(mcpEndpoint, session.id)
          : claudeMcp?.fallbackMcpServers,
        sdkMcpServers: claudeMcp?.sdkMcpServers,
        sdkMcpServerManifests: claudeMcp?.sdkMcpServerManifests,
        mcpUrl: mcpEndpoint?.url,
        mcpBearerEnvVar: mcpEndpoint ? "NAVIS_MCP_TOKEN" : undefined,
        appendSystemPrompt: this.buildCoworkSystemPrompt(session, "local"),
        skillsPrompt: this.deps.skillLoader.buildActiveSkillsPrompt(),
        thinkingEnabled,
        thinkingEffort,
        claudeBinPath: settings?.claudeBinPath || undefined,
        codexBinPath: settings?.codexBinPath || undefined,
      });
    } else if (thinkingChanged && session.harness === "claude") {
      this.deps.cliWorker.postMessage({
        type: "set_thinking_config",
        sessionId: session.id,
        thinkingEnabled,
        thinkingEffort,
      });
    }

    this.deps.cliWorker.postMessage({
      type: "send_message",
      sessionId: session.id,
      text: req.text,
      attachments: req.attachments,
      thinkingEnabled,
      thinkingEffort,
    });

    return { ok: true };
  }

  async interruptSession(sessionId: string): Promise<{ ok: boolean }> {
    const session = this.sessions.get(sessionId);
    if (!session) return { ok: false };
    const vmDriver = this.vmSessions.get(sessionId);
    if (vmDriver?.claude) {
      await vmDriver.claude.sendInterrupt().catch(() => undefined);
    } else if (vmDriver?.codex) {
      await vmDriver.codex.interrupt().catch(() => undefined);
    }
    this.deps.cliWorker?.postMessage({ type: "interrupt", sessionId });
    session.status = "idle";
    this.persistSession(session);
    return { ok: true };
  }

  async setModel(req: SetSessionModelRequest): Promise<CoworkSession> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`未找到会话：${req.sessionId}`);

    const profiles = await this.deps.opsDaemon.listProfiles();
    const profile = profiles.find((p) => p.id === req.profileId);

    const harnessChanged =
      (req.harness ?? profile?.harness ?? session.harness) !== session.harness ||
      req.profileId !== session.profileId;

    session.profileId = req.profileId;
    session.harness = req.harness ?? profile?.harness ?? session.harness;
    session.model = req.model ?? profile?.model ?? session.model;
    session.updatedAt = new Date().toISOString();

    if (this.runningCliSessions.has(session.id)) {
      if (harnessChanged) {
        // Restart worker process cleanly for new provider/track env
        this.deps.cliWorker?.postMessage({
          type: "stop_session",
          sessionId: session.id,
        });
        this.runningCliSessions.delete(session.id);
        this.revokeSessionLeases(session.id);
      } else if (session.model) {
        this.deps.cliWorker?.postMessage({
          type: "set_model",
          sessionId: session.id,
          model: session.model,
        });
      }
    }

    const vmDriver = this.vmSessions.get(session.id);
    if (vmDriver) {
      if (harnessChanged) {
        await this.stopVmSession(session.id);
      } else if (vmDriver.claude && session.model) {
        await vmDriver.claude.sendSetModel(session.model).catch(() => undefined);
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
    const vmDriver = this.vmSessions.get(session.id);
    if (vmDriver?.claude) {
      await vmDriver.claude
        .sendSetPermissionMode(req.mode)
        .catch(() => undefined);
    }
    if (this.runningCliSessions.has(session.id)) {
      this.deps.cliWorker?.postMessage({
        type: "set_permission_mode",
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

    const vmDriver = this.vmSessions.get(session.id);
    if (vmDriver?.claude) {
      await vmDriver.initReady.catch(() => undefined);
      await vmDriver.claude
        .sendThinkingConfig(req.thinkingEnabled, req.thinkingEffort)
        .catch(() => undefined);
    }
    if (this.runningCliSessions.has(session.id) && session.harness === "claude") {
      this.deps.cliWorker?.postMessage({
        type: "set_thinking_config",
        sessionId: session.id,
        thinkingEnabled: req.thinkingEnabled,
        thinkingEffort: req.thinkingEffort,
      });
    }
    this.persistSession(session);
    return { ...session };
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
      if (
        this.deps.vmClient.getExecutionMode().mode === "vm" &&
        (typeof this.deps.vmClient.isConnected !== "function" ||
          this.deps.vmClient.isConnected())
      ) {
        const hideGlobs = this.deps.settingsStore?.get().hideGlobs;
        await this.deps.vmClient.mountPath(session.id, existing, hideGlobs).catch(() => undefined);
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

    // Sync to VM if VM mode is active & connected
    if (
      this.deps.vmClient.getExecutionMode().mode === "vm" &&
      (typeof this.deps.vmClient.isConnected !== "function" ||
        this.deps.vmClient.isConnected())
    ) {
      const hideGlobs = this.deps.settingsStore?.get().hideGlobs;
      await this.deps.vmClient.mountPath(session.id, mount, hideGlobs).catch(() => undefined);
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

    if (
      this.deps.vmClient.getExecutionMode().mode === "vm" &&
      (typeof this.deps.vmClient.isConnected !== "function" ||
        this.deps.vmClient.isConnected())
    ) {
      const hideGlobs = this.deps.settingsStore?.get().hideGlobs;
      await this.deps.vmClient.mountPath(session.id, mount, hideGlobs).catch(() => undefined);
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
      // Handle rw -> rwd folder upgrade when user grants upgrade_rwd
      if (req.decision === "upgrade_rwd" && approval.mountId) {
        await this.updateFolderMountMode({
          sessionId: approval.sessionId,
          mountId: approval.mountId,
          mode: "rwd",
        }).catch(() => undefined);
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
        const vmDriver = this.vmSessions.get(approval.sessionId);
        if (vmDriver?.claude) {
          vmDriver.claude.respondToToolApproval(approval.id, req.decision, {
            updatedInput: req.updatedInput,
            reason: req.reason,
          });
        } else if (vmDriver?.codex) {
          vmDriver.codex.respondToApproval(approval.id, req.decision);
        } else {
          this.deps.cliWorker?.postMessage({
            type: "approval_decision",
            sessionId: approval.sessionId,
            approvalId: approval.id,
            decision: req.decision,
            reason: req.reason,
            updatedInput: req.updatedInput,
          });
        }
      }
    }

    const session = this.sessions.get(approval.sessionId);
    if (session) {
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

    const vmDriver = this.vmSessions.get(dialog.sessionId);
    if (vmDriver?.claude) {
      vmDriver.claude.respondToUserDialog(dialog.id, {
        selectedValues: req.selectedValues,
        customText: req.customText,
        cancelled: req.cancelled,
      });
    } else {
      this.deps.cliWorker?.postMessage({
        type: "dialog_answer",
        sessionId: dialog.sessionId,
        dialogId: dialog.id,
        selectedValues: req.selectedValues,
        customText: req.customText,
        cancelled: req.cancelled,
      });
    }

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
    void this.syncExternalMcpServersToLiveClaudeSessions();
    return { ...srv };
  }

  removeMcpServer(serverId: string): { ok: boolean } {
    this.deps.mcpWorker?.postMessage({ type: "stop_server", serverId });
    this.mcpServers.delete(serverId);
    this.mcpSecrets.delete(serverId);
    this.saveMcpServers();
    void this.syncExternalMcpServersToLiveClaudeSessions();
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
    void this.syncExternalMcpServersToLiveClaudeSessions();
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
    void this.syncExternalMcpServersToLiveClaudeSessions();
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
    const item: ScheduleItem = {
      id: `sch-${randomUUID().slice(0, 8)}`,
      name: req.name,
      cron: req.cron,
      prompt: req.prompt,
      profileId: req.profileId,
      harness: req.harness,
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
    const session = await this.createSession({
      title: `[定时任务] ${item.name}`,
      harness: item.harness,
      profileId: item.profileId,
      permissionMode: item.readOnly ? "ask" : "auto",
    });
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

    const findDriver = () => {
      if (paramSessionId && this.vmSessions.has(paramSessionId)) {
        return this.vmSessions.get(paramSessionId);
      }
      for (const drv of this.vmSessions.values()) {
        if (processId && drv.processId === processId) {
          return drv;
        }
      }
      return undefined;
    };

    if (method === "stdout") {
      const drv = findDriver();
      if (!drv) return;
      const rawData =
        typeof params.data === "string"
          ? params.data
          : typeof params.chunk === "string"
            ? params.chunk
            : "";
      if (!rawData) return;

      drv.stdoutBuffer += rawData;
      const lines = drv.stdoutBuffer.split(/\r?\n/);
      drv.stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        if (drv.claude) {
          drv.claude.handleLine(line);
        } else if (drv.codex) {
          drv.codex.handleLine(line);
        }
      }
      return;
    }

    if (method === "stderr") {
      const drv = findDriver();
      if (!drv) return;
      const chunk =
        typeof params.data === "string"
          ? params.data
          : typeof params.chunk === "string"
            ? params.chunk
            : "";
      if (chunk) {
        drv.stderr += chunk;
      }
      return;
    }

    if (method === "exit") {
      const drv = findDriver();
      if (!drv) return;
      if (drv.stdoutBuffer.trim()) {
        if (drv.claude) drv.claude.handleLine(drv.stdoutBuffer);
        else if (drv.codex) drv.codex.handleLine(drv.stdoutBuffer);
      }
      const exitCode =
        typeof params.code === "number"
          ? params.code
          : typeof params.exitCode === "number"
            ? params.exitCode
            : 0;
      drv.claude?.failAllPending(`沙箱进程已退出（退出码 ${exitCode}）`);
      drv.codex?.failAllPending(`沙箱进程已退出（退出码 ${exitCode}）`);
      this.vmSessions.delete(drv.sessionId);
      this.revokeSessionLeases(drv.sessionId);

      const session = this.sessions.get(drv.sessionId);
      if (session) {
        if (exitCode !== 0 && drv.stderr.trim()) {
          this.handleIncomingEvent({
            type: "error",
            sessionId: drv.sessionId,
            timestamp: new Date().toISOString(),
            code: `VM_EXIT_${exitCode}`,
            message: drv.stderr.trim().slice(0, 600),
          });
        } else if (session.status === "running") {
          session.status = exitCode === 0 ? "idle" : "error";
          this.persistSession(session);
        }
      }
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

  private async stopVmSession(sessionId: string): Promise<void> {
    const drv = this.vmSessions.get(sessionId);
    this.revokeSessionLeases(sessionId);
    if (!drv) return;
    this.vmSessions.delete(sessionId);
    drv.claude?.failAllPending("沙箱会话已停止");
    drv.codex?.failAllPending("沙箱会话已停止");
    await this.deps.vmClient.killInVm(drv.processId).catch(() => undefined);
  }

  dispose(): void {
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
    for (const watcher of this.outputWatchers.values()) {
      watcher.close();
    }
    this.outputWatchers.clear();
    for (const sessionId of this.runningCliSessions) {
      this.deps.cliWorker?.postMessage({ type: "stop_session", sessionId });
      this.revokeSessionLeases(sessionId);
    }
    this.runningCliSessions.clear();
    for (const sessionId of Array.from(this.vmSessions.keys())) {
      void this.stopVmSession(sessionId);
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
        if (event.cliSessionId) {
          session.cliSessionId = event.cliSessionId;
        }
        if (event.model) {
          session.model = event.model;
        }
        const entry: TimelineEntry = {
          id: `init-${randomUUID().slice(0, 8)}`,
          kind: "session_init",
          harness: event.harness,
          model: event.model,
          cliSessionId: event.cliSessionId,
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
          target.status = event.isError ? "error" : "done";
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
      case "output.updated": {
        session.outputs = event.outputs;
        session.outputCount = event.outputs.length;
        return;
      }
      case "turn.done": {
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

  private enrichApprovalWithMountPolicy(
    session: CoworkSession,
    approval: PendingApproval,
  ): PendingApproval {
    if (!approval.targetPath || session.mounts.length === 0) {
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

  private buildClaudeMcpLaunchConfig(
    builtInMcp?: { url: string; token: string } | null,
    sessionId?: string,
  ): {
    sdkMcpServers: string[];
    sdkMcpServerManifests: Record<string, unknown>;
    fallbackMcpServers?: Record<string, unknown>;
  } {
    const sdkMcpServers = this.internalMcp.listServerNames();
    const sdkMcpServerManifests = this.internalMcp.captureManifests();
    const fallback: Record<string, unknown> = {};

    if (builtInMcp?.url) {
      fallback.navis = {
        type: "http",
        url: builtInMcp.url,
        headers: {
          Authorization: `Bearer ${builtInMcp.token}`,
          ...(sessionId ? { "X-Navis-Session-Id": sessionId } : {}),
        },
      };
    }

    for (const srv of this.mcpServers.values()) {
      if (!srv.enabled) continue;
      if (this.deps.mcpWorker) {
        sdkMcpServers.push(srv.name);
      } else if (srv.transport === "http" && srv.url) {
        fallback[srv.name] = { type: "http", url: srv.url };
      } else if (srv.transport === "stdio" && srv.command) {
        fallback[srv.name] = {
          type: "stdio",
          command: srv.command,
          args: srv.args ?? [],
          env: this.mcpSecrets.get(srv.id) ?? {},
        };
      }
    }

    return {
      sdkMcpServers,
      sdkMcpServerManifests,
      ...(Object.keys(fallback).length > 0 ? { fallbackMcpServers: fallback } : {}),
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

  /**
   * Acquires an ephemeral proxy lease (and MCP endpoint) for a session, falling
   * back to an MCP-only lease when proxy leases do not apply (e.g. Track 1
   * subscription profiles). Never leaks the master daemon token to VM sessions.
   */
  private async acquireSessionLeases(
    sessionId: string,
    profileId: string,
    executionMode: ExecutionMode,
  ): Promise<{
    lease: Awaited<ReturnType<OpsDaemonClient["createProxyLease"]>>;
    mcpEndpoint: { url: string; token: string } | null;
  }> {
    const lease = await this.deps.opsDaemon.createProxyLease(
      sessionId,
      profileId,
      executionMode,
    );
    if (lease) {
      this.trackSessionLease(sessionId, lease.leaseToken);
    }
    let mcpEndpoint: { url: string; token: string } | null = lease?.mcpUrl
      ? { url: lease.mcpUrl, token: lease.mcpToken ?? lease.leaseToken }
      : null;
    if (!mcpEndpoint) {
      const mcpLease = await this.deps.opsDaemon.createMcpLease(
        sessionId,
        executionMode,
      );
      if (mcpLease) {
        this.trackSessionLease(sessionId, mcpLease.token);
        mcpEndpoint = mcpLease;
      } else if (executionMode !== "vm") {
        mcpEndpoint = this.deps.opsDaemon.getBuiltInMcpEndpoint(executionMode);
      }
    }
    if (mcpEndpoint) {
      this.sessionMcpEndpoints.set(sessionId, mcpEndpoint);
    }
    return { lease, mcpEndpoint };
  }

  private syncExternalMcpServersToLiveClaudeSessions(): void {
    const baseServers: Record<string, unknown> = {};
    for (const name of this.internalMcp.listServerNames()) {
      baseServers[name] = { type: "sdk", name };
    }
    for (const srv of this.mcpServers.values()) {
      if (!srv.enabled) continue;
      if (this.deps.mcpWorker) {
        baseServers[srv.name] = { type: "sdk", name: srv.name };
      } else if (srv.transport === "http" && srv.url) {
        baseServers[srv.name] = { type: "http", url: srv.url };
      } else if (srv.transport === "stdio" && srv.command) {
        baseServers[srv.name] = {
          type: "stdio",
          command: srv.command,
          args: srv.args ?? [],
          env: this.mcpSecrets.get(srv.id) ?? {},
        };
      }
    }

    const buildServersWithEndpoint = (
      sessionId: string,
      builtInMcp: { url: string; token: string } | null,
    ): Record<string, unknown> => {
      if (!builtInMcp?.url) {
        return baseServers;
      }
      return {
        ...baseServers,
        navis: {
          type: "http",
          url: builtInMcp.url,
          headers: {
            Authorization: `Bearer ${builtInMcp.token}`,
            "X-Navis-Session-Id": sessionId,
          },
        },
      };
    };

    const resolveOrLeaseMcp = async (
      sessionId: string,
      executionMode: ExecutionMode,
    ): Promise<{ url: string; token: string } | null> => {
      const leased = await this.deps.opsDaemon.createMcpLease(
        sessionId,
        executionMode,
      );
      if (leased) {
        this.trackSessionLease(sessionId, leased.token);
        this.sessionMcpEndpoints.set(sessionId, leased);
        return leased;
      }
      if (executionMode !== "vm") {
        return this.deps.opsDaemon.getBuiltInMcpEndpoint(executionMode);
      }
      return null;
    };

    for (const [sessionId, drv] of this.vmSessions.entries()) {
      if (drv.claude && drv.claude.isInitialized) {
        const cached = this.sessionMcpEndpoints.get(sessionId) ?? null;
        if (cached || !this.deps.opsDaemon.isConnected) {
          void drv.claude
            .sendMcpSetServers(buildServersWithEndpoint(sessionId, cached))
            .catch(() => undefined);
        } else {
          void resolveOrLeaseMcp(sessionId, "vm").then((endpoint) => {
            if (!this.vmSessions.has(sessionId)) {
              this.revokeSessionLeases(sessionId);
              return;
            }
            const current = this.vmSessions.get(sessionId);
            if (current?.claude && current.claude.isInitialized) {
              void current.claude
                .sendMcpSetServers(buildServersWithEndpoint(sessionId, endpoint))
                .catch(() => undefined);
            }
          });
        }
      }
    }
    for (const sessionId of this.runningCliSessions) {
      const session = this.sessions.get(sessionId);
      if (session?.harness === "claude") {
        const cached = this.sessionMcpEndpoints.get(sessionId) ?? null;
        if (cached || !this.deps.opsDaemon.isConnected) {
          this.deps.cliWorker?.postMessage({
            type: "mcp_set_servers",
            sessionId,
            servers: buildServersWithEndpoint(sessionId, cached),
          });
        } else {
          void resolveOrLeaseMcp(sessionId, "local").then((endpoint) => {
            if (!this.runningCliSessions.has(sessionId)) {
              this.revokeSessionLeases(sessionId);
              return;
            }
            this.deps.cliWorker?.postMessage({
              type: "mcp_set_servers",
              sessionId,
              servers: buildServersWithEndpoint(sessionId, endpoint),
            });
          });
        }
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

  private buildSessionMcpConfig(
    builtIn: { url: string; token: string } | null,
    sessionId?: string,
  ): Record<string, unknown> {
    const map: Record<string, unknown> = {};
    if (builtIn) {
      map.navis = {
        type: "http",
        url: builtIn.url,
        headers: {
          Authorization: `Bearer ${builtIn.token}`,
          ...(sessionId ? { "X-Navis-Session-Id": sessionId } : {}),
        },
      };
    }
    for (const srv of this.mcpServers.values()) {
      if (!srv.enabled) continue;
      if (srv.transport === "http" && srv.url) {
        map[srv.name] = { type: "http", url: srv.url };
      } else if (srv.transport === "stdio" && srv.command) {
        map[srv.name] = {
          type: "stdio",
          command: srv.command,
          args: srv.args ?? [],
          env: this.mcpSecrets.get(srv.id) ?? {},
        };
      }
    }
    return map;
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
      harness: s.harness,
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
    for (const dirent of fs.readdirSync(this.sessionsDir, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const metaPath = path.join(this.sessionsDir, dirent.name, "session.json");
      if (!fs.existsSync(metaPath)) continue;
      try {
        const parsed = JSON.parse(
          fs.readFileSync(metaPath, "utf8"),
        ) as CoworkSession;
        parsed.workspaceDir = path.join(this.sessionsDir, dirent.name);
        parsed.permissionMode = normalizePermissionMode(parsed.permissionMode);
        parsed.status = "idle";
        parsed.pendingApprovals = 0;
        this.sessions.set(parsed.id, parsed);
        parsed.outputs = this.scanOutputs(parsed.id);
        parsed.outputCount = parsed.outputs.length;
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
    try {
      const list = JSON.parse(
        fs.readFileSync(this.schedulesStatePath, "utf8"),
      ) as ScheduleItem[];
      for (const item of list) {
        if (item?.id) this.schedules.set(item.id, item);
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

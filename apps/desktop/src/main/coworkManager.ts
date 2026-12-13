import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AddFolderMountRequest,
  AddMcpServerRequest,
  AnswerDialogRequest,
  ApprovalDecideRequest,
  CoworkEvent,
  CoworkSession,
  CoworkSessionSummary,
  CreateScheduleRequest,
  CreateSessionRequest,
  ExportOutputRequest,
  FolderMount,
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
  TimelineEntry,
  TranscriptSearchHit,
  TranscriptSearchRequest,
  UpdateFolderMountModeRequest,
  UploadedFile,
  UploadFilesRequest,
} from "@navis/ipc-contract";
import { buildSessionHarnessEnv } from "./authEnvBuilder.js";
import { getNativeBridge } from "./nativeBridge.js";
import type { OpsDaemonClient } from "./opsDaemonClient.js";
import {
  buildVmMountPath,
  isBlockedSystemPath,
  sanitizeMountName,
  SessionPathTranslator,
} from "./pathSecurity.js";
import type { SkillLoader } from "./skillLoader.js";
import type { VmClient } from "./vmClient.js";
import { buildClaudeCliArgs } from "../workers/protocol/claudeControlProtocol.js";
import { searchSessionTranscripts } from "../workers/transcriptSearchWorker.js";
import type {
  CliWorkerInboundMessage,
  CliWorkerOutboundMessage,
  McpWorkerInboundMessage,
  McpWorkerOutboundMessage,
  SearchWorkerInboundMessage,
  SearchWorkerOutboundMessage,
} from "../workers/workerMessages.js";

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
  broadcastEvent: (event: CoworkEvent) => void;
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
  readonly sessionsDir: string;
  private readonly mcpStatePath: string;
  private readonly schedulesStatePath: string;
  private readonly deps: CoworkManagerDeps;
  private readonly native = getNativeBridge();

  private readonly sessions = new Map<string, CoworkSession>();
  private readonly runningCliSessions = new Set<string>();
  private readonly outputWatchers = new Map<string, fs.FSWatcher>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly pendingDialogs = new Map<string, PendingDialog>();
  private readonly mcpServers = new Map<string, McpServerConfig>();
  private readonly mcpSecrets = new Map<string, Record<string, string>>();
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
      } else if (msg.type === "session_exited") {
        this.runningCliSessions.delete(msg.sessionId);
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
      if (msg.type === "server_status") {
        const srv = this.mcpServers.get(msg.serverId);
        if (srv) {
          srv.status = msg.status;
          srv.toolCount = msg.toolCount;
          srv.lastError = msg.lastError;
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
    const chosenProfile =
      profiles.find((p) => p.id === req.profileId) ??
      profiles.find((p) => p.id === "claude-subscription") ??
      profiles[0];

    const execMode = this.deps.vmClient.getExecutionMode().mode;
    const session: CoworkSession = {
      id,
      title: req.title?.trim() || "New Cowork Session",
      harness: req.harness ?? chosenProfile?.harness ?? "claude",
      profileId: chosenProfile?.id ?? "claude-subscription",
      model: req.model ?? chosenProfile?.model ?? "claude-sonnet-4-5",
      permissionMode: req.permissionMode ?? "ask",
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
    const watcher = this.outputWatchers.get(sessionId);
    if (watcher) {
      watcher.close();
      this.outputWatchers.delete(sessionId);
    }

    // Clear pending approvals/dialogs for session
    for (const [k, v] of this.pendingApprovals.entries()) {
      if (v.sessionId === sessionId) this.pendingApprovals.delete(k);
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
      throw new Error(`Session not found: ${req.sessionId}`);
    }

    const now = new Date().toISOString();
    // Auto-title on first user prompt
    if (
      session.timeline.length === 0 &&
      session.title === "New Cowork Session"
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

    const execMode = this.deps.vmClient.getExecutionMode().mode;
    session.executionMode = execMode;

    // If VM mode is selected but VM is not running, guide user clearly!
    if (execMode === "vm") {
      const vmStatus = await this.deps.vmClient.getStatus();
      if (!vmStatus.vmRunning) {
        this.handleIncomingEvent({
          type: "error",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          code: "VM_NOT_RUNNING",
          message:
            "Micro-VM Sandbox is not running. Start the Micro-VM in the VM Sandbox tab, or explicitly confirm Local Execution Mode to run in a local sandboxed workspace.",
        });
        session.status = "idle";
        this.persistSession(session);
        return { ok: false };
      }

      // Spawn inside VM via vmClient (`vmproto`)
      const profiles = await this.deps.opsDaemon.listProfiles();
      const profile = profiles.find((p) => p.id === session.profileId);
      const lease = profile
        ? await this.deps.opsDaemon.createProxyLease(
            session.id,
            profile.id,
            "vm",
          )
        : null;
      const builtEnv = profile
        ? buildSessionHarnessEnv({
            profile,
            executionMode: "vm",
            proxyBaseUrl: lease?.proxyBaseUrl,
            ephemeralLeaseToken: lease?.leaseToken,
            mcpBearerToken: lease?.mcpToken,
          })
        : { env: {}, unsetKeys: [], usesProxyLease: false, warnings: [] };

      const cliArgs = buildClaudeCliArgs({
        model: session.model,
        permissionMode: session.permissionMode,
        resumeSessionId: session.cliSessionId,
        appendSystemPrompt: this.buildCoworkSystemPrompt(session),
      });

      const proc = await this.deps.vmClient.spawnInVm({
        sessionId: session.id,
        command: session.harness === "codex" ? "codex" : "claude",
        args: cliArgs,
        cwd: `/sessions/${session.id}`,
        env: builtEnv.env,
      });

      await this.deps.vmClient.writeStdinToVm(
        proc.processId,
        `${JSON.stringify({ type: "user", message: { role: "user", content: req.text } })}\n`,
      );
      return { ok: true };
    }

    // Local Execution Mode — verify consent first!
    if (!this.deps.vmClient.getExecutionMode().localExecConsented) {
      this.handleIncomingEvent({
        type: "error",
        sessionId: session.id,
        timestamp: new Date().toISOString(),
        code: "LOCAL_EXEC_CONSENT_REQUIRED",
        message:
          "Local Execution Mode requires explicit confirmation in the VM Sandbox view before running agents locally.",
      });
      session.status = "idle";
      this.persistSession(session);
      return { ok: false };
    }

    if (!this.deps.cliWorker) {
      this.handleIncomingEvent({
        type: "error",
        sessionId: session.id,
        timestamp: new Date().toISOString(),
        code: "WORKER_UNAVAILABLE",
        message: "CLI spawn host worker is not initialized.",
      });
      session.status = "idle";
      this.persistSession(session);
      return { ok: false };
    }

    if (!this.runningCliSessions.has(session.id)) {
      const profiles = await this.deps.opsDaemon.listProfiles();
      const profile = profiles.find((p) => p.id === session.profileId);
      const lease = profile
        ? await this.deps.opsDaemon.createProxyLease(
            session.id,
            profile.id,
            "local",
          )
        : null;
      const mcpEndpoint = this.deps.opsDaemon.getBuiltInMcpEndpoint();

      const builtEnv = profile
        ? buildSessionHarnessEnv({
            profile,
            executionMode: "local",
            proxyBaseUrl: lease?.proxyBaseUrl,
            ephemeralLeaseToken: lease?.leaseToken,
            mcpBearerToken: lease?.mcpToken ?? mcpEndpoint?.token,
            customGatewayVirtualKey: this.deps.opsDaemon.getCustomGatewayVirtualKey(
              profile.id,
            ),
          })
        : { env: {}, unsetKeys: [], usesProxyLease: false, warnings: [] };

      const mcpServers = this.buildSessionMcpConfig(mcpEndpoint);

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
        mcpServers,
        mcpUrl: mcpEndpoint?.url,
        mcpBearerEnvVar: mcpEndpoint ? "NAVIS_MCP_TOKEN" : undefined,
        appendSystemPrompt: this.buildCoworkSystemPrompt(session),
        skillsPrompt: this.deps.skillLoader.buildActiveSkillsPrompt(),
      });
    }

    this.deps.cliWorker.postMessage({
      type: "send_message",
      sessionId: session.id,
      text: req.text,
      attachments: req.attachments,
    });

    return { ok: true };
  }

  async interruptSession(sessionId: string): Promise<{ ok: boolean }> {
    const session = this.sessions.get(sessionId);
    if (!session) return { ok: false };
    this.deps.cliWorker?.postMessage({ type: "interrupt", sessionId });
    session.status = "idle";
    this.persistSession(session);
    return { ok: true };
  }

  async setModel(req: SetSessionModelRequest): Promise<CoworkSession> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`Session not found: ${req.sessionId}`);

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
      } else if (session.model) {
        this.deps.cliWorker?.postMessage({
          type: "set_model",
          sessionId: session.id,
          model: session.model,
        });
      }
    }

    this.persistSession(session);
    return { ...session };
  }

  async setPermissionMode(
    req: SetPermissionModeRequest,
  ): Promise<CoworkSession> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`Session not found: ${req.sessionId}`);

    session.permissionMode = req.mode;
    session.updatedAt = new Date().toISOString();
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

  /* ------------------------------------------------------------------------ */
  /*  Mounts, Uploads, Outputs                                                */
  /* ------------------------------------------------------------------------ */

  async addFolderMount(req: AddFolderMountRequest): Promise<FolderMount> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`Session not found: ${req.sessionId}`);

    const resolvedHost = path.resolve(req.hostPath);
    if (isBlockedSystemPath(resolvedHost)) {
      throw new Error(
        `Security policy blocks mounting system directory: ${resolvedHost}`,
      );
    }
    if (!fs.existsSync(resolvedHost) || !fs.statSync(resolvedHost).isDirectory()) {
      throw new Error(`Directory does not exist: ${resolvedHost}`);
    }

    const existing = session.mounts.find(
      (m) => path.resolve(m.hostPath).toLowerCase() === resolvedHost.toLowerCase(),
    );
    if (existing) {
      existing.mode = req.mode;
      this.persistSession(session);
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
    if (this.deps.vmClient.getExecutionMode().mode === "vm") {
      await this.deps.vmClient.mountPath(session.id, mount).catch(() => undefined);
    }

    return { ...mount };
  }

  async updateFolderMountMode(
    req: UpdateFolderMountModeRequest,
  ): Promise<FolderMount> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`Session not found: ${req.sessionId}`);

    const mount = session.mounts.find((m) => m.id === req.mountId);
    if (!mount) throw new Error(`Folder mount not found: ${req.mountId}`);

    mount.mode = req.mode;
    session.mountCount = session.mounts.filter((m) => m.mode !== "off").length;
    session.updatedAt = new Date().toISOString();
    this.persistSession(session);

    if (this.deps.vmClient.getExecutionMode().mode === "vm") {
      await this.deps.vmClient.mountPath(session.id, mount).catch(() => undefined);
    }

    return { ...mount };
  }

  async uploadFiles(req: UploadFilesRequest): Promise<UploadedFile[]> {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`Session not found: ${req.sessionId}`);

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
      throw new Error(`Session not found: ${sessionId}`);
    }
    const outputsDir = path.join(session.workspaceDir, "outputs");
    return this.native.validatePathWithinRoot(outputsDir, relativePath);
  }

  readOutputPreview(req: ReadOutputPreviewRequest): OutputPreview {
    const session = this.sessions.get(req.sessionId);
    if (!session) throw new Error(`Session not found: ${req.sessionId}`);

    const outputsDir = path.join(session.workspaceDir, "outputs");
    const maxBytes = req.maxBytes ?? 512 * 1024;
    const safePath = this.native.validatePathWithinRoot(
      outputsDir,
      req.relativePath,
    );
    const stat = fs.statSync(safePath);
    const buf = this.native.readSafeFile(outputsDir, req.relativePath, maxBytes);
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
    if (!session) throw new Error(`Session not found: ${req.sessionId}`);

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
    this.pendingApprovals.set(approval.id, approval);
    const session = this.sessions.get(approval.sessionId);
    if (session) {
      session.pendingApprovals = this.countPendingForSession(session.id);
      session.status = "waiting_approval";
      this.persistSession(session);
    }
    this.deps.broadcastEvent({
      type: "approval.requested",
      sessionId: approval.sessionId,
      timestamp: approval.createdAt,
      approval,
    });
  }

  async decideApproval(req: ApprovalDecideRequest): Promise<{ ok: boolean }> {
    const approval = this.pendingApprovals.get(req.approvalId);
    if (!approval) {
      return { ok: false };
    }
    this.pendingApprovals.delete(req.approvalId);

    // Handle rw -> rwd folder upgrade when user grants upgrade_rwd
    if (req.decision === "upgrade_rwd" && approval.mountId) {
      await this.updateFolderMountMode({
        sessionId: approval.sessionId,
        mountId: approval.mountId,
        mode: "rwd",
      }).catch(() => undefined);
    }

    if (approval.kind === "mcp_mutating") {
      await this.deps.opsDaemon.decideMcpApproval(
        approval.id,
        req.decision,
        req.reason,
      );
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

    this.deps.cliWorker?.postMessage({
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
    const builtInEndpoint = this.deps.opsDaemon.getBuiltInMcpEndpoint();
    const builtIn: McpServerConfig = {
      id: "navis-builtin",
      name: "Navis Built-in MCP",
      transport: "http",
      url: builtInEndpoint?.url ?? "http://127.0.0.1/mcp (ops-daemon standby)",
      envKeys: [],
      enabled: true,
      builtIn: true,
      status: builtInEndpoint ? "connected" : "stopped",
      toolCount: builtInEndpoint ? 5 : 0,
    };
    return [builtIn, ...Array.from(this.mcpServers.values())];
  }

  addMcpServer(req: AddMcpServerRequest): McpServerConfig {
    const id = `mcp-${randomUUID().slice(0, 8)}`;
    const srv: McpServerConfig = {
      id,
      name: req.name,
      transport: req.transport,
      command: req.command,
      args: req.args,
      url: req.url,
      envKeys: Object.keys(req.env ?? {}),
      enabled: true,
      builtIn: false,
      status: "starting",
      toolCount: 0,
    };
    this.mcpServers.set(id, srv);
    if (req.env) {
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
    return { ...srv };
  }

  removeMcpServer(serverId: string): { ok: boolean } {
    if (serverId === "navis-builtin") {
      throw new Error("Cannot remove built-in Navis MCP server");
    }
    this.deps.mcpWorker?.postMessage({ type: "stop_server", serverId });
    this.mcpServers.delete(serverId);
    this.mcpSecrets.delete(serverId);
    this.saveMcpServers();
    return { ok: true };
  }

  toggleMcpServer(serverId: string, enabled: boolean): McpServerConfig {
    const srv = this.mcpServers.get(serverId);
    if (!srv) throw new Error(`MCP server not found: ${serverId}`);
    srv.enabled = enabled;
    if (enabled) {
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
    } else {
      srv.status = "stopped";
      this.deps.mcpWorker?.postMessage({ type: "stop_server", serverId: srv.id });
    }
    this.saveMcpServers();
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
    return { ...item };
  }

  toggleSchedule(scheduleId: string, enabled: boolean): ScheduleItem {
    const item = this.schedules.get(scheduleId);
    if (!item) throw new Error(`Schedule not found: ${scheduleId}`);
    item.enabled = enabled;
    this.saveSchedules();
    return { ...item };
  }

  deleteSchedule(scheduleId: string): { ok: boolean } {
    this.schedules.delete(scheduleId);
    this.saveSchedules();
    return { ok: true };
  }

  async runScheduleNow(
    scheduleId: string,
  ): Promise<{ ok: boolean; sessionId?: string }> {
    const item = this.schedules.get(scheduleId);
    if (!item) throw new Error(`Schedule not found: ${scheduleId}`);

    item.lastRunAt = new Date().toISOString();
    item.lastStatus = "running";
    const session = await this.createSession({
      title: `[Scheduled] ${item.name}`,
      harness: item.harness,
      profileId: item.profileId,
      permissionMode: item.readOnly ? "plan" : "ask",
    });
    item.lastSessionId = session.id;
    this.saveSchedules();

    const sent = await this.sendMessage({
      sessionId: session.id,
      text: item.prompt,
    });
    item.lastStatus = sent.ok ? "ok" : "error";
    this.saveSchedules();
    return { ok: sent.ok, sessionId: session.id };
  }

  dispose(): void {
    if (this.scheduleTicker) {
      clearInterval(this.scheduleTicker);
      this.scheduleTicker = null;
    }
    for (const watcher of this.outputWatchers.values()) {
      watcher.close();
    }
    this.outputWatchers.clear();
    for (const sessionId of this.runningCliSessions) {
      this.deps.cliWorker?.postMessage({ type: "stop_session", sessionId });
    }
    this.runningCliSessions.clear();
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
            timestamp: event.timestamp,
          });
        }
        return;
      }
      case "tool.call": {
        this.finalizeStreamingEntries(session);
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
        const enriched = this.enrichApprovalWithMountPolicy(
          session,
          event.approval,
        );
        this.pendingApprovals.set(enriched.id, enriched);
        event.approval = enriched;
        session.pendingApprovals = this.countPendingForSession(session.id);
        session.status = "waiting_approval";
        return;
      }
      case "dialog.requested": {
        this.pendingDialogs.set(event.dialog.id, event.dialog);
        session.status = "waiting_dialog";
        return;
      }
      case "subagent.started": {
        const entry: TimelineEntry = {
          id: `sub-${randomUUID().slice(0, 8)}`,
          kind: "subagent",
          taskId: event.taskId,
          title: event.title,
          description: event.description,
          status: "running",
          progress: [],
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
        }
        return;
      }
      case "output.updated": {
        session.outputs = event.outputs;
        session.outputCount = event.outputs.length;
        return;
      }
      case "turn.done": {
        this.finalizeStreamingEntries(session);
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
        return;
      }
      case "error": {
        this.finalizeStreamingEntries(session);
        const entry: TimelineEntry = {
          id: `err-${randomUUID().slice(0, 8)}`,
          kind: "error",
          message: event.message,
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
        title: `Upgrade folder "${guard.mount.name}" to RWD (Allow Delete)`,
        summary:
          guard.reason ||
          `Tool ${approval.toolName} requested deletion inside RW mount "${guard.mount.name}".`,
      };
    }
    return approval;
  }

  private finalizeStreamingEntries(session: CoworkSession): void {
    for (const item of session.timeline) {
      if ((item.kind === "text" || item.kind === "thinking") && item.streaming) {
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

  private buildCoworkSystemPrompt(session: CoworkSession): string {
    const mountLines =
      session.mounts.length > 0
        ? session.mounts
            .filter((m) => m.mode !== "off")
            .map(
              (m) =>
                `- ${m.name}: ${session.executionMode === "vm" ? m.vmPath : m.hostPath} (mode: ${m.mode.toUpperCase()})`,
            )
            .join("\n")
        : "- None mounted yet";

    const outDir =
      session.executionMode === "vm"
        ? `/sessions/${session.id}/outputs`
        : path.join(session.workspaceDir, "outputs");
    const upDir =
      session.executionMode === "vm"
        ? `/sessions/${session.id}/uploads`
        : path.join(session.workspaceDir, "uploads");

    return [
      "You are running inside a Navis Cowork Workspace session.",
      `- Session Uploads (read-only user attachments): ${upDir}`,
      `- Session Outputs (place final user deliverables here): ${outDir}`,
      "- Mounted Host Folders:",
      mountLines,
      "Respect mount modes strictly: RO = read-only, RW = read/write without delete, RWD = full read/write/delete.",
    ].join("\n");
  }

  private buildSessionMcpConfig(
    builtIn: { url: string; token: string } | null,
  ): Record<string, unknown> {
    const map: Record<string, unknown> = {};
    if (builtIn) {
      map.navis = {
        type: "http",
        url: builtIn.url,
        headers: { Authorization: `Bearer ${builtIn.token}` },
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
          this.mcpServers.set(srv.id, { ...srv, status: "stopped" });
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

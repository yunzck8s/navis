import path from "node:path";
import type {
  AgentModelConfig,
  ApprovalDecision,
  CoworkEvent,
  FolderMount,
  PermissionMode,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";
import {
  experimental_createSteering,
  type Experimental_Steering,
  type FilePart,
  isStepCount,
  type ModelMessage,
  streamText,
  type TextPart,
  type ToolSet,
} from "ai";
import { getNativeBridge } from "../../main/nativeBridge.js";
import type {
  AgentWorkerInboundMessage,
  LeasedModelEndpoint,
  SessionMcpRuntimeConfig,
} from "../workerMessages.js";
import {
  applyUpdatedToolCallInput,
  createStreamToolApproval,
  type DialogAnswer,
  SessionApprovalGate,
} from "./approvalGate.js";
import { createBuiltinTools } from "./builtinTools.js";
import {
  compactConversationWithLlm,
  estimateMessagesTokens,
  prepareCompactionForStep,
} from "./contextCompactor.js";
import {
  LocalExecutionBackend,
  VmExecutionBackend,
} from "./executionBackend.js";
import {
  extractToolOutputSummary,
  McpToolAggregator,
} from "./mcpToolAggregator.js";
import { projectLegacyMcpResults } from "./mcpModelOutput.js";
import {
  buildSystemMessage,
  estimateTurnCostUsd,
  type ModelBindingFactory,
  resolveModelBinding,
} from "./providerFactory.js";
import { SubagentOrchestrator } from "./subagentOrchestrator.js";
import {
  evaluateToolRisk,
  type McpToolAnnotations,
  type ToolPolicyContext,
} from "./toolRiskPolicy.js";
import { AgentTranscriptStore } from "./transcriptStore.js";
import type {
  AgentHostBridge,
  AgentSessionRuntimeState,
  ExecutionBackend,
  ResolvedModelBinding,
} from "./types.js";

const DEFAULT_MAX_STEPS = 50;
const MAX_MULTIMODAL_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MiB

const IMAGE_MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

function buildUserMessageContent(
  workspaceDir: string,
  text: string,
  attachments?: string[],
): string | Array<TextPart | FilePart> {
  if (!attachments || attachments.length === 0) {
    return text;
  }

  const mediaParts: Array<FilePart> = [];
  const textAttachments: string[] = [];

  for (const name of attachments) {
    const baseName = path.basename(name);
    const ext = path.extname(baseName).toLowerCase();
    const imageMime = IMAGE_MEDIA_TYPES[ext];
    const isPdf = ext === ".pdf";

    if ((imageMime || isPdf) && !/[/\\:]/.test(name)) {
      try {
        const data = getNativeBridge().readSafeFile(
          workspaceDir,
          path.join("uploads", baseName),
          MAX_MULTIMODAL_ATTACHMENT_BYTES,
        );
        if (data.byteLength > 0) {
          const base64 = data.toString("base64");
          mediaParts.push({
            type: "file",
            data: base64,
            mediaType: imageMime ?? "application/pdf",
            filename: baseName,
          });
          textAttachments.push(`${baseName} (attached)`);
          continue;
        }
      } catch {
        // Fall through to text reference on read failure
      }
    }
    textAttachments.push(name);
  }

  const attachmentNote =
    textAttachments.length > 0
      ? `\n\n[Attached files in session uploads/: ${textAttachments.join(", ")}]`
      : "";
  const fullText = `${text}${attachmentNote}`;

  if (mediaParts.length === 0) {
    return fullText;
  }

  return [{ type: "text", text: fullText }, ...mediaParts];
}

export interface SessionRunnerOptions {
  bridge: AgentHostBridge;
  /** Optional model binding factory for testing with `MockLanguageModelV4`. */
  modelFactory?: ModelBindingFactory;
  /** Optional execution backend override for testing. */
  backend?: ExecutionBackend;
  /** Optional MCP aggregator override for testing. */
  mcpAggregator?: McpToolAggregator;
  /** Optional max step count per streamText call (defaults to 50). */
  maxSteps?: number;
  /** Optional max concurrent subagents (defaults to 4). */
  maxConcurrentSubagents?: number;
  /** Optional AI SDK v7 `streamRetries` for mid-stream provider recovery (defaults to 0). */
  streamRetries?: number;
}

export interface CompactSessionOutcome {
  ok: boolean;
  compacted: boolean;
  beforeTokens: number;
  afterTokens: number;
  summary?: string;
  message?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isAbortLikeError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === "AbortError") {
    return true;
  }
  if (err instanceof Error && err.name === "AbortError") {
    return true;
  }
  return false;
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

export { applyUpdatedToolCallInput };

/**
 * If a previous run crashed or was interrupted while awaiting a tool approval,
 * ensure any dangling `tool-approval-request` parts in the tail assistant
 * message have a corresponding denied `tool-approval-response` before a new
 * user message is appended.
 */
function closeOrphanApprovalRequests(
  messages: ModelMessage[],
  transcriptStore: AgentTranscriptStore,
): void {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant" || !Array.isArray(last.content)) {
    return;
  }
  const orphanIds: string[] = [];
  for (const part of last.content) {
    if (
      part &&
      typeof part === "object" &&
      "type" in part &&
      part.type === "tool-approval-request" &&
      "approvalId" in part &&
      typeof part.approvalId === "string"
    ) {
      orphanIds.push(part.approvalId);
    }
  }
  if (orphanIds.length === 0) {
    return;
  }
  const deniedMsg: ModelMessage = {
    role: "tool",
    content: orphanIds.map((approvalId) => ({
      type: "tool-approval-response" as const,
      approvalId,
      approved: false,
      reason: "Interrupted before approval decision was completed",
    })),
  };
  messages.push(deniedMsg);
  transcriptStore.appendMessages([deniedMsg]);
}

/**
 * Core Vercel AI SDK v7 session runner for a single Cowork session.
 *
 * Orchestrates:
 * - Four-protocol `LanguageModel` resolution via `providerFactory`
 * - Built-in tools (`Read`/`Write`/`Edit`/`Glob`/`Grep`/`Bash`/`ask_user`/`Task`/`stop_task`)
 *   + in-process Cowork host tools + `@ai-sdk/mcp` (`ops-daemon /mcp`) + external MCP
 * - Multi-step `streamText` with AI SDK v7 centralized `toolApproval` pause/resume
 *   (including parallel mixed auto/approval tools, `updatedInput`, and `denied` preservation)
 * - Mid-turn steering (`experimental_createSteering`), `streamRetries`, `source` citations,
 *   multimodal image/PDF `UserContent`, and `reasoningTokens` accounting
 * - Cross-provider subagents with concurrency & depth caps + `stop_task`
 * - `prepareStep` 70% soft pruning + 82% LLM summary compaction + manual `/compact`
 * - Dual-file JSONL persistence (`agent-messages.jsonl`) with legacy timeline seed support
 */
export class AgentSessionRunner {
  private readonly bridge: AgentHostBridge;
  private readonly modelFactory: ModelBindingFactory;
  private readonly maxSteps: number;
  private readonly maxConcurrentSubagents?: number;
  private readonly streamRetries: number;
  private readonly injectedBackend?: ExecutionBackend;
  private readonly injectedMcpAggregator?: McpToolAggregator;

  private state!: AgentSessionRuntimeState;
  private transcriptStore!: AgentTranscriptStore;
  private backend!: ExecutionBackend;
  private mcpAggregator!: McpToolAggregator;
  private approvalGate!: SessionApprovalGate;
  private subagentOrchestrator!: SubagentOrchestrator;

  private messages: ModelMessage[] = [];
  private historyLoaded = false;
  private sessionInitEmitted = false;
  private isRunning = false;
  private currentTurnAbort: AbortController | null = null;
  private activeSteering: Experimental_Steering | null = null;
  private readonly queuedSteers: Array<(steering: Experimental_Steering | null) => void> = [];
  private lastStepInputTokens = 0;
  private readonly resumingApprovedToolCallIds = new Set<string>();
  private readyPromise: Promise<void> = Promise.resolve();

  private enqueueReadyTask(task: () => Promise<void>): Promise<void> {
    const prev = this.readyPromise.catch(() => undefined);
    const next = prev.then(task);
    // Keep the readiness chain settled even on failure so future turns are never poisoned
    this.readyPromise = next.catch(() => undefined);
    return next;
  }

  constructor(options: SessionRunnerOptions) {
    this.bridge = options.bridge;
    this.modelFactory = options.modelFactory ?? resolveModelBinding;
    this.maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
    this.maxConcurrentSubagents = options.maxConcurrentSubagents;
    this.streamRetries = options.streamRetries ?? 0;
    this.injectedBackend = options.backend;
    this.injectedMcpAggregator = options.mcpAggregator;
  }

  get sessionId(): string {
    return this.state.sessionId;
  }

  get running(): boolean {
    return this.isRunning;
  }

  getMessagesSnapshot(): readonly ModelMessage[] {
    return [...this.messages];
  }

  getSubagentOrchestrator(): SubagentOrchestrator {
    return this.subagentOrchestrator;
  }

  private emit(event: CoworkEvent): void {
    this.bridge.emitEvent(event);
  }

  private getPolicyContext(
    annotations?: McpToolAnnotations,
  ): ToolPolicyContext {
    return {
      permissionMode: this.state.permissionMode,
      alwaysAllowedTools: this.state.alwaysAllowedTools,
      resumingApprovedToolCallIds: this.resumingApprovedToolCallIds,
      ...(annotations ? { mcpAnnotations: annotations } : {}),
    };
  }

  private createBackend(
    state: AgentSessionRuntimeState,
  ): ExecutionBackend {
    if (this.injectedBackend) {
      return this.injectedBackend;
    }
    if (state.executionMode === "vm") {
      return new VmExecutionBackend({
        sessionId: state.sessionId,
        mounts: state.mounts,
        hideGlobs: state.hideGlobs,
        bridge: this.bridge,
      });
    }
    return new LocalExecutionBackend({
      sessionId: state.sessionId,
      workspaceDir: state.workspaceDir,
      mounts: state.mounts,
      hideGlobs: state.hideGlobs,
    });
  }

  async startOrUpdate(
    msg: Extract<
      AgentWorkerInboundMessage,
      { type: "start_or_update_session" }
    >,
  ): Promise<void> {
    const isFirstInit = !this.state;
    const prevAlwaysAllowed = this.state?.alwaysAllowedTools ?? new Set<string>();
    const executionModeChanged =
      !isFirstInit && this.state.executionMode !== msg.executionMode;

    this.state = {
      sessionId: msg.sessionId,
      workspaceDir: msg.workspaceDir,
      executionMode: msg.executionMode,
      mounts: [...msg.mounts],
      hideGlobs: [...msg.hideGlobs],
      permissionMode: msg.permissionMode,
      thinkingEnabled: msg.thinkingEnabled,
      thinkingEffort: msg.thinkingEffort,
      systemPrompt: msg.systemPrompt,
      skillsPrompt: msg.skillsPrompt,
      endpoint: { ...msg.endpoint },
      agentModelConfig: msg.agentModelConfig,
      mcpConfig: {
        navisMcp: msg.mcpConfig.navisMcp
          ? { ...msg.mcpConfig.navisMcp }
          : undefined,
        internalHostServers: [...msg.mcpConfig.internalHostServers],
        externalMcpServers: [...msg.mcpConfig.externalMcpServers],
      },
      alwaysAllowedTools: prevAlwaysAllowed,
    };

    if (isFirstInit) {
      this.transcriptStore = new AgentTranscriptStore(msg.workspaceDir);
      this.approvalGate = new SessionApprovalGate(
        msg.sessionId,
        (ev) => this.emit(ev),
        this.state.alwaysAllowedTools,
      );
      this.backend = this.createBackend(this.state);
      this.mcpAggregator =
        this.injectedMcpAggregator ??
        new McpToolAggregator({
          sessionId: msg.sessionId,
          bridge: this.bridge,
          getPolicyContext: (ann) => this.getPolicyContext(ann),
        });
      this.subagentOrchestrator = new SubagentOrchestrator({
        sessionId: msg.sessionId,
        bridge: this.bridge,
        getBackend: () => this.backend,
        getMcpAggregator: () => this.mcpAggregator,
        getMainEndpoint: () => this.state.endpoint,
        getMainThinking: () => ({
          thinkingEnabled: this.state.thinkingEnabled,
          thinkingEffort: this.state.thinkingEffort,
        }),
        getAgentModelConfig: () => this.state.agentModelConfig,
        getBaseSystemPrompt: () => this.state.systemPrompt,
        getPolicyContext: () => this.getPolicyContext(),
        approvalGate: this.approvalGate,
        resumingApprovedToolCallIds: this.resumingApprovedToolCallIds,
        modelFactory: this.modelFactory,
        maxConcurrent: this.maxConcurrentSubagents,
      });
    } else if (executionModeChanged) {
      this.backend = this.createBackend(this.state);
    } else {
      this.backend.updateMounts(this.state.mounts, this.state.hideGlobs);
    }

    if (!this.historyLoaded) {
      const loaded = this.transcriptStore.loadHistory(msg.legacyTimelineSeed);
      this.messages = loaded.messages;
      projectLegacyMcpResults(this.messages);
      this.historyLoaded = true;
    }

    return this.enqueueReadyTask(async () => {
      try {
        await this.mcpAggregator.refresh(this.state.mcpConfig);
      } finally {
        if (!this.sessionInitEmitted) {
          this.sessionInitEmitted = true;
          this.emit({
            type: "session.init",
            sessionId: this.state.sessionId,
            timestamp: nowIso(),
            engine: "ai-sdk",
            provider: this.state.endpoint.provider,
            model: this.state.endpoint.model,
            mcpStatus: this.mcpAggregator.getMcpStatusSummary(),
          });
        }
      }
    });
  }

  updateModel(endpoint: LeasedModelEndpoint): void {
    if (!this.state) return;
    this.state.endpoint = { ...endpoint };
  }

  updatePermissionMode(mode: PermissionMode): void {
    if (!this.state) return;
    this.state.permissionMode = mode;
  }

  updateThinkingConfig(
    thinkingEnabled: boolean,
    thinkingEffort: ThinkingEffortLevel,
  ): void {
    if (!this.state) return;
    this.state.thinkingEnabled = thinkingEnabled;
    this.state.thinkingEffort = thinkingEffort;
  }

  updateMounts(mounts: FolderMount[], hideGlobs?: string[]): void {
    if (!this.state) return;
    this.state.mounts = [...mounts];
    if (hideGlobs) {
      this.state.hideGlobs = [...hideGlobs];
    }
    this.backend.updateMounts(this.state.mounts, this.state.hideGlobs);
  }

  updateAgentModelConfig(config: AgentModelConfig): void {
    if (!this.state) return;
    this.state.agentModelConfig = config;
  }

  async updateMcpConfig(config: SessionMcpRuntimeConfig): Promise<void> {
    if (!this.state) return;
    this.state.mcpConfig = {
      navisMcp: config.navisMcp ? { ...config.navisMcp } : undefined,
      internalHostServers: [...config.internalHostServers],
      externalMcpServers: [...config.externalMcpServers],
    };
    return this.enqueueReadyTask(async () => {
      await this.mcpAggregator.refresh(this.state.mcpConfig);
    });
  }

  resolveApproval(
    approvalId: string,
    decision: ApprovalDecision,
    reason?: string,
    updatedInput?: Record<string, unknown>,
  ): boolean {
    return this.approvalGate.resolveApproval(
      approvalId,
      decision,
      reason,
      updatedInput,
    );
  }

  resolveDialog(dialogId: string, answer: DialogAnswer): boolean {
    return this.approvalGate.resolveDialog(dialogId, answer);
  }

  /**
   * Aborts the currently running turn cleanly using parameterless `abort()`
   * (strictly obeying AI SDK AbortError invariants).
   */
  interrupt(): void {
    for (const resume of this.queuedSteers.splice(0)) resume(null);
    this.activeSteering = null;
    if (this.currentTurnAbort && !this.currentTurnAbort.signal.aborted) {
      this.currentTurnAbort.abort();
    }
    this.approvalGate?.cancelAll("Turn interrupted by user");
    this.subagentOrchestrator?.stopAll();
  }

  stopSubagent(taskId: string): { stopped: boolean; taskId: string } {
    if (!this.subagentOrchestrator) {
      return { stopped: false, taskId };
    }
    return this.subagentOrchestrator.stopTask(taskId);
  }

  async steerMessage(
    msg: Extract<AgentWorkerInboundMessage, { type: "steer_message" }>,
  ): Promise<{ delivered: boolean }> {
    if (!this.state || !this.isRunning || this.currentTurnAbort?.signal.aborted) {
      return { delivered: false };
    }
    // During HITL there is no active stream. Wait for the next one or cancellation.
    const steering = this.activeSteering ?? await new Promise<Experimental_Steering | null>(
      (resolve) => this.queuedSteers.push(resolve),
    );
    if (!steering) return { delivered: false };
    const content = buildUserMessageContent(
      this.state.workspaceDir,
      msg.text,
      msg.attachments,
    );
    const outcome = await steering.steer(
      { role: "user", content, ...{ timelineEntryId: msg.requestId } },
      { id: msg.requestId, interrupt: msg.interrupt ?? false },
    );
    return { delivered: outcome.type === "delivered" };
  }

  async stop(): Promise<void> {
    this.interrupt();
    await this.mcpAggregator?.close();
  }

  private resolveCurrentModel(): ResolvedModelBinding {
    return this.modelFactory({
      endpoint: this.state.endpoint,
      thinkingEnabled: this.state.thinkingEnabled,
      thinkingEffort: this.state.thinkingEffort,
      sessionId: this.state.sessionId,
    });
  }

  private buildSessionTools(): ToolSet {
    const builtin = createBuiltinTools({
      backend: this.backend,
      getPolicyContext: () => this.getPolicyContext(),
      approvalGate: this.approvalGate,
      runSubagent: (req) => this.subagentOrchestrator.runSubagent(req),
      stopSubagent: (taskId) => this.subagentOrchestrator.stopTask(taskId),
      isSubagent: false,
      readOnlyOnly: false,
    });
    const mcp = this.mcpAggregator.getTools();
    return {
      ...builtin,
      ...mcp,
    };
  }

  private async waitForReady(signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted) {
      const pending = this.readyPromise;
      await pending;
      if (this.readyPromise === pending) {
        break;
      }
    }
  }

  async compactSession(): Promise<CompactSessionOutcome> {
    await this.waitForReady();
    if (!this.state) {
      return {
        ok: false,
        compacted: false,
        beforeTokens: 0,
        afterTokens: 0,
        message: "Session is not initialized",
      };
    }
    if (this.isRunning) {
      const currentTokens = estimateMessagesTokens(this.messages);
      return {
        ok: false,
        compacted: false,
        beforeTokens: currentTokens,
        afterTokens: currentTokens,
        message: "Cannot compact while a turn is actively running",
      };
    }

    try {
      const binding = this.resolveCurrentModel();
      const result = await compactConversationWithLlm({
        messages: this.messages,
        model: binding.model,
        providerOptions: binding.providerOptions,
        allowAggressiveSplit: true,
      });

      if (result.compacted && result.summary) {
        this.messages = result.messages;
        this.lastStepInputTokens = result.afterTokens;
        this.transcriptStore.appendCompaction(
          result.summary,
          result.compactedCount,
          result.retainedMessages,
        );
      }

      return {
        ok: true,
        compacted: result.compacted,
        beforeTokens: result.beforeTokens,
        afterTokens: result.afterTokens,
        ...(result.summary ? { summary: result.summary } : {}),
        message: result.compacted
          ? `已压缩 ${result.compactedCount} 条历史消息（约 ${result.beforeTokens} → ${result.afterTokens} tokens）`
          : "当前上下文较短，无需压缩",
      };
    } catch (err) {
      const currentTokens = estimateMessagesTokens(this.messages);
      return {
        ok: false,
        compacted: false,
        beforeTokens: currentTokens,
        afterTokens: currentTokens,
        message: formatErrorMessage(err),
      };
    }
  }

  async sendMessage(
    msg: Extract<AgentWorkerInboundMessage, { type: "send_message" }>,
  ): Promise<void> {
    if (this.isRunning) {
      this.interrupt();
    }
    const turnStartMs = Date.now();
    const ac = new AbortController();
    this.currentTurnAbort = ac;
    this.isRunning = true;

    await this.waitForReady(ac.signal);

    if (!this.state) {
      if (this.currentTurnAbort === ac) {
        this.currentTurnAbort = null;
      }
      this.isRunning = false;
      throw new Error(
        `SessionRunner for ${msg.sessionId} received send_message before start_or_update_session`,
      );
    }

    if (msg.thinkingEnabled !== undefined) {
      this.state.thinkingEnabled = msg.thinkingEnabled;
    }
    if (msg.thinkingEffort !== undefined) {
      this.state.thinkingEffort = msg.thinkingEffort;
    }
    if (msg.systemPrompt !== undefined) {
      this.state.systemPrompt = msg.systemPrompt;
    }

    if (!ac.signal.aborted) {
      const userContent = buildUserMessageContent(
        this.state.workspaceDir,
        msg.text,
        msg.attachments,
      );

      closeOrphanApprovalRequests(this.messages, this.transcriptStore);

      const userMessage: ModelMessage = {
        role: "user",
        content: userContent,
        ...(msg.entryId ? { timelineEntryId: msg.entryId } : {}),
      };
      this.messages.push(userMessage);
      this.transcriptStore.appendMessages([userMessage]);
    }

    await this.runTurnLoop(ac, turnStartMs);
  }

  async regenerateTurn(
    msg: Extract<AgentWorkerInboundMessage, { type: "regenerate_turn" }>,
  ): Promise<void> {
    await this.replayTurn(msg);
  }

  async editAndResend(
    msg: Extract<AgentWorkerInboundMessage, { type: "edit_and_resend" }>,
  ): Promise<void> {
    await this.replayTurn(msg);
  }

  private async replayTurn(
    msg: Extract<AgentWorkerInboundMessage, { type: "regenerate_turn" | "edit_and_resend" }>,
  ): Promise<void> {
    const target = msg.history.at(-1);
    if (!msg.entryId || target?.role !== "user" || target.id !== msg.entryId) {
      throw new Error("Invalid turn history anchor");
    }
    const ac = new AbortController();
    await this.waitForReady(ac.signal);
    if (!this.state || this.isRunning) throw new Error("Session unavailable for replay");
    const workspaceDir = this.state.workspaceDir;
    const targetIdx = this.messages.findIndex(
      (m) => m.role === "user" && "timelineEntryId" in m && m.timelineEntryId === msg.entryId,
    );
    const next = targetIdx >= 0
      ? this.messages.slice(0, targetIdx + 1)
      : msg.history.map((entry): ModelMessage =>
          entry.role === "assistant"
            ? { role: "assistant", content: entry.text }
            : {
                role: "user",
                ...{ timelineEntryId: entry.id },
                content: buildUserMessageContent(workspaceDir, entry.text, entry.attachments),
              },
        );
    if (msg.type === "edit_and_resend") {
      next[next.length - 1] = {
        role: "user",
        ...{ timelineEntryId: msg.entryId },
        content: buildUserMessageContent(workspaceDir, msg.text, msg.attachments),
      };
    }
    this.transcriptStore.rewriteMessages(next);
    this.messages = next;
    if (msg.thinkingEnabled !== undefined) this.state.thinkingEnabled = msg.thinkingEnabled;
    if (msg.thinkingEffort !== undefined) this.state.thinkingEffort = msg.thinkingEffort;
    if (msg.systemPrompt !== undefined) this.state.systemPrompt = msg.systemPrompt;
    this.currentTurnAbort = ac;
    this.isRunning = true;
    await this.runTurnLoop(ac, Date.now());
  }

  private async runTurnLoop(
    ac: AbortController,
    turnStartMs: number,
  ): Promise<void> {
    let turnResultText = "";
    let turnInputTokens = 0;
    let turnOutputTokens = 0;
    let turnReasoningTokens = 0;
    let turnCacheReadTokens = 0;
    let turnContextWindow: number | undefined;
    let contextTokens: number | undefined;
    let turnModel: string | undefined;
    let turnIsError = false;
    const activeTurnResumingIds = new Set<string>();
    const clearTurnResumingIds = () => {
      for (const id of activeTurnResumingIds) {
        this.resumingApprovedToolCallIds.delete(id);
      }
      activeTurnResumingIds.clear();
    };

    try {
      while (!ac.signal.aborted) {
        const binding = this.resolveCurrentModel();
        turnContextWindow = binding.maxContextSize;
        turnModel = binding.endpoint.model;
        const tools = this.buildSessionTools();
        const systemMsg = buildSystemMessage(
          this.state.systemPrompt,
          this.state.skillsPrompt,
          binding.endpoint,
        );
        const systemText =
          typeof systemMsg?.content === "string" ? systemMsg.content : "";

        let latestCompactedMessages: ModelMessage[] | null = null;
        let compactedAtStep: number | null = null;

        const steering = experimental_createSteering();
        this.activeSteering = steering;
        for (const resume of this.queuedSteers.splice(0)) resume(steering);

        const streamResult = streamText({
          model: binding.model,
          ...(systemMsg ? { instructions: systemMsg } : {}),
          messages: [...this.messages],
          tools,
          toolApproval: createStreamToolApproval({
            getPolicyContext: (toolName) =>
              this.getPolicyContext(this.mcpAggregator.getToolAnnotations(toolName)),
          }),
          stopWhen: isStepCount(this.maxSteps),
          abortSignal: ac.signal,
          experimental_steering: steering,
          ...(this.streamRetries > 0
            ? { streamRetries: this.streamRetries }
            : {}),
          ...(binding.maxOutputTokens !== undefined
            ? { maxOutputTokens: binding.maxOutputTokens }
            : {}),
          ...(Object.keys(binding.providerOptions).length > 0
            ? {
                providerOptions: binding.providerOptions as Parameters<
                  typeof streamText
                >[0]["providerOptions"],
              }
            : {}),
          prepareStep: async ({ stepNumber, messages: stepMessages }) => {
            const decision = await prepareCompactionForStep({
              messages: stepMessages,
              systemPrompt: systemText,
              lastStepInputTokens: this.lastStepInputTokens,
              maxContextSize: binding.maxContextSize,
              model: binding.model,
              providerOptions: binding.providerOptions,
              signal: ac.signal,
              onCompacted: (compResult) => {
                if (compResult.compacted && compResult.summary) {
                  this.lastStepInputTokens = compResult.afterTokens;
                  this.transcriptStore.appendCompaction(
                    compResult.summary,
                    compResult.compactedCount,
                    compResult.retainedMessages,
                  );
                }
              },
            });

            if (decision.action === "compacted" && decision.messages) {
              latestCompactedMessages = decision.messages;
              compactedAtStep = stepNumber;
              return { messages: decision.messages };
            }
            if (decision.action === "pruned" && decision.messages) {
              return { messages: decision.messages };
            }
            return undefined;
          },
        });

        const pendingApprovalsInStep: Array<{
          approvalId: string;
          toolCallId: string;
          toolName: string;
          input: Record<string, unknown>;
        }> = [];

        let wasAborted = false;
        let streamError: unknown = null;

        for await (const chunk of streamResult.fullStream) {
          switch (chunk.type) {
            case "text-delta":
              if (chunk.text) {
                turnResultText += chunk.text;
                this.emit({
                  type: "text.delta",
                  sessionId: this.state.sessionId,
                  timestamp: nowIso(),
                  delta: chunk.text,
                });
              }
              break;

            case "reasoning-delta":
              if (chunk.text) {
                this.emit({
                  type: "thinking.delta",
                  sessionId: this.state.sessionId,
                  timestamp: nowIso(),
                  delta: chunk.text,
                });
              }
              break;

            case "source":
              this.emit({
                type: "source.added",
                sessionId: this.state.sessionId,
                timestamp: nowIso(),
                sourceId: chunk.id,
                sourceType: chunk.sourceType,
                ...(chunk.sourceType === "url"
                  ? {
                      url: chunk.url,
                      ...(chunk.title ? { title: chunk.title } : {}),
                    }
                  : {
                      mediaType: chunk.mediaType,
                      title: chunk.title,
                      ...(chunk.filename ? { filename: chunk.filename } : {}),
                    }),
              });
              break;

            case "tool-call":
              // Renderer Invariant #1: emit `tool.call` BEFORE `approval.requested`
              this.emit({
                type: "tool.call",
                sessionId: this.state.sessionId,
                timestamp: nowIso(),
                toolId: chunk.toolCallId,
                toolName: chunk.toolName,
                input: chunk.input,
              });
              break;

            case "tool-approval-request": {
              const tc = chunk.toolCall;
              const inputObj = isPlainObject(tc.input) ? tc.input : {};
              const annotations = this.mcpAggregator.getToolAnnotations(
                tc.toolName,
              );
              const riskDecision = evaluateToolRisk(
                tc.toolName,
                inputObj,
                this.getPolicyContext(annotations),
              );

              this.approvalGate.registerApproval({
                approvalId: chunk.approvalId,
                toolCallId: tc.toolCallId,
                toolName: tc.toolName,
                input: inputObj,
                riskDecision,
              });

              pendingApprovalsInStep.push({
                approvalId: chunk.approvalId,
                toolCallId: tc.toolCallId,
                toolName: tc.toolName,
                input: inputObj,
              });
              break;
            }

            case "tool-result": {
              const { outputText, isError } = extractToolOutputSummary(
                chunk.output,
              );
              this.emit({
                type: "tool.result",
                sessionId: this.state.sessionId,
                timestamp: nowIso(),
                toolId: chunk.toolCallId,
                output: outputText,
                isError,
              });
              break;
            }

            case "tool-error": {
              this.emit({
                type: "tool.result",
                sessionId: this.state.sessionId,
                timestamp: nowIso(),
                toolId: chunk.toolCallId,
                output: formatErrorMessage(chunk.error),
                isError: true,
              });
              break;
            }

            case "tool-output-denied":
              // Renderer Invariant #1: DO NOT emit `tool.result(isError: true)`
              // so Renderer's optimistic `denied` status is never overwritten!
              break;

            case "finish-step": {
              const u = chunk.usage;
              // Replayed history counts for billing on each step, but only once
              // in the window. Cache reads and reasoning are already included.
              contextTokens = u?.inputTokens
                ? u.inputTokens + (u.outputTokens ?? 0)
                : undefined;
              if (u) {
                const stepIn = u.inputTokens ?? 0;
                const stepOut = u.outputTokens ?? 0;
                const stepReasoning = u.outputTokenDetails?.reasoningTokens ?? 0;
                const stepCacheRead = u.inputTokenDetails?.cacheReadTokens ?? 0;
                this.lastStepInputTokens = stepIn;
                turnInputTokens += stepIn;
                turnOutputTokens += stepOut;
                turnReasoningTokens += stepReasoning;
                turnCacheReadTokens += stepCacheRead;
              }
              break;
            }

            case "abort":
              wasAborted = true;
              break;

            case "error":
              streamError = chunk.error;
              break;
          }
        }

        this.activeSteering = null;

        // Reconcile steering + response messages with in-memory history & JSONL store
        try {
          const steps = await streamResult.steps;
          if (latestCompactedMessages !== null && compactedAtStep !== null) {
            const postCompactionMsgs = steps
              .slice(compactedAtStep)
              .flatMap((step) => [
                ...(step.experimental_steeringMessages ?? []),
                ...step.response.messages,
              ]);
            this.messages = [
              ...latestCompactedMessages,
              ...postCompactionMsgs,
            ];
            if (postCompactionMsgs.length > 0) {
              this.transcriptStore.appendMessages(postCompactionMsgs);
            }
          } else {
            const stepMsgs = steps.flatMap((step) => [
              ...(step.experimental_steeringMessages ?? []),
              ...step.response.messages,
            ]);
            if (stepMsgs.length > 0) {
              this.messages.push(...stepMsgs);
              this.transcriptStore.appendMessages(stepMsgs);
            }
          }
        } catch (respErr) {
          if (!wasAborted && !ac.signal.aborted && !streamError) {
            streamError = respErr;
          }
        }

        // Clear only this turn's resuming IDs once the resumed step finishes
        clearTurnResumingIds();

        if (streamError) {
          throw streamError;
        }

        if (wasAborted || ac.signal.aborted) {
          break;
        }

        if (pendingApprovalsInStep.length === 0) {
          // Turn completed without further approval pauses
          break;
        }

        // Persist approval checkpoint before awaiting human decisions
        this.transcriptStore.appendApprovalCheckpoint(
          pendingApprovalsInStep.map((item) => item.approvalId),
        );

        const resolutions = await this.approvalGate.waitForBatch(
          pendingApprovalsInStep.map((item) => item.approvalId),
          ac.signal,
        );

        // Apply any updatedInput directly onto the last assistant message's matching tool-call
        // and mark approved toolCallIds for AI SDK v7's resume-time revalidation.
        for (const item of pendingApprovalsInStep) {
          const res = resolutions.get(item.approvalId);
          if (res?.approved) {
            this.resumingApprovedToolCallIds.add(item.toolCallId);
            activeTurnResumingIds.add(item.toolCallId);
            if (res.updatedInput) {
              applyUpdatedToolCallInput(
                this.messages,
                item.toolCallId,
                res.updatedInput,
              );
            }
          }
        }

        const approvalResponseMessage: ModelMessage = {
          role: "tool",
          content: pendingApprovalsInStep.map((item) => {
            const res = resolutions.get(item.approvalId);
            return {
              type: "tool-approval-response" as const,
              approvalId: item.approvalId,
              approved: Boolean(res?.approved),
              ...(res?.reason ? { reason: res.reason } : {}),
            };
          }),
        };
        this.messages.push(approvalResponseMessage);
        this.transcriptStore.appendMessages([approvalResponseMessage]);
      }
    } catch (err) {
      if (!isAbortLikeError(err) && !ac.signal.aborted) {
        turnIsError = true;
        this.emit({
          type: "error",
          sessionId: this.state.sessionId,
          timestamp: nowIso(),
          message: formatErrorMessage(err),
          code: "AGENT_TURN_ERROR",
        });
      }
    } finally {
      this.activeSteering = null;
      for (const resume of this.queuedSteers.splice(0)) resume(null);
      clearTurnResumingIds();
      if (this.currentTurnAbort === ac) {
        this.currentTurnAbort = null;
      }
      this.isRunning = false;

      const durationMs = Date.now() - turnStartMs;
      const costUsd = estimateTurnCostUsd(
        this.state.endpoint.provider,
        this.state.endpoint.model,
        turnInputTokens,
        turnOutputTokens,
        turnCacheReadTokens,
      );

      // Renderer Invariant #5: ALWAYS emit `turn.done` (including on abort/error)
      this.emit({
        type: "turn.done",
        sessionId: this.state.sessionId,
        timestamp: nowIso(),
        ...(turnResultText ? { resultText: turnResultText } : {}),
        durationMs,
        costUsd,
        inputTokens: turnInputTokens,
        outputTokens: turnOutputTokens,
        contextTokens,
        ...(turnReasoningTokens > 0
          ? { reasoningTokens: turnReasoningTokens }
          : {}),
        ...(turnCacheReadTokens > 0
          ? { cacheReadTokens: turnCacheReadTokens }
          : {}),
        ...(turnContextWindow ? { contextWindow: turnContextWindow } : {}),
        ...(turnModel ? { model: turnModel } : {}),
        isError: turnIsError,
      });
    }
  }
}

import { randomUUID } from "node:crypto";
import type {
  ApprovalDecision,
  CoworkEvent,
  DialogQuestionOption,
  PendingApproval,
  PendingDialog,
  PermissionMode,
} from "@navis/ipc-contract";

export interface ClaudeSpawnOptions {
  model?: string;
  permissionMode: PermissionMode;
  resumeSessionId?: string;
  mcpConfigPath?: string;
  appendSystemPrompt?: string;
  extraArgs?: string[];
}

export interface ClaudeInitializePayload {
  mcpServers?: Record<string, unknown>;
  appendSystemPrompt?: string;
  skillsPrompt?: string;
  permissionMode?: PermissionMode;
  hooks?: Record<string, unknown>;
}

export interface ToolApprovalEvaluation {
  riskLevel: "low" | "medium" | "high";
  kind: "can_use_tool" | "upgrade_rwd";
  title: string;
  summary: string;
  mountId?: string;
  targetPath?: string;
  diffPreview?: string;
}

export interface ClaudeControlProtocolCallbacks {
  writeLine: (jsonLine: string) => void;
  emitEvent: (event: CoworkEvent) => void;
  evaluateToolUse?: (
    toolName: string,
    input: Record<string, unknown>,
  ) => ToolApprovalEvaluation;
  handleMcpMessage?: (
    serverName: string,
    message: unknown,
  ) => Promise<unknown> | unknown;
}

const PERMISSION_MODE_MAP: Record<PermissionMode, string> = {
  ask: "default",
  "auto-edit": "acceptEdits",
  plan: "plan",
};

/**
 * Builds the full Claude Desktop Cowork bidirectional stream-json CLI flags.
 */
export function buildClaudeCliArgs(options: ClaudeSpawnOptions): string[] {
  const args: string[] = [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--await-initialize",
    "--include-partial-messages",
    "--include-hook-events",
    "--replay-user-messages",
    "--permission-prompt-tool=stdio",
    "--permission-mode",
    PERMISSION_MODE_MAP[options.permissionMode] ?? "default",
  ];

  if (options.model) {
    args.push("--model", options.model);
  }
  if (options.resumeSessionId) {
    args.push("--resume", options.resumeSessionId);
  }
  if (options.mcpConfigPath) {
    args.push("--mcp-config", options.mcpConfigPath);
  }
  if (options.appendSystemPrompt) {
    args.push("--append-system-prompt", options.appendSystemPrompt);
  }
  if (options.extraArgs?.length) {
    args.push(...options.extraArgs);
  }

  return args;
}

interface PendingHostRequest {
  subtype: string;
  resolve: (response: unknown) => void;
  reject: (err: Error) => void;
}

interface PendingCliApproval {
  approval: PendingApproval;
  cliRequestId: string;
  originalInput: Record<string, unknown>;
}

interface PendingCliDialog {
  dialog: PendingDialog;
  cliRequestId: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function flattenToolResultContent(raw: unknown): string {
  if (typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    return raw
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return JSON.stringify(part);
      })
      .join("\n");
  }
  if (raw == null) {
    return "";
  }
  return JSON.stringify(raw);
}

function defaultEvaluateToolUse(
  toolName: string,
  input: Record<string, unknown>,
): ToolApprovalEvaluation {
  const lower = toolName.toLowerCase();
  const command = typeof input.command === "string" ? input.command : "";
  const filePath =
    typeof input.file_path === "string"
      ? input.file_path
      : typeof input.path === "string"
        ? input.path
        : undefined;

  const looksDestructive =
    /\b(rm\s+-rf|del\s+|remove-item|rmdir|unlink|drop\s+table|delete)\b/i.test(
      command,
    ) || lower.includes("delete");

  const riskLevel: "low" | "medium" | "high" = looksDestructive
    ? "high"
    : lower.includes("bash") || lower.includes("write") || lower.includes("edit")
      ? "medium"
      : "low";

  const summary = command
    ? `Command: ${command}`
    : filePath
      ? `Target: ${filePath}`
      : JSON.stringify(input).slice(0, 180);

  return {
    riskLevel,
    kind: "can_use_tool",
    title: `Approve tool: ${toolName}`,
    summary,
    targetPath: filePath,
  };
}

/**
 * Pure bidirectional state machine implementing Claude Code's `stream-json`
 * Control Protocol:
 * - Host -> CLI `control_request`: `initialize`, `interrupt`, `set_model`,
 *   `set_permission_mode`, `end_session`
 * - CLI -> Host `control_request`: `can_use_tool`, `request_user_dialog` /
 *   `elicitation`, `mcp_message`
 * - Streaming events: `system` (init + subagent tasks), `stream_event`
 *   (text_delta / thinking_delta), `assistant`, `user` (tool_result), `result`
 */
export class ClaudeControlProtocol {
  private readonly sessionId: string;
  private readonly cb: ClaudeControlProtocolCallbacks;
  private initialized = false;
  private cliSessionId: string | undefined;
  private sawTextDeltaInTurn = false;
  private sawThinkingDeltaInTurn = false;
  private readonly pendingHostRequests = new Map<string, PendingHostRequest>();
  private readonly pendingApprovals = new Map<string, PendingCliApproval>();
  private readonly pendingDialogs = new Map<string, PendingCliDialog>();
  private readonly alwaysAllowedTools = new Set<string>();
  private readonly recentTaskToolCalls = new Map<
    string,
    { toolId: string; role?: string; model?: string; description?: string }
  >();
  private readonly subagentStartTimes = new Map<string, number>();

  constructor(sessionId: string, callbacks: ClaudeControlProtocolCallbacks) {
    this.sessionId = sessionId;
    this.cb = callbacks;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  get currentCliSessionId(): string | undefined {
    return this.cliSessionId;
  }

  getPendingApprovals(): PendingApproval[] {
    return Array.from(this.pendingApprovals.values()).map((v) => v.approval);
  }

  getPendingDialogs(): PendingDialog[] {
    return Array.from(this.pendingDialogs.values()).map((v) => v.dialog);
  }

  /**
   * Sends the mandatory `initialize` handshake before Turn 1 when spawned
   * with `--await-initialize`.
   */
  sendInitialize(payload: ClaudeInitializePayload = {}): Promise<unknown> {
    const requestPayload: Record<string, unknown> = {
      subtype: "initialize",
      permissionMode:
        PERMISSION_MODE_MAP[payload.permissionMode ?? "ask"] ?? "default",
    };
    if (payload.mcpServers) {
      requestPayload.mcpServers = payload.mcpServers;
    }
    if (payload.appendSystemPrompt || payload.skillsPrompt) {
      requestPayload.appendSystemPrompt = [
        payload.appendSystemPrompt,
        payload.skillsPrompt,
      ]
        .filter(Boolean)
        .join("\n\n");
    }
    if (payload.hooks) {
      requestPayload.hooks = payload.hooks;
    }

    return this.sendHostControlRequest(requestPayload).then((res) => {
      this.initialized = true;
      return res;
    });
  }

  sendUserMessage(text: string, attachments?: string[]): void {
    this.sawTextDeltaInTurn = false;
    this.sawThinkingDeltaInTurn = false;

    const attachmentNote =
      attachments && attachments.length > 0
        ? `\n\n[Attached files in session uploads/: ${attachments.join(", ")}]`
        : "";

    const msg = {
      type: "user",
      message: {
        role: "user",
        content: `${text}${attachmentNote}`,
      },
    };
    this.cb.writeLine(JSON.stringify(msg));
  }

  sendInterrupt(): Promise<unknown> {
    return this.sendHostControlRequest({ subtype: "interrupt" });
  }

  sendSetModel(model: string): Promise<unknown> {
    return this.sendHostControlRequest({ subtype: "set_model", model });
  }

  sendSetPermissionMode(mode: PermissionMode): Promise<unknown> {
    return this.sendHostControlRequest({
      subtype: "set_permission_mode",
      mode: PERMISSION_MODE_MAP[mode] ?? "default",
    });
  }

  sendEndSession(): Promise<unknown> {
    return this.sendHostControlRequest({ subtype: "end_session" });
  }

  respondToToolApproval(
    approvalId: string,
    decision: ApprovalDecision,
    opts?: { updatedInput?: Record<string, unknown>; reason?: string },
  ): boolean {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) {
      return false;
    }
    this.pendingApprovals.delete(approvalId);

    if (decision === "allow_always") {
      this.alwaysAllowedTools.add(entry.approval.toolName);
    }

    const allowed =
      decision === "allow" ||
      decision === "allow_always" ||
      decision === "upgrade_rwd";

    const responseBody = allowed
      ? {
          behavior: "allow",
          updatedInput: opts?.updatedInput ?? entry.originalInput,
        }
      : {
          behavior: "deny",
          message:
            opts?.reason || "User denied tool execution in Navis Cowork HITL gate.",
        };

    this.writeControlResponseSuccess(entry.cliRequestId, responseBody);
    return true;
  }

  respondToUserDialog(
    dialogId: string,
    answer: {
      selectedValues?: string[];
      customText?: string;
      cancelled?: boolean;
    },
  ): boolean {
    const entry = this.pendingDialogs.get(dialogId);
    if (!entry) {
      return false;
    }
    this.pendingDialogs.delete(dialogId);

    if (answer.cancelled) {
      this.writeControlResponseSuccess(entry.cliRequestId, {
        cancelled: true,
        answers: [],
      });
      return true;
    }

    const values = [
      ...(answer.selectedValues ?? []),
      ...(answer.customText?.trim() ? [answer.customText.trim()] : []),
    ];

    this.writeControlResponseSuccess(entry.cliRequestId, {
      cancelled: false,
      selectedValues: answer.selectedValues ?? [],
      customText: answer.customText ?? "",
      answer: values.join(", "),
      answers: values,
    });
    return true;
  }

  /**
   * Parses one NDJSON stdout line from the Claude CLI process.
   */
  handleLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return;
    }
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof msg.type === "string" ? msg.type : "";
    switch (type) {
      case "control_response":
        this.handleControlResponse(msg);
        return;
      case "control_request":
        void this.handleCliControlRequest(msg);
        return;
      case "system":
        this.handleSystemMessage(msg);
        return;
      case "stream_event":
        this.handleStreamEvent(msg);
        return;
      case "assistant":
        this.handleAssistantMessage(msg);
        return;
      case "user":
        this.handleUserMessage(msg);
        return;
      case "result":
        this.handleResultMessage(msg);
        return;
      default:
        return;
    }
  }

  failAllPending(reason: string): void {
    const err = new Error(reason);
    for (const pending of this.pendingHostRequests.values()) {
      pending.reject(err);
    }
    this.pendingHostRequests.clear();
    this.pendingApprovals.clear();
    this.pendingDialogs.clear();
  }

  private sendHostControlRequest(
    request: Record<string, unknown>,
  ): Promise<unknown> {
    const requestId = `host-${randomUUID()}`;
    const envelope = {
      type: "control_request",
      request_id: requestId,
      request,
    };

    return new Promise((resolve, reject) => {
      this.pendingHostRequests.set(requestId, {
        subtype: String(request.subtype ?? "unknown"),
        resolve,
        reject,
      });
      this.cb.writeLine(JSON.stringify(envelope));
    });
  }

  private writeControlResponseSuccess(
    requestId: string,
    response: unknown,
  ): void {
    this.cb.writeLine(
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response,
        },
      }),
    );
  }

  private writeControlResponseError(requestId: string, error: string): void {
    this.cb.writeLine(
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: requestId,
          error,
        },
      }),
    );
  }

  private handleControlResponse(msg: Record<string, unknown>): void {
    const resp = (msg.response ?? {}) as Record<string, unknown>;
    const requestId =
      typeof resp.request_id === "string"
        ? resp.request_id
        : typeof msg.request_id === "string"
          ? msg.request_id
          : "";

    const pending = this.pendingHostRequests.get(requestId);
    if (!pending) {
      return;
    }
    this.pendingHostRequests.delete(requestId);

    if (resp.subtype === "error") {
      pending.reject(
        new Error(
          typeof resp.error === "string"
            ? resp.error
            : `Claude control_request (${pending.subtype}) failed`,
        ),
      );
      return;
    }
    pending.resolve(resp.response ?? resp);
  }

  private async handleCliControlRequest(
    msg: Record<string, unknown>,
  ): Promise<void> {
    const requestId =
      typeof msg.request_id === "string" ? msg.request_id : randomUUID();
    const req = (msg.request ?? {}) as Record<string, unknown>;
    const subtype = typeof req.subtype === "string" ? req.subtype : "";

    if (subtype === "can_use_tool") {
      const toolName =
        typeof req.tool_name === "string"
          ? req.tool_name
          : typeof req.toolName === "string"
            ? req.toolName
            : "unknown_tool";
      const input = (
        req.input && typeof req.input === "object" ? req.input : {}
      ) as Record<string, unknown>;

      if (this.alwaysAllowedTools.has(toolName)) {
        this.writeControlResponseSuccess(requestId, {
          behavior: "allow",
          updatedInput: input,
        });
        return;
      }

      const evalResult = this.cb.evaluateToolUse
        ? this.cb.evaluateToolUse(toolName, input)
        : defaultEvaluateToolUse(toolName, input);

      const approval: PendingApproval = {
        id: `apr-${randomUUID()}`,
        sessionId: this.sessionId,
        requestId,
        kind: evalResult.kind,
        toolName,
        title: evalResult.title,
        summary: evalResult.summary,
        input,
        diffPreview: evalResult.diffPreview,
        riskLevel: evalResult.riskLevel,
        mountId: evalResult.mountId,
        targetPath: evalResult.targetPath,
        createdAt: nowIso(),
      };

      this.pendingApprovals.set(approval.id, {
        approval,
        cliRequestId: requestId,
        originalInput: input,
      });

      this.cb.emitEvent({
        type: "approval.requested",
        sessionId: this.sessionId,
        timestamp: approval.createdAt,
        approval,
      });
      return;
    }

    if (subtype === "request_user_dialog" || subtype === "elicitation") {
      const rawOptions = Array.isArray(req.options) ? req.options : [];
      const options: DialogQuestionOption[] = rawOptions
        .map((opt) => {
          if (typeof opt === "string") {
            return { label: opt, value: opt };
          }
          if (opt && typeof opt === "object") {
            const o = opt as Record<string, unknown>;
            const label = String(o.label ?? o.title ?? o.value ?? "");
            const value = String(o.value ?? o.label ?? "");
            return {
              label,
              value,
              description:
                typeof o.description === "string" ? o.description : undefined,
            };
          }
          return null;
        })
        .filter((v): v is DialogQuestionOption => v !== null && Boolean(v.label));

      const dialog: PendingDialog = {
        id: `dlg-${randomUUID()}`,
        sessionId: this.sessionId,
        requestId,
        title:
          typeof req.title === "string"
            ? req.title
            : typeof req.header === "string"
              ? req.header
              : "Clarification requested",
        prompt:
          typeof req.prompt === "string"
            ? req.prompt
            : typeof req.message === "string"
              ? req.message
              : typeof req.question === "string"
                ? req.question
                : "Please provide input to continue.",
        options,
        allowCustomText: req.allow_custom_text !== false,
        multiSelect: Boolean(req.multi_select ?? req.multiSelect),
        createdAt: nowIso(),
      };

      this.pendingDialogs.set(dialog.id, {
        dialog,
        cliRequestId: requestId,
      });

      this.cb.emitEvent({
        type: "dialog.requested",
        sessionId: this.sessionId,
        timestamp: dialog.createdAt,
        dialog,
      });
      return;
    }

    if (subtype === "mcp_message") {
      const serverName = String(req.server_name ?? req.serverName ?? "");
      if (!this.cb.handleMcpMessage) {
        this.writeControlResponseError(
          requestId,
          `No host MCP bridge registered for server "${serverName}"`,
        );
        return;
      }
      try {
        const result = await this.cb.handleMcpMessage(serverName, req.message);
        this.writeControlResponseSuccess(requestId, { mcp_response: result });
      } catch (err) {
        this.writeControlResponseError(
          requestId,
          err instanceof Error ? err.message : String(err),
        );
      }
      return;
    }

    this.writeControlResponseError(
      requestId,
      `Unsupported CLI control_request subtype: ${subtype}`,
    );
  }

  private handleSystemMessage(msg: Record<string, unknown>): void {
    const subtype = typeof msg.subtype === "string" ? msg.subtype : "";
    if (subtype === "init") {
      const cliSid =
        typeof msg.session_id === "string" ? msg.session_id : undefined;
      if (cliSid) {
        this.cliSessionId = cliSid;
      }
      const mcpServers = Array.isArray(msg.mcp_servers)
        ? (msg.mcp_servers as Array<{ name?: string; status?: string }>)
        : [];
      const navisMcp = mcpServers.find((s) => s.name === "navis");
      const mcpStatus = navisMcp?.status ?? (mcpServers[0]?.status || "absent");

      this.cb.emitEvent({
        type: "session.init",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        harness: "claude",
        model: typeof msg.model === "string" ? msg.model : "",
        cliSessionId: cliSid,
        mcpStatus,
      });
      return;
    }

    if (subtype === "task_started") {
      const taskId = String(msg.task_id ?? msg.id ?? randomUUID());
      const toolUseId =
        typeof msg.tool_use_id === "string" ? msg.tool_use_id : undefined;
      const metaFromTool = toolUseId
        ? this.recentTaskToolCalls.get(toolUseId)
        : Array.from(this.recentTaskToolCalls.values()).pop();
      const role =
        (typeof msg.subagent_type === "string" && msg.subagent_type) ||
        (typeof msg.role === "string" && msg.role) ||
        metaFromTool?.role;
      const model =
        (typeof msg.model === "string" && msg.model) || metaFromTool?.model;
      this.subagentStartTimes.set(taskId, Date.now());

      this.cb.emitEvent({
        type: "subagent.started",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        taskId,
        title: String(
          msg.title ?? msg.description ?? metaFromTool?.description ?? "Subagent Task",
        ),
        description:
          typeof msg.description === "string"
            ? msg.description
            : metaFromTool?.description,
        role,
        model,
        effort: typeof msg.effort === "string" ? msg.effort : undefined,
        parentToolCallId: toolUseId ?? metaFromTool?.toolId,
      });
      return;
    }

    if (subtype === "task_progress") {
      const taskId = String(msg.task_id ?? msg.id ?? "");
      const usage =
        msg.usage && typeof msg.usage === "object"
          ? (msg.usage as Record<string, unknown>)
          : undefined;
      const tokens =
        typeof msg.total_tokens === "number"
          ? msg.total_tokens
          : typeof usage?.total_tokens === "number"
            ? usage.total_tokens
            : undefined;
      const toolCount =
        typeof msg.tool_count === "number"
          ? msg.tool_count
          : typeof usage?.tool_uses === "number"
            ? usage.tool_uses
            : undefined;

      this.cb.emitEvent({
        type: "subagent.progress",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        taskId,
        message: String(
          msg.message ?? msg.description ?? msg.status ?? "Working...",
        ),
        tool:
          typeof msg.last_tool_name === "string"
            ? msg.last_tool_name
            : typeof msg.tool_name === "string"
              ? msg.tool_name
              : undefined,
        arg: typeof msg.last_tool_arg === "string" ? msg.last_tool_arg : undefined,
        stepStatus:
          msg.step_status === "error" || msg.is_error
            ? "error"
            : msg.step_status === "done"
              ? "done"
              : "running",
        toolCount:
          typeof toolCount === "number" ? Math.max(0, Math.round(toolCount)) : undefined,
        tokens:
          typeof tokens === "number" ? Math.max(0, Math.round(tokens)) : undefined,
      });
      return;
    }

    if (subtype === "task_notification") {
      const taskId = String(msg.task_id ?? msg.id ?? "");
      const status = msg.status === "error" || msg.is_error ? "error" : "done";
      const startedAtMs = this.subagentStartTimes.get(taskId);
      if (startedAtMs) this.subagentStartTimes.delete(taskId);
      const usage =
        msg.usage && typeof msg.usage === "object"
          ? (msg.usage as Record<string, unknown>)
          : undefined;
      const durationMs =
        typeof msg.duration_ms === "number"
          ? msg.duration_ms
          : typeof usage?.duration_ms === "number"
            ? usage.duration_ms
            : startedAtMs
              ? Math.max(0, Date.now() - startedAtMs)
              : undefined;
      const toolCount =
        typeof msg.tool_count === "number"
          ? msg.tool_count
          : typeof usage?.tool_uses === "number"
            ? usage.tool_uses
            : undefined;
      const tokens =
        typeof msg.total_tokens === "number"
          ? msg.total_tokens
          : typeof usage?.total_tokens === "number"
            ? usage.total_tokens
            : undefined;

      this.cb.emitEvent({
        type: "subagent.done",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        taskId,
        status,
        summary:
          typeof msg.summary === "string"
            ? msg.summary
            : typeof msg.result === "string"
              ? msg.result
              : undefined,
        durationMs,
        toolCount:
          typeof toolCount === "number" ? Math.max(0, Math.round(toolCount)) : undefined,
        tokens:
          typeof tokens === "number" ? Math.max(0, Math.round(tokens)) : undefined,
      });
    }
  }

  private handleStreamEvent(msg: Record<string, unknown>): void {
    const evt = (msg.event ?? {}) as Record<string, unknown>;
    if (evt.type === "message_start") {
      this.sawTextDeltaInTurn = false;
      this.sawThinkingDeltaInTurn = false;
      return;
    }
    if (evt.type === "content_block_delta") {
      const delta = (evt.delta ?? {}) as Record<string, unknown>;
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        this.sawTextDeltaInTurn = true;
        this.cb.emitEvent({
          type: "text.delta",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          delta: delta.text,
        });
      } else if (
        delta.type === "thinking_delta" &&
        typeof delta.thinking === "string"
      ) {
        this.sawThinkingDeltaInTurn = true;
        this.cb.emitEvent({
          type: "thinking.delta",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          delta: delta.thinking,
        });
      }
    }
  }

  private handleAssistantMessage(msg: Record<string, unknown>): void {
    const message = (msg.message ?? {}) as Record<string, unknown>;
    const content = Array.isArray(message.content)
      ? (message.content as Array<Record<string, unknown>>)
      : [];

    for (const block of content) {
      if (
        block.type === "text" &&
        typeof block.text === "string" &&
        !this.sawTextDeltaInTurn
      ) {
        this.cb.emitEvent({
          type: "text.delta",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          delta: block.text,
        });
      } else if (
        block.type === "thinking" &&
        typeof block.thinking === "string" &&
        !this.sawThinkingDeltaInTurn
      ) {
        this.cb.emitEvent({
          type: "thinking.delta",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          delta: block.thinking,
        });
      } else if (block.type === "tool_use") {
        const toolId = String(block.id ?? randomUUID());
        const toolName = String(block.name ?? "tool");
        const inputObj =
          block.input && typeof block.input === "object"
            ? (block.input as Record<string, unknown>)
            : {};
        const lowerName = toolName.toLowerCase();
        if (lowerName === "task" || lowerName === "agent") {
          this.recentTaskToolCalls.set(toolId, {
            toolId,
            role:
              typeof inputObj.subagent_type === "string"
                ? inputObj.subagent_type
                : typeof inputObj.role === "string"
                  ? inputObj.role
                  : undefined,
            model: typeof inputObj.model === "string" ? inputObj.model : undefined,
            description:
              typeof inputObj.description === "string"
                ? inputObj.description
                : undefined,
          });
        }
        this.cb.emitEvent({
          type: "tool.call",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          toolId,
          toolName,
          input: block.input ?? {},
        });
      }
    }
  }

  private handleUserMessage(msg: Record<string, unknown>): void {
    const message = (msg.message ?? {}) as Record<string, unknown>;
    const content = Array.isArray(message.content)
      ? (message.content as Array<Record<string, unknown>>)
      : [];

    for (const block of content) {
      if (block.type === "tool_result") {
        this.cb.emitEvent({
          type: "tool.result",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          toolId: String(block.tool_use_id ?? ""),
          output: flattenToolResultContent(block.content),
          isError: Boolean(block.is_error),
        });
      }
    }
  }

  private handleResultMessage(msg: Record<string, unknown>): void {
    const usage = (msg.usage ?? {}) as Record<string, unknown>;
    this.cb.emitEvent({
      type: "turn.done",
      sessionId: this.sessionId,
      timestamp: nowIso(),
      resultText: typeof msg.result === "string" ? msg.result : undefined,
      durationMs:
        typeof msg.duration_ms === "number" ? msg.duration_ms : undefined,
      costUsd:
        typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined,
      inputTokens:
        typeof usage.input_tokens === "number" ? usage.input_tokens : undefined,
      outputTokens:
        typeof usage.output_tokens === "number"
          ? usage.output_tokens
          : undefined,
      isError: Boolean(msg.is_error),
    });
  }
}

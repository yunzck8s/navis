import { randomUUID } from "node:crypto";
import type {
  ApprovalDecision,
  CoworkEvent,
  PendingApproval,
  PermissionMode,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";

export function mapEffortToCodex(
  thinkingEnabled?: boolean,
  effort?: ThinkingEffortLevel,
): string | undefined {
  if (thinkingEnabled === false || effort === "off") {
    return "none";
  }
  switch (effort) {
    case "min":
      return "minimal";
    case "low":
      return "low";
    case "med":
      return "medium";
    case "high":
      return "high";
    case "max":
      return "xhigh";
    default:
      return undefined;
  }
}

export interface CodexProtocolCallbacks {
  writeLine: (jsonLine: string) => void;
  emitEvent: (event: CoworkEvent) => void;
}

interface PendingRpc {
  method: string;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

interface PendingCodexApproval {
  approval: PendingApproval;
  rpcId: string | number;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function buildCodexAppServerArgs(opts: {
  mcpUrl?: string;
  mcpBearerEnvVar?: string;
  configOverrides?: string[];
}): string[] {
  const args = ["app-server", "--stdio"];
  if (opts.mcpUrl) {
    args.push("-c", `mcp_servers.navis.url=${JSON.stringify(opts.mcpUrl)}`);
    if (opts.mcpBearerEnvVar) {
      args.push(
        "-c",
        `mcp_servers.navis.bearer_token_env_var=${JSON.stringify(opts.mcpBearerEnvVar)}`,
      );
    }
  }
  if (opts.configOverrides?.length) {
    for (const ov of opts.configOverrides) {
      args.push("-c", ov);
    }
  }
  return args;
}

/**
 * Bidirectional JSON-RPC 2.0 protocol driver for OpenAI `codex app-server --stdio`.
 */
export class CodexAppServerProtocol {
  private readonly sessionId: string;
  private readonly cb: CodexProtocolCallbacks;
  private rpcSeq = 0;
  private threadId: string | undefined;
  private sawDelta = false;
  private lastText = "";
  private readonly pendingRpcs = new Map<string, PendingRpc>();
  private readonly pendingApprovals = new Map<string, PendingCodexApproval>();

  constructor(sessionId: string, callbacks: CodexProtocolCallbacks) {
    this.sessionId = sessionId;
    this.cb = callbacks;
  }

  get currentThreadId(): string | undefined {
    return this.threadId;
  }

  async initialize(opts: {
    model?: string;
    permissionMode: PermissionMode;
    cwd?: string;
  }): Promise<string> {
    await this.call("initialize", {
      clientInfo: { name: "navis", title: "Navis Cowork", version: "0.2.0" },
    });
    this.notify("initialized");

    const approvalPolicy =
      opts.permissionMode === "bypass"
        ? "never"
        : opts.permissionMode === "auto"
          ? "on-request"
          : "untrusted";

    const threadRes = (await this.call("thread/start", {
      ephemeral: false,
      approvalPolicy,
      sandbox: opts.permissionMode === "bypass" ? "danger-full-access" : "workspace-write",
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
    })) as {
      model?: string;
      thread?: { id?: string };
    };

    const threadId = threadRes?.thread?.id ?? `codex-${randomUUID()}`;
    this.threadId = threadId;

    let mcpStatus = "absent";
    try {
      const mcpRes = (await this.call("mcpServerStatus/list", {})) as {
        data?: Array<{
          name?: string;
          tools?: Record<string, unknown>;
          toolsError?: string | null;
        }>;
      };
      const navis = mcpRes?.data?.find((s) => s.name === "navis");
      if (navis) {
        mcpStatus = navis.toolsError
          ? `error: ${navis.toolsError}`
          : navis.tools && Object.keys(navis.tools).length > 0
            ? "connected"
            : "configured";
      }
    } catch {
      mcpStatus = "unknown";
    }

    this.cb.emitEvent({
      type: "session.init",
      sessionId: this.sessionId,
      timestamp: nowIso(),
      harness: "codex",
      model: threadRes?.model ?? opts.model ?? "codex-default",
      cliSessionId: threadId,
      mcpStatus,
    });

    return threadId;
  }

  async sendTurn(text: string, opts?: { effort?: string }): Promise<void> {
    if (!this.threadId) {
      throw new Error("Codex thread has not been initialized");
    }
    this.sawDelta = false;
    this.lastText = "";
    await this.call("turn/start", {
      threadId: this.threadId,
      input: [{ type: "text", text }],
      ...(opts?.effort ? { effort: opts.effort } : {}),
    });
  }

  async interrupt(): Promise<void> {
    if (!this.threadId) return;
    await this.call("turn/interrupt", { threadId: this.threadId }).catch(
      () => undefined,
    );
  }

  respondToApproval(
    approvalId: string,
    decision: ApprovalDecision,
  ): boolean {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) {
      return false;
    }
    this.pendingApprovals.delete(approvalId);

    const mapped =
      decision === "allow" || decision === "upgrade_rwd"
        ? "accept"
        : decision === "allow_always"
          ? "acceptForSession"
          : "decline";

    this.cb.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: entry.rpcId,
        result: { decision: mapped },
      }),
    );
    return true;
  }

  handleLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let env: Record<string, unknown>;
    try {
      env = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }

    const hasId = env.id !== undefined && env.id !== null;
    const method = typeof env.method === "string" ? env.method : "";

    // Server -> client JSON-RPC request (e.g. approval request)
    if (hasId && method) {
      this.handleServerRequest(env.id as string | number, method, env.params);
      return;
    }

    // Response to our RPC call
    if (hasId && !method) {
      const pending = this.pendingRpcs.get(String(env.id));
      if (!pending) return;
      this.pendingRpcs.delete(String(env.id));
      if (env.error && typeof env.error === "object") {
        const errObj = env.error as { message?: string };
        pending.reject(
          new Error(errObj.message || `Codex RPC ${pending.method} failed`),
        );
      } else {
        pending.resolve(env.result);
      }
      return;
    }

    if (method) {
      this.handleNotification(
        method,
        (env.params ?? {}) as Record<string, unknown>,
      );
    }
  }

  failAllPending(reason: string): void {
    const err = new Error(reason);
    for (const p of this.pendingRpcs.values()) {
      p.reject(err);
    }
    this.pendingRpcs.clear();
    this.pendingApprovals.clear();
  }

  private call(method: string, params: unknown): Promise<unknown> {
    const id = ++this.rpcSeq;
    return new Promise((resolve, reject) => {
      this.pendingRpcs.set(String(id), { method, resolve, reject });
      this.cb.writeLine(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      );
    });
  }

  private notify(method: string, params?: unknown): void {
    this.cb.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      }),
    );
  }

  private handleServerRequest(
    id: string | number,
    method: string,
    params: unknown,
  ): void {
    if (method.endsWith("requestApproval") || method.endsWith("Approval")) {
      const p = (params && typeof params === "object" ? params : {}) as Record<
        string,
        unknown
      >;
      const toolName = String(p.toolName ?? p.command ?? method);
      const approval: PendingApproval = {
        id: `apr-${randomUUID()}`,
        sessionId: this.sessionId,
        requestId: String(id),
        kind: "can_use_tool",
        toolName,
        title: `Approve Codex action: ${toolName}`,
        summary: JSON.stringify(p).slice(0, 180),
        input: p,
        riskLevel: "medium",
        createdAt: nowIso(),
      };
      this.pendingApprovals.set(approval.id, { approval, rpcId: id });
      this.cb.emitEvent({
        type: "approval.requested",
        sessionId: this.sessionId,
        timestamp: approval.createdAt,
        approval,
      });
      return;
    }

    this.cb.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unsupported server method: ${method}` },
      }),
    );
  }

  private handleNotification(
    method: string,
    params: Record<string, unknown>,
  ): void {
    switch (method) {
      case "item/agentMessage/delta": {
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (delta) {
          this.sawDelta = true;
          this.lastText += delta;
          this.cb.emitEvent({
            type: "text.delta",
            sessionId: this.sessionId,
            timestamp: nowIso(),
            delta,
          });
        }
        return;
      }
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (delta) {
          this.cb.emitEvent({
            type: "thinking.delta",
            sessionId: this.sessionId,
            timestamp: nowIso(),
            delta,
          });
        }
        return;
      }
      case "item/started": {
        const item = (params.item ?? {}) as Record<string, unknown>;
        if (item.type === "agentMessage") {
          this.sawDelta = false;
          this.lastText = "";
        } else if (item.type === "mcpToolCall") {
          const server = typeof item.server === "string" ? item.server : "";
          const tool = typeof item.tool === "string" ? item.tool : "tool";
          this.cb.emitEvent({
            type: "tool.call",
            sessionId: this.sessionId,
            timestamp: nowIso(),
            toolId: String(item.id ?? randomUUID()),
            toolName: server ? `mcp__${server}__${tool}` : tool,
            input: item.arguments ?? {},
          });
        }
        return;
      }
      case "item/completed": {
        const item = (params.item ?? {}) as Record<string, unknown>;
        if (item.type === "mcpToolCall") {
          const errObj = item.error as { message?: string } | undefined;
          const resObj = item.result as { content?: unknown } | undefined;
          const output = errObj?.message
            ? errObj.message
            : typeof resObj?.content === "string"
              ? resObj.content
              : JSON.stringify(resObj?.content ?? "");
          this.cb.emitEvent({
            type: "tool.result",
            sessionId: this.sessionId,
            timestamp: nowIso(),
            toolId: String(item.id ?? ""),
            output,
            isError: Boolean(errObj?.message) || item.status === "failed",
          });
        } else if (item.type === "agentMessage") {
          const text = typeof item.text === "string" ? item.text : "";
          if (text) {
            this.lastText = text;
            if (!this.sawDelta) {
              this.cb.emitEvent({
                type: "text.delta",
                sessionId: this.sessionId,
                timestamp: nowIso(),
                delta: text,
              });
            }
          }
        }
        return;
      }
      case "error": {
        const err = (params.error ?? {}) as { message?: string };
        if (!params.willRetry && err.message) {
          this.cb.emitEvent({
            type: "error",
            sessionId: this.sessionId,
            timestamp: nowIso(),
            message: err.message,
          });
        }
        return;
      }
      case "turn/completed": {
        const turn = (params.turn ?? {}) as {
          status?: string;
          durationMs?: number;
          error?: { message?: string };
        };
        if (turn.status !== "completed" && turn.error?.message) {
          this.cb.emitEvent({
            type: "error",
            sessionId: this.sessionId,
            timestamp: nowIso(),
            message: turn.error.message,
          });
        }
        this.cb.emitEvent({
          type: "turn.done",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          resultText: this.lastText,
          durationMs: turn.durationMs,
          isError: turn.status !== "completed",
        });
      }
    }
  }
}

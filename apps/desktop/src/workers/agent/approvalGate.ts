import { randomUUID } from "node:crypto";
import type {
  ApprovalDecision,
  CoworkEvent,
  DialogQuestionOption,
  PendingApproval,
  PendingDialog,
} from "@navis/ipc-contract";
import type { ModelMessage } from "ai";
import { canAllowAlways, evaluateToolRisk, type ToolPolicyContext } from "./toolRiskPolicy.js";
import type { PendingApprovalEntry, ToolRiskDecision } from "./types.js";

export interface ApprovalResolution {
  approvalId: string;
  decision: ApprovalDecision;
  approved: boolean;
  reason?: string;
  updatedInput?: Record<string, unknown>;
}

export interface DialogAnswer {
  selectedValues?: string[];
  customText?: string;
  cancelled?: boolean;
}

export interface RequestDialogOptions {
  title?: string;
  prompt: string;
  options?: DialogQuestionOption[];
  allowCustomText?: boolean;
  multiSelect?: boolean;
}

interface PendingApprovalWaiter {
  entry: PendingApprovalEntry;
  approval: PendingApproval;
  resolve: (res: ApprovalResolution) => void;
  reject: (err: Error) => void;
}

interface PendingDialogWaiter {
  dialog: PendingDialog;
  resolve: (answer: DialogAnswer) => void;
  reject: (err: Error) => void;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function createStreamToolApproval(params: {
  getPolicyContext: (toolName: string) => ToolPolicyContext;
  readOnlyOnly?: boolean;
}) {
  return ({
    toolCall,
  }: {
    toolCall: { toolCallId: string; toolName: string; input: unknown };
  }) => {
    if (
      params.readOnlyOnly &&
      (toolCall.toolName === "Read" ||
        toolCall.toolName === "Glob" ||
        toolCall.toolName === "Grep" ||
        toolCall.toolName === "Bash")
    ) {
      return "not-applicable" as const;
    }
    const ctx = params.getPolicyContext(toolCall.toolName);
    if (ctx.resumingApprovedToolCallIds?.has(toolCall.toolCallId)) {
      return "approved" as const;
    }
    const inputObj =
      toolCall.input &&
      typeof toolCall.input === "object" &&
      !Array.isArray(toolCall.input)
        ? (toolCall.input as Record<string, unknown>)
        : {};
    return evaluateToolRisk(toolCall.toolName, inputObj, ctx).needsApproval
      ? ("user-approval" as const)
      : ("not-applicable" as const);
  };
}

/**
 * Replaces the `input` on the matching `tool-call` part in the most recent
 * `assistant` message before resuming `streamText` with `tool-approval-response`.
 * AI SDK v7's `collectToolApprovals` reads `toolCall.input` directly from this
 * assistant message part when executing the approved tool.
 */
export function applyUpdatedToolCallInput(
  messages: ModelMessage[],
  toolCallId: string,
  updatedInput: Record<string, unknown>,
): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) {
      continue;
    }
    const partIdx = msg.content.findIndex(
      (part) =>
        part &&
        typeof part === "object" &&
        "type" in part &&
        part.type === "tool-call" &&
        "toolCallId" in part &&
        part.toolCallId === toolCallId,
    );
    if (partIdx === -1) {
      continue;
    }
    const nextContent = [...msg.content];
    const targetPart = nextContent[partIdx] as Record<string, unknown>;
    nextContent[partIdx] = {
      ...targetPart,
      input: updatedInput,
    } as (typeof nextContent)[number];

    // Also sync `inputSchemaInput` on any matching `tool-approval-request` part
    // so AI SDK v6's `validateApprovedToolApprovals` validates the updated input.
    for (let j = 0; j < nextContent.length; j++) {
      const part = nextContent[j];
      if (
        part &&
        typeof part === "object" &&
        "type" in part &&
        part.type === "tool-approval-request" &&
        "toolCallId" in part &&
        part.toolCallId === toolCallId &&
        "inputSchemaInput" in part
      ) {
        const cloned = { ...(part as Record<string, unknown>) };
        delete cloned.inputSchemaInput;
        nextContent[j] = cloned as (typeof nextContent)[number];
      }
    }

    messages[i] = {
      ...msg,
      content: nextContent,
    } as ModelMessage;
    return true;
  }
  return false;
}

function synthesizeDiffPreview(
  toolName: string,
  input: Record<string, unknown>,
  explicitDiff?: string,
): string | undefined {
  if (explicitDiff) {
    return explicitDiff;
  }
  const lower = toolName.toLowerCase();
  if (
    (lower === "edit" || lower === "edit_file") &&
    typeof input.old_string === "string" &&
    typeof input.new_string === "string"
  ) {
    const oldLines = input.old_string
      .split(/\r?\n/)
      .slice(0, 20)
      .map((l) => `- ${l}`);
    const newLines = input.new_string
      .split(/\r?\n/)
      .slice(0, 20)
      .map((l) => `+ ${l}`);
    return [...oldLines, ...newLines].join("\n").slice(0, 1200);
  }
  return undefined;
}

/**
 * Coordinates two client-side HITL channels for a single Cowork session:
 * 1. Tool approval pause/resume queue (AI SDK v6 `tool-approval-request` ->
 *    `approval.requested` -> `approval_decision` -> `tool-approval-response`),
 *    supporting parallel tool approvals, `updatedInput`, and strict refusal of
 *    `allow_always` on `destructive` actions.
 * 2. Interactive `ask_user` dialogs (`dialog.requested` -> `dialog_answer`),
 *    cancellable via `AbortSignal`.
 */
export class SessionApprovalGate {
  private readonly sessionId: string;
  private readonly emitEvent: (event: CoworkEvent) => void;
  private readonly alwaysAllowedTools: Set<string>;
  private readonly pendingApprovals = new Map<string, PendingApprovalWaiter>();
  private readonly approvalPromises = new Map<
    string,
    Promise<ApprovalResolution>
  >();
  private readonly completedApprovals = new Map<string, ApprovalResolution>();
  private readonly pendingDialogs = new Map<string, PendingDialogWaiter>();

  constructor(
    sessionId: string,
    emitEvent: (event: CoworkEvent) => void,
    alwaysAllowedTools: Set<string>,
  ) {
    this.sessionId = sessionId;
    this.emitEvent = emitEvent;
    this.alwaysAllowedTools = alwaysAllowedTools;
  }

  getPendingApprovalIds(): string[] {
    return Array.from(this.pendingApprovals.keys());
  }

  /**
   * Registers a pending tool approval from AI SDK v6 `tool-approval-request`
   * and emits `approval.requested` (with `toolCallId`).
   * Callers MUST have emitted `tool.call` first (Renderer Invariant #1).
   */
  registerApproval(params: {
    approvalId: string;
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
    riskDecision: ToolRiskDecision;
  }): PendingApproval {
    const createdAt = nowIso();
    const diffPreview = synthesizeDiffPreview(
      params.toolName,
      params.input,
      params.riskDecision.diffPreview,
    );
    const approval: PendingApproval = {
      id: params.approvalId,
      sessionId: this.sessionId,
      requestId: params.approvalId,
      toolCallId: params.toolCallId,
      kind: params.riskDecision.kind,
      toolName: params.toolName,
      title: params.riskDecision.title,
      summary: params.riskDecision.summary,
      input: params.input,
      ...(diffPreview ? { diffPreview } : {}),
      riskLevel: params.riskDecision.riskLevel,
      ...(params.riskDecision.targetPath
        ? { targetPath: params.riskDecision.targetPath }
        : {}),
      createdAt,
    };

    const entry: PendingApprovalEntry = {
      approvalId: params.approvalId,
      toolCallId: params.toolCallId,
      toolName: params.toolName,
      input: params.input,
      riskLevel: params.riskDecision.riskLevel,
    };

    let resolveFn!: (res: ApprovalResolution) => void;
    let rejectFn!: (err: Error) => void;
    const promise = new Promise<ApprovalResolution>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    // Prevent unhandled rejection if canceled before waitForBatch attaches
    promise.catch(() => undefined);

    this.pendingApprovals.set(params.approvalId, {
      entry,
      approval,
      resolve: resolveFn,
      reject: rejectFn,
    });
    this.approvalPromises.set(params.approvalId, promise);

    this.emitEvent({
      type: "approval.requested",
      sessionId: this.sessionId,
      timestamp: createdAt,
      approval,
    });

    return approval;
  }

  /**
   * Resolves a pending tool approval from an inbound `approval_decision` message.
   * Enforces that `destructive` tools can never be added to `alwaysAllowedTools`.
   */
  resolveApproval(
    approvalId: string,
    decision: ApprovalDecision,
    reason?: string,
    updatedInput?: Record<string, unknown>,
  ): boolean {
    const waiter = this.pendingApprovals.get(approvalId);
    if (!waiter) {
      return false;
    }
    this.pendingApprovals.delete(approvalId);

    const effectiveDecision: ApprovalDecision =
      decision === "allow_always" && !canAllowAlways(waiter.entry.riskLevel)
        ? "allow"
        : decision;

    if (effectiveDecision === "allow_always") {
      this.alwaysAllowedTools.add(waiter.entry.toolName);
    }

    const approved =
      effectiveDecision === "allow" ||
      effectiveDecision === "allow_always" ||
      effectiveDecision === "upgrade_rwd";

    const resolution: ApprovalResolution = {
      approvalId,
      decision: effectiveDecision,
      approved,
      ...(reason ? { reason } : {}),
      ...(updatedInput ? { updatedInput } : {}),
    };

    this.completedApprovals.set(approvalId, resolution);
    waiter.resolve(resolution);
    return true;
  }

  /**
   * Waits for all approval IDs emitted in a paused `streamText` step.
   */
  async waitForBatch(
    approvalIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, ApprovalResolution>> {
    if (signal?.aborted) {
      throw new DOMException("Approval wait aborted", "AbortError");
    }

    const waitPromises = approvalIds.map((id) => {
      const done = this.completedApprovals.get(id);
      if (done) {
        return Promise.resolve(done);
      }
      const p = this.approvalPromises.get(id);
      if (!p) {
        return Promise.resolve<ApprovalResolution>({
          approvalId: id,
          decision: "deny",
          approved: false,
          reason: "Approval entry not found",
        });
      }
      return p;
    });

    const allPromise = Promise.all(waitPromises);
    let results: ApprovalResolution[];

    if (signal) {
      results = await new Promise<ApprovalResolution[]>((resolve, reject) => {
        const onAbort = () => {
          for (const id of approvalIds) {
            const w = this.pendingApprovals.get(id);
            if (w) {
              this.pendingApprovals.delete(id);
              w.reject(new DOMException("Approval aborted", "AbortError"));
            }
          }
          reject(new DOMException("Approval wait aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        allPromise.then(
          (res) => {
            signal.removeEventListener("abort", onAbort);
            resolve(res);
          },
          (err) => {
            signal.removeEventListener("abort", onAbort);
            reject(err);
          },
        );
      });
    } else {
      results = await allPromise;
    }

    const out = new Map<string, ApprovalResolution>();
    for (const r of results) {
      out.set(r.approvalId, r);
      this.approvalPromises.delete(r.approvalId);
      this.completedApprovals.delete(r.approvalId);
    }
    return out;
  }

  /**
   * Emits `dialog.requested` for `ask_user` and suspends until `resolveDialog`
   * is called or `signal` aborts.
   */
  async requestDialog(
    opts: RequestDialogOptions,
    signal?: AbortSignal,
  ): Promise<DialogAnswer> {
    if (signal?.aborted) {
      throw new DOMException("Dialog aborted", "AbortError");
    }

    const dialogId = `dlg-${randomUUID()}`;
    const createdAt = nowIso();
    const dialog: PendingDialog = {
      id: dialogId,
      sessionId: this.sessionId,
      requestId: dialogId,
      title: opts.title?.trim() || "需要您的确认",
      prompt: opts.prompt,
      options: opts.options ?? [],
      allowCustomText: opts.allowCustomText ?? true,
      multiSelect: opts.multiSelect ?? false,
      createdAt,
    };

    return new Promise<DialogAnswer>((resolve, reject) => {
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
        this.pendingDialogs.delete(dialogId);
      };
      const onAbort = () => {
        cleanup();
        reject(new DOMException("Dialog aborted", "AbortError"));
      };

      this.pendingDialogs.set(dialogId, {
        dialog,
        resolve: (ans) => {
          cleanup();
          resolve(ans);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });

      signal?.addEventListener("abort", onAbort, { once: true });

      this.emitEvent({
        type: "dialog.requested",
        sessionId: this.sessionId,
        timestamp: createdAt,
        dialog,
      });
    });
  }

  resolveDialog(dialogId: string, answer: DialogAnswer): boolean {
    const waiter = this.pendingDialogs.get(dialogId);
    if (!waiter) {
      return false;
    }
    waiter.resolve(answer);
    return true;
  }

  cancelAll(reason = "Session interrupted"): void {
    const abortErr = new DOMException(reason, "AbortError");
    for (const [id, waiter] of this.pendingApprovals.entries()) {
      this.pendingApprovals.delete(id);
      this.approvalPromises.delete(id);
      waiter.reject(abortErr);
    }
    this.completedApprovals.clear();

    for (const [id, waiter] of this.pendingDialogs.entries()) {
      this.pendingDialogs.delete(id);
      waiter.reject(abortErr);
    }
  }
}

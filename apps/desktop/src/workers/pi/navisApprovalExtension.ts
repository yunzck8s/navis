import { randomUUID } from "node:crypto";
import type {
  AgentSession,
  ExtensionFactory,
  InlineExtension,
  LoadExtensionsResult,
  ResourceLoader,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import {
  normalizeChannelBDecisionAtIpcBoundary,
  validateAndNormalizeChannelBDecisionAtIpcBoundary,
  validateCanonicalChannelBDecision,
  type CanonicalChannelBDecision,
  type ChannelBDecisionAck,
  type ChannelBDecisionAction,
  type ChannelBDecisionInput,
  type ChannelBSystemTermination,
  type ChannelBUserDecision,
  type ChannelBValidationErrorCode,
} from "../../shared/channelBApprovalValidation.js";
import {
  approvalScope,
  canAllowAlways,
  CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS,
  evaluateToolRisk,
  HOST_MEMORY_WRITE_TOOLS,
  INTERNAL_AUTO_ALLOW_MCP_TOOLS,
  isMcpTool,
  isNavisMcpTool,
  isSafeReadOnlyBashCommand,
  normalizePolicyToolName,
  SENSITIVE_PATH_PATTERN,
} from "./toolRiskPolicy.js";
import type {
  ApprovalResolvedOutcome,
  ExternalMcpToolIdentity,
  InputAuditRecord,
  McpToolAnnotations,
  PiPendingApprovalPayload,
  PiWorkerEvent,
  ToolPolicyContext,
  ToolRiskDecision,
} from "./types.js";

export {
  normalizeChannelBDecisionAtIpcBoundary,
  validateAndNormalizeChannelBDecisionAtIpcBoundary,
  validateCanonicalChannelBDecision,
  type CanonicalChannelBDecision,
  type ChannelBDecisionAck,
  type ChannelBDecisionAction,
  type ChannelBDecisionInput,
  type ChannelBSystemTermination,
  type ChannelBUserDecision,
  type ChannelBValidationErrorCode,
};

/* -------------------------------------------------------------------------- */
/*  R19 (P0): Fail-Closed Approval Extension Registration & Reload Guard      */
/* -------------------------------------------------------------------------- */

export const NAVIS_APPROVAL_EXTENSION_NAME = "navis-approval";
export const NAVIS_APPROVAL_EXTENSION_PATH = `<inline:${NAVIS_APPROVAL_EXTENSION_NAME}>`;

export interface ApprovalExtensionInitErrorDetails {
  errors: Array<{ path: string; error: string }>;
  missingExtensions: string[];
  approvalHandlerReady: boolean;
}

export class ApprovalExtensionInitError extends Error {
  readonly code = "APPROVAL_EXTENSION_INIT_FAILED";
  readonly details: ApprovalExtensionInitErrorDetails;

  constructor(message: string, details: ApprovalExtensionInitErrorDetails) {
    super(message);
    this.name = "ApprovalExtensionInitError";
    this.details = details;
  }
}

export interface ApprovalExtensionHandle {
  /** Advance expected generation before each `loader.reload()` / `session.reload()`. */
  beginLoadCycle(): number;
  /** Read the current expected generation for the active load cycle. */
  getCurrentGeneration(): number;
  /** Confirm registration ONLY AFTER `pi.on("tool_call", ...)` completes. */
  markRegistered(generation: number): void;
  isRegistered(expectedGeneration: number): boolean;
}

export function createApprovalExtensionHandle(): ApprovalExtensionHandle {
  let currentGeneration = 0;
  let confirmedGeneration = -1;
  return {
    beginLoadCycle() {
      currentGeneration += 1;
      return currentGeneration;
    },
    getCurrentGeneration() {
      return currentGeneration;
    },
    markRegistered(generation: number) {
      if (generation === currentGeneration && generation > 0) {
        confirmedGeneration = generation;
      }
    },
    isRegistered(expectedGeneration: number) {
      return expectedGeneration > 0 && confirmedGeneration === expectedGeneration;
    },
  };
}

export function assertRequiredNavisExtensionsReady(params: {
  session: Pick<AgentSession, "extensionRunner">;
  extensionsResult: Pick<LoadExtensionsResult, "extensions" | "errors">;
  requiredExtensionNames: readonly string[];
  approvalHandle: ApprovalExtensionHandle;
  expectedGeneration: number;
}): void {
  const {
    session,
    extensionsResult,
    requiredExtensionNames,
    approvalHandle,
    expectedGeneration,
  } = params;
  const requiredPaths = requiredExtensionNames.map((n) => `<inline:${n}>`);

  // 1. Any error from a required or inline extension fails closed immediately.
  const relevantErrors = extensionsResult.errors.filter(
    (e) => requiredPaths.includes(e.path) || e.path.startsWith("<inline:"),
  );

  // 2. Every required extension path must exist in the loaded extensions list.
  const loadedByPath = new Map(
    extensionsResult.extensions.map((ext) => [ext.path, ext]),
  );
  const missingExtensions = requiredPaths.filter((p) => !loadedByPath.has(p));

  // 3. Verify `<inline:navis-approval>` itself registered a `tool_call` handler,
  //    the generation sentinel matches, AND the live `session.extensionRunner` has `tool_call` handlers.
  const approvalExt = loadedByPath.get(NAVIS_APPROVAL_EXTENSION_PATH);
  const extHasToolCall = (approvalExt?.handlers.get("tool_call")?.length ?? 0) > 0;
  const sentinelReady = approvalHandle.isRegistered(expectedGeneration);
  const runnerHasToolCall = session.extensionRunner.hasHandlers("tool_call");
  const approvalHandlerReady =
    extHasToolCall && sentinelReady && runnerHasToolCall;

  if (
    relevantErrors.length > 0 ||
    missingExtensions.length > 0 ||
    !approvalHandlerReady
  ) {
    throw new ApprovalExtensionInitError(
      `Fail-closed abort: Navis approval extension not ready (errors=${relevantErrors.length}, missing=[${missingExtensions.join(",")}], handlerReady=${approvalHandlerReady})`,
      {
        errors: relevantErrors,
        missingExtensions,
        approvalHandlerReady,
      },
    );
  }
}

/**
 * R19 Fail-Closed `session.reload()` wrapper.
 * On ANY failure during reload or readiness verification, disposes the session,
 * runs caller cleanup, and rethrows `ApprovalExtensionInitError` (0 turns, 0 executions).
 */
export async function safeReloadSessionWithApprovalGuard(params: {
  session: Pick<AgentSession, "reload" | "dispose" | "extensionRunner">;
  resourceLoader: Pick<ResourceLoader, "getExtensions">;
  requiredExtensionNames: readonly string[];
  approvalHandle: ApprovalExtensionHandle;
  onCleanup?: () => Promise<void> | void;
}): Promise<void> {
  const expectedGeneration = params.approvalHandle.beginLoadCycle();
  try {
    await params.session.reload();
    assertRequiredNavisExtensionsReady({
      session: params.session,
      extensionsResult: params.resourceLoader.getExtensions(),
      requiredExtensionNames: params.requiredExtensionNames,
      approvalHandle: params.approvalHandle,
      expectedGeneration,
    });
  } catch (err) {
    try {
      params.session.dispose();
    } catch {
      // Ensure cleanup still runs even if dispose throws.
    }
    await params.onCleanup?.();
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/*  Channel B ApprovalWaiter Interface + Concrete In-Memory Implementation    */
/* -------------------------------------------------------------------------- */

export interface ApprovalWaiter {
  openApproval(payload: PiPendingApprovalPayload): void;
  updateApproval(approvalId: string, payload: PiPendingApprovalPayload): void;
  waitNextDecision(
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<ChannelBDecisionInput>;
  closeApproval(approvalId: string): void;
}

interface ActiveApprovalSlot {
  payload: PiPendingApprovalPayload;
  queue: ChannelBDecisionInput[];
  resolver?: (decision: ChannelBDecisionInput) => void;
  closed: boolean;
}

export class InMemoryApprovalWaiter implements ApprovalWaiter {
  private readonly slots = new Map<string, ActiveApprovalSlot>();
  private readonly onOpened?: (payload: PiPendingApprovalPayload) => void;

  constructor(opts?: {
    onOpened?: (payload: PiPendingApprovalPayload) => void;
  }) {
    this.onOpened = opts?.onOpened;
  }

  getPending(approvalId: string): PiPendingApprovalPayload | undefined {
    const slot = this.slots.get(approvalId);
    return slot && !slot.closed ? structuredClone(slot.payload) : undefined;
  }

  listPending(): PiPendingApprovalPayload[] {
    const out: PiPendingApprovalPayload[] = [];
    for (const slot of this.slots.values()) {
      if (!slot.closed) {
        out.push(structuredClone(slot.payload));
      }
    }
    return out;
  }

  openApproval(payload: PiPendingApprovalPayload): void {
    this.slots.set(payload.id, {
      payload: structuredClone(payload),
      queue: [],
      closed: false,
    });
    this.onOpened?.(structuredClone(payload));
  }

  updateApproval(approvalId: string, payload: PiPendingApprovalPayload): void {
    const slot = this.slots.get(approvalId);
    if (!slot || slot.closed) return;
    slot.payload = structuredClone(payload);
  }

  /**
   * Deliver a user or system decision into an open approval slot.
   * Returns `already_resolved` if the approval was already closed.
   */
  submitDecision(
    approvalId: string,
    input: ChannelBDecisionInput | Record<string, unknown>,
  ): { accepted: boolean } {
    const slot = this.slots.get(approvalId);
    const ackDecision =
      input &&
      typeof input === "object" &&
      typeof (input as { ackDecision?: unknown }).ackDecision === "function"
        ? ((input as { ackDecision: ChannelBDecisionAck }).ackDecision)
        : undefined;

    if (!slot || slot.closed) {
      ackDecision?.({
        ok: false,
        errorCode: "already_resolved",
        message: `审批 ${approvalId} 已终结，忽略重复提交。`,
      });
      return { accepted: false };
    }

    const decision = input as ChannelBDecisionInput;
    if (slot.resolver) {
      const resolve = slot.resolver;
      slot.resolver = undefined;
      resolve(decision);
    } else {
      slot.queue.push(decision);
    }
    return { accepted: true };
  }

  cancelAll(reason = "Cancelled by stop"): void {
    for (const [approvalId, slot] of this.slots.entries()) {
      if (slot.closed) continue;
      this.submitDecision(approvalId, {
        approvalId,
        cancelled: true,
        reason,
      });
    }
  }

  waitNextDecision(
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<ChannelBDecisionInput> {
    const slot = this.slots.get(approvalId);
    if (!slot || slot.closed) {
      return Promise.resolve({
        approvalId,
        cancelled: true,
        reason: "Approval slot already closed",
      });
    }
    if (slot.queue.length > 0) {
      return Promise.resolve(slot.queue.shift()!);
    }
    if (signal?.aborted) {
      return Promise.resolve({
        approvalId,
        cancelled: true,
        reason: "Aborted by signal",
      });
    }
    return new Promise<ChannelBDecisionInput>((resolve) => {
      let settled = false;
      const finish = (decision: ChannelBDecisionInput) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve(decision);
      };
      const onAbort = () => {
        if (slot.resolver === finish) {
          slot.resolver = undefined;
        }
        finish({
          approvalId,
          cancelled: true,
          reason: "Aborted by signal",
        });
      };
      slot.resolver = finish;
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  closeApproval(approvalId: string): void {
    const slot = this.slots.get(approvalId);
    if (!slot) return;
    slot.closed = true;
    slot.resolver = undefined;
    slot.queue.length = 0;
    this.slots.delete(approvalId);
  }
}

/* -------------------------------------------------------------------------- */
/*  Navis Approval Extension (R19 + R06 + R03 external MCP + R05)             */
/* -------------------------------------------------------------------------- */

const RISK_RANK: Record<ToolRiskDecision["riskLevel"], number> = {
  low: 0,
  medium: 1,
  high: 2,
  destructive: 3,
};

export interface NavisApprovalExtensionDeps {
  sessionId: string;
  readOnlySession: boolean;
  subagentTaskId?: string;
  approvalHandle: ApprovalExtensionHandle;
  getExpectedLoadGeneration: () => number;
  /** R03: Keyed strictly by `${serverId}:${rawToolName}` (NEVER bare `.has(toolName)`). */
  trustedReadOnlyExternalMcpTools: ReadonlySet<string>;
  /** R03: Resolves registered `{ serverId, rawToolName }` metadata for external MCP tools. */
  getExternalMcpToolIdentity?: (
    qualifiedName: string,
  ) => ExternalMcpToolIdentity | undefined;
  /** R11 / R23 Gate 3: immediately blocks tool execution when attempt is cancelled. */
  isAttemptCancelled?: () => boolean;
  getPolicyContext: (annotations?: McpToolAnnotations) => ToolPolicyContext;
  getToolAnnotations: (toolName: string) => McpToolAnnotations | undefined;
  validateToolInputSchema: (
    toolName: string,
    candidate: unknown,
  ) =>
    | { ok: true; value: Record<string, unknown> }
    | { ok: false; errors: string[] };
  validateToolPolicyBounds: (
    toolName: string,
    candidate: Record<string, unknown>,
  ) => { ok: true } | { ok: false; reason: string };
  approvalWaiter: ApprovalWaiter;
  alwaysAllowedTools: Set<string>;
  deniedToolCallIds: Set<string>;
  emitEvent: (ev: PiWorkerEvent) => void;
  onInputMutated?: (record: InputAuditRecord) => void;
}

function mutateEventInputInPlace(
  target: Record<string, unknown>,
  updated: Record<string, unknown>,
): void {
  for (const key of Object.keys(target)) {
    if (!(key in updated)) {
      delete target[key];
    }
  }
  Object.assign(target, updated);
}

function synthesizePiDiffPreview(
  toolName: string,
  input: Record<string, unknown>,
  explicitDiff?: string,
): string | undefined {
  if (explicitDiff) return explicitDiff;
  if (normalizePolicyToolName(toolName) === "edit" && Array.isArray(input.edits)) {
    const hunks: string[] = [];
    for (const item of input.edits.slice(0, 6)) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const oldText = String(obj.oldText ?? "");
      const newText = String(obj.newText ?? "");
      const minus = oldText
        .split(/\r?\n/)
        .slice(0, 12)
        .map((l) => `- ${l}`);
      const plus = newText
        .split(/\r?\n/)
        .slice(0, 12)
        .map((l) => `+ ${l}`);
      hunks.push([...minus, ...plus].join("\n"));
    }
    if (hunks.length > 0) return hunks.join("\n---\n").slice(0, 1600);
  }
  return undefined;
}

function requiresEditReconfirmation(
  toolName: string,
  originalDecision: ToolRiskDecision,
  originalInput: Record<string, unknown>,
  recomputedDecision: ToolRiskDecision,
  editedInput: Record<string, unknown>,
): boolean {
  if (
    RISK_RANK[recomputedDecision.riskLevel] >
    RISK_RANK[originalDecision.riskLevel]
  ) {
    return true;
  }
  if (recomputedDecision.targetPath !== originalDecision.targetPath) {
    return true;
  }
  if (
    recomputedDecision.reason &&
    recomputedDecision.reason !== originalDecision.reason
  ) {
    return true;
  }
  if (
    normalizePolicyToolName(toolName) === "webfetch" &&
    approvalScope(toolName, editedInput) !==
      approvalScope(toolName, originalInput)
  ) {
    return true;
  }
  return false;
}

function isSystemTermination(
  resolution: ChannelBDecisionInput,
): resolution is ChannelBSystemTermination {
  return (
    ("cancelled" in resolution && resolution.cancelled === true) ||
    ("timedOut" in resolution && resolution.timedOut === true)
  );
}

export function createNavisApprovalExtension(
  deps: NavisApprovalExtensionDeps,
): InlineExtension {
  const factory: ExtensionFactory = (pi) => {
    pi.on(
      "tool_call",
      async (
        event: ToolCallEvent,
        ctx,
      ): Promise<ToolCallEventResult | void> => {
        const toolName = event.toolName;
        const canonical = normalizePolicyToolName(toolName);
        const inputObj = (event.input ?? {}) as Record<string, unknown>;

        // Gate -1 (R11 / R23): Block immediately if attempt is cancelled or signal aborted.
        if (ctx.signal?.aborted || deps.isAttemptCancelled?.()) {
          return {
            block: true,
            reason: `当前尝试已取消，阻断工具执行：${toolName}`,
          };
        }

        // Gate 0 (R03): Read-only session defense-in-depth (zero approval prompts).
        if (deps.readOnlySession) {
          if (
            canonical === "write" ||
            canonical === "edit" ||
            canonical === "task" ||
            canonical === "ask_user" ||
            HOST_MEMORY_WRITE_TOOLS.has(toolName)
          ) {
            return {
              block: true,
              reason: `只读会话禁止调用工具：${toolName}`,
            };
          }
          if (canonical === "bash") {
            const cmd = typeof inputObj.command === "string" ? inputObj.command : "";
            if (!isSafeReadOnlyBashCommand(cmd)) {
              return {
                block: true,
                reason: `只读会话硬拒绝非只读命令：${cmd}`,
              };
            }
          }
          const targetPath =
            typeof inputObj.path === "string"
              ? inputObj.path
              : typeof inputObj.file_path === "string"
                ? inputObj.file_path
                : undefined;
          if (targetPath && SENSITIVE_PATH_PATTERN.test(targetPath)) {
            return {
              block: true,
              reason: `只读会话禁止读取敏感路径：${targetPath}`,
            };
          }
          // R03: External MCP read-only allowlist MUST look up registered `{ serverId, rawToolName }`
          // as `${serverId}:${rawToolName}` — NEVER bare `.has(toolName)` and NEVER trust `readOnlyHint`!
          if (
            isMcpTool(toolName) &&
            !isNavisMcpTool(toolName) &&
            !INTERNAL_AUTO_ALLOW_MCP_TOOLS.has(toolName)
          ) {
            const identity = deps.getExternalMcpToolIdentity?.(toolName);
            const serverId = identity?.serverId?.trim();
            const rawToolName = identity?.rawToolName?.trim();
            const allowlistKey =
              serverId && rawToolName ? `${serverId}:${rawToolName}` : null;
            if (
              !allowlistKey ||
              !deps.trustedReadOnlyExternalMcpTools.has(allowlistKey)
            ) {
              return {
                block: true,
                reason: `只读会话拒绝未列入可信只读白名单的外部 MCP 工具：${toolName}${allowlistKey ? ` (${allowlistKey})` : " (缺少 serverId:rawToolName 元数据映射)"}`,
              };
            }
          }
        }

        // Gate 1 (Channel A): ops-daemon /mcp tools are exclusively gated by Go ApprovalGate.
        if (isNavisMcpTool(toolName)) {
          return undefined;
        }

        // Gate 2 (Channel C): self-gated host / orchestration tools.
        if (
          INTERNAL_AUTO_ALLOW_MCP_TOOLS.has(toolName) ||
          CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS.has(toolName) ||
          HOST_MEMORY_WRITE_TOOLS.has(toolName) ||
          canonical === "task"
        ) {
          return undefined;
        }

        // Gate 3 (Channel B): evaluate risk using shared `normalizePolicyToolName`.
        const annotations = deps.getToolAnnotations(toolName);
        const policyCtx = deps.getPolicyContext(annotations);
        const decision = evaluateToolRisk(toolName, inputObj, policyCtx);

        if (decision.blocked) {
          return { block: true, reason: decision.reason };
        }
        if (!decision.needsApproval) {
          return undefined;
        }

        // R03 fallback: read-only sessions NEVER emit interactive approval cards.
        if (deps.readOnlySession) {
          return {
            block: true,
            reason: `只读会话禁止触发交互审批操作（${toolName}）：${decision.reason ?? "需写/高危权限"}`,
          };
        }

        // Gate 4 (R06 + Round 5): Versioned Channel B approval loop using shared runtime validator!
        const originalInput = structuredClone(inputObj);
        const approvalId = `apr-${randomUUID().slice(0, 12)}`;
        let revision = 1;
        let confirmToken = randomUUID();
        let currentInput = structuredClone(inputObj);
        let currentDecision = decision;
        let isReconfirmation = false;
        let resolvedEmitted = false;

        const emitResolvedOnce = (
          outcome: ApprovalResolvedOutcome,
          extra?: {
            reason?: string;
            edited?: boolean;
            editedInput?: Record<string, unknown>;
          },
        ) => {
          if (resolvedEmitted) return;
          resolvedEmitted = true;
          deps.emitEvent({
            type: "approval.resolved",
            sessionId: deps.sessionId,
            timestamp: new Date().toISOString(),
            approvalId,
            toolCallId: event.toolCallId,
            outcome,
            ...(extra?.reason ? { reason: extra.reason } : {}),
            ...(extra?.edited
              ? { edited: true, originalInput, editedInput: extra.editedInput }
              : {}),
          });
        };

        const emitUpdated = (
          status: "validation_error" | "reconfirm_required",
          validationError?: string,
        ) => {
          const diffPreview = synthesizePiDiffPreview(
            toolName,
            currentInput,
            currentDecision.diffPreview,
          );
          deps.emitEvent({
            type: "approval.updated",
            sessionId: deps.sessionId,
            timestamp: new Date().toISOString(),
            approvalId,
            toolCallId: event.toolCallId,
            revision,
            confirmToken,
            status,
            ...(validationError ? { validationError } : {}),
            riskLevel: currentDecision.riskLevel,
            riskReason: currentDecision.reason,
            title: deps.subagentTaskId
              ? `[子任务] ${currentDecision.title}`
              : isReconfirmation
                ? `[风险变更二次确认] ${currentDecision.title}`
                : currentDecision.title,
            summary: currentDecision.summary,
            input: structuredClone(currentInput),
            ...(isReconfirmation ? { originalInput } : {}),
            ...(diffPreview ? { diffPreview } : {}),
            editableInput: true,
            requiresReconfirmation: isReconfirmation,
          });
        };

        const buildPendingPayload = (): PiPendingApprovalPayload => {
          const diffPreview = synthesizePiDiffPreview(
            toolName,
            currentInput,
            currentDecision.diffPreview,
          );
          return {
            id: approvalId,
            sessionId: deps.sessionId,
            requestId: approvalId,
            toolCallId: event.toolCallId,
            revision,
            confirmToken,
            kind: currentDecision.kind,
            editableInput: true,
            requiresReconfirmation: isReconfirmation,
            toolName,
            title: deps.subagentTaskId
              ? `[子任务] ${currentDecision.title}`
              : isReconfirmation
                ? `[风险变更二次确认] ${currentDecision.title}`
                : currentDecision.title,
            summary: currentDecision.summary,
            riskReason: currentDecision.reason,
            input: structuredClone(currentInput),
            ...(isReconfirmation ? { originalInput } : {}),
            ...(diffPreview ? { diffPreview } : {}),
            riskLevel: currentDecision.riskLevel,
            ...(currentDecision.targetPath
              ? { targetPath: currentDecision.targetPath }
              : {}),
            createdAt: new Date().toISOString(),
          };
        };

        deps.approvalWaiter.openApproval(buildPendingPayload());

        while (true) {
          const resolution = await deps.approvalWaiter.waitNextDecision(
            approvalId,
            ctx.signal,
          );

          // 4a. System non-user termination (Stop cancellation / timeout).
          if (isSystemTermination(resolution)) {
            const outcome: ApprovalResolvedOutcome = resolution.cancelled
              ? "cancelled"
              : "timed_out";
            deps.approvalWaiter.closeApproval(approvalId);
            emitResolvedOnce(outcome, { reason: resolution.reason });
            return {
              block: true,
              reason: `操作未获批准（${outcome}）${toolName}。`,
            };
          }

          const ackDecision = resolution.ackDecision;

          // 4b. R06 + Round 5: Reuse the EXACT shared runtime validator from `src/shared/channelBApprovalValidation.ts`!
          const validation = validateCanonicalChannelBDecision(resolution, {
            expectedApprovalId: approvalId,
            expectedRevision: revision,
            expectedConfirmToken: confirmToken,
            isReconfirmation,
          });

          if (!validation.ok) {
            ackDecision?.({
              ok: false,
              errorCode: validation.errorCode,
              message: validation.message,
            });
            const keepReconfirmStatus =
              isReconfirmation &&
              (validation.errorCode === "stale_revision" ||
                validation.errorCode === "reconfirm_required");
            emitUpdated(
              keepReconfirmStatus ? "reconfirm_required" : "validation_error",
              keepReconfirmStatus ? undefined : validation.message,
            );
            continue;
          }

          const canonicalDecision = validation.value;

          // 4c. Terminal reject
          if (canonicalDecision.action === "reject") {
            const rejectReason = canonicalDecision.reason;
            deps.approvalWaiter.closeApproval(approvalId);
            ackDecision?.({ ok: true });
            emitResolvedOnce("rejected", { reason: rejectReason });
            deps.deniedToolCallIds.add(event.toolCallId);
            return {
              block: true,
              reason: rejectReason?.trim()
                ? `用户拒绝执行 ${toolName}：${rejectReason.trim()}`
                : `用户未批准执行 ${toolName}（rejected）。请尊重决定，不要重复尝试同一操作。`,
            };
          }

          // 4d. Terminal approve / reconfirm
          if (
            canonicalDecision.action === "approve" ||
            canonicalDecision.action === "reconfirm"
          ) {
            deps.approvalWaiter.closeApproval(approvalId);
            ackDecision?.({ ok: true });
            emitResolvedOnce("approved", {
              edited: isReconfirmation,
              ...(isReconfirmation ? { editedInput: currentInput } : {}),
            });

            if (
              !isReconfirmation &&
              canonicalDecision.action === "approve" &&
              canonicalDecision.decision === "allow_always" &&
              canAllowAlways(currentDecision.riskLevel)
            ) {
              deps.alwaysAllowedTools.add(approvalScope(toolName, currentInput));
            }

            if (isReconfirmation) {
              mutateEventInputInPlace(inputObj, currentInput);
              deps.onInputMutated?.({
                approvalId,
                toolCallId: event.toolCallId,
                toolName,
                originalInput,
                editedInput: currentInput,
                reconfirmed: true,
                finalRevision: revision,
              });
            }
            return undefined;
          }

          // 4e. edit_and_approve -> Step 1: Schema validation
          const schemaCheck = deps.validateToolInputSchema(
            toolName,
            canonicalDecision.updatedInput,
          );
          if (!schemaCheck.ok) {
            const msg = `修改后的参数不符合工具 Schema：${schemaCheck.errors.join("; ")}`;
            ackDecision?.({
              ok: false,
              errorCode: "validation_error",
              message: msg,
            });
            emitUpdated("validation_error", msg);
            continue;
          }
          const validatedInput = schemaCheck.value;

          // Step 2: Policy bounds check + fresh risk evaluation
          const boundsCheck = deps.validateToolPolicyBounds(
            toolName,
            validatedInput,
          );
          if (!boundsCheck.ok) {
            const msg = `修改后的参数违反安全策略边界：${boundsCheck.reason}`;
            ackDecision?.({
              ok: false,
              errorCode: "validation_error",
              message: msg,
            });
            emitUpdated("validation_error", msg);
            continue;
          }
          const recomputedDecision = evaluateToolRisk(toolName, validatedInput, {
            ...policyCtx,
            alwaysAllowedTools: undefined,
          });
          if (recomputedDecision.blocked) {
            const msg = recomputedDecision.reason ?? "修改后的参数违反安全策略";
            ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
            emitUpdated("validation_error", msg);
            continue;
          }

          // Step 3: Risk escalation / target change -> revision++, rotate confirmToken, reconfirm_required!
          if (
            requiresEditReconfirmation(
              toolName,
              decision,
              originalInput,
              recomputedDecision,
              validatedInput,
            )
          ) {
            revision += 1;
            confirmToken = randomUUID();
            currentInput = structuredClone(validatedInput);
            currentDecision = recomputedDecision;
            isReconfirmation = true;
            deps.approvalWaiter.updateApproval(approvalId, buildPendingPayload());
            ackDecision?.({ ok: true });
            emitUpdated("reconfirm_required");
            continue;
          }

          // Step 4 & 5: Non-escalating edit -> single approval.resolved, mutate in place, audit, never allow_always
          deps.approvalWaiter.closeApproval(approvalId);
          ackDecision?.({ ok: true });
          emitResolvedOnce("approved", {
            edited: true,
            editedInput: validatedInput,
          });
          mutateEventInputInPlace(inputObj, validatedInput);
          deps.onInputMutated?.({
            approvalId,
            toolCallId: event.toolCallId,
            toolName,
            originalInput,
            editedInput: validatedInput,
            reconfirmed: false,
            finalRevision: revision,
          });
          return undefined;
        }
      },
    );

    // R19: Mark registered ONLY AFTER `pi.on("tool_call", ...)` completes!
    deps.approvalHandle.markRegistered(deps.getExpectedLoadGeneration());
  };

  return {
    name: NAVIS_APPROVAL_EXTENSION_NAME,
    factory,
  };
}

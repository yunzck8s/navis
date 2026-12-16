import { randomUUID } from "node:crypto";
import type {
  AgentModelConfig,
  CoworkEvent,
  SubagentModelSelection,
  SubagentRole,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";
import { isStepCount, type ModelMessage, streamText, type ToolSet } from "ai";
import type { LeasedModelEndpoint } from "../workerMessages.js";
import {
  applyUpdatedToolCallInput,
  createStreamToolApproval,
  type SessionApprovalGate,
} from "./approvalGate.js";
import { createBuiltinTools } from "./builtinTools.js";
import type { McpToolAggregator } from "./mcpToolAggregator.js";
import {
  buildSystemMessage,
  type ModelBindingFactory,
  resolveModelBinding,
} from "./providerFactory.js";
import { evaluateToolRisk, type ToolPolicyContext } from "./toolRiskPolicy.js";
import type {
  AgentHostBridge,
  ExecutionBackend,
  SubagentRunRequest,
  SubagentRunResult,
} from "./types.js";

export const MAX_CONCURRENT_SUBAGENTS = 4;
export const MAX_SUBAGENT_STEPS = 25;

export const READ_ONLY_SUBAGENT_ROLES = new Set<SubagentRole>([
  "Explore",
  "Plan",
  "Review",
]);

interface ActiveSubagentEntry {
  taskId: string;
  role: SubagentRole;
  abortController: AbortController;
  startedAt: number;
}

export interface SubagentOrchestratorOptions {
  sessionId: string;
  bridge: AgentHostBridge;
  getBackend: () => ExecutionBackend;
  getMcpAggregator: () => McpToolAggregator;
  getMainEndpoint: () => LeasedModelEndpoint;
  getMainThinking: () => {
    thinkingEnabled: boolean;
    thinkingEffort: ThinkingEffortLevel;
  };
  getAgentModelConfig: () => AgentModelConfig;
  getBaseSystemPrompt: () => string;
  getPolicyContext: () => ToolPolicyContext;
  approvalGate?: SessionApprovalGate;
  resumingApprovedToolCallIds?: Set<string>;
  modelFactory?: ModelBindingFactory;
  maxConcurrent?: number;
  maxSteps?: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function summarizeToolArg(input: unknown): string | undefined {
  if (!input || typeof input !== "object") {
    return undefined;
  }
  const obj = input as Record<string, unknown>;
  for (const key of ["file_path", "path", "pattern", "command", "query", "url"]) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim().slice(0, 120);
    }
  }
  return undefined;
}

export function resolveRoleSelection(
  role: SubagentRole,
  config: AgentModelConfig,
): SubagentModelSelection {
  if (config.enableRoleOverrides && config.roleOverrides?.[role]) {
    return config.roleOverrides[role]!;
  }
  return config.subagentDefault ?? { followMain: true };
}

function buildSubagentSystemPrompt(
  role: SubagentRole,
  baseSystemPrompt: string,
  readOnly: boolean,
): string {
  const roleGuidance = readOnly
    ? `You are a specialized ${role} subagent running in strictly READ-ONLY mode. Inspect files and gather evidence thoroughly, then return a concise, actionable summary to the parent agent. Do not attempt to modify files or spawn further subagents.`
    : `You are a specialized ${role} subagent executing a focused subtask. Complete the task accurately and return a concise summary of changes and findings to the parent agent. Do not spawn further subagents.`;

  return [roleGuidance, baseSystemPrompt.trim()].filter(Boolean).join("\n\n");
}

/**
 * Cross-provider subagent orchestrator supporting:
 * - Per-role model routing (`AgentModelConfig`) with dynamic `acquireModelLease`
 *   for cross-provider endpoints (zero raw API keys in Worker).
 * - Strict read-only tool convergence for `Explore` / `Plan` / `Review` roles.
 * - Max recursion depth 1 (`Task` / `stop_task` omitted from all subagents).
 * - Max concurrency limit (default 4) with clean AbortSignal-aware queueing.
 * - `stop_task` cancellation via parameterless `AbortController.abort()` (AI SDK v6 Pitfall #1).
 * - Full `subagent.started` / `subagent.progress` / `subagent.done` event stream
 *   driving `SubagentTreeCard` & `ParallelSubagentGroup` with zero UI changes.
 */
export class SubagentOrchestrator {
  private readonly opts: SubagentOrchestratorOptions;
  private readonly modelFactory: ModelBindingFactory;
  private readonly maxConcurrent: number;
  private readonly maxSteps: number;
  private readonly activeTasks = new Map<string, ActiveSubagentEntry>();
  private readonly slotWaiters: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }> = [];
  private activeSlotCount = 0;
  private peakConcurrencyCount = 0;

  constructor(opts: SubagentOrchestratorOptions) {
    this.opts = opts;
    this.modelFactory = opts.modelFactory ?? resolveModelBinding;
    this.maxConcurrent = Math.max(1, opts.maxConcurrent ?? MAX_CONCURRENT_SUBAGENTS);
    this.maxSteps = Math.max(1, opts.maxSteps ?? MAX_SUBAGENT_STEPS);
  }

  get activeCount(): number {
    return this.activeSlotCount;
  }

  get peakConcurrency(): number {
    return this.peakConcurrencyCount;
  }

  listActiveTaskIds(): string[] {
    return Array.from(this.activeTasks.keys());
  }

  private emit(event: CoworkEvent): void {
    this.opts.bridge.emitEvent(event);
  }

  private async acquireSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new DOMException("Subagent aborted before start", "AbortError");
    }
    if (this.activeSlotCount < this.maxConcurrent) {
      this.activeSlotCount += 1;
      if (this.activeSlotCount > this.peakConcurrencyCount) {
        this.peakConcurrencyCount = this.activeSlotCount;
      }
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const waiter: {
        resolve: () => void;
        reject: (err: Error) => void;
        signal?: AbortSignal;
        onAbort?: () => void;
      } = { resolve, reject, signal };

      if (signal) {
        waiter.onAbort = () => {
          const idx = this.slotWaiters.indexOf(waiter);
          if (idx >= 0) {
            this.slotWaiters.splice(idx, 1);
          }
          reject(new DOMException("Subagent aborted while queued", "AbortError"));
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.slotWaiters.push(waiter);
    });
  }

  private releaseSlot(): void {
    const next = this.slotWaiters.shift();
    if (next) {
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener("abort", next.onAbort);
      }
      next.resolve();
      return;
    }
    this.activeSlotCount = Math.max(0, this.activeSlotCount - 1);
  }

  private async resolveSubagentEndpoint(
    role: SubagentRole,
  ): Promise<{
    endpoint: LeasedModelEndpoint;
    thinkingEnabled: boolean;
    thinkingEffort: ThinkingEffortLevel;
  }> {
    const mainEndpoint = this.opts.getMainEndpoint();
    const mainThinking = this.opts.getMainThinking();
    const config = this.opts.getAgentModelConfig();
    const selection = resolveRoleSelection(role, config);

    const effectiveEffort: ThinkingEffortLevel =
      selection.effort ?? mainThinking.thinkingEffort;
    const thinkingEnabled =
      effectiveEffort !== "off" &&
      (selection.effort !== undefined ? true : mainThinking.thinkingEnabled);

    if (selection.followMain || !selection.profileId) {
      return {
        endpoint: selection.modelId
          ? { ...mainEndpoint, model: selection.modelId }
          : mainEndpoint,
        thinkingEnabled,
        thinkingEffort: effectiveEffort,
      };
    }

    if (selection.profileId === mainEndpoint.profileId) {
      return {
        endpoint: selection.modelId
          ? { ...mainEndpoint, model: selection.modelId }
          : mainEndpoint,
        thinkingEnabled,
        thinkingEffort: effectiveEffort,
      };
    }

    // Cross-provider subagent: acquire an independent 256-bit Lease Token via Main
    const leased = await this.opts.bridge.acquireModelLease(
      this.opts.sessionId,
      selection.profileId,
      selection.modelId,
    );
    return {
      endpoint: leased,
      thinkingEnabled,
      thinkingEffort: effectiveEffort,
    };
  }

  private buildSubagentTools(
    readOnly: boolean,
    resumingApprovedToolCallIds: ReadonlySet<string>,
  ): ToolSet {
    const builtin = createBuiltinTools({
      backend: this.opts.getBackend(),
      getPolicyContext: () => {
        const parentCtx = this.opts.getPolicyContext();
        return {
          // Read-only roles expose strictly read-only tools whose `execute` handlers
          // enforce `SENSITIVE_PATH_PATTERN` and `isSafeReadOnlyBashCommand`;
          // `General` subagents inherit the session permission mode and pause on approvals.
          permissionMode: readOnly ? "bypass" : parentCtx.permissionMode,
          alwaysAllowedTools: parentCtx.alwaysAllowedTools,
          resumingApprovedToolCallIds,
        };
      },
      isSubagent: true,
      readOnlyOnly: readOnly,
    });

    const mcpTools = this.opts.getMcpAggregator().getTools({
      readOnlyOnly: readOnly,
    });

    return {
      ...builtin,
      ...mcpTools,
    };
  }

  async runSubagent(request: SubagentRunRequest): Promise<SubagentRunResult> {
    await this.acquireSlot(request.signal);

    const taskId = `sub-${randomUUID().slice(0, 8)}`;
    const startedAt = Date.now();
    const readOnly = READ_ONLY_SUBAGENT_ROLES.has(request.role);
    const childAc = new AbortController();

    const onParentAbort = () => {
      // Pitfall #1: parameterless abort() so AI SDK v6 recognizes AbortError cleanly
      childAc.abort();
    };
    request.signal?.addEventListener("abort", onParentAbort, { once: true });

    this.activeTasks.set(taskId, {
      taskId,
      role: request.role,
      abortController: childAc,
      startedAt,
    });

    let toolCount = 0;
    let totalTokens = 0;
    let summaryText = "";
    let startedEmitted = false;
    const sharedResumingIds =
      this.opts.resumingApprovedToolCallIds ?? new Set<string>();
    const activeResumingIds = new Set<string>();

    const clearOwnedResumingIds = () => {
      for (const id of activeResumingIds) {
        sharedResumingIds.delete(id);
      }
      activeResumingIds.clear();
    };

    try {
      const resolved = await this.resolveSubagentEndpoint(request.role);
      const binding = this.modelFactory({
        endpoint: resolved.endpoint,
        thinkingEnabled: resolved.thinkingEnabled,
        thinkingEffort: resolved.thinkingEffort,
        sessionId: `${this.opts.sessionId}:${taskId}`,
      });

      this.emit({
        type: "subagent.started",
        sessionId: this.opts.sessionId,
        timestamp: nowIso(),
        taskId,
        title: request.description,
        description: request.description,
        role: request.role,
        model: binding.endpoint.model,
        effort: resolved.thinkingEffort,
        ...(request.parentToolCallId
          ? { parentToolCallId: request.parentToolCallId }
          : {}),
      });
      startedEmitted = true;

      const tools = this.buildSubagentTools(readOnly, sharedResumingIds);
      const systemMsg = buildSystemMessage(
        buildSubagentSystemPrompt(
          request.role,
          this.opts.getBaseSystemPrompt(),
          readOnly,
        ),
        "",
        binding.endpoint,
      );

      const messages: ModelMessage[] = [
        { role: "user", content: request.prompt },
      ];
      let remainingSteps = this.maxSteps;
      let wasAborted = false;
      let streamErr: unknown = null;

      while (!childAc.signal.aborted && remainingSteps > 0) {
        const streamResult = streamText({
          model: binding.model,
          ...(systemMsg ? { instructions: systemMsg } : {}),
          messages: [...messages],
          tools,
          toolApproval: createStreamToolApproval({
            readOnlyOnly: readOnly,
            getPolicyContext: (toolName) => {
              const annotations = this.opts
                .getMcpAggregator()
                .getToolAnnotations(toolName);
              const baseCtx = this.opts.getPolicyContext();
              return {
                ...baseCtx,
                resumingApprovedToolCallIds: sharedResumingIds,
                ...(annotations ? { mcpAnnotations: annotations } : {}),
              };
            },
          }),
          stopWhen: isStepCount(remainingSteps),
          abortSignal: childAc.signal,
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
        });

        const pendingApprovalsInStep: Array<{
          approvalId: string;
          toolCallId: string;
          toolName: string;
          input: Record<string, unknown>;
        }> = [];

        for await (const chunk of streamResult.fullStream) {
          switch (chunk.type) {
            case "text-delta":
              if (chunk.text) {
                summaryText += chunk.text;
              }
              break;
            case "tool-call": {
              toolCount += 1;
              const arg = summarizeToolArg(chunk.input);
              this.emit({
                type: "subagent.progress",
                sessionId: this.opts.sessionId,
                timestamp: nowIso(),
                taskId,
                message: arg ? `${chunk.toolName}: ${arg}` : chunk.toolName,
                tool: chunk.toolName,
                ...(arg ? { arg } : {}),
                stepStatus: "running",
                toolCount,
                tokens: totalTokens,
              });
              break;
            }
            case "tool-approval-request": {
              const tc = chunk.toolCall;
              const inputObj = isPlainObject(tc.input) ? tc.input : {};
              const annotations = this.opts
                .getMcpAggregator()
                .getToolAnnotations(tc.toolName);
              const baseCtx = this.opts.getPolicyContext();
              const riskDecision = evaluateToolRisk(tc.toolName, inputObj, {
                ...baseCtx,
                ...(annotations ? { mcpAnnotations: annotations } : {}),
              });

              if (this.opts.approvalGate) {
                this.opts.approvalGate.registerApproval({
                  approvalId: chunk.approvalId,
                  toolCallId: tc.toolCallId,
                  toolName: tc.toolName,
                  input: inputObj,
                  riskDecision,
                });
                this.emit({
                  type: "subagent.progress",
                  sessionId: this.opts.sessionId,
                  timestamp: nowIso(),
                  taskId,
                  message: `Waiting for approval: ${tc.toolName}`,
                  tool: tc.toolName,
                  stepStatus: "running",
                  toolCount,
                  tokens: totalTokens,
                });
              }

              pendingApprovalsInStep.push({
                approvalId: chunk.approvalId,
                toolCallId: tc.toolCallId,
                toolName: tc.toolName,
                input: inputObj,
              });
              break;
            }
            case "tool-result": {
              this.emit({
                type: "subagent.progress",
                sessionId: this.opts.sessionId,
                timestamp: nowIso(),
                taskId,
                message: `${chunk.toolName} completed`,
                tool: chunk.toolName,
                stepStatus: "done",
                toolCount,
                tokens: totalTokens,
              });
              break;
            }
            case "tool-error": {
              const errText =
                chunk.error instanceof Error
                  ? chunk.error.message
                  : String(chunk.error);
              this.emit({
                type: "subagent.progress",
                sessionId: this.opts.sessionId,
                timestamp: nowIso(),
                taskId,
                message: `${chunk.toolName} error: ${errText}`,
                tool: chunk.toolName,
                stepStatus: "error",
                toolCount,
                tokens: totalTokens,
              });
              break;
            }
            case "tool-output-denied": {
              this.emit({
                type: "subagent.progress",
                sessionId: this.opts.sessionId,
                timestamp: nowIso(),
                taskId,
                message: `${chunk.toolName} denied`,
                tool: chunk.toolName,
                stepStatus: "error",
                toolCount,
                tokens: totalTokens,
              });
              break;
            }
            case "finish-step": {
              const u = chunk.usage;
              if (u) {
                totalTokens += (u.inputTokens ?? 0) + (u.outputTokens ?? 0);
              }
              break;
            }
            case "abort":
              wasAborted = true;
              break;
            case "error":
              streamErr = chunk.error;
              break;
          }
        }

        try {
          const [response, steps] = await Promise.all([
            streamResult.response,
            streamResult.steps,
          ]);
          if (response?.messages?.length) {
            messages.push(...response.messages);
          }
          remainingSteps = Math.max(
            0,
            remainingSteps - Math.max(1, steps.length),
          );
        } catch (respErr) {
          if (!wasAborted && !childAc.signal.aborted && !streamErr) {
            streamErr = respErr;
          }
        }

        clearOwnedResumingIds();

        if (streamErr) {
          throw streamErr;
        }

        if (wasAborted || childAc.signal.aborted) {
          break;
        }

        if (pendingApprovalsInStep.length === 0) {
          break;
        }

        if (!this.opts.approvalGate) {
          const deniedMsg: ModelMessage = {
            role: "tool",
            content: pendingApprovalsInStep.map((item) => ({
              type: "tool-approval-response" as const,
              approvalId: item.approvalId,
              approved: false,
              reason: "Subagent approval gate unavailable",
            })),
          };
          messages.push(deniedMsg);
          continue;
        }

        const resolutions = await this.opts.approvalGate.waitForBatch(
          pendingApprovalsInStep.map((item) => item.approvalId),
          childAc.signal,
        );

        for (const item of pendingApprovalsInStep) {
          const res = resolutions.get(item.approvalId);
          if (res?.approved) {
            sharedResumingIds.add(item.toolCallId);
            activeResumingIds.add(item.toolCallId);
            if (res.updatedInput) {
              applyUpdatedToolCallInput(
                messages,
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
        messages.push(approvalResponseMessage);
      }

      const durationMs = Date.now() - startedAt;
      if (wasAborted || childAc.signal.aborted) {
        const cancelSummary = summaryText.trim()
          ? `${summaryText.trim()}\n[Subagent cancelled]`
          : "Subagent cancelled";
        this.emit({
          type: "subagent.done",
          sessionId: this.opts.sessionId,
          timestamp: nowIso(),
          taskId,
          status: "error",
          summary: cancelSummary,
          durationMs,
          toolCount,
          tokens: totalTokens,
        });
        return {
          taskId,
          status: "error",
          summary: cancelSummary,
          toolCount,
          tokens: totalTokens,
          durationMs,
        };
      }

      const finalSummary = summaryText.trim() || "Subagent completed.";
      this.emit({
        type: "subagent.done",
        sessionId: this.opts.sessionId,
        timestamp: nowIso(),
        taskId,
        status: "done",
        summary: finalSummary,
        durationMs,
        toolCount,
        tokens: totalTokens,
      });

      return {
        taskId,
        status: "done",
        summary: finalSummary,
        toolCount,
        tokens: totalTokens,
        durationMs,
      };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (!startedEmitted) {
        this.emit({
          type: "subagent.started",
          sessionId: this.opts.sessionId,
          timestamp: nowIso(),
          taskId,
          title: request.description,
          description: request.description,
          role: request.role,
          ...(request.parentToolCallId
            ? { parentToolCallId: request.parentToolCallId }
            : {}),
        });
      }
      this.emit({
        type: "subagent.done",
        sessionId: this.opts.sessionId,
        timestamp: nowIso(),
        taskId,
        status: "error",
        summary: errMsg,
        durationMs,
        toolCount,
        tokens: totalTokens,
      });
      return {
        taskId,
        status: "error",
        summary: errMsg,
        toolCount,
        tokens: totalTokens,
        durationMs,
      };
    } finally {
      clearOwnedResumingIds();
      request.signal?.removeEventListener("abort", onParentAbort);
      this.activeTasks.delete(taskId);
      this.releaseSlot();
    }
  }

  /**
   * Cancels a specific running subagent task using parameterless `abort()`
   * to avoid AI SDK v6's string-abort `isAbortError` trap.
   */
  stopTask(taskId: string): { stopped: boolean; taskId: string } {
    const entry = this.activeTasks.get(taskId);
    if (!entry) {
      return { stopped: false, taskId };
    }
    entry.abortController.abort();
    return { stopped: true, taskId };
  }

  /**
   * Cancels all active and queued subagents.
   */
  stopAll(): void {
    for (const entry of this.activeTasks.values()) {
      entry.abortController.abort();
    }
    while (this.slotWaiters.length > 0) {
      const waiter = this.slotWaiters.shift()!;
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener("abort", waiter.onAbort);
      }
      waiter.reject(new DOMException("Subagent orchestrator stopped", "AbortError"));
    }
  }
}

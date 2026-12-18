import { randomUUID } from "node:crypto";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Model, Api, Usage } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type InlineExtension,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { McpClient } from "@earendil-works/pi-mcp";
import type { ExecutionMode, SubagentRole } from "@navis/ipc-contract";
import type { LeasedModelEndpoint } from "../workerMessages.js";
import {
  createAttemptCancelGuardExtension,
  createAttemptCancellationGuard,
  installStreamCancellationGuard,
  type InstalledStreamCancellationGuard,
} from "./attemptCancellationGuard.js";
import {
  assertRequiredNavisExtensionsReady,
  createApprovalExtensionHandle,
  createNavisApprovalExtension,
  NAVIS_APPROVAL_EXTENSION_NAME,
  type ApprovalExtensionHandle,
  type ApprovalWaiter,
} from "./navisApprovalExtension.js";
import {
  createScopedLeaseModelManager,
  KEYLESS_LOCAL_MODEL_SENTINEL,
  type NavisLeaseModelManager,
} from "./piModelBridge.js";
import {
  NAVIS_TOOL_ORIGIN,
  type ExternalMcpToolIdentity,
  type McpToolAnnotations,
  type NavisControlledToolDefinition,
  type NavisToolOrigin,
  type PiWorkerEvent,
  type ToolPolicyContext,
} from "./types.js";

/* -------------------------------------------------------------------------- */
/*  R09: Role Baselines & Actual Registered Tool Verification                 */
/* -------------------------------------------------------------------------- */

const CORE_BACKEND_TOOLS = new Set([
  "read",
  "write",
  "edit",
  "ls",
  "find",
  "grep",
  "bash",
]);

export const READ_ONLY_SUBAGENT_ROLES = new Set<SubagentRole>([
  "Explore",
  "Plan",
  "Review",
]);

export const ROLE_REQUIRED_TOOLS: Record<SubagentRole, readonly string[]> = {
  Explore: ["read", "ls", "find", "grep", "bash"],
  Plan: ["read", "ls", "find", "grep", "bash"],
  Review: ["read", "ls", "find", "grep", "bash"],
  General: ["read", "write", "edit", "ls", "find", "grep", "bash"],
};

export const FORBIDDEN_ALL_SUBAGENTS = [
  "task",
  "stop_task",
  "ask_user",
] as const;

export const FORBIDDEN_READONLY_SUBAGENTS = ["write", "edit"] as const;

export function tagControlledTool(
  def: ToolDefinition,
  origin: NavisToolOrigin,
): NavisControlledToolDefinition {
  return Object.assign(def, { [NAVIS_TOOL_ORIGIN]: origin });
}

/**
 * R09: Strictly verifies the ACTUAL registered `ToolDefinition`s on `childSession`
 * via `childSession.getToolDefinition(name)` (NOT just the caller's input list!).
 * Checks non-empty role baseline, exact active-set match, forbidden tool absence,
 * `[NAVIS_TOOL_ORIGIN]` backend origin match, and exact `execute` reference equality.
 */
export function assertSubagentActiveTools(
  childSession: Pick<AgentSession, "getActiveToolNames" | "getToolDefinition">,
  expectedTools: readonly NavisControlledToolDefinition[],
  role: SubagentRole,
  readOnly: boolean,
  backendMode: ExecutionMode,
  investigationTools?: readonly string[],
): void {
  const requiredTools = investigationTools ?? ROLE_REQUIRED_TOOLS[role];
  if (investigationTools && (!readOnly || investigationTools.length !== expectedTools.length ||
      expectedTools.some(t => !investigationTools.includes(t.name) ||
        (t[NAVIS_TOOL_ORIGIN] !== (t.name.startsWith("mcp__navis__") ? "mcp-navis" : "navis-host"))))) {
    throw new Error("Investigation tool grant mismatch");
  }
  if (!requiredTools || requiredTools.length === 0) {
    throw new Error(
      `Unknown or empty required tool baseline for subagent role "${String(role)}"`,
    );
  }
  if (expectedTools.length === 0) {
    throw new Error(
      `Subagent expected tool list must not be empty for role "${role}"`,
    );
  }

  const actualNames = new Set(childSession.getActiveToolNames());
  if (actualNames.size === 0) {
    throw new Error(`Subagent active tool set is empty for role "${role}"`);
  }

  const expectedByName = new Map<string, NavisControlledToolDefinition>();
  for (const def of expectedTools) {
    if (expectedByName.has(def.name)) {
      throw new Error(
        `Duplicate expected tool definition "${def.name}" for role "${role}"`,
      );
    }
    expectedByName.set(def.name, def);
  }

  for (const requiredName of requiredTools) {
    if (!expectedByName.has(requiredName) || !actualNames.has(requiredName)) {
      throw new Error(
        `Subagent role "${role}" missing required tool "${requiredName}": actual=[${[...actualNames].join(",")}]`,
      );
    }
  }

  if (
    actualNames.size !== expectedByName.size ||
    [...expectedByName.keys()].some((n) => !actualNames.has(n))
  ) {
    throw new Error(
      `Subagent active tool mismatch: actual=[${[...actualNames].join(",")}] expected=[${[...expectedByName.keys()].join(",")}]`,
    );
  }

  const forbidden: readonly string[] = [
    ...FORBIDDEN_ALL_SUBAGENTS,
    ...(readOnly ? FORBIDDEN_READONLY_SUBAGENTS : []),
  ];
  for (const name of forbidden) {
    if (actualNames.has(name)) {
      throw new Error(
        `Subagent active tools violated role boundary: unexpected "${name}"`,
      );
    }
  }

  for (const name of actualNames) {
    const expectedDef = expectedByName.get(name)!;
    const registeredDef = childSession.getToolDefinition(name) as
      | (ToolDefinition & { [NAVIS_TOOL_ORIGIN]?: unknown })
      | undefined;
    if (!registeredDef) {
      throw new Error(
        `Subagent active tool "${name}" has no registered ToolDefinition in session`,
      );
    }
    const expectedOrigin: NavisToolOrigin = CORE_BACKEND_TOOLS.has(name)
      ? backendMode
      : expectedDef[NAVIS_TOOL_ORIGIN];
    if (registeredDef[NAVIS_TOOL_ORIGIN] !== expectedOrigin) {
      throw new Error(
        `Registered tool "${name}" origin mismatch: expected "${expectedOrigin}", got "${String(registeredDef[NAVIS_TOOL_ORIGIN])}"`,
      );
    }
    if (
      typeof registeredDef.execute !== "function" ||
      registeredDef.execute !== expectedDef.execute
    ) {
      throw new Error(
        `Registered tool "${name}" execute implementation mismatch (possible fallback to host built-in tool)`,
      );
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  R22: Explicit Allowed Success Stop Reasons & Outcome Determination        */
/* -------------------------------------------------------------------------- */

export const ALLOWED_CLEAN_SUCCESS_STOP_REASONS = new Set<string>([
  "stop",
  "end_turn",
  "toolUse",
]);

export class SubagentAbortedBeforeStartError extends Error {
  readonly code = "SUBAGENT_ABORTED_BEFORE_START";
  readonly taskId: string;

  constructor(taskId: string) {
    super(`Subagent ${taskId} aborted during initialization before model turn`);
    this.name = "SubagentAbortedBeforeStartError";
    this.taskId = taskId;
  }
}

export interface SubagentRunRequest {
  role: SubagentRole;
  description: string;
  prompt: string;
  parentToolCallId?: string;
  signal?: AbortSignal;
}

export interface SubagentRunResult {
  taskId: string;
  status: "done" | "truncated" | "stopped" | "error";
  summary: string;
  errorMessage?: string;
  truncated?: boolean;
  incomplete?: boolean;
  stopReason?: string;
  toolCount: number;
  tokens: number;
  costUsd?: number;
  durationMs: number;
}

export interface PendingLeaseRevocationEntry {
  taskScope: string;
  tokens: string[];
  attempts: number;
  lastError: string;
}

export interface ResolvedSubagentRoleEndpoint {
  endpoint: LeasedModelEndpoint;
  mcpEndpoint?: { url: string; token: string };
  thinkingLevel: ThinkingLevel;
  /** Optional hook to configure a native/faux provider or custom auth on the isolated `ModelRuntime`. */
  configureModelRuntime?: (
    manager: NavisLeaseModelManager,
  ) => Promise<Model<Api>> | Model<Api>;
}

export interface PiSubagentOrchestratorConfig {
  sessionId: string;
  rootDir: string;
  backendMode: ExecutionMode;
  ephemeralAgentDir: string;
  maxConcurrent?: number;
  investigation?: { attemptId: string; tools: readonly string[] };
  maxSteps?: number;
  getBaseSystemPrompt: () => string;
  settingsManager?: SettingsManager;
  trustedReadOnlyExternalMcpTools: ReadonlySet<string>;
  getExternalMcpToolIdentity?: (
    qualifiedName: string,
  ) => ExternalMcpToolIdentity | undefined;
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
  parentApprovalWaiter: ApprovalWaiter;
  alwaysAllowedTools: Set<string>;
  deniedToolCallIds: Set<string>;
  emit: (event: PiWorkerEvent) => void;
  recordParentUsage?: (record: {
    kind: string;
    provider: string;
    model: string;
    usage: Usage;
    note: string;
  }) => void;
  resolveRoleEndpoint: (
    role: SubagentRole,
    opts: {
      workspaceSessionId: string;
      taskScope: string;
      readOnly: boolean;
      signal: AbortSignal;
      onLeaseIssued: (token: string) => void;
    },
  ) => Promise<ResolvedSubagentRoleEndpoint>;
  createScopedNavisClient?: (opts: {
    mcpUrl: string;
    mcpLeaseToken: string;
    taskScope: string;
    workspaceSessionId: string;
  }) => Promise<McpClient>;
  buildSubagentToolDefinitions: (opts: {
    role: SubagentRole;
    readOnly: boolean;
    taskScope: string;
    mcpLeaseToken?: string;
    navisMcpClient?: McpClient;
    trustedReadOnlyExternalMcpTools: ReadonlySet<string>;
  }) => NavisControlledToolDefinition[] | Promise<NavisControlledToolDefinition[]>;
  /**
   * Optional override for building the `<inline:navis-approval>` extension (for R19 fault injection tests).
   */
  createApprovalExtension?: (opts: {
    approvalHandle: ApprovalExtensionHandle;
    getExpectedLoadGeneration: () => number;
    readOnly: boolean;
    taskId: string;
    isAttemptCancelled: () => boolean;
  }) => InlineExtension;
  /** R21: Server-side lease revocation hook (must throw on transient failure so retry queue tracks it). */
  revokeTaskScopeLeases: (taskScope: string, tokens: string[]) => Promise<void>;
  onLeaseRevocationFailed?: (info: {
    taskScope: string;
    tokens: string[];
    attempt: number;
    error: string;
  }) => void;
  scheduleLeaseRevocationRetry?: (info: {
    taskScope: string;
    tokens: string[];
    attempts: number;
    error: string;
  }) => void;
  /** Optional hook invoked right after `createAgentSession` & guard installation (for observability in tests). */
  onChildSessionCreated?: (info: {
    taskId: string;
    taskScope: string;
    session: AgentSession;
    modelManager: NavisLeaseModelManager;
    streamGuard: InstalledStreamCancellationGuard;
  }) => void;
  /** Optional lifecycle hook invoked right before `childSession.dispose()` (for R23 cleanup order assertions). */
  onBeforeChildDispose?: (info: {
    taskId: string;
    isStreaming: boolean;
    isIdle: boolean;
  }) => void;
}

function extractAssistantMessageText(
  msg: Pick<AssistantMessage, "content"> | undefined,
): string {
  if (!msg || !Array.isArray(msg.content)) return "";
  return msg.content
    .filter(
      (b): b is { type: "text"; text: string } =>
        b !== null &&
        typeof b === "object" &&
        b.type === "text" &&
        typeof b.text === "string",
    )
    .map((b) => b.text)
    .join("")
    .trim();
}

function summarizeToolArg(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const obj = args as Record<string, unknown>;
  if (typeof obj.path === "string" && obj.path) return obj.path;
  if (typeof obj.file_path === "string" && obj.file_path) return obj.file_path;
  if (typeof obj.command === "string" && obj.command) {
    return obj.command.slice(0, 60);
  }
  if (typeof obj.pattern === "string" && obj.pattern) return obj.pattern;
  return undefined;
}

// All orchestrators of one session share the four slots, including investigations.
type SlotPool = {
  active: number;
  queue: Array<{ resolve: () => void; reject: (err: Error) => void }>;
};
const sessionPools = new Map<string, SlotPool>();

export class PiSubagentOrchestrator {
  private readonly cfg: PiSubagentOrchestratorConfig;
  private readonly maxConcurrent: number;
  private readonly maxSteps: number;
  private readonly activeSessions = new Map<
    string,
    { abort: () => Promise<void>; session?: AgentSession }
  >();
  private readonly stoppedTaskIds = new Set<string>();
  /** R21: Tracked retry queue for failed lease revocations (ZERO silent `.catch(() => undefined)` swallowing!). */
  private readonly pendingLeaseRevocations = new Map<
    string,
    {
      taskScope: string;
      tokens: Set<string>;
      attempts: number;
      lastError: string;
    }
  >();

  constructor(cfg: PiSubagentOrchestratorConfig) {
    this.cfg = cfg;
    this.maxConcurrent = cfg.maxConcurrent ?? 4;
    this.maxSteps = cfg.maxSteps ?? 25;
  }

  getActiveSlotCount(): number {
    return sessionPools.get(this.cfg.sessionId)?.active ?? 0;
  }

  getPendingLeaseRevocations(): PendingLeaseRevocationEntry[] {
    return Array.from(this.pendingLeaseRevocations.values()).map((entry) => ({
      taskScope: entry.taskScope,
      tokens: Array.from(entry.tokens),
      attempts: entry.attempts,
      lastError: entry.lastError,
    }));
  }

  async flushPendingLeaseRevocations(): Promise<void> {
    for (const entry of Array.from(this.pendingLeaseRevocations.values())) {
      await this.revokeTaskScopeWithRetry(
        entry.taskScope,
        Array.from(entry.tokens),
      );
    }
  }

  private async acquireSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new SubagentAbortedBeforeStartError("queued");
    }
    let pool = sessionPools.get(this.cfg.sessionId);
    if (!pool) {
      pool = { active: 0, queue: [] };
      sessionPools.set(this.cfg.sessionId, pool);
    }
    if (pool.active < this.maxConcurrent) {
      pool.active += 1;
      return;
    }
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        resolve: () => {
          signal?.removeEventListener("abort", onAbort);
          pool.active += 1;
          resolve();
        },
        reject: (err: Error) => {
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      };
      const onAbort = () => {
        const idx = pool.queue.indexOf(waiter);
        if (idx >= 0) {
          pool.queue.splice(idx, 1);
        }
        waiter.reject(new SubagentAbortedBeforeStartError("queued"));
      };
      pool.queue.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private releaseSlot(): void {
    const pool = sessionPools.get(this.cfg.sessionId);
    if (!pool) return;
    pool.active--;
    pool.queue.shift()?.resolve();
    if (pool.active === 0) sessionPools.delete(this.cfg.sessionId);
  }

  private async revokeTaskScopeWithRetry(
    taskScope: string,
    tokens: string[],
  ): Promise<void> {
    const maxImmediateAttempts = 2;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxImmediateAttempts; attempt++) {
      try {
        await this.cfg.revokeTaskScopeLeases(taskScope, tokens);
        this.pendingLeaseRevocations.delete(taskScope);
        return;
      } catch (err) {
        lastErr = err;
        const entry = this.pendingLeaseRevocations.get(taskScope) ?? {
          taskScope,
          tokens: new Set<string>(),
          attempts: 0,
          lastError: "",
        };
        for (const t of tokens) entry.tokens.add(t);
        entry.attempts += 1;
        entry.lastError = err instanceof Error ? err.message : String(err);
        this.pendingLeaseRevocations.set(taskScope, entry);
        this.cfg.onLeaseRevocationFailed?.({
          taskScope,
          tokens: Array.from(entry.tokens),
          attempt: entry.attempts,
          error: entry.lastError,
        });
      }
    }
    const pending = this.pendingLeaseRevocations.get(taskScope);
    if (pending) {
      this.cfg.scheduleLeaseRevocationRetry?.({
        taskScope,
        tokens: Array.from(pending.tokens),
        attempts: pending.attempts,
        error: pending.lastError || String(lastErr),
      });
    }
  }

  async runSubagent(req: SubagentRunRequest): Promise<SubagentRunResult> {
    await this.acquireSlot(req.signal);

    // R21: Immediate try/finally right after acquireSlot() so slots NEVER leak!
    let slotAcquired = true;
    const taskId = this.cfg.investigation?.attemptId ?? `sub-${randomUUID().slice(0, 8)}`;
    const readOnly = READ_ONLY_SUBAGENT_ROLES.has(req.role);
    const taskScope = `${this.cfg.sessionId}:${taskId}`;
    const startedAt = Date.now();

    const trackedLeaseTokens = new Set<string>();
    let leaseScopeAllocated = false;
    let childModelManager: NavisLeaseModelManager | undefined;
    let childNavisMcpClient: McpClient | undefined;
    let childSession: AgentSession | undefined;
    let installedStreamGuard: InstalledStreamCancellationGuard | undefined;
    let promptPromise: Promise<void> | undefined;
    let unsub: (() => void) | undefined;
    let startedEmitted = false;
    let terminalEmitted = false;
    let toolCount = 0;
    let totalTokens = 0;
    let totalCostUsd = 0;
    let stepCount = 0;
    let stepLimitReached = false;
    let lastAssistantMessage: AssistantMessage | undefined;
    let lastAssistantText = "";

    // R23: Shared per-attempt cancellation guard across late start, stream entry, tool entry,
    // and unified parent-signal cancellation (single listener, released in `finally`).
    const attemptGuard = createAttemptCancellationGuard({
      parentSignal: req.signal,
      isExternallyCancelled: () => this.stoppedTaskIds.has(taskId),
      onParentAbort: () => {
        void childSession?.abort().catch(() => undefined);
      },
    });

    const recordLeaseToken = (token: string | undefined) => {
      const trimmed = token?.trim();
      if (trimmed && trimmed !== KEYLESS_LOCAL_MODEL_SENTINEL) {
        trackedLeaseTokens.add(trimmed);
      }
    };

    const emitDoneOnce = (
      status: "done" | "truncated" | "stopped" | "error",
      summary: string,
      meta?: { truncated?: boolean; incomplete?: boolean; stopReason?: string },
    ) => {
      if (terminalEmitted || !startedEmitted) return;
      terminalEmitted = true;
      const durationMs = Date.now() - startedAt;
      const costUsd =
        totalCostUsd > 0 ? Number(totalCostUsd.toFixed(6)) : undefined;
      this.cfg.emit({
        type: "subagent.done",
        sessionId: this.cfg.sessionId,
        timestamp: new Date().toISOString(),
        taskId,
        status,
        summary,
        ...(meta?.truncated ? { truncated: true } : {}),
        ...(meta?.incomplete ? { incomplete: true } : {}),
        ...(meta?.stopReason ? { stopReason: meta.stopReason } : {}),
        durationMs,
        toolCount,
        tokens: totalTokens,
        ...(costUsd !== undefined ? { costUsd } : {}),
      });
    };

    const abortChild = async () => {
      attemptGuard.cancel("Subagent cancelled");
      await childSession?.abort().catch(() => undefined);
    };

    const throwIfAborted = () => {
      if (attemptGuard.isCancelled()) {
        throw new SubagentAbortedBeforeStartError(taskId);
      }
    };

    try {
      // R21: Register stop_task handler BEFORE first async init step (parent signal is bound via attemptGuard).
      this.activeSessions.set(taskId, { abort: abortChild });
      throwIfAborted();

      // 1. Resolve role endpoint & leases under taskScope (R03 + R21).
      leaseScopeAllocated = true;
      const resolved = await this.cfg.resolveRoleEndpoint(req.role, {
        workspaceSessionId: this.cfg.sessionId,
        taskScope,
        readOnly,
        signal: attemptGuard.signal,
        onLeaseIssued: (tok) => recordLeaseToken(tok),
      });
      recordLeaseToken(resolved.endpoint.leaseToken);
      recordLeaseToken(resolved.mcpEndpoint?.token);
      throwIfAborted();

      // 2. R20: Dedicated isolated ModelRuntime + InMemoryCredentialStore for this taskScope.
      childModelManager = await createScopedLeaseModelManager(taskScope);
      const model = resolved.configureModelRuntime
        ? await resolved.configureModelRuntime(childModelManager)
        : await childModelManager.upsertLeasedEndpoint(
            resolved.endpoint,
            this.cfg.sessionId,
          );
      throwIfAborted();

      // 3. Dedicated MCP client bound to taskScope lease (R03 + R07).
      if (resolved.mcpEndpoint && this.cfg.createScopedNavisClient) {
        childNavisMcpClient = await this.cfg.createScopedNavisClient({
          mcpUrl: resolved.mcpEndpoint.url,
          mcpLeaseToken: resolved.mcpEndpoint.token,
          taskScope,
          workspaceSessionId: this.cfg.sessionId,
        });
      }
      throwIfAborted();

      // 4. Isolated ResourceLoader with R19 approval handle + R23 cancel guard extension.
      const approvalHandle = createApprovalExtensionHandle();
      const expectedLoadGeneration = approvalHandle.beginLoadCycle();
      const approvalExtension: InlineExtension = this.cfg.createApprovalExtension
        ? this.cfg.createApprovalExtension({
            approvalHandle,
            getExpectedLoadGeneration: () => expectedLoadGeneration,
            readOnly,
            taskId,
            isAttemptCancelled: () => attemptGuard.isCancelled(),
          })
        : createNavisApprovalExtension({
            sessionId: this.cfg.sessionId,
            readOnlySession: readOnly,
            subagentTaskId: taskId,
            approvalHandle,
            getExpectedLoadGeneration: () => expectedLoadGeneration,
            trustedReadOnlyExternalMcpTools:
              this.cfg.trustedReadOnlyExternalMcpTools,
            getExternalMcpToolIdentity: this.cfg.getExternalMcpToolIdentity,
            isAttemptCancelled: () => attemptGuard.isCancelled(),
            getPolicyContext: this.cfg.getPolicyContext,
            getToolAnnotations: this.cfg.getToolAnnotations,
            validateToolInputSchema: this.cfg.validateToolInputSchema,
            validateToolPolicyBounds: this.cfg.validateToolPolicyBounds,
            approvalWaiter: this.cfg.parentApprovalWaiter,
            alwaysAllowedTools: this.cfg.alwaysAllowedTools,
            deniedToolCallIds: this.cfg.deniedToolCallIds,
            emitEvent: this.cfg.emit,
          });

      const childLoader = new DefaultResourceLoader({
        cwd: this.cfg.rootDir,
        agentDir: this.cfg.ephemeralAgentDir,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        disabledBuiltinExtensions: ["mcp", "codemode", "tool-search"],
        systemPrompt: `${this.cfg.getBaseSystemPrompt()}\n\nSubagent Role: ${req.role} (${readOnly ? "read-only" : "full"})`,
        extensionFactories: [
          approvalExtension,
          createAttemptCancelGuardExtension(attemptGuard),
        ],
      });
      await childLoader.reload();
      throwIfAborted();

      // 5. Create real Pi AgentSession with `noTools: "builtin"` + controlled `customTools` (R09 + R20).
      const roleTools = await this.cfg.buildSubagentToolDefinitions({
        role: req.role,
        readOnly,
        taskScope,
        mcpLeaseToken: resolved.mcpEndpoint?.token,
        navisMcpClient: childNavisMcpClient,
        trustedReadOnlyExternalMcpTools:
          this.cfg.trustedReadOnlyExternalMcpTools,
      });

      throwIfAborted();
      const { session, extensionsResult } = await createAgentSession({
        cwd: this.cfg.rootDir,
        agentDir: this.cfg.ephemeralAgentDir,
        modelRuntime: childModelManager.getRuntime(),
        model,
        thinkingLevel: resolved.thinkingLevel,
        noTools: "builtin",
        customTools: roleTools,
        resourceLoader: childLoader,
        sessionManager: SessionManager.inMemory(this.cfg.rootDir),
        settingsManager:
          this.cfg.settingsManager ??
          SettingsManager.inMemory({
            compaction: { enabled: false },
            retry: { enabled: true, maxRetries: 2, baseDelayMs: 10 },
          }),
      });
      childSession = session;

      // R23 Gate 2: Install stream cancellation guard preserving Pi's `sdk.js:289-290` WeakMap identity!
      installedStreamGuard = installStreamCancellationGuard(
        childSession,
        attemptGuard,
      );
      this.activeSessions.set(taskId, {
        session: childSession,
        abort: abortChild,
      });
      this.cfg.onChildSessionCreated?.({
        taskId,
        taskScope,
        session: childSession,
        modelManager: childModelManager,
        streamGuard: installedStreamGuard,
      });
      throwIfAborted();

      // 6. R19 (P0): Fail-Closed approval extension check BEFORE any model turn!
      assertRequiredNavisExtensionsReady({
        session: childSession,
        extensionsResult,
        requiredExtensionNames: [NAVIS_APPROVAL_EXTENSION_NAME],
        approvalHandle,
        expectedGeneration: expectedLoadGeneration,
      });

      // 7. R09: Verify actual registered `getToolDefinition(name)` origin & execute refs!
      assertSubagentActiveTools(
        childSession,
        roleTools,
        req.role,
        readOnly,
        this.cfg.backendMode,
        this.cfg.investigation?.tools,
      );
      throwIfAborted();

      // Chain `agent.finishTurn` for graceful max-steps termination (`{ action: "end" }`).
      const prevFinishTurn = childSession.agent.finishTurn;
      childSession.agent.finishTurn = async (turn, signal) => {
        const prevDecision = prevFinishTurn
          ? await prevFinishTurn(turn, signal)
          : undefined;
        stepCount += 1;
        if (stepCount >= this.maxSteps) {
          stepLimitReached = true;
          return { action: "end" as const };
        }
        return prevDecision === undefined ? undefined : prevDecision;
      };

      // 8. Emit `subagent.started` only AFTER all security checks & abort checks pass.
      startedEmitted = true;
      this.cfg.emit({
        type: "subagent.started",
        sessionId: this.cfg.sessionId,
        timestamp: new Date().toISOString(),
        taskId,
        title: req.description,
        description: req.description,
        role: req.role,
        provider: resolved.endpoint.provider,
        model: resolved.endpoint.model,
        effort: resolved.thinkingLevel,
        ...(req.parentToolCallId
          ? { parentToolCallId: req.parentToolCallId }
          : {}),
      });

      unsub = childSession.subscribe((ev) => {
        if (ev.type === "tool_execution_start") {
          toolCount += 1;
          const arg = summarizeToolArg(ev.args);
          this.cfg.emit({
            type: "subagent.progress",
            sessionId: this.cfg.sessionId,
            timestamp: new Date().toISOString(),
            taskId,
            message: arg ? `${ev.toolName}: ${arg}` : ev.toolName,
            tool: ev.toolName,
            ...(arg ? { arg } : {}),
            stepStatus: "running",
            toolCount,
            tokens: totalTokens,
          });
        } else if (ev.type === "tool_execution_end") {
          this.cfg.emit({
            type: "subagent.progress",
            sessionId: this.cfg.sessionId,
            timestamp: new Date().toISOString(),
            taskId,
            message: ev.isError
              ? `${ev.toolName} error`
              : `${ev.toolName} completed`,
            tool: ev.toolName,
            stepStatus: ev.isError ? "error" : "done",
            toolCount,
            tokens: totalTokens,
          });
        } else if (
          ev.type === "message_end" &&
          ev.message.role === "assistant"
        ) {
          // R22: Always record the latest assistant message of THIS run (never trust getLastAssistantText()).
          lastAssistantMessage = ev.message;
          lastAssistantText = extractAssistantMessageText(ev.message);
          totalTokens += ev.message.usage.totalTokens;
          totalCostUsd += ev.message.usage.cost?.total ?? 0;
          this.cfg.recordParentUsage?.({
            kind: "subagent",
            provider: ev.message.provider,
            model: ev.message.model,
            usage: ev.message.usage,
            note: `${req.role}:${taskId}`,
          });
        }
      });

      throwIfAborted();
      promptPromise = childSession.prompt(req.prompt, {
        expandPromptTemplates: false,
        preflightResult: (res) => {
          // R23 Gate 1: Late `preflightResult("started")` after cancel triggers non-throwing `session.abort()`.
          if (res === "started" && attemptGuard.isCancelled()) {
            attemptGuard.handleLateStart(childSession!);
          }
        },
      });
      await promptPromise;

      // 9. R22: Strict terminal state classification after run settles.
      const wasAborted = attemptGuard.isCancelled();
      const finalStopReason = lastAssistantMessage?.stopReason;
      const durationMs = Date.now() - startedAt;
      const costUsd =
        totalCostUsd > 0 ? Number(totalCostUsd.toFixed(6)) : undefined;

      if (wasAborted || finalStopReason === "aborted") {
        const stopSummary =
          lastAssistantMessage?.errorMessage?.trim() ||
          "Subagent cancelled by user.";
        emitDoneOnce("stopped", stopSummary, { stopReason: "aborted" });
        return {
          taskId,
          status: "stopped",
          summary: stopSummary,
          stopReason: "aborted",
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      if (!lastAssistantMessage) {
        const errMsg =
          "Subagent finished without a valid final assistant message (missing assistant message_end).";
        emitDoneOnce("error", errMsg);
        return {
          taskId,
          status: "error",
          summary: errMsg,
          errorMessage: errMsg,
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      if (finalStopReason === "error") {
        const errMsg =
          lastAssistantMessage.errorMessage?.trim() ||
          "Subagent model request failed (stopReason=error)";
        emitDoneOnce("error", errMsg, { stopReason: "error" });
        return {
          taskId,
          status: "error",
          summary: errMsg,
          errorMessage: errMsg,
          stopReason: "error",
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      if (finalStopReason === "length") {
        if (!lastAssistantText) {
          const errMsg =
            "Subagent output truncated at max token limit with empty content (stopReason=length).";
          emitDoneOnce("error", errMsg, {
            truncated: true,
            incomplete: true,
            stopReason: "length",
          });
          return {
            taskId,
            status: "error",
            summary: errMsg,
            errorMessage: errMsg,
            truncated: true,
            incomplete: true,
            stopReason: "length",
            toolCount,
            tokens: totalTokens,
            ...(costUsd !== undefined ? { costUsd } : {}),
            durationMs,
          };
        }
        const truncatedSummary = `${lastAssistantText}\n\n[注：模型输出因达到最大长度上限被截断 (stopReason=length)，结果未完成]`;
        emitDoneOnce("truncated", truncatedSummary, {
          truncated: true,
          incomplete: true,
          stopReason: "length",
        });
        return {
          taskId,
          status: "truncated",
          summary: truncatedSummary,
          truncated: true,
          incomplete: true,
          stopReason: "length",
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      if (
        !finalStopReason ||
        !ALLOWED_CLEAN_SUCCESS_STOP_REASONS.has(finalStopReason)
      ) {
        const errMsg = `Subagent finished with unexpected stopReason="${String(finalStopReason)}"`;
        emitDoneOnce("error", errMsg, {
          ...(finalStopReason ? { stopReason: finalStopReason } : {}),
        });
        return {
          taskId,
          status: "error",
          summary: errMsg,
          errorMessage: errMsg,
          ...(finalStopReason ? { stopReason: finalStopReason } : {}),
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      if (this.cfg.investigation && (stepLimitReached || !lastAssistantText.trim())) {
        const summary = lastAssistantText || "缺少有效调查结论";
        emitDoneOnce("truncated", summary, {truncated:true,incomplete:true});
        return {taskId,status:"truncated",summary,truncated:true,incomplete:true,toolCount,tokens:totalTokens,costUsd,durationMs};
      }
      const rawSummary = lastAssistantText || "Subagent completed.";
      const summary = stepLimitReached
        ? `${rawSummary}\n\n[注：已达到子任务最大步数上限 (${this.maxSteps})，已提前收敛返回当前结论]`
        : rawSummary;
      emitDoneOnce("done", summary, { stopReason: finalStopReason });
      return {
        taskId,
        status: "done",
        summary,
        stopReason: finalStopReason,
        toolCount,
        tokens: totalTokens,
        ...(costUsd !== undefined ? { costUsd } : {}),
        durationMs,
      };
    } catch (err) {
      const wasAborted =
        err instanceof SubagentAbortedBeforeStartError ||
        attemptGuard.isCancelled();
      const errMsg = err instanceof Error ? err.message : String(err);
      emitDoneOnce(wasAborted ? "stopped" : "error", errMsg);
      throw err;
    } finally {
      // R21 + R23: Await actual run exit BEFORE dispose(), then release leases/MCP/modelRuntime,
      // and ALWAYS release concurrency slot inside an isolated inner `finally`!
      try {
        if (promptPromise) {
          try {
            await promptPromise;
          } catch {
            // Handled in primary try/catch; here we only guarantee the run exited.
          }
        }
        if (childSession) {
          try {
            await childSession.waitForIdle();
          } catch {
            // Do not block teardown.
          }
        }
        unsub?.();
        attemptGuard.dispose();
        this.activeSessions.delete(taskId);
        this.stoppedTaskIds.delete(taskId);

        if (childSession) {
          this.cfg.onBeforeChildDispose?.({
            taskId,
            isStreaming: childSession.isStreaming,
            isIdle: childSession.isIdle,
          });
          try {
            installedStreamGuard?.restore();
          } catch {
            // Ignore restore error during teardown.
          }
          try {
            childSession.dispose();
          } catch {
            // Do not block lease/MCP/slot cleanup.
          }
        }

        if (childNavisMcpClient) {
          try {
            await childNavisMcpClient.close();
          } catch {
            // Do not block lease revocation or slot release.
          }
        }

        if (childModelManager) {
          for (const tok of childModelManager.getIssuedLeaseTokens()) {
            recordLeaseToken(tok);
          }
          try {
            await childModelManager.dispose();
          } catch {
            // Do not block lease revocation or slot release.
          }
        }

        if (leaseScopeAllocated || trackedLeaseTokens.size > 0) {
          await this.revokeTaskScopeWithRetry(
            taskScope,
            Array.from(trackedLeaseTokens),
          );
        }
      } finally {
        attemptGuard.dispose();
        if (slotAcquired) {
          slotAcquired = false;
          this.releaseSlot();
        }
      }
    }
  }

  /** Precisely cancels a running or initializing subagent (including during delayed auth wait). */
  stopTask(taskId: string): { stopped: boolean; taskId: string } {
    this.stoppedTaskIds.add(taskId);
    const entry = this.activeSessions.get(taskId);
    if (!entry) return { stopped: false, taskId };
    void entry.abort();
    return { stopped: true, taskId };
  }
}

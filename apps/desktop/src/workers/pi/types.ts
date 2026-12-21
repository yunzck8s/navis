import type {
  CoworkEvent,
  ExecutionMode,
  FolderMount,
  PermissionMode,
  SubagentRole,
} from "@navis/ipc-contract";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";

export type ApprovalRiskLevel = "low" | "medium" | "high" | "destructive";

/* -------------------------------------------------------------------------- */
/*  Controlled Tool Origin Symbol (R09)                                       */
/* -------------------------------------------------------------------------- */

export const NAVIS_TOOL_ORIGIN = Symbol.for("navis.controlledToolOrigin");

export type NavisToolOrigin =
  | "local"
  | "vm"
  | "navis-host"
  | "mcp-navis"
  | "mcp-internal"
  | "mcp-external";

export type NavisControlledToolDefinition = ToolDefinition & {
  [NAVIS_TOOL_ORIGIN]: NavisToolOrigin;
};

/* -------------------------------------------------------------------------- */
/*  Aligned HostToolBridge VM RPC Types (R01 — matches main/vmClient.ts:669)  */
/* -------------------------------------------------------------------------- */

export interface VmFsReadRpcResult {
  content: string;
  encoding: string;
  sizeBytes: number;
  truncated: boolean;
  isDir: boolean;
  mtimeMs: number;
}

export interface VmFsWriteRpcResult {
  path: string;
  bytesWritten: number;
}

export interface VmExecRpcResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

export interface VmProcEventPayload {
  kind: "stdout" | "stderr" | "exit";
  data?: string;
  exitCode?: number;
}

export interface PiHostToolBridge {
  vmFsRead(
    sessionId: string,
    params: { path: string; offset?: number; maxBytes?: number },
  ): Promise<VmFsReadRpcResult>;
  vmFsWrite(
    sessionId: string,
    params: {
      path: string;
      content: string;
      encoding?: "utf8" | "base64";
      createDirs?: boolean;
      allowOverwrite?: boolean;
    },
  ): Promise<VmFsWriteRpcResult>;
  vmExec(
    sessionId: string,
    params: {
      command: string;
      args: string[];
      cwd: string;
      env?: Record<string, string>;
      timeoutMs?: number;
      maxOutputBytes?: number;
    },
  ): Promise<VmExecRpcResult>;
  vmSpawn?(
    sessionId: string,
    params: {
      processId?: string;
      command: string;
      args: string[];
      cwd: string;
      env?: Record<string, string>;
    },
  ): Promise<{ processId: string }>;
  vmKill?(
    sessionId: string,
    processId: string,
    signal?: string,
  ): Promise<void>;
  subscribeVmProc?(
    processId: string,
    listener: (ev: VmProcEventPayload) => void,
  ): () => void;
  callMemoryRpc?(
    sessionId: string,
    action: "snapshot" | "read" | "write" | "delete",
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
}

/* -------------------------------------------------------------------------- */
/*  Tool Risk Policy & External MCP Identity Types (R03 / R05 / R06)          */
/* -------------------------------------------------------------------------- */

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolPolicyContext {
  permissionMode: PermissionMode;
  executionMode?: ExecutionMode;
  controlledDownloads?: "outputs" | "outputs-and-tmp";
  alwaysAllowedTools?: ReadonlySet<string>;
  mcpAnnotations?: McpToolAnnotations;
}

export interface ToolRiskDecision {
  needsApproval: boolean;
  riskLevel: ApprovalRiskLevel;
  kind: "can_use_tool" | "mcp_mutating" | "upgrade_rwd";
  title: string;
  summary: string;
  reason?: string;
  targetPath?: string;
  diffPreview?: string;
}

export interface ExternalMcpToolIdentity {
  /** Stable external MCP server ID (invariant across display-name renames). */
  serverId: string;
  /** Raw tool name returned by MCP `tools/list` (e.g. "query"). */
  rawToolName: string;
}

export interface InputAuditRecord {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  originalInput: Record<string, unknown>;
  editedInput: Record<string, unknown>;
  reconfirmed: boolean;
  finalRevision: number;
}

/* -------------------------------------------------------------------------- */
/*  Phase 0 Pi Worker Events (Isolated superset — ipc-contract stays frozen!) */
/* -------------------------------------------------------------------------- */

export type ApprovalResolvedOutcome =
  | "approved"
  | "rejected"
  | "cancelled"
  | "timed_out";

export interface PiPendingApprovalPayload {
  id: string;
  sessionId: string;
  requestId: string;
  toolCallId: string;
  revision: number;
  confirmToken: string;
  kind: "can_use_tool" | "mcp_mutating" | "upgrade_rwd";
  editableInput: boolean;
  requiresReconfirmation: boolean;
  toolName: string;
  title: string;
  summary: string;
  riskReason?: string;
  input: Record<string, unknown>;
  originalInput?: Record<string, unknown>;
  diffPreview?: string;
  riskLevel: ApprovalRiskLevel;
  targetPath?: string;
  createdAt: string;
}

export interface ApprovalUpdatedEvent {
  type: "approval.updated";
  sessionId: string;
  timestamp: string;
  approvalId: string;
  toolCallId: string;
  revision: number;
  confirmToken: string;
  status: "validation_error" | "reconfirm_required";
  validationError?: string;
  riskLevel?: ApprovalRiskLevel;
  riskReason?: string;
  title?: string;
  summary?: string;
  input?: Record<string, unknown>;
  diffPreview?: string;
  originalInput?: Record<string, unknown>;
  editableInput?: boolean;
  requiresReconfirmation?: boolean;
}

export interface ApprovalResolvedEvent {
  type: "approval.resolved";
  sessionId: string;
  timestamp: string;
  approvalId: string;
  toolCallId?: string;
  invocationId?: string;
  outcome: ApprovalResolvedOutcome;
  reason?: string;
  edited?: boolean;
  originalInput?: Record<string, unknown>;
  editedInput?: Record<string, unknown>;
}

export interface QueuedMessageItem {
  id: string;
  text: string;
  attachments?: string[];
  createdAt: string;
  status: "queued" | "starting" | "steering";
  steering?: boolean;
}

export interface QueueUpdatedEvent {
  type: "queue.updated";
  sessionId: string;
  timestamp: string;
  steering: QueuedMessageItem[];
  followUp: QueuedMessageItem[];
  paused: boolean;
  unwinding: boolean;
  canResume: boolean;
  readyForDispatch?: boolean;
}

export interface SessionTreeUpdatedEvent {
  type: "session.tree.updated";
  sessionId: string;
  timestamp: string;
  activeLeafId: string | null;
  branchCount?: number;
}

export interface PiSubagentDoneEvent {
  type: "subagent.done";
  sessionId: string;
  timestamp: string;
  taskId: string;
  status: "done" | "truncated" | "stopped" | "error";
  summary: string;
  truncated?: boolean;
  incomplete?: boolean;
  stopReason?: string;
  durationMs: number;
  toolCount: number;
  tokens: number;
  costUsd?: number;
}

export interface PiSubagentStartedEvent {
  type: "subagent.started";
  sessionId: string;
  timestamp: string;
  taskId: string;
  title: string;
  description?: string;
  role: SubagentRole;
  provider?: string;
  model: string;
  effort?: string;
  parentToolCallId?: string;
}

export interface PiTurnDoneEvent {
  type: "turn.done";
  sessionId: string;
  timestamp: string;
  turnId?: string;
  status?: "completed" | "failed" | "cancelled";
  error?: string;
  resultText?: string;
  durationMs?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  isError?: boolean;
}

export type PiWorkerEvent =
  | CoworkEvent
  | ApprovalUpdatedEvent
  | ApprovalResolvedEvent
  | QueueUpdatedEvent
  | SessionTreeUpdatedEvent
  | PiSubagentStartedEvent
  | PiSubagentDoneEvent
  | PiTurnDoneEvent;

export interface VmUpgradeRwdRequest {
  vmPath: string;
  mountId?: string;
  reason: string;
}

export interface VmOperationsConfig {
  bridge: PiHostToolBridge;
  sessionId: string;
  mounts?: FolderMount[];
  hideGlobs?: string[];
  /** Optional callback triggered on fsguard `EACCES -32021` (rw delete/overwrite blocked). */
  onUpgradeRwdRequired?: (
    req: VmUpgradeRwdRequest,
  ) => Promise<{ upgraded: boolean } | void> | void;
}

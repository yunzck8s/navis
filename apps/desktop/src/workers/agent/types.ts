import type { LanguageModel, ModelMessage, ToolSet } from "ai";
import type {
  AgentModelConfig,
  CoworkEvent,
  ExecutionMode,
  FolderMount,
  PermissionMode,
  SubagentRole,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";
import type {
  LeasedModelEndpoint,
  SessionMcpRuntimeConfig,
} from "../workerMessages.js";

export interface ExecCommandOptions {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  onOutputChunk?: (stream: "stdout" | "stderr", chunk: string) => void;
}

export interface ExecCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

export interface FileReadResult {
  content: string;
  sizeBytes: number;
  truncated: boolean;
  isBinary?: boolean;
}

export interface FileWriteResult {
  path: string;
  bytesWritten: number;
}

export interface GlobOptions {
  pattern: string;
  cwd?: string;
  limit?: number;
  signal?: AbortSignal;
}

export interface GrepOptions {
  pattern: string;
  cwd?: string;
  glob?: string;
  caseInsensitive?: boolean;
  limit?: number;
  signal?: AbortSignal;
}

export interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

export interface ExecutionBackend {
  readonly mode: ExecutionMode;
  readonly rootDir: string;
  updateMounts(mounts: FolderMount[], hideGlobs: string[]): void;
  readFile(targetPath: string, maxBytes?: number): Promise<FileReadResult>;
  writeFile(targetPath: string, content: string): Promise<FileWriteResult>;
  glob(opts: GlobOptions): Promise<string[]>;
  grep(opts: GrepOptions): Promise<GrepMatch[]>;
  execBash(opts: ExecCommandOptions): Promise<ExecCommandResult>;
}

export interface AgentHostBridge {
  emitEvent(event: CoworkEvent): void;
  acquireModelLease(
    sessionId: string,
    profileId: string,
    modelOverride?: string,
  ): Promise<LeasedModelEndpoint>;
  callMcpRpc(
    sessionId: string,
    serverName: string,
    rpcMessage: Record<string, unknown>,
  ): Promise<unknown>;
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
  ): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
    truncated: boolean;
    timedOut: boolean;
    durationMs: number;
  }>;
  vmFsRead(
    sessionId: string,
    params: { path: string; offset?: number; maxBytes?: number },
  ): Promise<{
    content: string;
    encoding: string;
    sizeBytes: number;
    truncated: boolean;
  }>;
  vmFsWrite(
    sessionId: string,
    params: {
      path: string;
      content: string;
      createDirs?: boolean;
      allowOverwrite?: boolean;
    },
  ): Promise<{ path: string; bytesWritten: number }>;
  vmSpawn(
    sessionId: string,
    params: {
      command: string;
      args: string[];
      cwd: string;
      env?: Record<string, string>;
    },
  ): Promise<{ processId: string }>;
  vmKill(sessionId: string, processId: string, signal?: string): Promise<void>;
  subscribeVmProc(
    processId: string,
    listener: (ev: {
      kind: "stdout" | "stderr" | "exit";
      data?: string;
      exitCode?: number;
    }) => void,
  ): () => void;
}

export interface ResolvedModelBinding {
  endpoint: LeasedModelEndpoint;
  model: LanguageModel;
  providerOptions: Record<string, Record<string, unknown>>;
  maxContextSize: number;
  maxOutputTokens?: number;
}

export interface SubagentRunRequest {
  description: string;
  prompt: string;
  role: SubagentRole;
  parentToolCallId?: string;
  signal?: AbortSignal;
}

export interface SubagentRunResult {
  taskId: string;
  status: "done" | "error";
  summary: string;
  toolCount: number;
  tokens: number;
  durationMs: number;
}

export interface ToolRiskDecision {
  needsApproval: boolean;
  riskLevel: "low" | "medium" | "high" | "destructive";
  kind: "can_use_tool" | "upgrade_rwd";
  title: string;
  summary: string;
  targetPath?: string;
  diffPreview?: string;
  reason?: string;
}

export interface PendingApprovalEntry {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  riskLevel: "low" | "medium" | "high" | "destructive";
}

export interface TranscriptRecord {
  v: 1;
  type: "message" | "compaction" | "approval_checkpoint";
  timestamp: string;
  message?: ModelMessage;
  summary?: string;
  compactedCount?: number;
  pendingApprovalIds?: string[];
}

export interface AgentSessionRuntimeState {
  sessionId: string;
  workspaceDir: string;
  executionMode: ExecutionMode;
  mounts: FolderMount[];
  hideGlobs: string[];
  permissionMode: PermissionMode;
  thinkingEnabled: boolean;
  thinkingEffort: ThinkingEffortLevel;
  systemPrompt: string;
  skillsPrompt: string;
  endpoint: LeasedModelEndpoint;
  agentModelConfig: AgentModelConfig;
  mcpConfig: SessionMcpRuntimeConfig;
  alwaysAllowedTools: Set<string>;
}

export type ToolSetProvider = () => Promise<ToolSet>;

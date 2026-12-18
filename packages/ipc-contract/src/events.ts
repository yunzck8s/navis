import { z } from "zod";
import {
  ApprovalResolvedOutcomeSchema,
  ApprovalRiskLevelSchema,
  FolderMountSchema,
  McpToolInfoSchema,
  OutputArtifactSchema,
  PendingApprovalSchema,
  PendingDialogSchema,
  QueuedMessageItemSchema,
  SessionTreeNodeSchema,
} from "./schemas.js";

const BaseEventFields = {
  sessionId: z.string(),
  timestamp: z.string(),
  turnId: z.string().optional(),
};

export const SessionInitEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("session.init"),
  engine: z.string().default("ai-sdk"),
  provider: z.string().optional(),
  model: z.string(),
  mcpStatus: z.string(),
});

export const TextDeltaEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("text.delta"),
  delta: z.string(),
});

export const ThinkingDeltaEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("thinking.delta"),
  delta: z.string(),
});

export const ToolCallEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("tool.call"),
  toolId: z.string(),
  toolName: z.string(),
  input: z.unknown(),
});

export const ToolResultEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("tool.result"),
  toolId: z.string(),
  output: z.string(),
  isError: z.boolean(),
});

export const ToolDeltaProgressSchema = z.object({
  currentPage: z.number().int().positive().optional(),
  totalPages: z.number().int().positive().optional(),
  pageRange: z.string().optional(),
  phase: z.string().optional(),
});

export const ToolDeltaEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("tool.delta"),
  toolCallId: z.string(),
  toolName: z.string().optional(),
  stream: z.enum(["stdout", "stderr", "progress"]).optional(),
  delta: z.string().default(""),
  chunk: z.string().optional(),
  page: z.number().int().positive().optional(),
  totalPages: z.number().int().positive().optional(),
  progress: ToolDeltaProgressSchema.optional(),
});

export const SkillActivatedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("skill.activated"),
  skillName: z.string(),
  skillPath: z.string(),
  skillId: z.string().optional(),
  toolCallId: z.string().optional(),
  source: z.string().optional(),
});

export const ApprovalRequestedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("approval.requested"),
  approval: PendingApprovalSchema,
});

export const ApprovalUpdatedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("approval.updated"),
  approvalId: z.string().min(1),
  toolCallId: z.string(),
  revision: z.number().int().positive(),
  confirmToken: z.string().min(1),
  status: z.enum(["validation_error", "reconfirm_required"]),
  validationError: z.string().optional(),
  riskLevel: ApprovalRiskLevelSchema.optional(),
  riskReason: z.string().optional(),
  title: z.string().optional(),
  summary: z.string().optional(),
  input: z.record(z.unknown()).optional(),
  diffPreview: z.string().optional(),
  originalInput: z.record(z.unknown()).optional(),
  editableInput: z.boolean().optional(),
  requiresReconfirmation: z.boolean().optional(),
});

export const ApprovalResolvedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("approval.resolved"),
  approvalId: z.string().min(1),
  outcome: ApprovalResolvedOutcomeSchema,
  invocationId: z.string().optional(),
  toolCallId: z.string().optional(),
  reason: z.string().optional(),
  edited: z.boolean().optional(),
  originalInput: z.record(z.unknown()).optional(),
  editedInput: z.record(z.unknown()).optional(),
});

export const DialogRequestedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("dialog.requested"),
  dialog: PendingDialogSchema,
});

export const SubagentStartedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("subagent.started"),
  taskId: z.string(),
  title: z.string(),
  description: z.string().optional(),
  role: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  parentToolCallId: z.string().optional(),
});

export const SubagentProgressEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("subagent.progress"),
  taskId: z.string(),
  message: z.string(),
  tool: z.string().optional(),
  arg: z.string().optional(),
  stepStatus: z.enum(["running", "done", "error"]).optional(),
  toolCount: z.number().int().nonnegative().optional(),
  tokens: z.number().int().nonnegative().optional(),
});

export const SubagentDoneEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("subagent.done"),
  taskId: z.string(),
  status: z.enum(["done", "truncated", "error", "stopped"]),
  summary: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  toolCount: z.number().int().nonnegative().optional(),
  tokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  truncated: z.boolean().optional(),
  incomplete: z.boolean().optional(),
  stopReason: z.string().optional(),
});

export const OutputUpdatedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("output.updated"),
  outputs: z.array(OutputArtifactSchema),
  presentedPaths: z.array(z.string()).optional(),
  presentedByTurn: z.record(z.array(z.string())).optional(),
});

export const MountsUpdatedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("mounts.updated"),
  mounts: z.array(FolderMountSchema),
});

export const McpStatusEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("mcp.status"),
  serverId: z.string(),
  status: z.enum(["connected", "stopped", "error", "starting"]),
  toolCount: z.number().int().nonnegative(),
  tools: z.array(McpToolInfoSchema).default([]),
  lastError: z.string().optional(),
});

export const UserSteeredEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("user.steered"),
  entryId: z.string(),
  text: z.string(),
  attachments: z.array(z.string()).optional(),
});

export const SourceAddedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("source.added"),
  sourceId: z.string(),
  sourceType: z.enum(["url", "document"]),
  url: z.string().optional(),
  title: z.string().optional(),
  mediaType: z.string().optional(),
  filename: z.string().optional(),
});

export const QueueStartedEventSchema = UserSteeredEventSchema.extend({
  type: z.literal("queue.started"),
  turnId: z.string().min(1),
});

export const QueueUpdatedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("queue.updated"),
  steering: z.array(QueuedMessageItemSchema),
  followUp: z.array(QueuedMessageItemSchema),
  paused: z.boolean(),
  unwinding: z.boolean(),
  canResume: z.boolean(),
  readyForDispatch: z.boolean().optional(),
});

export const SessionTreeUpdatedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("session.tree.updated"),
  activeLeafId: z.string().nullable(),
  nodes: z.array(SessionTreeNodeSchema).optional(),
  branchCount: z.number().int().nonnegative().optional(),
});

export const CompactionStatusEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("compaction.status"),
  phase: z.enum(["started", "completed", "failed"]),
  reason: z.enum(["manual", "threshold", "overflow"]).optional(),
  tokensBefore: z.number().int().nonnegative().optional(),
  tokensAfter: z.number().int().nonnegative().optional(),
  summary: z.string().optional(),
  error: z.string().optional(),
});

export const TurnDoneEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("turn.done"),
  status: z.enum(["completed", "failed", "cancelled"]).optional(),
  error: z.string().optional(),
  resultText: z.string().optional(),
  durationMs: z.number().optional(),
  costUsd: z.number().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  reasoningTokens: z.number().optional(),
  cacheReadTokens: z.number().optional(),
  cacheWriteTokens: z.number().optional(),
  // Last model request only. Input/output above are cumulative across steps.
  contextTokens: z.number().int().nonnegative().optional(),
  contextWindow: z.number().int().positive().optional(),
  model: z.string().optional(),
  isError: z.boolean().optional(),
});

export const ErrorEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("error"),
  message: z.string(),
  code: z.string().optional(),
});

export const CoworkEventSchema = z.discriminatedUnion("type", [
  SessionInitEventSchema,
  z.object({
    ...BaseEventFields,
    type: z.literal("session.title"),
    title: z.string(),
    previousTitle: z.string(),
  }),
  TextDeltaEventSchema,
  ThinkingDeltaEventSchema,
  ToolCallEventSchema,
  ToolResultEventSchema,
  ToolDeltaEventSchema,
  SkillActivatedEventSchema,
  ApprovalRequestedEventSchema,
  ApprovalUpdatedEventSchema,
  ApprovalResolvedEventSchema,
  DialogRequestedEventSchema,
  SubagentStartedEventSchema,
  SubagentProgressEventSchema,
  SubagentDoneEventSchema,
  OutputUpdatedEventSchema,
  MountsUpdatedEventSchema,
  McpStatusEventSchema,
  SourceAddedEventSchema,
  UserSteeredEventSchema,
  QueueStartedEventSchema,
  QueueUpdatedEventSchema,
  SessionTreeUpdatedEventSchema,
  CompactionStatusEventSchema,
  TurnDoneEventSchema,
  ErrorEventSchema,
]);

export type CoworkEvent = z.infer<typeof CoworkEventSchema>;
export type CoworkEventType = CoworkEvent["type"];

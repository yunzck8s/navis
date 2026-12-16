import { z } from "zod";
import {
  FolderMountSchema,
  McpToolInfoSchema,
  OutputArtifactSchema,
  PendingApprovalSchema,
  PendingDialogSchema,
} from "./schemas.js";

const BaseEventFields = {
  sessionId: z.string(),
  timestamp: z.string(),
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

export const ApprovalRequestedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("approval.requested"),
  approval: PendingApprovalSchema,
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
  status: z.enum(["done", "error"]),
  summary: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  toolCount: z.number().int().nonnegative().optional(),
  tokens: z.number().int().nonnegative().optional(),
});

export const OutputUpdatedEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("output.updated"),
  outputs: z.array(OutputArtifactSchema),
  presentedPaths: z.array(z.string()).optional(),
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

export const TurnDoneEventSchema = z.object({
  ...BaseEventFields,
  type: z.literal("turn.done"),
  resultText: z.string().optional(),
  durationMs: z.number().optional(),
  costUsd: z.number().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  reasoningTokens: z.number().optional(),
  cacheReadTokens: z.number().optional(),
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
  TextDeltaEventSchema,
  ThinkingDeltaEventSchema,
  ToolCallEventSchema,
  ToolResultEventSchema,
  ApprovalRequestedEventSchema,
  DialogRequestedEventSchema,
  SubagentStartedEventSchema,
  SubagentProgressEventSchema,
  SubagentDoneEventSchema,
  OutputUpdatedEventSchema,
  MountsUpdatedEventSchema,
  McpStatusEventSchema,
  SourceAddedEventSchema,
  UserSteeredEventSchema,
  TurnDoneEventSchema,
  ErrorEventSchema,
]);

export type CoworkEvent = z.infer<typeof CoworkEventSchema>;
export type CoworkEventType = CoworkEvent["type"];

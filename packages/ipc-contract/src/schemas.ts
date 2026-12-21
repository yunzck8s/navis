import { z } from "zod";

/* -------------------------------------------------------------------------- */
/*  Shared primitives                                                         */
/* -------------------------------------------------------------------------- */

export const MountModeSchema = z.enum(["ro", "rw", "rwd", "off"]);
export type MountMode = z.infer<typeof MountModeSchema>;

export const PermissionModeSchema = z.enum(["ask", "auto", "bypass"]);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export function normalizePermissionMode(raw: unknown): PermissionMode {
  if (raw === "ask" || raw === "default" || raw === "plan") return "ask";
  if (raw === "auto" || raw === "auto-edit" || raw === "acceptEdits") return "auto";
  if (raw === "bypass" || raw === "bypassPermissions") return "bypass";
  return "auto";
}

export const ExecutionModeSchema = z.enum(["vm", "local"]);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const ApprovalDecisionSchema = z.enum([
  "allow",
  "allow_always",
  "deny",
  "upgrade_rwd",
]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ApprovalRiskLevelSchema = z.enum([
  "low",
  "medium",
  "high",
  "destructive",
]);
export type ApprovalRiskLevel = z.infer<typeof ApprovalRiskLevelSchema>;

export const ApprovalResolvedOutcomeSchema = z.enum([
  "approved",
  "rejected",
  "cancelled",
  "timed_out",
]);
export type ApprovalResolvedOutcome = z.infer<
  typeof ApprovalResolvedOutcomeSchema
>;

export const ChannelBDecisionActionSchema = z.enum([
  "approve",
  "reconfirm",
  "edit_and_approve",
  "reject",
]);
export type ChannelBDecisionAction = z.infer<
  typeof ChannelBDecisionActionSchema
>;

export const ModelTrackSchema = z.enum(["api-key", "external-gateway"]);
export type ModelTrack = z.infer<typeof ModelTrackSchema>;

export const ModelProtocolSchema = z.enum([
  "anthropic",
  "openai-chat",
  "openai-responses",
  "google",
]);
export type ModelProtocol = z.infer<typeof ModelProtocolSchema>;

export const AuthHeaderModeSchema = z.enum([
  "bearer",
  "x-api-key",
  "x-goog-api-key",
  "none",
]);
export type AuthHeaderMode = z.infer<typeof AuthHeaderModeSchema>;

export const ThinkingEffortLevelSchema = z.enum([
  "off",
  "min",
  "low",
  "med",
  "high",
  "max",
]);
export type ThinkingEffortLevel = z.infer<typeof ThinkingEffortLevelSchema>;

export const ModelCapabilityTagSchema = z.enum([
  "thinking",
  "tools",
  "vision",
  "coding",
  "audio",
  "fast",
]);
export type ModelCapabilityTag = z.infer<typeof ModelCapabilityTagSchema>;

export const ModelCapabilitySpecSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().optional(),
  maxContextSize: z.number().int().positive().optional(),
  supportedEfforts: z.array(ThinkingEffortLevelSchema).optional(),
  defaultEffort: ThinkingEffortLevelSchema.optional(),
  capabilities: z.array(ModelCapabilityTagSchema).optional(),
  enabled: z.boolean().default(true),
});
export type ModelCapabilitySpec = z.infer<typeof ModelCapabilitySpecSchema>;

export const SubagentStepSchema = z.object({
  id: z.string(),
  tool: z.string(),
  arg: z.string().optional(),
  status: z
    .enum(["running", "done", "truncated", "error", "stopped"])
    .default("done"),
  summary: z.string().optional(),
  timestamp: z.string().optional(),
});
export type SubagentStep = z.infer<typeof SubagentStepSchema>;

/* -------------------------------------------------------------------------- */
/*  navis.window                                                              */
/* -------------------------------------------------------------------------- */

export const PlatformInfoSchema = z.object({
  platform: z.enum(["win32", "darwin", "linux"]),
  arch: z.string(),
  osRelease: z.string(),
  appVersion: z.string(),
  electronVersion: z.string(),
  nodeVersion: z.string(),
  nativeAddonLoaded: z.boolean(),
  material: z.enum(["mica", "vibrancy", "none"]),
});
export type PlatformInfo = z.infer<typeof PlatformInfoSchema>;

export const OpenPathRequestSchema = z.object({
  path: z.string().min(1),
  revealInFolder: z.boolean().optional(),
});
export type OpenPathRequest = z.infer<typeof OpenPathRequestSchema>;

export const OpenExternalUrlRequestSchema = z.object({
  url: z.string().min(1),
});
export type OpenExternalUrlRequest = z.infer<
  typeof OpenExternalUrlRequestSchema
>;

export const SelectFolderRequestSchema = z.object({
  title: z.string().optional(),
  defaultPath: z.string().optional(),
});
export type SelectFolderRequest = z.infer<typeof SelectFolderRequestSchema>;

export const SelectFilesRequestSchema = z.object({
  title: z.string().optional(),
  multiple: z.boolean().optional(),
  filters: z
    .array(z.object({ name: z.string(), extensions: z.array(z.string()) }))
    .optional(),
});
export type SelectFilesRequest = z.infer<typeof SelectFilesRequestSchema>;

/* -------------------------------------------------------------------------- */
/*  navis.cowork                                                              */
/* -------------------------------------------------------------------------- */

export const FolderMountSchema = z.object({
  id: z.string(),
  name: z.string(),
  hostPath: z.string(),
  vmPath: z.string(),
  mode: MountModeSchema,
  addedAt: z.string(),
});
export type FolderMount = z.infer<typeof FolderMountSchema>;

export const UploadedFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  relativePath: z.string(),
  sizeBytes: z.number().nonnegative(),
  mimeType: z.string(),
  uploadedAt: z.string(),
  pageCount: z.number().int().positive().optional(),
  pdfStatus: z.enum(["pending", "ready", "error"]).optional(),
  pdfError: z.string().optional(),
});
export type UploadedFile = z.infer<typeof UploadedFileSchema>;

export const OutputArtifactSchema = z.object({
  relativePath: z.string(),
  name: z.string(),
  sizeBytes: z.number().nonnegative(),
  mimeType: z.string(),
  modifiedAt: z.string(),
  previewUrl: z.string(),
  isPreviewableText: z.boolean(),
  isPreviewableImage: z.boolean(),
});
export type OutputArtifact = z.infer<typeof OutputArtifactSchema>;

export const OutputPreviewSchema = z.object({
  relativePath: z.string(),
  name: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().nonnegative(),
  encoding: z.enum(["utf8", "base64"]),
  content: z.string(),
  truncated: z.boolean(),
  previewUrl: z.string(),
});
export type OutputPreview = z.infer<typeof OutputPreviewSchema>;

export const TimelineEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.string(),
    kind: z.literal("user"),
    text: z.string(),
    attachments: z.array(z.string()).optional(),
    timestamp: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("session_init"),
    engine: z.string().optional(),
    provider: z.string().optional(),
    model: z.string(),
    mcpStatus: z.string(),
    timestamp: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("thinking"),
    text: z.string(),
    streaming: z.boolean().optional(),
    startedAt: z.string().optional(),
    durationMs: z.number().optional(),
    timestamp: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("text"),
    text: z.string(),
    streaming: z.boolean().optional(),
    timestamp: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("tool"),
    toolId: z.string(),
    toolName: z.string(),
    input: z.unknown(),
    output: z.string().optional(),
    isError: z.boolean().optional(),
    status: z.enum(["running", "awaiting_approval", "done", "error", "denied"]),
    timestamp: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("subagent"),
    taskId: z.string(),
    title: z.string(),
    description: z.string().optional(),
    role: z.string().optional(),
    provider: z.string().optional(),
    model: z.string().optional(),
    effort: z.string().optional(),
    parentToolCallId: z.string().optional(),
    status: z.enum(["running", "done", "truncated", "error", "stopped"]),
    progress: z.array(z.string()),
    steps: z.array(SubagentStepSchema).optional(),
    summary: z.string().optional(),
    startedAt: z.string().optional(),
    durationMs: z.number().optional(),
    toolCount: z.number().int().nonnegative().optional(),
    tokens: z.number().int().nonnegative().optional(),
    costUsd: z.number().nonnegative().optional(),
    truncated: z.boolean().optional(),
    incomplete: z.boolean().optional(),
    stopReason: z.string().optional(),
    timestamp: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("source"),
    sourceId: z.string(),
    sourceType: z.enum(["url", "document"]),
    url: z.string().optional(),
    title: z.string().optional(),
    mediaType: z.string().optional(),
    filename: z.string().optional(),
    timestamp: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("turn_done"),
    turnId: z.string().optional(),
    status: z.enum(["completed", "failed", "cancelled"]).optional(),
    error: z.string().optional(),
    durationMs: z.number().optional(),
    costUsd: z.number().optional(),
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    reasoningTokens: z.number().optional(),
    cacheReadTokens: z.number().optional(),
    cacheWriteTokens: z.number().optional(),
    contextWindow: z.number().int().positive().optional(),
    model: z.string().optional(),
    isError: z.boolean().optional(),
    timestamp: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("error"),
    message: z.string(),
    code: z.string().optional(),
    timestamp: z.string(),
  }),
]);
export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;

export const SessionStatusSchema = z.enum([
  "idle",
  "running",
  "waiting_approval",
  "waiting_dialog",
  "error",
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const CoworkSessionSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  profileId: z.string(),
  model: z.string(),
  permissionMode: PermissionModeSchema,
  executionMode: ExecutionModeSchema,
  status: SessionStatusSchema,
  pendingApprovals: z.number().int().nonnegative(),
  mountCount: z.number().int().nonnegative(),
  outputCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
  createdAt: z.string(),
});
export type CoworkSessionSummary = z.infer<typeof CoworkSessionSummarySchema>;

export const CoworkSessionSchema = CoworkSessionSummarySchema.extend({
  // Latest request footprint, or the history estimate after manual compaction.
  contextTokens: z.number().int().nonnegative().optional(),
  thinkingEnabled: z.boolean().optional(),
  thinkingEffort: ThinkingEffortLevelSchema.optional(),
  memoryEnabled: z.boolean().optional(),
  readOnlySession: z.boolean().optional(),
  activeLeafId: z.string().nullable().optional(),
  workspaceDir: z.string(),
  uploads: z.array(UploadedFileSchema),
  mounts: z.array(FolderMountSchema),
  outputs: z.array(OutputArtifactSchema),
  presentedByTurn: z.record(z.array(z.string())).optional(),
  timeline: z.array(TimelineEntrySchema),
});
export type CoworkSession = z.infer<typeof CoworkSessionSchema>;

export const CreateSessionRequestSchema = z.object({
  title: z.string().max(120).optional(),
  profileId: z.string().optional(),
  model: z.string().optional(),
  permissionMode: PermissionModeSchema.optional(),
  thinkingEnabled: z.boolean().optional(),
  thinkingEffort: ThinkingEffortLevelSchema.optional(),
  memoryEnabled: z.boolean().optional(),
  readOnlySession: z.boolean().optional(),
  activeLeafId: z.string().nullable().optional(),
  initialFolderPath: z.string().optional(),
  initialFolderMode: MountModeSchema.optional(),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export const WorkspaceDiffRequestSchema = z.object({
  sessionId: z.string(),
  mountId: z.string(),
  scope: z.enum(["unstaged", "staged", "turn"]),
});
export type WorkspaceDiffRequest = z.infer<typeof WorkspaceDiffRequestSchema>;

export const SessionIdRequestSchema = z.object({
  sessionId: z.string().min(1),
});
export type SessionIdRequest = z.infer<typeof SessionIdRequestSchema>;

export const SendMessageRequestSchema = z.object({
  entryId: z.string().min(1).max(128).optional(),
  sessionId: z.string().min(1),
  text: z.string(),
  attachments: z.array(z.string()).optional(),
  thinkingEnabled: z.boolean().optional(),
  thinkingEffort: ThinkingEffortLevelSchema.optional(),
}).refine((message) => Boolean(message.text.trim()) ||
  message.attachments?.some((name) => /^[^/\\:]+\.(png|jpe?g|webp|gif)$/i.test(name)),
  "消息需要文字或图片",
);
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

export const SetSessionModelRequestSchema = z.object({
  sessionId: z.string().min(1),
  profileId: z.string().min(1),
  model: z.string().optional(),
});
export type SetSessionModelRequest = z.infer<typeof SetSessionModelRequestSchema>;

export const SetPermissionModeRequestSchema = z.object({
  sessionId: z.string().min(1),
  mode: PermissionModeSchema,
});
export type SetPermissionModeRequest = z.infer<
  typeof SetPermissionModeRequestSchema
>;

export const SetThinkingConfigRequestSchema = z.object({
  sessionId: z.string().min(1),
  thinkingEnabled: z.boolean(),
  thinkingEffort: ThinkingEffortLevelSchema,
});
export type SetThinkingConfigRequest = z.infer<
  typeof SetThinkingConfigRequestSchema
>;

export const AddFolderMountRequestSchema = z.object({
  sessionId: z.string().min(1),
  hostPath: z.string().min(1),
  mode: MountModeSchema.default("rw"),
});
export type AddFolderMountRequest = z.infer<typeof AddFolderMountRequestSchema>;

export const UpdateFolderMountModeRequestSchema = z.object({
  sessionId: z.string().min(1),
  mountId: z.string().min(1),
  mode: MountModeSchema,
});
export type UpdateFolderMountModeRequest = z.infer<
  typeof UpdateFolderMountModeRequestSchema
>;

export const UploadFilesRequestSchema = z.object({
  sessionId: z.string().min(1),
  filePaths: z.array(z.string().min(1)).min(1),
});
export type UploadFilesRequest = z.infer<typeof UploadFilesRequestSchema>;

export const RemoveUploadedFileRequestSchema = z.object({
  sessionId: z.string().min(1),
  filename: z.string().min(1),
});
export type RemoveUploadedFileRequest = z.infer<
  typeof RemoveUploadedFileRequestSchema
>;

export const UploadPastedFileRequestSchema = z.object({
  sessionId: z.string().min(1),
  name: z.string().min(1).max(200),
  mimeType: z.string().min(1).max(120),
  dataBase64: z.string().min(1),
});
export type UploadPastedFileRequest = z.infer<
  typeof UploadPastedFileRequestSchema
>;

export const RegenerateTurnRequestSchema = z.object({
  sessionId: z.string().min(1),
  fromTimelineEntryId: z.string().optional(),
  thinkingEnabled: z.boolean().optional(),
  thinkingEffort: ThinkingEffortLevelSchema.optional(),
  profileId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  effort: ThinkingEffortLevelSchema.optional(),
});
export type RegenerateTurnRequest = z.infer<
  typeof RegenerateTurnRequestSchema
>;

export const EditAndResendRequestSchema = z.object({
  sessionId: z.string().min(1),
  entryId: z.string().min(1),
  text: z.string().min(1),
  attachments: z.array(z.string()).optional(),
  thinkingEnabled: z.boolean().optional(),
  thinkingEffort: ThinkingEffortLevelSchema.optional(),
});
export type EditAndResendRequest = z.infer<typeof EditAndResendRequestSchema>;

export const SteerMessageRequestSchema = z.object({
  sessionId: z.string().min(1),
  text: z.string().min(1),
  attachments: z.array(z.string()).optional(),
  interrupt: z.boolean().optional(),
});
export type SteerMessageRequest = z.infer<typeof SteerMessageRequestSchema>;

export const ListBackgroundTasksRequestSchema = z.object({ sessionId: z.string().min(1).optional() });
export interface BackgroundTask {
  sessionId: string;
  taskId: string;
  command: string;
  startedAt: string;
  endedAt?: string;
  status: "running" | "done" | "error" | "stopped";
  output: string;
}

export const StopSubagentRequestSchema = z.object({
  sessionId: z.string().min(1),
  taskId: z.string().min(1),
});
export type StopSubagentRequest = z.infer<typeof StopSubagentRequestSchema>;

export const ReadOutputPreviewRequestSchema = z.object({
  sessionId: z.string().min(1),
  relativePath: z.string().min(1),
  maxBytes: z.number().int().positive().max(2 * 1024 * 1024).optional(),
});
export type ReadOutputPreviewRequest = z.infer<
  typeof ReadOutputPreviewRequestSchema
>;

export const ExportOutputRequestSchema = z.object({
  sessionId: z.string().min(1),
  relativePath: z.string().min(1),
  destinationDir: z.string().optional(),
});
export type ExportOutputRequest = z.infer<typeof ExportOutputRequestSchema>;

export const TranscriptSearchRequestSchema = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.number().int().positive().max(50).optional(),
});
export type TranscriptSearchRequest = z.infer<
  typeof TranscriptSearchRequestSchema
>;

export const TranscriptSearchHitSchema = z.object({
  sessionId: z.string(),
  sessionTitle: z.string(),
  snippet: z.string(),
  timestamp: z.string(),
  kind: z.string(),
});
export type TranscriptSearchHit = z.infer<typeof TranscriptSearchHitSchema>;

export const CompactSessionRequestSchema = z.object({
  sessionId: z.string().min(1),
  customInstructions: z.string().max(4000).optional(),
});
export type CompactSessionRequest = z.infer<typeof CompactSessionRequestSchema>;

export const CompactSessionResultSchema = z.object({
  ok: z.boolean(),
  compacted: z.boolean(),
  beforeTokens: z.number().int().nonnegative(),
  afterTokens: z.number().int().nonnegative(),
  summary: z.string().optional(),
  message: z.string().optional(),
});
export type CompactSessionResult = z.infer<typeof CompactSessionResultSchema>;

/* -------------------------------------------------------------------------- */
/*  Pi Harness Frozen Schemas (Queue, Tree, Context Snapshot & Diagnostics)   */
/* -------------------------------------------------------------------------- */

export const QueuedMessageItemStatusSchema = z.enum([
  "queued",
  "starting",
  "steering",
]);
export type QueuedMessageItemStatus = z.infer<
  typeof QueuedMessageItemStatusSchema
>;

export const QueuedMessageItemSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  attachments: z.array(z.string()).optional(),
  createdAt: z.string(),
  status: QueuedMessageItemStatusSchema,
  steering: z.boolean().optional(),
  lastStartError: z.string().optional(),
});
export type QueuedMessageItem = z.infer<typeof QueuedMessageItemSchema>;

export const DiagnosticContextBadgeSchema = z.object({
  label: z.string(),
  tone: z.enum(["neutral", "info", "warning", "danger"]),
});
export type DiagnosticContextBadge = z.infer<
  typeof DiagnosticContextBadgeSchema
>;

export const DiagnosticContextSectionSchema = z.object({
  kind: z.enum([
    "events",
    "logs",
    "previous_logs",
    "yaml_diff",
    "processes",
    "metrics",
    "command_output",
  ]),
  label: z.string(),
  lineCount: z.number().int().nonnegative().optional(),
});
export type DiagnosticContextSection = z.infer<
  typeof DiagnosticContextSectionSchema
>;

export const DiagnosticReturnAnchorSchema = z.discriminatedUnion("domain", [
  z.object({
    domain: z.literal("k8s"),
    clusterId: z.string().min(1),
    gvr: z.string().min(1),
    kind: z.string().min(1),
    name: z.string().min(1),
    namespace: z.string().optional(),
    tab: z.enum(["overview", "logs", "events", "yaml"]).optional(),
  }),
  z.object({
    domain: z.literal("ssh"),
    hostId: z.string().min(1),
    tabId: z.string().optional(),
    cwd: z.string().optional(),
    filePath: z.string().optional(),
  }),
]);
export type DiagnosticReturnAnchor = z.infer<
  typeof DiagnosticReturnAnchorSchema
>;

export const DiagnosticContextAttachmentSchema = z.object({
  id: z.string().min(1),
  domain: z.enum(["k8s", "ssh"]),
  envTag: z.string().optional(),
  title: z.string(),
  subtitle: z.string(),
  triggerSource: z.enum([
    "pod_status_badge",
    "pod_logs",
    "yaml_ssa_conflict",
    "helm_release",
    "ssh_failed_cmd",
    "ssh_monitor_alert",
    "ssh_process",
    "ssh_remote_editor",
  ]),
  badges: z.array(DiagnosticContextBadgeSchema),
  snapshotFilePath: z.string().min(1),
  includedSections: z.array(DiagnosticContextSectionSchema),
  returnAnchor: DiagnosticReturnAnchorSchema,
});
export type DiagnosticContextAttachment = z.infer<
  typeof DiagnosticContextAttachmentSchema
>;

export const ContextSnapshotSchema = z.object({
  contextWindow: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  percent: z.number().nonnegative(),
  breakdown: z.object({
    systemAndRules: z.number().int().nonnegative(),
    history: z.number().int().nonnegative(),
    toolCache: z.number().int().nonnegative(),
    reasoning: z.number().int().nonnegative(),
  }),
  loadedAgentsFiles: z.array(
    z.object({
      path: z.string(),
      bytes: z.number().int().nonnegative(),
      preview: z.string(),
    }),
  ),
  activeSkills: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      path: z.string(),
      activatedAt: z.string().optional(),
    }),
  ),
  compactionAnchors: z.array(
    z.object({
      entryId: z.string(),
      timestamp: z.string(),
      tokensBefore: z.number().int().nonnegative(),
      tokensAfter: z.number().int().nonnegative(),
      summaryPreview: z.string(),
    }),
  ),
  loadedMemoryFiles: z
    .array(
      z.object({
        scopeId: z.string(),
        scopeLabel: z.string(),
        file: z.string(),
        bytes: z.number().int().nonnegative(),
        lines: z.number().int().nonnegative(),
        truncated: z.boolean(),
        preview: z.string(),
      }),
    )
    .optional(),
  memoryTokens: z.number().int().nonnegative().optional(),
});
export type ContextSnapshot = z.infer<typeof ContextSnapshotSchema>;

export const SessionTreeNodeSchema = z.object({
  id: z.string().min(1),
  parentId: z.string().nullable(),
  type: z.string(),
  role: z
    .enum(["user", "assistant", "toolResult", "compaction", "system", "other"])
    .optional(),
  preview: z.string().optional(),
  timestamp: z.string(),
  children: z.array(z.string()).default([]),
  isActiveBranch: z.boolean().optional(),
  label: z.string().optional(),
});
export type SessionTreeNode = z.infer<typeof SessionTreeNodeSchema>;

export const SessionTreeSnapshotSchema = z.object({
  sessionId: z.string().min(1),
  activeLeafId: z.string().nullable(),
  branchCount: z.number().int().nonnegative(),
  nodes: z.array(SessionTreeNodeSchema),
});
export type SessionTreeSnapshot = z.infer<typeof SessionTreeSnapshotSchema>;

export const NavigateBranchRequestSchema = z.object({
  sessionId: z.string().min(1),
  targetEntryId: z.string().min(1),
});
export type NavigateBranchRequest = z.infer<typeof NavigateBranchRequestSchema>;

export const NavigateBranchResultSchema = z.object({
  ok: z.boolean(),
  activeLeafId: z.string().nullable().optional(),
  cancelled: z.boolean().optional(),
  error: z.string().optional(),
  code: z.string().optional(),
});
export type NavigateBranchResult = z.infer<typeof NavigateBranchResultSchema>;

export const ForkSessionRequestSchema = z.object({
  sessionId: z.string().min(1),
  fromEntryId: z.string().min(1),
  title: z.string().max(120).optional(),
});
export type ForkSessionRequest = z.infer<typeof ForkSessionRequestSchema>;

export const ForkSessionResultSchema = z.object({
  ok: z.boolean(),
  session: CoworkSessionSchema.optional(),
  error: z.string().optional(),
  code: z.string().optional(),
});
export type ForkSessionResult = z.infer<typeof ForkSessionResultSchema>;

export const DispatchNextQueuedRequestSchema = z.object({
  sessionId: z.string().min(1),
  expectedItemId: z.string().min(1),
  turnId: z.string().min(1),
});
export type DispatchNextQueuedRequest = z.infer<
  typeof DispatchNextQueuedRequestSchema
>;

export const DispatchNextQueuedResultSchema = z.object({
  ok: z.boolean(),
  reason: z.string().optional(),
  error: z.string().optional(),
});
export type DispatchNextQueuedResult = z.infer<
  typeof DispatchNextQueuedResultSchema
>;

export const ReorderQueueRequestSchema = z.object({
  sessionId: z.string().min(1),
  orderedIds: z.array(z.string().min(1)),
});
export type ReorderQueueRequest = z.infer<typeof ReorderQueueRequestSchema>;

export const EnqueueFollowUpRequestSchema = z.object({
  sessionId: z.string().min(1),
  itemId: z.string().min(1),
  text: z.string().trim().min(1),
  attachments: z.array(z.string()).optional(),
});
export type EnqueueFollowUpRequest = z.infer<typeof EnqueueFollowUpRequestSchema>;

export const UpdateQueuedRequestSchema = EnqueueFollowUpRequestSchema;
export type UpdateQueuedRequest = z.infer<typeof UpdateQueuedRequestSchema>;

export const PromoteQueuedToSteerRequestSchema = z.object({
  sessionId: z.string().min(1),
  itemId: z.string().min(1),
});
export type PromoteQueuedToSteerRequest = z.infer<
  typeof PromoteQueuedToSteerRequestSchema
>;

export const ResumeQueueRequestSchema = z.object({
  sessionId: z.string().min(1),
});
export type ResumeQueueRequest = z.infer<typeof ResumeQueueRequestSchema>;

export const RemoveQueuedRequestSchema = z.object({
  sessionId: z.string().min(1),
  itemId: z.string().min(1),
});
export type RemoveQueuedRequest = z.infer<typeof RemoveQueuedRequestSchema>;

export const QueueMutationResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  code: z.string().optional(),
  items: z.array(QueuedMessageItemSchema).optional(),
});
export type QueueMutationResult = z.infer<typeof QueueMutationResultSchema>;

/* -------------------------------------------------------------------------- */
/*  navis.approval                                                            */
/* -------------------------------------------------------------------------- */

export const PendingApprovalKindSchema = z.enum([
  "can_use_tool",
  "upgrade_rwd",
  "mcp_mutating",
]);
export type PendingApprovalKind = z.infer<typeof PendingApprovalKindSchema>;

export const PendingApprovalSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  requestId: z.string(),
  toolCallId: z.string().optional(),
  kind: PendingApprovalKindSchema,
  toolName: z.string(),
  title: z.string(),
  summary: z.string(),
  riskReason: z.string().optional(),
  input: z.unknown(),
  diffPreview: z.string().optional(),
  clusterId: z.string().optional(),
  riskLevel: ApprovalRiskLevelSchema,
  mountId: z.string().optional(),
  targetPath: z.string().optional(),
  createdAt: z.string(),
  revision: z.number().int().positive().optional(),
  confirmToken: z.string().min(1).optional(),
  invocationId: z.string().min(1).optional(),
  validationError: z.string().optional(),
  expiresAt: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
  editableInput: z.boolean().optional(),
  isProdTarget: z.boolean().optional(),
  requiresReconfirmation: z.boolean().optional(),
  originalInput: z.record(z.unknown()).optional(),
});
export type PendingApproval = z.infer<typeof PendingApprovalSchema>;

export const ApprovalRequestSchema = PendingApprovalSchema.extend({
  title: z.string().optional(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

const ChannelBDecideApproveSchema = z.object({
  approvalId: z.string().min(1),
  action: z.literal("approve"),
  decision: z.enum(["allow", "allow_always"]),
  revision: z.number().int().positive(),
  confirmToken: z.string().trim().min(1),
  reason: z.string().max(500).optional(),
  updatedInput: z.never().optional(),
  allowAlways: z.never().optional(),
});

const ChannelBDecideReconfirmSchema = z.object({
  approvalId: z.string().min(1),
  action: z.literal("reconfirm"),
  decision: z.literal("allow"),
  revision: z.number().int().positive(),
  confirmToken: z.string().trim().min(1),
  reason: z.string().max(500).optional(),
  updatedInput: z.never().optional(),
  allowAlways: z.never().optional(),
});

const ChannelBDecideEditAndApproveSchema = z.object({
  approvalId: z.string().min(1),
  action: z.literal("edit_and_approve"),
  decision: z.literal("allow"),
  revision: z.number().int().positive(),
  confirmToken: z.string().trim().min(1),
  updatedInput: z.record(z.unknown()),
  reason: z.string().max(500).optional(),
  allowAlways: z.never().optional(),
});

const ChannelBDecideRejectSchema = z.object({
  approvalId: z.string().min(1),
  action: z.literal("reject"),
  decision: z.literal("deny"),
  revision: z.number().int().positive(),
  confirmToken: z.string().trim().min(1),
  reason: z.string().max(500).optional(),
  updatedInput: z.never().optional(),
  allowAlways: z.never().optional(),
});

export const ChannelBDecideApprovalRequestSchema = z.discriminatedUnion(
  "action",
  [
    ChannelBDecideApproveSchema,
    ChannelBDecideReconfirmSchema,
    ChannelBDecideEditAndApproveSchema,
    ChannelBDecideRejectSchema,
  ],
);
export type ChannelBDecideApprovalRequest = z.infer<
  typeof ChannelBDecideApprovalRequestSchema
>;

export const LegacyDecideApprovalRequestSchema = z
  .object({
    approvalId: z.string().min(1),
    action: z.never().optional(),
    decision: ApprovalDecisionSchema,
    reason: z.string().max(500).optional(),
    updatedInput: z.record(z.unknown()).optional(),
    revision: z.number().int().positive().optional(),
    confirmToken: z.string().trim().min(1).optional(),
    allowAlways: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.allowAlways === undefined) return;
    const contradictory =
      (val.decision === "allow" && val.allowAlways === true) ||
      (val.decision === "allow_always" && val.allowAlways === false) ||
      ((val.decision === "deny" || val.decision === "upgrade_rwd") &&
        val.allowAlways === true);
    if (contradictory) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["allowAlways"],
        message: `Contradictory allowAlways=${String(val.allowAlways)} with decision="${val.decision}"`,
      });
    }
  });
export type LegacyDecideApprovalRequest = z.infer<
  typeof LegacyDecideApprovalRequestSchema
>;

export const DecideApprovalRequestSchema = z.union([
  ChannelBDecideApprovalRequestSchema,
  LegacyDecideApprovalRequestSchema,
]);
export type DecideApprovalRequest = z.infer<typeof DecideApprovalRequestSchema>;

export const ApprovalDecideRequestSchema = DecideApprovalRequestSchema;
export type ApprovalDecideRequest = DecideApprovalRequest;

export const DecideApprovalResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  code: z.string().optional(),
  retained: z.boolean().optional(),
});
export type DecideApprovalResult = z.infer<typeof DecideApprovalResultSchema>;

export const DialogQuestionOptionSchema = z.object({
  label: z.string(),
  value: z.string(),
  description: z.string().optional(),
});
export type DialogQuestionOption = z.infer<typeof DialogQuestionOptionSchema>;

export const PendingDialogSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  requestId: z.string(),
  title: z.string(),
  prompt: z.string(),
  options: z.array(DialogQuestionOptionSchema),
  allowCustomText: z.boolean(),
  multiSelect: z.boolean(),
  createdAt: z.string(),
});
export type PendingDialog = z.infer<typeof PendingDialogSchema>;

export const AnswerDialogRequestSchema = z.object({
  dialogId: z.string().min(1),
  selectedValues: z.array(z.string()).optional(),
  customText: z.string().optional(),
  cancelled: z.boolean().optional(),
});
export type AnswerDialogRequest = z.infer<typeof AnswerDialogRequestSchema>;

export const ListPendingApprovalsResponseSchema = z.object({
  approvals: z.array(PendingApprovalSchema),
  dialogs: z.array(PendingDialogSchema),
});
export type ListPendingApprovalsResponse = z.infer<
  typeof ListPendingApprovalsResponseSchema
>;

/* -------------------------------------------------------------------------- */
/*  navis.models                                                              */
/* -------------------------------------------------------------------------- */

export const ModelProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  track: ModelTrackSchema,
  provider: z.string().min(1),
  protocol: ModelProtocolSchema,
  baseUrl: z.string(),
  model: z.string(),
  availableModels: z.array(z.string()).default([]),
  modelSpecs: z.array(ModelCapabilitySpecSchema).optional(),
  region: z.string().optional(),
  syncedAt: z.string().optional(),
  authHeader: AuthHeaderModeSchema,
  hasApiKey: z.boolean(),
  isPreset: z.boolean().default(false),
  description: z.string().optional(),
  codingPlanTag: z.string().optional(),
});
export type ModelProfile = z.infer<typeof ModelProfileSchema>;

export const SaveModelProfileRequestSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(80),
  track: ModelTrackSchema,
  provider: z.string().min(1),
  protocol: ModelProtocolSchema.default("anthropic"),
  baseUrl: z.string(),
  model: z.string(),
  availableModels: z.array(z.string()).optional(),
  modelSpecs: z.array(ModelCapabilitySpecSchema).optional(),
  region: z.string().optional(),
  syncedAt: z.string().optional(),
  authHeader: AuthHeaderModeSchema.default("bearer"),
  apiKey: z.string().optional(),
  description: z.string().optional(),
  codingPlanTag: z.string().optional(),
});
export type SaveModelProfileRequest = z.infer<
  typeof SaveModelProfileRequestSchema
>;

export const ModelProbeStepSchema = z.object({
  url: z.string(),
  status: z.number().int().optional(),
  ok: z.boolean(),
  error: z.string().optional(),
});
export type ModelProbeStep = z.infer<typeof ModelProbeStepSchema>;

export const FetchProfileModelsRequestSchema = z.object({
  id: z.string().min(1).optional(),
  baseUrl: z.string().optional(),
  protocol: ModelProtocolSchema.optional(),
  authHeader: AuthHeaderModeSchema.optional(),
  apiKey: z.string().optional(),
  provider: z.string().optional(),
  track: ModelTrackSchema.optional(),
  persist: z.boolean().optional(),
});
export type FetchProfileModelsRequest = z.infer<
  typeof FetchProfileModelsRequestSchema
>;

export const FetchProfileModelsResultSchema = z.object({
  ok: z.boolean(),
  source: z.enum(["remote-api", "curated-catalog", "error"]),
  models: z.array(ModelCapabilitySpecSchema),
  probeSteps: z.array(ModelProbeStepSchema).default([]),
  latencyMs: z.number().nonnegative(),
  message: z.string(),
  syncedAt: z.string().optional(),
});
export type FetchProfileModelsResult = z.infer<
  typeof FetchProfileModelsResultSchema
>;

export const SubagentRoleSchema = z.enum([
  "Explore",
  "Plan",
  "Review",
  "General",
]);
export type SubagentRole = z.infer<typeof SubagentRoleSchema>;

export const SubagentModelSelectionSchema = z.object({
  followMain: z.boolean().default(true),
  profileId: z.string().optional(),
  modelId: z.string().optional(),
  effort: ThinkingEffortLevelSchema.optional(),
});
export type SubagentModelSelection = z.infer<
  typeof SubagentModelSelectionSchema
>;

export const AgentModelConfigSchema = z.object({
  subagentDefault: SubagentModelSelectionSchema.default({ followMain: true }),
  enableRoleOverrides: z.boolean().default(false),
  roleOverrides: z
    .object({
      Explore: SubagentModelSelectionSchema.optional(),
      Plan: SubagentModelSelectionSchema.optional(),
      Review: SubagentModelSelectionSchema.optional(),
      General: SubagentModelSelectionSchema.optional(),
    })
    .default({}),
});
export type AgentModelConfig = z.infer<typeof AgentModelConfigSchema>;

export const DeleteModelProfileRequestSchema = z.object({
  id: z.string().min(1),
});
export type DeleteModelProfileRequest = z.infer<
  typeof DeleteModelProfileRequestSchema
>;

export const TestModelProfileRequestSchema = z.object({
  id: z.string().min(1),
});
export type TestModelProfileRequest = z.infer<
  typeof TestModelProfileRequestSchema
>;

export const TestModelProfileResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  statusCode: z.number().int().optional(),
  message: z.string(),
});
export type TestModelProfileResult = z.infer<
  typeof TestModelProfileResultSchema
>;

export const GatewayStatusSchema = z.object({
  opsDaemonConnected: z.boolean(),
  opsDaemonAddr: z.string().optional(),
});
export type GatewayStatus = z.infer<typeof GatewayStatusSchema>;

export const UsageLedgerEntrySchema = z.object({
  profileId: z.string(),
  profileName: z.string(),
  requests: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
});
export type UsageLedgerEntry = z.infer<typeof UsageLedgerEntrySchema>;

export const UsageSummarySchema = z.object({
  totalRequests: z.number().int().nonnegative(),
  totalInputTokens: z.number().int().nonnegative(),
  totalOutputTokens: z.number().int().nonnegative(),
  totalEstimatedCostUsd: z.number().nonnegative(),
  byProfile: z.array(UsageLedgerEntrySchema),
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;

/* -------------------------------------------------------------------------- */
/*  navis.vm                                                                  */
/* -------------------------------------------------------------------------- */

export const VmBundleDiskStatusSchema = z.object({
  name: z.string(),
  path: z.string(),
  exists: z.boolean(),
  sizeBytes: z.number().nonnegative(),
});
export type VmBundleDiskStatus = z.infer<typeof VmBundleDiskStatusSchema>;

export const VmStatusSchema = z.object({
  platform: z.enum(["win32", "darwin", "linux"]),
  executionMode: ExecutionModeSchema,
  localExecConsented: z.boolean(),
  localExecConsentedAt: z.string().optional(),
  hypervisorAvailable: z.boolean(),
  hypervisorDetail: z.string(),
  servicePipePath: z.string(),
  serviceConnected: z.boolean(),
  serviceDetail: z.string(),
  bundleReady: z.boolean(),
  bundleDir: z.string(),
  bundleDisks: z.array(VmBundleDiskStatusSchema),
  vmRunning: z.boolean(),
  guestConnected: z.boolean(),
  hostMemoryMb: z.number().nonnegative().optional(),
  actionableHint: z.string(),
});
export type VmStatus = z.infer<typeof VmStatusSchema>;

export const SetExecutionModeRequestSchema = z.object({
  mode: ExecutionModeSchema,
  localExecConsent: z
    .object({
      accepted: z.literal(true),
      acknowledgedRisks: z.array(z.string()).min(1),
    })
    .optional(),
});
export type SetExecutionModeRequest = z.infer<
  typeof SetExecutionModeRequestSchema
>;

/* -------------------------------------------------------------------------- */
/*  navis.skills                                                              */
/* -------------------------------------------------------------------------- */

export const SkillInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  tier: z.string(),
  category: z.string(),
  entry: z.string(),
  enabled: z.boolean(),
  source: z.enum(["bundled", "user"]),
});
export type SkillInfo = z.infer<typeof SkillInfoSchema>;

export const ToggleSkillRequestSchema = z.object({
  skillId: z.string().min(1),
  enabled: z.boolean(),
});
export type ToggleSkillRequest = z.infer<typeof ToggleSkillRequestSchema>;

/* -------------------------------------------------------------------------- */
/*  navis.mcp                                                                 */
/* -------------------------------------------------------------------------- */

export const McpToolInfoSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
});
export type McpToolInfo = z.infer<typeof McpToolInfoSchema>;

export const McpServerConfigSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  transport: z.enum(["stdio", "http"]),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
  envKeys: z.array(z.string()).default([]),
  enabled: z.boolean(),
  builtIn: z.boolean().default(false),
  status: z.enum(["connected", "stopped", "error", "starting"]),
  toolCount: z.number().int().nonnegative().default(0),
  tools: z.array(McpToolInfoSchema).default([]),
  lastError: z.string().optional(),
});
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export const AddMcpServerRequestSchema = z.object({
  name: z.string().min(1).max(60),
  transport: z.enum(["stdio", "http"]),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().url().optional(),
  env: z.record(z.string()).optional(),
});
export type AddMcpServerRequest = z.infer<typeof AddMcpServerRequestSchema>;

export const RemoveMcpServerRequestSchema = z.object({
  serverId: z.string().min(1),
});
export type RemoveMcpServerRequest = z.infer<
  typeof RemoveMcpServerRequestSchema
>;

export const ToggleMcpServerRequestSchema = z.object({
  serverId: z.string().min(1),
  enabled: z.boolean(),
});
export type ToggleMcpServerRequest = z.infer<
  typeof ToggleMcpServerRequestSchema
>;

export const ReloadMcpServerRequestSchema = z.object({
  serverId: z.string().min(1),
});
export type ReloadMcpServerRequest = z.infer<
  typeof ReloadMcpServerRequestSchema
>;

/* -------------------------------------------------------------------------- */
/*  navis.schedules                                                           */
/* -------------------------------------------------------------------------- */

export const ScheduleItemSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  cron: z.string().min(1),
  prompt: z.string().min(1),
  profileId: z.string(),
  model: z.string().optional(),
  readOnly: z.boolean().default(true),
  enabled: z.boolean(),
  lastRunAt: z.string().optional(),
  lastStatus: z.enum(["never", "running", "ok", "error"]).default("never"),
  lastSessionId: z.string().optional(),
  createdAt: z.string(),
});
export type ScheduleItem = z.infer<typeof ScheduleItemSchema>;

export const CreateScheduleRequestSchema = z.object({
  name: z.string().min(1).max(100),
  cron: z.string().min(1),
  prompt: z.string().min(1),
  profileId: z.string().optional(),
  model: z.string().optional(),
  readOnly: z.boolean().default(true),
});
export type CreateScheduleRequest = z.infer<typeof CreateScheduleRequestSchema>;

export const ToggleScheduleRequestSchema = z.object({
  scheduleId: z.string().min(1),
  enabled: z.boolean(),
});
export type ToggleScheduleRequest = z.infer<typeof ToggleScheduleRequestSchema>;

export const ScheduleIdRequestSchema = z.object({
  scheduleId: z.string().min(1),
});
export type ScheduleIdRequest = z.infer<typeof ScheduleIdRequestSchema>;

/* -------------------------------------------------------------------------- */
/*  navis.vm (configure & proxy)                                              */
/* -------------------------------------------------------------------------- */

export const VmConfigureRequestSchema = z.object({
  memoryMb: z.number().int().nonnegative().max(65536).optional(),
  cpuCount: z.number().int().nonnegative().max(64).optional(),
  idleTimeoutSec: z.number().int().nonnegative().max(86400).optional(),
  hideGlobs: z.array(z.string()).optional(),
  bundleDir: z.string().optional(),
  sessionDataPath: z.string().optional(),
});
export type VmConfigureRequest = z.infer<typeof VmConfigureRequestSchema>;

export const VmRefreshProxyRequestSchema = z.object({
  httpProxy: z.string().optional(),
  httpsProxy: z.string().optional(),
  noProxy: z.string().optional(),
});
export type VmRefreshProxyRequest = z.infer<
  typeof VmRefreshProxyRequestSchema
>;

/* -------------------------------------------------------------------------- */
/*  navis.settings                                                            */
/* -------------------------------------------------------------------------- */

export const ThemeModeSchema = z.enum(["system", "light", "dark"]);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const InterfaceFontSchema = z.enum([
  "system",
  "sans",
  "mono",
  "readable",
]);
export type InterfaceFont = z.infer<typeof InterfaceFontSchema>;

export const ResponseFontSchema = z.enum([
  "match",
  "sans",
  "serif",
  "mono",
  "readable",
]);
export type ResponseFont = z.infer<typeof ResponseFontSchema>;

export const ChatWidthSchema = z.enum(["narrow", "medium", "wide"]);
export type ChatWidth = z.infer<typeof ChatWidthSchema>;

export const MotionPreferenceSchema = z.enum(["system", "reduced"]);
export type MotionPreference = z.infer<typeof MotionPreferenceSchema>;

export const SendKeySchema = z.enum(["enter", "mod+enter"]);
export type SendKey = z.infer<typeof SendKeySchema>;

export const ProxyModeSchema = z.enum(["system", "custom", "direct"]);
export type ProxyMode = z.infer<typeof ProxyModeSchema>;

export const NotificationSoundSchema = z.enum(["system", "none"]);
export type NotificationSound = z.infer<typeof NotificationSoundSchema>;

export const DEFAULT_HIDE_GLOBS = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  ".ssh/**",
  ".aws/**",
] as const;

export const AppSettingsSchema = z.object({
  // Appearance & Accessibility
  theme: ThemeModeSchema.default("dark"),
  interfaceFont: InterfaceFontSchema.default("system"),
  responseFont: ResponseFontSchema.default("match"),
  chatWidth: ChatWidthSchema.default("medium"),
  zoomFactor: z.number().min(0.8).max(1.5).default(1),
  reducedMotion: MotionPreferenceSchema.default("system"),
  autoScrollOnSend: z.boolean().default(true),

  // Personalization
  displayName: z.string().max(80).default(""),
  workRole: z.string().max(120).default(""),
  globalInstructions: z.string().max(8000).default(""),
  memoryEnabled: z.boolean().default(true),
  memoryAutoExtract: z.boolean().default(true),

  // Capabilities
  defaultThinkingEnabled: z.boolean().default(true),
  defaultThinkingEffort: ThinkingEffortLevelSchema.default("high"),
  autoOpenOutputs: z.boolean().default(false),
  renderDiagrams: z.boolean().default(true),
  sendKey: SendKeySchema.default("enter"),

  // Notifications
  notificationsEnabled: z.boolean().default(true),
  notifyOnTurnComplete: z.boolean().default(true),
  notifyOnApprovalNeeded: z.boolean().default(true),
  notifyOnScheduleRun: z.boolean().default(true),
  notificationSound: NotificationSoundSchema.default("system"),
  flashTaskbarOnNotify: z.boolean().default(true),

  // Cowork
  defaultPermissionMode: PermissionModeSchema.default("auto"),
  trustedFolders: z.array(z.string()).default([]),
  hideGlobs: z.array(z.string()).default([...DEFAULT_HIDE_GLOBS]),
  proxyMode: ProxyModeSchema.default("system"),
  httpProxy: z.string().default(""),
  httpsProxy: z.string().default(""),
  noProxy: z.string().default(""),

  // Desktop app
  launchAtLogin: z.boolean().default(false),
  keepInTray: z.boolean().default(true),
  quickEntryShortcut: z.string().default("Alt+Space"),
  keepAwakeWhileRunning: z.boolean().default(false),
  askWhereToSaveDownloads: z.boolean().default(true),
  shortcuts: z.record(z.string()).default({}),

  // Developer / Micro-VM
  vmMemoryMb: z.number().int().nonnegative().max(65536).default(0),
  vmCpuCount: z.number().int().nonnegative().max(64).default(0),
  vmIdleTimeoutSec: z.number().int().nonnegative().max(86400).default(1800),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const AppSettingsPatchSchema = AppSettingsSchema.partial();
export type AppSettingsPatch = z.infer<typeof AppSettingsPatchSchema>;

export const DEFAULT_APP_SETTINGS: AppSettings = AppSettingsSchema.parse({});

export const OpenConfigFileRequestSchema = z.object({
  target: z.enum(["mcp", "settings", "logs", "dataDir", "memory"]),
});
export type OpenConfigFileRequest = z.infer<typeof OpenConfigFileRequestSchema>;

export const PruneInactiveSessionsRequestSchema = z.object({
  olderThanDays: z.number().int().min(1).max(365).default(30),
  dryRun: z.boolean().default(false),
});
export type PruneInactiveSessionsRequest = z.infer<
  typeof PruneInactiveSessionsRequestSchema
>;

export const PruneInactiveSessionsResultSchema = z.object({
  ok: z.boolean(),
  matchedCount: z.number().int().nonnegative(),
  freedBytes: z.number().nonnegative(),
  deletedIds: z.array(z.string()),
});
export type PruneInactiveSessionsResult = z.infer<
  typeof PruneInactiveSessionsResultSchema
>;

export const ExportDataResultSchema = z.object({
  ok: z.boolean(),
  cancelled: z.boolean().optional(),
  exportedPath: z.string().optional(),
  itemCount: z.number().int().nonnegative().optional(),
  error: z.string().optional(),
});
export type ExportDataResult = z.infer<typeof ExportDataResultSchema>;

/* -------------------------------------------------------------------------- */
/*  navis.storage                                                             */
/* -------------------------------------------------------------------------- */

export const StorageInfoSchema = z.object({
  isCustomRoot: z.boolean(),
  rootDir: z.string(),
  dataDir: z.string(),
  vmBundleDir: z.string(),
  defaultDataDir: z.string(),
  defaultVmBundleDir: z.string(),
  canRelocate: z.boolean(),
  blockedReason: z.string().optional(),
  diskFreeBytes: z.number().nonnegative(),
  diskTotalBytes: z.number().nonnegative(),
});
export type StorageInfo = z.infer<typeof StorageInfoSchema>;

export const StorageRuntimeArtifactItemSchema = z.object({
  name: z.string(),
  label: z.string(),
  category: z.enum(["workspace_image", "data_disk", "other"]),
  exists: z.boolean(),
  sizeBytes: z.number().nonnegative(),
});
export type StorageRuntimeArtifactItem = z.infer<
  typeof StorageRuntimeArtifactItemSchema
>;

export const StorageBreakdownSchema = z.object({
  scannedAt: z.string(),
  totalBytes: z.number().nonnegative(),
  dataDir: z.string(),
  vmBundleDir: z.string(),
  coworkTasks: z.object({
    totalBytes: z.number().nonnegative(),
    sessionCount: z.number().int().nonnegative(),
    inactive30dBytes: z.number().nonnegative(),
    inactive30dCount: z.number().int().nonnegative(),
    transcriptsBytes: z.number().nonnegative(),
    uploadsBytes: z.number().nonnegative(),
    outputsBytes: z.number().nonnegative(),
    metadataAndDbBytes: z.number().nonnegative(),
  }),
  runtime: z.object({
    totalBytes: z.number().nonnegative(),
    items: z.array(StorageRuntimeArtifactItemSchema),
  }),
  cachesAndLogs: z.object({
    totalBytes: z.number().nonnegative(),
    logsBytes: z.number().nonnegative(),
    webCacheBytes: z.number().nonnegative(),
    otherBytes: z.number().nonnegative(),
  }),
});
export type StorageBreakdown = z.infer<typeof StorageBreakdownSchema>;

export const StorageTargetPickResultSchema = z.object({
  cancelled: z.boolean(),
  path: z.string().optional(),
  valid: z.boolean().optional(),
  error: z.string().optional(),
  errorCode: z.string().optional(),
  targetFreeBytes: z.number().nonnegative().optional(),
  requiredBytes: z.number().nonnegative().optional(),
});
export type StorageTargetPickResult = z.infer<
  typeof StorageTargetPickResultSchema
>;

export const StorageRelocateRequestSchema = z.object({
  targetRootDir: z.string().min(1),
  cleanupOld: z.boolean().default(false),
});
export type StorageRelocateRequest = z.infer<
  typeof StorageRelocateRequestSchema
>;

export const StorageResetRequestSchema = z.object({
  cleanupOld: z.boolean().default(false),
});
export type StorageResetRequest = z.infer<typeof StorageResetRequestSchema>;

export const StorageRelocateResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  errorCode: z.string().optional(),
  rootDir: z.string().optional(),
  dataDir: z.string().optional(),
  vmBundleDir: z.string().optional(),
  relaunching: z.boolean().optional(),
  hotRebound: z.boolean().optional(),
});
export type StorageRelocateResult = z.infer<typeof StorageRelocateResultSchema>;

export const StorageMigrationPhaseSchema = z.enum([
  "validating",
  "stopping",
  "copying",
  "rewriting",
  "switching",
  "cleaning",
  "restarting",
  "done",
  "error",
]);
export type StorageMigrationPhase = z.infer<typeof StorageMigrationPhaseSchema>;

export const StorageMigrationProgressSchema = z.object({
  phase: StorageMigrationPhaseSchema,
  copiedBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
  copiedFiles: z.number().int().nonnegative(),
  totalFiles: z.number().int().nonnegative(),
  currentItem: z.string().optional(),
  message: z.string(),
});
export type StorageMigrationProgress = z.infer<
  typeof StorageMigrationProgressSchema
>;

export * from "./k8sSchemas.js";
export * from "./sshSchemas.js";

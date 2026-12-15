import { z } from "zod";

/* -------------------------------------------------------------------------- */
/*  navis.ssh — SFTP Entries, File Operations, Privilege & Transfers          */
/* -------------------------------------------------------------------------- */

export const SshSftpEntryKindSchema = z.enum([
  "file",
  "dir",
  "symlink",
  "other",
]);
export type SshSftpEntryKind = z.infer<typeof SshSftpEntryKindSchema>;

export const SshSftpEntrySchema = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  kind: SshSftpEntryKindSchema,
  size: z.number().nonnegative(),
  mode: z.number().int().nonnegative(),
  modeText: z.string().optional(),
  uid: z.number().int().nonnegative().optional(),
  gid: z.number().int().nonnegative().optional(),
  owner: z.string().optional(),
  group: z.string().optional(),
  modifiedAt: z.string(),
  linkTarget: z.string().optional(),
  isHidden: z.boolean().default(false),
});
export type SshSftpEntry = z.infer<typeof SshSftpEntrySchema>;

export const SshSftpListRequestSchema = z.object({
  hostId: z.string().min(1),
  path: z.string().default("."),
  showHidden: z.boolean().optional(),
});
export type SshSftpListRequest = z.infer<typeof SshSftpListRequestSchema>;

export const SshSftpListResultSchema = z.object({
  path: z.string(),
  realPath: z.string(),
  entries: z.array(SshSftpEntrySchema),
  elevated: z.boolean().default(false),
});
export type SshSftpListResult = z.infer<typeof SshSftpListResultSchema>;

export const SshSftpStatRequestSchema = z.object({
  hostId: z.string().min(1),
  path: z.string().min(1),
});
export type SshSftpStatRequest = z.infer<typeof SshSftpStatRequestSchema>;

export const SshSftpMkdirRequestSchema = z.object({
  hostId: z.string().min(1),
  path: z.string().min(1),
  recursive: z.boolean().default(true),
});
export type SshSftpMkdirRequest = z.infer<typeof SshSftpMkdirRequestSchema>;

export const SshSftpRenameRequestSchema = z.object({
  hostId: z.string().min(1),
  oldPath: z.string().min(1),
  newPath: z.string().min(1),
});
export type SshSftpRenameRequest = z.infer<typeof SshSftpRenameRequestSchema>;

export const SshSftpDeleteRequestSchema = z.object({
  hostId: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1),
  recursive: z.boolean().default(false),
});
export type SshSftpDeleteRequest = z.infer<typeof SshSftpDeleteRequestSchema>;

export const SshSftpChmodChownRequestSchema = z
  .object({
    hostId: z.string().min(1),
    path: z.string().min(1),
    mode: z.number().int().min(0).max(0o7777).optional(),
    owner: z.string().max(128).optional(),
    group: z.string().max(128).optional(),
    recursive: z.boolean().default(false),
    useSudo: z.boolean().default(false),
  })
  .refine(
    (v) =>
      v.mode !== undefined ||
      (v.owner !== undefined && v.owner.length > 0) ||
      (v.group !== undefined && v.group.length > 0),
    {
      message: "At least one of mode, owner, or group must be provided",
    },
  );
export type SshSftpChmodChownRequest = z.infer<
  typeof SshSftpChmodChownRequestSchema
>;

export const SshSftpReadFileRequestSchema = z.object({
  hostId: z.string().min(1),
  path: z.string().min(1),
  maxBytes: z
    .number()
    .int()
    .positive()
    .max(10 * 1024 * 1024)
    .optional(),
  encoding: z.enum(["utf-8", "gbk", "base64"]).default("utf-8"),
});
export type SshSftpReadFileRequest = z.infer<
  typeof SshSftpReadFileRequestSchema
>;

export const SshSftpReadFileResultSchema = z.object({
  path: z.string(),
  content: z.string(),
  encoding: z.enum(["utf-8", "gbk", "base64"]),
  lineEnding: z.enum(["lf", "crlf", "mixed", "none"]).default("lf"),
  sizeBytes: z.number().int().nonnegative(),
  mode: z.number().int().nonnegative().optional(),
  modifiedAt: z.string().optional(),
  isBinary: z.boolean().default(false),
});
export type SshSftpReadFileResult = z.infer<typeof SshSftpReadFileResultSchema>;

export const SshSftpWriteFileRequestSchema = z.object({
  hostId: z.string().min(1),
  path: z.string().min(1),
  content: z.string(),
  encoding: z.enum(["utf-8", "gbk", "base64"]).default("utf-8"),
  preserveMode: z.boolean().default(true),
  expectedModifiedAt: z.string().optional(),
});
export type SshSftpWriteFileRequest = z.infer<
  typeof SshSftpWriteFileRequestSchema
>;

export const SshSftpWriteFileResultSchema = z.object({
  ok: z.boolean(),
  path: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  modifiedAt: z.string().optional(),
});
export type SshSftpWriteFileResult = z.infer<
  typeof SshSftpWriteFileResultSchema
>;

export const SshSftpExtractRequestSchema = z.object({
  hostId: z.string().min(1),
  archivePath: z.string().min(1),
  targetDir: z.string().optional(),
});
export type SshSftpExtractRequest = z.infer<typeof SshSftpExtractRequestSchema>;

export const SshSftpSetPrivilegeRequestSchema = z.object({
  hostId: z.string().min(1),
  elevated: z.boolean(),
  sudoPassword: z.string().optional(),
});
export type SshSftpSetPrivilegeRequest = z.infer<
  typeof SshSftpSetPrivilegeRequestSchema
>;

export const SshSftpPrivilegeStatusSchema = z.object({
  hostId: z.string().min(1),
  elevated: z.boolean(),
  verifiedUid: z.number().int().nonnegative().optional(),
  generation: z.number().int().nonnegative().default(0),
  sftpServerPath: z.string().optional(),
});
export type SshSftpPrivilegeStatus = z.infer<
  typeof SshSftpPrivilegeStatusSchema
>;

export const SshTransferDirectionSchema = z.enum([
  "upload",
  "download",
  "cross",
]);
export type SshTransferDirection = z.infer<typeof SshTransferDirectionSchema>;

export const SshTransferModeSchema = z.enum(["file", "archive", "cross"]);
export type SshTransferMode = z.infer<typeof SshTransferModeSchema>;

export const SshTransferStatusSchema = z.enum([
  "queued",
  "running",
  "paused",
  "conflict",
  "completed",
  "failed",
  "cancelled",
]);
export type SshTransferStatus = z.infer<typeof SshTransferStatusSchema>;

export const SshTransferConflictPolicySchema = z.enum([
  "ask",
  "overwrite",
  "skip",
  "rename",
]);
export type SshTransferConflictPolicy = z.infer<
  typeof SshTransferConflictPolicySchema
>;

export const SshTransferJobSchema = z.object({
  id: z.string().min(1),
  hostId: z.string().min(1),
  targetHostId: z.string().nullable().optional(),
  direction: SshTransferDirectionSchema,
  mode: SshTransferModeSchema,
  localPath: z.string(),
  remotePath: z.string(),
  status: SshTransferStatusSchema,
  bytesDone: z.number().nonnegative().default(0),
  bytesTotal: z.number().nonnegative().default(0),
  speedBps: z.number().nonnegative().default(0),
  currentFile: z.string().optional(),
  conflictPolicy: SshTransferConflictPolicySchema.default("ask"),
  errorText: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string(),
});
export type SshTransferJob = z.infer<typeof SshTransferJobSchema>;

export const SshSftpStartUploadRequestSchema = z.object({
  hostId: z.string().min(1),
  localPaths: z.array(z.string().min(1)).min(1),
  remoteDir: z.string().min(1),
  mode: z.enum(["file", "archive"]).default("file"),
  conflictPolicy: SshTransferConflictPolicySchema.default("ask"),
  symlinkPolicy: z.enum(["reject", "skip"]).default("reject"),
});
export type SshSftpStartUploadRequest = z.infer<
  typeof SshSftpStartUploadRequestSchema
>;

export const SshSftpStartDownloadRequestSchema = z.object({
  hostId: z.string().min(1),
  remotePaths: z.array(z.string().min(1)).min(1),
  localDir: z.string().min(1),
  mode: z.enum(["file", "archive"]).default("file"),
  conflictPolicy: SshTransferConflictPolicySchema.default("ask"),
});
export type SshSftpStartDownloadRequest = z.infer<
  typeof SshSftpStartDownloadRequestSchema
>;

export const SshSftpStartCrossTransferRequestSchema = z.object({
  sourceHostId: z.string().min(1),
  sourcePaths: z.array(z.string().min(1)).min(1),
  targetHostId: z.string().min(1),
  targetDir: z.string().min(1),
  conflictPolicy: SshTransferConflictPolicySchema.default("ask"),
});
export type SshSftpStartCrossTransferRequest = z.infer<
  typeof SshSftpStartCrossTransferRequestSchema
>;

export const SshSftpControlTransferRequestSchema = z.object({
  jobId: z.string().min(1),
  action: z.enum(["pause", "resume", "cancel", "retry", "remove"]),
});
export type SshSftpControlTransferRequest = z.infer<
  typeof SshSftpControlTransferRequestSchema
>;

export const SshSftpControlTransferResultSchema = z.object({
  ok: z.boolean(),
  job: SshTransferJobSchema.optional(),
});
export type SshSftpControlTransferResult = z.infer<
  typeof SshSftpControlTransferResultSchema
>;

export const SshSftpListTransfersRequestSchema = z.object({
  hostId: z.string().min(1).optional(),
  status: SshTransferStatusSchema.optional(),
});
export type SshSftpListTransfersRequest = z.infer<
  typeof SshSftpListTransfersRequestSchema
>;

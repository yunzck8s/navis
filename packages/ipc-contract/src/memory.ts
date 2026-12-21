import { z } from "zod";

export const MEMORY_INDEX_FILE = "MEMORY.md";
export const MEMORY_INDEX_SOFT_MAX_LINES = 200;
export const MEMORY_INDEX_SOFT_MAX_BYTES = 16_384;
export const MEMORY_FILE_MAX_BYTES = 262_144;
export const MEMORY_MAX_FILES_PER_SCOPE = 200;

const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const MEMORY_FILE_RE = /^(?:MEMORY|[a-zA-Z0-9][a-zA-Z0-9._-]{0,115})\.md$/;

export function isValidMemoryFileName(file: string): boolean {
  if (!file || typeof file !== "string") return false;
  if (file.includes("/") || file.includes("\\") || file.includes("\0") || file.includes("..")) {
    return false;
  }
  if (WINDOWS_RESERVED_BASENAME_RE.test(file)) return false;
  return MEMORY_FILE_RE.test(file);
}

export const MemoryScopeKindSchema = z.enum(["global", "workspace"]);
export type MemoryScopeKind = z.infer<typeof MemoryScopeKindSchema>;

export const MemoryScopeIdSchema = z.string().regex(/^(?:global|ws-[a-f0-9]{12})$/);
export type MemoryScopeId = z.infer<typeof MemoryScopeIdSchema>;

export const MemoryTopicTypeSchema = z.enum(["user", "feedback", "project", "reference"]);
export type MemoryTopicType = z.infer<typeof MemoryTopicTypeSchema>;

export const MemoryFileNameSchema = z
  .string()
  .min(4)
  .max(120)
  .refine(isValidMemoryFileName, "无效的记忆文件名（仅允许不含路径的 .md 文件名）。");

export const MemoryScopeInfoSchema = z.object({
  scopeId: MemoryScopeIdSchema,
  kind: MemoryScopeKindSchema,
  label: z.string(),
  workspacePath: z.string().optional(),
  fileCount: z.number().int().nonnegative(),
  indexBytes: z.number().int().nonnegative(),
  indexLines: z.number().int().nonnegative(),
  updatedAt: z.string().optional(),
  active: z.boolean().optional(),
});
export type MemoryScopeInfo = z.infer<typeof MemoryScopeInfoSchema>;

export const MemoryFileSummarySchema = z.object({
  scopeId: MemoryScopeIdSchema,
  file: MemoryFileNameSchema,
  isIndex: z.boolean(),
  name: z.string().optional(),
  description: z.string().optional(),
  type: MemoryTopicTypeSchema.optional(),
  bytes: z.number().int().nonnegative(),
  lines: z.number().int().nonnegative(),
  updatedAt: z.string(),
  sha256: z.string(),
});
export type MemoryFileSummary = z.infer<typeof MemoryFileSummarySchema>;

export const MemoryFileContentSchema = MemoryFileSummarySchema.extend({
  content: z.string(),
});
export type MemoryFileContent = z.infer<typeof MemoryFileContentSchema>;

export const MemoryChangedEventSchema = z.object({
  scopeId: MemoryScopeIdSchema.optional(),
  file: z.string().optional(),
  reason: z.enum(["write", "delete", "consolidate", "reset", "migrate", "rebind"]),
  timestamp: z.string(),
});
export type MemoryChangedEvent = z.infer<typeof MemoryChangedEventSchema>;

export const MemoryListScopesRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128).optional(),
  })
  .strict()
  .optional();
export type MemoryListScopesRequest = z.infer<typeof MemoryListScopesRequestSchema>;

export const MemoryListFilesRequestSchema = z
  .object({
    scopeId: MemoryScopeIdSchema,
  })
  .strict();
export type MemoryListFilesRequest = z.infer<typeof MemoryListFilesRequestSchema>;

export const MemoryReadFileRequestSchema = z
  .object({
    scopeId: MemoryScopeIdSchema,
    file: MemoryFileNameSchema,
  })
  .strict();
export type MemoryReadFileRequest = z.infer<typeof MemoryReadFileRequestSchema>;

export const MemoryWriteFileRequestSchema = z
  .object({
    scopeId: MemoryScopeIdSchema,
    file: MemoryFileNameSchema,
    content: z.string().max(MEMORY_FILE_MAX_BYTES),
    expectedSha256: z.string().max(128).optional(),
  })
  .strict();
export type MemoryWriteFileRequest = z.infer<typeof MemoryWriteFileRequestSchema>;

export const MemoryDeleteFileRequestSchema = z
  .object({
    scopeId: MemoryScopeIdSchema,
    file: MemoryFileNameSchema,
  })
  .strict();
export type MemoryDeleteFileRequest = z.infer<typeof MemoryDeleteFileRequestSchema>;

export const MemoryConsolidateRequestSchema = z
  .object({
    scopeId: MemoryScopeIdSchema,
    sessionId: z.string().min(1).max(128).optional(),
  })
  .strict();
export type MemoryConsolidateRequest = z.infer<typeof MemoryConsolidateRequestSchema>;

export const MemoryConsolidateResultSchema = z.object({
  ok: z.boolean(),
  scopeId: MemoryScopeIdSchema,
  summary: z.string(),
  changedFiles: z.array(z.string()),
  usedModel: z.boolean(),
  error: z.string().optional(),
});
export type MemoryConsolidateResult = z.infer<typeof MemoryConsolidateResultSchema>;

export const MemoryResetRequestSchema = z
  .object({
    scopeId: MemoryScopeIdSchema.optional(),
  })
  .strict()
  .optional();
export type MemoryResetRequest = z.infer<typeof MemoryResetRequestSchema>;

export const MemoryOpenFolderRequestSchema = z
  .object({
    scopeId: MemoryScopeIdSchema.optional(),
  })
  .strict()
  .optional();
export type MemoryOpenFolderRequest = z.infer<typeof MemoryOpenFolderRequestSchema>;

export const SetSessionMemoryEnabledRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    enabled: z.boolean(),
  })
  .strict();
export type SetSessionMemoryEnabledRequest = z.infer<
  typeof SetSessionMemoryEnabledRequestSchema
>;

export interface LoadedMemoryFileInfo {
  scopeId: string;
  scopeLabel: string;
  file: string;
  bytes: number;
  lines: number;
  truncated: boolean;
  preview: string;
}

export interface MemoryScopeSnapshot {
  scopeId: MemoryScopeId;
  kind: MemoryScopeKind;
  label: string;
  workspacePath?: string;
  indexContent: string;
  indexBytes: number;
  indexLines: number;
  truncated: boolean;
  topics: Array<{
    file: string;
    name?: string;
    description?: string;
    type?: MemoryTopicType;
    bytes: number;
  }>;
}

export interface MemoryPromptSnapshot {
  enabled: boolean;
  scopes: MemoryScopeSnapshot[];
}

export interface MemoryApi {
  listScopes(req?: MemoryListScopesRequest): Promise<MemoryScopeInfo[]>;
  listFiles(req: MemoryListFilesRequest): Promise<MemoryFileSummary[]>;
  readFile(req: MemoryReadFileRequest): Promise<MemoryFileContent>;
  writeFile(req: MemoryWriteFileRequest): Promise<MemoryFileContent>;
  deleteFile(req: MemoryDeleteFileRequest): Promise<{ ok: boolean; indexUpdated: boolean }>;
  consolidate(req: MemoryConsolidateRequest): Promise<MemoryConsolidateResult>;
  reset(req?: MemoryResetRequest): Promise<{ ok: boolean; deletedFiles: number }>;
  openFolder(req?: MemoryOpenFolderRequest): Promise<{ ok: boolean; path?: string; error?: string }>;
  onChanged(listener: (event: MemoryChangedEvent) => void): () => void;
}

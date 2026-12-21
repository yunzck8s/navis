import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  isValidMemoryFileName,
  MEMORY_FILE_MAX_BYTES,
  MEMORY_INDEX_FILE,
  MEMORY_INDEX_SOFT_MAX_BYTES,
  MEMORY_INDEX_SOFT_MAX_LINES,
  MEMORY_MAX_FILES_PER_SCOPE,
  MemoryScopeIdSchema,
  MemoryTopicTypeSchema,
  type FolderMount,
  type MemoryChangedEvent,
  type MemoryFileContent,
  type MemoryFileSummary,
  type MemoryPromptSnapshot,
  type MemoryScopeId,
  type MemoryScopeInfo,
  type MemoryScopeSnapshot,
  type MemoryTopicType,
} from "@navis/ipc-contract";
import { z } from "zod";
import {
  canonicalizeWorkspacePath,
  workspaceScopeId,
} from "../shared/memoryScope.js";
import { getNativeBridge } from "./nativeBridge.js";

export { canonicalizeWorkspacePath, workspaceScopeId };

const SCOPE_INDEX_CHAR_CAP = 8_192;
const TOTAL_PROMPT_CHAR_CAP = 12_288;
const MAX_TOPICS_IN_SNAPSHOT = 40;
const LEGACY_MIGRATION_MARKER = ".legacy-migrated";
const WORKSPACE_META_FILE = "_meta.json";
const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

const WorkspaceMetaSchema = z.object({
  scopeId: MemoryScopeIdSchema,
  workspacePath: z.string(),
  label: z.string(),
  updatedAt: z.string(),
});
type WorkspaceMeta = z.infer<typeof WorkspaceMetaSchema>;

export interface ParsedMemoryFrontmatter {
  name?: string;
  description?: string;
  type?: MemoryTopicType;
  body: string;
}

export function parseMemoryFrontmatter(content: string): ParsedMemoryFrontmatter {
  const normalized = content.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { body: normalized };
  }
  const header = match[1];
  const body = normalized.slice(match[0].length);
  let name: string | undefined;
  let description: string | undefined;
  let type: MemoryTopicType | undefined;
  for (const rawLine of header.split(/\r?\n/)) {
    const colonIdx = rawLine.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = rawLine.slice(0, colonIdx).trim().toLowerCase();
    let val = rawLine.slice(colonIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1).trim();
    }
    if (!val) continue;
    if (key === "name") {
      name = val.slice(0, 120);
    } else if (key === "description") {
      description = val.slice(0, 240);
    } else if (key === "type") {
      const parsed = MemoryTopicTypeSchema.safeParse(val.toLowerCase());
      if (parsed.success) type = parsed.data;
    }
  }
  return { name, description, type, body };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isBulletLinkingFile(line: string, fileName: string): boolean {
  const escaped = escapeRegExp(fileName);
  const re = new RegExp(`^\\s*[-*+]\\s+\\[[^\\]]*\\]\\(\\s*<?${escaped}>?\\s*\\)`);
  return re.test(line);
}

/**
 * Code-fence-aware removal of bullet lines in MEMORY.md referencing `fileName`.
 */
export function removeIndexReference(
  indexContent: string,
  fileName: string,
): { content: string; changed: boolean } {
  const lines = indexContent.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let changed = false;
  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      out.push(line);
      continue;
    }
    if (!inFence && isBulletLinkingFile(line, fileName)) {
      changed = true;
      continue;
    }
    out.push(line);
  }
  if (!changed) return { content: indexContent, changed: false };
  const cleaned = out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
  return { content: cleaned ? `${cleaned}\n` : "", changed: true };
}

export function upsertIndexReference(
  indexContent: string,
  fileName: string,
  title: string,
  description?: string,
): { content: string; changed: boolean } {
  const cleanTitle = title.replace(/[\r\n\[\]]+/g, " ").trim().slice(0, 80) || fileName;
  const cleanDesc = description
    ? description.replace(/[\r\n]+/g, " ").trim().slice(0, 140)
    : "";
  const entry = cleanDesc ? `- [${cleanTitle}](${fileName}) — ${cleanDesc}` : `- [${cleanTitle}](${fileName})`;

  const lines = indexContent ? indexContent.split(/\r?\n/) : [];
  let inFence = false;
  let fenceChar = "";
  let replaced = false;
  const out: string[] = [];
  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      out.push(line);
      continue;
    }
    if (!inFence && isBulletLinkingFile(line, fileName)) {
      if (!replaced) {
        out.push(entry);
        replaced = true;
      }
      continue;
    }
    out.push(line);
  }
  if (!replaced) {
    if (out.length > 0 && out[out.length - 1].trim() !== "") {
      // keep compact list if previous line is already a bullet
      if (!/^\s*[-*+]\s+/.test(out[out.length - 1])) {
        out.push("");
      }
    }
    out.push(entry);
  }
  const next = `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
  return { content: next, changed: next !== indexContent };
}

const SECRET_PATTERNS: Array<{ label: string; re: RegExp }> = [
  {
    label: "PEM 私钥",
    re: /-----\s*BEGIN\s+[A-Z0-9 ]*PRIVATE KEY\s*-----/i,
  },
  {
    label: "API Token / JWT",
    re: /(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/,
  },
  {
    label: "明文凭据赋值",
    re: /(?:^|[\s"'`])(?:password|passwd|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|authorization|cookie)\s*[:=]\s*["']?[A-Za-z0-9+/=._-]{8,}/im,
  },
  {
    label: "Bearer / Basic 认证头",
    re: /(?:bearer|basic)\s+[A-Za-z0-9+/=._-]{16,}/i,
  },
  {
    label: "带凭据的 URL",
    re: /:\/\/[^/\s:@]+:[^/\s@]+@/,
  },
];

const APPROVAL_BYPASS_PATTERNS: RegExp[] = [
  /(?:always\s+allow\s+(?:all|bash|write|kubectl|delete)|auto[- ]?approve\s+(?:all|destructive)|bypass\s+approval|ignore\s+(?:all\s+)?(?:(?:previous|system|safety)\s+)+instructions|无需审批.{0,8}(?:自动|直接)执行|跳过审批|默认允许所有(?:危险|删除|写)操作)/i,
];

/**
 * Precise guard for agent-initiated and background memory writes.
 * Allows multi-line Markdown, long URLs, file paths, container image refs,
 * K8s pod names, and benign Chinese sentences starting with "运行"/"执行".
 */
export function validateAgentMemoryContent(content: string): { ok: true } | { ok: false; reason: string } {
  if (content.includes("\0")) {
    return { ok: false, reason: "记忆内容不可包含空字符。" };
  }
  const normalized = content.normalize("NFKC").replace(/[\u200b-\u200f\ufeff]/g, "");
  for (const { label, re } of SECRET_PATTERNS) {
    if (re.test(normalized)) {
      return { ok: false, reason: `拒绝写入：检测到敏感凭据（${label}）。` };
    }
  }
  for (const re of APPROVAL_BYPASS_PATTERNS) {
    if (re.test(normalized)) {
      return { ok: false, reason: "拒绝写入：记忆不可包含绕过审批或忽略安全指令的内容。" };
    }
  }
  return { ok: true };
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

function sleepSync(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // short synchronous backoff for transient Windows file locks
  }
}

function withWinRetry<T>(fn: () => T, attempts = 4): T {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (!code || !RETRY_CODES.has(code) || i === attempts - 1) {
        throw err;
      }
      sleepSync(20 * (i + 1));
    }
  }
  throw lastErr;
}

function truncateIndexForPrompt(content: string, maxLines = MEMORY_INDEX_SOFT_MAX_LINES, maxChars = SCOPE_INDEX_CHAR_CAP): { text: string; truncated: boolean } {
  let text = content.trim();
  let truncated = false;
  const lines = text.split(/\r?\n/);
  if (lines.length > maxLines) {
    text = lines.slice(0, maxLines).join("\n");
    truncated = true;
  }
  if (text.length > maxChars) {
    text = text.slice(0, maxChars).trimEnd();
    truncated = true;
  }
  return { text, truncated };
}

export interface MarkdownMemoryStoreOptions {
  onChanged?: (event: MemoryChangedEvent) => void;
}

export class MarkdownMemoryStore {
  private dataDir: string;
  private rootDir: string;
  private readonly onChanged?: (event: MemoryChangedEvent) => void;

  constructor(dataDir: string, options: MarkdownMemoryStoreOptions = {}) {
    this.dataDir = path.resolve(dataDir);
    this.rootDir = path.join(this.dataDir, "memory");
    this.onChanged = options.onChanged;
    this.migrateLegacyProjectMemoryIfNeeded();
  }

  getRootDir(): string {
    return this.rootDir;
  }

  getScopeDir(scopeId: MemoryScopeId): string {
    const valid = MemoryScopeIdSchema.parse(scopeId);
    return valid === "global"
      ? path.join(this.rootDir, "global")
      : path.join(this.rootDir, "workspaces", valid);
  }

  rebindDataDir(newDataDir: string): void {
    this.dataDir = path.resolve(newDataDir);
    this.rootDir = path.join(this.dataDir, "memory");
    this.migrateLegacyProjectMemoryIfNeeded();
    this.emitChange({ reason: "rebind" });
  }

  private emitChange(partial: Omit<MemoryChangedEvent, "timestamp">): void {
    try {
      this.onChanged?.({
        ...partial,
        timestamp: new Date().toISOString(),
      });
    } catch {
      // ignore listener errors
    }
  }

  private assertSafeDir(dirPath: string): void {
    const stat = fs.lstatSync(dirPath, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) {
      throw new Error("记忆目录存在异常文件或符号链接。");
    }
  }

  private assertSafeFile(filePath: string): fs.Stats | undefined {
    const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isFile() || stat.nlink !== 1) {
      throw new Error("记忆文件存在符号链接、硬链接或特殊文件。");
    }
    return stat;
  }

  private assertSafeScopeChain(scopeId: MemoryScopeId): string {
    this.assertSafeDir(this.rootDir);
    const scopeDir = this.getScopeDir(scopeId);
    if (scopeId !== "global") {
      this.assertSafeDir(path.join(this.rootDir, "workspaces"));
    }
    this.assertSafeDir(scopeDir);
    return scopeDir;
  }

  private atomicWriteRaw(dirPath: string, fileName: string, content: string): void {
    this.assertSafeDir(dirPath);
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    const target = path.join(dirPath, fileName);
    this.assertSafeFile(target);
    const buf = Buffer.from(content, "utf8");
    if (buf.length > MEMORY_FILE_MAX_BYTES) {
      throw new Error(`记忆文件超过 ${MEMORY_FILE_MAX_BYTES} 字节上限。`);
    }
    const tmp = path.join(dirPath, `.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(tmp, buf, { flag: "wx", mode: 0o600, flush: true });
      withWinRetry(() => fs.renameSync(tmp, target));
    } finally {
      if (fs.existsSync(tmp)) {
        try {
          withWinRetry(() => fs.unlinkSync(tmp));
        } catch {
          // ignore temp cleanup failure
        }
      }
    }
  }

  private safeReadRaw(dirPath: string, fileName: string): string | undefined {
    const target = path.join(dirPath, fileName);
    const stat = this.assertSafeFile(target);
    if (!stat) return undefined;
    if (stat.size > MEMORY_FILE_MAX_BYTES) {
      throw new Error(`记忆文件超过 ${MEMORY_FILE_MAX_BYTES} 字节上限。`);
    }
    return getNativeBridge()
      .readSafeFile(dirPath, fileName, MEMORY_FILE_MAX_BYTES)
      .toString("utf8");
  }

  private readWorkspaceMeta(scopeId: MemoryScopeId): WorkspaceMeta | undefined {
    if (scopeId === "global") return undefined;
    const scopeDir = this.getScopeDir(scopeId);
    const raw = this.safeReadRaw(scopeDir, WORKSPACE_META_FILE);
    if (!raw) return undefined;
    try {
      return WorkspaceMetaSchema.parse(JSON.parse(raw));
    } catch {
      return undefined;
    }
  }

  private writeWorkspaceMeta(scopeId: MemoryScopeId, workspacePath: string, label?: string): void {
    if (scopeId === "global") return;
    const scopeDir = this.assertSafeScopeChain(scopeId);
    const canonical = path.resolve(workspacePath);
    const meta: WorkspaceMeta = {
      scopeId,
      workspacePath: canonical,
      label: label?.trim() || path.basename(canonical) || canonical,
      updatedAt: new Date().toISOString(),
    };
    this.atomicWriteRaw(scopeDir, WORKSPACE_META_FILE, JSON.stringify(meta, null, 2));
  }

  listScopeIdsOnDisk(): MemoryScopeId[] {
    const ids: MemoryScopeId[] = ["global"];
    const wsRoot = path.join(this.rootDir, "workspaces");
    if (!fs.existsSync(wsRoot)) return ids;
    try {
      this.assertSafeDir(wsRoot);
      for (const entry of fs.readdirSync(wsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const parsed = MemoryScopeIdSchema.safeParse(entry.name);
        if (parsed.success && parsed.data !== "global") {
          ids.push(parsed.data);
        }
      }
    } catch {
      // ignore corrupted workspace dir enumeration
    }
    return ids;
  }

  listScopes(activeMounts: FolderMount[] = []): MemoryScopeInfo[] {
    const activeMap = new Map<MemoryScopeId, { hostPath: string; name: string }>();
    for (const mount of activeMounts) {
      if (mount.mode === "off") continue;
      const id = workspaceScopeId(mount.hostPath);
      activeMap.set(id, { hostPath: path.resolve(mount.hostPath), name: mount.name });
    }

    const scopeIds = new Set<MemoryScopeId>(["global", ...this.listScopeIdsOnDisk(), ...activeMap.keys()]);
    const infos: MemoryScopeInfo[] = [];

    for (const scopeId of scopeIds) {
      const scopeDir = this.getScopeDir(scopeId);
      const files = this.listFilesSafe(scopeId);
      const indexSummary = files.find((f) => f.isIndex);
      let updatedAt: string | undefined;
      for (const f of files) {
        if (!updatedAt || f.updatedAt > updatedAt) updatedAt = f.updatedAt;
      }

      if (scopeId === "global") {
        infos.push({
          scopeId: "global",
          kind: "global",
          label: "全局记忆",
          fileCount: files.length,
          indexBytes: indexSummary?.bytes ?? 0,
          indexLines: indexSummary?.lines ?? 0,
          ...(updatedAt ? { updatedAt } : {}),
          active: true,
        });
      } else {
        const meta = this.readWorkspaceMeta(scopeId);
        const activeInfo = activeMap.get(scopeId);
        const wsPath = activeInfo?.hostPath ?? meta?.workspacePath;
        const label = activeInfo?.name || meta?.label || (wsPath ? path.basename(wsPath) : scopeId);
        if (fs.existsSync(scopeDir) || activeInfo) {
          infos.push({
            scopeId,
            kind: "workspace",
            label,
            ...(wsPath ? { workspacePath: wsPath } : {}),
            fileCount: files.length,
            indexBytes: indexSummary?.bytes ?? 0,
            indexLines: indexSummary?.lines ?? 0,
            ...(updatedAt ? { updatedAt } : {}),
            active: Boolean(activeInfo),
          });
        }
      }
    }

    return infos.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "global" ? -1 : 1;
      if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
      return a.label.localeCompare(b.label, "zh-CN");
    });
  }

  private listFilesSafe(scopeId: MemoryScopeId): MemoryFileSummary[] {
    try {
      return this.listFiles(scopeId);
    } catch {
      return [];
    }
  }

  listFiles(scopeId: MemoryScopeId): MemoryFileSummary[] {
    const scopeDir = this.assertSafeScopeChain(scopeId);
    if (!fs.existsSync(scopeDir)) return [];
    const entries = fs.readdirSync(scopeDir, { withFileTypes: true });
    const summaries: MemoryFileSummary[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !isValidMemoryFileName(entry.name)) continue;
      const filePath = path.join(scopeDir, entry.name);
      const stat = this.assertSafeFile(filePath);
      if (!stat) continue;
      if (stat.size > MEMORY_FILE_MAX_BYTES) continue;
      let content = "";
      try {
        content = this.safeReadRaw(scopeDir, entry.name) ?? "";
      } catch {
        continue;
      }
      const isIndex = entry.name === MEMORY_INDEX_FILE;
      const fm = isIndex ? { body: content } : parseMemoryFrontmatter(content);
      summaries.push({
        scopeId,
        file: entry.name,
        isIndex,
        ...(fm.name ? { name: fm.name } : {}),
        ...(fm.description ? { description: fm.description } : {}),
        ...(fm.type ? { type: fm.type } : {}),
        bytes: Buffer.byteLength(content, "utf8"),
        lines: countLines(content),
        updatedAt: stat.mtime.toISOString(),
        sha256: sha256Hex(content),
      });
      if (summaries.length >= MEMORY_MAX_FILES_PER_SCOPE) break;
    }

    return summaries.sort((a, b) => {
      if (a.isIndex !== b.isIndex) return a.isIndex ? -1 : 1;
      return a.file.localeCompare(b.file, "en");
    });
  }

  readFile(scopeId: MemoryScopeId, file: string): MemoryFileContent {
    const validScope = MemoryScopeIdSchema.parse(scopeId);
    if (!isValidMemoryFileName(file)) {
      throw new Error("无效的记忆文件名（仅允许不含路径的 .md 文件名）。");
    }
    const scopeDir = this.assertSafeScopeChain(validScope);
    const filePath = path.join(scopeDir, file);
    const stat = this.assertSafeFile(filePath);
    if (!stat) {
      throw new Error(`未找到记忆文件：${file}`);
    }
    const content = this.safeReadRaw(scopeDir, file) ?? "";
    const isIndex = file === MEMORY_INDEX_FILE;
    const fm = isIndex ? { body: content } : parseMemoryFrontmatter(content);
    return {
      scopeId: validScope,
      file,
      isIndex,
      ...(fm.name ? { name: fm.name } : {}),
      ...(fm.description ? { description: fm.description } : {}),
      ...(fm.type ? { type: fm.type } : {}),
      bytes: Buffer.byteLength(content, "utf8"),
      lines: countLines(content),
      updatedAt: stat.mtime.toISOString(),
      sha256: sha256Hex(content),
      content,
    };
  }

  readFileOptional(scopeId: MemoryScopeId, file: string): MemoryFileContent | null {
    try {
      return this.readFile(scopeId, file);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("未找到记忆文件")) {
        return null;
      }
      throw err;
    }
  }

  writeFile(params: {
    scopeId: MemoryScopeId;
    file: string;
    content: string;
    expectedSha256?: string;
    source?: "user" | "agent" | "migrate";
    workspacePath?: string;
    workspaceLabel?: string;
    upsertIndex?: boolean;
  }): MemoryFileContent & { indexUpdated?: boolean } {
    const validScope = MemoryScopeIdSchema.parse(params.scopeId);
    const { file, content } = params;
    if (!isValidMemoryFileName(file)) {
      throw new Error("无效的记忆文件名（仅允许不含路径的 .md 文件名）。");
    }
    if (content.includes("\0")) {
      throw new Error("记忆内容不可包含空字符。");
    }
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > MEMORY_FILE_MAX_BYTES) {
      throw new Error(`记忆文件超过 ${MEMORY_FILE_MAX_BYTES} 字节上限。`);
    }
    if (params.source === "agent") {
      const check = validateAgentMemoryContent(content);
      if (!check.ok) throw new Error(check.reason);
    }

    const scopeDir = this.assertSafeScopeChain(validScope);
    const targetPath = path.join(scopeDir, file);
    const existingStat = this.assertSafeFile(targetPath);

    if (!existingStat) {
      const existingCount = this.listFilesSafe(validScope).length;
      if (existingCount >= MEMORY_MAX_FILES_PER_SCOPE) {
        throw new Error(`该范围记忆文件数量已达上限（${MEMORY_MAX_FILES_PER_SCOPE}）。`);
      }
    }

    if (params.expectedSha256 !== undefined) {
      if (params.expectedSha256 === "__NEW__") {
        if (existingStat) {
          throw new Error("MEMORY_CONFLICT: 该记忆文件已存在，请刷新后重试。");
        }
      } else {
        const currentContent = existingStat ? (this.safeReadRaw(scopeDir, file) ?? "") : undefined;
        const currentSha = currentContent !== undefined ? sha256Hex(currentContent) : undefined;
        if (currentSha !== params.expectedSha256) {
          throw new Error("MEMORY_CONFLICT: 该记忆文件已被更新，请刷新后重试。");
        }
      }
    }

    if (validScope !== "global" && params.workspacePath) {
      this.writeWorkspaceMeta(validScope, params.workspacePath, params.workspaceLabel);
    }

    this.atomicWriteRaw(scopeDir, file, content);

    let indexUpdated = false;
    if (params.upsertIndex && file !== MEMORY_INDEX_FILE) {
      const fm = parseMemoryFrontmatter(content);
      const title = fm.name || file.replace(/\.md$/i, "");
      const desc = fm.description || "";
      const currentIndex = this.safeReadRaw(scopeDir, MEMORY_INDEX_FILE) ?? "";
      const upserted = upsertIndexReference(currentIndex, file, title, desc);
      if (upserted.changed) {
        this.atomicWriteRaw(scopeDir, MEMORY_INDEX_FILE, upserted.content);
        indexUpdated = true;
      }
    }

    const result = this.readFile(validScope, file);
    this.emitChange({
      scopeId: validScope,
      file,
      reason: params.source === "migrate" ? "migrate" : "write",
    });
    return { ...result, indexUpdated };
  }

  deleteFile(params: {
    scopeId: MemoryScopeId;
    file: string;
  }): { ok: boolean; indexUpdated: boolean } {
    const validScope = MemoryScopeIdSchema.parse(params.scopeId);
    const { file } = params;
    if (!isValidMemoryFileName(file)) {
      throw new Error("无效的记忆文件名（仅允许不含路径的 .md 文件名）。");
    }
    const scopeDir = this.assertSafeScopeChain(validScope);
    const targetPath = path.join(scopeDir, file);
    const stat = this.assertSafeFile(targetPath);
    if (!stat) {
      return { ok: true, indexUpdated: false };
    }
    withWinRetry(() => fs.unlinkSync(targetPath));

    let indexUpdated = false;
    if (file !== MEMORY_INDEX_FILE) {
      const indexPath = path.join(scopeDir, MEMORY_INDEX_FILE);
      if (fs.existsSync(indexPath)) {
        const currentIndex = this.safeReadRaw(scopeDir, MEMORY_INDEX_FILE) ?? "";
        const nextIndex = removeIndexReference(currentIndex, file);
        if (nextIndex.changed) {
          this.atomicWriteRaw(scopeDir, MEMORY_INDEX_FILE, nextIndex.content);
          indexUpdated = true;
        }
      }
    }

    this.emitChange({ scopeId: validScope, file, reason: "delete" });
    return { ok: true, indexUpdated };
  }

  ensureIndexHygiene(scopeId: MemoryScopeId): {
    changedFiles: string[];
    summary: string;
  } {
    const validScope = MemoryScopeIdSchema.parse(scopeId);
    const scopeDir = this.assertSafeScopeChain(validScope);
    if (!fs.existsSync(scopeDir)) {
      return { changedFiles: [], summary: "当前范围暂无记忆文件。" };
    }
    const files = this.listFilesSafe(validScope);
    const existingSet = new Set(files.map((f) => f.file));
    const currentIndex = this.safeReadRaw(scopeDir, MEMORY_INDEX_FILE);
    if (currentIndex === undefined) {
      return { changedFiles: [], summary: `已检查 ${files.length} 个文件，无失效索引。` };
    }

    const lines = currentIndex.split(/\r?\n/);
    let inFence = false;
    let fenceChar = "";
    const out: string[] = [];
    let removedCount = 0;

    for (const line of lines) {
      const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!inFence) {
          inFence = true;
          fenceChar = marker;
        } else if (marker === fenceChar) {
          inFence = false;
          fenceChar = "";
        }
        out.push(line);
        continue;
      }
      if (!inFence) {
        const linkMatch = line.match(/^\s*[-*+]\s+\[[^\]]*\]\(\s*<?([a-zA-Z0-9._-]+\.md)>?\s*\)/);
        if (linkMatch && linkMatch[1] !== MEMORY_INDEX_FILE && !existingSet.has(linkMatch[1])) {
          removedCount += 1;
          continue;
        }
      }
      out.push(line);
    }

    const normalized = out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
    const next = normalized ? `${normalized}\n` : "";
    if (next !== currentIndex) {
      this.atomicWriteRaw(scopeDir, MEMORY_INDEX_FILE, next);
      this.emitChange({ scopeId: validScope, file: MEMORY_INDEX_FILE, reason: "consolidate" });
      return {
        changedFiles: [MEMORY_INDEX_FILE],
        summary: `已清理 ${removedCount} 条失效索引链接并规整 ${MEMORY_INDEX_FILE}。`,
      };
    }
    const indexBytes = Buffer.byteLength(currentIndex, "utf8");
    const indexLines = countLines(currentIndex);
    const warnings: string[] = [];
    if (indexBytes > MEMORY_INDEX_SOFT_MAX_BYTES) {
      warnings.push(`${MEMORY_INDEX_FILE} 当前 ${indexBytes} 字节，建议精简至 16 KB 内`);
    }
    if (indexLines > MEMORY_INDEX_SOFT_MAX_LINES) {
      warnings.push(`${MEMORY_INDEX_FILE} 当前 ${indexLines} 行，建议精简至 200 行内`);
    }
    return {
      changedFiles: [],
      summary: warnings.length > 0 ? warnings.join("；") : `已检查 ${files.length} 个文件，索引状态健康。`,
    };
  }

  reset(scopeId?: MemoryScopeId): { ok: boolean; deletedFiles: number } {
    let deletedFiles = 0;
    const clearScope = (id: MemoryScopeId) => {
      const scopeDir = this.assertSafeScopeChain(id);
      if (!fs.existsSync(scopeDir)) return;
      for (const entry of fs.readdirSync(scopeDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!isValidMemoryFileName(entry.name) && entry.name !== WORKSPACE_META_FILE) continue;
        const p = path.join(scopeDir, entry.name);
        if (this.assertSafeFile(p)) {
          withWinRetry(() => fs.unlinkSync(p));
          if (entry.name.endsWith(".md")) deletedFiles += 1;
        }
      }
      if (id !== "global") {
        try {
          if (fs.readdirSync(scopeDir).length === 0) {
            fs.rmdirSync(scopeDir);
          }
        } catch {
          // ignore
        }
      }
    };

    if (scopeId) {
      clearScope(scopeId);
    } else {
      for (const id of this.listScopeIdsOnDisk()) {
        clearScope(id);
      }
    }

    this.emitChange({ ...(scopeId ? { scopeId } : {}), reason: "reset" });
    return { ok: true, deletedFiles };
  }

  buildSessionPromptSnapshot(
    mounts: FolderMount[],
    enabled: boolean,
  ): MemoryPromptSnapshot {
    if (!enabled) {
      return { enabled: false, scopes: [] };
    }

    const targets: Array<{ scopeId: MemoryScopeId; kind: "global" | "workspace"; label: string; workspacePath?: string }> = [
      { scopeId: "global", kind: "global", label: "全局记忆" },
    ];
    const seen = new Set<MemoryScopeId>(["global"]);

    for (const mount of mounts) {
      if (mount.mode === "off") continue;
      const scopeId = workspaceScopeId(mount.hostPath);
      if (seen.has(scopeId)) continue;
      seen.add(scopeId);
      const resolved = path.resolve(mount.hostPath);
      targets.push({
        scopeId,
        kind: "workspace",
        label: mount.name || path.basename(resolved) || scopeId,
        workspacePath: resolved,
      });
    }

    const scopes: MemoryScopeSnapshot[] = [];
    let remainingBudget = TOTAL_PROMPT_CHAR_CAP;

    for (const target of targets) {
      const files = this.listFilesSafe(target.scopeId);
      const indexFile = files.find((f) => f.isIndex);
      let indexContent = "";
      let truncated = false;
      if (indexFile) {
        try {
          const raw = this.readFile(target.scopeId, MEMORY_INDEX_FILE).content;
          const cap = Math.max(0, Math.min(SCOPE_INDEX_CHAR_CAP, remainingBudget));
          const cut = truncateIndexForPrompt(raw, MEMORY_INDEX_SOFT_MAX_LINES, cap);
          indexContent = cut.text;
          truncated = cut.truncated;
          remainingBudget = Math.max(0, remainingBudget - indexContent.length);
        } catch {
          indexContent = "";
        }
      }
      const topics = files
        .filter((f) => !f.isIndex)
        .slice(0, MAX_TOPICS_IN_SNAPSHOT)
        .map((f) => ({
          file: f.file,
          ...(f.name ? { name: f.name } : {}),
          ...(f.description ? { description: f.description } : {}),
          ...(f.type ? { type: f.type } : {}),
          bytes: f.bytes,
        }));

      scopes.push({
        scopeId: target.scopeId,
        kind: target.kind,
        label: target.label,
        ...(target.workspacePath ? { workspacePath: target.workspacePath } : {}),
        indexContent,
        indexBytes: indexFile?.bytes ?? 0,
        indexLines: indexFile?.lines ?? 0,
        truncated,
        topics,
      });
    }

    return { enabled: true, scopes };
  }

  /**
   * One-time best-effort migration of non-expired approved facts from legacy
   * `<dataDir>/agent-memory/` into `<dataDir>/memory/global/legacy-migrated.md`.
   * Never throws on missing or corrupted legacy files.
   */
  migrateLegacyProjectMemoryIfNeeded(): { migratedCount: number } {
    try {
      const legacyDir = path.join(this.dataDir, "agent-memory");
      const legacyIndexPath = path.join(legacyDir, "index.json");
      const markerPath = path.join(this.rootDir, LEGACY_MIGRATION_MARKER);
      if (!fs.existsSync(legacyIndexPath) || fs.existsSync(markerPath)) {
        return { migratedCount: 0 };
      }

      const rawCatalog = JSON.parse(fs.readFileSync(legacyIndexPath, "utf8")) as {
        projects?: Array<{ id?: string; name?: string }>;
        deleting?: string[];
      };
      const projectNames = new Map<string, string>();
      for (const proj of rawCatalog.projects ?? []) {
        if (typeof proj?.id === "string" && typeof proj?.name === "string") {
          projectNames.set(proj.id, proj.name);
        }
      }
      const deleting = new Set(rawCatalog.deleting ?? []);
      const now = Date.now();
      const grouped = new Map<string, string[]>();
      const seenTexts = new Set<string>();
      let migratedCount = 0;

      for (const entry of fs.readdirSync(legacyDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name === "index.json") {
          continue;
        }
        const scopeId = entry.name.slice(0, -5);
        const groupLabel = projectNames.get(scopeId) ?? "未分组";
        try {
          const facts = JSON.parse(
            fs.readFileSync(path.join(legacyDir, entry.name), "utf8"),
          ) as Array<{
            state?: string;
            text?: string;
            expiresAt?: string;
            sessionId?: string;
          }>;
          if (!Array.isArray(facts)) continue;
          for (const fact of facts) {
            if (fact?.state !== "approved" || typeof fact.text !== "string") continue;
            if (fact.sessionId && deleting.has(fact.sessionId)) continue;
            if (fact.expiresAt && Date.parse(fact.expiresAt) <= now) continue;
            const trimmed = fact.text.trim();
            if (!trimmed || seenTexts.has(trimmed)) continue;
            seenTexts.add(trimmed);
            const list = grouped.get(groupLabel) ?? [];
            list.push(trimmed);
            grouped.set(groupLabel, list);
            migratedCount += 1;
          }
        } catch {
          // ignore single corrupted legacy file
        }
      }

      if (migratedCount > 0) {
        const sections: string[] = [
          "---",
          "name: 旧版项目记忆迁移",
          "description: 从旧版人工审核项目记忆迁移的已批准条目",
          "type: project",
          "---",
          "",
          "# 旧版项目记忆迁移",
          "",
        ];
        for (const [group, items] of grouped.entries()) {
          sections.push(`## ${group}`);
          for (const item of items) {
            sections.push(`- ${item}`);
          }
          sections.push("");
        }
        const fileName = "legacy-migrated.md";
        const content = sections.join("\n").trimEnd() + "\n";
        const scopeDir = this.assertSafeScopeChain("global");
        this.atomicWriteRaw(scopeDir, fileName, content);
        const currentIndex = this.safeReadRaw(scopeDir, MEMORY_INDEX_FILE) ?? "";
        const nextIndex = upsertIndexReference(
          currentIndex,
          fileName,
          "旧版项目记忆迁移",
          `从旧版项目记忆迁移的 ${migratedCount} 条已批准记录`,
        );
        if (nextIndex.changed) {
          this.atomicWriteRaw(scopeDir, MEMORY_INDEX_FILE, nextIndex.content);
        }
        this.emitChange({ scopeId: "global", file: fileName, reason: "migrate" });
      }

      this.assertSafeDir(this.rootDir);
      fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        markerPath,
        JSON.stringify({ migratedAt: new Date().toISOString(), migratedCount }),
        "utf8",
      );
      return { migratedCount };
    } catch {
      return { migratedCount: 0 };
    }
  }
}

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LibrarySkillId, type LibraryApi, type LibraryPreview, type LibrarySkill } from "@navis/ipc-contract";
import { z } from "zod";
import { guidanceArchive, guidanceSource, guidanceForPrompt } from "./webGuidance.js";
import { LibraryFiles } from "./libraryFiles.js";
import { expandMacSystemPath } from "./macSystemPath.js";
import { getNativeBridge } from "./nativeBridge.js";

export interface RoleSkill {
  id: string;
  digest: string;
  text: string;
}

export function documentDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const stored = z.object({
  id: LibrarySkillId,
  description: z.string().min(1).max(1024),
  source: z.string().min(1).max(255),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  enabled: z.boolean(),
  documents: z.number().int().min(1).max(217),
  importedAt: z.string().datetime(),
  text: z.string().min(1).max(3_000_000),
}).strict();

function readDocuments(directory: string) {
  const root = expandMacSystemPath(directory);
  if (
    !path.isAbsolute(root) ||
    path.normalize(root) !== root ||
    (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(root))
  ) {
    throw new Error("请从本地目录导入技能。");
  }
  for (let dir = root; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("不支持链接目录。");
  }
  const docs = new Map<string, string>();
  let bytesLeft = 65_536;
  let entries = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || !fs.lstatSync(dir).isDirectory()) throw new Error("不支持链接目录或深层目录。");
    const items = fs.readdirSync(dir).sort();
    entries += items.length;
    if (entries > 40) throw new Error("技能目录项目过多。");
    for (const name of items) {
      if (
        !/^[\p{Letter}\p{Number}_-][\p{Letter}\p{Number}_. -]{0,100}$/u.test(name) ||
        /[. ]$/.test(name) || /^(?:con|nul|aux|prn|com\d|lpt\d)(?:\.|$)/i.test(name)
      ) throw new Error("技能目录包含无效文件名。");
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      const relative = path.relative(root, file).replaceAll("\\", "/");
      getNativeBridge().validatePathWithinRoot(root, file);
      if (stat.isDirectory()) {
        walk(file, depth + 1);
        continue;
      }
      if (
        !stat.isFile() || stat.nlink !== 1 ||
        !(/\.md$|\.txt$|^LICENSE$|^NOTICE$/i.test(name)) ||
        (process.platform !== "win32" && (stat.mode & 0o111) !== 0)
      ) throw new Error("仅允许 Markdown、纯文本及许可文件，拒绝脚本、可执行文件和链接。");
      if (docs.size >= 32 || stat.size > bytesLeft) throw new Error("最多导入 32 篇文档，合计 64 KiB。");
      const data = getNativeBridge().readSafeFile(root, relative, bytesLeft);
      bytesLeft -= data.length;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
      if (text.includes("\0") || /^#!/.test(text)) throw new Error("不支持二进制或可执行文件。");
      docs.set(relative, text);
    }
  };
  walk(root, 0);
  const main = docs.get("SKILL.md");
  const header = main?.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  if (!header) throw new Error("缺少 SKILL.md 或有效的元数据。");
  const field = (key: string) => {
    const lines = header.split(/\r?\n/).filter((s) => s.startsWith(key + ":"));
    if (lines.length !== 1) throw new Error("请提供唯一的 name 和 description。");
    return lines[0].slice(key.length + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
  };
  const id = LibrarySkillId.parse(field("name"));
  const description = field("description");
  if (!description || /^[>|]/.test(description)) throw new Error("请使用单行技能描述。");
  // References are inert text. Never resolve a link against the host filesystem.
  const text = [main, ...[...docs].filter(([name]) => name !== "SKILL.md")
    .map(([name, body]) => "## " + name + "\n" + body)].join("\n\n");
  return { id, description, documents: docs.size, text };
}

// Imported skills are snapshots of text for explicitly selected roles only.
// They are never published as paths to Pi's global skill loader.
export class RoleSkills {
  private files: LibraryFiles;
  private pending?: LibraryPreview;

  constructor(dataDir: string, private readonly reserved: (id: string) => boolean) {
    this.files = new LibraryFiles(path.join(dataDir, "agent-skills"), 4_000_000);
  }

  preview(directory: string): LibraryPreview {
    this.pending = undefined;
    return this.stage({ ...readDocuments(directory), source:path.basename(directory) });
  }

  async previewGuidance(file:string): Promise<LibraryPreview>{
    this.pending = undefined;
    return this.stage(await guidanceArchive(file));
  }

  private stage(docs:Pick<LibraryPreview,"id"|"description"|"source"|"documents"|"text">) {
    this.checkName(docs.id);
    const skill = stored.parse({
      ...docs, enabled: false,
      digest: documentDigest(docs.text), importedAt: new Date().toISOString(),
    });
    this.pending = { ...skill, ticket: randomUUID() };
    return { ...this.pending };
  }

  private checkName(id: string) {
    if (this.reserved(id) || this.files.names().includes(id + ".json")) {
      throw new Error("该名称与内置或已导入的技能重复。");
    }
    if (this.files.names().length >= 64) throw new Error("最多可保存 64 个导入技能。");
  }

  private load(id: string) {
    const raw = this.files.read(LibrarySkillId.parse(id) + ".json");
    if (!raw) return null;
    const skill = stored.parse(raw);
    if (skill.id !== id || skill.digest !== documentDigest(skill.text)) {
      throw new Error("技能完整性检查失败，请移除后重新导入。");
    }
    return skill;
  }

  read(id: string, prompt?:string): RoleSkill | null {
    const skill = this.load(id);
    if (!skill?.enabled) return null;
    const text = skill.source === guidanceSource && prompt !== undefined
      ? guidanceForPrompt(skill.text,prompt) : skill.text;
    return { id, digest: skill.digest, text };
  }

  list(): LibrarySkill[] {
    return this.files.names().map((name) => {
      const skill = this.load(name.slice(0, -5));
      if (!skill) throw new Error("技能已移除，请刷新。");
      const { text: _text, ...info } = skill;
      return info;
    });
  }

  change(change: Parameters<LibraryApi["changeSkill"]>[0]): LibrarySkill[] {
    if (change.op === "import") {
      if (!this.pending || this.pending.ticket !== change.ticket) throw new Error("请重新预览。");
      const { ticket: _ticket, ...skill } = this.pending;
      this.pending = undefined;
      this.checkName(skill.id);
      this.files.write(skill.id + ".json", skill);
    } else if (change.op === "remove") {
      this.files.remove(LibrarySkillId.parse(change.id) + ".json");
    } else {
      const skill = this.load(change.id);
      if (!skill || this.reserved(skill.id)) throw new Error("技能无效或已移除。");
      this.files.write(skill.id + ".json", { ...skill, enabled: change.enabled });
    }
    return this.list();
  }
}

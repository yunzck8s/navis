import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SkillInfo } from "@navis/ipc-contract";
import { documentDigest, RoleSkills, type RoleSkill } from "./roleSkills.js";
import { ProjectMemory } from "./projectMemory.js";

const skillLoaderDir = path.dirname(fileURLToPath(import.meta.url));

interface RawSkillManifestEntry {
  id?: string;
  name: string;
  description: string;
  tier?: string;
  category?: string;
  entry: string;
}

interface LoadedSkill extends SkillInfo {
  body: string;
  skillMdPath?: string;
  baseDir?: string;
}

export interface EnabledSkillEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  entry: string;
  skillMdPath: string;
  baseDir: string;
}

interface LocalizedSkillMeta {
  name: string;
  description: string;
  category: string;
}

const BUNDLED_SKILL_ZH: Record<string, LocalizedSkillMeta> = {
  "cowork-workspace": {
    name: "Cowork 工作区规范",
    description:
      "安全使用会话 uploads/、outputs/ 与挂载目录，严格遵守只读 / 禁删 / 可删权限并规范产出交付文件。",
    category: "工作区",
  },
  "ops-report-docx-xlsx": {
    name: "运维报告与表格（DOCX / XLSX / PDF）",
    description:
      "在 outputs/ 中生成规范排版的故障复盘文档、巡检审计表格与 PDF 摘要报告。",
    category: "文档产出",
  },
  "k8s-incident-triage": {
    name: "Kubernetes 故障排查 SOP",
    description:
      "针对 CrashLoopBackOff、OOMKilled、Pending 与网络异常的标准化排查流程：先只读取证，变更须经人工审批。",
    category: "Kubernetes",
  },
  "linux-host-forensics": {
    name: "Linux 主机诊断取证",
    description:
      "只读优先排查 systemd、磁盘、内存、Nginx 与 journald 日志，所有修复操作均需人工审批确认。",
    category: "Linux 运维",
  },
};

const FALLBACK_SKILLS: LoadedSkill[] = [
  {
    id: "cowork-workspace",
    name: BUNDLED_SKILL_ZH["cowork-workspace"].name,
    description: BUNDLED_SKILL_ZH["cowork-workspace"].description,
    tier: "core",
    category: BUNDLED_SKILL_ZH["cowork-workspace"].category,
    entry: "cowork-workspace/SKILL.md",
    enabled: true,
    source: "bundled",
    body: "Always inspect uploads/ and mounted mnt/ folders as read inputs, and write user-facing deliverables to outputs/.",
  },
  {
    id: "ops-report-docx-xlsx",
    name: BUNDLED_SKILL_ZH["ops-report-docx-xlsx"].name,
    description: BUNDLED_SKILL_ZH["ops-report-docx-xlsx"].description,
    tier: "core",
    category: BUNDLED_SKILL_ZH["ops-report-docx-xlsx"].category,
    entry: "ops-report-docx-xlsx/SKILL.md",
    enabled: true,
    source: "bundled",
    body: "When creating reports, place finished .md, .docx, .xlsx, or .pdf files inside the session outputs/ directory.",
  },
  {
    id: "k8s-incident-triage",
    name: BUNDLED_SKILL_ZH["k8s-incident-triage"].name,
    description: BUNDLED_SKILL_ZH["k8s-incident-triage"].description,
    tier: "ops",
    category: BUNDLED_SKILL_ZH["k8s-incident-triage"].category,
    entry: "k8s-incident-triage/SKILL.md",
    enabled: true,
    source: "bundled",
    body: "Perform read-only pod, event, and log inspection first before proposing any mutating cluster operation.",
  },
  {
    id: "linux-host-forensics",
    name: BUNDLED_SKILL_ZH["linux-host-forensics"].name,
    description: BUNDLED_SKILL_ZH["linux-host-forensics"].description,
    tier: "ops",
    category: BUNDLED_SKILL_ZH["linux-host-forensics"].category,
    entry: "linux-host-forensics/SKILL.md",
    enabled: true,
    source: "bundled",
    body: "Gather diagnostic evidence with non-destructive commands first; require explicit approval before remediation.",
  },
];

function stripFrontmatter(md: string): string {
  const match = md.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/);
  return (match ? match[1] : md).trim();
}

export class SkillLoader {
  private imported?: RoleSkills;
  private memoryStore?: ProjectMemory;

  get roleSkills(): RoleSkills {
    if (!this.imported) throw new Error("未配置本地资料目录。");
    return this.imported;
  }

  get memory(): ProjectMemory | undefined {
    return this.memoryStore;
  }

  private bindLibrary(dataDir: string): void {
    this.imported = new RoleSkills(dataDir, (id) =>
      this.cache.some((s) => s.id === id) || Object.hasOwn(BUNDLED_SKILL_ZH, id));
    this.memoryStore = new ProjectMemory(dataDir);
  }

  readRoleSkill(id: string, prompt?: string): RoleSkill | null {
    const builtin = this.cache.find((s) => s.id === id);
    if (!builtin) return this.imported?.read(id, prompt) ?? null;
    if (!builtin.enabled) return null;
    return { id, digest: documentDigest(builtin.body), text: builtin.body };
  }

  private readonly skillsDirs: string[];
  private toggleStatePath?: string;
  private disabledIds = new Set<string>();
  private cache: LoadedSkill[] = [];
  private activeSkillsRootDir: string | null = null;

  constructor(opts: { skillsDirs?: string[]; toggleStatePath?: string } = {}) {
    this.skillsDirs = opts.skillsDirs ?? [
      path.resolve(process.cwd(), "skills"),
      path.resolve(process.cwd(), "../../skills"),
      path.resolve(skillLoaderDir, "../../../../skills"),
      path.resolve(skillLoaderDir, "../../../skills"),
      ...(process.resourcesPath ? [path.join(process.resourcesPath, "skills")] : []),
    ];
    this.toggleStatePath = opts.toggleStatePath;
    if (opts.toggleStatePath) this.bindLibrary(path.dirname(opts.toggleStatePath));
    this.loadToggleState();
    this.reload();
  }

  reload(): SkillInfo[] {
    for (const dir of this.skillsDirs) {
      const manifestPath = path.join(dir, "manifest.json");
      if (!fs.existsSync(manifestPath)) continue;

      try {
        const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as
          | RawSkillManifestEntry[]
          | { skills?: RawSkillManifestEntry[] };
        const list = Array.isArray(raw) ? raw : raw.skills ?? [];
        const loaded: LoadedSkill[] = [];

        for (const item of list) {
          const id = item.id || item.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
          const entryPath = path.resolve(dir, item.entry);
          const hasEntryFile = fs.existsSync(entryPath);
          let body = item.description;
          if (hasEntryFile) {
            body = stripFrontmatter(fs.readFileSync(entryPath, "utf8"));
          }
          const zh = BUNDLED_SKILL_ZH[id];
          loaded.push({
            id,
            name: zh?.name ?? item.name,
            description: zh?.description ?? item.description,
            tier: item.tier || "core",
            category: zh?.category ?? item.category ?? "通用",
            entry: item.entry,
            enabled: !this.disabledIds.has(id),
            source: "bundled",
            body,
            ...(hasEntryFile
              ? { skillMdPath: entryPath, baseDir: path.dirname(entryPath) }
              : {}),
          });
        }

        if (loaded.length > 0) {
          this.activeSkillsRootDir = path.resolve(dir);
          this.cache = loaded;
          return this.listSkills();
        }
      } catch {
        // try next dir
      }
    }

    this.activeSkillsRootDir = null;
    this.cache = FALLBACK_SKILLS.map((s) => ({
      ...s,
      enabled: !this.disabledIds.has(s.id),
    }));
    return this.listSkills();
  }

  private toSkillInfo(skill: LoadedSkill): SkillInfo {
    const {
      body: _body,
      skillMdPath: _skillMdPath,
      baseDir: _baseDir,
      ...info
    } = skill;
    return info;
  }

  listSkills(): SkillInfo[] {
    return this.cache.map((s) => this.toSkillInfo(s));
  }

  toggleSkill(skillId: string, enabled: boolean): SkillInfo {
    const target = this.cache.find((s) => s.id === skillId);
    if (!target) {
      throw new Error(`未找到技能：${skillId}`);
    }
    target.enabled = enabled;
    if (enabled) {
      this.disabledIds.delete(skillId);
    } else {
      this.disabledIds.add(skillId);
    }
    this.saveToggleState();
    return this.toSkillInfo(target);
  }

  /**
   * Resolves absolute `SKILL.md` paths for all currently enabled skills so Pi
   * `DefaultResourceLoader` discovers and loads full `SKILL.md` files on demand
   * without any static truncation.
   */
  resolveEnabledSkillPaths(): string[] {
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const s of this.cache) {
      if (!s.enabled || !s.skillMdPath) continue;
      if (!fs.existsSync(s.skillMdPath)) continue;
      const resolved = path.resolve(s.skillMdPath);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      paths.push(resolved);
    }
    return paths;
  }

  getActiveSkillPaths(): string[] {
    return this.resolveEnabledSkillPaths();
  }

  getActiveSkillEntries(): EnabledSkillEntry[] {
    const entries: EnabledSkillEntry[] = [];
    for (const s of this.cache) {
      if (!s.enabled || !s.skillMdPath || !s.baseDir) continue;
      if (!fs.existsSync(s.skillMdPath)) continue;
      entries.push({
        id: s.id,
        name: s.name,
        description: s.description,
        category: s.category,
        entry: s.entry,
        skillMdPath: path.resolve(s.skillMdPath),
        baseDir: path.resolve(s.baseDir),
      });
    }
    return entries;
  }

  getSkillsRootDir(): string | null {
    return this.activeSkillsRootDir;
  }

  /**
   * Builds a concise progressive-discovery index (name, category, description,
   * and absolute `SKILL.md` path) for Pi / system metadata without dumping or
   * truncating full skill bodies.
   */
  buildProgressiveSkillsIndex(): string {
    const active = this.cache.filter((s) => s.enabled);
    if (active.length === 0) return "";
    const lines = active.map((s) => {
      const loc = s.skillMdPath ? ` — \`${path.resolve(s.skillMdPath)}\`` : "";
      return `- **${s.name}** (${s.category}): ${s.description}${loc}`;
    });
    return `## Available Navis Cowork Skills (Progressive Discovery)\n\n${lines.join("\n")}`;
  }

  /**
   * Backward-compatible active skills prompt (e.g. for legacy runtime fallback)
   * with the old 1,200-char truncation completely removed.
   */
  buildActiveSkillsPrompt(): string {
    const active = this.cache.filter((s) => s.enabled);
    if (active.length === 0) return "";
    const sections = active.map((s) => {
      const pathLine = s.skillMdPath
        ? `Location: ${path.resolve(s.skillMdPath)}\n`
        : "";
      return `### Skill: ${s.name} (${s.category})\n${pathLine}${s.description}\n${s.body}`;
    });
    return `## Active Navis Cowork Skills\n\n${sections.join("\n\n")}`;
  }

  rebindDataDir(newDataDir: string): void {
    this.bindLibrary(newDataDir);
    this.toggleStatePath = path.join(newDataDir, "skills-state.json");
    this.disabledIds.clear();
    this.loadToggleState();
    for (const s of this.cache) {
      s.enabled = !this.disabledIds.has(s.id);
    }
    this.listSkills();
  }

  private loadToggleState(): void {
    if (!this.toggleStatePath || !fs.existsSync(this.toggleStatePath)) return;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.toggleStatePath, "utf8"),
      ) as { disabledIds?: string[] };
      this.disabledIds = new Set(parsed.disabledIds ?? []);
    } catch {
      // ignore
    }
  }

  private saveToggleState(): void {
    if (!this.toggleStatePath) return;
    try {
      fs.mkdirSync(path.dirname(this.toggleStatePath), { recursive: true });
      fs.writeFileSync(
        this.toggleStatePath,
        JSON.stringify({ disabledIds: Array.from(this.disabledIds) }, null, 2),
        "utf8",
      );
    } catch {
      // ignore
    }
  }
}

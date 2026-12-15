import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SkillInfo } from "@navis/ipc-contract";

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
  private readonly skillsDirs: string[];
  private toggleStatePath?: string;
  private disabledIds = new Set<string>();
  private cache: LoadedSkill[] = [];

  constructor(opts: { skillsDirs?: string[]; toggleStatePath?: string } = {}) {
    this.skillsDirs = opts.skillsDirs ?? [
      path.resolve(process.cwd(), "skills"),
      path.resolve(process.cwd(), "../../skills"),
      path.resolve(skillLoaderDir, "../../../../skills"),
      path.resolve(skillLoaderDir, "../../../skills"),
      ...(process.resourcesPath ? [path.join(process.resourcesPath, "skills")] : []),
    ];
    this.toggleStatePath = opts.toggleStatePath;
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
          let body = item.description;
          if (fs.existsSync(entryPath)) {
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
          });
        }

        if (loaded.length > 0) {
          this.cache = loaded;
          return this.listSkills();
        }
      } catch {
        // try next dir
      }
    }

    this.cache = FALLBACK_SKILLS.map((s) => ({
      ...s,
      enabled: !this.disabledIds.has(s.id),
    }));
    return this.listSkills();
  }

  listSkills(): SkillInfo[] {
    return this.cache.map(({ body: _body, ...info }) => info);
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
    const { body: _body, ...info } = target;
    return info;
  }

  buildActiveSkillsPrompt(): string {
    const active = this.cache.filter((s) => s.enabled);
    if (active.length === 0) return "";
    const sections = active.map(
      (s) =>
        `### Skill: ${s.name} (${s.category})\n${s.description}\n${s.body.slice(0, 1200)}`,
    );
    return `## Active Navis Cowork Skills\n\n${sections.join("\n\n")}`;
  }

  rebindDataDir(newDataDir: string): void {
    this.toggleStatePath = path.join(newDataDir, "skills-state.json");
    this.disabledIds.clear();
    this.loadToggleState();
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

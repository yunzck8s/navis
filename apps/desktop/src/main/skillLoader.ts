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

const FALLBACK_SKILLS: LoadedSkill[] = [
  {
    id: "cowork-workspace",
    name: "Cowork Workspace",
    description:
      "Use session uploads/, outputs/, and mounted folders safely while respecting RO/RW/RWD permissions.",
    tier: "core",
    category: "workspace",
    entry: "cowork-workspace/SKILL.md",
    enabled: true,
    source: "bundled",
    body: "Always inspect uploads/ and mounted mnt/ folders as read inputs, and write user-facing deliverables to outputs/.",
  },
  {
    id: "ops-report-docx-xlsx",
    name: "Ops Report (DOCX / XLSX / PDF)",
    description:
      "Generate formatted incident postmortems, audit spreadsheets, and PDF summaries in outputs/.",
    tier: "core",
    category: "documents",
    entry: "ops-report-docx-xlsx/SKILL.md",
    enabled: true,
    source: "bundled",
    body: "When creating reports, place finished .md, .docx, .xlsx, or .pdf files inside the session outputs/ directory.",
  },
  {
    id: "k8s-incident-triage",
    name: "K8s Incident Triage",
    description:
      "Structured CrashLoopBackOff, OOMKilled, Pending, and Network diagnostics SOP via Navis MCP tools.",
    tier: "ops",
    category: "kubernetes",
    entry: "k8s-incident-triage/SKILL.md",
    enabled: true,
    source: "bundled",
    body: "Perform read-only pod, event, and log inspection first before proposing any mutating cluster operation.",
  },
  {
    id: "linux-host-forensics",
    name: "Linux Host Forensics",
    description:
      "Read-only first systemd, disk, memory, nginx, and journald forensic SOP with HITL-gated remediation.",
    tier: "ops",
    category: "linux",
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
  private readonly toggleStatePath?: string;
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
          loaded.push({
            id,
            name: item.name,
            description: item.description,
            tier: item.tier || "core",
            category: item.category || "general",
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
      throw new Error(`Unknown skill: ${skillId}`);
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

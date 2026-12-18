import fs from "node:fs";
import { z } from "zod";
import {
  InvestigationGraphSchema,
  type InvestigationGraph,
  InvestigationInputSchema,
} from "@navis/ipc-contract";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  InvestigationProfileSchema,
  type InvestigationProfile,
  type InvestigationRun,
} from "@navis/ipc-contract";
import { OMITTED, redactEvidenceText } from "../shared/evidenceRedaction.js";

export const builtins: InvestigationProfile[] = [
  {
    id: "ops.cluster",
    baseRole: "Explore",
    capabilities: ["resources", "events"],
    skills: [],
    maxSteps: 12,
    instructions:
      "检查 Pod、部署状态、重启、探针与相关事件，记录异常对象和时间。查询资源必须指定 namespaces 数组。",
  },
  {
    id: "ops.log-analyst",
    baseRole: "Explore",
    capabilities: ["resources", "pod-logs", "evidence-read"],
    skills: [],
    maxSteps: 12,
    instructions:
      "先定位目标 Pod，检索指定时间段的故障日志并报告时间线，必要时用 evidence_search 查回中间行。",
  },
  {
    id: "ops.network",
    baseRole: "Explore",
    capabilities: ["resources", "events"],
    skills: [],
    maxSteps: 12,
    instructions:
      "查询 v1/services、discovery.k8s.io/v1/endpointslices 和 v1/pods 摘要，按 service 核对端口及 readyCount。查不到的关联标为待验证。",
  },
  {
    id: "ops.oracle",
    baseRole: "Review",
    capabilities: ["evidence-read"],
    skills: [],
    maxSteps: 8,
    instructions:
      "独立检查所给事实和证据，找出反证及信息缺口，区分候选解释和已证实原因。如有多方意见，列出分歧和依据，不能按票数判定。",
  },
  {
    id: "web.frontend",
    baseRole: "Plan",
    capabilities: ["evidence-read"],
    skills: ["modern-web-guidance"],
    maxSteps: 6,
    instructions:
      "根据用户材料与已提供的指南片段复核 Web API 兼容性。标明缺失资料。没有 CLI、浏览器或在线检索权限。",
  },
];
export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function safeMaterial(text: string) {
  const safe = redactEvidenceText(text);
  if (safe === OMITTED) throw new Error("检测到敏感内容，请脱敏后再提交");
  return safe;
}

// No YAML constructors, includes or implicit scalar coercion.
export function parseProfile(markdown: string) {
  const match = /^---\n([\s\S]+?)\n---\n([\s\S]+)$/.exec(markdown.replaceAll("\r\n", "\n"));
  if (!match) throw new Error("请使用带 --- 元数据的角色文档");
  const data: Record<string, unknown> = {};
  for (const line of match[1].split("\n")) {
    const pair = /^(schemaVersion|id|baseRole|maxSteps|skills|capabilities):\s*(.+)$/.exec(line);
    if (!pair || Object.hasOwn(data, pair[1])) throw new Error("无效或重复的角色字段");
    const [, key, raw] = pair;
    if (key === "skills" || key === "capabilities") {
      if (!/^\[[a-z0-9., -]*\]$/.test(raw)) throw new Error("能力和技能应为列表");
      data[key] = raw
        .slice(1, -1)
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    } else data[key] = key === "maxSteps" ? Number(raw) : raw;
  }
  if (data.schemaVersion !== "1") throw new Error("不支持的角色版本");
  delete data.schemaVersion;
  return InvestigationProfileSchema.parse({ ...data, instructions: safeMaterial(match[2]) });
}

function privateFolder(root: string, name: string) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("任务目录不安全");
  return dir;
}

export function atomicJson(file: string, data: unknown) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
const storedRun = z.object({
  schemaVersion: z.literal(1),
  runId: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  input: InvestigationInputSchema,
  originLeafId: z.string().nullable(),
  digest: z.string().length(64),
  createdAt: z.number(),
  deadline: z.number(),
  claimed: z.boolean().optional(),
  tasks: z
    .array(
      z.object({
        nodeId: z.string(),
        taskId: z.string().uuid(),
        attemptId: z.string().uuid(),
        agent: z.string(),
        status: z.enum([
          "queued",
          "starting",
          "running",
          "stopping",
          "done",
          "truncated",
          "stopped",
          "error",
          "interrupted",
          "skipped",
        ]),
        profileId: z.string(),
        model: z.string(),
        summary: z.string().max(6000),
        tokens: z.number(),
        costUsd: z.number().optional(),
        toolCount: z.number(),
        evidenceRefs: z.array(z.string().max(80)).max(32),
        startedAt: z.number().optional(),
        endedAt: z.number().optional(),
        seq: z.number().int(),
        instruction: z.string().optional(),
      }),
    )
    .min(1)
    .max(8),
});
export class RunFiles {
  constructor(public dataDir: string) {}
  private root() {
    return privateFolder(this.dataDir, "agent-runs");
  }
  private folder(sessionId: string) {
    return privateFolder(this.root(), digest(sessionId));
  }
  templates() {
    const file = path.join(this.root(), "workflows.json");
    if (!fs.existsSync(file)) return [];
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > 512000)
      throw new Error("工作流文件不可用");
    return InvestigationGraphSchema.array()
      .max(50)
      .parse(JSON.parse(fs.readFileSync(file, "utf8")));
  }
  updateTemplate(value: InvestigationGraph | string) {
    const existing = this.templates();
    if (typeof value === "string") {
      atomicJson(
        path.join(this.root(), "workflows.json"),
        existing.filter((g) => g.id !== value),
      );
      return;
    }
    if (existing.length >= 50 || existing.some((g) => g.id === value.id))
      throw new Error("模板已存在或达到上限，请更换 ID");
    atomicJson(path.join(this.root(), "workflows.json"), [...existing, value]);
  }
  profiles() {
    const file = path.join(this.root(), "profiles.json");
    if (!fs.existsSync(file)) return [...builtins];
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1_500_000)
      throw new Error("无法读取角色");
    const extra = InvestigationProfileSchema.array()
      .max(50)
      .parse(JSON.parse(fs.readFileSync(file, "utf8")));
    return [...builtins, ...extra];
  }
  update(profile: InvestigationProfile | string) {
    const id = typeof profile === "string" ? profile : profile.id;
    if (builtins.some((b) => b.id === id)) throw new Error("不能覆盖或移除内置角色");
    const extra = this.profiles().slice(builtins.length);
    if (typeof profile !== "string") {
      if (extra.some((b) => b.id === id) || extra.length >= 50)
        throw new Error("角色已存在或超出上限");
      extra.push(profile);
    }
    atomicJson(
      path.join(this.root(), "profiles.json"),
      typeof profile === "string" ? extra.filter((b) => b.id !== id) : extra,
    );
  }
  write(run: InvestigationRun) {
    atomicJson(path.join(this.folder(run.input.sessionId), run.runId + ".json"), run);
  }
  read(sessionId: string) {
    const dir = this.folder(sessionId);
    const runs: InvestigationRun[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[0-9a-f-]{36}\.json$/.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512_000) continue;
      let run: InvestigationRun;
      try {
        run = storedRun.parse(JSON.parse(fs.readFileSync(file, "utf8")));
      } catch {
        console.warn("跳过无法解析的调查记录", entry.name);
        continue;
      }
      if (run.input.sessionId !== sessionId || run.runId + ".json" !== entry.name) continue;
      if (run.deadline < Date.now() - 30 * 86400000) {
        fs.unlinkSync(file);
        continue;
      }
      runs.push(run);
    }
    return runs.sort((a, b) => b.createdAt - a.createdAt);
  }
  clear(sessionId: string) {
    const dir = this.folder(sessionId);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) throw new Error("任务目录含未知项目，已停止清理");
      fs.unlinkSync(path.join(dir, entry.name));
    }
    fs.rmdirSync(dir);
  }
}

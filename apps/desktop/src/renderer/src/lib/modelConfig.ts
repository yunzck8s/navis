import type {
  ModelCapabilitySpec,
  ModelCapabilityTag,
  ModelProfile,
  ModelProtocol,
  ModelTrack,
  MountMode,
  PermissionMode,
  SkillInfo,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";

/* -------------------------------------------------------------------------- */
/*  Configured-only model filtering (strictly synced with backend-ux)         */
/* -------------------------------------------------------------------------- */

/**
 * Determines whether a single model profile is genuinely configured and ready
 * to appear in the Cowork chat model dropdown.
 *
 * Rules:
 * - `api-key`: requires saved API key (`hasApiKey === true`) OR explicitly
 *   saved by the user (`!isPreset`). Keyless presets (`authHeader === "none"`,
 *   e.g. Ollama) are considered configured only once saved (`!isPreset`).
 * - `external-gateway`: requires `!isPreset` OR `hasApiKey === true`.
 */
export function isProfileConfigured(profile: ModelProfile): boolean {
  if (profile.track === "api-key") {
    if (profile.authHeader === "none") {
      return !profile.isPreset;
    }
    return profile.hasApiKey === true || !profile.isPreset;
  }

  // external-gateway
  return !profile.isPreset || profile.hasApiKey === true;
}

export function getConfiguredProfiles(
  profiles: ModelProfile[],
): ModelProfile[] {
  return profiles.filter((profile) => isProfileConfigured(profile));
}

/* -------------------------------------------------------------------------- */
/*  Chinese Display Metadata for Profiles, Skills, Modes & Tools              */
/* -------------------------------------------------------------------------- */

interface ProfileZhMeta {
  name: string;
  shortName: string;
  description: string;
  badge?: string;
}

const PROFILE_ZH_META: Record<string, ProfileZhMeta> = {
  "anthropic-api": {
    name: "Anthropic API",
    shortName: "Anthropic API",
    description: "直连 Anthropic 官方 API Key，支持 Claude Opus / Sonnet / Haiku。",
  },
  "openai-api": {
    name: "OpenAI API",
    shortName: "OpenAI API",
    description: "直连 OpenAI 官方平台 API Key，支持 GPT-5 与 o4-mini 系列。",
  },
  "google-gemini": {
    name: "Google Gemini",
    shortName: "Google Gemini",
    description: "直连 Google Gemini 原生 API，支持 Gemini 2.5 / 3 系列深度思考与百万级上下文。",
  },
  deepseek: {
    name: "DeepSeek",
    shortName: "DeepSeek",
    description: "深度求索 DeepSeek V3 / R1 推理模型，兼容 Anthropic 协议。",
    badge: "高性价比",
  },
  kimi: {
    name: "Kimi（月之暗面）",
    shortName: "Kimi",
    description: "Moonshot Kimi K2.5 / Coding Plan，长上下文表现出色。",
    badge: "编程套餐",
  },
  "zhipu-glm": {
    name: "智谱 GLM Coding Plan",
    shortName: "智谱 GLM",
    description: "智谱开放平台 / Z.ai GLM-4.7 Coding Plan，适配日常开发协作。",
    badge: "编程套餐",
  },
  qwen: {
    name: "通义千问（百炼）",
    shortName: "通义千问",
    description: "阿里云百炼 Qwen3 Coder / Qwen 3.5 编程模型与旗舰模型。",
    badge: "编程套餐",
  },
  minimax: {
    name: "MiniMax",
    shortName: "MiniMax",
    description: "MiniMax Token Plan / Anthropic 兼容接口，支持 M2.5 / M2.7 等最新模型。",
    badge: "编程套餐",
  },
  openrouter: {
    name: "OpenRouter",
    shortName: "OpenRouter",
    description: "单把 API Key 聚合调用 Claude、Gemini、DeepSeek 等多厂商模型。",
  },
  "ollama-local": {
    name: "Ollama 本地模型",
    shortName: "Ollama 本地",
    description: "连接本机 Ollama 或 vLLM 服务，零云端费用离线推理。",
    badge: "本地部署",
  },
  "external-gateway": {
    name: "自定义聚合网关",
    shortName: "外部网关",
    description: "兼容 CLIProxyAPI、LiteLLM、New API、CC Switch 等自建代理网关。",
  },
  "external-gateway-default": {
    name: "自定义聚合网关",
    shortName: "外部网关",
    description: "兼容 CLIProxyAPI、LiteLLM、New API、CC Switch 等自建代理网关。",
  },
};

export function getProfileDisplayName(profile: ModelProfile): string {
  return PROFILE_ZH_META[profile.id]?.name ?? profile.name;
}

export function getProfileShortName(profile: ModelProfile): string {
  return PROFILE_ZH_META[profile.id]?.shortName ?? profile.name;
}

export function getProfileDescription(profile: ModelProfile): string {
  return PROFILE_ZH_META[profile.id]?.description ?? profile.description ?? "";
}

export function getProfileBadge(profile: ModelProfile): string | undefined {
  if (PROFILE_ZH_META[profile.id]?.badge) {
    return PROFILE_ZH_META[profile.id]?.badge;
  }
  if (!profile.codingPlanTag) return undefined;
  const tag = profile.codingPlanTag.toLowerCase();
  if (tag.includes("coding")) return "编程套餐";
  if (tag.includes("anthropic")) return "Anthropic 兼容";
  return profile.codingPlanTag;
}

export function getTrackLabel(track: ModelTrack): string {
  switch (track) {
    case "api-key":
      return "API 密钥";
    case "external-gateway":
      return "外部网关";
  }
}

export function getProtocolLabel(protocol: ModelProfile["protocol"]): string {
  switch (protocol) {
    case "anthropic":
      return "Anthropic 协议";
    case "openai-chat":
      return "OpenAI Chat";
    case "openai-responses":
      return "OpenAI Responses";
    case "google":
      return "Google Gemini";
  }
}

/* -------------------------------------------------------------------------- */
/*  Skills Localization                                                       */
/* -------------------------------------------------------------------------- */

const SKILL_ZH_MAP: Record<
  string,
  { name: string; description: string; category: string; tier: string }
> = {
  "cowork-workspace": {
    name: "协作工作区规范",
    description:
      "自动识别会话上传文件、挂载目录权限（只读 / 禁删 / 可删）并将交付成果写入产出物目录。",
    category: "工作区",
    tier: "核心",
  },
  "ops-report-docx-xlsx": {
    name: "文档与报表生成",
    description:
      "生成结构化故障复盘报告、数据整理表格与交付摘要，支持 Markdown、DOCX、XLSX 与 PDF。",
    category: "文档办公",
    tier: "核心",
  },
  "k8s-incident-triage": {
    name: "K8s 故障排查手册",
    description:
      "针对 CrashLoopBackOff、OOMKilled、Pending 与网络异常提供只读优先的标准化诊断流程。",
    category: "容器运维",
    tier: "运维",
  },
  "linux-host-forensics": {
    name: "Linux 主机排障取证",
    description:
      "只读优先检查 systemd、磁盘、内存、Nginx 与日志，任何变更均需人工审批确认。",
    category: "系统运维",
    tier: "运维",
  },
};

const SKILL_CATEGORY_ZH: Record<string, string> = {
  workspace: "工作区",
  documents: "文档办公",
  kubernetes: "容器运维",
  linux: "系统运维",
  general: "通用",
};

const SKILL_TIER_ZH: Record<string, string> = {
  core: "核心",
  ops: "运维",
  custom: "自定义",
};

export interface LocalizedSkill {
  id: string;
  name: string;
  description: string;
  category: string;
  tier: string;
  entry: string;
  enabled: boolean;
  source: SkillInfo["source"];
}

export function localizeSkill(skill: SkillInfo): LocalizedSkill {
  const mapped = SKILL_ZH_MAP[skill.id];
  if (mapped) {
    return {
      ...skill,
      name: mapped.name,
      description: mapped.description,
      category: mapped.category,
      tier: mapped.tier,
    };
  }
  return {
    ...skill,
    category: SKILL_CATEGORY_ZH[skill.category.toLowerCase()] ?? skill.category,
    tier: SKILL_TIER_ZH[skill.tier.toLowerCase()] ?? skill.tier,
  };
}

/* -------------------------------------------------------------------------- */
/*  Mount Modes, Permission Modes & Tool Action Labels                        */
/* -------------------------------------------------------------------------- */

export const MOUNT_MODE_OPTIONS: Array<{
  id: MountMode;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    id: "ro",
    label: "只读",
    shortLabel: "只读",
    description: "仅允许浏览与读取文件内容",
  },
  {
    id: "rw",
    label: "可写（禁删）",
    shortLabel: "禁删",
    description: "可读取与新建修改，禁止删除文件",
  },
  {
    id: "rwd",
    label: "可写可删",
    shortLabel: "可删",
    description: "完整读写与删除权限（需谨慎）",
  },
];

export function getMountModeLabel(mode: MountMode): string {
  switch (mode) {
    case "ro":
      return "只读";
    case "rw":
      return "可写（禁删）";
    case "rwd":
      return "可写可删";
    case "off":
      return "已停用";
  }
}

export function getMountModeShortLabel(mode: MountMode): string {
  switch (mode) {
    case "ro":
      return "只读";
    case "rw":
      return "禁删";
    case "rwd":
      return "可删";
    case "off":
      return "已停用";
  }
}

export const PERMISSION_MODE_OPTIONS: Array<{
  id: PermissionMode;
  label: string;
  description: string;
  tone: "default" | "danger";
}> = [
  {
    id: "ask",
    label: "请求批准",
    description: "编辑外部文件和使用互联网时始终询问",
    tone: "default",
  },
  {
    id: "auto",
    label: "帮我批准",
    description: "仅对检测到的风险操作请求批准",
    tone: "default",
  },
  {
    id: "bypass",
    label: "完全访问权限",
    description: "可不受限制地访问互联网和你电脑上的任何文件",
    tone: "danger",
  },
];

export function getPermissionModeLabel(mode: PermissionMode): string {
  return (
    PERMISSION_MODE_OPTIONS.find((m) => m.id === mode)?.label ?? "帮我批准"
  );
}

export type ToolActionCategory =
  | "bash"
  | "read"
  | "write"
  | "edit"
  | "glob"
  | "grep"
  | "web_search"
  | "web_fetch"
  | "task"
  | "share"
  | "skill"
  | "schedule"
  | "memory"
  | "other";

export interface FormattedToolAction {
  label: string;
  liveLabel: string;
  detail?: string;
  fromDescription?: boolean;
  category: ToolActionCategory;
  resourceKey?: string;
}

const GENERIC_BASENAMES = new Set([
  "index.ts",
  "index.tsx",
  "index.js",
  "index.jsx",
  "index.mjs",
  "index.cjs",
  "mod.rs",
  "main.go",
  "main.ts",
  "main.py",
  "__init__.py",
  "page.tsx",
  "layout.tsx",
  "route.ts",
  "skill.md",
  "package.json",
  "readme.md",
]);

function truncateInline(value: string, max: number): string {
  const collapsed = value.trim().replace(/\s+/g, " ");
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max).trimEnd()}…`;
}

function shortenPathName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return filePath;
  const base = parts[parts.length - 1];
  if (parts.length >= 2 && GENERIC_BASENAMES.has(base.toLowerCase())) {
    return `${parts[parts.length - 2]}/${base}`;
  }
  return base;
}

function extractHostname(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.host.replace(/^www\./, "");
    return host || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Claude Desktop `LLZ`: extracts a clean single-line `description` from tool
 * input, rejecting empty strings, multi-line strings, and `<cc-memory>` tags.
 */
export function extractCleanDescription(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const raw = (input as Record<string, unknown>).description;
  if (typeof raw !== "string") return undefined;
  if (raw.includes("<cc-memory") || raw.includes("</cc-memory")) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed || /[\n\r]/.test(trimmed)) return undefined;
  const cleaned = trimmed
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || undefined;
}

/**
 * Claude Desktop `h1v`: returns true when `description` is just a literal
 * command prefix of `input.command`, preventing redundant command echoes.
 */
export function isCommandPrefixDescription(
  desc: string,
  input: unknown,
): boolean {
  if (!input || typeof input !== "object") return false;
  const cmd = (input as Record<string, unknown>).command;
  if (typeof cmd !== "string") return false;
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const normDesc = norm(desc);
  const normCmd = norm(cmd);
  return (
    normCmd !== "" &&
    normDesc !== "" &&
    normCmd.startsWith(normDesc) &&
    (normCmd.length === normDesc.length ||
      /[^a-z0-9_]/.test(normCmd.charAt(normDesc.length)))
  );
}

/**
 * Claude Desktop `Z_H`: returns the clean shell `description` to promote into
 * the TurnStatus header & step label when it adds human meaning over `command`.
 */
export function extractShellNoteLabel(input: unknown): string | undefined {
  const desc = extractCleanDescription(input);
  if (desc === undefined) return undefined;
  return isCommandPrefixDescription(desc, input) ? undefined : desc;
}

export function formatToolAction(
  toolName: string,
  input: unknown,
): FormattedToolAction {
  const clean = toolName.replace(/^mcp__navis__/, "");
  const obj =
    input && typeof input === "object" ? (input as Record<string, unknown>) : null;
  const pathVal =
    typeof obj?.file_path === "string"
      ? obj.file_path
      : typeof obj?.path === "string"
        ? obj.path
        : typeof obj?.pattern === "string"
          ? obj.pattern
          : undefined;
  const cmdVal = typeof obj?.command === "string" ? obj.command : undefined;
  const queryVal = typeof obj?.query === "string" ? obj.query : undefined;

  if (toolName.startsWith("mcp__cowork__")) {
    const coworkTool = toolName.slice("mcp__cowork__".length);
    switch (coworkTool) {
      case "present_files": {
        const files = Array.isArray(obj?.filepaths)
          ? obj.filepaths
              .filter((p): p is string => typeof p === "string")
              .map((p) => p.split(/[\\/]/).pop() || p)
              .join("、")
          : undefined;
        return {
          label: "交付产出物",
          liveLabel: "正在交付产出物…",
          detail: files,
          category: "share",
        };
      }
      case "request_cowork_directory":
        return {
          label: "申请目录权限",
          liveLabel: "正在申请目录权限…",
          detail: pathVal,
          category: "other",
        };
      case "allow_cowork_file_delete":
        return {
          label: "申请删除权限",
          liveLabel: "正在申请删除权限…",
          detail: pathVal,
          category: "other",
        };
      case "list_session_workspace":
        return {
          label: "查看工作区状态",
          liveLabel: "正在查看工作区状态…",
          category: "other",
        };
      default: {
        const label = `Cowork · ${coworkTool}`;
        return {
          label,
          liveLabel: `正在${label}…`,
          detail: pathVal,
          category: "other",
        };
      }
    }
  }

  if (toolName.startsWith("mcp__scheduled-tasks__")) {
    const taskTool = toolName.slice("mcp__scheduled-tasks__".length);
    switch (taskTool) {
      case "list_scheduled_tasks":
        return {
          label: "查看定时任务",
          liveLabel: "正在查看定时任务…",
          category: "schedule",
        };
      case "create_scheduled_task": {
        const detail = typeof obj?.name === "string" ? obj.name : undefined;
        return {
          label: "创建定时任务",
          liveLabel: "正在创建定时任务…",
          detail,
          category: "schedule",
        };
      }
      case "toggle_scheduled_task": {
        const detail =
          typeof obj?.scheduleId === "string" ? obj.scheduleId : undefined;
        return {
          label: "切换定时任务",
          liveLabel: "正在切换定时任务…",
          detail,
          category: "schedule",
        };
      }
      default: {
        const label = `定时任务 · ${taskTool}`;
        return {
          label,
          liveLabel: `正在${label}…`,
          category: "schedule",
        };
      }
    }
  }

  if (toolName.startsWith("mcp__skills__")) {
    const skillTool = toolName.slice("mcp__skills__".length);
    if (skillTool === "list_skills") {
      return {
        label: "查看协作技能",
        liveLabel: "正在查看协作技能…",
        category: "skill",
      };
    }
    const label = `技能 · ${skillTool}`;
    return {
      label,
      liveLabel: `正在${label}…`,
      category: "skill",
    };
  }

  if (toolName.startsWith("mcp__navis__")) {
    const desc = extractCleanDescription(obj);
    const label = `调用 Navis 工具 · ${clean}`;
    return {
      label,
      liveLabel: desc ?? `正在${label}…`,
      detail: pathVal ?? cmdVal ?? queryVal,
      ...(desc ? { fromDescription: true } : {}),
      category: "other",
    };
  }

  if (toolName.startsWith("mcp__")) {
    const rest = toolName.slice("mcp__".length);
    const sepIdx = rest.indexOf("__");
    if (sepIdx !== -1) {
      const server = rest.slice(0, sepIdx);
      const tool = rest.slice(sepIdx + 2);
      const desc = extractCleanDescription(obj);
      const label = `调用 ${server} · ${tool}`;
      return {
        label,
        liveLabel: desc ?? `正在${label}…`,
        detail: pathVal ?? cmdVal ?? queryVal,
        ...(desc ? { fromDescription: true } : {}),
        category: "other",
      };
    }
  }

  const fileName = pathVal ? shortenPathName(pathVal) : undefined;
  switch (clean.toLowerCase()) {
    case "read":
    case "read_file":
    case "view":
      return {
        label: "读取文件",
        liveLabel: fileName ? `正在读取 ${fileName}…` : "正在读取文件…",
        detail: pathVal,
        category: "read",
        resourceKey: pathVal,
      };
    case "memory_read": {
      const memFile = typeof obj?.file === "string" ? obj.file : undefined;
      return {
        label: "读取记忆",
        liveLabel: memFile ? `正在读取记忆 · ${memFile}…` : "正在读取记忆…",
        detail: memFile,
        category: "memory",
        resourceKey: memFile,
      };
    }
    case "memory_write": {
      const memFile = typeof obj?.file === "string" ? obj.file : undefined;
      return {
        label: "更新记忆",
        liveLabel: memFile ? `正在更新记忆 · ${memFile}…` : "正在更新记忆…",
        detail: memFile,
        category: "memory",
        resourceKey: memFile,
      };
    }
    case "memory_delete": {
      const memFile = typeof obj?.file === "string" ? obj.file : undefined;
      return {
        label: "删除记忆",
        liveLabel: memFile ? `正在删除记忆 · ${memFile}…` : "正在删除记忆…",
        detail: memFile,
        category: "memory",
        resourceKey: memFile,
      };
    }
    case "write":
    case "write_file":
      return {
        label: "写入文件",
        liveLabel: fileName ? `正在创建 ${fileName}…` : "正在写入文件…",
        detail: pathVal,
        category: "write",
        resourceKey: pathVal,
      };
    case "edit":
    case "edit_file":
    case "multiedit":
      return {
        label: "编辑文件",
        liveLabel: fileName ? `正在编辑 ${fileName}…` : "正在编辑文件…",
        detail: pathVal,
        category: "edit",
        resourceKey: pathVal,
      };
    case "bash":
    case "shell":
    case "run_command": {
      const shellDesc = extractShellNoteLabel(obj);
      if (shellDesc) {
        return {
          label: shellDesc,
          liveLabel: shellDesc,
          detail: cmdVal,
          fromDescription: true,
          category: "bash",
        };
      }
      return {
        label: "执行命令",
        liveLabel: "正在执行命令…",
        detail: cmdVal,
        category: "bash",
      };
    }
    case "glob":
    case "list_dir":
      return {
        label: "查找文件",
        liveLabel: pathVal
          ? `正在查找 ${truncateInline(pathVal, 40)}…`
          : "正在查找文件…",
        detail: pathVal,
        category: "glob",
      };
    case "grep":
    case "search": {
      const target =
        queryVal ?? (typeof obj?.pattern === "string" ? obj.pattern : undefined);
      return {
        label: "搜索内容",
        liveLabel: target
          ? `正在搜索「${truncateInline(target, 36)}」…`
          : "正在搜索内容…",
        detail: pathVal ?? queryVal,
        category: "grep",
      };
    }
    case "websearch":
    case "web_search":
      return {
        label: "检索网页",
        liveLabel: "正在检索网页…",
        detail: queryVal,
        category: "web_search",
      };
    case "webfetch":
    case "web_fetch": {
      const urlVal = typeof obj?.url === "string" ? obj.url : undefined;
      const host = urlVal ? extractHostname(urlVal) : undefined;
      return {
        label: "读取网页",
        liveLabel: host ? `正在读取网页 · ${host}` : "正在读取网页…",
        detail: urlVal,
        category: "web_fetch",
      };
    }
    case "task":
    case "agent": {
      const desc = extractCleanDescription(obj);
      const promptSnippet =
        typeof obj?.prompt === "string"
          ? truncateInline(obj.prompt, 48)
          : undefined;
      return {
        label: desc ?? "委派子任务",
        liveLabel: desc ?? "正在委派子任务…",
        detail: desc ? undefined : promptSnippet,
        ...(desc ? { fromDescription: true } : {}),
        category: "task",
      };
    }
    case "ask_user": {
      const question =
        typeof obj?.title === "string"
          ? truncateInline(obj.title, 44)
          : typeof obj?.question === "string"
            ? truncateInline(obj.question, 44)
            : typeof obj?.prompt === "string"
              ? truncateInline(obj.prompt, 44)
              : undefined;
      return {
        label: "向用户追问",
        liveLabel: question ? `等待用户确认：${question}` : "正在等待用户确认…",
        detail: question,
        category: "other",
      };
    }
    case "stop_task": {
      const taskId =
        typeof obj?.taskId === "string"
          ? obj.taskId
          : typeof obj?.task_id === "string"
            ? obj.task_id
            : undefined;
      return {
        label: "停止子任务",
        liveLabel: "正在停止子任务…",
        detail: taskId,
        category: "task",
      };
    }
    default: {
      const desc = extractCleanDescription(obj);
      const label = `调用工具 · ${clean}`;
      return {
        label,
        liveLabel: desc ?? `正在${label}…`,
        detail: pathVal ?? cmdVal ?? queryVal,
        ...(desc ? { fromDescription: true } : {}),
        category: "other",
      };
    }
  }
}

export function getTimeGreeting(date = new Date()): string {
  const hour = date.getHours();
  if (hour < 6) return "夜深了，今天一起处理什么？";
  if (hour < 12) return "早上好，今天一起处理什么？";
  if (hour < 18) return "下午好，今天一起处理什么？";
  return "晚上好，今天一起处理什么？";
}

/* -------------------------------------------------------------------------- */
/*  K / M Context Window Formatting, Effort Meta & Region Endpoints           */
/* -------------------------------------------------------------------------- */

export function formatContextWindow(tokens?: number): string {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return "128K";
  // Clean round display for common powers/multiples (e.g. 1048576 -> 1M, 262144 -> 256K)
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    const binaryM = tokens / 1_048_576;
    if (Math.abs(binaryM - Math.round(binaryM)) < 0.02) {
      return `${Math.round(binaryM)}M`;
    }
    const rounded = Math.round(m * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded}M`;
  }
  const k = tokens / 1000;
  const binaryK = tokens / 1024;
  if (
    tokens >= 65536 &&
    Math.abs(binaryK - Math.round(binaryK)) < 0.01 &&
    [64, 128, 256, 512].includes(Math.round(binaryK))
  ) {
    return `${Math.round(binaryK)}K`;
  }
  if (k >= 1) {
    const roundedK = Math.round(k);
    return `${roundedK}K`;
  }
  return String(tokens);
}

export function parseContextWindowInput(raw: string): number | null {
  const s = raw.trim().toUpperCase().replace(/,/g, "");
  if (!s) return null;
  const mMatch = s.match(/^(\d+(?:\.\d+)?)\s*M$/);
  if (mMatch) {
    const n = Number.parseFloat(mMatch[1]);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1_000_000) : null;
  }
  const kMatch = s.match(/^(\d+(?:\.\d+)?)\s*K$/);
  if (kMatch) {
    const n = Number.parseFloat(kMatch[1]);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : null;
  }
  if (/^\d+$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

export function formatCompactTokens(tokens?: number): string {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  return String(Math.round(tokens));
}

export const CONTEXT_WINDOW_PRESETS = [
  "64K",
  "128K",
  "200K",
  "256K",
  "272K",
  "400K",
  "1M",
  "2M",
];

export const EFFORT_LABELS_ZH: Record<ThinkingEffortLevel, string> = {
  off: "关闭",
  min: "极简",
  low: "Low",
  med: "Med",
  high: "High",
  max: "XHigh",
};

export const CAPABILITY_LABELS_ZH: Record<ModelCapabilityTag, string> = {
  thinking: "思考",
  tools: "工具调用",
  vision: "视觉",
  coding: "编程",
  audio: "音频",
  fast: "高速",
};

const LIGHT_CONTEXT_HINTS: Array<[string, number, ThinkingEffortLevel[]]> = [
  ["gpt-5.4-mini", 272_000, ["low", "med", "high"]],
  ["gpt-5.4", 400_000, ["low", "med", "high", "max"]],
  ["gpt-5.3-codex", 272_000, ["low", "med", "high", "max"]],
  ["gpt-5.2-codex", 272_000, ["low", "med", "high"]],
  ["gpt-5", 400_000, ["low", "med", "high"]],
  ["o4-mini", 200_000, ["low", "med", "high"]],
  ["claude-opus-4-6", 1_000_000, ["off", "low", "med", "high", "max"]],
  ["claude-sonnet-4-6", 1_000_000, ["off", "low", "med", "high", "max"]],
  ["claude-sonnet-4-5", 200_000, ["off", "low", "med", "high", "max"]],
  ["claude-opus-4-1", 200_000, ["off", "low", "med", "high", "max"]],
  ["claude-haiku-4-5", 200_000, ["off", "low", "med"]],
  ["minimax-m4", 1_000_000, ["off", "low", "med", "high"]],
  ["minimax-m3.1-flash", 256_000, ["off", "low", "med"]],
  ["minimax-m3", 1_000_000, ["off", "low", "med", "high"]],
  ["minimax-m1", 1_000_000, ["off", "low", "med", "high"]],
  ["minimax-m2.5-highspeed", 200_000, ["off", "low", "med"]],
  ["minimax-m2", 200_000, ["off", "low", "med", "high"]],
  ["kimi", 256_000, ["off", "low", "med", "high"]],
  ["glm-4.7", 200_000, ["off", "low", "med", "high"]],
  ["glm-4.6", 200_000, ["off", "low", "med", "high"]],
  ["glm-4.5", 128_000, ["off", "low", "med"]],
  ["qwen3-coder-plus", 1_000_000, ["off", "low", "med", "high"]],
  ["qwen3.5-plus", 1_000_000, ["off", "low", "med", "high"]],
  ["qwen", 256_000, ["off", "low", "med", "high"]],
  ["deepseek-reasoner", 1_000_000, ["low", "med", "high", "max"]],
  ["deepseek", 1_000_000, ["off", "low", "med"]],
  ["gemini", 1_000_000, ["off", "low", "med", "high"]],
];

export function getModelSpecForProfile(
  profile: ModelProfile | null | undefined,
  modelId: string,
): ModelCapabilitySpec {
  const found = profile?.modelSpecs?.find((s) => s.id === modelId);
  if (found) return found;
  const lower = modelId.toLowerCase();
  const hint = LIGHT_CONTEXT_HINTS.find(([prefix]) => lower.includes(prefix));
  return {
    id: modelId,
    displayName: modelId,
    maxContextSize: hint ? hint[1] : 128_000,
    supportedEfforts: hint ? hint[2] : ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools"],
    enabled: true,
  };
}

export { getEnabledModelsForProfile, resolveProfileModel } from "../../../shared/modelSelection";

export interface RegionEndpointOption {
  id: string;
  label: string;
  baseUrl: string;
}

export const PROVIDER_REGION_ENDPOINTS: Record<string, RegionEndpointOption[]> = {
  minimax: [
    { id: "cn", label: "国内区 (minimaxi.com)", baseUrl: "https://api.minimaxi.com/anthropic" },
    { id: "intl", label: "国际区 (minimax.io)", baseUrl: "https://api.minimax.io/anthropic" },
  ],
  kimi: [
    { id: "cn", label: "国内开放平台", baseUrl: "https://api.moonshot.cn/anthropic" },
    { id: "coding", label: "Kimi Coding Plan", baseUrl: "https://api.kimi.com/coding" },
    { id: "intl", label: "国际平台 (moonshot.ai)", baseUrl: "https://api.moonshot.ai/anthropic" },
  ],
  "zhipu-glm": [
    { id: "cn", label: "国内智谱 BigModel", baseUrl: "https://open.bigmodel.cn/api/anthropic" },
    { id: "zai", label: "国际 Z.ai", baseUrl: "https://api.z.ai/api/anthropic" },
  ],
  qwen: [
    { id: "cn", label: "阿里云国内 (DashScope)", baseUrl: "https://dashscope.aliyuncs.com/apps/anthropic" },
    { id: "intl", label: "阿里云国际站", baseUrl: "https://dashscope-intl.aliyuncs.com/apps/anthropic" },
  ],
};

export type EditableProtocol = ModelProtocol;

function isGoogleNativeBaseUrl(norm: string): boolean {
  if (norm.includes("generativelanguage.googleapis.com")) {
    return !norm.includes("/openai");
  }
  return (
    norm.endsWith("/v1beta") ||
    norm.includes("/v1beta/models") ||
    norm.includes(":generatecontent") ||
    norm.includes(":streamgeneratecontent")
  );
}

export function inferProtocolFromBaseUrl(
  rawUrl: string,
  current: EditableProtocol,
): EditableProtocol {
  const norm = rawUrl.trim().replace(/\/+$/, "").toLowerCase();
  if (norm.endsWith("/anthropic") || norm.endsWith("/anthropic/v1")) {
    return "anthropic";
  }
  if (isGoogleNativeBaseUrl(norm)) {
    return "google";
  }
  if (norm.endsWith("/v1") && (current === "anthropic" || current === "google")) {
    return "openai-chat";
  }
  return current;
}

export function detectProtocolUrlMismatch(
  baseUrl: string,
  protocol: ModelProfile["protocol"],
): string | null {
  const norm = baseUrl.trim().replace(/\/+$/, "").toLowerCase();
  if (!norm) return null;
  if (
    (norm.endsWith("/anthropic") || norm.endsWith("/anthropic/v1")) &&
    protocol !== "anthropic"
  ) {
    return "当前接口地址为 Anthropic 兼容端点（/anthropic），建议将协议切换为 Anthropic Messages（anthropic），否则网关请求路径将不匹配。";
  }
  if (isGoogleNativeBaseUrl(norm) && protocol !== "google") {
    return "当前接口地址为 Google Gemini 原生端点（/v1beta），建议将协议切换为 Google Gemini（google），否则请求路径与鉴权头将不匹配。";
  }
  if (
    (norm.endsWith("/chat/completions") || norm.endsWith("/responses")) &&
    (protocol === "anthropic" || protocol === "google")
  ) {
    return "当前接口地址指向 OpenAI 端点（/chat/completions 或 /responses），建议将协议切换为 OpenAI Chat / Responses。";
  }
  return null;
}

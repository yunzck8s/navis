import type {
  AuthStatus,
  ModelProfile,
  ModelTrack,
  MountMode,
  PermissionMode,
  SkillInfo,
} from "@navis/ipc-contract";

/* -------------------------------------------------------------------------- */
/*  Configured-only model filtering (strictly synced with backend-ux)         */
/* -------------------------------------------------------------------------- */

/**
 * Determines whether a single model profile is genuinely configured and ready
 * to appear in the Cowork chat model dropdown.
 *
 * Rules:
 * - `subscription`: requires official CLI login (`claude` or `codex`) AND not
 *   explicitly disabled by the user (`profile.hasApiKey !== false`).
 * - `api-key`: requires saved API key (`hasApiKey === true`) OR explicitly
 *   saved by the user (`!isPreset`). Keyless presets (`authHeader === "none"`,
 *   e.g. Ollama) are considered configured only once saved (`!isPreset`).
 * - `external-gateway`: requires `!isPreset` OR `hasApiKey === true`.
 */
export function isProfileConfigured(
  profile: ModelProfile,
  authStatus: AuthStatus | null,
): boolean {
  if (profile.track === "subscription") {
    if (profile.hasApiKey === false) {
      return false;
    }
    if (profile.harness === "claude") {
      return Boolean(authStatus?.claude.authenticated);
    }
    if (profile.harness === "codex") {
      return Boolean(authStatus?.codex.authenticated);
    }
    return false;
  }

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
  authStatus: AuthStatus | null,
): ModelProfile[] {
  return profiles.filter((profile) => isProfileConfigured(profile, authStatus));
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
  "claude-subscription": {
    name: "Claude Pro / Max 官方订阅",
    shortName: "Claude 订阅",
    description: "通过本机 Claude Code CLI 官方登录直连，无需提取或保存密钥。",
    badge: "官方 CLI",
  },
  "chatgpt-codex-subscription": {
    name: "ChatGPT Plus / Pro 官方订阅",
    shortName: "Codex 订阅",
    description: "通过本机 Codex CLI 官方登录直连，适合代码与自动化任务。",
    badge: "官方 CLI",
  },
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
  deepseek: {
    name: "DeepSeek",
    shortName: "DeepSeek",
    description: "深度求索 DeepSeek V3 / R1 推理模型，兼容 Anthropic 协议。",
    badge: "高性价比",
  },
  kimi: {
    name: "Kimi（月之暗面）",
    shortName: "Kimi",
    description: "Moonshot Kimi K2 编程套餐与 API 接口，长上下文表现出色。",
    badge: "编程套餐",
  },
  "zhipu-glm": {
    name: "智谱 GLM Coding Plan",
    shortName: "智谱 GLM",
    description: "智谱开放平台 / Z.ai GLM Coding Plan，适配日常开发协作。",
    badge: "编程套餐",
  },
  qwen: {
    name: "通义千问（百炼）",
    shortName: "通义千问",
    description: "阿里云百炼 Qwen3 Coder 编程模型与通用旗舰模型。",
    badge: "编程套餐",
  },
  minimax: {
    name: "MiniMax",
    shortName: "MiniMax",
    description: "MiniMax 官方兼容接口，支持 M1 与长文本处理。",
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
    case "subscription":
      return "官方订阅";
    case "api-key":
      return "API 密钥";
    case "external-gateway":
      return "外部网关";
  }
}

export function getProtocolLabel(protocol: ModelProfile["protocol"]): string {
  switch (protocol) {
    case "cli-native":
      return "原生 CLI";
    case "anthropic":
      return "Anthropic 协议";
    case "openai-chat":
      return "OpenAI Chat";
    case "openai-responses":
      return "OpenAI Responses";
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
}> = [
  {
    id: "ask",
    label: "询问确认",
    description: "执行写入或敏感命令前逐项请求人工审批",
  },
  {
    id: "auto-edit",
    label: "自动编辑",
    description: "自动允许修改已授权目录中的文件",
  },
  {
    id: "plan",
    label: "仅规划",
    description: "只读分析与方案推演，不改动任何文件",
  },
];

export function getPermissionModeLabel(mode: PermissionMode): string {
  return PERMISSION_MODE_OPTIONS.find((m) => m.id === mode)?.label ?? "询问确认";
}

export function formatToolAction(toolName: string, input: unknown): {
  label: string;
  detail?: string;
} {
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

  if (toolName.startsWith("mcp__navis__")) {
    return {
      label: `调用 Navis 工具 · ${clean}`,
      detail: pathVal ?? cmdVal ?? queryVal,
    };
  }

  switch (clean.toLowerCase()) {
    case "read":
    case "read_file":
      return { label: "读取文件", detail: pathVal };
    case "write":
    case "write_file":
      return { label: "写入文件", detail: pathVal };
    case "edit":
    case "edit_file":
    case "multiedit":
      return { label: "编辑文件", detail: pathVal };
    case "bash":
    case "shell":
    case "run_command":
      return { label: "执行命令", detail: cmdVal };
    case "glob":
    case "list_dir":
      return { label: "查找文件", detail: pathVal };
    case "grep":
    case "search":
      return { label: "搜索内容", detail: pathVal ?? queryVal };
    case "websearch":
    case "web_search":
      return { label: "检索网页", detail: queryVal };
    case "webfetch":
    case "web_fetch":
      return { label: "读取网页", detail: typeof obj?.url === "string" ? obj.url : undefined };
    case "task":
    case "agent":
      return {
        label: "委派子任务",
        detail: typeof obj?.description === "string" ? obj.description : undefined,
      };
    default:
      return {
        label: `调用工具 · ${clean}`,
        detail: pathVal ?? cmdVal ?? queryVal,
      };
  }
}

export function getTimeGreeting(date = new Date()): string {
  const hour = date.getHours();
  if (hour < 6) return "夜深了，今天一起处理什么？";
  if (hour < 12) return "早上好，今天一起处理什么？";
  if (hour < 18) return "下午好，今天一起处理什么？";
  return "晚上好，今天一起处理什么？";
}

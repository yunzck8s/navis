import type {
  AgentModelConfig,
  ExecutionMode,
  ModelProfile,
  SubagentModelSelection,
  SubagentRole,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";
import type { LeasedModelEndpoint } from "../workers/workerMessages.js";
import { enrichModelSpec } from "./modelCatalog.js";

/**
 * Sentinel token passed ONLY for keyless local endpoints (e.g. Ollama / vLLM
 * with `authHeader: "none"`) when `ops-daemon` proxy leasing is unavailable.
 * Real provider API keys MUST NEVER be passed to the Agent Worker or Micro-VM.
 */
export const LOCAL_NO_KEY_SENTINEL = "navis-local-no-key";

/**
 * Retired Track 1 official CLI subscription profile IDs kept solely so legacy
 * disk configs (`session.json`, `schedules.json`, `ops-fallback-store.json`,
 * SQLite `model_profiles`) can be silently filtered or migrated without crash.
 */
export const LEGACY_SUBSCRIPTION_PROFILE_IDS: ReadonlySet<string> = new Set([
  "claude-subscription",
  "chatgpt-codex-subscription",
]);

export function isLegacySubscriptionProfile(raw: {
  id?: string;
  track?: string;
  protocol?: string;
}): boolean {
  if (raw.id && LEGACY_SUBSCRIPTION_PROFILE_IDS.has(raw.id)) {
    return true;
  }
  if (raw.track === "subscription") {
    return true;
  }
  if (
    raw.protocol === "native-cli" ||
    (typeof raw.protocol === "string" && raw.protocol.endsWith("-native"))
  ) {
    return true;
  }
  return false;
}

/**
 * Determines whether a model profile is genuinely configured and ready to
 * appear in the chat model picker or run a session:
 * - `api-key`: requires a saved API key OR being explicitly saved (`!isPreset`, e.g. Ollama/vLLM).
 * - `external-gateway`: requires being explicitly saved (`!isPreset`) OR having a saved token.
 */
export function isModelProfileConfigured(profile: ModelProfile): boolean {
  if (isLegacySubscriptionProfile(profile)) {
    return false;
  }
  if (profile.track === "api-key") {
    return profile.hasApiKey === true || !profile.isPreset;
  }
  if (profile.track === "external-gateway") {
    return !profile.isPreset || profile.hasApiKey === true;
  }
  return false;
}

/**
 * Built-in Dual-Track Model Presets for Vercel AI SDK v6 multi-protocol routing:
 * - Track `api-key`: Anthropic API, OpenAI API, Google Gemini, DeepSeek, Kimi,
 *   Zhipu GLM, Qwen, MiniMax, OpenRouter, Ollama / vLLM Local
 * - Track `external-gateway`: Custom Gateway URL (LiteLLM / CLIProxyAPI / New API / CC Switch)
 */
export function getDefaultModelProfiles(): ModelProfile[] {
  return [
    {
      id: "anthropic-api",
      name: "Anthropic API",
      track: "api-key",
      provider: "anthropic",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-6",
      availableModels: [
        "claude-sonnet-4-6",
        "claude-opus-4-6",
        "claude-sonnet-4-5",
        "claude-opus-4-1",
        "claude-haiku-4-5",
      ],
      modelSpecs: [
        "claude-sonnet-4-6",
        "claude-opus-4-6",
        "claude-sonnet-4-5",
        "claude-opus-4-1",
        "claude-haiku-4-5",
      ].map((id) => enrichModelSpec(id)),
      authHeader: "x-api-key",
      hasApiKey: false,
      isPreset: true,
      description:
        "直连 Anthropic 官方 API 密钥（支持 Max 月度 API 额度与自动拉取模型）。",
    },
    {
      id: "openai-api",
      name: "OpenAI API",
      track: "api-key",
      provider: "openai",
      protocol: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.4",
      availableModels: ["gpt-5.4", "gpt-5.4-mini", "gpt-5", "o4-mini"],
      modelSpecs: ["gpt-5.4", "gpt-5.4-mini", "gpt-5", "o4-mini"].map((id) =>
        enrichModelSpec(id),
      ),
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      description: "直连 OpenAI 平台 API 密钥（原生 Responses / Chat 协议）。",
    },
    {
      id: "google-gemini",
      name: "Google Gemini",
      track: "api-key",
      provider: "google",
      protocol: "google",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-pro",
      availableModels: [
        "gemini-2.5-pro",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
      ],
      modelSpecs: [
        "gemini-2.5-pro",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
      ].map((id) => enrichModelSpec(id)),
      authHeader: "x-goog-api-key",
      hasApiKey: false,
      isPreset: true,
      description:
        "直连 Google Gemini 原生 API（支持 1M 上下文、思考推理与动态模型拉取）。",
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      availableModels: ["deepseek-chat", "deepseek-reasoner"],
      modelSpecs: ["deepseek-chat", "deepseek-reasoner"].map((id) =>
        enrichModelSpec(id),
      ),
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      codingPlanTag: "Anthropic 兼容",
      description: "通过 Anthropic 兼容接口调用 DeepSeek V3.2 / R1。",
    },
    {
      id: "kimi",
      name: "Kimi（月之暗面）",
      track: "api-key",
      provider: "moonshot",
      protocol: "anthropic",
      baseUrl: "https://api.moonshot.cn/anthropic",
      model: "kimi-k2.5",
      availableModels: [
        "kimi-k2.5",
        "kimi-k2-thinking",
        "kimi-for-coding",
        "kimi-k2-0905-preview",
      ],
      modelSpecs: [
        "kimi-k2.5",
        "kimi-k2-thinking",
        "kimi-for-coding",
        "kimi-k2-0905-preview",
      ].map((id) => enrichModelSpec(id)),
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      codingPlanTag: "Coding Plan",
      description: "Moonshot Kimi K2.5 / Coding Plan 接口，支持国内与国际区域切换。",
    },
    {
      id: "zhipu-glm",
      name: "智谱 GLM / Z.ai",
      track: "api-key",
      provider: "zhipu",
      protocol: "anthropic",
      baseUrl: "https://open.bigmodel.cn/api/anthropic",
      model: "glm-4.7",
      availableModels: ["glm-4.7", "glm-4.6", "glm-4.5", "glm-4.5-air"],
      modelSpecs: ["glm-4.7", "glm-4.6", "glm-4.5", "glm-4.5-air"].map((id) =>
        enrichModelSpec(id),
      ),
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      codingPlanTag: "Coding Plan",
      description: "智谱 BigModel / Z.ai GLM Coding Plan 接口。",
    },
    {
      id: "qwen",
      name: "通义千问（百炼）",
      track: "api-key",
      provider: "qwen",
      protocol: "anthropic",
      baseUrl: "https://dashscope.aliyuncs.com/apps/anthropic",
      model: "qwen3-coder-plus",
      availableModels: [
        "qwen3-coder-plus",
        "qwen3-coder-next",
        "qwen3.5-plus",
        "qwen-max",
      ],
      modelSpecs: [
        "qwen3-coder-plus",
        "qwen3-coder-next",
        "qwen3.5-plus",
        "qwen-max",
      ].map((id) => enrichModelSpec(id)),
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      codingPlanTag: "Coding Plan",
      description: "阿里云百炼 Qwen3 Coder / Qwen 3.5 编程套餐接口。",
    },
    {
      id: "minimax",
      name: "MiniMax",
      track: "api-key",
      provider: "minimax",
      protocol: "anthropic",
      baseUrl: "https://api.minimaxi.com/anthropic",
      model: "MiniMax-M2.5",
      availableModels: [
        "MiniMax-M2.5",
        "MiniMax-M2.7",
        "MiniMax-M2.5-highspeed",
        "MiniMax-M2.1",
        "MiniMax-M1",
      ],
      modelSpecs: [
        "MiniMax-M2.5",
        "MiniMax-M2.7",
        "MiniMax-M2.5-highspeed",
        "MiniMax-M2.1",
        "MiniMax-M1",
      ].map((id) => enrichModelSpec(id)),
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      codingPlanTag: "Coding Plan",
      description: "MiniMax Token Plan / Anthropic 兼容接口，支持国内与国际区域。",
    },
    {
      id: "openrouter",
      name: "OpenRouter",
      track: "api-key",
      provider: "openrouter",
      protocol: "openai-chat",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "anthropic/claude-sonnet-4",
      availableModels: [
        "anthropic/claude-sonnet-4",
        "google/gemini-2.5-pro",
        "deepseek/deepseek-r1",
      ],
      modelSpecs: [
        "anthropic/claude-sonnet-4",
        "google/gemini-2.5-pro",
        "deepseek/deepseek-r1",
      ].map((id) => enrichModelSpec(id)),
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      description: "通过 Navis 网关调用 OpenRouter 多模型 API，支持拉取完整模型列表。",
    },
    {
      id: "ollama-local",
      name: "Ollama / vLLM（本地）",
      track: "api-key",
      provider: "ollama",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-coder:32b",
      availableModels: ["qwen2.5-coder:32b", "deepseek-r1:14b"],
      modelSpecs: ["qwen2.5-coder:32b", "deepseek-r1:14b"].map((id) =>
        enrichModelSpec(id),
      ),
      authHeader: "none",
      hasApiKey: false,
      isPreset: true,
      description: "零成本接入本机运行的 Ollama 或 vLLM 本地模型服务，支持自动拉取本地模型。",
    },
    {
      id: "external-gateway-default",
      name: "自定义外部网关（LiteLLM / CLIProxyAPI / New API）",
      track: "external-gateway",
      provider: "custom-gateway",
      protocol: "anthropic",
      baseUrl: "http://127.0.0.1:4000",
      model: "claude-sonnet-4-5",
      availableModels: ["claude-sonnet-4-5", "gpt-5.4", "deepseek-chat"],
      modelSpecs: ["claude-sonnet-4-5", "gpt-5.4", "deepseek-chat"].map((id) =>
        enrichModelSpec(id),
      ),
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      description:
        "接入自建 LiteLLM、CLIProxyAPI、New API 或 CC Switch 聚合网关与虚拟密钥。",
    },
  ];
}

export interface ResolveLeasedEndpointInput {
  profile: ModelProfile;
  modelOverride?: string;
  lease?: { leaseToken: string; proxyBaseUrl: string } | null;
}

export interface ResolvedEndpointResult {
  endpoint: LeasedModelEndpoint | null;
  usesProxyLease: boolean;
  error?: string;
}

function isValidHttpBaseUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Resolves a credential-safe `LeasedModelEndpoint` for `agentRuntimeWorker`.
 *
 * Security invariants:
 * 1. NEVER accepts or returns any raw provider API key or gateway virtual key.
 * 2. Authenticated profiles (`authHeader !== "none"`) MUST use an ephemeral
 *    256-bit `ops-daemon` Lease Token aimed at `/proxy/<profileId>`.
 * 3. Only keyless local profiles (`authHeader === "none"`, e.g. Ollama / vLLM)
 *    may connect directly with the `navis-local-no-key` sentinel when no proxy
 *    lease is available.
 */
export function resolveLeasedModelEndpoint(
  input: ResolveLeasedEndpointInput,
): ResolvedEndpointResult {
  const { profile, modelOverride, lease } = input;
  if (isLegacySubscriptionProfile(profile)) {
    return {
      endpoint: null,
      usesProxyLease: false,
      error: `模型配置「${profile.id}」属于已下线的旧版 CLI 订阅轨道，请切换至 API 密钥或外部网关配置。`,
    };
  }

  const model = (modelOverride?.trim() || profile.model || "").trim();
  if (!model) {
    return {
      endpoint: null,
      usesProxyLease: false,
      error: `模型配置「${profile.name}」尚未指定目标模型 ID。`,
    };
  }

  const modelSpec =
    profile.modelSpecs?.find((s) => s.id === model) ?? enrichModelSpec(model);

  if (lease?.proxyBaseUrl?.trim() && lease?.leaseToken?.trim()) {
    return {
      usesProxyLease: true,
      endpoint: {
        profileId: profile.id,
        provider: profile.provider,
        protocol: profile.protocol,
        model,
        proxyBaseUrl: lease.proxyBaseUrl.trim(),
        leaseToken: lease.leaseToken.trim(),
        modelSpec,
      },
    };
  }

  const directBaseUrl = profile.baseUrl.trim();
  if (
    profile.authHeader === "none" &&
    directBaseUrl &&
    isValidHttpBaseUrl(directBaseUrl)
  ) {
    return {
      usesProxyLease: false,
      endpoint: {
        profileId: profile.id,
        provider: profile.provider,
        protocol: profile.protocol,
        model,
        proxyBaseUrl: directBaseUrl,
        leaseToken: LOCAL_NO_KEY_SENTINEL,
        modelSpec,
      },
    };
  }

  return {
    endpoint: null,
    usesProxyLease: false,
    error:
      "ops-daemon 本地网关租约暂不可用；出于安全策略，严禁向 Agent 工作进程或沙箱直接传递原始 API 密钥。",
  };
}

export interface ModelLeaseClientLike {
  listProfiles(): Promise<ModelProfile[]>;
  createProxyLease(
    sessionId: string,
    profileId: string,
    executionMode: ExecutionMode,
  ): Promise<{
    leaseToken: string;
    proxyBaseUrl: string;
    mcpUrl?: string;
    mcpToken?: string;
  } | null>;
}

export interface AcquiredLeasedModelEndpoint {
  endpoint: LeasedModelEndpoint;
  profile: ModelProfile;
  usesProxyLease: boolean;
  mcpEndpoint?: { url: string; token: string };
}

/**
 * Dynamically acquires a scoped 256-bit Lease Token from `ops-daemon` for any
 * configured profile (main session or cross-provider subagent) and builds a
 * credential-safe `LeasedModelEndpoint` for the host `agentRuntimeWorker`.
 */
export async function acquireLeasedModelEndpoint(opts: {
  sessionId: string;
  profileId: string;
  modelOverride?: string;
  leaseClient: ModelLeaseClientLike;
  onLeaseIssued?: (leaseToken: string) => void;
}): Promise<AcquiredLeasedModelEndpoint> {
  const { sessionId, profileId, modelOverride, leaseClient, onLeaseIssued } =
    opts;
  const profiles = await leaseClient.listProfiles();
  const profile = profiles.find((p) => p.id === profileId);
  if (!profile) {
    throw new Error(`未找到模型配置：${profileId}`);
  }
  if (!isModelProfileConfigured(profile)) {
    throw new Error(
      `模型配置「${profile.name}」尚未完成配置，无法申请网关租约。`,
    );
  }

  // `agentRuntimeWorker` always executes inside the host Electron Utility Process,
  // so it always reaches `ops-daemon` over loopback `127.0.0.1` ("local").
  const lease = await leaseClient.createProxyLease(
    sessionId,
    profile.id,
    "local",
  );
  if (lease?.leaseToken) {
    onLeaseIssued?.(lease.leaseToken);
  }

  const resolved = resolveLeasedModelEndpoint({
    profile,
    modelOverride,
    lease,
  });
  if (!resolved.endpoint) {
    throw new Error(
      resolved.error ??
        `无法为模型配置「${profile.name}」解析安全的网关租约端点。`,
    );
  }

  return {
    endpoint: resolved.endpoint,
    profile,
    usesProxyLease: resolved.usesProxyLease,
    mcpEndpoint:
      lease?.mcpUrl && (lease.mcpToken || lease.leaseToken)
        ? { url: lease.mcpUrl, token: lease.mcpToken ?? lease.leaseToken }
        : undefined,
  };
}

export interface ResolvedSubagentRoute {
  profileId: string;
  modelOverride?: string;
  effort?: ThinkingEffortLevel;
  crossProvider: boolean;
}

/**
 * Resolves the effective `(profileId, modelOverride, effort)` target for a
 * subagent role, unlocking unrestricted cross-provider main/subagent routing.
 */
export function resolveSubagentRoute(
  mainProfileId: string,
  mainModel: string,
  config: AgentModelConfig | undefined,
  role: SubagentRole,
): ResolvedSubagentRoute {
  const selection: SubagentModelSelection | undefined =
    config?.enableRoleOverrides && config.roleOverrides?.[role]
      ? config.roleOverrides[role]
      : config?.subagentDefault;

  if (!selection || selection.followMain) {
    return {
      profileId: mainProfileId,
      modelOverride: mainModel || undefined,
      effort: selection?.effort,
      crossProvider: false,
    };
  }

  const targetProfileId =
    selection.profileId?.trim() &&
    !LEGACY_SUBSCRIPTION_PROFILE_IDS.has(selection.profileId.trim())
      ? selection.profileId.trim()
      : mainProfileId;
  const targetModel =
    selection.modelId?.trim() ||
    (targetProfileId === mainProfileId ? mainModel || undefined : undefined);

  return {
    profileId: targetProfileId,
    modelOverride: targetModel,
    effort: selection.effort,
    crossProvider: targetProfileId !== mainProfileId,
  };
}

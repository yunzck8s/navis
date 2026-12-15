import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentModelConfig,
  AuthStatus,
  CliAuthState,
  ExecutionMode,
  ModelProfile,
  SubagentModelSelection,
} from "@navis/ipc-contract";
import {
  probeCliVersion,
  resolveClaudeBinary,
  resolveCodexBinary,
} from "../workers/cliBinaryResolver.js";
import { enrichModelSpec } from "./modelCatalog.js";

/**
 * Determines whether a model profile is genuinely configured and ready to
 * appear in the chat model picker or run a session:
 * - `subscription`: requires the corresponding official CLI login AND not explicitly disabled.
 * - `api-key`: requires a saved API key OR being explicitly saved (`!isPreset`, e.g. Ollama/vLLM).
 * - `external-gateway`: requires being explicitly saved (`!isPreset`) OR having a saved token.
 */
export function isModelProfileConfigured(
  profile: ModelProfile,
  authStatus: Pick<AuthStatus, "claude" | "codex">,
  disabledSubscriptionIds?: ReadonlySet<string> | readonly string[],
): boolean {
  if (profile.track === "subscription") {
    if (profile.hasApiKey === false) {
      return false;
    }
    if (disabledSubscriptionIds) {
      const disabled =
        "has" in disabledSubscriptionIds
          ? disabledSubscriptionIds.has(profile.id)
          : disabledSubscriptionIds.includes(profile.id);
      if (disabled) {
        return false;
      }
    }
    return (
      (profile.harness === "claude" && Boolean(authStatus.claude.authenticated)) ||
      (profile.harness === "codex" && Boolean(authStatus.codex.authenticated))
    );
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
 * Built-in Three-Track Model & Subscription presets:
 * Track 1 (`subscription`): Official Claude Code `/login` + Official Codex ChatGPT OAuth
 * Track 2 (`api-key`): Anthropic API, OpenAI API, DeepSeek, Kimi, Zhipu GLM, Qwen, MiniMax, OpenRouter, Ollama
 * Track 3 (`external-gateway`): Custom Gateway URL (CLIProxyAPI / LiteLLM / New API / CC Switch)
 */
export function getDefaultModelProfiles(): ModelProfile[] {
  return [
    // Track 1: Official Subscriptions (native CLI auth, NEVER scrapes OAuth tokens)
    {
      id: "claude-subscription",
      name: "Claude Pro / Max（官方 CLI）",
      track: "subscription",
      provider: "anthropic-cli",
      harness: "claude",
      protocol: "cli-native",
      baseUrl: "",
      model: "claude-sonnet-4-5",
      availableModels: [
        "claude-sonnet-4-5",
        "claude-opus-4-6",
        "claude-sonnet-4-6",
        "claude-opus-4-1",
        "claude-haiku-4-5",
      ],
      modelSpecs: [
        "claude-sonnet-4-5",
        "claude-opus-4-6",
        "claude-sonnet-4-6",
        "claude-opus-4-1",
        "claude-haiku-4-5",
      ].map((id) => enrichModelSpec(id)),
      authHeader: "none",
      hasApiKey: true,
      isPreset: true,
      description:
        "直接复用本机官方 claude /login 订阅登录态，不读取或提取任何 OAuth 令牌。",
    },
    {
      id: "chatgpt-codex-subscription",
      name: "ChatGPT Plus / Pro（Codex CLI）",
      track: "subscription",
      provider: "openai-codex-cli",
      harness: "codex",
      protocol: "cli-native",
      baseUrl: "",
      model: "gpt-5.4",
      availableModels: [
        "gpt-5.4",
        "gpt-5.3-codex",
        "gpt-5.4-mini",
        "gpt-5.2-codex",
        "o4-mini",
      ],
      modelSpecs: [
        "gpt-5.4",
        "gpt-5.3-codex",
        "gpt-5.4-mini",
        "gpt-5.2-codex",
        "o4-mini",
      ].map((id) => enrichModelSpec(id)),
      authHeader: "none",
      hasApiKey: true,
      isPreset: true,
      description:
        "使用本机官方 codex app-server 与 ChatGPT OAuth 登录会话，支持动态同步模型列表。",
    },

    // Track 2: API Keys & Coding Plans via ops-daemon ephemeral lease
    {
      id: "anthropic-api",
      name: "Anthropic API",
      track: "api-key",
      provider: "anthropic",
      harness: "claude",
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
      description: "直连 Anthropic 官方 API 密钥（支持 Max 月度 API 额度与自动拉取模型）。",
    },
    {
      id: "openai-api",
      name: "OpenAI API",
      track: "api-key",
      provider: "openai",
      harness: "codex",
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
      description: "直连 OpenAI 平台 API 密钥（Responses / Chat 协议）。",
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      harness: "claude",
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
      harness: "claude",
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
      harness: "claude",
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
      harness: "claude",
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
      harness: "claude",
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
      harness: "claude",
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
      harness: "claude",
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

    // Track 3: Custom External Proxy Gateway
    {
      id: "external-gateway-default",
      name: "自定义外部网关（LiteLLM / CLIProxyAPI / New API）",
      track: "external-gateway",
      provider: "custom-gateway",
      harness: "claude",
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

export interface BuildHarnessEnvInput {
  profile: ModelProfile;
  executionMode: ExecutionMode;
  proxyBaseUrl?: string; // e.g. http://127.0.0.1:<port>/proxy/<profileId> or http://192.168.127.254:<port>/proxy/<profileId>
  ephemeralLeaseToken?: string;
  mcpBearerToken?: string;
  customGatewayVirtualKey?: string;
  agentModelConfig?: AgentModelConfig;
}

export interface BuiltHarnessEnv {
  env: Record<string, string>;
  unsetKeys: string[];
  usesProxyLease: boolean;
  warnings: string[];
}

const AMBIENT_LLM_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_MODEL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
];

function canPassSubagentModelDirect(
  profile: ModelProfile,
  selection: SubagentModelSelection | undefined,
): { modelId?: string; crossProvider?: boolean } {
  if (!selection || selection.followMain || !selection.modelId?.trim()) {
    return {};
  }
  const sameOrGateway =
    !selection.profileId ||
    selection.profileId === profile.id ||
    profile.track === "external-gateway";
  return {
    modelId: selection.modelId.trim(),
    crossProvider: !sameOrGateway,
  };
}

function applyAgentRoutingEnv(
  profile: ModelProfile,
  agentModelConfig: AgentModelConfig | undefined,
  env: Record<string, string>,
  warnings: string[],
): void {
  if (!agentModelConfig || profile.harness !== "claude") {
    return;
  }

  const defCheck = canPassSubagentModelDirect(
    profile,
    agentModelConfig.subagentDefault,
  );
  if (defCheck.modelId) {
    if (defCheck.crossProvider) {
      warnings.push(
        `全局子 Agent 模型「${defCheck.modelId}」来自不同供应商（${agentModelConfig.subagentDefault.profileId}），当前主会话未启用跨供应商网关转发，子 Agent 将暂时回退使用当前通道模型。`,
      );
    } else {
      env.CLAUDE_CODE_SUBAGENT_MODEL = defCheck.modelId;
    }
  }

  if (agentModelConfig.enableRoleOverrides && agentModelConfig.roleOverrides) {
    const { Explore, Plan, Review, General } = agentModelConfig.roleOverrides;
    const rolePairs: Array<[string, SubagentModelSelection | undefined, string]> = [
      ["Explore", Explore, "ANTHROPIC_DEFAULT_HAIKU_MODEL"],
      ["Plan", Plan ?? General, "ANTHROPIC_DEFAULT_SONNET_MODEL"],
      ["Review", Review, "ANTHROPIC_DEFAULT_OPUS_MODEL"],
    ];
    for (const [roleName, sel, envKey] of rolePairs) {
      const check = canPassSubagentModelDirect(profile, sel);
      if (check.modelId) {
        if (check.crossProvider) {
          warnings.push(
            `角色 ${roleName} 指定的模型「${check.modelId}」属于跨供应商配置，当前通道暂无法直连切换，已忽略该角色覆写。`,
          );
        } else {
          env[envKey] = check.modelId;
        }
      }
    }
  }
}

/**
 * Pure Three-Track environment builder for child CLI sessions.
 *
 * Security invariants:
 * 1. Track 1 (`subscription`) NEVER extracts or injects OAuth tokens; it clears
 *    conflicting API key overrides so official `claude` / `codex` CLI logins work natively.
 * 2. Track 2 (`api-key`) NEVER passes real provider API keys to child CLIs or the VM!
 *    It strips ambient host provider keys via `unsetKeys` and ONLY injects the ephemeral
 *    256-bit `ephemeralLeaseToken` aimed at the local `ops-daemon` Bifrost proxy
 *    (`127.0.0.1` in local mode or `192.168.127.254` in VM mode).
 * 3. Track 3 (`external-gateway`) routes through the `ops-daemon` proxy when available,
 *    or uses the user's virtual key directly in local mode (never leaking real keys into VM).
 */
export function buildSessionHarnessEnv(
  input: BuildHarnessEnvInput,
): BuiltHarnessEnv {
  const { profile, executionMode, proxyBaseUrl, ephemeralLeaseToken, mcpBearerToken } =
    input;
  const env: Record<string, string> = {};
  // Always strip ambient host LLM credentials first; only explicit track keys are set below.
  const unsetKeys: string[] = [...AMBIENT_LLM_ENV_KEYS];
  const warnings: string[] = [];

  if (mcpBearerToken) {
    env.NAVIS_MCP_TOKEN = mcpBearerToken;
  }

  // Track 1: Official CLI Subscription
  if (profile.track === "subscription") {
    applyAgentRoutingEnv(profile, input.agentModelConfig, env, warnings);
    if (executionMode === "vm") {
      warnings.push(
        "官方 CLI 订阅认证在隔离工作区沙箱或已在 VM 内登录 CLI 时体验最佳。",
      );
    }
    return { env, unsetKeys, usesProxyLease: false, warnings };
  }

  // Track 2: API Key / Coding Plan — strictly via ephemeral proxy lease!
  if (profile.track === "api-key") {
    if (proxyBaseUrl && ephemeralLeaseToken) {
      if (profile.harness === "claude") {
        env.ANTHROPIC_BASE_URL = proxyBaseUrl;
        env.ANTHROPIC_AUTH_TOKEN = ephemeralLeaseToken;
        env.ANTHROPIC_API_KEY = ephemeralLeaseToken;
        if (profile.model) {
          env.ANTHROPIC_MODEL = profile.model;
        }
        applyAgentRoutingEnv(profile, input.agentModelConfig, env, warnings);
      } else {
        env.OPENAI_BASE_URL = proxyBaseUrl;
        env.OPENAI_API_KEY = ephemeralLeaseToken;
      }
      return { env, unsetKeys, usesProxyLease: true, warnings };
    }

    // Ollama / local keyless endpoint fallback
    if (profile.authHeader === "none" && profile.baseUrl) {
      if (profile.harness === "claude") {
        env.ANTHROPIC_BASE_URL = profile.baseUrl;
        env.ANTHROPIC_API_KEY = "navis-local-no-key";
        applyAgentRoutingEnv(profile, input.agentModelConfig, env, warnings);
      } else {
        env.OPENAI_BASE_URL = profile.baseUrl;
        env.OPENAI_API_KEY = "navis-local-no-key";
      }
      return { env, unsetKeys, usesProxyLease: false, warnings };
    }

    warnings.push(
      "ops-daemon Bifrost 代理租约暂不可用；出于安全策略，不会向子进程或 VM 直接注入原始 API 密钥。",
    );
    return { env, unsetKeys, usesProxyLease: false, warnings };
  }

  // Track 3: External Gateway (CLIProxyAPI / LiteLLM / New API / CC Switch)
  if (proxyBaseUrl && ephemeralLeaseToken) {
    if (profile.harness === "claude") {
      env.ANTHROPIC_BASE_URL = proxyBaseUrl;
      env.ANTHROPIC_AUTH_TOKEN = ephemeralLeaseToken;
      env.ANTHROPIC_API_KEY = ephemeralLeaseToken;
      applyAgentRoutingEnv(profile, input.agentModelConfig, env, warnings);
    } else {
      env.OPENAI_BASE_URL = proxyBaseUrl;
      env.OPENAI_API_KEY = ephemeralLeaseToken;
    }
    return { env, unsetKeys, usesProxyLease: true, warnings };
  }

  if (executionMode === "vm") {
    warnings.push(
      "无临时 ops-daemon 代理租约时，拒绝向 VM 传入外部网关原始凭据。",
    );
    return { env, unsetKeys, usesProxyLease: false, warnings };
  }

  // Local mode direct external gateway URL + user-scoped virtual key
  if (profile.baseUrl) {
    if (profile.harness === "claude") {
      env.ANTHROPIC_BASE_URL = profile.baseUrl;
      if (input.customGatewayVirtualKey) {
        env.ANTHROPIC_AUTH_TOKEN = input.customGatewayVirtualKey;
        env.ANTHROPIC_API_KEY = input.customGatewayVirtualKey;
      }
      applyAgentRoutingEnv(profile, input.agentModelConfig, env, warnings);
    } else {
      env.OPENAI_BASE_URL = profile.baseUrl;
      if (input.customGatewayVirtualKey) {
        env.OPENAI_API_KEY = input.customGatewayVirtualKey;
      }
    }
  }

  return { env, unsetKeys, usesProxyLease: false, warnings };
}

/**
 * Non-intrusively detects whether official `claude` and `codex` CLIs are
 * installed and signed in. NEVER reads or copies OAuth secrets.
 */
export function detectCliAuthStatus(opts?: {
  opsDaemonConnected?: boolean;
  opsDaemonAddr?: string;
  claudeBinPath?: string;
  codexBinPath?: string;
}): AuthStatus {
  const home = os.homedir();

  // Detect Claude Code CLI (metadata check only — zero OAuth scraping)
  const claudeBin = resolveClaudeBinary(opts?.claudeBinPath);
  let claudeAuthenticated = false;
  let claudeAccountLabel: string | undefined;

  const claudeConfigPath = path.join(home, ".claude.json");
  const claudeCredPath = path.join(home, ".claude", ".credentials.json");
  if (fs.existsSync(claudeCredPath)) {
    claudeAuthenticated = true;
  }
  if (fs.existsSync(claudeConfigPath)) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(claudeConfigPath, "utf8"),
      ) as Record<string, unknown>;
      const oauthAccount = parsed.oauthAccount as
        | { emailAddress?: string; organizationName?: string }
        | undefined;
      if (oauthAccount?.emailAddress) {
        claudeAuthenticated = true;
        claudeAccountLabel = oauthAccount.organizationName
          ? `${oauthAccount.emailAddress} (${oauthAccount.organizationName})`
          : oauthAccount.emailAddress;
      }
    } catch {
      // ignore malformed user config
    }
  }

  const claude: CliAuthState = {
    installed: Boolean(claudeBin),
    binaryPath: claudeBin?.displayPath,
    version: claudeBin ? probeCliVersion(claudeBin) : undefined,
    authenticated: claudeAuthenticated,
    accountLabel: claudeAccountLabel,
    loginCommand: "claude /login",
    note: claudeBin
      ? claudeAuthenticated
        ? "已检测到本机官方 Claude Code CLI 登录会话。"
        : "已安装 Claude Code CLI。请在终端运行 claude /login 登录您的 Claude Pro / Max 订阅。"
      : "尚未安装 Claude Code CLI，请先执行 npm install -g @anthropic-ai/claude-code 安装。",
  };

  // Detect OpenAI Codex CLI (presence check only — zero token extraction)
  const codexBin = resolveCodexBinary(opts?.codexBinPath);
  const codexAuthPath = path.join(home, ".codex", "auth.json");
  const codexAuthenticated = fs.existsSync(codexAuthPath);

  const codex: CliAuthState = {
    installed: Boolean(codexBin),
    binaryPath: codexBin?.displayPath,
    version: codexBin ? probeCliVersion(codexBin) : undefined,
    authenticated: codexAuthenticated,
    accountLabel: codexAuthenticated ? "已登录 Codex CLI" : undefined,
    loginCommand: "codex login",
    note: codexBin
      ? codexAuthenticated
        ? "已检测到本机官方 Codex CLI（ChatGPT OAuth）登录会话。"
        : "已安装 Codex CLI。请在终端运行 codex login 登录您的 ChatGPT Plus / Pro 订阅。"
      : "尚未安装 OpenAI Codex CLI，请先执行 npm install -g @openai/codex 安装。",
  };

  return {
    claude,
    codex,
    opsDaemonConnected: Boolean(opts?.opsDaemonConnected),
    opsDaemonAddr: opts?.opsDaemonAddr,
  };
}

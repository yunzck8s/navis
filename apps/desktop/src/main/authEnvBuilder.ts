import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AuthStatus,
  CliAuthState,
  ExecutionMode,
  ModelProfile,
} from "@navis/ipc-contract";
import {
  probeCliVersion,
  resolveClaudeBinary,
  resolveCodexBinary,
} from "../workers/cliBinaryResolver.js";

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
      name: "Claude Pro / Max (Official CLI)",
      track: "subscription",
      provider: "anthropic-cli",
      harness: "claude",
      protocol: "cli-native",
      baseUrl: "",
      model: "claude-sonnet-4-5",
      availableModels: [
        "claude-opus-4-1",
        "claude-sonnet-4-5",
        "claude-haiku-4-5",
      ],
      authHeader: "none",
      hasApiKey: true,
      isPreset: true,
      description:
        "Uses your official `claude /login` subscription directly inside Claude Code CLI without extracting tokens.",
    },
    {
      id: "chatgpt-codex-subscription",
      name: "ChatGPT Plus / Pro (Codex CLI)",
      track: "subscription",
      provider: "openai-codex-cli",
      harness: "codex",
      protocol: "cli-native",
      baseUrl: "",
      model: "gpt-5.3-codex",
      availableModels: ["gpt-5.3-codex", "o4-mini", "gpt-5"],
      authHeader: "none",
      hasApiKey: true,
      isPreset: true,
      description:
        "Uses official `codex app-server` with your ChatGPT OAuth session.",
    },

    // Track 2: API Keys & Coding Plans via Bifrost / ops-daemon ephemeral lease
    {
      id: "anthropic-api",
      name: "Anthropic API",
      track: "api-key",
      provider: "anthropic",
      harness: "claude",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-5",
      availableModels: [
        "claude-opus-4-1",
        "claude-sonnet-4-5",
        "claude-haiku-4-5",
      ],
      authHeader: "x-api-key",
      hasApiKey: false,
      isPreset: true,
      description: "Direct Anthropic Console API key (including Max monthly API credits).",
    },
    {
      id: "openai-api",
      name: "OpenAI API",
      track: "api-key",
      provider: "openai",
      harness: "codex",
      protocol: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5",
      availableModels: ["gpt-5", "gpt-5-mini", "o4-mini"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      description: "Direct OpenAI Platform API key via Responses/Chat proxy.",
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
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      codingPlanTag: "Anthropic-Compatible",
      description: "DeepSeek V3 / R1 via Anthropic-compatible endpoint.",
    },
    {
      id: "kimi",
      name: "Kimi (Moonshot)",
      track: "api-key",
      provider: "moonshot",
      harness: "claude",
      protocol: "anthropic",
      baseUrl: "https://api.moonshot.cn/anthropic",
      model: "kimi-k2-thinking",
      availableModels: ["kimi-k2-thinking", "kimi-k2-0905-preview"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      codingPlanTag: "Coding Plan",
      description: "Moonshot Kimi K2 Coding Plan / API endpoint.",
    },
    {
      id: "zhipu-glm",
      name: "Zhipu GLM / Z.ai",
      track: "api-key",
      provider: "zhipu",
      harness: "claude",
      protocol: "anthropic",
      baseUrl: "https://open.bigmodel.cn/api/anthropic",
      model: "glm-4.5",
      availableModels: ["glm-4.5", "glm-4.5-air"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      codingPlanTag: "Coding Plan",
      description: "Zhipu BigModel / Z.ai GLM Coding Plan.",
    },
    {
      id: "qwen",
      name: "Qwen (DashScope)",
      track: "api-key",
      provider: "qwen",
      harness: "claude",
      protocol: "anthropic",
      baseUrl: "https://dashscope.aliyuncs.com/apps/anthropic",
      model: "qwen3-coder-plus",
      availableModels: ["qwen3-coder-plus", "qwen-max"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      codingPlanTag: "Coding Plan",
      description: "Alibaba Cloud Qwen3 Coder endpoint.",
    },
    {
      id: "minimax",
      name: "MiniMax",
      track: "api-key",
      provider: "minimax",
      harness: "claude",
      protocol: "anthropic",
      baseUrl: "https://api.minimaxi.com/anthropic",
      model: "MiniMax-M1",
      availableModels: ["MiniMax-M1", "MiniMax-Text-01"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      description: "MiniMax Anthropic-compatible API endpoint.",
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
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      description: "Multi-provider OpenRouter API translated via Navis Bifrost gateway.",
    },
    {
      id: "ollama-local",
      name: "Ollama / vLLM (Local)",
      track: "api-key",
      provider: "ollama",
      harness: "claude",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-coder:32b",
      availableModels: ["qwen2.5-coder:32b", "deepseek-r1:14b"],
      authHeader: "none",
      hasApiKey: true,
      isPreset: true,
      description: "Zero-cost local models running on Ollama or vLLM.",
    },

    // Track 3: Custom External Proxy Gateway
    {
      id: "external-gateway-default",
      name: "Custom Gateway (LiteLLM / CLIProxyAPI / New API)",
      track: "external-gateway",
      provider: "custom-gateway",
      harness: "claude",
      protocol: "anthropic",
      baseUrl: "http://127.0.0.1:4000",
      model: "claude-sonnet-4-5",
      availableModels: ["claude-sonnet-4-5", "gpt-5", "deepseek-chat"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
      description:
        "Connect your self-hosted LiteLLM, CLIProxyAPI, New API, or CC Switch endpoint with a virtual key.",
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
];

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
    if (executionMode === "vm") {
      warnings.push(
        "Official CLI subscription auth runs best in Local Mode or with an authenticated CLI session inside the VM.",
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
      } else {
        env.OPENAI_BASE_URL = profile.baseUrl;
        env.OPENAI_API_KEY = "navis-local-no-key";
      }
      return { env, unsetKeys, usesProxyLease: false, warnings };
    }

    warnings.push(
      "ops-daemon Bifrost proxy lease is unavailable; real API keys are never injected directly into child processes or VMs.",
    );
    return { env, unsetKeys, usesProxyLease: false, warnings };
  }

  // Track 3: External Gateway (CLIProxyAPI / LiteLLM / New API / CC Switch)
  if (proxyBaseUrl && ephemeralLeaseToken) {
    if (profile.harness === "claude") {
      env.ANTHROPIC_BASE_URL = proxyBaseUrl;
      env.ANTHROPIC_AUTH_TOKEN = ephemeralLeaseToken;
      env.ANTHROPIC_API_KEY = ephemeralLeaseToken;
    } else {
      env.OPENAI_BASE_URL = proxyBaseUrl;
      env.OPENAI_API_KEY = ephemeralLeaseToken;
    }
    return { env, unsetKeys, usesProxyLease: true, warnings };
  }

  if (executionMode === "vm") {
    warnings.push(
      "Refused to pass raw external gateway credentials into VM without an ephemeral ops-daemon proxy lease.",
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
}): AuthStatus {
  const home = os.homedir();

  // Detect Claude Code CLI (metadata check only — zero OAuth scraping)
  const claudeBin = resolveClaudeBinary();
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
        ? "Official Claude Code CLI session detected."
        : "Claude Code CLI installed. Run `claude /login` in your terminal to sign in with Claude Pro/Max."
      : "Install Claude Code CLI with `npm install -g @anthropic-ai/claude-code`.",
  };

  // Detect OpenAI Codex CLI (presence check only — zero token extraction)
  const codexBin = resolveCodexBinary();
  const codexAuthPath = path.join(home, ".codex", "auth.json");
  const codexAuthenticated = fs.existsSync(codexAuthPath);

  const codex: CliAuthState = {
    installed: Boolean(codexBin),
    binaryPath: codexBin?.displayPath,
    version: codexBin ? probeCliVersion(codexBin) : undefined,
    authenticated: codexAuthenticated,
    accountLabel: codexAuthenticated ? "Codex CLI Signed In" : undefined,
    loginCommand: "codex login",
    note: codexBin
      ? codexAuthenticated
        ? "Official Codex CLI ChatGPT OAuth session detected."
        : "Codex CLI installed. Run `codex login` to authenticate with ChatGPT Plus/Pro."
      : "Install OpenAI Codex CLI with `npm install -g @openai/codex`.",
  };

  return {
    claude,
    codex,
    opsDaemonConnected: Boolean(opts?.opsDaemonConnected),
    opsDaemonAddr: opts?.opsDaemonAddr,
  };
}

import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ThinkingEffortLevel } from "@navis/ipc-contract";
import {
  extractReasoningMiddleware,
  type LanguageModel,
  type SystemModelMessage,
  wrapLanguageModel,
} from "ai";
import type { LeasedModelEndpoint } from "../workerMessages.js";
import type { ResolvedModelBinding } from "./types.js";

export interface ResolveModelOptions {
  endpoint: LeasedModelEndpoint;
  thinkingEnabled: boolean;
  thinkingEffort: ThinkingEffortLevel;
  sessionId?: string;
}

export type ModelBindingFactory = (
  options: ResolveModelOptions,
) => ResolvedModelBinding;

const DEFAULT_FALLBACK_TOKEN = "navis-local-no-key";

const ANTHROPIC_BUDGET_BY_EFFORT: Record<
  Exclude<ThinkingEffortLevel, "off">,
  number
> = {
  min: 2048,
  low: 4096,
  med: 10240,
  high: 20480,
  max: 32768,
};

const GEMINI_25_BUDGET_BY_EFFORT: Record<
  Exclude<ThinkingEffortLevel, "off">,
  number
> = {
  min: 1024,
  low: 4096,
  med: 8192,
  high: 16384,
  max: 24576,
};

function stripTrailingSlashes(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function normalizeAnthropicBaseUrl(proxyBaseUrl: string): string {
  const clean = stripTrailingSlashes(proxyBaseUrl);
  if (/\/v\d+(?:alpha|beta)?$/i.test(clean)) {
    return clean;
  }
  return `${clean}/v1`;
}

export function normalizeGoogleBaseUrl(proxyBaseUrl: string): string {
  const clean = stripTrailingSlashes(proxyBaseUrl);
  if (/\/v1(?:alpha|beta)$/i.test(clean)) {
    return clean;
  }
  return `${clean}/v1beta`;
}

export function sanitizeCompatProviderName(provider: string): string {
  const trimmed = provider.trim().toLowerCase();
  if (!trimmed || trimmed === "openai-compatible") {
    return "navis-compat";
  }
  const normalized = trimmed.replace(/[^a-z0-9_-]/g, "_");
  return normalized || "navis-compat";
}

export function isClaude46OrNewer(modelId: string): boolean {
  const m = modelId.trim().toLowerCase();
  const match = m.match(/claude-(?:(?:opus|sonnet|haiku)-)?(\d+)(?:[.-](\d+))?/);
  if (!match) {
    return false;
  }
  const major = Number.parseInt(match[1], 10);
  if (major >= 5) {
    return true;
  }
  if (major === 4 && match[2]) {
    // 4+ digit suffixes like 20250514 are YYYYMMDD release dates, not minor versions.
    if (match[2].length >= 4) {
      return false;
    }
    return Number.parseInt(match[2], 10) >= 6;
  }
  return false;
}

export function isGemini3OrNewer(modelId: string): boolean {
  const m = modelId.trim().toLowerCase();
  return /gemini-(?:[3-9]|\d{2,})(?:\b|[.-])/.test(m);
}

export function isLocalThinkTagProvider(
  provider: string,
  proxyBaseUrl: string,
): boolean {
  const p = provider.trim().toLowerCase();
  if (p === "ollama" || p === "vllm" || p === "lmstudio" || p === "local") {
    return true;
  }
  const url = proxyBaseUrl.trim().toLowerCase();
  return (
    (url.includes("127.0.0.1:11434") ||
      url.includes("localhost:11434") ||
      url.includes("127.0.0.1:8000") ||
      url.includes("localhost:8000")) &&
    !url.includes("/proxy/")
  );
}

export function supportsAnthropicCacheControl(
  endpoint: LeasedModelEndpoint,
): boolean {
  if (endpoint.protocol !== "anthropic") {
    return false;
  }
  const provider = endpoint.provider.trim().toLowerCase();
  return provider === "anthropic";
}

export function mapAnthropicEffort(
  effort: ThinkingEffortLevel,
): "low" | "medium" | "high" | "max" {
  switch (effort) {
    case "min":
    case "low":
      return "low";
    case "high":
      return "high";
    case "max":
      return "max";
    case "med":
    default:
      return "medium";
  }
}

export function mapOpenAIResponsesEffort(
  thinkingEnabled: boolean,
  effort: ThinkingEffortLevel,
): "none" | "minimal" | "low" | "medium" | "high" | "xhigh" {
  if (!thinkingEnabled || effort === "off") {
    return "none";
  }
  switch (effort) {
    case "min":
      return "minimal";
    case "low":
      return "low";
    case "med":
      return "medium";
    case "high":
      return "high";
    case "max":
      return "xhigh";
  }
}

export function mapGemini3ThinkingLevel(
  effort: Exclude<ThinkingEffortLevel, "off">,
): "minimal" | "low" | "medium" | "high" {
  switch (effort) {
    case "min":
      return "minimal";
    case "low":
      return "low";
    case "med":
      return "medium";
    case "high":
    case "max":
      return "high";
  }
}

export function mapCompatReasoningEffort(
  effort: Exclude<ThinkingEffortLevel, "off">,
): "low" | "medium" | "high" {
  switch (effort) {
    case "min":
    case "low":
      return "low";
    case "med":
      return "medium";
    case "high":
    case "max":
      return "high";
  }
}

export function resolveDefaultMaxOutputTokens(
  endpoint: LeasedModelEndpoint,
): number | undefined {
  if (endpoint.protocol !== "anthropic") {
    return undefined;
  }
  if (/^claude-/i.test(endpoint.model.trim())) {
    return undefined;
  }
  return 8192;
}

export function resolveDefaultMaxContextSize(
  endpoint: LeasedModelEndpoint,
): number {
  if (
    endpoint.modelSpec?.maxContextSize &&
    endpoint.modelSpec.maxContextSize > 0
  ) {
    return endpoint.modelSpec.maxContextSize;
  }
  const m = endpoint.model.trim().toLowerCase();
  if (m.includes("gemini")) {
    return 1_000_000;
  }
  if (m.includes("claude")) {
    return 200_000;
  }
  if (m.includes("gpt-5") || m.includes("o3") || m.includes("o4")) {
    return 200_000;
  }
  if (m.includes("gpt-4o") || m.includes("gpt-4.1")) {
    return 128_000;
  }
  if (
    m.includes("deepseek") ||
    m.includes("qwen") ||
    m.includes("kimi") ||
    m.includes("glm") ||
    m.includes("minimax")
  ) {
    return 128_000;
  }
  return 128_000;
}

/**
 * Builds the system instructions payload for `streamText({ instructions })`.
 * For native Anthropic endpoints, attaches an ephemeral prompt cache breakpoint.
 */
export function buildSystemMessage(
  systemPrompt: string,
  skillsPrompt: string,
  endpoint: LeasedModelEndpoint,
): SystemModelMessage | undefined {
  const combined = [systemPrompt.trim(), skillsPrompt.trim()]
    .filter(Boolean)
    .join("\n\n");
  if (!combined) {
    return undefined;
  }

  if (supportsAnthropicCacheControl(endpoint)) {
    return {
      role: "system",
      content: combined,
      providerOptions: {
        anthropic: {
          cacheControl: { type: "ephemeral" },
        },
      },
    };
  }

  return {
    role: "system",
    content: combined,
  };
}

/**
 * Resolves a leased model endpoint into a Vercel AI SDK v7 `LanguageModel`
 * and protocol-specific `providerOptions`, strictly obeying all runtime
 * invariants:
 * - Never passes raw API keys (only 256-bit Lease Token or local sentinel).
 * - `@ai-sdk/anthropic` receives ONLY `apiKey` (never both `apiKey` and `authToken`).
 * - `@ai-sdk/openai` Responses sets `store: false` and `include: ["reasoning.encrypted_content"]`.
 * - `@ai-sdk/openai-compatible` sets `includeUsage: true` and keys `providerOptions` by `name`.
 * - `@ai-sdk/google` always supplies non-empty `apiKey` and `/v1beta` baseURL.
 */
export function resolveModelBinding(
  options: ResolveModelOptions,
): ResolvedModelBinding {
  const { endpoint, thinkingEnabled, thinkingEffort, sessionId } = options;
  const leaseToken = endpoint.leaseToken.trim() || DEFAULT_FALLBACK_TOKEN;
  const thinkingActive = thinkingEnabled && thinkingEffort !== "off";
  const maxContextSize = resolveDefaultMaxContextSize(endpoint);

  switch (endpoint.protocol) {
    case "anthropic": {
      const baseURL = normalizeAnthropicBaseUrl(endpoint.proxyBaseUrl);
      const anthropic = createAnthropic({
        baseURL,
        apiKey: leaseToken,
      });
      const model = anthropic(endpoint.model);

      let anthropicOptions: Record<string, unknown>;
      if (!thinkingActive) {
        anthropicOptions = {
          thinking: { type: "disabled" },
        };
      } else if (
        supportsAnthropicCacheControl(endpoint) &&
        isClaude46OrNewer(endpoint.model)
      ) {
        anthropicOptions = {
          thinking: { type: "adaptive", display: "summarized" },
          effort: mapAnthropicEffort(thinkingEffort),
          sendReasoning: true,
        };
      } else {
        const budgetTokens =
          ANTHROPIC_BUDGET_BY_EFFORT[
            thinkingEffort as Exclude<ThinkingEffortLevel, "off">
          ] ?? 10240;
        anthropicOptions = {
          thinking: { type: "enabled", budgetTokens },
          sendReasoning: true,
        };
      }

      const maxOutputTokens = resolveDefaultMaxOutputTokens(endpoint);

      return {
        endpoint,
        model,
        providerOptions: {
          anthropic: anthropicOptions,
        },
        maxContextSize,
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      };
    }

    case "openai-responses": {
      const baseURL = stripTrailingSlashes(endpoint.proxyBaseUrl);
      const openai = createOpenAI({
        baseURL,
        apiKey: leaseToken,
      });
      // Default `openai(modelId)` invokes OpenAI Responses API (/responses)
      const model = openai(endpoint.model);
      const reasoningEffort = mapOpenAIResponsesEffort(
        thinkingEnabled,
        thinkingEffort,
      );

      const openaiOptions: Record<string, unknown> = {
        store: false,
        include: ["reasoning.encrypted_content"],
        reasoningEffort,
        ...(thinkingActive ? { reasoningSummary: "auto" } : {}),
        ...(sessionId ? { promptCacheKey: sessionId } : {}),
      };

      return {
        endpoint,
        model,
        providerOptions: {
          openai: openaiOptions,
        },
        maxContextSize,
      };
    }

    case "openai-chat": {
      const baseURL = stripTrailingSlashes(endpoint.proxyBaseUrl);
      const providerKey = sanitizeCompatProviderName(endpoint.provider);
      const compat = createOpenAICompatible({
        name: providerKey,
        baseURL,
        apiKey: leaseToken,
        includeUsage: true,
      });

      const rawModel = compat(endpoint.model);
      const model: LanguageModel = isLocalThinkTagProvider(
        endpoint.provider,
        endpoint.proxyBaseUrl,
      )
        ? wrapLanguageModel({
            model: rawModel,
            middleware: extractReasoningMiddleware({ tagName: "think" }),
          })
        : rawModel;

      const lowerProvider = endpoint.provider.trim().toLowerCase();
      let compatOptions: Record<string, unknown> = {};

      if (lowerProvider === "qwen" || lowerProvider === "dashscope") {
        compatOptions = {
          enable_thinking: thinkingActive,
        };
      } else if (
        lowerProvider === "deepseek" ||
        lowerProvider === "zhipu" ||
        lowerProvider === "glm" ||
        lowerProvider === "minimax"
      ) {
        compatOptions = {
          thinking: { type: thinkingActive ? "enabled" : "disabled" },
        };
      } else if (thinkingActive) {
        compatOptions = {
          reasoningEffort: mapCompatReasoningEffort(
            thinkingEffort as Exclude<ThinkingEffortLevel, "off">,
          ),
        };
      }

      return {
        endpoint,
        model,
        providerOptions:
          Object.keys(compatOptions).length > 0
            ? { [providerKey]: compatOptions }
            : {},
        maxContextSize,
      };
    }

    case "google": {
      const baseURL = normalizeGoogleBaseUrl(endpoint.proxyBaseUrl);
      const google = createGoogleGenerativeAI({
        baseURL,
        apiKey: leaseToken,
      });
      const model = google(endpoint.model);

      let thinkingConfig: Record<string, unknown>;
      if (!thinkingActive) {
        thinkingConfig = {
          thinkingBudget: 0,
          includeThoughts: false,
        };
      } else if (isGemini3OrNewer(endpoint.model)) {
        thinkingConfig = {
          thinkingLevel: mapGemini3ThinkingLevel(
            thinkingEffort as Exclude<ThinkingEffortLevel, "off">,
          ),
          includeThoughts: true,
        };
      } else {
        const thinkingBudget =
          GEMINI_25_BUDGET_BY_EFFORT[
            thinkingEffort as Exclude<ThinkingEffortLevel, "off">
          ] ?? 8192;
        thinkingConfig = {
          thinkingBudget,
          includeThoughts: true,
        };
      }

      return {
        endpoint,
        model,
        providerOptions: {
          google: {
            thinkingConfig,
          },
        },
        maxContextSize,
      };
    }
  }
}

/**
 * Best-effort USD cost estimation mirroring `services/ops-daemon/internal/gateway/presets.go`
 * so `turn.done` events always carry consistent cost figures.
 */
export function estimateTurnCostUsd(
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens = 0,
): number {
  const p = provider.trim().toLowerCase();
  const m = model.trim().toLowerCase();
  if (p === "ollama" || p === "vllm" || m.includes("local")) {
    return 0;
  }

  let inputPerM = 3.0;
  let outputPerM = 15.0;
  let cachePerM = 0.3;

  if (m.includes("opus")) {
    inputPerM = 15.0;
    outputPerM = 75.0;
    cachePerM = 1.5;
  } else if (m.includes("haiku")) {
    inputPerM = 0.8;
    outputPerM = 4.0;
    cachePerM = 0.08;
  } else if (m.includes("sonnet") || m.includes("claude")) {
    inputPerM = 3.0;
    outputPerM = 15.0;
    cachePerM = 0.3;
  } else if (m.includes("gpt-5") || m.includes("o3") || m.includes("codex")) {
    inputPerM = 2.5;
    outputPerM = 10.0;
    cachePerM = 0.25;
  } else if (m.includes("gpt-4o-mini")) {
    inputPerM = 0.15;
    outputPerM = 0.6;
    cachePerM = 0.075;
  } else if (m.includes("gemini") && m.includes("flash")) {
    inputPerM = 0.3;
    outputPerM = 2.5;
    cachePerM = 0.03;
  } else if (m.includes("gemini")) {
    inputPerM = 1.25;
    outputPerM = 10.0;
    cachePerM = 0.125;
  } else if (m.includes("deepseek")) {
    inputPerM = 0.27;
    outputPerM = 1.1;
    cachePerM = 0.07;
  } else if (m.includes("kimi") || m.includes("moonshot")) {
    inputPerM = 0.6;
    outputPerM = 2.5;
    cachePerM = 0.15;
  } else if (m.includes("glm")) {
    inputPerM = 0.5;
    outputPerM = 2.0;
    cachePerM = 0.1;
  } else if (m.includes("qwen")) {
    inputPerM = 0.4;
    outputPerM = 1.6;
    cachePerM = 0.1;
  } else if (m.includes("minimax")) {
    inputPerM = 0.4;
    outputPerM = 1.6;
    cachePerM = 0.1;
  }

  const nonCachedInput = Math.max(0, inputTokens - cacheReadTokens);
  return (
    (nonCachedInput * inputPerM +
      outputTokens * outputPerM +
      cacheReadTokens * cachePerM) /
    1_000_000
  );
}

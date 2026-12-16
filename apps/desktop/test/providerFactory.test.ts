import { describe, expect, it } from "vitest";
import {
  buildSystemMessage,
  estimateTurnCostUsd,
  isClaude46OrNewer,
  isGemini3OrNewer,
  normalizeAnthropicBaseUrl,
  normalizeGoogleBaseUrl,
  resolveDefaultMaxContextSize,
  resolveDefaultMaxOutputTokens,
  resolveModelBinding,
  sanitizeCompatProviderName,
} from "../src/workers/agent/providerFactory.js";
import type { LeasedModelEndpoint } from "../src/workers/workerMessages.js";

function makeEndpoint(
  overrides: Partial<LeasedModelEndpoint>,
): LeasedModelEndpoint {
  return {
    profileId: "test-profile",
    provider: "anthropic",
    protocol: "anthropic",
    model: "claude-sonnet-4-6",
    proxyBaseUrl: "http://127.0.0.1:43110/proxy/test-profile",
    leaseToken: "lease-256bit-token-xyz",
    ...overrides,
  };
}

describe("providerFactory — four-protocol Vercel AI SDK v6 model resolver", () => {
  it("normalizes Anthropic and Google proxy URLs without duplicating version segments", () => {
    expect(
      normalizeAnthropicBaseUrl("http://127.0.0.1:8080/proxy/anthropic-api/"),
    ).toBe("http://127.0.0.1:8080/proxy/anthropic-api/v1");
    expect(
      normalizeAnthropicBaseUrl("http://127.0.0.1:8080/proxy/anthropic-api/v1"),
    ).toBe("http://127.0.0.1:8080/proxy/anthropic-api/v1");
    expect(
      normalizeAnthropicBaseUrl("https://open.bigmodel.cn/api/paas/v4"),
    ).toBe("https://open.bigmodel.cn/api/paas/v4");

    expect(
      normalizeGoogleBaseUrl("http://127.0.0.1:8080/proxy/google-gemini"),
    ).toBe("http://127.0.0.1:8080/proxy/google-gemini/v1beta");
    expect(
      normalizeGoogleBaseUrl("http://127.0.0.1:8080/proxy/google-gemini/v1beta/"),
    ).toBe("http://127.0.0.1:8080/proxy/google-gemini/v1beta");
  });

  it("resolves Anthropic native Claude 4.6+ with adaptive thinking and ephemeral prompt cache", () => {
    expect(isClaude46OrNewer("claude-opus-4-6")).toBe(true);
    expect(isClaude46OrNewer("claude-sonnet-4-6-20260101")).toBe(true);
    expect(isClaude46OrNewer("claude-sonnet-4-20250514")).toBe(false);
    expect(isClaude46OrNewer("deepseek-chat")).toBe(false);

    const endpoint = makeEndpoint({
      provider: "anthropic",
      protocol: "anthropic",
      model: "claude-opus-4-6",
    });

    const adaptive = resolveModelBinding({
      endpoint,
      thinkingEnabled: true,
      thinkingEffort: "high",
      sessionId: "sess-1",
    });

    expect(adaptive.providerOptions).toEqual({
      anthropic: {
        thinking: { type: "adaptive", display: "summarized" },
        effort: "high",
        sendReasoning: true,
      },
    });
    expect(adaptive.maxContextSize).toBe(200_000);

    // Disabled thinking
    const disabled = resolveModelBinding({
      endpoint,
      thinkingEnabled: false,
      thinkingEffort: "high",
    });
    expect(disabled.providerOptions).toEqual({
      anthropic: {
        thinking: { type: "disabled" },
      },
    });

    // Ephemeral cacheControl on native Anthropic system message
    const sysMsg = buildSystemMessage("System rules", "Skill A", endpoint);
    expect(sysMsg).toEqual({
      role: "system",
      content: "System rules\n\nSkill A",
      providerOptions: {
        anthropic: {
          cacheControl: { type: "ephemeral" },
        },
      },
    });
  });

  it("resolves domestic Anthropic-compatible providers with budget thinking and no native cacheControl", () => {
    const endpoint = makeEndpoint({
      profileId: "deepseek",
      provider: "deepseek",
      protocol: "anthropic",
      model: "deepseek-chat",
      proxyBaseUrl: "http://127.0.0.1:43110/proxy/deepseek",
    });

    const med = resolveModelBinding({
      endpoint,
      thinkingEnabled: true,
      thinkingEffort: "med",
    });
    expect(med.providerOptions).toEqual({
      anthropic: {
        thinking: { type: "enabled", budgetTokens: 10240 },
        sendReasoning: true,
      },
    });

    const max = resolveModelBinding({
      endpoint,
      thinkingEnabled: true,
      thinkingEffort: "max",
    });
    expect(max.providerOptions).toEqual({
      anthropic: {
        thinking: { type: "enabled", budgetTokens: 32768 },
        sendReasoning: true,
      },
    });

    const sysMsg = buildSystemMessage("System rules", "", endpoint);
    expect(sysMsg).toEqual({
      role: "system",
      content: "System rules",
    });
  });

  it("resolves OpenAI Responses with stateless store:false, encrypted reasoning, and effort mapping", () => {
    const endpoint = makeEndpoint({
      profileId: "openai-api",
      provider: "openai",
      protocol: "openai-responses",
      model: "gpt-5.4",
      proxyBaseUrl: "http://127.0.0.1:43110/proxy/openai-api",
    });

    const bindingMax = resolveModelBinding({
      endpoint,
      thinkingEnabled: true,
      thinkingEffort: "max",
      sessionId: "sess-openai-1",
    });

    expect(bindingMax.providerOptions).toEqual({
      openai: {
        store: false,
        include: ["reasoning.encrypted_content"],
        reasoningEffort: "xhigh",
        reasoningSummary: "auto",
        promptCacheKey: "sess-openai-1",
      },
    });
    expect(bindingMax.model).toBeDefined();

    const bindingOff = resolveModelBinding({
      endpoint,
      thinkingEnabled: false,
      thinkingEffort: "med",
      sessionId: "sess-openai-1",
    });
    expect(bindingOff.providerOptions).toEqual({
      openai: {
        store: false,
        include: ["reasoning.encrypted_content"],
        reasoningEffort: "none",
        promptCacheKey: "sess-openai-1",
      },
    });
  });

  it("resolves OpenAI-Compatible providers with provider-keyed providerOptions and Ollama think middleware", () => {
    expect(sanitizeCompatProviderName("openai-compatible")).toBe("navis-compat");
    expect(sanitizeCompatProviderName("Qwen")).toBe("qwen");

    // Qwen uses enable_thinking under providerOptions.qwen
    const qwen = resolveModelBinding({
      endpoint: makeEndpoint({
        profileId: "qwen",
        provider: "qwen",
        protocol: "openai-chat",
        model: "qwen3-coder-plus",
        proxyBaseUrl: "http://127.0.0.1:43110/proxy/qwen",
      }),
      thinkingEnabled: true,
      thinkingEffort: "med",
    });
    expect(qwen.providerOptions).toEqual({
      qwen: { enable_thinking: true },
    });
    expect(qwen.providerOptions).not.toHaveProperty("openai-compatible");

    // DeepSeek / Zhipu / MiniMax use thinking: { type: enabled | disabled }
    const deepseek = resolveModelBinding({
      endpoint: makeEndpoint({
        profileId: "deepseek-chat",
        provider: "deepseek",
        protocol: "openai-chat",
        model: "deepseek-reasoner",
        proxyBaseUrl: "http://127.0.0.1:43110/proxy/deepseek-chat",
      }),
      thinkingEnabled: false,
      thinkingEffort: "high",
    });
    expect(deepseek.providerOptions).toEqual({
      deepseek: { thinking: { type: "disabled" } },
    });

    // Local Ollama wraps with extractReasoningMiddleware (returns LanguageModelV3)
    const ollama = resolveModelBinding({
      endpoint: makeEndpoint({
        profileId: "ollama-local",
        provider: "ollama",
        protocol: "openai-chat",
        model: "qwen2.5-coder:32b",
        proxyBaseUrl: "http://127.0.0.1:11434/v1",
        leaseToken: "",
      }),
      thinkingEnabled: true,
      thinkingEffort: "low",
    });
    expect(ollama.providerOptions).toEqual({
      ollama: { reasoningEffort: "low" },
    });
    expect(typeof ollama.model).toBe("object");
  });

  it("resolves Google Gemini 2.5 budget vs Gemini 3+ level thinkingConfig with non-empty apiKey", () => {
    expect(isGemini3OrNewer("gemini-3-pro")).toBe(true);
    expect(isGemini3OrNewer("gemini-2.5-pro")).toBe(false);

    const g25 = resolveModelBinding({
      endpoint: makeEndpoint({
        profileId: "google-gemini",
        provider: "google",
        protocol: "google",
        model: "gemini-2.5-pro",
        proxyBaseUrl: "http://127.0.0.1:43110/proxy/google-gemini",
        // Even an empty leaseToken must not throw loadApiKey error
        leaseToken: "",
      }),
      thinkingEnabled: true,
      thinkingEffort: "high",
    });
    expect(g25.providerOptions).toEqual({
      google: {
        thinkingConfig: {
          thinkingBudget: 16384,
          includeThoughts: true,
        },
      },
    });
    expect(g25.maxContextSize).toBe(1_000_000);

    const g3 = resolveModelBinding({
      endpoint: makeEndpoint({
        profileId: "google-gemini",
        provider: "google",
        protocol: "google",
        model: "gemini-3-flash",
        proxyBaseUrl: "http://127.0.0.1:43110/proxy/google-gemini",
      }),
      thinkingEnabled: true,
      thinkingEffort: "min",
    });
    expect(g3.providerOptions).toEqual({
      google: {
        thinkingConfig: {
          thinkingLevel: "minimal",
          includeThoughts: true,
        },
      },
    });

    const gOff = resolveModelBinding({
      endpoint: makeEndpoint({
        profileId: "google-gemini",
        provider: "google",
        protocol: "google",
        model: "gemini-2.5-flash",
        proxyBaseUrl: "http://127.0.0.1:43110/proxy/google-gemini",
      }),
      thinkingEnabled: false,
      thinkingEffort: "med",
    });
    expect(gOff.providerOptions).toEqual({
      google: {
        thinkingConfig: {
          thinkingBudget: 0,
          includeThoughts: false,
        },
      },
    });
  });

  it("respects explicit modelSpec.maxContextSize and estimates turn cost consistently", () => {
    const customCtx = resolveDefaultMaxContextSize(
      makeEndpoint({
        model: "custom-small",
        modelSpec: {
          id: "custom-small",
          maxContextSize: 32_768,
          enabled: true,
        },
      }),
    );
    expect(customCtx).toBe(32_768);

    expect(estimateTurnCostUsd("ollama", "qwen2.5-coder:32b", 10_000, 2_000)).toBe(0);
    const sonnetCost = estimateTurnCostUsd(
      "anthropic",
      "claude-sonnet-4-6",
      1_000_000,
      100_000,
      500_000,
    );
    // 500k non-cached * $3/M ($1.5) + 500k cache * $0.3/M ($0.15) + 100k output * $15/M ($1.5) = $3.15
    expect(sonnetCost).toBeCloseTo(3.15, 5);
  });

  it("sets explicit maxOutputTokens=8192 only for non-Claude models on anthropic protocol", () => {
    const deepseekFlash = makeEndpoint({
      profileId: "deepseek",
      provider: "deepseek",
      protocol: "anthropic",
      model: "DeepSeek-Flash",
    });
    expect(resolveDefaultMaxOutputTokens(deepseekFlash)).toBe(8192);

    const flashOff = resolveModelBinding({
      endpoint: deepseekFlash,
      thinkingEnabled: false,
      thinkingEffort: "off",
    });
    expect(flashOff.maxOutputTokens).toBe(8192);

    const minimaxMed = resolveModelBinding({
      endpoint: makeEndpoint({
        profileId: "minimax",
        provider: "minimax",
        protocol: "anthropic",
        model: "MiniMax-M4",
      }),
      thinkingEnabled: true,
      thinkingEffort: "med",
    });
    // Does not double-add budgetTokens (10240) into maxOutputTokens
    expect(minimaxMed.maxOutputTokens).toBe(8192);
    expect(minimaxMed.providerOptions).toEqual({
      anthropic: {
        thinking: { type: "enabled", budgetTokens: 10240 },
        sendReasoning: true,
      },
    });

    const officialClaude = resolveModelBinding({
      endpoint: makeEndpoint({
        provider: "anthropic",
        protocol: "anthropic",
        model: "claude-sonnet-4-6",
      }),
      thinkingEnabled: true,
      thinkingEffort: "high",
    });
    expect(officialClaude.maxOutputTokens).toBeUndefined();

    const openai = resolveModelBinding({
      endpoint: makeEndpoint({
        provider: "openai",
        protocol: "openai-responses",
        model: "gpt-5.4",
      }),
      thinkingEnabled: true,
      thinkingEffort: "med",
    });
    expect(openai.maxOutputTokens).toBeUndefined();

    const compat = resolveModelBinding({
      endpoint: makeEndpoint({
        provider: "deepseek",
        protocol: "openai-chat",
        model: "deepseek-chat",
      }),
      thinkingEnabled: true,
      thinkingEffort: "med",
    });
    expect(compat.maxOutputTokens).toBeUndefined();

    const google = resolveModelBinding({
      endpoint: makeEndpoint({
        provider: "google",
        protocol: "google",
        model: "gemini-2.5-pro",
      }),
      thinkingEnabled: true,
      thinkingEffort: "med",
    });
    expect(google.maxOutputTokens).toBeUndefined();
  });
});

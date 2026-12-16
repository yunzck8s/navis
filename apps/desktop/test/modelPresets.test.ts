import type { AgentModelConfig, ModelProfile } from "@navis/ipc-contract";
import { describe, expect, it, vi } from "vitest";
import {
  acquireLeasedModelEndpoint,
  getDefaultModelProfiles,
  isLegacySubscriptionProfile,
  isModelProfileConfigured,
  LOCAL_NO_KEY_SENTINEL,
  resolveLeasedModelEndpoint,
  resolveSubagentRoute,
} from "../src/main/modelPresets.js";

describe("modelPresets — Dual-Track presets, zero-key lease resolution & cross-provider subagent routing", () => {
  const presets = getDefaultModelProfiles();

  it("includes all non-subscription presets plus google-gemini and zero legacy subscription presets", () => {
    const ids = presets.map((p) => p.id);
    expect(ids).toContain("anthropic-api");
    expect(ids).toContain("openai-api");
    expect(ids).toContain("google-gemini");
    expect(ids).toContain("deepseek");
    expect(ids).toContain("kimi");
    expect(ids).toContain("zhipu-glm");
    expect(ids).toContain("qwen");
    expect(ids).toContain("minimax");
    expect(ids).toContain("openrouter");
    expect(ids).toContain("ollama-local");
    expect(ids).toContain("external-gateway-default");

    expect(ids).not.toContain("claude-subscription");
    expect(ids).not.toContain("chatgpt-codex-subscription");
    expect(presets.every((p) => !isLegacySubscriptionProfile(p))).toBe(true);
    expect(presets.every((p) => !isModelProfileConfigured(p))).toBe(true);

    const gemini = presets.find((p) => p.id === "google-gemini")!;
    expect(gemini.protocol).toBe("google");
    expect(gemini.authHeader).toBe("x-goog-api-key");
    expect(gemini.provider).toBe("google");
    expect(gemini.baseUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta",
    );
    expect(gemini.availableModels).toContain("gemini-2.5-pro");
  });

  it("resolves leased endpoints using ONLY 256-bit Lease Tokens and NEVER passes raw API keys", () => {
    const deepseek = presets.find((p) => p.id === "deepseek")!;
    const gemini = presets.find((p) => p.id === "google-gemini")!;
    const gateway = presets.find((p) => p.id === "external-gateway-default")!;
    const ollama = presets.find((p) => p.id === "ollama-local")!;

    // 1. With ops-daemon lease: returns LeasedModelEndpoint with leaseToken & proxyBaseUrl
    const leased = resolveLeasedModelEndpoint({
      profile: deepseek,
      modelOverride: "deepseek-reasoner",
      lease: {
        leaseToken: "a".repeat(64),
        proxyBaseUrl: "http://127.0.0.1:18080/proxy/deepseek",
      },
    });
    expect(leased.usesProxyLease).toBe(true);
    expect(leased.endpoint).toMatchObject({
      profileId: "deepseek",
      provider: "deepseek",
      protocol: "anthropic",
      model: "deepseek-reasoner",
      proxyBaseUrl: "http://127.0.0.1:18080/proxy/deepseek",
      leaseToken: "a".repeat(64),
    });
    expect(leased.endpoint?.modelSpec?.maxContextSize).toBe(1_000_000);

    // 2. Google Gemini with lease preserves protocol: "google"
    const leasedGemini = resolveLeasedModelEndpoint({
      profile: gemini,
      lease: {
        leaseToken: "b".repeat(64),
        proxyBaseUrl: "http://127.0.0.1:18080/proxy/google-gemini",
      },
    });
    expect(leasedGemini.usesProxyLease).toBe(true);
    expect(leasedGemini.endpoint?.protocol).toBe("google");
    expect(leasedGemini.endpoint?.leaseToken).toBe("b".repeat(64));

    // 3. Authenticated api-key or external-gateway WITHOUT lease MUST fail safely (zero raw key)
    const noLeaseApi = resolveLeasedModelEndpoint({ profile: deepseek });
    expect(noLeaseApi.endpoint).toBeNull();
    expect(noLeaseApi.usesProxyLease).toBe(false);
    expect(noLeaseApi.error).toContain("租约");

    const noLeaseGateway = resolveLeasedModelEndpoint({ profile: gateway });
    expect(noLeaseGateway.endpoint).toBeNull();
    expect(noLeaseGateway.usesProxyLease).toBe(false);

    // 4. Keyless local Ollama without lease connects with LOCAL_NO_KEY_SENTINEL
    const keylessOllama = resolveLeasedModelEndpoint({ profile: ollama });
    expect(keylessOllama.usesProxyLease).toBe(false);
    expect(keylessOllama.endpoint).toMatchObject({
      profileId: "ollama-local",
      provider: "ollama",
      protocol: "openai-chat",
      proxyBaseUrl: "http://127.0.0.1:11434/v1",
      leaseToken: LOCAL_NO_KEY_SENTINEL,
    });
  });

  it("dynamically acquires cross-provider subagent leases via ops-daemon and reports issued tokens", async () => {
    const geminiConfigured: ModelProfile = {
      ...presets.find((p) => p.id === "google-gemini")!,
      hasApiKey: true,
      isPreset: false,
    };
    const deepseekUnconfigured = presets.find((p) => p.id === "deepseek")!;

    const createProxyLease = vi.fn(async (sessionId: string, profileId: string) => ({
      leaseToken: `lease-${sessionId}-${profileId}`,
      proxyBaseUrl: `http://127.0.0.1:19000/proxy/${profileId}`,
      mcpUrl: "http://127.0.0.1:19000/mcp",
      mcpToken: `lease-${sessionId}-${profileId}`,
    }));

    const issuedTokens: string[] = [];
    const acquired = await acquireLeasedModelEndpoint({
      sessionId: "cw-sub-1",
      profileId: "google-gemini",
      modelOverride: "gemini-2.5-flash",
      leaseClient: {
        listProfiles: async () => [geminiConfigured, deepseekUnconfigured],
        createProxyLease,
      },
      onLeaseIssued: (tok) => issuedTokens.push(tok),
    });

    expect(createProxyLease).toHaveBeenCalledWith(
      "cw-sub-1",
      "google-gemini",
      "local",
    );
    expect(issuedTokens).toEqual(["lease-cw-sub-1-google-gemini"]);
    expect(acquired.endpoint).toMatchObject({
      profileId: "google-gemini",
      protocol: "google",
      model: "gemini-2.5-flash",
      leaseToken: "lease-cw-sub-1-google-gemini",
      proxyBaseUrl: "http://127.0.0.1:19000/proxy/google-gemini",
    });

    // Rejects unconfigured target without issuing a lease
    await expect(
      acquireLeasedModelEndpoint({
        sessionId: "cw-sub-1",
        profileId: "deepseek",
        leaseClient: {
          listProfiles: async () => [geminiConfigured, deepseekUnconfigured],
          createProxyLease,
        },
      }),
    ).rejects.toThrow(/尚未完成配置/);
    expect(createProxyLease).toHaveBeenCalledTimes(1);
  });

  it("resolves unrestricted cross-provider subagent routes per role", () => {
    const config: AgentModelConfig = {
      subagentDefault: {
        followMain: false,
        profileId: "deepseek",
        modelId: "deepseek-chat",
        effort: "low",
      },
      enableRoleOverrides: true,
      roleOverrides: {
        Explore: {
          followMain: false,
          profileId: "google-gemini",
          modelId: "gemini-2.5-flash",
          effort: "low",
        },
        Review: {
          followMain: true,
        },
      },
    };

    expect(
      resolveSubagentRoute("anthropic-api", "claude-sonnet-4-6", config, "Explore"),
    ).toEqual({
      profileId: "google-gemini",
      modelOverride: "gemini-2.5-flash",
      effort: "low",
      crossProvider: true,
    });

    expect(
      resolveSubagentRoute("anthropic-api", "claude-sonnet-4-6", config, "Plan"),
    ).toEqual({
      profileId: "deepseek",
      modelOverride: "deepseek-chat",
      effort: "low",
      crossProvider: true,
    });

    expect(
      resolveSubagentRoute("anthropic-api", "claude-sonnet-4-6", config, "Review"),
    ).toEqual({
      profileId: "anthropic-api",
      modelOverride: "claude-sonnet-4-6",
      effort: undefined,
      crossProvider: false,
    });
  });
});

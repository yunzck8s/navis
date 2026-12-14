import { describe, expect, it } from "vitest";
import {
  buildSessionHarnessEnv,
  getDefaultModelProfiles,
} from "../src/main/authEnvBuilder.js";
import { mapCodexModelListPayload } from "../src/main/codexModelDiscovery.js";
import {
  buildModelsUrlCandidates,
  fetchRemoteModelsDirect,
  parseModelsResponseBody,
  redactApiKey,
} from "../src/main/modelCatalog.js";

describe("Dynamic model discovery, Codex model/list & subagent env routing", () => {
  it("builds multi-candidate /models URLs stripping Anthropic & Coding Plan suffixes", () => {
    expect(buildModelsUrlCandidates("https://api.minimaxi.com/anthropic")).toEqual([
      "https://api.minimaxi.com/anthropic/v1/models",
      "https://api.minimaxi.com/anthropic/models",
      "https://api.minimaxi.com/v1/models",
      "https://api.minimaxi.com/models",
    ]);

    expect(
      buildModelsUrlCandidates("https://dashscope.aliyuncs.com/apps/anthropic"),
    ).toEqual([
      "https://dashscope.aliyuncs.com/apps/anthropic/v1/models",
      "https://dashscope.aliyuncs.com/apps/anthropic/models",
      "https://dashscope.aliyuncs.com/v1/models",
      "https://dashscope.aliyuncs.com/models",
    ]);

    expect(buildModelsUrlCandidates("https://api.openai.com/v1")).toEqual([
      "https://api.openai.com/v1/models",
    ]);
  });

  it("parses OpenAI and Gemini/models payloads and enriches metadata (including 1M DeepSeek & MiniMax-M4)", () => {
    const specs = parseModelsResponseBody(
      JSON.stringify({
        data: [
          { id: "MiniMax-M2.7", display_name: "MiniMax M2.7", context_length: 200000 },
          { id: "models/kimi-k2.5", context_window: 256000 },
          { id: "DeepSeek-Flash" },
          { id: "deepseek-chat" },
          { id: "MiniMax-M4" },
          { id: "MiniMax-M3.1-Flash" },
          { id: "custom-model", limits: { context: "1M" } },
          { id: "vllm-model", max_model_len: 400000 },
        ],
      }),
    );

    expect(specs).toHaveLength(8);
    expect(specs[0]).toMatchObject({
      id: "MiniMax-M2.7",
      displayName: "MiniMax M2.7",
      maxContextSize: 200000,
    });
    expect(specs[1]).toMatchObject({
      id: "kimi-k2.5",
      maxContextSize: 256000,
    });
    expect(specs[2]).toMatchObject({
      id: "DeepSeek-Flash",
      maxContextSize: 1_000_000,
    });
    expect(specs[3]).toMatchObject({
      id: "deepseek-chat",
      maxContextSize: 1_000_000,
    });
    expect(specs[4]).toMatchObject({
      id: "MiniMax-M4",
      maxContextSize: 1_000_000,
    });
    expect(specs[5]).toMatchObject({
      id: "MiniMax-M3.1-Flash",
      maxContextSize: 256_000,
    });
    expect(specs[6]).toMatchObject({
      id: "custom-model",
      maxContextSize: 1_000_000,
    });
    expect(specs[7]).toMatchObject({
      id: "vllm-model",
      maxContextSize: 400_000,
    });
  });

  it("probes candidates cleanly, redacts keys, and falls back to curated catalog when coding plan lacks /models", async () => {
    const visited: string[] = [];
    const res = await fetchRemoteModelsDirect({
      baseUrl: "https://api.minimaxi.com/anthropic",
      protocol: "anthropic",
      authHeader: "bearer",
      apiKey: "sk-mm-secret-999",
      provider: "minimax",
      fetchFn: async (url) => {
        visited.push(String(url));
        if (String(url) === "https://api.minimaxi.com/v1/models") {
          return new Response(
            JSON.stringify({
              data: [
                { id: "MiniMax-M2.5", context_length: 200000 },
                { id: "MiniMax-M2.7", context_length: 200000 },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    expect(res.ok).toBe(true);
    expect(res.source).toBe("remote-api");
    expect(res.models.map((m) => m.id)).toEqual(["MiniMax-M2.5", "MiniMax-M2.7"]);
    expect(visited).toEqual([
      "https://api.minimaxi.com/anthropic/v1/models",
      "https://api.minimaxi.com/anthropic/models",
      "https://api.minimaxi.com/v1/models",
    ]);

    // When all candidates return 404 (some Coding Plan keys disallow /models), degrade gracefully
    const fallbackRes = await fetchRemoteModelsDirect({
      baseUrl: "https://api.minimaxi.com/anthropic",
      protocol: "anthropic",
      authHeader: "bearer",
      apiKey: "sk-mm-secret-999",
      provider: "minimax",
      fetchFn: async () => new Response("Not Found", { status: 404 }),
    });
    expect(fallbackRes.ok).toBe(true);
    expect(fallbackRes.source).toBe("curated-catalog");
    expect(fallbackRes.models.some((m) => m.id === "MiniMax-M2.5")).toBe(true);

    // Never leak secret in error strings
    expect(redactApiKey("error for sk-mm-secret-999 here", "sk-mm-secret-999")).toBe(
      "error for [REDACTED] here",
    );
  });

  it("maps Codex app-server model/list response into ModelCapabilitySpec[]", () => {
    const specs = mapCodexModelListPayload({
      data: [
        {
          id: "gpt-5.4",
          displayName: "GPT-5.4",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
            { reasoningEffort: "xhigh" },
          ],
          defaultReasoningEffort: "high",
          inputModalities: ["text", "image"],
        },
        {
          id: "gpt-5.4-mini",
          supportedReasoningEfforts: ["minimal", "low", "medium", "high"],
        },
      ],
    });

    expect(specs).toHaveLength(2);
    expect(specs[0]).toMatchObject({
      id: "gpt-5.4",
      maxContextSize: 400000,
      supportedEfforts: ["low", "med", "high", "max"],
      defaultEffort: "high",
    });
    expect(specs[0].capabilities).toContain("vision");
    expect(specs[1].supportedEfforts).toEqual(["min", "low", "med", "high"]);
  });

  it("injects Claude subagent env overrides for Layer 1 & Layer 2 when same profile or gateway", () => {
    const minimax = getDefaultModelProfiles().find((p) => p.id === "minimax")!;

    const envRes = buildSessionHarnessEnv({
      profile: minimax,
      executionMode: "local",
      proxyBaseUrl: "http://127.0.0.1:9000/proxy/minimax",
      ephemeralLeaseToken: "lease-token-abc",
      agentModelConfig: {
        subagentDefault: {
          followMain: false,
          profileId: "minimax",
          modelId: "MiniMax-M2.5-highspeed",
          effort: "low",
        },
        enableRoleOverrides: true,
        roleOverrides: {
          Explore: {
            followMain: false,
            profileId: "minimax",
            modelId: "MiniMax-M2.5-highspeed",
          },
          Review: {
            followMain: false,
            profileId: "minimax",
            modelId: "MiniMax-M2.7",
          },
        },
      },
    });

    expect(envRes.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe("MiniMax-M2.5-highspeed");
    expect(envRes.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("MiniMax-M2.5-highspeed");
    expect(envRes.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("MiniMax-M2.7");
    expect(envRes.warnings).toHaveLength(0);

    // Cross-provider subagent selection produces a warning instead of failing silently
    const crossRes = buildSessionHarnessEnv({
      profile: minimax,
      executionMode: "local",
      proxyBaseUrl: "http://127.0.0.1:9000/proxy/minimax",
      ephemeralLeaseToken: "lease-token-abc",
      agentModelConfig: {
        subagentDefault: {
          followMain: false,
          profileId: "kimi",
          modelId: "kimi-k2.5",
        },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
    });
    expect(crossRes.env.CLAUDE_CODE_SUBAGENT_MODEL).toBeUndefined();
    expect(crossRes.warnings.length).toBeGreaterThan(0);
  });
});

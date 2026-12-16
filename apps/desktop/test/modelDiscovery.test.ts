import { describe, expect, it } from "vitest";
import {
  buildModelsUrlCandidates,
  fetchRemoteModelsDirect,
  getCuratedModelsForProvider,
  parseModelsResponseBody,
  redactApiKey,
} from "../src/main/modelCatalog.js";

describe("Dynamic model discovery across Anthropic, OpenAI, Google Gemini & Coding Plans", () => {
  it("builds multi-candidate /models URLs including Google /v1beta and versioned /vN paths", () => {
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

    // Google Gemini with /v1beta already present
    expect(
      buildModelsUrlCandidates(
        "https://generativelanguage.googleapis.com/v1beta",
        "google",
      ),
    ).toEqual(["https://generativelanguage.googleapis.com/v1beta/models"]);

    // Google Gemini bare host derives /v1beta/models first
    expect(
      buildModelsUrlCandidates(
        "https://generativelanguage.googleapis.com",
        "google",
      ),
    ).toEqual([
      "https://generativelanguage.googleapis.com/v1beta/models",
      "https://generativelanguage.googleapis.com/models",
    ]);

    // Custom version segment (/v4) avoids duplicate /v1 insertion
    expect(
      buildModelsUrlCandidates("https://open.bigmodel.cn/api/paas/v4"),
    ).toEqual(["https://open.bigmodel.cn/api/paas/v4/models"]);
  });

  it("parses OpenAI and Google Gemini /v1beta/models payloads and enriches metadata", () => {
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

    // Google Gemini `/v1beta/models` format with `models/` prefix & `inputTokenLimit`
    const geminiSpecs = parseModelsResponseBody(
      JSON.stringify({
        models: [
          {
            name: "models/gemini-2.5-pro",
            displayName: "Gemini 2.5 Pro",
            inputTokenLimit: 1048576,
          },
          {
            name: "models/gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
            inputTokenLimit: 1048576,
          },
        ],
      }),
    );
    expect(geminiSpecs).toHaveLength(2);
    expect(geminiSpecs[0]).toMatchObject({
      id: "gemini-2.5-pro",
      displayName: "Gemini 2.5 Pro",
      maxContextSize: 1048576,
    });
    expect(geminiSpecs[1]).toMatchObject({
      id: "gemini-2.5-flash",
      maxContextSize: 1048576,
    });
  });

  it("probes candidates cleanly, sends x-goog-api-key for Google, redacts keys, and falls back to curated catalog", async () => {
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

    // Google Gemini dynamic fetch uses /v1beta/models + x-goog-api-key header
    let googleUrl = "";
    let googleHeader = "";
    const googleRes = await fetchRemoteModelsDirect({
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      protocol: "google",
      authHeader: "x-goog-api-key",
      apiKey: "AIza-test-gemini-key",
      provider: "google",
      fetchFn: async (url, init) => {
        googleUrl = String(url);
        googleHeader =
          (init?.headers as Record<string, string>)?.["x-goog-api-key"] ?? "";
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-2.5-pro",
                displayName: "Gemini 2.5 Pro",
                inputTokenLimit: 1048576,
              },
            ],
          }),
          { status: 200 },
        );
      },
    });
    expect(googleRes.ok).toBe(true);
    expect(googleRes.source).toBe("remote-api");
    expect(googleUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models",
    );
    expect(googleHeader).toBe("AIza-test-gemini-key");
    expect(googleRes.models[0]?.id).toBe("gemini-2.5-pro");
    expect(getCuratedModelsForProvider("google").map((m) => m.id)).toContain(
      "gemini-2.5-pro",
    );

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
});

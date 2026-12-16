import { describe, expect, it } from "vitest";
import {
  detectProtocolUrlMismatch,
  formatToolAction,
  getProtocolLabel,
  inferProtocolFromBaseUrl,
} from "../src/renderer/src/lib/modelConfig";

describe("modelConfig protocol/baseUrl guards", () => {
  it("infers anthropic when endpoint ends with /anthropic or /anthropic/v1", () => {
    expect(
      inferProtocolFromBaseUrl("https://api.minimaxi.com/anthropic", "openai-chat"),
    ).toBe("anthropic");
    expect(
      inferProtocolFromBaseUrl("https://api.example.com/anthropic/v1/", "openai-responses"),
    ).toBe("anthropic");
  });

  it("infers google for Gemini native endpoints and avoids hijacking Gemini OpenAI-compat URLs", () => {
    expect(
      inferProtocolFromBaseUrl(
        "https://generativelanguage.googleapis.com/v1beta",
        "anthropic",
      ),
    ).toBe("google");
    expect(
      inferProtocolFromBaseUrl("https://proxy.example.com/v1beta/", "openai-chat"),
    ).toBe("google");
    expect(
      inferProtocolFromBaseUrl(
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "openai-chat",
      ),
    ).toBe("openai-chat");
  });

  it("infers openai-chat when switching from anthropic or google to a /v1 endpoint", () => {
    expect(
      inferProtocolFromBaseUrl("https://api.deepseek.com/v1", "anthropic"),
    ).toBe("openai-chat");
    expect(
      inferProtocolFromBaseUrl("https://api.deepseek.com/v1", "google"),
    ).toBe("openai-chat");
    expect(
      inferProtocolFromBaseUrl("https://api.openai.com/v1", "openai-responses"),
    ).toBe("openai-responses");
  });

  it("flags MiniMax /anthropic paired with openai-chat or google as a mismatch", () => {
    const warning = detectProtocolUrlMismatch(
      "https://api.minimaxi.com/anthropic",
      "openai-chat",
    );
    expect(warning).toContain("Anthropic Messages");

    const googleMismatch = detectProtocolUrlMismatch(
      "https://api.minimaxi.com/anthropic",
      "google",
    );
    expect(googleMismatch).toContain("Anthropic Messages");
  });

  it("flags Google /v1beta paired with non-google protocol as a mismatch", () => {
    const warning = detectProtocolUrlMismatch(
      "https://generativelanguage.googleapis.com/v1beta",
      "openai-chat",
    );
    expect(warning).toContain("Google Gemini");
  });

  it("flags OpenAI /chat/completions paired with anthropic or google as a mismatch", () => {
    const warning = detectProtocolUrlMismatch(
      "https://api.openai.com/v1/chat/completions",
      "anthropic",
    );
    expect(warning).toContain("OpenAI");

    const googleOpenAiMismatch = detectProtocolUrlMismatch(
      "https://api.openai.com/v1/chat/completions",
      "google",
    );
    expect(googleOpenAiMismatch).toContain("OpenAI");
  });

  it("returns null when protocol matches endpoint and formats Google protocol label", () => {
    expect(
      detectProtocolUrlMismatch("https://api.minimaxi.com/anthropic", "anthropic"),
    ).toBeNull();
    expect(
      detectProtocolUrlMismatch("https://api.deepseek.com/v1", "openai-chat"),
    ).toBeNull();
    expect(
      detectProtocolUrlMismatch(
        "https://generativelanguage.googleapis.com/v1beta",
        "google",
      ),
    ).toBeNull();
    expect(getProtocolLabel("google")).toBe("Google Gemini");
  });

  it("formats ask_user and stop_task built-in tools cleanly in Chinese", () => {
    expect(
      formatToolAction("ask_user", { title: "确认部署环境" }),
    ).toMatchObject({
      label: "向用户追问",
      liveLabel: "等待用户确认：确认部署环境",
      detail: "确认部署环境",
      category: "other",
    });

    expect(
      formatToolAction("stop_task", { taskId: "sub-explore-1" }),
    ).toMatchObject({
      label: "停止子任务",
      liveLabel: "正在停止子任务…",
      detail: "sub-explore-1",
      category: "task",
    });
  });
});

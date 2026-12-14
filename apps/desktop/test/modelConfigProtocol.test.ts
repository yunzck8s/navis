import { describe, expect, it } from "vitest";
import {
  detectProtocolUrlMismatch,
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

  it("infers openai-chat when switching from anthropic to a /v1 endpoint", () => {
    expect(
      inferProtocolFromBaseUrl("https://api.deepseek.com/v1", "anthropic"),
    ).toBe("openai-chat");
    expect(
      inferProtocolFromBaseUrl("https://api.openai.com/v1", "openai-responses"),
    ).toBe("openai-responses");
  });

  it("flags MiniMax /anthropic paired with openai-chat as a mismatch", () => {
    const warning = detectProtocolUrlMismatch(
      "https://api.minimaxi.com/anthropic",
      "openai-chat",
    );
    expect(warning).toContain("Anthropic Messages");
  });

  it("flags OpenAI /chat/completions paired with anthropic as a mismatch", () => {
    const warning = detectProtocolUrlMismatch(
      "https://api.openai.com/v1/chat/completions",
      "anthropic",
    );
    expect(warning).toContain("OpenAI");
  });

  it("returns null when protocol matches endpoint", () => {
    expect(
      detectProtocolUrlMismatch("https://api.minimaxi.com/anthropic", "anthropic"),
    ).toBeNull();
    expect(
      detectProtocolUrlMismatch("https://api.deepseek.com/v1", "openai-chat"),
    ).toBeNull();
  });
});

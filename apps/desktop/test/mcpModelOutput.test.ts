import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { estimateTextTokens } from "../src/workers/agent/contextCompactor";
import { mcpModelOutput, projectLegacyMcpResults } from "../src/workers/agent/mcpModelOutput";

function envelope<T extends object>(data: T) {
  return {
    structuredContent: data,
    content: [{ type: "text", text: JSON.stringify(data) }],
    isError: false,
  };
}

describe("MCP model projection", () => {
  it("retains non-duplicate content, warnings and error state", () => {
    const data = { count: 1, name: "pod" };
    const note = { type: "text", text: "partial data" };
    const image = { type: "image", data: "AA==", mimeType: "image/png" };
    const result = mcpModelOutput("mcp__example__query", {}, {
      isError: true,
      structuredContent: data,
      content: [note, { type: "text", text: '{"name":"pod", "count":1}' }, image],
    });
    expect(result).toEqual({
      type: "error-json",
      value: { structuredContent: data, content: [note, image] },
    });
  });

  it("removes a second identical raw manifest only from the model projection", () => {
    const object = { metadata: { name: "abc" } };
    const original = envelope({ item: { name: "abc", raw: object }, object });
    expect(mcpModelOutput("mcp__navis__k8s_get_resource", {}, original)).toEqual({
      type: "json", value: { item: { name: "abc" }, object },
    });
    expect(original.structuredContent.item.raw).toEqual(object);
  });

  it.each([
    ["list_clusters", "", "clusters", 1000],
    ["list_resources", "v1/nodes", "items", 2000],
    ["list_resources", "v1/pods", "items", 4000],
    ["get_events", "", "events", 3000],
    ["get_pod_logs", "", "entries", 6000],
  ] as const)("bounds %s %s and never advances past unseen rows", (tool, gvr, key, budget) => {
    const rows = Array.from({ length: 100 }, (_, id) => ({ id, name: "集群".repeat(60) }));
    const raw = envelope({ [key]: rows, total: 120, nextCursor: "would-skip" });
    const result = mcpModelOutput("mcp__navis__k8s_" + tool, { gvr }, raw);
    if (result.type !== "json") throw new Error("Expected a valid JSON page");
    expect(estimateTextTokens(JSON.stringify(result.value))).toBeLessThanOrEqual(budget);
    expect(result.value).toMatchObject({ truncated: true, total: 120 });
    expect(result.value).not.toHaveProperty("nextCursor");
    const kept = (result.value as Record<string, unknown[]>)[key];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).toEqual(key === "entries" ? rows.slice(-kept.length) : rows.slice(0, kept.length));
    expect(mcpModelOutput("mcp__navis__k8s_" + tool, { gvr },
      envelope({ [key]: rows.slice(0, 1), nextCursor: "valid" }))).toMatchObject({
      value: { nextCursor: "valid" },
    });
  });

  it("bounds long external text and marks truncation even for tool errors", () => {
    const result = mcpModelOutput("mcp__grafana__query", {}, {
      isError: true, content: [{ type: "text", text: "警告🚦".repeat(40000) }],
    });
    if (result.type !== "error-text") throw new Error("Expected an error result");
    expect(estimateTextTokens(result.value)).toBeLessThanOrEqual(8000);
    expect(result.value).toContain("Truncated by Navis");
    expect(result.value).not.toContain("�");
  });

  it("bounds the legacy dual representation on replay, leaving other tools alone", () => {
    const raw = envelope({ items: [{ name: "abc" }] });
    const messages: ModelMessage[] = [{
      role: "tool",
      content: ["mcp__navis__k8s_list_resources", "Read"].map((toolName) => ({
        type: "tool-result", toolCallId: toolName, toolName,
        output: { type: "json", value: raw },
      })),
    }];
    projectLegacyMcpResults(messages);
    expect(messages[0].content).toMatchObject([
      { output: { value: raw.structuredContent } },
      { output: { value: raw } },
    ]);
  });
});

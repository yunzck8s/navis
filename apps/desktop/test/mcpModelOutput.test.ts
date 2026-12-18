import { describe, expect, it } from "vitest";
import {
  formatMcpToolResultForPi,
  projectMcpModelOutput,
} from "../src/workers/pi/mcpModelOutput.js";
import { estimateTextTokens } from "../src/workers/pi/navisCompactionExtension.js";

function envelope<T extends object>(data: T) {
  return {
    structuredContent: data,
    content: [{ type: "text", text: JSON.stringify(data) }],
    isError: false,
  };
}

describe("MCP model projection (Pi runtime)", () => {
  it("retains non-duplicate content, warnings, image blocks, and error state", () => {
    const data = { count: 1, name: "pod" };
    const note = { type: "text", text: "partial data" };
    const image = { type: "image", data: "AA==", mimeType: "image/png" };
    const projected = projectMcpModelOutput("mcp__example__query", {}, {
      isError: true,
      structuredContent: data,
      content: [note, { type: "text", text: '{"name":"pod", "count":1}' }, image],
    });
    expect(projected.isError).toBe(true);
    expect(JSON.parse(projected.text)).toEqual({
      structuredContent: data,
      content: [note],
    });
    expect(projected.images).toEqual([image]);

    const piResult = formatMcpToolResultForPi("mcp__example__query", {}, {
      isError: true,
      structuredContent: data,
      content: [note, { type: "text", text: '{"name":"pod", "count":1}' }, image],
    });
    expect(piResult.details.isError).toBe(true);
    expect(piResult.content).toHaveLength(2);
    expect(piResult.content[1]).toEqual(image);
  });

  it("removes a second identical raw manifest only from the model projection", () => {
    const object = { metadata: { name: "abc" } };
    const original = envelope({ item: { name: "abc", raw: object }, object });
    const projected = projectMcpModelOutput("mcp__navis__k8s_get_resource", {}, original);
    expect(projected.isError).toBe(false);
    expect(JSON.parse(projected.text)).toEqual({ item: { name: "abc" }, object });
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
    const projected = projectMcpModelOutput("mcp__navis__k8s_" + tool, { gvr }, raw);
    expect(projected.isError).toBe(false);
    expect(projected.truncated).toBe(true);
    const parsed = JSON.parse(projected.text) as Record<string, unknown>;
    expect(estimateTextTokens(projected.text)).toBeLessThanOrEqual(budget);
    expect(parsed).toMatchObject({ truncated: true, total: 120 });
    expect(parsed).not.toHaveProperty("nextCursor");
    const kept = parsed[key] as unknown[];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).toEqual(
      key === "entries" ? rows.slice(-kept.length) : rows.slice(0, kept.length),
    );
    const single = projectMcpModelOutput(
      "mcp__navis__k8s_" + tool,
      { gvr },
      envelope({ [key]: rows.slice(0, 1), nextCursor: "valid" }),
    );
    expect(JSON.parse(single.text)).toMatchObject({ nextCursor: "valid" });
  });

  it("bounds long external text and marks truncation even for tool errors", () => {
    const projected = projectMcpModelOutput("mcp__grafana__query", {}, {
      isError: true,
      content: [{ type: "text", text: "警告🚦".repeat(40000) }],
    });
    expect(projected.isError).toBe(true);
    expect(projected.truncated).toBe(true);
    expect(estimateTextTokens(projected.text)).toBeLessThanOrEqual(8000);
    expect(projected.text).toContain("Truncated by Navis");
    expect(projected.text).not.toContain("\uFFFD");
  });
});

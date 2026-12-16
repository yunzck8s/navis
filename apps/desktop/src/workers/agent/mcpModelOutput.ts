import { isDeepStrictEqual } from "node:util";
import type { JSONValue, ModelMessage, ToolResultPart } from "ai";
import { estimateTextTokens } from "./contextCompactor.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function budgetFor(name: string, input: unknown): number {
  switch (name) {
    case "mcp__navis__k8s_list_clusters":
      return 1000;
    case "mcp__navis__k8s_list_resources":
      return isRecord(input) && input.gvr === "v1/nodes" ? 2000 : 4000;
    case "mcp__navis__k8s_get_events":
      return 3000;
    case "mcp__navis__k8s_get_pod_logs":
      return 6000;
    default:
      return 8000;
  }
}

// A compatibility TextContent block can be another serialization of the
// structured result. Keep extra prose, warnings and non-text blocks intact.
function unwrap(output: unknown): unknown {
  if (!isRecord(output)) return output;
  const { content, structuredContent } = output;
  if (!Array.isArray(content)) return structuredContent ?? output;
  if (structuredContent === undefined) {
    const only = content[0];
    return content.length === 1 && only?.type === "text" && typeof only.text === "string"
      ? only.text
      : content;
  }
  const extra = content.filter((part) => {
    if (part?.type !== "text" || typeof part.text !== "string") return true;
    try {
      return !isDeepStrictEqual(JSON.parse(part.text), structuredContent);
    } catch {
      return true;
    }
  });
  return extra.length ? { structuredContent, content: extra } : structuredContent;
}

const pageKeys: Record<string, string> = {
  mcp__navis__k8s_get_pod_logs: "entries",
  mcp__navis__k8s_get_events: "events",
  mcp__navis__k8s_list_clusters: "clusters",
  mcp__navis__k8s_list_resources: "items",
};

function fitPage(key: string, value: Record<string, unknown>, budget: number) {
  const logs = key === "entries";
  const rows = value[key];
  if (!Array.isArray(rows) || !rows.length) return;
  // A server cursor would skip the omitted rows. Retry this page instead.
  const page = {
    ...(typeof value.total === "number" ? { total: value.total } : {}),
    truncated: true,
    hint: logs
      ? "Newest entries only. Narrow by container for more detail."
      : "Partial page. Retry the same cursor with limit equal to the returned row count before advancing.",
    [key]: [] as unknown[],
  };
  let remaining = budget - estimateTextTokens(JSON.stringify(page));
  const kept: unknown[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[logs ? rows.length - 1 - i : i];
    remaining -= estimateTextTokens(JSON.stringify(row)) + 1;
    if (remaining < 0) break;
    kept.push(row);
  }
  if (kept.length) return { ...page, [key]: logs ? kept.reverse() : kept };
}

/** Only the model and its replay history receive this projection. */
export function mcpModelOutput(
  name: string,
  input: unknown,
  output: unknown,
): ToolResultPart["output"] {
  const error = isRecord(output) && output.isError === true;
  let value = unwrap(output) ?? null;
  if (name === "mcp__navis__k8s_get_resource" && isRecord(value) &&
      isRecord(value.item) && value.object && isDeepStrictEqual(value.item.raw, value.object)) {
    const { raw: _raw, ...item } = value.item;
    value = { ...value, item };
  }
  const budget = budgetFor(name, input);
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (estimateTextTokens(text) <= budget) {
    if (typeof value === "string") {
      return { type: error ? "error-text" : "text", value };
    }
    return { type: error ? "error-json" : "json", value: value as JSONValue };
  }
  if (!error && isRecord(value) && pageKeys[name]) {
    const page = fitPage(pageKeys[name], value, budget);
    if (page) return { type: "json", value: page as JSONValue };
  }
  // Never present partial JSON as a complete result. Keep the end of logs.
  const tail = name === "mcp__navis__k8s_get_pod_logs";
  const marker = "\n[Truncated by Navis. Narrow the query or request fewer fields.]\n";
  let low = 0;
  let high = Math.min(text.length, budget * 4);
  while (low < high) {
    const n = Math.ceil((low + high) / 2);
    const sample = tail ? text.slice(-n) : text.slice(0, n);
    if (estimateTextTokens(sample + marker) <= budget) low = n;
    else high = n - 1;
  }
  // UTF-16 slicing must not leave half of a surrogate pair in the prompt.
  const cut = tail ? text.length - low : low;
  if (text.charCodeAt(cut) >= 0xdc00 && text.charCodeAt(cut) <= 0xdfff) low--;
  return {
    type: error ? "error-text" : "text",
    value: tail ? marker + text.slice(-low) : text.slice(0, low) + marker,
  };
}

// Older transcripts stored the entire MCP envelope. Only transform those
// records on load, without rewriting the user's transcript on disk.
export function projectLegacyMcpResults(messages: ModelMessage[]): void {
  const inputs = new Map<string, unknown>();
  for (const msg of messages) {
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part.type === "tool-call" && part.toolName.startsWith("mcp__")) {
          inputs.set(part.toolCallId, part.input);
        }
      }
    }
    if (msg.role !== "tool") continue;
    for (const part of msg.content) {
      if (part.type !== "tool-result" || !part.toolName.startsWith("mcp__")) continue;
      const { output } = part;
      if (output.type !== "json" || !isRecord(output.value)) continue;
      const raw = output.value;
      if (Array.isArray(raw.content) && ("structuredContent" in raw || "isError" in raw ||
        (Object.keys(raw).length === 1 && raw.content.every((block) => isRecord(block) && block.type === "text")))) {
        part.output = mcpModelOutput(part.toolName, inputs.get(part.toolCallId), raw);
      }
    }
  }
}

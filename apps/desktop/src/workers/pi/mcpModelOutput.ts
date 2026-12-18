import { isDeepStrictEqual } from "node:util";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { estimateTextTokens } from "./navisCompactionExtension.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function budgetForMcpTool(name: string, input: unknown): number {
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

function unwrapMcpEnvelope(output: unknown): {
  value: unknown;
  images: ImageContent[];
} {
  const images: ImageContent[] = [];
  if (!isRecord(output)) {
    return { value: output, images };
  }
  const { content, structuredContent } = output;
  if (!Array.isArray(content)) {
    return { value: structuredContent ?? output, images };
  }

  for (const part of content) {
    if (
      isRecord(part) &&
      part.type === "image" &&
      typeof part.data === "string" &&
      part.data.length > 0 &&
      typeof part.mimeType === "string" &&
      part.mimeType.length > 0
    ) {
      images.push({
        type: "image",
        data: part.data,
        mimeType: part.mimeType,
      });
    }
  }

  if (structuredContent === undefined) {
    const textParts = content.filter(
      (p) => isRecord(p) && p.type === "text" && typeof p.text === "string",
    );
    if (content.length === 1 && textParts.length === 1) {
      return { value: (textParts[0] as { text: string }).text, images };
    }
    const nonImages = content.filter((p) => !(isRecord(p) && p.type === "image"));
    if (nonImages.length === 1 && textParts.length === 1) {
      return { value: (textParts[0] as { text: string }).text, images };
    }
    return { value: nonImages, images };
  }

  const extra = content.filter((part) => {
    if (isRecord(part) && part.type === "image") return false;
    if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string") {
      return true;
    }
    try {
      return !isDeepStrictEqual(JSON.parse(part.text), structuredContent);
    } catch {
      return true;
    }
  });

  return {
    value: extra.length ? { structuredContent, content: extra } : structuredContent,
    images,
  };
}

const PAGE_KEYS: Record<string, string> = {
  mcp__navis__k8s_get_pod_logs: "entries",
  mcp__navis__k8s_get_events: "events",
  mcp__navis__k8s_list_clusters: "clusters",
  mcp__navis__k8s_list_resources: "items",
};

function fitPage(
  key: string,
  value: Record<string, unknown>,
  budget: number,
): Record<string, unknown> | undefined {
  const logs = key === "entries";
  const rows = value[key];
  if (!Array.isArray(rows) || rows.length === 0) return undefined;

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
  if (kept.length > 0) {
    return { ...page, [key]: logs ? kept.reverse() : kept };
  }
  return undefined;
}

export interface ProjectedMcpOutput {
  text: string;
  isError: boolean;
  truncated: boolean;
  images: ImageContent[];
}

/**
 * Token-budgeted projection of MCP tool output for Pi 1.10.0 models (zero `ai` SDK imports).
 * Preserves 6-tier K8s budgets, page truncation with pagination hints, `k8s_get_resource`
 * duplicate `raw` folding, surrogate-pair-safe binary slicing, and image blocks.
 */
export function projectMcpModelOutput(
  name: string,
  input: unknown,
  output: unknown,
): ProjectedMcpOutput {
  const isError = isRecord(output) && output.isError === true;
  const unwrapped = unwrapMcpEnvelope(output);
  let value = unwrapped.value ?? null;

  if (
    name === "mcp__navis__k8s_get_resource" &&
    isRecord(value) &&
    isRecord(value.item) &&
    value.object &&
    isDeepStrictEqual(value.item.raw, value.object)
  ) {
    const { raw: _raw, ...item } = value.item;
    value = { ...value, item };
  }

  const budget = budgetForMcpTool(name, input);
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (estimateTextTokens(text) <= budget) {
    return {
      text,
      isError,
      truncated: false,
      images: unwrapped.images,
    };
  }

  if (!isError && isRecord(value) && PAGE_KEYS[name]) {
    const page = fitPage(PAGE_KEYS[name]!, value, budget);
    if (page) {
      return {
        text: JSON.stringify(page),
        isError: false,
        truncated: true,
        images: unwrapped.images,
      };
    }
  }

  // Never present partial JSON as complete; keep newest tail for pod logs.
  const tail = name === "mcp__navis__k8s_get_pod_logs";
  const marker =
    "\n[Truncated by Navis. Narrow the query or request fewer fields.]\n";
  let low = 0;
  let high = Math.min(text.length, budget * 4);
  while (low < high) {
    const n = Math.ceil((low + high) / 2);
    const sample = tail ? text.slice(-n) : text.slice(0, n);
    if (estimateTextTokens(sample + marker) <= budget) {
      low = n;
    } else {
      high = n - 1;
    }
  }
  // Avoid splitting UTF-16 surrogate pairs
  const cut = tail ? text.length - low : low;
  if (text.charCodeAt(cut) >= 0xdc00 && text.charCodeAt(cut) <= 0xdfff) {
    low = Math.max(0, low - 1);
  }
  const sliced = tail ? marker + text.slice(-low) : text.slice(0, low) + marker;
  return {
    text: sliced,
    isError,
    truncated: true,
    images: unwrapped.images,
  };
}

/**
 * Formats an MCP `tools/call` output into a Pi `AgentToolResult` obeying Navis token budgets.
 */
export function formatMcpToolResultForPi(
  qualifiedName: string,
  input: unknown,
  rawOutput: unknown,
): AgentToolResult<{ truncated: boolean; isError: boolean }> {
  const projected = projectMcpModelOutput(qualifiedName, input, rawOutput);
  const content: Array<TextContent | ImageContent> = [];
  if (projected.text.length > 0 || projected.images.length === 0) {
    content.push({ type: "text", text: projected.text });
  }
  for (const img of projected.images) {
    content.push(img);
  }
  return {
    content,
    details: {
      truncated: projected.truncated,
      isError: projected.isError,
    },
  };
}

import type {
  AuthHeaderMode,
  ModelCapabilitySpec,
  ModelCapabilityTag,
  ModelProbeStep,
  ModelProtocol,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";

export interface CatalogEntry {
  displayName?: string;
  maxContextSize: number;
  supportedEfforts: ThinkingEffortLevel[];
  defaultEffort: ThinkingEffortLevel;
  capabilities: ModelCapabilityTag[];
}

export const MODEL_CATALOG: Record<string, CatalogEntry> = {
  // OpenAI / Codex
  "gpt-5.4": {
    displayName: "GPT-5.4",
    maxContextSize: 400_000,
    supportedEfforts: ["low", "med", "high", "max"],
    defaultEffort: "high",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "gpt-5.4-codex": {
    displayName: "GPT-5.4 Codex",
    maxContextSize: 400_000,
    supportedEfforts: ["low", "med", "high", "max"],
    defaultEffort: "high",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "gpt-5.4-mini": {
    displayName: "GPT-5.4 Mini",
    maxContextSize: 272_000,
    supportedEfforts: ["low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "fast", "coding"],
  },
  "gpt-5.3-codex": {
    displayName: "GPT-5.3 Codex",
    maxContextSize: 272_000,
    supportedEfforts: ["low", "med", "high", "max"],
    defaultEffort: "high",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "gpt-5.2-codex": {
    displayName: "GPT-5.2 Codex",
    maxContextSize: 272_000,
    supportedEfforts: ["low", "med", "high"],
    defaultEffort: "high",
    capabilities: ["thinking", "tools", "coding"],
  },
  "gpt-5": {
    displayName: "GPT-5",
    maxContextSize: 400_000,
    supportedEfforts: ["low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "vision"],
  },
  "gpt-5-mini": {
    displayName: "GPT-5 Mini",
    maxContextSize: 272_000,
    supportedEfforts: ["low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "fast"],
  },
  "o4-mini": {
    displayName: "o4-mini",
    maxContextSize: 200_000,
    supportedEfforts: ["low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools"],
  },

  // Anthropic Claude
  "claude-opus-4-6": {
    displayName: "Claude Opus 4.6",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med", "high", "max"],
    defaultEffort: "high",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "claude-sonnet-4-6": {
    displayName: "Claude Sonnet 4.6",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med", "high", "max"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "claude-sonnet-4-5": {
    displayName: "Claude Sonnet 4.5",
    maxContextSize: 200_000,
    supportedEfforts: ["off", "low", "med", "high", "max"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "claude-opus-4-1": {
    displayName: "Claude Opus 4.1",
    maxContextSize: 200_000,
    supportedEfforts: ["off", "low", "med", "high", "max"],
    defaultEffort: "high",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "claude-haiku-4-5": {
    displayName: "Claude Haiku 4.5",
    maxContextSize: 200_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "low",
    capabilities: ["tools", "vision", "fast"],
  },

  // MiniMax
  "MiniMax-M4": {
    displayName: "MiniMax M4",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "MiniMax-M4-highspeed": {
    displayName: "MiniMax M4 Highspeed",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "low",
    capabilities: ["tools", "fast", "coding"],
  },
  "MiniMax-M3.1-Flash": {
    displayName: "MiniMax M3.1 Flash",
    maxContextSize: 256_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "low",
    capabilities: ["tools", "fast", "coding"],
  },
  "MiniMax-M3": {
    displayName: "MiniMax M3",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },
  "MiniMax-M2.7": {
    displayName: "MiniMax M2.7",
    maxContextSize: 200_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },
  "MiniMax-M2.5": {
    displayName: "MiniMax M2.5",
    maxContextSize: 200_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },
  "MiniMax-M2.5-highspeed": {
    displayName: "MiniMax M2.5 Highspeed",
    maxContextSize: 200_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "low",
    capabilities: ["tools", "fast", "coding"],
  },
  "MiniMax-M2.1": {
    displayName: "MiniMax M2.1",
    maxContextSize: 200_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },
  "MiniMax-M1": {
    displayName: "MiniMax M1",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools"],
  },
  "MiniMax-Text-01": {
    displayName: "MiniMax Text 01",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off"],
    defaultEffort: "off",
    capabilities: ["tools"],
  },

  // Kimi (Moonshot)
  "kimi-k2.5": {
    displayName: "Kimi K2.5",
    maxContextSize: 256_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "kimi-k2-thinking": {
    displayName: "Kimi K2 Thinking",
    maxContextSize: 256_000,
    supportedEfforts: ["low", "med", "high"],
    defaultEffort: "high",
    capabilities: ["thinking", "tools", "coding"],
  },
  "kimi-k2-0905-preview": {
    displayName: "Kimi K2 (0905)",
    maxContextSize: 256_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "med",
    capabilities: ["tools", "coding"],
  },
  "kimi-for-coding": {
    displayName: "Kimi for Coding",
    maxContextSize: 256_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },

  // Zhipu GLM
  "glm-4.7": {
    displayName: "GLM-4.7",
    maxContextSize: 200_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },
  "glm-4.6": {
    displayName: "GLM-4.6",
    maxContextSize: 200_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },
  "glm-4.5": {
    displayName: "GLM-4.5",
    maxContextSize: 128_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools"],
  },
  "glm-4.5-air": {
    displayName: "GLM-4.5 Air",
    maxContextSize: 128_000,
    supportedEfforts: ["off", "low"],
    defaultEffort: "low",
    capabilities: ["tools", "fast"],
  },

  // Qwen
  "qwen3-coder-plus": {
    displayName: "Qwen3 Coder Plus",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },
  "qwen3-coder-next": {
    displayName: "Qwen3 Coder Next",
    maxContextSize: 256_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },
  "qwen3.5-plus": {
    displayName: "Qwen 3.5 Plus",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "vision"],
  },
  "qwen-max": {
    displayName: "Qwen Max",
    maxContextSize: 128_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "med",
    capabilities: ["tools"],
  },

  // DeepSeek
  "DeepSeek-Flash": {
    displayName: "DeepSeek Flash",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "fast", "coding"],
  },
  "deepseek-v4": {
    displayName: "DeepSeek V4",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "med",
    capabilities: ["thinking", "tools", "coding"],
  },
  "deepseek-chat": {
    displayName: "DeepSeek Chat",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "med",
    capabilities: ["tools", "coding"],
  },
  "deepseek-reasoner": {
    displayName: "DeepSeek Reasoner",
    maxContextSize: 1_000_000,
    supportedEfforts: ["low", "med", "high", "max"],
    defaultEffort: "high",
    capabilities: ["thinking", "tools", "coding"],
  },

  // Google Gemini
  "gemini-2.5-pro": {
    displayName: "Gemini 2.5 Pro",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med", "high"],
    defaultEffort: "high",
    capabilities: ["thinking", "tools", "vision", "coding"],
  },
  "gemini-2.5-flash": {
    displayName: "Gemini 2.5 Flash",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "low",
    capabilities: ["thinking", "tools", "vision", "fast"],
  },
  "gemini-2.5-flash-lite": {
    displayName: "Gemini 2.5 Flash Lite",
    maxContextSize: 1_000_000,
    supportedEfforts: ["off", "low", "med"],
    defaultEffort: "off",
    capabilities: ["tools", "vision", "fast"],
  },
};

function findCatalogEntry(id: string): CatalogEntry | undefined {
  const exact = MODEL_CATALOG[id];
  if (exact) return exact;
  const lower = id.toLowerCase();
  for (const [key, entry] of Object.entries(MODEL_CATALOG)) {
    if (key.toLowerCase() === lower) {
      return entry;
    }
  }
  // Heuristic fallback for unknown versions of known families
  if (lower.includes("claude")) {
    return {
      maxContextSize: lower.includes("4-6") ? 1_000_000 : 200_000,
      supportedEfforts: ["off", "low", "med", "high", "max"],
      defaultEffort: "med",
      capabilities: ["thinking", "tools", "vision", "coding"],
    };
  }
  if (lower.includes("codex") || lower.startsWith("gpt-5")) {
    return {
      maxContextSize: lower.includes("5.4") && !lower.includes("mini") ? 400_000 : 272_000,
      supportedEfforts: ["low", "med", "high", "max"],
      defaultEffort: "high",
      capabilities: ["thinking", "tools", "coding"],
    };
  }
  if (lower.includes("minimax")) {
    const is1M =
      lower.includes("m4") ||
      (lower.includes("m3") && !lower.includes("flash")) ||
      lower.includes("m1") ||
      lower.includes("text-01") ||
      /m[5-9]/.test(lower);
    const is256K = lower.includes("m3") && lower.includes("flash");
    return {
      maxContextSize: is1M ? 1_000_000 : is256K ? 256_000 : 200_000,
      supportedEfforts: lower.includes("flash") || lower.includes("highspeed")
        ? ["off", "low", "med"]
        : ["off", "low", "med", "high"],
      defaultEffort: "med",
      capabilities: ["thinking", "tools", "coding"],
    };
  }
  if (lower.includes("kimi") || lower.includes("moonshot")) {
    return {
      maxContextSize: 256_000,
      supportedEfforts: ["off", "low", "med", "high"],
      defaultEffort: "med",
      capabilities: ["thinking", "tools", "coding"],
    };
  }
  if (lower.includes("glm")) {
    return {
      maxContextSize: lower.includes("4.7") || lower.includes("4.6") ? 200_000 : 128_000,
      supportedEfforts: ["off", "low", "med", "high"],
      defaultEffort: "med",
      capabilities: ["thinking", "tools", "coding"],
    };
  }
  if (lower.includes("qwen")) {
    return {
      maxContextSize: lower.includes("plus") ? 1_000_000 : 256_000,
      supportedEfforts: ["off", "low", "med", "high"],
      defaultEffort: "med",
      capabilities: ["thinking", "tools", "coding"],
    };
  }
  if (lower.includes("deepseek")) {
    return {
      maxContextSize: 1_000_000,
      supportedEfforts: lower.includes("reasoner") || lower.includes("r1")
        ? ["low", "med", "high", "max"]
        : ["off", "low", "med"],
      defaultEffort: lower.includes("reasoner") || lower.includes("r1") ? "high" : "med",
      capabilities: ["thinking", "tools", "coding"],
    };
  }
  if (lower.includes("gemini")) {
    return {
      maxContextSize: 1_000_000,
      supportedEfforts: ["off", "low", "med", "high"],
      defaultEffort: "med",
      capabilities: ["thinking", "tools", "vision", "coding"],
    };
  }
  return undefined;
}

export function enrichModelSpec(
  rawId: string,
  partial?: Partial<ModelCapabilitySpec>,
): ModelCapabilitySpec {
  const id = rawId.trim();
  const cat = findCatalogEntry(id);
  return {
    id,
    displayName: partial?.displayName || cat?.displayName || id,
    maxContextSize:
      partial?.maxContextSize && partial.maxContextSize > 0
        ? partial.maxContextSize
        : (cat?.maxContextSize ?? 128_000),
    supportedEfforts:
      partial?.supportedEfforts && partial.supportedEfforts.length > 0
        ? partial.supportedEfforts
        : (cat?.supportedEfforts ?? ["off", "low", "med", "high"]),
    defaultEffort:
      partial?.defaultEffort ?? cat?.defaultEffort ?? "med",
    capabilities:
      partial?.capabilities && partial.capabilities.length > 0
        ? partial.capabilities
        : (cat?.capabilities ?? ["tools"]),
    enabled: partial?.enabled ?? true,
  };
}

export function getCuratedModelsForProvider(
  providerOrProfileId: string,
): ModelCapabilitySpec[] {
  const key = providerOrProfileId.toLowerCase();
  let ids: string[];
  if (key.includes("codex") || key.includes("openai")) {
    ids = ["gpt-5.4", "gpt-5.3-codex", "gpt-5.4-mini", "gpt-5.2-codex", "o4-mini"];
  } else if (key.includes("claude") || key.includes("anthropic")) {
    ids = [
      "claude-sonnet-4-5",
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-opus-4-1",
      "claude-haiku-4-5",
    ];
  } else if (key.includes("minimax")) {
    ids = [
      "MiniMax-M2.5",
      "MiniMax-M2.7",
      "MiniMax-M2.5-highspeed",
      "MiniMax-M2.1",
      "MiniMax-M1",
    ];
  } else if (key.includes("kimi") || key.includes("moonshot")) {
    ids = [
      "kimi-k2.5",
      "kimi-k2-thinking",
      "kimi-for-coding",
      "kimi-k2-0905-preview",
    ];
  } else if (key.includes("glm") || key.includes("zhipu")) {
    ids = ["glm-4.7", "glm-4.6", "glm-4.5", "glm-4.5-air"];
  } else if (key.includes("qwen")) {
    ids = ["qwen3-coder-plus", "qwen3-coder-next", "qwen3.5-plus", "qwen-max"];
  } else if (key.includes("google") || key.includes("gemini")) {
    ids = ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite"];
  } else if (key.includes("deepseek")) {
    ids = ["deepseek-chat", "deepseek-reasoner"];
  } else {
    ids = [];
  }
  return ids.map((id) => enrichModelSpec(id));
}

export function mergeModelSpecs(
  existing: ModelCapabilitySpec[] | undefined,
  discovered: ModelCapabilitySpec[],
): ModelCapabilitySpec[] {
  const byId = new Map<string, ModelCapabilitySpec>();
  for (const item of existing ?? []) {
    if (item?.id) {
      byId.set(item.id, enrichModelSpec(item.id, item));
    }
  }
  for (const next of discovered) {
    if (!next?.id) continue;
    const prev = byId.get(next.id);
    if (prev) {
      byId.set(
        next.id,
        enrichModelSpec(next.id, {
          ...next,
          // Preserve user-customized context window / enabled choice when re-syncing
          maxContextSize: prev.maxContextSize || next.maxContextSize,
          enabled: prev.enabled,
          supportedEfforts:
            next.supportedEfforts && next.supportedEfforts.length > 0
              ? next.supportedEfforts
              : prev.supportedEfforts,
        }),
      );
    } else {
      byId.set(next.id, enrichModelSpec(next.id, next));
    }
  }
  return Array.from(byId.values());
}

const COMPAT_BASE_SUFFIXES = [
  "/api/claudecode",
  "/api/anthropic",
  "/apps/anthropic",
  "/api/coding",
  "/claudecode",
  "/anthropic",
  "/step_plan",
  "/coding",
  "/claude",
];

function isVersionSegment(segment: string): boolean {
  return /^v\d+(?:alpha|beta)?$/i.test(segment);
}

/**
 * Mirrors Kimi Code Desktop's multi-candidate URL probing strategy and
 * supports Google Gemini `/v1beta/models` alongside versioned `/vN` paths:
 * tries `<base>/v1/models` (or `/v1beta/models` for Google) & `<base>/models`,
 * then strips known Anthropic / Coding Plan suffixes to probe `<stripped>/v1/models`
 * & `<stripped>/models`.
 */
export function buildModelsUrlCandidates(
  rawBaseUrl: string,
  protocol?: ModelProtocol,
): string[] {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return [];

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return [];
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return [];
  }

  const out: string[] = [];
  const add = (candidate: string) => {
    if (candidate && !out.includes(candidate)) {
      out.push(candidate);
    }
  };

  if (trimmed.endsWith("/models")) {
    add(trimmed);
    return out;
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const lastSeg = cleanPath.split("/").filter(Boolean).pop() ?? "";
  const isGoogle =
    protocol === "google" ||
    parsed.hostname.toLowerCase().includes("googleapis.com");

  if (isVersionSegment(lastSeg)) {
    add(`${trimmed}/models`);
  } else if (isGoogle) {
    add(`${trimmed}/v1beta/models`);
    add(`${trimmed}/models`);
  } else {
    add(`${trimmed}/v1/models`);
    add(`${trimmed}/models`);
  }

  if (!isGoogle) {
    const lowerPath = cleanPath.toLowerCase();
    for (const suffix of COMPAT_BASE_SUFFIXES) {
      if (lowerPath.endsWith(suffix)) {
        const strippedPath = cleanPath
          .slice(0, cleanPath.length - suffix.length)
          .replace(/\/+$/, "");
        const copy = new URL(parsed.toString());
        copy.pathname = strippedPath || "/";
        const strippedBase = copy.toString().replace(/\/+$/, "");
        add(`${strippedBase}/v1/models`);
        add(`${strippedBase}/models`);
        break;
      }
    }
  }

  return out;
}

export function redactApiKey(text: string, apiKey?: string): string {
  const secret = apiKey?.trim();
  if (!secret || !text) return text;
  return text.split(secret).join("[REDACTED]");
}

function parseContextTokenValue(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : undefined;
  }
  if (typeof raw === "string") {
    const s = raw.trim().toUpperCase().replace(/,/g, "");
    if (!s) return undefined;
    const mMatch = s.match(/^(\d+(?:\.\d+)?)\s*M$/);
    if (mMatch) {
      const f = Number.parseFloat(mMatch[1]);
      return Number.isFinite(f) && f > 0 ? Math.round(f * 1_000_000) : undefined;
    }
    const kMatch = s.match(/^(\d+(?:\.\d+)?)\s*K$/);
    if (kMatch) {
      const f = Number.parseFloat(kMatch[1]);
      return Number.isFinite(f) && f > 0 ? Math.round(f * 1_000) : undefined;
    }
    if (/^\d+$/.test(s)) {
      const n = Number.parseInt(s, 10);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    }
  }
  return undefined;
}

function pickContextFromMap(
  rec: Record<string, unknown> | undefined,
  keys: string[],
): number | undefined {
  if (!rec) return undefined;
  for (const k of keys) {
    const parsed = parseContextTokenValue(rec[k]);
    if (parsed && parsed > 0) return parsed;
  }
  return undefined;
}

function extractContextSizeFromItem(rec: Record<string, unknown>): number | undefined {
  const topKeys = [
    "max_context_size",
    "max_context_tokens",
    "max_context_length",
    "max_context_window",
    "context_length",
    "context_window",
    "context_size",
    "max_model_len",
    "max_input_tokens",
    "input_token_limit",
    "inputTokenLimit",
    "max_prompt_tokens",
    "max_seq_len",
    "n_ctx",
  ];
  const top = pickContextFromMap(rec, topKeys);
  if (top) return top;

  const nestedKeys = [
    "context",
    "max_context_window_tokens",
    "max_context_length",
    "max_context_tokens",
    "max_context_size",
    "max_input_tokens",
    "max_prompt_tokens",
    "context_length",
    "context_window",
  ];
  for (const subKey of ["limits", "top_provider", "architecture"]) {
    const sub = rec[subKey];
    if (sub && typeof sub === "object") {
      const val = pickContextFromMap(sub as Record<string, unknown>, nestedKeys);
      if (val) return val;
    }
  }
  const caps = rec.capabilities;
  if (caps && typeof caps === "object") {
    const capsMap = caps as Record<string, unknown>;
    const direct = pickContextFromMap(capsMap, nestedKeys);
    if (direct) return direct;
    if (capsMap.limits && typeof capsMap.limits === "object") {
      const val = pickContextFromMap(
        capsMap.limits as Record<string, unknown>,
        nestedKeys,
      );
      if (val) return val;
    }
  }
  return undefined;
}

export function parseModelsResponseBody(rawText: string): ModelCapabilitySpec[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const obj = parsed as { data?: unknown; models?: unknown };
  const items = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.models)
      ? obj.models
      : [];

  const seen = new Set<string>();
  const specs: ModelCapabilitySpec[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawId =
      typeof rec.id === "string"
        ? rec.id
        : typeof rec.slug === "string"
          ? rec.slug
          : typeof rec.name === "string"
            ? rec.name
            : "";
    const id = rawId.replace(/^models\//, "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const rawDisplay =
      typeof rec.display_name === "string"
        ? rec.display_name
        : typeof rec.displayName === "string"
          ? rec.displayName
          : typeof rec.name === "string"
            ? rec.name.replace(/^models\//, "")
            : undefined;
    const rawCtx = extractContextSizeFromItem(rec);

    specs.push(
      enrichModelSpec(id, {
        displayName: rawDisplay?.trim() || undefined,
        maxContextSize: rawCtx,
      }),
    );
  }
  return specs;
}

export interface DirectModelFetchInput {
  baseUrl: string;
  protocol?: ModelProtocol;
  authHeader?: AuthHeaderMode;
  apiKey?: string;
  provider?: string;
  fetchFn?: typeof fetch;
}

export async function fetchRemoteModelsDirect(
  input: DirectModelFetchInput,
): Promise<{
  ok: boolean;
  source: "remote-api" | "curated-catalog" | "error";
  models: ModelCapabilitySpec[];
  probeSteps: ModelProbeStep[];
  latencyMs: number;
  message: string;
}> {
  const start = Date.now();
  const candidates = buildModelsUrlCandidates(input.baseUrl, input.protocol);
  if (candidates.length === 0) {
    return {
      ok: false,
      source: "error",
      models: [],
      probeSteps: [],
      latencyMs: Date.now() - start,
      message: "请先填写有效的接口地址（http/https Base URL）。",
    };
  }

  if (input.authHeader !== "none" && !input.apiKey?.trim()) {
    return {
      ok: false,
      source: "error",
      models: [],
      probeSteps: [],
      latencyMs: Date.now() - start,
      message: "请先填写并保存 API Key 后再拉取模型列表。",
    };
  }

  const headers: Record<string, string> = {};
  const trimmedKey = input.apiKey?.trim();
  if (trimmedKey) {
    if (input.authHeader === "x-api-key") {
      headers["x-api-key"] = trimmedKey;
      headers["anthropic-version"] = "2023-06-01";
    } else if (
      input.authHeader === "x-goog-api-key" ||
      (input.protocol === "google" && !input.authHeader)
    ) {
      headers["x-goog-api-key"] = trimmedKey;
    } else if (input.authHeader !== "none") {
      headers["Authorization"] = `Bearer ${trimmedKey}`;
    }
  }
  if (input.protocol === "anthropic" && !headers["anthropic-version"]) {
    headers["anthropic-version"] = "2023-06-01";
  }

  const doFetch = input.fetchFn ?? fetch;
  const probeSteps: ModelProbeStep[] = [];
  let saw404Or405 = false;

  for (const url of candidates) {
    try {
      const resp = await doFetch(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(7000),
      });
      if (resp.status === 401 || resp.status === 403) {
        probeSteps.push({
          url,
          status: resp.status,
          ok: false,
          error: `HTTP ${resp.status} 鉴权失败`,
        });
        return {
          ok: false,
          source: "error",
          models: [],
          probeSteps,
          latencyMs: Date.now() - start,
          message: `鉴权失败（HTTP ${resp.status}），请检查 API Key 是否有效。`,
        };
      }

      if (resp.ok) {
        const bodyText = await resp.text();
        const models = parseModelsResponseBody(bodyText);
        probeSteps.push({ url, status: resp.status, ok: true });
        if (models.length > 0) {
          return {
            ok: true,
            source: "remote-api",
            models,
            probeSteps,
            latencyMs: Date.now() - start,
            message: `已从接口动态拉取 ${models.length} 个模型（HTTP ${resp.status}，${Date.now() - start}ms）。`,
          };
        }
        const curated = input.provider
          ? getCuratedModelsForProvider(input.provider)
          : [];
        return {
          ok: true,
          source: curated.length > 0 ? "curated-catalog" : "remote-api",
          models: curated,
          probeSteps,
          latencyMs: Date.now() - start,
          message:
            curated.length > 0
              ? `接口连通正常，但返回空模型列表，已自动填充推荐目录（${curated.length} 个）。`
              : "接口连通正常，但未返回模型列表。",
        };
      }

      if (resp.status === 404 || resp.status === 405) {
        saw404Or405 = true;
      }
      probeSteps.push({
        url,
        status: resp.status,
        ok: false,
        error: `HTTP ${resp.status}`,
      });
      if (resp.status !== 404 && resp.status !== 405) {
        break;
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      probeSteps.push({
        url,
        ok: false,
        error: redactApiKey(raw, trimmedKey),
      });
    }
  }

  // Fallback gracefully to curated catalog if endpoint is reachable (404/405 on /models)
  if (saw404Or405 && input.provider) {
    const curated = getCuratedModelsForProvider(input.provider);
    if (curated.length > 0) {
      return {
        ok: true,
        source: "curated-catalog",
        models: curated,
        probeSteps,
        latencyMs: Date.now() - start,
        message: `该编程套餐端点未开放 /models 查询，已合并最新内置推荐目录（${curated.length} 个模型）。`,
      };
    }
  }

  return {
    ok: false,
    source: "error",
    models: [],
    probeSteps,
    latencyMs: Date.now() - start,
    message:
      probeSteps[probeSteps.length - 1]?.error ||
      "拉取模型列表失败，请检查接口地址与网络连通性。",
  };
}

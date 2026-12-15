export interface QuickCommandParamSpec {
  name: string;
  defaultValue: string;
  sensitive: boolean;
}

export interface QuickCommandRenderContext {
  values?: Record<string, string>;
  clipboardText?: string;
  now?: Date;
  maskSensitive?: boolean;
}

const PLACEHOLDER_RE = /\$\{\{\s*([^{}]+?)\s*\}\}/g;
const SENSITIVE_PARAM_RE =
  /(?:^|[_-])(pass(?:word|phrase)?|pwd|secret|token|api[_-]?key|auth|credential)(?:$|[_-])/i;
const DYNAMIC_VAR_NAMES = new Set([
  "date",
  "time",
  "timestamp",
  "uuid",
  "random",
  "clipboard",
]);
const RANDOM_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDateTokens(date: Date, fmt: string): string {
  return fmt
    .replace(/YYYY/g, String(date.getFullYear()))
    .replace(/MM/g, pad2(date.getMonth() + 1))
    .replace(/DD/g, pad2(date.getDate()))
    .replace(/HH/g, pad2(date.getHours()))
    .replace(/mm/g, pad2(date.getMinutes()))
    .replace(/ss/g, pad2(date.getSeconds()));
}

function generateUuid(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return globalThis.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function generateRandomAlphaNum(length: number): string {
  const len = Math.max(1, Math.min(64, Number.isFinite(length) ? length : 8));
  const bytes = new Uint8Array(len);
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.getRandomValues === "function"
  ) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < len; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += RANDOM_ALPHABET[bytes[i] % RANDOM_ALPHABET.length];
  }
  return out;
}

function parsePlaceholderToken(rawToken: string): {
  name: string;
  arg: string | undefined;
} {
  const colonIdx = rawToken.indexOf(":");
  if (colonIdx === -1) {
    return { name: rawToken.trim(), arg: undefined };
  }
  return {
    name: rawToken.slice(0, colonIdx).trim(),
    arg: rawToken.slice(colonIdx + 1).trim(),
  };
}

export function isSensitiveQuickParam(name: string): boolean {
  return SENSITIVE_PARAM_RE.test(name.trim());
}

export function isDynamicQuickVar(name: string): boolean {
  return DYNAMIC_VAR_NAMES.has(name.trim().toLowerCase());
}

/**
 * Extracts unique interactive custom `${{param}}` placeholders from a quick
 * command template, excluding built-in dynamic variables (`date`, `time`,
 * `timestamp`, `uuid`, `random`, `clipboard`).
 */
export function extractQuickCommandParams(
  template: string,
): QuickCommandParamSpec[] {
  const seen = new Set<string>();
  const params: QuickCommandParamSpec[] = [];
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const { name, arg } = parsePlaceholderToken(match[1] ?? "");
    if (!name || isDynamicQuickVar(name) || seen.has(name)) {
      continue;
    }
    seen.add(name);
    params.push({
      name,
      defaultValue: arg ?? "",
      sensitive: isSensitiveQuickParam(name),
    });
  }
  return params;
}

function resolveDynamicVar(
  kind: string,
  arg: string | undefined,
  ctx: QuickCommandRenderContext,
): string {
  const now = ctx.now ?? new Date();
  switch (kind.toLowerCase()) {
    case "date":
      return formatDateTokens(now, arg || "YYYY-MM-DD");
    case "time":
      return formatDateTokens(now, arg || "HH:mm:ss");
    case "timestamp":
      return arg === "ms"
        ? String(now.getTime())
        : String(Math.floor(now.getTime() / 1000));
    case "uuid":
      return generateUuid();
    case "random": {
      const parsed = arg ? Number.parseInt(arg, 10) : 8;
      return generateRandomAlphaNum(parsed);
    }
    case "clipboard":
      return ctx.clipboardText ?? "";
    default:
      return "";
  }
}

/**
 * Renders a quick command template by expanding both built-in dynamic vars
 * and user-supplied custom parameter values.
 */
export function renderQuickCommand(
  template: string,
  ctx: QuickCommandRenderContext = {},
): string {
  const values = ctx.values ?? {};
  return template.replace(PLACEHOLDER_RE, (_full, rawToken: string) => {
    const { name, arg } = parsePlaceholderToken(rawToken);
    if (!name) return "";
    if (isDynamicQuickVar(name)) {
      return resolveDynamicVar(name, arg, ctx);
    }
    const val = values[name] ?? arg ?? "";
    if (ctx.maskSensitive && isSensitiveQuickParam(name) && val.length > 0) {
      return "••••••••";
    }
    return val;
  });
}

/**
 * Renders a preview string where sensitive parameters (passwords/tokens/secrets)
 * are masked so they are never exposed in plaintext UI previews or logs.
 */
export function previewQuickCommand(
  template: string,
  ctx: Omit<QuickCommandRenderContext, "maskSensitive"> = {},
): string {
  return renderQuickCommand(template, { ...ctx, maskSensitive: true });
}

/**
 * Merges submitted parameter values into per-parameter recent history,
 * strictly excluding sensitive parameters (`password`, `token`, `secret`, etc.)
 * so credentials are never persisted into command history.
 */
export function mergeQuickParamHistory(
  existing: Record<string, string[]>,
  submitted: Record<string, string>,
  maxPerParam = 8,
): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const [key, list] of Object.entries(existing)) {
    if (isSensitiveQuickParam(key)) continue;
    next[key] = list.slice(0, maxPerParam);
  }
  for (const [key, rawVal] of Object.entries(submitted)) {
    if (isSensitiveQuickParam(key) || isDynamicQuickVar(key)) {
      continue;
    }
    const val = rawVal.trim();
    if (!val) continue;
    const prev = next[key] ?? [];
    next[key] = [val, ...prev.filter((item) => item !== val)].slice(
      0,
      maxPerParam,
    );
  }
  return next;
}

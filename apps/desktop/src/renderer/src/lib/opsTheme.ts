export interface OpsAccentSwatch {
  name: string;
  hex: string;
}

/**
 * Shared desaturated mineral accent palette aligned with Cowork warm-neutral surfaces.
 * Used across K8s clusters, SSH host folders/badges, and ops workbenches.
 */
export const OPS_ACCENT_PALETTE: readonly OpsAccentSwatch[] = [
  { name: "Slate Blue", hex: "#5B82C4" },
  { name: "Sage", hex: "#4B9B7E" },
  { name: "Ochre", hex: "#C68F3C" },
  { name: "Amethyst", hex: "#8B7BB8" },
  { name: "Verdigris", hex: "#4A98A0" },
  { name: "Terracotta", hex: "#C96E54" },
  { name: "Cobalt", hex: "#6D7DBB" },
  { name: "Moss", hex: "#6D9362" },
] as const;

export const PROD_ACCENT_HEX = "#C85C56";

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export type OpsEnvKind = "prod" | "staging" | "dev";

export interface OpsEnvOption {
  value: OpsEnvKind | "";
  label: string;
  badgeLabel?: string;
  tone: "danger" | "warning" | "neutral";
}

export const OPS_ENV_OPTIONS: readonly OpsEnvOption[] = [
  { value: "", label: "未标记", tone: "neutral" },
  { value: "prod", label: "生产 (PROD)", badgeLabel: "PROD", tone: "danger" },
  {
    value: "staging",
    label: "预发 (STAGING)",
    badgeLabel: "STAGING",
    tone: "warning",
  },
  {
    value: "dev",
    label: "开发/测试 (DEV)",
    badgeLabel: "DEV",
    tone: "neutral",
  },
] as const;

export interface OpsIdentityLike {
  id?: string;
  name?: string;
  title?: string;
  alias?: string;
  host?: string;
  envTag?: string | null;
  colorAccent?: string | null;
  customLabels?: Record<string, string>;
}

export interface OpsEnvTag {
  label: string;
  tone: "danger" | "warning" | "neutral";
}

const PROD_NAME_RE = /\bprod(uction)?\b/i;
const PROD_DELIM_RE = /(^|[-_])prod($|[-_])/i;
const STAGING_RE = /\b(staging|stage|uat)\b/i;
const STAGING_DELIM_RE = /(^|[-_])(staging|stage|uat)($|[-_])/i;
const DEV_TEST_RE = /\b(dev|development|test|testing)\b/i;
const DEV_TEST_DELIM_RE = /(^|[-_])(dev|test)($|[-_])/i;

function readOpsEnvLabel(target?: OpsIdentityLike | null): string {
  const direct = target?.envTag?.trim().toLowerCase();
  if (direct) return direct;
  const labels = target?.customLabels;
  if (!labels) return "";
  return (labels.env ?? labels.environment ?? "").trim().toLowerCase();
}

function collectIdentityText(target: OpsIdentityLike): string[] {
  return [
    target.alias ?? "",
    target.title ?? "",
    target.name ?? "",
    target.host ?? "",
  ];
}

/**
 * Return true if the cluster or SSH host represents a production environment
 * via explicit `envTag`, `customLabels`, or its alias/title/name/host.
 */
export function isProdEnv(target?: OpsIdentityLike | null): boolean {
  if (!target) return false;
  const envLabel = readOpsEnvLabel(target);
  if (envLabel === "prod" || envLabel === "production") {
    return true;
  }
  return collectIdentityText(target).some(
    (part) => PROD_NAME_RE.test(part) || PROD_DELIM_RE.test(part),
  );
}

/**
 * Derive a semantic environment badge tag (`PROD` | `STAGING`/`STAGE`/`UAT` | `DEV`/`TEST`)
 * for an ops resource (cluster or SSH host), or `null` when no known environment marker is present.
 */
export function getEnvTag(target?: OpsIdentityLike | null): OpsEnvTag | null {
  if (!target) return null;
  if (isProdEnv(target)) {
    return { label: "PROD", tone: "danger" };
  }

  const envLabel = readOpsEnvLabel(target);
  const combined = collectIdentityText(target).join(" ");

  if (envLabel === "uat") return { label: "UAT", tone: "warning" };
  if (envLabel === "stage") return { label: "STAGE", tone: "warning" };
  if (envLabel === "staging") return { label: "STAGING", tone: "warning" };

  const stagingMatch =
    STAGING_RE.exec(combined) ?? STAGING_DELIM_RE.exec(combined);
  if (stagingMatch) {
    const token = (stagingMatch[2] ?? stagingMatch[1]).toUpperCase();
    return { label: token, tone: "warning" };
  }

  if (envLabel === "test" || envLabel === "testing") {
    return { label: "TEST", tone: "neutral" };
  }
  if (envLabel === "dev" || envLabel === "development") {
    return { label: "DEV", tone: "neutral" };
  }

  const devTestMatch =
    DEV_TEST_RE.exec(combined) ?? DEV_TEST_DELIM_RE.exec(combined);
  if (devTestMatch) {
    const raw = (devTestMatch[2] ?? devTestMatch[1]).toLowerCase();
    return {
      label: raw.startsWith("test") ? "TEST" : "DEV",
      tone: "neutral",
    };
  }

  return null;
}

function hashOpsKey(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Resolve an ops target's identity accent color: explicit valid `colorAccent` first,
 * otherwise a muted production accent for PROD targets or a deterministic mineral swatch.
 */
export function resolveOpsAccent(target?: OpsIdentityLike | null): string {
  const explicit = target?.colorAccent?.trim();
  if (explicit && HEX_COLOR_RE.test(explicit)) {
    return explicit;
  }
  if (!target) {
    return OPS_ACCENT_PALETTE[0].hex;
  }

  if (isProdEnv(target)) {
    return PROD_ACCENT_HEX;
  }

  const key = target.id || target.name || target.title || target.host || "default";
  const idx = hashOpsKey(key) % OPS_ACCENT_PALETTE.length;
  return OPS_ACCENT_PALETTE[idx].hex;
}

/**
 * Return a solid color-mix tinted background surface for a mineral accent color.
 */
export function opsTintBg(accent: string, pct = 12): string {
  return `color-mix(in srgb, ${accent} ${pct}%, transparent)`;
}

/**
 * Return a solid color-mix tinted border color for a mineral accent color.
 */
export function opsTintBorder(accent: string, pct = 32): string {
  return `color-mix(in srgb, ${accent} ${pct}%, transparent)`;
}

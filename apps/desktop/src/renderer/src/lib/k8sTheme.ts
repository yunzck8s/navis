import type { K8sClusterSummary } from "@navis/ipc-contract";

export interface ClusterAccentSwatch {
  name: string;
  hex: string;
}

export const CLUSTER_ACCENT_PALETTE: readonly ClusterAccentSwatch[] = [
  { name: "Slate Blue", hex: "#5B82C4" },
  { name: "Sage", hex: "#4B9B7E" },
  { name: "Ochre", hex: "#C68F3C" },
  { name: "Amethyst", hex: "#8B7BB8" },
  { name: "Verdigris", hex: "#4A98A0" },
  { name: "Terracotta", hex: "#C96E54" },
  { name: "Cobalt", hex: "#6D7DBB" },
  { name: "Moss", hex: "#6D9362" },
] as const;

const PROD_ACCENT_HEX = "#C85C56";
const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export interface ClusterIdentityLike {
  name?: string;
  alias?: string;
  customLabels?: Record<string, string>;
}

export interface ClusterEnvTag {
  label: string;
  tone: "danger" | "warning" | "neutral";
}

const PROD_NAME_RE = /\bprod(uction)?\b/i;
const PROD_DELIM_RE = /(^|[-_])prod($|[-_])/i;
const STAGING_RE = /\b(staging|stage|uat)\b/i;
const STAGING_DELIM_RE = /(^|[-_])(staging|stage|uat)($|[-_])/i;
const DEV_TEST_RE = /\b(dev|development|test|testing)\b/i;
const DEV_TEST_DELIM_RE = /(^|[-_])(dev|test)($|[-_])/i;

function readClusterEnvLabel(cluster?: ClusterIdentityLike | null): string {
  const labels = cluster?.customLabels;
  if (!labels) return "";
  return (labels.env ?? labels.environment ?? "").trim().toLowerCase();
}

/**
 * Return true if the cluster represents a production environment via labels or name/alias.
 */
export function isProdCluster(cluster?: ClusterIdentityLike | null): boolean {
  if (!cluster) return false;
  const envLabel = readClusterEnvLabel(cluster);
  if (envLabel === "prod" || envLabel === "production") {
    return true;
  }
  const candidates = [cluster.alias ?? "", cluster.name ?? ""];
  return candidates.some(
    (part) => PROD_NAME_RE.test(part) || PROD_DELIM_RE.test(part),
  );
}

/**
 * Derive a semantic environment badge tag (`PROD` | `STAGING`/`STAGE`/`UAT` | `DEV`/`TEST`)
 * for a cluster, or `null` when no known environment marker is present.
 */
export function getClusterEnvTag(
  cluster?: ClusterIdentityLike | null,
): ClusterEnvTag | null {
  if (!cluster) return null;
  if (isProdCluster(cluster)) {
    return { label: "PROD", tone: "danger" };
  }

  const envLabel = readClusterEnvLabel(cluster);
  const combined = `${cluster.alias ?? ""} ${cluster.name ?? ""}`;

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

const CATEGORY_VAR_MAP: Record<string, string> = {
  overview: "var(--k8s-cat-overview)",
  nodes: "var(--k8s-cat-nodes)",
  workloads: "var(--k8s-cat-workloads)",
  config: "var(--k8s-cat-config)",
  network: "var(--k8s-cat-network)",
  storage: "var(--k8s-cat-storage)",
  events: "var(--k8s-cat-events)",
  namespaces: "var(--k8s-cat-namespaces)",
  helm: "var(--k8s-cat-helm)",
  crds: "var(--k8s-cat-crds)",
};

function hashClusterKey(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Resolve a cluster's identity accent color: explicit valid `colorAccent` first,
 * otherwise a deterministic palette entry (with a muted production hint for prod clusters).
 */
export function resolveClusterAccent(
  cluster?:
    | (Pick<K8sClusterSummary, "id" | "name" | "alias" | "colorAccent"> & {
        customLabels?: Record<string, string>;
      })
    | null,
): string {
  const explicit = cluster?.colorAccent?.trim();
  if (explicit && HEX_COLOR_RE.test(explicit)) {
    return explicit;
  }
  if (!cluster) {
    return CLUSTER_ACCENT_PALETTE[0].hex;
  }

  if (isProdCluster(cluster)) {
    return PROD_ACCENT_HEX;
  }

  const key = cluster.id || cluster.name || "default";
  const idx = hashClusterKey(key) % CLUSTER_ACCENT_PALETTE.length;
  return CLUSTER_ACCENT_PALETTE[idx].hex;
}

/**
 * Map a K8s navigation category ID to its semantic theme CSS variable.
 */
export function getCategoryAccentVar(categoryId: string): string {
  return CATEGORY_VAR_MAP[categoryId.toLowerCase()] ?? "var(--accent)";
}

/**
 * Map a resource GVR to its corresponding category semantic CSS variable.
 */
export function getGvrCategoryAccentVar(gvr: string): string {
  const g = gvr.toLowerCase();
  if (g === "v1/nodes") return getCategoryAccentVar("nodes");
  if (g === "v1/namespaces") return getCategoryAccentVar("namespaces");
  if (g === "v1/events" || g === "events.k8s.io/v1/events") {
    return getCategoryAccentVar("events");
  }
  if (g === "v1/configmaps" || g === "v1/secrets") {
    return getCategoryAccentVar("config");
  }
  if (
    g === "v1/services" ||
    g === "networking.k8s.io/v1/ingresses"
  ) {
    return getCategoryAccentVar("network");
  }
  if (
    g === "v1/persistentvolumeclaims" ||
    g === "v1/persistentvolumes" ||
    g === "storage.k8s.io/v1/storageclasses"
  ) {
    return getCategoryAccentVar("storage");
  }
  if (
    g === "v1/pods" ||
    g === "apps/v1/deployments" ||
    g === "apps/v1/statefulsets" ||
    g === "apps/v1/daemonsets" ||
    g === "apps/v1/replicasets" ||
    g === "batch/v1/jobs" ||
    g === "batch/v1/cronjobs"
  ) {
    return getCategoryAccentVar("workloads");
  }
  if (g.includes("customresourcedefinitions") || g.split("/").length === 3) {
    return getCategoryAccentVar("crds");
  }
  return getCategoryAccentVar("overview");
}

/**
 * Return a solid color-mix tinted background surface for an accent color.
 */
export function clusterTintBg(accent: string, pct = 12): string {
  return `color-mix(in srgb, ${accent} ${pct}%, transparent)`;
}

/**
 * Return a solid color-mix tinted border color for an accent color.
 */
export function clusterTintBorder(accent: string, pct = 32): string {
  return `color-mix(in srgb, ${accent} ${pct}%, transparent)`;
}

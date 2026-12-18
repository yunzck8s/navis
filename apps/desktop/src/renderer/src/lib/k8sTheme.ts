import type { K8sClusterSummary } from "@navis/ipc-contract";
import {
  getEnvTag,
  isProdEnv,
  OPS_ACCENT_PALETTE,
  type OpsAccentSwatch,
  type OpsEnvTag,
  type OpsIdentityLike,
  opsTintBg,
  opsTintBorder,
  PROD_ACCENT_HEX,
  resolveOpsAccent,
} from "./opsTheme";

export type ClusterAccentSwatch = OpsAccentSwatch;
export type ClusterIdentityLike = OpsIdentityLike;
export type ClusterEnvTag = OpsEnvTag;

export const CLUSTER_ACCENT_PALETTE = OPS_ACCENT_PALETTE;
export {
  getEnvTag as getClusterEnvTag,
  isProdEnv as isProdCluster,
  opsTintBg as clusterTintBg,
  opsTintBorder as clusterTintBorder,
  PROD_ACCENT_HEX,
};

export interface K8sSemanticTokenRamp {
  fg: string;
  soft: string;
  border: string;
}

/**
 * 4-ramp mineral semantic color contract for K8s status & diagnostics
 * (Jade success, Ochre warning, Crimson danger, Slate/Cobalt info) + neutral muted.
 */
export const K8S_SEMANTIC_TOKENS: Record<
  "success" | "warning" | "danger" | "info" | "muted",
  K8sSemanticTokenRamp
> = {
  success: {
    fg: "var(--sem-success)",
    soft: "var(--sem-success-soft)",
    border: "var(--sem-success-border)",
  },
  warning: {
    fg: "var(--sem-warning)",
    soft: "var(--sem-warning-soft)",
    border: "var(--sem-warning-border)",
  },
  danger: {
    fg: "var(--sem-danger)",
    soft: "var(--sem-danger-soft)",
    border: "var(--sem-danger-border)",
  },
  info: {
    fg: "var(--sem-info)",
    soft: "var(--sem-info-soft)",
    border: "var(--sem-info-border)",
  },
  muted: {
    fg: "var(--ink-secondary)",
    soft: "var(--bg-active)",
    border: "var(--border-subtle)",
  },
} as const;

/**
 * 4-family mineral K8s navigation category tokens (from styles/tokens.css):
 * - Infra    (--k8s-infra):    Overview / Nodes / Namespaces
 * - Workload (--k8s-workload): Workloads / Helm / CRDs
 * - State    (--k8s-state):    Config & Autoscaling / Storage / Events
 * - Boundary (--k8s-boundary): Network / Access Control
 */
const CATEGORY_VAR_MAP: Record<string, string> = {
  overview: "var(--k8s-infra)",
  nodes: "var(--k8s-infra)",
  namespaces: "var(--k8s-infra)",
  workloads: "var(--k8s-workload)",
  helm: "var(--k8s-workload)",
  crds: "var(--k8s-workload)",
  config: "var(--k8s-state)",
  storage: "var(--k8s-state)",
  events: "var(--k8s-state)",
  network: "var(--k8s-boundary)",
  access: "var(--k8s-boundary)",
};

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
  return resolveOpsAccent(cluster);
}

/**
 * Map a K8s navigation category ID to its 4-family mineral CSS variable.
 */
export function getCategoryAccentVar(categoryId: string): string {
  return CATEGORY_VAR_MAP[categoryId.toLowerCase()] ?? "var(--k8s-infra)";
}

/**
 * Map a resource GVR to its corresponding 4-family mineral category CSS variable.
 */
export function getGvrCategoryAccentVar(gvr: string): string {
  const g = gvr.toLowerCase();
  if (g === "v1/nodes") return getCategoryAccentVar("nodes");
  if (g === "v1/namespaces") return getCategoryAccentVar("namespaces");
  if (g === "v1/events" || g === "events.k8s.io/v1/events") {
    return getCategoryAccentVar("events");
  }
  if (
    g === "v1/configmaps" ||
    g === "v1/secrets" ||
    g === "v1/resourcequotas" ||
    g === "v1/limitranges" ||
    g.startsWith("autoscaling/") ||
    g.startsWith("policy/")
  ) {
    return getCategoryAccentVar("config");
  }
  if (
    g === "v1/services" ||
    g === "v1/endpoints" ||
    g === "discovery.k8s.io/v1/endpointslices" ||
    g === "networking.k8s.io/v1/ingresses" ||
    g === "networking.k8s.io/v1/ingressclasses" ||
    g === "networking.k8s.io/v1/networkpolicies"
  ) {
    return getCategoryAccentVar("network");
  }
  if (g === "v1/serviceaccounts" || g.startsWith("rbac.authorization.k8s.io/")) {
    return getCategoryAccentVar("access");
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

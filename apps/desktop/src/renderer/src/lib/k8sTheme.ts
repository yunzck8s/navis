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

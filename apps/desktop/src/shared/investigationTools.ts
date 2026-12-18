import type { InvestigationProfile } from "@navis/ipc-contract";

export function investigationTools(profile: InvestigationProfile) {
  const allowed = new Set(profile.capabilities);
  return [
    ...(allowed.has("resources") ? ["k8s_list_resources"] : []),
    ...(allowed.has("events") ? ["k8s_get_events"] : []),
    ...(allowed.has("pod-logs") ? ["k8s_get_pod_logs"] : []),
  ];
}

import type { ModelCapabilitySpec, ModelProfile } from "@navis/ipc-contract";

export function enabledModelIds(specs: ModelCapabilitySpec[]) {
  return specs.filter((spec) => spec.enabled !== false).map((spec) => spec.id);
}

export function resolveDefaultModel(ids: string[], current: string) {
  return ids.includes(current) ? current : ids[0] ?? "";
}

export function getEnabledModelsForProfile(profile: ModelProfile): string[] {
  if (profile.modelSpecs?.length) return enabledModelIds(profile.modelSpecs);
  return profile.availableModels?.length
    ? [...new Set(profile.availableModels)]
    : profile.model ? [profile.model] : [];
}

export function resolveProfileModel(profile: ModelProfile, requested?: string) {
  const ids = getEnabledModelsForProfile(profile);
  if (requested && ids.includes(requested)) return requested;
  return resolveDefaultModel(ids, profile.model);
}

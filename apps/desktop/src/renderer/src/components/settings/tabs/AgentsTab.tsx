import { useMemo } from "react";
import { InvestigationProfiles } from "../../InvestigationPanel";
import { getConfiguredProfiles } from "../../../lib/modelConfig";
import { useAppStore } from "../../../store/useAppStore";
import { AgentRoutingTab } from "../../AgentRoutingTab";

export function AgentsTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const profiles = useAppStore((s) => s.profiles);
  const agentModelConfig = useAppStore((s) => s.agentModelConfig);
  const activeSession = useAppStore((s) => s.activeSession);
  const thinkingEnabled = useAppStore((s) => s.thinkingEnabled);
  const thinkingEffort = useAppStore((s) => s.thinkingEffort);
  const saveAgentModelConfig = useAppStore((s) => s.saveAgentModelConfig);

  const configuredProfiles = useMemo(
    () => getConfiguredProfiles(profiles),
    [profiles],
  );
  const activeMainProfile =
    configuredProfiles.find((p) => p.id === activeSession?.profileId) ??
    configuredProfiles[0] ??
    null;
  const activeMainModelId =
    activeSession?.model || activeMainProfile?.model || "";

  return (
    <div className="space-y-6">
      <InvestigationProfiles />
      <div
        id="settings-anchor-agent-routing"
        className={`rounded-xl transition-colors ${highlightedAnchor === "agent-routing" ? "cds-anchor-washed -m-2 p-2" : ""}`}
      >
        <AgentRoutingTab
          configuredProfiles={configuredProfiles}
          activeProfile={activeMainProfile}
          activeModelId={activeMainModelId}
          thinkingEnabled={thinkingEnabled}
          thinkingEffort={thinkingEffort}
          agentModelConfig={agentModelConfig}
          onSaveConfig={saveAgentModelConfig}
        />
      </div>
    </div>
  );
}

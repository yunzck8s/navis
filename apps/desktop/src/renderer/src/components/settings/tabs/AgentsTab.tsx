import { useEffect, useMemo, useState } from "react";
import { FolderOpen, RotateCcw } from "lucide-react";
import { getConfiguredProfiles } from "../../../lib/modelConfig";
import { getNavisApi } from "../../../lib/navisClient";
import { useAppStore } from "../../../store/useAppStore";
import { AgentRoutingTab } from "../../AgentRoutingTab";
import { SettingsRow, SettingsSection } from "../SettingsPrimitives";

export function AgentsTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const profiles = useAppStore((s) => s.profiles);
  const authStatus = useAppStore((s) => s.authStatus);
  const agentModelConfig = useAppStore((s) => s.agentModelConfig);
  const activeSession = useAppStore((s) => s.activeSession);
  const thinkingEnabled = useAppStore((s) => s.thinkingEnabled);
  const thinkingEffort = useAppStore((s) => s.thinkingEffort);
  const saveAgentModelConfig = useAppStore((s) => s.saveAgentModelConfig);
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const refreshModelsAndAuth = useAppStore((s) => s.refreshModelsAndAuth);

  const [claudePath, setClaudePath] = useState(appSettings.claudeBinPath);
  const [codexPath, setCodexPath] = useState(appSettings.codexBinPath);

  useEffect(() => {
    setClaudePath(appSettings.claudeBinPath);
    setCodexPath(appSettings.codexBinPath);
  }, [appSettings.claudeBinPath, appSettings.codexBinPath]);

  const configuredProfiles = useMemo(
    () => getConfiguredProfiles(profiles, authStatus),
    [profiles, authStatus],
  );
  const activeMainProfile =
    configuredProfiles.find((p) => p.id === activeSession?.profileId) ??
    configuredProfiles[0] ??
    null;
  const activeMainModelId =
    activeSession?.model || activeMainProfile?.model || "";

  const applyBinPath = async (
    kind: "claudeBinPath" | "codexBinPath",
    value: string,
  ) => {
    await updateAppSettings({ [kind]: value.trim() });
    await refreshModelsAndAuth();
  };

  const pickExecutable = async (kind: "claudeBinPath" | "codexBinPath") => {
    const files = await getNavisApi().window.selectFiles({
      title: `选择 ${kind === "claudeBinPath" ? "Claude Code" : "Codex"} 可执行文件`,
      multiple: false,
    });
    if (files.length > 0) {
      if (kind === "claudeBinPath") setClaudePath(files[0]);
      else setCodexPath(files[0]);
      await applyBinPath(kind, files[0]);
    }
  };

  return (
    <div className="space-y-6">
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

      <SettingsSection
        id="cli-binaries"
        title="CLI 可执行文件路径"
        description="默认自动从系统 PATH 解析。当安装了多版本或自定义构建时，可在此指定可执行文件路径。"
        highlighted={highlightedAnchor === "cli-binaries"}
      >
        <SettingsRow
          title="Claude Code CLI"
          description={
            authStatus?.claude.binaryPath
              ? `当前检测：${authStatus.claude.binaryPath}${authStatus.claude.version ? ` (${authStatus.claude.version})` : ""}`
              : "未在 PATH 中检测到 claude"
          }
          below={
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={claudePath}
                onChange={(e) => setClaudePath(e.target.value)}
                onBlur={() => {
                  if (claudePath.trim() !== appSettings.claudeBinPath) {
                    void applyBinPath("claudeBinPath", claudePath);
                  }
                }}
                placeholder="自动检测（PATH / 默认安装目录）"
                className="flex-1 rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none select-text"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="button"
                onClick={() => void pickExecutable("claudeBinPath")}
                className="cds-ghost-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px]"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-secondary)",
                }}
              >
                <FolderOpen className="size-3.5" />
                <span>浏览</span>
              </button>
              {claudePath && (
                <button
                  type="button"
                  onClick={() => {
                    setClaudePath("");
                    void applyBinPath("claudeBinPath", "");
                  }}
                  title="恢复自动检测"
                  className="cds-ghost-btn rounded-lg border p-1.5"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--text-muted)",
                  }}
                >
                  <RotateCcw className="size-3.5" />
                </button>
              )}
            </div>
          }
        />

        <SettingsRow
          title="OpenAI Codex CLI"
          description={
            authStatus?.codex.binaryPath
              ? `当前检测：${authStatus.codex.binaryPath}${authStatus.codex.version ? ` (${authStatus.codex.version})` : ""}`
              : "未在 PATH 中检测到 codex"
          }
          below={
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={codexPath}
                onChange={(e) => setCodexPath(e.target.value)}
                onBlur={() => {
                  if (codexPath.trim() !== appSettings.codexBinPath) {
                    void applyBinPath("codexBinPath", codexPath);
                  }
                }}
                placeholder="自动检测（PATH / 默认安装目录）"
                className="flex-1 rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none select-text"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="button"
                onClick={() => void pickExecutable("codexBinPath")}
                className="cds-ghost-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px]"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-secondary)",
                }}
              >
                <FolderOpen className="size-3.5" />
                <span>浏览</span>
              </button>
              {codexPath && (
                <button
                  type="button"
                  onClick={() => {
                    setCodexPath("");
                    void applyBinPath("codexBinPath", "");
                  }}
                  title="恢复自动检测"
                  className="cds-ghost-btn rounded-lg border p-1.5"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--text-muted)",
                  }}
                >
                  <RotateCcw className="size-3.5" />
                </button>
              )}
            </div>
          }
        />
      </SettingsSection>
    </div>
  );
}

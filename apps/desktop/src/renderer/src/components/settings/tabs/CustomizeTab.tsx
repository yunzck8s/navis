import { useEffect, useState } from "react";
import { MemoryWorkspacePanel } from "../../memory/MemoryWorkspacePanel";
import { McpServersSection } from "../../shared/McpServersSection";
import { SkillsSection } from "../../shared/SkillsSection";
import { SettingsSubTabs } from "../SettingsPrimitives";

export type CustomizeSubTab = "mcp" | "skills" | "memory";

export function CustomizeTab({
  initialSubTab = "mcp",
  highlightedAnchor,
}: {
  initialSubTab?: CustomizeSubTab;
  highlightedAnchor: string | null;
}) {
  const [subTab, setSubTab] = useState<CustomizeSubTab>(initialSubTab);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  return (
    <div>
      <SettingsSubTabs<CustomizeSubTab>
        active={subTab}
        onChange={setSubTab}
        tabs={[
          { id: "mcp", label: "MCP 连接器" },
          { id: "skills", label: "技能" },
          { id: "memory", label: "记忆" },
        ]}
      />

      {subTab === "mcp" ? (
        <div
          id="settings-anchor-customize-mcp"
          className={`rounded-xl ${highlightedAnchor === "customize-mcp" ? "cds-anchor-washed -m-2 p-2" : ""}`}
        >
          <McpServersSection hideHeader />
        </div>
      ) : subTab === "skills" ? (
        <div
          id="settings-anchor-customize-skills"
          className={`rounded-xl ${highlightedAnchor === "customize-skills" ? "cds-anchor-washed -m-2 p-2" : ""}`}
        >
          <SkillsSection hideHeader compact />
        </div>
      ) : (
        <div
          id="settings-anchor-customize-memory"
          className={`flex h-[480px] flex-col rounded-xl ${highlightedAnchor === "customize-memory" ? "cds-anchor-washed -m-2 p-2" : ""}`}
        >
          <MemoryWorkspacePanel compact />
        </div>
      )}
    </div>
  );
}

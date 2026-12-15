import { useEffect, useState } from "react";
import { McpServersSection } from "../../shared/McpServersSection";
import { SkillsSection } from "../../shared/SkillsSection";
import { SettingsSubTabs } from "../SettingsPrimitives";

export type CustomizeSubTab = "mcp" | "skills";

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
        ]}
      />

      {subTab === "mcp" ? (
        <div
          id="settings-anchor-customize-mcp"
          className={`rounded-xl ${highlightedAnchor === "customize-mcp" ? "cds-anchor-washed -m-2 p-2" : ""}`}
        >
          <McpServersSection hideHeader />
        </div>
      ) : (
        <div
          id="settings-anchor-customize-skills"
          className={`rounded-xl ${highlightedAnchor === "customize-skills" ? "cds-anchor-washed -m-2 p-2" : ""}`}
        >
          <SkillsSection hideHeader compact />
        </div>
      )}
    </div>
  );
}

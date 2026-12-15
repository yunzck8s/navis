import type { SendKey, ThinkingEffortLevel } from "@navis/ipc-contract";
import { useAppStore } from "../../../store/useAppStore";
import { ToggleSwitch } from "../../ToggleSwitch";
import {
  SettingsRow,
  SettingsSection,
  SettingsSegmentedControl,
} from "../SettingsPrimitives";

export function CapabilitiesTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);

  return (
    <div>
      <SettingsSection
        id="capabilities-thinking"
        title="推理与思考"
        description="配置新建 Cowork 会话时的默认深度思考与推理强度。"
        highlighted={highlightedAnchor === "capabilities-thinking"}
      >
        <SettingsRow
          title="默认开启深度思考"
          description="允许模型在输出最终答复前展示结构化推理步骤。"
          control={
            <ToggleSwitch
              checked={appSettings.defaultThinkingEnabled}
              onChange={(defaultThinkingEnabled) =>
                void updateAppSettings({ defaultThinkingEnabled })
              }
              ariaLabel="默认开启深度思考"
            />
          }
        />

        <SettingsRow
          title="默认推理强度"
          description="控制 Claude / Codex 模型在复杂任务上的默认思考预算。"
          control={
            <SettingsSegmentedControl<
              Exclude<ThinkingEffortLevel, "off">
            >
              value={
                appSettings.defaultThinkingEffort === "off"
                  ? "high"
                  : appSettings.defaultThinkingEffort
              }
              onChange={(defaultThinkingEffort) =>
                void updateAppSettings({
                  defaultThinkingEnabled: true,
                  defaultThinkingEffort,
                })
              }
              options={[
                { value: "min", label: "极简" },
                { value: "low", label: "低" },
                { value: "med", label: "中" },
                { value: "high", label: "高" },
                { value: "max", label: "极限" },
              ]}
            />
          }
        />
      </SettingsSection>

      <SettingsSection title="文件与产物预览">
        <SettingsRow
          title="自动展开生成产物抽屉"
          description="当工具通过 present_files 交付新文件时，自动打开右侧产物抽屉。"
          control={
            <ToggleSwitch
              checked={appSettings.autoOpenOutputs}
              onChange={(autoOpenOutputs) =>
                void updateAppSettings({ autoOpenOutputs })
              }
              ariaLabel="自动展开生成产物抽屉"
            />
          }
        />

        <SettingsRow
          title="对话内渲染图表与代码块增强"
          description="启用 Markdown 表格、代码高亮与结构化图表展示。"
          control={
            <ToggleSwitch
              checked={appSettings.renderDiagrams}
              onChange={(renderDiagrams) =>
                void updateAppSettings({ renderDiagrams })
              }
              ariaLabel="对话内渲染图表与代码块增强"
            />
          }
        />
      </SettingsSection>

      <SettingsSection title="消息发送方式">
        <SettingsRow
          title="发送快捷键"
          description="选择在任务输入框中直接按 Enter 发送，还是使用 Ctrl/Cmd + Enter 发送。"
          control={
            <SettingsSegmentedControl<SendKey>
              value={appSettings.sendKey}
              onChange={(sendKey) => void updateAppSettings({ sendKey })}
              options={[
                { value: "enter", label: "Enter 发送" },
                { value: "mod+enter", label: "Ctrl + Enter 发送" },
              ]}
            />
          }
        />
      </SettingsSection>
    </div>
  );
}

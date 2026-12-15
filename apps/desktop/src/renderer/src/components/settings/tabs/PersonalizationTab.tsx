import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { SettingsRow, SettingsSection } from "../SettingsPrimitives";

export function PersonalizationTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const showToast = useAppStore((s) => s.showToast);

  const [displayName, setDisplayName] = useState(appSettings.displayName);
  const [workRole, setWorkRole] = useState(appSettings.workRole);
  const [globalInstructions, setGlobalInstructions] = useState(
    appSettings.globalInstructions,
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDisplayName(appSettings.displayName);
    setWorkRole(appSettings.workRole);
    setGlobalInstructions(appSettings.globalInstructions);
  }, [
    appSettings.displayName,
    appSettings.workRole,
    appSettings.globalInstructions,
  ]);

  const instructionsDirty =
    globalInstructions !== appSettings.globalInstructions;

  const saveProfileField = (patch: {
    displayName?: string;
    workRole?: string;
  }) => {
    void updateAppSettings(patch);
  };

  const handleSaveInstructions = async () => {
    setSaving(true);
    try {
      await updateAppSettings({ globalInstructions });
      showToast("已保存全局个性化指令");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <SettingsSection
        id="personalization-profile"
        title="你的个人资料"
        description="让 Navis 在新对话开场和任务执行上下文中了解你的偏好与角色。"
        highlighted={highlightedAnchor === "personalization-profile"}
      >
        <SettingsRow
          title="Navis 应如何称呼你"
          description="将用于空白任务页问候与系统提示词上下文。"
          control={
            <input
              type="text"
              value={displayName}
              maxLength={80}
              onChange={(e) => setDisplayName(e.target.value)}
              onBlur={() => {
                if (displayName !== appSettings.displayName) {
                  saveProfileField({ displayName });
                }
              }}
              placeholder="例如：Rocket"
              className="h-8 w-52 rounded-lg border px-2.5 text-[13px] outline-none select-text"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          }
        />

        <SettingsRow
          title="工作领域与角色"
          description="帮助助手匹配代码风格、工程术语和汇报方式。"
          control={
            <input
              type="text"
              value={workRole}
              maxLength={120}
              onChange={(e) => setWorkRole(e.target.value)}
              onBlur={() => {
                if (workRole !== appSettings.workRole) {
                  saveProfileField({ workRole });
                }
              }}
              placeholder="例如：全栈工程师 / 安全研究员"
              className="h-8 w-52 rounded-lg border px-2.5 text-[13px] outline-none select-text"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        title="全局指令 (Global instructions)"
        description="适用于所有新建 Cowork 会话的持久性指导原则（会自动注入系统提示词）。"
      >
        <SettingsRow
          title="自定义指令"
          description={`已输入 ${globalInstructions.length} / 8000 字`}
          below={
            <div className="space-y-2.5">
              <textarea
                rows={6}
                maxLength={8000}
                value={globalInstructions}
                onChange={(e) => setGlobalInstructions(e.target.value)}
                placeholder="例如：默认使用中文回复；修改代码前先说明影响范围；报告优先输出到 outputs/ 目录的 Markdown 文件。"
                className="w-full rounded-xl border p-3 text-[13px] leading-relaxed outline-none select-text"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
              <div className="flex items-center justify-end gap-2">
                {instructionsDirty && (
                  <button
                    type="button"
                    onClick={() =>
                      setGlobalInstructions(appSettings.globalInstructions)
                    }
                    className="cds-ghost-btn rounded-lg border px-3 py-1.5 text-[12.5px]"
                    style={{
                      borderColor: "var(--border-default)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    取消
                  </button>
                )}
                <button
                  type="button"
                  disabled={!instructionsDirty || saving}
                  onClick={() => void handleSaveInstructions()}
                  className="navis-accent-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium disabled:opacity-45"
                >
                  <Check className="size-3.5" />
                  <span>{saving ? "保存中…" : "保存指令"}</span>
                </button>
              </div>
            </div>
          }
        />
      </SettingsSection>
    </div>
  );
}

import type {
  ChatWidth,
  InterfaceFont,
  MotionPreference,
  ResponseFont,
  ThemeMode,
} from "@navis/ipc-contract";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { ToggleSwitch } from "../../ToggleSwitch";
import {
  SettingsRow,
  SettingsSection,
  SettingsSegmentedControl,
  SettingsSelect,
} from "../SettingsPrimitives";

export function AppearanceTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);

  const zoomPct = Math.round(appSettings.zoomFactor * 100);

  const adjustZoom = (next: number) => {
    const clamped = Math.min(1.5, Math.max(0.8, Math.round(next * 20) / 20));
    void updateAppSettings({ zoomFactor: clamped });
  };

  return (
    <div>
      <SettingsSection
        id="theme-appearance"
        title="外观"
        highlighted={
          highlightedAnchor === "theme-appearance" ||
          highlightedAnchor === "fonts-and-width"
        }
      >
        <SettingsRow
          title="颜色模式"
          description="选择跟随系统浅深色，或固定使用暖炭曜石深色 / 象牙纸韵浅色主题。"
          control={
            <SettingsSegmentedControl<ThemeMode>
              testIdPrefix="theme-option"
              value={theme}
              onChange={(val) => setTheme(val)}
              options={[
                { value: "system", label: "跟随系统" },
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
              ]}
            />
          }
        />

        <SettingsRow
          title="界面字体"
          description="控制导航栏、按钮与设置面板使用的字体族。"
          control={
            <SettingsSelect<InterfaceFont>
              ariaLabel="界面字体"
              value={appSettings.interfaceFont}
              onChange={(interfaceFont) =>
                void updateAppSettings({ interfaceFont })
              }
              options={[
                { value: "system", label: "系统默认" },
                { value: "sans", label: "现代无衬线 (Sans)" },
                { value: "readable", label: "高可读性 (Accessible)" },
                { value: "mono", label: "等宽工程字体 (Mono)" },
              ]}
            />
          }
        />

        <SettingsRow
          title="回复字体"
          description="控制助手长文回复与阅读区使用的字体风格。"
          control={
            <SettingsSelect<ResponseFont>
              ariaLabel="回复字体"
              value={appSettings.responseFont}
              onChange={(responseFont) =>
                void updateAppSettings({ responseFont })
              }
              options={[
                { value: "match", label: "与界面一致" },
                { value: "sans", label: "现代无衬线 (Sans)" },
                { value: "serif", label: "衬线阅读体 (Serif)" },
                { value: "readable", label: "高可读性 (Accessible)" },
                { value: "mono", label: "等宽字体 (Mono)" },
              ]}
            />
          }
        />

        <SettingsRow
          id="fonts-and-width"
          title="对话阅读宽度"
          description="控制会话时间线与消息输入框的最大宽度。"
          control={
            <SettingsSegmentedControl<ChatWidth>
              value={appSettings.chatWidth}
              onChange={(chatWidth) => void updateAppSettings({ chatWidth })}
              options={[
                { value: "narrow", label: "窄 (640px)" },
                { value: "medium", label: "适中 (760px)" },
                { value: "wide", label: "宽 (960px)" },
              ]}
            />
          }
        />

        <SettingsRow
          title="界面缩放"
          description="调整整体窗口渲染缩放比例（80% – 150%）。"
          control={
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="缩小界面"
                disabled={appSettings.zoomFactor <= 0.8}
                onClick={() => adjustZoom(appSettings.zoomFactor - 0.05)}
                className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg border disabled:opacity-40"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-secondary)",
                }}
              >
                <Minus className="size-3.5" />
              </button>
              <span
                className="w-12 text-center font-mono text-[12.5px]"
                style={{ color: "var(--text-primary)" }}
              >
                {zoomPct}%
              </span>
              <button
                type="button"
                aria-label="放大界面"
                disabled={appSettings.zoomFactor >= 1.5}
                onClick={() => adjustZoom(appSettings.zoomFactor + 0.05)}
                className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg border disabled:opacity-40"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-secondary)",
                }}
              >
                <Plus className="size-3.5" />
              </button>
              {zoomPct !== 100 && (
                <button
                  type="button"
                  aria-label="重置缩放"
                  onClick={() => adjustZoom(1)}
                  className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg border"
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

      <SettingsSection
        id="accessibility-motion"
        title="交互与无障碍"
        highlighted={highlightedAnchor === "accessibility-motion"}
      >
        <SettingsRow
          title="动态效果"
          description="减少界面过渡动画与流式动效，或跟随系统设置。"
          control={
            <SettingsSegmentedControl<MotionPreference>
              value={appSettings.reducedMotion}
              onChange={(reducedMotion) =>
                void updateAppSettings({ reducedMotion })
              }
              options={[
                { value: "system", label: "跟随系统" },
                { value: "reduced", label: "减弱动效" },
              ]}
            />
          }
        />

        <SettingsRow
          title="发送消息时自动滚动到底部"
          description="关闭后发送新消息时将停留在当前阅读位置。"
          control={
            <ToggleSwitch
              checked={appSettings.autoScrollOnSend}
              onChange={(autoScrollOnSend) =>
                void updateAppSettings({ autoScrollOnSend })
              }
              ariaLabel="发送消息时自动滚动到底部"
            />
          }
        />
      </SettingsSection>
    </div>
  );
}

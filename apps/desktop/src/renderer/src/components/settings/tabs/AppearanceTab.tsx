import type {
  ChatWidth,
  InterfaceFont,
  MotionPreference,
  ResponseFont,
  ThemeMode,
} from "@navis/ipc-contract";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { getNavisApi } from "../../../lib/navisClient";
import { useAppStore } from "../../../store/useAppStore";
import { ToggleSwitch } from "../../ToggleSwitch";
import { NavisIcon } from "../../ui/NavisIcon";
import {
  SettingsRow,
  SettingsSection,
  SettingsSegmentedControl,
  SettingsSelect,
} from "../SettingsPrimitives";

const REDUCE_TRANSPARENCY_STORAGE_KEY = "navis.reduceTransparency";
const REDUCE_TRANSPARENCY_EVENT = "navis:reduce-transparency-change";

export interface OfflineFontPreviewSpec {
  id: string;
  family: string;
  cssFontFamily: string;
  packageName: string;
  role: string;
  sample: string;
  disableLigatures?: boolean;
}

export const OFFLINE_FONT_PREVIEWS: readonly OfflineFontPreviewSpec[] = [
  {
    id: "geist",
    family: "Geist Variable",
    cssFontFamily: '"Geist Variable", "Noto Sans SC Variable", sans-serif',
    packageName: "@fontsource-variable/geist",
    role: "主界面无衬线 UI",
    sample: "Navis Ops Studio · 0123456789 · Precision UI",
  },
  {
    id: "jetbrains-mono",
    family: "JetBrains Mono Variable",
    cssFontFamily:
      '"JetBrains Mono Variable", "Noto Sans SC Variable", monospace',
    packageName: "@fontsource-variable/jetbrains-mono",
    role: "代码 / 终端 / YAML",
    sample: "kubectl get pods -A | status != 0O1lI >= 99.9%",
    disableLigatures: true,
  },
  {
    id: "newsreader",
    family: "Newsreader Variable",
    cssFontFamily: '"Newsreader Variable", "Noto Sans SC Variable", serif',
    packageName: "@fontsource-variable/newsreader",
    role: "长文衬线阅读体",
    sample: "Calm editorial clarity for long-form incident reports.",
  },
  {
    id: "atkinson",
    family: "Atkinson Hyperlegible Next Variable",
    cssFontFamily:
      '"Atkinson Hyperlegible Next Variable", "Noto Sans SC Variable", sans-serif',
    packageName: "@fontsource-variable/atkinson-hyperlegible-next",
    role: "无障碍高可读性",
    sample: "Il1 0O 8B · Clear glyphs for prolonged triage sessions",
  },
  {
    id: "noto-sans-sc",
    family: "Noto Sans SC Variable",
    cssFontFamily: '"Noto Sans SC Variable", "Geist Variable", sans-serif',
    packageName: "@fontsource-variable/noto-sans-sc",
    role: "中文 CJK 主力字体",
    sample: "精密航海仪 · 多集群命名空间审批与终端运维控制台",
  },
] as const;

function readInitialReduceTransparency(): boolean {
  if (typeof document !== "undefined") {
    if (document.documentElement.dataset.reduceTransparency === "true") {
      return true;
    }
  }
  try {
    return (
      window.localStorage?.getItem(REDUCE_TRANSPARENCY_STORAGE_KEY) === "true"
    );
  } catch {
    return false;
  }
}

export function applyReduceTransparencyMode(enabled: boolean): void {
  try {
    if (enabled) {
      window.localStorage?.setItem(REDUCE_TRANSPARENCY_STORAGE_KEY, "true");
    } else {
      window.localStorage?.removeItem(REDUCE_TRANSPARENCY_STORAGE_KEY);
    }
  } catch {
    // ignore storage failures in restricted contexts
  }

  if (typeof document !== "undefined") {
    if (enabled) {
      document.documentElement.dataset.reduceTransparency = "true";
    } else {
      delete document.documentElement.dataset.reduceTransparency;
    }
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(REDUCE_TRANSPARENCY_EVENT, {
        detail: { reduceTransparency: enabled },
      }),
    );

    const desktopBridge = (
      window as unknown as {
        desktop?: { setSolidWindowMode?: (solid: boolean) => unknown };
      }
    ).desktop;
    if (typeof desktopBridge?.setSolidWindowMode === "function") {
      desktopBridge.setSolidWindowMode(enabled);
    }

    const navisWindow = getNavisApi().window as unknown as {
      setSolidWindowMode?: (solid: boolean) => unknown;
    };
    if (typeof navisWindow?.setSolidWindowMode === "function") {
      navisWindow.setSolidWindowMode(enabled);
    }
  }
}

export function AppearanceTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const [reduceTransparency, setReduceTransparency] = useState<boolean>(() =>
    readInitialReduceTransparency(),
  );

  useEffect(() => {
    const onExternalChange = (e: Event) => {
      const detail = (e as CustomEvent<{ reduceTransparency?: boolean }>)
        .detail;
      if (typeof detail?.reduceTransparency === "boolean") {
        setReduceTransparency(detail.reduceTransparency);
      } else {
        setReduceTransparency(readInitialReduceTransparency());
      }
    };
    window.addEventListener(REDUCE_TRANSPARENCY_EVENT, onExternalChange);
    return () => {
      window.removeEventListener(REDUCE_TRANSPARENCY_EVENT, onExternalChange);
    };
  }, []);

  const handleToggleReduceTransparency = useCallback((next: boolean) => {
    setReduceTransparency(next);
    applyReduceTransparencyMode(next);
  }, []);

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
          description="可跟随系统自动切换。"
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
          id="reduce-transparency"
          testId="reduce-transparency-row"
          title="纯实色表面模式（降低透明度）"
          description="关闭原生窗口半透明材质（Mica / Vibrancy）与浮层毛玻璃效果，切换为 100% 实色背景。"
          control={
            <ToggleSwitch
              checked={reduceTransparency}
              onChange={handleToggleReduceTransparency}
              ariaLabel="纯实色表面模式（降低透明度）"
              testId="reduce-transparency-toggle"
            />
          }
        />

        <SettingsRow
          title="界面字体"
          description="控制导航栏、按钮与设置面板使用的离线可变字体族（中文统一由 Noto Sans SC Variable 承接）。"
          control={
            <SettingsSelect<InterfaceFont>
              ariaLabel="界面字体"
              value={appSettings.interfaceFont}
              onChange={(interfaceFont) =>
                void updateAppSettings({ interfaceFont })
              }
              options={[
                { value: "system", label: "Geist + Noto Sans SC（默认）" },
                { value: "sans", label: "Geist Variable（无衬线）" },
                {
                  value: "readable",
                  label: "Atkinson Hyperlegible Next（高可读性）",
                },
                {
                  value: "mono",
                  label: "JetBrains Mono Variable（等宽工程）",
                },
              ]}
            />
          }
        />

        <SettingsRow
          title="回复字体"
          description="控制助手长文回复与阅读区使用的离线字体风格。"
          control={
            <SettingsSelect<ResponseFont>
              ariaLabel="回复字体"
              value={appSettings.responseFont}
              onChange={(responseFont) =>
                void updateAppSettings({ responseFont })
              }
              options={[
                { value: "match", label: "与界面一致" },
                { value: "sans", label: "Geist Variable（无衬线）" },
                { value: "serif", label: "Newsreader Variable（衬线阅读体）" },
                {
                  value: "readable",
                  label: "Atkinson Hyperlegible Next（高可读性）",
                },
                { value: "mono", label: "JetBrains Mono Variable（等宽字体）" },
              ]}
            />
          }
          below={
            <div
              data-testid="offline-font-previews"
              className="mt-1 overflow-hidden rounded-xl border border-[var(--border-subtle)]"
              style={{ backgroundColor: "var(--bg-elevated)" }}
            >
              <div
                className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5 text-[11px] font-medium"
                style={{
                  backgroundColor: "var(--bg-surface-1)",
                  color: "var(--ink-tertiary)",
                }}
              >
                <span>内置离线可变字体实时预览（5 套本地资产）</span>
                <span className="font-mono tabular-nums">100% Offline</span>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {OFFLINE_FONT_PREVIEWS.map((font) => (
                  <div
                    key={font.id}
                    data-testid={`font-preview-${font.id}`}
                    data-font-family={font.family}
                    className="flex flex-col gap-1 px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span
                        className="font-medium"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        {font.family}
                      </span>
                      <span
                        className="truncate font-mono text-[10.5px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {font.role} · {font.packageName}
                      </span>
                    </div>
                    <p
                      className="truncate text-[13px] leading-snug"
                      style={{
                        fontFamily: font.cssFontFamily,
                        color: "var(--ink-secondary)",
                        fontVariantNumeric: "tabular-nums",
                        ...(font.disableLigatures
                          ? {
                              fontVariantLigatures: "none",
                              fontFeatureSettings: '"liga" 0, "calt" 0',
                            }
                          : {}),
                      }}
                    >
                      {font.sample}
                    </p>
                  </div>
                ))}
              </div>
            </div>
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
                className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg border border-[var(--border-default)] disabled:opacity-40"
                style={{
                  color: "var(--text-secondary)",
                }}
              >
                <NavisIcon icon={Minus} scale="sm" />
              </button>
              <span
                className="w-12 text-center font-mono text-[12.5px] tabular-nums"
                style={{
                  color: "var(--text-primary)",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {zoomPct}%
              </span>
              <button
                type="button"
                aria-label="放大界面"
                disabled={appSettings.zoomFactor >= 1.5}
                onClick={() => adjustZoom(appSettings.zoomFactor + 0.05)}
                className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg border border-[var(--border-default)] disabled:opacity-40"
                style={{
                  color: "var(--text-secondary)",
                }}
              >
                <NavisIcon icon={Plus} scale="sm" />
              </button>
              {zoomPct !== 100 && (
                <button
                  type="button"
                  aria-label="重置缩放"
                  onClick={() => adjustZoom(1)}
                  className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg border border-[var(--border-default)]"
                  style={{
                    color: "var(--text-muted)",
                  }}
                >
                  <NavisIcon icon={RotateCcw} scale="sm" />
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

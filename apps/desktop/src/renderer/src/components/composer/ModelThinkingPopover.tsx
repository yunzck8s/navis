import type { ModelProfile } from "@navis/ipc-contract";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
} from "lucide-react";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  formatContextWindow,
  getEnabledModelsForProfile,
  getModelSpecForProfile,
  getProfileShortName,
  getTrackLabel,
} from "../../lib/modelConfig";
import { useReducedMotion } from "../../lib/useReducedMotion";
import type { SettingsTab, ThinkingEffort } from "../../store/useAppStore";
import {
  CodexBrainIcon,
  CodexEffortMorphLabel,
  CodexPowerSlider,
  type PowerEffortOption,
  TIER_VISUAL_CONFIG,
} from "../CodexPowerSlider";

export const EFFORT_OPTIONS: PowerEffortOption[] = [
  { id: "min", label: "极简", short: "极简", desc: "最快响应，适合轻量改写与格式整理" },
  { id: "low", label: "低", short: "低思考", desc: "轻度推理，兼顾响应速度" },
  { id: "med", label: "中", short: "中思考", desc: "平衡思考深度与响应延时" },
  { id: "high", label: "高", short: "高思考", desc: "默认推荐，复杂任务深度推演" },
  {
    id: "max",
    label: "极限",
    short: "极限思考",
    desc: "最大推理预算，适合疑难架构排障",
    isMax: true,
  },
];

interface ModelThinkingPopoverProps {
  isOpen: boolean;
  centered: boolean;
  configuredProfiles: ModelProfile[];
  activeProfile: ModelProfile | null;
  activeModelId: string;
  thinkingEnabled: boolean;
  thinkingEffort: ThinkingEffort;
  onToggleOpen: () => void;
  onClose: () => void;
  onSetThinkingEnabled: (enabled: boolean) => void;
  onSetThinkingEffort: (effort: ThinkingEffort) => void;
  onSetSessionModel: (profileId: string, modelId: string) => void;
  onOpenSettings: (tab: SettingsTab) => void;
}

export function ModelThinkingPopover({
  isOpen,
  centered,
  configuredProfiles,
  activeProfile,
  activeModelId,
  thinkingEnabled,
  thinkingEffort,
  onToggleOpen,
  onClose,
  onSetThinkingEnabled,
  onSetThinkingEffort,
  onSetSessionModel,
  onOpenSettings,
}: ModelThinkingPopoverProps) {
  const reducedMotion = useReducedMotion();
  const [pickerView, setPickerView] = useState<"simple" | "advanced">("simple");
  const [transitionsReady, setTransitionsReady] = useState(false);
  const [menuHeights, setMenuHeights] = useState<{
    simple?: number;
    advanced?: number;
  }>({});
  const [showMaxUsageHint, setShowMaxUsageHint] = useState(false);
  const [portalStyle, setPortalStyle] = useState<CSSProperties>({});

  const triggerWrapRef = useRef<HTMLDivElement | null>(null);
  const simplePanelRef = useRef<HTMLDivElement | null>(null);
  const advancedPanelRef = useRef<HTMLDivElement | null>(null);
  const maxHintTimerRef = useRef<number | null>(null);

  const effortIdx = Math.max(
    0,
    EFFORT_OPTIONS.findIndex((opt) => opt.id === thinkingEffort),
  );
  const activeEffortMeta = EFFORT_OPTIONS[effortIdx] ?? EFFORT_OPTIONS[3];

  const updatePortalPosition = useCallback(() => {
    const triggerEl = triggerWrapRef.current;
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setPortalStyle(
        centered
          ? { position: "fixed", top: 64, right: 24, zIndex: 60 }
          : { position: "fixed", bottom: 64, right: 24, zIndex: 60 },
      );
      return;
    }
    const right = Math.max(8, window.innerWidth - rect.right);
    if (centered) {
      setPortalStyle({
        position: "fixed",
        top: Math.min(window.innerHeight - 80, rect.bottom + 8),
        right,
        zIndex: 60,
      });
    } else {
      setPortalStyle({
        position: "fixed",
        bottom: Math.max(8, window.innerHeight - rect.top + 8),
        right,
        zIndex: 60,
      });
    }
  }, [centered]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updatePortalPosition();
    window.addEventListener("resize", updatePortalPosition);
    window.addEventListener("scroll", updatePortalPosition, true);
    return () => {
      window.removeEventListener("resize", updatePortalPosition);
      window.removeEventListener("scroll", updatePortalPosition, true);
    };
  }, [isOpen, updatePortalPosition]);

  useEffect(() => {
    if (!isOpen) {
      setPickerView("simple");
      setTransitionsReady(false);
      setShowMaxUsageHint(false);
      if (maxHintTimerRef.current !== null) {
        window.clearTimeout(maxHintTimerRef.current);
        maxHintTimerRef.current = null;
      }
    }
  }, [isOpen]);

  useEffect(() => {
    if (!thinkingEnabled || thinkingEffort !== "max") {
      setShowMaxUsageHint(false);
      if (maxHintTimerRef.current !== null) {
        window.clearTimeout(maxHintTimerRef.current);
        maxHintTimerRef.current = null;
      }
    }
  }, [thinkingEnabled, thinkingEffort]);

  useEffect(() => {
    return () => {
      if (maxHintTimerRef.current !== null) {
        window.clearTimeout(maxHintTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const simpleEl = simplePanelRef.current;
    const advancedEl = advancedPanelRef.current;
    if (!simpleEl || !advancedEl) return;

    const measure = () => {
      const simpleH = simpleEl.offsetHeight;
      const advancedH = advancedPanelRef.current?.offsetHeight ?? 0;
      if (simpleH === 0 && advancedH === 0) return;
      setMenuHeights((prev) =>
        prev.simple === simpleH && prev.advanced === advancedH
          ? prev
          : { simple: simpleH, advanced: advancedH },
      );
    };
    measure();

    const rafId = window.requestAnimationFrame(() => setTransitionsReady(true));
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    ro?.observe(simpleEl);
    ro?.observe(advancedEl);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [isOpen, configuredProfiles.length]);

  const triggerMaxUsageHint = () => {
    if (maxHintTimerRef.current !== null) {
      window.clearTimeout(maxHintTimerRef.current);
    }
    setShowMaxUsageHint(true);
    maxHintTimerRef.current = window.setTimeout(() => {
      maxHintTimerRef.current = null;
      setShowMaxUsageHint(false);
    }, 2000);
  };

  if (configuredProfiles.length === 0) {
    return (
      <button
        type="button"
        onClick={() => onOpenSettings("models")}
        data-testid="configure-models-cta"
        className="cds-ghost-btn flex h-7 items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium"
        style={{
          backgroundColor: "var(--accent-soft)",
          color: "var(--accent)",
        }}
      >
        <span>配置模型</span>
        <ArrowRight className="size-3.5" />
      </button>
    );
  }

  const popoverPanel = isOpen ? (
    <div
      data-popover-root="model"
      data-testid="model-picker-menu"
      data-side={centered ? "bottom" : "top"}
      data-model-picker-view={pickerView}
      style={portalStyle}
      className="cds-popover-panel codex-picker-popover rounded-2xl"
    >
      <div
        className="codex-picker-menu"
        data-transitions-ready={transitionsReady}
        data-reduced-motion={reducedMotion}
        style={
          menuHeights[pickerView]
            ? { height: `${menuHeights[pickerView]}px` }
            : undefined
        }
      >
        <div
          className="codex-view-track"
          data-active={pickerView === "simple"}
          aria-hidden={pickerView !== "simple"}
          inert={pickerView !== "simple"}
        >
          <div ref={simplePanelRef} className="codex-view-panel">
            <div
              className="codex-motion-top"
              data-active={pickerView === "simple"}
            >
              <div className="codex-view-controls">
                <button
                  type="button"
                  data-slot="left"
                  data-testid="thinking-enabled-toggle"
                  data-enabled={thinkingEnabled}
                  data-effort={thinkingEffort}
                  data-maximum={thinkingEnabled && thinkingEffort === "max"}
                  aria-label="切换扩展思考"
                  aria-pressed={thinkingEnabled}
                  title={thinkingEnabled ? "关闭扩展思考" : "开启扩展思考"}
                  onClick={() => onSetThinkingEnabled(!thinkingEnabled)}
                  className="codex-slot-btn"
                >
                  <CodexBrainIcon
                    effort={thinkingEffort}
                    disabled={!thinkingEnabled}
                    className="size-4"
                  />
                </button>

                <button
                  type="button"
                  data-testid="model-picker-view-toggle"
                  onClick={() => setPickerView("advanced")}
                  className="codex-view-toggle-btn"
                  title="点击切换具体模型"
                >
                  <span
                    className="codex-view-effort-label"
                    data-effort={thinkingEnabled ? thinkingEffort : "off"}
                    data-accent={thinkingEnabled && thinkingEffort !== "max"}
                    data-maximum={thinkingEnabled && thinkingEffort === "max"}
                    data-power-disabled={!thinkingEnabled}
                  >
                    {thinkingEnabled
                      ? activeEffortMeta.short
                      : "常规（未开启思考）"}
                  </span>
                  <span className="codex-view-model-row">
                    {showMaxUsageHint ? (
                      <span style={{ color: "var(--effort-max)" }}>
                        高推理消耗更多额度
                      </span>
                    ) : (
                      <>
                        <span className="truncate font-mono">
                          {activeModelId ||
                            (activeProfile
                              ? getProfileShortName(activeProfile)
                              : "选择模型")}
                        </span>
                        <ChevronRight className="size-3 shrink-0 opacity-70" />
                      </>
                    )}
                  </span>
                </button>

                <button
                  type="button"
                  data-slot="right"
                  aria-label="管理模型供应商"
                  title="管理模型供应商"
                  onClick={() => {
                    onClose();
                    onOpenSettings("models");
                  }}
                  className="codex-slot-btn"
                >
                  <SlidersHorizontal className="size-3.5" />
                </button>
              </div>
            </div>

            <div
              className="codex-motion-slider pt-1.5 pb-1"
              data-active={pickerView === "simple"}
            >
              <CodexPowerSlider
                options={EFFORT_OPTIONS}
                value={thinkingEffort}
                enabled={thinkingEnabled}
                onChange={(nextEffort) => onSetThinkingEffort(nextEffort)}
                onDragToMax={triggerMaxUsageHint}
                reducedMotion={reducedMotion}
              />
              <div
                className="px-2 pt-1 text-center text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                {thinkingEnabled
                  ? activeEffortMeta.desc
                  : "点击左侧图标或拖动滑块即可开启思考强度调节"}
              </div>
            </div>
          </div>
        </div>

        <div
          className="codex-view-track"
          data-active={pickerView === "advanced"}
          aria-hidden={pickerView !== "advanced"}
          inert={pickerView !== "advanced"}
        >
          <div ref={advancedPanelRef} className="codex-view-panel">
            <div
              className="codex-motion-list"
              data-active={pickerView === "advanced"}
            >
              <div
                className="flex items-center gap-1.5 px-1.5 pb-1.5"
                style={{ borderBottom: "1px solid var(--border-hairline)" }}
              >
                <button
                  type="button"
                  data-testid="model-picker-back-btn"
                  onClick={() => setPickerView("simple")}
                  className="cds-ghost-btn flex size-6 items-center justify-center rounded-md"
                  aria-label="返回思考强度调节"
                  title="返回思考强度调节"
                >
                  <ArrowLeft className="size-3.5" />
                </button>
                <span
                  className="text-[11.5px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  选择模型
                </span>
              </div>

              <div className="max-h-[240px] space-y-2 overflow-y-auto px-0.5 py-1">
                {configuredProfiles.map((p) => {
                  const modelsList = getEnabledModelsForProfile(p);
                  return (
                    <div key={p.id} className="space-y-0.5">
                      <div className="flex items-center justify-between px-2 pt-1 pb-0.5">
                        <span
                          className="text-[11px] font-medium"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {getProfileShortName(p)}
                        </span>
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px]"
                          style={{
                            backgroundColor: "var(--bg-hover)",
                            color: "var(--text-muted)",
                          }}
                        >
                          {getTrackLabel(p.track)}
                        </span>
                      </div>

                      {modelsList.map((modelId) => {
                        const isSelected =
                          activeProfile?.id === p.id &&
                          activeModelId === modelId;
                        const spec = getModelSpecForProfile(p, modelId);
                        return (
                          <button
                            key={`${p.id}:${modelId}`}
                            type="button"
                            data-testid={`model-option-${p.id}-${modelId}`}
                            data-selected={isSelected}
                            onClick={() => {
                              onSetSessionModel(p.id, modelId);
                              setPickerView("simple");
                            }}
                            className="navis-row-hover flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left"
                            style={
                              isSelected
                                ? { backgroundColor: "var(--bg-active)" }
                                : undefined
                            }
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className="truncate font-mono text-[12px]"
                                style={{
                                  color: isSelected
                                    ? "var(--text-primary)"
                                    : "var(--text-secondary)",
                                  fontWeight: isSelected ? 600 : 400,
                                }}
                              >
                                {modelId}
                              </span>
                              {modelId === p.model && (
                                <span
                                  className="shrink-0 rounded px-1 py-0.5 text-[9.5px]"
                                  style={{
                                    backgroundColor: "var(--bg-hover)",
                                    color: "var(--text-muted)",
                                  }}
                                >
                                  默认
                                </span>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span
                                className="font-mono text-[10px]"
                                style={{ color: "var(--text-muted)" }}
                              >
                                {formatContextWindow(spec.maxContextSize)}
                              </span>
                              {isSelected && (
                                <Check
                                  className="size-3.5 shrink-0"
                                  style={{ color: "var(--accent)" }}
                                />
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>

              <div
                className="mt-1 border-t pt-1.5"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettings("models");
                  }}
                  className="navis-row-hover flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-[12px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span className="flex items-center gap-1.5">
                    <SlidersHorizontal className="size-3.5" />
                    <span>管理模型供应商</span>
                  </span>
                  <ArrowRight className="size-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div ref={triggerWrapRef} data-popover-root="model" className="relative">
      <button
        type="button"
        data-open={isOpen}
        data-selected-reasoning-effort={
          thinkingEnabled ? thinkingEffort : "off"
        }
        onClick={onToggleOpen}
        data-testid="model-picker-trigger"
        className="cds-ghost-btn flex h-7 max-w-[290px] items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium"
        style={{ color: "var(--text-primary)" }}
        title={`${activeProfile ? `${getProfileShortName(activeProfile)} · ` : ""}${activeModelId}`}
      >
        <span
          className="flex shrink-0 items-center"
          style={{
            color: thinkingEnabled
              ? TIER_VISUAL_CONFIG[thinkingEffort].colorVar
              : "var(--text-muted)",
          }}
        >
          <CodexBrainIcon
            effort={thinkingEffort}
            disabled={!thinkingEnabled}
            className="size-3.5"
          />
        </span>
        <span className="truncate font-mono text-[11.5px]">
          {activeModelId ||
            (activeProfile ? getProfileShortName(activeProfile) : "选择模型")}
        </span>
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <CodexEffortMorphLabel
          activeId={thinkingEffort}
          options={EFFORT_OPTIONS}
          disabled={!thinkingEnabled}
          reducedMotion={reducedMotion}
        />
        <ChevronDown
          className="cds-chevron size-3 shrink-0"
          style={{ color: "var(--text-muted)" }}
        />
      </button>

      {typeof document !== "undefined"
        ? popoverPanel && createPortal(popoverPanel, document.body)
        : popoverPanel}
    </div>
  );
}

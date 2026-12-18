import { motion } from "motion/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { MOTION_SPRING } from "../lib/motion/presets";
import type { ThinkingEffort } from "../store/useAppStore";

export interface PowerEffortOption {
  id: ThinkingEffort;
  label: string;
  short: string;
  desc: string;
  isMax?: boolean;
}

export interface TierVisualConfig {
  colorVar: string;
  gradientVar: string;
}

/**
 * Zero-purple 5-tier semantic token map aligned with Navis visual design system:
 * min (slate) -> low (celadon) -> med (cerulean) -> high (amber-copper) -> max (accent/iron-red).
 */
export const TIER_VISUAL_CONFIG: Record<ThinkingEffort, TierVisualConfig> = {
  min: {
    colorVar: "var(--effort-min, var(--ink-tertiary))",
    gradientVar: "var(--effort-min-grad, var(--ink-tertiary))",
  },
  low: {
    colorVar: "var(--effort-low, var(--sem-success))",
    gradientVar: "var(--effort-low-grad, var(--sem-success))",
  },
  med: {
    colorVar: "var(--effort-med, var(--ws-k8s))",
    gradientVar: "var(--effort-med-grad, var(--ws-k8s))",
  },
  high: {
    colorVar: "var(--effort-high, var(--accent))",
    gradientVar: "var(--effort-high-grad, var(--accent))",
  },
  max: {
    colorVar: "var(--effort-max, var(--sem-danger))",
    gradientVar: "var(--effort-max-grad, var(--accent))",
  },
};

/* -------------------------------------------------------------------------- */
/*  Progressive Brain Icon (5 Reasoning Levels)                               */
/* -------------------------------------------------------------------------- */

const BRAIN_MINIMAL_PATH =
  "M10 5.14295V14.8441M10 5.14295C10 1.98209 14.8475 1.94468 14.8475 5.07797L14.8473 5.1067C17.1367 5.43539 18.0436 7.54498 16.4225 9.14006C17.8633 10.5577 17.3503 13.9054 15.4449 14.6301C14.8475 17.6527 10.8056 18.4821 10 14.8441M10 5.14295C10 1.98209 5.15249 1.94468 5.15249 5.07797L5.15265 5.1067C2.86325 5.43539 1.95642 7.54498 3.57746 9.14006C2.13674 10.5577 2.64974 13.9054 4.5551 14.6301C5.15249 17.6527 9.19444 18.4821 10 14.8441";

const BRAIN_LOW_PATH =
  "M3.57715 9.14006L4.04365 9.61398C4.17064 9.48898 4.24215 9.31824 4.24215 9.14006C4.24215 8.96187 4.17064 8.79114 4.04365 8.66614L3.57715 9.14006ZM5.15176 5.1067L5.2463 5.76495C5.57512 5.71772 5.81866 5.43507 5.81675 5.10288L5.15176 5.1067ZM5.15159 5.07797L4.48658 5.07797L4.4866 5.08179L5.15159 5.07797ZM14.843 5.07797L15.508 5.08179V5.07797H14.843ZM14.8429 5.1067L14.1779 5.10288C14.176 5.43508 14.4195 5.71772 14.7483 5.76495L14.8429 5.1067ZM16.4175 9.14006L15.951 8.66614C15.824 8.79114 15.7525 8.96187 15.7525 9.14006C15.7525 9.31824 15.824 9.48898 15.951 9.61398L16.4175 9.14006ZM15.4402 14.6301L15.2037 14.0085C14.9894 14.0901 14.8322 14.2762 14.7878 14.5012L15.4402 14.6301ZM4.55443 14.6301L5.20682 14.5012C5.16237 14.2762 5.00519 14.0901 4.79089 14.0085L4.55443 14.6301ZM9.9973 5.14295H9.3323V14.8441H9.9973H10.6623V5.14295H9.9973ZM4.55443 14.6301L3.90204 14.759C4.25458 16.5434 5.63923 17.7323 7.12511 17.8958C7.87456 17.9783 8.64869 17.7972 9.29719 17.2971C9.94516 16.7974 10.4185 16.0183 10.6466 14.9878L9.9973 14.8441L9.34802 14.7004C9.17348 15.4889 8.83979 15.9703 8.48503 16.2439C8.13082 16.517 7.70652 16.6218 7.27056 16.5738C6.38561 16.4764 5.45144 15.7394 5.20682 14.5012L4.55443 14.6301ZM9.9973 14.8441L9.34802 14.9878C9.57611 16.0183 10.0494 16.7974 10.6974 17.2971C11.3459 17.7972 12.12 17.9783 12.8695 17.8958C14.3554 17.7323 15.74 16.5434 16.0926 14.759L15.4402 14.6301L14.7878 14.5012C14.5432 15.7394 13.609 16.4764 12.7241 16.5738C12.2881 16.6218 11.8638 16.517 11.5096 16.2439C11.1548 15.9703 10.8211 15.4889 10.6466 14.7004L9.9973 14.8441Z";

const BRAIN_MAX_PATH =
  "M5.15265 5.1067L5.15249 5.07797C5.15249 1.94468 10 1.98209 10 5.14295M5.15265 5.1067C2.86325 5.43539 1.95642 7.54498 3.57746 9.14006C2.13674 10.5577 2.64974 13.9055 4.5551 14.6301M5.15265 5.1067C5.65427 5.10296 6.07518 5.23205 6.5 5.5M10 5.14295V14.8441M10 5.14295C10 1.98209 14.8475 1.94468 14.8475 5.07797L14.8473 5.1067C17.1367 5.43539 18.0436 7.54498 16.4225 9.14006M16.4225 9.14006C17.8633 10.5577 17.3503 13.9055 15.4449 14.6301M16.4225 9.14006C16.0155 9.55318 15.5515 9.8173 15 10M15.4449 14.6301C14.8475 17.6527 10.8056 18.4821 10 14.8441M15.4449 14.6301C14.7053 14.8875 13.936 14.9026 13.2195 14.5622M10 14.8441C9.19444 18.4821 5.15249 17.6527 4.5551 14.6301M4.5551 14.6301C5.30044 14.872 5.97165 14.8815 6.71286 14.6301M3.55286 9.19444C4.06138 8.69613 4.75784 8.38889 5.52606 8.38889M10 10.8056C10.5085 10.3072 11.2318 10 12 10M7 11C7.5 12.5 9.02282 12.6094 10 12.1452M8 7C8.5 6.5 9.59453 6.50623 9.59453 6.50623M14.8344 5.16667C14.8344 6.11941 14.2831 6.94338 13.482 7.33695";

export function CodexBrainIcon({
  effort,
  disabled = false,
  className,
}: {
  effort: ThinkingEffort;
  disabled?: boolean;
  className?: string;
}) {
  const effective = disabled ? "min" : effort;
  const path =
    effective === "min"
      ? BRAIN_MINIMAL_PATH
      : effective === "max" || effective === "high"
        ? BRAIN_MAX_PATH
        : BRAIN_LOW_PATH;
  const isFilled = effective === "low" || effective === "med";

  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 20 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {isFilled ? (
        <path d={path} fill="currentColor" />
      ) : (
        <path
          d={path}
          stroke="currentColor"
          strokeWidth={1.35}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/*  Trigger Effort Morph Label                                                */
/* -------------------------------------------------------------------------- */

function finishMorphAnimation(anim: Animation) {
  anim.onfinish = null;
  const target =
    anim.effect instanceof KeyframeEffect ? anim.effect.target : null;
  if (
    anim.playState !== "idle" &&
    target &&
    target.isConnected &&
    target.getClientRects().length > 0
  ) {
    try {
      anim.commitStyles();
    } catch {
      // ignore commitStyles errors in non-visual environments
    }
  }
  anim.cancel();
}

export function CodexEffortMorphLabel({
  activeId,
  options,
  disabledLabel = "常规",
  disabled = false,
  reducedMotion = false,
}: {
  activeId: ThinkingEffort;
  options: PowerEffortOption[];
  disabledLabel?: string;
  disabled?: boolean;
  reducedMotion?: boolean;
}) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const layersRef = useRef<HTMLSpanElement | null>(null);
  const animationsRef = useRef<Animation[]>([]);
  const prevStateRef = useRef<string | null>(null);

  const activeKey = disabled ? "off" : activeId;
  const currentOpt = options.find((o) => o.id === activeId);
  const currentText = disabled ? disabledLabel : (currentOpt?.short ?? "高思考");

  useLayoutEffect(() => {
    const container = containerRef.current;
    const layers = layersRef.current;
    if (!container || !layers) return;

    const nodes = Array.from(
      layers.querySelectorAll<HTMLElement>("[data-effort-key]"),
    );
    const activeNode = nodes.find((n) => n.dataset.effortKey === activeKey);
    if (!activeNode) return;

    const measuredWidth = Number.parseFloat(getComputedStyle(activeNode).width);
    const stateKey = `${activeKey}:${Number.isFinite(measuredWidth) ? measuredWidth : 0}:${reducedMotion}`;
    if (prevStateRef.current === stateKey) return;

    const shouldAnimate =
      prevStateRef.current !== null &&
      !reducedMotion &&
      typeof container.animate === "function" &&
      Number.isFinite(measuredWidth) &&
      measuredWidth > 0;

    prevStateRef.current = stateKey;
    for (const anim of animationsRef.current) {
      finishMorphAnimation(anim);
    }

    const targets: Array<[HTMLElement, Record<string, string>]> = [
      ...(Number.isFinite(measuredWidth) && measuredWidth > 0
        ? ([[container, { width: `${measuredWidth}px` }]] as Array<
            [HTMLElement, Record<string, string>]
          >)
        : []),
      ...nodes.map((node): [HTMLElement, Record<string, string>] => [
        node,
        {
          opacity: node === activeNode ? "1" : "0",
          filter: node === activeNode ? "blur(0px)" : "blur(2px)",
        },
      ]),
    ];

    if (!shouldAnimate) {
      for (const [el, styles] of targets) {
        Object.assign(el.style, styles);
      }
      animationsRef.current = [];
      return;
    }

    animationsRef.current = targets.flatMap(([el, nextStyles]) => {
      const computed = getComputedStyle(el);
      const fromStyles = Object.fromEntries(
        Object.keys(nextStyles).map((prop) => [
          prop,
          computed.getPropertyValue(prop),
        ]),
      );
      const anim = el.animate([fromStyles, nextStyles], {
        duration: 200,
        easing: "cubic-bezier(0.23, 1, 0.32, 1)",
        fill: "both",
      });
      anim.onfinish = () => finishMorphAnimation(anim);
      return [anim];
    });
  }, [activeKey, reducedMotion]);

  useLayoutEffect(() => {
    return () => {
      for (const a of animationsRef.current) {
        a.cancel();
      }
      animationsRef.current = [];
      prevStateRef.current = null;
    };
  }, []);

  return (
    <>
      <span data-testid="active-effort-badge" className="sr-only">
        {currentText}
      </span>
      <span
        ref={containerRef}
        className="codex-effort-label text-[11px] font-medium"
        aria-hidden="true"
      >
        <span className="codex-effort-viewport">
          <span ref={layersRef} className="codex-effort-layers">
            <span className="codex-effort-text" data-effort-key="off">
              {disabledLabel}
            </span>
            {options.map((opt) => (
              <span
                key={opt.id}
                className="codex-effort-text"
                data-effort-key={opt.id}
                data-max-effort={Boolean(opt.isMax)}
              >
                {opt.short}
              </span>
            ))}
          </span>
        </span>
      </span>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/*  Precision 5-Tier Tactile Magnetic Effort Slider (Zero WebGL / Zero Purple)*/
/* -------------------------------------------------------------------------- */

const THUMB_DIAMETER = 24;
const THUMB_RADIUS = THUMB_DIAMETER / 2;
const WHEEL_STEP_PX = 30;
const WHEEL_RESET_MS = 160;
const DRAG_THRESHOLD_PX = 4;

function detentLeftCss(pct: number): string {
  const offset = THUMB_RADIUS - (pct / 50) * THUMB_RADIUS;
  return `calc(${pct}% + ${offset}px)`;
}

export function CodexPowerSlider({
  options,
  value,
  enabled,
  onChange,
  onDragToMax,
  reducedMotion = false,
}: {
  options: PowerEffortOption[];
  value: ThinkingEffort;
  enabled: boolean;
  onChange: (effort: ThinkingEffort) => void;
  onDragToMax?: () => void;
  reducedMotion?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const wheelStateRef = useRef({ accumulatedDelta: 0, lastEventTime: 0 });
  const dragSessionRef = useRef<{
    startX: number;
    startY: number;
    trackStart: number;
    trackWidth: number;
    didMove: boolean;
    enteredMaxNotified: boolean;
  } | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [dragFloat, setDragFloat] = useState<number | null>(null);
  const [isPointerDown, setIsPointerDown] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);

  const statusId = useId();
  const maxIdx = Math.max(options.length - 1, 0);
  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  const activeOpt = options[activeIdx] ?? options[0];
  const isMax = enabled && Boolean(activeOpt?.isMax);

  const visualIndex = dragFloat ?? activeIdx;
  const pct = maxIdx <= 0 ? 0 : (Math.max(visualIndex, 0) / maxIdx) * 100;

  const selectByIndex = (nextIdx: number, fromDrag = false) => {
    const clamped = Math.max(0, Math.min(nextIdx, maxIdx));
    const target = options[clamped];
    if (!target) return;
    if (target.isMax && fromDrag && dragSessionRef.current) {
      if (!dragSessionRef.current.enteredMaxNotified) {
        dragSessionRef.current.enteredMaxNotified = true;
        onDragToMax?.();
      }
    } else if (!target.isMax && dragSessionRef.current) {
      dragSessionRef.current.enteredMaxNotified = false;
    }
    if (target.id !== value || !enabled) {
      onChangeRef.current(target.id);
    }
  };

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || maxIdx <= 0) return;
      e.preventDefault();
      e.stopPropagation();

      const delta =
        Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY;
      const normalized =
        e.deltaMode === WheelEvent.DOM_DELTA_PIXEL
          ? delta
          : Math.sign(delta) * WHEEL_STEP_PX;
      if (normalized === 0) return;

      const state = wheelStateRef.current;
      if (
        e.timeStamp - state.lastEventTime > WHEEL_RESET_MS ||
        Math.sign(normalized) !== Math.sign(state.accumulatedDelta)
      ) {
        state.accumulatedDelta = 0;
      }
      state.lastEventTime = e.timeStamp;
      state.accumulatedDelta += normalized;
      if (Math.abs(state.accumulatedDelta) < WHEEL_STEP_PX) return;

      const step = Math.sign(state.accumulatedDelta);
      state.accumulatedDelta -= step * WHEEL_STEP_PX;
      const curIdx = Math.max(
        0,
        options.findIndex((o) => o.id === value),
      );
      const nextIdx = Math.max(0, Math.min(curIdx + step, maxIdx));
      const target = options[nextIdx];
      if (target && (target.id !== value || !enabled)) {
        onChangeRef.current(target.id);
      }
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [enabled, maxIdx, options, value]);

  const endPointerSession = () => {
    dragSessionRef.current = null;
    setDragFloat(null);
    setIsPointerDown(false);
    setIsDragging(false);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || maxIdx <= 0) return;
    const root = rootRef.current;
    if (!root) return;

    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest("[data-slider-tick]")) {
      return;
    }

    const rect = root.getBoundingClientRect();
    const trackStart = rect.left + THUMB_RADIUS;
    const trackWidth = Math.max(rect.width - 2 * THUMB_RADIUS, 1);

    e.preventDefault();
    root.focus({ preventScroll: true });
    if (typeof root.setPointerCapture === "function") {
      try {
        root.setPointerCapture(e.pointerId);
      } catch {
        // ignore pointer capture failures in synthetic test events
      }
    }

    dragSessionRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      trackStart,
      trackWidth,
      didMove: false,
      enteredMaxNotified: isMax,
    };
    setIsPointerDown(true);

    const floatIdx = Math.max(
      0,
      Math.min(((e.clientX - trackStart) / trackWidth) * maxIdx, maxIdx),
    );
    setDragFloat(floatIdx);
    selectByIndex(Math.round(floatIdx), true);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || maxIdx <= 0) return;
    if (e.buttons === 0) {
      endPointerSession();
      return;
    }
    if (
      !session.didMove &&
      (e.clientX - session.startX) ** 2 + (e.clientY - session.startY) ** 2 >=
        DRAG_THRESHOLD_PX ** 2
    ) {
      session.didMove = true;
      setIsDragging(true);
    }
    if (session.didMove) {
      const floatIdx = Math.max(
        0,
        Math.min(
          ((e.clientX - session.trackStart) / session.trackWidth) * maxIdx,
          maxIdx,
        ),
      );
      setDragFloat(floatIdx);
      selectByIndex(Math.round(floatIdx), true);
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      setKeyboardFocused(true);
      selectByIndex(activeIdx - 1);
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setKeyboardFocused(true);
      selectByIndex(activeIdx + 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      setKeyboardFocused(true);
      selectByIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      setKeyboardFocused(true);
      selectByIndex(maxIdx);
    }
  };

  const effortState = enabled ? value : "off";
  const tierCfg = TIER_VISUAL_CONFIG[value];
  const detentTransition = reducedMotion
    ? { duration: 0 }
    : MOTION_SPRING.detent;

  return (
    <div
      className="px-2 py-1 select-none"
      data-effort={effortState}
      data-keyboard-focused={keyboardFocused}
      data-model-picker-power-slider=""
    >
      <span id={statusId} role="status" aria-live="polite" className="sr-only">
        {enabled
          ? `${activeOpt?.short ?? ""}，第 ${activeIdx + 1} 档，共 ${options.length} 档`
          : "扩展思考已关闭"}
      </span>

      <div
        ref={rootRef}
        role="slider"
        tabIndex={0}
        aria-label="思考强度"
        aria-describedby={statusId}
        aria-valuemin={0}
        aria-valuemax={maxIdx}
        aria-valuenow={activeIdx}
        aria-valuetext={enabled ? activeOpt?.short : "常规"}
        data-testid="effort-slider-rail"
        data-reasoning-slider="true"
        data-effort={effortState}
        data-dragging={isDragging}
        data-pointer-down={isPointerDown}
        data-highlighted={isMax}
        data-disabled={!enabled}
        data-reduced-motion={reducedMotion}
        className="relative flex h-8 w-full cursor-pointer items-center outline-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPointerSession}
        onPointerCancel={endPointerSession}
        onLostPointerCapture={endPointerSession}
        onKeyDown={handleKeyDown}
        onFocus={(e) => {
          setKeyboardFocused(e.currentTarget.matches(":focus-visible"));
        }}
        onBlur={() => {
          setKeyboardFocused(false);
          endPointerSession();
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Track capsule */}
        <div
          className="relative h-6 w-full overflow-hidden rounded-full border"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: isMax ? tierCfg.colorVar : "var(--border-hairline)",
          }}
        >
          {/* Active fill bar */}
          <motion.div
            aria-hidden="true"
            className="absolute inset-y-0 left-0 rounded-full"
            animate={{
              width: enabled ? detentLeftCss(pct) : "0%",
              opacity: enabled ? 0.22 : 0,
            }}
            transition={detentTransition}
            style={{
              backgroundColor: tierCfg.colorVar,
            }}
          />

          {/* Detent ticks */}
          {options.map((opt, idx) => {
            const tickPct = maxIdx <= 0 ? 0 : (idx / maxIdx) * 100;
            const selected = enabled && idx <= activeIdx;
            const isCurrent = enabled && idx === activeIdx;
            return (
              <button
                key={opt.id}
                type="button"
                tabIndex={-1}
                data-slider-tick="true"
                data-testid={`effort-stop-${opt.id}`}
                data-selected={selected}
                aria-label={opt.short}
                title={`${opt.short}：${opt.desc}`}
                className="absolute top-1/2 z-10 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
                style={{ left: detentLeftCss(tickPct) }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (opt.isMax && !isMax) {
                    onDragToMax?.();
                  }
                  onChange(opt.id);
                }}
              >
                <span
                  className="rounded-full"
                  style={{
                    width: isCurrent ? 6 : 4,
                    height: isCurrent ? 6 : 4,
                    backgroundColor: selected
                      ? tierCfg.colorVar
                      : "var(--ink-tertiary, var(--text-muted))",
                    opacity: selected ? 0.9 : 0.45,
                  }}
                />
              </button>
            );
          })}
        </div>

        {/* Tactile magnetic thumb */}
        <motion.div
          aria-hidden="true"
          data-testid="effort-slider-thumb"
          animate={{
            left: detentLeftCss(enabled ? pct : 0),
            scale: isPointerDown ? 0.95 : 1,
          }}
          transition={detentTransition}
          className="pointer-events-none absolute top-1/2 z-20 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border shadow-sm"
          style={{
            width: THUMB_DIAMETER,
            height: THUMB_DIAMETER,
            backgroundColor: "var(--bg-elevated)",
            borderColor: enabled ? tierCfg.colorVar : "var(--border-machined)",
            boxShadow: keyboardFocused
              ? `0 0 0 2px ${tierCfg.colorVar}`
              : "var(--shadow-sm)",
          }}
        >
          <span
            className="size-2 rounded-full"
            style={{
              backgroundColor: enabled
                ? tierCfg.colorVar
                : "var(--ink-tertiary, var(--text-muted))",
            }}
          />
        </motion.div>
      </div>

      {/* Tier labels */}
      <div className="mt-1 flex items-center justify-between px-1">
        {options.map((opt) => {
          const isCurrent = enabled && opt.id === value;
          return (
            <span
              key={opt.id}
              className="text-[10px] font-medium"
              style={{
                color: isCurrent
                  ? tierCfg.colorVar
                  : "var(--ink-tertiary, var(--text-muted))",
              }}
            >
              {opt.label}
            </span>
          );
        })}
      </div>
    </div>
  );
}

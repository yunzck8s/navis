import { ChevronDown } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../../lib/utils";
import {
  formatElapsedCompact,
  prefersReducedMotion,
  type TurnStatusState,
} from "./hooks";

/**
 * Geometric Navis bearing/compass status mark replacing legacy starburst.
 * Uses only Navis semantic tokens (`--accent`, `--sem-warning`, `--ink-tertiary`).
 */
export function NavisBearingMark({
  spinning = false,
  blocked = false,
  className,
}: {
  spinning?: boolean;
  blocked?: boolean;
  className?: string;
}) {
  const strokeColor = blocked ? "var(--sem-warning)" : "var(--accent)";
  return (
    <svg
      aria-hidden="true"
      data-testid="navis-bearing-mark"
      data-spinning={spinning ? "true" : "false"}
      viewBox="0 0 24 24"
      fill="none"
      className={cn(
        "size-3.5 shrink-0",
        spinning && "cds-starburst-active",
        className,
      )}
      style={{ color: strokeColor }}
    >
      {/* Outer compass bearing bezel */}
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="var(--ink-tertiary)"
        strokeOpacity="0.45"
        strokeWidth="1.5"
      />
      {/* Cardinal bearing ticks */}
      <path
        d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {/* Precision compass diamond needle */}
      <path
        d="M12 6.2L14.1 12L12 17.8L9.9 12L12 6.2Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" />
    </svg>
  );
}

export function StatusMark({ state }: { state: TurnStatusState }) {
  const marked = state === "pending" || state === "busy" || state === "blocked";
  const spinning = state === "pending" || state === "busy";
  const blocked = state === "blocked";
  const [leaving, setLeaving] = useState(false);
  const prevMarkedRef = useRef(marked);
  const prevSpinningRef = useRef(spinning);
  const markRef = useRef<HTMLSpanElement | null>(null);

  if (prevMarkedRef.current !== marked) {
    const wasMarked = prevMarkedRef.current;
    prevMarkedRef.current = marked;
    if (wasMarked && !marked) {
      setLeaving(true);
    } else if (marked && leaving) {
      setLeaving(false);
    }
  }
  if (marked && prevSpinningRef.current !== spinning) {
    prevSpinningRef.current = spinning;
  }

  useEffect(() => {
    if (!leaving) return;
    const el = markRef.current;
    if (!el || typeof el.animate !== "function" || prefersReducedMotion()) {
      setLeaving(false);
      return;
    }
    const anim = el.animate(
      [
        {
          width: "20px",
          marginInlineEnd: "6px",
          opacity: 1,
          transform: "scale(1)",
        },
        {
          offset: 0.6,
          opacity: 1,
        },
        {
          width: "0px",
          marginInlineEnd: "0px",
          opacity: 0,
          transform: "scale(0)",
        },
      ],
      {
        duration: 400,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      },
    );
    let cancelled = false;
    anim.finished
      .then(() => {
        if (!cancelled) setLeaving(false);
      })
      .catch(() => {
        if (!cancelled) setLeaving(false);
      });
    return () => {
      cancelled = true;
      anim.cancel();
    };
  }, [leaving]);

  if (!marked && !leaving) {
    return null;
  }

  return (
    <span
      ref={markRef}
      aria-hidden="true"
      data-cds-row-mark=""
      className="relative order-first inline-flex h-[1lh] w-5 shrink-0 items-center justify-center overflow-hidden"
      style={{ marginInlineEnd: "6px" }}
    >
      <NavisBearingMark
        spinning={leaving ? prevSpinningRef.current : spinning}
        blocked={blocked}
      />
    </span>
  );
}

export function DisclosureCaret({
  open,
  besideText = true,
  className,
}: {
  open: boolean;
  besideText?: boolean;
  className?: string;
}) {
  return (
    <ChevronDown
      aria-hidden="true"
      data-open={open ? "" : undefined}
      className={cn(
        "size-3.5 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none",
        !open && "-rotate-90",
        className,
      )}
      style={{
        color: "var(--ink-tertiary)",
        translate: besideText ? "0 0.5px" : undefined,
        pointerEvents: "none",
      }}
    />
  );
}

export function RowLabel({
  swapKey,
  className,
  children,
}: {
  swapKey: string;
  className?: string;
  children: ReactNode;
}) {
  const [curKey, setCurKey] = useState(swapKey);
  const [leavingKey, setLeavingKey] = useState<string | null>(null);
  const [leavingNode, setLeavingNode] = useState<ReactNode>(null);
  const [hasSwapped, setHasSwapped] = useState(false);
  const prevNodeRef = useRef<ReactNode>(children);
  const leavingRef = useRef<HTMLSpanElement | null>(null);

  if (swapKey !== curKey) {
    setCurKey(swapKey);
    setHasSwapped(true);
    if (!prefersReducedMotion() && typeof HTMLElement !== "undefined") {
      setLeavingKey(curKey);
      setLeavingNode(prevNodeRef.current);
    }
  }

  useLayoutEffect(() => {
    prevNodeRef.current = children;
  }, [children]);

  useEffect(() => {
    if (!leavingKey) return;
    const el = leavingRef.current;
    if (!el || typeof el.animate !== "function" || prefersReducedMotion()) {
      setLeavingKey(null);
      setLeavingNode(null);
      return;
    }
    const anim = el.animate(
      [
        { opacity: 1, transform: "translateY(0px)" },
        { opacity: 0, transform: "translateY(-3px)" },
      ],
      {
        duration: 60,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
        fill: "forwards",
      },
    );
    let cancelled = false;
    anim.finished
      .then(() => {
        if (!cancelled) {
          setLeavingKey(null);
          setLeavingNode(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLeavingKey(null);
          setLeavingNode(null);
        }
      });
    return () => {
      cancelled = true;
      anim.cancel();
    };
  }, [leavingKey]);

  return (
    <span
      className={cn(
        "group/morph inline-grid min-w-0 items-center justify-items-start",
        className,
      )}
    >
      {leavingKey && (
        <span
          ref={leavingRef}
          key={`leave:${leavingKey}`}
          aria-hidden="true"
          data-morph-key={leavingKey}
          className="col-start-1 row-start-1 flex min-w-0 max-w-full items-center pointer-events-none"
        >
          {leavingNode}
        </span>
      )}
      <span
        key={`cur:${curKey}`}
        data-morph-key={curKey}
        className={cn(
          "col-start-1 row-start-1 flex min-w-0 max-w-full items-center",
          hasSwapped && "cds-morph-enter",
        )}
      >
        {children}
      </span>
    </span>
  );
}

export function ElapsedCounter({ seconds }: { seconds?: number }) {
  if (seconds === undefined) return null;
  return (
    <span
      aria-hidden="true"
      data-testid="turn-status-elapsed"
      className="shrink-0 text-[11.5px] tabular-nums"
      style={{ color: "var(--ink-tertiary)" }}
    >
      {formatElapsedCompact(seconds)}
    </span>
  );
}

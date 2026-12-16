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

export function ClaudeStarburst({ spinning = false }: { spinning?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      className={cn("size-3.5 shrink-0", spinning && "cds-starburst-active")}
      style={{ color: "var(--claude)" }}
    >
      <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5L4.2 16.5" />
    </svg>
  );
}

export function StatusMark({ state }: { state: TurnStatusState }) {
  const marked = state === "pending" || state === "busy" || state === "blocked";
  const spinning = state === "pending" || state === "busy";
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
      <ClaudeStarburst spinning={leaving ? prevSpinningRef.current : spinning} />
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
        color: "var(--text-muted)",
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
      style={{ color: "var(--text-muted)" }}
    >
      {formatElapsedCompact(seconds)}
    </span>
  );
}

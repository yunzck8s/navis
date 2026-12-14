import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import type { TimelineEntry } from "@navis/ipc-contract";
import {
  formatToolAction,
  type FormattedToolAction,
  type ToolActionCategory,
} from "../lib/modelConfig";
import { cn } from "../lib/utils";
import {
  ParallelSubagentGroup,
  SubagentTreeCard,
  type SubagentTimelineEntry,
} from "./SubagentTreeCard";

export type WorkEntry = Extract<
  TimelineEntry,
  { kind: "thinking" | "tool" | "subagent" | "text" }
>;
export type TurnStatusState = "pending" | "busy" | "blocked" | "failed" | "done";
export type StepStatusState =
  | "busy"
  | "blocked"
  | "failed"
  | "denied"
  | "stopped"
  | "done";

/* -------------------------------------------------------------------------- */
/*  Formatting & Summary Helpers (Claude Desktop 19.9903.1.0 Gh / tE / JA)    */
/* -------------------------------------------------------------------------- */

export function formatThoughtDuration(durationMs?: number): string | null {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs)) {
    return null;
  }
  const sec = Math.round(durationMs / 1000);
  if (sec <= 0) return null;
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) {
    return rem > 0 ? `${min} 分 ${rem} 秒` : `${min} 分`;
  }
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr} 小时 ${remMin} 分` : `${hr} 小时`;
}

export function formatElapsedCompact(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe} 秒`;
  const min = Math.floor(safe / 60);
  const rem = safe % 60;
  if (min < 60) {
    return rem > 0 ? `${min} 分 ${rem} 秒` : `${min} 分`;
  }
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr} 小时 ${remMin} 分` : `${hr} 小时`;
}

function stripInlineMarkdownForSummary(line: string): string {
  // Strip [label](url) -> label, fenced markers, heading hashes, list bullets, blockquotes, backticks, asterisks
  const withoutLinks = line.replace(/\[([^\]]+)\]\([^)\s]*\)/g, "$1");
  return withoutLinks
    .trim()
    .replace(/^```[\w-]*\s*$/, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(?:[-*+]|\d{1,3}\.)\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/[`*]+/g, "")
    .trim();
}

export function extractThinkingSummary(text: string): string {
  if (!text) return "";
  let pos = 0;
  while (pos <= text.length) {
    const nl = text.indexOf("\n", pos);
    const end = nl === -1 ? text.length : nl;
    const cleaned = stripInlineMarkdownForSummary(text.slice(pos, end));
    if (cleaned.length > 0) {
      if (cleaned.length <= 80) return cleaned;
      return `${cleaned.slice(0, 80).trimEnd()}…`;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return "";
}

const CATEGORY_TIER: Record<ToolActionCategory, number> = {
  edit: 1,
  write: 1,
  bash: 2,
  task: 2,
  share: 2,
  read: 3,
  web_search: 3,
  web_fetch: 3,
  grep: 3,
  glob: 3,
  skill: 3,
  schedule: 3,
  other: 4,
};

function formatCategoryBucketPhrase(
  category: ToolActionCategory,
  effectiveCount: number,
  bucketTotalCount: number,
): string {
  switch (category) {
    case "bash":
      return `执行了 ${effectiveCount} 条命令`;
    case "read":
      return `读取了 ${effectiveCount} 个文件`;
    case "write":
      return `创建了 ${effectiveCount} 个文件`;
    case "edit":
      return `编辑了 ${effectiveCount} 个文件`;
    case "glob":
      return "查找了文件";
    case "grep":
      return "搜索了文件";
    case "web_search":
      return "检索了网页";
    case "web_fetch":
      return `读取了 ${effectiveCount} 个网页`;
    case "task":
      return `调度了 ${effectiveCount} 个子代理`;
    case "share":
      return `交付了 ${effectiveCount} 个文件`;
    case "skill":
      return `加载了 ${effectiveCount} 个技能`;
    case "schedule":
      return "管理了定时任务";
    case "other":
      return bucketTotalCount === 1
        ? `执行了 ${effectiveCount} 个步骤`
        : `完成了 ${effectiveCount} 项操作`;
  }
}

export function formatSettledGroupCaption(entries: WorkEntry[]): string {
  const thinkingEntries = entries.filter(
    (e): e is Extract<WorkEntry, { kind: "thinking" }> => e.kind === "thinking",
  );
  const toolEntries = entries.filter(
    (e): e is Extract<WorkEntry, { kind: "tool" }> => e.kind === "tool",
  );
  const subagentEntries = entries.filter(
    (e): e is Extract<WorkEntry, { kind: "subagent" }> => e.kind === "subagent",
  );

  if (entries.length === 1 && toolEntries.length === 1) {
    return formatToolAction(toolEntries[0].toolName, toolEntries[0].input).label;
  }

  if (toolEntries.length === 0 && subagentEntries.length === 0) {
    const totalMs = thinkingEntries.reduce(
      (acc, cur) => acc + (cur.durationMs ?? 0),
      0,
    );
    const dur = formatThoughtDuration(totalMs);
    return dur ? `已思考 ${dur}` : "已思考";
  }

  interface CategoryBucket {
    category: ToolActionCategory;
    tier: number;
    count: number;
    paths?: Set<string>;
    pathless: number;
  }

  const bucketsMap = new Map<ToolActionCategory, CategoryBucket>();
  const ensureBucket = (category: ToolActionCategory): CategoryBucket => {
    let bucket = bucketsMap.get(category);
    if (!bucket) {
      bucket = {
        category,
        tier: CATEGORY_TIER[category],
        count: 0,
        ...(category === "read" || category === "write" || category === "edit"
          ? { paths: new Set<string>() }
          : {}),
        pathless: 0,
      };
      bucketsMap.set(category, bucket);
    }
    return bucket;
  };

  for (const t of toolEntries) {
    const act = formatToolAction(t.toolName, t.input);
    const bucket = ensureBucket(act.category);
    bucket.count += 1;
    if (bucket.paths) {
      if (act.resourceKey) {
        bucket.paths.add(act.resourceKey);
      } else {
        bucket.pathless += 1;
      }
    }
  }

  for (let i = 0; i < subagentEntries.length; i++) {
    const bucket = ensureBucket("task");
    bucket.count += 1;
  }

  const buckets = Array.from(bucketsMap.values()).sort(
    (a, b) => a.tier - b.tier || b.count - a.count,
  );
  const limit = buckets.length > 3 ? 2 : 3;
  const visible = buckets.slice(0, limit);
  const remainingCount = buckets
    .slice(limit)
    .reduce(
      (acc, b) =>
        acc + (b.paths ? b.paths.size + b.pathless : b.count),
      0,
    );

  const phrases = visible.map((b) => {
    const effective = b.paths ? b.paths.size + b.pathless : b.count;
    return formatCategoryBucketPhrase(b.category, effective, buckets.length);
  });

  let summary = phrases.join("，");
  if (remainingCount > 0) {
    summary += `，等 ${remainingCount} 个步骤`;
  }

  const errorCount =
    toolEntries.filter((t) => t.status === "error").length +
    subagentEntries.filter((s) => s.status === "error").length;
  if (errorCount > 0) {
    summary += ` · ${errorCount} 项失败`;
  }

  return summary || "已完成工作步骤";
}

/* -------------------------------------------------------------------------- */
/*  ExpansionStore (Claude Desktop lu / CN / openTurnStatusGroups)            */
/* -------------------------------------------------------------------------- */

export interface ExpansionStore {
  isOpen(key: string): boolean;
  setOpen(key: string, next: boolean): void;
  subscribe(key: string, listener: () => void): () => void;
  clearSession(sessionId: string): void;
  reset(): void;
}

export function createExpansionStore(): ExpansionStore {
  const openMap = new Map<string, boolean>();
  const listeners = new Map<string, Set<() => void>>();

  const notify = (key: string) => {
    const set = listeners.get(key);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn();
    }
  };

  return {
    isOpen: (key) => openMap.get(key) === true,
    setOpen: (key, next) => {
      const prev = openMap.get(key) === true;
      if (prev === next) return;
      if (next) {
        openMap.set(key, true);
      } else {
        openMap.delete(key);
      }
      notify(key);
    },
    subscribe: (key, listener) => {
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
      return () => {
        const cur = listeners.get(key);
        if (!cur) return;
        cur.delete(listener);
        if (cur.size === 0) listeners.delete(key);
      };
    },
    clearSession: (sessionId) => {
      const prefix = `${sessionId}:`;
      for (const k of Array.from(openMap.keys())) {
        if (k.startsWith(prefix)) {
          openMap.delete(k);
          notify(k);
        }
      }
    },
    reset: () => {
      const keys = Array.from(openMap.keys());
      openMap.clear();
      for (const k of keys) notify(k);
    },
  };
}

export const turnExpansionStore = createExpansionStore();

export function useExpansionOpen(
  scopeKey: string,
  store: ExpansionStore = turnExpansionStore,
): [boolean, (next: boolean) => void] {
  const open = useSyncExternalStore(
    (cb) => store.subscribe(scopeKey, cb),
    () => store.isOpen(scopeKey),
    () => false,
  );
  const setOpen = (next: boolean) => store.setOpen(scopeKey, next);
  return [open, setOpen];
}

/* -------------------------------------------------------------------------- */
/*  Stabilization Hooks (Claude Desktop zS5 / SZ / kX / $2)                   */
/* -------------------------------------------------------------------------- */

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)
  );
}

/**
 * Tail hold (`zS5`): keeps `true` for `holdMs` when `active` flips `true -> false`
 * unless `holdMs === null` (settled or blocked) clears it immediately.
 */
export function useTrailingHold(active: boolean, holdMs: number | null): boolean {
  const [holding, setHolding] = useState(false);
  const prevActiveRef = useRef(active);

  if (prevActiveRef.current !== active) {
    prevActiveRef.current = active;
    if (!active && holdMs !== null) {
      setHolding(true);
    } else if (holding) {
      setHolding(false);
    }
  } else if (holding && (active || holdMs === null)) {
    setHolding(false);
  }

  useEffect(() => {
    if (!holding || holdMs === null) return;
    const timer = setTimeout(() => setHolding(false), holdMs);
    return () => clearTimeout(timer);
  }, [holding, holdMs]);

  return active || holding;
}

/**
 * Max-duration guard (`m_`): returns `true` when `active` flips on and clears
 * automatically after `maxMs` (6000ms for `pendingProseAfter` tentative text)
 * so streaming narration cannot hold TurnStatus busy indefinitely.
 */
export function useTimedHold(active: boolean, maxMs: number): boolean {
  const [expired, setExpired] = useState(false);
  const [prevActive, setPrevActive] = useState(active);

  if (prevActive !== active) {
    setPrevActive(active);
    setExpired(false);
  }

  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setExpired(true), maxMs);
    return () => clearTimeout(timer);
  }, [active, maxMs]);

  return active && !expired;
}

export interface SettledFaceOptions<T> {
  minMs: number | ((prev: T) => number);
  settleMs?: number;
  line?: string;
  armed?: boolean;
}

/**
 * Label dwell & debounce (`SZ`): prevents rapid `busy -> busy` label flicker by
 * enforcing a minimum dwell (`minMs`) before swapping to a new label, while letting
 * `busy <-> done/blocked/pending` swap immediately when `minMs === 0`.
 */
export function useSettledFace<T>(
  face: T,
  swapKey: string,
  opts: SettledFaceOptions<T>,
): T {
  const [shown, setShown] = useState<{
    key: string;
    value: T;
    line: string | undefined;
    armed: boolean;
  }>(() => {
    const initialMin =
      typeof opts.minMs === "function" ? opts.minMs(face) : opts.minMs;
    const initialArmed =
      opts.armed ?? (initialMin > 0 || (opts.settleMs ?? 0) > 0);
    return {
      key: swapKey,
      value: face,
      line: opts.line,
      armed: initialArmed,
    };
  });

  const resolveMinMs =
    typeof opts.minMs === "function" ? opts.minMs(shown.value) : opts.minMs;
  const settleMs = opts.settleMs ?? 0;
  const nextArmed = opts.armed ?? (resolveMinMs > 0 || settleMs > 0);
  const immediateSwap =
    swapKey !== shown.key && resolveMinMs === 0 && settleMs === 0;

  const shownAtRef = useRef<number>(Date.now());
  const firstCandidateRef = useRef<{ key: string; at: number } | null>(null);
  const latestRef = useRef<{ value: T; line: string | undefined }>({
    value: face,
    line: opts.line,
  });

  if (immediateSwap) {
    setShown({
      key: swapKey,
      value: face,
      line: opts.line,
      armed: nextArmed,
    });
  }

  const pendingSwap = swapKey !== shown.key && !(resolveMinMs === 0 && settleMs === 0);

  useEffect(() => {
    if (!pendingSwap) {
      latestRef.current = { value: face, line: opts.line };
    }
  }, [pendingSwap, face, opts.line]);

  useEffect(() => {
    if (
      pendingSwap &&
      (shown.value !== latestRef.current.value || shown.line !== latestRef.current.line)
    ) {
      setShown((prev) =>
        Object.is(prev.value, latestRef.current.value) &&
        prev.line === latestRef.current.line
          ? prev
          : {
              ...prev,
              value: latestRef.current.value,
              line: latestRef.current.line,
            },
      );
    }
  }, [pendingSwap, shown.value, shown.line]);

  useEffect(() => {
    shownAtRef.current = Date.now();
  }, [shown.key]);

  useEffect(() => {
    if (pendingSwap) {
      if (firstCandidateRef.current?.key !== swapKey) {
        firstCandidateRef.current = { key: swapKey, at: Date.now() };
      }
    } else {
      firstCandidateRef.current = null;
    }
  }, [pendingSwap, swapKey]);

  const sameLine = opts.line !== undefined && opts.line === shown.line;
  const waitOnShown = shown.armed && !sameLine;

  useEffect(() => {
    if (!pendingSwap) return;
    const now = Date.now();
    const candidateAt = (firstCandidateRef.current?.at ?? now) + settleMs;
    const minReadyAt = waitOnShown ? shownAtRef.current + resolveMinMs : now;
    const targetAt = Math.max(candidateAt, minReadyAt);

    const commit = () => {
      shownAtRef.current = Date.now();
      setShown({
        key: swapKey,
        value: face,
        line: opts.line,
        armed: nextArmed,
      });
    };

    if (now >= targetAt) {
      commit();
      return;
    }
    const timer = setTimeout(commit, targetAt - now);
    return () => clearTimeout(timer);
  }, [pendingSwap, swapKey, face, opts.line, resolveMinMs, settleMs, waitOnShown, nextArmed]);

  return pendingSwap ? shown.value : face;
}

/**
 * Elapsed counter (`kX`): starts counting from earliest `startedAtIso` when active,
 * remains silent below `thresholdSec` (5s), and ticks once per second.
 */
export function useElapsedSeconds(
  active: boolean,
  startedAtIso?: string,
  thresholdSec = 5,
): number | undefined {
  const [seconds, setSeconds] = useState<number | undefined>(undefined);
  const originRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!active) {
      originRef.current = undefined;
      setSeconds(undefined);
      return;
    }
    const parsed = startedAtIso ? Date.parse(startedAtIso) : NaN;
    const now = Date.now();
    const safeOrigin = Number.isFinite(parsed)
      ? Math.min(parsed, now)
      : originRef.current ?? now;
    originRef.current = safeOrigin;

    const update = () => {
      const elapsed = Math.max(0, Math.floor((Date.now() - safeOrigin) / 1000));
      setSeconds(elapsed >= thresholdSec ? elapsed : undefined);
    };

    update();
    const timer = setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) {
        update();
      }
    }, 1000);
    const onVis = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        update();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVis);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVis);
      }
    };
  }, [active, startedAtIso, thresholdSec]);

  return active ? seconds : undefined;
}

/**
 * Focus restoration (`$2`): when closing an expanded TurnStatus while focus is
 * inside its panel, restore focus without scrolling back to the toggle button.
 */
export function useRestoreFocusOnClose(open: boolean) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const prevOpenRef = useRef(open);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!wasOpen || open) return;
    const root = rootRef.current;
    if (!root) return;
    const active = root.ownerDocument?.activeElement;
    if (!active) return;
    const panel = root.querySelector("[data-cds-row-panel]");
    if (panel && panel.contains(active)) {
      const toggle = root.querySelector<HTMLElement>("[data-cds-row-toggle]");
      toggle?.focus({ preventScroll: true });
    }
  }, [open]);

  return rootRef;
}

/* -------------------------------------------------------------------------- */
/*  Visual Primitives: Starburst, StatusMark, DisclosureCaret, RowLabel       */
/* -------------------------------------------------------------------------- */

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

/**
 * Animated leading mark (`am` + `vS`): visible during `pending` / `busy` / `blocked`,
 * shrinks & collapses smoothly over 400ms on settle (`done` / `failed`) so settled
 * rows align optically with prose without static starburst clutter.
 */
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

/**
 * Independent DisclosureCaret (`R5`): rotation is driven solely by its own `open`
 * prop (`-rotate-90` when closed, `0` when open) so nested accordions never leak.
 */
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

/**
 * Morphing single-cell label (`jK` + `H5`): cross-fades old label out (-3px, 60ms)
 * while entering new label (+3px -> 0, 150ms + 30ms delay) in the same grid cell.
 */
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

/* -------------------------------------------------------------------------- */
/*  Step Bodies & StepCard (Claude Desktop Cd / ma / Tw / $D / jV)            */
/* -------------------------------------------------------------------------- */

function ThinkingBody({
  entry,
}: {
  entry: Extract<WorkEntry, { kind: "thinking" }>;
}) {
  const entryDur = formatThoughtDuration(entry.durationMs);
  return (
    <div
      data-testid="thinking-block"
      className="text-[12.5px] leading-[1.65]"
      style={{ color: "var(--text-secondary)" }}
    >
      <div
        className="mb-1 flex items-center gap-1.5 text-[11px] font-medium"
        style={{ color: "var(--text-muted)" }}
      >
        {entry.streaming && (
          <span
            className="inline-block size-1.5 animate-pulse rounded-full"
            style={{ backgroundColor: "var(--claude)" }}
          />
        )}
        <span>
          {entry.streaming
            ? "思考中"
            : entryDur
              ? `思考过程 · ${entryDur}`
              : "思考过程"}
        </span>
      </div>
      <div className="max-h-[320px] overflow-y-auto whitespace-pre-wrap select-text">
        {entry.text}
      </div>
    </div>
  );
}

function ToolBody({ entry }: { entry: Extract<WorkEntry, { kind: "tool" }> }) {
  return (
    <div
      className="space-y-2 rounded-lg p-2.5 font-mono text-[11.5px] select-text"
      style={{
        backgroundColor: "var(--bg-code)",
        boxShadow: "inset 0 0 0 1px var(--border-hairline)",
      }}
    >
      <div>
        <div
          className="mb-1 font-sans text-[10.5px] font-medium"
          style={{ color: "var(--text-muted)" }}
        >
          输入参数
        </div>
        <pre
          className="max-h-44 overflow-auto whitespace-pre-wrap"
          style={{ color: "var(--text-secondary)" }}
        >
          {JSON.stringify(entry.input, null, 2)}
        </pre>
      </div>
      {entry.output !== undefined && (
        <div
          className="border-t pt-2"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div
            className="mb-1 font-sans text-[10.5px] font-medium"
            style={{ color: "var(--text-muted)" }}
          >
            返回结果
          </div>
          <pre
            className="max-h-56 overflow-auto whitespace-pre-wrap"
            style={{
              color: entry.isError ? "var(--danger)" : "var(--text-secondary)",
            }}
          >
            {entry.output}
          </pre>
        </div>
      )}
    </div>
  );
}

function resolveToolStepState(
  entry: Extract<WorkEntry, { kind: "tool" }>,
): StepStatusState {
  switch (entry.status) {
    case "running":
      return "busy";
    case "awaiting_approval":
      return "blocked";
    case "error":
      return "failed";
    case "denied":
      return "denied";
    case "done":
      return "done";
  }
}

function getStepOutcomeBadge(
  stepState: StepStatusState,
): { text: string; color: string } | null {
  switch (stepState) {
    case "blocked":
      return { text: "等待审批", color: "var(--warning)" };
    case "failed":
      return { text: "失败", color: "var(--danger)" };
    case "denied":
      return { text: "已拒绝", color: "var(--text-muted)" };
    case "stopped":
      return { text: "已中止", color: "var(--text-muted)" };
    case "busy":
    case "done":
      return null;
  }
}

function ToolStepRow({
  entry,
  sessionId,
}: {
  entry: Extract<WorkEntry, { kind: "tool" }>;
  sessionId: string;
}) {
  const [open, setOpen] = useExpansionOpen(`${sessionId}:step:${entry.id}`);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const rootRef = useRestoreFocusOnClose(open);
  const stepState = resolveToolStepState(entry);
  const { label, detail } = formatToolAction(entry.toolName, entry.input);
  const outcome = getStepOutcomeBadge(stepState);
  const errorPreview =
    stepState === "failed" && entry.output
      ? entry.output.split(/\r?\n/)[0].slice(0, 120)
      : undefined;

  return (
    <div
      ref={rootRef}
      data-cds="TurnStatusStep"
      data-state={stepState}
      data-open={open ? "" : undefined}
      data-closed={!open ? "" : undefined}
      className="min-w-0"
    >
      <button
        type="button"
        data-cds-row-toggle=""
        aria-expanded={open}
        data-expanded={open}
        onClick={() => setOpen(!open)}
        className="cds-row-line gap-2 text-[12.5px]"
      >
        <span
          className={cn(
            "shrink-0 font-medium",
            stepState === "busy" && "cds-shimmer-text",
          )}
          style={
            stepState === "busy" ? undefined : { color: "var(--text-primary)" }
          }
        >
          {label}
        </span>
        {detail && (
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            {detail}
          </span>
        )}
        {outcome && (
          <span
            className="ml-auto shrink-0 text-[11.5px]"
            style={{ color: outcome.color }}
          >
            {outcome.text}
          </span>
        )}
        <span className={cn("inline-flex shrink-0 items-center", !outcome && !detail && "ml-auto")}>
          <DisclosureCaret open={open} />
        </span>
      </button>

      {!open && errorPreview && (
        <div
          className="mt-1 truncate rounded-lg px-2 py-1 text-[11.5px]"
          style={{
            backgroundColor: "var(--bg-hover)",
            color: "var(--text-secondary)",
          }}
        >
          {errorPreview}
        </div>
      )}

      {(open || hasOpened) && (
        <div
          data-cds-row-panel=""
          data-open={open ? "true" : "false"}
          aria-hidden={!open}
          className="cds-row-panel"
        >
          <div>
            <div className="pt-2">
              <ToolBody entry={entry} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ThinkingStepRow({
  entry,
  sessionId,
}: {
  entry: Extract<WorkEntry, { kind: "thinking" }>;
  sessionId: string;
}) {
  const [open, setOpen] = useExpansionOpen(`${sessionId}:step:${entry.id}`);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const rootRef = useRestoreFocusOnClose(open);
  const stepState: StepStatusState = entry.streaming ? "busy" : "done";
  const summary = extractThinkingSummary(entry.text);
  const title = summary || (entry.streaming ? "思考中" : "思考过程");
  const dur = entry.streaming ? null : formatThoughtDuration(entry.durationMs);

  return (
    <div
      ref={rootRef}
      data-cds="TurnStatusStep"
      data-state={stepState}
      data-open={open ? "" : undefined}
      data-closed={!open ? "" : undefined}
      className="min-w-0"
    >
      <button
        type="button"
        data-cds-row-toggle=""
        aria-expanded={open}
        data-expanded={open}
        onClick={() => setOpen(!open)}
        className="cds-row-line gap-2 text-[12.5px]"
      >
        <span
          className={cn(
            "min-w-0 truncate font-medium",
            entry.streaming && "cds-shimmer-text",
          )}
          style={
            entry.streaming ? undefined : { color: "var(--text-secondary)" }
          }
        >
          {title}
        </span>
        {dur && (
          <span
            className="shrink-0 text-[11.5px] tabular-nums"
            style={{ color: "var(--text-muted)" }}
          >
            {dur}
          </span>
        )}
        <DisclosureCaret open={open} className="ml-auto" />
      </button>

      {(open || hasOpened) && (
        <div
          data-cds-row-panel=""
          data-open={open ? "true" : "false"}
          aria-hidden={!open}
          className="cds-row-panel"
        >
          <div>
            <div className="pt-2">
              <ThinkingBody entry={entry} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function hasSingleLineNoteOnly(text: string, summary: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || summary.endsWith("…")) return false;
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length <= 1;
}

function NoteStepRow({
  entry,
  sessionId,
}: {
  entry: Extract<WorkEntry, { kind: "text" }>;
  sessionId: string;
}) {
  const [open, setOpen] = useExpansionOpen(`${sessionId}:note:${entry.id}`);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const rootRef = useRestoreFocusOnClose(open);
  const summary = extractThinkingSummary(entry.text);
  if (!summary) return null;

  if (hasSingleLineNoteOnly(entry.text, summary)) {
    return (
      <div
        data-cds="TurnStatusStep"
        data-note="true"
        data-state="done"
        className="min-w-0"
      >
        <div className="cds-row-line gap-2 text-[12.5px]">
          <span
            className="min-w-0 truncate"
            style={{ color: "var(--text-secondary)" }}
          >
            {summary}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      data-cds="TurnStatusStep"
      data-note="true"
      data-state="done"
      data-open={open ? "" : undefined}
      data-closed={!open ? "" : undefined}
      className="min-w-0"
    >
      <button
        type="button"
        data-cds-row-toggle=""
        aria-expanded={open}
        data-expanded={open}
        onClick={() => setOpen(!open)}
        className="cds-row-line gap-2 text-[12.5px]"
      >
        <span
          className="min-w-0 truncate font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          {summary}
        </span>
        <DisclosureCaret open={open} className="ml-auto" />
      </button>

      {(open || hasOpened) && (
        <div
          data-cds-row-panel=""
          data-open={open ? "true" : "false"}
          aria-hidden={!open}
          className="cds-row-panel"
        >
          <div>
            <div className="pt-2">
              <div
                data-testid="note-block"
                className="max-h-[320px] overflow-y-auto whitespace-pre-wrap text-[12.5px] leading-[1.65] select-text"
                style={{ color: "var(--text-secondary)" }}
              >
                {entry.text}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StepCard({ items }: { items: Array<{ key: string; node: ReactNode }> }) {
  return (
    <div className="pt-2 pb-1">
      <div className="cds-step-card">
        {items.map((item, idx) => (
          <div
            key={item.key}
            className={cn(
              "min-w-0 px-3 py-2",
              idx > 0 && "cds-step-divider",
            )}
          >
            {item.node}
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  TurnStatusGroup & PendingTurnStatus (Claude Desktop O4 / UD / Qn / RM)    */
/* -------------------------------------------------------------------------- */

function truncateMeta(detail: string, max = 56): string {
  const collapsed = detail.trim().replace(/\s+/g, " ");
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max).trimEnd()}…`;
}

function computeLiveToolMeta(act: FormattedToolAction): string | undefined {
  if (act.fromDescription || !act.detail) return undefined;
  if (
    act.category === "read" ||
    act.category === "write" ||
    act.category === "edit" ||
    act.category === "web_fetch" ||
    act.category === "glob" ||
    act.category === "grep"
  ) {
    return undefined;
  }
  const meta = truncateMeta(act.detail, 56);
  return meta && !act.liveLabel.includes(meta) ? meta : undefined;
}

interface TurnFace {
  state: TurnStatusState;
  label: string;
  meta?: string;
  outcomeWord?: string;
  outcomeTone?: string;
  trailingBadge?: string;
}

export interface TurnStatusGroupProps {
  blockId: string;
  sessionId: string;
  entries: WorkEntry[];
  isTurnRunning: boolean;
  isLastBlock: boolean;
  pendingProseAfter?: boolean;
}

export function TurnStatusGroup({
  blockId,
  sessionId,
  entries,
  isTurnRunning,
  isLastBlock,
  pendingProseAfter = false,
}: TurnStatusGroupProps) {
  const scopeKey = `${sessionId}:${blockId}`;
  const [open, setOpen] = useExpansionOpen(scopeKey);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const rootRef = useRestoreFocusOnClose(open);

  const narratingHold = useTimedHold(
    Boolean(pendingProseAfter) && isTurnRunning,
    6000,
  );
  const segmentSettled = !isTurnRunning || (!isLastBlock && !pendingProseAfter);
  const awaitingTool = useMemo(
    () =>
      [...entries]
        .reverse()
        .find(
          (e): e is Extract<WorkEntry, { kind: "tool" }> =>
            e.kind === "tool" && e.status === "awaiting_approval",
        ),
    [entries],
  );
  const hasLiveEntry = entries.some(
    (e) =>
      (e.kind === "thinking" && e.streaming) ||
      (e.kind === "tool" && e.status === "running") ||
      (e.kind === "subagent" && e.status === "running"),
  );
  const hasFailed = entries.some(
    (e) =>
      (e.kind === "tool" && e.status === "error") ||
      (e.kind === "subagent" && e.status === "error"),
  );

  // Layer 1: Segment-level activity + 1200ms trailing hold (zS5) + 6000ms narrating hold (m_)
  const rawState: TurnStatusState = awaitingTool
    ? "blocked"
    : hasLiveEntry || !segmentSettled || narratingHold
      ? "busy"
      : hasFailed
        ? "failed"
        : "done";

  const heldBusy = useTrailingHold(
    rawState === "busy",
    segmentSettled || rawState === "blocked" ? null : 1200,
  );

  const liveState: TurnStatusState =
    rawState === "blocked"
      ? "blocked"
      : rawState === "busy" || heldBusy
        ? "busy"
        : rawState;

  const toolEntries = entries.filter(
    (e): e is Extract<WorkEntry, { kind: "tool" }> => e.kind === "tool",
  );
  const subagentEntries = entries.filter(
    (e): e is Extract<WorkEntry, { kind: "subagent" }> => e.kind === "subagent",
  );

  const isMergedSingleThinking =
    entries.length === 1 &&
    entries[0].kind === "thinking" &&
    Boolean(entries[0].text);
  const isMergedSingleTool = entries.length === 1 && entries[0].kind === "tool";

  const liveFace: TurnFace = useMemo(() => {
    if (liveState === "blocked" && awaitingTool) {
      const act = formatToolAction(awaitingTool.toolName, awaitingTool.input);
      return {
        state: "blocked",
        label: `等待审批 · ${act.label}`,
        meta: computeLiveToolMeta(act),
      };
    }
    if (liveState === "busy") {
      const runningTool = [...toolEntries]
        .reverse()
        .find((t) => t.status === "running");
      if (runningTool) {
        const act = formatToolAction(runningTool.toolName, runningTool.input);
        return {
          state: "busy",
          label: act.liveLabel,
          meta: computeLiveToolMeta(act),
        };
      }
      const runningSubs = subagentEntries.filter((s) => s.status === "running");
      const runningSub = runningSubs[runningSubs.length - 1];
      if (runningSub) {
        const latestStep = runningSub.steps?.[runningSub.steps.length - 1];
        const progress =
          latestStep?.summary?.trim() ||
          runningSub.progress[runningSub.progress.length - 1]?.trim();
        return {
          state: "busy",
          label:
            progress ||
            `正在调度子代理 · ${runningSub.role || runningSub.title}…`,
          trailingBadge:
            runningSubs.length > 1
              ? `${runningSubs.length} 个子代理`
              : undefined,
        };
      }
      const tailEntry = entries[entries.length - 1];
      const isStreamingThinkingAtTail =
        tailEntry?.kind === "thinking" && tailEntry.streaming;
      if (!isStreamingThinkingAtTail && toolEntries.length > 0) {
        const lastTool = toolEntries[toolEntries.length - 1];
        const act = formatToolAction(lastTool.toolName, lastTool.input);
        return {
          state: "busy",
          label: act.liveLabel,
          meta: computeLiveToolMeta(act),
        };
      }
      return {
        state: "busy",
        label: "正在思考…",
      };
    }

    const caption = formatSettledGroupCaption(entries);
    if (isMergedSingleTool && toolEntries[0]) {
      const single = toolEntries[0];
      const act = formatToolAction(single.toolName, single.input);
      const outcome = getStepOutcomeBadge(resolveToolStepState(single));
      return {
        state: liveState,
        label: caption,
        meta: act.detail,
        outcomeWord: outcome?.text,
        outcomeTone: outcome?.color,
      };
    }

    return {
      state: liveState,
      label: caption,
    };
  }, [
    liveState,
    awaitingTool,
    toolEntries,
    subagentEntries,
    entries,
    isMergedSingleTool,
  ]);

  const busyStepKeys = useMemo(() => {
    if (liveState !== "busy") return undefined;
    const keys: string[] = [];
    for (const e of entries) {
      if (
        (e.kind === "tool" && e.status === "running") ||
        (e.kind === "subagent" && e.status === "running")
      ) {
        keys.push(e.id);
      }
    }
    return keys.length > 0 ? keys.sort().join("\0") : undefined;
  }, [entries, liveState]);

  const faceSwapKey = `${liveFace.state}|${liveFace.label}|${liveFace.meta ?? ""}`;

  // Layer 2: Label dwell (SZ) - 2000ms for busy->busy swaps, 0ms for first tool or state exit
  const shownFace = useSettledFace(liveFace, faceSwapKey, {
    minMs: (prev) => {
      if (prev.state === "busy" && liveFace.state === "busy") {
        if (prev.label === "正在思考…" && busyStepKeys) {
          return 0;
        }
        return entries.length === 0 ? 650 : 2000;
      }
      return 0;
    },
    settleMs: 0,
    line: busyStepKeys,
    armed: liveFace.state === "busy",
  });

  const earliestStartedAt = useMemo(() => {
    let earliest: string | undefined;
    let earliestMs = Infinity;
    for (const e of entries) {
      const ts =
        e.kind === "thinking" || e.kind === "subagent"
          ? e.startedAt ?? e.timestamp
          : e.timestamp;
      const ms = Date.parse(ts);
      if (Number.isFinite(ms) && ms < earliestMs) {
        earliestMs = ms;
        earliest = ts;
      }
    }
    return earliest;
  }, [entries]);

  const elapsedSeconds = useElapsedSeconds(
    shownFace.state === "busy",
    earliestStartedAt,
    5,
  );

  const cardItems = useMemo(() => {
    if (isMergedSingleThinking && entries[0].kind === "thinking") {
      return [
        {
          key: entries[0].id,
          node: <ThinkingBody entry={entries[0]} />,
        },
      ];
    }
    if (isMergedSingleTool && entries[0].kind === "tool") {
      return [
        {
          key: entries[0].id,
          node: <ToolBody entry={entries[0]} />,
        },
      ];
    }

    const grouped: Array<
      | { kind: "thinking"; entry: Extract<WorkEntry, { kind: "thinking" }> }
      | { kind: "tool"; entry: Extract<WorkEntry, { kind: "tool" }> }
      | { kind: "note"; entry: Extract<WorkEntry, { kind: "text" }> }
      | { kind: "subagents"; entries: SubagentTimelineEntry[] }
    > = [];
    for (const item of entries) {
      if (item.kind === "thinking" && !item.text) continue;
      if (item.kind === "text" && !item.text.trim()) continue;
      if (item.kind === "subagent") {
        const prev = grouped[grouped.length - 1];
        if (prev && prev.kind === "subagents") {
          prev.entries.push(item);
        } else {
          grouped.push({ kind: "subagents", entries: [item] });
        }
      } else if (item.kind === "thinking") {
        grouped.push({ kind: "thinking", entry: item });
      } else if (item.kind === "text") {
        grouped.push({ kind: "note", entry: item });
      } else {
        grouped.push({ kind: "tool", entry: item });
      }
    }

    return grouped.map((g) => {
      if (g.kind === "thinking") {
        return {
          key: g.entry.id,
          node: <ThinkingStepRow entry={g.entry} sessionId={sessionId} />,
        };
      }
      if (g.kind === "note") {
        return {
          key: g.entry.id,
          node: <NoteStepRow entry={g.entry} sessionId={sessionId} />,
        };
      }
      if (g.kind === "tool") {
        return {
          key: g.entry.id,
          node: <ToolStepRow entry={g.entry} sessionId={sessionId} />,
        };
      }
      if (g.entries.length > 1) {
        return {
          key: `pg-${g.entries[0].id}`,
          node: <ParallelSubagentGroup entries={g.entries} />,
        };
      }
      return {
        key: g.entries[0].id,
        node: <SubagentTreeCard entry={g.entries[0]} />,
      };
    });
  }, [entries, isMergedSingleThinking, isMergedSingleTool, sessionId]);

  const canExpand = cardItems.length > 0;
  const isBusy = shownFace.state === "busy";
  const isBlocked = shownFace.state === "blocked";

  return (
    <div
      ref={rootRef}
      data-cds="TurnStatus"
      data-testid="turn-status-group"
      data-state={shownFace.state}
      data-open={open ? "" : undefined}
      data-closed={!open ? "" : undefined}
      className="my-1 min-w-0"
    >
      <button
        type="button"
        data-testid="turn-status-toggle"
        data-cds-row-toggle=""
        aria-expanded={canExpand ? open : undefined}
        data-expanded={open}
        disabled={!canExpand}
        onClick={() => canExpand && setOpen(!open)}
        className="cds-row-line w-auto max-w-full text-[13px]"
      >
        <StatusMark state={shownFace.state} />
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <RowLabel
            swapKey={`${shownFace.state}|${shownFace.label}|${shownFace.meta ?? ""}`}
            className="min-w-0"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  "truncate font-medium",
                  isBusy && "cds-shimmer-text",
                )}
                style={
                  isBlocked
                    ? { color: "var(--warning)" }
                    : isBusy
                      ? undefined
                      : { color: "var(--text-secondary)" }
                }
              >
                {shownFace.label}
              </span>
              {shownFace.meta && (
                <span
                  className="min-w-0 truncate font-mono text-[11.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {shownFace.meta}
                </span>
              )}
              {shownFace.outcomeWord && (
                <span
                  className="shrink-0 text-[12px]"
                  style={{ color: shownFace.outcomeTone }}
                >
                  {shownFace.outcomeWord}
                </span>
              )}
            </span>
          </RowLabel>
          {shownFace.trailingBadge && (
            <span
              className="shrink-0 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              {shownFace.trailingBadge}
            </span>
          )}
          <ElapsedCounter seconds={elapsedSeconds} />
          {canExpand && <DisclosureCaret open={open} />}
        </span>
      </button>

      {canExpand && (open || hasOpened) && (
        <div
          data-cds-row-panel=""
          data-open={open ? "true" : "false"}
          aria-hidden={!open}
          className="cds-row-panel"
        >
          <div>
            <StepCard items={cardItems} />
          </div>
        </div>
      )}
    </div>
  );
}

export function PendingTurnStatus({ startedAt }: { startedAt?: string }) {
  const elapsedSeconds = useElapsedSeconds(true, startedAt, 5);
  return (
    <div
      data-cds="TurnStatus"
      data-state="pending"
      data-pending-status=""
      data-testid="pending-thinking-indicator"
      className="my-1 min-w-0"
    >
      <div className="cds-row-line text-[13px]">
        <StatusMark state="pending" />
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className="cds-shimmer-text font-medium">正在思考…</span>
          <ElapsedCounter seconds={elapsedSeconds} />
        </span>
      </div>
    </div>
  );
}

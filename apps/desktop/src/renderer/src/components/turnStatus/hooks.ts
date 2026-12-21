import type { TimelineEntry } from "@navis/ipc-contract";
import { useEffect, useRef, useState } from "react";
import {
  formatToolAction,
  type ToolActionCategory,
} from "../../lib/modelConfig";
import { useAppStore } from "../../store/useAppStore";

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
  | "cancelled"
  | "done";

export function prefersReducedMotion(): boolean {
  const pref = useAppStore.getState().appSettings.reducedMotion;
  if (pref === "reduced") return true;
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)
  );
}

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
  memory: 3,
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
      return `调度了 ${effectiveCount} 个子智能体`;
    case "share":
      return `交付了 ${effectiveCount} 个文件`;
    case "skill":
      return `加载了 ${effectiveCount} 个技能`;
    case "schedule":
      return "管理了定时任务";
    case "memory":
      return "更新了记忆";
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
      (acc, b) => acc + (b.paths ? b.paths.size + b.pathless : b.count),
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

  const pendingSwap =
    swapKey !== shown.key && !(resolveMinMs === 0 && settleMs === 0);

  useEffect(() => {
    if (!pendingSwap) {
      latestRef.current = { value: face, line: opts.line };
    }
  }, [pendingSwap, face, opts.line]);

  useEffect(() => {
    if (
      pendingSwap &&
      (shown.value !== latestRef.current.value ||
        shown.line !== latestRef.current.line)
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
  }, [
    pendingSwap,
    swapKey,
    face,
    opts.line,
    resolveMinMs,
    settleMs,
    waitOnShown,
    nextArmed,
  ]);

  return pendingSwap ? shown.value : face;
}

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

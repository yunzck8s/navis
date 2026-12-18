import type { K8sWsLogEntry } from "@navis/ipc-contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  Braces,
  CaseSensitive,
  Check,
  Clock,
  Copy,
  Download,
  Filter,
  History,
  Pause,
  Play,
  Regex,
  Search,
  Sparkles,
  Trash2,
  WrapText,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { navisToast } from "../../lib/feedback/toast";
import { k8sWsClient } from "../../lib/k8sWsClient";
import { getNavisApi } from "../../lib/navisClient";
import { useK8sStore } from "../../store/useK8sStore";
import { Button, ConfirmDialog, IconButton } from "../ui";

export const MAX_LOG_LINES = 20_000;

export const TAIL_LINE_OPTIONS = [200, 500, 1000, 2000, 5000] as const;

export type SinceWindowOption = "all" | "5m" | "15m" | "1h" | "6h";

const SINCE_WINDOW_MS: Record<Exclude<SinceWindowOption, "all">, number> = {
  "5m": 5 * 60 * 1000,
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
};

export interface AnsiSegment {
  text: string;
  color?: string;
  bold?: boolean;
  dim?: boolean;
}

const ANSI_FG_COLORS: Record<number, string> = {
  30: "var(--text-muted)",
  31: "var(--danger)",
  32: "var(--success)",
  33: "var(--warning)",
  34: "var(--accent)",
  35: "var(--sem-reasoning)",
  36: "var(--accent-hover)",
  37: "var(--text-secondary)",
  90: "var(--text-muted)",
  91: "var(--danger)",
  92: "var(--success)",
  93: "var(--warning)",
  94: "var(--accent)",
  95: "var(--sem-reasoning)",
  96: "var(--accent-hover)",
  97: "var(--text-primary)",
};

/**
 * Parses ANSI SGR escape sequences into styled segments and strips unknown
 * CSI/OSC control sequences so raw escape codes never render in log lines.
 */
export function parseAnsiSegments(input: string): AnsiSegment[] {
  if (!input) return [];

  // Strip carriage returns without escaping newlines
  const normalized = input.replace(/\r/g, "");
  const segments: AnsiSegment[] = [];

  let color: string | undefined;
  let bold = false;
  let dim = false;
  let textStart = 0;
  let i = 0;

  const pushText = (end: number) => {
    if (end <= textStart) return;
    const text = normalized.slice(textStart, end);
    const prev = segments[segments.length - 1];
    if (
      prev &&
      prev.color === color &&
      Boolean(prev.bold) === bold &&
      Boolean(prev.dim) === dim
    ) {
      prev.text += text;
    } else {
      const seg: AnsiSegment = { text };
      if (color) seg.color = color;
      if (bold) seg.bold = true;
      if (dim) seg.dim = true;
      segments.push(seg);
    }
  };

  while (i < normalized.length) {
    if (normalized.charCodeAt(i) !== 0x1b) {
      i += 1;
      continue;
    }

    pushText(i);
    const nextChar = normalized[i + 1];

    if (nextChar === "[") {
      // CSI sequence: ESC [ <params> <intermediate> <final>
      let j = i + 2;
      while (j < normalized.length) {
        const code = normalized.charCodeAt(j);
        if (code >= 0x40 && code <= 0x7e) {
          break;
        }
        j += 1;
      }

      if (j < normalized.length && normalized[j] === "m") {
        const rawParams = normalized.slice(i + 2, j);
        const codes = rawParams === "" ? [0] : rawParams.split(";").map((p) => Number.parseInt(p || "0", 10));
        for (const code of codes) {
          if (!Number.isFinite(code) || code === 0) {
            color = undefined;
            bold = false;
            dim = false;
          } else if (code === 1) {
            bold = true;
          } else if (code === 2) {
            dim = true;
          } else if (code === 22) {
            bold = false;
            dim = false;
          } else if (code === 39) {
            color = undefined;
          } else if (ANSI_FG_COLORS[code]) {
            color = ANSI_FG_COLORS[code];
          }
        }
        i = j + 1;
      } else {
        // Strip non-SGR or unterminated CSI sequence
        i = j < normalized.length ? j + 1 : normalized.length;
      }
    } else if (nextChar === "]") {
      // OSC sequence: ESC ] ... (BEL | ESC \)
      let j = i + 2;
      while (j < normalized.length) {
        if (normalized.charCodeAt(j) === 0x07) {
          j += 1;
          break;
        }
        if (normalized.charCodeAt(j) === 0x1b && normalized[j + 1] === "\\") {
          j += 2;
          break;
        }
        j += 1;
      }
      i = j;
    } else if (nextChar !== undefined) {
      // Other 2-byte ESC sequence
      i += 2;
    } else {
      i += 1;
    }

    textStart = i;
  }

  pushText(normalized.length);
  return segments;
}

export function stripAnsiCodes(input: string): string {
  if (!input.includes("\x1b") && !input.includes("\r")) return input;
  return parseAnsiSegments(input)
    .map((s) => s.text)
    .join("");
}

export type JsonLogLevelTone = "danger" | "warning" | "info" | "muted";

export interface JsonLogInfo {
  parsed: Record<string, unknown>;
  levelLabel: string | null;
  levelTone: JsonLogLevelTone | null;
}

const LEVEL_TONE_STYLES: Record<JsonLogLevelTone, { bg: string; fg: string }> = {
  danger: { bg: "var(--sem-danger-soft)", fg: "var(--sem-danger)" },
  warning: { bg: "var(--sem-warning-soft)", fg: "var(--sem-warning)" },
  info: { bg: "var(--sem-info-soft)", fg: "var(--sem-info)" },
  muted: { bg: "var(--bg-hover)", fg: "var(--ink-tertiary)" },
};

function classifyLogLevel(rawLevel: unknown): {
  label: string;
  tone: JsonLogLevelTone;
} | null {
  if (typeof rawLevel !== "string") return null;
  const upper = rawLevel.trim().toUpperCase();
  if (!upper) return null;
  if (
    upper === "ERROR" ||
    upper === "ERR" ||
    upper === "FATAL" ||
    upper === "PANIC" ||
    upper === "CRITICAL" ||
    upper === "CRIT" ||
    upper === "EMERG" ||
    upper === "ALERT"
  ) {
    return { label: upper, tone: "danger" };
  }
  if (upper === "WARN" || upper === "WARNING") {
    return { label: upper, tone: "warning" };
  }
  if (upper === "INFO" || upper === "INFORMATION" || upper === "NOTICE") {
    return { label: upper, tone: "info" };
  }
  if (upper === "DEBUG" || upper === "TRACE" || upper === "VERBOSE") {
    return { label: upper, tone: "muted" };
  }
  return null;
}

export function parseJsonLogLine(plainLine: string): JsonLogInfo | null {
  const trimmed = plainLine.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const rawLevel =
      obj.level ??
      obj.severity ??
      obj.lvl ??
      obj.LEVEL ??
      obj.SEVERITY ??
      (obj.log && typeof obj.log === "object"
        ? (obj.log as Record<string, unknown>).level
        : undefined);
    const classified = classifyLogLevel(rawLevel);
    return {
      parsed: obj,
      levelLabel: classified?.label ?? null,
      levelTone: classified?.tone ?? null,
    };
  } catch {
    return null;
  }
}

export interface IndexedLogEntry extends K8sWsLogEntry {
  seq: number;
}

interface ContainerBadgeToken {
  bg: string;
  fg: string;
}

const CONTAINER_BADGE_TOKENS: readonly ContainerBadgeToken[] = [
  { bg: "var(--accent-soft)", fg: "var(--accent)" },
  { bg: "var(--sem-success-soft)", fg: "var(--sem-success)" },
  { bg: "var(--sem-warning-soft)", fg: "var(--sem-warning)" },
  { bg: "var(--sem-info-soft)", fg: "var(--sem-info)" },
  { bg: "var(--bg-hover)", fg: "var(--ink-secondary)" },
];

function getContainerToken(
  container: string,
  allContainers: string[],
): ContainerBadgeToken {
  const idx = allContainers.indexOf(container);
  if (idx >= 0) {
    return CONTAINER_BADGE_TOKENS[idx % CONTAINER_BADGE_TOKENS.length];
  }
  let hash = 0;
  for (let i = 0; i < container.length; i++) {
    hash = (hash * 31 + container.charCodeAt(i)) | 0;
  }
  return CONTAINER_BADGE_TOKENS[
    Math.abs(hash) % CONTAINER_BADGE_TOKENS.length
  ];
}

/**
 * Merges incoming log entries into an existing sorted list, ordering by `tsMs`
 * (with `seq` tie-breaker) and capping total entries to `maxLines` (ring buffer).
 */
export function mergeSortedLogRingBuffer(
  existing: IndexedLogEntry[],
  incoming: K8sWsLogEntry[],
  nextSeqRef: { current: number },
  maxLines = MAX_LOG_LINES,
): IndexedLogEntry[] {
  if (incoming.length === 0) return existing;

  const indexedIncoming: IndexedLogEntry[] = incoming.map((e) => ({
    ...e,
    seq: nextSeqRef.current++,
  }));

  const combined =
    existing.length === 0
      ? indexedIncoming
      : [...existing, ...indexedIncoming];

  // Fast path if already monotonically non-decreasing in tsMs
  let needsSort = false;
  if (existing.length > 0) {
    const lastExistingTs = existing[existing.length - 1].tsMs;
    if (indexedIncoming[0].tsMs < lastExistingTs) {
      needsSort = true;
    }
  }
  if (!needsSort) {
    for (let i = 1; i < indexedIncoming.length; i++) {
      if (indexedIncoming[i].tsMs < indexedIncoming[i - 1].tsMs) {
        needsSort = true;
        break;
      }
    }
  }

  if (needsSort) {
    combined.sort((a, b) => (a.tsMs !== b.tsMs ? a.tsMs - b.tsMs : a.seq - b.seq));
  }

  if (combined.length > maxLines) {
    return combined.slice(combined.length - maxLines);
  }
  return combined;
}

function formatLogTs(tsMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return "";
  try {
    return new Date(tsMs).toISOString();
  } catch {
    return "";
  }
}

export interface PodLogsTabProps {
  tabId: string;
  clusterId: string;
  namespace: string;
  pod: string;
  containers?: string[];
  initialContainer?: string;
  onDiagnose?: (snippet: string) => void;
}

export function PodLogsTab({
  clusterId,
  namespace,
  pod,
  containers: propContainers,
  initialContainer,
  onDiagnose,
}: PodLogsTabProps) {
  const [discoveredContainers, setDiscoveredContainers] = useState<string[]>(
    propContainers && propContainers.length > 0
      ? propContainers
      : initialContainer
        ? [initialContainer]
        : [],
  );
  const [selectedContainers, setSelectedContainers] = useState<string[]>(
    propContainers && propContainers.length > 0
      ? initialContainer
        ? [initialContainer]
        : propContainers
      : initialContainer
        ? [initialContainer]
        : [],
  );

  const [previous, setPrevious] = useState(false);
  const [timestamps, setTimestamps] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [follow, setFollow] = useState(true);
  const [tailLines, setTailLines] = useState<number>(1000);
  const [sinceWindow, setSinceWindow] = useState<SinceWindowOption>("all");
  const [jsonPretty, setJsonPretty] = useState(false);
  const [filterOnly, setFilterOnly] = useState(false);

  const [entries, setEntries] = useState<IndexedLogEntry[]>([]);
  const [selectedSeqs, setSelectedSeqs] = useState<Set<number>>(new Set());
  const [copiedLines, setCopiedLines] = useState(false);
  const [droppedCount, setDroppedCount] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  // Search state
  const [searchQuery, setSearchQuery] = useState("");
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchCase, setSearchCase] = useState(false);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  const seqRef = useRef(1);
  const lastSelectedIdxRef = useRef<number | null>(null);
  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Discover container list from Pod spec if not provided via props
  useEffect(() => {
    if (propContainers && propContainers.length > 0) {
      setDiscoveredContainers(propContainers);
      setSelectedContainers((prev) =>
        prev.length > 0 ? prev : initialContainer ? [initialContainer] : propContainers,
      );
      return;
    }
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.getResource) return;

    let cancelled = false;
    void k8sApi
      .getResource({
        clusterId,
        gvr: "v1/pods",
        name: pod,
        namespace,
      })
      .then((item) => {
        if (cancelled || !item?.raw) return;
        const spec = (item.raw as { spec?: Record<string, unknown> }).spec;
        const regular = Array.isArray(spec?.containers)
          ? spec.containers
              .map((c) => (c as { name?: string })?.name)
              .filter((n): n is string => Boolean(n))
          : [];
        const init = Array.isArray(spec?.initContainers)
          ? spec.initContainers
              .map((c) => (c as { name?: string })?.name)
              .filter((n): n is string => Boolean(n))
          : [];
        const all = [...regular, ...init];
        if (all.length > 0) {
          setDiscoveredContainers(all);
          setSelectedContainers((prev) =>
            prev.length > 0 ? prev : initialContainer ? [initialContainer] : regular.length > 0 ? regular : all,
          );
        }
      })
      .catch(() => {
        // ignore discovery error; empty containers subscribes default container
      });
    return () => {
      cancelled = true;
    };
  }, [clusterId, namespace, pod, propContainers, initialContainer]);

  // Subscribe to pod logs via k8sWsClient
  useEffect(() => {
    setEntries([]);
    setSelectedSeqs(new Set());
    lastSelectedIdxRef.current = null;
    setDroppedCount(0);
    setStreamError(null);
    seqRef.current = 1;

    const sub = k8sWsClient.subscribeLogs(
      {
        clusterId,
        namespace,
        pod,
        containers: selectedContainers,
        follow,
        previous,
        tailLines,
      },
      {
        onChunk: (chunk) => {
          setEntries((prev) =>
            mergeSortedLogRingBuffer(prev, chunk, seqRef, MAX_LOG_LINES),
          );
        },
        onBackpressure: (dropped) => {
          setDroppedCount((c) => c + dropped);
        },
        onError: (code, msg) => {
          setStreamError(`${code}: ${msg}`);
        },
      },
    );

    return () => {
      sub.unsubscribe();
    };
  }, [clusterId, namespace, pod, selectedContainers, follow, previous, tailLines]);

  // Compile search matcher
  const searchMatcher = useMemo<{
    regex: RegExp | null;
    error: string | null;
  }>(() => {
    const q = searchQuery.trim();
    if (!q) return { regex: null, error: null };
    try {
      const flags = searchCase ? "g" : "gi";
      if (searchRegex) {
        return { regex: new RegExp(q, flags), error: null };
      }
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return { regex: new RegExp(escaped, flags), error: null };
    } catch (err) {
      return {
        regex: null,
        error: err instanceof Error ? err.message : "无效正则表达式",
      };
    }
  }, [searchQuery, searchRegex, searchCase]);

  const timeFilteredEntries = useMemo(() => {
    if (sinceWindow === "all") return entries;
    const cutoffMs = Date.now() - SINCE_WINDOW_MS[sinceWindow];
    return entries.filter((e) => e.tsMs <= 0 || e.tsMs >= cutoffMs);
  }, [entries, sinceWindow]);

  const displayedEntries = useMemo(() => {
    if (!filterOnly || !searchMatcher.regex) return timeFilteredEntries;
    const re = searchMatcher.regex;
    return timeFilteredEntries.filter((e) => {
      re.lastIndex = 0;
      return re.test(stripAnsiCodes(e.line));
    });
  }, [timeFilteredEntries, filterOnly, searchMatcher.regex]);

  const matchIndices = useMemo(() => {
    if (!searchMatcher.regex) return [] as number[];
    const re = searchMatcher.regex;
    const indices: number[] = [];
    for (let i = 0; i < displayedEntries.length; i++) {
      re.lastIndex = 0;
      if (re.test(stripAnsiCodes(displayedEntries[i].line))) {
        indices.push(i);
      }
    }
    return indices;
  }, [displayedEntries, searchMatcher.regex]);

  const matchIndexSet = useMemo(() => new Set(matchIndices), [matchIndices]);

  useEffect(() => {
    if (matchIndices.length === 0) {
      setActiveMatchIdx(0);
    } else if (activeMatchIdx >= matchIndices.length) {
      setActiveMatchIdx(0);
    }
  }, [matchIndices.length, activeMatchIdx]);

  const virtualizer = useVirtualizer({
    count: displayedEntries.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 20,
    overscan: 20,
  });

  // Only re-measure virtual rows when layout mode (`jsonPretty` / `wrap`) changes —
  // NEVER on every appended log line/chunk so streaming 10,000+ lines stays flat O(1).
  const prevLayoutModeRef = useRef({ jsonPretty, wrap });
  useEffect(() => {
    if (
      prevLayoutModeRef.current.jsonPretty === jsonPretty &&
      prevLayoutModeRef.current.wrap === wrap
    ) {
      return;
    }
    prevLayoutModeRef.current = { jsonPretty, wrap };
    virtualizer.measure();
  }, [jsonPretty, wrap, virtualizer]);

  // Re-measure wrapped lines only when viewport width actually resizes (rAF-throttled)
  useEffect(() => {
    if (!wrap) return;
    const el = scrollParentRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastWidth = el.clientWidth;
    let rafId: number | null = null;
    const observer = new ResizeObserver(() => {
      const nextWidth = el.clientWidth;
      if (nextWidth === lastWidth) return;
      lastWidth = nextWidth;
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        virtualizer.measure();
      });
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [wrap, virtualizer]);

  // Auto-follow bottom when new lines arrive, batched via rAF to avoid scroll thrashing
  useEffect(() => {
    if (!follow || displayedEntries.length === 0) return;
    const targetIdx = displayedEntries.length - 1;
    const rafId = requestAnimationFrame(() => {
      virtualizer.scrollToIndex(targetIdx, { align: "end" });
    });
    return () => cancelAnimationFrame(rafId);
  }, [displayedEntries.length, follow, virtualizer]);

  const jumpToMatch = useCallback(
    (delta: number) => {
      if (matchIndices.length === 0) return;
      const next =
        (activeMatchIdx + delta + matchIndices.length) % matchIndices.length;
      setActiveMatchIdx(next);
      setFollow(false);
      virtualizer.scrollToIndex(matchIndices[next], { align: "center" });
    },
    [matchIndices, activeMatchIdx, virtualizer],
  );

  const toggleContainer = (name: string) => {
    setSelectedContainers((prev) => {
      if (prev.includes(name)) {
        if (prev.length === 1) return prev; // Keep at least 1 container
        return prev.filter((c) => c !== name);
      }
      return [...prev, name];
    });
  };

  const handleDownloadLogs = () => {
    const text = displayedEntries
      .map((e) => formatLogEntry(e))
      .join("\n");
    const filename = `${namespace}-${pod}${previous ? "-previous" : ""}.log`;
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    navisToast.success("已导出 Pod 日志", {
      id: `k8s:logs:export:${namespace}:${pod}`,
      description: `${namespace}/${pod} · 共导出 ${displayedEntries.length.toLocaleString()} 行日志`,
    });
  };

  const formatLogEntry = (e: IndexedLogEntry): string => {
    const ts = timestamps && e.tsMs ? `${formatLogTs(e.tsMs)} ` : "";
    const c = e.container ? `[${e.container}] ` : "";
    return `${ts}${c}${stripAnsiCodes(e.line)}`;
  };

  const handleCopySelectedLines = async () => {
    if (selectedSeqs.size === 0) return;
    const selectedEntries = entries.filter((e) => selectedSeqs.has(e.seq));
    if (selectedEntries.length === 0) return;
    const text = selectedEntries.map(formatLogEntry).join("\n");
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // ignore clipboard restrictions in headless tests
    }
    setCopiedLines(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedLines(false);
    }, 1400);
    navisToast.micro(`已复制 ${selectedEntries.length} 行日志`, {
      id: `k8s:logs:copy:${namespace}:${pod}`,
      description: `${namespace}/${pod}`,
    });
  };

  const handleSelectLogLine = (
    idx: number,
    seq: number,
    e: React.MouseEvent,
  ) => {
    // Allow drag-to-select text in the log viewport without toggling line selection
    const winSel = window.getSelection()?.toString() ?? "";
    if (winSel.trim().length > 0) return;

    if (e.shiftKey && lastSelectedIdxRef.current !== null) {
      const start = Math.min(lastSelectedIdxRef.current, idx);
      const end = Math.max(lastSelectedIdxRef.current, idx);
      setSelectedSeqs((prev) => {
        const next = new Set(prev);
        for (let i = start; i <= end; i++) {
          const item = displayedEntries[i];
          if (item) next.add(item.seq);
        }
        return next;
      });
      return;
    }

    lastSelectedIdxRef.current = idx;
    setSelectedSeqs((prev) => {
      const next = new Set(prev);
      if (next.has(seq)) {
        next.delete(seq);
      } else {
        next.add(seq);
      }
      return next;
    });
  };

  const handleDiagnose = async () => {
    let snippet = "";

    if (selectedSeqs.size > 0) {
      snippet = entries
        .filter((e) => selectedSeqs.has(e.seq))
        .map(formatLogEntry)
        .join("\n");
    } else {
      const sel = window.getSelection();
      const selText = sel?.toString().trim() ?? "";
      const rootEl = scrollParentRef.current;
      const selectionInsideViewport =
        selText.length > 0 &&
        rootEl &&
        sel?.anchorNode &&
        rootEl.contains(sel.anchorNode);

      if (selectionInsideViewport) {
        snippet = selText;
      } else {
        const errorPattern =
          /\b(error|err|fatal|panic|exception|fail(?:ed|ure)?|crash(?:ed)?|oom|killed|refused|timeout)\b/i;
        const errorEntries = entries.filter((e) => errorPattern.test(e.line));
        const fallbackEntries =
          errorEntries.length > 0
            ? errorEntries.slice(-200)
            : entries.slice(-200);
        snippet = fallbackEntries.map(formatLogEntry).join("\n");
      }
    }

    if (onDiagnose) {
      onDiagnose(snippet);
      return;
    }

    setDiagnosing(true);
    try {
      await useK8sStore.getState().sendToCoworkDiagnosis({
        clusterId,
        gvr: "v1/pods",
        kind: "Pod",
        name: pod,
        namespace,
        container:
          selectedContainers.length === 1 ? selectedContainers[0] : undefined,
        logSnippet: snippet,
      });
    } finally {
      setDiagnosing(false);
    }
  };

  const showContainerBadges =
    selectedContainers.length > 1 || discoveredContainers.length > 1;
  const activeMatchLineIdx =
    matchIndices.length > 0 ? matchIndices[activeMatchIdx] : -1;

  return (
    <div
      className="flex h-full flex-col"
      style={{ backgroundColor: "var(--bg-code)" }}
    >
      {/* Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <span
            className="font-medium"
            style={{ color: "var(--text-primary)" }}
          >
            {namespace}/{pod}
          </span>

          {/* Container multi-picker */}
          {discoveredContainers.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {discoveredContainers.map((c) => {
                const selected = selectedContainers.includes(c);
                const token = getContainerToken(c, discoveredContainers);
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() => toggleContainer(c)}
                    className="flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium transition-opacity"
                    style={{
                      borderColor: selected ? token.fg : "var(--border-subtle)",
                      backgroundColor: selected ? token.bg : "transparent",
                      color: selected ? token.fg : "var(--text-muted)",
                      opacity: selected ? 1 : 0.65,
                    }}
                  >
                    <span
                      className="size-1.5 rounded-full"
                      style={{ backgroundColor: token.fg }}
                    />
                    <span>{c}</span>
                  </button>
                );
              })}
            </div>
          )}

          <span
            className="rounded px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-muted)",
            }}
          >
            {displayedEntries.length !== entries.length
              ? `${displayedEntries.length.toLocaleString()} / ${entries.length.toLocaleString()}`
              : `${entries.length.toLocaleString()} / ${MAX_LOG_LINES.toLocaleString()}`}
          </span>

          <label className="flex items-center gap-1 text-[10.5px]" style={{ color: "var(--text-muted)" }}>
            <span>Tail</span>
            <select
              aria-label="Tail 行数"
              value={tailLines}
              onChange={(e) => setTailLines(Number(e.target.value))}
              className="rounded border px-1.5 py-0.5 font-mono text-[10.5px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              {TAIL_LINE_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1 text-[10.5px]" style={{ color: "var(--text-muted)" }}>
            <span>Since</span>
            <select
              aria-label="时间范围"
              value={sinceWindow}
              onChange={(e) => setSinceWindow(e.target.value as SinceWindowOption)}
              className="rounded border px-1.5 py-0.5 font-mono text-[10.5px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <option value="all">全部</option>
              <option value="5m">5m</option>
              <option value="15m">15m</option>
              <option value="1h">1h</option>
              <option value="6h">6h</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Search box */}
          <div className="flex items-center gap-1">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    jumpToMatch(e.shiftKey ? -1 : 1);
                  }
                }}
                placeholder="搜索日志…"
                className="w-40 rounded border py-0.5 pr-2 pl-6 font-mono text-[11px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: searchMatcher.error
                    ? "var(--danger)"
                    : "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
            </div>

            <button
              type="button"
              onClick={() => setSearchRegex((v) => !v)}
              data-active={searchRegex}
              className="cds-ghost-btn flex size-6 items-center justify-center rounded border"
              style={{ borderColor: "var(--border-subtle)" }}
              title="正则表达式"
              aria-label="正则表达式"
            >
              <Regex className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => setSearchCase((v) => !v)}
              data-active={searchCase}
              className="cds-ghost-btn flex size-6 items-center justify-center rounded border"
              style={{ borderColor: "var(--border-subtle)" }}
              title="区分大小写"
              aria-label="区分大小写"
            >
              <CaseSensitive className="size-3" />
            </button>

            <button
              type="button"
              onClick={() => setFilterOnly((v) => !v)}
              data-active={filterOnly}
              aria-pressed={filterOnly}
              className="cds-ghost-btn flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]"
              style={{ borderColor: "var(--border-subtle)" }}
              title="仅显示匹配搜索条件的行"
            >
              <Filter className="size-3" />
              <span>仅看匹配</span>
            </button>

            {searchQuery.trim() && (
              <>
                <span
                  className="font-mono text-[10.5px] tabular-nums"
                  style={{ color: "var(--text-muted)" }}
                >
                  {matchIndices.length > 0
                    ? `${activeMatchIdx + 1}/${matchIndices.length}`
                    : "0/0"}
                </span>
                <button
                  type="button"
                  onClick={() => jumpToMatch(-1)}
                  className="cds-ghost-btn flex size-5 items-center justify-center rounded"
                  aria-label="上一个匹配"
                >
                  <ArrowUp className="size-3" />
                </button>
                <button
                  type="button"
                  onClick={() => jumpToMatch(1)}
                  className="cds-ghost-btn flex size-5 items-center justify-center rounded"
                  aria-label="下一个匹配"
                >
                  <ArrowDown className="size-3" />
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => setJsonPretty((v) => !v)}
            data-active={jsonPretty}
            aria-pressed={jsonPretty}
            className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
            title="自动格式化 JSON 日志行"
          >
            <Braces className="size-3" />
            <span>JSON</span>
          </button>

          <button
            type="button"
            onClick={() => setPrevious((v) => !v)}
            data-active={previous}
            className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <History className="size-3" />
            <span>Previous</span>
          </button>

          <button
            type="button"
            onClick={() => setTimestamps((v) => !v)}
            data-active={timestamps}
            className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <Clock className="size-3" />
            <span>Timestamps</span>
          </button>

          <button
            type="button"
            onClick={() => setWrap((v) => !v)}
            data-active={wrap}
            className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <WrapText className="size-3" />
            <span>Wrap</span>
          </button>

          <button
            type="button"
            onClick={() => setFollow((v) => !v)}
            data-active={follow}
            className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            {follow ? (
              <Pause className="size-3" />
            ) : (
              <Play className="size-3" />
            )}
            <span>Follow</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadLogs}
            disabled={entries.length === 0}
            className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] disabled:opacity-40"
            style={{ borderColor: "var(--border-subtle)" }}
            title="导出本地日志文件"
          >
            <Download className="size-3" />
            <span>导出</span>
          </button>

          <IconButton
            size="xs"
            variant="ghost"
            disabled={entries.length === 0}
            onClick={() => setClearConfirmOpen(true)}
            title="清空日志缓冲"
            aria-label="清空日志缓冲"
            icon={<Trash2 className="size-3" />}
          />

          {selectedSeqs.size > 0 && (
            <>
              <button
                type="button"
                onClick={() => void handleCopySelectedLines()}
                className="cds-ghost-btn flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] transition-colors"
                style={{
                  borderColor: copiedLines
                    ? "var(--success)"
                    : "var(--border-subtle)",
                  color: copiedLines
                    ? "var(--success)"
                    : "var(--text-primary)",
                }}
                title="复制已选日志行"
              >
                {copiedLines ? (
                  <Check className="size-3" style={{ color: "var(--success)" }} />
                ) : (
                  <Copy className="size-3" />
                )}
                <span>{copiedLines ? "已复制" : `复制 (${selectedSeqs.size})`}</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedSeqs(new Set())}
                className="cds-ghost-btn flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px]"
                style={{
                  borderColor: "var(--accent)",
                  color: "var(--accent)",
                }}
                title="清除已选日志行"
              >
                <span>已选 {selectedSeqs.size} 行</span>
                <X className="size-3" />
              </button>
            </>
          )}

          <Button
            variant="ai"
            size="xs"
            loading={diagnosing}
            onClick={() => void handleDiagnose()}
            leftIcon={<Sparkles className="size-3" />}
          >
            {selectedSeqs.size > 0
              ? `AI 诊断 (${selectedSeqs.size})`
              : "AI 诊断"}
          </Button>
        </div>
      </div>

      {(streamError || droppedCount > 0 || searchMatcher.error) && (
        <div
          className="flex flex-wrap items-center gap-3 border-b px-3 py-1 text-[11px]"
          style={{
            backgroundColor: "var(--warning-soft)",
            borderColor: "var(--border-subtle)",
            color: "var(--warning)",
          }}
        >
          {streamError && (
            <span style={{ color: "var(--danger)" }}>{streamError}</span>
          )}
          {searchMatcher.error && (
            <span style={{ color: "var(--danger)" }}>
              正则错误: {searchMatcher.error}
            </span>
          )}
          {droppedCount > 0 && (
            <span>日志流触发背压保护，已丢弃 {droppedCount} 条旧日志</span>
          )}
        </div>
      )}

      {/* Virtualized Log Stream */}
      <div
        ref={scrollParentRef}
        onWheel={(e) => {
          if (e.deltaY < 0 && follow) {
            setFollow(false);
          }
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          const nearBottom =
            el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          if (!nearBottom && follow) {
            setFollow(false);
          }
        }}
        style={{
          fontVariantLigatures: "none",
          fontFeatureSettings: '"liga" 0, "calt" 0',
        }}
        className="min-h-0 flex-1 overflow-auto font-mono text-[11.5px] leading-[20px] select-text"
      >
        {displayedEntries.length === 0 ? (
          <div
            className="flex h-full items-center justify-center text-[12px]"
            style={{ color: "var(--text-muted)" }}
          >
            {entries.length === 0
              ? "等待 Pod 日志输出…"
              : "当前过滤条件下无匹配日志"}
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((vItem) => {
              const entry = displayedEntries[vItem.index];
              const isMatch =
                searchMatcher.regex !== null && matchIndexSet.has(vItem.index);
              const isActiveMatch = vItem.index === activeMatchLineIdx;
              const isSelectedLine = selectedSeqs.has(entry.seq);
              const badgeToken = getContainerToken(
                entry.container,
                discoveredContainers.length > 0
                  ? discoveredContainers
                  : selectedContainers,
              );
              const ansiSegments = parseAnsiSegments(entry.line);
              const plainLine = ansiSegments.map((s) => s.text).join("");
              const jsonInfo = parseJsonLogLine(plainLine);
              const isPrettyJsonRow = Boolean(jsonPretty && jsonInfo);
              const isDynamicHeight = wrap || isPrettyJsonRow;
              const levelStyle =
                jsonInfo?.levelTone ? LEVEL_TONE_STYLES[jsonInfo.levelTone] : null;

              return (
                <div
                  key={entry.seq}
                  data-index={vItem.index}
                  data-selected={isSelectedLine ? "true" : undefined}
                  ref={isDynamicHeight ? virtualizer.measureElement : undefined}
                  onClick={(e) => handleSelectLogLine(vItem.index, entry.seq, e)}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vItem.start}px)`,
                    backgroundColor: isSelectedLine
                      ? "var(--accent-soft)"
                      : isActiveMatch
                        ? "var(--warning-soft)"
                        : isMatch
                          ? "var(--accent-soft)"
                          : undefined,
                    borderLeft: isSelectedLine
                      ? "2px solid var(--accent)"
                      : "2px solid transparent",
                  }}
                  className={
                    isDynamicHeight
                      ? "flex cursor-pointer items-start gap-2 px-3 py-0.5 break-all whitespace-pre-wrap"
                      : "flex h-[20px] cursor-pointer items-center gap-2 px-3 whitespace-pre"
                  }
                >
                  {timestamps && entry.tsMs > 0 && (
                    <span
                      className="shrink-0 tabular-nums select-none"
                      style={{
                        color: "var(--text-muted)",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {formatLogTs(entry.tsMs)}
                    </span>
                  )}
                  {showContainerBadges && entry.container && (
                    <span
                      className="shrink-0 rounded px-1.5 text-[10px] font-medium"
                      style={{
                        backgroundColor: badgeToken.bg,
                        color: badgeToken.fg,
                      }}
                    >
                      {entry.container}
                    </span>
                  )}
                  {jsonInfo?.levelLabel && levelStyle && (
                    <span
                      className="shrink-0 rounded px-1 text-[9.5px] font-semibold tracking-wide"
                      style={{
                        backgroundColor: levelStyle.bg,
                        color: levelStyle.fg,
                      }}
                    >
                      {jsonInfo.levelLabel}
                    </span>
                  )}
                  {isPrettyJsonRow && jsonInfo ? (
                    <pre
                      className="m-0 font-mono text-[11px] leading-[17px] whitespace-pre-wrap break-all"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {JSON.stringify(jsonInfo.parsed, null, 2)}
                    </pre>
                  ) : (
                    <span style={{ color: "var(--text-primary)" }}>
                      {ansiSegments.map((seg, segIdx) => (
                        <span
                          key={segIdx}
                          style={{
                            color: seg.color,
                            fontWeight: seg.bold ? 600 : undefined,
                            opacity: seg.dim ? 0.65 : undefined,
                          }}
                        >
                          {seg.text}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* L1: Clear Logs Buffer Confirmation */}
      <ConfirmDialog
        open={clearConfirmOpen}
        onClose={() => setClearConfirmOpen(false)}
        onConfirm={() => {
          setEntries([]);
          setSelectedSeqs(new Set());
          lastSelectedIdxRef.current = null;
          navisToast.info("已清空日志缓冲", {
            id: `k8s:logs:clear:${namespace}:${pod}`,
            description: `${namespace}/${pod}`,
          });
        }}
        tone="warning"
        title="确认清空日志缓冲"
        target={{ namespace, kind: "Pod", name: pod }}
        description={`将清空当前视图中已缓存的 ${entries.length.toLocaleString()} 条日志行（不影响集群中的 Pod 日志）。`}
        confirmLabel="确认清空"
      />
    </div>
  );
}

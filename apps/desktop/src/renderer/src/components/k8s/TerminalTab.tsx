import {
  ArrowDown,
  ArrowUp,
  CaseSensitive,
  Eraser,
  Minus,
  Plus,
  Regex,
  RotateCw,
  Search,
  Sparkles,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type K8sPtyHandle,
  type K8sPtyOpenOptions,
  k8sWsClient,
} from "../../lib/k8sWsClient";
import { getNavisApi } from "../../lib/navisClient";
import {
  NAVIS_DARK_TERMINAL_THEME,
  NAVIS_LIGHT_TERMINAL_THEME,
  sharedTerminalPool,
  type TerminalPool,
} from "../../lib/terminalPool";
import { useK8sStore } from "../../store/useK8sStore";
import { Button } from "../ui";

const K8S_NODE_SHELL_IMAGE_KEY = "navis.k8s.defaultNodeShellImage";
const K8S_TERM_SHELL_KEY = "navis.k8s.terminalDefaultShell";
const K8S_TERM_FONT_SIZE_KEY = "navis.k8s.terminalFontSize";
const K8S_TERM_SCROLLBACK_KEY = "navis.k8s.terminalScrollback";

const DEFAULT_SHELL_OPTIONS = [
  "/bin/bash",
  "/bin/sh",
  "/bin/ash",
  "/bin/zsh",
] as const;

function readPref(key: string, fallback: string): string {
  try {
    return window.localStorage?.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string): void {
  try {
    window.localStorage?.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function clampFontSize(val: number): number {
  if (!Number.isFinite(val)) return 12;
  return Math.min(20, Math.max(10, Math.round(val)));
}

function clampScrollback(val: number): number {
  if (!Number.isFinite(val)) return 10_000;
  return Math.min(100_000, Math.max(1_000, Math.round(val)));
}

function readFontSizePref(): number {
  const parsed = Number.parseInt(readPref(K8S_TERM_FONT_SIZE_KEY, "12"), 10);
  return clampFontSize(parsed);
}

function readScrollbackPref(): number {
  const parsed = Number.parseInt(readPref(K8S_TERM_SCROLLBACK_KEY, "10000"), 10);
  return clampScrollback(parsed);
}

function extractContainersFromRaw(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const spec = (raw as { spec?: Record<string, unknown> }).spec;
  if (!spec || typeof spec !== "object") return [];
  const collect = (list: unknown): string[] =>
    Array.isArray(list)
      ? list
          .map((c) => (c as { name?: unknown })?.name)
          .filter((n): n is string => typeof n === "string" && n.length > 0)
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of [
    ...collect(spec.containers),
    ...collect(spec.initContainers),
    ...collect(spec.ephemeralContainers),
  ]) {
    if (!seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

type PtyConnectionStatus = "connecting" | "connected" | "disconnected";

interface ManagedPtySession {
  handle: K8sPtyHandle;
  exited: boolean;
  exitCode: number | null;
  exitInfo?: string;
  errorInfo?: string;
  status: PtyConnectionStatus;
  listeners: Set<() => void>;
}

const activePtySessions = new Map<string, ManagedPtySession>();

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function disposeTerminalSession(
  tabId: string,
  pool: TerminalPool = sharedTerminalPool,
): void {
  const session = activePtySessions.get(tabId);
  if (session) {
    try {
      session.handle.close();
    } catch {
      // ignore
    }
    session.listeners.clear();
    activePtySessions.delete(tabId);
  }
  pool.close(tabId);
}

export interface TerminalTabProps {
  tabId: string;
  mode: "pod_exec" | "node_shell";
  clusterId: string;
  namespace?: string;
  pod?: string;
  container?: string;
  nodeName?: string;
  shell?: string;
  active: boolean;
  isDark?: boolean;
  pool?: TerminalPool;
}

export function TerminalTab({
  tabId,
  mode,
  clusterId,
  namespace,
  pod,
  container,
  nodeName,
  shell,
  active,
  isDark,
  pool = sharedTerminalPool,
}: TerminalTabProps) {
  const hostMountRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const clusterNodeShellImage = useK8sStore(
    (s) => s.clusters.find((c) => c.id === clusterId)?.nodeShellImage,
  );
  const podDetailCacheKey =
    mode === "pod_exec" && pod
      ? `${clusterId}::v1/pods::${namespace ?? "default"}::${pod}`
      : "";
  const cachedPodItem = useK8sStore((s) =>
    podDetailCacheKey ? s.detailItemsCache[podDetailCacheKey] : undefined,
  );

  const [selectedShell, setSelectedShell] = useState(
    () => shell ?? (readPref(K8S_TERM_SHELL_KEY, "/bin/sh") || "/bin/sh"),
  );
  const [selectedContainer, setSelectedContainer] = useState(container ?? "");
  const [fetchedContainers, setFetchedContainers] = useState<string[]>([]);
  const [fontSize, setFontSize] = useState<number>(() => readFontSizePref());
  const [scrollback, setScrollback] = useState<number>(() =>
    readScrollbackPref(),
  );
  const [connectionStatus, setConnectionStatus] =
    useState<PtyConnectionStatus>("connecting");
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [exitedMsg, setExitedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);

  const selectedShellRef = useRef(selectedShell);
  selectedShellRef.current = selectedShell;
  const selectedContainerRef = useRef(selectedContainer);
  selectedContainerRef.current = selectedContainer;
  const clusterNodeShellImageRef = useRef(clusterNodeShellImage);
  clusterNodeShellImageRef.current = clusterNodeShellImage;

  // Inline Search state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchCase, setSearchCase] = useState(false);
  const [matchStatus, setMatchStatus] = useState<{
    index: number;
    count: number;
  } | null>(null);

  const cachedContainers = useMemo(
    () => extractContainersFromRaw(cachedPodItem?.raw),
    [cachedPodItem?.raw],
  );

  useEffect(() => {
    if (mode !== "pod_exec" || !pod || cachedContainers.length > 0) return;
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.getResource) return;

    let cancelled = false;
    void k8sApi
      .getResource({
        clusterId,
        gvr: "v1/pods",
        name: pod,
        namespace: namespace ?? "default",
      })
      .then((item) => {
        if (cancelled || !item?.raw) return;
        const discovered = extractContainersFromRaw(item.raw);
        if (discovered.length > 0) {
          setFetchedContainers(discovered);
        }
      })
      .catch(() => {
        // ignore container discovery failures
      });

    return () => {
      cancelled = true;
    };
  }, [mode, clusterId, namespace, pod, cachedContainers.length]);

  const availableContainers = useMemo(() => {
    const base =
      cachedContainers.length > 0 ? cachedContainers : fetchedContainers;
    const merged = new Set<string>(base);
    if (selectedContainer) merged.add(selectedContainer);
    if (container) merged.add(container);
    return Array.from(merged);
  }, [cachedContainers, fetchedContainers, selectedContainer, container]);

  useEffect(() => {
    if (!selectedContainer && availableContainers.length > 0) {
      setSelectedContainer(availableContainers[0]);
      selectedContainerRef.current = availableContainers[0];
    }
  }, [selectedContainer, availableContainers]);

  const shellOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_SHELL_OPTIONS);
    if (selectedShell) set.add(selectedShell);
    return Array.from(set);
  }, [selectedShell]);

  const syncSessionState = useCallback(() => {
    const current = activePtySessions.get(tabId);
    if (!current) return;
    setExitedMsg(current.exited ? (current.exitInfo ?? "进程已退出") : null);
    setExitCode(current.exitCode);
    setErrorMsg(current.errorInfo ?? null);
    setConnectionStatus(current.status);
  }, [tabId]);

  const syncSessionStateRef = useRef(syncSessionState);
  syncSessionStateRef.current = syncSessionState;

  const startPtySession = useCallback(
    (
      forceRestart = false,
      overrides?: { shell?: string; container?: string },
    ) => {
      const entry = pool.getOrCreate(tabId);
      entry.term.options.fontSize = readFontSizePref();
      entry.term.options.scrollback = readScrollbackPref();

      const syncCb = syncSessionStateRef.current;
      const existing = activePtySessions.get(tabId);
      if (existing && !forceRestart) {
        existing.listeners.add(syncCb);
        syncCb();
        return existing;
      }

      const preservedListeners = new Set<() => void>();
      if (existing) {
        for (const cb of existing.listeners) {
          preservedListeners.add(cb);
        }
        existing.listeners.clear();
        try {
          existing.handle.close();
        } catch {
          // ignore
        }
        activePtySessions.delete(tabId);
        entry.term.writeln("\r\n\x1b[90m--- 正在重新连接终端会话 ---\x1b[0m");
      }
      preservedListeners.add(syncCb);

      setExitedMsg(null);
      setExitCode(null);
      setErrorMsg(null);
      setConnectionStatus("connecting");

      const dims = pool.fit(tabId);
      const cols = Math.max(20, dims?.cols ?? entry.term.cols ?? 80);
      const rows = Math.max(5, dims?.rows ?? entry.term.rows ?? 24);

      const resolvedShell = overrides?.shell ?? selectedShellRef.current;
      const resolvedContainer =
        overrides?.container ?? selectedContainerRef.current;

      const session: ManagedPtySession = {
        exited: false,
        exitCode: null,
        status: "connecting",
        listeners: preservedListeners,
        handle: null as unknown as K8sPtyHandle,
      };
      activePtySessions.set(tabId, session);

      const notify = () => {
        for (const cb of session.listeners) cb();
      };

      const defaultNodeImage = readPref(K8S_NODE_SHELL_IMAGE_KEY, "").trim();
      const clusterOverridesImage = Boolean(
        clusterNodeShellImageRef.current?.trim(),
      );

      const openOpts: K8sPtyOpenOptions & { nodeShellImage?: string } = {
        kind: mode,
        clusterId,
        namespace,
        pod,
        container: resolvedContainer || undefined,
        nodeName,
        shell: resolvedShell,
        cols,
        rows,
        ...(mode === "node_shell" && !clusterOverridesImage && defaultNodeImage
          ? { nodeShellImage: defaultNodeImage }
          : {}),
      };

      const handle = k8sWsClient.openPty(openOpts, {
        onOut: (dataBase64) => {
          if (!session.exited && session.status !== "connected") {
            session.status = "connected";
            notify();
          }
          try {
            entry.term.write(base64ToBytes(dataBase64));
          } catch {
            // ignore decode errors
          }
        },
        onExit: (code, reason) => {
          const msg = reason
            ? `会话已结束 (exit ${code}: ${reason})`
            : `会话已结束 (exit ${code})`;
          session.exited = true;
          session.exitCode = code;
          session.exitInfo = msg;
          session.status = "disconnected";
          entry.term.writeln(`\r\n\x1b[33m[${msg}]\x1b[0m`);
          notify();
        },
        onError: (code, message) => {
          const err = `${code}: ${message}`;
          session.errorInfo = err;
          session.status = "disconnected";
          entry.term.writeln(`\r\n\x1b[31m[错误] ${err}\x1b[0m`);
          notify();
        },
      });

      if (k8sWsClient.getState() === "connected" && !session.exited) {
        session.status = "connected";
      }

      session.handle = handle;
      syncCb();
      return session;
    },
    [pool, tabId, mode, clusterId, namespace, pod, nodeName],
  );

  // Sync theme
  useEffect(() => {
    const resolvedDark =
      isDark ??
      (typeof document !== "undefined"
        ? document.documentElement.classList.contains("dark")
        : true);
    pool.setTheme(
      resolvedDark ? NAVIS_DARK_TERMINAL_THEME : NAVIS_LIGHT_TERMINAL_THEME,
    );
  }, [isDark, pool]);

  // Sync fontSize & scrollback live to xterm instance
  useEffect(() => {
    const entry = pool.get(tabId);
    if (!entry) return;
    entry.term.options.fontSize = fontSize;
    entry.term.options.scrollback = scrollback;
    const fitted = pool.fit(tabId);
    const current = activePtySessions.get(tabId);
    if (fitted && current && !current.exited) {
      current.handle.resize(fitted.cols, fitted.rows);
    }
  }, [fontSize, scrollback, pool, tabId]);

  // Listen for cross-window/settings localStorage updates
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === K8S_TERM_FONT_SIZE_KEY) {
        setFontSize(readFontSizePref());
      }
      if (e.key === null || e.key === K8S_TERM_SCROLLBACK_KEY) {
        setScrollback(readScrollbackPref());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Sync WebSocket connection state with terminal status pill
  useEffect(() => {
    return k8sWsClient.subscribeConnectionState((wsState) => {
      const current = activePtySessions.get(tabId);
      if (!current) return;
      if (current.exited || current.errorInfo) {
        current.status = "disconnected";
        setConnectionStatus("disconnected");
        return;
      }
      if (wsState === "connected") {
        current.status = "connected";
        setConnectionStatus("connected");
      } else if (wsState === "connecting" || wsState === "reconnecting") {
        current.status = "connecting";
        setConnectionStatus("connecting");
      }
    });
  }, [tabId]);

  // Mount terminal DOM host, wire onData/onResize/SearchAddon, and ensure PTY session
  useEffect(() => {
    const containerEl = hostMountRef.current;
    if (!containerEl) return;

    const entry = pool.getOrCreate(tabId);
    pool.mount(entry, containerEl);

    const syncCb = syncSessionStateRef.current;
    const session = startPtySession(false);

    const dataDisposable = entry.term.onData((data) => {
      const current = activePtySessions.get(tabId);
      if (current && !current.exited) {
        current.handle.sendInput(utf8ToBase64(data));
      }
    });

    const resizeDisposable = entry.term.onResize(({ cols, rows }) => {
      const current = activePtySessions.get(tabId);
      if (current && !current.exited) {
        current.handle.resize(cols, rows);
      }
    });

    const searchDisposable = entry.search.onDidChangeResults((ev) => {
      setMatchStatus({ index: ev.resultIndex, count: ev.resultCount });
    });

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (activeRef.current) {
              const fitted = pool.fit(tabId);
              const current = activePtySessions.get(tabId);
              if (fitted && current && !current.exited) {
                current.handle.resize(fitted.cols, fitted.rows);
              }
            }
          })
        : null;
    observer?.observe(containerEl);

    return () => {
      observer?.disconnect();
      dataDisposable.dispose();
      resizeDisposable.dispose();
      searchDisposable.dispose();
      session.listeners.delete(syncCb);
      activePtySessions.get(tabId)?.listeners.delete(syncCb);
      pool.deactivate(tabId);
    };
  }, [tabId, pool, startPtySession]);

  const activeRef = useRef(active);
  activeRef.current = active;

  // Activate / deactivate WebGL context based on tab visibility
  useEffect(() => {
    if (active) {
      pool.activate(tabId);
      const entry = pool.get(tabId);
      entry?.term.focus();
      const fitted = pool.fit(tabId);
      const current = activePtySessions.get(tabId);
      if (fitted && current && !current.exited) {
        current.handle.resize(fitted.cols, fitted.rows);
      }
    } else {
      pool.deactivate(tabId);
    }
  }, [active, tabId, pool]);

  // Keyboard shortcut Ctrl/Cmd+F when focused inside this tab
  useEffect(() => {
    if (!active) return;
    const el = hostMountRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
      } else if (e.key === "Escape" && searchOpen) {
        setSearchOpen(false);
        pool.get(tabId)?.search.clearDecorations();
        pool.get(tabId)?.term.focus();
      }
    };
    el.addEventListener("keydown", onKeyDown, true);
    return () => el.removeEventListener("keydown", onKeyDown, true);
  }, [active, searchOpen, pool, tabId]);

  const runSearch = useCallback(
    (direction: "next" | "prev", incremental = false) => {
      const entry = pool.get(tabId);
      if (!entry) return;
      if (!searchTerm) {
        entry.search.clearDecorations();
        setMatchStatus(null);
        return;
      }
      const opts = {
        regex: searchRegex,
        caseSensitive: searchCase,
        incremental,
      };
      if (direction === "next") {
        entry.search.findNext(searchTerm, opts);
      } else {
        entry.search.findPrevious(searchTerm, opts);
      }
    },
    [pool, tabId, searchTerm, searchRegex, searchCase],
  );

  useEffect(() => {
    if (searchOpen) {
      runSearch("next", true);
    }
  }, [searchOpen, searchTerm, searchRegex, searchCase, runSearch]);

  const handleAdjustFontSize = (delta: number) => {
    setFontSize((prev) => {
      const next = clampFontSize(prev + delta);
      writePref(K8S_TERM_FONT_SIZE_KEY, String(next));
      return next;
    });
  };

  const handleClearTerminal = () => {
    const entry = pool.get(tabId);
    if (!entry) return;
    entry.term.clear();
    entry.term.focus();
  };

  const handleShellSwitch = (nextShell: string) => {
    setSelectedShell(nextShell);
    selectedShellRef.current = nextShell;
    startPtySession(true, { shell: nextShell });
  };

  const handleContainerSwitch = (nextContainer: string) => {
    setSelectedContainer(nextContainer);
    selectedContainerRef.current = nextContainer;
    startPtySession(true, { container: nextContainer });
  };

  const handleDiagnose = async () => {
    let snippet = "";
    try {
      const term = pool.get(tabId)?.term;
      const buf = term?.buffer?.active;
      if (buf) {
        const lines: string[] = [];
        const start = Math.max(0, buf.length - 50);
        for (let i = start; i < buf.length; i++) {
          const line = buf.getLine(i)?.translateToString(true);
          if (line?.trim()) lines.push(line);
        }
        snippet = lines.join("\n");
      }
    } catch {
      // ignore buffer read errors
    }

    setDiagnosing(true);
    try {
      await useK8sStore.getState().sendToCoworkDiagnosis({
        clusterId,
        gvr: mode === "node_shell" ? "v1/nodes" : "v1/pods",
        kind: mode === "node_shell" ? "Node" : "Pod",
        name: mode === "node_shell" ? (nodeName ?? "node") : (pod ?? "pod"),
        namespace: mode === "pod_exec" ? namespace : undefined,
        container:
          mode === "pod_exec" ? selectedContainer || undefined : undefined,
        warningSummary:
          [errorMsg, exitedMsg].filter(Boolean).join(" | ") || undefined,
        logSnippet: snippet || undefined,
      });
    } finally {
      setDiagnosing(false);
    }
  };

  const showDiagnoseBtn =
    (exitCode !== null && exitCode !== 0) || Boolean(errorMsg);

  const statusPillStyle =
    connectionStatus === "connected"
      ? {
          bg: "var(--success-soft)",
          fg: "var(--success)",
          dot: "var(--success)",
          label: "已连接",
        }
      : connectionStatus === "connecting"
        ? {
            bg: "var(--warning-soft)",
            fg: "var(--warning)",
            dot: "var(--warning)",
            label: "连接中",
          }
        : {
            bg: showDiagnoseBtn ? "var(--danger-soft)" : "var(--bg-hover)",
            fg: showDiagnoseBtn ? "var(--danger)" : "var(--text-muted)",
            dot: showDiagnoseBtn ? "var(--danger)" : "var(--text-muted)",
            label: "已断开",
          };

  const targetTitle =
    mode === "node_shell"
      ? `Node Shell · ${nodeName ?? "node"}`
      : `Exec · ${namespace ?? "default"}/${pod ?? "pod"}${selectedContainer ? ` (${selectedContainer})` : ""}`;

  return (
    <div
      className="flex h-full flex-col"
      style={{ backgroundColor: "var(--bg-code)" }}
    >
      {/* Terminal Header Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2 text-[11.5px]">
          <TerminalIcon
            className="size-3.5 shrink-0"
            style={{ color: "var(--accent)" }}
          />
          <span
            className="truncate font-medium"
            style={{ color: "var(--text-primary)" }}
          >
            {targetTitle}
          </span>
          <span
            data-testid="terminal-status-pill"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{
              backgroundColor: statusPillStyle.bg,
              color: statusPillStyle.fg,
            }}
          >
            <span
              className={`size-1.5 rounded-full ${
                connectionStatus === "connecting" ? "cds-working-halo" : ""
              }`}
              style={{ backgroundColor: statusPillStyle.dot }}
            />
            <span>{statusPillStyle.label}</span>
          </span>
          {exitedMsg && (
            <span
              className="rounded px-1.5 py-0.5 text-[10.5px]"
              style={{
                backgroundColor: "var(--warning-soft)",
                color: "var(--warning)",
              }}
            >
              {exitedMsg}
            </span>
          )}
          {errorMsg && (
            <span
              className="truncate rounded px-1.5 py-0.5 text-[10.5px]"
              style={{
                backgroundColor: "var(--danger-soft)",
                color: "var(--danger)",
              }}
              title={errorMsg}
            >
              {errorMsg}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {mode === "pod_exec" && availableContainers.length > 0 && (
            <select
              value={selectedContainer}
              onChange={(e) => handleContainerSwitch(e.target.value)}
              aria-label="Container"
              title="切换目标容器"
              className="rounded border px-1.5 py-0.5 font-mono text-[11px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              {availableContainers.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}

          <select
            value={selectedShell}
            onChange={(e) => handleShellSwitch(e.target.value)}
            aria-label="Shell"
            title="切换 Shell 并自动重连"
            className="rounded border px-1.5 py-0.5 font-mono text-[11px] outline-none"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            {shellOptions.map((sh) => (
              <option key={sh} value={sh}>
                {sh}
              </option>
            ))}
          </select>

          <div
            className="flex items-center rounded border"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-canvas)",
            }}
          >
            <button
              type="button"
              onClick={() => handleAdjustFontSize(-1)}
              disabled={fontSize <= 10}
              aria-label="减小字号"
              title="减小字号"
              className="cds-ghost-btn flex size-5 items-center justify-center rounded-l disabled:opacity-40"
            >
              <Minus className="size-2.5" />
            </button>
            <span
              className="px-1.5 font-mono text-[10.5px] tabular-nums"
              style={{ color: "var(--text-secondary)" }}
            >
              {fontSize}px
            </span>
            <button
              type="button"
              onClick={() => handleAdjustFontSize(1)}
              disabled={fontSize >= 20}
              aria-label="增大字号"
              title="增大字号"
              className="cds-ghost-btn flex size-5 items-center justify-center rounded-r disabled:opacity-40"
            >
              <Plus className="size-2.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleClearTerminal}
            className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
            title="清屏 (Clear)"
            aria-label="清屏"
          >
            <Eraser className="size-3" />
            <span>清屏</span>
          </button>

          <button
            type="button"
            onClick={() => startPtySession(true)}
            className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
            title="重新连接终端"
          >
            <RotateCw className="size-3" />
            <span>重连</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSearchOpen((v) => {
                const next = !v;
                if (next) {
                  requestAnimationFrame(() => searchInputRef.current?.focus());
                } else {
                  pool.get(tabId)?.search.clearDecorations();
                }
                return next;
              });
            }}
            data-active={searchOpen}
            className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
            title="终端搜索 (Ctrl/Cmd+F)"
          >
            <Search className="size-3" />
            <span>搜索</span>
          </button>

          {showDiagnoseBtn && (
            <Button
              variant="ai"
              size="xs"
              loading={diagnosing}
              onClick={() => void handleDiagnose()}
              leftIcon={<Sparkles className="size-3" />}
            >
              AI 诊断
            </Button>
          )}
        </div>
      </div>

      {/* Inline Terminal Search Bar */}
      {searchOpen && (
        <div
          className="flex items-center gap-1.5 border-b px-3 py-1"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <Search
            className="size-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            ref={searchInputRef}
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                runSearch(e.shiftKey ? "prev" : "next");
              } else if (e.key === "Escape") {
                e.preventDefault();
                setSearchOpen(false);
                pool.get(tabId)?.search.clearDecorations();
              }
            }}
            placeholder="搜索终端输出…"
            className="w-56 rounded border px-2 py-0.5 font-mono text-[11.5px] outline-none"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          />

          <button
            type="button"
            onClick={() => setSearchRegex((v) => !v)}
            data-active={searchRegex}
            className="cds-ghost-btn flex size-6 items-center justify-center rounded border"
            style={{ borderColor: "var(--border-subtle)" }}
            title="正则表达式"
            aria-label="正则表达式"
          >
            <Regex className="size-3.5" />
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
            <CaseSensitive className="size-3.5" />
          </button>

          {matchStatus && searchTerm && (
            <span
              className="px-1 font-mono text-[11px] tabular-nums"
              style={{ color: "var(--text-muted)" }}
            >
              {matchStatus.count > 0
                ? `${Math.max(1, matchStatus.index + 1)}/${matchStatus.count}`
                : "0/0"}
            </span>
          )}

          <button
            type="button"
            onClick={() => runSearch("prev")}
            className="cds-ghost-btn flex size-6 items-center justify-center rounded"
            title="上一个匹配"
            aria-label="上一个匹配"
          >
            <ArrowUp className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => runSearch("next")}
            className="cds-ghost-btn flex size-6 items-center justify-center rounded"
            title="下一个匹配"
            aria-label="下一个匹配"
          >
            <ArrowDown className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              pool.get(tabId)?.search.clearDecorations();
            }}
            className="cds-ghost-btn ml-auto flex size-6 items-center justify-center rounded"
            title="关闭搜索"
            aria-label="关闭搜索"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* xterm.js Host Mount */}
      <div
        ref={hostMountRef}
        className="relative min-h-0 flex-1 overflow-hidden p-2"
        style={{ backgroundColor: "var(--bg-code)" }}
      />
    </div>
  );
}

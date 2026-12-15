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
import type * as React from "react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  NAVIS_DARK_TERMINAL_THEME,
  NAVIS_LIGHT_TERMINAL_THEME,
  sharedTerminalPool,
  type TerminalPool,
} from "../../lib/terminalPool";
import { Button, ConfirmDialog } from "../ui";

export type TerminalConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "error";

export interface TerminalTransportCallbacks {
  /** Write incoming remote output bytes or UTF-8 string into the xterm instance. */
  onData: (data: Uint8Array | string) => void;
  /** Update the connection status pill. */
  onStatus?: (status: TerminalConnectionStatus) => void;
  /** Notify session exit (pass `silent: true` when replaying already-logged exit state). */
  onExit?: (
    exitCode: number | null,
    reason?: string,
    options?: { silent?: boolean },
  ) => void;
  /** Notify transport/protocol error (pass `silent: true` when replaying state). */
  onError?: (
    message: string,
    code?: string,
    options?: { silent?: boolean },
  ) => void;
}

export interface TerminalTransportSession {
  /** Send UTF-8 user input to the underlying PTY. */
  sendInput: (data: string) => void;
  /** Notify the underlying PTY of new terminal dimensions. */
  resize: (cols: number, rows: number) => void;
  /**
   * Detach UI listeners without terminating the underlying session
   * (called on unmount when `disposeOnUnmount` is false).
   */
  detach?: () => void;
  /** Permanently close the underlying PTY session. */
  close: () => void;
}

export interface TerminalTransport {
  /**
   * Attach to an existing session or open a new PTY session.
   * When `forceReconnect` is true, any previous session should be replaced.
   */
  connect: (options: {
    cols: number;
    rows: number;
    forceReconnect: boolean;
    callbacks: TerminalTransportCallbacks;
  }) => TerminalTransportSession;
}

export interface TerminalDiagnosePayload {
  snippet: string;
  status: TerminalConnectionStatus;
  exitCode: number | null;
  exitMessage: string | null;
  errorMessage: string | null;
}

export interface TerminalPasteConfirmMeta {
  lineCount: number;
}

export interface BaseTerminalPaneHandle {
  reconnect: () => void;
  clear: () => void;
  focus: () => void;
  fit: () => { cols: number; rows: number } | undefined;
  write: (data: Uint8Array | string) => void;
  writeln: (line: string) => void;
  sendInput: (data: string) => void;
  readBufferLines: (maxLines?: number) => string;
  openSearch: () => void;
  closeSearch: () => void;
}

export interface BaseTerminalPaneProps {
  terminalId: string;
  title: string;
  active: boolean;
  transport: TerminalTransport;
  connectKey?: string | number;
  pool?: TerminalPool;
  isDark?: boolean;
  accentColor?: string;
  icon?: React.ReactNode;
  toolbarLeft?: React.ReactNode;
  toolbarRight?: React.ReactNode;
  toolbarRightAfter?: React.ReactNode;
  topSlot?: React.ReactNode;
  bottomSlot?: React.ReactNode;
  hideHeader?: boolean;
  /** Keep existing scrollback buffer across reconnects (default: true). */
  preserveBufferOnReconnect?: boolean;
  /** Divider printed into terminal on reconnect when preserving buffer; false to disable. */
  reconnectBanner?: string | false;
  /** Close session & dispose pool entry on unmount (default: false for Dockview/view keep-alive). */
  disposeOnUnmount?: boolean;
  autoFocus?: boolean;
  defaultFontSize?: number;
  fontSize?: number;
  onFontSizeChange?: (fontSize: number) => void;
  fontSizeStorageKey?: string;
  defaultScrollback?: number;
  scrollback?: number;
  scrollbackStorageKey?: string;
  statusLabels?: Partial<Record<TerminalConnectionStatus, string>>;
  /** Status assigned automatically when `callbacks.onError` fires (default: "error"). */
  statusOnError?: TerminalConnectionStatus;
  onResize?: (cols: number, rows: number) => void;
  onReconnect?: () => void;
  onStatusChange?: (status: TerminalConnectionStatus) => void;
  onDiagnose?: (payload: TerminalDiagnosePayload) => void | Promise<void>;
  /** "auto" shows AI 诊断 on non-zero exit/error; "always" always shows when onDiagnose is set. */
  showDiagnoseButton?: "auto" | "always" | "never";
  diagnoseLines?: number;
  /** Enable built-in Cowork ConfirmDialog for multi-line pastes when no custom callback is set. */
  pasteSafetyGuard?: boolean;
  /** Custom multi-line paste confirmation callback. Return true to allow paste. */
  onConfirmMultiLinePaste?: (
    text: string,
    meta: TerminalPasteConfirmMeta,
  ) => boolean | Promise<boolean>;
  className?: string;
  testId?: string;
  ref?: React.Ref<BaseTerminalPaneHandle>;
}

const DEFAULT_RECONNECT_BANNER = "\r\n\x1b[90m--- 正在重新连接终端会话 ---\x1b[0m";

export function clampTerminalFontSize(val: number): number {
  if (!Number.isFinite(val)) return 12;
  return Math.min(20, Math.max(10, Math.round(val)));
}

export function clampTerminalScrollback(val: number): number {
  if (!Number.isFinite(val)) return 10_000;
  return Math.min(100_000, Math.max(1_000, Math.round(val)));
}

function readStorageNumber(
  key: string | undefined,
  fallback: number,
  clamp: (v: number) => number,
): number {
  if (!key) return clamp(fallback);
  try {
    const raw = window.localStorage?.getItem(key);
    if (raw === null || raw === undefined) return clamp(fallback);
    return clamp(Number.parseInt(raw, 10));
  } catch {
    return clamp(fallback);
  }
}

function writeStorageString(key: string | undefined, value: string): void {
  if (!key) return;
  try {
    window.localStorage?.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

/**
 * Reads up to the last `maxLines` non-empty lines from the active xterm buffer
 * for AI diagnosis context capture.
 */
export function readTerminalBufferLines(
  pool: TerminalPool,
  terminalId: string,
  maxLines = 50,
): string {
  try {
    const term = pool.get(terminalId)?.term;
    const buf = term?.buffer?.active;
    if (!buf || maxLines <= 0) return "";
    const collected: string[] = [];
    for (let i = buf.length - 1; i >= 0 && collected.length < maxLines; i -= 1) {
      const line = buf.getLine(i)?.translateToString(true);
      if (line?.trim()) {
        collected.push(line);
      }
    }
    collected.reverse();
    return collected.join("\n");
  } catch {
    return "";
  }
}

function resolveDocumentDarkMode(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.classList.contains("dark");
}

function formatExitMessage(exitCode: number | null, reason?: string): string {
  if (exitCode !== null) {
    return reason
      ? `会话已结束 (exit ${exitCode}: ${reason})`
      : `会话已结束 (exit ${exitCode})`;
  }
  return reason || "进程已退出";
}

function formatErrorMessage(message: string, code?: string): string {
  if (code && !message.startsWith(`${code}:`)) {
    return `${code}: ${message}`;
  }
  return message;
}

const DEFAULT_STATUS_LABELS: Record<TerminalConnectionStatus, string> = {
  connecting: "连接中",
  connected: "已连接",
  reconnecting: "重连中",
  disconnected: "已断开",
  error: "连接异常",
};

/**
 * Transport-agnostic terminal pane shared by K8s Exec/Node Shell and SSH sessions.
 * Preserves `sharedTerminalPool`'s strict global single-active-WebGL invariant while
 * providing Cowork-styled status chrome, font sizing, search bar, paste safety guard,
 * and AI diagnosis buffer capture.
 */
export function BaseTerminalPane({
  terminalId,
  title,
  active,
  transport,
  connectKey,
  pool = sharedTerminalPool,
  isDark,
  accentColor,
  icon,
  toolbarLeft,
  toolbarRight,
  toolbarRightAfter,
  topSlot,
  bottomSlot,
  hideHeader = false,
  preserveBufferOnReconnect = true,
  reconnectBanner = DEFAULT_RECONNECT_BANNER,
  disposeOnUnmount = false,
  autoFocus = true,
  defaultFontSize = 12,
  fontSize: controlledFontSize,
  onFontSizeChange,
  fontSizeStorageKey,
  defaultScrollback = 10_000,
  scrollback: controlledScrollback,
  scrollbackStorageKey,
  statusLabels,
  statusOnError = "error",
  onResize,
  onReconnect,
  onStatusChange,
  onDiagnose,
  showDiagnoseButton = "auto",
  diagnoseLines = 50,
  pasteSafetyGuard = false,
  onConfirmMultiLinePaste,
  className,
  testId,
  ref,
}: BaseTerminalPaneProps) {
  const paneRootRef = useRef<HTMLDivElement | null>(null);
  const hostMountRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [internalFontSize, setInternalFontSize] = useState<number>(() =>
    readStorageNumber(fontSizeStorageKey, defaultFontSize, clampTerminalFontSize),
  );
  const [internalScrollback, setInternalScrollback] = useState<number>(() =>
    readStorageNumber(
      scrollbackStorageKey,
      defaultScrollback,
      clampTerminalScrollback,
    ),
  );
  const [docDark, setDocDark] = useState<boolean>(resolveDocumentDarkMode);

  const fontSize =
    controlledFontSize !== undefined
      ? clampTerminalFontSize(controlledFontSize)
      : internalFontSize;
  const scrollback =
    controlledScrollback !== undefined
      ? clampTerminalScrollback(controlledScrollback)
      : internalScrollback;

  const [status, setStatusState] =
    useState<TerminalConnectionStatus>("connecting");
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [exitedMsg, setExitedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);

  // Inline search state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchCase, setSearchCase] = useState(false);
  const [matchStatus, setMatchStatus] = useState<{
    index: number;
    count: number;
  } | null>(null);

  // Built-in multi-line paste confirmation state
  const [pendingPaste, setPendingPaste] = useState<{
    text: string;
    lineCount: number;
  } | null>(null);

  // Latest-value refs so mount/transport effects remain stable
  const activeRef = useRef(active);
  activeRef.current = active;
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const scrollbackRef = useRef(scrollback);
  scrollbackRef.current = scrollback;
  const preserveBufferRef = useRef(preserveBufferOnReconnect);
  preserveBufferRef.current = preserveBufferOnReconnect;
  const reconnectBannerRef = useRef(reconnectBanner);
  reconnectBannerRef.current = reconnectBanner;
  const disposeOnUnmountRef = useRef(disposeOnUnmount);
  disposeOnUnmountRef.current = disposeOnUnmount;
  const statusOnErrorRef = useRef(statusOnError);
  statusOnErrorRef.current = statusOnError;
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;
  const onReconnectRef = useRef(onReconnect);
  onReconnectRef.current = onReconnect;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const pasteSafetyGuardRef = useRef(pasteSafetyGuard);
  pasteSafetyGuardRef.current = pasteSafetyGuard;
  const onConfirmMultiLinePasteRef = useRef(onConfirmMultiLinePaste);
  onConfirmMultiLinePasteRef.current = onConfirmMultiLinePaste;

  const sessionRef = useRef<TerminalTransportSession | null>(null);
  const exitedRef = useRef(false);
  const statusRef = useRef<TerminalConnectionStatus>("connecting");
  const connectSeqRef = useRef(0);

  const updateStatus = useCallback((next: TerminalConnectionStatus) => {
    if (statusRef.current !== next) {
      statusRef.current = next;
      setStatusState(next);
      onStatusChangeRef.current?.(next);
    }
  }, []);

  const connectSession = useCallback(
    (forceReconnect: boolean) => {
      const entry = pool.getOrCreate(terminalId);
      entry.term.options.fontSize = fontSizeRef.current;
      entry.term.options.scrollback = scrollbackRef.current;

      if (forceReconnect) {
        if (preserveBufferRef.current) {
          if (reconnectBannerRef.current !== false) {
            entry.term.writeln(reconnectBannerRef.current);
          }
        } else {
          if (typeof entry.term.reset === "function") {
            entry.term.reset();
          } else {
            entry.term.clear();
          }
        }
      }

      exitedRef.current = false;
      setExitedMsg(null);
      setExitCode(null);
      setErrorMsg(null);
      updateStatus("connecting");

      const dims = pool.fit(terminalId);
      const cols = Math.max(20, dims?.cols ?? entry.term.cols ?? 80);
      const rows = Math.max(5, dims?.rows ?? entry.term.rows ?? 24);

      const seq = ++connectSeqRef.current;
      const callbacks: TerminalTransportCallbacks = {
        onData: (data) => {
          if (seq !== connectSeqRef.current) return;
          if (
            !exitedRef.current &&
            (statusRef.current === "connecting" ||
              statusRef.current === "reconnecting")
          ) {
            updateStatus("connected");
          }
          try {
            entry.term.write(data);
          } catch {
            // ignore terminal write errors
          }
        },
        onStatus: (nextStatus) => {
          if (seq !== connectSeqRef.current) return;
          if (nextStatus === "connected" && exitedRef.current) {
            exitedRef.current = false;
            setExitedMsg(null);
            setExitCode(null);
            setErrorMsg(null);
          }
          updateStatus(nextStatus);
        },
        onExit: (code, reason, options) => {
          if (seq !== connectSeqRef.current) return;
          const msg = formatExitMessage(code, reason);
          exitedRef.current = true;
          setExitCode(code);
          setExitedMsg(msg);
          updateStatus("disconnected");
          if (!options?.silent) {
            entry.term.writeln(`\r\n\x1b[33m[${msg}]\x1b[0m`);
          }
        },
        onError: (message, code, options) => {
          if (seq !== connectSeqRef.current) return;
          const formatted = formatErrorMessage(message, code);
          setErrorMsg(formatted);
          updateStatus(statusOnErrorRef.current);
          if (!options?.silent) {
            entry.term.writeln(`\r\n\x1b[31m[错误] ${formatted}\x1b[0m`);
          }
        },
      };

      const nextSession = transportRef.current.connect({
        cols,
        rows,
        forceReconnect,
        callbacks,
      });
      sessionRef.current = nextSession;

      if (forceReconnect) {
        onReconnectRef.current?.();
      }
      return nextSession;
    },
    [pool, terminalId, updateStatus],
  );

  // Observe document dark class when isDark is uncontrolled
  useEffect(() => {
    if (isDark !== undefined || typeof document === "undefined") return;
    setDocDark(resolveDocumentDarkMode());
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      setDocDark(resolveDocumentDarkMode());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, [isDark]);

  // Sync terminal theme to pool
  const resolvedDark = isDark ?? docDark;
  useEffect(() => {
    pool.setTheme(
      resolvedDark ? NAVIS_DARK_TERMINAL_THEME : NAVIS_LIGHT_TERMINAL_THEME,
    );
  }, [resolvedDark, pool]);

  // Live-sync fontSize & scrollback to xterm instance
  useEffect(() => {
    const entry = pool.get(terminalId);
    if (!entry) return;
    entry.term.options.fontSize = fontSize;
    entry.term.options.scrollback = scrollback;
    const fitted = pool.fit(terminalId);
    if (fitted && sessionRef.current && !exitedRef.current) {
      sessionRef.current.resize(fitted.cols, fitted.rows);
      onResizeRef.current?.(fitted.cols, fitted.rows);
    }
  }, [fontSize, scrollback, pool, terminalId]);

  // Cross-window/settings localStorage updates when storage keys are provided
  useEffect(() => {
    if (!fontSizeStorageKey && !scrollbackStorageKey) return;
    const onStorage = (e: StorageEvent) => {
      if (fontSizeStorageKey && (e.key === null || e.key === fontSizeStorageKey)) {
        setInternalFontSize(
          readStorageNumber(
            fontSizeStorageKey,
            defaultFontSize,
            clampTerminalFontSize,
          ),
        );
      }
      if (
        scrollbackStorageKey &&
        (e.key === null || e.key === scrollbackStorageKey)
      ) {
        setInternalScrollback(
          readStorageNumber(
            scrollbackStorageKey,
            defaultScrollback,
            clampTerminalScrollback,
          ),
        );
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [
    fontSizeStorageKey,
    scrollbackStorageKey,
    defaultFontSize,
    defaultScrollback,
  ]);

  // Dispatch confirmed paste payload safely (respecting bracketed paste mode if active)
  const dispatchPasteText = useCallback(
    (text: string) => {
      const current = sessionRef.current;
      if (!current || exitedRef.current) return;
      const term = pool.get(terminalId)?.term;
      const bracketed = Boolean(
        (term as { modes?: { bracketedPasteMode?: boolean } } | undefined)
          ?.modes?.bracketedPasteMode,
      );
      current.sendInput(bracketed ? `\x1b[200~${text}\x1b[201~` : text);
      term?.focus();
    },
    [pool, terminalId],
  );

  // Mount terminal DOM host, wire xterm events, ResizeObserver, paste guard, and transport
  useEffect(() => {
    const containerEl = hostMountRef.current;
    if (!containerEl) return;

    const entry = pool.getOrCreate(terminalId);
    pool.mount(entry, containerEl);

    const session = connectSession(false);

    const dataDisposable = entry.term.onData((data) => {
      const current = sessionRef.current;
      if (current && !exitedRef.current) {
        current.sendInput(data);
      }
    });

    const resizeDisposable = entry.term.onResize(({ cols, rows }) => {
      const current = sessionRef.current;
      if (current && !exitedRef.current) {
        current.resize(cols, rows);
      }
      onResizeRef.current?.(cols, rows);
    });

    const searchDisposable = entry.search?.onDidChangeResults?.((ev) => {
      setMatchStatus({ index: ev.resultIndex, count: ev.resultCount });
    });

    const onPasteCapture = (e: ClipboardEvent) => {
      const customConfirm = onConfirmMultiLinePasteRef.current;
      const guardEnabled = Boolean(customConfirm || pasteSafetyGuardRef.current);
      if (!guardEnabled) return;

      const text =
        e.clipboardData?.getData("text/plain") ??
        e.clipboardData?.getData("text") ??
        "";
      if (!text || !/[\r\n]/.test(text)) return;

      e.preventDefault();
      e.stopImmediatePropagation();

      const lineCount = text.split(/\r\n|\r|\n/).length;
      if (customConfirm) {
        void Promise.resolve(customConfirm(text, { lineCount }))
          .then((allowed) => {
            if (allowed) {
              dispatchPasteText(text);
            }
          })
          .catch(() => {
            // ignore confirmation errors
          });
      } else {
        setPendingPaste({ text, lineCount });
      }
    };
    containerEl.addEventListener("paste", onPasteCapture, true);

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (activeRef.current) {
              const fitted = pool.fit(terminalId);
              const current = sessionRef.current;
              if (fitted) {
                if (current && !exitedRef.current) {
                  current.resize(fitted.cols, fitted.rows);
                }
                onResizeRef.current?.(fitted.cols, fitted.rows);
              }
            }
          })
        : null;
    observer?.observe(containerEl);

    return () => {
      observer?.disconnect();
      containerEl.removeEventListener("paste", onPasteCapture, true);
      dataDisposable.dispose();
      resizeDisposable.dispose();
      searchDisposable?.dispose();
      connectSeqRef.current += 1;
      const latestSession = sessionRef.current ?? session;
      sessionRef.current = null;
      if (disposeOnUnmountRef.current) {
        try {
          latestSession.close();
        } catch {
          // ignore close errors
        }
        pool.close(terminalId);
      } else {
        try {
          latestSession.detach?.();
        } catch {
          // ignore detach errors
        }
        pool.deactivate(terminalId);
      }
    };
    // connectKey allows callers to declaratively trigger a fresh mount/connect cycle
  }, [terminalId, pool, connectSession, dispatchPasteText, connectKey]);

  // Activate / deactivate single-active WebGL context based on tab visibility
  useEffect(() => {
    if (active) {
      pool.activate(terminalId);
      const entry = pool.get(terminalId);
      if (autoFocus) {
        entry?.term.focus();
      }
      const fitted = pool.fit(terminalId);
      const current = sessionRef.current;
      if (fitted) {
        if (current && !exitedRef.current) {
          current.resize(fitted.cols, fitted.rows);
        }
        onResizeRef.current?.(fitted.cols, fitted.rows);
      }
    } else {
      pool.deactivate(terminalId);
    }
  }, [active, terminalId, pool, autoFocus]);

  // Keyboard shortcut Ctrl/Cmd+F and Escape inside this terminal pane
  useEffect(() => {
    if (!active) return;
    const el = paneRootRef.current ?? hostMountRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
      } else if (e.key === "Escape" && searchOpen) {
        e.preventDefault();
        setSearchOpen(false);
        pool.get(terminalId)?.search?.clearDecorations?.();
        pool.get(terminalId)?.term.focus();
      }
    };
    el.addEventListener("keydown", onKeyDown, true);
    return () => el.removeEventListener("keydown", onKeyDown, true);
  }, [active, searchOpen, pool, terminalId]);

  const runSearch = useCallback(
    (direction: "next" | "prev", incremental = false) => {
      const entry = pool.get(terminalId);
      if (!entry?.search) return;
      if (!searchTerm) {
        entry.search.clearDecorations?.();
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
    [pool, terminalId, searchTerm, searchRegex, searchCase],
  );

  useEffect(() => {
    if (searchOpen) {
      runSearch("next", true);
    }
  }, [searchOpen, searchTerm, searchRegex, searchCase, runSearch]);

  const handleAdjustFontSize = useCallback(
    (delta: number) => {
      const next = clampTerminalFontSize(fontSize + delta);
      if (controlledFontSize === undefined) {
        setInternalFontSize(next);
        writeStorageString(fontSizeStorageKey, String(next));
      }
      onFontSizeChange?.(next);
    },
    [fontSize, controlledFontSize, fontSizeStorageKey, onFontSizeChange],
  );

  const handleClearTerminal = useCallback(() => {
    const entry = pool.get(terminalId);
    if (!entry) return;
    entry.term.clear();
    entry.term.focus();
  }, [pool, terminalId]);

  const handleReconnect = useCallback(() => {
    connectSession(true);
  }, [connectSession]);

  const handleToggleSearch = useCallback(() => {
    setSearchOpen((prev) => {
      const next = !prev;
      if (next) {
        requestAnimationFrame(() => searchInputRef.current?.focus());
      } else {
        pool.get(terminalId)?.search?.clearDecorations?.();
      }
      return next;
    });
  }, [pool, terminalId]);

  const handleCloseSearch = useCallback(() => {
    setSearchOpen(false);
    pool.get(terminalId)?.search?.clearDecorations?.();
  }, [pool, terminalId]);

  const handleDiagnose = useCallback(async () => {
    if (!onDiagnose) return;
    const snippet = readTerminalBufferLines(pool, terminalId, diagnoseLines);
    setDiagnosing(true);
    try {
      await onDiagnose({
        snippet,
        status: statusRef.current,
        exitCode,
        exitMessage: exitedMsg,
        errorMessage: errorMsg,
      });
    } finally {
      setDiagnosing(false);
    }
  }, [onDiagnose, pool, terminalId, diagnoseLines, exitCode, exitedMsg, errorMsg]);

  useImperativeHandle(
    ref,
    () => ({
      reconnect: () => connectSession(true),
      clear: handleClearTerminal,
      focus: () => pool.get(terminalId)?.term.focus(),
      fit: () => pool.fit(terminalId),
      write: (data) => pool.get(terminalId)?.term.write(data),
      writeln: (line) => pool.get(terminalId)?.term.writeln(line),
      sendInput: (data) => {
        if (sessionRef.current && !exitedRef.current) {
          sessionRef.current.sendInput(data);
        }
      },
      readBufferLines: (maxLines = diagnoseLines) =>
        readTerminalBufferLines(pool, terminalId, maxLines),
      openSearch: () => {
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
      },
      closeSearch: handleCloseSearch,
    }),
    [
      connectSession,
      handleClearTerminal,
      pool,
      terminalId,
      diagnoseLines,
      handleCloseSearch,
    ],
  );

  const hasFailure =
    (exitCode !== null && exitCode !== 0) ||
    Boolean(errorMsg) ||
    status === "error";

  const showDiagnose =
    Boolean(onDiagnose) &&
    (showDiagnoseButton === "always" ||
      (showDiagnoseButton === "auto" && hasFailure));

  const resolvedLabel =
    statusLabels?.[status] ?? DEFAULT_STATUS_LABELS[status];

  const statusPillStyle =
    status === "connected"
      ? {
          bg: "var(--success-soft)",
          fg: "var(--success)",
          dot: "var(--success)",
          workingHalo: false,
        }
      : status === "connecting" || status === "reconnecting"
        ? {
            bg: "var(--warning-soft)",
            fg: "var(--warning)",
            dot: "var(--warning)",
            workingHalo: true,
          }
        : status === "error" || hasFailure
          ? {
              bg: "var(--danger-soft)",
              fg: "var(--danger)",
              dot: "var(--danger)",
              workingHalo: false,
            }
          : {
              bg: "var(--bg-hover)",
              fg: "var(--text-muted)",
              dot: "var(--text-muted)",
              workingHalo: false,
            };

  return (
    <div
      ref={paneRootRef}
      data-testid={testId}
      className={
        className
          ? `flex h-full flex-col ${className}`
          : "flex h-full flex-col"
      }
      style={{ backgroundColor: "var(--bg-code)" }}
    >
      {/* Terminal Header Bar */}
      {!hideHeader && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2 text-[11.5px]">
            {icon ?? (
              <TerminalIcon
                className="size-3.5 shrink-0"
                style={{ color: accentColor ?? "var(--accent)" }}
              />
            )}
            <span
              className="truncate font-medium"
              style={{ color: "var(--text-primary)" }}
            >
              {title}
            </span>
            {toolbarLeft}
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
                  statusPillStyle.workingHalo ? "cds-working-halo" : ""
                }`}
                style={{ backgroundColor: statusPillStyle.dot }}
              />
              <span>{resolvedLabel}</span>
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
            {toolbarRight}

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
              onClick={handleReconnect}
              className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
              style={{ borderColor: "var(--border-subtle)" }}
              title="重新连接终端"
            >
              <RotateCw className="size-3" />
              <span>重连</span>
            </button>

            <button
              type="button"
              onClick={handleToggleSearch}
              data-active={searchOpen}
              className="cds-ghost-btn flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
              style={{ borderColor: "var(--border-subtle)" }}
              title="终端搜索 (Ctrl/Cmd+F)"
            >
              <Search className="size-3" />
              <span>搜索</span>
            </button>

            {toolbarRightAfter}

            {showDiagnose && (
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
      )}

      {/* Inline Terminal Search Bar */}
      {searchOpen && (
        <div
          data-testid="terminal-search-bar"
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
                handleCloseSearch();
              }
            }}
            placeholder="搜索终端输出…"
            aria-label="搜索终端输出"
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
              data-testid="terminal-search-count"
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
            onClick={handleCloseSearch}
            className="cds-ghost-btn ml-auto flex size-6 items-center justify-center rounded"
            title="关闭搜索"
            aria-label="关闭搜索"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {topSlot}

      {/* xterm.js Host Mount */}
      <div
        ref={hostMountRef}
        data-testid="terminal-host-mount"
        className="relative min-h-0 flex-1 overflow-hidden p-2"
        style={{ backgroundColor: "var(--bg-code)" }}
      />

      {bottomSlot}

      {/* Built-in Multi-line Paste Safety Guard */}
      <ConfirmDialog
        open={pendingPaste !== null}
        onClose={() => {
          setPendingPaste(null);
          pool.get(terminalId)?.term.focus();
        }}
        onConfirm={() => {
          if (pendingPaste) {
            dispatchPasteText(pendingPaste.text);
          }
          setPendingPaste(null);
        }}
        tone="warning"
        title="确认粘贴多行文本"
        description={
          pendingPaste
            ? `即将向终端粘贴包含 ${pendingPaste.lineCount} 行的内容，换行符可能会立即触发远端命令执行。`
            : undefined
        }
        confirmLabel="确认粘贴"
      >
        {pendingPaste && (
          <pre
            className="max-h-40 overflow-auto rounded-lg border p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all"
            style={{
              backgroundColor: "var(--bg-code)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {pendingPaste.text.slice(0, 2000)}
            {pendingPaste.text.length > 2000 ? "\n…(已截断)" : ""}
          </pre>
        )}
      </ConfirmDialog>
    </div>
  );
}

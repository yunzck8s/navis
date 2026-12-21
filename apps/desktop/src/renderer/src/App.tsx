import { LayoutGroup, motion } from "motion/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApprovalArbiterContext,
  type ApprovalArbiterContextValue,
  type ApprovalCardCommandHandle,
} from "./components/ApprovalCard";
import { CommandPalette } from "./components/CommandPalette";
import { CoworkWorkspace } from "./components/CoworkWorkspace";
import { InspectorDrawer } from "./components/InspectorDrawer";
import { K8sWorkspace } from "./components/k8s/K8sWorkspace";
import { MemoryWorkspacePanel } from "./components/memory/MemoryWorkspacePanel";
import { SchedulesView } from "./components/SchedulesView";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { SkillsMcpView } from "./components/SkillsMcpView";
import { SshWorkspace } from "./components/ssh/SshWorkspace";
import { requestSshSplitRight } from "./components/ssh/sshUiEvents";
import { TooltipProvider } from "./components/shadcn/tooltip";
import { TitleBar } from "./components/TitleBar";
import { NavisToaster } from "./components/ui/NavisToaster";
import {
  APPROVAL_HANDOFF_LOCK_MS,
  resolveActiveApprovalId,
} from "./lib/approvalShortcutArbiter";
import { coworkEventBus } from "./lib/chat/coworkEventBus";
import { navisToast } from "./lib/feedback/toast";
import { NavisMotionProvider } from "./lib/motion/MotionProvider";
import { MOTION_EASE, MOTION_SPRING } from "./lib/motion/presets";
import { getNavisApi } from "./lib/navisClient";
import {
  dispatchScopedShortcut,
  isShortcutSuppressedTarget,
  matchesAltTabIndex,
  matchesShortcut,
  resolveShortcut,
} from "./lib/shortcuts";
import { sharedTerminalPool } from "./lib/terminalPool";
import { type NavView, useAppStore } from "./store/useAppStore";
import { useK8sStore } from "./store/useK8sStore";
import { useSshStore } from "./store/useSshStore";

const OFFLINE_SANS_STACK =
  '"Geist Variable", "Noto Sans SC Variable", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif';
const OFFLINE_SERIF_STACK =
  '"Newsreader Variable", "Noto Sans SC Variable", "Songti SC", "Noto Serif CJK SC", "SimSun", Georgia, serif';
const OFFLINE_MONO_STACK =
  '"JetBrains Mono Variable", "Noto Sans SC Variable", "Cascadia Mono", "SFMono-Regular", Menlo, Consolas, monospace';
const OFFLINE_READABLE_STACK =
  '"Atkinson Hyperlegible Next Variable", "Noto Sans SC Variable", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif';

const INTERFACE_FONT_STACK: Record<string, string> = {
  system: OFFLINE_SANS_STACK,
  sans: OFFLINE_SANS_STACK,
  mono: OFFLINE_MONO_STACK,
  readable: OFFLINE_READABLE_STACK,
};

const RESPONSE_FONT_STACK: Record<string, string> = {
  match: "var(--font-interface)",
  sans: OFFLINE_SANS_STACK,
  serif: OFFLINE_SERIF_STACK,
  mono: OFFLINE_MONO_STACK,
  readable: OFFLINE_READABLE_STACK,
};

const CHAT_WIDTH_PX: Record<string, string> = {
  narrow: "640px",
  medium: "760px",
  wide: "960px",
};

const VIEW_ORDER: Record<NavView, number> = {
  cowork: 0,
  "skills-mcp": 0,
  memory: 0,
  schedules: 0,
  k8s: 1,
  ssh: 2,
};

const supportsWaapi =
  typeof Element !== "undefined" &&
  typeof Element.prototype.animate === "function";

function readAppSolidModePref(): boolean {
  try {
    return window.localStorage?.getItem("navis.reduceTransparency") === "true";
  } catch {
    return false;
  }
}

interface WorkspaceLayerProps {
  active: boolean;
  direction: number;
  testId: string;
  children: ReactNode;
}

/**
 * Lossless Keep-Alive workspace layer: keeps Cowork, K8s, and SSH subtrees mounted,
 * blurs leaving focus immediately, applies HTML `inert` + `aria-hidden`, and plays
 * directional GPU-composited cross-fade without destroying WebGL/Dockview/streaming state.
 */
function WorkspaceLayer({
  active,
  direction,
  testId,
  children,
}: WorkspaceLayerProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState(!active);

  // Sync HTML `inert` attribute explicitly for both Chromium and jsdom fidelity
  useLayoutEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    if (!active) {
      el.setAttribute("inert", "");
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement && el.contains(activeEl)) {
        activeEl.blur();
      }
      if (!supportsWaapi) {
        setHidden(true);
      }
    } else {
      el.removeAttribute("inert");
      setHidden(false);
    }
  }, [active]);

  return (
    <motion.div
      ref={layerRef}
      data-testid={testId}
      data-workspace-active={active ? "true" : "false"}
      inert={!active}
      aria-hidden={!active}
      initial={false}
      animate={
        active ? { opacity: 1, x: 0 } : { opacity: 0, x: direction * -6 }
      }
      transition={
        active
          ? {
              opacity: { duration: 0.15, ease: MOTION_EASE.outQuint },
              x: MOTION_SPRING.snappy,
            }
          : { duration: 0.09, ease: MOTION_EASE.outQuint }
      }
      onAnimationComplete={() => {
        if (!active) setHidden(true);
      }}
      style={{
        visibility: hidden && !active ? "hidden" : "visible",
        pointerEvents: active ? "auto" : "none",
        zIndex: active ? 2 : 1,
        backgroundColor: "var(--bg-canvas)",
      }}
      className="absolute inset-0 flex min-h-0 min-w-0 overflow-hidden"
    >
      {children}
    </motion.div>
  );
}

export function App() {
  const activeView = useAppStore((s) => s.activeView);
  const activeSession = useAppStore((s) => s.activeSession);
  const pendingApprovals = useAppStore((s) => s.pendingApprovals);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const commandPaletteOpen = useAppStore((s) => s.commandPaletteOpen);
  const previewModalOpen = useAppStore((s) => s.previewModalOpen);
  const platformInfo = useAppStore((s) => s.platformInfo);
  const toastMessage = useAppStore((s) => s.toastMessage);
  const theme = useAppStore((s) => s.theme);
  const appSettings = useAppStore((s) => s.appSettings);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const applyCoworkEvent = useAppStore((s) => s.applyCoworkEvent);
  const setStorageMigrationProgress = useAppStore(
    (s) => s.setStorageMigrationProgress,
  );
  const openSshTabCount = useSshStore((s) => s.openTabs.length);

  // Lazy-mount & Keep-Alive flags for all 3 primary workspaces
  const [coworkMounted, setCoworkMounted] = useState(
    () => activeView === "cowork",
  );
  const [k8sMounted, setK8sMounted] = useState(() => activeView === "k8s");
  const [sshMounted, setSshMounted] = useState(
    () => activeView === "ssh" || openSshTabCount > 0,
  );

  // Spatial transition direction across Cowork (0) -> K8s (1) -> SSH (2)
  const prevViewRef = useRef<NavView>(activeView);
  const [transitionDir, setTransitionDir] = useState(0);

  useEffect(() => {
    const prevOrder = VIEW_ORDER[prevViewRef.current] ?? 0;
    const nextOrder = VIEW_ORDER[activeView] ?? 0;
    if (prevViewRef.current !== activeView) {
      setTransitionDir(Math.sign(nextOrder - prevOrder));
      prevViewRef.current = activeView;
    }
    if (activeView === "cowork") setCoworkMounted(true);
    if (activeView === "k8s") setK8sMounted(true);
    if (activeView === "ssh" || openSshTabCount > 0) setSshMounted(true);
  }, [activeView, openSshTabCount]);

  // Keep SshWorkspace mounted when hidden, but immediately release WebGL context
  useEffect(() => {
    if (activeView !== "ssh") {
      const activeSshTabId = useSshStore.getState().activeTabId;
      if (activeSshTabId) {
        sharedTerminalPool.deactivate(activeSshTabId);
      }
    }
  }, [activeView]);

  // Bridge legacy store toastMessage into unnamed Sonner <NavisToaster />
  const prevToastMsgRef = useRef<string | null>(null);
  useEffect(() => {
    if (toastMessage && toastMessage !== prevToastMsgRef.current) {
      navisToast.info(toastMessage, { id: "navis:app:toast" });
    }
    prevToastMsgRef.current = toastMessage;
  }, [toastMessage]);

  useEffect(() => {
    void bootstrap();
    void useK8sStore.getState().bootstrapK8s();
    const api = getNavisApi();
    const unsubGlobal = coworkEventBus.subscribeGlobal((event) => {
      applyCoworkEvent(event);
    });
    const unsubEvent = api.cowork.onEvent((event) => {
      coworkEventBus.publish(event);
    });
    const unsubStorage = api.storage.onProgress((progress) => {
      setStorageMigrationProgress(progress);
    });
    const handleTrayNewSession = () => {
      useAppStore.getState().startNewTask();
    };
    window.addEventListener("navis:new-session", handleTrayNewSession);
    return () => {
      unsubEvent();
      unsubGlobal();
      unsubStorage();
      window.removeEventListener("navis:new-session", handleTrayNewSession);
      navisToast.dismiss();
    };
  }, [bootstrap, applyCoworkEvent, setStorageMigrationProgress]);

  // Theme class sync
  useEffect(() => {
    const root = document.documentElement;
    const applyResolvedTheme = () => {
      const prefersDark =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-color-scheme: dark)")?.matches;
      const isDark =
        theme === "dark" || (theme === "system" && Boolean(prefersDark));
      root.classList.toggle("dark", isDark);
    };
    applyResolvedTheme();

    if (
      theme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia
    ) {
      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      mql.addEventListener?.("change", applyResolvedTheme);
      return () => mql.removeEventListener?.("change", applyResolvedTheme);
    }
    return undefined;
  }, [theme]);

  // R15 Phase 1: Native Window Material bidirectional DOM sync
  const [appSolidMode, setAppSolidMode] = useState(() =>
    readAppSolidModePref(),
  );

  useEffect(() => {
    const root = document.documentElement;
    const rawMaterial = platformInfo?.material;
    root.dataset.windowMaterial =
      rawMaterial === "mica"
        ? "mica"
        : rawMaterial === "vibrancy"
          ? "vibrancy"
          : "opaque";
    root.dataset.platform = platformInfo?.platform ?? "win32";
  }, [platformInfo]);

  useEffect(() => {
    const root = document.documentElement;
    const syncFocus = (focused: boolean) => {
      root.dataset.windowFocused = focused ? "true" : "false";
    };
    const initialFocus =
      typeof document.hasFocus === "function" ? document.hasFocus() : true;
    syncFocus(initialFocus);

    const onFocus = () => syncFocus(true);
    const onBlur = () => syncFocus(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const settingsSolid = Boolean(
      (appSettings as { reduceTransparency?: boolean }).reduceTransparency,
    );
    const mql =
      typeof window !== "undefined"
        ? window.matchMedia?.("(prefers-reduced-transparency: reduce)")
        : undefined;

    const applyReduceTransparency = () => {
      const shouldReduce =
        appSolidMode || settingsSolid || Boolean(mql?.matches);
      if (shouldReduce) {
        root.dataset.reduceTransparency = "true";
      } else {
        delete root.dataset.reduceTransparency;
      }
    };
    applyReduceTransparency();

    const onSolidToggle = (e: Event) => {
      const detail = (e as CustomEvent<{ reduceTransparency?: boolean }>)
        .detail;
      if (typeof detail?.reduceTransparency === "boolean") {
        setAppSolidMode(detail.reduceTransparency);
      } else {
        setAppSolidMode(readAppSolidModePref());
      }
    };

    mql?.addEventListener?.("change", applyReduceTransparency);
    window.addEventListener("navis:reduce-transparency-change", onSolidToggle);
    return () => {
      mql?.removeEventListener?.("change", applyReduceTransparency);
      window.removeEventListener(
        "navis:reduce-transparency-change",
        onSolidToggle,
      );
    };
  }, [appSolidMode, appSettings]);

  // Typography, chat width, reduced motion sync
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty(
      "--font-interface",
      INTERFACE_FONT_STACK[appSettings.interfaceFont] ??
        INTERFACE_FONT_STACK.system,
    );
    root.style.setProperty(
      "--font-response",
      RESPONSE_FONT_STACK[appSettings.responseFont] ??
        RESPONSE_FONT_STACK.match,
    );
    root.style.setProperty(
      "--navis-chat-max-w",
      CHAT_WIDTH_PX[appSettings.chatWidth] ?? CHAT_WIDTH_PX.medium,
    );
    if (appSettings.reducedMotion === "reduced") {
      root.setAttribute("data-reduced-motion", "true");
    } else {
      root.removeAttribute("data-reduced-motion");
    }
  }, [
    appSettings.interfaceFont,
    appSettings.responseFont,
    appSettings.chatWidth,
    appSettings.reducedMotion,
  ]);

  // =========================================================================
  // R13: SINGLE Shell-Level Centralized Approval Shortcut Arbiter
  // =========================================================================
  const registeredCardsRef = useRef<Map<string, ApprovalCardCommandHandle>>(
    new Map(),
  );
  const drawerOpenSourcesRef = useRef<Set<"k8s" | "ssh">>(new Set());
  const editingApprovalInputIdRef = useRef<string | null>(null);
  const handoffLockUntilRef = useRef<number>(0);
  const handoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevApprovalIdsRef = useRef<string[]>([]);

  const [editingApprovalInputId, setEditingApprovalInputIdState] = useState<
    string | null
  >(null);
  const [arbiterTick, setArbiterTick] = useState(0);

  const scheduleArbiterRecompute = useCallback(() => {
    setArbiterTick((t) => t + 1);
  }, []);

  const armHandoffLock = useCallback(() => {
    const nextLock = Date.now() + APPROVAL_HANDOFF_LOCK_MS;
    if (nextLock > handoffLockUntilRef.current) {
      handoffLockUntilRef.current = nextLock;
    }
    if (handoffTimerRef.current) {
      clearTimeout(handoffTimerRef.current);
    }
    const waitMs = Math.max(0, handoffLockUntilRef.current - Date.now());
    handoffTimerRef.current = setTimeout(() => {
      handoffTimerRef.current = null;
      scheduleArbiterRecompute();
    }, waitMs);
    scheduleArbiterRecompute();
  }, [scheduleArbiterRecompute]);

  // Arm global 220ms handoffLockUntil whenever any pending approval is removed
  useEffect(() => {
    const currentIds = pendingApprovals.map((a) => a.id);
    const currentSet = new Set(currentIds);
    const removedAny = prevApprovalIdsRef.current.some(
      (prevId) => !currentSet.has(prevId),
    );
    prevApprovalIdsRef.current = currentIds;
    if (removedAny) {
      armHandoffLock();
    } else {
      scheduleArbiterRecompute();
    }
  }, [pendingApprovals, armHandoffLock, scheduleArbiterRecompute]);

  useEffect(() => {
    return () => {
      if (handoffTimerRef.current) {
        clearTimeout(handoffTimerRef.current);
      }
    };
  }, []);

  const resolveActiveApprovalIdNow = useCallback((): string | null => {
    const s = useAppStore.getState();
    const drawerOpen =
      (s.activeView === "k8s" && drawerOpenSourcesRef.current.has("k8s")) ||
      (s.activeView === "ssh" && drawerOpenSourcesRef.current.has("ssh"));

    const activeElement =
      typeof document !== "undefined" ? document.activeElement : null;
    const focusedToast = Boolean(
      activeElement?.closest?.("[data-sonner-toaster]"),
    );
    const hasBlockingDialog =
      typeof document !== "undefined" &&
      Boolean(
        document.querySelector(
          '[aria-modal="true"], [role="dialog"]:not([data-approval-drawer="true"])',
        ),
      );
    const hasHigherOverlayOpen =
      s.settingsOpen ||
      s.commandPaletteOpen ||
      s.previewModalOpen ||
      focusedToast ||
      hasBlockingDialog;

    const coworkVisibleApprovalIds = s.activeSession
      ? s.pendingApprovals
          .filter((a) => a.sessionId === s.activeSession?.id)
          .map((a) => a.id)
      : [];
    const drawerVisibleApprovalIds = s.pendingApprovals.map((a) => a.id);

    return resolveActiveApprovalId({
      activeView: s.activeView,
      approvalDrawerOpen: drawerOpen,
      coworkVisibleApprovalIds,
      drawerVisibleApprovalIds,
      handoffLockUntil: handoffLockUntilRef.current,
      now: Date.now(),
      editingApprovalInputId: editingApprovalInputIdRef.current,
      hasHigherOverlayOpen,
      activeElement,
    });
  }, []);

  const setApprovalDrawerOpen = useCallback(
    (source: "k8s" | "ssh", open: boolean) => {
      const had = drawerOpenSourcesRef.current.has(source);
      if (open && !had) {
        drawerOpenSourcesRef.current.add(source);
        scheduleArbiterRecompute();
      } else if (!open && had) {
        drawerOpenSourcesRef.current.delete(source);
        scheduleArbiterRecompute();
      }
    },
    [scheduleArbiterRecompute],
  );

  const setEditingApprovalInputId = useCallback(
    (approvalId: string | null) => {
      if (editingApprovalInputIdRef.current === approvalId) return;
      editingApprovalInputIdRef.current = approvalId;
      setEditingApprovalInputIdState(approvalId);
      scheduleArbiterRecompute();
    },
    [scheduleArbiterRecompute],
  );

  const registerApprovalCard = useCallback(
    (handle: ApprovalCardCommandHandle) => {
      registeredCardsRef.current.set(handle.approvalId, handle);
      return () => {
        if (registeredCardsRef.current.get(handle.approvalId) === handle) {
          registeredCardsRef.current.delete(handle.approvalId);
        }
      };
    },
    [],
  );

  // Track DOM focus changes so `<kbd>` badges follow focused card B (R13-1) & clear on drawer chrome (R13-2)
  useEffect(() => {
    const onFocusChange = () => scheduleArbiterRecompute();
    document.addEventListener("focusin", onFocusChange, true);
    document.addEventListener("focusout", onFocusChange, true);
    return () => {
      document.removeEventListener("focusin", onFocusChange, true);
      document.removeEventListener("focusout", onFocusChange, true);
    };
  }, [scheduleArbiterRecompute]);

  const activeApprovalId = useMemo(() => {
    void arbiterTick;
    void activeView;
    void activeSession?.id;
    void pendingApprovals;
    void settingsOpen;
    void commandPaletteOpen;
    void previewModalOpen;
    void editingApprovalInputId;
    return resolveActiveApprovalIdNow();
  }, [
    arbiterTick,
    activeView,
    activeSession?.id,
    pendingApprovals,
    settingsOpen,
    commandPaletteOpen,
    previewModalOpen,
    editingApprovalInputId,
    resolveActiveApprovalIdNow,
  ]);

  const arbiterValue = useMemo<ApprovalArbiterContextValue>(
    () => ({
      activeApprovalId,
      resolveActiveApprovalIdNow,
      editingApprovalInputId,
      setApprovalDrawerOpen,
      setEditingApprovalInputId,
      armHandoffLock,
      registerApprovalCard,
    }),
    [
      activeApprovalId,
      resolveActiveApprovalIdNow,
      editingApprovalInputId,
      setApprovalDrawerOpen,
      setEditingApprovalInputId,
      armHandoffLock,
      registerApprovalCard,
    ],
  );

  // =========================================================================
  // Global Shell Keyboard Shortcuts + Centralized Approval Keydown Controller
  // =========================================================================
  useEffect(() => {
    // Capture-phase Mod+1/2/3/4/5 global workspace switching (preempts legacy K8s Ctrl+1..9)
    const handleWorkspaceSwitchCapture = (e: KeyboardEvent) => {
      if (isShortcutSuppressedTarget(e.target)) return;
      const shortcuts = useAppStore.getState().appSettings.shortcuts;
      const targets: Array<{
        action:
          | "workspaceCowork"
          | "workspaceK8s"
          | "workspaceSsh"
          | "workspaceSkillsMcp"
          | "workspaceSchedules";
        view: NavView;
      }> = [
        { action: "workspaceCowork", view: "cowork" },
        { action: "workspaceK8s", view: "k8s" },
        { action: "workspaceSsh", view: "ssh" },
        { action: "workspaceSkillsMcp", view: "skills-mcp" },
        { action: "workspaceSchedules", view: "schedules" },
      ];
      for (const item of targets) {
        if (matchesShortcut(e, resolveShortcut(item.action, shortcuts))) {
          e.preventDefault();
          e.stopImmediatePropagation();
          useAppStore.getState().setActiveView(item.view);
          return;
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const s = useAppStore.getState();
      const shortcuts = s.appSettings.shortcuts;

      if (isShortcutSuppressedTarget(e.target)) {
        // Still allow Escape to dismiss top-level app modals if open
        if (e.key === "Escape") {
          if (s.previewModalOpen) {
            s.setPreviewModalOpen(false);
          } else if (s.commandPaletteOpen) {
            s.closeCommandPalette();
          } else if (s.settingsOpen) {
            s.closeSettings();
          }
        }
        return;
      }

      // Top-level modals always take Escape before anything else (P0)
      if (
        e.key === "Escape" &&
        (s.previewModalOpen || s.commandPaletteOpen || s.settingsOpen)
      ) {
        e.preventDefault();
        if (s.previewModalOpen) {
          s.setPreviewModalOpen(false);
        } else if (s.commandPaletteOpen) {
          s.closeCommandPalette();
        } else if (s.settingsOpen) {
          s.closeSettings();
        }
        return;
      }

      // Centralized R13 Approval Shortcut Dispatch (P4)
      const targetApprovalId = resolveActiveApprovalIdNow();
      if (targetApprovalId) {
        const card = registeredCardsRef.current.get(targetApprovalId);
        if (card) {
          const isMod = e.ctrlKey || e.metaKey;
          if (
            e.key === "Escape" &&
            !isMod &&
            !e.altKey &&
            !e.shiftKey
          ) {
            e.preventDefault();
            e.stopPropagation();
            armHandoffLock();
            card.deny();
            return;
          }
          if (isMod && !e.altKey && e.key === "Enter") {
            if (e.shiftKey) {
              if (!card.isRwdUpgrade && card.canRemember) {
                e.preventDefault();
                e.stopPropagation();
                armHandoffLock();
                card.allowAlways();
              }
              return;
            }
            if (!card.isRwdUpgrade) {
              // Tier C destructive operations require explicit focus on the primary button
              if (card.isDestructive) {
                const activePrimary = document.activeElement?.closest?.(
                  `[data-approval-card-id="${targetApprovalId}"] [data-approval-primary-btn="true"]`,
                );
                if (!activePrimary) {
                  return;
                }
              }
              e.preventDefault();
              e.stopPropagation();
              armHandoffLock();
              card.allow();
              return;
            }
          }
          if (
            !isMod &&
            !e.altKey &&
            !e.shiftKey &&
            e.key.toLowerCase() === "e" &&
            card.canEditInput
          ) {
            e.preventDefault();
            e.stopPropagation();
            card.toggleEditInput();
            return;
          }
          if (
            !isMod &&
            !e.altKey &&
            !e.shiftKey &&
            e.key.toLowerCase() === "d"
          ) {
            e.preventDefault();
            e.stopPropagation();
            card.toggleDetails();
            return;
          }
        }
      }

      // K8s & SSH Alt+1..9 internal tab switching (Mod+1/2/3 reserved for global workspaces)
      if (s.activeView === "k8s") {
        const altTabIdx = matchesAltTabIndex(e);
        if (altTabIdx !== null) {
          const k8sState = useK8sStore.getState();
          const tab = k8sState.mainTabs.filter((t) => t.type !== "catalog")[
            altTabIdx
          ];
          if (tab) {
            e.preventDefault();
            k8sState.setActiveMainTab(tab.id);
            return;
          }
        }
      }

      if (dispatchScopedShortcut(e) || e.defaultPrevented) {
        return;
      }

      if (s.activeView === "ssh") {
        const altTabIdx = matchesAltTabIndex(e);
        if (altTabIdx !== null) {
          const sshState = useSshStore.getState();
          if (sshState.workspaceMode === "workspace") {
            const tab = sshState.openTabs[altTabIdx];
            if (tab) {
              e.preventDefault();
              sshState.setActiveTab(tab.tabId);
              return;
            }
          }
        }
      }

      if (
        (s.activeView === "k8s" || s.activeView === "ssh") &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key === "\\" || e.code === "Backslash")
      ) {
        e.preventDefault();
        if (s.activeView === "k8s") {
          useK8sStore.getState().requestSplitRight();
        } else {
          requestSshSplitRight();
        }
        return;
      }

      if (
        s.activeView === "k8s" &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "p"
      ) {
        e.preventDefault();
        useK8sStore.getState().toggleClusterSelector();
        return;
      }

      if (
        s.activeView === "cowork" &&
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "i"
      ) {
        e.preventDefault();
        s.toggleInspector();
        return;
      }

      if (
        matchesShortcut(e, resolveShortcut("commandPalette", shortcuts))
      ) {
        e.preventDefault();
        s.toggleCommandPalette();
        return;
      }
      if (matchesShortcut(e, resolveShortcut("toggleSidebar", shortcuts))) {
        e.preventDefault();
        s.toggleSidebar();
        return;
      }
      if (
        s.activeView !== "k8s" &&
        s.activeView !== "ssh" &&
        matchesShortcut(e, resolveShortcut("newSession", shortcuts))
      ) {
        e.preventDefault();
        s.startNewTask();
        return;
      }
      if (matchesShortcut(e, resolveShortcut("openSettings", shortcuts))) {
        e.preventDefault();
        if (s.settingsOpen) {
          s.closeSettings();
        } else {
          s.openSettings();
        }
        return;
      }
      if (
        s.activeView === "cowork" &&
        matchesShortcut(e, resolveShortcut("focusComposer", shortcuts))
      ) {
        e.preventDefault();
        const composers = document.querySelectorAll<HTMLTextAreaElement>(
          '[data-testid="cowork-composer"]',
        );
        for (const el of composers) {
          if (!el.closest("[inert]")) {
            el.focus();
            break;
          }
        }
      }
    };

    window.addEventListener("keydown", handleWorkspaceSwitchCapture, true);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener(
        "keydown",
        handleWorkspaceSwitchCapture,
        true,
      );
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [armHandoffLock, resolveActiveApprovalIdNow]);

  return (
    <NavisMotionProvider>
      <TooltipProvider delayDuration={320} skipDelayDuration={350}>
        <ApprovalArbiterContext.Provider value={arbiterValue}>
          <LayoutGroup id="navis-shell-workspace-switcher">
            <div
              className="flex h-full w-full overflow-hidden"
              style={{
                backgroundColor: "transparent",
                color: "var(--ink-primary)",
              }}
            >
              {/* Full-height collapsible, draggable Sidebar (248/280/260px) */}
              <Sidebar />

              {/* Main Column: Borderless 40px TitleBar + Keep-Alive Stage */}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <TitleBar />
                <div
                  className="relative flex min-h-0 flex-1 overflow-hidden"
                  style={{ backgroundColor: "var(--bg-canvas)" }}
                >
                  {coworkMounted && (
                    <WorkspaceLayer
                      active={activeView === "cowork"}
                      direction={transitionDir}
                      testId="cowork-workspace-keepalive"
                    >
                      <CoworkWorkspace visible={activeView === "cowork"} />
                      <InspectorDrawer />
                    </WorkspaceLayer>
                  )}

                  {k8sMounted && (
                    <WorkspaceLayer
                      active={activeView === "k8s"}
                      direction={transitionDir}
                      testId="k8s-workspace-keepalive"
                    >
                      <K8sWorkspace />
                    </WorkspaceLayer>
                  )}

                  {sshMounted && (
                    <WorkspaceLayer
                      active={activeView === "ssh"}
                      direction={transitionDir}
                      testId="ssh-workspace-keepalive"
                    >
                      <SshWorkspace visible={activeView === "ssh"} />
                    </WorkspaceLayer>
                  )}

                  {activeView === "skills-mcp" && (
                    <div
                      className="absolute inset-0 z-[3] flex min-h-0 min-w-0 overflow-hidden"
                      style={{ backgroundColor: "var(--bg-canvas)" }}
                    >
                      <SkillsMcpView />
                    </div>
                  )}

                  {activeView === "memory" && (
                    <div
                      className="absolute inset-0 z-[3] flex min-h-0 min-w-0 overflow-hidden"
                      style={{ backgroundColor: "var(--bg-canvas)" }}
                    >
                      <MemoryWorkspacePanel sessionId={activeSession?.id} />
                    </div>
                  )}

                  {activeView === "schedules" && (
                    <div
                      className="absolute inset-0 z-[3] flex min-h-0 min-w-0 overflow-hidden"
                      style={{ backgroundColor: "var(--bg-canvas)" }}
                    >
                      <SchedulesView />
                    </div>
                  )}
                </div>
              </div>

              {/* Modals */}
              <CommandPalette />
              <SettingsModal />

              {/* Single unnamed global Sonner Toaster (R12) */}
              <NavisToaster />
            </div>
          </LayoutGroup>
        </ApprovalArbiterContext.Provider>
      </TooltipProvider>
    </NavisMotionProvider>
  );
}

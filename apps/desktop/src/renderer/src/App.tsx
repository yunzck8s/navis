import { useEffect, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { CoworkWorkspace } from "./components/CoworkWorkspace";
import { InspectorDrawer } from "./components/InspectorDrawer";
import { K8sWorkspace } from "./components/k8s/K8sWorkspace";
import { SchedulesView } from "./components/SchedulesView";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { SkillsMcpView } from "./components/SkillsMcpView";
import { SshWorkspace } from "./components/ssh/SshWorkspace";
import { requestSshSplitRight } from "./components/ssh/sshUiEvents";
import { TitleBar } from "./components/TitleBar";
import { TooltipProvider } from "./components/shadcn/tooltip";
import { ToastViewport } from "./components/ui/ToastViewport";
import { coworkEventBus } from "./lib/chat/coworkEventBus";
import { getNavisApi } from "./lib/navisClient";
import {
  dispatchScopedShortcut,
  isShortcutSuppressedTarget,
  matchesShortcut,
  resolveShortcut,
} from "./lib/shortcuts";
import { sharedTerminalPool } from "./lib/terminalPool";
import { useAppStore } from "./store/useAppStore";
import { useK8sStore } from "./store/useK8sStore";
import { useSshStore } from "./store/useSshStore";
import { useToastStore } from "./store/useToastStore";

const INTERFACE_FONT_STACK: Record<string, string> = {
  system:
    '"Inter", "PingFang SC", "Microsoft YaHei UI", "Segoe UI Variable", system-ui, sans-serif',
  sans: '"Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif',
  mono: '"JetBrains Mono", "Cascadia Code", "SFMono-Regular", Consolas, monospace',
  readable:
    '"Atkinson Hyperlegible", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif',
};

const RESPONSE_FONT_STACK: Record<string, string> = {
  match: "var(--font-interface)",
  sans: '"Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif',
  serif: '"Georgia", "Noto Serif SC", "Songti SC", "SimSun", serif',
  mono: '"JetBrains Mono", "Cascadia Code", "SFMono-Regular", Consolas, monospace',
  readable:
    '"Atkinson Hyperlegible", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif',
};

const CHAT_WIDTH_PX: Record<string, string> = {
  narrow: "640px",
  medium: "760px",
  wide: "960px",
};

export function App() {
  const activeView = useAppStore((s) => s.activeView);
  const theme = useAppStore((s) => s.theme);
  const appSettings = useAppStore((s) => s.appSettings);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const applyCoworkEvent = useAppStore((s) => s.applyCoworkEvent);
  const setStorageMigrationProgress = useAppStore(
    (s) => s.setStorageMigrationProgress,
  );
  const openSshTabCount = useSshStore((s) => s.openTabs.length);
  const [sshMounted, setSshMounted] = useState(
    () => activeView === "ssh" || openSshTabCount > 0,
  );

  useEffect(() => {
    if (activeView === "ssh" || openSshTabCount > 0) {
      setSshMounted(true);
    }
  }, [activeView, openSshTabCount]);

  // Decision #2 Option A: keep SshWorkspace mounted when hidden, but immediately release WebGL
  useEffect(() => {
    if (activeView !== "ssh") {
      const activeSshTabId = useSshStore.getState().activeTabId;
      if (activeSshTabId) {
        sharedTerminalPool.deactivate(activeSshTabId);
      }
    }
  }, [activeView]);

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
      void useAppStore.getState().createSession();
    };
    window.addEventListener("navis:new-session", handleTrayNewSession);
    return () => {
      unsubEvent();
      unsubGlobal();
      unsubStorage();
      window.removeEventListener("navis:new-session", handleTrayNewSession);
      useToastStore.getState().clear();
    };
  }, [bootstrap, applyCoworkEvent, setStorageMigrationProgress]);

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

    if (theme === "system" && typeof window !== "undefined" && window.matchMedia) {
      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      mql.addEventListener?.("change", applyResolvedTheme);
      return () => mql.removeEventListener?.("change", applyResolvedTheme);
    }
    return undefined;
  }, [theme]);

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

  // Global Claude Desktop–style + scoped K8s keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const shortcuts = useAppStore.getState().appSettings.shortcuts;
      if (isShortcutSuppressedTarget(e.target)) {
        // Still allow Escape to dismiss top-level app modals if open
        if (e.key === "Escape") {
          const s = useAppStore.getState();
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

      if (dispatchScopedShortcut(e) || e.defaultPrevented) {
        return;
      }

      if (
        (useAppStore.getState().activeView === "k8s" ||
          useAppStore.getState().activeView === "ssh") &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key === "\\" || e.code === "Backslash")
      ) {
        e.preventDefault();
        if (useAppStore.getState().activeView === "k8s") {
          useK8sStore.getState().requestSplitRight();
        } else {
          requestSshSplitRight();
        }
        return;
      }

      if (
        useAppStore.getState().activeView === "k8s" &&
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
        matchesShortcut(e, resolveShortcut("commandPalette", shortcuts))
      ) {
        e.preventDefault();
        useAppStore.getState().toggleCommandPalette();
        return;
      }
      if (matchesShortcut(e, resolveShortcut("toggleSidebar", shortcuts))) {
        e.preventDefault();
        useAppStore.getState().toggleSidebar();
        return;
      }
      if (
        useAppStore.getState().activeView !== "k8s" &&
        useAppStore.getState().activeView !== "ssh" &&
        matchesShortcut(e, resolveShortcut("newSession", shortcuts))
      ) {
        e.preventDefault();
        void useAppStore.getState().createSession();
        return;
      }
      if (matchesShortcut(e, resolveShortcut("openSettings", shortcuts))) {
        e.preventDefault();
        const s = useAppStore.getState();
        if (s.settingsOpen) {
          s.closeSettings();
        } else {
          s.openSettings();
        }
        return;
      }
      if (
        useAppStore.getState().activeView === "cowork" &&
        matchesShortcut(e, resolveShortcut("focusComposer", shortcuts))
      ) {
        e.preventDefault();
        const composer = document.querySelector<HTMLTextAreaElement>(
          '[data-testid="cowork-composer"]',
        );
        composer?.focus();
        return;
      }
      if (e.key === "Escape") {
        const s = useAppStore.getState();
        if (s.previewModalOpen) {
          s.setPreviewModalOpen(false);
        } else if (s.commandPaletteOpen) {
          s.closeCommandPalette();
        } else if (s.settingsOpen) {
          s.closeSettings();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <TooltipProvider delayDuration={300}>
    <div
      className="flex h-full w-full overflow-hidden"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-primary)",
      }}
    >
      {/* Full-height collapsible Claude Desktop–style sidebar */}
      <Sidebar />

      {/* Main Column: Borderless 44px TitleBar + Stage (+ Optional Right Inspector Drawer) */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <TitleBar />
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {activeView === "cowork" && (
            <>
              <CoworkWorkspace />
              <InspectorDrawer />
            </>
          )}
          {activeView === "k8s" && <K8sWorkspace />}
          {sshMounted && (
            <div
              data-testid="ssh-workspace-keepalive"
              className={
                activeView === "ssh"
                  ? "flex min-h-0 min-w-0 flex-1 overflow-hidden"
                  : "hidden"
              }
            >
              <SshWorkspace visible={activeView === "ssh"} />
            </div>
          )}
          {activeView === "skills-mcp" && <SkillsMcpView />}
          {activeView === "schedules" && <SchedulesView />}
        </div>
      </div>

      {/* Modals */}
      <CommandPalette />
      <SettingsModal />

      {/* Toast Notification Viewport */}
      <ToastViewport />
    </div>
    </TooltipProvider>
  );
}

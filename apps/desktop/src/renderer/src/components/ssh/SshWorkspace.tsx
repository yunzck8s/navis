import {
  type DockviewApi,
  DockviewReact,
  type DockviewReadyEvent,
  themeDark,
  themeLight,
} from "dockview-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "dockview-react/dist/styles/dockview.css";
import "@xterm/xterm/css/xterm.css";
import type { SshHostSummary } from "@navis/ipc-contract";
import {
  isShortcutSuppressedTarget,
  matchesAltTabIndex,
  registerScopedShortcutHandler,
} from "../../lib/shortcuts";
import {
  getNavisTerminalTheme,
  sharedTerminalPool,
} from "../../lib/terminalPool";
import { cn } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";
import { useSshStore } from "../../store/useSshStore";
import { ConfirmDialog } from "../ui";
import { Ssh2faDialog } from "./Ssh2faDialog";
import { SshAuditPanel } from "./SshAuditPanel";
import { SshConcurrentWorkspace } from "./SshConcurrentWorkspace";
import { SshConnectionCenter } from "./SshConnectionCenter";
import { SshCredentialsDialog } from "./SshCredentialsDialog";
import { SshHostEditModal } from "./SshHostEditModal";
import { SshHostKeyVerifyDialog } from "./SshHostKeyVerifyDialog";
import { SshImportExportModal } from "./SshImportExportModal";
import { disposeLocalTerminalSession } from "./SshLocalTerminalPane";
import { SshProcessManagerModal } from "./SshProcessManagerModal";
import {
  disposeSshTerminalSession,
  SshTerminalPane,
} from "./SshTerminalPane";
import {
  DOCKVIEW_COMPONENTS,
  DOCKVIEW_TAB_COMPONENTS,
  makeEditorTabId,
  type SshEditorTabRecord,
  SshGroupHeaderActions,
  type SshLocalTerminalTabRecord,
  SshWatermark,
  SshWorkspaceContext,
  type SshWorkspaceCtxValue,
  splitActiveSshPanelRight,
} from "./SshWorkspaceDockview";
import {
  SshLeftRailSection,
  SshRightRailSection,
} from "./SshWorkspaceRails";
import { SshZmodemDialog } from "./SshZmodemDialog";
import {
  type SshCredentialsTab,
  type SshImportExportMode,
  subscribeSshUiEvents,
} from "./sshUiEvents";

export interface SshWorkspaceProps {
  visible?: boolean;
  className?: string;
}

export function SshWorkspace({ visible = true, className }: SshWorkspaceProps) {
  const theme = useAppStore((s) => s.theme);
  const workspaceMode = useSshStore((s) => s.workspaceMode);
  const hosts = useSshStore((s) => s.hosts);
  const openTabs = useSshStore((s) => s.openTabs);
  const activeTabId = useSshStore((s) => s.activeTabId);

  const bootstrap = useSshStore((s) => s.bootstrap);
  const setActiveTab = useSshStore((s) => s.setActiveTab);
  const closeTab = useSshStore((s) => s.closeTab);
  const setWorkspaceMode = useSshStore((s) => s.setWorkspaceMode);

  const dockviewApiRef = useRef<DockviewApi | null>(null);
  const syncingStoreToDockviewRef = useRef(false);

  const [editorTabs, setEditorTabs] = useState<
    Record<string, SshEditorTabRecord>
  >({});
  const editorTabsRef = useRef(editorTabs);
  editorTabsRef.current = editorTabs;

  const [localTerminalTabs, setLocalTerminalTabs] = useState<
    Record<string, SshLocalTerminalTabRecord>
  >({});
  const localTerminalTabsRef = useRef(localTerminalTabs);
  localTerminalTabsRef.current = localTerminalTabs;
  const localTabSeqRef = useRef(0);

  const [pendingDirtyClose, setPendingDirtyClose] =
    useState<SshEditorTabRecord | null>(null);
  const [hostModalOpen, setHostModalOpen] = useState(false);
  const [editingHost, setEditingHost] = useState<SshHostSummary | null>(null);
  const [createGroupId, setCreateGroupId] = useState<string | null>(null);
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const [credentialsTab, setCredentialsTab] =
    useState<SshCredentialsTab>("identities");
  const [importExportOpen, setImportExportOpen] = useState(false);
  const [importExportMode, setImportExportMode] =
    useState<SshImportExportMode>("import");
  const [processModalHostId, setProcessModalHostId] = useState<string | null>(
    null,
  );
  const [concurrentHostIds, setConcurrentHostIds] = useState<string[] | null>(
    null,
  );
  const [auditState, setAuditState] = useState<{
    open: boolean;
    hostId?: string;
  }>({ open: false });

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof document !== "undefined") {
      return document.documentElement.classList.contains("dark");
    }
    return true;
  });

  useEffect(() => {
    if (theme !== "system" || typeof window === "undefined") return;
    const sync = () => {
      const mqlDark = window.matchMedia?.("(prefers-color-scheme: dark)")
        ?.matches;
      setSystemPrefersDark(
        mqlDark ?? document.documentElement.classList.contains("dark"),
      );
    };
    sync();
    const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
    mql?.addEventListener?.("change", sync);
    const observer =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            setSystemPrefersDark(
              document.documentElement.classList.contains("dark"),
            );
          })
        : null;
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => {
      mql?.removeEventListener?.("change", sync);
      observer?.disconnect();
    };
  }, [theme]);

  const isDark = useMemo(() => {
    if (theme === "dark") return true;
    if (theme === "light") return false;
    return systemPrefersDark;
  }, [theme, systemPrefersDark]);

  // Keep pooled xterm.js terminals calibrated cleanly across light/dark switches
  useEffect(() => {
    sharedTerminalPool.setTheme(getNavisTerminalTheme(isDark));
  }, [isDark]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!visible || workspaceMode !== "workspace" || concurrentHostIds !== null) {
      if (activeTabId) sharedTerminalPool.deactivate(activeTabId);
      const activePanelId = dockviewApiRef.current?.activePanel?.id;
      if (activePanelId && localTerminalTabsRef.current[activePanelId]) {
        sharedTerminalPool.deactivate(activePanelId);
      }
    }
  }, [visible, workspaceMode, activeTabId, concurrentHostIds]);

  const setEditorDirty = useCallback((tabId: string, dirty: boolean) => {
    setEditorTabs((prev) => {
      const cur = prev[tabId];
      if (!cur || cur.dirty === dirty) return prev;
      return { ...prev, [tabId]: { ...cur, dirty } };
    });
  }, []);

  const executeClosePanel = useCallback(
    (panelId: string) => {
      if (editorTabsRef.current[panelId]) {
        setEditorTabs((prev) => {
          const { [panelId]: _removed, ...rest } = prev;
          return rest;
        });
      } else if (localTerminalTabsRef.current[panelId]) {
        disposeLocalTerminalSession(panelId);
        setLocalTerminalTabs((prev) => {
          const { [panelId]: _removed, ...rest } = prev;
          return rest;
        });
      } else {
        disposeSshTerminalSession(panelId);
        closeTab(panelId);
      }
      dockviewApiRef.current?.getPanel(panelId)?.api.close();
    },
    [closeTab],
  );

  const requestClosePanel = useCallback(
    (panelId: string) => {
      const ed = editorTabsRef.current[panelId];
      if (ed?.dirty) {
        setPendingDirtyClose(ed);
        return;
      }
      executeClosePanel(panelId);
    },
    [executeClosePanel],
  );

  useEffect(() => {
    return subscribeSshUiEvents((ev) => {
      switch (ev.type) {
        case "open_host_create":
          setEditingHost(null);
          setCreateGroupId(ev.groupId ?? null);
          setHostModalOpen(true);
          break;
        case "open_host_edit":
          setEditingHost(ev.host);
          setCreateGroupId(ev.host.groupId ?? null);
          setHostModalOpen(true);
          break;
        case "open_credentials":
          setCredentialsTab(ev.tab ?? "identities");
          setCredentialsOpen(true);
          break;
        case "open_import_export":
          setImportExportMode(ev.mode ?? "import");
          setImportExportOpen(true);
          break;
        case "request_split_right": {
          const api = dockviewApiRef.current;
          if (api) splitActiveSshPanelRight(api);
          break;
        }
        case "open_remote_editor": {
          const tabId = makeEditorTabId(ev.hostId, ev.path);
          const title = ev.name || ev.path.split("/").pop() || ev.path;
          setEditorTabs((prev) =>
            prev[tabId]
              ? prev
              : {
                  ...prev,
                  [tabId]: {
                    tabId,
                    hostId: ev.hostId,
                    path: ev.path,
                    title,
                    dirty: false,
                  },
                },
          );
          setConcurrentHostIds(null);
          setWorkspaceMode("workspace");
          const api = dockviewApiRef.current;
          if (api) {
            const existing = api.getPanel(tabId);
            if (existing) existing.api.setActive();
            else {
              api.addPanel({
                id: tabId,
                component: "sshEditorPanel",
                tabComponent: "sshEditorTab",
                title,
                params: { tabId },
              });
            }
          }
          break;
        }
        case "open_process_manager":
          setProcessModalHostId(ev.hostId);
          break;
        case "open_concurrent_workspace":
          setConcurrentHostIds(ev.hostIds);
          break;
        case "open_audit_panel":
          setAuditState({ open: true, hostId: ev.hostId });
          break;
        case "open_local_terminal": {
          localTabSeqRef.current += 1;
          const tabId = `ssh-local::${localTabSeqRef.current}`;
          const label = ev.label || "本机终端";
          setLocalTerminalTabs((prev) => ({
            ...prev,
            [tabId]: { tabId, shellId: ev.shellId, label, cwd: ev.cwd },
          }));
          setConcurrentHostIds(null);
          setWorkspaceMode("workspace");
          const api = dockviewApiRef.current;
          if (api && !api.getPanel(tabId)) {
            api.addPanel({
              id: tabId,
              component: "sshLocalTerminalPanel",
              tabComponent: "sshLocalTerminalTab",
              title: label,
              params: { tabId },
            });
          }
          break;
        }
      }
    });
  }, [setWorkspaceMode]);

  const syncTabsToDockview = useCallback((api: DockviewApi) => {
    const state = useSshStore.getState();
    const tabs = state.openTabs;
    const activeId = state.activeTabId;
    const editors = editorTabsRef.current;
    const locals = localTerminalTabsRef.current;

    syncingStoreToDockviewRef.current = true;
    try {
      const targetIds = new Set([
        ...tabs.map((t) => t.tabId),
        ...Object.keys(editors),
        ...Object.keys(locals),
      ]);
      for (const existing of [...api.panels]) {
        if (!targetIds.has(existing.id)) existing.api.close();
      }
      for (const tab of tabs) {
        const panel = api.getPanel(tab.tabId);
        if (!panel) {
          api.addPanel({
            id: tab.tabId,
            component: "sshPanel",
            tabComponent: "sshTab",
            title: tab.title,
            params: { tabId: tab.tabId },
          });
        } else if (panel.title !== tab.title) {
          panel.api.setTitle(tab.title);
        }
      }
      for (const ed of Object.values(editors)) {
        if (!api.getPanel(ed.tabId)) {
          api.addPanel({
            id: ed.tabId,
            component: "sshEditorPanel",
            tabComponent: "sshEditorTab",
            title: ed.title,
            params: { tabId: ed.tabId },
          });
        }
      }
      for (const loc of Object.values(locals)) {
        if (!api.getPanel(loc.tabId)) {
          api.addPanel({
            id: loc.tabId,
            component: "sshLocalTerminalPanel",
            tabComponent: "sshLocalTerminalTab",
            title: loc.label,
            params: { tabId: loc.tabId },
          });
        }
      }
      if (activeId) {
        const activePanel = api.getPanel(activeId);
        if (activePanel && !activePanel.api.isActive) {
          activePanel.api.setActive();
        }
      }
    } finally {
      syncingStoreToDockviewRef.current = false;
    }
  }, []);

  const handleDockviewReady = useCallback(
    (event: DockviewReadyEvent) => {
      const api = event.api;
      dockviewApiRef.current = api;
      syncTabsToDockview(api);

      api.onDidActivePanelChange((ev) => {
        if (syncingStoreToDockviewRef.current) return;
        if (
          ev.panel &&
          !editorTabsRef.current[ev.panel.id] &&
          !localTerminalTabsRef.current[ev.panel.id]
        ) {
          setActiveTab(ev.panel.id);
        }
      });

      api.onDidRemovePanel((panel) => {
        if (syncingStoreToDockviewRef.current) return;
        if (editorTabsRef.current[panel.id]) {
          setEditorTabs((prev) => {
            const { [panel.id]: _removed, ...rest } = prev;
            return rest;
          });
        } else if (localTerminalTabsRef.current[panel.id]) {
          disposeLocalTerminalSession(panel.id);
          setLocalTerminalTabs((prev) => {
            const { [panel.id]: _removed, ...rest } = prev;
            return rest;
          });
        } else {
          disposeSshTerminalSession(panel.id);
          closeTab(panel.id);
        }
      });
    },
    [syncTabsToDockview, setActiveTab, closeTab],
  );

  useEffect(() => {
    const api = dockviewApiRef.current;
    if (api) syncTabsToDockview(api);
  }, [openTabs, activeTabId, syncTabsToDockview]);

  // Scoped shortcuts (respecting .xterm & .monaco-editor suppression via lib/shortcuts.ts)
  const switchTabByIndex = useCallback(
    (idx: number): boolean => {
      const api = dockviewApiRef.current;
      const group = api?.activeGroup ?? api?.groups[0];
      const targetPanel = group?.panels[idx];
      if (targetPanel) {
        targetPanel.api.setActive();
        return true;
      }
      const tabs = useSshStore.getState().openTabs;
      const fallbackTab = tabs[idx];
      if (fallbackTab) {
        setActiveTab(fallbackTab.tabId);
        return true;
      }
      return false;
    },
    [setActiveTab],
  );

  useEffect(() => {
    if (!visible || workspaceMode !== "workspace" || concurrentHostIds !== null) {
      return undefined;
    }
    const unsubScoped = registerScopedShortcutHandler("ssh-main-view", (e) => {
      const altIdx = matchesAltTabIndex(e);
      if (altIdx !== null && switchTabByIndex(altIdx)) {
        e.preventDefault();
        return true;
      }

      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.shiftKey || e.altKey) return false;

      if (e.key === "\\" || e.code === "Backslash") {
        const api = dockviewApiRef.current;
        if (api) {
          e.preventDefault();
          splitActiveSshPanelRight(api);
          return true;
        }
      } else if (e.key.toLowerCase() === "w") {
        const activePanel = dockviewApiRef.current?.activePanel;
        if (activePanel) {
          e.preventDefault();
          requestClosePanel(activePanel.id);
          return true;
        }
      }
      return false;
    });

    const handleAltTabKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isShortcutSuppressedTarget(e.target)) return;
      const altIdx = matchesAltTabIndex(e);
      if (altIdx !== null && switchTabByIndex(altIdx)) {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", handleAltTabKeyDown);
    return () => {
      unsubScoped();
      window.removeEventListener("keydown", handleAltTabKeyDown);
    };
  }, [
    visible,
    workspaceMode,
    concurrentHostIds,
    requestClosePanel,
    switchTabByIndex,
  ]);

  const ctxValue = useMemo<SshWorkspaceCtxValue>(
    () => ({
      visible: visible && concurrentHostIds === null,
      isDark,
      editorTabs,
      localTerminalTabs,
      setEditorDirty,
      requestClosePanel,
    }),
    [
      visible,
      concurrentHostIds,
      isDark,
      editorTabs,
      localTerminalTabs,
      setEditorDirty,
      requestClosePanel,
    ],
  );

  const renderConcurrentTerminal = useCallback(
    (
      hostId: string,
      opts: { active: boolean; onRegisterSender: (fn: (data: string) => void) => void },
    ) => {
      const targetHost = hosts.find((h) => h.id === hostId);
      return (
        <SshTerminalPane
          tab={{
            tabId: `ssh-conc::${hostId}`,
            hostId,
            title: targetHost?.title ?? hostId,
            agentForwarded: false,
            status: "connecting",
            createdAt: 0,
          }}
          active={visible && opts.active}
          isDark={isDark}
          disposeOnUnmount
          onRegisterSender={opts.onRegisterSender}
        />
      );
    },
    [hosts, visible, isDark],
  );

  return (
    <div
      data-testid="ssh-workspace"
      data-density="compact"
      data-keyboard-shortcut-scope="ssh-main-view"
      className={cn(
        "flex h-full min-h-0 flex-1 flex-col overflow-hidden outline-none",
        className,
      )}
      style={{
        backgroundColor: "var(--bg-canvas)",
        ["--dv-background-color" as string]: "var(--bg-canvas)",
        ["--dv-group-view-background-color" as string]: "var(--bg-canvas)",
        ["--dv-tabs-and-actions-container-height" as string]: "32px",
        ["--dv-tabs-and-actions-container-background-color" as string]:
          "var(--bg-surface-1)",
        ["--dv-activegroup-visiblepanel-tab-background-color" as string]:
          "var(--bg-canvas)",
        ["--dv-activegroup-hiddenpanel-tab-background-color" as string]:
          "var(--bg-surface-1)",
        ["--dv-inactivegroup-visiblepanel-tab-background-color" as string]:
          "var(--bg-canvas)",
        ["--dv-inactivegroup-hiddenpanel-tab-background-color" as string]:
          "var(--bg-surface-1)",
        ["--dv-tab-divider-color" as string]: "var(--border-hairline)",
        ["--dv-separator-border" as string]: "var(--border-hairline)",
        ["--dv-active-sash-color" as string]: "var(--accent)",
      }}
    >
      {concurrentHostIds !== null ? (
        <SshConcurrentWorkspace
          initialHostIds={concurrentHostIds}
          onClose={() => setConcurrentHostIds(null)}
          renderTerminal={renderConcurrentTerminal}
        />
      ) : (
        <>
          {workspaceMode === "home" && <SshConnectionCenter />}

          <div
            data-testid="ssh-session-stage"
            className={cn(
              "flex min-h-0 flex-1 overflow-hidden",
              workspaceMode !== "workspace" && "hidden",
            )}
          >
            <SshLeftRailSection />

            <div
              className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
              style={{
                fontVariantLigatures: "none",
                fontFeatureSettings: '"liga" 0, "calt" 0',
              }}
            >
              <SshWorkspaceContext.Provider value={ctxValue}>
                <DockviewReact
                  theme={isDark ? themeDark : themeLight}
                  components={DOCKVIEW_COMPONENTS}
                  tabComponents={DOCKVIEW_TAB_COMPONENTS}
                  rightHeaderActionsComponent={SshGroupHeaderActions}
                  watermarkComponent={SshWatermark}
                  onReady={handleDockviewReady}
                />
              </SshWorkspaceContext.Provider>
            </div>

            <SshRightRailSection
              visible={visible && workspaceMode === "workspace"}
            />
          </div>
        </>
      )}

      <SshHostEditModal
        open={hostModalOpen}
        host={editingHost}
        defaultGroupId={createGroupId}
        onClose={() => setHostModalOpen(false)}
      />
      <SshCredentialsDialog
        open={credentialsOpen}
        initialTab={credentialsTab}
        onClose={() => setCredentialsOpen(false)}
      />
      <SshImportExportModal
        open={importExportOpen}
        initialMode={importExportMode}
        onClose={() => setImportExportOpen(false)}
      />
      <SshProcessManagerModal
        open={processModalHostId !== null}
        hostId={processModalHostId}
        onClose={() => setProcessModalHostId(null)}
      />
      <SshAuditPanel
        open={auditState.open}
        hostId={auditState.hostId}
        onClose={() => setAuditState((prev) => ({ ...prev, open: false }))}
      />
      <SshHostKeyVerifyDialog />
      <Ssh2faDialog />
      <SshZmodemDialog />

      {/* L1: Unsaved Remote Editor Tab Close Confirmation */}
      <ConfirmDialog
        open={pendingDirtyClose !== null}
        onClose={() => setPendingDirtyClose(null)}
        onConfirm={() => {
          if (pendingDirtyClose) executeClosePanel(pendingDirtyClose.tabId);
        }}
        tone="warning"
        title="存在未保存的远程文件修改"
        description="关闭后未保存的修改将丢失，确认关闭此编辑器标签页？"
        target={
          pendingDirtyClose
            ? { kind: "Remote File", name: pendingDirtyClose.path }
            : undefined
        }
        confirmLabel="确认关闭"
      />
    </div>
  );
}

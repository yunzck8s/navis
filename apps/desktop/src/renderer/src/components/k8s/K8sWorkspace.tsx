import {
  type DockviewApi,
  DockviewReact,
  type DockviewReadyEvent,
  type IDockviewHeaderActionsProps,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
  type IWatermarkPanelProps,
  themeDark,
  themeLight,
} from "dockview-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import "dockview-react/dist/styles/dockview.css";
import "@xterm/xterm/css/xterm.css";
import {
  ArrowDownLeft,
  Blocks,
  Columns2,
  FolderCog,
  LayoutDashboard,
  Network,
  Package,
  Table2,
  X,
} from "lucide-react";
import { isProdCluster } from "../../lib/k8sTheme";
import { cn } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";
import {
  type K8sDockTab,
  type K8sMainTab,
  useK8sStore,
} from "../../store/useK8sStore";
import { Button, ConfirmDialog } from "../ui";
import { NavisIcon } from "../ui/NavisIcon";
import { ClusterCatalog } from "./ClusterCatalog";
import { ClusterOverview } from "./ClusterOverview";
import { ClusterSelector } from "./ClusterSelector";
import { ClusterSettingsModal } from "./ClusterSettingsModal";
import { CustomResourcesView } from "./CustomResourcesView";
import { HelmView } from "./HelmView";
import {
  DOCK_TAB_DRAG_MIME,
  DOCK_TAB_DRAG_SOURCE_MAIN_MIME,
  DockTabContent,
  DockTabIcon,
  extractDockTabDragId,
  hasDockTabDrag,
  K8sBottomDock,
} from "./K8sBottomDock";
import { PortForwardsView } from "./PortForwardsView";
import { ResourceDetailDrawer } from "./ResourceDetailDrawer";
import { ResourceMetricsChart } from "./ResourceMetricsChart";
import { ResourceTable } from "./ResourceTable";
import { disposeTerminalSession } from "./TerminalTab";

interface K8sPanelParams {
  tabId: string;
}

const K8sPanelActionsContext = createContext<
  ((panelId: string) => void) | null
>(null);

function getMainTabIcon(tab: K8sMainTab) {
  switch (tab.type) {
    case "catalog":
      return <NavisIcon icon={FolderCog} scale="sm" />;
    case "overview":
      return <NavisIcon icon={LayoutDashboard} scale="sm" />;
    case "resources":
      return <NavisIcon icon={Table2} scale="sm" />;
    case "port-forwards":
      return <NavisIcon icon={Network} scale="sm" />;
    case "helm-releases":
    case "helm-charts":
      return <NavisIcon icon={Package} scale="sm" />;
    case "custom-resources":
      return <NavisIcon icon={Blocks} scale="sm" />;
    case "dock-tab":
      return null;
  }
}

function K8sPanelTab({ api, params }: IDockviewPanelHeaderProps<K8sPanelParams>) {
  const tab = useK8sStore((s) =>
    s.mainTabs.find((t) => t.id === params.tabId),
  );
  const tabCluster = useK8sStore((s) =>
    tab?.clusterId
      ? s.clusters.find((c) => c.id === tab.clusterId)
      : undefined,
  );
  const isProdTab = isProdCluster(tabCluster);
  const dockTab = useK8sStore((s) =>
    tab?.dockTabId
      ? s.dockTabs.find((d) => d.id === tab.dockTabId)
      : undefined,
  );
  const reattachDockTabToBottom = useK8sStore(
    (s) => s.reattachDockTabToBottom,
  );
  const closeMainTab = useK8sStore((s) => s.closeMainTab);
  const closeDockTab = useK8sStore((s) => s.closeDockTab);
  const requestClosePanel = useContext(K8sPanelActionsContext);

  const [isActive, setIsActive] = useState(api.isActive);

  useEffect(() => {
    setIsActive(api.isActive);
    const d = api.onDidActiveChange((ev) => setIsActive(ev.isActive));
    return () => d.dispose();
  }, [api]);

  const title = tab?.title ?? api.title ?? "Tab";

  const handleClose = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (requestClosePanel) {
      requestClosePanel(api.id);
      return;
    }
    if (dockTab) {
      if (dockTab.type === "pod-exec" || dockTab.type === "node-shell") {
        disposeTerminalSession(dockTab.id);
      }
      closeDockTab(dockTab.id);
    } else if (tab) {
      closeMainTab(tab.id);
    }
    api.close();
  };

  return (
    <div
      draggable={Boolean(dockTab)}
      onDragStart={(e) => {
        if (!dockTab) return;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(DOCK_TAB_DRAG_MIME, dockTab.id);
        e.dataTransfer.setData(DOCK_TAB_DRAG_SOURCE_MAIN_MIME, "1");
        e.dataTransfer.setData("text/plain", `navis-dock-tab:${dockTab.id}`);
      }}
      className={cn(
        "group relative flex h-full max-w-[240px] items-center gap-1.5 px-2.5 text-[12px] select-none transition-colors duration-[60ms]",
        !isActive && "hover:bg-[var(--bg-hover)]",
      )}
      style={{
        backgroundColor: isActive ? "var(--bg-canvas)" : undefined,
        color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
      }}
    >
      {isActive && (
        <span
          className="absolute right-0 bottom-0 left-0 h-[2px]"
          style={{
            backgroundColor: isProdTab ? "var(--sem-danger)" : "var(--ws-k8s)",
          }}
        />
      )}

      <span
        className="flex shrink-0 items-center"
        style={{
          color: isActive ? "var(--text-secondary)" : "var(--text-muted)",
        }}
      >
        {dockTab ? (
          <DockTabIcon type={dockTab.type} />
        ) : tab ? (
          getMainTabIcon(tab)
        ) : null}
      </span>

      <span className="truncate font-medium">{title}</span>

      {dockTab?.dirty && (
        <span
          data-testid={`main-dock-tab-dirty-${dockTab.id}`}
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: "var(--sem-warning)" }}
          title="存在未保存修改"
          aria-label="存在未保存修改"
        />
      )}

      {dockTab && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            reattachDockTabToBottom(dockTab.id);
          }}
          className="hidden size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-[var(--bg-hover)] group-hover:flex"
          title="Dock to Bottom"
          aria-label={`Dock ${title} to Bottom`}
        >
          <NavisIcon icon={ArrowDownLeft} scale="xs" />
        </button>
      )}

      <button
        type="button"
        onClick={handleClose}
        className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
        title="关闭标签"
        aria-label={`关闭 ${title}`}
      >
        <NavisIcon icon={X} scale="xs" />
      </button>
    </div>
  );
}

function splitActivePanelRight(api: DockviewApi): void {
  const st = useK8sStore.getState();
  const activePanel = api.activePanel ?? api.panels[0];
  const sourceTab = activePanel
    ? st.mainTabs.find((t) => t.id === activePanel.id)
    : undefined;
  const activeClusterId = st.activeClusterId ?? "";
  const newId = st.openMainTab(
    sourceTab && sourceTab.type !== "dock-tab"
      ? {
          type: sourceTab.type,
          clusterId: sourceTab.clusterId,
          gvr: sourceTab.gvr,
          title: sourceTab.title,
          crd: sourceTab.crd,
        }
      : {
          type: activeClusterId ? "overview" : "catalog",
          clusterId: activeClusterId,
          title: activeClusterId ? "Overview" : "Cluster Catalog",
        },
    { activate: true, allowDuplicate: true },
  );

  if (!api.getPanel(newId)) {
    const targetTab = useK8sStore
      .getState()
      .mainTabs.find((t) => t.id === newId);
    api.addPanel({
      id: newId,
      component: "k8sPanel",
      tabComponent: "k8sTab",
      title: targetTab?.title ?? "Split",
      params: { tabId: newId },
      ...(activePanel
        ? { position: { referencePanel: activePanel, direction: "right" } }
        : {}),
    });
  }
}

function K8sGroupHeaderActions({
  containerApi,
}: IDockviewHeaderActionsProps) {
  return (
    <div className="flex h-full items-center px-1.5">
      <button
        type="button"
        onClick={() => splitActivePanelRight(containerApi)}
        className="cds-ghost-btn cds-icon-press flex size-6 cursor-pointer items-center justify-center rounded"
        title="向右分屏 (Ctrl/Cmd+\)"
        aria-label="向右分屏"
      >
        <NavisIcon icon={Columns2} scale="sm" />
      </button>
    </div>
  );
}

function K8sWatermark(_props: IWatermarkPanelProps) {
  const openHomeView = useK8sStore((s) => s.openHomeView);

  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-secondary)",
      }}
    >
      <FolderCog className="size-10 opacity-40" />
      <div className="space-y-1">
        <p
          className="text-[14px] font-medium"
          style={{ color: "var(--text-primary)" }}
        >
          K8s 多集群工作台
        </p>
        <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
          从左侧集群导轨选择集群，或打开 Cluster Catalog 查看所有已发现集群。
        </p>
      </div>
      <Button
        variant="primary"
        size="sm"
        onClick={() => openHomeView()}
      >
        打开 Cluster Catalog
      </Button>
    </div>
  );
}

function K8sPanelContent({
  api,
  params,
}: IDockviewPanelProps<K8sPanelParams>) {
  const tab = useK8sStore((s) =>
    s.mainTabs.find((t) => t.id === params.tabId),
  );
  const dockTab = useK8sStore((s) =>
    tab?.dockTabId
      ? s.dockTabs.find((d) => d.id === tab.dockTabId)
      : undefined,
  );
  const namespacesByCluster = useK8sStore((s) => s.namespacesByCluster);
  const helmInitialSubTab = useK8sStore((s) => s.helmInitialSubTab);
  const openDockTab = useK8sStore((s) => s.openDockTab);
  const reattachDockTabToBottom = useK8sStore(
    (s) => s.reattachDockTabToBottom,
  );

  const [isPanelActive, setIsPanelActive] = useState(api.isActive);

  useEffect(() => {
    setIsPanelActive(api.isActive);
    const d = api.onDidActiveChange((ev) => setIsPanelActive(ev.isActive));
    return () => d.dispose();
  }, [api]);

  if (!tab) {
    return null;
  }

  return (
    <div
      className="relative flex h-full w-full overflow-hidden"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      <div className="min-w-0 flex-1 overflow-hidden">
        {tab.type === "catalog" && <ClusterCatalog tabId={tab.id} />}

        {tab.type === "overview" && (
          <ClusterOverview
            clusterId={tab.clusterId}
            tabId={tab.id}
            renderMetricsSlot={(overview) => (
              <ResourceMetricsChart
                clusterId={tab.clusterId}
                scope="cluster"
                overview={overview}
              />
            )}
          />
        )}

        {tab.type === "resources" && (
          <ResourceTable
            clusterId={tab.clusterId}
            gvr={tab.gvr ?? "v1/pods"}
            tabId={tab.id}
            title={tab.title}
            namespaced={
              tab.crd ? tab.crd.scope === "Namespaced" : undefined
            }
            printerColumns={tab.crd?.printerColumns}
          />
        )}

        {tab.type === "port-forwards" && (
          <PortForwardsView
            clusterId={tab.clusterId}
            tabId={tab.id}
            namespaces={namespacesByCluster[tab.clusterId]}
          />
        )}

        {(tab.type === "helm-releases" || tab.type === "helm-charts") && (
          <HelmView
            clusterId={tab.clusterId}
            namespaces={namespacesByCluster[tab.clusterId]}
            initialTab={tab.type === "helm-charts" ? "charts" : helmInitialSubTab}
            onOpenHelmDockTab={(payload) => {
              openDockTab({
                type: "helm-action",
                clusterId: payload.clusterId,
                title: `${payload.mode === "install" ? "Install" : "Upgrade"} ${payload.releaseName || payload.chart || "Chart"}`,
                helmMode: payload.mode,
                helmChart: payload.chart,
                helmVersion: payload.version,
                helmReleaseName: payload.releaseName,
                namespace: payload.namespace,
                initialYaml: payload.valuesYaml,
              });
            }}
          />
        )}

        {tab.type === "custom-resources" && (
          <CustomResourcesView
            clusterId={tab.clusterId}
            tabId={tab.id}
            initialCrd={tab.crd}
          />
        )}

        {tab.type === "dock-tab" && dockTab && (
          <div className="flex h-full flex-col">
            <div
              className="flex items-center justify-between border-b px-3 py-1 text-[11px]"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <span>已拆出至主工作区分屏</span>
              <button
                type="button"
                onClick={() => reattachDockTabToBottom(dockTab.id)}
                className="cds-ghost-btn flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <ArrowDownLeft className="size-3" />
                <span>Dock to Bottom</span>
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <DockTabContent
                tab={dockTab}
                active={isPanelActive}
                onClose={() => reattachDockTabToBottom(dockTab.id)}
              />
            </div>
          </div>
        )}
      </div>

      {/* Tab-scoped Slide-over Detail Drawer */}
      <ResourceDetailDrawer tabId={tab.id} />
    </div>
  );
}

const DOCKVIEW_COMPONENTS = {
  k8sPanel: K8sPanelContent,
};

const DOCKVIEW_TAB_COMPONENTS = {
  k8sTab: K8sPanelTab,
};

export interface K8sWorkspaceProps {
  className?: string;
}

export function K8sWorkspace({ className }: K8sWorkspaceProps) {
  const theme = useAppStore((s) => s.theme);
  const activeView = useAppStore((s) => s.activeView);
  const activeRailView = useK8sStore((s) => s.activeRailView);
  const clusters = useK8sStore((s) => s.clusters);
  const activeClusterId = useK8sStore((s) => s.activeClusterId);
  const mainTabs = useK8sStore((s) => s.mainTabs);
  const activeMainTabId = useK8sStore((s) => s.activeMainTabId);
  const bootstrapK8s = useK8sStore((s) => s.bootstrapK8s);
  const setActiveMainTab = useK8sStore((s) => s.setActiveMainTab);
  const closeMainTab = useK8sStore((s) => s.closeMainTab);
  const closeDockTab = useK8sStore((s) => s.closeDockTab);
  const detachDockTabToMain = useK8sStore((s) => s.detachDockTabToMain);
  const splitRequestSeq = useK8sStore((s) => s.splitRequestSeq);

  const dockviewApiRef = useRef<DockviewApi | null>(null);
  const syncingStoreToDockviewRef = useRef(false);
  const lastSplitSeqRef = useRef(splitRequestSeq);
  const [mainDropOver, setMainDropOver] = useState(false);
  const [pendingClosePanel, setPendingClosePanel] = useState<{
    panelId: string;
    dockTab: K8sDockTab;
  } | null>(null);

  const executeClosePanel = useCallback(
    (panelId: string) => {
      const st = useK8sStore.getState();
      const targetTab = st.mainTabs.find((t) => t.id === panelId);
      if (targetTab?.dockTabId) {
        const dt = st.dockTabs.find((d) => d.id === targetTab.dockTabId);
        if (dt && (dt.type === "pod-exec" || dt.type === "node-shell")) {
          disposeTerminalSession(dt.id);
        }
        closeDockTab(targetTab.dockTabId);
      } else if (targetTab) {
        closeMainTab(targetTab.id);
      }
      dockviewApiRef.current?.getPanel(panelId)?.api.close();
    },
    [closeDockTab, closeMainTab],
  );

  const requestClosePanel = useCallback(
    (panelId: string) => {
      const st = useK8sStore.getState();
      const targetTab = st.mainTabs.find((t) => t.id === panelId);
      if (targetTab?.dockTabId) {
        const dt = st.dockTabs.find((d) => d.id === targetTab.dockTabId);
        if (dt?.dirty) {
          setPendingClosePanel({ panelId, dockTab: dt });
          return;
        }
      }
      executeClosePanel(panelId);
    },
    [executeClosePanel],
  );

  const isDark = useMemo(() => {
    if (theme === "dark") return true;
    if (theme === "light") return false;
    if (typeof document !== "undefined") {
      return document.documentElement.classList.contains("dark");
    }
    return true;
  }, [theme]);

  useEffect(() => {
    void bootstrapK8s();
  }, [bootstrapK8s]);

  const syncTabsToDockview = useCallback((api: DockviewApi) => {
    const state = useK8sStore.getState();
    const tabs = state.mainTabs.filter((t) => t.type !== "catalog");
    const activeId = state.activeMainTabId;

    syncingStoreToDockviewRef.current = true;
    try {
      const targetIds = new Set(tabs.map((t) => t.id));
      for (const existing of [...api.panels]) {
        if (!targetIds.has(existing.id)) {
          existing.api.close();
        }
      }

      for (const tab of tabs) {
        const panel = api.getPanel(tab.id);
        if (!panel) {
          const activePanel = api.activePanel;
          const shouldSplitRight =
            tab.type === "dock-tab" &&
            activePanel !== undefined &&
            api.groups.length === 1;

          api.addPanel({
            id: tab.id,
            component: "k8sPanel",
            tabComponent: "k8sTab",
            title: tab.title,
            params: { tabId: tab.id },
            ...(shouldSplitRight
              ? {
                  position: {
                    referencePanel: activePanel,
                    direction: "right",
                  },
                }
              : {}),
          });
        } else if (panel.title !== tab.title) {
          panel.api.setTitle(tab.title);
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
        if (ev.panel) {
          setActiveMainTab(ev.panel.id);
        }
      });

      api.onDidRemovePanel((panel) => {
        if (syncingStoreToDockviewRef.current) return;
        const st = useK8sStore.getState();
        const removedTab = st.mainTabs.find((t) => t.id === panel.id);
        if (!removedTab) return;
        if (removedTab.dockTabId) {
          const dt = st.dockTabs.find((d) => d.id === removedTab.dockTabId);
          if (dt && (dt.type === "pod-exec" || dt.type === "node-shell")) {
            disposeTerminalSession(dt.id);
          }
          closeDockTab(removedTab.dockTabId);
        } else {
          closeMainTab(panel.id);
        }
      });
    },
    [syncTabsToDockview, setActiveMainTab, closeMainTab, closeDockTab],
  );

  useEffect(() => {
    const api = dockviewApiRef.current;
    if (!api) return;
    syncTabsToDockview(api);
  }, [mainTabs, activeMainTabId, syncTabsToDockview]);

  useEffect(() => {
    if (splitRequestSeq === lastSplitSeqRef.current) return;
    lastSplitSeqRef.current = splitRequestSeq;
    const api = dockviewApiRef.current;
    if (api) {
      splitActivePanelRight(api);
    }
  }, [splitRequestSeq]);

  // Global K8s workspace shortcuts (Ctrl+W / Ctrl+\ / Ctrl+1..9) gated by activeView === "k8s"
  useEffect(() => {
    if (activeView !== "k8s" || activeRailView !== "cluster") return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          target.closest("[data-shortcut-recorder='true']") ||
          target.closest(".xterm") ||
          target.closest(".monaco-editor"))
      ) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;

      if (e.key.toLowerCase() === "w") {
        const api = dockviewApiRef.current;
        const activePanel = api?.activePanel;
        if (activePanel) {
          e.preventDefault();
          requestClosePanel(activePanel.id);
        }
      } else if (e.key === "\\") {
        const api = dockviewApiRef.current;
        if (api) {
          e.preventDefault();
          splitActivePanelRight(api);
        }
      } else if (/^[1-9]$/.test(e.key)) {
        const api = dockviewApiRef.current;
        const group = api?.activeGroup ?? api?.groups[0];
        const idx = Number.parseInt(e.key, 10) - 1;
        const targetPanel = group?.panels[idx];
        if (targetPanel) {
          e.preventDefault();
          targetPanel.api.setActive();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeView, activeRailView, requestClosePanel]);

  const activeCluster = useMemo(
    () => clusters.find((c) => c.id === activeClusterId) ?? null,
    [clusters, activeClusterId],
  );
  const isActiveProdCluster =
    activeRailView === "cluster" && isProdCluster(activeCluster);

  return (
    <div
      data-testid="k8s-workspace"
      data-density="compact"
      data-prod-cluster={isActiveProdCluster ? "true" : undefined}
      data-keyboard-shortcut-scope="k8s-main-view"
      className={cn(
        "flex h-full min-h-0 flex-1 flex-col overflow-hidden outline-none",
        className,
      )}
      style={{
        backgroundColor: "var(--bg-canvas)",
        // Override dockview variables to match Navis solid mineral tokens (opaque surface, no glass blur)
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
      {/* PROD cluster 2px safety danger hairline indicator */}
      {isActiveProdCluster && (
        <div
          data-testid="k8s-prod-hairline"
          aria-hidden="true"
          className="h-[2px] w-full shrink-0"
          style={{ backgroundColor: "var(--sem-danger)" }}
        />
      )}
      {activeRailView === "home" && (
        <ClusterCatalog className="min-h-0 flex-1" />
      )}

      {/* Multi-group Split Panes (hidden when Home view is active, preserving Dockview state) */}
      <div
        data-testid="k8s-main-split-area"
        className={cn(
          "relative min-h-0 flex-1 overflow-hidden",
          activeRailView === "home" && "hidden",
        )}
        onDragOver={(e) => {
          if (hasDockTabDrag(e.dataTransfer, "bottom")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (!mainDropOver) setMainDropOver(true);
          }
        }}
        onDragLeave={() => setMainDropOver(false)}
        onDrop={(e) => {
          setMainDropOver(false);
          if (!hasDockTabDrag(e.dataTransfer, "bottom")) return;
          const dockTabId = extractDockTabDragId(e.dataTransfer);
          if (dockTabId) {
            e.preventDefault();
            detachDockTabToMain(dockTabId);
          }
        }}
      >
        <K8sPanelActionsContext.Provider value={requestClosePanel}>
          <DockviewReact
            theme={isDark ? themeDark : themeLight}
            components={DOCKVIEW_COMPONENTS}
            tabComponents={DOCKVIEW_TAB_COMPONENTS}
            rightHeaderActionsComponent={K8sGroupHeaderActions}
            watermarkComponent={K8sWatermark}
            onReady={handleDockviewReady}
          />
        </K8sPanelActionsContext.Provider>
        {mainDropOver && (
          <div
            className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center border-2 border-dashed"
            style={{
              borderColor: "var(--accent)",
              backgroundColor: "var(--accent-soft)",
            }}
          >
            <span
              className="rounded-lg px-3 py-1.5 text-[12px] font-medium"
              style={{
                backgroundColor: "var(--bg-elevated)",
                color: "var(--accent)",
              }}
            >
              松开以拆出至主工作区分屏
            </span>
          </div>
        )}
      </div>

      {/* Collapsible / Detachable Bottom Dock (kept mounted on Home view to preserve logs/terminals/YAML) */}
      <div
        data-testid="k8s-bottom-dock-container"
        className={activeRailView === "home" ? "hidden" : "shrink-0"}
      >
        <K8sBottomDock visible={activeRailView !== "home"} />
      </div>

      {/* Cluster Quick Selector (Ctrl/Cmd+P) & Cluster Settings Modal */}
      <ClusterSelector />
      <ClusterSettingsModal />

      {/* L1: Unsaved Dirty Detached Dock Tab Close Confirmation */}
      <ConfirmDialog
        open={pendingClosePanel !== null}
        onClose={() => setPendingClosePanel(null)}
        onConfirm={() => {
          if (pendingClosePanel) {
            executeClosePanel(pendingClosePanel.panelId);
          }
        }}
        tone="warning"
        title="存在未保存的 YAML 修改"
        description="关闭后未应用的修改将丢失，确认关闭此标签页？"
        target={
          pendingClosePanel
            ? {
                namespace: pendingClosePanel.dockTab.namespace,
                name: pendingClosePanel.dockTab.title,
              }
            : undefined
        }
        confirmLabel="确认关闭"
      />
    </div>
  );
}

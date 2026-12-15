import {
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  FileText,
  Package,
  Plus,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type K8sDockTab, useK8sStore } from "../../store/useK8sStore";
import { ConfirmDialog, IconButton, SplitHandle, Tooltip } from "../ui";
import { HelmInstallUpgradeTab } from "./HelmView";
import { PodLogsTab } from "./PodLogsTab";
import { disposeTerminalSession, TerminalTab } from "./TerminalTab";
import { YamlEditorTab } from "./YamlEditorTab";

export function DockTabIcon({ type }: { type: K8sDockTab["type"] }) {
  switch (type) {
    case "pod-logs":
      return <FileText className="size-3.5 shrink-0" />;
    case "pod-exec":
    case "node-shell":
      return <TerminalIcon className="size-3.5 shrink-0" />;
    case "yaml-editor":
      return <Code2 className="size-3.5 shrink-0" />;
    case "helm-action":
      return <Package className="size-3.5 shrink-0" />;
  }
}

export interface DockTabContentProps {
  tab: K8sDockTab;
  active: boolean;
  onClose?: () => void;
}

export function DockTabContent({ tab, active, onClose }: DockTabContentProps) {
  switch (tab.type) {
    case "pod-logs":
      return (
        <PodLogsTab
          tabId={tab.id}
          clusterId={tab.clusterId}
          namespace={tab.namespace ?? "default"}
          pod={tab.pod ?? tab.resourceName ?? ""}
          containers={tab.containers}
          initialContainer={tab.container}
        />
      );
    case "pod-exec":
    case "node-shell":
      return (
        <TerminalTab
          tabId={tab.id}
          mode={tab.type === "node-shell" ? "node_shell" : "pod_exec"}
          clusterId={tab.clusterId}
          namespace={tab.namespace}
          pod={tab.pod}
          container={tab.container}
          nodeName={tab.nodeName}
          active={active}
        />
      );
    case "yaml-editor":
      return (
        <YamlEditorTab
          tabId={tab.id}
          clusterId={tab.clusterId}
          gvr={tab.gvr}
          namespace={tab.namespace}
          name={tab.resourceName}
          initialYaml={tab.initialYaml}
          isCreate={tab.isNewResource}
          onClose={onClose}
        />
      );
    case "helm-action":
      return (
        <HelmInstallUpgradeTab
          clusterId={tab.clusterId}
          mode={tab.helmMode ?? "install"}
          initialChart={tab.helmChart ?? ""}
          initialVersion={tab.helmVersion}
          initialReleaseName={tab.helmReleaseName}
          initialNamespace={tab.namespace ?? "default"}
          initialValuesYaml={tab.initialYaml}
          onSuccess={() => useK8sStore.getState().notifyHelmChanged()}
          onClose={onClose}
        />
      );
  }
}

export const DOCK_AUTO_COLLAPSE_THRESHOLD_PX = 80;
export const DOCK_TAB_DRAG_MIME = "application/x-navis-k8s-dock-tab";
export const DOCK_TAB_DRAG_SOURCE_BOTTOM_MIME =
  "application/x-navis-k8s-dock-source-bottom";
export const DOCK_TAB_DRAG_SOURCE_MAIN_MIME =
  "application/x-navis-k8s-dock-source-main";

export function hasDockTabDrag(
  dt: DataTransfer | null | undefined,
  fromSource?: "bottom" | "main",
): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  if (!types.includes(DOCK_TAB_DRAG_MIME)) return false;
  if (fromSource === "bottom") {
    return types.includes(DOCK_TAB_DRAG_SOURCE_BOTTOM_MIME);
  }
  if (fromSource === "main") {
    return types.includes(DOCK_TAB_DRAG_SOURCE_MAIN_MIME);
  }
  return true;
}

export function extractDockTabDragId(
  dt: DataTransfer | null | undefined,
): string | null {
  if (!dt) return null;
  const direct = dt.getData(DOCK_TAB_DRAG_MIME);
  if (direct) return direct;
  const plain = dt.getData("text/plain");
  if (plain.startsWith("navis-dock-tab:")) {
    return plain.slice("navis-dock-tab:".length) || null;
  }
  return null;
}

export interface K8sBottomDockProps {
  visible?: boolean;
}

export function K8sBottomDock({ visible = true }: K8sBottomDockProps) {
  const dockTabs = useK8sStore((s) => s.dockTabs);
  const activeDockTabId = useK8sStore((s) => s.activeDockTabId);
  const dockCollapsed = useK8sStore((s) => s.dockCollapsed);
  const dockHeight = useK8sStore((s) => s.dockHeight);
  const activeClusterId = useK8sStore((s) => s.activeClusterId);
  const setActiveDockTab = useK8sStore((s) => s.setActiveDockTab);
  const closeDockTab = useK8sStore((s) => s.closeDockTab);
  const setDockCollapsed = useK8sStore((s) => s.setDockCollapsed);
  const toggleDockCollapsed = useK8sStore((s) => s.toggleDockCollapsed);
  const setDockHeight = useK8sStore((s) => s.setDockHeight);
  const detachDockTabToMain = useK8sStore((s) => s.detachDockTabToMain);
  const reattachDockTabToBottom = useK8sStore(
    (s) => s.reattachDockTabToBottom,
  );
  const openDockTab = useK8sStore((s) => s.openDockTab);

  const attachedTabs = useMemo(
    () => dockTabs.filter((t) => !t.detached),
    [dockTabs],
  );

  const resolvedActiveTab = useMemo(
    () =>
      attachedTabs.find((t) => t.id === activeDockTabId) ??
      attachedTabs[0] ??
      null,
    [attachedTabs, activeDockTabId],
  );

  const [isDropOver, setIsDropOver] = useState(false);
  const [pendingCloseTab, setPendingCloseTab] = useState<K8sDockTab | null>(
    null,
  );

  const executeCloseTab = useCallback(
    (tab: K8sDockTab) => {
      if (tab.type === "pod-exec" || tab.type === "node-shell") {
        disposeTerminalSession(tab.id);
      }
      closeDockTab(tab.id);
    },
    [closeDockTab],
  );

  const handleCloseTab = useCallback(
    (tab: K8sDockTab) => {
      const latest =
        useK8sStore.getState().dockTabs.find((t) => t.id === tab.id) ?? tab;
      if (latest.dirty) {
        setPendingCloseTab(latest);
        return;
      }
      executeCloseTab(latest);
    },
    [executeCloseTab],
  );

  const cycleTab = useCallback(
    (delta: -1 | 1) => {
      if (attachedTabs.length <= 1 || !resolvedActiveTab) return;
      const idx = attachedTabs.findIndex((t) => t.id === resolvedActiveTab.id);
      const nextIdx =
        (idx + delta + attachedTabs.length) % attachedTabs.length;
      setActiveDockTab(attachedTabs[nextIdx].id);
    },
    [attachedTabs, resolvedActiveTab, setActiveDockTab],
  );

  // Sync toast bottom offset so ToastViewport never covers dock controls
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const bottomPx = !visible
      ? 20
      : attachedTabs.length === 0
        ? 20
        : dockCollapsed
          ? 52
          : dockHeight + 16;
    document.documentElement.style.setProperty(
      "--navis-toast-bottom",
      `${bottomPx}px`,
    );
    return () => {
      document.documentElement.style.removeProperty("--navis-toast-bottom");
    };
  }, [visible, attachedTabs.length, dockCollapsed, dockHeight]);

  // Scoped keyboard shortcuts for Bottom Dock
  const dockRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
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
      if (e.shiftKey && e.key === "Escape") {
        e.preventDefault();
        setDockCollapsed(true);
      } else if (e.ctrlKey && e.key === ".") {
        e.preventDefault();
        cycleTab(1);
      } else if (e.ctrlKey && e.key === ",") {
        e.preventDefault();
        cycleTab(-1);
      }
    };
    el.addEventListener("keydown", onKeyDown);
    return () => el.removeEventListener("keydown", onKeyDown);
  }, [cycleTab, setDockCollapsed]);

  return (
    <div
      ref={dockRef}
      data-keyboard-shortcut-scope="k8s-dock"
      className="flex shrink-0 flex-col border-t"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-subtle)",
      }}
    >
      {/* Drag Sash */}
      <SplitHandle
        orientation="horizontal"
        ariaLabel="调整 Bottom Dock 高度"
        onResizeDelta={(delta) => {
          const currentH = useK8sStore.getState().dockCollapsed
            ? 0
            : useK8sStore.getState().dockHeight;
          const nextH = currentH - delta;
          if (nextH < DOCK_AUTO_COLLAPSE_THRESHOLD_PX) {
            setDockCollapsed(true);
          } else {
            setDockCollapsed(false);
            setDockHeight(nextH);
          }
        }}
        onReset={() => toggleDockCollapsed()}
      />

      {/* Dock Header / Multi-tab Bar */}
      <div
        data-testid="k8s-dock-tabbar"
        onDragOver={(e) => {
          if (hasDockTabDrag(e.dataTransfer, "main")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (!isDropOver) setIsDropOver(true);
          }
        }}
        onDragLeave={() => setIsDropOver(false)}
        onDrop={(e) => {
          setIsDropOver(false);
          if (!hasDockTabDrag(e.dataTransfer)) return;
          const dockTabId = extractDockTabDragId(e.dataTransfer);
          if (dockTabId) {
            e.preventDefault();
            reattachDockTabToBottom(dockTabId);
          }
        }}
        className="flex h-8 items-center justify-between gap-2 border-b px-2 transition-colors"
        style={{
          borderColor: isDropOver ? "var(--accent)" : "var(--border-subtle)",
          backgroundColor: isDropOver ? "var(--accent-soft)" : undefined,
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {attachedTabs.length === 0 ? (
            <span
              className="px-2 text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              Bottom Dock（打开 Pod Logs、Exec Terminal、YAML 或 Helm 时显示）
            </span>
          ) : (
            attachedTabs.map((tab) => {
              const isActive =
                !dockCollapsed && resolvedActiveTab?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData(DOCK_TAB_DRAG_MIME, tab.id);
                    e.dataTransfer.setData(DOCK_TAB_DRAG_SOURCE_BOTTOM_MIME, "1");
                    e.dataTransfer.setData(
                      "text/plain",
                      `navis-dock-tab:${tab.id}`,
                    );
                  }}
                  onClick={() => setActiveDockTab(tab.id)}
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setActiveDockTab(tab.id);
                    }
                  }}
                  className="group flex h-6 max-w-[220px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors"
                  style={{
                    backgroundColor: isActive
                      ? "var(--bg-active)"
                      : "transparent",
                    borderColor: isActive
                      ? "var(--border-default)"
                      : "transparent",
                    color: isActive
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                  }}
                >
                  <DockTabIcon type={tab.type} />
                  <span className="truncate">{tab.title}</span>
                  {tab.dirty && (
                    <span
                      data-testid={`dock-tab-dirty-${tab.id}`}
                      className="size-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: "var(--warning)" }}
                      title="存在未保存修改"
                      aria-label="存在未保存修改"
                    />
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      detachDockTabToMain(tab.id);
                    }}
                    className="hidden size-4 items-center justify-center rounded hover:bg-[var(--bg-hover)] group-hover:flex"
                    title="Detach to Main Split"
                    aria-label={`Detach ${tab.title} to Main Split`}
                  >
                    <ArrowUpRight className="size-3" />
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCloseTab(tab);
                    }}
                    className="flex size-4 items-center justify-center rounded opacity-65 hover:bg-[var(--bg-hover)] hover:opacity-100"
                    title="关闭标签"
                    aria-label={`关闭 ${tab.title}`}
                  >
                    <X className="size-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Right Controls */}
        <div className="flex shrink-0 items-center gap-1">
          {attachedTabs.length > 1 && (
            <>
              <button
                type="button"
                onClick={() => cycleTab(-1)}
                className="cds-ghost-btn flex size-6 items-center justify-center rounded"
                title="上一个 Dock 标签 (Ctrl+,)"
                aria-label="上一个 Dock 标签"
              >
                <ChevronLeft className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => cycleTab(1)}
                className="cds-ghost-btn flex size-6 items-center justify-center rounded"
                title="下一个 Dock 标签 (Ctrl+.)"
                aria-label="下一个 Dock 标签"
              >
                <ChevronRight className="size-3.5" />
              </button>
            </>
          )}

          {activeClusterId && (
            <button
              type="button"
              onClick={() =>
                openDockTab({
                  type: "yaml-editor",
                  clusterId: activeClusterId,
                  title: "Create YAML",
                  isNewResource: true,
                })
              }
              className="cds-ghost-btn flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]"
              title="新建 YAML 资源"
            >
              <Plus className="size-3" />
              <span>YAML</span>
            </button>
          )}

          {resolvedActiveTab && !dockCollapsed && (
            <button
              type="button"
              onClick={() => detachDockTabToMain(resolvedActiveTab.id)}
              className="cds-ghost-btn flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]"
              title="Detach to Main Split"
            >
              <ArrowUpRight className="size-3" />
              <span>Detach</span>
            </button>
          )}

          <Tooltip
            content={dockCollapsed ? "展开 Bottom Dock" : "折叠 Bottom Dock"}
          >
            <IconButton
              size="xs"
              variant="ghost"
              onClick={() => toggleDockCollapsed()}
              aria-label={dockCollapsed ? "展开 Bottom Dock" : "折叠 Bottom Dock"}
              icon={
                dockCollapsed ? (
                  <ChevronUp className="size-3.5" />
                ) : (
                  <ChevronDown className="size-3.5" />
                )
              }
            />
          </Tooltip>
        </div>
      </div>

      {/* Dock Body — keep mounted tab bodies alive across collapse and tab switches */}
      {attachedTabs.length > 0 && (
        <div
          data-testid="k8s-dock-body"
          className={
            dockCollapsed ? "hidden" : "relative min-h-0 overflow-hidden"
          }
          style={dockCollapsed ? undefined : { height: `${dockHeight}px` }}
        >
          {attachedTabs.map((tab) => {
            const isActive =
              visible && !dockCollapsed && resolvedActiveTab?.id === tab.id;
            return (
              <div
                key={tab.id}
                className="h-full w-full"
                style={{ display: isActive ? "block" : "none" }}
              >
                <DockTabContent
                  tab={tab}
                  active={isActive}
                  onClose={() => handleCloseTab(tab)}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* L1: Unsaved Dirty Tab Close Confirmation */}
      <ConfirmDialog
        open={pendingCloseTab !== null}
        onClose={() => setPendingCloseTab(null)}
        onConfirm={() => {
          if (pendingCloseTab) {
            executeCloseTab(pendingCloseTab);
          }
        }}
        tone="warning"
        title="存在未保存的 YAML 修改"
        description="关闭后未应用的修改将丢失，确认关闭此标签页？"
        target={
          pendingCloseTab
            ? {
                namespace: pendingCloseTab.namespace,
                name: pendingCloseTab.title,
              }
            : undefined
        }
        confirmLabel="确认关闭"
      />
    </div>
  );
}

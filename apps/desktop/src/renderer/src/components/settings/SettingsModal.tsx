import { ArrowLeft, Plus, RefreshCw, Search, X } from "lucide-react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { MOTION_EASE, MOTION_SPRING } from "../../lib/motion/presets";
import {
  backdropVariants,
  dialogPanelVariants,
} from "../../lib/motion/variants";
import { useAppStore } from "../../store/useAppStore";
import { NavisIcon } from "../ui/NavisIcon";
import { DeviceStorageDialog } from "./DeviceStorageDialog";
import { StorageRelocateDialog } from "./StorageRelocateDialog";
import { SETTINGS_NAV, SETTINGS_SEARCH_CATALOG } from "./searchCatalog";
import { AgentsTab } from "./tabs/AgentsTab";
import { AppearanceTab } from "./tabs/AppearanceTab";
import { CapabilitiesTab } from "./tabs/CapabilitiesTab";
import { CoworkTab } from "./tabs/CoworkTab";
import { type CustomizeSubTab, CustomizeTab } from "./tabs/CustomizeTab";
import { DesktopAppTab } from "./tabs/DesktopAppTab";
import { DeveloperTab } from "./tabs/DeveloperTab";
import { K8sTab } from "./tabs/K8sTab";
import { ModelsTab } from "./tabs/ModelsTab";
import { NotificationsTab } from "./tabs/NotificationsTab";
import { PersonalizationTab } from "./tabs/PersonalizationTab";
import { PrivacyTab } from "./tabs/PrivacyTab";
import { SshTab } from "./tabs/SshTab";
import { UsageTab } from "./tabs/UsageTab";

const GROUPS: Array<0 | 1 | 2 | 3> = [0, 1, 2, 3];

const supportsExitPresence =
  typeof Element !== "undefined" &&
  typeof Element.prototype.animate === "function";

export function SettingsModal() {
  const initialized = useAppStore((s) => s.initialized);
  const open = useAppStore((s) => s.settingsOpen);
  const closeSettings = useAppStore((s) => s.closeSettings);
  const settingsTab = useAppStore((s) => s.settingsTab);
  const setSettingsTab = useAppStore((s) => s.setSettingsTab);
  const prewarmSettings = useAppStore((s) => s.prewarmSettings);
  const profiles = useAppStore((s) => s.profiles);
  const refreshModelsAndAuth = useAppStore((s) => s.refreshModelsAndAuth);

  const [showAddProvider, setShowAddProvider] = useState(false);
  const [customizeSubTab, setCustomizeSubTab] =
    useState<CustomizeSubTab>("mcp");
  const [desktopDrillIn, setDesktopDrillIn] = useState<string | null>(null);
  const [storageDialogOpen, setStorageDialogOpen] = useState(false);
  const [relocateDialogOpen, setRelocateDialogOpen] = useState(false);

  const [settingsSearch, setSettingsSearch] = useState("");
  const [highlightedAnchor, setHighlightedAnchor] = useState<string | null>(
    null,
  );
  const [settleTimedOut, setSettleTimedOut] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);

  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setShowAddProvider(false);
      setDesktopDrillIn(null);
      setStorageDialogOpen(false);
      setRelocateDialogOpen(false);
      setSettingsSearch("");
      setHighlightedAnchor(null);
      setSettleTimedOut(false);
      return;
    }
    prewarmSettings();
  }, [open, prewarmSettings]);

  useEffect(() => {
    if (settingsTab !== "models") {
      setShowAddProvider(false);
    }
    if (settingsTab !== "desktop") {
      setDesktopDrillIn(null);
    }
  }, [settingsTab]);

  useEffect(() => {
    if (!open || initialized) {
      setSettleTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setSettleTimedOut(true), 500);
    return () => clearTimeout(timer);
  }, [open, initialized]);

  useEffect(() => {
    if (bodyScrollRef.current && !highlightedAnchor) {
      bodyScrollRef.current.scrollTop = 0;
    }
  }, [settingsTab, highlightedAnchor]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const searchMatches = useMemo(() => {
    const q = settingsSearch.trim().toLowerCase();
    if (!q) return [];
    return SETTINGS_SEARCH_CATALOG.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q),
    );
  }, [settingsSearch]);

  if (!supportsExitPresence && !open) return null;

  const jumpToItem = (item: (typeof SETTINGS_SEARCH_CATALOG)[number]) => {
    setSettingsTab(item.tab);
    if (item.tab === "models") {
      setShowAddProvider(item.id === "api-templates");
    }
    if (item.tab === "customize" && (item.subTab === "mcp" || item.subTab === "skills")) {
      setCustomizeSubTab(item.subTab);
    }
    if (item.tab === "desktop") {
      setDesktopDrillIn(item.drillIn ?? null);
    }
    setSettingsSearch("");
    setHighlightedAnchor(item.id);
    requestAnimationFrame(() => {
      const target = document.getElementById(`settings-anchor-${item.id}`);
      target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    });
    setTimeout(() => {
      setHighlightedAnchor((cur) => (cur === item.id ? null : cur));
    }, 2000);
  };

  const handleRefreshModels = async () => {
    setRefreshingModels(true);
    try {
      await refreshModelsAndAuth();
    } finally {
      setRefreshingModels(false);
    }
  };

  const activeNav = SETTINGS_NAV.find((n) => n.id === settingsTab);
  const paneTitle =
    settingsTab === "models"
      ? showAddProvider
        ? "添加模型供应商"
        : "已添加的模型供应商"
      : (activeNav?.label ?? "设置");

  const waitingColdSettle = !initialized && profiles.length === 0;

  const modalNode = open ? (
    <motion.div
      key="settings-modal-backdrop"
      data-testid="settings-modal"
      variants={backdropVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{
        backgroundColor: "var(--bg-scrim)",
        backdropFilter: "blur(3px)",
      }}
      onClick={closeSettings}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        variants={dialogPanelVariants}
        initial="initial"
        animate="animate"
        exit="exit"
        className="grid h-[min(800px,calc(100dvh-2.5rem))] w-[calc(100vw-2rem)] max-w-[1024px] grid-cols-[212px_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-2xl border border-[var(--border-default)]"
        style={{
          backgroundColor: "var(--bg-canvas)",
          boxShadow: "var(--shadow-lg), var(--specular-popover)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Spanning Top Header */}
        <div
          data-testid="settings-top-row"
          className="col-span-full row-start-1 flex min-h-12 items-center justify-between border-b border-[var(--border-subtle)] pr-3 pl-5"
          style={{
            backgroundColor: "var(--bg-sidebar)",
          }}
        >
          <div className="flex items-center gap-3">
            <span
              className="text-[15px] font-semibold leading-5"
              style={{ color: "var(--text-primary)" }}
            >
              设置
            </span>
          </div>

          <button
            type="button"
            onClick={closeSettings}
            data-testid="close-settings-btn"
            className="cds-ghost-btn cds-icon-press flex size-7 items-center justify-center rounded-md"
            style={{ color: "var(--text-muted)" }}
            aria-label="关闭设置"
          >
            <NavisIcon icon={X} scale="md" />
          </button>
        </div>

        {/* Left 212px Navigation Sidebar with Search + 4 Hairline-Separated Groups */}
        <nav
          data-testid="settings-sidebar"
          className="row-start-2 flex min-h-0 w-[212px] flex-col border-r border-[var(--border-subtle)]"
          style={{
            backgroundColor: "var(--bg-sidebar)",
          }}
          aria-label="设置分类"
        >
          {/* Search Input (Ctrl+F) */}
          <div className="px-3 pt-3.5 pb-2">
            <div className="relative">
              <NavisIcon
                icon={Search}
                scale="sm"
                className="pointer-events-none absolute top-2.5 left-2.5"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                ref={searchInputRef}
                type="text"
                data-testid="settings-search-input"
                value={settingsSearch}
                onChange={(e) => setSettingsSearch(e.target.value)}
                placeholder="搜索设置 (Ctrl+F)"
                aria-label="搜索设置项"
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] pr-2 pl-8 text-[12.5px] outline-none focus:border-[var(--border-focus)]"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          </div>

          {/* Grouped Navigation List with shared layoutId indicator */}
          <LayoutGroup id="settings-nav">
            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 pt-1 pb-4">
              {GROUPS.map((groupId, gIdx) => {
                const items = SETTINGS_NAV.filter((n) => n.group === groupId);
                return (
                  <div key={groupId} data-settings-nav-group={groupId}>
                    {gIdx > 0 && (
                      <div
                        data-testid={`settings-group-divider-${groupId}`}
                        className="mx-1.5 mb-2.5 border-t border-[var(--border-subtle)]"
                      />
                    )}
                    <div className="space-y-0.5">
                      {items.map((item) => {
                        const active = settingsTab === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setSettingsTab(item.id);
                              setSettingsSearch("");
                            }}
                            data-testid={`settings-tab-${item.id}`}
                            data-active={active ? "true" : undefined}
                            className="cds-ghost-btn relative flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2 py-1 text-[13px]"
                            style={{
                              color: active
                                ? "var(--text-primary)"
                                : "var(--text-secondary)",
                              fontWeight: active ? 500 : 400,
                            }}
                          >
                            {active && (
                              <motion.span
                                layoutId="settings-nav-active"
                                transition={MOTION_SPRING.snappy}
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-0 rounded-lg"
                                style={{
                                  backgroundColor: "var(--bg-active)",
                                }}
                              >
                                <span
                                  className="absolute top-1.5 bottom-1.5 left-0 w-[2.5px] rounded-r-full"
                                  style={{ backgroundColor: "var(--accent)" }}
                                />
                              </motion.span>
                            )}
                            <NavisIcon
                              icon={item.icon}
                              scale="md"
                              className="relative z-10"
                            />
                            <span className="relative z-10 truncate">
                              {item.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </LayoutGroup>
        </nav>

        {/* Right Scrollable Content Pane */}
        <div
          className="row-start-2 flex min-h-0 min-w-0 flex-col"
          style={{ backgroundColor: "var(--bg-canvas)" }}
        >
          {/* Contextual Sub-header */}
          <div className="flex min-h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-6">
            <div className="flex items-center gap-2.5">
              {settingsTab === "models" && showAddProvider && (
                <button
                  type="button"
                  data-testid="back-to-providers-btn"
                  onClick={() => setShowAddProvider(false)}
                  className="cds-ghost-btn flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[12px]"
                  style={{
                    color: "var(--text-secondary)",
                  }}
                >
                  <NavisIcon icon={ArrowLeft} scale="sm" />
                  <span>返回</span>
                </button>
              )}
              <h2
                className="text-[15px] font-semibold leading-5"
                style={{ color: "var(--text-primary)" }}
              >
                {paneTitle}
              </h2>
            </div>

            {settingsTab === "models" && !showAddProvider && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRefreshModels()}
                  disabled={refreshingModels}
                  className="cds-ghost-btn flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[12px] whitespace-nowrap"
                  style={{
                    color: "var(--text-secondary)",
                  }}
                >
                  <NavisIcon
                    icon={RefreshCw}
                    scale="sm"
                    className={refreshingModels ? "animate-spin" : undefined}
                  />
                  <span>{refreshingModels ? "刷新中…" : "刷新状态"}</span>
                </button>
                <button
                  type="button"
                  data-testid="add-provider-btn"
                  onClick={() => setShowAddProvider(true)}
                  className="navis-accent-btn flex items-center gap-1 rounded-lg px-3 py-1 text-[12px] font-medium whitespace-nowrap"
                >
                  <NavisIcon icon={Plus} scale="sm" />
                  <span>添加供应商</span>
                </button>
              </div>
            )}
          </div>

          {/* Search Matches Strip */}
          {settingsSearch.trim() && (
            <div
              data-testid="settings-search-results"
              className="max-h-48 space-y-1 overflow-y-auto border-b border-[var(--border-subtle)] px-5 py-2"
              style={{
                backgroundColor: "var(--bg-sidebar)",
              }}
            >
              {searchMatches.length === 0 ? (
                <div
                  className="px-2 py-1.5 text-[12.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  未找到匹配的设置项
                </div>
              ) : (
                searchMatches.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => jumpToItem(m)}
                    className="navis-row-hover flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12.5px]"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <span>{m.title}</span>
                    <span
                      className="text-[11.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {SETTINGS_NAV.find((n) => n.id === m.tab)?.label}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}

          {/* Tab Body */}
          <motion.div
            ref={bodyScrollRef}
            key={settingsTab}
            initial={{ opacity: 0.35, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.14, ease: MOTION_EASE.outQuint }}
            className="min-h-0 flex-1 overflow-y-auto px-6 py-5 [scrollbar-gutter:stable]"
          >
            {waitingColdSettle ? (
              settleTimedOut ? (
                <div className="space-y-4">
                  <div className="cds-skel h-20 w-full" />
                  <div className="cds-skel h-28 w-full" />
                  <div className="cds-skel h-24 w-full" />
                </div>
              ) : (
                <div className="h-40" aria-busy="true" />
              )
            ) : (
              <>
                {settingsTab === "models" && (
                  <ModelsTab
                    showAddProvider={showAddProvider}
                    setShowAddProvider={setShowAddProvider}
                    highlightedAnchor={highlightedAnchor}
                  />
                )}
                {settingsTab === "usage" && (
                  <UsageTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "agents" && (
                  <AgentsTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "appearance" && (
                  <AppearanceTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "personalization" && (
                  <PersonalizationTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "capabilities" && (
                  <CapabilitiesTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "notifications" && (
                  <NotificationsTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "privacy" && (
                  <PrivacyTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "cowork" && (
                  <CoworkTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "customize" && (
                  <CustomizeTab
                    initialSubTab={customizeSubTab}
                    highlightedAnchor={highlightedAnchor}
                  />
                )}
                {settingsTab === "k8s" && (
                  <K8sTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "ssh" && (
                  <SshTab highlightedAnchor={highlightedAnchor} />
                )}
                {settingsTab === "desktop" && (
                  <DesktopAppTab
                    drillIn={desktopDrillIn}
                    setDrillIn={setDesktopDrillIn}
                    onOpenStorageDialog={() => setStorageDialogOpen(true)}
                    onOpenRelocateDialog={() => setRelocateDialogOpen(true)}
                    highlightedAnchor={highlightedAnchor}
                  />
                )}
                {settingsTab === "developer" && (
                  <DeveloperTab highlightedAnchor={highlightedAnchor} />
                )}
              </>
            )}
          </motion.div>
        </div>
      </motion.div>

      {/* Sub-Dialogs */}
      <DeviceStorageDialog
        open={storageDialogOpen}
        onClose={() => setStorageDialogOpen(false)}
      />
      <StorageRelocateDialog
        open={relocateDialogOpen}
        onClose={() => setRelocateDialogOpen(false)}
      />
    </motion.div>
  ) : null;

  return supportsExitPresence ? (
    <AnimatePresence>{modalNode}</AnimatePresence>
  ) : (
    modalNode
  );
}

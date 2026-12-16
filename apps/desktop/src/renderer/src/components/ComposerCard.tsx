import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  Hand,
  Paperclip,
  Plus,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import {
  normalizePermissionMode,
  type MountMode,
  type PermissionMode,
} from "@navis/ipc-contract";
import {
  formatContextWindow,
  getConfiguredProfiles,
  getEnabledModelsForProfile,
  getModelSpecForProfile,
  getMountModeShortLabel,
  getPermissionModeLabel,
  getProfileShortName,
  getTrackLabel,
  localizeSkill,
  MOUNT_MODE_OPTIONS,
  PERMISSION_MODE_OPTIONS,
} from "../lib/modelConfig";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import {
  CodexBrainIcon,
  CodexEffortMorphLabel,
  CodexPowerSlider,
  TIER_VISUAL_CONFIG,
  type PowerEffortOption,
} from "./CodexPowerSlider";
import { ToggleSwitch } from "./ToggleSwitch";

function PermissionModeIcon({
  mode,
  className,
}: {
  mode: PermissionMode;
  className?: string;
}) {
  if (mode === "ask") {
    return <Hand className={className} />;
  }
  if (mode === "bypass") {
    return <ShieldAlert className={className} />;
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M12 2.5L4.5 5.6v5.8c0 4.9 3.2 9.2 7.5 10.6 4.3-1.4 7.5-5.7 7.5-10.6V5.6L12 2.5z" />
      <path d="M8.5 10.2l2.3 2-2.3 2" />
      <path d="M12.5 14.5h3" />
    </svg>
  );
}

type OpenMenu =
  | null
  | { kind: "plus" }
  | { kind: "skills" }
  | { kind: "model" }
  | { kind: "permission" }
  | { kind: "mount"; mountId: string };

const EFFORT_OPTIONS: PowerEffortOption[] = [
  { id: "min", label: "极简", short: "极简", desc: "最快响应，适合轻量改写与格式整理" },
  { id: "low", label: "低", short: "低思考", desc: "轻度推理，兼顾响应速度" },
  { id: "med", label: "中", short: "中思考", desc: "平衡思考深度与响应延时" },
  { id: "high", label: "高", short: "高思考", desc: "默认推荐，复杂任务深度推演" },
  { id: "max", label: "极限", short: "极限思考", desc: "最大推理预算，适合疑难架构排障", isMax: true },
];

const SLASH_COMMANDS = [
  { id: "compact", cmd: "/compact", desc: "压缩当前会话上下文，释放 Token 窗口" },
  { id: "models", cmd: "/models", desc: "打开模型与推理强度统一面板" },
  { id: "settings", cmd: "/settings", desc: "打开 Navis 设置（模型 / 外观 / 沙箱）" },
  { id: "clear", cmd: "/clear", desc: "清空当前输入框草稿" },
] as const;

interface ComposerCardProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  dragOver: boolean;
  centered?: boolean;
  placeholderOverride?: string;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
}

export function ComposerCard({
  draft,
  onDraftChange,
  onSend,
  dragOver,
  centered = false,
  placeholderOverride,
  textareaRef,
}: ComposerCardProps) {
  const activeSession = useAppStore((s) => s.activeSession);
  const profiles = useAppStore((s) => s.profiles);
  const skills = useAppStore((s) => s.skills);
  const defaultPermissionMode = useAppStore((s) => s.defaultPermissionMode);
  const thinkingEnabled = useAppStore((s) => s.thinkingEnabled);
  const thinkingEffort = useAppStore((s) => s.thinkingEffort);

  const interruptActiveSession = useAppStore((s) => s.interruptActiveSession);
  const compactSession = useAppStore((s) => s.compactSession);
  const setSessionModel = useAppStore((s) => s.setSessionModel);
  const setSessionPermissionMode = useAppStore(
    (s) => s.setSessionPermissionMode,
  );
  const setThinkingEnabled = useAppStore((s) => s.setThinkingEnabled);
  const setThinkingEffort = useAppStore((s) => s.setThinkingEffort);
  const addFolderMount = useAppStore((s) => s.addFolderMount);
  const updateFolderMountMode = useAppStore((s) => s.updateFolderMountMode);
  const uploadFiles = useAppStore((s) => s.uploadFiles);
  const toggleSkill = useAppStore((s) => s.toggleSkill);
  const openSettings = useAppStore((s) => s.openSettings);
  const setActiveView = useAppStore((s) => s.setActiveView);

  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [pickerView, setPickerView] = useState<"simple" | "advanced">("simple");
  const [transitionsReady, setTransitionsReady] = useState(false);
  const [menuHeights, setMenuHeights] = useState<{
    simple?: number;
    advanced?: number;
  }>({});
  const [showMaxUsageHint, setShowMaxUsageHint] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const simplePanelRef = useRef<HTMLDivElement | null>(null);
  const advancedPanelRef = useRef<HTMLDivElement | null>(null);
  const maxHintTimerRef = useRef<number | null>(null);
  const inputRef = textareaRef ?? localTextareaRef;

  const reducedMotion = useMemo(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  const configuredProfiles = useMemo(
    () => getConfiguredProfiles(profiles),
    [profiles],
  );

  const activeMounts = useMemo(
    () => (activeSession?.mounts ?? []).filter((m) => m.mode !== "off"),
    [activeSession?.mounts],
  );
  const uploadedFiles = activeSession?.uploads ?? [];
  const hasTopPills = activeMounts.length > 0 || uploadedFiles.length > 0;

  const isRunning = activeSession?.status === "running";
  const permissionMode = normalizePermissionMode(
    activeSession?.permissionMode ?? defaultPermissionMode,
  );

  const activeProfile = useMemo(() => {
    if (configuredProfiles.length === 0) return null;
    if (activeSession?.profileId) {
      const matched = configuredProfiles.find(
        (p) => p.id === activeSession.profileId,
      );
      if (matched) return matched;
    }
    return configuredProfiles[0];
  }, [activeSession?.profileId, configuredProfiles]);

  const activeModelId = activeSession?.model || activeProfile?.model || "";

  const enabledSkillsCount = useMemo(
    () => skills.filter((s) => s.enabled).length,
    [skills],
  );

  const effortIdx = Math.max(
    0,
    EFFORT_OPTIONS.findIndex((opt) => opt.id === thinkingEffort),
  );
  const activeEffortMeta = EFFORT_OPTIONS[effortIdx] ?? EFFORT_OPTIONS[3];

  const slashQuery =
    draft.startsWith("/") && !/\s/.test(draft) ? draft.toLowerCase() : null;
  const visibleSlashCommands = useMemo(() => {
    if (slashQuery === null) return [];
    return SLASH_COMMANDS.filter((item) => item.cmd.startsWith(slashQuery));
  }, [slashQuery]);
  const showSlashMenu = visibleSlashCommands.length > 0;
  const activeSlashIndex =
    visibleSlashCommands.length > 0
      ? slashIndex % visibleSlashCommands.length
      : 0;

  // Close popovers on outside click (including clicking elsewhere in composer) or Escape
  useEffect(() => {
    if (!openMenu) return;
    const activeMenuKey =
      openMenu.kind === "mount" ? `mount:${openMenu.mountId}` : openMenu.kind;
    const handlePointerDown = (e: MouseEvent) => {
      const el =
        e.target instanceof Element
          ? e.target
          : e.target instanceof Node
            ? e.target.parentElement
            : null;
      const popoverRoot = el?.closest("[data-popover-root]");
      if (
        popoverRoot &&
        containerRef.current?.contains(popoverRoot) &&
        popoverRoot.getAttribute("data-popover-root") === activeMenuKey
      ) {
        return;
      }
      setOpenMenu(null);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKey);
    };
  }, [openMenu]);

  // Auto-resize textarea height
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(Math.max(el.scrollHeight, centered ? 56 : 44), 180);
    el.style.height = `${nextHeight}px`;
  }, [draft, centered, inputRef]);

  // Reset Codex two-view picker state whenever popover closes
  useEffect(() => {
    if (openMenu?.kind !== "model") {
      setPickerView("simple");
      setTransitionsReady(false);
      setShowMaxUsageHint(false);
      if (maxHintTimerRef.current !== null) {
        window.clearTimeout(maxHintTimerRef.current);
        maxHintTimerRef.current = null;
      }
    }
  }, [openMenu?.kind]);

  // Clear usage warning immediately if user moves away from max or disables thinking
  useEffect(() => {
    if (!thinkingEnabled || thinkingEffort !== "max") {
      setShowMaxUsageHint(false);
      if (maxHintTimerRef.current !== null) {
        window.clearTimeout(maxHintTimerRef.current);
        maxHintTimerRef.current = null;
      }
    }
  }, [thinkingEnabled, thinkingEffort]);

  useEffect(() => {
    return () => {
      if (maxHintTimerRef.current !== null) {
        window.clearTimeout(maxHintTimerRef.current);
      }
    };
  }, []);

  // Measure both view panels for smooth height morphing (Codex ResizeObserver pattern)
  useLayoutEffect(() => {
    if (openMenu?.kind !== "model") return;
    const simpleEl = simplePanelRef.current;
    const advancedEl = advancedPanelRef.current;
    if (!simpleEl || !advancedEl) return;

    const measure = () => {
      const simpleH = simpleEl.offsetHeight;
      const advancedH = advancedEl.offsetHeight;
      if (simpleH === 0 && advancedH === 0) return;
      setMenuHeights((prev) =>
        prev.simple === simpleH && prev.advanced === advancedH
          ? prev
          : { simple: simpleH, advanced: advancedH },
      );
    };
    measure();

    const rafId = window.requestAnimationFrame(() => setTransitionsReady(true));
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    ro?.observe(simpleEl);
    ro?.observe(advancedEl);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [openMenu?.kind, configuredProfiles.length]);

  const triggerMaxUsageHint = () => {
    if (maxHintTimerRef.current !== null) {
      window.clearTimeout(maxHintTimerRef.current);
    }
    setShowMaxUsageHint(true);
    maxHintTimerRef.current = window.setTimeout(() => {
      maxHintTimerRef.current = null;
      setShowMaxUsageHint(false);
    }, 2000);
  };

  const applySlashCommand = (cmdId: (typeof SLASH_COMMANDS)[number]["id"]) => {
    onDraftChange("");
    if (cmdId === "compact") {
      void compactSession();
    } else if (cmdId === "settings") {
      openSettings("models");
    } else if (cmdId === "models") {
      setOpenMenu({ kind: "model" });
    }
  };

  const handleSubmit = () => {
    const trimmed = draft.trim().toLowerCase();
    const exactCmd = SLASH_COMMANDS.find((item) => item.cmd === trimmed);
    if (exactCmd) {
      applySlashCommand(exactCmd.id);
      return;
    }
    onSend();
  };

  const leftPopoverPos = centered
    ? "top-full mt-2 origin-top-left"
    : "bottom-full mb-2 origin-bottom-left";
  const rightPopoverPos = centered
    ? "top-full mt-2 origin-top-right"
    : "bottom-full mb-2 origin-bottom-right";

  return (
    <div
      ref={containerRef}
      className={cn(
        "cds-composer-surface w-full",
        centered ? "max-w-[720px]" : "max-w-[760px]",
      )}
      style={{
        borderColor: dragOver ? "var(--accent)" : undefined,
      }}
    >
      <div className="cds-composer-focus-ring" aria-hidden="true" />

      {/* Top Attachments & Mounted Folders Pill Bar */}
      {hasTopPills && (
        <div
          className="flex flex-wrap items-center gap-1.5 px-3.5 pt-3 pb-1.5"
          style={{ borderBottom: "1px solid var(--border-hairline)" }}
        >
          {activeMounts.map((mount) => {
            const isOpen =
              openMenu?.kind === "mount" && openMenu.mountId === mount.id;
            const isRwd = mount.mode === "rwd";

            return (
              <div
                key={mount.id}
                data-popover-root={`mount:${mount.id}`}
                className="relative"
              >
                <button
                  type="button"
                  data-open={isOpen}
                  onClick={() =>
                    setOpenMenu(
                      isOpen ? null : { kind: "mount", mountId: mount.id },
                    )
                  }
                  className="cds-chip-in navis-row-hover flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    boxShadow: isOpen
                      ? "inset 0 0 0 1px var(--accent)"
                      : "inset 0 0 0 1px var(--border-hairline)",
                    color: "var(--text-primary)",
                  }}
                  title={`${mount.hostPath}（点击切换目录权限）`}
                >
                  <Folder
                    className="size-3.5 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                  <span className="max-w-[140px] truncate font-medium">
                    {mount.name}
                  </span>
                  <span
                    className="rounded px-1 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: isRwd
                        ? "var(--danger-soft)"
                        : "var(--bg-hover)",
                      color: isRwd ? "var(--danger)" : "var(--text-muted)",
                    }}
                  >
                    {getMountModeShortLabel(mount.mode)}
                  </span>
                  <ChevronDown
                    className="cds-chevron size-3"
                    style={{ color: "var(--text-muted)" }}
                  />
                </button>

                {isOpen && (
                  <div
                    className={cn(
                      "cds-popover-panel absolute left-0 z-30 w-56 rounded-2xl p-1.5",
                      centered
                        ? "top-full mt-1.5 origin-top-left"
                        : "bottom-full mb-1.5 origin-bottom-left",
                    )}
                  >
                    <div
                      className="truncate px-2.5 py-1 font-mono text-[10.5px]"
                      style={{ color: "var(--text-muted)" }}
                      title={mount.hostPath}
                    >
                      {mount.hostPath}
                    </div>
                    <div
                      className="my-1 border-t"
                      style={{ borderColor: "var(--border-hairline)" }}
                    />
                    {MOUNT_MODE_OPTIONS.map((opt) => {
                      const active = mount.mode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            void updateFolderMountMode(
                              mount.id,
                              opt.id as MountMode,
                            );
                            setOpenMenu(null);
                          }}
                          className="navis-row-hover flex w-full items-start justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left"
                          style={
                            active
                              ? { backgroundColor: "var(--bg-active)" }
                              : undefined
                          }
                        >
                          <div>
                            <div
                              className="text-[12.5px] font-medium"
                              style={{
                                color:
                                  opt.id === "rwd"
                                    ? "var(--danger)"
                                    : "var(--text-primary)",
                              }}
                            >
                              {opt.label}
                            </div>
                            <div
                              className="text-[11px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {opt.description}
                            </div>
                          </div>
                          {active && (
                            <Check
                              className="mt-0.5 size-3.5 shrink-0"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                        </button>
                      );
                    })}
                    <div
                      className="my-1 border-t"
                      style={{ borderColor: "var(--border-hairline)" }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        void updateFolderMountMode(mount.id, "off");
                        setOpenMenu(null);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] transition-colors hover:bg-red-500/10"
                      style={{ color: "var(--danger)" }}
                    >
                      <Trash2 className="size-3.5" />
                      <span>移除挂载</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}

          {uploadedFiles.map((file) => (
            <span
              key={file.id}
              className="cds-chip-in inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px]"
              style={{
                backgroundColor: "var(--bg-canvas)",
                boxShadow: "inset 0 0 0 1px var(--border-hairline)",
                color: "var(--text-secondary)",
              }}
              title={file.relativePath}
            >
              <Paperclip
                className="size-3 shrink-0"
                style={{ color: "var(--text-muted)" }}
              />
              <span className="max-w-[150px] truncate">{file.name}</span>
            </span>
          ))}
        </div>
      )}

      {/* Middle Adaptive Textarea + Slash Command Menu */}
      <div className="relative px-4 pt-3.5 pb-2">
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(e) => {
            onDraftChange(e.target.value);
            if (e.target.value.startsWith("/")) {
              setSlashIndex(0);
            }
          }}
          onKeyDown={(e) => {
            if (showSlashMenu) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSlashIndex((i) => (i + 1) % visibleSlashCommands.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSlashIndex(
                  (i) =>
                    (i - 1 + visibleSlashCommands.length) %
                    visibleSlashCommands.length,
                );
                return;
              }
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                const picked = visibleSlashCommands[activeSlashIndex];
                if (picked) {
                  applySlashCommand(picked.id);
                }
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                onDraftChange("");
                return;
              }
            }
            const sendKey = useAppStore.getState().appSettings.sendKey;
            const shouldSend =
              sendKey === "mod+enter"
                ? e.key === "Enter" &&
                  (e.ctrlKey || e.metaKey) &&
                  !e.nativeEvent.isComposing
                : e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing;
            if (shouldSend) {
              e.preventDefault();
              handleSubmit();
            }
          }}
          rows={centered ? 2 : 1}
          placeholder={
            placeholderOverride || "输入任务，直接拖入文件，或输入 / 呼出快捷命令…"
          }
          data-testid="cowork-composer"
          className="block w-full resize-none bg-transparent text-[14.5px] leading-[1.6] outline-none select-text placeholder:text-[var(--text-muted)]"
          style={{ color: "var(--text-primary)" }}
        />

        {showSlashMenu && (
          <div
            data-testid="slash-command-menu"
            className={cn(
              "cds-popover-panel absolute left-3 z-30 w-72 rounded-2xl p-1.5",
              leftPopoverPos,
            )}
          >
            {visibleSlashCommands.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                data-testid={`slash-cmd-${item.id}`}
                onClick={() => applySlashCommand(item.id)}
                className="navis-row-hover flex w-full flex-col rounded-xl px-2.5 py-1.5 text-left"
                style={
                  idx === activeSlashIndex
                    ? { backgroundColor: "var(--bg-active)" }
                    : undefined
                }
              >
                <span
                  className="font-mono text-[12px] font-medium"
                  style={{ color: "var(--accent)" }}
                >
                  {item.cmd}
                </span>
                <span
                  className="text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {item.desc}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Action Bar — Borderless Ghost Controls at Rest */}
      <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
        {/* Left Tools: + Menu, Folder quick-add, Skills Popover */}
        <div className="flex items-center gap-1">
          {/* + Popover */}
          <div data-popover-root="plus" className="relative">
            <button
              type="button"
              data-open={openMenu?.kind === "plus"}
              onClick={() =>
                setOpenMenu(openMenu?.kind === "plus" ? null : { kind: "plus" })
              }
              className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg"
              title="添加文件或工作文件夹"
              aria-label="添加文件或工作文件夹"
            >
              <Plus className="size-4" />
            </button>

            {openMenu?.kind === "plus" && (
              <div
                className={cn(
                  "cds-popover-panel absolute left-0 z-30 w-48 rounded-2xl p-1.5",
                  leftPopoverPos,
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    void uploadFiles();
                  }}
                  className="navis-row-hover flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px]"
                  style={{ color: "var(--text-primary)" }}
                >
                  <Paperclip
                    className="size-4"
                    style={{ color: "var(--text-secondary)" }}
                  />
                  <span>上传文件</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    void addFolderMount();
                  }}
                  className="navis-row-hover flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px]"
                  style={{ color: "var(--text-primary)" }}
                >
                  <FolderPlus
                    className="size-4"
                    style={{ color: "var(--text-secondary)" }}
                  />
                  <span>添加工作文件夹</span>
                </button>
              </div>
            )}
          </div>

          {/* Direct Folder Mount shortcut */}
          <button
            type="button"
            onClick={() => void addFolderMount()}
            className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg"
            title="添加工作文件夹"
            aria-label="添加工作文件夹"
          >
            <FolderPlus className="size-4" />
          </button>

          {/* Skills quick toggle popover */}
          <div data-popover-root="skills" className="relative">
            <button
              type="button"
              data-open={openMenu?.kind === "skills"}
              data-active={openMenu?.kind === "skills"}
              onClick={() =>
                setOpenMenu(
                  openMenu?.kind === "skills" ? null : { kind: "skills" },
                )
              }
              className="cds-ghost-btn flex h-7 items-center gap-1 rounded-lg px-2 text-[12px]"
              title="管理当前会话技能"
              aria-label="技能开关"
            >
              <Sparkles className="size-3.5" />
              {enabledSkillsCount > 0 && (
                <span className="text-[11px]">{enabledSkillsCount}</span>
              )}
            </button>

            {openMenu?.kind === "skills" && (
              <div
                className={cn(
                  "cds-popover-panel absolute left-0 z-30 w-72 rounded-2xl p-2",
                  leftPopoverPos,
                )}
              >
                <div className="flex items-center justify-between px-2 py-1">
                  <span
                    className="text-[11.5px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    已启用技能（{enabledSkillsCount}/{skills.length}）
                  </span>
                </div>
                <div className="mt-1 max-h-56 space-y-0.5 overflow-y-auto">
                  {skills.length === 0 ? (
                    <div
                      className="px-2 py-3 text-center text-[12px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      暂无可用技能
                    </div>
                  ) : (
                    skills.map((raw) => {
                      const sk = localizeSkill(raw);
                      return (
                        <div
                          key={sk.id}
                          className="navis-row-hover flex items-center justify-between gap-2 rounded-xl px-2 py-1.5"
                        >
                          <div className="min-w-0">
                            <div
                              className="truncate text-[12.5px] font-medium"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {sk.name}
                            </div>
                            <div
                              className="truncate text-[11px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {sk.category}
                            </div>
                          </div>
                          <ToggleSwitch
                            size="sm"
                            checked={sk.enabled}
                            onChange={(next) => void toggleSkill(sk.id, next)}
                            ariaLabel={`切换技能 ${sk.name}`}
                          />
                        </div>
                      );
                    })
                  )}
                </div>
                <div
                  className="mt-1.5 border-t pt-1.5"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      setActiveView("skills-mcp");
                    }}
                    className="navis-row-hover flex w-full items-center justify-between rounded-xl px-2 py-1.5 text-[12px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <span>管理全部技能与工具</span>
                    <ArrowRight className="size-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Controls: Unified Concrete Model + Thinking/Effort + Permission + Send */}
        <div className="flex items-center gap-1">
          {configuredProfiles.length === 0 ? (
            <button
              type="button"
              onClick={() => openSettings("models")}
              data-testid="configure-models-cta"
              className="cds-ghost-btn flex h-7 items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <span>配置模型</span>
              <ArrowRight className="size-3.5" />
            </button>
          ) : (
            <div data-popover-root="model" className="relative">
              <button
                type="button"
                data-open={openMenu?.kind === "model"}
                data-selected-reasoning-effort={
                  thinkingEnabled ? thinkingEffort : "off"
                }
                onClick={() =>
                  setOpenMenu(
                    openMenu?.kind === "model" ? null : { kind: "model" },
                  )
                }
                data-testid="model-picker-trigger"
                className="cds-ghost-btn flex h-7 max-w-[290px] items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium"
                style={{ color: "var(--text-primary)" }}
                title={`${activeProfile ? `${getProfileShortName(activeProfile)} · ` : ""}${activeModelId}`}
              >
                <span
                  className="flex shrink-0 items-center"
                  style={{
                    color: thinkingEnabled
                      ? TIER_VISUAL_CONFIG[thinkingEffort].colorVar
                      : "var(--text-muted)",
                  }}
                >
                  <CodexBrainIcon
                    effort={thinkingEffort}
                    disabled={!thinkingEnabled}
                    className="size-3.5"
                  />
                </span>
                <span className="truncate font-mono text-[11.5px]">
                  {activeModelId ||
                    (activeProfile ? getProfileShortName(activeProfile) : "选择模型")}
                </span>
                <span style={{ color: "var(--text-muted)" }}>·</span>
                <CodexEffortMorphLabel
                  activeId={thinkingEffort}
                  options={EFFORT_OPTIONS}
                  disabled={!thinkingEnabled}
                  reducedMotion={reducedMotion}
                />
                <ChevronDown
                  className="cds-chevron size-3 shrink-0"
                  style={{ color: "var(--text-muted)" }}
                />
              </button>

              {openMenu?.kind === "model" && (
                <div
                  data-testid="model-picker-menu"
                  data-side={centered ? "bottom" : "top"}
                  data-model-picker-view={pickerView}
                  className={cn(
                    "cds-popover-panel codex-picker-popover absolute right-0 z-30 rounded-2xl",
                    rightPopoverPos,
                  )}
                >
                  <div
                    className="codex-picker-menu"
                    data-transitions-ready={transitionsReady}
                    data-reduced-motion={reducedMotion}
                    style={
                      menuHeights[pickerView]
                        ? { height: `${menuHeights[pickerView]}px` }
                        : undefined
                    }
                  >
                    {/* Track 1: Codex Simple View (Header + Power Slider) */}
                    <div
                      className="codex-view-track"
                      data-active={pickerView === "simple"}
                      aria-hidden={pickerView !== "simple"}
                      inert={pickerView !== "simple"}
                    >
                      <div ref={simplePanelRef} className="codex-view-panel">
                        <div
                          className="codex-motion-top"
                          data-active={pickerView === "simple"}
                        >
                          <div className="codex-view-controls">
                            <button
                              type="button"
                              data-slot="left"
                              data-testid="thinking-enabled-toggle"
                              data-enabled={thinkingEnabled}
                              data-effort={thinkingEffort}
                              data-maximum={
                                thinkingEnabled && thinkingEffort === "max"
                              }
                              aria-label="切换扩展思考"
                              aria-pressed={thinkingEnabled}
                              title={
                                thinkingEnabled ? "关闭扩展思考" : "开启扩展思考"
                              }
                              onClick={() =>
                                setThinkingEnabled(!thinkingEnabled)
                              }
                              className="codex-slot-btn"
                            >
                              <CodexBrainIcon
                                effort={thinkingEffort}
                                disabled={!thinkingEnabled}
                                className="size-4"
                              />
                            </button>

                            <button
                              type="button"
                              data-testid="model-picker-view-toggle"
                              onClick={() => setPickerView("advanced")}
                              className="codex-view-toggle-btn"
                              title="点击切换具体模型"
                            >
                              <span
                                className="codex-view-effort-label"
                                data-effort={
                                  thinkingEnabled ? thinkingEffort : "off"
                                }
                                data-accent={
                                  thinkingEnabled && thinkingEffort !== "max"
                                }
                                data-maximum={
                                  thinkingEnabled && thinkingEffort === "max"
                                }
                                data-power-disabled={!thinkingEnabled}
                              >
                                {thinkingEnabled
                                  ? activeEffortMeta.short
                                  : "常规（未开启思考）"}
                              </span>
                              <span className="codex-view-model-row">
                                {showMaxUsageHint ? (
                                  <span style={{ color: "var(--effort-max)" }}>
                                    高推理消耗更多额度
                                  </span>
                                ) : (
                                  <>
                                    <span className="truncate font-mono">
                                      {activeModelId ||
                                        (activeProfile
                                          ? getProfileShortName(activeProfile)
                                          : "选择模型")}
                                    </span>
                                    <ChevronRight className="size-3 shrink-0 opacity-70" />
                                  </>
                                )}
                              </span>
                            </button>

                            <button
                              type="button"
                              data-slot="right"
                              aria-label="管理模型供应商"
                              title="管理模型供应商"
                              onClick={() => {
                                setOpenMenu(null);
                                openSettings("models");
                              }}
                              className="codex-slot-btn"
                            >
                              <SlidersHorizontal className="size-3.5" />
                            </button>
                          </div>
                        </div>

                        <div
                          className="codex-motion-slider pt-1.5 pb-1"
                          data-active={pickerView === "simple"}
                        >
                          <CodexPowerSlider
                            options={EFFORT_OPTIONS}
                            value={thinkingEffort}
                            enabled={thinkingEnabled}
                            onChange={(nextEffort) =>
                              setThinkingEffort(nextEffort)
                            }
                            onDragToMax={triggerMaxUsageHint}
                            reducedMotion={reducedMotion}
                          />
                          <div
                            className="px-2 pt-1 text-center text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {thinkingEnabled
                              ? activeEffortMeta.desc
                              : "点击左侧图标或拖动滑块即可开启思考强度调节"}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Track 2: Codex Advanced View (Concrete Model List) */}
                    <div
                      className="codex-view-track"
                      data-active={pickerView === "advanced"}
                      aria-hidden={pickerView !== "advanced"}
                      inert={pickerView !== "advanced"}
                    >
                      <div ref={advancedPanelRef} className="codex-view-panel">
                        <div
                          className="codex-motion-list"
                          data-active={pickerView === "advanced"}
                        >
                          <div
                            className="flex items-center gap-1.5 px-1.5 pb-1.5"
                            style={{
                              borderBottom: "1px solid var(--border-hairline)",
                            }}
                          >
                            <button
                              type="button"
                              data-testid="model-picker-back-btn"
                              onClick={() => setPickerView("simple")}
                              className="cds-ghost-btn flex size-6 items-center justify-center rounded-md"
                              aria-label="返回思考强度调节"
                              title="返回思考强度调节"
                            >
                              <ArrowLeft className="size-3.5" />
                            </button>
                            <span
                              className="text-[11.5px] font-medium"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              选择模型
                            </span>
                          </div>

                          <div className="max-h-[240px] space-y-2 overflow-y-auto px-0.5 py-1">
                            {configuredProfiles.map((p) => {
                              const modelsList = getEnabledModelsForProfile(p);
                              return (
                                <div key={p.id} className="space-y-0.5">
                                  <div className="flex items-center justify-between px-2 pt-1 pb-0.5">
                                    <span
                                      className="text-[11px] font-medium"
                                      style={{ color: "var(--text-secondary)" }}
                                    >
                                      {getProfileShortName(p)}
                                    </span>
                                    <span
                                      className="rounded px-1.5 py-0.5 text-[10px]"
                                      style={{
                                        backgroundColor: "var(--bg-hover)",
                                        color: "var(--text-muted)",
                                      }}
                                    >
                                      {getTrackLabel(p.track)}
                                    </span>
                                  </div>

                                  {modelsList.map((modelId) => {
                                    const isSelected =
                                      activeProfile?.id === p.id &&
                                      activeModelId === modelId;
                                    const spec = getModelSpecForProfile(p, modelId);
                                    return (
                                      <button
                                        key={`${p.id}:${modelId}`}
                                        type="button"
                                        data-testid={`model-option-${p.id}-${modelId}`}
                                        data-selected={isSelected}
                                        onClick={() => {
                                          void setSessionModel(p.id, modelId);
                                          setPickerView("simple");
                                        }}
                                        className="navis-row-hover flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left"
                                        style={
                                          isSelected
                                            ? {
                                                backgroundColor:
                                                  "var(--bg-active)",
                                              }
                                            : undefined
                                        }
                                      >
                                        <div className="flex min-w-0 items-center gap-2">
                                          <span
                                            className="truncate font-mono text-[12px]"
                                            style={{
                                              color: isSelected
                                                ? "var(--text-primary)"
                                                : "var(--text-secondary)",
                                              fontWeight: isSelected ? 600 : 400,
                                            }}
                                          >
                                            {modelId}
                                          </span>
                                          {modelId === p.model && (
                                            <span
                                              className="shrink-0 rounded px-1 py-0.5 text-[9.5px]"
                                              style={{
                                                backgroundColor:
                                                  "var(--bg-hover)",
                                                color: "var(--text-muted)",
                                              }}
                                            >
                                              默认
                                            </span>
                                          )}
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                          <span
                                            className="font-mono text-[10px]"
                                            style={{ color: "var(--text-muted)" }}
                                          >
                                            {formatContextWindow(spec.maxContextSize)}
                                          </span>
                                          {isSelected && (
                                            <Check
                                              className="size-3.5 shrink-0"
                                              style={{ color: "var(--accent)" }}
                                            />
                                          )}
                                        </div>
                                      </button>
                                    );
                                  })}
                                </div>
                              );
                            })}
                          </div>

                          <div
                            className="mt-1 border-t pt-1.5"
                            style={{ borderColor: "var(--border-hairline)" }}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenu(null);
                                openSettings("models");
                              }}
                              className="navis-row-hover flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-[12px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <span className="flex items-center gap-1.5">
                                <SlidersHorizontal className="size-3.5" />
                                <span>管理模型供应商</span>
                              </span>
                              <ArrowRight className="size-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Permission Mode Compact Dropdown — 3-Mode Claude Alignment */}
          <div data-popover-root="permission" className="relative">
            <button
              type="button"
              data-open={openMenu?.kind === "permission"}
              onClick={() =>
                setOpenMenu(
                  openMenu?.kind === "permission"
                    ? null
                    : { kind: "permission" },
                )
              }
              data-testid="permission-mode-trigger"
              className="cds-ghost-btn flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px]"
              style={
                permissionMode === "bypass"
                  ? { color: "var(--permission-danger-fg)" }
                  : undefined
              }
              title="切换执行权限模式"
            >
              <PermissionModeIcon
                mode={permissionMode}
                className="size-3.5 shrink-0"
              />
              <span>{getPermissionModeLabel(permissionMode)}</span>
              <ChevronDown className="cds-chevron size-3 opacity-75" />
            </button>

            {openMenu?.kind === "permission" && (
              <div
                data-testid="permission-mode-menu"
                className={cn(
                  "cds-popover-panel absolute right-0 z-30 w-[284px] rounded-xl p-1",
                  rightPopoverPos,
                )}
              >
                {PERMISSION_MODE_OPTIONS.map((m) => {
                  const selected = permissionMode === m.id;
                  const isDanger = m.tone === "danger";
                  return (
                    <button
                      key={m.id}
                      type="button"
                      data-testid={`permission-option-${m.id}`}
                      data-selected={selected}
                      onClick={() => {
                        void setSessionPermissionMode(m.id);
                        setOpenMenu(null);
                      }}
                      className="navis-row-hover flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left"
                    >
                      <span
                        className="flex shrink-0 items-center justify-center"
                        style={{
                          color: isDanger
                            ? "var(--permission-danger-fg)"
                            : selected
                              ? "var(--text-primary)"
                              : "var(--text-secondary)",
                        }}
                      >
                        <PermissionModeIcon
                          mode={m.id}
                          className="size-3.5"
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div
                          className="text-[12px] font-medium leading-tight"
                          style={{
                            color: isDanger
                              ? "var(--permission-danger-fg)"
                              : "var(--text-primary)",
                          }}
                        >
                          {m.label}
                        </div>
                        <div
                          className={cn(
                            "mt-0.5 text-[10.5px] leading-tight",
                            isDanger && "opacity-90",
                          )}
                          style={{
                            color: isDanger
                              ? "var(--permission-danger-fg)"
                              : "var(--text-muted)",
                          }}
                        >
                          {m.description}
                        </div>
                      </div>
                      {selected && (
                        <Check
                          className="size-3.5 shrink-0"
                          style={{
                            color: isDanger
                              ? "var(--permission-danger-fg)"
                              : "var(--text-primary)",
                          }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Circular Send / Square Stop Button */}
          {isRunning ? (
            <button
              type="button"
              onClick={() => void interruptActiveSession()}
              className="cds-icon-press ml-0.5 flex size-7 items-center justify-center rounded-xl border transition-colors hover:bg-red-500/10"
              style={{
                borderColor: "var(--danger)",
                color: "var(--danger)",
              }}
              title="停止执行"
              aria-label="停止执行"
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!draft.trim()}
              data-testid="cowork-send-btn"
              className="navis-accent-btn ml-0.5 flex size-7 items-center justify-center rounded-xl"
              title="发送（Enter）"
              aria-label="发送任务"
            >
              <ArrowUp className="size-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

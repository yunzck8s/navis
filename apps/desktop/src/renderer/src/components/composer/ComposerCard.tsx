import {
  type MountMode,
  normalizePermissionMode,
  type PermissionMode,
  type UploadedFile,
} from "@navis/ipc-contract";
import type { LanguageModelUsage } from "ai";
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  CornerDownRight,
  FolderPlus,
  Hand,
  ListPlus,
  Paperclip,
  Plus,
  ShieldAlert,
  Sparkles,
  Square,
} from "lucide-react";
import {
  type ClipboardEvent,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getConfiguredProfiles,
  getPermissionModeLabel,
  localizeSkill,
  PERMISSION_MODE_OPTIONS,
} from "../../lib/modelConfig";
import { cn } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";
import { ToggleSwitch } from "../ToggleSwitch";
import { ComposerAttachmentsBar } from "./ComposerAttachmentsBar";
import { ComposerContextGauge } from "./ComposerContextGauge";
import { ComposerQueueBar, type QueuedDraftItem } from "./ComposerQueueBar";
import { ModelThinkingPopover } from "./ModelThinkingPopover";
import {
  SLASH_COMMANDS,
  type SlashCommandId,
  SlashCommandMenu,
} from "./SlashCommandMenu";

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

export interface ComposerCardProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  dragOver: boolean;
  centered?: boolean;
  placeholderOverride?: string;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  isTurnActive?: boolean;
  onStop?: () => void;
  pendingUploads?: UploadedFile[];
  onUploadFiles?: () => void;
  onPasteFile: (file: File) => void;
  onRemoveAttachment?: (filename: string) => void;
  contextUsage?: {
    usedTokens: number;
    maxTokens: number;
    usage?: LanguageModelUsage;
    modelId?: string;
  };
  queuedMessages?: readonly QueuedDraftItem[];
  onEnqueueDraft?: () => void;
  steeringDraft?: boolean;
  onSteerDraft?: () => void;
  onSteerQueued?: (id: string) => void;
  onRemoveQueued?: (id: string) => void;
}

export function ComposerCard({
  draft,
  onDraftChange,
  onSend,
  dragOver,
  centered = false,
  placeholderOverride,
  textareaRef,
  isTurnActive,
  onStop,
  pendingUploads,
  onUploadFiles,
  onPasteFile,
  onRemoveAttachment,
  contextUsage,
  queuedMessages,
  onEnqueueDraft,
  steeringDraft,
  onSteerDraft,
  onSteerQueued,
  onRemoveQueued,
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
  const removeUploadedFile = useAppStore((s) => s.removeUploadedFile);
  const toggleSkill = useAppStore((s) => s.toggleSkill);
  const openSettings = useAppStore((s) => s.openSettings);
  const setActiveView = useAppStore((s) => s.setActiveView);

  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inputRef = textareaRef ?? localTextareaRef;

  const configuredProfiles = useMemo(
    () => getConfiguredProfiles(profiles),
    [profiles],
  );

  const activeMounts = useMemo(
    () => (activeSession?.mounts ?? []).filter((m) => m.mode !== "off"),
    [activeSession?.mounts],
  );
  const effectivePendingUploads = pendingUploads ?? activeSession?.uploads ?? [];
  const effectiveTurnActive =
    isTurnActive ??
    (activeSession?.status === "running" ||
      activeSession?.status === "waiting_approval" ||
      activeSession?.status === "waiting_dialog");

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
  const activeSlashItem = showSlashMenu
    ? visibleSlashCommands[activeSlashIndex]
    : undefined;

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
        popoverRoot.getAttribute("data-popover-root") === activeMenuKey &&
        (containerRef.current?.contains(popoverRoot) || activeMenuKey === "model")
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

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(Math.max(el.scrollHeight, centered ? 56 : 44), 180);
    el.style.height = `${nextHeight}px`;
  }, [draft, centered, inputRef]);

  const applySlashCommand = (cmdId: SlashCommandId) => {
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
    if (effectiveTurnActive) {
      if (draft.trim()) {
        onEnqueueDraft?.();
      }
      return;
    }
    onSend();
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const itemFiles = items
      .map((item) => (item.kind === "file" ? item.getAsFile() : null))
      .filter((f): f is File => Boolean(f));
    const files =
      itemFiles.length > 0
        ? itemFiles
        : Array.from(e.clipboardData?.files ?? []);
    const accepted = files.filter(
      (f) => f.type.startsWith("image/") || f.type === "application/pdf",
    );
    if (accepted.length === 0) return;

    e.preventDefault();
    for (const file of accepted) onPasteFile(file);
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
        centered ? "max-w-[720px]" : "max-w-[var(--navis-chat-max-w,760px)]",
      )}
      style={{
        borderColor: dragOver ? "var(--accent)" : undefined,
      }}
    >
      <div className="cds-composer-focus-ring" aria-hidden="true" />

      <ComposerAttachmentsBar
        sessionId={activeSession?.id ?? ""}
        activeMounts={activeMounts}
        pendingUploads={effectivePendingUploads}
        openMountId={openMenu?.kind === "mount" ? openMenu.mountId : null}
        centered={centered}
        onToggleMountMenu={(mountId) =>
          setOpenMenu((prev) =>
            prev?.kind === "mount" && prev.mountId === mountId
              ? null
              : { kind: "mount", mountId },
          )
        }
        onUpdateMountMode={(mountId, mode: MountMode) => {
          void updateFolderMountMode(mountId, mode);
        }}
        onCloseMenu={() => setOpenMenu(null)}
        onRemoveAttachment={(filename) => {
          if (onRemoveAttachment) {
            onRemoveAttachment(filename);
          } else if (activeSession?.id) {
            void removeUploadedFile(activeSession.id, filename);
          }
        }}
      />

      {queuedMessages && queuedMessages.length > 0 && (
        <ComposerQueueBar
          items={queuedMessages}
          onSteerItem={(id) => onSteerQueued?.(id)}
          onRemoveItem={(id) => onRemoveQueued?.(id)}
        />
      )}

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
          onPaste={handlePaste}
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
                if (activeSlashItem) {
                  applySlashCommand(activeSlashItem.id);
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
            placeholderOverride || "输入任务，直接拖入或粘贴文件，或输入 / 呼出快捷命令…"
          }
          aria-expanded={showSlashMenu || undefined}
          aria-controls={showSlashMenu ? "slash-command-listbox" : undefined}
          aria-activedescendant={
            activeSlashItem ? `slash-cmd-opt-${activeSlashItem.id}` : undefined
          }
          data-testid="cowork-composer"
          className="block w-full resize-none bg-transparent text-[14.5px] leading-[1.6] outline-none select-text placeholder:text-[var(--text-muted)]"
          style={{ color: "var(--text-primary)" }}
        />

        {showSlashMenu && (
          <SlashCommandMenu
            commands={visibleSlashCommands}
            activeIndex={activeSlashIndex}
            centered={centered}
            onSelect={applySlashCommand}
          />
        )}
      </div>

      <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
        <div className="flex items-center gap-1">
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
                    if (onUploadFiles) {
                      onUploadFiles();
                    } else {
                      void uploadFiles();
                    }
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

          <button
            type="button"
            onClick={() => void addFolderMount()}
            className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg"
            title="添加工作文件夹"
            aria-label="添加工作文件夹"
          >
            <FolderPlus className="size-4" />
          </button>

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

        <div className="flex items-center gap-1">
          {contextUsage && (
            <ComposerContextGauge
              usedTokens={contextUsage.usedTokens}
              maxTokens={contextUsage.maxTokens}
              usage={contextUsage.usage}
              modelId={contextUsage.modelId}
              disabled={effectiveTurnActive}
              onCompact={() => void compactSession()}
            />
          )}

          <ModelThinkingPopover
            isOpen={openMenu?.kind === "model"}
            centered={centered}
            configuredProfiles={configuredProfiles}
            activeProfile={activeProfile}
            activeModelId={activeModelId}
            thinkingEnabled={thinkingEnabled}
            thinkingEffort={thinkingEffort}
            onToggleOpen={() =>
              setOpenMenu(openMenu?.kind === "model" ? null : { kind: "model" })
            }
            onClose={() => setOpenMenu(null)}
            onSetThinkingEnabled={setThinkingEnabled}
            onSetThinkingEffort={setThinkingEffort}
            onSetSessionModel={(profileId, modelId) => {
              void setSessionModel(profileId, modelId);
            }}
            onOpenSettings={openSettings}
          />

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

          {effectiveTurnActive ? (
            <div className="ml-0.5 flex items-center gap-1">
              {draft.trim().length > 0 && onSteerDraft && (
                <button
                  type="button"
                  data-testid="cowork-steer-btn"
                  disabled={steeringDraft}
                  onClick={onSteerDraft}
                  className="cds-ghost-btn flex h-7 items-center gap-1 rounded-lg border px-2 text-[11.5px] font-medium"
                  style={{
                    borderColor: "var(--border-machined)",
                    color: "var(--accent)",
                  }}
                  title="中途补充指令给当前运行中的步骤"
                >
                  <CornerDownRight className="size-3" />
                  <span>补充</span>
                </button>
              )}
              {draft.trim().length > 0 && onEnqueueDraft && (
                <button
                  type="button"
                  data-testid="cowork-queue-btn"
                  disabled={steeringDraft}
                  onClick={onEnqueueDraft}
                  className="cds-ghost-btn flex h-7 items-center gap-1 rounded-lg border px-2 text-[11.5px] font-medium"
                  style={{
                    borderColor: "var(--border-hairline)",
                    color: "var(--text-secondary)",
                  }}
                  title="加入发送队列，本轮结束后自动发送"
                >
                  <ListPlus className="size-3" />
                  <span>排队</span>
                </button>
              )}
              <button
                type="button"
                data-testid="cowork-stop-btn"
                onClick={() => (onStop ? onStop() : void interruptActiveSession())}
                className="cds-icon-press flex size-7 items-center justify-center rounded-xl border transition-colors hover:bg-red-500/10"
                style={{
                  borderColor: "var(--danger)",
                  color: "var(--danger)",
                }}
                title="停止执行"
                aria-label="停止执行"
              >
                <Square className="size-3.5 fill-current" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={steeringDraft || (!draft.trim() && effectivePendingUploads.length === 0)}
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

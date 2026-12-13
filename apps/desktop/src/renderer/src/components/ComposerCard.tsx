import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Folder,
  FolderPlus,
  Paperclip,
  Plus,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import type { MountMode } from "@navis/ipc-contract";
import {
  getConfiguredProfiles,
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
import { ToggleSwitch } from "./ToggleSwitch";

type OpenMenu =
  | null
  | { kind: "plus" }
  | { kind: "skills" }
  | { kind: "model" }
  | { kind: "permission" }
  | { kind: "mount"; mountId: string };

interface ComposerCardProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  dragOver: boolean;
  centered?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
}

export function ComposerCard({
  draft,
  onDraftChange,
  onSend,
  dragOver,
  centered = false,
  textareaRef,
}: ComposerCardProps) {
  const activeSession = useAppStore((s) => s.activeSession);
  const profiles = useAppStore((s) => s.profiles);
  const authStatus = useAppStore((s) => s.authStatus);
  const skills = useAppStore((s) => s.skills);
  const defaultPermissionMode = useAppStore((s) => s.defaultPermissionMode);

  const interruptActiveSession = useAppStore((s) => s.interruptActiveSession);
  const setSessionModel = useAppStore((s) => s.setSessionModel);
  const setSessionPermissionMode = useAppStore(
    (s) => s.setSessionPermissionMode,
  );
  const addFolderMount = useAppStore((s) => s.addFolderMount);
  const updateFolderMountMode = useAppStore((s) => s.updateFolderMountMode);
  const uploadFiles = useAppStore((s) => s.uploadFiles);
  const toggleSkill = useAppStore((s) => s.toggleSkill);
  const openSettings = useAppStore((s) => s.openSettings);
  const setActiveView = useAppStore((s) => s.setActiveView);

  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inputRef = textareaRef ?? localTextareaRef;

  const configuredProfiles = useMemo(
    () => getConfiguredProfiles(profiles, authStatus),
    [profiles, authStatus],
  );

  const activeMounts = useMemo(
    () => (activeSession?.mounts ?? []).filter((m) => m.mode !== "off"),
    [activeSession?.mounts],
  );
  const uploadedFiles = activeSession?.uploads ?? [];
  const hasTopPills = activeMounts.length > 0 || uploadedFiles.length > 0;

  const isRunning = activeSession?.status === "running";
  const permissionMode = activeSession?.permissionMode ?? defaultPermissionMode;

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

  const enabledSkillsCount = useMemo(
    () => skills.filter((s) => s.enabled).length,
    [skills],
  );

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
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

  const popoverAlignClass = centered ? "top-full mt-2" : "bottom-full mb-2";

  return (
    <div
      ref={containerRef}
      className={cn(
        "relative w-full rounded-2xl border transition-colors",
        centered ? "max-w-[720px]" : "max-w-[760px]",
      )}
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: dragOver ? "var(--accent)" : "var(--border-default)",
        boxShadow: "var(--shadow-composer)",
      }}
    >
      {/* Top Attachments & Mounted Folders Pill Bar */}
      {hasTopPills && (
        <div className="flex flex-wrap items-center gap-1.5 px-3.5 pt-3 pb-1">
          {activeMounts.map((mount) => {
            const isOpen =
              openMenu?.kind === "mount" && openMenu.mountId === mount.id;
            const isRwd = mount.mode === "rwd";

            return (
              <div key={mount.id} className="relative">
                <button
                  type="button"
                  onClick={() =>
                    setOpenMenu(
                      isOpen ? null : { kind: "mount", mountId: mount.id },
                    )
                  }
                  className="navis-row-hover flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: isOpen
                      ? "var(--accent)"
                      : "var(--border-subtle)",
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
                    className="size-3"
                    style={{ color: "var(--text-muted)" }}
                  />
                </button>

                {isOpen && (
                  <div
                    className={cn(
                      "absolute left-0 z-30 w-56 rounded-xl border p-1.5",
                      centered ? "top-full mt-1.5" : "bottom-full mb-1.5",
                    )}
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-default)",
                      boxShadow: "var(--shadow-popover)",
                    }}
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
                      style={{ borderColor: "var(--border-subtle)" }}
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
                          className="navis-row-hover flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left"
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
                      style={{ borderColor: "var(--border-subtle)" }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        void updateFolderMountMode(mount.id, "off");
                        setOpenMenu(null);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors hover:bg-red-500/10"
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
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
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

      {/* Middle Adaptive Textarea */}
      <div className="px-4 pt-3.5 pb-2">
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              onSend();
            }
          }}
          rows={centered ? 2 : 1}
          placeholder="输入任务，或直接拖入文件…"
          data-testid="cowork-composer"
          className="block w-full resize-none bg-transparent text-[14.5px] leading-[1.6] outline-none select-text placeholder:text-[var(--text-muted)]"
          style={{ color: "var(--text-primary)" }}
        />
      </div>

      {/* Bottom Action Bar */}
      <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
        {/* Left Tools: + Menu, Folder quick-add, Skills Popover */}
        <div className="flex items-center gap-1">
          {/* + Popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() =>
                setOpenMenu(openMenu?.kind === "plus" ? null : { kind: "plus" })
              }
              className="navis-row-hover flex size-8 items-center justify-center rounded-lg"
              style={{ color: "var(--text-secondary)" }}
              title="添加文件或工作文件夹"
              aria-label="添加文件或工作文件夹"
            >
              <Plus className="size-4" />
            </button>

            {openMenu?.kind === "plus" && (
              <div
                className={cn(
                  "absolute left-0 z-30 w-48 rounded-xl border p-1.5",
                  popoverAlignClass,
                )}
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-default)",
                  boxShadow: "var(--shadow-popover)",
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    void uploadFiles();
                  }}
                  className="navis-row-hover flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px]"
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
                  className="navis-row-hover flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px]"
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
            className="navis-row-hover flex size-8 items-center justify-center rounded-lg"
            style={{ color: "var(--text-secondary)" }}
            title="添加工作文件夹"
            aria-label="添加工作文件夹"
          >
            <FolderPlus className="size-4" />
          </button>

          {/* Skills quick toggle popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() =>
                setOpenMenu(
                  openMenu?.kind === "skills" ? null : { kind: "skills" },
                )
              }
              className="navis-row-hover flex h-8 items-center gap-1 rounded-lg px-2 text-[12px]"
              style={{
                color:
                  openMenu?.kind === "skills"
                    ? "var(--accent)"
                    : "var(--text-secondary)",
              }}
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
                  "absolute left-0 z-30 w-72 rounded-xl border p-2",
                  popoverAlignClass,
                )}
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-default)",
                  boxShadow: "var(--shadow-popover)",
                }}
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
                          className="navis-row-hover flex items-center justify-between gap-2 rounded-lg px-2 py-1.5"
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
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      setActiveView("skills-mcp");
                    }}
                    className="navis-row-hover flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[12px]"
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

        {/* Right Controls: Configured-only Model Picker + Permission Mode + Send/Stop */}
        <div className="flex items-center gap-1.5">
          {/* Model Selector Popover OR Configure CTA */}
          {configuredProfiles.length === 0 ? (
            <button
              type="button"
              onClick={() => openSettings("models")}
              data-testid="configure-models-cta"
              className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <span>配置模型</span>
              <ArrowRight className="size-3.5" />
            </button>
          ) : (
            <div className="relative">
              <button
                type="button"
                onClick={() =>
                  setOpenMenu(
                    openMenu?.kind === "model" ? null : { kind: "model" },
                  )
                }
                data-testid="model-picker-trigger"
                className="navis-row-hover flex h-8 max-w-[200px] items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
                title="切换当前模型"
              >
                <span className="truncate">
                  {activeProfile ? getProfileShortName(activeProfile) : "选择模型"}
                </span>
                <ChevronDown className="size-3.5 shrink-0 opacity-75" />
              </button>

              {openMenu?.kind === "model" && (
                <div
                  data-testid="model-picker-menu"
                  className={cn(
                    "absolute right-0 z-30 w-72 rounded-xl border p-1.5",
                    popoverAlignClass,
                  )}
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-default)",
                    boxShadow: "var(--shadow-popover)",
                  }}
                >
                  <div
                    className="px-2.5 py-1 text-[11px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    已配置模型
                  </div>
                  <div className="max-h-64 space-y-0.5 overflow-y-auto">
                    {configuredProfiles.map((p) => {
                      const selected = activeProfile?.id === p.id;
                      const currentModel = selected
                        ? activeSession?.model || p.model
                        : p.model;
                      return (
                        <div key={p.id} className="rounded-lg">
                          <button
                            type="button"
                            onClick={() => {
                              void setSessionModel(p.id, p.model);
                              setOpenMenu(null);
                            }}
                            className="navis-row-hover flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="truncate text-[13px] font-medium"
                                  style={{ color: "var(--text-primary)" }}
                                >
                                  {getProfileShortName(p)}
                                </span>
                                <span
                                  className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                                  style={{
                                    backgroundColor:
                                      p.track === "subscription"
                                        ? "var(--accent-soft)"
                                        : "var(--bg-hover)",
                                    color:
                                      p.track === "subscription"
                                        ? "var(--accent)"
                                        : "var(--text-muted)",
                                  }}
                                >
                                  {getTrackLabel(p.track)}
                                </span>
                              </div>
                              <div
                                className="mt-0.5 truncate font-mono text-[11px]"
                                style={{ color: "var(--text-muted)" }}
                              >
                                {currentModel}
                              </div>
                            </div>
                            {selected && (
                              <Check
                                className="mt-0.5 size-4 shrink-0"
                                style={{ color: "var(--accent)" }}
                              />
                            )}
                          </button>

                          {selected && p.availableModels.length > 1 && (
                            <div className="flex flex-wrap gap-1 px-2.5 pb-2">
                              {p.availableModels.map((subModel) => {
                                const isActiveModel = currentModel === subModel;
                                return (
                                  <button
                                    key={subModel}
                                    type="button"
                                    onClick={() => {
                                      void setSessionModel(p.id, subModel);
                                      setOpenMenu(null);
                                    }}
                                    className="rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] transition-colors"
                                    style={
                                      isActiveModel
                                        ? {
                                            borderColor: "var(--accent)",
                                            backgroundColor: "var(--accent-soft)",
                                            color: "var(--accent)",
                                          }
                                        : {
                                            borderColor: "var(--border-subtle)",
                                            color: "var(--text-muted)",
                                          }
                                    }
                                  >
                                    {subModel}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div
                    className="mt-1.5 border-t pt-1.5"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        openSettings("models");
                      }}
                      className="navis-row-hover flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <span className="flex items-center gap-1.5">
                        <SlidersHorizontal className="size-3.5" />
                        <span>管理模型与订阅</span>
                      </span>
                      <ArrowRight className="size-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Permission Mode Compact Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() =>
                setOpenMenu(
                  openMenu?.kind === "permission"
                    ? null
                    : { kind: "permission" },
                )
              }
              data-testid="permission-mode-trigger"
              className="navis-row-hover flex h-8 items-center gap-1 rounded-lg px-2 text-[12px]"
              style={{ color: "var(--text-muted)" }}
              title="切换执行权限模式"
            >
              <Shield className="size-3.5" />
              <span>{getPermissionModeLabel(permissionMode)}</span>
              <ChevronDown className="size-3 opacity-75" />
            </button>

            {openMenu?.kind === "permission" && (
              <div
                className={cn(
                  "absolute right-0 z-30 w-60 rounded-xl border p-1.5",
                  popoverAlignClass,
                )}
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-default)",
                  boxShadow: "var(--shadow-popover)",
                }}
              >
                {PERMISSION_MODE_OPTIONS.map((m) => {
                  const selected = permissionMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        void setSessionPermissionMode(m.id);
                        setOpenMenu(null);
                      }}
                      className="navis-row-hover flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left"
                    >
                      <div>
                        <div
                          className="text-[12.5px] font-medium"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {m.label}
                        </div>
                        <div
                          className="mt-0.5 text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {m.description}
                        </div>
                      </div>
                      {selected && (
                        <Check
                          className="mt-0.5 size-3.5 shrink-0"
                          style={{ color: "var(--accent)" }}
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
              className="flex size-8 items-center justify-center rounded-lg border transition-colors hover:bg-red-500/10"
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
              onClick={onSend}
              disabled={!draft.trim()}
              data-testid="cowork-send-btn"
              className="navis-accent-btn flex size-8 items-center justify-center rounded-full"
              title="发送（Enter）"
              aria-label="发送任务"
            >
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { RotateCcw, Search } from "lucide-react";
import { getNavisApi } from "../../../lib/navisClient";
import {
  APP_SHORTCUT_ACTIONS,
  type AppShortcutActionId,
  eventToAccelerator,
  formatShortcutForDisplay,
  resolveShortcut,
  toElectronAccelerator,
} from "../../../lib/shortcuts";
import { formatBytes } from "../../../lib/utils";
import { useAppStore } from "../../../store/useAppStore";
import { AppUpdateControl } from "../../AppUpdateControl";
import { ToggleSwitch } from "../../ToggleSwitch";
import {
  SettingsDrillInHeader,
  SettingsDrillInRow,
  SettingsRow,
  SettingsSection,
} from "../SettingsPrimitives";

const QUICK_ENTRY_PRESETS = [
  { value: "Alt+Space", label: "Alt + Space" },
  { value: "Ctrl+Shift+Space", label: "Ctrl + Shift + Space" },
  { value: "", label: "禁用热键" },
];

export function DesktopAppTab({
  drillIn,
  setDrillIn,
  onOpenStorageDialog,
  onOpenRelocateDialog,
  highlightedAnchor,
}: {
  drillIn: string | null;
  setDrillIn: (view: string | null) => void;
  onOpenStorageDialog: () => void;
  onOpenRelocateDialog: () => void;
  highlightedAnchor: string | null;
}) {
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const resetAppShortcuts = useAppStore((s) => s.resetAppShortcuts);
  const storageInfo = useAppStore((s) => s.storageInfo);
  const storageBreakdown = useAppStore((s) => s.storageBreakdown);
  const refreshStorageInfo = useAppStore((s) => s.refreshStorageInfo);
  const refreshStorageBreakdown = useAppStore((s) => s.refreshStorageBreakdown);
  const resetStorageToDefault = useAppStore((s) => s.resetStorageToDefault);
  const showToast = useAppStore((s) => s.showToast);

  const [recordingQuick, setRecordingQuick] = useState(false);
  const [resettingDefault, setResettingDefault] = useState(false);

  useEffect(() => {
    void refreshStorageInfo();
    if (!storageBreakdown) {
      void refreshStorageBreakdown();
    }
  }, [refreshStorageInfo, refreshStorageBreakdown, storageBreakdown]);

  useEffect(() => {
    if (!recordingQuick) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingQuick(false);
        return;
      }
      const accel = eventToAccelerator(e);
      if (accel) {
        const electronAccel = toElectronAccelerator(accel);
        setRecordingQuick(false);
        void updateAppSettings({ quickEntryShortcut: electronAccel });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recordingQuick, updateAppSettings]);

  if (drillIn === "shortcuts") {
    return (
      <KeyboardShortcutsView
        onBack={() => setDrillIn(null)}
        shortcuts={appSettings.shortcuts}
        onSaveShortcut={(id, accel) =>
          void updateAppSettings({
            shortcuts: { ...appSettings.shortcuts, [id]: accel },
          })
        }
        onResetOne={(id) => {
          const next = { ...appSettings.shortcuts };
          delete next[id];
          void updateAppSettings({ shortcuts: next });
        }}
        onResetAll={() => void resetAppShortcuts()}
      />
    );
  }

  const quickPresetKnown = QUICK_ENTRY_PRESETS.some(
    (p) => p.value === appSettings.quickEntryShortcut,
  );

  const handleResetToDefaultStorage = async () => {
    setResettingDefault(true);
    try {
      const res = await resetStorageToDefault({ cleanupOld: false });
      if (!res.ok && res.error) {
        showToast(res.error);
      }
    } finally {
      setResettingDefault(false);
    }
  };

  return (
    <div>
      <SettingsSection
        id="desktop-updates"
        title="应用更新"
        highlighted={highlightedAnchor === "desktop-updates"}
      >
        <AppUpdateControl />
      </SettingsSection>

      <SettingsSection
        id="desktop-startup-tray"
        title="桌面集成"
        highlighted={highlightedAnchor === "desktop-startup-tray"}
      >
        <SettingsRow
          title="开机自动启动"
          description="登录计算机时自动启动 Navis 桌面端。"
          control={
            <ToggleSwitch
              checked={appSettings.launchAtLogin}
              onChange={(launchAtLogin) =>
                void updateAppSettings({ launchAtLogin })
              }
              ariaLabel="开机自动启动"
            />
          }
        />

        <SettingsRow
          title="保留在系统托盘运行"
          description="关闭主窗口时最小化到系统托盘，保持后台定时任务与快速唤起可用。"
          control={
            <ToggleSwitch
              checked={appSettings.keepInTray}
              onChange={(keepInTray) => void updateAppSettings({ keepInTray })}
              ariaLabel="保留在系统托盘运行"
            />
          }
        />

        <SettingsRow
          title="全局快捷唤起热键"
          description="在任意应用中按下该组合键即可快速唤起或隐藏 Navis 窗口。"
          control={
            <div className="flex items-center gap-2">
              <select
                aria-label="全局快捷唤起热键"
                value={
                  quickPresetKnown ? appSettings.quickEntryShortcut : "__custom__"
                }
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "__custom__") {
                    setRecordingQuick(true);
                  } else {
                    void updateAppSettings({ quickEntryShortcut: val });
                  }
                }}
                className="h-8 rounded-lg border px-2.5 text-[12.5px] outline-none"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                {QUICK_ENTRY_PRESETS.map((p) => (
                  <option key={p.value || "none"} value={p.value}>
                    {p.label}
                  </option>
                ))}
                <option value="__custom__">
                  {quickPresetKnown
                    ? "自定义录制…"
                    : `自定义 (${formatShortcutForDisplay(appSettings.quickEntryShortcut)})`}
                </option>
              </select>

              <button
                type="button"
                data-shortcut-recorder="true"
                onClick={() => setRecordingQuick((v) => !v)}
                className="cds-ghost-btn h-8 rounded-lg border px-2.5 text-[12px]"
                style={{
                  borderColor: recordingQuick
                    ? "var(--accent)"
                    : "var(--border-default)",
                  color: recordingQuick
                    ? "var(--accent)"
                    : "var(--text-secondary)",
                }}
              >
                {recordingQuick ? "请按键…" : "录制"}
              </button>
            </div>
          }
        />

        <SettingsRow
          title="任务运行时阻止电脑休眠"
          description="当有 Cowork 会话正在执行时保持系统唤醒，防止长任务或定时任务中断。"
          control={
            <ToggleSwitch
              checked={appSettings.keepAwakeWhileRunning}
              onChange={(keepAwakeWhileRunning) =>
                void updateAppSettings({ keepAwakeWhileRunning })
              }
              ariaLabel="任务运行时阻止电脑休眠"
            />
          }
        />

        <SettingsRow
          title="导出或下载文件时询问保存位置"
          description="关闭后，导出的生成产物将直接保存到系统「下载」目录。"
          control={
            <ToggleSwitch
              checked={appSettings.askWhereToSaveDownloads}
              onChange={(askWhereToSaveDownloads) =>
                void updateAppSettings({ askWhereToSaveDownloads })
              }
              ariaLabel="导出文件时询问保存位置"
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        id="desktop-storage"
        title="存储"
        highlighted={highlightedAnchor === "desktop-storage"}
      >
        <SettingsRow
          title="存储文件夹"
          description={
            storageInfo ? (
              <div className="space-y-0.5">
                <button
                  type="button"
                  onClick={() =>
                    void getNavisApi().window.openPath({
                      path: storageInfo.rootDir,
                    })
                  }
                  className="max-w-full truncate font-mono text-[12px] underline-offset-2 hover:underline"
                  style={{ color: "var(--text-primary)" }}
                  title={storageInfo.rootDir}
                >
                  {storageInfo.rootDir}
                </button>
                <div className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                  数据目录：{storageInfo.dataDir} · 镜像目录：{storageInfo.vmBundleDir}
                </div>
                {storageInfo.blockedReason && (
                  <div className="text-[11.5px]" style={{ color: "var(--warning)" }}>
                    {storageInfo.blockedReason}
                  </div>
                )}
              </div>
            ) : (
              "正在读取存储路径…"
            )
          }
          control={
            <div className="flex items-center gap-2">
              {storageInfo?.isCustomRoot && (
                <button
                  type="button"
                  disabled={!storageInfo.canRelocate || resettingDefault}
                  onClick={() => void handleResetToDefaultStorage()}
                  className="cds-ghost-btn rounded-lg border px-2.5 py-1.5 text-[12.5px] disabled:opacity-45"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {resettingDefault ? "恢复中…" : "恢复默认"}
                </button>
              )}
              <button
                type="button"
                data-testid="open-relocate-dialog-btn"
                disabled={storageInfo ? !storageInfo.canRelocate : false}
                onClick={onOpenRelocateDialog}
                className="cds-ghost-btn rounded-lg border px-3 py-1.5 text-[12.5px] font-medium disabled:opacity-45"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                更改
              </button>
            </div>
          }
        />

        <SettingsRow
          title="存储空间"
          description={
            storageBreakdown
              ? `当前共占用 ${formatBytes(storageBreakdown.totalBytes)}（会话任务、Micro-VM 镜像与缓存日志）`
              : "查看会话任务、Micro-VM 镜像及缓存占用并释放空间。"
          }
          control={
            <button
              type="button"
              data-testid="open-device-storage-btn"
              onClick={onOpenStorageDialog}
              className="cds-ghost-btn rounded-lg border px-3 py-1.5 text-[12.5px] font-medium"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              管理
            </button>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="desktop-shortcuts"
        title="快捷方式"
        highlighted={highlightedAnchor === "desktop-shortcuts"}
      >
        <SettingsDrillInRow
          testId="drill-in-shortcuts-btn"
          title="键盘快捷键"
          description="查看与自定义应用内操作快捷键，支持冲突检测与一键重置。"
          onClick={() => setDrillIn("shortcuts")}
        />
      </SettingsSection>
    </div>
  );
}

function KeyboardShortcutsView({
  onBack,
  shortcuts,
  onSaveShortcut,
  onResetOne,
  onResetAll,
}: {
  onBack: () => void;
  shortcuts: Record<string, string>;
  onSaveShortcut: (id: AppShortcutActionId, accel: string) => void;
  onResetOne: (id: AppShortcutActionId) => void;
  onResetAll: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "changed">("all");
  const [recordingId, setRecordingId] = useState<AppShortcutActionId | null>(
    null,
  );
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!recordingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingId(null);
        setConflictMsg(null);
        return;
      }
      const accel = eventToAccelerator(e);
      if (!accel) return;

      const conflict = APP_SHORTCUT_ACTIONS.find(
        (a) =>
          a.id !== recordingId &&
          resolveShortcut(a.id, shortcuts).toLowerCase() === accel.toLowerCase(),
      );
      if (conflict) {
        setConflictMsg(
          `快捷键「${formatShortcutForDisplay(accel)}」已被「${conflict.label}」占用。`,
        );
        return;
      }
      setConflictMsg(null);
      onSaveShortcut(recordingId, accel);
      setRecordingId(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recordingId, shortcuts, onSaveShortcut]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return APP_SHORTCUT_ACTIONS.filter((item) => {
      const isModified = Boolean(shortcuts[item.id]);
      if (filterMode === "changed" && !isModified) return false;
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [query, filterMode, shortcuts]);

  const hasAnyModified = Object.keys(shortcuts).length > 0;

  return (
    <div>
      <SettingsDrillInHeader
        title="键盘快捷键"
        onBack={onBack}
        rightSlot={
          hasAnyModified && (
            <button
              type="button"
              onClick={onResetAll}
              className="cds-ghost-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-secondary)",
              }}
            >
              <RotateCcw className="size-3.5" />
              <span>全部重置</span>
            </button>
          )
        }
      />

      <div className="mb-4 flex items-center gap-2">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute top-2.5 left-2.5 size-3.5"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索快捷键…"
            className="h-8 w-full rounded-lg border pr-3 pl-8 text-[12.5px] outline-none"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          />
        </div>

        <select
          aria-label="筛选快捷键"
          value={filterMode}
          onChange={(e) => setFilterMode(e.target.value as "all" | "changed")}
          className="h-8 rounded-lg border px-2.5 text-[12.5px] outline-none"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-default)",
            color: "var(--text-primary)",
          }}
        >
          <option value="all">全部快捷键</option>
          <option value="changed">仅已修改</option>
        </select>
      </div>

      {conflictMsg && (
        <div
          className="mb-3 rounded-lg border px-3 py-2 text-[12px]"
          style={{
            borderColor: "var(--danger)",
            backgroundColor: "var(--danger-soft)",
            color: "var(--danger)",
          }}
        >
          {conflictMsg}
        </div>
      )}

      <div className="settings-group-dividers">
        {rows.length === 0 ? (
          <div
            className="py-8 text-center text-[12.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            没有匹配的快捷键项。
          </div>
        ) : (
          rows.map((item) => {
            const currentAccel = resolveShortcut(item.id, shortcuts);
            const isModified = Boolean(shortcuts[item.id]);
            const isRecording = recordingId === item.id;

            return (
              <SettingsRow
                key={item.id}
                title={item.label}
                description={item.description}
                control={
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-shortcut-recorder="true"
                      onClick={() => {
                        setConflictMsg(null);
                        setRecordingId(isRecording ? null : item.id);
                      }}
                      className="min-w-[110px] rounded-md border px-2.5 py-1 text-center font-mono text-[12px] transition-colors"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: isRecording
                          ? "var(--accent)"
                          : "var(--border-default)",
                        color: isRecording
                          ? "var(--accent)"
                          : "var(--text-primary)",
                      }}
                    >
                      {isRecording
                        ? "请按下组合键…"
                        : formatShortcutForDisplay(currentAccel)}
                    </button>
                    {isModified && (
                      <button
                        type="button"
                        onClick={() => onResetOne(item.id)}
                        title="恢复默认"
                        className="cds-ghost-btn rounded-md p-1"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <RotateCcw className="size-3.5" />
                      </button>
                    )}
                  </div>
                }
              />
            );
          })
        )}
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Blocks,
  CalendarClock,
  FolderPlus,
  HardDrive,
  KeyRound,
  MessageSquare,
  Moon,
  Plus,
  Search,
  Settings,
  Sliders,
  Sun,
  X,
} from "lucide-react";
import { formatShortTime } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";

interface QuickActionItem {
  id: string;
  label: string;
  hint?: string;
  keywords: string;
  icon: typeof Plus;
  run: () => void;
}

export function CommandPalette() {
  const open = useAppStore((s) => s.commandPaletteOpen);
  const closeCommandPalette = useAppStore((s) => s.closeCommandPalette);
  const sessions = useAppStore((s) => s.sessions);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const searchHits = useAppStore((s) => s.searchHits);
  const searchTranscripts = useAppStore((s) => s.searchTranscripts);
  const selectSession = useAppStore((s) => s.selectSession);
  const createSession = useAppStore((s) => s.createSession);
  const addFolderMount = useAppStore((s) => s.addFolderMount);
  const openSettings = useAppStore((s) => s.openSettings);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setSelectedIndex(0);
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  const quickActions = useMemo<QuickActionItem[]>(
    () => [
      {
        id: "new-task",
        label: "新建任务",
        hint: "Ctrl+N",
        keywords: "新建 任务 对话 new",
        icon: Plus,
        run: () => {
          closeCommandPalette();
          void createSession();
        },
      },
      {
        id: "add-folder",
        label: "添加工作文件夹",
        keywords: "目录 文件夹 挂载 workspace folder",
        icon: FolderPlus,
        run: () => {
          closeCommandPalette();
          void addFolderMount();
        },
      },
      {
        id: "models-settings",
        label: "配置模型与订阅",
        keywords: "模型 订阅 api key claude deepseek kimi glm",
        icon: KeyRound,
        run: () => openSettings("models"),
      },
      {
        id: "open-settings",
        label: "打开设置",
        hint: "Ctrl+,",
        keywords: "设置 外观 个性化 settings",
        icon: Settings,
        run: () => openSettings("appearance"),
      },
      {
        id: "storage-settings",
        label: "存储空间与换盘迁移",
        keywords: "存储 换盘 磁盘 空间 迁移 storage relocate",
        icon: HardDrive,
        run: () => openSettings("desktop"),
      },
      {
        id: "developer-settings",
        label: "开发者与沙箱诊断",
        keywords: "开发者 日志 沙箱 vm diagnostics developer",
        icon: Sliders,
        run: () => openSettings("developer"),
      },
      {
        id: "toggle-theme",
        label: theme === "dark" ? "切换为浅色主题（象牙纸韵）" : "切换为深色主题（暖炭曜石）",
        keywords: "主题 深色 浅色 配色 theme",
        icon: theme === "dark" ? Sun : Moon,
        run: () => {
          toggleTheme();
          closeCommandPalette();
        },
      },
      {
        id: "nav-skills",
        label: "前往技能与工具",
        keywords: "技能 工具 skills mcp",
        icon: Blocks,
        run: () => {
          setActiveView("skills-mcp");
          closeCommandPalette();
        },
      },
      {
        id: "nav-schedules",
        label: "前往定时任务",
        keywords: "定时 计划 cron schedule",
        icon: CalendarClock,
        run: () => {
          setActiveView("schedules");
          closeCommandPalette();
        },
      },
    ],
    [
      addFolderMount,
      closeCommandPalette,
      createSession,
      openSettings,
      setActiveView,
      theme,
      toggleTheme,
    ],
  );

  const query = searchQuery.trim().toLowerCase();

  const filteredActions = useMemo(() => {
    if (!query) return quickActions.slice(0, 5);
    return quickActions.filter(
      (a) =>
        a.label.toLowerCase().includes(query) ||
        a.keywords.toLowerCase().includes(query),
    );
  }, [query, quickActions]);

  const filteredSessions = useMemo(() => {
    if (!query) return sessions.slice(0, 6);
    return sessions.filter((s) => s.title.toLowerCase().includes(query));
  }, [query, sessions]);

  const selectableItems = useMemo(() => {
    const items: Array<{ key: string; run: () => void }> = [];
    for (const s of filteredSessions) {
      items.push({
        key: `sess-${s.id}`,
        run: () => void selectSession(s.id),
      });
    }
    if (query) {
      for (let i = 0; i < searchHits.length; i++) {
        const hit = searchHits[i];
        items.push({
          key: `hit-${hit.sessionId}-${i}`,
          run: () => void selectSession(hit.sessionId),
        });
      }
    }
    for (const a of filteredActions) {
      items.push({ key: `act-${a.id}`, run: a.run });
    }
    return items;
  }, [filteredActions, filteredSessions, query, searchHits, selectSession]);

  if (!open) return null;

  let runningIdx = 0;

  return (
    <div
      data-testid="command-palette"
      className="cds-dialog-backdrop fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      onClick={closeCommandPalette}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="cds-dialog-panel flex max-h-[68vh] w-full max-w-[560px] flex-col overflow-hidden rounded-[18px]"
        style={{
          backgroundColor: "var(--bg-elevated)",
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setSelectedIndex((prev) =>
              selectableItems.length === 0
                ? 0
                : (prev + 1) % selectableItems.length,
            );
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSelectedIndex((prev) =>
              selectableItems.length === 0
                ? 0
                : (prev - 1 + selectableItems.length) % selectableItems.length,
            );
          } else if (e.key === "Enter" && selectableItems[selectedIndex]) {
            e.preventDefault();
            selectableItems[selectedIndex].run();
          }
        }}
      >
        {/* Search Input */}
        <div
          className="flex items-center gap-3 border-b px-4 py-3.5"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <Search
            className="size-4 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            ref={inputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSelectedIndex(0);
              void searchTranscripts(e.target.value);
            }}
            placeholder="搜索历史任务、对话内容或快捷操作…"
            aria-label="全局搜索"
            className="flex-1 bg-transparent text-[14px] outline-none select-text"
            style={{ color: "var(--text-primary)" }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => void searchTranscripts("")}
              className="navis-row-hover rounded-md p-1"
              style={{ color: "var(--text-muted)" }}
              aria-label="清空搜索"
            >
              <X className="size-3.5" />
            </button>
          )}
          <kbd
            className="rounded border px-1.5 py-0.5 text-[10px]"
            style={{
              borderColor: "var(--border-default)",
              color: "var(--text-muted)",
            }}
          >
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {filteredSessions.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                {query ? "匹配的任务" : "最近任务"}
              </div>
              {filteredSessions.map((sess) => {
                const idx = runningIdx++;
                const selected = idx === selectedIndex;
                return (
                  <button
                    key={sess.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => void selectSession(sess.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <MessageSquare
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      />
                      <span className="truncate">
                        {sess.title === "New Cowork Session"
                          ? "新任务"
                          : sess.title}
                      </span>
                    </span>
                    <span
                      className="shrink-0 text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {formatShortTime(sess.updatedAt)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {query && searchHits.length > 0 && (
            <div className="mb-2">
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                对话记录匹配
              </div>
              {searchHits.map((hit, i) => {
                const idx = runningIdx++;
                const selected = idx === selectedIndex;
                return (
                  <button
                    key={`${hit.sessionId}-${i}`}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => void selectSession(hit.sessionId)}
                    className="block w-full rounded-lg px-2.5 py-2 text-left transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                    }}
                  >
                    <div
                      className="truncate text-[13px] font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {hit.sessionTitle === "New Cowork Session"
                        ? "新任务"
                        : hit.sessionTitle}
                    </div>
                    <div
                      className="mt-0.5 truncate text-[12px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {hit.snippet}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {filteredActions.length > 0 && (
            <div>
              <div
                className="px-2.5 py-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                快捷操作
              </div>
              {filteredActions.map((act) => {
                const Icon = act.icon;
                const idx = runningIdx++;
                const selected = idx === selectedIndex;
                return (
                  <button
                    key={act.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={act.run}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                    style={{
                      backgroundColor: selected ? "var(--bg-hover)" : undefined,
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className="size-3.5 shrink-0"
                        style={{ color: "var(--text-secondary)" }}
                      />
                      <span>{act.label}</span>
                    </span>
                    {act.hint && (
                      <span
                        className="text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {act.hint}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {selectableItems.length === 0 && (
            <div
              className="py-10 text-center text-[13px]"
              style={{ color: "var(--text-muted)" }}
            >
              未找到匹配的历史任务或操作
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

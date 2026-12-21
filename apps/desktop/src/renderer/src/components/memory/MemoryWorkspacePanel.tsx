import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Brain,
  Eye,
  FolderOpen,
  FileText,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  isValidMemoryFileName,
  MEMORY_INDEX_FILE,
  MEMORY_INDEX_SOFT_MAX_BYTES,
  MEMORY_INDEX_SOFT_MAX_LINES,
  type MemoryFileSummary,
  type MemoryScopeId,
  type MemoryScopeInfo,
  type MemoryTopicType,
} from "@navis/ipc-contract";
import { getNavisApi } from "../../lib/navisClient";
import { useAppStore } from "../../store/useAppStore";
import { MarkdownView } from "../MarkdownView";
import { Button, ConfirmDialog } from "../ui";

const TYPE_LABELS: Record<MemoryTopicType, string> = {
  user: "用户偏好",
  feedback: "纠偏反馈",
  project: "项目约定",
  reference: "参考链接",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function buildTopicTemplate(file: string, type: MemoryTopicType): string {
  const title = file.replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim() || "新记忆";
  return `---\nname: ${title}\ndescription: 一句话说明何时需要参考这条记忆\ntype: ${type}\n---\n\n在这里记录可复用的事实或规则。\n`;
}

export function MemoryWorkspacePanel({
  sessionId,
  compact = false,
  onOpenFullView,
}: {
  sessionId?: string;
  compact?: boolean;
  onOpenFullView?: () => void;
}) {
  const showToast = useAppStore((s) => s.showToast);

  const [scopes, setScopes] = useState<MemoryScopeInfo[]>([]);
  const [selectedScopeId, setSelectedScopeId] = useState<MemoryScopeId>("global");
  const [files, setFiles] = useState<MemoryFileSummary[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>("");
  const [draft, setDraft] = useState<string>("");
  const [savedContent, setSavedContent] = useState<string>("");
  const [loadedSha256, setLoadedSha256] = useState<string | undefined>(undefined);
  const [mode, setMode] = useState<"edit" | "preview">("edit");

  const [loadingScopes, setLoadingScopes] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [saving, setSaving] = useState(false);
  const [consolidating, setConsolidating] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const [creating, setCreating] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [newFileType, setNewFileType] = useState<MemoryTopicType>("project");
  const [createError, setCreateError] = useState<string | null>(null);

  const dirty = draft !== savedContent;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const selectedScopeRef = useRef(selectedScopeId);
  selectedScopeRef.current = selectedScopeId;
  const selectedFileRef = useRef(selectedFile);
  selectedFileRef.current = selectedFile;

  const currentScope = useMemo(
    () => scopes.find((s) => s.scopeId === selectedScopeId),
    [scopes, selectedScopeId],
  );
  const currentSummary = useMemo(
    () => files.find((f) => f.file === selectedFile),
    [files, selectedFile],
  );

  const loadFile = useCallback(
    async (scopeId: MemoryScopeId, file: string) => {
      setConflictError(null);
      try {
        const res = await getNavisApi().memory.readFile({ scopeId, file });
        if (selectedScopeRef.current !== scopeId) return;
        setSelectedFile(res.file);
        setDraft(res.content);
        setSavedContent(res.content);
        setLoadedSha256(res.sha256);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [showToast],
  );

  const refreshFiles = useCallback(
    async (scopeId: MemoryScopeId, preserveSelection = true) => {
      setLoadingFiles(true);
      try {
        const list = await getNavisApi().memory.listFiles({ scopeId });
        if (selectedScopeRef.current !== scopeId) return;
        setFiles(list);
        if (list.length === 0) {
          if (!dirtyRef.current) {
            setSelectedFile("");
            setDraft("");
            setSavedContent("");
            setLoadedSha256(undefined);
          }
          return;
        }
        const stillExists =
          preserveSelection && list.some((f) => f.file === selectedFileRef.current);
        if (!stillExists) {
          if (!dirtyRef.current) {
            const target = list.find((f) => f.isIndex) ?? list[0];
            await loadFile(scopeId, target.file);
          }
        } else if (!dirtyRef.current && selectedFileRef.current) {
          const latestMeta = list.find((f) => f.file === selectedFileRef.current);
          if (latestMeta && latestMeta.sha256 !== loadedSha256) {
            await loadFile(scopeId, selectedFileRef.current);
          }
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      } finally {
        if (selectedScopeRef.current === scopeId) {
          setLoadingFiles(false);
        }
      }
    },
    [loadFile, loadedSha256, showToast],
  );

  const refreshScopes = useCallback(async () => {
    setLoadingScopes(true);
    try {
      const list = await getNavisApi().memory.listScopes(
        sessionId ? { sessionId } : undefined,
      );
      setScopes(list);
      if (list.length > 0 && !list.some((s) => s.scopeId === selectedScopeRef.current)) {
        const preferred = list.find((s) => s.kind === "workspace" && s.active) ?? list[0];
        setSelectedScopeId(preferred.scopeId);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingScopes(false);
    }
  }, [sessionId, showToast]);

  useEffect(() => {
    void refreshScopes();
  }, [refreshScopes]);

  useEffect(() => {
    void refreshFiles(selectedScopeId, true);
  }, [selectedScopeId, refreshFiles]);

  useEffect(() => {
    const unsub = getNavisApi().memory.onChanged((ev) => {
      void refreshScopes();
      if (!ev.scopeId || ev.scopeId === selectedScopeRef.current) {
        void refreshFiles(selectedScopeRef.current, true);
      }
    });
    return unsub;
  }, [refreshScopes, refreshFiles]);

  const handleSave = useCallback(
    async (forceOverwrite = false) => {
      if (!selectedFile) return;
      setSaving(true);
      setConflictError(null);
      try {
        const saved = await getNavisApi().memory.writeFile({
          scopeId: selectedScopeId,
          file: selectedFile,
          content: draft,
          ...(forceOverwrite ? {} : loadedSha256 ? { expectedSha256: loadedSha256 } : {}),
        });
        setDraft(saved.content);
        setSavedContent(saved.content);
        setLoadedSha256(saved.sha256);
        showToast(`已保存 ${saved.file}`);
        await refreshFiles(selectedScopeId, true);
        await refreshScopes();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("MEMORY_CONFLICT")) {
          setConflictError("此文件已被模型或其他窗口更新。请先加载最新版本，或确认强制覆盖。");
        } else {
          showToast(msg);
        }
      } finally {
        setSaving(false);
      }
    },
    [draft, loadedSha256, refreshFiles, refreshScopes, selectedFile, selectedScopeId, showToast],
  );

  const handleCreate = async () => {
    const raw = newFileName.trim();
    const normalized = raw.endsWith(".md") ? raw : `${raw}.md`;
    if (!isValidMemoryFileName(normalized)) {
      setCreateError("请输入不含路径的有效 .md 文件名（如 deploy-notes.md）。");
      return;
    }
    if (files.some((f) => f.file.toLowerCase() === normalized.toLowerCase())) {
      setCreateError("该文件名已存在。");
      return;
    }
    setCreateError(null);
    try {
      const content =
        normalized === MEMORY_INDEX_FILE
          ? "# Memory Index\n\n"
          : buildTopicTemplate(normalized, newFileType);
      const created = await getNavisApi().memory.writeFile({
        scopeId: selectedScopeId,
        file: normalized,
        content,
        expectedSha256: "__NEW__",
      });
      setCreating(false);
      setNewFileName("");
      setSelectedFile(created.file);
      setDraft(created.content);
      setSavedContent(created.content);
      setLoadedSha256(created.sha256);
      setMode("edit");
      showToast(`已创建 ${created.file}`);
      await refreshFiles(selectedScopeId, true);
      await refreshScopes();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async () => {
    if (!selectedFile) return;
    try {
      await getNavisApi().memory.deleteFile({
        scopeId: selectedScopeId,
        file: selectedFile,
      });
      showToast(`已删除 ${selectedFile}`);
      setSelectedFile("");
      setDraft("");
      setSavedContent("");
      setLoadedSha256(undefined);
      setConflictError(null);
      await refreshFiles(selectedScopeId, false);
      await refreshScopes();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConsolidate = async () => {
    setConsolidating(true);
    try {
      const res = await getNavisApi().memory.consolidate({
        scopeId: selectedScopeId,
        ...(sessionId ? { sessionId } : {}),
      });
      showToast(res.summary);
      await refreshFiles(selectedScopeId, true);
      await refreshScopes();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setConsolidating(false);
    }
  };

  const handleOpenFolder = async () => {
    const res = await getNavisApi().memory.openFolder({ scopeId: selectedScopeId });
    if (!res.ok) {
      showToast(res.error || "无法打开记忆目录");
    }
  };

  const indexBytes = currentScope?.indexBytes ?? 0;
  const indexLines = currentScope?.indexLines ?? 0;
  const indexByteRatio = indexBytes / MEMORY_INDEX_SOFT_MAX_BYTES;
  const indexLineRatio = indexLines / MEMORY_INDEX_SOFT_MAX_LINES;
  const maxRatio = Math.max(indexByteRatio, indexLineRatio);
  const gaugeColor =
    maxRatio > 1 ? "var(--danger, #e5484d)" : maxRatio >= 0.8 ? "#f59e0b" : "var(--accent)";

  return (
    <div
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${compact ? "" : "px-8 py-6"}`}
      style={{ backgroundColor: compact ? "transparent" : "var(--bg-canvas)" }}
    >
      {!compact && (
        <div className="mx-auto mb-5 flex w-full max-w-[1120px] items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Brain className="size-5" style={{ color: "var(--accent)" }} />
              <h1
                className="text-[20px] font-semibold tracking-tight"
                style={{ color: "var(--text-primary)" }}
              >
                记忆
              </h1>
            </div>
            <p className="mt-1 text-[13px]" style={{ color: "var(--text-secondary)" }}>
              Navis 会在对话与压缩前自动沉淀可复用的 Markdown 记忆，你也可以随时直接编辑、整理或用外部编辑器打开。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              leftIcon={<Sparkles className="size-3.5" />}
              loading={consolidating}
              onClick={() => void handleConsolidate()}
            >
              整理记忆
            </Button>
            <Button
              size="sm"
              leftIcon={<FolderOpen className="size-3.5" />}
              onClick={() => void handleOpenFolder()}
            >
              打开目录
            </Button>
          </div>
        </div>
      )}

      <div
        className={`grid min-h-0 flex-1 overflow-hidden rounded-xl border ${
          compact ? "grid-cols-[220px_1fr]" : "mx-auto w-full max-w-[1120px] grid-cols-[260px_1fr]"
        }`}
        style={{
          borderColor: "var(--border-default)",
          backgroundColor: "var(--bg-elevated)",
        }}
      >
        {/* Left Sidebar: Scopes & Files */}
        <aside
          className="flex min-h-0 flex-col border-r"
          style={{
            borderColor: "var(--border-hairline)",
            backgroundColor: "var(--bg-canvas)",
          }}
        >
          <div
            className="space-y-1.5 border-b p-2.5"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-medium" style={{ color: "var(--text-muted)" }}>
                记忆范围
              </span>
              {loadingScopes && (
                <RefreshCw className="size-3 animate-spin" style={{ color: "var(--text-muted)" }} />
              )}
            </div>
            <div className="max-h-36 space-y-1 overflow-y-auto">
              {scopes.map((scope) => {
                const selected = scope.scopeId === selectedScopeId;
                return (
                  <button
                    key={scope.scopeId}
                    type="button"
                    data-testid={`memory-scope-${scope.scopeId}`}
                    onClick={() => {
                      if (dirty && !window.confirm("当前文件有未保存修改，确定切换范围吗？")) {
                        return;
                      }
                      setSelectedScopeId(scope.scopeId);
                      setSelectedFile("");
                      setDraft("");
                      setSavedContent("");
                      setLoadedSha256(undefined);
                      setConflictError(null);
                    }}
                    className="flex w-full cursor-pointer flex-col rounded-lg px-2 py-1.5 text-left transition-colors"
                    style={
                      selected
                        ? { backgroundColor: "var(--bg-active)", color: "var(--text-primary)" }
                        : { color: "var(--text-secondary)" }
                    }
                    title={scope.workspacePath || scope.label}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-[12.5px] font-medium">{scope.label}</span>
                      {scope.kind === "workspace" && scope.active && (
                        <span
                          className="shrink-0 rounded px-1 py-0.5 text-[9.5px] font-medium"
                          style={{
                            backgroundColor: "var(--accent-soft)",
                            color: "var(--accent)",
                          }}
                        >
                          当前
                        </span>
                      )}
                    </div>
                    {scope.workspacePath && (
                      <span
                        className="truncate font-mono text-[10px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {scope.workspacePath}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Index capacity gauge */}
          <div
            className="border-b px-3 py-2"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center justify-between text-[10.5px] tabular-nums">
              <span style={{ color: "var(--text-secondary)" }}>MEMORY.md 容量</span>
              <span style={{ color: maxRatio >= 0.8 ? gaugeColor : "var(--text-muted)" }}>
                {formatBytes(indexBytes)} / 16 KB · {indexLines} / 200 行
              </span>
            </div>
            <div
              className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: "var(--bg-active)" }}
            >
              <div
                className="h-full rounded-full transition-[width]"
                style={{
                  width: `${Math.min(100, Math.round(maxRatio * 100))}%`,
                  backgroundColor: gaugeColor,
                }}
              />
            </div>
          </div>

          {/* File list */}
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-[11px] font-medium" style={{ color: "var(--text-muted)" }}>
                文件 ({files.length})
              </span>
              <button
                type="button"
                data-testid="memory-new-file-btn"
                onClick={() => {
                  setCreating((v) => !v);
                  setCreateError(null);
                }}
                className="cds-ghost-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]"
                style={{ color: "var(--accent)" }}
              >
                <Plus className="size-3" />
                <span>新建</span>
              </button>
            </div>

            {creating && (
              <div
                className="mx-2 mb-2 space-y-1.5 rounded-lg border p-2"
                style={{
                  borderColor: "var(--border-default)",
                  backgroundColor: "var(--bg-elevated)",
                }}
              >
                <input
                  type="text"
                  aria-label="新记忆文件名"
                  placeholder="例如 deploy-notes.md"
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleCreate();
                  }}
                  className="h-7 w-full rounded border px-2 text-[12px] outline-none select-text"
                  style={{
                    borderColor: "var(--border-default)",
                    backgroundColor: "var(--bg-canvas)",
                    color: "var(--text-primary)",
                  }}
                />
                <select
                  aria-label="记忆类型"
                  value={newFileType}
                  onChange={(e) => setNewFileType(e.target.value as MemoryTopicType)}
                  className="h-7 w-full rounded border px-1.5 text-[11.5px] outline-none"
                  style={{
                    borderColor: "var(--border-default)",
                    backgroundColor: "var(--bg-canvas)",
                    color: "var(--text-primary)",
                  }}
                >
                  <option value="project">项目约定 (project)</option>
                  <option value="feedback">纠偏反馈 (feedback)</option>
                  <option value="user">用户偏好 (user)</option>
                  <option value="reference">参考链接 (reference)</option>
                </select>
                {createError && (
                  <p className="text-[10.5px]" style={{ color: "var(--danger, #e5484d)" }}>
                    {createError}
                  </p>
                )}
                <div className="flex justify-end gap-1.5">
                  <Button size="sm" onClick={() => setCreating(false)}>
                    取消
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => void handleCreate()}>
                    创建
                  </Button>
                </div>
              </div>
            )}

            <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
              {loadingFiles && files.length === 0 ? (
                <p className="px-2 py-4 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
                  加载中…
                </p>
              ) : files.length === 0 ? (
                <p className="px-2 py-4 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
                  暂无记忆文件
                </p>
              ) : (
                files.map((item) => {
                  const active = item.file === selectedFile;
                  return (
                    <button
                      key={item.file}
                      type="button"
                      data-testid={`memory-file-${item.file}`}
                      onClick={() => {
                        if (
                          item.file !== selectedFile &&
                          dirty &&
                          !window.confirm("当前文件有未保存修改，确定放弃并切换文件吗？")
                        ) {
                          return;
                        }
                        void loadFile(selectedScopeId, item.file);
                      }}
                      className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors"
                      style={
                        active
                          ? { backgroundColor: "var(--bg-active)", color: "var(--text-primary)" }
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      <div className="flex items-center gap-1.5">
                        <FileText className="size-3.5 shrink-0 opacity-75" />
                        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                          {item.isIndex ? MEMORY_INDEX_FILE : item.name || item.file}
                        </span>
                        {item.type && (
                          <span
                            className="shrink-0 rounded px-1 py-0.5 text-[9.5px]"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--text-muted)",
                            }}
                          >
                            {TYPE_LABELS[item.type]}
                          </span>
                        )}
                      </div>
                      {(item.description || !item.isIndex) && (
                        <span
                          className="truncate pl-5 text-[10.5px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {item.description || item.file}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {compact && (
              <div
                className="flex items-center gap-1 border-t p-2"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <Button
                  size="sm"
                  className="flex-1"
                  loading={consolidating}
                  onClick={() => void handleConsolidate()}
                >
                  整理
                </Button>
                <Button size="sm" onClick={() => void handleOpenFolder()} title="打开目录">
                  <FolderOpen className="size-3.5" />
                </Button>
                {onOpenFullView && (
                  <Button size="sm" onClick={onOpenFullView}>
                    完整页
                  </Button>
                )}
              </div>
            )}
          </div>
        </aside>

        {/* Right Pane: Editor & Preview */}
        <section className="flex min-h-0 min-w-0 flex-col">
          {!selectedFile ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <Brain className="size-8 opacity-40" style={{ color: "var(--text-muted)" }} />
              <div className="space-y-1">
                <p className="text-[14px] font-medium" style={{ color: "var(--text-primary)" }}>
                  当前范围还没有记忆
                </p>
                <p className="max-w-sm text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
                  对话中告知 Navis 偏好或工程约定后会自动沉淀为 Markdown；你也可以点击下方按钮直接创建。
                </p>
              </div>
              <Button
                variant="primary"
                leftIcon={<Plus className="size-3.5" />}
                onClick={() => {
                  setCreating(true);
                  setNewFileName("MEMORY.md");
                }}
              >
                创建 MEMORY.md
              </Button>
            </div>
          ) : (
            <>
              <div
                className="flex items-center justify-between gap-2 border-b px-3.5 py-2"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-mono text-[12.5px] font-semibold">
                      {selectedFile}
                    </span>
                    {dirty && (
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                        style={{
                          backgroundColor: "color-mix(in srgb, #f59e0b 18%, transparent)",
                          color: "#d97706",
                        }}
                      >
                        未保存
                      </span>
                    )}
                  </div>
                  <div className="text-[10.5px] tabular-nums" style={{ color: "var(--text-muted)" }}>
                    {formatBytes(currentSummary?.bytes ?? draft.length)} ·{" "}
                    {draft ? draft.split(/\r?\n/).length : 0} 行
                    {currentSummary?.updatedAt
                      ? ` · 更新于 ${new Date(currentSummary.updatedAt).toLocaleString()}`
                      : ""}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <div
                    className="inline-flex rounded-lg border p-0.5"
                    style={{
                      borderColor: "var(--border-default)",
                      backgroundColor: "var(--bg-canvas)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setMode("edit")}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11.5px]"
                      style={
                        mode === "edit"
                          ? { backgroundColor: "var(--bg-elevated)", color: "var(--text-primary)" }
                          : { color: "var(--text-muted)" }
                      }
                    >
                      <Pencil className="size-3" />
                      <span>编辑</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode("preview")}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11.5px]"
                      style={
                        mode === "preview"
                          ? { backgroundColor: "var(--bg-elevated)", color: "var(--text-primary)" }
                          : { color: "var(--text-muted)" }
                      }
                    >
                      <Eye className="size-3" />
                      <span>预览</span>
                    </button>
                  </div>

                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!dirty}
                    loading={saving}
                    leftIcon={<Save className="size-3.5" />}
                    onClick={() => void handleSave(false)}
                  >
                    保存
                  </Button>
                  <Button
                    size="sm"
                    variant="danger-ghost"
                    aria-label="删除记忆文件"
                    onClick={() => setDeleteConfirmOpen(true)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>

              {conflictError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2 text-[12px]"
                  style={{
                    borderColor: "var(--border-hairline)",
                    backgroundColor: "color-mix(in srgb, #f59e0b 12%, transparent)",
                    color: "var(--text-primary)",
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <AlertTriangle className="size-4 shrink-0" style={{ color: "#d97706" }} />
                    <span>{conflictError}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button size="sm" onClick={() => void loadFile(selectedScopeId, selectedFile)}>
                      加载最新
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => void handleSave(true)}
                    >
                      强制覆盖
                    </Button>
                  </div>
                </div>
              )}

              <div className="min-h-0 flex-1 overflow-auto p-3.5">
                {mode === "edit" ? (
                  <textarea
                    aria-label="记忆内容编辑器"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                        e.preventDefault();
                        if (dirty) void handleSave(false);
                      }
                    }}
                    className="h-full min-h-[260px] w-full resize-none rounded-lg border p-3 font-mono text-[13px] leading-relaxed outline-none select-text"
                    style={{
                      borderColor: "var(--border-default)",
                      backgroundColor: "var(--bg-canvas)",
                      color: "var(--text-primary)",
                    }}
                  />
                ) : (
                  <div className="prose-sm max-w-none select-text">
                    <MarkdownView content={draft || "*（空文件）*"} />
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={deleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        tone="danger"
        title={`删除记忆文件「${selectedFile}」？`}
        description="删除后无法恢复；若为主题文件，MEMORY.md 中的对应索引链接会自动清理。"
        confirmLabel="删除"
        onConfirm={handleDelete}
      />
    </div>
  );
}

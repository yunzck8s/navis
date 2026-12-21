import {
  DEFAULT_HIDE_GLOBS,
  type MountMode,
} from "@navis/ipc-contract";
import {
  Activity,
  ArrowLeft,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitFork,
  Image,
  Lock,
  Maximize2,
  Minimize2,
  Paperclip,
  Shield,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { MOUNT_MODE_OPTIONS } from "../lib/modelConfig";
import { formatBytes, formatShortTime } from "../lib/utils";
import { type InspectorTab, useAppStore } from "../store/useAppStore";
import { MarkdownView } from "./MarkdownView";
import { TasksInspectorPanel } from "./TaskActivity";
import { UnifiedDiffView } from "./turnStatus/UnifiedDiffView";
import { NavisIcon } from "./ui/NavisIcon";
import { WorkspaceChanges } from "./WorkspaceChanges";

const WIDTH_STORAGE_KEY = "navis.inspector.width";
const DEFAULT_WIDTH = 360;
const MIN_WIDTH = 280;
const MAX_WIDTH = 600;

const INSPECTOR_TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: "workspace", label: "工作区" },
  { id: "outputs", label: "产出物" },
  { id: "changes", label: "变更" },
  { id: "tasks", label: "任务" },
  { id: "context", label: "上下文" },
];

function readStoredInspectorWidth(): number {
  try {
    const raw = window.localStorage?.getItem(WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_WIDTH;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) {
      return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, parsed));
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_WIDTH;
}

function isMarkdownArtifact(name: string, mimeType: string): boolean {
  return (
    mimeType === "text/markdown" ||
    name.toLowerCase().endsWith(".md") ||
    name.toLowerCase().endsWith(".markdown")
  );
}

function isHtmlArtifact(name: string, mimeType: string): boolean {
  return (
    mimeType === "text/html" ||
    name.toLowerCase().endsWith(".html") ||
    name.toLowerCase().endsWith(".htm")
  );
}

function isDiffArtifact(name: string): boolean {
  return (
    name.toLowerCase().endsWith(".diff") ||
    name.toLowerCase().endsWith(".patch")
  );
}

const EMPTY_ACTIVATED_SKILLS: ReadonlyArray<{
  skillName: string;
  skillPath: string;
  skillId?: string;
}> = [];

function ContextAndTreePanel() {
  const activeSession = useAppStore((s) => s.activeSession);
  const sessionId = activeSession?.id;
  const contextSnapshot = useAppStore((s) =>
    sessionId ? s.contextSnapshotBySession?.[sessionId] : undefined,
  );
  const sessionTree = useAppStore((s) =>
    sessionId ? s.sessionTreeBySession?.[sessionId] : undefined,
  );
  const activatedSkills = useAppStore((s) =>
    sessionId
      ? (s.activatedSkillsBySession?.[sessionId] ?? EMPTY_ACTIVATED_SKILLS)
      : EMPTY_ACTIVATED_SKILLS,
  );
  const refreshContextSnapshot = useAppStore((s) => s.refreshContextSnapshot);
  const refreshSessionTree = useAppStore((s) => s.refreshSessionTree);
  const navigateBranch = useAppStore((s) => s.navigateBranch);
  const forkSession = useAppStore((s) => s.forkSession);
  const compactSession = useAppStore((s) => s.compactSession);

  const [compacting, setCompacting] = useState(false);

  useEffect(() => {
    if (!sessionId) return;
    void refreshContextSnapshot?.(sessionId);
    void refreshSessionTree?.(sessionId);
  }, [sessionId, refreshContextSnapshot, refreshSessionTree]);

  if (!sessionId) {
    return (
      <div
        data-testid="inspector-context-empty"
        className="mt-2 rounded-xl border border-dashed px-4 py-8 text-center text-[12px]"
        style={{
          borderColor: "var(--border-default)",
          color: "var(--ink-tertiary)",
        }}
      >
        开始对话后可查看上下文窗口构成、技能规则与会话分支树
      </div>
    );
  }

  const totalTokens = contextSnapshot?.totalTokens ?? activeSession?.contextTokens ?? 0;
  const windowTokens = contextSnapshot?.contextWindow ?? 0;
  const percent =
    contextSnapshot?.percent ??
    (windowTokens > 0 ? Math.min(100, (totalTokens / windowTokens) * 100) : 0);

  const breakdown = contextSnapshot?.breakdown;
  const totalForBar = Math.max(windowTokens, totalTokens, 1);
  const segSys = ((breakdown?.systemAndRules ?? 0) / totalForBar) * 100;
  const segHistory = ((breakdown?.history ?? 0) / totalForBar) * 100;
  const segTool = ((breakdown?.toolCache ?? 0) / totalForBar) * 100;
  const segReason = ((breakdown?.reasoning ?? 0) / totalForBar) * 100;

  const activeSkillList =
    contextSnapshot?.activeSkills && contextSnapshot.activeSkills.length > 0
      ? contextSnapshot.activeSkills
      : activatedSkills.map((sk) => ({
          id: sk.skillId ?? sk.skillName,
          name: sk.skillName,
          path: sk.skillPath,
        }));

  const nodes = sessionTree?.nodes ?? [];

  return (
    <div data-testid="inspector-context-panel" className="space-y-4 pt-2 text-[12px]">
      {/* Context Window Gauge */}
      <section
        className="space-y-2.5 rounded-xl border p-3"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="text-[12px] font-semibold"
            style={{ color: "var(--ink-primary)" }}
          >
            上下文窗口构成
          </span>
          <span
            className="font-mono text-[11px] tabular-nums"
            style={{
              color:
                percent >= 82
                  ? "var(--sem-danger)"
                  : percent >= 70
                    ? "var(--sem-warning)"
                    : "var(--ink-secondary)",
            }}
          >
            {Math.round(percent)}%
          </span>
        </div>

        {/* 4-segment bar with 70% / 82% threshold markers */}
        <div
          className="relative flex h-2 w-full overflow-hidden rounded-full"
          style={{ backgroundColor: "var(--bg-hover)" }}
        >
          <div
            style={{ width: `${segSys}%`, backgroundColor: "var(--accent)" }}
            title="系统与规则"
          />
          <div
            style={{ width: `${segHistory}%`, backgroundColor: "var(--ws-k8s)" }}
            title="对话历史"
          />
          <div
            style={{ width: `${segTool}%`, backgroundColor: "var(--sem-warning)" }}
            title="工具缓存"
          />
          <div
            style={{
              width: `${segReason}%`,
              backgroundColor: "var(--sem-reasoning)",
            }}
            title="推理过程"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 w-px"
            style={{ left: "70%", backgroundColor: "var(--sem-warning)" }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 w-px"
            style={{ left: "82%", backgroundColor: "var(--sem-danger)" }}
          />
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span
            className="font-mono tabular-nums"
            style={{ color: "var(--ink-tertiary)" }}
          >
            {totalTokens.toLocaleString()}
            {windowTokens > 0 ? ` / ${windowTokens.toLocaleString()} tok` : " tok"}
          </span>
          <button
            type="button"
            data-testid="inspector-compact-btn"
            disabled={compacting}
            onClick={() => {
              setCompacting(true);
              void compactSession(sessionId).finally(() => setCompacting(false));
            }}
            className="cds-ghost-btn inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium disabled:opacity-50"
            style={{
              borderColor: "var(--border-default)",
              color: "var(--accent)",
            }}
          >
            <NavisIcon icon={Minimize2} scale="xs" />
            <span>{compacting ? "压缩中…" : "压缩上下文 (/compact)"}</span>
          </button>
        </div>
      </section>

      {/* Loaded AGENTS.md & Active SKILL.md */}
      <section className="space-y-2">
        <div
          className="text-[11.5px] font-medium"
          style={{ color: "var(--ink-tertiary)" }}
        >
          已注入指令与技能
        </div>

        {activeSkillList.length === 0 &&
        (contextSnapshot?.loadedAgentsFiles.length ?? 0) === 0 &&
        (contextSnapshot?.loadedMemoryFiles?.length ?? 0) === 0 ? (
          <div
            className="rounded-xl border border-dashed px-3 py-4 text-center text-[11.5px]"
            style={{
              borderColor: "var(--border-default)",
              color: "var(--ink-tertiary)",
            }}
          >
            暂未激活额外技能或 AGENTS.md 规则
          </div>
        ) : (
          <div className="space-y-1.5">
            {contextSnapshot?.loadedAgentsFiles.map((f) => (
              <div
                key={f.path}
                className="rounded-lg border px-2.5 py-2"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="truncate font-mono text-[11px] font-medium"
                    style={{ color: "var(--ink-primary)" }}
                    title={f.path}
                  >
                    AGENTS.md
                  </span>
                  <span
                    className="shrink-0 font-mono text-[10px] tabular-nums"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    {formatBytes(f.bytes)}
                  </span>
                </div>
                <div
                  className="mt-0.5 truncate font-mono text-[10.5px]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {f.path}
                </div>
              </div>
            ))}

            {contextSnapshot?.loadedMemoryFiles?.map((m) => (
              <button
                key={`${m.scopeId}:${m.file}`}
                type="button"
                onClick={() => useAppStore.getState().setMemoryDrawerOpen(true)}
                className="w-full cursor-pointer rounded-lg border px-2.5 py-2 text-left"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="truncate font-mono text-[11px] font-medium"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    {m.scopeLabel} · {m.file}
                  </span>
                  <span
                    className="shrink-0 font-mono text-[10px] tabular-nums"
                    style={{ color: m.truncated ? "#d97706" : "var(--ink-tertiary)" }}
                  >
                    {formatBytes(m.bytes)}{m.truncated ? " · 已截断" : ""}
                  </span>
                </div>
                {m.preview && (
                  <div
                    className="mt-0.5 truncate text-[10.5px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    {m.preview}
                  </div>
                )}
              </button>
            ))}

            {activeSkillList.map((skill) => (
              <div
                key={`${skill.id}-${skill.path}`}
                className="flex items-center gap-2 rounded-lg border px-2.5 py-2"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <NavisIcon
                  icon={Sparkles}
                  scale="xs"
                  style={{ color: "var(--accent)" }}
                />
                <div className="min-w-0 flex-1">
                  <div
                    className="truncate text-[11.5px] font-medium"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    {skill.name}
                  </div>
                  <div
                    className="truncate font-mono text-[10.5px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    {skill.path}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Pi JSONL Session Tree */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <span
            className="text-[11.5px] font-medium"
            style={{ color: "var(--ink-tertiary)" }}
          >
            会话分支树（{sessionTree?.branchCount ?? 1} 分支）
          </span>
        </div>

        {nodes.length === 0 ? (
          <div
            className="rounded-xl border border-dashed px-3 py-4 text-center text-[11.5px]"
            style={{
              borderColor: "var(--border-default)",
              color: "var(--ink-tertiary)",
            }}
          >
            当前为单一线性主分支
          </div>
        ) : (
          <div className="space-y-1">
            {nodes.slice(-12).map((node) => {
              const isLeaf = node.id === sessionTree?.activeLeafId;
              return (
                <div
                  key={node.id}
                  className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5"
                  style={{
                    backgroundColor: isLeaf
                      ? "var(--accent-soft)"
                      : "var(--bg-elevated)",
                    borderColor: isLeaf
                      ? "var(--accent-border)"
                      : "var(--border-hairline)",
                  }}
                >
                  <NavisIcon
                    icon={GitBranch}
                    scale="xs"
                    style={{
                      color: isLeaf ? "var(--accent)" : "var(--ink-tertiary)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void navigateBranch?.(sessionId, node.id)}
                    className="min-w-0 flex-1 truncate text-left text-[11.5px]"
                    style={{ color: "var(--ink-primary)" }}
                    title={node.preview || node.id}
                  >
                    {node.preview || `${node.role ?? node.type} · ${node.id.slice(0, 8)}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => void forkSession?.(sessionId, node.id)}
                    className="cds-ghost-btn shrink-0 rounded p-1"
                    style={{ color: "var(--ink-tertiary)" }}
                    title="从此节点分叉新会话"
                    aria-label={`分叉节点 ${node.id}`}
                  >
                    <NavisIcon icon={GitFork} scale="xs" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export function InspectorDrawer() {
  const [width, setWidth] = useState(readStoredInspectorWidth);
  const [hideGlobsExpanded, setHideGlobsExpanded] = useState(false);
  const [htmlPreviewSource, setHtmlPreviewSource] = useState(false);

  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const setInspectorOpen = useAppStore((s) => s.setInspectorOpen);
  const inspectorTab = useAppStore((s) => s.inspectorTab);
  const setInspectorTab = useAppStore((s) => s.setInspectorTab);
  const openSettings = useAppStore((s) => s.openSettings);
  const activeSession = useAppStore((s) => s.activeSession ?? s.draftSession);
  const previewArtifact = useAppStore((s) => s.previewArtifact);
  const previewModalOpen = useAppStore((s) => s.previewModalOpen);
  const backgroundSessions = useAppStore((s) => s.backgroundSessions);
  const hideGlobs = useAppStore(
    (s) => s.appSettings.hideGlobs ?? DEFAULT_HIDE_GLOBS,
  );

  const addFolderMount = useAppStore((s) => s.addFolderMount);
  const updateFolderMountMode = useAppStore((s) => s.updateFolderMountMode);
  const uploadFiles = useAppStore((s) => s.uploadFiles);
  const openArtifactPreview = useAppStore((s) => s.openArtifactPreview);
  const exportArtifact = useAppStore((s) => s.exportArtifact);
  const revealPath = useAppStore((s) => s.revealPath);
  const revealOutputArtifact = useAppStore((s) => s.revealOutputArtifact);
  const closePreview = useAppStore((s) => s.closePreview);
  const setPreviewModalOpen = useAppStore((s) => s.setPreviewModalOpen);

  useEffect(() => {
    try {
      window.localStorage?.setItem(WIDTH_STORAGE_KEY, String(width));
    } catch {
      // ignore storage errors
    }
  }, [width]);

  const activeMounts = (activeSession?.mounts ?? []).filter(
    (m) => m.mode !== "off",
  );
  const uploads = activeSession?.uploads ?? [];
  const outputs = activeSession?.outputs ?? [];
  const latest = activeSession?.timeline.findLast(
    (entry) => entry.kind === "user",
  );
  const presented = new Set(
    latest && activeSession?.presentedByTurn?.[latest.id],
  );
  const outputGroups = [
    {
      name: "本轮交付",
      files: outputs.filter((file) => presented.has(file.relativePath)),
    },
    {
      name: "其他产出",
      files: outputs.filter((file) => !presented.has(file.relativePath)),
    },
  ];

  const runningSubagents = (activeSession?.timeline ?? []).filter(
    (e) => e.kind === "subagent" && e.status === "running",
  ).length;
  const activeTaskCount = backgroundSessions.size + runningSubagents;

  const activeTabIdx = Math.max(
    0,
    INSPECTOR_TABS.findIndex((t) => t.id === inspectorTab),
  );

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const delta = e.key === "ArrowRight" ? 1 : -1;
    const nextIdx =
      (activeTabIdx + delta + INSPECTOR_TABS.length) % INSPECTOR_TABS.length;
    setInspectorTab(INSPECTOR_TABS[nextIdx].id);
  };

  return (
    <>
      {inspectorOpen && (
        <aside
          data-testid="inspector-drawer"
          aria-label="工作区检查器"
          className="cds-side-panel-in relative flex h-full shrink-0 flex-col border-l"
          style={{
            width,
            maxWidth: "48vw",
            backgroundColor: "var(--bg-sidebar)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div
            role="separator"
            aria-label="调整工作区检查器宽度"
            aria-orientation="vertical"
            aria-valuemin={MIN_WIDTH}
            aria-valuemax={MAX_WIDTH}
            aria-valuenow={width}
            tabIndex={0}
            className="absolute inset-y-0 -left-0.5 z-10 w-1 cursor-col-resize touch-none hover:bg-[var(--accent)]"
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const end =
                e.currentTarget.parentElement!.getBoundingClientRect().right;
              setWidth(
                Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(end - e.clientX))),
              );
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                setWidth(
                  Math.max(
                    MIN_WIDTH,
                    Math.min(
                      MAX_WIDTH,
                      width + (e.key === "ArrowLeft" ? 20 : -20),
                    ),
                  ),
                );
              }
            }}
          />

          {/* Drawer Header */}
          <div
            className="flex h-11 shrink-0 items-center justify-between border-b px-4"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <span
              className="text-[13px] font-semibold"
              style={{ color: "var(--ink-primary)" }}
            >
              工作区检查器
            </span>
            <button
              type="button"
              onClick={() => setInspectorOpen(false)}
              className="navis-row-hover flex size-7 items-center justify-center rounded-md"
              style={{ color: "var(--ink-tertiary)" }}
              aria-label="收起工作区检查器"
            >
              <X className="size-4" />
            </button>
          </div>

          {/* 5-Tab Segmented Bar (WAI-ARIA tablist) */}
          <div className="shrink-0 px-3 pt-2.5 pb-2">
            <div
              role="tablist"
              aria-label="工作区检查器模块"
              onKeyDown={handleTabKeyDown}
              className="relative grid grid-cols-5 rounded-xl p-1 text-[11.5px]"
              style={{ backgroundColor: "var(--bg-hover)" }}
            >
              <div
                aria-hidden="true"
                className="cds-seg-thumb absolute top-1 bottom-1 left-1 rounded-lg"
                style={{
                  width: "calc((100% - 8px) / 5)",
                  transform: `translateX(${activeTabIdx * 100}%)`,
                  backgroundColor: "var(--bg-elevated)",
                  boxShadow: "0 1px 2px rgba(0,0,0,0.08), var(--specular-top)",
                }}
              />
              {INSPECTOR_TABS.map((tab) => {
                const selected = inspectorTab === tab.id;
                const badgeCount =
                  tab.id === "workspace"
                    ? activeMounts.length + uploads.length
                    : tab.id === "outputs"
                      ? outputs.length
                      : tab.id === "tasks"
                        ? activeTaskCount
                        : 0;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setInspectorTab(tab.id)}
                    data-testid={`inspector-tab-${tab.id}`}
                    className="relative z-[1] flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium transition-colors"
                    style={{
                      color: selected
                        ? "var(--ink-primary)"
                        : "var(--ink-secondary)",
                    }}
                  >
                    <span className="truncate">{tab.label}</span>
                    {tab.id === "tasks" && activeTaskCount > 0 ? (
                      <span
                        data-testid="inspector-tasks-pulse"
                        className="inline-flex items-center gap-0.5 text-[10px] tabular-nums"
                        style={{ color: "var(--accent)" }}
                      >
                        <Activity className="size-2.5 animate-pulse" />
                        {activeTaskCount}
                      </span>
                    ) : (
                      badgeCount > 0 && (
                        <span
                          className="text-[10px] tabular-nums"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          {badgeCount}
                        </span>
                      )
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Drawer Content (role="tabpanel") */}
          <div
            role="tabpanel"
            aria-label={INSPECTOR_TABS[activeTabIdx]?.label}
            className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-4"
          >
            {inspectorTab === "changes" ? (
              <WorkspaceChanges
                key={activeSession?.id}
                session={activeSession}
              />
            ) : inspectorTab === "tasks" ? (
              <TasksInspectorPanel />
            ) : inspectorTab === "context" ? (
              <ContextAndTreePanel />
            ) : inspectorTab === "workspace" ? (
              <div className="space-y-4 pt-2">
                {/* hideGlobs 6-Rule Privacy Shield Row */}
                <section
                  data-testid="inspector-hideglobs-shield"
                  className="rounded-xl border p-2.5 text-[11.5px]"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setHideGlobsExpanded((v) => !v)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                    >
                      <NavisIcon
                        icon={Shield}
                        scale="sm"
                        style={{ color: "var(--accent)" }}
                      />
                      <span
                        className="truncate font-medium"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        已屏蔽 {hideGlobs.length} 条敏感规则
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openSettings("cowork")}
                      className="cds-ghost-btn shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium"
                      style={{ color: "var(--accent)" }}
                    >
                      编辑
                    </button>
                  </div>
                  {hideGlobsExpanded && (
                    <div className="mt-2 flex flex-wrap gap-1 border-t pt-2" style={{ borderColor: "var(--border-hairline)" }}>
                      {hideGlobs.map((glob) => (
                        <code
                          key={glob}
                          className="rounded px-1.5 py-0.5 font-mono text-[10.5px]"
                          style={{
                            backgroundColor: "var(--bg-code)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {glob}
                        </code>
                      ))}
                    </div>
                  )}
                </section>

                {/* Authorized Folders */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <span
                      className="text-[11.5px] font-medium"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      已授权文件夹
                    </span>
                    <button
                      type="button"
                      onClick={() => void addFolderMount()}
                      className="navis-row-hover flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium"
                      style={{ color: "var(--accent)" }}
                    >
                      <FolderPlus className="size-3.5" />
                      <span>添加文件夹</span>
                    </button>
                  </div>

                  {activeMounts.length === 0 ? (
                    <div
                      className="rounded-xl border border-dashed px-3.5 py-5 text-center text-[12px] leading-relaxed"
                      style={{
                        borderColor: "var(--border-default)",
                        color: "var(--ink-tertiary)",
                      }}
                    >
                      添加文件夹后可设置访问权限
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {activeMounts.map((m) => (
                        <div
                          key={m.id}
                          className="rounded-xl border p-3"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            borderColor:
                              m.mode === "rwd"
                                ? "var(--sem-warning-border)"
                                : "var(--border-subtle)",
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <Folder
                                className="size-4 shrink-0"
                                style={{
                                  color:
                                    m.mode === "rwd"
                                      ? "var(--sem-warning)"
                                      : "var(--accent)",
                                }}
                              />
                              <span
                                className="truncate text-[13px] font-medium"
                                style={{ color: "var(--ink-primary)" }}
                              >
                                {m.name}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => void revealPath(m.hostPath)}
                                className="navis-row-hover rounded p-1"
                                style={{ color: "var(--ink-tertiary)" }}
                                title="在文件夹中显示"
                                aria-label={`在文件夹中显示 ${m.name}`}
                              >
                                <FolderOpen className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void updateFolderMountMode(m.id, "off")
                                }
                                className="rounded p-1 transition-colors hover:bg-[var(--sem-danger-soft)]"
                                style={{ color: "var(--ink-tertiary)" }}
                                title="移除文件夹"
                                aria-label={`移除文件夹 ${m.name}`}
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          </div>

                          <div
                            className="mt-1 truncate font-mono text-[11px]"
                            style={{ color: "var(--ink-tertiary)" }}
                            title={m.hostPath}
                          >
                            {m.hostPath}
                          </div>

                          <div
                            className="mt-2.5 grid grid-cols-3 gap-1 rounded-lg p-0.5"
                            style={{ backgroundColor: "var(--bg-canvas)" }}
                          >
                            {MOUNT_MODE_OPTIONS.map((opt) => {
                              const active = m.mode === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  title={opt.description}
                                  onClick={() =>
                                    void updateFolderMountMode(
                                      m.id,
                                      opt.id as MountMode,
                                    )
                                  }
                                  className="rounded-md py-1 text-[11px] font-medium transition-colors"
                                  style={
                                    active
                                      ? {
                                          backgroundColor:
                                            opt.id === "rwd"
                                              ? "var(--sem-warning-soft)"
                                              : "var(--accent-soft)",
                                          color:
                                            opt.id === "rwd"
                                              ? "var(--sem-warning)"
                                              : "var(--accent)",
                                        }
                                      : { color: "var(--ink-tertiary)" }
                                  }
                                >
                                  {opt.shortLabel}
                                </button>
                              );
                            })}
                          </div>

                          {m.mode === "rwd" && (
                            <button
                              type="button"
                              onClick={() =>
                                void updateFolderMountMode(m.id, "rw")
                              }
                              className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border py-1 text-[11px] font-medium transition-colors hover:bg-[var(--sem-warning-soft)]"
                              style={{
                                borderColor: "var(--sem-warning-border)",
                                color: "var(--sem-warning)",
                              }}
                            >
                              <NavisIcon icon={Lock} scale="xs" />
                              <span>降回禁删 (rw)</span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Uploaded Files */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <span
                      className="text-[11.5px] font-medium"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      {activeSession.id ? "已上传" : "待上传"}
                    </span>
                    <button
                      type="button"
                      onClick={() => void uploadFiles()}
                      className="navis-row-hover flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium"
                      style={{ color: "var(--accent)" }}
                    >
                      <Upload className="size-3.5" />
                      <span>上传文件</span>
                    </button>
                  </div>

                  {uploads.length === 0 ? (
                    <div
                      className="rounded-xl border border-dashed px-3.5 py-4 text-center text-[12px]"
                      style={{
                        borderColor: "var(--border-default)",
                        color: "var(--ink-tertiary)",
                      }}
                    >
                      拖入文件即可上传
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {uploads.map((file) => (
                        <div
                          key={file.id}
                          className="flex items-center gap-2.5 rounded-xl border px-3 py-2"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            borderColor: "var(--border-subtle)",
                          }}
                        >
                          <Paperclip
                            className="size-3.5 shrink-0"
                            style={{ color: "var(--ink-tertiary)" }}
                          />
                          <div className="min-w-0 flex-1">
                            <div
                              className="truncate text-[12.5px] font-medium"
                              style={{ color: "var(--ink-primary)" }}
                              title={file.relativePath}
                            >
                              {file.name}
                            </div>
                            <div
                              className="flex items-center gap-1.5 text-[11px] tabular-nums"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              <span>
                                {!activeSession.id && !file.sizeBytes
                                  ? "发送时上传"
                                  : formatBytes(file.sizeBytes)}
                              </span>
                              {file.pageCount && (
                                <span
                                  className="rounded px-1 py-0.2 font-mono text-[10px]"
                                  style={{
                                    backgroundColor: "var(--accent-soft)",
                                    color: "var(--accent)",
                                  }}
                                >
                                  {file.pageCount} 页
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : (
              /* Outputs Tab: List or Inline Preview */
              <div className="pt-2">
                {previewArtifact && !previewModalOpen ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={closePreview}
                        className="navis-row-hover flex items-center gap-1 rounded-md px-2 py-1 text-[12px]"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        <ArrowLeft className="size-3.5" />
                        <span>返回列表</span>
                      </button>

                      <div className="flex items-center gap-1">
                        {isHtmlArtifact(
                          previewArtifact.name,
                          previewArtifact.mimeType,
                        ) && (
                          <button
                            type="button"
                            onClick={() => setHtmlPreviewSource((v) => !v)}
                            className="navis-row-hover rounded-md px-2 py-1 text-[11px]"
                            style={{ color: "var(--accent)" }}
                          >
                            {htmlPreviewSource ? "预览" : "源码"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPreviewModalOpen(true)}
                          className="navis-row-hover rounded-md p-1.5"
                          style={{ color: "var(--ink-secondary)" }}
                          title="大视窗预览"
                          aria-label="大视窗预览"
                        >
                          <Maximize2 className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void revealOutputArtifact(
                              previewArtifact.relativePath,
                            )
                          }
                          className="navis-row-hover rounded-md p-1.5"
                          style={{ color: "var(--ink-secondary)" }}
                          title="在文件夹中显示"
                          aria-label="在文件夹中显示"
                        >
                          <FolderOpen className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void exportArtifact(previewArtifact.relativePath)
                          }
                          className="navis-accent-btn flex items-center gap-1 rounded-lg bg-[var(--accent-solid)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-on-accent)]"
                        >
                          <Download className="size-3" />
                          <span>导出</span>
                        </button>
                      </div>
                    </div>

                    <div
                      className="rounded-xl border p-3"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div
                        className="truncate text-[13px] font-semibold"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        {previewArtifact.name}
                      </div>
                      <div
                        className="mt-0.5 text-[11px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {formatBytes(previewArtifact.sizeBytes)}
                        {previewArtifact.truncated ? " · 已截断预览" : ""}
                      </div>

                      <div
                        className="mt-3 max-h-[58vh] overflow-auto border-t pt-3"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        {previewArtifact.mimeType.startsWith("image/") &&
                        previewArtifact.encoding === "base64" ? (
                          <img
                            src={`data:${previewArtifact.mimeType};base64,${previewArtifact.content}`}
                            alt={previewArtifact.name}
                            className="mx-auto max-h-[52vh] rounded-lg"
                          />
                        ) : previewArtifact.encoding === "utf8" ? (
                          isHtmlArtifact(
                            previewArtifact.name,
                            previewArtifact.mimeType,
                          ) && !htmlPreviewSource ? (
                            <iframe
                              title={previewArtifact.name}
                              sandbox="allow-scripts"
                              srcDoc={previewArtifact.content}
                              className="h-[46vh] w-full rounded-lg border bg-white"
                              style={{ borderColor: "var(--border-hairline)" }}
                            />
                          ) : isDiffArtifact(previewArtifact.name) ? (
                            <UnifiedDiffView
                              filePath={previewArtifact.name}
                              unifiedDiff={previewArtifact.content}
                              compact
                            />
                          ) : isMarkdownArtifact(
                              previewArtifact.name,
                              previewArtifact.mimeType,
                            ) ? (
                            <MarkdownView content={previewArtifact.content} />
                          ) : (
                            <pre
                              className="overflow-x-auto rounded-lg p-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap select-text"
                              style={{
                                backgroundColor: "var(--bg-code)",
                                color: "var(--ink-primary)",
                              }}
                            >
                              {previewArtifact.content}
                            </pre>
                          )
                        ) : (
                          <div
                            className="py-8 text-center text-[12px]"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            二进制文件暂不支持直接预览，请导出或在文件夹中打开。
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ) : outputs.length === 0 ? (
                  <div
                    className="rounded-xl border border-dashed px-4 py-8 text-center text-[12px] leading-relaxed"
                    style={{
                      borderColor: "var(--border-default)",
                      color: "var(--ink-tertiary)",
                    }}
                  >
                    暂无生成文件
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {outputGroups.map(
                      ({ name, files }) =>
                        files.length > 0 && (
                          <section key={name} className="space-y-1.5">
                            <h3
                              className="py-1 text-xs"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              {name} · {files.length}
                            </h3>
                            {files.map((art) => {
                              const isMd = isMarkdownArtifact(
                                art.name,
                                art.mimeType,
                              );
                              return (
                                <div
                                  key={art.relativePath}
                                  onClick={() =>
                                    void openArtifactPreview(
                                      art.relativePath,
                                      false,
                                    )
                                  }
                                  role="button"
                                  tabIndex={0}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      void openArtifactPreview(
                                        art.relativePath,
                                        false,
                                      );
                                    }
                                  }}
                                  className="navis-elevated-hover group flex cursor-pointer items-center gap-2.5 rounded-xl border p-2.5"
                                  style={{
                                    backgroundColor: "var(--bg-elevated)",
                                    borderColor: "var(--border-subtle)",
                                  }}
                                >
                                  <div
                                    className="flex size-8 shrink-0 items-center justify-center rounded-lg"
                                    style={{
                                      backgroundColor: "var(--accent-soft)",
                                      color: "var(--accent)",
                                    }}
                                  >
                                    {art.isPreviewableImage ? (
                                      <Image className="size-4" />
                                    ) : isMd ? (
                                      <FileText className="size-4" />
                                    ) : (
                                      <FileCode2 className="size-4" />
                                    )}
                                  </div>

                                  <div className="min-w-0 flex-1">
                                    <div
                                      className="truncate text-[13px] font-medium"
                                      style={{ color: "var(--ink-primary)" }}
                                      title={art.relativePath}
                                    >
                                      {art.name}
                                    </div>
                                    <div
                                      className="mt-0.5 text-[11px]"
                                      style={{ color: "var(--ink-tertiary)" }}
                                    >
                                      {formatBytes(art.sizeBytes)} ·{" "}
                                      {formatShortTime(art.modifiedAt)}
                                    </div>
                                  </div>

                                  <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                                    <button
                                      type="button"
                                      title="复制路径"
                                      aria-label={`复制路径 ${art.name}`}
                                      className="navis-row-hover rounded p-1.5"
                                      style={{ color: "var(--ink-tertiary)" }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        const root =
                                          activeSession?.workspaceDir ?? "";
                                        const full = [
                                          root,
                                          "outputs",
                                          ...art.relativePath.split("/"),
                                        ].join(root.includes("\\") ? "\\" : "/");
                                        const { showToast } =
                                          useAppStore.getState();
                                        void navigator.clipboard
                                          .writeText(full)
                                          .then(
                                            () => showToast("路径已复制"),
                                            () => showToast("复制失败"),
                                          );
                                      }}
                                    >
                                      <Copy className="size-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void revealOutputArtifact(
                                          art.relativePath,
                                        );
                                      }}
                                      className="navis-row-hover rounded p-1.5"
                                      style={{ color: "var(--ink-tertiary)" }}
                                      title="在文件夹中显示"
                                      aria-label={`在文件夹中显示 ${art.name}`}
                                    >
                                      <ExternalLink className="size-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void exportArtifact(art.relativePath);
                                      }}
                                      className="navis-row-hover rounded p-1.5"
                                      style={{ color: "var(--ink-tertiary)" }}
                                      title="导出到本地"
                                      aria-label={`导出 ${art.name}`}
                                    >
                                      <Download className="size-3.5" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </section>
                        ),
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Large Artifact Preview Modal */}
      {previewArtifact && previewModalOpen && (
        <div
          className="cds-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-6"
          onClick={() => setPreviewModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={previewArtifact.name}
            className="cds-dialog-panel flex max-h-[84vh] w-full max-w-3xl flex-col overflow-hidden rounded-[18px]"
            style={{
              backgroundColor: "var(--bg-elevated)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-center justify-between border-b px-5 py-3.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="min-w-0">
                <h4
                  className="truncate text-[14px] font-semibold"
                  style={{ color: "var(--ink-primary)" }}
                >
                  {previewArtifact.name}
                </h4>
                <div
                  className="mt-0.5 text-[11.5px]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {previewArtifact.mimeType} ·{" "}
                  {formatBytes(previewArtifact.sizeBytes)}
                  {previewArtifact.truncated ? " · 内容已截断" : ""}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void revealOutputArtifact(previewArtifact.relativePath)
                  }
                  className="navis-row-hover flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px]"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  <FolderOpen className="size-3.5" />
                  <span>在文件夹中显示</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void exportArtifact(previewArtifact.relativePath)
                  }
                  className="navis-accent-btn flex items-center gap-1.5 rounded-lg bg-[var(--accent-solid)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-on-accent)]"
                >
                  <Download className="size-3.5" />
                  <span>导出</span>
                </button>
                <button
                  type="button"
                  onClick={closePreview}
                  className="navis-row-hover rounded-lg p-1.5"
                  style={{ color: "var(--ink-tertiary)" }}
                  aria-label="关闭预览"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-6">
              {previewArtifact.mimeType.startsWith("image/") &&
              previewArtifact.encoding === "base64" ? (
                <img
                  src={`data:${previewArtifact.mimeType};base64,${previewArtifact.content}`}
                  alt={previewArtifact.name}
                  className="mx-auto max-h-[68vh] rounded-xl"
                />
              ) : previewArtifact.encoding === "utf8" ? (
                isMarkdownArtifact(
                  previewArtifact.name,
                  previewArtifact.mimeType,
                ) ? (
                  <MarkdownView content={previewArtifact.content} />
                ) : (
                  <pre
                    className="overflow-x-auto rounded-xl p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap select-text"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    {previewArtifact.content}
                  </pre>
                )
              ) : (
                <div
                  className="py-12 text-center text-[13px]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  二进制文件（{previewArtifact.mimeType}），请点击「导出」后使用本地程序打开。
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

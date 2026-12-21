import { DEFAULT_HIDE_GLOBS } from "@navis/ipc-contract";
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Check,
  Copy,
  ExternalLink,
  FileCode2,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderSearch,
  FolderTree,
  Globe,
  Lock,
  Pencil,
  SearchCode,
  Shield,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { type FormattedToolAction, formatToolAction } from "../../lib/modelConfig";
import { getNavisApi } from "../../lib/navisClient";
import { cn } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";
import {
  type SubagentTimelineEntry,
  SubagentTreeCard,
} from "../SubagentTreeCard";
import { NavisIcon } from "../ui/NavisIcon";
import {
  type StepStatusState,
  useElapsedSeconds,
  useRestoreFocusOnClose,
  type WorkEntry,
} from "./hooks";
import {
  detectReadOnlySessionBlock,
  isOpsMcpOrExternalMcpTool,
  isToolCancelled,
  OpsMcpToolView,
  resolveOpsMcpTool,
} from "./OpsMcpToolView";
import { DisclosureCaret } from "./TurnStatusPrimitives";
import { useExpansionOpen } from "./turnExpansionStore";
import {
  countDiffStats,
  type DiffHunkInput,
  isTruncatedEditRefusal,
  UnifiedDiffView,
} from "./UnifiedDiffView";

export interface LiveToolDeltaState {
  stdout?: string;
  stderr?: string;
  delta?: string;
  currentPage?: number;
  totalPages?: number;
  pageRange?: string;
  phase?: string;
}

export type ToolTimelineEntry = Extract<WorkEntry, { kind: "tool" }> & {
  delta?: string;
  stdout?: string;
  stderr?: string;
  progress?: {
    currentPage?: number;
    totalPages?: number;
    pageRange?: string;
    phase?: string;
  };
  taskId?: string;
  cancelled?: boolean;
  edited?: boolean;
  originalInput?: Record<string, unknown>;
  editedInput?: Record<string, unknown>;
  skillActivated?: {
    skillName: string;
    skillPath: string;
    skillId?: string;
    source?: string;
  };
  fullOutput?: string;
};

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function CopyTextButton({
  text,
  label = "复制",
}: {
  text: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
      className="cds-ghost-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10.5px]"
      title={label}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      <span>{copied ? "已复制" : label}</span>
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/*  Lightweight ANSI 16-color parser for streaming Bash stdout/stderr         */
/* -------------------------------------------------------------------------- */

interface AnsiSegment {
  text: string;
  color?: string;
  bold?: boolean;
  dim?: boolean;
}

const ANSI_FG_TOKENS: Record<number, string> = {
  30: "var(--ink-tertiary)",
  31: "var(--sem-danger)",
  32: "var(--sem-success)",
  33: "var(--sem-warning)",
  34: "var(--ws-k8s)",
  35: "var(--sem-reasoning)",
  36: "var(--accent)",
  37: "var(--ink-primary)",
  90: "var(--ink-muted)",
  91: "var(--sem-danger)",
  92: "var(--sem-success)",
  93: "var(--sem-warning)",
  94: "var(--ws-k8s)",
  95: "var(--sem-reasoning)",
  96: "var(--accent)",
  97: "var(--ink-primary)",
};

// Matches CSI SGR escape sequences such as \x1b[32m, \x1b[1;31m, \x1b[0m
const ANSI_SGR_RE = /\x1b\[([0-9;]*)m/g;

export function parseAnsiSegments(input: string): AnsiSegment[] {
  if (!input) return [];
  const segments: AnsiSegment[] = [];
  let color: string | undefined;
  let bold = false;
  let dim = false;
  let lastIdx = 0;

  ANSI_SGR_RE.lastIndex = 0;
  let match = ANSI_SGR_RE.exec(input);
  while (match !== null) {
    if (match.index > lastIdx) {
      segments.push({
        text: input.slice(lastIdx, match.index),
        color,
        bold,
        dim,
      });
    }
    const codes = match[1]
      ? match[1].split(";").map((c) => Number.parseInt(c, 10))
      : [0];
    for (const code of codes) {
      if (code === 0 || Number.isNaN(code)) {
        color = undefined;
        bold = false;
        dim = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 2) {
        dim = true;
      } else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 39) {
        color = undefined;
      } else if (ANSI_FG_TOKENS[code]) {
        color = ANSI_FG_TOKENS[code];
      }
    }
    lastIdx = match.index + match[0].length;
    match = ANSI_SGR_RE.exec(input);
  }
  if (lastIdx < input.length) {
    segments.push({
      text: input.slice(lastIdx),
      color,
      bold,
      dim,
    });
  }
  return segments;
}

function AnsiText({ text }: { text: string }) {
  const segments = useMemo(() => parseAnsiSegments(text), [text]);
  return (
    <>
      {segments.map((seg, idx) => (
        <span
          key={idx}
          className={cn(seg.bold && "font-semibold", seg.dim && "opacity-70")}
          style={seg.color ? { color: seg.color } : undefined}
        >
          {seg.text}
        </span>
      ))}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/*  Helpers: hideGlobs badge, webfetch origin/hops, edit hunks, skill detect  */
/* -------------------------------------------------------------------------- */

function HideGlobsShieldBadge({
  customGlobs,
  denied,
}: {
  customGlobs?: readonly string[];
  denied?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const storeGlobs = useAppStore((s) => s.appSettings.hideGlobs);
  const globs =
    customGlobs && customGlobs.length > 0
      ? customGlobs
      : storeGlobs && storeGlobs.length > 0
        ? storeGlobs
        : DEFAULT_HIDE_GLOBS;

  return (
    <div
      data-testid="hideglobs-shield-badge"
      className="rounded-lg border px-2 py-1 font-sans text-[11px]"
      style={{
        backgroundColor: denied
          ? "var(--sem-warning-soft)"
          : "var(--bg-surface-1)",
        borderColor: denied
          ? "var(--sem-warning-border)"
          : "var(--border-hairline)",
        color: denied ? "var(--sem-warning)" : "var(--ink-tertiary)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <NavisIcon
            icon={Shield}
            scale="xs"
            style={{ color: denied ? "var(--sem-warning)" : "var(--accent)" }}
          />
          <span>
            {denied
              ? `隐私护盾已拦截敏感路径（${globs.length} 条 hideGlobs 规则生效）`
              : `已按隐私护盾屏蔽 ${globs.length} 条敏感规则`}
          </span>
        </span>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="cds-ghost-btn rounded px-1.5 py-0.5 text-[10.5px] font-medium"
          style={{ color: "var(--accent)" }}
        >
          {expanded ? "收起规则" : "查看规则"}
        </button>
      </div>
      {expanded && (
        <div className="mt-1.5 flex flex-wrap gap-1 border-t pt-1.5" style={{ borderColor: "var(--border-hairline)" }}>
          {globs.map((rule) => (
            <code
              key={rule}
              className="rounded px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: "var(--bg-code)",
                color: "var(--ink-secondary)",
              }}
            >
              {rule}
            </code>
          ))}
        </div>
      )}
    </div>
  );
}

export function extractCanonicalWebFetchOrigin(rawUrl?: string): {
  origin: string | null;
  hasNonDefaultPort: boolean;
  host?: string;
} {
  if (!rawUrl) return { origin: null, hasNonDefaultPort: false };
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { origin: null, hasNonDefaultPort: false };
    }
    const explicitPort = parsed.port;
    const isDefaultPort =
      !explicitPort ||
      (parsed.protocol === "https:" && explicitPort === "443") ||
      (parsed.protocol === "http:" && explicitPort === "80");
    if (!isDefaultPort) {
      return {
        origin: `${parsed.protocol}//${parsed.hostname}:${explicitPort}`,
        hasNonDefaultPort: true,
        host: parsed.hostname,
      };
    }
    return {
      origin: `${parsed.protocol}//${parsed.hostname}`,
      hasNonDefaultPort: false,
      host: parsed.hostname,
    };
  } catch {
    return { origin: null, hasNonDefaultPort: false };
  }
}

function extractWebFetchRedirects(
  inputObj: Record<string, unknown> | null,
  output?: string,
): string[] {
  const hops: string[] = [];
  if (Array.isArray(inputObj?.redirectChain)) {
    for (const item of inputObj.redirectChain) {
      if (typeof item === "string") hops.push(item);
    }
  }
  if (output) {
    try {
      const parsed = asRecord(JSON.parse(output));
      const chain = parsed?.redirectChain ?? parsed?.redirects ?? parsed?.hops;
      if (Array.isArray(chain)) {
        for (const item of chain) {
          if (typeof item === "string") hops.push(item);
          else if (asRecord(item)) {
            const rec = asRecord(item)!;
            if (typeof rec.from === "string" && hops.length === 0) {
              hops.push(rec.from);
            }
            if (typeof rec.to === "string") hops.push(rec.to);
            else if (typeof rec.url === "string") hops.push(rec.url);
          }
        }
      }
      if (
        hops.length === 0 &&
        typeof inputObj?.url === "string" &&
        typeof parsed?.url === "string" &&
        parsed.url !== inputObj.url
      ) {
        hops.push(inputObj.url, parsed.url);
      }
    } catch {
      // Check text arrow pattern: https://a.example.com -> https://b.example.com
      const arrowMatch = output.match(
        /https?:\/\/[^\s]+(?:\s*(?:->|→)\s*https?:\/\/[^\s]+)+/,
      );
      if (arrowMatch) {
        for (const part of arrowMatch[0].split(/\s*(?:->|→)\s*/)) {
          if (part.trim()) hops.push(part.trim());
        }
      }
    }
  }
  return Array.from(new Set(hops));
}

function extractEditHunks(
  inputObj: Record<string, unknown> | null,
): DiffHunkInput[] {
  if (!inputObj) return [];
  if (Array.isArray(inputObj.edits) && inputObj.edits.length > 0) {
    const hunks: DiffHunkInput[] = [];
    for (const raw of inputObj.edits) {
      const rec = asRecord(raw);
      if (!rec) continue;
      const oldText =
        typeof rec.oldText === "string"
          ? rec.oldText
          : typeof rec.old_string === "string"
            ? rec.old_string
            : undefined;
      const newText =
        typeof rec.newText === "string"
          ? rec.newText
          : typeof rec.new_string === "string"
            ? rec.new_string
            : undefined;
      if (oldText !== undefined && newText !== undefined) {
        hunks.push({
          oldText,
          newText,
          oldStart: typeof rec.oldStart === "number" ? rec.oldStart : undefined,
          newStart: typeof rec.newStart === "number" ? rec.newStart : undefined,
        });
      }
    }
    if (hunks.length > 0) return hunks;
  }
  const singleOld =
    typeof inputObj.oldText === "string"
      ? inputObj.oldText
      : typeof inputObj.old_string === "string"
        ? inputObj.old_string
        : undefined;
  const singleNew =
    typeof inputObj.newText === "string"
      ? inputObj.newText
      : typeof inputObj.new_string === "string"
        ? inputObj.new_string
        : undefined;
  if (singleOld !== undefined && singleNew !== undefined) {
    return [{ oldText: singleOld, newText: singleNew }];
  }
  return [];
}

function detectSkillActivation(
  entry: ToolTimelineEntry,
): { skillName: string; skillPath: string; source?: string } | null {
  if (entry.skillActivated) return entry.skillActivated;
  const lower = entry.toolName.toLowerCase();
  const inputObj = asRecord(entry.input);
  if (lower === "skill.activated" || lower === "skill_activated") {
    const skillName =
      (typeof inputObj?.skillName === "string" && inputObj.skillName) ||
      (typeof inputObj?.name === "string" && inputObj.name) ||
      "技能";
    const skillPath =
      (typeof inputObj?.skillPath === "string" && inputObj.skillPath) ||
      (typeof inputObj?.path === "string" && inputObj.path) ||
      "";
    return {
      skillName,
      skillPath,
      source: typeof inputObj?.source === "string" ? inputObj.source : undefined,
    };
  }
  if (lower === "read" || lower === "read_file") {
    const p =
      (typeof inputObj?.file_path === "string" && inputObj.file_path) ||
      (typeof inputObj?.path === "string" && inputObj.path) ||
      "";
    if (/(?:^|[\\/])SKILL\.md$/i.test(p)) {
      const parts = p.split(/[\\/]+/).filter(Boolean);
      const skillName = parts.length >= 2 ? parts[parts.length - 2] : "SKILL";
      const source = p.includes(".skills")
        ? "工作区技能"
        : p.includes("bundled") || p.includes("resources")
          ? "内置技能"
          : "用户技能";
      return { skillName, skillPath: p, source };
    }
  }
  return null;
}

function isBackgroundBashTool(
  toolName: string,
  inputObj: Record<string, unknown> | null,
  entry: ToolTimelineEntry,
): { isBg: boolean; taskId?: string } {
  const lower = toolName.toLowerCase();
  const isBashLike =
    lower === "bash" ||
    lower === "shell" ||
    lower === "run_command" ||
    lower === "bash_background" ||
    lower === "background_bash";
  if (!isBashLike) return { isBg: false };

  const taskIdFromEntry = entry.taskId;
  const taskIdFromInput =
    (typeof inputObj?.taskId === "string" && inputObj.taskId) ||
    (typeof inputObj?.task_id === "string" && inputObj.task_id) ||
    undefined;
  let taskIdFromOutput: string | undefined;
  if (entry.output) {
    const m = /taskId["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/i.exec(entry.output);
    if (m) taskIdFromOutput = m[1];
  }
  const taskId = taskIdFromEntry ?? taskIdFromInput ?? taskIdFromOutput;
  const isBg =
    lower === "bash_background" ||
    lower === "background_bash" ||
    inputObj?.run_in_background === true ||
    inputObj?.background === true ||
    Boolean(taskId);
  return { isBg, taskId };
}

function synthesizeSubagentFromTaskTool(
  entry: ToolTimelineEntry,
): SubagentTimelineEntry {
  const inputObj = asRecord(entry.input);
  const outputObj = (() => {
    if (!entry.output) return null;
    try {
      return asRecord(JSON.parse(entry.output));
    } catch {
      return null;
    }
  })();

  const rawStatus =
    typeof outputObj?.status === "string" ? outputObj.status : undefined;
  const status: SubagentTimelineEntry["status"] =
    rawStatus === "done" ||
    rawStatus === "truncated" ||
    rawStatus === "error" ||
    rawStatus === "stopped" ||
    rawStatus === "running"
      ? rawStatus
      : entry.status === "running"
        ? "running"
        : entry.status === "error" || entry.isError
          ? "error"
          : entry.status === "denied"
            ? "stopped"
            : "done";

  return {
    id: entry.id,
    kind: "subagent",
    taskId:
      (typeof outputObj?.taskId === "string" && outputObj.taskId) ||
      (typeof inputObj?.taskId === "string" && inputObj.taskId) ||
      entry.toolId,
    title:
      (typeof inputObj?.description === "string" && inputObj.description) ||
      (typeof inputObj?.title === "string" && inputObj.title) ||
      (typeof inputObj?.prompt === "string"
        ? inputObj.prompt.slice(0, 64)
        : "子智能体任务"),
    description:
      typeof inputObj?.prompt === "string" ? inputObj.prompt : undefined,
    role:
      (typeof inputObj?.role === "string" && inputObj.role) ||
      (typeof inputObj?.subagent_type === "string" && inputObj.subagent_type) ||
      undefined,
    provider:
      (typeof outputObj?.provider === "string" && outputObj.provider) ||
      (typeof inputObj?.provider === "string" && inputObj.provider) ||
      undefined,
    model:
      (typeof outputObj?.model === "string" && outputObj.model) ||
      (typeof inputObj?.model === "string" && inputObj.model) ||
      undefined,
    effort:
      (typeof outputObj?.effort === "string" && outputObj.effort) ||
      (typeof inputObj?.effort === "string" && inputObj.effort) ||
      undefined,
    status,
    progress: [],
    summary:
      (typeof outputObj?.summary === "string" && outputObj.summary) ||
      (typeof outputObj?.partialOutput === "string" && outputObj.partialOutput) ||
      entry.output,
    partialOutput:
      typeof outputObj?.partialOutput === "string"
        ? outputObj.partialOutput
        : undefined,
    tokens: typeof outputObj?.tokens === "number" ? outputObj.tokens : undefined,
    costUsd:
      typeof outputObj?.costUsd === "number" ? outputObj.costUsd : undefined,
    durationMs:
      typeof outputObj?.durationMs === "number"
        ? outputObj.durationMs
        : undefined,
    stopReason:
      typeof outputObj?.stopReason === "string"
        ? outputObj.stopReason
        : undefined,
    timestamp: entry.timestamp,
  };
}

/**
 * Enhances `formatToolAction` for Pi 1.10.0 Tier 1 (`ls`, `find`, `read_pdf`, bg `bash`),
 * Tier 2 (`skill.activated`), and all 33 Tier 3 `ops-daemon /mcp` tools without touching `modelConfig.ts`.
 */
export function resolveEnhancedToolAction(
  entry: ToolTimelineEntry,
): FormattedToolAction {
  const skill = detectSkillActivation(entry);
  if (skill) {
    return {
      label: `已激活技能 · ${skill.skillName}`,
      liveLabel: `正在加载技能 ${skill.skillName}…`,
      detail: skill.skillPath,
      category: "skill",
    };
  }

  const lower = entry.toolName.toLowerCase();
  const inputObj = asRecord(entry.input);

  if (lower === "ls") {
    const target =
      (typeof inputObj?.path === "string" && inputObj.path) ||
      (typeof inputObj?.dir === "string" && inputObj.dir) ||
      ".";
    return {
      label: "列出目录",
      liveLabel: `正在列出目录 ${target}…`,
      detail: target,
      category: "glob",
    };
  }
  if (lower === "find") {
    const pattern =
      (typeof inputObj?.pattern === "string" && inputObj.pattern) ||
      (typeof inputObj?.path === "string" && inputObj.path) ||
      undefined;
    return {
      label: "查找文件",
      liveLabel: pattern ? `正在查找 ${pattern}…` : "正在查找文件…",
      detail: pattern,
      category: "glob",
    };
  }
  if (lower === "memory_read" || lower === "memory_write" || lower === "memory_delete") {
    return formatToolAction(entry.toolName, entry.input);
  }
  if (lower === "read_pdf" || lower === "readpdf") {
    const pdfPath =
      (typeof inputObj?.path === "string" && inputObj.path) ||
      (typeof inputObj?.file_path === "string" && inputObj.file_path) ||
      undefined;
    const baseName = pdfPath ? pdfPath.split(/[\\/]/).pop() : undefined;
    return {
      label: "读取 PDF",
      liveLabel: baseName ? `正在读取 PDF · ${baseName}…` : "正在读取 PDF…",
      detail: pdfPath,
      category: "read",
      resourceKey: pdfPath,
    };
  }

  const bg = isBackgroundBashTool(entry.toolName, inputObj, entry);
  if (bg.isBg) {
    const cmd = typeof inputObj?.command === "string" ? inputObj.command : undefined;
    return {
      label: "后台运行",
      liveLabel: cmd ? `后台运行 · ${cmd.slice(0, 40)}` : "正在后台运行命令…",
      detail: cmd,
      category: "bash",
    };
  }

  const opsMeta = resolveOpsMcpTool(entry.toolName, entry.input);
  if (opsMeta) {
    const detail = opsMeta.primaryParamKeys
      .map((k) => inputObj?.[k])
      .filter((v): v is string | number => typeof v === "string" || typeof v === "number")
      .slice(0, 2)
      .join(" / ");
    return {
      label: opsMeta.label,
      liveLabel: opsMeta.liveLabel,
      detail: detail || undefined,
      category: "other",
    };
  }

  return formatToolAction(entry.toolName, entry.input);
}

/* -------------------------------------------------------------------------- */
/*  Live tool.delta selector (supports store slice OR entry fields OR props)  */
/* -------------------------------------------------------------------------- */

function useLiveToolDelta(
  entry: ToolTimelineEntry,
  override?: LiveToolDeltaState,
): LiveToolDeltaState | undefined {
  const storeDelta = useAppStore((s) => s.toolDeltasByToolId?.[entry.toolId]);

  if (override) return override;
  if (
    entry.stdout !== undefined ||
    entry.stderr !== undefined ||
    entry.delta !== undefined ||
    entry.progress !== undefined
  ) {
    return {
      stdout: entry.stdout,
      stderr: entry.stderr,
      delta: entry.delta,
      currentPage: entry.progress?.currentPage,
      totalPages: entry.progress?.totalPages,
      pageRange: entry.progress?.pageRange,
      phase: entry.progress?.phase,
    };
  }
  if (!storeDelta) return undefined;
  return {
    stdout: storeDelta.stdout || undefined,
    stderr: storeDelta.stderr || undefined,
    delta: storeDelta.output || undefined,
    currentPage: storeDelta.page,
    totalPages: storeDelta.totalPages,
    pageRange: storeDelta.pageRange,
    phase: storeDelta.phase,
  };
}

/* -------------------------------------------------------------------------- */
/*  Main ToolBody (3-Tier Specialized Renderers)                              */
/* -------------------------------------------------------------------------- */

export interface ToolBodyProps {
  entry: ToolTimelineEntry;
  sessionId?: string;
  toolDelta?: LiveToolDeltaState;
  onStopBackgroundTask?: (taskId: string) => void;
  onCancelMcp?: (toolId: string) => void;
  onOpenArtifact?: (relativePath: string) => void;
}

export function ToolBody({
  entry,
  sessionId,
  toolDelta: toolDeltaProp,
  onStopBackgroundTask,
  onCancelMcp,
  onOpenArtifact,
}: ToolBodyProps) {
  const lowerTool = entry.toolName.toLowerCase();
  const inputObj = asRecord(entry.input);
  const liveDelta = useLiveToolDelta(entry, toolDeltaProp);
  const executionMode = useAppStore(
    (s) => s.activeSession?.executionMode ?? s.vmStatus?.executionMode ?? "local",
  );
  const elapsedSeconds = useElapsedSeconds(
    entry.status === "running",
    entry.timestamp,
    3,
  );
  const [stoppingBg, setStoppingBg] = useState(false);
  const [showAllFindMatches, setShowAllFindMatches] = useState(false);

  const openFile = (filePath: string) => {
    void getNavisApi().window.openPath({ path: filePath });
  };

  const revealFile = (filePath: string) => {
    void getNavisApi().window.openPath({ path: filePath, revealInFolder: true });
  };

  const openArtifact = (relPath: string) => {
    if (onOpenArtifact) {
      onOpenArtifact(relPath);
      return;
    }
    void useAppStore.getState().openArtifactPreview(relPath, false);
  };

  // Dual-arg audit section (R06: originalInput vs editedInput when user edited Channel B args)
  const dualArgAuditBlock: ReactNode =
    entry.edited && entry.originalInput && entry.editedInput ? (
      <div
        data-testid="tool-dual-arg-audit"
        className="space-y-1.5 rounded-lg border p-2 font-sans text-[11px]"
        style={{
          backgroundColor: "var(--accent-soft)",
          borderColor: "var(--accent-border)",
        }}
      >
        <div
          className="inline-flex items-center gap-1 font-semibold"
          style={{ color: "var(--accent)" }}
        >
          <Pencil className="size-3" />
          <span>已修改参数（双参审计）</span>
        </div>
        <UnifiedDiffView
          filePath="原始模型参数 → 最终执行参数"
          hunks={[
            {
              oldText: JSON.stringify(entry.originalInput, null, 2),
              newText: JSON.stringify(entry.editedInput, null, 2),
            },
          ]}
          compact
          maxHeight={180}
        />
      </div>
    ) : null;

  // Read-only Cron / Subagent block banner (R03)
  const readOnlyBlock = detectReadOnlySessionBlock(entry.output, entry.isError);
  if (readOnlyBlock && !isOpsMcpOrExternalMcpTool(entry.toolName)) {
    return (
      <div
        data-testid="readonly-session-blocked-row"
        className="flex items-start gap-2 rounded-[10px] border px-3 py-2.5 text-[12px]"
        style={{
          backgroundColor: "var(--sem-warning-soft)",
          borderColor: "var(--sem-warning-border)",
          color: "var(--sem-warning)",
        }}
      >
        <Lock className="mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0">
          <div className="font-semibold">
            只读会话拦截 · {entry.toolName}
          </div>
          <div className="mt-0.5" style={{ color: "var(--ink-secondary)" }}>
            {readOnlyBlock.reason}
          </div>
        </div>
      </div>
    );
  }

  // Inline SubagentTreeCard when a `task` / `subagent` tool step is present
  if (
    lowerTool === "task" ||
    lowerTool === "subagent" ||
    lowerTool === "dispatch_subagent"
  ) {
    const subEntry = synthesizeSubagentFromTaskTool(entry);
    return (
      <div className="space-y-2">
        {dualArgAuditBlock}
        <SubagentTreeCard entry={subEntry} sessionId={sessionId} />
      </div>
    );
  }

  // Tier 2: Progressive SKILL.md activation row (`skill.activated` or `read` on `SKILL.md`)
  const skillActivation = detectSkillActivation(entry);
  if (skillActivation) {
    return (
      <div
        data-testid="skill-activated-card"
        className="space-y-2 rounded-[10px] border p-2.5 text-[12px] select-text"
        style={{
          backgroundColor: "var(--bg-surface-1)",
          borderColor: "var(--accent-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Sparkles
              className="size-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-semibold"
              style={{ color: "var(--ink-primary)" }}
            >
              已激活技能 · {skillActivation.skillName}
            </span>
            {skillActivation.source && (
              <span
                className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                {skillActivation.source}
              </span>
            )}
          </div>
          {skillActivation.skillPath && (
            <button
              type="button"
              onClick={() => openFile(skillActivation.skillPath)}
              className="cds-ghost-btn rounded px-1.5 py-0.5 font-mono text-[10.5px]"
              style={{ color: "var(--ink-tertiary)" }}
            >
              打开 SKILL.md
            </button>
          )}
        </div>
        {skillActivation.skillPath && (
          <div
            className="truncate font-mono text-[11px]"
            style={{ color: "var(--ink-tertiary)" }}
          >
            {skillActivation.skillPath}
          </div>
        )}
      </div>
    );
  }

  // Tier 2: Artifact delivery (`present_files` / `mcp__cowork__present_files`)
  if (
    lowerTool === "present_files" ||
    lowerTool === "mcp__cowork__present_files"
  ) {
    const filepaths = Array.isArray(inputObj?.filepaths)
      ? inputObj.filepaths.filter((p): p is string => typeof p === "string")
      : typeof inputObj?.path === "string"
        ? [inputObj.path]
        : [];
    return (
      <div
        data-testid="artifact-delivery-card"
        className="space-y-2 rounded-[10px] border p-2.5 text-[12px]"
        style={{
          backgroundColor: "var(--bg-surface-1)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div
          className="flex items-center gap-1.5 font-medium"
          style={{ color: "var(--ink-primary)" }}
        >
          <Sparkles className="size-3.5" style={{ color: "var(--accent)" }} />
          <span>已交付产出物（{filepaths.length}）</span>
        </div>
        <div className="space-y-1">
          {filepaths.map((fp) => {
            const relPath = fp.replace(/^.*[/\\]outputs[/\\]/i, "");
            const fileName = relPath.split(/[\\/]/).pop() || relPath;
            return (
              <div
                key={fp}
                className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <span
                  className="min-w-0 truncate font-mono text-[11.5px]"
                  style={{ color: "var(--ink-primary)" }}
                  title={fp}
                >
                  {fileName}
                </span>
                <button
                  type="button"
                  data-testid={`artifact-preview-link-${fileName}`}
                  onClick={() => openArtifact(relPath)}
                  className="cds-ghost-btn shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium"
                  style={{ color: "var(--accent)" }}
                >
                  预览产出物
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // Tier 2: Scheduled Tasks (`mcp__scheduled-tasks__*`)
  if (lowerTool.startsWith("mcp__scheduled-tasks__")) {
    const name = typeof inputObj?.name === "string" ? inputObj.name : entry.toolName;
    const cron = typeof inputObj?.cron === "string" ? inputObj.cron : undefined;
    return (
      <div
        data-testid="scheduled-task-tool-card"
        className="space-y-2 rounded-[10px] border p-2.5 text-[12px]"
        style={{
          backgroundColor: "var(--bg-surface-1)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <CalendarClock className="size-3.5" style={{ color: "var(--accent)" }} />
          <span className="font-medium" style={{ color: "var(--ink-primary)" }}>
            {name}
          </span>
          {cron && (
            <code
              className="rounded px-1.5 py-0.5 font-mono text-[10.5px]"
              style={{
                backgroundColor: "var(--bg-code)",
                color: "var(--ink-secondary)",
              }}
            >
              {cron}
            </code>
          )}
          <span
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
            style={{
              backgroundColor: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            <Lock className="size-2.5" />
            <span>只读巡检强锁</span>
          </span>
        </div>
        {entry.output && (
          <pre
            className="max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px]"
            style={{ color: "var(--ink-secondary)" }}
          >
            {entry.output}
          </pre>
        )}
      </div>
    );
  }

  // Tier 2: Cowork workspace tools (`list_session_workspace`, `request_cowork_directory`)
  if (
    lowerTool === "mcp__cowork__list_session_workspace" ||
    lowerTool === "mcp__cowork__request_cowork_directory"
  ) {
    return (
      <div className="space-y-2">
        {dualArgAuditBlock}
        <HideGlobsShieldBadge />
        {entry.output && (
          <pre
            className="max-h-48 overflow-auto whitespace-pre-wrap rounded-[10px] border p-2.5 font-mono text-[11px]"
            style={{
              backgroundColor: "var(--bg-code)",
              borderColor: "var(--border-hairline)",
              color: "var(--ink-secondary)",
            }}
          >
            {entry.output}
          </pre>
        )}
      </div>
    );
  }

  // Tier 3: All 33 ops-daemon /mcp tools + k8s_read_secret_values + external MCP
  if (isOpsMcpOrExternalMcpTool(entry.toolName)) {
    return (
      <div className="space-y-2">
        {dualArgAuditBlock}
        <OpsMcpToolView
          entry={entry}
          elapsedSeconds={elapsedSeconds}
          onCancel={onCancelMcp}
        />
      </div>
    );
  }

  // Tier 1 #7 & #8: Bash + Background Bash (streaming ANSI stdout/stderr + taskId/Stop)
  if (
    (lowerTool === "bash" ||
      lowerTool === "shell" ||
      lowerTool === "run_command" ||
      lowerTool === "bash_background" ||
      lowerTool === "background_bash") &&
    inputObj &&
    typeof inputObj.command === "string"
  ) {
    const cmd = inputObj.command;
    const cwd = typeof inputObj.cwd === "string" ? inputObj.cwd : undefined;
    const bgInfo = isBackgroundBashTool(entry.toolName, inputObj, entry);
    const liveStdout = liveDelta?.stdout ?? liveDelta?.delta ?? "";
    const liveStderr = liveDelta?.stderr ?? "";
    const effectiveOutput = entry.output ?? (liveStdout || undefined);
    const isVm = executionMode === "vm";

    const handleStopBg = () => {
      if (!bgInfo.taskId) return;
      setStoppingBg(true);
      if (onStopBackgroundTask) {
        onStopBackgroundTask(bgInfo.taskId);
        return;
      }
      if (sessionId) {
        void getNavisApi()
          .cowork.stopBackgroundTask({ sessionId, taskId: bgInfo.taskId })
          .catch(() => {
            setStoppingBg(false);
          });
      }
    };

    return (
      <div className="space-y-2">
        {dualArgAuditBlock}
        <div
          data-testid={bgInfo.isBg ? "background-bash-card" : "bash-tool-card"}
          className="space-y-2 rounded-[10px] border p-2.5 font-mono text-[11.5px] select-text"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <TerminalIcon
                className="size-3 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span
                className="rounded px-1.5 py-0.5 font-sans text-[10px] font-medium"
                style={{
                  backgroundColor: isVm
                    ? "var(--sem-success-soft)"
                    : "var(--sem-warning-soft)",
                  color: isVm ? "var(--sem-success)" : "var(--sem-warning)",
                }}
              >
                {isVm ? "VM 沙箱" : "本机 Local"}
              </span>
              {bgInfo.isBg && bgInfo.taskId && (
                <span
                  data-testid="bg-bash-task-id"
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] font-medium"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  #{bgInfo.taskId}
                </span>
              )}
              {bgInfo.isBg && entry.status === "running" && (
                <span
                  data-testid="bg-bash-running-indicator"
                  className="inline-flex items-center gap-1 font-sans text-[10.5px] font-medium"
                  style={{ color: "var(--sem-success)" }}
                >
                  <span
                    className="size-1.5 animate-pulse rounded-full"
                    style={{ backgroundColor: "var(--sem-success)" }}
                  />
                  <span>运行中</span>
                </span>
              )}
              {cwd && (
                <span
                  className="truncate font-mono text-[10.5px]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  cwd: {cwd}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {bgInfo.isBg &&
                entry.status === "running" &&
                bgInfo.taskId && (
                  <button
                    type="button"
                    data-testid="bg-bash-stop-btn"
                    disabled={stoppingBg}
                    onClick={handleStopBg}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 font-sans text-[10.5px] font-medium transition-colors hover:bg-[var(--sem-danger-soft)] disabled:opacity-50"
                    style={{
                      borderColor: "var(--sem-danger-border)",
                      color: "var(--sem-danger)",
                    }}
                  >
                    <Square className="size-2.5 fill-current" />
                    <span>停止</span>
                  </button>
                )}
              <CopyTextButton text={cmd} label="复制命令" />
            </div>
          </div>

          <pre
            className="max-h-36 overflow-auto whitespace-pre-wrap break-all"
            style={{ color: "var(--ink-primary)" }}
          >
            $ {cmd}
          </pre>

          {(effectiveOutput !== undefined || liveStderr) && (
            <div
              className="space-y-1.5 border-t pt-2"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="flex items-center justify-between">
                <span
                  className="font-sans text-[10.5px] font-medium"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {entry.status === "running" ? "实时流式输出" : "输出"}
                </span>
                {effectiveOutput && (
                  <CopyTextButton text={effectiveOutput} label="复制输出" />
                )}
              </div>
              {effectiveOutput !== undefined && (
                <pre
                  data-testid="bash-ansi-output"
                  className="max-h-56 overflow-auto whitespace-pre-wrap leading-5"
                  style={{
                    color: entry.isError
                      ? "var(--sem-danger)"
                      : "var(--ink-secondary)",
                  }}
                >
                  <AnsiText text={effectiveOutput} />
                </pre>
              )}
              {liveStderr && (
                <pre
                  data-testid="bash-stderr-output"
                  className="max-h-40 overflow-auto whitespace-pre-wrap border-l-2 pl-2 leading-5"
                  style={{
                    borderColor: "var(--sem-danger)",
                    color: "var(--sem-danger)",
                  }}
                >
                  <AnsiText text={liveStderr} />
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Tier 1 #3: Edit (Multi-hunk Myers Diff via UnifiedDiffView + Truncated-edit refusal callout)
  if (
    lowerTool === "edit" ||
    lowerTool === "edit_file" ||
    lowerTool === "multiedit"
  ) {
    const filePath =
      (typeof inputObj?.file_path === "string" && inputObj.file_path) ||
      (typeof inputObj?.path === "string" && inputObj.path) ||
      "";
    const hunks = extractEditHunks(inputObj);
    const truncatedRefusal =
      (entry.isError || entry.status === "error") &&
      isTruncatedEditRefusal(entry.output)
        ? entry.output
        : undefined;

    if (hunks.length > 0 || truncatedRefusal) {
      return (
        <div className="space-y-2">
          {dualArgAuditBlock}
          <UnifiedDiffView
            filePath={filePath}
            hunks={hunks}
            truncatedRefusalMessage={truncatedRefusal}
            onOpenFile={filePath ? openFile : undefined}
          />
          {entry.output && !truncatedRefusal && (
            <div
              className="px-1 text-[11px]"
              style={{
                color: entry.isError
                  ? "var(--sem-danger)"
                  : "var(--ink-tertiary)",
              }}
            >
              {entry.output}
            </div>
          )}
        </div>
      );
    }
  }

  // Tier 1 #9: read_pdf (streaming page progress `第 X / Y 页` + encrypted/too-large warning)
  if (lowerTool === "read_pdf" || lowerTool === "readpdf") {
    const pdfPath =
      (typeof inputObj?.path === "string" && inputObj.path) ||
      (typeof inputObj?.file_path === "string" && inputObj.file_path) ||
      "document.pdf";
    const mode = typeof inputObj?.mode === "string" ? inputObj.mode : "text";
    const modeLabel =
      mode === "pages" ? "图文混合" : mode === "info" ? "元数据" : "纯文本";
    const currentPage = liveDelta?.currentPage;
    const totalPages = liveDelta?.totalPages;
    const outStr = entry.output ?? "";
    const isEncrypted =
      entry.isError &&
      /(encrypted|password|密码|加密)/i.test(outStr);
    const isTooLarge =
      entry.isError &&
      /(too[_\s-]?large|截断|超过.*上限|8 MiB|sizeBytes|maxPages)/i.test(outStr);

    return (
      <div
        data-testid="read-pdf-card"
        className="space-y-2 rounded-[10px] border p-2.5 text-[11.5px] select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FileText
              className="size-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="truncate font-mono text-[11.5px] font-medium"
              style={{ color: "var(--ink-primary)" }}
            >
              {pdfPath}
            </span>
            <span
              className="rounded px-1.5 py-0.5 text-[10px] font-medium"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              {modeLabel}
            </span>
          </div>
          {currentPage !== undefined && totalPages !== undefined && (
            <span
              data-testid="read-pdf-page-progress"
              className="rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium tabular-nums"
              style={{
                backgroundColor: "var(--bg-surface-2)",
                color: "var(--accent)",
              }}
            >
              第 {currentPage} / {totalPages} 页
            </span>
          )}
        </div>

        {currentPage !== undefined && totalPages !== undefined && totalPages > 0 && (
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: "var(--bg-hover)" }}
          >
            <div
              className="h-full rounded-full transition-[width] duration-150"
              style={{
                width: `${Math.min(100, Math.round((currentPage / totalPages) * 100))}%`,
                backgroundColor: "var(--accent)",
              }}
            />
          </div>
        )}

        {(isEncrypted || isTooLarge) && (
          <div
            role="alert"
            data-testid="read-pdf-warning"
            className="flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[11.5px]"
            style={{
              backgroundColor: "var(--sem-warning-soft)",
              borderColor: "var(--sem-warning-border)",
              color: "var(--sem-warning)",
            }}
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold">
                {isEncrypted ? "PDF 已加密受密码保护，无法直接解析" : "PDF 文件体积超出读取上限"}
              </div>
              <div className="mt-0.5" style={{ color: "var(--ink-secondary)" }}>
                {outStr}
              </div>
            </div>
          </div>
        )}

        {outStr && !isEncrypted && !isTooLarge && (
          <pre
            className="max-h-56 overflow-auto whitespace-pre-wrap border-t pt-2 font-mono text-[11px]"
            style={{
              borderColor: "var(--border-hairline)",
              color: entry.isError ? "var(--sem-danger)" : "var(--ink-secondary)",
            }}
          >
            {outStr}
          </pre>
        )}
      </div>
    );
  }

  // Tier 1 #10: webfetch (canonical default-port Origin + per-hop redirect chain)
  if (lowerTool === "webfetch" || lowerTool === "web_fetch") {
    const rawUrl = typeof inputObj?.url === "string" ? inputObj.url : "";
    const originInfo = extractCanonicalWebFetchOrigin(rawUrl);
    const redirectChain = extractWebFetchRedirects(inputObj, entry.output);
    const parsedOut = (() => {
      if (!entry.output) return null;
      try {
        return asRecord(JSON.parse(entry.output));
      } catch {
        return null;
      }
    })();
    const status =
      typeof parsedOut?.status === "number" ? parsedOut.status : undefined;
    const previewText =
      typeof parsedOut?.text === "string"
        ? parsedOut.text
        : entry.output ?? "";

    return (
      <div className="space-y-2">
        {dualArgAuditBlock}
        <div
          data-testid="webfetch-tool-card"
          className="space-y-2 rounded-[10px] border p-2.5 text-[11.5px] select-text"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Globe
                className="size-3.5 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              {originInfo.origin && (
                <span
                  data-testid="webfetch-origin-badge"
                  className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-medium"
                  style={{
                    backgroundColor: originInfo.hasNonDefaultPort
                      ? "var(--sem-danger-soft)"
                      : "var(--accent-soft)",
                    color: originInfo.hasNonDefaultPort
                      ? "var(--sem-danger)"
                      : "var(--accent)",
                  }}
                >
                  源站：{originInfo.origin}
                </span>
              )}
              {status !== undefined && (
                <span
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums"
                  style={{
                    backgroundColor:
                      status >= 200 && status < 300
                        ? "var(--sem-success-soft)"
                        : "var(--sem-warning-soft)",
                    color:
                      status >= 200 && status < 300
                        ? "var(--sem-success)"
                        : "var(--sem-warning)",
                  }}
                >
                  HTTP {status}
                </span>
              )}
            </div>

            {rawUrl && (
              <button
                type="button"
                onClick={() => void getNavisApi().window.openExternal({ url: rawUrl })}
                className="cds-ghost-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px]"
                style={{ color: "var(--accent)" }}
              >
                <ExternalLink className="size-3" />
                <span>浏览器打开</span>
              </button>
            )}
          </div>

          {rawUrl && (
            <div
              className="truncate font-mono text-[11px]"
              style={{ color: "var(--ink-secondary)" }}
              title={rawUrl}
            >
              {rawUrl}
            </div>
          )}

          {redirectChain.length > 1 && (
            <div
              data-testid="webfetch-redirect-chain"
              className="flex flex-wrap items-center gap-1 rounded-lg border px-2 py-1.5 font-mono text-[10.5px]"
              style={{
                backgroundColor: "var(--bg-surface-1)",
                borderColor: "var(--border-hairline)",
                color: "var(--ink-secondary)",
              }}
            >
              <span
                className="font-sans font-medium"
                style={{ color: "var(--ink-tertiary)" }}
              >
                重定向链：
              </span>
              {redirectChain.map((hopUrl, idx) => {
                const hopOrigin =
                  extractCanonicalWebFetchOrigin(hopUrl).origin ?? hopUrl;
                return (
                  <span
                    key={`${hopUrl}-${idx}`}
                    className="inline-flex items-center gap-1"
                  >
                    {idx > 0 && (
                      <ArrowRight
                        className="size-3"
                        style={{ color: "var(--accent)" }}
                      />
                    )}
                    <span>{hopOrigin}</span>
                  </span>
                );
              })}
            </div>
          )}

          {previewText && (
            <pre
              className="max-h-52 overflow-auto whitespace-pre-wrap border-t pt-2 font-mono text-[11px]"
              style={{
                borderColor: "var(--border-hairline)",
                color: entry.isError ? "var(--sem-danger)" : "var(--ink-secondary)",
              }}
            >
              {previewText}
            </pre>
          )}
        </div>
      </div>
    );
  }

  // Tier 1 #4: ls (directories-first 2-column listing + hideGlobs shield)
  if (lowerTool === "ls" || lowerTool === "list_dir") {
    const dirPath =
      (typeof inputObj?.path === "string" && inputObj.path) || ".";
    const rawItems = (entry.output ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const dirs = rawItems.filter((item) => item.endsWith("/"));
    const files = rawItems.filter((item) => !item.endsWith("/"));
    const sorted = [...dirs, ...files];
    const hideDenied = /hideGlobs/i.test(entry.output ?? "");

    return (
      <div
        data-testid="ls-tool-card"
        className="space-y-2 rounded-[10px] border p-2.5 text-[11.5px] select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FolderTree
              className="size-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="truncate font-mono text-[11px] font-medium"
              style={{ color: "var(--ink-primary)" }}
            >
              {dirPath}
            </span>
          </div>
          <span
            className="shrink-0 font-mono text-[10.5px] tabular-nums"
            style={{ color: "var(--ink-tertiary)" }}
          >
            {sorted.length} 项 · {dirs.length} 目录
          </span>
        </div>

        {sorted.length > 0 && (
          <div className="grid max-h-52 grid-cols-1 gap-1 overflow-auto border-t pt-2 sm:grid-cols-2" style={{ borderColor: "var(--border-hairline)" }}>
            {sorted.map((item) => {
              const isDir = item.endsWith("/");
              return (
                <div
                  key={item}
                  className="flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-[11px] hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  {isDir ? (
                    <Folder
                      className="size-3 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                  ) : (
                    <FileText
                      className="size-3 shrink-0"
                      style={{ color: "var(--ink-muted)" }}
                    />
                  )}
                  <span className="truncate">{item}</span>
                </div>
              );
            })}
          </div>
        )}

        <HideGlobsShieldBadge denied={hideDenied} />
      </div>
    );
  }

  // Tier 1 #5: find / glob (compact clickable file list + hideGlobs shield)
  if (lowerTool === "find" || lowerTool === "glob") {
    const pattern =
      (typeof inputObj?.pattern === "string" && inputObj.pattern) ||
      (typeof inputObj?.path === "string" && inputObj.path) ||
      "*";
    const matches = (entry.output ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const visible = showAllFindMatches ? matches : matches.slice(0, 30);

    return (
      <div
        data-testid="find-tool-card"
        className="space-y-2 rounded-[10px] border p-2.5 text-[11.5px] select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FolderSearch
              className="size-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="truncate font-mono text-[11px] font-medium"
              style={{ color: "var(--ink-primary)" }}
            >
              {pattern}
            </span>
          </div>
          <span
            className="shrink-0 font-mono text-[10.5px] tabular-nums"
            style={{ color: "var(--ink-tertiary)" }}
          >
            匹配 {matches.length} 项
          </span>
        </div>

        {visible.length > 0 && (
          <div
            className="max-h-52 space-y-0.5 overflow-auto border-t pt-2 font-mono text-[11px]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            {visible.map((filePath) => (
              <button
                key={filePath}
                type="button"
                onClick={() => openFile(filePath)}
                className="block w-full truncate rounded px-1.5 py-0.5 text-left hover:bg-[var(--bg-hover)] hover:underline"
                style={{ color: "var(--ink-secondary)" }}
              >
                {filePath}
              </button>
            ))}
            {!showAllFindMatches && matches.length > 30 && (
              <button
                type="button"
                onClick={() => setShowAllFindMatches(true)}
                className="mt-1 rounded px-2 py-0.5 font-sans text-[11px] font-medium"
                style={{ color: "var(--accent)" }}
              >
                展开剩余 {matches.length - 30} 项
              </button>
            )}
          </div>
        )}

        <HideGlobsShieldBadge />
      </div>
    );
  }

  // Tier 1 #6: grep (grouped by file with line numbers & keyword highlight)
  if (lowerTool === "grep" || lowerTool === "search") {
    const query =
      (typeof inputObj?.pattern === "string" && inputObj.pattern) ||
      (typeof inputObj?.query === "string" && inputObj.query) ||
      "";
    const rawLines = (entry.output ?? "")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    const grouped = new Map<string, Array<{ lineNo?: string; text: string }>>();
    for (const line of rawLines) {
      const m = /^([^:\s][^:]*):(\d+):(.*)$/.exec(line);
      if (m) {
        const list = grouped.get(m[1]) ?? [];
        list.push({ lineNo: m[2], text: m[3] });
        grouped.set(m[1], list);
      } else {
        const list = grouped.get("匹配结果") ?? [];
        list.push({ text: line });
        grouped.set("匹配结果", list);
      }
    }

    return (
      <div
        data-testid="grep-tool-card"
        className="space-y-2 rounded-[10px] border p-2.5 text-[11.5px] select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <SearchCode
              className="size-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="truncate font-mono text-[11px] font-medium"
              style={{ color: "var(--ink-primary)" }}
            >
              {query || "全文搜索"}
            </span>
          </div>
          <span
            className="shrink-0 font-mono text-[10.5px] tabular-nums"
            style={{ color: "var(--ink-tertiary)" }}
          >
            {rawLines.length} 处 · {grouped.size} 个文件
          </span>
        </div>

        {grouped.size > 0 && (
          <div
            className="max-h-56 space-y-2 overflow-auto border-t pt-2 font-mono text-[11px]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            {Array.from(grouped.entries()).map(([file, hits]) => (
              <div key={file} className="space-y-0.5">
                <div
                  className="flex items-center justify-between text-[10.5px] font-semibold"
                  style={{ color: "var(--accent)" }}
                >
                  <span className="truncate">{file}</span>
                  <span className="shrink-0 tabular-nums">{hits.length}</span>
                </div>
                {hits.slice(0, 20).map((hit, idx) => (
                  <div
                    key={idx}
                    className="flex items-baseline gap-2 rounded px-1.5 py-0.5"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    {hit.lineNo && (
                      <span
                        className="w-8 shrink-0 text-right text-[10px] tabular-nums select-none"
                        style={{ color: "var(--ink-muted)" }}
                      >
                        {hit.lineNo}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                      {hit.text}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        <HideGlobsShieldBadge />
      </div>
    );
  }

  // Tier 1 #1 & #2: Read / Write (line numbers, offset support, outputs/ preview link, hideGlobs error)
  if (
    (lowerTool === "read" ||
      lowerTool === "read_file" ||
      lowerTool === "view" ||
      lowerTool === "write" ||
      lowerTool === "write_file") &&
    inputObj
  ) {
    const isWrite = lowerTool === "write" || lowerTool === "write_file";
    const filePath =
      (typeof inputObj.file_path === "string" && inputObj.file_path) ||
      (typeof inputObj.path === "string" && inputObj.path) ||
      "";
    const startLine =
      typeof inputObj.offset === "number" && inputObj.offset > 0
        ? inputObj.offset
        : 1;
    const previewBody =
      isWrite && typeof inputObj.content === "string"
        ? inputObj.content
        : entry.output ?? "";
    const bodyLines = previewBody ? previewBody.split(/\r?\n/) : [];
    const hideDenied = /hideGlobs/i.test(entry.output ?? "");
    const isOutputArtifact = isWrite && /(?:^|[\\/])outputs[\\/]/i.test(filePath);

    return (
      <div className="space-y-2">
        {dualArgAuditBlock}
        <div
          data-testid={isWrite ? "write-tool-card" : "read-tool-card"}
          className="space-y-2 rounded-[10px] border p-2.5 font-mono text-[11.5px] select-text"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {isWrite ? (
                <FilePlus
                  className="size-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                />
              ) : (
                <FileCode2
                  className="size-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                />
              )}
              <button
                type="button"
                onClick={() => filePath && openFile(filePath)}
                className="truncate text-left text-[11px] font-medium hover:underline"
                style={{ color: "var(--ink-primary)" }}
                title={filePath}
              >
                {filePath || entry.toolName}
              </button>
              {bodyLines.length > 0 && (
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                  style={{
                    backgroundColor: "var(--bg-surface-2)",
                    color: "var(--ink-tertiary)",
                  }}
                >
                  {isWrite
                    ? `${bodyLines.length} 行`
                    : `L${startLine}–L${startLine + bodyLines.length - 1} · ${bodyLines.length} 行`}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {isOutputArtifact && (
                <button
                  type="button"
                  onClick={() =>
                    openArtifact(filePath.replace(/^.*[/\\]outputs[/\\]/i, ""))
                  }
                  className="cds-ghost-btn rounded px-1.5 py-0.5 font-sans text-[10.5px] font-medium"
                  style={{ color: "var(--accent)" }}
                >
                  ✦ 产出物预览
                </button>
              )}
              {filePath && (
                <button
                  type="button"
                  onClick={() => revealFile(filePath)}
                  className="cds-ghost-btn rounded p-1"
                  style={{ color: "var(--ink-tertiary)" }}
                  title="在文件夹中显示"
                  aria-label="在文件夹中显示"
                >
                  <FolderOpen className="size-3" />
                </button>
              )}
              {previewBody && <CopyTextButton text={previewBody} />}
            </div>
          </div>

          {hideDenied && <HideGlobsShieldBadge denied />}

          {previewBody && !hideDenied && (
            <div
              className="max-h-56 overflow-auto border-t pt-2"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              {bodyLines.map((line, idx) => (
                <div
                  key={idx}
                  className="flex items-baseline leading-5"
                  style={{
                    color: entry.isError
                      ? "var(--sem-danger)"
                      : "var(--ink-secondary)",
                  }}
                >
                  <span
                    className="w-9 shrink-0 pr-2 text-right text-[10px] tabular-nums select-none"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    {startLine + idx}
                  </span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                    {line || " "}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Fallback structured view (for non-specialized internal/custom tools)
  const inputJson = JSON.stringify(entry.input ?? {}, null, 2);
  return (
    <div className="space-y-2">
      {dualArgAuditBlock}
      <div
        className="space-y-2 rounded-[10px] border p-2.5 font-mono text-[11.5px] select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span
              className="font-sans text-[10.5px] font-medium"
              style={{ color: "var(--ink-tertiary)" }}
            >
              输入参数
            </span>
            <CopyTextButton text={inputJson} label="复制参数" />
          </div>
          <pre
            className="max-h-44 overflow-auto whitespace-pre-wrap"
            style={{ color: "var(--ink-secondary)" }}
          >
            {inputJson}
          </pre>
        </div>
        {entry.output !== undefined && (
          <div
            className="border-t pt-2"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="mb-1 flex items-center justify-between">
              <span
                className="font-sans text-[10.5px] font-medium"
                style={{ color: "var(--ink-tertiary)" }}
              >
                返回结果
              </span>
              <CopyTextButton text={entry.output} label="复制结果" />
            </div>
            <pre
              className="max-h-56 overflow-auto whitespace-pre-wrap"
              style={{
                color: entry.isError
                  ? "var(--sem-danger)"
                  : "var(--ink-secondary)",
              }}
            >
              {entry.output}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

export function resolveToolStepState(
  entry: ToolTimelineEntry,
): StepStatusState {
  if (isToolCancelled(entry)) return "cancelled";
  if (detectReadOnlySessionBlock(entry.output, entry.isError)) return "denied";
  switch (entry.status) {
    case "running":
      return "busy";
    case "awaiting_approval":
      return "blocked";
    case "error":
      return "failed";
    case "denied":
      return "denied";
    case "done":
      return "done";
  }
}

export function getStepOutcomeBadge(
  stepState: StepStatusState,
): { text: string; color: string } | null {
  switch (stepState) {
    case "blocked":
      return { text: "等待审批", color: "var(--sem-warning)" };
    case "failed":
      return { text: "失败", color: "var(--sem-danger)" };
    case "denied":
      return { text: "已拒绝", color: "var(--ink-tertiary)" };
    case "stopped":
      return { text: "已中止", color: "var(--ink-tertiary)" };
    case "cancelled":
      return { text: "已取消", color: "var(--ink-tertiary)" };
    case "busy":
    case "done":
      return null;
  }
}

export function ToolStepRow({
  entry,
  sessionId,
}: {
  entry: ToolTimelineEntry;
  sessionId: string;
}) {
  const [open, setOpen] = useExpansionOpen(`${sessionId}:step:${entry.id}`);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const rootRef = useRestoreFocusOnClose(open);
  const stepState = resolveToolStepState(entry);
  const { label, detail } = resolveEnhancedToolAction(entry);
  const outcome = getStepOutcomeBadge(stepState);
  const readOnlyBlock = detectReadOnlySessionBlock(entry.output, entry.isError);
  const liveDelta = useLiveToolDelta(entry);

  // Compact inline stat pill for edit (+A -B) or read_pdf progress (第 X / Y 页)
  const lower = entry.toolName.toLowerCase();
  const editStats = useMemo(() => {
    if (lower !== "edit" && lower !== "edit_file" && lower !== "multiedit") {
      return null;
    }
    const hunks = extractEditHunks(asRecord(entry.input));
    if (hunks.length === 0) return null;
    return countDiffStats(hunks);
  }, [lower, entry.input]);

  const errorPreview =
    stepState === "failed" && entry.output
      ? entry.output.split(/\r?\n/)[0].slice(0, 120)
      : undefined;

  return (
    <div
      ref={rootRef}
      data-cds="TurnStatusStep"
      data-state={stepState}
      data-open={open ? "" : undefined}
      data-closed={!open ? "" : undefined}
      className="min-w-0"
    >
      <button
        type="button"
        data-cds-row-toggle=""
        aria-expanded={open}
        data-expanded={open}
        onClick={() => setOpen(!open)}
        className="cds-row-line gap-2 text-[12.5px]"
      >
        <span
          className={cn(
            "shrink-0 font-medium",
            stepState === "busy" && "cds-shimmer-text",
          )}
          style={
            stepState === "busy" ? undefined : { color: "var(--ink-primary)" }
          }
        >
          {label}
        </span>
        {detail && (
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11.5px]"
            style={{ color: "var(--ink-tertiary)" }}
          >
            {detail}
          </span>
        )}
        {editStats && (
          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] font-medium tabular-nums">
            <span style={{ color: "var(--sem-success)" }}>
              +{editStats.added}
            </span>
            <span style={{ color: "var(--sem-danger)" }}>
              -{editStats.removed}
            </span>
          </span>
        )}
        {liveDelta?.currentPage !== undefined &&
          liveDelta?.totalPages !== undefined && (
            <span
              className="shrink-0 font-mono text-[10.5px] tabular-nums"
              style={{ color: "var(--accent)" }}
            >
              第 {liveDelta.currentPage} / {liveDelta.totalPages} 页
            </span>
          )}
        {entry.edited && (
          <span
            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
            style={{
              backgroundColor: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            已修改参数
          </span>
        )}
        {readOnlyBlock ? (
          <span
            className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
            style={{
              backgroundColor: "var(--sem-warning-soft)",
              color: "var(--sem-warning)",
            }}
          >
            <Lock className="size-2.5" />
            <span>只读拦截</span>
          </span>
        ) : (
          outcome && (
            <span
              className="ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
              style={{ color: outcome.color }}
            >
              {outcome.text}
            </span>
          )
        )}
        <span
          className={cn(
            "inline-flex shrink-0 items-center",
            !outcome && !readOnlyBlock && !detail && "ml-auto",
          )}
        >
          <DisclosureCaret open={open} />
        </span>
      </button>

      {!open && errorPreview && (
        <div
          className="mt-1 truncate rounded-lg px-2 py-1 text-[11.5px]"
          style={{
            backgroundColor: "var(--bg-hover)",
            color: "var(--ink-secondary)",
          }}
        >
          {errorPreview}
        </div>
      )}

      {(open || hasOpened) && (
        <div
          data-cds-row-panel=""
          data-open={open ? "true" : "false"}
          aria-hidden={!open}
          className="cds-row-panel"
        >
          <div>
            <div className="pt-2">
              <ToolBody entry={entry} sessionId={sessionId} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

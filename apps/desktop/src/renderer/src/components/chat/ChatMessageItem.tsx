import type {
  CoworkSession,
  DiagnosticContextAttachment,
  ModelProfile,
  OutputArtifact,
  PendingApproval,
  SessionTreeSnapshot,
  ThinkingEffortLevel,
  TimelineEntry,
} from "@navis/ipc-contract";
import type { FileUIPart } from "ai";
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  CornerDownRight,
  FileCode2,
  FileOutput,
  FileSpreadsheet,
  FileText,
  GitBranch,
  GitFork,
  Image as ImageIcon,
  KeyRound,
  Minimize2,
  Pencil,
  RotateCcw,
  Timer,
  WifiOff,
  Wrench,
} from "lucide-react";
import { memo, useMemo, useState } from "react";
import { imageMimeType } from "../../../../shared/imageAttachments";
import type { NavisUIMessage } from "../../lib/chat/navisUIMessage";
import {
  extractMessageText,
  resolveTreeSiblingBranches,
  type TreeSiblingBranchInfo,
} from "../../lib/chat/sessionChatRegistry";
import {
  extractArtifactsFromMessage,
  isDiagnosticSnapshotAttachmentPath,
  uiMessageToTurnEntries,
} from "../../lib/chat/timelineToUIMessages";
import {
  formatCompactTokens,
  getConfiguredProfiles,
  getEnabledModelsForProfile,
  getProfileShortName,
} from "../../lib/modelConfig";
import { classifyTurnNarration } from "../../lib/narrationClassifier";
import { getNavisApi } from "../../lib/navisClient";
import { cn } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";
import {
  Artifact,
  ArtifactContent,
  ArtifactHeader,
  ArtifactTitle,
} from "../ai-elements/artifact";
import {
  Attachment,
  AttachmentInfo,
  AttachmentPreview,
  Attachments,
} from "../ai-elements/attachments";
import { Message, MessageContent } from "../ai-elements/message";
import { AttachmentImagePreview } from "../AttachmentImagePreview";
import {
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from "../ai-elements/sources";
import {
  DiagnosticContextCard,
  stripDiagnosticBoilerplate,
} from "../DiagnosticContextCard";
import { MarkdownView } from "../MarkdownView";
import { TurnStatusGroup, type WorkEntry } from "../TurnStatus";

export type AssistantRenderBlock =
  | {
      kind: "work_group";
      id: string;
      entries: WorkEntry[];
      pendingProseAfter?: boolean;
    }
  | {
      kind: "assistant_text";
      entry: Extract<TimelineEntry, { kind: "text" }>;
      pendingFold?: boolean;
    }
  | { kind: "error"; entry: Extract<TimelineEntry, { kind: "error" }> };

export interface RegenerateOverrideOptions {
  profileId?: string;
  model?: string;
  effort?: ThinkingEffortLevel;
}

export type ArtifactPreviewKind =
  | "image"
  | "pdf"
  | "diff_code"
  | "markdown_text"
  | "generic";

export type StructuredErrorCategory =
  | "auth"
  | "quota"
  | "network"
  | "context_overflow"
  | "runtime";

export function classifyArtifactKind(item: OutputArtifact): ArtifactPreviewKind {
  const lower = item.name.toLowerCase();
  const mime = (item.mimeType || "").toLowerCase();
  if (
    item.isPreviewableImage ||
    mime.startsWith("image/") ||
    /\.(png|jpe?g|webp|gif|svg|bmp)$/.test(lower)
  ) {
    return "image";
  }
  if (mime === "application/pdf" || lower.endsWith(".pdf")) {
    return "pdf";
  }
  if (
    /\.(diff|patch|ts|tsx|js|jsx|mjs|cjs|go|py|rs|java|c|cpp|h|hpp|json|ya?ml|toml|sh|bash|zsh|ps1|sql|css|scss|html|xml|dockerfile|tf)$/.test(
      lower,
    ) ||
    lower === "dockerfile" ||
    lower === "makefile"
  ) {
    return "diff_code";
  }
  if (
    item.isPreviewableText ||
    mime.startsWith("text/") ||
    /\.(md|mdx|txt|log|csv|tsv)$/.test(lower)
  ) {
    return "markdown_text";
  }
  return "generic";
}

export function classifyStructuredError(
  code?: string,
  message?: string,
): StructuredErrorCategory {
  if (code === "PROXY_LEASE_UNAVAILABLE") return "network";
  const combined = `${code ?? ""} ${message ?? ""}`.toLowerCase();
  if (
    /context_length|maximum context|context window|context overflow|too many tokens|prompt is too long|上下文超限|超出.*窗口|token.*超限/.test(
      combined,
    )
  ) {
    return "context_overflow";
  }
  if (
    /401|402|403|unauthorized|forbidden|invalid.?api.?key|authentication|no_configured_model|insufficient.?balance|密钥|认证失败|模型未配置|额度不足|无可用模型/.test(
      combined,
    )
  ) {
    return "auth";
  }
  if (
    /429|503|rate.?limit|quota|overloaded|too many requests|限流|过载|配额/.test(
      combined,
    )
  ) {
    return "quota";
  }
  if (
    /econnrefused|etimedout|enotfound|fetch failed|network|proxy|socket|ops-daemon|lease|断连|连接中断|网络|代理/.test(
      combined,
    )
  ) {
    return "network";
  }
  return "runtime";
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function partitionAssistantEntries(
  entries: TimelineEntry[],
  isMessageStreaming: boolean,
): AssistantRenderBlock[] {
  const { foldableIds, pendingIds } = classifyTurnNarration(entries, {
    isStreaming: isMessageStreaming,
    earlyShown: true,
    compactLead: true,
  });

  const blocks: AssistantRenderBlock[] = [];
  const agents = new Map<string, Extract<TimelineEntry, { kind: "subagent" }>>();
  for (const entry of entries) {
    if (entry.kind === "subagent") agents.set(entry.taskId, entry);
  }
  let agentsPlaced = false;
  for (const entry of entries) {
    if (
      entry.kind === "thinking" ||
      entry.kind === "tool" ||
      entry.kind === "subagent"
    ) {
      if (entry.kind === "subagent" && agentsPlaced) continue;
      const items = entry.kind === "subagent" ? [...agents.values()] : [entry];
      if (entry.kind === "subagent") agentsPlaced = true;
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === "work_group") {
        prev.entries.push(...items);
      } else {
        blocks.push({ kind: "work_group", id: entry.id, entries: items });
      }
      continue;
    }

    if (entry.kind === "text") {
      if (foldableIds.has(entry.id)) {
        const prev = blocks[blocks.length - 1];
        if (prev && prev.kind === "work_group") {
          prev.entries.push(entry);
        } else {
          blocks.push({ kind: "work_group", id: entry.id, entries: [entry] });
        }
        continue;
      }
      const pendingFold = isMessageStreaming && pendingIds.has(entry.id);
      const prev = blocks[blocks.length - 1];
      if (pendingFold && prev && prev.kind === "work_group") {
        prev.pendingProseAfter = true;
      }
      blocks.push({
        kind: "assistant_text",
        entry,
        pendingFold,
      });
      continue;
    }

    if (entry.kind === "error") {
      blocks.push({ kind: "error", entry });
    }
  }
  return blocks;
}

function formatClockTime(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function stripMarkdownToPlainText(markdown: string): string {
  return markdown
    .replace(/```[\w-]*\r?\n([\s\S]*?)```/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/(`{1,3})([^`]+)\1/g, "$2")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function TreeBranchNavigator({
  info,
  disabled,
  testId,
  onNavigateBranch,
}: {
  info: TreeSiblingBranchInfo;
  disabled?: boolean;
  testId: string;
  onNavigateBranch?: (targetEntryId: string) => void;
}) {
  return (
    <div
      data-testid={testId}
      className="inline-flex items-center gap-0.5 rounded-md border px-1 py-0.5 font-mono text-[11px] tabular-nums"
      style={{
        borderColor: "var(--border-hairline)",
        backgroundColor: "var(--bg-elevated)",
        color: "var(--ink-secondary, var(--text-secondary))",
      }}
    >
      <button
        type="button"
        data-testid={`${testId}-prev`}
        aria-label="上一个分支"
        disabled={disabled || !info.prevTargetId}
        onClick={() => info.prevTargetId && onNavigateBranch?.(info.prevTargetId)}
        className="cds-ghost-btn flex size-4 items-center justify-center rounded disabled:opacity-35"
      >
        <ChevronLeft className="size-3" />
      </button>
      <span className="px-1 text-[10.5px]">
        {info.activeIndex + 1} / {info.total}
      </span>
      <button
        type="button"
        data-testid={`${testId}-next`}
        aria-label="下一个分支"
        disabled={disabled || !info.nextTargetId}
        onClick={() => info.nextTargetId && onNavigateBranch?.(info.nextTargetId)}
        className="cds-ghost-btn flex size-4 items-center justify-center rounded disabled:opacity-35"
      >
        <ChevronRight className="size-3" />
      </button>
    </div>
  );
}

interface ArtifactDeliveryGridProps {
  outputs: readonly OutputArtifact[];
  onOpenArtifact: (relativePath: string) => void;
}

function ArtifactDeliveryGrid({
  outputs,
  onOpenArtifact,
}: ArtifactDeliveryGridProps) {
  const [showAllFiles, setShowAllFiles] = useState(false);
  const visible = outputs.slice(0, showAllFiles ? undefined : 6);

  return (
    <Artifact
      data-testid="artifact-delivery-grid"
      className="mt-3 border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-none"
    >
      <ArtifactHeader className="border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2">
        <div className="flex items-center gap-2">
          <FileOutput
            className="size-3.5"
            style={{ color: "var(--accent)" }}
          />
          <ArtifactTitle className="text-[12.5px] text-[var(--ink-primary,var(--text-primary))]">
            产出物交付（{outputs.length}）
          </ArtifactTitle>
        </div>
      </ArtifactHeader>
      <ArtifactContent className="p-2.5">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {visible.map((item) => {
            const kind = classifyArtifactKind(item);
            const ext = item.name.includes(".")
              ? item.name.split(".").pop()?.toUpperCase()
              : undefined;
            const sizeLabel = formatByteSize(item.sizeBytes);

            return (
              <button
                key={item.relativePath}
                type="button"
                data-testid={`artifact-card-${item.name}`}
                data-artifact-kind={kind}
                onClick={() => onOpenArtifact(item.relativePath)}
                className="navis-row-hover group flex items-center gap-2.5 rounded-xl border p-2 text-left transition-colors duration-150"
                style={{
                  borderColor: "var(--border-hairline)",
                  backgroundColor: "var(--bg-canvas)",
                }}
              >
                {kind === "image" ? (
                  <div
                    className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border"
                    style={{
                      borderColor: "var(--border-hairline)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    {item.previewUrl ? (
                      <img
                        src={item.previewUrl}
                        alt={item.name}
                        className="size-full object-cover"
                      />
                    ) : (
                      <ImageIcon
                        className="size-4"
                        style={{ color: "var(--accent)" }}
                      />
                    )}
                  </div>
                ) : (
                  <div
                    className="flex size-10 shrink-0 items-center justify-center rounded-lg border"
                    style={{
                      borderColor: "var(--border-hairline)",
                      backgroundColor:
                        kind === "pdf"
                          ? "var(--sem-danger-soft, var(--danger-soft))"
                          : kind === "diff_code"
                            ? "var(--accent-soft)"
                            : "var(--bg-elevated)",
                      color:
                        kind === "pdf"
                          ? "var(--sem-danger, var(--danger))"
                          : kind === "diff_code"
                            ? "var(--accent)"
                            : "var(--ink-secondary, var(--text-secondary))",
                    }}
                  >
                    {kind === "pdf" ? (
                      <FileText className="size-4" />
                    ) : kind === "diff_code" ? (
                      <FileCode2 className="size-4" />
                    ) : kind === "markdown_text" ? (
                      <FileSpreadsheet className="size-4" />
                    ) : (
                      <FileOutput className="size-4" />
                    )}
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <div
                    className="truncate font-mono text-[12px] font-medium"
                    style={{ color: "var(--ink-primary, var(--text-primary))" }}
                  >
                    {item.name}
                  </div>
                  <div
                    className="mt-0.5 flex items-center gap-1.5 text-[10.5px]"
                    style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                  >
                    <span className="rounded bg-[var(--bg-hover)] px-1 py-0.2 font-mono text-[9.5px]">
                      {kind === "image"
                        ? "图片"
                        : kind === "pdf"
                          ? "PDF"
                          : kind === "diff_code"
                            ? ext || "代码"
                            : kind === "markdown_text"
                              ? ext || "文本"
                              : ext || "文件"}
                    </span>
                    {sizeLabel && (
                      <span className="font-mono tabular-nums">{sizeLabel}</span>
                    )}
                    <span
                      className="ml-auto font-medium"
                      style={{ color: "var(--accent)" }}
                    >
                      预览
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {outputs.length > 6 && (
          <button
            type="button"
            className="mt-2 px-2 py-1 text-xs font-medium text-[var(--accent)]"
            onClick={() => setShowAllFiles((v) => !v)}
          >
            {showAllFiles ? "收起" : `查看全部 (${outputs.length})`}
          </button>
        )}
      </ArtifactContent>
    </Artifact>
  );
}

interface StructuredErrorCardProps {
  entry: Extract<TimelineEntry, { kind: "error" }>;
  isTurnActive: boolean;
  onRetry: () => void;
  onCompactAndRetry?: () => void;
  onOpenSettingsModels: () => void;
  onOpenSettingsDeveloper?: () => void;
  onOpenModelOverride?: () => void;
}

function StructuredErrorRecoveryCard({
  entry,
  isTurnActive,
  onRetry,
  onCompactAndRetry,
  onOpenSettingsModels,
  onOpenSettingsDeveloper,
  onOpenModelOverride,
}: StructuredErrorCardProps) {
  const category = classifyStructuredError(entry.code, entry.message);

  const meta = {
    auth: {
      title: "模型凭据或权限校验失败",
      hint: "API 密钥无效、未配置模型或账户额度不足。",
      icon: KeyRound,
      toneColor: "var(--sem-danger, var(--danger))",
      bgColor: "var(--sem-danger-soft, var(--danger-soft))",
    },
    quota: {
      title: "上游限流或服务繁忙",
      hint: "上游接口触发速率限制或暂时过载，可立即重试或切换备用模型。",
      icon: Timer,
      toneColor: "var(--sem-warning, #d99b3a)",
      bgColor: "var(--sem-warning-soft, rgba(217, 155, 58, 0.12))",
    },
    network: {
      title: "网络代理或本地网关连接中断",
      hint: "请检查网络代理配置或本地 ops-daemon 连接状态后重试。",
      icon: WifiOff,
      toneColor: "var(--sem-warning, #d99b3a)",
      bgColor: "var(--sem-warning-soft, rgba(217, 155, 58, 0.12))",
    },
    context_overflow: {
      title: "对话上下文超出当前模型窗口限制",
      hint: "一键压缩历史上下文摘要后即可继续当前会话，不丢失关键结论。",
      icon: Minimize2,
      toneColor: "var(--sem-danger, var(--danger))",
      bgColor: "var(--sem-danger-soft, var(--danger-soft))",
    },
    runtime: {
      title: "执行运行时异常中断",
      hint: "本轮此前已生成的文本与工具步骤均已保留，可直接重试。",
      icon: Wrench,
      toneColor: "var(--sem-danger, var(--danger))",
      bgColor: "var(--sem-danger-soft, var(--danger-soft))",
    },
  }[category];

  const Icon = meta.icon;

  return (
    <div
      data-testid="error-recovery-card"
      data-error-category={category}
      className="cds-reveal-in flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-[13px] select-text"
      style={{
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${meta.toneColor} 32%, transparent)`,
        backgroundColor: meta.bgColor,
        color: meta.toneColor,
      }}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 font-medium">
          <span>{meta.title}</span>
          {entry.code && (
            <span className="rounded px-1.5 py-0.5 font-mono text-[10.5px] opacity-85">
              [{entry.code}]
            </span>
          )}
        </div>
        <div
          className="mt-1 text-[12.5px] leading-relaxed"
          style={{ color: "var(--ink-primary, var(--text-primary))" }}
        >
          {entry.message}
        </div>
        <div
          className="mt-1 text-[11.5px]"
          style={{ color: "var(--ink-secondary, var(--text-secondary))" }}
        >
          {meta.hint}
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {category === "context_overflow" && !isTurnActive && (
            <button
              type="button"
              data-testid="error-compact-retry-btn"
              onClick={() => (onCompactAndRetry ? onCompactAndRetry() : onRetry())}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-medium"
              style={{
                backgroundColor: "var(--accent-solid, var(--accent))",
                color: "var(--ink-on-accent, #ffffff)",
              }}
            >
              <Minimize2 className="size-3.5" />
              <span>一键压缩上下文 (/compact)</span>
            </button>
          )}

          {category !== "context_overflow" && !isTurnActive && (
            <button
              type="button"
              data-testid="error-retry-btn"
              onClick={onRetry}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium"
              style={{
                borderColor: "var(--border-machined)",
                backgroundColor: "var(--bg-elevated)",
                color: "var(--ink-primary, var(--text-primary))",
              }}
            >
              <RotateCcw className="size-3" />
              <span>{category === "network" ? "重新连接并重试" : "立即重试"}</span>
            </button>
          )}

          {(category === "auth" || category === "quota") &&
            onOpenModelOverride &&
            !isTurnActive && (
              <button
                type="button"
                data-testid="error-switch-model-btn"
                onClick={onOpenModelOverride}
                className="cds-ghost-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium"
                style={{
                  borderColor: "var(--border-hairline)",
                  color: "var(--ink-primary, var(--text-primary))",
                }}
              >
                <span>切换其他模型重试</span>
              </button>
            )}

          {category === "auth" && (
            <button
              type="button"
              data-testid="error-open-models-btn"
              onClick={onOpenSettingsModels}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium underline-offset-2 hover:underline"
              style={{ color: "var(--ink-primary, var(--text-primary))" }}
            >
              <span>前往配置模型</span>
              <ArrowRight className="size-3.5" />
            </button>
          )}

          {(category === "network" || category === "runtime") &&
            onOpenSettingsDeveloper && (
              <button
                type="button"
                data-testid="error-open-diagnostics-btn"
                onClick={onOpenSettingsDeveloper}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium underline-offset-2 hover:underline"
                style={{ color: "var(--ink-secondary, var(--text-secondary))" }}
              >
                <span>打开开发者诊断</span>
                <ArrowRight className="size-3.5" />
              </button>
            )}
        </div>
      </div>
    </div>
  );
}

interface UserMessageItemProps {
  sessionId: string;
  uploads?: CoworkSession["uploads"];
  message: NavisUIMessage;
  isTurnActive: boolean;
  sessionTree?: SessionTreeSnapshot;
  diagnosticAttachment?: DiagnosticContextAttachment;
  onEditAndResend: (message: NavisUIMessage, newText: string) => void;
  onNavigateBranch?: (targetEntryId: string) => void;
  onForkFromNode?: (fromEntryId: string) => void;
}

export const UserMessageItem = memo(function UserMessageItem({
  sessionId,
  uploads,
  message,
  isTurnActive,
  sessionTree,
  diagnosticAttachment,
  onEditAndResend,
  onNavigateBranch,
  onForkFromNode,
}: UserMessageItemProps) {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const rawText = useMemo(() => extractMessageText(message), [message]);
  const [editDraft, setEditDraft] = useState(rawText);

  const diagnosticSnapshotPath = useMemo(() => {
    if (diagnosticAttachment) return diagnosticAttachment.snapshotFilePath;
    const fromMeta = (message.metadata?.attachments ?? []).find((a) =>
      isDiagnosticSnapshotAttachmentPath(a),
    );
    if (fromMeta) return fromMeta;
    const fromParts = message.parts
      .filter((p) => p.type === "file")
      .map((p) => p.filename ?? "")
      .find((name) => isDiagnosticSnapshotAttachmentPath(name));
    return fromParts ?? null;
  }, [diagnosticAttachment, message]);

  const displayText = useMemo(
    () =>
      diagnosticSnapshotPath ? stripDiagnosticBoilerplate(rawText) : rawText,
    [diagnosticSnapshotPath, rawText],
  );

  const attachmentItems = useMemo(() => {
    const fileParts = message.parts.filter(
      (p): p is FileUIPart =>
        p.type === "file" &&
        !isDiagnosticSnapshotAttachmentPath(p.filename ?? ""),
    );
    const names = fileParts.length
      ? fileParts.map((part, i) => part.filename ?? `附件-${i + 1}`)
      : (message.metadata?.attachments ?? []).filter(
          (name) => !isDiagnosticSnapshotAttachmentPath(name),
        );
    if (!names.length) return [];
    const uploadMap = new Map(uploads?.map((u) => [u.relativePath, u] as const));
    return names.map((name, i) => {
      const upload = uploadMap.get(name.replace(/^uploads\//, ""));
      return {
        id: `${message.id}-att-${i}`,
        type: "file" as const,
        filename: upload?.name ?? name,
        mediaType: upload?.mimeType || fileParts[i]?.mediaType || "application/octet-stream",
        // Only the registered upload can supply a preview, never a message URL.
        url: "",
        upload,
      };
    });
  }, [message, uploads]);

  const entryId = message.metadata?.timelineEntryId ?? message.id;
  const siblingBranch = useMemo(
    () => resolveTreeSiblingBranches(sessionTree, entryId, "user"),
    [sessionTree, entryId],
  );
  const isSteered = message.id.startsWith("msg-steer");
  const timeLabel = formatClockTime(message.metadata?.timestamp);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(displayText).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const commitEdit = () => {
    const trimmed = editDraft.trim();
    if (!trimmed || isTurnActive) return;
    setEditing(false);
    onEditAndResend(message, trimmed);
  };

  return (
    <Message
      from="user"
      data-cds="UserMessage"
      className="cds-msg-group max-w-[85%] pt-1"
    >
      {diagnosticSnapshotPath && (
        <div className="mb-2 w-full">
          <DiagnosticContextCard
            attachment={diagnosticAttachment}
            sessionId={sessionId}
            snapshotFilePath={diagnosticSnapshotPath}
            fallbackPrompt={rawText}
          />
        </div>
      )}

      <MessageContent className="cds-user-bubble-in rounded-2xl rounded-br-md bg-[var(--bg-user-bubble)] px-4 py-2.5 text-[14.5px] leading-[1.7] text-[var(--ink-primary,var(--text-primary))] select-text">
        {isSteered && (
          <div
            data-testid="steered-message-badge"
            className="mb-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
            style={{
              backgroundColor: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            <CornerDownRight className="size-3" />
            <span>实时引导</span>
          </div>
        )}

        {editing ? (
          <div className="min-w-[260px] space-y-2">
            <textarea
              data-testid="user-edit-textarea"
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              rows={3}
              className="w-full rounded-lg border px-2.5 py-1.5 text-[13.5px] leading-relaxed outline-none select-text"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-machined)",
                color: "var(--ink-primary, var(--text-primary))",
              }}
            />
            <div className="flex justify-end gap-1.5 text-[12px]">
              <button
                type="button"
                data-testid="user-edit-cancel-btn"
                onClick={() => {
                  setEditing(false);
                  setEditDraft(displayText);
                }}
                className="cds-ghost-btn rounded-md px-2.5 py-1"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="user-edit-save-btn"
                disabled={!editDraft.trim() || isTurnActive}
                onClick={commitEdit}
                className="navis-accent-btn rounded-md px-2.5 py-1 font-medium disabled:opacity-40"
              >
                保存并创建新分支
              </button>
            </div>
          </div>
        ) : (
          <div className="whitespace-pre-wrap">{displayText}</div>
        )}

        {attachmentItems.length > 0 && (
          <Attachments variant="inline" className={cn("gap-1.5", displayText && "mt-2")}>
            {attachmentItems.map((att) => att.upload && imageMimeType(att.upload.name) ? (
              <AttachmentImagePreview
                key={`${att.id}-${att.upload.id}`}
                sessionId={sessionId}
                file={att.upload}
              />
            ) : (
              <Attachment
                key={att.id}
                data={att}
                className="border-transparent bg-[var(--bg-elevated)] text-[var(--ink-secondary,var(--text-secondary))]"
              >
                <AttachmentPreview />
                <AttachmentInfo />
              </Attachment>
            ))}
          </Attachments>
        )}
      </MessageContent>

      <div
        className="cds-msg-actions mt-1 flex flex-wrap items-center justify-end gap-1 text-[11.5px]"
        style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
      >
        {siblingBranch && (
          <TreeBranchNavigator
            info={siblingBranch}
            disabled={isTurnActive}
            testId="user-branch-nav"
            onNavigateBranch={onNavigateBranch}
          />
        )}
        {timeLabel && <span className="px-1 text-[11px]">{timeLabel}</span>}
        <button
          type="button"
          onClick={handleCopy}
          className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px]"
        >
          {copied ? (
            <>
              <Check className="size-3" style={{ color: "var(--success)" }} />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="size-3" />
              <span>复制</span>
            </>
          )}
        </button>
        {!editing && (
          <button
            type="button"
            data-testid="user-edit-btn"
            disabled={isTurnActive}
            onClick={() => {
              setEditDraft(displayText);
              setEditing(true);
            }}
            className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] disabled:opacity-40"
          >
            <Pencil className="size-3" />
            <span>编辑</span>
          </button>
        )}
        {onForkFromNode && (
          <button
            type="button"
            data-testid="user-fork-btn"
            disabled={isTurnActive}
            onClick={() => onForkFromNode(entryId)}
            className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] disabled:opacity-40"
            title="从此消息分叉为独立新会话"
          >
            <GitFork className="size-3" />
            <span>分叉</span>
          </button>
        )}
      </div>
    </Message>
  );
});

const EFFORT_PILL_OPTIONS: ReadonlyArray<{
  id: ThinkingEffortLevel;
  label: string;
}> = [
  { id: "min", label: "极简" },
  { id: "low", label: "低" },
  { id: "med", label: "中" },
  { id: "high", label: "高" },
  { id: "max", label: "极限" },
];

interface AssistantMessageItemProps {
  sessionId: string;
  pairedUserMessageId?: string;
  message: NavisUIMessage;
  isTurnActive: boolean;
  isLastMessage: boolean;
  isWaitingDialog: boolean;
  sessionApprovals: readonly PendingApproval[];
  sessionTree?: SessionTreeSnapshot;
  profiles?: readonly ModelProfile[];
  onRegenerate: (
    pairedUserMessageId: string,
    assistantMessage: NavisUIMessage,
    override?: RegenerateOverrideOptions,
  ) => void;
  onNavigateBranch?: (targetEntryId: string) => void;
  onForkFromNode?: (fromEntryId: string) => void;
  onOpenTree?: () => void;
  onCompactAndRetry?: () => void;
  onOpenSettingsModels: () => void;
  onOpenSettingsDeveloper?: () => void;
  onOpenArtifact: (relativePath: string) => void;
}

export const AssistantMessageItem = memo(function AssistantMessageItem({
  sessionId,
  pairedUserMessageId,
  message,
  isTurnActive,
  isLastMessage,
  isWaitingDialog,
  sessionApprovals,
  sessionTree,
  profiles: profilesProp,
  onRegenerate,
  onNavigateBranch,
  onForkFromNode,
  onOpenTree,
  onCompactAndRetry,
  onOpenSettingsModels,
  onOpenSettingsDeveloper,
  onOpenArtifact,
}: AssistantMessageItemProps) {
  const storeProfiles = useAppStore((s) => s.profiles);
  const configuredProfiles = useMemo(
    () => getConfiguredProfiles([...(profilesProp ?? storeProfiles)]),
    [profilesProp, storeProfiles],
  );

  const [copiedMode, setCopiedMode] = useState<"md" | "plain" | null>(null);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [pickedEffort, setPickedEffort] = useState<ThinkingEffortLevel>("high");
  const isMessageStreaming = isTurnActive && isLastMessage;
  const branchKey = pairedUserMessageId ?? message.id;
  const assistantEntryId = message.metadata?.timelineEntryId ?? message.id;

  const siblingBranch = useMemo(
    () =>
      resolveTreeSiblingBranches(sessionTree, assistantEntryId, "assistant") ??
      resolveTreeSiblingBranches(sessionTree, branchKey, "assistant"),
    [sessionTree, assistantEntryId, branchKey],
  );

  const entries = useMemo(
    () =>
      uiMessageToTurnEntries(
        message,
        isMessageStreaming,
        isLastMessage || sessionApprovals.length > 0
          ? sessionApprovals
          : undefined,
        sessionId,
      ),
    [message, isMessageStreaming, isLastMessage, sessionApprovals, sessionId],
  );

  const blocks = useMemo(
    () => partitionAssistantEntries(entries, isMessageStreaming),
    [entries, isMessageStreaming],
  );

  const latestAssistantBlockId = useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].kind === "assistant_text") {
        return (
          blocks[i] as Extract<AssistantRenderBlock, { kind: "assistant_text" }>
        ).entry.id;
      }
    }
    return null;
  }, [blocks]);

  const sources = useMemo(
    () =>
      message.parts.filter(
        (p) => p.type === "source-url" || p.type === "source-document",
      ),
    [message.parts],
  );

  const artifacts = useMemo(
    () => extractArtifactsFromMessage(message),
    [message],
  );

  const meta = message.metadata;
  const fullMarkdownText = useMemo(() => extractMessageText(message), [message]);

  const handleCopyMarkdown = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedMode("md");
    setTimeout(() => setCopiedMode(null), 1500);
  };

  const handleCopyPlainText = () => {
    const plain = stripMarkdownToPlainText(fullMarkdownText);
    void navigator.clipboard?.writeText(plain).catch(() => undefined);
    setCopiedMode("plain");
    setTimeout(() => setCopiedMode(null), 1500);
  };

  const summaryParts: string[] = [];
  if (meta?.durationMs !== undefined) {
    summaryParts.push(`${(meta.durationMs / 1000).toFixed(1)} 秒`);
  }
  const inTok = formatCompactTokens(meta?.inputTokens);
  const outTok = formatCompactTokens(meta?.outputTokens);
  if (inTok || outTok) {
    summaryParts.push(`↑${inTok || "0"} ↓${outTok || "0"}`);
  }
  if (meta?.model) {
    summaryParts.push(meta.model);
  }
  const clock = formatClockTime(meta?.timestamp);
  if (clock) {
    summaryParts.push(clock);
  }

  const tooltipParts: string[] = [];
  if (meta?.durationMs !== undefined) {
    tooltipParts.push(`耗时 ${(meta.durationMs / 1000).toFixed(1)} 秒`);
  }
  if (meta?.costUsd !== undefined && meta.costUsd > 0) {
    tooltipParts.push(`估算费用约 $${meta.costUsd.toFixed(4)}`);
  }
  if (meta?.inputTokens || meta?.outputTokens) {
    tooltipParts.push(
      `输入 ${meta.inputTokens ?? 0} / 输出 ${meta.outputTokens ?? 0}`,
    );
  }
  if (meta?.reasoningTokens) {
    tooltipParts.push(`推理 ${meta.reasoningTokens}`);
  }
  if (meta?.cacheReadTokens) {
    tooltipParts.push(`缓存命中 ${meta.cacheReadTokens}`);
  }

  const lastBlock = blocks[blocks.length - 1];
  const showTurnErrorFooter =
    Boolean(meta?.isError) &&
    lastBlock?.kind !== "assistant_text" &&
    lastBlock?.kind !== "error";

  const forkNodeId = siblingBranch?.node.id ?? assistantEntryId;

  return (
    <Message from="assistant" className={cn("w-full max-w-full")}>
      <div className="space-y-4">
        {blocks.map((block, bIdx) => {
          if (block.kind === "work_group") {
            const isGroupLastBlock =
              isLastMessage && bIdx === blocks.length - 1;
            return (
              <TurnStatusGroup
                key={block.id}
                blockId={block.id}
                sessionId={sessionId}
                entries={block.entries}
                isTurnRunning={isTurnActive}
                isLastBlock={isGroupLastBlock}
                pendingProseAfter={block.pendingProseAfter}
                isWaitingDialog={isGroupLastBlock && isWaitingDialog}
              />
            );
          }

          if (block.kind === "assistant_text") {
            const isActionBarTarget = block.entry.id === latestAssistantBlockId;
            const streaming = Boolean(block.entry.streaming);
            const pendingFold = Boolean(block.pendingFold);
            const isCompletedAnswer = isActionBarTarget && !isMessageStreaming;

            return (
              <div
                key={block.entry.id}
                data-cds="AssistantMessage"
                data-pending-fold={pendingFold ? "true" : undefined}
                className="cds-msg-group cds-message-fade-up navis-response-font py-0.5"
              >
                <MarkdownView
                  content={block.entry.text}
                  streaming={streaming}
                  className={
                    !isCompletedAnswer && !block.entry.text.trim().includes("\n")
                      ? "navis-progress-note"
                      : undefined
                  }
                />

                {isActionBarTarget && sources.length > 0 && (
                  <Sources className="mt-3 mb-1 text-[var(--ink-secondary,var(--text-secondary))]">
                    <SourcesTrigger
                      count={sources.length}
                      className="cds-ghost-btn rounded-lg px-2 py-1 text-[11.5px]"
                    >
                      <span className="font-medium">
                        引用了 {sources.length} 个来源
                      </span>
                    </SourcesTrigger>
                    <SourcesContent className="mt-2 pl-1">
                      {sources.map((src, sIdx) =>
                        src.type === "source-url" ? (
                          <Source
                            key={`${src.sourceId}-${sIdx}`}
                            href={src.url}
                            title={src.title || src.url}
                            onClick={(e) => {
                              e.preventDefault();
                              void getNavisApi().window.openExternal({
                                url: src.url,
                              });
                            }}
                            className="text-[12px] text-[var(--accent)] hover:underline"
                          />
                        ) : (
                          <div
                            key={`${src.sourceId}-${sIdx}`}
                            className="flex items-center gap-2 text-[12px]"
                            style={{
                              color:
                                "var(--ink-secondary, var(--text-secondary))",
                            }}
                          >
                            <FileText className="size-3.5 shrink-0" />
                            <span>
                              {src.title || src.filename || "参考文档"}
                            </span>
                          </div>
                        ),
                      )}
                    </SourcesContent>
                  </Sources>
                )}

                {isCompletedAnswer && (
                  <div
                    data-cds="MessageActions"
                    data-testid="message-actions"
                    data-always-visible={isLastMessage ? "true" : "false"}
                    className="cds-msg-actions mt-2 flex flex-wrap items-center justify-between gap-2 pl-1 text-[11.5px]"
                    style={{
                      color: "var(--ink-tertiary, var(--text-muted))",
                    }}
                  >
                    <div className="relative flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleCopyMarkdown(block.entry.text)}
                        className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px]"
                        title="复制 Markdown 原文"
                      >
                        {copiedMode === "md" ? (
                          <>
                            <Check
                              className="size-3"
                              style={{ color: "var(--success)" }}
                            />
                            <span>已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="size-3" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={handleCopyPlainText}
                        className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px]"
                        title="复制纯文本（去除 Markdown 格式）"
                      >
                        {copiedMode === "plain" ? (
                          <>
                            <Check
                              className="size-3"
                              style={{ color: "var(--success)" }}
                            />
                            <span>已复制纯文本</span>
                          </>
                        ) : (
                          <>
                            <FileText className="size-3" />
                            <span>纯文本</span>
                          </>
                        )}
                      </button>

                      {/* Regenerate split control with temporary model/effort picker */}
                      <div className="relative inline-flex items-center">
                        <button
                          type="button"
                          data-testid="assistant-regenerate-btn"
                          disabled={isTurnActive}
                          onClick={() => onRegenerate(branchKey, message)}
                          className="cds-ghost-btn inline-flex items-center gap-1 rounded-l-md px-2 py-1 text-[11.5px] disabled:opacity-40"
                        >
                          <RotateCcw className="size-3" />
                          <span>重试</span>
                        </button>
                        {configuredProfiles.length > 0 && (
                          <button
                            type="button"
                            data-testid="regenerate-override-trigger"
                            aria-label="切换模型或思考强度重试"
                            title="临时切换模型或思考强度重试（不修改会话默认模型）"
                            disabled={isTurnActive}
                            onClick={() => setOverrideOpen((v) => !v)}
                            className="cds-ghost-btn flex h-6 items-center justify-center rounded-r-md px-1 disabled:opacity-40"
                          >
                            <ChevronDown className="size-3" />
                          </button>
                        )}

                        {overrideOpen && (
                          <div
                            data-testid="regenerate-override-popover"
                            className="cds-popover-panel absolute bottom-full left-0 z-30 mb-1.5 w-64 rounded-xl border p-2"
                            style={{
                              backgroundColor: "var(--bg-popover)",
                              borderColor: "var(--border-machined)",
                              boxShadow: "var(--shadow-popover)",
                            }}
                          >
                            <div
                              className="px-1.5 pb-1.5 text-[11px] font-medium"
                              style={{
                                color:
                                  "var(--ink-secondary, var(--text-secondary))",
                              }}
                            >
                              临时模型 / 思考强度重试
                            </div>
                            <div className="mb-2 flex items-center gap-1 px-1">
                              {EFFORT_PILL_OPTIONS.map((eff) => {
                                const selected = pickedEffort === eff.id;
                                return (
                                  <button
                                    key={eff.id}
                                    type="button"
                                    data-testid={`regen-effort-${eff.id}`}
                                    onClick={() => setPickedEffort(eff.id)}
                                    className="flex-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                                    style={{
                                      backgroundColor: selected
                                        ? "var(--accent-soft)"
                                        : "var(--bg-canvas)",
                                      color: selected
                                        ? "var(--accent)"
                                        : "var(--ink-secondary, var(--text-secondary))",
                                    }}
                                  >
                                    {eff.label}
                                  </button>
                                );
                              })}
                            </div>
                            <div className="max-h-44 space-y-1 overflow-y-auto">
                              {configuredProfiles.map((prof) =>
                                getEnabledModelsForProfile(prof).map((mId) => (
                                  <button
                                    key={`${prof.id}:${mId}`}
                                    type="button"
                                    data-testid={`regen-model-${prof.id}-${mId}`}
                                    onClick={() => {
                                      setOverrideOpen(false);
                                      onRegenerate(branchKey, message, {
                                        profileId: prof.id,
                                        model: mId,
                                        effort: pickedEffort,
                                      });
                                    }}
                                    className="navis-row-hover flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left"
                                  >
                                    <span
                                      className="truncate font-mono text-[11.5px]"
                                      style={{
                                        color:
                                          "var(--ink-primary, var(--text-primary))",
                                      }}
                                    >
                                      {mId}
                                    </span>
                                    <span
                                      className="shrink-0 text-[10px]"
                                      style={{
                                        color:
                                          "var(--ink-tertiary, var(--text-muted))",
                                      }}
                                    >
                                      {getProfileShortName(prof)}
                                    </span>
                                  </button>
                                )),
                              )}
                            </div>
                          </div>
                        )}
                      </div>

                      {onForkFromNode && (
                        <button
                          type="button"
                          data-testid="assistant-fork-btn"
                          disabled={isTurnActive}
                          onClick={() => onForkFromNode(forkNodeId)}
                          className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] disabled:opacity-40"
                          title="从此回复分叉为独立新会话"
                        >
                          <GitFork className="size-3" />
                          <span>分叉</span>
                        </button>
                      )}

                      {siblingBranch && (
                        <TreeBranchNavigator
                          info={siblingBranch}
                          disabled={isTurnActive}
                          testId="assistant-branch-nav"
                          onNavigateBranch={onNavigateBranch}
                        />
                      )}

                      {onOpenTree && (sessionTree?.branchCount ?? 0) > 1 && (
                        <button
                          type="button"
                          data-testid="open-tree-btn"
                          onClick={onOpenTree}
                          className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px]"
                          title="查看会话分支树 (/tree)"
                        >
                          <GitBranch className="size-3" />
                          <span>分支树</span>
                        </button>
                      )}
                    </div>

                    {summaryParts.length > 0 && (
                      <span
                        className="text-[11px] tabular-nums"
                        title={tooltipParts.join(" · ") || undefined}
                        style={{
                          color: "var(--ink-tertiary, var(--text-muted))",
                        }}
                      >
                        {summaryParts.join(" · ")}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          }

          return (
            <StructuredErrorRecoveryCard
              key={block.entry.id}
              entry={block.entry}
              isTurnActive={isTurnActive}
              onRetry={() => onRegenerate(branchKey, message)}
              onCompactAndRetry={onCompactAndRetry}
              onOpenSettingsModels={onOpenSettingsModels}
              onOpenSettingsDeveloper={onOpenSettingsDeveloper}
              onOpenModelOverride={
                configuredProfiles.length > 0
                  ? () => setOverrideOpen(true)
                  : undefined
              }
            />
          );
        })}

        {artifacts && artifacts.outputs.length > 0 && (
          <ArtifactDeliveryGrid
            outputs={artifacts.outputs}
            onOpenArtifact={onOpenArtifact}
          />
        )}

        {showTurnErrorFooter && (
          <div
            className="flex items-center gap-2 pt-1 text-[12px]"
            style={{ color: "var(--sem-danger, var(--danger))" }}
          >
            <AlertCircle className="size-3.5 shrink-0" />
            <span>执行中止</span>
          </div>
        )}
      </div>
    </Message>
  );
});

import type {
  CoworkSession,
  PendingApproval,
  TimelineEntry,
} from "@navis/ipc-contract";
import {
  AlertCircle,
  ArrowRight,
  Check,
  Copy,
  FileOutput,
  FileText,
  Pencil,
  RotateCcw,
} from "lucide-react";
import { memo, useMemo, useState, useSyncExternalStore } from "react";
import type { NavisUIMessage } from "../../lib/chat/navisUIMessage";
import {
  extractMessageText,
  getAssistantBranches,
  setAssistantBranchIndex,
  subscribeBranchStore,
} from "../../lib/chat/sessionChatRegistry";
import {
  extractArtifactsFromMessage,
  uiMessageToTurnEntries,
} from "../../lib/chat/timelineToUIMessages";
import { formatCompactTokens } from "../../lib/modelConfig";
import { classifyTurnNarration } from "../../lib/narrationClassifier";
import { getNavisApi } from "../../lib/navisClient";
import { cn } from "../../lib/utils";
import {
  Artifact,
  ArtifactContent,
  ArtifactDescription,
  ArtifactHeader,
  ArtifactTitle,
} from "../ai-elements/artifact";
import {
  Attachment,
  type AttachmentData,
  AttachmentInfo,
  AttachmentPreview,
  Attachments,
} from "../ai-elements/attachments";
import {
  Message,
  MessageBranch,
  MessageBranchContent,
  MessageBranchNext,
  MessageBranchPage,
  MessageBranchPrevious,
  MessageBranchSelector,
  MessageContent,
} from "../ai-elements/message";
import {
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from "../ai-elements/sources";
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
  for (const entry of entries) {
    if (
      entry.kind === "thinking" ||
      entry.kind === "tool" ||
      entry.kind === "subagent"
    ) {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === "work_group") {
        prev.entries.push(entry);
      } else {
        blocks.push({ kind: "work_group", id: entry.id, entries: [entry] });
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

interface UserMessageItemProps {
  sessionId: string;
  uploads?: CoworkSession["uploads"];
  message: NavisUIMessage;
  isTurnActive: boolean;
  onEditAndResend: (message: NavisUIMessage, newText: string) => void;
}

export const UserMessageItem = memo(function UserMessageItem({
  sessionId,
  uploads,
  message,
  isTurnActive,
  onEditAndResend,
}: UserMessageItemProps) {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const text = useMemo(() => extractMessageText(message), [message]);
  const [editDraft, setEditDraft] = useState(text);

  const attachmentItems = useMemo<AttachmentData[]>(() => {
    const fileParts = message.parts.filter((p) => p.type === "file");
    if (fileParts.length > 0) {
      return fileParts.map((fp, i) => ({
        id: `${message.id}-f-${i}`,
        type: "file" as const,
        filename: fp.filename ?? `附件-${i + 1}`,
        mediaType: fp.mediaType || "application/octet-stream",
        url: fp.url,
      }));
    }
    const metaNames = message.metadata?.attachments ?? [];
    if (metaNames.length === 0) return [];
    const uploadMap = new Map((uploads ?? []).map((u) => [u.name, u] as const));
    return metaNames.map((name, i) => {
      const meta = uploadMap.get(name);
      const rel = meta?.relativePath ?? name;
      return {
        id: `${message.id}-att-${i}`,
        type: "file" as const,
        filename: name,
        mediaType: meta?.mimeType || "application/octet-stream",
        url: `navis-file://${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(rel)}`,
      };
    });
  }, [message, sessionId, uploads]);

  const timeLabel = formatClockTime(message.metadata?.timestamp);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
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
      <MessageContent className="cds-user-bubble-in rounded-2xl rounded-br-md bg-[var(--bg-user-bubble)] px-4 py-2.5 text-[14.5px] leading-[1.7] text-[var(--text-primary)] select-text">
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
                color: "var(--text-primary)",
              }}
            />
            <div className="flex justify-end gap-1.5 text-[12px]">
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setEditDraft(text);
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
                保存并重发
              </button>
            </div>
          </div>
        ) : (
          <div className="whitespace-pre-wrap">{text}</div>
        )}

        {attachmentItems.length > 0 && (
          <Attachments variant="inline" className="mt-2 gap-1.5">
            {attachmentItems.map((att) => (
              <Attachment
                key={att.id}
                data={att}
                className="border-transparent bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
              >
                <AttachmentPreview />
                <AttachmentInfo />
              </Attachment>
            ))}
          </Attachments>
        )}
      </MessageContent>

      <div
        className="cds-msg-actions mt-1 flex items-center justify-end gap-1 text-[11.5px]"
        style={{ color: "var(--text-muted)" }}
      >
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
              setEditDraft(text);
              setEditing(true);
            }}
            className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] disabled:opacity-40"
          >
            <Pencil className="size-3" />
            <span>编辑</span>
          </button>
        )}
      </div>
    </Message>
  );
});

interface AssistantTurnBodyProps {
  sessionId: string;
  message: NavisUIMessage;
  isTurnActive: boolean;
  isLastMessage: boolean;
  isWaitingDialog: boolean;
  sessionApprovals: readonly PendingApproval[];
  hasBranches: boolean;
  onRegenerate: () => void;
  onOpenSettingsModels: () => void;
  onOpenArtifact: (relativePath: string) => void;
}

function AssistantTurnBody({
  sessionId,
  message,
  isTurnActive,
  isLastMessage,
  isWaitingDialog,
  sessionApprovals,
  hasBranches,
  onRegenerate,
  onOpenSettingsModels,
  onOpenArtifact,
}: AssistantTurnBodyProps) {
  const [copiedMode, setCopiedMode] = useState<"md" | "plain" | null>(null);
  const isMessageStreaming = isTurnActive && isLastMessage;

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
        return (blocks[i] as Extract<AssistantRenderBlock, { kind: "assistant_text" }>)
          .entry.id;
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

  return (
    <div className="space-y-4">
      {blocks.map((block, bIdx) => {
        if (block.kind === "work_group") {
          const isGroupLastBlock = isLastMessage && bIdx === blocks.length - 1;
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
          // A tool call closes the text part while the turn is still running.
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
                <Sources className="mt-3 mb-1 text-[var(--text-secondary)]">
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
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <FileText className="size-3.5 shrink-0" />
                          <span>{src.title || src.filename || "参考文档"}</span>
                        </div>
                      ),
                    )}
                  </SourcesContent>
                </Sources>
              )}

              {isActionBarTarget &&
                artifacts &&
                artifacts.outputs.length > 0 && (
                  <Artifact className="mt-3 border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-none">
                    <ArtifactHeader className="border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2">
                      <div className="flex items-center gap-2">
                        <FileOutput
                          className="size-3.5"
                          style={{ color: "var(--accent)" }}
                        />
                        <ArtifactTitle className="text-[12.5px] text-[var(--text-primary)]">
                          输出产物（{artifacts.outputs.length}）
                        </ArtifactTitle>
                      </div>
                      <ArtifactDescription className="text-[11px]">
                        点击查看详情与预览
                      </ArtifactDescription>
                    </ArtifactHeader>
                    <ArtifactContent className="space-y-1 p-2">
                      {artifacts.outputs.slice(0, 6).map((item) => (
                        <button
                          key={item.relativePath}
                          type="button"
                          onClick={() => onOpenArtifact(item.relativePath)}
                          className="navis-row-hover flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px]"
                          style={{ color: "var(--text-primary)" }}
                        >
                          <span className="truncate font-mono">
                            {item.relativePath}
                          </span>
                          <span
                            className="shrink-0 text-[11px]"
                            style={{ color: "var(--accent)" }}
                          >
                            打开预览
                          </span>
                        </button>
                      ))}
                    </ArtifactContent>
                  </Artifact>
                )}

              {isCompletedAnswer && (
                <div
                  data-cds="MessageActions"
                  data-testid="message-actions"
                  data-always-visible={isLastMessage ? "true" : "false"}
                  className="cds-msg-actions mt-2 flex flex-wrap items-center justify-between gap-2 pl-1 text-[11.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  <div className="flex items-center gap-1">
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
                    <button
                      type="button"
                      disabled={isTurnActive}
                      onClick={onRegenerate}
                      className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] disabled:opacity-40"
                    >
                      <RotateCcw className="size-3" />
                      <span>重试</span>
                    </button>

                    {hasBranches && (
                      <MessageBranchSelector className="ml-1">
                        <MessageBranchPrevious className="size-6" />
                        <MessageBranchPage className="px-1 text-[11px]" />
                        <MessageBranchNext className="size-6" />
                      </MessageBranchSelector>
                    )}
                  </div>

                  {summaryParts.length > 0 && (
                    <span
                      className="text-[11px]"
                      title={tooltipParts.join(" · ") || undefined}
                      style={{ color: "var(--text-muted)" }}
                    >
                      {summaryParts.join(" · ")}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        }

        const isModelHint =
          block.entry.message.includes("模型") ||
          block.entry.message.includes("密钥");
        return (
          <div
            key={block.entry.id}
            className="cds-reveal-in flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-[13px] select-text"
            style={{
              boxShadow: "inset 0 0 0 1px rgba(224, 108, 101, 0.32)",
              backgroundColor: "var(--danger-soft)",
              color: "var(--danger)",
            }}
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <div>
                {block.entry.code ? `[${block.entry.code}] ` : ""}
                {block.entry.message}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {!isTurnActive && (
                  <button
                    type="button"
                    onClick={onRegenerate}
                    className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[12px] font-medium"
                    style={{
                      borderColor: "var(--border-machined)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <RotateCcw className="size-3" />
                    <span>重试</span>
                  </button>
                )}
                {isModelHint && (
                  <button
                    type="button"
                    onClick={onOpenSettingsModels}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium underline-offset-2 hover:underline"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <span>前往配置模型</span>
                    <ArrowRight className="size-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}

      {showTurnErrorFooter && (
        <div
          className="flex items-center gap-2 pt-1 text-[12px]"
          style={{ color: "var(--danger)" }}
        >
          <AlertCircle className="size-3.5 shrink-0" />
          <span>执行中止</span>
        </div>
      )}
    </div>
  );
}

interface AssistantMessageItemProps {
  sessionId: string;
  pairedUserMessageId?: string;
  message: NavisUIMessage;
  isTurnActive: boolean;
  isLastMessage: boolean;
  isWaitingDialog: boolean;
  sessionApprovals: readonly PendingApproval[];
  onRegenerate: (
    pairedUserMessageId: string,
    assistantMessage: NavisUIMessage,
  ) => void;
  onOpenSettingsModels: () => void;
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
  onRegenerate,
  onOpenSettingsModels,
  onOpenArtifact,
}: AssistantMessageItemProps) {
  const branchTick = useSyncExternalStore(
    subscribeBranchStore,
    () =>
      getAssistantBranches(
        sessionId,
        pairedUserMessageId ?? message.id,
        message,
      ).activeIndex,
    () => 0,
  );

  const branchKey = pairedUserMessageId ?? message.id;
  const { branches, activeIndex } = getAssistantBranches(
    sessionId,
    branchKey,
    message,
  );
  const effectiveIndex = Math.max(0, Math.min(branchTick, branches.length - 1));
  const hasBranches = branches.length > 1;

  if (!hasBranches) {
    return (
      <Message from="assistant" className={cn("w-full max-w-full")}>
        <AssistantTurnBody
          sessionId={sessionId}
          message={message}
          isTurnActive={isTurnActive}
          isLastMessage={isLastMessage}
          isWaitingDialog={isWaitingDialog}
          sessionApprovals={sessionApprovals}
          hasBranches={false}
          onRegenerate={() => onRegenerate(branchKey, message)}
          onOpenSettingsModels={onOpenSettingsModels}
          onOpenArtifact={onOpenArtifact}
        />
      </Message>
    );
  }

  return (
    <Message from="assistant" className="w-full max-w-full">
      <MessageBranch
        key={`${branchKey}-br-${branches.length}`}
        defaultBranch={activeIndex}
        onBranchChange={(idx) =>
          setAssistantBranchIndex(sessionId, branchKey, idx)
        }
      >
        <MessageBranchContent>
          {branches.map((branchMsg, idx) =>
            idx === effectiveIndex ? (
              <AssistantTurnBody
                key={branchMsg.id}
                sessionId={sessionId}
                message={branchMsg}
                isTurnActive={isTurnActive && idx === branches.length - 1}
                isLastMessage={isLastMessage}
                isWaitingDialog={isWaitingDialog}
                sessionApprovals={sessionApprovals}
                hasBranches
                onRegenerate={() => onRegenerate(branchKey, branchMsg)}
                onOpenSettingsModels={onOpenSettingsModels}
                onOpenArtifact={onOpenArtifact}
              />
            ) : (
              <div
                key={branchMsg.id}
                data-branch-placeholder={idx}
                aria-hidden="true"
              />
            ),
          )}
        </MessageBranchContent>
      </MessageBranch>
    </Message>
  );
});

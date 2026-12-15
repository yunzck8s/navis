import type { TimelineEntry } from "@navis/ipc-contract";
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  BarChart3,
  CalendarClock,
  Check,
  Copy,
  FileText,
  FlaskConical,
  FolderTree,
  GitCompare,
  Paperclip,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Upload,
} from "lucide-react";
import {
  type DragEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getTimeGreeting } from "../lib/modelConfig";
import { classifyTurnNarration } from "../lib/narrationClassifier";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { ApprovalCard, ElicitationCard } from "./ApprovalCard";
import { ComposerCard } from "./ComposerCard";
import { MarkdownView } from "./MarkdownView";
import { NavisLogo } from "./NavisLogo";
import {
  PendingTurnStatus,
  TurnStatusGroup,
  type WorkEntry,
} from "./TurnStatus";

const SUGGESTION_SETS = [
  [
    {
      icon: ShieldCheck,
      label: "以只读模式审计当前工作区的安全边界与依赖风险",
      prompt:
        "请以只读方式审计当前挂载的项目目录，梳理整体架构、潜在安全风险与优化建议，并附上文件路径说明。",
    },
    {
      icon: FileText,
      label: "解析报错日志并输出结构化复盘报告",
      prompt:
        "请分析我上传的日志文件，梳理异常时间线与根因，并在 outputs/ 中输出一份结构化复盘报告。",
    },
    {
      icon: BarChart3,
      label: "清洗整理 CSV / JSON 数据并汇总关键指标",
      prompt:
        "请分析上传的 CSV/JSON 数据，清洗异常记录并汇总关键指标，生成整理后的表格输出至 outputs/。",
    },
    {
      icon: FolderTree,
      label: "优先只读诊断服务与集群异常，给出可验证修复方案",
      prompt:
        "请优先执行只读诊断，排查当前服务或集群的异常现象并给出可验证的修复方案。",
    },
  ],
  [
    {
      icon: CalendarClock,
      label: "创建一个每日早间系统健康巡检定时任务",
      prompt:
        "帮我设计一个定时任务方案：每天早上只读检查关键服务与用量账本，发现异常时整理摘要。",
    },
    {
      icon: GitCompare,
      label: "对比近期分支改动并生成代码审校清单",
      prompt:
        "请以只读方式对比工作区近期改动，聚焦并发边界、错误处理与回归风险输出审校清单。",
    },
    {
      icon: FlaskConical,
      label: "检查核心模块并补充边界测试用例",
      prompt:
        "请阅读当前项目核心模块代码与现有测试，补充边界条件测试并运行验证。",
    },
    {
      icon: Sparkles,
      label: "沉淀当前团队规范为可复用的 Cowork 技能包",
      prompt:
        "请结合当前目录结构与规范，在 outputs/ 中起草一份可复用的 Cowork 技能包设计方案。",
    },
  ],
];

type DoneMeta = Extract<TimelineEntry, { kind: "turn_done" }>;

type RenderBlock =
  | { kind: "user"; entry: Extract<TimelineEntry, { kind: "user" }> }
  | {
      kind: "work_group";
      id: string;
      entries: WorkEntry[];
      pendingProseAfter?: boolean;
    }
  | {
      kind: "assistant_text";
      entry: Extract<TimelineEntry, { kind: "text" }>;
      doneMeta?: DoneMeta;
      retryPrompt?: string;
      pendingFold?: boolean;
    }
  | { kind: "error"; entry: Extract<TimelineEntry, { kind: "error" }> }
  | { kind: "turn_error"; entry: DoneMeta };

function buildRenderBlocks(
  timeline: TimelineEntry[],
  isTurnRunning: boolean,
): RenderBlock[] {
  type TimelineSlice =
    | { kind: "user"; entry: Extract<TimelineEntry, { kind: "user" }> }
    | { kind: "turn"; entries: TimelineEntry[]; endsWithDone: boolean };

  const slices: TimelineSlice[] = [];
  let curTurn: TimelineEntry[] = [];
  const flushTurn = (endsWithDone = false) => {
    if (curTurn.length === 0) return;
    const ended =
      endsWithDone ||
      curTurn.some((e) => e.kind === "turn_done" || e.kind === "error");
    slices.push({ kind: "turn", entries: curTurn, endsWithDone: ended });
    curTurn = [];
  };

  for (const entry of timeline) {
    if (entry.kind === "user") {
      flushTurn();
      slices.push({ kind: "user", entry });
    } else if (entry.kind === "turn_done") {
      curTurn.push(entry);
      flushTurn(true);
    } else {
      curTurn.push(entry);
    }
  }
  flushTurn();

  const blocks: RenderBlock[] = [];
  let lastUserText: string | undefined;

  for (let sIdx = 0; sIdx < slices.length; sIdx++) {
    const slice = slices[sIdx];
    if (slice.kind === "user") {
      lastUserText = slice.entry.text;
      blocks.push({ kind: "user", entry: slice.entry });
      continue;
    }

    const isLastSlice = sIdx === slices.length - 1;
    const turnIsStreaming = isTurnRunning && isLastSlice && !slice.endsWithDone;
    const { foldableIds, pendingIds } = classifyTurnNarration(slice.entries, {
      isStreaming: turnIsStreaming,
      earlyShown: true,
    });

    for (const entry of slice.entries) {
      if (entry.kind === "session_init") {
        continue;
      }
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
        const pendingFold = turnIsStreaming && pendingIds.has(entry.id);
        const prev = blocks[blocks.length - 1];
        if (pendingFold && prev && prev.kind === "work_group") {
          prev.pendingProseAfter = true;
        }
        blocks.push({
          kind: "assistant_text",
          entry,
          retryPrompt: lastUserText,
          pendingFold,
        });
        continue;
      }
      if (entry.kind === "turn_done") {
        const prev = blocks[blocks.length - 1];
        if (prev && prev.kind === "assistant_text") {
          prev.doneMeta = entry;
        } else if (entry.isError) {
          blocks.push({ kind: "turn_error", entry });
        }
        continue;
      }
      if (entry.kind === "error") {
        blocks.push({ kind: "error", entry });
      }
    }
  }

  return blocks;
}

function UserMessageRow({
  entry,
}: {
  entry: Extract<TimelineEntry, { kind: "user" }>;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(entry.text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div data-cds="UserMessage" className="cds-msg-group flex flex-col items-end pt-1">
      <div
        className="cds-user-bubble-in max-w-[85%] rounded-2xl rounded-br-md px-4 py-2.5 text-[14.5px] leading-[1.7] select-text"
        style={{
          backgroundColor: "var(--bg-user-bubble)",
          color: "var(--text-primary)",
        }}
      >
        <div className="whitespace-pre-wrap">{entry.text}</div>
        {entry.attachments && entry.attachments.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {entry.attachments.map((att) => (
              <span
                key={att}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px]"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--text-secondary)",
                }}
              >
                <Paperclip className="size-3" />
                <span>{att}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      <div
        className="cds-msg-actions mt-1 flex items-center gap-1 text-[11.5px]"
        style={{ color: "var(--text-muted)" }}
      >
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
      </div>
    </div>
  );
}

function AssistantMessageRow({
  text,
  streaming,
  pendingFold,
  isLatest,
  doneMeta,
  onRetry,
  canRetry,
}: {
  text: string;
  streaming?: boolean;
  pendingFold?: boolean;
  isLatest: boolean;
  doneMeta?: DoneMeta;
  onRetry?: () => void;
  canRetry: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<"up" | "down" | null>(null);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const tooltipParts: string[] = [];
  if (doneMeta?.durationMs !== undefined) {
    tooltipParts.push(`耗时 ${(doneMeta.durationMs / 1000).toFixed(1)} 秒`);
  }
  if (doneMeta?.costUsd !== undefined && doneMeta.costUsd > 0) {
    tooltipParts.push(`估算费用约 $${doneMeta.costUsd.toFixed(4)}`);
  }
  if (doneMeta?.inputTokens || doneMeta?.outputTokens) {
    tooltipParts.push(
      `Tokens ${(doneMeta.inputTokens ?? 0) + (doneMeta.outputTokens ?? 0)}`,
    );
  }

  return (
    <div
      data-cds="AssistantMessage"
      data-pending-fold={pendingFold ? "true" : undefined}
      className="cds-msg-group cds-message-fade-up navis-response-font py-0.5"
    >
      <MarkdownView content={text} streaming={streaming} />
      {!(streaming || pendingFold) && (
        <div
          data-cds="MessageActions"
          data-testid="message-actions"
          data-always-visible={isLatest ? "true" : "false"}
          className="cds-msg-actions mt-2 flex flex-wrap items-center justify-between gap-2 pl-1 text-[11.5px]"
          style={{ color: "var(--text-muted)" }}
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleCopy}
              className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px]"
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
            {onRetry && (
              <button
                type="button"
                disabled={!canRetry}
                onClick={onRetry}
                className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] disabled:opacity-40"
              >
                <RotateCcw className="size-3" />
                <span>重试</span>
              </button>
            )}
            <button
              type="button"
              aria-label="有帮助"
              data-active={feedback === "up" ? "true" : undefined}
              onClick={() => setFeedback((f) => (f === "up" ? null : "up"))}
              className="cds-ghost-btn inline-flex items-center rounded-md px-1.5 py-1"
            >
              <ThumbsUp className="size-3" />
            </button>
            <button
              type="button"
              aria-label="需改进"
              data-active={feedback === "down" ? "true" : undefined}
              onClick={() => setFeedback((f) => (f === "down" ? null : "down"))}
              className="cds-ghost-btn inline-flex items-center rounded-md px-1.5 py-1"
            >
              <ThumbsDown className="size-3" />
            </button>
          </div>
          {doneMeta?.durationMs !== undefined && (
            <span
              className="text-[11px]"
              title={tooltipParts.join(" · ") || undefined}
              style={{ color: "var(--text-muted)" }}
            >
              {(doneMeta.durationMs / 1000).toFixed(1)} 秒
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function CoworkWorkspace() {
  const activeSession = useAppStore((s) => s.activeSession);
  const pendingApprovals = useAppStore((s) => s.pendingApprovals);
  const pendingDialogs = useAppStore((s) => s.pendingDialogs);

  const sendMessage = useAppStore((s) => s.sendMessage);
  const uploadFiles = useAppStore((s) => s.uploadFiles);
  const decideApproval = useAppStore((s) => s.decideApproval);
  const answerDialog = useAppStore((s) => s.answerDialog);
  const openSettings = useAppStore((s) => s.openSettings);
  const displayName = useAppStore((s) => s.appSettings.displayName);
  const autoScrollOnSend = useAppStore((s) => s.appSettings.autoScrollOnSend);

  const [draft, setDraft] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [suggestionSetIdx, setSuggestionSetIdx] = useState(0);
  const [hoveredPrompt, setHoveredPrompt] = useState<string | null>(null);
  const [arriveKey, setArriveKey] = useState(0);
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const composerSlotRef = useRef<HTMLDivElement | null>(null);
  const prevTopRef = useRef<number | null>(null);
  const prevEmptyRef = useRef<boolean | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const greeting = useMemo(() => {
    const base = getTimeGreeting();
    const trimmed = displayName?.trim();
    return trimmed ? `${trimmed}，${base}` : base;
  }, [displayName]);

  const sessionApprovals = pendingApprovals.filter(
    (a) => !activeSession || a.sessionId === activeSession.id,
  );
  const sessionDialogs = pendingDialogs.filter(
    (d) => !activeSession || d.sessionId === activeSession.id,
  );

  const isRunning = activeSession?.status === "running";
  const timeline = activeSession?.timeline ?? [];
  const showEmptyState = timeline.length === 0;
  const renderBlocks = useMemo(
    () => buildRenderBlocks(timeline, isRunning),
    [timeline, isRunning],
  );
  const latestAssistantBlockId = useMemo(() => {
    for (let i = renderBlocks.length - 1; i >= 0; i--) {
      const b = renderBlocks[i];
      if (b.kind === "assistant_text") return b.entry.id;
    }
    return null;
  }, [renderBlocks]);

  const lastEntry = timeline[timeline.length - 1];
  const lastEntryLength =
    lastEntry && "text" in lastEntry ? lastEntry.text.length : 0;

  const lastBlock = renderBlocks[renderBlocks.length - 1];
  const hasBlockingPrompt =
    sessionApprovals.length > 0 || sessionDialogs.length > 0;
  const lastTextStreaming =
    lastBlock?.kind === "assistant_text" &&
    Boolean(lastBlock.entry.streaming || lastBlock.pendingFold);
  const showPendingThinking =
    isRunning &&
    !hasBlockingPrompt &&
    lastBlock?.kind !== "work_group" &&
    !lastTextStreaming &&
    Boolean(lastBlock);

  // Capture Composer Y position before React commits layout switch
  if (prevEmptyRef.current !== showEmptyState && composerSlotRef.current) {
    prevTopRef.current = composerSlotRef.current.getBoundingClientRect().top;
  }

  // Real FLIP Glide on single persistent ComposerCard node (empty <-> docked)
  useLayoutEffect(() => {
    const prevEmpty = prevEmptyRef.current;
    prevEmptyRef.current = showEmptyState;
    const el = composerSlotRef.current;
    const prevTop = prevTopRef.current;
    prevTopRef.current = null;

    if (prevEmpty === null || prevEmpty === showEmptyState || !el || prevTop === null) {
      return;
    }
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduced || typeof el.animate !== "function") {
      return;
    }

    const nextTop = el.getBoundingClientRect().top;
    const dy = prevTop - nextTop;
    if (Math.abs(dy) > 4) {
      el.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0px)" }],
        {
          duration: 300,
          easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        },
      );
    }
  }, [showEmptyState]);

  // Auto-scroll smoothly when new timeline entries arrive or text streams in (respecting user scroll-up)
  useEffect(() => {
    if (showEmptyState || !scrollRef.current || userScrolledUp) return;
    const el = scrollRef.current;
    el.scrollTop = el.scrollHeight;
  }, [timeline.length, lastEntryLength, showEmptyState, userScrolledUp]);

  useEffect(() => {
    setUserScrolledUp(false);
  }, [activeSession?.id]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const handleSend = () => {
    const text = draft.trim();
    if (!text || isRunning) return;
    if (composerSlotRef.current) {
      prevTopRef.current = composerSlotRef.current.getBoundingClientRect().top;
    }
    setDraft("");
    setHoveredPrompt(null);
    setUserScrolledUp(false);
    const attachmentNames = activeSession?.uploads.map((u) => u.relativePath);
    void sendMessage(text, attachmentNames).then(() => {
      if (!autoScrollOnSend) return;
      setTimeout(() => {
        const el = scrollRef.current;
        if (!el) return;
        if (typeof el.scrollTo === "function") {
          el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
        } else {
          el.scrollTop = el.scrollHeight;
        }
      }, 40);
    });
  };

  const handleRetryPrompt = (promptText: string) => {
    if (!promptText.trim() || isRunning) return;
    setUserScrolledUp(false);
    void sendMessage(promptText);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const paths: string[] = [];
    for (const file of Array.from(e.dataTransfer.files)) {
      const fWithPath = file as File & { path?: string };
      if (fWithPath.path) {
        paths.push(fWithPath.path);
      }
    }
    if (paths.length > 0) {
      void uploadFiles(paths);
    }
  };

  const handleSelectSuggestion = (prompt: string) => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    setHoveredPrompt(null);
    setDraft(prompt);
    requestAnimationFrame(() => composerInputRef.current?.focus());
  };

  const activeSuggestions =
    SUGGESTION_SETS[suggestionSetIdx % SUGGESTION_SETS.length];

  // Single persistent ComposerCard element (moved visually via FLIP, never unmounted)
  const persistentComposer = (
    <div
      ref={composerSlotRef}
      className={cn(
        "w-full",
        showEmptyState
          ? "max-w-[720px]"
          : "mx-auto max-w-[var(--navis-chat-max-w,760px)]",
      )}
    >
      <ComposerCard
        draft={draft}
        onDraftChange={setDraft}
        onSend={handleSend}
        dragOver={dragOver}
        centered={showEmptyState}
        placeholderOverride={draft ? undefined : hoveredPrompt ?? undefined}
        textareaRef={composerInputRef}
      />
    </div>
  );

  return (
    <main
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      style={{ backgroundColor: "var(--bg-canvas)" }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={handleDrop}
    >
      {showEmptyState ? (
        /* Claude Desktop–style Centered Empty Stage (Cowork Only) */
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-12"
          data-testid="cowork-empty-stage"
        >
          <div className="flex w-full max-w-[720px] flex-col items-center">
            <div className="cds-greeting-in flex flex-col items-center">
              <NavisLogo size="lg" className="mb-4" />
              <h1
                data-testid="empty-greeting"
                className="mb-2 text-center text-[26px] font-semibold tracking-tight"
                style={{ color: "var(--text-primary)" }}
              >
                {greeting}
              </h1>
              <p
                className="mb-6 text-center text-[13px]"
                style={{ color: "var(--text-secondary)" }}
              >
                挂载安全工作目录，在本地 Micro-VM 沙箱中完成代码审校、日志诊断与报告输出
              </p>
            </div>

            {/* Live HITL / Dialogs if emitted before first message */}
            {(sessionApprovals.length > 0 || sessionDialogs.length > 0) && (
              <div className="cds-approval-promote mb-4 w-full space-y-3">
                {sessionApprovals.map((approval) => (
                  <ApprovalCard
                    key={approval.id}
                    approval={approval}
                    onDecide={(id, decision, reason) =>
                      void decideApproval(id, decision, reason)
                    }
                  />
                ))}
                {sessionDialogs.map((dialog) => (
                  <ElicitationCard
                    key={dialog.id}
                    dialog={dialog}
                    onAnswer={(id, answer) => void answerDialog(id, answer)}
                  />
                ))}
              </div>
            )}

            {/* Persistent Composer Card (Centered) */}
            {persistentComposer}

            {/* Claude Desktop Borderless Editorial Suggestions List (ZERO white divider lines) */}
            <div
              data-testid="cowork-suggestions"
              className="mt-5 w-full max-w-[700px]"
            >
              <div className="mb-1.5 flex items-center justify-between px-2.5">
                <span
                  className="text-[11.5px] font-medium"
                  style={{ color: "var(--text-muted)" }}
                >
                  为你推荐
                </span>
                <button
                  type="button"
                  data-testid="shuffle-suggestions-btn"
                  onClick={() => {
                    setSuggestionSetIdx((i) => i + 1);
                    setArriveKey((k) => k + 1);
                  }}
                  className="cds-ghost-btn rounded-md px-2 py-0.5 text-[11.5px]"
                >
                  换一组
                </button>
              </div>

              <ul
                key={arriveKey}
                className={cn("space-y-0.5", arriveKey > 0 && "cds-arrive")}
              >
                {activeSuggestions.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.label}>
                      <button
                        type="button"
                        onMouseEnter={() => {
                          if (hoverTimerRef.current) {
                            clearTimeout(hoverTimerRef.current);
                          }
                          hoverTimerRef.current = setTimeout(() => {
                            if (!draft.trim()) {
                              setHoveredPrompt(item.prompt);
                            }
                          }, 240);
                        }}
                        onMouseLeave={() => {
                          if (hoverTimerRef.current) {
                            clearTimeout(hoverTimerRef.current);
                          }
                          setHoveredPrompt(null);
                        }}
                        onClick={() => handleSelectSuggestion(item.prompt)}
                        className="cds-ghost-btn group flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2.5 text-left"
                      >
                        <span className="flex min-w-0 items-center gap-3">
                          <span
                            className="flex size-7 shrink-0 items-center justify-center rounded-lg"
                            style={{
                              backgroundColor: "var(--bg-hover)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            <Icon className="size-3.5" />
                          </span>
                          <span
                            className="truncate text-[13px]"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {item.label}
                          </span>
                        </span>
                        <ArrowRight
                          className="size-3.5 shrink-0 -translate-x-1 opacity-0 transition-all duration-150 group-hover:translate-x-0 group-hover:opacity-100"
                          style={{ color: "var(--text-muted)" }}
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>
      ) : (
        /* Active Conversation Stage */
        <>
          <div
            ref={scrollRef}
            onScroll={() => {
              const el = scrollRef.current;
              if (!el) return;
              const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
              setUserScrolledUp(dist > 120);
            }}
            className="min-h-0 flex-1 overflow-y-auto px-6 pt-3 pb-10"
            data-testid="cowork-timeline"
          >
            <div className="mx-auto max-w-[var(--navis-chat-max-w,760px)] space-y-5">
              {renderBlocks.map((block, blockIdx) => {
                switch (block.kind) {
                  case "user":
                    return (
                      <UserMessageRow
                        key={block.entry.id}
                        entry={block.entry}
                      />
                    );

                  case "work_group":
                    return (
                      <TurnStatusGroup
                        key={block.id}
                        blockId={block.id}
                        sessionId={activeSession?.id ?? ""}
                        entries={block.entries}
                        isTurnRunning={isRunning}
                        isLastBlock={blockIdx === renderBlocks.length - 1}
                        pendingProseAfter={block.pendingProseAfter}
                      />
                    );

                  case "assistant_text":
                    return (
                      <AssistantMessageRow
                        key={block.entry.id}
                        text={block.entry.text}
                        streaming={block.entry.streaming}
                        pendingFold={block.pendingFold}
                        isLatest={block.entry.id === latestAssistantBlockId}
                        doneMeta={block.doneMeta}
                        canRetry={!isRunning && Boolean(block.retryPrompt)}
                        onRetry={
                          block.retryPrompt
                            ? () => handleRetryPrompt(block.retryPrompt!)
                            : undefined
                        }
                      />
                    );

                  case "turn_error":
                    return (
                      <div
                        key={block.entry.id}
                        className="flex items-center gap-2 pt-1 text-[12px]"
                        style={{ color: "var(--danger)" }}
                      >
                        <AlertCircle className="size-3.5 shrink-0" />
                        <span>执行中止</span>
                      </div>
                    );

                  case "error": {
                    const isModelHint =
                      block.entry.message.includes("模型") ||
                      block.entry.message.includes("密钥") ||
                      block.entry.message.includes("订阅");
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
                          {isModelHint && (
                            <button
                              type="button"
                              onClick={() => openSettings("models")}
                              className="mt-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium underline-offset-2 hover:underline"
                              style={{ color: "var(--text-primary)" }}
                            >
                              <span>前往配置模型</span>
                              <ArrowRight className="size-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  }
                }
              })}

              {showPendingThinking && (
                <PendingTurnStatus
                  startedAt={
                    lastBlock?.kind === "user"
                      ? lastBlock.entry.timestamp
                      : undefined
                  }
                />
              )}
            </div>
          </div>

          {/* Floating Scroll-to-Bottom Pill */}
          {userScrolledUp && (
            <div className="pointer-events-none flex justify-center pb-1">
              <button
                type="button"
                data-testid="scroll-to-bottom-btn"
                onClick={() => {
                  setUserScrolledUp(false);
                  const el = scrollRef.current;
                  if (!el) return;
                  if (typeof el.scrollTo === "function") {
                    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                  } else {
                    el.scrollTop = el.scrollHeight;
                  }
                }}
                className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[12px] font-medium backdrop-blur-md transition-transform hover:scale-[1.02]"
                style={{
                  backgroundColor: "var(--bg-popover)",
                  borderColor: "var(--border-machined)",
                  color: "var(--text-primary)",
                  boxShadow: "var(--shadow-popover)",
                }}
              >
                <ArrowDown className="size-3.5" />
                <span>回到底部</span>
              </button>
            </div>
          )}

          {/* Bottom Docked Tray: Inline HITL Approval/Elicitation + Persistent Composer */}
          <div className="navis-composer-mask shrink-0 px-6 pt-3 pb-5">
            <div className="mx-auto flex w-full max-w-[var(--navis-chat-max-w,760px)] flex-col gap-3">
              {sessionApprovals.length > 0 && (
                <div className="cds-approval-promote max-h-[42vh] space-y-2.5 overflow-y-auto">
                  {sessionApprovals.map((approval, idx) => (
                    <ApprovalCard
                      key={approval.id}
                      approval={approval}
                      isPrimary={idx === 0}
                      onDecide={(id, decision, reason) =>
                        void decideApproval(id, decision, reason)
                      }
                    />
                  ))}
                </div>
              )}

              {sessionDialogs.length > 0 && (
                <div className="cds-approval-promote max-h-[42vh] space-y-2.5 overflow-y-auto">
                  {sessionDialogs.map((dialog) => (
                    <ElicitationCard
                      key={dialog.id}
                      dialog={dialog}
                      onAnswer={(id, answer) => void answerDialog(id, answer)}
                    />
                  ))}
                </div>
              )}

              {persistentComposer}
            </div>
          </div>
        </>
      )}

      {/* Claude Desktop–style Drag-Over Overlay with Ring Glow & Rising Icon */}
      {dragOver && (
        <div
          className="cds-drop-ring-in pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-[22px] border border-dashed"
          style={{
            borderColor: "var(--accent)",
            backgroundColor: "color-mix(in srgb, var(--accent) 8%, var(--bg-canvas) 88%)",
            boxShadow:
              "inset 0 0 0 1px var(--accent), inset 0 0 26px -2px color-mix(in srgb, var(--accent) 26%, transparent)",
          }}
        >
          <div className="cds-drop-icon-rise flex flex-col items-center gap-2">
            <div
              className="flex size-10 items-center justify-center rounded-xl text-white"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Upload className="size-4" />
            </div>
            <span
              className="rounded-xl px-4 py-1.5 text-[13px] font-medium"
              style={{
                backgroundColor: "var(--bg-elevated)",
                color: "var(--text-primary)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              松开即可上传文件到当前任务
            </span>
          </div>
        </div>
      )}
    </main>
  );
}

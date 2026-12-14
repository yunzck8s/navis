import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  CalendarClock,
  Check,
  ChevronRight,
  Copy,
  FileText,
  FlaskConical,
  FolderTree,
  GitCompare,
  Paperclip,
  ShieldCheck,
  Sparkles,
  Upload,
} from "lucide-react";
import type { TimelineEntry } from "@navis/ipc-contract";
import { formatToolAction, getTimeGreeting } from "../lib/modelConfig";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { ApprovalCard, ElicitationCard } from "./ApprovalCard";
import { ComposerCard } from "./ComposerCard";
import { MarkdownView } from "./MarkdownView";
import { NavisLogo } from "./NavisLogo";
import {
  ParallelSubagentGroup,
  SubagentTreeCard,
  type SubagentTimelineEntry,
} from "./SubagentTreeCard";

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

function ThinkingCapsule({
  entry,
}: {
  entry: Extract<TimelineEntry, { kind: "thinking" }>;
}) {
  const [expanded, setExpanded] = useState(Boolean(entry.streaming));

  useEffect(() => {
    if (entry.streaming) {
      setExpanded(true);
    }
  }, [entry.streaming]);

  return (
    <div className="my-1">
      <button
        type="button"
        data-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px]"
        style={{
          boxShadow: "inset 0 0 0 1px var(--border-hairline)",
          color: "var(--text-secondary)",
        }}
      >
        <Sparkles
          className={cn("size-3", entry.streaming && "animate-pulse")}
          style={{ color: "var(--accent)" }}
        />
        <span className={cn(entry.streaming && "cds-shimmer-text font-medium")}>
          {entry.streaming
            ? "正在思考…"
            : expanded
              ? "已思考 · 收起推理过程"
              : "已思考 · 展开推理过程"}
        </span>
        <ChevronRight className="cds-chevron-right size-3 opacity-70" />
      </button>

      {entry.text && (
        <div className="cds-accordion" data-expanded={expanded}>
          <div>
            <div
              className="mt-2 border-l-[1.5px] pl-3.5 text-[12.5px] leading-relaxed whitespace-pre-wrap select-text"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-muted)",
              }}
            >
              {entry.text}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ToolTimelineStep({
  entry,
  hasNextTool,
}: {
  entry: Extract<TimelineEntry, { kind: "tool" }>;
  hasNextTool: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { label, detail } = formatToolAction(entry.toolName, entry.input);

  const dotColor =
    entry.status === "running"
      ? "var(--accent)"
      : entry.status === "awaiting_approval"
        ? "var(--warning)"
        : entry.status === "error" || entry.status === "denied"
          ? "var(--danger)"
          : "var(--success)";

  const statusText =
    entry.status === "running"
      ? "执行中"
      : entry.status === "awaiting_approval"
        ? "等待审批"
        : entry.status === "denied"
          ? "已拒绝"
          : entry.status === "error"
            ? "失败"
            : "完成";

  return (
    <div className="relative flex gap-3">
      {/* Vertical micro-timeline rail */}
      <div className="flex w-4 shrink-0 flex-col items-center">
        <span className="relative mt-[7px] flex size-2.5 shrink-0 items-center justify-center">
          {entry.status === "running" && (
            <span
              className="cds-working-halo absolute inset-0 rounded-full"
              style={{ backgroundColor: dotColor }}
            />
          )}
          <span
            className="size-2 rounded-full"
            style={{ backgroundColor: dotColor }}
          />
        </span>
        {hasNextTool && (
          <span
            className="mt-1 w-[1.5px] flex-1"
            style={{ backgroundColor: "var(--border-hairline)" }}
          />
        )}
      </div>

      {/* Step body */}
      <div className={cn("min-w-0 flex-1", hasNextTool ? "pb-3" : "pb-1")}>
        <button
          type="button"
          data-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="navis-row-hover flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[12.5px]"
        >
          <span
            className={cn(
              "shrink-0 font-medium",
              entry.status === "running" && "cds-shimmer-text",
            )}
            style={
              entry.status === "running"
                ? undefined
                : { color: "var(--text-primary)" }
            }
          >
            {label}
          </span>
          {detail && (
            <span
              className="min-w-0 flex-1 truncate font-mono text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              {detail}
            </span>
          )}
          <span
            className="ml-auto shrink-0 text-[11px]"
            style={{ color: dotColor }}
          >
            {statusText}
          </span>
          <ChevronRight
            className="cds-chevron-right size-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
        </button>

        <div className="cds-accordion" data-expanded={expanded}>
          <div>
            <div
              className="mt-1.5 space-y-2 rounded-xl p-3 font-mono text-[11.5px] select-text"
              style={{
                backgroundColor: "var(--bg-code)",
                boxShadow: "inset 0 0 0 1px var(--border-hairline)",
              }}
            >
              <div>
                <div
                  className="mb-1 font-sans text-[10.5px] font-medium"
                  style={{ color: "var(--text-muted)" }}
                >
                  输入参数
                </div>
                <pre
                  className="max-h-44 overflow-auto whitespace-pre-wrap"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {JSON.stringify(entry.input, null, 2)}
                </pre>
              </div>
              {entry.output !== undefined && (
                <div
                  className="border-t pt-2"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <div
                    className="mb-1 font-sans text-[10.5px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    返回结果
                  </div>
                  <pre
                    className="max-h-56 overflow-auto whitespace-pre-wrap"
                    style={{
                      color: entry.isError
                        ? "var(--danger)"
                        : "var(--text-secondary)",
                    }}
                  >
                    {entry.output}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function AssistantMessageRow({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="cds-msg-group cds-message-fade-up py-0.5">
      <MarkdownView content={text} />
      <div
        className="cds-msg-actions mt-1.5 flex items-center gap-1 text-[11.5px]"
        style={{ color: "var(--text-muted)" }}
      >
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
      </div>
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

  const [draft, setDraft] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [suggestionSetIdx, setSuggestionSetIdx] = useState(0);
  const [hoveredPrompt, setHoveredPrompt] = useState<string | null>(null);
  const [arriveKey, setArriveKey] = useState(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const composerSlotRef = useRef<HTMLDivElement | null>(null);
  const prevTopRef = useRef<number | null>(null);
  const prevEmptyRef = useRef<boolean | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const greeting = useMemo(() => getTimeGreeting(), []);

  const sessionApprovals = pendingApprovals.filter(
    (a) => !activeSession || a.sessionId === activeSession.id,
  );
  const sessionDialogs = pendingDialogs.filter(
    (d) => !activeSession || d.sessionId === activeSession.id,
  );

  const isRunning = activeSession?.status === "running";
  const timeline = activeSession?.timeline ?? [];
  const showEmptyState = timeline.length === 0;

  const lastEntry = timeline[timeline.length - 1];
  const lastEntryLength =
    lastEntry && "text" in lastEntry ? lastEntry.text.length : 0;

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

  // Auto-scroll smoothly when new timeline entries arrive or text streams in
  useEffect(() => {
    if (showEmptyState || !scrollRef.current) return;
    const el = scrollRef.current;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 180;
    if (nearBottom || lastEntryLength === 0) {
      el.scrollTop = el.scrollHeight;
    }
  }, [timeline.length, lastEntryLength, showEmptyState]);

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
    const attachmentNames = activeSession?.uploads.map((u) => u.relativePath);
    void sendMessage(text, attachmentNames).then(() => {
      setTimeout(() => {
        scrollRef.current?.scrollTo({
          top: scrollRef.current.scrollHeight,
          behavior: "smooth",
        });
      }, 40);
    });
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
      className={cn("w-full", showEmptyState ? "max-w-[720px]" : "mx-auto max-w-[760px]")}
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
            className="min-h-0 flex-1 overflow-y-auto px-6 pt-3 pb-8"
            data-testid="cowork-timeline"
          >
            <div className="mx-auto max-w-[760px] space-y-5">
              {timeline.map((entry, idx) => {
                switch (entry.kind) {
                  case "user":
                    return (
                      <div key={entry.id} className="flex justify-end pt-1">
                        <div
                          className="cds-user-bubble-in max-w-[82%] rounded-2xl rounded-br-md px-4 py-2.5 text-[14.5px] leading-[1.7] select-text"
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
                      </div>
                    );

                  case "session_init":
                    return (
                      <div
                        key={entry.id}
                        className="flex items-center gap-2 text-[11.5px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span>{entry.harness === "claude" ? "Claude" : "Codex"}</span>
                        <span>·</span>
                        <span className="font-mono">{entry.model || "默认模型"}</span>
                        <span>·</span>
                        <span
                          style={{
                            color:
                              entry.mcpStatus === "connected"
                                ? "var(--success)"
                                : "var(--text-muted)",
                          }}
                        >
                          {entry.mcpStatus === "connected"
                            ? "MCP 已连接"
                            : entry.mcpStatus === "standby"
                              ? "MCP 待机"
                              : entry.mcpStatus === "error"
                                ? "MCP 连接异常"
                                : "MCP 未连接"}
                        </span>
                      </div>
                    );

                  case "thinking":
                    return <ThinkingCapsule key={entry.id} entry={entry} />;

                  case "text":
                    return <AssistantMessageRow key={entry.id} text={entry.text} />;

                  case "tool": {
                    const nextEntry = timeline[idx + 1];
                    const hasNextTool = nextEntry?.kind === "tool";
                    return (
                      <ToolTimelineStep
                        key={entry.id}
                        entry={entry}
                        hasNextTool={hasNextTool}
                      />
                    );
                  }

                  case "subagent": {
                    if (idx > 0 && timeline[idx - 1]?.kind === "subagent") {
                      return null;
                    }
                    const group: SubagentTimelineEntry[] = [entry];
                    let j = idx + 1;
                    while (j < timeline.length && timeline[j]?.kind === "subagent") {
                      group.push(timeline[j] as SubagentTimelineEntry);
                      j++;
                    }
                    if (group.length > 1) {
                      return (
                        <ParallelSubagentGroup
                          key={`pg-${entry.id}`}
                          entries={group}
                        />
                      );
                    }
                    return <SubagentTreeCard key={entry.id} entry={entry} />;
                  }

                  case "turn_done":
                    return (
                      <div
                        key={entry.id}
                        className="flex items-center gap-2 pt-1 text-[11.5px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span>
                          {entry.isError ? "执行中止" : "已完成"}
                        </span>
                        {entry.durationMs !== undefined && (
                          <span>· {(entry.durationMs / 1000).toFixed(1)} 秒</span>
                        )}
                        {entry.costUsd !== undefined && entry.costUsd > 0 && (
                          <span>· 约 ${entry.costUsd.toFixed(4)}</span>
                        )}
                      </div>
                    );

                  case "error": {
                    const isModelHint =
                      entry.message.includes("模型") ||
                      entry.message.includes("密钥") ||
                      entry.message.includes("订阅");
                    return (
                      <div
                        key={entry.id}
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
                            {entry.code ? `[${entry.code}] ` : ""}
                            {entry.message}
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
            </div>
          </div>

          {/* Bottom Docked Tray: Inline HITL Approval/Elicitation + Persistent Composer */}
          <div className="navis-composer-mask shrink-0 px-6 pt-3 pb-5">
            <div className="mx-auto flex w-full max-w-[760px] flex-col gap-3">
              {sessionApprovals.length > 0 && (
                <div className="cds-approval-promote max-h-[42vh] space-y-2.5 overflow-y-auto">
                  {sessionApprovals.map((approval) => (
                    <ApprovalCard
                      key={approval.id}
                      approval={approval}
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

import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Paperclip,
  Sparkles,
} from "lucide-react";
import type { TimelineEntry } from "@navis/ipc-contract";
import { formatToolAction, getTimeGreeting } from "../lib/modelConfig";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { ApprovalCard, ElicitationCard } from "./ApprovalCard";
import { ComposerCard } from "./ComposerCard";
import { MarkdownView } from "./MarkdownView";
import { NavisLogo } from "./NavisLogo";

const SUGGESTION_PILLS = [
  {
    label: "分析报错日志",
    prompt:
      "请分析我上传的日志文件，梳理异常时间线与根因，并在 outputs/ 中输出一份结构化复盘报告。",
  },
  {
    label: "只读审计项目",
    prompt:
      "请以只读方式审计当前挂载的项目目录，梳理整体架构、潜在风险与优化建议，并附上文件路径说明。",
  },
  {
    label: "整理数据表格",
    prompt:
      "请分析上传的 CSV/JSON 数据，清洗异常记录并汇总关键指标，生成整理后的表格输出至 outputs/。",
  },
  {
    label: "排查服务异常",
    prompt:
      "请优先执行只读诊断，排查当前服务或集群的异常现象并给出可验证的修复方案。",
  },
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
        onClick={() => setExpanded((v) => !v)}
        className="navis-row-hover inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px]"
        style={{
          borderColor: "var(--border-subtle)",
          color: "var(--text-secondary)",
        }}
      >
        <Sparkles
          className={cn("size-3", entry.streaming && "animate-pulse")}
          style={{ color: "var(--accent)" }}
        />
        <span>
          {entry.streaming
            ? "正在思考…"
            : expanded
              ? "已思考 · 收起推理过程"
              : "已思考 · 展开推理过程"}
        </span>
        {expanded ? (
          <ChevronDown className="size-3 opacity-70" />
        ) : (
          <ChevronRight className="size-3 opacity-70" />
        )}
      </button>

      {expanded && entry.text && (
        <div
          className="mt-2 border-l-[1.5px] pl-3.5 text-[12.5px] leading-relaxed whitespace-pre-wrap select-text"
          style={{
            borderColor: "var(--border-default)",
            color: "var(--text-muted)",
          }}
        >
          {entry.text}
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
        <span
          className={cn(
            "mt-[7px] size-2 shrink-0 rounded-full",
            entry.status === "running" && "animate-pulse",
          )}
          style={{ backgroundColor: dotColor }}
        />
        {hasNextTool && (
          <span
            className="mt-1 w-[1.5px] flex-1"
            style={{ backgroundColor: "var(--border-default)" }}
          />
        )}
      </div>

      {/* Step body */}
      <div className={cn("min-w-0 flex-1", hasNextTool ? "pb-3" : "pb-1")}>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="navis-row-hover flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[12.5px]"
        >
          <span
            className="shrink-0 font-medium"
            style={{ color: "var(--text-primary)" }}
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
          {expanded ? (
            <ChevronDown
              className="size-3.5 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
          ) : (
            <ChevronRight
              className="size-3.5 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
          )}
        </button>

        {expanded && (
          <div
            className="mt-1.5 space-y-2 rounded-xl border p-3 font-mono text-[11.5px] select-text"
            style={{
              backgroundColor: "var(--bg-code)",
              borderColor: "var(--border-subtle)",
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
                style={{ borderColor: "var(--border-subtle)" }}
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
        )}
      </div>
    </div>
  );
}

function SubagentProgressStrip({
  entry,
}: {
  entry: Extract<TimelineEntry, { kind: "subagent" }>;
}) {
  const [expanded, setExpanded] = useState(entry.status === "running");

  const statusLabel =
    entry.status === "running"
      ? "运行中"
      : entry.status === "error"
        ? "异常"
        : "已完成";
  const statusColor =
    entry.status === "running"
      ? "var(--accent)"
      : entry.status === "error"
        ? "var(--danger)"
        : "var(--success)";

  return (
    <div
      className="rounded-xl border px-3.5 py-2.5 text-[12.5px]"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 text-left"
      >
        <GitBranch
          className="size-3.5 shrink-0"
          style={{ color: "var(--accent)" }}
        />
        <span
          className="min-w-0 flex-1 truncate font-medium"
          style={{ color: "var(--text-primary)" }}
        >
          后台子任务 · {entry.title}
        </span>
        <span className="shrink-0 text-[11px]" style={{ color: statusColor }}>
          {statusLabel}
        </span>
        {expanded ? (
          <ChevronDown
            className="size-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
        ) : (
          <ChevronRight
            className="size-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
        )}
      </button>

      {expanded && (
        <div className="mt-2 space-y-1.5 pl-5">
          {entry.progress.length > 0 && (
            <ul
              className="space-y-1 text-[12px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {entry.progress.map((step, idx) => (
                <li key={idx} className="list-disc">
                  {step}
                </li>
              ))}
            </ul>
          )}
          {entry.summary && (
            <div
              className="border-t pt-2 text-[12px] leading-relaxed select-text"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              {entry.summary}
            </div>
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

  const [draft, setDraft] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);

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

  useEffect(() => {
    if (!showEmptyState && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [timeline.length, showEmptyState]);

  const handleSend = () => {
    const text = draft.trim();
    if (!text || isRunning) return;
    setDraft("");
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
    setDraft(prompt);
    requestAnimationFrame(() => composerInputRef.current?.focus());
  };

  return (
    <main
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col",
        dragOver && "ring-2 ring-inset",
      )}
      style={{ backgroundColor: "var(--bg-canvas)" }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {showEmptyState ? (
        /* Claude Desktop–style Centered Empty Stage */
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-14"
          data-testid="cowork-empty-stage"
        >
          <div className="flex w-full max-w-[720px] flex-col items-center">
            <NavisLogo size="lg" className="mb-5" />
            <h1
              data-testid="empty-greeting"
              className="mb-7 text-center text-[26px] font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              {greeting}
            </h1>

            {/* Live HITL / Dialogs if emitted before first message */}
            {(sessionApprovals.length > 0 || sessionDialogs.length > 0) && (
              <div className="mb-4 w-full space-y-3">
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

            {/* Centered Floating Unified Composer */}
            <ComposerCard
              draft={draft}
              onDraftChange={setDraft}
              onSend={handleSend}
              dragOver={dragOver}
              centered
              textareaRef={composerInputRef}
            />

            {/* Single Subtle Row of Suggestion Pills */}
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {SUGGESTION_PILLS.map((pill) => (
                <button
                  key={pill.label}
                  type="button"
                  onClick={() => handleSelectSuggestion(pill.prompt)}
                  className="navis-elevated-hover rounded-full border px-3.5 py-1.5 text-[12.5px] transition-colors"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {pill.label}
                </button>
              ))}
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
                          className="max-w-[82%] rounded-2xl rounded-br-md px-4 py-2.5 text-[14.5px] leading-[1.7] select-text"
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
                    return (
                      <div key={entry.id} className="py-0.5">
                        <MarkdownView content={entry.text} />
                      </div>
                    );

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

                  case "subagent":
                    return (
                      <SubagentProgressStrip key={entry.id} entry={entry} />
                    );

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
                        className="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[13px] select-text"
                        style={{
                          borderColor: "rgba(224, 108, 101, 0.32)",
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

          {/* Bottom Docked Tray: Inline HITL Approval/Elicitation + Floating Composer */}
          <div className="navis-composer-mask shrink-0 px-6 pt-3 pb-5">
            <div className="mx-auto flex w-full max-w-[760px] flex-col gap-3">
              {sessionApprovals.length > 0 && (
                <div className="max-h-[42vh] space-y-2.5 overflow-y-auto">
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
                <div className="max-h-[42vh] space-y-2.5 overflow-y-auto">
                  {sessionDialogs.map((dialog) => (
                    <ElicitationCard
                      key={dialog.id}
                      dialog={dialog}
                      onAnswer={(id, answer) => void answerDialog(id, answer)}
                    />
                  ))}
                </div>
              )}

              <ComposerCard
                draft={draft}
                onDraftChange={setDraft}
                onSend={handleSend}
                dragOver={dragOver}
                textareaRef={composerInputRef}
              />
            </div>
          </div>
        </>
      )}

      {/* Subtle Drag-Over Overlay */}
      {dragOver && (
        <div
          className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed"
          style={{
            borderColor: "var(--accent)",
            backgroundColor: "var(--accent-soft)",
          }}
        >
          <span
            className="rounded-xl px-4 py-2 text-[13.5px] font-medium"
            style={{
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            松开即可上传文件到当前任务
          </span>
        </div>
      )}
    </main>
  );
}

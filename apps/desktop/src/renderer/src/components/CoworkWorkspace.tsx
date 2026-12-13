import { useRef, useState, type DragEvent } from "react";
import {
  Bot,
  Brain,
  CheckCircle2,
  ChevronRight,
  CircleStop,
  FileSpreadsheet,
  FolderPlus,
  GitBranch,
  Loader2,
  Paperclip,
  Send,
  Sparkles,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import type { PermissionMode, TimelineEntry } from "@navis/ipc-contract";
import { ApprovalCard, ElicitationCard } from "./ApprovalCard";
import { MarkdownView } from "./MarkdownView";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";

const QUICK_STARTS = [
  {
    title: "Incident Postmortem Report",
    subtitle: "Analyze uploaded logs and draft a structured .md / .docx report in outputs/",
    prompt:
      "Inspect the files in uploads/ and generate a concise incident postmortem report with root cause, timeline, and action items in outputs/postmortem.md.",
    icon: FileSpreadsheet,
  },
  {
    title: "Audit Mounted Repository (RO)",
    subtitle: "Review configuration files safely without modifying source code",
    prompt:
      "Perform a read-only architecture and security audit of the mounted folder and summarize findings with file references.",
    icon: Sparkles,
  },
  {
    title: "Organize & Transform Data",
    subtitle: "Clean CSV/JSON datasets and produce a summary spreadsheet in outputs/",
    prompt:
      "Analyze the uploaded dataset in uploads/, detect anomalies, and export a clean summary table to outputs/summary.csv.",
    icon: Terminal,
  },
  {
    title: "K8s & Host Diagnostics SOP",
    subtitle: "Run structured read-only triage via Navis MCP tools",
    prompt:
      "Use Navis MCP workspace tools to inspect cluster health and summarize any degraded workloads before suggesting changes.",
    icon: Bot,
  },
];

const PERMISSION_MODES: Array<{ id: PermissionMode; label: string; hint: string }> = [
  { id: "ask", label: "Ask", hint: "Approve mutating actions via HITL gate" },
  { id: "auto-edit", label: "Auto-Edit", hint: "Auto-allow file edits in mounted folders" },
  { id: "plan", label: "Plan", hint: "Read-only analysis & planning mode" },
];

function ThinkingBlock({ entry }: { entry: Extract<TimelineEntry, { kind: "thinking" }> }) {
  return (
    <details
      className="group rounded-lg border text-xs"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-surface)",
      }}
      open={entry.streaming}
    >
      <summary
        className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 font-medium"
        style={{ color: "var(--fg-secondary)" }}
      >
        <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
        <Brain
          className={cn("size-3.5", entry.streaming && "animate-pulse")}
          style={{ color: "var(--accent)" }}
        />
        <span>{entry.streaming ? "Thinking…" : "Thought process"}</span>
      </summary>
      <div
        className="border-t px-3 py-2.5 whitespace-pre-wrap italic select-text"
        style={{
          borderColor: "var(--border-subtle)",
          color: "var(--fg-muted)",
        }}
      >
        {entry.text}
      </div>
    </details>
  );
}

function ToolCallBlock({ entry }: { entry: Extract<TimelineEntry, { kind: "tool" }> }) {
  return (
    <details
      className="group rounded-lg border text-xs"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-surface)",
      }}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
        <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
        <Wrench className="size-3.5" style={{ color: "var(--fg-muted)" }} />
        <span className="font-mono font-medium">
          {entry.toolName.replace(/^mcp__navis__/, "navis · ")}
        </span>
        <span
          className="ml-auto flex items-center gap-1 text-[11px]"
          style={{
            color:
              entry.status === "running"
                ? "var(--accent)"
                : entry.status === "error" || entry.status === "denied"
                  ? "var(--danger)"
                  : "var(--success)",
          }}
        >
          {entry.status === "running" && <Loader2 className="size-3 animate-spin" />}
          {entry.status === "done" && <CheckCircle2 className="size-3" />}
          {(entry.status === "error" || entry.status === "denied") && (
            <XCircle className="size-3" />
          )}
          <span>{entry.status}</span>
        </span>
      </summary>
      <div
        className="space-y-2 border-t px-3 py-2.5 font-mono text-[11px] select-text"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div>
          <div className="mb-1 text-[10px] uppercase" style={{ color: "var(--fg-muted)" }}>
            Input
          </div>
          <pre
            className="max-h-44 overflow-auto rounded p-2 whitespace-pre-wrap"
            style={{ backgroundColor: "var(--bg-canvas)" }}
          >
            {JSON.stringify(entry.input, null, 2)}
          </pre>
        </div>
        {entry.output !== undefined && (
          <div>
            <div className="mb-1 text-[10px] uppercase" style={{ color: "var(--fg-muted)" }}>
              Output
            </div>
            <pre
              className="max-h-56 overflow-auto rounded p-2 whitespace-pre-wrap"
              style={{ backgroundColor: "var(--bg-canvas)" }}
            >
              {entry.output}
            </pre>
          </div>
        )}
      </div>
    </details>
  );
}

function SubagentBlock({ entry }: { entry: Extract<TimelineEntry, { kind: "subagent" }> }) {
  return (
    <div
      className="rounded-lg border px-3 py-2.5 text-xs"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-surface)",
      }}
    >
      <div className="flex items-center gap-2">
        <GitBranch className="size-3.5" style={{ color: "var(--accent)" }} />
        <span className="font-semibold">{entry.title}</span>
        <span
          className="ml-auto rounded px-1.5 py-0.5 text-[10px] uppercase"
          style={{
            backgroundColor: "var(--bg-elevated)",
            color:
              entry.status === "running"
                ? "var(--accent)"
                : entry.status === "error"
                  ? "var(--danger)"
                  : "var(--success)",
          }}
        >
          {entry.status}
        </span>
      </div>
      {entry.progress.length > 0 && (
        <ul className="mt-2 space-y-1 pl-5 text-[11px]" style={{ color: "var(--fg-secondary)" }}>
          {entry.progress.map((step, idx) => (
            <li key={idx} className="list-disc">
              {step}
            </li>
          ))}
        </ul>
      )}
      {entry.summary && (
        <div
          className="mt-2 border-t pt-1.5 text-[11px] select-text"
          style={{
            borderColor: "var(--border-subtle)",
            color: "var(--fg-secondary)",
          }}
        >
          {entry.summary}
        </div>
      )}
    </div>
  );
}

export function CoworkWorkspace() {
  const activeSession = useAppStore((s) => s.activeSession);
  const profiles = useAppStore((s) => s.profiles);
  const pendingApprovals = useAppStore((s) => s.pendingApprovals);
  const pendingDialogs = useAppStore((s) => s.pendingDialogs);

  const sendMessage = useAppStore((s) => s.sendMessage);
  const interruptActiveSession = useAppStore((s) => s.interruptActiveSession);
  const setSessionModel = useAppStore((s) => s.setSessionModel);
  const setSessionPermissionMode = useAppStore((s) => s.setSessionPermissionMode);
  const addFolderMount = useAppStore((s) => s.addFolderMount);
  const uploadFiles = useAppStore((s) => s.uploadFiles);
  const decideApproval = useAppStore((s) => s.decideApproval);
  const answerDialog = useAppStore((s) => s.answerDialog);

  const [draft, setDraft] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const sessionApprovals = pendingApprovals.filter(
    (a) => !activeSession || a.sessionId === activeSession.id,
  );
  const sessionDialogs = pendingDialogs.filter(
    (d) => !activeSession || d.sessionId === activeSession.id,
  );

  const isRunning = activeSession?.status === "running";
  const selectedProfileId =
    activeSession?.profileId ?? profiles[0]?.id ?? "claude-subscription";
  const permissionMode = activeSession?.permissionMode ?? "ask";

  const handleSend = async (customPrompt?: string) => {
    const text = (customPrompt ?? draft).trim();
    if (!text || isRunning) return;
    if (!customPrompt) setDraft("");
    const attachmentNames = activeSession?.uploads.map((u) => u.relativePath);
    await sendMessage(text, attachmentNames);
    setTimeout(() => {
      scrollRef.current?.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: "smooth",
      });
    }, 50);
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

  const showEmptyState = !activeSession || activeSession.timeline.length === 0;

  return (
    <main
      className={cn(
        "relative flex min-w-0 flex-1 flex-col",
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
      {/* Timeline or Empty State */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto px-6 py-6"
        data-testid="cowork-timeline"
      >
        <div className="mx-auto max-w-3xl space-y-4">
          {showEmptyState ? (
            <div className="py-10">
              <div className="mb-8 text-center">
                <div
                  className="mx-auto mb-4 flex size-12 items-center justify-center rounded-2xl text-lg font-bold text-white shadow-md"
                  style={{
                    background:
                      "linear-gradient(135deg, #df7d5b 0%, #b85838 100%)",
                  }}
                >
                  N
                </div>
                <h1 className="text-2xl font-semibold tracking-tight">
                  What shall we work on together?
                </h1>
                <p
                  className="mt-2 text-sm"
                  style={{ color: "var(--fg-secondary)" }}
                >
                  Mount local folders with RO / RW / RWD guards, drop files into{" "}
                  <code className="font-mono text-xs">uploads/</code>, and inspect live
                  deliverables in <code className="font-mono text-xs">outputs/</code>.
                </p>
                <div className="mt-4 flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void addFolderMount()}
                    className="flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors hover:opacity-90"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                    }}
                  >
                    <FolderPlus className="size-3.5" style={{ color: "var(--accent)" }} />
                    Mount Workspace Folder
                  </button>
                  <button
                    type="button"
                    onClick={() => void uploadFiles()}
                    className="flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors hover:opacity-90"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                    }}
                  >
                    <Paperclip className="size-3.5" style={{ color: "var(--fg-secondary)" }} />
                    Upload Files
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {QUICK_STARTS.map((card) => {
                  const Icon = card.icon;
                  return (
                    <button
                      key={card.title}
                      type="button"
                      onClick={() => void handleSend(card.prompt)}
                      className="group rounded-xl border p-4 text-left transition-all hover:shadow-sm"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="flex items-center gap-2">
                        <Icon
                          className="size-4"
                          style={{ color: "var(--accent)" }}
                        />
                        <span className="text-[13px] font-semibold">
                          {card.title}
                        </span>
                      </div>
                      <p
                        className="mt-1.5 text-xs leading-relaxed"
                        style={{ color: "var(--fg-secondary)" }}
                      >
                        {card.subtitle}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            activeSession.timeline.map((entry) => {
              switch (entry.kind) {
                case "user":
                  return (
                    <div key={entry.id} className="flex justify-end">
                      <div
                        className="max-w-[82%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed select-text"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          color: "var(--fg-primary)",
                        }}
                      >
                        <div className="whitespace-pre-wrap">{entry.text}</div>
                        {entry.attachments && entry.attachments.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {entry.attachments.map((att) => (
                              <span
                                key={att}
                                className="rounded-md px-2 py-0.5 font-mono text-[11px]"
                                style={{
                                  backgroundColor: "var(--bg-surface)",
                                  color: "var(--fg-secondary)",
                                }}
                              >
                                📎 {att}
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
                      className="flex items-center gap-2 text-[11px]"
                      style={{ color: "var(--fg-muted)" }}
                    >
                      <span className="font-mono uppercase">{entry.harness}</span>
                      <span>·</span>
                      <span>{entry.model || "default"}</span>
                      <span>·</span>
                      <span>
                        Navis MCP:{" "}
                        <span
                          style={{
                            color:
                              entry.mcpStatus === "connected"
                                ? "var(--success)"
                                : "var(--fg-secondary)",
                          }}
                        >
                          {entry.mcpStatus}
                        </span>
                      </span>
                    </div>
                  );
                case "thinking":
                  return <ThinkingBlock key={entry.id} entry={entry} />;
                case "text":
                  return (
                    <div key={entry.id} className="py-1">
                      <MarkdownView content={entry.text} />
                    </div>
                  );
                case "tool":
                  return <ToolCallBlock key={entry.id} entry={entry} />;
                case "subagent":
                  return <SubagentBlock key={entry.id} entry={entry} />;
                case "turn_done":
                  return (
                    <div
                      key={entry.id}
                      className="flex items-center gap-2 pt-1 text-[11px]"
                      style={{ color: "var(--fg-muted)" }}
                    >
                      <span>{entry.isError ? "Completed with error" : "Completed"}</span>
                      {entry.durationMs !== undefined && (
                        <span>· {(entry.durationMs / 1000).toFixed(1)}s</span>
                      )}
                      {entry.costUsd !== undefined && entry.costUsd > 0 && (
                        <span>· ${entry.costUsd.toFixed(4)}</span>
                      )}
                    </div>
                  );
                case "error":
                  return (
                    <div
                      key={entry.id}
                      className="rounded-xl border px-3.5 py-2.5 text-xs select-text"
                      style={{
                        borderColor: "rgba(229, 100, 100, 0.35)",
                        backgroundColor: "rgba(229, 100, 100, 0.08)",
                        color: "var(--danger)",
                      }}
                    >
                      <span className="font-semibold">
                        {entry.code ? `[${entry.code}] ` : "Error: "}
                      </span>
                      {entry.message}
                    </div>
                  );
              }
            })
          )}

          {/* Inline HITL Approval Cards */}
          {sessionApprovals.map((approval) => (
            <ApprovalCard
              key={approval.id}
              approval={approval}
              onDecide={(id, decision, reason) =>
                void decideApproval(id, decision, reason)
              }
            />
          ))}

          {/* Inline Interactive Elicitation Dialog Cards */}
          {sessionDialogs.map((dialog) => (
            <ElicitationCard
              key={dialog.id}
              dialog={dialog}
              onAnswer={(id, answer) => void answerDialog(id, answer)}
            />
          ))}
        </div>
      </div>

      {/* Composer Bar */}
      <div className="shrink-0 px-6 pb-5 pt-2">
        <div
          className="mx-auto max-w-3xl rounded-2xl border p-3 shadow-sm"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: dragOver ? "var(--accent)" : "var(--border-strong)",
          }}
        >
          {activeSession && activeSession.uploads.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {activeSession.uploads.map((u) => (
                <span
                  key={u.id}
                  className="rounded-md border px-2 py-0.5 text-[11px]"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--fg-secondary)",
                  }}
                >
                  📎 {u.name}
                </span>
              ))}
            </div>
          )}

          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            rows={2}
            placeholder="Describe a task for Cowork… (Enter to send, Shift+Enter for newline, or drop files here)"
            data-testid="cowork-composer"
            className="w-full resize-none bg-transparent text-sm outline-none select-text"
            style={{ color: "var(--fg-primary)" }}
          />

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: "var(--border-subtle)" }}>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void uploadFiles()}
                className="flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors hover:bg-black/5 dark:hover:bg-white/10"
                style={{ color: "var(--fg-secondary)" }}
                title="Upload files to session uploads/"
              >
                <Paperclip className="size-3.5" />
                <span>Attach</span>
              </button>

              <select
                value={selectedProfileId}
                onChange={(e) => void setSessionModel(e.target.value)}
                aria-label="Composer model selector"
                className="max-w-[200px] rounded-md border px-2 py-1 text-xs outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--fg-primary)",
                }}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>

              <div
                className="flex items-center rounded-md border p-0.5 text-[11px]"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-canvas)",
                }}
              >
                {PERMISSION_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    title={m.hint}
                    onClick={() => void setSessionPermissionMode(m.id)}
                    className="rounded px-2 py-0.5 font-medium transition-colors"
                    style={
                      permissionMode === m.id
                        ? {
                            backgroundColor: "var(--accent-soft)",
                            color: "var(--accent)",
                          }
                        : { color: "var(--fg-muted)" }
                    }
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {isRunning ? (
              <button
                type="button"
                onClick={() => void interruptActiveSession()}
                className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
                style={{
                  borderColor: "var(--danger)",
                  color: "var(--danger)",
                }}
              >
                <CircleStop className="size-3.5" />
                Interrupt
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={!draft.trim()}
                data-testid="cowork-send-btn"
                className="flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white transition-opacity disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)" }}
              >
                <Send className="size-3.5" />
                Send
              </button>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

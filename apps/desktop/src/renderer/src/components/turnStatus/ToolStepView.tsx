import { Check, Copy, FileCode2, FileText, Terminal as TerminalIcon } from "lucide-react";
import { useState } from "react";
import { formatToolAction } from "../../lib/modelConfig";
import { cn } from "../../lib/utils";
import {
  type StepStatusState,
  useRestoreFocusOnClose,
  type WorkEntry,
} from "./hooks";
import { DisclosureCaret } from "./TurnStatusPrimitives";
import { useExpansionOpen } from "./turnExpansionStore";

function CopyTextButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
      className="cds-ghost-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px]"
      title={label}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      <span>{copied ? "已复制" : label}</span>
    </button>
  );
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export function ToolBody({ entry }: { entry: Extract<WorkEntry, { kind: "tool" }> }) {
  const lowerTool = entry.toolName.toLowerCase();
  const inputObj = asRecord(entry.input);

  // Specialized Bash terminal view
  if (lowerTool === "bash" && inputObj && typeof inputObj.command === "string") {
    const cmd = inputObj.command;
    const cwd = typeof inputObj.cwd === "string" ? inputObj.cwd : undefined;
    return (
      <div
        className="space-y-2 rounded-lg p-2.5 font-mono text-[11.5px] select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          boxShadow: "inset 0 0 0 1px var(--border-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <TerminalIcon className="size-3 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="truncate font-sans text-[10.5px] font-medium" style={{ color: "var(--text-muted)" }}>
              终端命令{cwd ? ` · ${cwd}` : ""}
            </span>
          </div>
          <CopyTextButton text={cmd} label="复制命令" />
        </div>
        <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all" style={{ color: "var(--text-primary)" }}>
          $ {cmd}
        </pre>
        {entry.output !== undefined && (
          <div className="border-t pt-2" style={{ borderColor: "var(--border-hairline)" }}>
            <div className="mb-1 flex items-center justify-between">
              <span className="font-sans text-[10.5px] font-medium" style={{ color: "var(--text-muted)" }}>
                输出
              </span>
              <CopyTextButton text={entry.output} label="复制输出" />
            </div>
            <pre
              className="max-h-56 overflow-auto whitespace-pre-wrap"
              style={{ color: entry.isError ? "var(--danger)" : "var(--text-secondary)" }}
            >
              {entry.output}
            </pre>
          </div>
        )}
      </div>
    );
  }

  // Specialized Edit diff view
  if (
    (lowerTool === "edit" || lowerTool === "edit_file") &&
    inputObj &&
    typeof inputObj.old_string === "string" &&
    typeof inputObj.new_string === "string"
  ) {
    const filePath = typeof inputObj.file_path === "string" ? inputObj.file_path : "";
    const oldLines = inputObj.old_string.split(/\r?\n/);
    const newLines = inputObj.new_string.split(/\r?\n/);
    return (
      <div
        className="space-y-2 rounded-lg p-2.5 font-mono text-[11.5px] select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          boxShadow: "inset 0 0 0 1px var(--border-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FileCode2 className="size-3 shrink-0" style={{ color: "var(--claude)" }} />
            <span className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {filePath || "文件变更"}
            </span>
          </div>
          <CopyTextButton text={inputObj.new_string} label="复制新内容" />
        </div>
        <div className="max-h-52 overflow-auto rounded border p-1.5" style={{ borderColor: "var(--border-hairline)" }}>
          {oldLines.map((line, i) => (
            <div
              key={`old-${i}`}
              className="whitespace-pre-wrap px-1.5 py-0.5"
              style={{ backgroundColor: "var(--diff-del-bg)", color: "var(--danger)" }}
            >
              - {line}
            </div>
          ))}
          {newLines.map((line, i) => (
            <div
              key={`new-${i}`}
              className="whitespace-pre-wrap px-1.5 py-0.5"
              style={{ backgroundColor: "var(--diff-add-bg)", color: "var(--success)" }}
            >
              + {line}
            </div>
          ))}
        </div>
        {entry.output !== undefined && (
          <div className="text-[11px]" style={{ color: entry.isError ? "var(--danger)" : "var(--text-muted)" }}>
            {entry.output}
          </div>
        )}
      </div>
    );
  }

  // Specialized Read / Write / Glob / Grep compact file view
  if (
    (lowerTool === "read" ||
      lowerTool === "write" ||
      lowerTool === "glob" ||
      lowerTool === "grep") &&
    inputObj
  ) {
    const target =
      (typeof inputObj.file_path === "string" && inputObj.file_path) ||
      (typeof inputObj.pattern === "string" && inputObj.pattern) ||
      "";
    const previewBody =
      typeof inputObj.content === "string"
        ? inputObj.content
        : entry.output ?? "";

    return (
      <div
        className="space-y-2 rounded-lg p-2.5 font-mono text-[11.5px] select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          boxShadow: "inset 0 0 0 1px var(--border-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FileText className="size-3 shrink-0" style={{ color: "var(--text-muted)" }} />
            <span className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {target || entry.toolName}
            </span>
          </div>
          {previewBody && <CopyTextButton text={previewBody} />}
        </div>
        {previewBody && (
          <pre
            className="max-h-56 overflow-auto whitespace-pre-wrap border-t pt-2"
            style={{
              borderColor: "var(--border-hairline)",
              color: entry.isError ? "var(--danger)" : "var(--text-secondary)",
            }}
          >
            {previewBody}
          </pre>
        )}
      </div>
    );
  }

  // Default structured JSON input + output
  const inputJson = JSON.stringify(entry.input, null, 2);
  return (
    <div
      className="space-y-2 rounded-lg p-2.5 font-mono text-[11.5px] select-text"
      style={{
        backgroundColor: "var(--bg-code)",
        boxShadow: "inset 0 0 0 1px var(--border-hairline)",
      }}
    >
      <div>
        <div className="mb-1 flex items-center justify-between">
          <span
            className="font-sans text-[10.5px] font-medium"
            style={{ color: "var(--text-muted)" }}
          >
            输入参数
          </span>
          <CopyTextButton text={inputJson} label="复制参数" />
        </div>
        <pre
          className="max-h-44 overflow-auto whitespace-pre-wrap"
          style={{ color: "var(--text-secondary)" }}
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
              style={{ color: "var(--text-muted)" }}
            >
              返回结果
            </span>
            <CopyTextButton text={entry.output} label="复制结果" />
          </div>
          <pre
            className="max-h-56 overflow-auto whitespace-pre-wrap"
            style={{
              color: entry.isError ? "var(--danger)" : "var(--text-secondary)",
            }}
          >
            {entry.output}
          </pre>
        </div>
      )}
    </div>
  );
}

export function resolveToolStepState(
  entry: Extract<WorkEntry, { kind: "tool" }>,
): StepStatusState {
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
      return { text: "等待审批", color: "var(--warning)" };
    case "failed":
      return { text: "失败", color: "var(--danger)" };
    case "denied":
      return { text: "已拒绝", color: "var(--text-muted)" };
    case "stopped":
      return { text: "已中止", color: "var(--text-muted)" };
    case "busy":
    case "done":
      return null;
  }
}

export function ToolStepRow({
  entry,
  sessionId,
}: {
  entry: Extract<WorkEntry, { kind: "tool" }>;
  sessionId: string;
}) {
  const [open, setOpen] = useExpansionOpen(`${sessionId}:step:${entry.id}`);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const rootRef = useRestoreFocusOnClose(open);
  const stepState = resolveToolStepState(entry);
  const { label, detail } = formatToolAction(entry.toolName, entry.input);
  const outcome = getStepOutcomeBadge(stepState);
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
            stepState === "busy" ? undefined : { color: "var(--text-primary)" }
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
        {outcome && (
          <span
            className="ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
            style={{ color: outcome.color }}
          >
            {outcome.text}
          </span>
        )}
        <span
          className={cn(
            "inline-flex shrink-0 items-center",
            !outcome && !detail && "ml-auto",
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
            color: "var(--text-secondary)",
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
              <ToolBody entry={entry} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

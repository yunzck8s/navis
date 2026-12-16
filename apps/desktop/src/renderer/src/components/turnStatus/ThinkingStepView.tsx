import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/utils";
import { Shimmer } from "../ai-elements/shimmer";
import { MarkdownView } from "../MarkdownView";
import {
  extractThinkingSummary,
  formatThoughtDuration,
  type StepStatusState,
  useRestoreFocusOnClose,
  type WorkEntry,
} from "./hooks";
import { DisclosureCaret } from "./TurnStatusPrimitives";
import { useExpansionOpen } from "./turnExpansionStore";

export function ThinkingBody({
  entry,
}: {
  entry: Extract<WorkEntry, { kind: "thinking" }>;
}) {
  const entryDur = formatThoughtDuration(entry.durationMs);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!entry.streaming) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entry.streaming, entry.text]);

  return (
    <div
      data-testid="thinking-block"
      className="text-[12.5px] leading-[1.6]"
      style={{ color: "var(--text-secondary)" }}
    >
      <div
        className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium"
        style={{ color: "var(--text-muted)" }}
      >
        {entry.streaming && (
          <span
            className="inline-block size-1.5 animate-pulse rounded-full"
            style={{ backgroundColor: "var(--claude)" }}
          />
        )}
        {entry.streaming ? (
          <Shimmer as="span" className="text-[11px] font-medium" duration={1.8}>
            思考中
          </Shimmer>
        ) : (
          <span>{entryDur ? `思考过程 · ${entryDur}` : "思考过程"}</span>
        )}
      </div>
      <div
        ref={scrollRef}
        className="max-h-[320px] overflow-y-auto pr-1 select-text"
      >
        <MarkdownView
          content={entry.text}
          streaming={entry.streaming}
          className="text-[12.5px] leading-[1.6] opacity-90"
        />
      </div>
    </div>
  );
}

export function ThinkingStepRow({
  entry,
  sessionId,
}: {
  entry: Extract<WorkEntry, { kind: "thinking" }>;
  sessionId: string;
}) {
  const [open, setOpen] = useExpansionOpen(`${sessionId}:step:${entry.id}`);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const rootRef = useRestoreFocusOnClose(open);
  const stepState: StepStatusState = entry.streaming ? "busy" : "done";
  const summary = extractThinkingSummary(entry.text);
  const title = summary || (entry.streaming ? "思考中" : "思考过程");
  const dur = entry.streaming ? null : formatThoughtDuration(entry.durationMs);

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
            "min-w-0 truncate font-medium",
            entry.streaming && "cds-shimmer-text",
          )}
          style={
            entry.streaming ? undefined : { color: "var(--text-secondary)" }
          }
        >
          {title}
        </span>
        {dur && (
          <span
            className="shrink-0 text-[11.5px] tabular-nums"
            style={{ color: "var(--text-muted)" }}
          >
            {dur}
          </span>
        )}
        <DisclosureCaret open={open} className="ml-auto" />
      </button>

      {(open || hasOpened) && (
        <div
          data-cds-row-panel=""
          data-open={open ? "true" : "false"}
          aria-hidden={!open}
          className="cds-row-panel"
        >
          <div>
            <div className="pt-2">
              <ThinkingBody entry={entry} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function hasSingleLineNoteOnly(text: string, summary: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || summary.endsWith("…")) return false;
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length <= 1;
}

export function NoteStepRow({
  entry,
  sessionId,
}: {
  entry: Extract<WorkEntry, { kind: "text" }>;
  sessionId: string;
}) {
  const [open, setOpen] = useExpansionOpen(`${sessionId}:note:${entry.id}`);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const rootRef = useRestoreFocusOnClose(open);
  const summary = extractThinkingSummary(entry.text);
  if (!summary) return null;

  if (hasSingleLineNoteOnly(entry.text, summary)) {
    return (
      <div
        data-cds="TurnStatusStep"
        data-note="true"
        data-state="done"
        className="min-w-0"
      >
        <div className="cds-row-line gap-2 text-[12.5px]">
          <span
            className="min-w-0 truncate"
            style={{ color: "var(--text-secondary)" }}
          >
            {summary}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      data-cds="TurnStatusStep"
      data-note="true"
      data-state="done"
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
          className="min-w-0 truncate font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          {summary}
        </span>
        <DisclosureCaret open={open} className="ml-auto" />
      </button>

      {(open || hasOpened) && (
        <div
          data-cds-row-panel=""
          data-open={open ? "true" : "false"}
          aria-hidden={!open}
          className="cds-row-panel"
        >
          <div>
            <div className="pt-2">
              <div
                data-testid="note-block"
                className="max-h-[320px] overflow-y-auto pr-1 text-[12.5px] leading-[1.6] select-text"
                style={{ color: "var(--text-secondary)" }}
              >
                <MarkdownView
                  content={entry.text}
                  className="text-[12.5px] leading-[1.6]"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

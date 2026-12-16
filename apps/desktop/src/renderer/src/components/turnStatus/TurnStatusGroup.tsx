import { type ReactNode, useMemo, useState } from "react";
import {
  type FormattedToolAction,
  formatToolAction,
} from "../../lib/modelConfig";
import { cn } from "../../lib/utils";
import {
  ParallelSubagentGroup,
  type SubagentTimelineEntry,
  SubagentTreeCard,
} from "../SubagentTreeCard";
import {
  formatSettledGroupCaption,
  type TurnStatusState,
  useElapsedSeconds,
  useRestoreFocusOnClose,
  useSettledFace,
  useTimedHold,
  useTrailingHold,
  type WorkEntry,
} from "./hooks";
import { NoteStepRow, ThinkingBody, ThinkingStepRow } from "./ThinkingStepView";
import {
  getStepOutcomeBadge,
  resolveToolStepState,
  ToolBody,
  ToolStepRow,
} from "./ToolStepView";
import {
  DisclosureCaret,
  ElapsedCounter,
  RowLabel,
  StatusMark,
} from "./TurnStatusPrimitives";
import { useExpansionOpen } from "./turnExpansionStore";

function StepCard({ items }: { items: Array<{ key: string; node: ReactNode }> }) {
  return (
    <div className="pt-2 pb-1">
      <div className="cds-step-card">
        {items.map((item, idx) => (
          <div
            key={item.key}
            className={cn(
              "min-w-0 px-3 py-2",
              idx > 0 && "cds-step-divider",
            )}
          >
            {item.node}
          </div>
        ))}
      </div>
    </div>
  );
}

function truncateMeta(detail: string, max = 56): string {
  const collapsed = detail.trim().replace(/\s+/g, " ");
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max).trimEnd()}…`;
}

function computeLiveToolMeta(act: FormattedToolAction): string | undefined {
  if (act.fromDescription || !act.detail) return undefined;
  if (
    act.category === "read" ||
    act.category === "write" ||
    act.category === "edit" ||
    act.category === "web_fetch" ||
    act.category === "glob" ||
    act.category === "grep"
  ) {
    return undefined;
  }
  const meta = truncateMeta(act.detail, 56);
  return meta && !act.liveLabel.includes(meta) ? meta : undefined;
}

interface TurnFace {
  state: TurnStatusState;
  label: string;
  meta?: string;
  outcomeWord?: string;
  outcomeTone?: string;
  trailingBadge?: string;
}

export interface TurnStatusGroupProps {
  blockId: string;
  sessionId: string;
  entries: WorkEntry[];
  isTurnRunning: boolean;
  isLastBlock: boolean;
  pendingProseAfter?: boolean;
  isWaitingDialog?: boolean;
}

export function TurnStatusGroup({
  blockId,
  sessionId,
  entries,
  isTurnRunning,
  isLastBlock,
  pendingProseAfter = false,
  isWaitingDialog = false,
}: TurnStatusGroupProps) {
  const scopeKey = `${sessionId}:${blockId}`;
  const [open, setOpen] = useExpansionOpen(scopeKey);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const rootRef = useRestoreFocusOnClose(open);

  const narratingHold = useTimedHold(
    Boolean(pendingProseAfter) && isTurnRunning,
    6000,
  );
  const segmentSettled = !isTurnRunning || (!isLastBlock && !pendingProseAfter);
  const awaitingTool = useMemo(
    () =>
      [...entries]
        .reverse()
        .find(
          (e): e is Extract<WorkEntry, { kind: "tool" }> =>
            e.kind === "tool" && e.status === "awaiting_approval",
        ),
    [entries],
  );
  const hasLiveEntry = entries.some(
    (e) =>
      (e.kind === "thinking" && e.streaming) ||
      (e.kind === "tool" && e.status === "running") ||
      (e.kind === "subagent" && e.status === "running"),
  );
  const hasFailed = entries.some(
    (e) =>
      (e.kind === "tool" && e.status === "error") ||
      (e.kind === "subagent" && e.status === "error"),
  );

  const rawState: TurnStatusState =
    awaitingTool || (isLastBlock && isWaitingDialog)
      ? "blocked"
      : hasLiveEntry || !segmentSettled || narratingHold
        ? "busy"
        : hasFailed
          ? "failed"
          : "done";

  const heldBusy = useTrailingHold(
    rawState === "busy",
    segmentSettled || rawState === "blocked" ? null : 1200,
  );

  const liveState: TurnStatusState =
    rawState === "blocked"
      ? "blocked"
      : rawState === "busy" || heldBusy
        ? "busy"
        : rawState;

  const toolEntries = entries.filter(
    (e): e is Extract<WorkEntry, { kind: "tool" }> => e.kind === "tool",
  );
  const subagentEntries = entries.filter(
    (e): e is Extract<WorkEntry, { kind: "subagent" }> => e.kind === "subagent",
  );

  const isMergedSingleThinking =
    entries.length === 1 &&
    entries[0].kind === "thinking" &&
    Boolean(entries[0].text);
  const isMergedSingleTool = entries.length === 1 && entries[0].kind === "tool";

  const liveFace: TurnFace = useMemo(() => {
    if (liveState === "blocked") {
      if (awaitingTool) {
        const act = formatToolAction(awaitingTool.toolName, awaitingTool.input);
        return {
          state: "blocked",
          label: `等待审批 · ${act.label}`,
          meta: computeLiveToolMeta(act),
        };
      }
      return {
        state: "blocked",
        label: "等待您的确认…",
      };
    }
    if (liveState === "busy") {
      const runningTool = [...toolEntries]
        .reverse()
        .find((t) => t.status === "running");
      if (runningTool) {
        const act = formatToolAction(runningTool.toolName, runningTool.input);
        return {
          state: "busy",
          label: act.liveLabel,
          meta: computeLiveToolMeta(act),
        };
      }
      const runningSubs = subagentEntries.filter((s) => s.status === "running");
      const runningSub = runningSubs[runningSubs.length - 1];
      if (runningSub) {
        const latestStep = runningSub.steps?.[runningSub.steps.length - 1];
        const progress =
          latestStep?.summary?.trim() ||
          runningSub.progress[runningSub.progress.length - 1]?.trim();
        return {
          state: "busy",
          label:
            progress ||
            `正在调度子代理 · ${runningSub.role || runningSub.title}…`,
          trailingBadge:
            runningSubs.length > 1
              ? `${runningSubs.length} 个子代理`
              : undefined,
        };
      }
      const tailEntry = entries[entries.length - 1];
      const isStreamingThinkingAtTail =
        tailEntry?.kind === "thinking" && tailEntry.streaming;
      if (!isStreamingThinkingAtTail && toolEntries.length > 0) {
        const lastTool = toolEntries[toolEntries.length - 1];
        const act = formatToolAction(lastTool.toolName, lastTool.input);
        return {
          state: "busy",
          label: act.liveLabel,
          meta: computeLiveToolMeta(act),
        };
      }
      return {
        state: "busy",
        label: "正在思考…",
      };
    }

    const caption = formatSettledGroupCaption(entries);
    if (isMergedSingleTool && toolEntries[0]) {
      const single = toolEntries[0];
      const act = formatToolAction(single.toolName, single.input);
      const outcome = getStepOutcomeBadge(resolveToolStepState(single));
      return {
        state: liveState,
        label: caption,
        meta: act.detail,
        outcomeWord: outcome?.text,
        outcomeTone: outcome?.color,
      };
    }

    return {
      state: liveState,
      label: caption,
    };
  }, [
    liveState,
    awaitingTool,
    toolEntries,
    subagentEntries,
    entries,
    isMergedSingleTool,
  ]);

  const busyStepKeys = useMemo(() => {
    if (liveState !== "busy") return undefined;
    const keys: string[] = [];
    for (const e of entries) {
      if (
        (e.kind === "tool" && e.status === "running") ||
        (e.kind === "subagent" && e.status === "running")
      ) {
        keys.push(e.id);
      }
    }
    return keys.length > 0 ? keys.sort().join("\0") : undefined;
  }, [entries, liveState]);

  const faceSwapKey = `${liveFace.state}|${liveFace.label}|${liveFace.meta ?? ""}`;

  const shownFace = useSettledFace(liveFace, faceSwapKey, {
    minMs: (prev) => {
      if (prev.state === "busy" && liveFace.state === "busy") {
        if (prev.label === "正在思考…" && busyStepKeys) {
          return 0;
        }
        return entries.length === 0 ? 650 : 2000;
      }
      return 0;
    },
    settleMs: 0,
    line: busyStepKeys,
    armed: liveFace.state === "busy",
  });

  const earliestStartedAt = useMemo(() => {
    let earliest: string | undefined;
    let earliestMs = Infinity;
    for (const e of entries) {
      const ts =
        e.kind === "thinking" || e.kind === "subagent"
          ? e.startedAt ?? e.timestamp
          : e.timestamp;
      const ms = Date.parse(ts);
      if (Number.isFinite(ms) && ms < earliestMs) {
        earliestMs = ms;
        earliest = ts;
      }
    }
    return earliest;
  }, [entries]);

  const elapsedSeconds = useElapsedSeconds(
    shownFace.state === "busy",
    earliestStartedAt,
    5,
  );

  const cardItems = useMemo(() => {
    if (isMergedSingleThinking && entries[0].kind === "thinking") {
      return [
        {
          key: entries[0].id,
          node: <ThinkingBody entry={entries[0]} />,
        },
      ];
    }
    if (isMergedSingleTool && entries[0].kind === "tool") {
      return [
        {
          key: entries[0].id,
          node: <ToolBody entry={entries[0]} />,
        },
      ];
    }

    const grouped: Array<
      | { kind: "thinking"; entry: Extract<WorkEntry, { kind: "thinking" }> }
      | { kind: "tool"; entry: Extract<WorkEntry, { kind: "tool" }> }
      | { kind: "note"; entry: Extract<WorkEntry, { kind: "text" }> }
      | { kind: "subagents"; entries: SubagentTimelineEntry[] }
    > = [];
    for (const item of entries) {
      if (item.kind === "thinking" && !item.text) continue;
      if (item.kind === "text" && !item.text.trim()) continue;
      if (item.kind === "subagent") {
        const prev = grouped[grouped.length - 1];
        if (prev && prev.kind === "subagents") {
          prev.entries.push(item);
        } else {
          grouped.push({ kind: "subagents", entries: [item] });
        }
      } else if (item.kind === "thinking") {
        grouped.push({ kind: "thinking", entry: item });
      } else if (item.kind === "text") {
        grouped.push({ kind: "note", entry: item });
      } else {
        grouped.push({ kind: "tool", entry: item });
      }
    }

    return grouped.map((g) => {
      if (g.kind === "thinking") {
        return {
          key: g.entry.id,
          node: <ThinkingStepRow entry={g.entry} sessionId={sessionId} />,
        };
      }
      if (g.kind === "note") {
        return {
          key: g.entry.id,
          node: <NoteStepRow entry={g.entry} sessionId={sessionId} />,
        };
      }
      if (g.kind === "tool") {
        return {
          key: g.entry.id,
          node: <ToolStepRow entry={g.entry} sessionId={sessionId} />,
        };
      }
      if (g.entries.length > 1) {
        return {
          key: `pg-${g.entries[0].id}`,
          node: <ParallelSubagentGroup entries={g.entries} sessionId={sessionId} />,
        };
      }
      return {
        key: g.entries[0].id,
        node: <SubagentTreeCard entry={g.entries[0]} sessionId={sessionId} />,
      };
    });
  }, [entries, isMergedSingleThinking, isMergedSingleTool, sessionId]);

  const canExpand = cardItems.length > 0;
  const isBusy = shownFace.state === "busy";
  const isBlocked = shownFace.state === "blocked";

  return (
    <div
      ref={rootRef}
      data-cds="TurnStatus"
      data-testid="turn-status-group"
      data-state={shownFace.state}
      data-open={open ? "" : undefined}
      data-closed={!open ? "" : undefined}
      className="my-1 min-w-0"
    >
      <button
        type="button"
        data-testid="turn-status-toggle"
        data-cds-row-toggle=""
        aria-expanded={canExpand ? open : undefined}
        data-expanded={open}
        disabled={!canExpand}
        onClick={() => canExpand && setOpen(!open)}
        className="cds-row-line w-auto max-w-full text-[13px]"
      >
        <StatusMark state={shownFace.state} />
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <RowLabel
            swapKey={`${shownFace.state}|${shownFace.label}|${shownFace.meta ?? ""}`}
            className="min-w-0"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  "truncate font-medium",
                  isBusy && "cds-shimmer-text",
                )}
                style={
                  isBlocked
                    ? { color: "var(--warning)" }
                    : isBusy
                      ? undefined
                      : { color: "var(--text-secondary)" }
                }
              >
                {shownFace.label}
              </span>
              {shownFace.meta && (
                <span
                  className="min-w-0 truncate font-mono text-[11.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {shownFace.meta}
                </span>
              )}
              {shownFace.outcomeWord && (
                <span
                  className="shrink-0 text-[12px]"
                  style={{ color: shownFace.outcomeTone }}
                >
                  {shownFace.outcomeWord}
                </span>
              )}
            </span>
          </RowLabel>
          {shownFace.trailingBadge && (
            <span
              className="shrink-0 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              {shownFace.trailingBadge}
            </span>
          )}
          <ElapsedCounter seconds={elapsedSeconds} />
          {canExpand && <DisclosureCaret open={open} />}
        </span>
      </button>

      {canExpand && (open || hasOpened) && (
        <div
          data-cds-row-panel=""
          data-open={open ? "true" : "false"}
          aria-hidden={!open}
          className="cds-row-panel"
        >
          <div>
            <StepCard items={cardItems} />
          </div>
        </div>
      )}
    </div>
  );
}

export function PendingTurnStatus({ startedAt }: { startedAt?: string }) {
  const elapsedSeconds = useElapsedSeconds(true, startedAt, 5);
  return (
    <div
      data-cds="TurnStatus"
      data-state="pending"
      data-pending-status=""
      data-testid="pending-thinking-indicator"
      className="my-1 min-w-0"
    >
      <div className="cds-row-line text-[13px]">
        <StatusMark state="pending" />
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className="cds-shimmer-text font-medium">正在思考…</span>
          <ElapsedCounter seconds={elapsedSeconds} />
        </span>
      </div>
    </div>
  );
}

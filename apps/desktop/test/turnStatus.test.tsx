// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubagentTreeCard } from "../src/renderer/src/components/SubagentTreeCard";
import {
  extractThinkingSummary,
  formatElapsedCompact,
  formatSettledGroupCaption,
  formatThoughtDuration,
  TurnStatusGroup,
  turnExpansionStore,
  useElapsedSeconds,
  useRestoreFocusOnClose,
  useSettledFace,
  useTimedHold,
  useTrailingHold,
} from "../src/renderer/src/components/TurnStatus";
import {
  extractShellNoteLabel,
  formatToolAction,
} from "../src/renderer/src/lib/modelConfig";

beforeEach(() => {
  turnExpansionStore.reset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("TurnStatus formatting & summary helpers", () => {
  it("strips markdown markers and truncates thinking summary cleanly", () => {
    expect(extractThinkingSummary("\n```ts\n\n### **Check** `kubectl` [docs](https://k8s.io)\nmore")).toBe(
      "Check kubectl docs",
    );
    expect(extractThinkingSummary("- First list item\nSecond line")).toBe(
      "First list item",
    );
    expect(extractThinkingSummary("> Quoted thought")).toBe("Quoted thought");

    const longLine = "a".repeat(100);
    const summarized = extractThinkingSummary(longLine);
    expect(summarized.endsWith("…")).toBe(true);
    expect(summarized.length).toBe(81);
  });

  it("formats thought durations and elapsed counters", () => {
    expect(formatThoughtDuration(undefined)).toBeNull();
    expect(formatThoughtDuration(400)).toBeNull();
    expect(formatThoughtDuration(3000)).toBe("3 秒");
    expect(formatThoughtDuration(65_000)).toBe("1 分 5 秒");
    expect(formatThoughtDuration(3_600_000)).toBe("1 小时");

    expect(formatElapsedCompact(5)).toBe("5 秒");
    expect(formatElapsedCompact(125)).toBe("2 分 5 秒");
  });
});

describe("TurnStatus stabilization hooks (zS5 / SZ / kX / $2)", () => {
  it("useTrailingHold keeps active true for holdMs and clears immediately when holdMs is null", () => {
    vi.useFakeTimers();

    function Harness({ active, holdMs }: { active: boolean; holdMs: number | null }) {
      const held = useTrailingHold(active, holdMs);
      return <span data-testid="held">{String(held)}</span>;
    }

    const { rerender } = render(<Harness active={true} holdMs={1200} />);
    expect(screen.getByTestId("held")).toHaveTextContent("true");

    rerender(<Harness active={false} holdMs={1200} />);
    expect(screen.getByTestId("held")).toHaveTextContent("true");

    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(screen.getByTestId("held")).toHaveTextContent("true");

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByTestId("held")).toHaveTextContent("false");

    // Re-arm and verify holdMs=null cancels immediately
    rerender(<Harness active={true} holdMs={1200} />);
    rerender(<Harness active={false} holdMs={null} />);
    expect(screen.getByTestId("held")).toHaveTextContent("false");
  });

  it("useSettledFace enforces 2000ms dwell on busy->busy transitions and swaps immediately on busy->done", () => {
    vi.useFakeTimers();

    function FaceHarness({
      state,
      label,
      line,
    }: {
      state: "busy" | "done";
      label: string;
      line?: string;
    }) {
      const face = useSettledFace(
        { state, label },
        `${state}|${label}`,
        {
          minMs: (prev) => (prev.state === "busy" && state === "busy" ? 2000 : 0),
          settleMs: 0,
          line,
        },
      );
      return <span data-testid="face">{`${face.state}:${face.label}`}</span>;
    }

    const { rerender } = render(
      <FaceHarness state="busy" label="正在执行命令…" line="t1" />,
    );
    expect(screen.getByTestId("face")).toHaveTextContent("busy:正在执行命令…");

    // Rapid second busy step within 2000ms should dwell on first label
    rerender(<FaceHarness state="busy" label="正在读取文件…" line="t2" />);
    expect(screen.getByTestId("face")).toHaveTextContent("busy:正在执行命令…");

    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(screen.getByTestId("face")).toHaveTextContent("busy:正在执行命令…");

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByTestId("face")).toHaveTextContent("busy:正在读取文件…");

    // Exiting busy -> done swaps immediately (minMs=0)
    rerender(<FaceHarness state="done" label="执行了 2 个步骤" />);
    expect(screen.getByTestId("face")).toHaveTextContent("done:执行了 2 个步骤");
  });

  it("useElapsedSeconds remains hidden below 5s, ticks at >=5s, and resets when inactive", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-14T15:00:00.000Z"));

    function ClockHarness({ active }: { active: boolean }) {
      const sec = useElapsedSeconds(
        active,
        "2026-12-14T15:00:00.000Z",
        5,
      );
      return <span data-testid="sec">{sec === undefined ? "hidden" : String(sec)}</span>;
    }

    const { rerender } = render(<ClockHarness active={true} />);
    expect(screen.getByTestId("sec")).toHaveTextContent("hidden");

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.getByTestId("sec")).toHaveTextContent("hidden");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId("sec")).toHaveTextContent("5");

    rerender(<ClockHarness active={false} />);
    expect(screen.getByTestId("sec")).toHaveTextContent("hidden");
  });

  it("useRestoreFocusOnClose returns focus to toggle when panel closes while focused inside", () => {
    function FocusHarness({ open }: { open: boolean }) {
      const rootRef = useRestoreFocusOnClose(open);
      return (
        <div ref={rootRef}>
          <button type="button" data-cds-row-toggle="" data-testid="toggle-btn">
            Toggle
          </button>
          <div data-cds-row-panel="" data-open={open ? "true" : "false"}>
            <button type="button" data-testid="inner-btn">
              Inner
            </button>
          </div>
        </div>
      );
    }

    const { rerender } = render(<FocusHarness open={true} />);
    const inner = screen.getByTestId("inner-btn");
    inner.focus();
    expect(document.activeElement).toBe(inner);

    rerender(<FocusHarness open={false} />);
    expect(document.activeElement).toBe(screen.getByTestId("toggle-btn"));
  });

  it("TurnStatusGroup hides normal tool 'done' badge and keeps error/denied outcome badges", () => {
    render(
      <TurnStatusGroup
        blockId="blk-1"
        sessionId="s-1"
        isTurnRunning={false}
        isLastBlock={true}
        entries={[
          {
            id: "t1",
            kind: "tool",
            toolId: "t1",
            toolName: "Bash",
            input: { command: "ls" },
            output: "ok",
            status: "done",
            timestamp: "2026-12-14T15:00:00.000Z",
          },
          {
            id: "t2",
            kind: "tool",
            toolId: "t2",
            toolName: "Bash",
            input: { command: "bad" },
            output: "boom",
            isError: true,
            status: "error",
            timestamp: "2026-12-14T15:00:01.000Z",
          },
          {
            id: "t3",
            kind: "tool",
            toolId: "t3",
            toolName: "Bash",
            input: { command: "rm" },
            status: "denied",
            timestamp: "2026-12-14T15:00:02.000Z",
          },
        ]}
      />,
    );

    const toggle = screen.getByTestId("turn-status-toggle");
    expect(toggle).toHaveTextContent("执行了 3 条命令 · 1 项失败");
    fireEvent.click(toggle);

    const steps = screen
      .getByTestId("turn-status-group")
      .querySelectorAll('[data-cds="TurnStatusStep"]');
    expect(steps).toHaveLength(3);
    expect(steps[0]).toHaveAttribute("data-state", "done");
    expect(steps[0]).not.toHaveTextContent("完成");
    expect(steps[1]).toHaveAttribute("data-state", "failed");
    expect(steps[1]).toHaveTextContent("失败");
    expect(steps[2]).toHaveAttribute("data-state", "denied");
    expect(steps[2]).toHaveTextContent("已拒绝");
  });

  it("TurnStatusGroup swaps immediately from 正在思考… to first tool and enforces 2000ms dwell on subsequent tool swaps and gaps", () => {
    vi.useFakeTimers();
    const baseEntries = [
      {
        id: "th-1",
        kind: "thinking" as const,
        text: "Analyzing step one",
        streaming: false,
        timestamp: "2026-12-14T15:00:00.000Z",
      },
    ];

    const { rerender } = render(
      <TurnStatusGroup
        blockId="blk-dwell"
        sessionId="s-dwell"
        isTurnRunning={true}
        isLastBlock={true}
        entries={baseEntries}
      />,
    );

    const toggle = screen.getByTestId("turn-status-toggle");
    expect(toggle).toHaveTextContent("正在思考…");

    // First tool starts -> minMs=0 from "正在思考…" so it swaps immediately while staying armed
    const entriesWithTool1 = [
      ...baseEntries,
      {
        id: "t1",
        kind: "tool" as const,
        toolId: "t1",
        toolName: "Bash",
        input: { command: "ls" },
        status: "running" as const,
        timestamp: "2026-12-14T15:00:01.000Z",
      },
    ];
    rerender(
      <TurnStatusGroup
        blockId="blk-dwell"
        sessionId="s-dwell"
        isTurnRunning={true}
        isLastBlock={true}
        entries={entriesWithTool1}
      />,
    );
    expect(toggle).toHaveTextContent("正在执行命令…");

    // 100ms later, tool #2 starts -> must stay on tool #1 for full 2000ms dwell
    act(() => {
      vi.advanceTimersByTime(100);
    });
    const entriesWithTool2 = [
      {
        ...entriesWithTool1[0],
      },
      {
        ...entriesWithTool1[1],
        status: "done" as const,
        output: "ok",
      },
      {
        id: "t2",
        kind: "tool" as const,
        toolId: "t2",
        toolName: "Read",
        input: { file_path: "README.md" },
        status: "running" as const,
        timestamp: "2026-12-14T15:00:01.100Z",
      },
    ];
    rerender(
      <TurnStatusGroup
        blockId="blk-dwell"
        sessionId="s-dwell"
        isTurnRunning={true}
        isLastBlock={true}
        entries={entriesWithTool2}
      />,
    );
    expect(toggle).toHaveTextContent("正在执行命令…");

    act(() => {
      vi.advanceTimersByTime(1800);
    });
    expect(toggle).toHaveTextContent("正在执行命令…");

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(toggle).toHaveTextContent("正在读取 README.md…");

    // Tool #2 finishes leaving an inter-tool gap (no streaming thinking) -> holds tool #2 label continuously
    const entriesGap = [
      entriesWithTool2[0],
      entriesWithTool2[1],
      {
        ...entriesWithTool2[2],
        status: "done" as const,
        output: "content",
      },
    ];
    rerender(
      <TurnStatusGroup
        blockId="blk-dwell"
        sessionId="s-dwell"
        isTurnRunning={true}
        isLastBlock={true}
        entries={entriesGap}
      />,
    );
    expect(toggle).toHaveTextContent("正在读取 README.md…");

    act(() => {
      vi.advanceTimersByTime(800);
    });
    expect(toggle).toHaveTextContent("正在读取 README.md…");

    // Explicit streaming thinking at tail waits remaining dwell (1200ms) out of 2000ms before swapping
    rerender(
      <TurnStatusGroup
        blockId="blk-dwell"
        sessionId="s-dwell"
        isTurnRunning={true}
        isLastBlock={true}
        entries={[
          ...entriesGap,
          {
            id: "th-2",
            kind: "thinking" as const,
            text: "Synthesizing next step",
            streaming: true,
            timestamp: "2026-12-14T15:00:05.000Z",
          },
        ]}
      />,
    );
    expect(toggle).toHaveTextContent("正在读取 README.md…");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(toggle).toHaveTextContent("正在读取 README.md…");
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(toggle).toHaveTextContent("正在思考…");
  });
});

describe("Claude Desktop TurnStatus live labels, categories & folded narration", () => {
  it("extractShellNoteLabel promotes meaningful description and rejects command prefixes", () => {
    expect(
      extractShellNoteLabel({
        command: "kubectl --context=ms -n vmks get deploy",
        description: "List vmks workloads",
      }),
    ).toBe("List vmks workloads");

    expect(
      formatToolAction("Bash", {
        command: "kubectl --context=ms -n vmks get svc",
        description: "`List vmks services`",
      }),
    ).toMatchObject({
      label: "List vmks services",
      liveLabel: "List vmks services",
      fromDescription: true,
      category: "bash",
    });

    // Reject description when it is only a command prefix (Claude Desktop h1v)
    expect(
      extractShellNoteLabel({
        command: "kubectl get pods -A",
        description: "kubectl get pods",
      }),
    ).toBeUndefined();
    expect(
      formatToolAction("Bash", {
        command: "kubectl get pods -A",
        description: "kubectl get pods",
      }),
    ).toMatchObject({
      label: "执行命令",
      liveLabel: "正在执行命令…",
      category: "bash",
    });

    // Reject multiline / <cc-memory> descriptions
    expect(
      extractShellNoteLabel({
        command: "echo hi",
        description: "line1\nline2",
      }),
    ).toBeUndefined();
    expect(
      extractShellNoteLabel({
        command: "echo hi",
        description: "<cc-memory>secret</cc-memory>",
      }),
    ).toBeUndefined();

    expect(formatToolAction("memory_read", { file: "MEMORY.md" })).toMatchObject({
      label: "读取记忆",
      liveLabel: "正在读取记忆 · MEMORY.md…",
      category: "memory",
    });
    expect(formatToolAction("memory_write", { file: "deploy.md" })).toMatchObject({
      label: "更新记忆",
      liveLabel: "正在更新记忆 · deploy.md…",
      category: "memory",
    });
    expect(formatToolAction("memory_delete", { file: "old.md" })).toMatchObject({
      label: "删除记忆",
      liveLabel: "正在删除记忆 · old.md…",
      category: "memory",
    });
  });

  it("broadcasts sequential Bash descriptions live on top row and settles to count caption", () => {
    vi.useFakeTimers();

    const baseThinking = {
      id: "th-1",
      kind: "thinking" as const,
      text: "Check monitoring stack",
      streaming: false,
      timestamp: "2026-12-14T15:43:25.000Z",
    };

    const { rerender } = render(
      <TurnStatusGroup
        blockId="blk-bash"
        sessionId="s-bash"
        isTurnRunning={true}
        isLastBlock={true}
        entries={[baseThinking]}
      />,
    );
    const toggle = screen.getByTestId("turn-status-toggle");
    expect(toggle).toHaveTextContent("正在思考…");

    // Step 1: Bash #1 starts -> swaps at 0ms from "正在思考…"
    const step1 = [
      baseThinking,
      {
        id: "b1",
        kind: "tool" as const,
        toolId: "b1",
        toolName: "Bash",
        input: {
          command: "kubectl -n vmks get deploy",
          description: "List vmks workloads",
        },
        status: "running" as const,
        timestamp: "2026-12-14T15:43:31.000Z",
      },
    ];
    rerender(
      <TurnStatusGroup
        blockId="blk-bash"
        sessionId="s-bash"
        isTurnRunning={true}
        isLastBlock={true}
        entries={step1}
      />,
    );
    expect(toggle).toHaveTextContent("List vmks workloads");

    // Step 2: 200ms later, Bash #1 done and Bash #2 starts -> dwells 2000ms on #1
    act(() => {
      vi.advanceTimersByTime(200);
    });
    const step2 = [
      baseThinking,
      { ...step1[1], status: "done" as const, output: "ok" },
      {
        id: "b2",
        kind: "tool" as const,
        toolId: "b2",
        toolName: "Bash",
        input: {
          command: "kubectl -n vmks get svc",
          description: "List vmks services and ingress",
        },
        status: "running" as const,
        timestamp: "2026-12-14T15:43:32.000Z",
      },
    ];
    rerender(
      <TurnStatusGroup
        blockId="blk-bash"
        sessionId="s-bash"
        isTurnRunning={true}
        isLastBlock={true}
        entries={step2}
      />,
    );
    expect(toggle).toHaveTextContent("List vmks workloads");

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(toggle).toHaveTextContent("List vmks services and ingress");

    // Inter-tool gap after Bash #2 finishes -> holds Bash #2 description instead of "正在思考…"
    rerender(
      <TurnStatusGroup
        blockId="blk-bash"
        sessionId="s-bash"
        isTurnRunning={true}
        isLastBlock={true}
        entries={[
          step2[0],
          step2[1],
          { ...step2[2], status: "done" as const, output: "svc ok" },
        ]}
      />,
    );
    expect(toggle).toHaveTextContent("List vmks services and ingress");

    // Turn finishes -> swaps immediately to settled summary
    rerender(
      <TurnStatusGroup
        blockId="blk-bash"
        sessionId="s-bash"
        isTurnRunning={false}
        isLastBlock={true}
        entries={[
          step2[0],
          step2[1],
          { ...step2[2], status: "done" as const, output: "svc ok" },
        ]}
      />,
    );
    expect(toggle).toHaveTextContent("执行了 2 条命令");
  });

  it("formatSettledGroupCaption summarizes by category, tier priority, deduplicated files, and truncation", () => {
    expect(
      formatSettledGroupCaption([
        {
          id: "th-1",
          kind: "thinking",
          text: "hmm",
          durationMs: 4000,
          timestamp: "2026-12-14T15:00:00.000Z",
        },
      ]),
    ).toBe("已思考 4 秒");

    // Single Bash tool with description uses description directly
    expect(
      formatSettledGroupCaption([
        {
          id: "b-sole",
          kind: "tool",
          toolId: "b-sole",
          toolName: "Bash",
          input: { command: "ls", description: "List workspace files" },
          status: "done",
          timestamp: "2026-12-14T15:00:00.000Z",
        },
      ]),
    ).toBe("List workspace files");

    // Deduplicated Read paths
    expect(
      formatSettledGroupCaption([
        {
          id: "th-r",
          kind: "thinking",
          text: "check file",
          timestamp: "2026-12-14T15:00:00.000Z",
        },
        {
          id: "r1",
          kind: "tool",
          toolId: "r1",
          toolName: "Read",
          input: { file_path: "src/app.ts" },
          status: "done",
          timestamp: "2026-12-14T15:00:01.000Z",
        },
        {
          id: "r2",
          kind: "tool",
          toolId: "r2",
          toolName: "Read",
          input: { file_path: "src/app.ts" },
          status: "done",
          timestamp: "2026-12-14T15:00:02.000Z",
        },
      ]),
    ).toBe("读取了 1 个文件");

    // Multi-category >3 buckets truncates to top 2 by tier/count + 等 N 个步骤
    expect(
      formatSettledGroupCaption([
        {
          id: "e1",
          kind: "tool",
          toolId: "e1",
          toolName: "Edit",
          input: { file_path: "a.ts" },
          status: "done",
          timestamp: "2026-12-14T15:00:00.000Z",
        },
        {
          id: "b1",
          kind: "tool",
          toolId: "b1",
          toolName: "Bash",
          input: { command: "npm test" },
          status: "done",
          timestamp: "2026-12-14T15:00:01.000Z",
        },
        {
          id: "r1",
          kind: "tool",
          toolId: "r1",
          toolName: "Read",
          input: { file_path: "a.ts" },
          status: "done",
          timestamp: "2026-12-14T15:00:02.000Z",
        },
        {
          id: "g1",
          kind: "tool",
          toolId: "g1",
          toolName: "Grep",
          input: { query: "foo" },
          status: "done",
          timestamp: "2026-12-14T15:00:03.000Z",
        },
      ]),
    ).toBe("编辑了 1 个文件，执行了 1 条命令，等 2 个步骤");

    // 13 Bash commands + 1 subagent
    const thirteenBash = Array.from({ length: 13 }, (_, i) => ({
      id: `b-${i}`,
      kind: "tool" as const,
      toolId: `b-${i}`,
      toolName: "Bash",
      input: { command: `echo ${i}` },
      status: "done" as const,
      timestamp: "2026-12-14T15:00:00.000Z",
    }));
    expect(
      formatSettledGroupCaption([
        ...thirteenBash,
        {
          id: "sa-1",
          kind: "subagent",
          taskId: "sa-1",
          title: "Check Grafana",
          progress: [],
          status: "done",
          timestamp: "2026-12-14T15:00:05.000Z",
        },
      ]),
    ).toBe("执行了 13 条命令，调度了 1 个子智能体");
  });

  it("renders folded multi-line intermediate narration text inside TurnStatusGroup as expandable NoteStepRow", () => {
    render(
      <TurnStatusGroup
        blockId="blk-note"
        sessionId="s-note"
        isTurnRunning={false}
        isLastBlock={true}
        entries={[
          {
            id: "b1",
            kind: "tool",
            toolId: "b1",
            toolName: "Bash",
            input: { command: "kubectl get pods", description: "Check cluster pods" },
            output: "ok",
            status: "done",
            timestamp: "2026-12-14T15:00:00.000Z",
          },
          {
            id: "txt-mid",
            kind: "text",
            text: "已获取 Pod 状态列表\n下面继续检查 Grafana 数据源与告警规则。",
            streaming: false,
            timestamp: "2026-12-14T15:00:01.000Z",
          },
          {
            id: "b2",
            kind: "tool",
            toolId: "b2",
            toolName: "Bash",
            input: { command: "kubectl get cm", description: "Inspect Grafana config" },
            output: "ok",
            status: "done",
            timestamp: "2026-12-14T15:00:02.000Z",
          },
        ]}
      />,
    );

    const toggle = screen.getByTestId("turn-status-toggle");
    expect(toggle).toHaveTextContent("执行了 2 条命令");
    fireEvent.click(toggle);

    const noteStep = screen
      .getByTestId("turn-status-group")
      .querySelector('[data-note="true"]');
    expect(noteStep).toBeInTheDocument();
    const noteToggle = noteStep!.querySelector('[data-cds-row-toggle]')!;
    expect(noteToggle).toHaveTextContent("已获取 Pod 状态列表");

    fireEvent.click(noteToggle);
    expect(screen.getByTestId("note-block")).toHaveTextContent(
      "下面继续检查 Grafana 数据源与告警规则。",
    );
  });

  it("useTimedHold stays active up to maxMs (6000ms), then releases and re-arms on toggle", () => {
    vi.useFakeTimers();

    function TimedHarness({ active }: { active: boolean }) {
      const held = useTimedHold(active, 6000);
      return <span data-testid="timed-hold">{String(held)}</span>;
    }

    const { rerender } = render(<TimedHarness active={true} />);
    expect(screen.getByTestId("timed-hold")).toHaveTextContent("true");

    act(() => {
      vi.advanceTimersByTime(5900);
    });
    expect(screen.getByTestId("timed-hold")).toHaveTextContent("true");

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByTestId("timed-hold")).toHaveTextContent("false");

    rerender(<TimedHarness active={false} />);
    expect(screen.getByTestId("timed-hold")).toHaveTextContent("false");
    rerender(<TimedHarness active={true} />);
    expect(screen.getByTestId("timed-hold")).toHaveTextContent("true");
  });

  it("TurnStatusGroup holds busy state during pendingProseAfter and settles immediately when released", () => {
    vi.useFakeTimers();

    const completedTool = [
      {
        id: "b1",
        kind: "tool" as const,
        toolId: "b1",
        toolName: "Bash",
        input: { command: "kubectl get pods", description: "Inspect cluster pods" },
        output: "ok",
        status: "done" as const,
        timestamp: "2026-12-14T16:00:00.000Z",
      },
    ];

    const { rerender } = render(
      <TurnStatusGroup
        blockId="blk-prose"
        sessionId="s-prose"
        isTurnRunning={true}
        isLastBlock={false}
        pendingProseAfter={true}
        entries={completedTool}
      />,
    );

    const group = screen.getByTestId("turn-status-group");
    expect(group).toHaveAttribute("data-state", "busy");

    rerender(
      <TurnStatusGroup
        blockId="blk-prose"
        sessionId="s-prose"
        isTurnRunning={true}
        isLastBlock={false}
        pendingProseAfter={false}
        entries={completedTool}
      />,
    );
    expect(group).toHaveAttribute("data-state", "done");
  });

  it("renders ask_user and stop_task steps with localized labels inside TurnStatusGroup", () => {
    render(
      <TurnStatusGroup
        blockId="blk-new-tools"
        sessionId="s-new-tools"
        isTurnRunning={false}
        isLastBlock={true}
        entries={[
          {
            id: "ask-1",
            kind: "tool",
            toolId: "ask-1",
            toolName: "ask_user",
            input: { title: "选择目标命名空间" },
            output: "production",
            status: "done",
            timestamp: "2026-12-16T10:00:00.000Z",
          },
          {
            id: "stop-1",
            kind: "tool",
            toolId: "stop-1",
            toolName: "stop_task",
            input: { taskId: "sub-2" },
            output: "stopped",
            status: "done",
            timestamp: "2026-12-16T10:00:01.000Z",
          },
        ]}
      />,
    );

    const toggle = screen.getByTestId("turn-status-toggle");
    fireEvent.click(toggle);
    const group = screen.getByTestId("turn-status-group");
    expect(group).toHaveTextContent("向用户追问");
    expect(group).toHaveTextContent("停止子任务");
  });

  it("shows blocked state when isWaitingDialog is true", () => {
    render(
      <TurnStatusGroup
        blockId="blk-dlg"
        sessionId="s-dlg"
        isTurnRunning={true}
        isLastBlock={true}
        isWaitingDialog={true}
        entries={[
          {
            id: "t-dlg",
            kind: "tool",
            toolId: "t-dlg",
            toolName: "ask_user",
            input: { title: "确认发布环境" },
            output: "ok",
            status: "done",
            timestamp: "2026-12-16T10:00:00.000Z",
          },
        ]}
      />,
    );

    const group = screen.getByTestId("turn-status-group");
    expect(group).toHaveAttribute("data-state", "blocked");
    expect(screen.getByTestId("turn-status-toggle")).toHaveTextContent(
      "等待您的确认…",
    );
  });

  it("persists TurnStatusGroup open state across unmount and remount via turnExpansionStore", () => {
    const entries = [
      {
        id: "t-persist",
        kind: "tool" as const,
        toolId: "t-persist",
        toolName: "Read",
        input: { file_path: "README.md" },
        output: "# Readme",
        status: "done" as const,
        timestamp: "2026-12-16T10:00:00.000Z",
      },
    ];

    const first = render(
      <TurnStatusGroup
        blockId="blk-persist"
        sessionId="s-persist"
        isTurnRunning={false}
        isLastBlock={true}
        entries={entries}
      />,
    );
    const firstToggle = screen.getByTestId("turn-status-toggle");
    expect(firstToggle).toHaveAttribute("data-expanded", "false");
    fireEvent.click(firstToggle);
    expect(firstToggle).toHaveAttribute("data-expanded", "true");
    first.unmount();

    render(
      <TurnStatusGroup
        blockId="blk-persist"
        sessionId="s-persist"
        isTurnRunning={false}
        isLastBlock={true}
        entries={entries}
      />,
    );
    expect(screen.getByTestId("turn-status-toggle")).toHaveAttribute(
      "data-expanded",
      "true",
    );
  });

  it("dispatches cowork.stopSubagent when clicking the inline stop button on SubagentTreeCard", () => {
    const stopSpy = vi.fn(async () => ({ ok: true }));
    (window as unknown as { navis: unknown }).navis = {
      cowork: {
        stopSubagent: stopSpy,
      },
    };

    render(
      <SubagentTreeCard
        sessionId="sess-sub-stop"
        entry={{
          id: "sub-stop-1",
          kind: "subagent",
          taskId: "task-stop-99",
          title: "Analyze workloads",
          status: "running",
          progress: [],
          timestamp: "2026-12-16T10:00:00.000Z",
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "停止子智能体" }));
    expect(stopSpy).toHaveBeenCalledWith({
      sessionId: "sess-sub-stop",
      taskId: "task-stop-99",
    });
  });
});

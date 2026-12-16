import { describe, expect, it } from "vitest";
import type { TimelineEntry } from "@navis/ipc-contract";
import {
  classifyTurnNarration,
  extractTextShapeFeatures,
  hasNumberToCall,
  startsWithCjkContinuation,
} from "../src/renderer/src/lib/narrationClassifier";

function makeTool(id: string, toolName = "Bash"): TimelineEntry {
  return {
    id,
    kind: "tool",
    toolId: id,
    toolName,
    input: { command: "echo ok" },
    output: "ok",
    status: "done",
    timestamp: "2026-12-14T16:00:00.000Z",
  };
}

function makeText(id: string, text: string, streaming = false): TimelineEntry {
  return {
    id,
    kind: "text",
    text,
    streaming,
    timestamp: "2026-12-14T16:00:01.000Z",
  };
}

function makeThinking(id: string, text: string): TimelineEntry {
  return {
    id,
    kind: "thinking",
    text,
    streaming: false,
    timestamp: "2026-12-14T16:00:00.500Z",
  };
}

describe("Claude Desktop narrationClassifier (1:1 port of EVF / q42 / xZ)", () => {
  it("detects CJK continuation prefixes vs exclusions and extracts exact shape features", () => {
    expect(startsWithCjkContinuation("接下来我检查 Grafana")).toBe(true);
    expect(startsWithCjkContinuation("我先查看集群状态")).toBe(true);
    expect(startsWithCjkContinuation("让我核对配置")).toBe(true);
    expect(startsWithCjkContinuation("好的，开始排查")).toBe(true);
    // Partial prefix during token streaming also triggers sPE
    expect(startsWithCjkContinuation("接")).toBe(true);

    // Exclusions (ESm) must NOT be treated as continuation
    expect(startsWithCjkContinuation("现在的集群状态如下")).toBe(false);
    expect(startsWithCjkContinuation("我先前检查过")).toBe(false);

    const zhFeat = extractTextShapeFeatures("接下来我继续检查 Grafana 配置。");
    expect(zhFeat.starts_with_continuation).toBe(1);
    expect(zhFeat.n_chars).toBeGreaterThan(30);
    expect(zhFeat.n_words).toBeGreaterThan(5);

    const enFeat = extractTextShapeFeatures("Let me check the cluster pods:");
    expect(enFeat.starts_with_continuation).toBe(1);
    expect(enFeat.ends_with_colon).toBe(1);

    const richFeat = extractTextShapeFeatures(
      "## Summary\n- Pod A ready\n| Name | Status |\n| --- | --- |\nSee https://example.com?",
    );
    expect(richFeat.has_heading).toBe(1);
    expect(richFeat.has_bullets).toBe(1);
    expect(richFeat.has_table).toBe(1);
    expect(richFeat.has_link).toBe(1);
    expect(richFeat.ends_with_question).toBe(1);
    // CJK continuation is suppressed if text already has bullets or table
    expect(extractTextShapeFeatures("接下来：\n- 第一项").has_bullets).toBe(1);
  });

  it("identifies phone / hotline numbers with hasNumberToCall (ZV / GAc)", () => {
    expect(hasNumberToCall("请拨打 800-555-0199 联系支持")).toBe(true);
    expect(hasNumberToCall("Call 1-800-273-8255 for help")).toBe(true);
    expect(hasNumberToCall("接下来我查看 vmks 状态")).toBe(false);
  });

  it("folds short transition narration between tools and preserves substantive intermediate findings", () => {
    const entries: TimelineEntry[] = [
      makeTool("t1"),
      makeText("txt-zh", "接下来我继续检查 Grafana 配置。"),
      makeTool("t2"),
      makeText("txt-en", "Let me check the logs next:"),
      makeTool("t3"),
      makeText(
        "txt-substantive",
        "## 第一阶段排查结果\n- vmks 命名空间共 12 个工作负载正常\n- Grafana 数据源指向 VictoriaMetrics\n\n下面继续核对告警规则配置与保留策略。",
      ),
      makeTool("t4"),
      makeText("txt-final", "## 最终汇总报告\n所有组件运行正常。"),
    ];

    const res = classifyTurnNarration(entries, { isStreaming: false });
    expect(res.foldableIds.has("txt-zh")).toBe(true);
    expect(res.foldableIds.has("txt-en")).toBe(true);
    expect(res.foldableIds.has("txt-substantive")).toBe(false);
    expect(res.foldableIds.has("txt-final")).toBe(false);
    expect((res.scores.get("txt-zh") ?? 1) < 0.5).toBe(true);
    expect((res.scores.get("txt-en") ?? 1) < 0.5).toBe(true);
    expect((res.scores.get("txt-substantive") ?? 0) >= 0.5).toBe(true);
  });

  it("keeps questions to user visible even between tool calls", () => {
    const res = classifyTurnNarration(
      [
        makeTool("t1"),
        makeText("txt-q", "请问你要看哪个命名空间？"),
        makeTool("t2"),
      ],
      { isStreaming: false },
    );
    expect(res.foldableIds.has("txt-q")).toBe(false);
    expect((res.scores.get("txt-q") ?? 0) > 0.99).toBe(true);
  });

  it("keeps opening lead text before the first real tool call visible (fqB)", () => {
    const res = classifyTurnNarration(
      [
        makeThinking("th0", "Analyze user request"),
        makeText("txt-lead", "接下来我先查一下。"),
        makeTool("t1"),
        makeText("txt-final", "查询完成。"),
      ],
      { isStreaming: false },
    );
    expect(res.foldableIds.has("txt-lead")).toBe(false);
  });

  it("compacts opening progress only once an answer is available, preserving questions", () => {
    const lead = [
      makeThinking("th", "Inspect"),
      makeText("lead", "我先查看当前的集群和主机配置。"),
      makeTool("nodes"),
    ];
    const settled = { isStreaming: false, compactLead: true };
    const answered = [...lead, makeText("answer", "## k6 集群主机列表")];
    expect(classifyTurnNarration(lead, settled).foldableIds.size).toBe(0);
    expect(classifyTurnNarration(answered, { ...settled, isStreaming: true }).foldableIds.size).toBe(0);
    expect(classifyTurnNarration(answered, settled).foldableIds).toEqual(new Set(["lead"]));
    expect(classifyTurnNarration([
      makeText("question", "你要查看哪个集群？"), ...answered.slice(2),
    ], settled).foldableIds.size).toBe(0);
  });

  it("holds short tentative streaming tail in pendingIds and promotes rich tail via earlyShownTail", () => {
    const tentative = classifyTurnNarration(
      [makeTool("t1"), makeText("txt-tent", "接下来", true)],
      { isStreaming: true, earlyShown: true },
    );
    expect(tentative.pendingIds.has("txt-tent")).toBe(true);

    const substantiveTail = classifyTurnNarration(
      [
        makeTool("t1"),
        makeText(
          "txt-rich",
          "## 第一阶段排查结果\n- vmks 命名空间共 12 个工作负载正常\n- Grafana 数据源指向 VictoriaMetrics\n\n下面继续核对告警规则配置与保留策略。",
          true,
        ),
      ],
      { isStreaming: true, earlyShown: true },
    );
    expect(substantiveTail.pendingIds.size).toBe(0);
    expect(substantiveTail.foldableIds.size).toBe(0);
  });

  it("unfolds longest text run as a safety net when a settled turn has only foldable text runs", () => {
    const res = classifyTurnNarration(
      [
        makeTool("t1"),
        makeText("txt-short", "好的，我先查一下。"),
        makeTool("t2"),
        makeText("txt-longer", "接下来我会整理当前已经获取的指标数据并核对所有实例状态。"),
        makeTool("t3"),
      ],
      { isStreaming: false },
    );
    expect(res.foldableIds.has("txt-short")).toBe(true);
    expect(res.foldableIds.has("txt-longer")).toBe(false);
  });
});

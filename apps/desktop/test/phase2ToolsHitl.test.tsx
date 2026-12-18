// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ApprovalResolvedOutcome, CoworkSession } from "@navis/ipc-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalCard } from "../src/renderer/src/components/ApprovalCard";
import { ChatEmptyStage } from "../src/renderer/src/components/chat/ChatEmptyStage";
import { InspectorDrawer } from "../src/renderer/src/components/InspectorDrawer";
import {
  computeStaggerDelay,
  SubagentTreeCard,
} from "../src/renderer/src/components/SubagentTreeCard";
import { TaskActivity } from "../src/renderer/src/components/TaskActivity";
import {
  NavisBearingMark,
  TurnStatusGroup,
  turnExpansionStore,
} from "../src/renderer/src/components/TurnStatus";
import {
  OPS_MCP_UI_REGISTRY,
  OpsMcpToolView,
} from "../src/renderer/src/components/turnStatus/OpsMcpToolView";
import {
  ToolBody,
  type ToolTimelineEntry,
} from "../src/renderer/src/components/turnStatus/ToolStepView";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

const RENDERER_SRC = resolve(process.cwd(), "src/renderer/src");

beforeEach(() => {
  turnExpansionStore.reset();
  useAppStore.setState({
    inspectorOpen: false,
    inspectorTab: "workspace",
    toolDeltasByToolId: {},
    submittingApprovalIds: {},
    pendingApprovals: [],
    resolvedApprovalsById: {},
    backgroundSessions: new Set(),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Phase 2.3: Static Design System & R13/R16 Guardrails", () => {
  it("deleted unused ai-elements/tool.tsx and has zero legacy tokens, ClaudeStarburst, transition-all, or ApprovalCard window keydown", () => {
    expect(
      existsSync(resolve(RENDERER_SRC, "components/ai-elements/tool.tsx")),
    ).toBe(false);

    const ownedFiles = [
      "components/TurnStatus.tsx",
      "components/turnStatus/TurnStatusPrimitives.tsx",
      "components/turnStatus/TurnStatusGroup.tsx",
      "components/turnStatus/ToolStepView.tsx",
      "components/turnStatus/ThinkingStepView.tsx",
      "components/turnStatus/OpsMcpToolView.tsx",
      "components/turnStatus/UnifiedDiffView.tsx",
      "components/turnStatus/hooks.ts",
      "components/ApprovalCard.tsx",
      "components/SubagentTreeCard.tsx",
      "components/InspectorDrawer.tsx",
      "components/WorkspaceChanges.tsx",
      "components/TaskActivity.tsx",
      "components/chat/ChatEmptyStage.tsx",
    ];

    for (const rel of ownedFiles) {
      const src = readFileSync(resolve(RENDERER_SRC, rel), "utf8");
      expect(src, `${rel} must not contain ClaudeStarburst`).not.toContain(
        "ClaudeStarburst",
      );
      expect(src, `${rel} must not contain --claude`).not.toContain("--claude");
      expect(src, `${rel} must not contain --codex-purple`).not.toContain(
        "--codex-purple",
      );
      expect(src, `${rel} must not contain transition-all`).not.toContain(
        "transition-all",
      );
      // Every visualDuration occurrence must pair with bounce
      const vdMatches = [...src.matchAll(/visualDuration\s*:/g)];
      for (const m of vdMatches) {
        const snippet = src.slice(m.index ?? 0, (m.index ?? 0) + 120);
        expect(snippet, `${rel} visualDuration must pair with bounce`).toMatch(
          /bounce\s*:/,
        );
      }
    }

    const approvalSrc = readFileSync(
      resolve(RENDERER_SRC, "components/ApprovalCard.tsx"),
      "utf8",
    );
    expect(approvalSrc).not.toMatch(
      /window\.addEventListener\s*\(\s*["']keydown["']/,
    );
    expect(approvalSrc).not.toContain("isPrimary");
  });

  it("renders NavisBearingMark inside active TurnStatusGroup instead of legacy starburst", () => {
    render(
      <TurnStatusGroup
        blockId="blk-mark"
        sessionId="s-mark"
        isTurnRunning={true}
        isLastBlock={true}
        entries={[
          {
            id: "t-mark",
            kind: "tool",
            toolId: "t-mark",
            toolName: "read",
            input: { path: "src/app.ts" },
            status: "running",
            timestamp: "2026-12-17T10:00:00.000Z",
          },
        ]}
      />,
    );
    expect(screen.getByTestId("navis-bearing-mark")).toBeInTheDocument();
    expect(screen.getByTestId("navis-bearing-mark")).toHaveAttribute(
      "data-spinning",
      "true",
    );
  });

  it("renders standalone NavisBearingMark cleanly", () => {
    render(<NavisBearingMark spinning={false} blocked={true} />);
    expect(screen.getByTestId("navis-bearing-mark")).toHaveAttribute(
      "data-spinning",
      "false",
    );
  });
});

describe("Phase 2.3: 3-Tier Tool-Use Cards", () => {
  it("renders Tier 1 multi-hunk Myers edit diff with Unified/Split toggle and truncated-edit refusal callout", () => {
    const multiHunkEntry: ToolTimelineEntry = {
      id: "edit-1",
      kind: "tool",
      toolId: "edit-1",
      toolName: "edit",
      input: {
        file_path: "src/config.ts",
        edits: [
          {
            oldText: "const timeout = 1000;\nconst retries = 1;",
            newText: "const timeout = 5000;\nconst retries = 3;",
            oldStart: 10,
            newStart: 10,
          },
          {
            oldText: "export const debug = true;",
            newText: "export const debug = false;",
            oldStart: 42,
            newStart: 42,
          },
        ],
      },
      status: "done",
      timestamp: "2026-12-17T10:00:00.000Z",
    };

    const { rerender } = render(<ToolBody entry={multiHunkEntry} />);
    expect(screen.getByTestId("unified-diff-view")).toBeInTheDocument();
    expect(screen.getByTestId("diff-hunk-count")).toHaveTextContent("2 处变更");
    expect(screen.getByTestId("diff-stats")).toHaveTextContent("+3");
    expect(screen.getByTestId("diff-stats")).toHaveTextContent("-3");

    // Switch to Split diff mode
    fireEvent.click(screen.getByTestId("diff-mode-split"));
    expect(screen.getByTestId("unified-diff-view")).toHaveAttribute(
      "data-diff-mode",
      "split",
    );

    // Truncated-edit refusal callout (R01)
    rerender(
      <ToolBody
        entry={{
          ...multiHunkEntry,
          status: "error",
          isError: true,
          output:
            "VM_EDIT_TRUNCATED_READ: 拒绝编辑 /mnt/big.log：文件大小超过 VM 单次读取上限 (8 MiB)，返回了截断内容",
        }}
      />,
    );
    expect(screen.getByTestId("truncated-edit-refusal")).toHaveTextContent(
      "截断保护已拒绝编辑 · 原文件未被修改",
    );
  });

  it("renders Tier 1 streaming ANSI bash output and background bash with taskId + Stop action", () => {
    const onStopBg = vi.fn();
    const bgEntry: ToolTimelineEntry = {
      id: "bg-1",
      kind: "tool",
      toolId: "bg-1",
      toolName: "bash",
      input: {
        command: "npm run dev",
        cwd: "/workspace/navis",
        run_in_background: true,
      },
      taskId: "bg-task-42",
      stdout: "\x1b[32m✓ Ready in 240ms\x1b[0m",
      stderr: "\x1b[31mWARN deprecated flag\x1b[0m",
      status: "running",
      timestamp: "2026-12-17T10:00:00.000Z",
    };

    render(
      <ToolBody
        entry={bgEntry}
        sessionId="sess-1"
        onStopBackgroundTask={onStopBg}
      />,
    );

    expect(screen.getByTestId("background-bash-card")).toBeInTheDocument();
    expect(screen.getByTestId("bg-bash-task-id")).toHaveTextContent("#bg-task-42");
    expect(screen.getByTestId("bg-bash-running-indicator")).toHaveTextContent(
      "运行中",
    );
    // ANSI codes stripped into styled text without raw escape sequences
    expect(screen.getByTestId("bash-ansi-output")).toHaveTextContent(
      "✓ Ready in 240ms",
    );
    expect(screen.getByTestId("bash-ansi-output").textContent).not.toContain(
      "\x1b[",
    );
    expect(screen.getByTestId("bash-stderr-output")).toHaveTextContent(
      "WARN deprecated flag",
    );

    fireEvent.click(screen.getByTestId("bg-bash-stop-btn"));
    expect(onStopBg).toHaveBeenCalledWith("bg-task-42");
  });

  it("renders Tier 1 read_pdf streaming page progress and encrypted/too-large warnings", () => {
    useAppStore.setState({
      toolDeltasByToolId: {
        "pdf-1": {
          toolCallId: "pdf-1",
          toolName: "read_pdf",
          stdout: "",
          stderr: "",
          output: "",
          page: 3,
          totalPages: 12,
          updatedAt: "2026-12-17T10:00:01.000Z",
        },
      },
    });

    const { rerender } = render(
      <ToolBody
        entry={{
          id: "pdf-1",
          kind: "tool",
          toolId: "pdf-1",
          toolName: "read_pdf",
          input: { path: "uploads/spec.pdf", mode: "pages" },
          status: "running",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("read-pdf-page-progress")).toHaveTextContent(
      "第 3 / 12 页",
    );

    rerender(
      <ToolBody
        entry={{
          id: "pdf-2",
          kind: "tool",
          toolId: "pdf-2",
          toolName: "read_pdf",
          input: { path: "uploads/locked.pdf", mode: "text" },
          output: "PDF is password encrypted",
          isError: true,
          status: "error",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("read-pdf-warning")).toHaveTextContent(
      "PDF 已加密受密码保护",
    );
  });

  it("renders Tier 1 webfetch canonical default-port Origin and per-hop redirect chain", () => {
    render(
      <ToolBody
        entry={{
          id: "wf-1",
          kind: "tool",
          toolId: "wf-1",
          toolName: "webfetch",
          input: { url: "https://a.example.com:443/docs/start" },
          output: JSON.stringify({
            url: "https://b.example.com/docs/final",
            status: 200,
            redirectChain: [
              "https://a.example.com/docs/start",
              "https://b.example.com/docs/final",
            ],
            text: "# Hello Docs",
          }),
          status: "done",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );

    expect(screen.getByTestId("webfetch-origin-badge")).toHaveTextContent(
      "源站：https://a.example.com",
    );
    expect(screen.getByTestId("webfetch-redirect-chain")).toHaveTextContent(
      "https://a.example.com",
    );
    expect(screen.getByTestId("webfetch-redirect-chain")).toHaveTextContent(
      "https://b.example.com",
    );
  });

  it("renders Tier 2 hideGlobs 6-rule shield, artifact delivery link, SKILL.md activation, and read_only_session_blocked", () => {
    const onOpenArtifact = vi.fn();

    // 1. ls + hideGlobs 6-rule privacy shield
    const { rerender } = render(
      <ToolBody
        entry={{
          id: "ls-1",
          kind: "tool",
          toolId: "ls-1",
          toolName: "ls",
          input: { path: "apps/desktop" },
          output: "src/\ntest/\npackage.json",
          status: "done",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    const shield = screen.getByTestId("hideglobs-shield-badge");
    expect(shield).toHaveTextContent("已按隐私护盾屏蔽 6 条敏感规则");
    fireEvent.click(screen.getByText("查看规则"));
    expect(shield).toHaveTextContent(".env");
    expect(shield).toHaveTextContent(".ssh/**");

    // 2. Artifact delivery preview link
    rerender(
      <ToolBody
        entry={{
          id: "art-1",
          kind: "tool",
          toolId: "art-1",
          toolName: "mcp__cowork__present_files",
          input: { filepaths: ["/session/outputs/report.md"] },
          status: "done",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
        onOpenArtifact={onOpenArtifact}
      />,
    );
    fireEvent.click(screen.getByTestId("artifact-preview-link-report.md"));
    expect(onOpenArtifact).toHaveBeenCalledWith("report.md");

    // 3. Progressive SKILL.md activation row
    rerender(
      <ToolBody
        entry={{
          id: "sk-1",
          kind: "tool",
          toolId: "sk-1",
          toolName: "read",
          input: { path: "resources/skills/k8s-incident-triage/SKILL.md" },
          output: "# K8s Incident Triage",
          status: "done",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("skill-activated-card")).toHaveTextContent(
      "已激活技能 · k8s-incident-triage",
    );

    // 4. Read-only Cron denial row
    rerender(
      <ToolBody
        entry={{
          id: "ro-1",
          kind: "tool",
          toolId: "ro-1",
          toolName: "read_pdf",
          input: { path: ".env.prod" },
          output:
            '{"code":"read_only_session_blocked","reason":"只读巡检禁止读取敏感路径"}',
          isError: true,
          status: "denied",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("readonly-session-blocked-row")).toHaveTextContent(
      "只读巡检禁止读取敏感路径",
    );
  });

  it("supports all 33 ops-daemon /mcp tools + k8s_read_secret_values masked reveal, mcpModelOutput pagination, and SSE cancelled state", () => {
    // 33 MCP tools + 1 internal k8s_read_secret_values = 34 entries
    expect(Object.keys(OPS_MCP_UI_REGISTRY).length).toBe(34);
    expect(OPS_MCP_UI_REGISTRY.k8s_read_secret_values).toBeDefined();
    expect(OPS_MCP_UI_REGISTRY.ssh_exec_command.risk).toBe("destructive");
    expect(OPS_MCP_UI_REGISTRY.navis_workspace_info.domain).toBe("workspace");

    // k8s_read_secret_values masked by default, revealed explicitly
    const { rerender } = render(
      <OpsMcpToolView
        entry={{
          id: "sec-1",
          kind: "tool",
          toolId: "sec-1",
          toolName: "mcp__navis__k8s_get_resource",
          input: {
            clusterId: "prod-eks",
            namespace: "payments",
            name: "db-creds",
            includeSecretValues: true,
          },
          output: JSON.stringify({
            data: { DB_PASSWORD: "super-secret-value-123" },
          }),
          status: "done",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("ops-mcp-prod-badge")).toHaveTextContent("PROD");
    expect(screen.getByTestId("secret-val-DB_PASSWORD")).not.toHaveTextContent(
      "super-secret-value-123",
    );
    fireEvent.click(screen.getByTestId("secret-reveal-btn-DB_PASSWORD"));
    expect(screen.getByTestId("secret-val-DB_PASSWORD")).toHaveTextContent(
      "super-secret-value-123",
    );

    // mcpModelOutput truncated summary expand + pagination
    const items = Array.from({ length: 15 }, (_, i) => ({
      name: `pod-${i + 1}`,
      status: "Running",
    }));
    rerender(
      <OpsMcpToolView
        entry={{
          id: "list-1",
          kind: "tool",
          toolId: "list-1",
          toolName: "mcp__navis__k8s_list_resources",
          input: { clusterId: "dev-1", gvr: "v1/pods" },
          output: JSON.stringify({
            truncated: true,
            total: 42,
            hint: "Partial page.",
            items,
          }),
          status: "done",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("mcp-truncated-panel")).toHaveTextContent(
      "15 / 共 42 项",
    );
    expect(screen.getByTestId("mcp-page-next")).toBeEnabled();
    fireEvent.click(screen.getByTestId("mcp-page-next"));
    expect(screen.getByText(/pod-11/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("mcp-truncated-expand-btn"));
    expect(screen.getByText(/pod-1\b/)).toBeInTheDocument();
    expect(screen.getByText(/pod-15/)).toBeInTheDocument();

    // SSE cancelled state renders neutral cancelled badge
    rerender(
      <OpsMcpToolView
        entry={{
          id: "sse-1",
          kind: "tool",
          toolId: "sse-1",
          toolName: "mcp__navis__k8s_helm_upgrade",
          input: { clusterId: "staging", releaseName: "api" },
          output: '{"status":"cancelled","reason":"SSE cancelled by user"}',
          cancelled: true,
          status: "denied",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("ops-mcp-cancelled-badge")).toHaveTextContent(
      "已取消",
    );
  });

  it("renders SubagentTreeCard inline when a `task` tool step is rendered", () => {
    render(
      <ToolBody
        sessionId="sess-task"
        entry={{
          id: "task-step-1",
          kind: "tool",
          toolId: "task-step-1",
          toolName: "task",
          input: {
            role: "Explore",
            description: "Inspect ingress rules",
            provider: "deepseek",
            model: "deepseek-chat",
            effort: "low",
          },
          output: JSON.stringify({
            taskId: "sub-inline-1",
            status: "done",
            summary: "Found 2 ingress rules.",
            tokens: 4200,
            costUsd: 0.0042,
          }),
          status: "done",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("subagent-card-sub-inline-1")).toBeInTheDocument();
    expect(screen.getByTestId("subagent-card-sub-inline-1")).toHaveTextContent(
      "Inspect ingress rules",
    );
  });
});

describe("Phase 2.3: Versioned 3-Channel ApprovalCard Flow", () => {
  const makeCard = (id: string, invocationId?: string) => ({
    id,
    invocationId,
    sessionId: "sess-1",
    requestId: `req-${id}`,
    toolCallId: "call_1",
    kind: "mcp_mutating" as const,
    toolName: "k8s_scale",
    title: "Scale",
    summary: "Scale deployment",
    input: { replicas: 2 },
    riskLevel: "high" as const,
    createdAt: new Date().toISOString(),
  });

  it("resolves siblings sharing a toolCallId in reverse order without deleting the other card", () => {
    const { applyCoworkEvent } = useAppStore.getState();
    const timestamp = new Date().toISOString();
    for (const id of ["A", "B"]) {
      applyCoworkEvent({
        type: "approval.requested",
        sessionId: "sess-1",
        timestamp,
        approval: makeCard(id, `inv-${id}`),
      });
    }
    useAppStore.setState({ submittingApprovalIds: { A: true, B: true } });
    const resolved = {
      type: "approval.resolved" as const,
      sessionId: "sess-1",
      approvalId: "B",
      invocationId: "inv-B",
      toolCallId: "call_1",
      outcome: "approved" as const,
      timestamp,
    };
    applyCoworkEvent(resolved);
    applyCoworkEvent({ ...resolved, invocationId: undefined });
    expect(useAppStore.getState().pendingApprovals.map((a) => a.id)).toEqual(["A"]);
    expect(useAppStore.getState().submittingApprovalIds).toEqual({ A: true });
    expect(useAppStore.getState().resolvedApprovalsById).toMatchObject({
      B: { outcome: "approved", invocationId: "inv-B" },
    });
    applyCoworkEvent({
      ...resolved,
      approvalId: "alias-A",
      invocationId: "inv-A",
      outcome: "cancelled",
    });
    expect(useAppStore.getState().pendingApprovals).toEqual([]);
    expect(useAppStore.getState().resolvedApprovalsById.A.outcome).toBe("cancelled");
  });

  it("uses a legacy toolCallId only for a unique same-session card", () => {
    const { applyCoworkEvent } = useAppStore.getState();
    const resolved = {
      type: "approval.resolved" as const,
      sessionId: "sess-1",
      approvalId: "legacy",
      toolCallId: "call_1",
      outcome: "rejected" as const,
      timestamp: new Date().toISOString(),
    };
    const cards = [makeCard("A"), makeCard("B")];
    useAppStore.setState({ pendingApprovals: cards });
    applyCoworkEvent(resolved);
    expect(useAppStore.getState().pendingApprovals).toEqual(cards);
    applyCoworkEvent({ ...resolved, approvalId: "A" });
    applyCoworkEvent({ ...resolved, approvalId: "A" });
    expect(useAppStore.getState().pendingApprovals).toEqual([cards[1]]);
    applyCoworkEvent({ ...resolved, approvalId: "other", sessionId: "sess-2" });
    expect(useAppStore.getState().pendingApprovals).toEqual([cards[1]]);
    applyCoworkEvent({ ...resolved, approvalId: "alias-B" });
    expect(useAppStore.getState().pendingApprovals).toEqual([]);
    expect(useAppStore.getState().resolvedApprovalsById.B.outcome).toBe("rejected");
  });

  it("runs full Channel B flow: edit JSON -> ban allow_always -> validationError stays open -> requiresReconfirm dual-arg audit & return-to-edit -> reconfirm with confirmToken", () => {
    const onDecide = vi.fn();
    const baseApproval = {
      id: "apr-chb-1",
      sessionId: "sess-1",
      requestId: "req-1",
      toolCallId: "tc-1",
      kind: "can_use_tool" as const,
      toolName: "bash",
      title: "执行终端命令",
      summary: "npm run test",
      input: { command: "npm run test" },
      riskLevel: "medium" as const,
      revision: 1,
      confirmToken: "tok_rev1",
      editableInput: true,
      createdAt: "2026-12-17T10:00:00.000Z",
    };

    const { rerender } = render(
      <ApprovalCard approval={baseApproval} onDecide={onDecide} />,
    );

    const card = screen.getByTestId("approval-card-apr-chb-1");
    expect(card).toHaveAttribute("data-approval-id", "apr-chb-1");
    expect(card).toHaveAttribute("data-approval-card-id", "apr-chb-1");
    expect(card).toHaveAttribute("data-approval-rail", "warning");

    // Initially allow_always is available
    expect(
      screen.getByTestId("approval-allow-always-btn-apr-chb-1"),
    ).toBeInTheDocument();

    // Enter edit mode -> allow_always is BANNED!
    fireEvent.click(screen.getByTestId("approval-edit-input-toggle"));
    expect(
      screen.queryByTestId("approval-allow-always-btn-apr-chb-1"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("approval-allow-always-banned")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("approval-edit-input-textarea"), {
      target: { value: '{"command":"rm -rf ./dist"}' },
    });
    fireEvent.click(screen.getByTestId("approval-allow-btn-apr-chb-1"));

    expect(onDecide).toHaveBeenCalledWith(
      "apr-chb-1",
      "allow",
      {
        action: "edit_and_approve",
        revision: 1,
        confirmToken: "tok_rev1",
        editedInput: { command: "rm -rf ./dist" },
      },
      { command: "rm -rf ./dist" },
    );

    // approval.updated(validation_error) -> inline red hint, card stays interactive!
    rerender(
      <ApprovalCard
        approval={{
          ...baseApproval,
          validationError: "目标路径超出已授权挂载目录",
        }}
        onDecide={onDecide}
      />,
    );
    expect(screen.getByTestId("approval-validation-error")).toHaveTextContent(
      "目标路径超出已授权挂载目录",
    );
    expect(screen.getByTestId("approval-allow-btn-apr-chb-1")).toBeEnabled();

    // approval.updated(reconfirm_required) -> revision++ & rotated confirmToken + dual-arg audit
    rerender(
      <ApprovalCard
        approval={{
          ...baseApproval,
          riskLevel: "destructive",
          revision: 2,
          confirmToken: "tok_rev2",
          requiresReconfirmation: true,
          originalInput: { command: "npm run test" },
          input: { command: "rm -rf ./dist" },
          editedInput: { command: "rm -rf ./dist" },
        }}
        onDecide={onDecide}
      />,
    );

    expect(screen.getByTestId("approval-reconfirm-audit")).toBeInTheDocument();
    expect(screen.getByTestId("approval-revision-badge")).toHaveTextContent(
      "rev #2",
    );

    // Clicking [← 返回修改] switches back to edit mode
    fireEvent.click(screen.getByTestId("approval-return-edit-btn"));
    expect(
      screen.getByTestId("approval-edit-input-textarea"),
    ).toBeInTheDocument();

    // Re-render new revision 3 in reconfirm mode and confirm with rotated confirmToken
    rerender(
      <ApprovalCard
        approval={{
          ...baseApproval,
          riskLevel: "destructive",
          revision: 3,
          confirmToken: "tok_rev3",
          requiresReconfirmation: true,
          originalInput: { command: "npm run test" },
          input: { command: "rm -rf ./tmp" },
          editedInput: { command: "rm -rf ./tmp" },
        }}
        onDecide={onDecide}
      />,
    );

    fireEvent.click(screen.getByTestId("approval-reconfirm-btn"));
    expect(onDecide).toHaveBeenLastCalledWith("apr-chb-1", "allow", {
      action: "reconfirm",
      revision: 3,
      confirmToken: "tok_rev3",
    });
  });

  it("renders Channel C upgrade_rwd warning + downgrade action and Channel A read-only without edit button", () => {
    const onDecide = vi.fn();
    const onDowngradeRwd = vi.fn();

    render(
      <ApprovalCard
        approval={{
          id: "apr-rwd-1",
          sessionId: "sess-1",
          requestId: "req-rwd",
          kind: "upgrade_rwd",
          toolName: "unlink",
          title: "升级目录权限以允许删除",
          summary: "请求将 navis-repo 升级为 rwd",
          mountId: "mnt-1",
          targetPath: "/mnt/navis/legacy.ts",
          input: { path: "/mnt/navis/legacy.ts" },
          riskLevel: "medium",
          isElevated: true,
          createdAt: "2026-12-17T10:00:00.000Z",
        }}
        onDecide={onDecide}
        onDowngradeRwd={onDowngradeRwd}
      />,
    );

    // Channel C has NO inline arg editor
    expect(
      screen.queryByTestId("approval-edit-input-toggle"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("approval-rwd-explanation")).toHaveTextContent(
      "沙箱守卫 (fsguard)",
    );
    fireEvent.click(screen.getByTestId("approval-downgrade-rwd-btn"));
    expect(onDowngradeRwd).toHaveBeenCalledWith("mnt-1");
  });

  it("renders all 4 terminal outcomes (approved | rejected | cancelled | timed_out) distinctly", () => {
    const outcomes: Array<{ outcome: ApprovalResolvedOutcome; label: string }> = [
      { outcome: "approved", label: "已批准" },
      { outcome: "rejected", label: "已拒绝" },
      { outcome: "cancelled", label: "已取消" },
      { outcome: "timed_out", label: "已超时" },
    ];

    for (const item of outcomes) {
      cleanup();
      render(
        <ApprovalCard
          approval={{
            id: `apr-${item.outcome}`,
            sessionId: "sess-1",
            requestId: "req-1",
            kind: "can_use_tool",
            toolName: "bash",
            title: "命令审批",
            summary: "ls -la",
            input: { command: "ls -la" },
            riskLevel: "low",
            createdAt: "2026-12-17T10:00:00.000Z",
          }}
          outcome={item.outcome}
          onDecide={vi.fn()}
        />,
      );
      expect(
        screen.getByTestId(`approval-outcome-badge-${item.outcome}`),
      ).toHaveTextContent(item.label);
    }
  });
});

describe("Phase 2.3: SubagentTreeCard (R22 All 4 Terminal States + Cross-Provider + 160ms Cap)", () => {
  it("caps stagger delay at 160ms (0.16s)", () => {
    expect(computeStaggerDelay(0)).toBe(0);
    expect(computeStaggerDelay(2)).toBeCloseTo(0.08);
    expect(computeStaggerDelay(4)).toBeCloseTo(0.16);
    expect(computeStaggerDelay(20)).toBeCloseTo(0.16);
  });

  it("renders all 4 R22 terminal states, preserves truncated partial output, displays Provider·Model·Effort + cross-provider + USD cost, and handles Stop", () => {
    const onStop = vi.fn();

    // 1. Running with individual Stop + cross-provider chip
    const { rerender } = render(
      <SubagentTreeCard
        sessionId="sess-1"
        parentProvider="anthropic"
        onStop={onStop}
        entry={{
          id: "sub-1",
          kind: "subagent",
          taskId: "sub-1",
          title: "检索集群状态",
          role: "Explore",
          provider: "deepseek",
          model: "deepseek-chat",
          effort: "low",
          status: "running",
          progress: ["kubectl get pods"],
          tokens: 8200,
          costUsd: 0.0085,
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );

    expect(screen.getByTestId("subagent-model-chip-sub-1")).toHaveTextContent(
      "deepseek · deepseek-chat · low",
    );
    expect(screen.getByTestId("subagent-cross-provider-badge")).toHaveTextContent(
      "跨商",
    );
    expect(screen.getByTestId("subagent-metrics-sub-1")).toHaveTextContent(
      "$0.0085",
    );
    fireEvent.click(screen.getByRole("button", { name: "停止子智能体" }));
    expect(onStop).toHaveBeenCalledWith("sub-1");

    // 2. Green `done`
    rerender(
      <SubagentTreeCard
        sessionId="sess-1"
        entry={{
          id: "sub-done",
          kind: "subagent",
          taskId: "sub-done",
          title: "完成检查",
          role: "Plan",
          status: "done",
          progress: [],
          summary: "所有检查均已通过。",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("subagent-status-sub-done")).toHaveTextContent(
      "已完成",
    );

    // 3. Amber `truncated` preserving expandable partial output
    rerender(
      <SubagentTreeCard
        sessionId="sess-1"
        entry={{
          id: "sub-trunc",
          kind: "subagent",
          taskId: "sub-trunc",
          title: "汇总长日志",
          role: "Review",
          status: "truncated",
          stopReason: "length",
          truncated: true,
          progress: [],
          summary: "PARTIAL_FINDING_LINE_42",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("subagent-status-sub-trunc")).toHaveTextContent(
      "已截断 · 达到上限",
    );
    fireEvent.click(screen.getByText("展开部分输出"));
    expect(screen.getByTestId("subagent-truncated-banner-sub-trunc")).toBeInTheDocument();
    expect(screen.getByTestId("subagent-output-sub-trunc")).toHaveTextContent(
      "PARTIAL_FINDING_LINE_42",
    );

    // 4. Red `error` showing diagnostic summary (never placeholder "Subagent completed.")
    rerender(
      <SubagentTreeCard
        sessionId="sess-1"
        entry={{
          id: "sub-err",
          kind: "subagent",
          taskId: "sub-err",
          title: "审计策略",
          role: "Review",
          status: "error",
          stopReason: "error",
          progress: [],
          summary: "400 Bad Request: invalid_request_error",
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("subagent-status-sub-err")).toHaveTextContent(
      "失败",
    );
    expect(screen.getByTestId("subagent-error-preview-sub-err")).toHaveTextContent(
      "400 Bad Request: invalid_request_error",
    );

    // 5. Neutral `stopped`
    rerender(
      <SubagentTreeCard
        sessionId="sess-1"
        entry={{
          id: "sub-stop",
          kind: "subagent",
          taskId: "sub-stop",
          title: "中止任务",
          role: "General",
          status: "stopped",
          progress: [],
          timestamp: "2026-12-17T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByTestId("subagent-status-sub-stop")).toHaveTextContent(
      "已中止",
    );
  });
});

describe("Phase 2.3: 5-Tab InspectorDrawer (360px), 28px Running Strip & Context-Aware ChatEmptyStage", () => {
  it("renders 360px 5-tab InspectorDrawer with hideGlobs shield, tasks tab, context tab, and Running Strip bridge", async () => {
    const mockSession: CoworkSession = {
      id: "sess-insp-1",
      title: "排障会话",
      profileId: "p1",
      model: "claude-sonnet-4",
      permissionMode: "auto",
      executionMode: "vm",
      status: "running",
      pendingApprovals: 0,
      mountCount: 1,
      outputCount: 0,
      workspaceDir: "/tmp/ws",
      uploads: [],
      mounts: [
        {
          id: "m1",
          name: "navis-repo",
          hostPath: "E:\\project\\navis",
          vmPath: "/mnt/navis",
          mode: "rw",
          addedAt: "2026-12-17T10:00:00.000Z",
        },
      ],
      outputs: [],
      timeline: [],
      createdAt: "2026-12-17T10:00:00.000Z",
      updatedAt: "2026-12-17T10:00:00.000Z",
    };

    vi.stubGlobal("navis", {
      cowork: {
        listBackgroundTasks: async () => [
          {
            sessionId: "sess-insp-1",
            taskId: "bg-99",
            command: "vitest --watch",
            startedAt: new Date().toISOString(),
            status: "running",
            output: "running tests...",
          },
        ],
        stopBackgroundTask: async () => ({ ok: true }),
        workspaceDiff: async () => "",
        getContextSnapshot: async () => ({
          contextWindow: 200000,
          totalTokens: 50000,
          percent: 25,
          breakdown: {
            systemAndRules: 10000,
            history: 25000,
            toolCache: 10000,
            reasoning: 5000,
          },
          loadedAgentsFiles: [
            { path: "AGENTS.md", bytes: 1024, preview: "Workspace rules" },
          ],
          activeSkills: [],
          compactionAnchors: [],
        }),
        getSessionTree: async () => ({
          sessionId: "sess-insp-1",
          activeLeafId: "n1",
          branchCount: 1,
          nodes: [
            {
              id: "n1",
              parentId: null,
              type: "message",
              role: "user",
              preview: "检查集群",
              timestamp: "2026-12-17T10:00:00.000Z",
              children: [],
              isActiveBranch: true,
            },
          ],
        }),
      },
    });

    useAppStore.setState({
      activeSessionId: "sess-insp-1",
      activeSession: mockSession,
      inspectorOpen: true,
      inspectorTab: "workspace",
    });

    render(
      <>
        <TaskActivity />
        <InspectorDrawer />
      </>,
    );

    const drawer = screen.getByTestId("inspector-drawer");
    expect(drawer).toHaveStyle({ width: "360px" });
    expect(screen.getByTestId("inspector-tab-workspace")).toBeInTheDocument();
    expect(screen.getByTestId("inspector-tab-outputs")).toBeInTheDocument();
    expect(screen.getByTestId("inspector-tab-changes")).toBeInTheDocument();
    expect(screen.getByTestId("inspector-tab-tasks")).toBeInTheDocument();
    expect(screen.getByTestId("inspector-tab-context")).toBeInTheDocument();
    expect(screen.getByTestId("inspector-hideglobs-shield")).toHaveTextContent(
      "已屏蔽 6 条敏感规则",
    );

    // 28px Running Strip appears and jumps Inspector to Tasks tab
    const strip = await screen.findByTestId("task-running-strip");
    expect(strip).toHaveClass("h-7");
    fireEvent.click(screen.getByTestId("task-strip-open-inspector"));
    await waitFor(() =>
      expect(screen.getByTestId("inspector-tasks-panel")).toBeInTheDocument(),
    );

    // Switch to Context tab
    fireEvent.click(screen.getByTestId("inspector-tab-context"));
    await waitFor(() =>
      expect(screen.getByTestId("inspector-context-panel")).toBeInTheDocument(),
    );
  });

  it("renders context-aware ChatEmptyStage reflecting K8s cluster/namespace, SSH host, VM mode, and read-only session", () => {
    const onSelectSuggestion = vi.fn();
    render(
      <ChatEmptyStage
        greeting="晚上好"
        draft=""
        sessionApprovals={[]}
        sessionDialogs={[]}
        persistentComposer={<div data-testid="mock-composer" />}
        contextOverride={{
          k8sClusterName: "prod-eks",
          k8sNamespace: "payments",
          sshHostAlias: "bastion-hz-01",
          executionMode: "vm",
          readOnlySession: true,
          mountName: "navis-repo",
        }}
        onDecideApproval={vi.fn()}
        onAnswerDialog={vi.fn()}
        onSelectSuggestion={onSelectSuggestion}
      />,
    );

    expect(screen.getByTestId("empty-context-mode")).toHaveTextContent("VM 沙箱");
    expect(screen.getByTestId("empty-context-readonly")).toHaveTextContent(
      "只读会话",
    );
    expect(screen.getByTestId("empty-context-k8s")).toHaveTextContent(
      "prod-eks / payments",
    );
    expect(screen.getByTestId("empty-context-ssh")).toHaveTextContent(
      "bastion-hz-01",
    );

    const k8sSuggestion = screen.getByText("巡检 prod-eks 异常 Pod");
    fireEvent.click(k8sSuggestion);
    expect(onSelectSuggestion).toHaveBeenCalledWith(
      expect.stringContaining("prod-eks"),
    );
  });
});

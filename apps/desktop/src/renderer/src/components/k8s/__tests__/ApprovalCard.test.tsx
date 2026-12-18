// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { PendingApproval } from "@navis/ipc-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../YamlEditorTab", () => ({
  MonacoDiffModal: ({
    open,
    title,
    subtitle,
    unifiedDiff,
    onClose,
  }: {
    open: boolean;
    title?: string;
    subtitle?: string;
    unifiedDiff?: string;
    onClose: () => void;
  }) =>
    open ? (
      <div role="dialog" aria-label={title ?? "diff"} data-testid="mock-monaco-diff-modal">
        <div>{title}</div>
        <div>{subtitle}</div>
        <pre data-testid="mock-monaco-unified-diff">{unifiedDiff}</pre>
        <button type="button" onClick={onClose}>
          关闭
        </button>
      </div>
    ) : null,
}));

import { ApprovalCard } from "../../ApprovalCard";

afterEach(() => {
  cleanup();
});

describe("ApprovalCard", () => {
  it("renders title, clusterId pill, inline +/- diffPreview, and opens lazy MonacoDiffModal", async () => {
    const approval: PendingApproval = {
      id: "apr-k8s-1",
      sessionId: "cw-1",
      requestId: "req-1",
      kind: "mcp_mutating",
      toolName: "mcp__navis__k8s_apply_yaml",
      title: "确认 Server-Side Apply 变更 Deployment/web",
      summary: "将副本数从 2 扩缩至 4（Dry-Run 已通过）",
      clusterId: "prod-us-east-1",
      input: { namespace: "default", name: "web" },
      diffPreview: [
        "--- live/apps/v1/Deployment/web",
        "+++ dryrun/apps/v1/Deployment/web",
        "@@ -10,3 +10,3 @@",
        " spec:",
        "-  replicas: 2",
        "+  replicas: 4",
      ].join("\n"),
      riskLevel: "high",
      createdAt: "2026-12-15T00:00:00Z",
    };

    const onDecide = vi.fn();
    render(<ApprovalCard approval={approval} onDecide={onDecide} />);

    // Title & clusterId pill
    expect(
      screen.getByText("确认 Server-Side Apply 变更 Deployment/web"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("approval-cluster-pill")).toHaveTextContent(
      "prod-us-east-1",
    );

    // Inline +/- diffPreview lines rendered
    expect(screen.getByText(/-\s+replicas: 2/)).toBeInTheDocument();
    expect(screen.getByText(/\+\s+replicas: 4/)).toBeInTheDocument();

    // Monaco diff modal is not mounted until button is clicked
    expect(
      screen.queryByTestId("mock-monaco-diff-modal"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("查看完整对比 (Monaco)"));

    const modal = await screen.findByTestId("mock-monaco-diff-modal");
    expect(modal).toBeInTheDocument();
    expect(screen.getByTestId("mock-monaco-unified-diff")).toHaveTextContent(
      /\+\s+replicas: 4/,
    );

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
  });

  it("hides allow_always for destructive risk, ignores standalone window hotkeys (R13), and triggers Allow/Deny on button clicks", () => {
    const approval: PendingApproval = {
      id: "apr-k8s-destructive",
      sessionId: "cw-1",
      requestId: "req-2",
      kind: "mcp_mutating",
      toolName: "mcp__navis__k8s_delete_resource",
      title: "确认删除 Deployment/web",
      summary: "将从 production 命名空间删除 Deployment/web",
      clusterId: "prod-us-east-1",
      input: { namespace: "production", name: "web" },
      riskLevel: "destructive",
      createdAt: "2026-12-15T00:00:00Z",
    };

    const onDecide = vi.fn();
    render(<ApprovalCard approval={approval} onDecide={onDecide} />);

    // allow_always ("本会话允许") must not be rendered for destructive approvals
    expect(screen.queryByText("本会话允许")).not.toBeInTheDocument();
    const allowBtn = screen.getByTestId(
      "approval-allow-btn-apr-k8s-destructive",
    );
    const denyBtn = screen.getByTestId("approval-deny-btn-apr-k8s-destructive");
    expect(allowBtn).toBeInTheDocument();
    expect(denyBtn).toBeInTheDocument();

    // R13: standalone ApprovalCard must NOT bind per-card window keydown hotkeys
    // (centralized shell arbiter routing is verified in phase1ShellKeepAliveR13.test.tsx)
    fireEvent.keyDown(window, { key: "1" });
    fireEvent.keyDown(window, { key: "2" });
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
    expect(onDecide).not.toHaveBeenCalled();

    // Direct button clicks invoke onDecide cleanly
    fireEvent.click(allowBtn);
    expect(onDecide).toHaveBeenCalledWith("apr-k8s-destructive", "allow");

    fireEvent.click(denyBtn);
    expect(onDecide).toHaveBeenCalledWith(
      "apr-k8s-destructive",
      "deny",
      undefined,
    );
  });
});

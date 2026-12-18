// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import fs from "node:fs";
import path from "node:path";
import type {
  ContextSnapshot,
  CoworkSession,
  DiagnosticContextAttachment,
  ModelProfile,
  NavisPreloadApi,
  OutputArtifact,
  QueuedMessageItem,
  SessionTreeSnapshot,
  SkillInfo,
} from "@navis/ipc-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SendMessageRequestSchema } from "@navis/ipc-contract";
import { ModelsTab } from "../src/renderer/src/components/settings/tabs/ModelsTab";
import { getEnabledModelsForProfile } from "../src/renderer/src/lib/modelConfig";
import { CoworkWorkspace } from "../src/renderer/src/components/CoworkWorkspace";
import { navisToast } from "../src/renderer/src/lib/feedback/toast";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AssistantMessageItem,
  UserMessageItem,
} from "../src/renderer/src/components/chat/ChatMessageItem";
import { CodexPowerSlider } from "../src/renderer/src/components/CodexPowerSlider";
import { ComposerAttachmentsBar } from "../src/renderer/src/components/composer/ComposerAttachmentsBar";
import { ComposerContextGauge } from "../src/renderer/src/components/composer/ComposerContextGauge";
import { ComposerQueueBar } from "../src/renderer/src/components/composer/ComposerQueueBar";
import { EFFORT_OPTIONS } from "../src/renderer/src/components/composer/ModelThinkingPopover";
import {
  buildSlashCommandList,
  SlashCommandMenu,
} from "../src/renderer/src/components/composer/SlashCommandMenu";
import { DiagnosticContextCard } from "../src/renderer/src/components/DiagnosticContextCard";
import { SessionTreePopover } from "../src/renderer/src/components/SessionTreePopover";
import type { NavisUIMessage } from "../src/renderer/src/lib/chat/navisUIMessage";
import { resetAllSessionChats } from "../src/renderer/src/lib/chat/sessionChatRegistry";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

function createTestSession(
  overrides: Partial<CoworkSession> = {},
): CoworkSession {
  return {
    id: "sess-p2-1",
    title: "Phase 2 Test Session",
    createdAt: "2026-12-17T10:00:00.000Z",
    updatedAt: "2026-12-17T10:00:00.000Z",
    profileId: "anthropic-api",
    model: "claude-sonnet-4-5",
    permissionMode: "ask",
    executionMode: "local",
    mountCount: 0,
    outputCount: 0,
    workspaceDir: "C:\\workspace\\sess-p2-1",
    status: "running",
    mounts: [],
    uploads: [],
    outputs: [],
    timeline: [],
    pendingApprovals: 0,
    ...overrides,
  };
}

function createSampleProfiles(): ModelProfile[] {
  return [
    {
      id: "anthropic-api",
      name: "Anthropic API",
      track: "api-key",
      provider: "anthropic",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-5",
      availableModels: ["claude-sonnet-4-5", "claude-opus-4-6"],
      authHeader: "x-api-key",
      hasApiKey: true,
      isPreset: false,
    },
    {
      id: "openai-api",
      name: "OpenAI API",
      track: "api-key",
      provider: "openai",
      protocol: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.4",
      availableModels: ["gpt-5.4"],
      authHeader: "bearer",
      hasApiKey: true,
      isPreset: false,
    },
  ];
}

function createMinimalNavisMock(overrides?: {
  cowork?: Record<string, unknown>;
  approval?: Record<string, unknown>;
}): NavisPreloadApi {
  return {
    window: {
      minimize: vi.fn(async () => undefined),
      maximize: vi.fn(async () => false),
      close: vi.fn(async () => undefined),
      isMaximized: vi.fn(async () => false),
      getPlatformInfo: vi.fn(async () => ({
        platform: "win32" as const,
        arch: "x64",
        osRelease: "10.0",
        appVersion: "0.3.0",
        electronVersion: "45.7.0",
        nodeVersion: "24.13.1",
        nativeAddonLoaded: true,
        material: "mica" as const,
      })),
      openPath: vi.fn(async () => ({ ok: true })),
      openExternal: vi.fn(async () => ({ ok: true })),
      selectFolder: vi.fn(async () => null),
      selectFiles: vi.fn(async () => []),
    },
    cowork: {
      listSessions: vi.fn(async () => []),
      createSession: vi.fn(async () => createTestSession()),
      getSession: vi.fn(async () => createTestSession()),
      renameSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => ({ ok: true })),
      sendMessage: vi.fn(async () => ({ ok: true })),
      interruptSession: vi.fn(async () => ({ ok: true })),
      setModel: vi.fn(async () => createTestSession()),
      setPermissionMode: vi.fn(async () => createTestSession()),
      setThinkingConfig: vi.fn(async () => createTestSession()),
      addFolderMount: vi.fn(),
      updateFolderMountMode: vi.fn(),
      uploadFiles: vi.fn(async () => []),
      removeUploadedFile: vi.fn(async () => ({ ok: true })),
      uploadPastedFile: vi.fn(),
      regenerateTurn: vi.fn(async () => ({ ok: true })),
      editAndResend: vi.fn(async () => ({ ok: true })),
      steerMessage: vi.fn(async () => ({ ok: true, delivered: true })),
      listBackgroundTasks: vi.fn(async () => []),
      stopBackgroundTask: vi.fn(async () => ({ ok: true })),
      stopSubagent: vi.fn(async () => ({ ok: true })),
      workspaceDiff: vi.fn(async () => ""),
      listOutputs: vi.fn(async () => []),
      readOutputPreview: vi.fn(),
      exportOutput: vi.fn(async () => ({ ok: true })),
      searchTranscripts: vi.fn(async () => []),
      compactSession: vi.fn(async () => ({
        ok: true,
        compacted: true,
        beforeTokens: 120000,
        afterTokens: 24000,
      })),
      enqueueFollowUp: vi.fn(async () => ({ ok: true })),
      dispatchNextQueued: vi.fn(async () => ({ ok: true })),
      reorderQueue: vi.fn(async () => ({ ok: true })),
      updateQueued: vi.fn(async () => ({ ok: true })),
      promoteQueuedToSteer: vi.fn(async () => ({ ok: true })),
      resumeQueue: vi.fn(async () => ({ ok: true })),
      removeQueued: vi.fn(async () => ({ ok: true })),
      getContextSnapshot: vi.fn(async () => ({
        contextWindow: 200000,
        totalTokens: 132000,
        percent: 66,
        breakdown: {
          systemAndRules: 16000,
          history: 72000,
          toolCache: 36000,
          reasoning: 8000,
        },
        loadedAgentsFiles: [
          {
            path: "AGENTS.md",
            bytes: 1240,
            preview: "Always run npm run check after edits.",
          },
        ],
        activeSkills: [
          {
            id: "k8s-triage",
            name: "K8s Triage",
            path: "skills/k8s-triage/SKILL.md",
          },
        ],
        compactionAnchors: [],
      })),
      getSessionTree: vi.fn(async (req: { sessionId: string }) => ({
        sessionId: req.sessionId,
        activeLeafId: null,
        branchCount: 0,
        nodes: [],
      })),
      navigateBranch: vi.fn(async () => ({ ok: true, activeLeafId: "n-1" })),
      forkSession: vi.fn(async () => ({
        ok: true,
        session: createTestSession({
          id: "sess-forked-1",
          title: "Phase 2 Test Session (分支)",
        }),
      })),
      onEvent: vi.fn(() => () => undefined),
      ...(overrides?.cowork ?? {}),
    },
    approval: {
      listPending: vi.fn(async () => ({ approvals: [], dialogs: [] })),
      decide: vi.fn(async () => ({ ok: true, retained: true })),
      answerDialog: vi.fn(async () => ({ ok: true })),
      ...(overrides?.approval ?? {}),
    },
  } as unknown as NavisPreloadApi;
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetAllSessionChats();
  delete (window as unknown as { navis?: unknown }).navis;
  useAppStore.setState({
    activeSessionId: null,
    activeSession: null,
    sessions: [],
    pendingApprovals: [],
    submittingApprovalIds: {},
    resolvedApprovalsById: {},
    pendingDialogs: [],
    queueBySession: {},
    queuedBySession: {},
    sessionTreeBySession: {},
    contextSnapshotBySession: {},
    compactionBySession: {},
    activatedSkillsBySession: {},
    toolDeltasByToolId: {},
    forkOriginBySession: {},
    profiles: [],
  });
});

/* -------------------------------------------------------------------------- */
/*  1. R11 Queue Coordinator: Zero auto-timer, unwinding lock, locked starting*/
/* -------------------------------------------------------------------------- */

describe("Phase 2 R11: Queue Coordinator & ComposerQueueBar", () => {
  it("NEVER auto-dispatches queued messages after Stop/abort even when fake timers advance 10s", async () => {
    vi.useFakeTimers();
    const api = createMinimalNavisMock();
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    const session = createTestSession({ id: "sess-r11", status: "running" });
    useAppStore.setState({
      activeSessionId: session.id,
      activeSession: session,
      sessions: [session],
    });

    // Authoritative queue.updated with 2 queued items
    useAppStore.getState().applyCoworkEvent({
      type: "queue.updated",
      sessionId: session.id,
      timestamp: "2026-12-17T10:01:00.000Z",
      steering: [],
      followUp: [
        {
          id: "q-1",
          text: "First queued task",
          attachments: ["spec.pdf"],
          createdAt: "2026-12-17T10:00:10.000Z",
          status: "queued",
        },
        {
          id: "q-2",
          text: "Second queued task",
          createdAt: "2026-12-17T10:00:20.000Z",
          status: "queued",
        },
      ],
      paused: false,
      unwinding: false,
      canResume: true,
    });

    // Trigger Stop/abort + cancelled turn.done
    await useAppStore.getState().interruptActiveSession();
    useAppStore.getState().applyCoworkEvent({
      type: "turn.done",
      sessionId: session.id,
      timestamp: "2026-12-17T10:01:02.000Z",
      status: "cancelled",
      isError: false,
    });

    // Advance fake timers 10 seconds -> MUST NOT auto-dispatch!
    await vi.advanceTimersByTimeAsync(10_000);

    expect(api.cowork.sendMessage).not.toHaveBeenCalled();
    expect(api.cowork.dispatchNextQueued).not.toHaveBeenCalled();
    const qState = useAppStore.getState().queueBySession[session.id];
    expect(qState?.paused).toBe(true);
    expect(qState?.followUp).toHaveLength(2);
    expect(qState?.followUp[0]?.attachments).toEqual(["spec.pdf"]);

    // Verify deleted legacy `sendNextQueued` does not exist on store
    expect(
      (useAppStore.getState() as unknown as Record<string, unknown>)
        .sendNextQueued,
    ).toBeUndefined();
  });

  it("disables Resume button while unwinding=true and re-enables when unwinding=false & canResume=true", () => {
    const onResume = vi.fn();
    const items: QueuedMessageItem[] = [
      {
        id: "q-1",
        text: "Verify cluster health",
        attachments: ["diag.json"],
        createdAt: "2026-12-17T10:00:00.000Z",
        status: "queued",
        lastStartError: "API 租约已过期",
      },
    ];

    const { rerender } = render(
      <ComposerQueueBar
        items={items}
        isStreaming={false}
        paused={true}
        unwinding={true}
        canResume={false}
        onResumeQueue={onResume}
        onRemoveItem={vi.fn()}
      />,
    );

    const resumeBtn = screen.getByTestId("queue-resume-btn");
    expect(resumeBtn).toBeDisabled();
    expect(resumeBtn).toHaveTextContent("正在中止上一回合");
    expect(screen.getByTestId("queue-start-error-banner")).toHaveTextContent(
      "API 租约已过期",
    );
    fireEvent.click(resumeBtn);
    expect(onResume).not.toHaveBeenCalled();

    // Promote-to-steer MUST be disabled when session is idle (isStreaming=false)
    expect(screen.getByTestId("queue-promote-steer-btn")).toBeDisabled();

    // Re-broadcast settled unwinding=false, canResume=true
    rerender(
      <ComposerQueueBar
        items={items}
        isStreaming={false}
        paused={true}
        unwinding={false}
        canResume={true}
        onResumeQueue={onResume}
        onRemoveItem={vi.fn()}
      />,
    );

    const enabledBtn = screen.getByTestId("queue-resume-btn");
    expect(enabledBtn).not.toBeDisabled();
    expect(enabledBtn).toHaveTextContent("继续发送下一条");
    fireEvent.click(enabledBtn);
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it("pins locked starting row above movable queued rows and guards Alt+Up/Down keyboard reorder + inline edit", () => {
    const onReorder = vi.fn();
    const onEdit = vi.fn();
    const onPromote = vi.fn();
    const onRemove = vi.fn();

    const items: QueuedMessageItem[] = [
      {
        id: "A",
        text: "Locked starting item",
        createdAt: "2026-12-17T10:00:00.000Z",
        status: "starting",
      },
      {
        id: "B",
        text: "First movable queued item",
        createdAt: "2026-12-17T10:00:01.000Z",
        status: "queued",
      },
      {
        id: "C",
        text: "Second movable queued item",
        createdAt: "2026-12-17T10:00:02.000Z",
        status: "queued",
      },
    ];

    render(
      <ComposerQueueBar
        items={items}
        isStreaming={true}
        paused={false}
        onReorder={onReorder}
        onEditItem={onEdit}
        onPromoteToSteer={onPromote}
        onRemoveItem={onRemove}
      />,
    );

    const lockedList = screen.getByTestId("composer-queue-locked-list");
    const movableList = screen.getByTestId("composer-queue-movable-list");
    expect(lockedList).toHaveTextContent("Locked starting item");
    expect(lockedList).toHaveTextContent("启动中");
    expect(movableList).not.toHaveTextContent("Locked starting item");

    // Locked list precedes movable list in DOM order
    expect(
      lockedList.compareDocumentPosition(movableList) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Alt+ArrowUp on B (first movable item right after locked A) MUST be a no-op!
    const dragHandleB = screen.getByTestId("queue-drag-handle-B");
    fireEvent.keyDown(dragHandleB, { key: "ArrowUp", altKey: true });
    expect(onReorder).not.toHaveBeenCalled();

    // Alt+ArrowDown on B swaps B and C while keeping locked A pinned at index 0!
    fireEvent.keyDown(dragHandleB, { key: "ArrowDown", altKey: true });
    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(onReorder.mock.calls[0][0].map((i: QueuedMessageItem) => i.id)).toEqual([
      "A",
      "C",
      "B",
    ]);

    // Inline edit B
    fireEvent.click(screen.getByTestId("queue-edit-btn-B"));
    const editInput = screen.getByTestId("queue-edit-input-B");
    fireEvent.change(editInput, { target: { value: "Edited item B" } });
    fireEvent.keyDown(editInput, { key: "Enter" });
    expect(onEdit).toHaveBeenCalledWith("B", "Edited item B");
  });
});

/* -------------------------------------------------------------------------- */
/*  2. R06 Channel B Approval Protocol: No optimistic deletion                */
/* -------------------------------------------------------------------------- */

describe("Phase 2 R06: Channel B ApprovalCard store lifecycle", () => {
  it("never optimistically deletes Channel B card, updates in-place on approval.updated, and removes only on approval.resolved", async () => {
    const decideSpy = vi.fn(async () => ({ ok: true, retained: true }));
    const api = createMinimalNavisMock({ approval: { decide: decideSpy } });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    const session = createTestSession({
      id: "sess-r06",
      status: "waiting_approval",
      timeline: [
        {
          id: "tl-bash-1",
          kind: "tool",
          toolId: "tc-1",
          toolName: "bash",
          input: { command: "rm -rf ./tmp" },
          status: "awaiting_approval",
          timestamp: "2026-12-17T10:00:00.000Z",
        },
      ],
    });
    useAppStore.setState({
      activeSessionId: session.id,
      activeSession: session,
      sessions: [session],
    });

    // 1. approval.requested arrives
    useAppStore.getState().applyCoworkEvent({
      type: "approval.requested",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:01.000Z",
      approval: {
        id: "apr-chb-1",
        sessionId: session.id,
        requestId: "req-1",
        toolCallId: "tc-1",
        kind: "can_use_tool",
        toolName: "bash",
        title: "执行 Shell 命令",
        summary: "清理临时目录",
        input: { command: "rm -rf ./tmp" },
        riskLevel: "medium",
        createdAt: "2026-12-17T10:00:01.000Z",
        revision: 1,
        confirmToken: "tok-v1",
        editableInput: true,
      },
    });
    expect(useAppStore.getState().pendingApprovals).toHaveLength(1);

    // 2. Submit edit_and_approve -> MUST keep card mounted and force decision="allow" (banning allow_always)
    await useAppStore.getState().decideApproval("apr-chb-1", "allow_always", {
      action: "edit_and_approve",
      revision: 1,
      confirmToken: "tok-v1",
      editedInput: { command: "rm -rf /prod/data" },
    });

    expect(decideSpy).toHaveBeenCalledWith({
      approvalId: "apr-chb-1",
      action: "edit_and_approve",
      decision: "allow",
      revision: 1,
      confirmToken: "tok-v1",
      updatedInput: { command: "rm -rf /prod/data" },
    });
    // Card MUST STILL BE MOUNTED!
    expect(useAppStore.getState().pendingApprovals).toHaveLength(1);

    // 3. approval.updated (validation_error) updates card in-place
    useAppStore.getState().applyCoworkEvent({
      type: "approval.updated",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:02.000Z",
      approvalId: "apr-chb-1",
      toolCallId: "tc-1",
      revision: 2,
      confirmToken: "tok-v2",
      status: "validation_error",
      validationError: "命令参数缺少必填字段",
    });
    const afterValErr = useAppStore.getState().pendingApprovals[0];
    expect(afterValErr?.revision).toBe(2);
    expect(afterValErr?.confirmToken).toBe("tok-v2");
    expect(afterValErr?.validationError).toBe("命令参数缺少必填字段");

    // 4. approval.updated (reconfirm_required) escalates risk and disables allow_always in-place
    useAppStore.getState().applyCoworkEvent({
      type: "approval.updated",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:03.000Z",
      approvalId: "apr-chb-1",
      toolCallId: "tc-1",
      revision: 3,
      confirmToken: "tok-v3",
      status: "reconfirm_required",
      riskLevel: "destructive",
      input: { command: "rm -rf /prod/data" },
      originalInput: { command: "rm -rf ./tmp" },
      requiresReconfirmation: true,
    });
    const afterReconfirm = useAppStore.getState().pendingApprovals[0];
    expect(afterReconfirm?.revision).toBe(3);
    expect(afterReconfirm?.confirmToken).toBe("tok-v3");
    expect(afterReconfirm?.validationError).toBeUndefined();
    expect(afterReconfirm?.riskLevel).toBe("destructive");
    expect(afterReconfirm?.requiresReconfirm).toBe(true);
    expect(afterReconfirm?.allowAlwaysAllowed).toBe(false);
    expect(afterReconfirm?.editedInput).toEqual({ command: "rm -rf /prod/data" });

    // 5. approval.resolved removes card and records terminal outcome
    useAppStore.getState().applyCoworkEvent({
      type: "approval.resolved",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:04.000Z",
      approvalId: "apr-chb-1",
      toolCallId: "tc-1",
      outcome: "approved",
      edited: true,
      originalInput: { command: "rm -rf ./tmp" },
      editedInput: { command: "rm -rf /prod/data" },
    });
    expect(useAppStore.getState().pendingApprovals).toHaveLength(0);
    expect(
      useAppStore.getState().resolvedApprovalsById["apr-chb-1"]?.outcome,
    ).toBe("approved");
    const tlTool = useAppStore.getState().activeSession?.timeline[0];
    expect(tlTool?.kind === "tool" && tlTool.status).toBe("running");
  });

  it("consumes all frozen 0.3 events (session.tree.updated, compaction.status, skill.activated, tool.delta, subagent truncated)", () => {
    const session = createTestSession({ id: "sess-ev" });
    useAppStore.setState({
      activeSessionId: session.id,
      activeSession: session,
      sessions: [session],
    });

    const { applyCoworkEvent } = useAppStore.getState();

    applyCoworkEvent({
      type: "session.tree.updated",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:00.000Z",
      activeLeafId: "leaf-2",
      branchCount: 3,
      nodes: [
        {
          id: "leaf-2",
          parentId: null,
          type: "message",
          role: "assistant",
          preview: "Active branch",
          timestamp: "2026-12-17T10:00:00.000Z",
          children: [],
          isActiveBranch: true,
        },
      ],
    });
    expect(useAppStore.getState().activeSession?.activeLeafId).toBe("leaf-2");
    expect(
      useAppStore.getState().sessionTreeBySession[session.id]?.branchCount,
    ).toBe(3);

    applyCoworkEvent({
      type: "compaction.status",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:01.000Z",
      phase: "completed",
      reason: "manual",
      tokensBefore: 140000,
      tokensAfter: 30000,
    });
    expect(useAppStore.getState().activeSession?.contextTokens).toBe(30000);
    expect(
      useAppStore.getState().compactionBySession[session.id]?.phase,
    ).toBe("completed");

    applyCoworkEvent({
      type: "skill.activated",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:02.000Z",
      skillName: "k8s-triage",
      skillPath: "skills/k8s-triage/SKILL.md",
      toolCallId: "tc-sk-1",
    });
    expect(
      useAppStore.getState().activatedSkillsBySession[session.id],
    ).toHaveLength(1);

    applyCoworkEvent({
      type: "tool.delta",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:03.000Z",
      toolCallId: "tc-pdf-1",
      toolName: "read_pdf",
      stream: "progress",
      delta: "",
      page: 3,
      totalPages: 12,
    });
    expect(useAppStore.getState().toolDeltasByToolId["tc-pdf-1"]).toMatchObject(
      { page: 3, totalPages: 12 },
    );

    applyCoworkEvent({
      type: "subagent.started",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:04.000Z",
      taskId: "sub-1",
      title: "Audit logs",
      provider: "deepseek",
      model: "deepseek-chat",
      effort: "low",
    });
    applyCoworkEvent({
      type: "subagent.done",
      sessionId: session.id,
      timestamp: "2026-12-17T10:00:08.000Z",
      taskId: "sub-1",
      status: "truncated",
      summary: "Partial output preserved",
      costUsd: 0.012,
      truncated: true,
      incomplete: true,
      stopReason: "length",
    });
    const subEntry = useAppStore
      .getState()
      .activeSession?.timeline.find((e) => e.kind === "subagent");
    expect(subEntry).toMatchObject({
      provider: "deepseek",
      model: "deepseek-chat",
      effort: "low",
      status: "truncated",
      costUsd: 0.012,
      truncated: true,
      incomplete: true,
      summary: "Partial output preserved",
    });
  });
});

/* -------------------------------------------------------------------------- */
/*  3. Tree Branching (< m / n >), SessionTreePopover, DiagnosticContextCard  */
/* -------------------------------------------------------------------------- */

describe("Phase 2 Chat UX: Tree Branching, SessionTreePopover, DiagnosticContextCard, Artifacts & Errors", () => {
  const sampleTree: SessionTreeSnapshot = {
    sessionId: "sess-tree",
    activeLeafId: "asst-b2",
    branchCount: 2,
    nodes: [
      {
        id: "u-root",
        parentId: null,
        type: "message",
        role: "user",
        preview: "排查支付服务 OOMKilled",
        timestamp: "2026-12-17T10:00:00.000Z",
        children: ["asst-b1", "asst-b2"],
        isActiveBranch: true,
      },
      {
        id: "asst-b1",
        parentId: "u-root",
        type: "message",
        role: "assistant",
        label: "claude-sonnet-4-5",
        preview: "分支 1：建议检查内存 limit",
        timestamp: "2026-12-17T10:00:05.000Z",
        children: [],
        isActiveBranch: false,
      },
      {
        id: "cmp-1",
        parentId: "u-root",
        type: "compaction",
        role: "compaction",
        preview: "142K → 28K",
        timestamp: "2026-12-17T10:00:08.000Z",
        children: [],
        isActiveBranch: false,
      },
      {
        id: "asst-b2",
        parentId: "u-root",
        type: "message",
        role: "assistant",
        label: "gpt-5.4 · max",
        preview: "分支 2：定位到连接池泄漏",
        timestamp: "2026-12-17T10:00:10.000Z",
        children: [],
        isActiveBranch: true,
      },
    ],
  };

  it("renders SessionTreePopover with active leaf highlight, branch switch, edit, and fork actions", () => {
    const onNavigate = vi.fn();
    const onEdit = vi.fn();
    const onFork = vi.fn();
    const onClose = vi.fn();

    render(
      <SessionTreePopover
        open={true}
        tree={sampleTree}
        onClose={onClose}
        onNavigateBranch={onNavigate}
        onEditNode={onEdit}
        onForkNode={onFork}
      />,
    );

    expect(screen.getByTestId("session-tree-popover")).toBeInTheDocument();
    expect(screen.getByTestId("tree-node-asst-b2")).toHaveAttribute(
      "data-active-leaf",
      "true",
    );
    expect(screen.getByTestId("tree-active-leaf-badge")).toHaveTextContent(
      "活跃叶节点",
    );
    expect(screen.getByTestId("tree-node-cmp-1")).toHaveTextContent(
      "上下文压缩锚点",
    );

    // Switch branch (view)
    fireEvent.click(screen.getByTestId("tree-switch-asst-b1"));
    expect(onNavigate).toHaveBeenCalledWith("asst-b1");

    // Edit user node
    fireEvent.click(screen.getByTestId("tree-edit-u-root"));
    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ id: "u-root" }),
    );

    // Fork from node
    fireEvent.click(screen.getByTestId("tree-fork-asst-b2"));
    expect(onFork).toHaveBeenCalledWith("asst-b2");
  });

  it("renders < m / n > tree branch navigation, temporary model regenerate picker, 5 artifact types, and 5 structured error cards", () => {
    const onRegenerate = vi.fn();
    const onNavigateBranch = vi.fn();
    const onForkFromNode = vi.fn();
    const onCompactAndRetry = vi.fn();
    const onOpenArtifact = vi.fn();

    const outputs: OutputArtifact[] = [
      {
        name: "arch.png",
        relativePath: "arch.png",
        sizeBytes: 42000,
        mimeType: "image/png",
        modifiedAt: "2026-12-17T10:00:00.000Z",
        previewUrl: "navis-file://sess-tree/outputs/arch.png",
        isPreviewableImage: true,
        isPreviewableText: false,
      },
      {
        name: "report.pdf",
        relativePath: "report.pdf",
        sizeBytes: 120000,
        mimeType: "application/pdf",
        modifiedAt: "2026-12-17T10:00:00.000Z",
        previewUrl: "navis-file://sess-tree/outputs/report.pdf",
        isPreviewableImage: false,
        isPreviewableText: false,
      },
      {
        name: "fix.diff",
        relativePath: "fix.diff",
        sizeBytes: 2400,
        mimeType: "text/x-diff",
        modifiedAt: "2026-12-17T10:00:00.000Z",
        previewUrl: "navis-file://sess-tree/outputs/fix.diff",
        isPreviewableImage: false,
        isPreviewableText: true,
      },
      {
        name: "summary.md",
        relativePath: "summary.md",
        sizeBytes: 3100,
        mimeType: "text/markdown",
        modifiedAt: "2026-12-17T10:00:00.000Z",
        previewUrl: "navis-file://sess-tree/outputs/summary.md",
        isPreviewableImage: false,
        isPreviewableText: true,
      },
      {
        name: "bundle.tar.gz",
        relativePath: "bundle.tar.gz",
        sizeBytes: 512000,
        mimeType: "application/gzip",
        modifiedAt: "2026-12-17T10:00:00.000Z",
        previewUrl: "navis-file://sess-tree/outputs/bundle.tar.gz",
        isPreviewableImage: false,
        isPreviewableText: false,
      },
    ];

    const asstMsg: NavisUIMessage = {
      id: "asst-b2",
      role: "assistant",
      parts: [
        { type: "text", text: "定位到连接池泄漏。" },
        {
          type: "data-artifact",
          id: "session-outputs",
          data: { outputs, presentedPaths: outputs.map((o) => o.relativePath) },
        },
        {
          type: "data-error",
          id: "err-ctx",
          data: {
            code: "context_length_exceeded",
            message: "Prompt exceeded maximum context window",
          },
        },
      ],
      metadata: {
        timelineEntryId: "asst-b2",
        timestamp: "2026-12-17T10:00:10.000Z",
        model: "gpt-5.4",
      },
    };

    render(
      <AssistantMessageItem
        sessionId="sess-tree"
        pairedUserMessageId="u-root"
        message={asstMsg}
        isTurnActive={false}
        isLastMessage={true}
        isWaitingDialog={false}
        sessionApprovals={[]}
        sessionTree={sampleTree}
        profiles={createSampleProfiles()}
        onRegenerate={onRegenerate}
        onNavigateBranch={onNavigateBranch}
        onForkFromNode={onForkFromNode}
        onCompactAndRetry={onCompactAndRetry}
        onOpenSettingsModels={vi.fn()}
        onOpenArtifact={onOpenArtifact}
      />,
    );

    // Tree < m / n > branch navigator shows 2 / 2 and navigates to asst-b1
    expect(screen.getByTestId("assistant-branch-nav")).toHaveTextContent(
      "2 / 2",
    );
    fireEvent.click(screen.getByTestId("assistant-branch-nav-prev"));
    expect(onNavigateBranch).toHaveBeenCalledWith("asst-b1");

    // Fork button invokes onForkFromNode
    fireEvent.click(screen.getByTestId("assistant-fork-btn"));
    expect(onForkFromNode).toHaveBeenCalledWith("asst-b2");

    // Temporary model/effort override regenerate picker
    fireEvent.click(screen.getByTestId("regenerate-override-trigger"));
    fireEvent.click(screen.getByTestId("regen-effort-max"));
    fireEvent.click(screen.getByTestId("regen-model-openai-api-gpt-5.4"));
    expect(onRegenerate).toHaveBeenCalledWith("u-root", asstMsg, {
      profileId: "openai-api",
      model: "gpt-5.4",
      effort: "max",
    });

    // All 5 artifact preview kinds rendered
    expect(screen.getByTestId("artifact-card-arch.png")).toHaveAttribute(
      "data-artifact-kind",
      "image",
    );
    expect(screen.getByTestId("artifact-card-report.pdf")).toHaveAttribute(
      "data-artifact-kind",
      "pdf",
    );
    expect(screen.getByTestId("artifact-card-fix.diff")).toHaveAttribute(
      "data-artifact-kind",
      "diff_code",
    );
    expect(screen.getByTestId("artifact-card-summary.md")).toHaveAttribute(
      "data-artifact-kind",
      "markdown_text",
    );
    expect(screen.getByTestId("artifact-card-bundle.tar.gz")).toHaveAttribute(
      "data-artifact-kind",
      "generic",
    );

    // Context overflow error card with one-click /compact button
    expect(screen.getByTestId("error-recovery-card")).toHaveAttribute(
      "data-error-category",
      "context_overflow",
    );
    fireEvent.click(screen.getByTestId("error-compact-retry-btn"));
    expect(onCompactAndRetry).toHaveBeenCalledTimes(1);
  });

  it.each(["删除", "启用"])("switches defaults when using the %s control on the current model", (action) => {
    const profile = createSampleProfiles()[0];
    const [first, second] = profile.availableModels;
    const save = vi.fn(async () => profile);
    const previous = useAppStore.getState().saveModelProfile;
    useAppStore.setState({ profiles: [profile], saveModelProfile: save });
    try {
      render(<ModelsTab showAddProvider={false} setShowAddProvider={vi.fn()} highlightedAnchor={null} />);
      fireEvent.click(screen.getByText("能力表 (2)"));
      fireEvent.click(screen.getByLabelText(`${action} ${first}`));
      expect(save).toHaveBeenCalledWith(expect.objectContaining({
        model: second, availableModels: [second],
      }));
      expect(getEnabledModelsForProfile({
        ...profile, modelSpecs: [{ id: first, enabled: false }, { id: second, enabled: true }],
      })).toEqual([second]);
    } finally {
      useAppStore.setState({ saveModelProfile: previous });
    }
  });

  it("allows empty text only with image attachments", () => {
    const empty = { sessionId: "s", text: "" };
    expect(SendMessageRequestSchema.safeParse(empty).success).toBe(false);
    expect(SendMessageRequestSchema.safeParse({ ...empty, attachments: ["notes.txt"] }).success).toBe(false);
    expect(SendMessageRequestSchema.safeParse({ ...empty, attachments: ["photo.PNG"] }).success).toBe(true);
  });

  it("keeps the image draft when the selected model does not support vision", async () => {
    const profile = createSampleProfiles()[0];
    profile.modelSpecs = [{ id: profile.model, enabled: true, capabilities: ["tools"] }];
    const api = createMinimalNavisMock();
    const error = vi.spyOn(navisToast, "error");
    (window as unknown as { navis: NavisPreloadApi }).navis = api;
    const draftSession = useAppStore.getState().draftSession;
    useAppStore.setState({ profiles: [profile] });
    const { container } = render(<CoworkWorkspace />);
    try {
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files: [new File(["photo"], "check.jpg", { type: "image/jpeg" })] },
      });
      await screen.findByTestId("attachment-image-thumb-check.jpg");
      fireEvent.click(screen.getByTestId("cowork-send-btn"));
      expect(error).toHaveBeenCalledWith(expect.stringContaining("当前模型不支持图片"));
      expect(api.cowork.createSession).not.toHaveBeenCalled();
      expect(useAppStore.getState().draftSession.uploads[0].name).toBe("check.jpg");
    } finally {
      cleanup();
      useAppStore.setState({ draftSession });
    }
  });

  it("sends two pasted screenshots without requiring text and keeps both file names", async () => {
    const session = createTestSession({ status: "idle" });
    const api = createMinimalNavisMock({
      cowork: {
        createSession: vi.fn(async () => session),
        getSession: vi.fn(async () => session),
        uploadPastedFile: vi.fn(async (file) => {
          session.uploads.push(file);
          return file;
        }),
      },
    });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;
    useAppStore.setState({ profiles: createSampleProfiles() });
    const { container } = render(<CoworkWorkspace />);
    const send = screen.getByTestId("cowork-send-btn");
    expect(send).toBeDisabled();
    fireEvent.paste(container.querySelector("textarea")!, {
      clipboardData: { files: ["a", "b"].map((data) =>
        new File([data], "image.png", { type: "image/png" })) },
    });
    await waitFor(() => expect(send).toBeEnabled());
    expect(screen.getByTestId("attachment-image-thumb-image-2.png")).toBeInTheDocument();
    fireEvent.click(send);
    await waitFor(() => expect(api.cowork.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: "", attachments: ["image.png", "image-2.png"] }),
    ));
  });

  it("keeps a single diagnostic toast when retry fails to acquire a gateway lease", async () => {
    const timestamp = new Date().toISOString();
    const code = "PROXY_LEASE_UNAVAILABLE";
    const message = "本地服务尚未就绪";
    const session = createTestSession({
      status: "error",
      timeline: [
        { kind: "user", id: "u", text: "test", timestamp },
        { kind: "error", id: "err", message, code, timestamp },
      ],
    });
    const regenerateTurn = vi.fn(async () => {
      useAppStore.getState().applyCoworkEvent({
        type: "error", sessionId: session.id, code, message, timestamp,
      });
      return { ok: false, error: message };
    });
    const toast = vi.spyOn(navisToast, "error");
    const api = createMinimalNavisMock({ cowork: { regenerateTurn } });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;
    useAppStore.setState({ activeSessionId: session.id, activeSession: session, sessions: [session] });
    render(<CoworkWorkspace />);
    fireEvent.click(await screen.findByTestId("error-retry-btn"));
    await waitFor(() => expect(regenerateTurn).toHaveBeenCalledOnce());
    await waitFor(() => expect(useAppStore.getState().activeSession?.timeline).toEqual(session.timeline));
    expect(toast).toHaveBeenCalledExactlyOnceWith("模型网关连接异常", expect.objectContaining({
      description: message,
      action: expect.objectContaining({ label: "开发者设置" }),
    }));
  });

  it("classifies and renders all 5 structured error recovery cards (auth, quota, network, context_overflow, runtime)", () => {
    const cases: Array<{
      code: string;
      message: string;
      expectedCategory: string;
    }> = [
      {
        code: "HTTP_401",
        message: "Invalid API key or unauthorized",
        expectedCategory: "auth",
      },
      {
        code: "HTTP_429",
        message: "Rate limit exceeded on upstream provider",
        expectedCategory: "quota",
      },
      {
        code: "PROXY_LEASE_UNAVAILABLE",
        message: "ops-daemon 本地网关租约暂不可用；出于安全策略，严禁向 Agent 工作进程或沙箱直接传递原始 API 密钥。",
        expectedCategory: "network",
      },
      {
        code: "ECONNREFUSED",
        message: "ops-daemon gateway connection lost",
        expectedCategory: "network",
      },
      {
        code: "context_length_exceeded",
        message: "Conversation exceeded maximum context window",
        expectedCategory: "context_overflow",
      },
      {
        code: "VM_TIMEOUT",
        message: "Sandbox execution aborted unexpectedly",
        expectedCategory: "runtime",
      },
    ];

    for (const tc of cases) {
      cleanup();
      const msg: NavisUIMessage = {
        id: `asst-${tc.expectedCategory}`,
        role: "assistant",
        parts: [
          {
            type: "data-error",
            id: `err-${tc.expectedCategory}`,
            data: { code: tc.code, message: tc.message },
          },
        ],
      };
      render(
        <AssistantMessageItem
          sessionId="sess-err"
          pairedUserMessageId="u-1"
          message={msg}
          isTurnActive={false}
          isLastMessage={true}
          isWaitingDialog={false}
          sessionApprovals={[]}
          onRegenerate={vi.fn()}
          onOpenSettingsModels={vi.fn()}
          onOpenSettingsDeveloper={vi.fn()}
          onOpenArtifact={vi.fn()}
        />,
      );
      expect(screen.getByTestId("error-recovery-card")).toHaveAttribute(
        "data-error-category",
        tc.expectedCategory,
      );
    }
  });

  it("keeps paused=true after removing an item from paused queue, rejects idle promoteQueuedToSteer, and wires navigateBranch & forkSession", async () => {
    const api = createMinimalNavisMock();
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    const session = createTestSession({ id: "sess-ops", status: "idle" });
    useAppStore.setState({
      activeSessionId: session.id,
      activeSession: session,
      sessions: [session],
    });

    // Seed paused queue with 2 items
    useAppStore.getState().applyCoworkEvent({
      type: "queue.updated",
      sessionId: session.id,
      timestamp: "2026-12-17T10:10:00.000Z",
      steering: [],
      followUp: [
        {
          id: "q-a",
          text: "First",
          createdAt: "2026-12-17T10:09:00.000Z",
          status: "queued",
        },
        {
          id: "q-b",
          text: "Second",
          createdAt: "2026-12-17T10:09:10.000Z",
          status: "queued",
        },
      ],
      paused: true,
      unwinding: false,
      canResume: true,
    });

    // Promote to steer rejected when idle
    const promoted = await useAppStore
      .getState()
      .promoteQueuedToSteer(session.id, "q-a");
    expect(promoted).toBe(false);
    expect(api.cowork.promoteQueuedToSteer).not.toHaveBeenCalled();

    // Removing q-a keeps remaining q-b paused=true (R11 pause preservation)
    await useAppStore.getState().removeQueued(session.id, "q-a");
    const afterRemove = useAppStore.getState().queueBySession[session.id];
    expect(afterRemove?.paused).toBe(true);
    expect(afterRemove?.followUp.map((i) => i.id)).toEqual(["q-b"]);

    // Navigate branch calls cowork.navigateBranch
    const navRes = await useAppStore
      .getState()
      .navigateBranch(session.id, "node-prev");
    expect(navRes.ok).toBe(true);
    expect(api.cowork.navigateBranch).toHaveBeenCalledWith({
      sessionId: session.id,
      targetEntryId: "node-prev",
    });

    // Fork session creates isolated session & records forkOriginBySession
    const forkRes = await useAppStore
      .getState()
      .forkSession(session.id, "node-leaf");
    expect(forkRes.ok).toBe(true);
    expect(api.cowork.forkSession).toHaveBeenCalledWith({
      sessionId: session.id,
      fromEntryId: "node-leaf",
    });
    expect(useAppStore.getState().activeSessionId).toBe("sess-forked-1");
    expect(
      useAppStore.getState().forkOriginBySession["sess-forked-1"],
    ).toEqual({
      sourceSessionId: session.id,
      sourceTitle: "Phase 2 Test Session",
    });
  });

  it("renders DiagnosticContextCard cleanly as an expandable structured card and strips bridge boilerplate in UserMessageItem", () => {
    const diag: DiagnosticContextAttachment = {
      id: "diag-k8s-abc123",
      domain: "k8s",
      envTag: "prod",
      title: "Pod/checkout-7d9f",
      subtitle: "prod-eks / payments",
      triggerSource: "pod_status_badge",
      badges: [
        { label: "CrashLoopBackOff", tone: "danger" },
        { label: "Restarts: 7", tone: "warning" },
      ],
      snapshotFilePath: "uploads/.context/diag-k8s-abc123.json",
      includedSections: [
        { kind: "events", label: "Warning Events (4 条)", lineCount: 4 },
        {
          kind: "previous_logs",
          label: "崩溃前日志 (100 行)",
          lineCount: 100,
        },
      ],
      returnAnchor: {
        domain: "k8s",
        clusterId: "prod-eks",
        gvr: "pods",
        kind: "Pod",
        name: "checkout-7d9f",
        namespace: "payments",
        tab: "logs",
      },
    };

    const onReturn = vi.fn();
    render(
      <DiagnosticContextCard attachment={diag} onReturnToAnchor={onReturn} />,
    );

    expect(screen.getByTestId("diagnostic-context-card")).toBeInTheDocument();
    expect(screen.getByTestId("diagnostic-env-tag")).toHaveTextContent("prod");
    expect(screen.getByTestId("diagnostic-badges")).toHaveTextContent(
      "CrashLoopBackOff",
    );
    expect(screen.getByTestId("diagnostic-section-events")).toHaveTextContent(
      "Warning Events (4 条)",
    );
    expect(
      screen.queryByTestId("diagnostic-detail-panel"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("diagnostic-expand-toggle"));
    expect(screen.getByTestId("diagnostic-detail-panel")).toHaveTextContent(
      "uploads/.context/diag-k8s-abc123.json",
    );

    fireEvent.click(screen.getByTestId("diagnostic-return-btn"));
    expect(onReturn).toHaveBeenCalledWith(diag.returnAnchor);

    cleanup();

    // Also verify UserMessageItem renders DiagnosticContextCard and hides raw snapshot instruction boilerplate
    const userMsg: NavisUIMessage = {
      id: "u-diag-1",
      role: "user",
      parts: [
        {
          type: "text",
          text: [
            "请诊断 Kubernetes 资源 Pod/checkout-7d9f（prod-eks / payments | 状态：PROD / CrashLoopBackOff）的异常根因。",
            "结构化诊断快照已写入 `uploads/.context/diag-k8s-abc123.json`（包含：Kubernetes Events (4 条)、崩溃前日志 (100 行)），请先用 `read` 按需读取该快照。",
          ].join("\n\n"),
        },
      ],
      metadata: {
        timelineEntryId: "u-diag-1",
        attachments: ["uploads/.context/diag-k8s-abc123.json"],
      },
    };
    render(
      <UserMessageItem
        sessionId="sess-diag"
        message={userMsg}
        isTurnActive={false}
        onEditAndResend={vi.fn()}
      />,
    );
    expect(screen.getByTestId("diagnostic-context-card")).toBeInTheDocument();
    expect(screen.queryByText(/请先用 `read` 按需读取/)).not.toBeInTheDocument();
  });
});

/* -------------------------------------------------------------------------- */
/*  4. ComposerContextGauge, ComposerAttachmentsBar, SlashCommandMenu, Slider */
/* -------------------------------------------------------------------------- */

describe("Phase 2 Composer Suite & Slimmed CodexPowerSlider", () => {
  it("renders ComposerContextGauge with 4 segments, 70%/82% thresholds, AGENTS.md/Skills preview, and /compact [focus]", async () => {
    const onCompact = vi.fn();
    const snapshot: ContextSnapshot = {
      contextWindow: 200000,
      totalTokens: 152000,
      percent: 76,
      breakdown: {
        systemAndRules: 18000,
        history: 84000,
        toolCache: 42000,
        reasoning: 8000,
      },
      loadedAgentsFiles: [
        {
          path: "AGENTS.md",
          bytes: 2048,
          preview: "Run npm run check before committing.",
        },
      ],
      activeSkills: [
        {
          id: "k8s-triage",
          name: "K8s 排障技能",
          path: "skills/k8s-triage/SKILL.md",
        },
      ],
      compactionAnchors: [],
    };

    render(
      <ComposerContextGauge
        sessionId="sess-ctx"
        usedTokens={152000}
        maxTokens={200000}
        snapshot={snapshot}
        modelId="claude-sonnet-4-5"
        onCompact={onCompact}
      />,
    );

    const trigger = screen.getByTestId("composer-context-gauge");
    expect(trigger).toHaveAttribute("data-tier", "soft_prune");
    expect(trigger).toHaveTextContent("76%");

    fireEvent.click(trigger);

    expect(screen.getByTestId("context-seg-system")).toBeInTheDocument();
    expect(screen.getByTestId("context-seg-history")).toBeInTheDocument();
    expect(screen.getByTestId("context-seg-tools")).toBeInTheDocument();
    expect(screen.getByTestId("context-seg-free")).toBeInTheDocument();
    expect(screen.getByTestId("context-threshold-70")).toBeInTheDocument();
    expect(screen.getByTestId("context-threshold-82")).toBeInTheDocument();

    // Expand AGENTS.md & active SKILL.md preview
    fireEvent.click(screen.getByTestId("context-rules-toggle"));
    const rulesPreview = screen.getByTestId("context-rules-preview");
    expect(rulesPreview).toHaveTextContent("AGENTS.md");
    expect(rulesPreview).toHaveTextContent("K8s 排障技能");

    // Enter focus instruction & click /compact
    fireEvent.change(screen.getByTestId("composer-compact-focus-input"), {
      target: { value: "保留所有 K8s YAML 结论" },
    });
    fireEvent.click(screen.getByTestId("composer-compact-btn"));
    expect(onCompact).toHaveBeenCalledWith("保留所有 K8s YAML 结论");
  });

  it("renders ComposerAttachmentsBar with 40px image thumbnail lightbox and PDF pageCount / pdfStatus pills", () => {
    render(
      <ComposerAttachmentsBar
        sessionId="sess-att"
        activeMounts={[]}
        pendingUploads={[
          {
            id: "img-1",
            name: "error-shot.png",
            relativePath: "error-shot.png",
            sizeBytes: 420 * 1024,
            mimeType: "image/png",
            uploadedAt: "2026-12-17T10:00:00.000Z",
          },
          {
            id: "pdf-ok",
            name: "spec.pdf",
            relativePath: "spec.pdf",
            sizeBytes: 2 * 1024 * 1024,
            mimeType: "application/pdf",
            uploadedAt: "2026-12-17T10:00:00.000Z",
            pageCount: 28,
            pdfStatus: "ok",
          },
          {
            id: "pdf-enc",
            name: "locked.pdf",
            relativePath: "locked.pdf",
            sizeBytes: 512 * 1024,
            mimeType: "application/pdf",
            uploadedAt: "2026-12-17T10:00:00.000Z",
            pdfStatus: "encrypted",
            pdfError: "PDF 已加密",
          },
          {
            id: "pdf-big",
            name: "huge.pdf",
            relativePath: "huge.pdf",
            sizeBytes: 90 * 1024 * 1024,
            mimeType: "application/pdf",
            uploadedAt: "2026-12-17T10:00:00.000Z",
            pdfStatus: "too_large",
          },
          {
            id: "pdf-bad",
            name: "broken.pdf",
            relativePath: "broken.pdf",
            sizeBytes: 1024,
            mimeType: "application/pdf",
            uploadedAt: "2026-12-17T10:00:00.000Z",
            pdfStatus: "corrupt",
          },
        ]}
        openMountId={null}
        centered={false}
        onToggleMountMenu={vi.fn()}
        onUpdateMountMode={vi.fn()}
        onCloseMenu={vi.fn()}
        onRemoveAttachment={vi.fn()}
      />,
    );

    const imgThumb = screen.getByTestId("attachment-image-thumb-error-shot.png");
    expect(imgThumb).toHaveStyle({ width: "40px", height: "40px" });
    fireEvent.click(imgThumb);
    expect(screen.getByTestId("attachment-lightbox")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("attachment-lightbox-close"));

    expect(screen.getByTestId("attachment-pdf-pill-spec.pdf")).toHaveAttribute(
      "data-pdf-status",
      "ok",
    );
    expect(screen.getByTestId("pdf-status-badge-spec.pdf")).toHaveTextContent(
      "28 页",
    );
    expect(screen.getByTestId("attachment-pdf-pill-locked.pdf")).toHaveAttribute(
      "data-pdf-status",
      "encrypted",
    );
    expect(screen.getByTestId("pdf-status-badge-locked.pdf")).toHaveTextContent(
      "已加密",
    );
    expect(screen.getByTestId("attachment-pdf-pill-huge.pdf")).toHaveAttribute(
      "data-pdf-status",
      "too_large",
    );
    expect(screen.getByTestId("attachment-pdf-pill-broken.pdf")).toHaveAttribute(
      "data-pdf-status",
      "corrupt",
    );
  });

  it("exposes /tree, /compact, /fork, and enabled skills in SlashCommandMenu", () => {
    const skills: SkillInfo[] = [
      {
        id: "k8s-triage",
        name: "K8s 排障",
        description: "排查异常 Pod",
        tier: "core",
        category: "k8s",
        entry: "k8s-triage/SKILL.md",
        enabled: true,
        source: "bundled",
      },
      {
        id: "disabled-skill",
        name: "Disabled",
        description: "Should not appear",
        tier: "optional",
        category: "other",
        entry: "disabled/SKILL.md",
        enabled: false,
        source: "bundled",
      },
    ];

    const commands = buildSlashCommandList(skills);
    const onSelect = vi.fn();
    render(
      <SlashCommandMenu
        commands={commands}
        activeIndex={0}
        centered={false}
        onSelect={onSelect}
      />,
    );

    expect(screen.getByTestId("slash-cmd-tree")).toHaveTextContent("/tree");
    expect(screen.getByTestId("slash-cmd-compact")).toHaveTextContent(
      "/compact",
    );
    expect(screen.getByTestId("slash-cmd-fork")).toHaveTextContent("/fork");
    expect(screen.getByTestId("slash-cmd-skill:k8s-triage")).toHaveTextContent(
      "/skill:k8s-triage",
    );
    expect(
      screen.queryByTestId("slash-cmd-skill:disabled-skill"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("slash-cmd-tree"));
    expect(onSelect).toHaveBeenCalledWith("tree");
  });

  it("renders slimmed CodexPowerSlider with zero canvas/WebGL/particles/purple and 5-tier keyboard/tick control", () => {
    const onChange = vi.fn();
    const { container } = render(
      <CodexPowerSlider
        options={EFFORT_OPTIONS}
        value="high"
        enabled={true}
        onChange={onChange}
      />,
    );

    // Zero <canvas> elements anywhere!
    expect(container.querySelectorAll("canvas")).toHaveLength(0);
    expect(screen.queryByTestId("codex-lightning-canvas")).toBeNull();
    expect(screen.queryByTestId("codex-transmission-stream")).toBeNull();
    expect(screen.queryByTestId("codex-max-burst")).toBeNull();

    const rail = screen.getByTestId("effort-slider-rail");
    expect(rail).toHaveAttribute("data-effort", "high");

    fireEvent.click(screen.getByTestId("effort-stop-max"));
    expect(onChange).toHaveBeenCalledWith("max");

    fireEvent.keyDown(rail, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenCalledWith("med");
  });

  it("passes static design-system hygiene audit across all owned Phase 2 files (zero --claude, --codex-purple, transition-all, WebGL, unpaired visualDuration)", () => {
    const rendererRoot = path.resolve(
      __dirname,
      "../src/renderer/src",
    );
    const ownedFiles = [
      "lib/chat/sessionChatRegistry.ts",
      "lib/chat/electronIpcChatTransport.ts",
      "lib/chat/timelineToUIMessages.ts",
      "store/useAppStore.ts",
      "components/chat/ChatMessageItem.tsx",
      "components/SessionTreePopover.tsx",
      "components/DiagnosticContextCard.tsx",
      "components/composer/ComposerCard.tsx",
      "components/composer/ComposerQueueBar.tsx",
      "components/composer/ComposerAttachmentsBar.tsx",
      "components/composer/ComposerContextGauge.tsx",
      "components/composer/SlashCommandMenu.tsx",
      "components/CodexPowerSlider.tsx",
      "components/CoworkWorkspace.tsx",
      "components/ai-elements/conversation.tsx",
    ];

    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.join(rendererRoot, rel), "utf8");
      expect(src, `${rel} must not contain --claude`).not.toMatch(/--claude\b/);
      expect(src, `${rel} must not contain --codex-purple`).not.toMatch(
        /--codex-purple\b/,
      );
      expect(src, `${rel} must not contain transition-all`).not.toMatch(
        /\btransition-all\b/,
      );
      if (rel === "components/CodexPowerSlider.tsx") {
        expect(src).not.toMatch(/WebGLRenderingContext|gl_FragColor|<canvas/i);
        expect(src).not.toMatch(/#[a-f0-9]*[89a-f][0-4][89a-f]/i);
      }
      // Every inline visualDuration must be paired with bounce in the same object block
      const vdMatches = [...src.matchAll(/visualDuration\s*:/g)];
      for (const m of vdMatches) {
        const windowSlice = src.slice(m.index ?? 0, (m.index ?? 0) + 120);
        expect(windowSlice, `${rel} visualDuration must pair with bounce`).toMatch(
          /\bbounce\s*:/,
        );
      }
    }
  });
});

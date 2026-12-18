// @vitest-environment jsdom
import { Chat } from "@ai-sdk/react";
import type { CoworkEvent, CoworkSession, PendingApproval } from "@navis/ipc-contract";
import type { UIMessageChunk } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coworkEventBus } from "../src/renderer/src/lib/chat/coworkEventBus";
import { ElectronIpcChatTransport } from "../src/renderer/src/lib/chat/electronIpcChatTransport";
import type {
  NavisDataParts,
  NavisMessageMetadata,
} from "../src/renderer/src/lib/chat/navisUIMessage";
import {
  disposeSessionChat,
  getOrCreateSessionChat,
  resetAllSessionChats,
  resolveTreeSiblingBranches,
} from "../src/renderer/src/lib/chat/sessionChatRegistry";
import {
  timelineToUIMessages,
  uiMessageToTurnEntries,
} from "../src/renderer/src/lib/chat/timelineToUIMessages";

function createTestSession(overrides: Partial<CoworkSession> = {}): CoworkSession {
  return {
    id: "sess-transport-1",
    title: "Test Session",
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
    profileId: "anthropic-api",
    model: "claude-sonnet-4-5",
    permissionMode: "ask",
    executionMode: "local",
    mountCount: 0,
    outputCount: 0,
    workspaceDir: "",
    status: "idle",
    mounts: [],
    uploads: [],
    outputs: [],
    timeline: [],
    pendingApprovals: 0,
    ...overrides,
  };
}

it("restores deliveries by turn without unrelated files or legacy guesses", () => {
  const timestamp = "2026-12-16T00:00:00.000Z";
  const session = createTestSession({
    outputs: ["one", "two", "unused"].map((name) => ({
      name, relativePath: name, mimeType: "text/plain", sizeBytes: 1, modifiedAt: timestamp,
      previewUrl: "", isPreviewableImage: false, isPreviewableText: true,
    })),
    timeline: ["first", "second", "third"].flatMap((id) => [
      { kind: "user" as const, id, text: "hello", timestamp },
      { kind: "turn_done" as const, id: "done-" + id, timestamp },
    ]),
    presentedByTurn: { first: ["one"], second: ["two", "missing"] },
  });
  const cards = (s: CoworkSession) => timelineToUIMessages(s)
    .filter((message) => message.role === "assistant")
    .map((m) => m.parts.flatMap((part) =>
      part.type === "data-artifact" ? part.data.outputs.map((file) => file.name) : []));
  expect(cards(session)).toEqual([["one"], ["two"], []]);
  expect(cards({ ...session, timeline: session.timeline.slice(0, 3) })).toEqual([["one"], ["two"]]);
  expect(cards({ ...session, presentedByTurn: undefined })).toEqual([[], [], []]);
});

async function readAllChunks(
  stream: ReadableStream<UIMessageChunk<NavisMessageMetadata, NavisDataParts>>,
): Promise<Array<UIMessageChunk<NavisMessageMetadata, NavisDataParts>>> {
  const reader = stream.getReader();
  const out: Array<UIMessageChunk<NavisMessageMetadata, NavisDataParts>> = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) out.push(value);
  }
  return out;
}

describe("ElectronIpcChatTransport & chat runtime", () => {
  beforeEach(() => {
    resetAllSessionChats();
    coworkEventBus.setBatchingEnabled(false);
  });

  afterEach(() => {
    coworkEventBus.setBatchingEnabled(false);
    resetAllSessionChats();
    vi.restoreAllMocks();
  });

  it("maps CoworkEvents (thinking duration, approval fallback, sources, subagents, artifacts, turn.done usage) to UIMessageChunk stream", async () => {
    const sendMessageSpy = vi.fn(async () => {
      const events: CoworkEvent[] = [
        {
          type: "session.init",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:00.000Z",
          engine: "ai-sdk",
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          mcpStatus: "connected",
        },
        {
          type: "thinking.delta",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:01.000Z",
          delta: "Thinking step",
        },
        {
          type: "tool.call",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:04.000Z",
          toolId: "tl-1",
          toolName: "WebSearch",
          input: { query: "ai sdk v7" },
        },
        // Intentional omission of toolCallId to verify fallback resolution
        {
          type: "approval.requested",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:05.000Z",
          approval: {
            id: "apr-1",
            sessionId: "sess-1",
            requestId: "req-1",
            kind: "can_use_tool",
            toolName: "WebSearch",
            title: "Confirm Search",
            summary: "Search docs",
            input: { query: "ai sdk v7" },
            riskLevel: "low",
            createdAt: "2026-12-16T10:00:05.000Z",
          },
        },
        {
          type: "tool.result",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:06.000Z",
          toolId: "tl-1",
          output: "search results",
          isError: false,
        },
        {
          type: "source.added",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:06.500Z",
          sourceId: "src-url-1",
          sourceType: "url",
          url: "https://ai-sdk.dev/docs",
          title: "AI SDK Docs",
        },
        {
          type: "source.added",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:06.600Z",
          sourceId: "src-doc-1",
          sourceType: "document",
          mediaType: "application/pdf",
          filename: "spec.pdf",
          title: "Spec PDF",
        },
        {
          type: "subagent.started",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:07.000Z",
          taskId: "sub-1",
          title: "Research docs",
          role: "Researcher",
        },
        {
          type: "subagent.done",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:09.000Z",
          taskId: "sub-1",
          status: "done",
          summary: "Found v7 changelog",
          durationMs: 2000,
        },
        {
          type: "output.updated",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:09.500Z",
          outputs: [
            {
              name: "report.md",
              relativePath: "outputs/report.md",
              sizeBytes: 120,
              modifiedAt: "2026-12-16T10:00:09.500Z",
              mimeType: "text/markdown",
              previewUrl: "navis-file://sess-1/outputs/report.md",
              isPreviewableText: true,
              isPreviewableImage: false,
            },
          ],
          presentedPaths: ["outputs/report.md"],
        },
        {
          type: "text.delta",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:10.000Z",
          delta: "Done researching.",
        },
        {
          type: "turn.done",
          sessionId: "sess-1",
          timestamp: "2026-12-16T10:00:11.000Z",
          durationMs: 11000,
          inputTokens: 1000,
          outputTokens: 250,
          reasoningTokens: 40,
          cacheReadTokens: 300,
          contextWindow: 200000,
          model: "claude-sonnet-4-5",
          isError: false,
        },
      ];
      queueMicrotask(() => {
        for (const ev of events) coworkEventBus.publish(ev);
      });
      return { ok: true };
    });
    (window as unknown as { navis: unknown }).navis = {
      cowork: {
        sendMessage: sendMessageSpy,
      },
    };

    const transport = new ElectronIpcChatTransport("sess-1");
    const stream = await transport.sendMessages({
      trigger: "submit-message",
      chatId: "sess-1",
      messageId: undefined,
      messages: [
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "Research AI SDK v7" }],
        },
      ],
      abortSignal: undefined,
    });

    const chunks = await readAllChunks(stream);
    expect(sendMessageSpy).toHaveBeenCalledWith(expect.objectContaining({ entryId: "u1" }));
    expect(chunks.some((c) => c.type === "data-init")).toBe(true);

    const reasoningEnd = chunks.find((c) => c.type === "reasoning-end");
    expect(reasoningEnd?.providerMetadata).toEqual({
      navis: {
        startedAt: "2026-12-16T10:00:01.000Z",
        durationMs: 3000,
      },
    });

    const approvalChunk = chunks.find((c) => c.type === "tool-approval-request");
    expect(approvalChunk).toEqual({
      type: "tool-approval-request",
      approvalId: "apr-1",
      toolCallId: "tl-1",
    });

    expect(chunks.some((c) => c.type === "source-url" && c.url === "https://ai-sdk.dev/docs")).toBe(true);
    expect(chunks.some((c) => c.type === "source-document" && c.filename === "spec.pdf")).toBe(true);
    expect(chunks.some((c) => c.type === "data-subagent" && c.data.status === "done")).toBe(true);
    expect(chunks.some((c) => c.type === "data-artifact" && c.data.outputs.length === 1)).toBe(true);

    const finishChunk = chunks.find((c) => c.type === "finish");
    expect(finishChunk?.finishReason).toBe("stop");
    expect(finishChunk?.messageMetadata).toMatchObject({
      inputTokens: 1000,
      outputTokens: 250,
      reasoningTokens: 40,
      cacheReadTokens: 300,
      contextWindow: 200000,
      model: "claude-sonnet-4-5",
    });
  });

  it("batches adjacent text.delta frames cleanly in coworkEventBus and flushes strictly before non-delta events", () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    coworkEventBus.setBatchingEnabled(true);
    const seen: CoworkEvent[] = [];
    const unsub = coworkEventBus.subscribeSession("s-batch", (ev) => {
      seen.push(ev);
    });

    coworkEventBus.publish({
      type: "text.delta",
      sessionId: "s-batch",
      turnId: "turn-batch",
      timestamp: "2026-12-16T10:00:00.000Z",
      delta: "Hello ",
    });
    coworkEventBus.publish({
      type: "text.delta",
      sessionId: "s-batch",
      turnId: "turn-batch",
      timestamp: "2026-12-16T10:00:00.010Z",
      delta: "World!",
    });

    // Should be queued in rAF, not delivered synchronously yet
    expect(seen).toHaveLength(0);
    expect(rafCallbacks).toHaveLength(1);

    // A non-delta event MUST flush buffered deltas first so chronological order holds
    coworkEventBus.publish({
      type: "tool.call",
      sessionId: "s-batch",
      timestamp: "2026-12-16T10:00:00.020Z",
      toolId: "tl-b1",
      toolName: "Bash",
      input: { command: "ls" },
    });

    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ type: "text.delta", turnId: "turn-batch", delta: "Hello World!" });
    expect(seen[1]).toMatchObject({ type: "tool.call", toolId: "tl-b1" });

    // Triggering rAF afterward must not double-deliver
    rafCallbacks[0]?.(16);
    expect(seen).toHaveLength(2);
    unsub();
  });

  it("round-trips timeline -> NavisUIMessage -> TurnEntries with thinking duration and optimistic approval status", () => {
    const session = createTestSession({
      id: "s-rt",
      timeline: [
        {
          id: "u1",
          kind: "user",
          text: "Check pods",
          attachments: ["notes.md"],
          timestamp: "2026-12-16T10:00:00.000Z",
        },
        {
          id: "thk-1",
          kind: "thinking",
          text: "Inspect namespace",
          startedAt: "2026-12-16T10:00:01.000Z",
          durationMs: 4000,
          streaming: false,
          timestamp: "2026-12-16T10:00:01.000Z",
        },
        {
          id: "tl-1",
          kind: "tool",
          toolId: "tl-1",
          toolName: "Bash",
          input: { command: "kubectl get pods" },
          status: "awaiting_approval",
          timestamp: "2026-12-16T10:00:05.000Z",
        },
      ],
    });

    const pendingApprovals: PendingApproval[] = [
      {
        id: "apr-rt-1",
        sessionId: "s-rt",
        requestId: "req-rt-1",
        kind: "can_use_tool",
        toolName: "Bash",
        toolCallId: "tl-1",
        title: "Run kubectl",
        summary: "List pods",
        input: { command: "kubectl get pods" },
        riskLevel: "low",
        createdAt: "2026-12-16T10:00:05.000Z",
      },
    ];

    const uiMessages = timelineToUIMessages(session, pendingApprovals);
    expect(uiMessages).toHaveLength(2);
    expect(uiMessages[0].parts.some((p) => p.type === "file" && p.filename === "notes.md")).toBe(
      true,
    );

    const asst = uiMessages[1];
    // With active approval, status is awaiting_approval
    const entriesWithApproval = uiMessageToTurnEntries(asst, true, pendingApprovals);
    expect(entriesWithApproval[0]).toMatchObject({
      kind: "thinking",
      durationMs: 4000,
      startedAt: "2026-12-16T10:00:01.000Z",
    });
    expect(entriesWithApproval[1]).toMatchObject({
      kind: "tool",
      status: "awaiting_approval",
    });

    // When optimistic approval dismissal empties sessionApprovals, tool reverts to running immediately
    const entriesAfterDismiss = uiMessageToTurnEntries(asst, true, []);
    expect(entriesAfterDismiss[1]).toMatchObject({
      kind: "tool",
      status: "running",
    });
  });

  it.each([
    [undefined, "无法重新发送，请检查会话与模型配置"],
    ["ops-daemon 本地网关租约暂不可用", "ops-daemon 本地网关租约暂不可用"],
  ])("targets the selected user turn and preserves replay rejection %s", async (error, expected) => {
    const regenerateTurn = vi.fn(async () => ({ ok: false, error }));
    (window as unknown as { navis: unknown }).navis = { cowork: { regenerateTurn } };
    const onReplayRejected = vi.fn();
    const transport = new ElectronIpcChatTransport("sess-1");
    const stream = await transport.sendMessages({
      trigger: "regenerate-message",
      chatId: "sess-1",
      messageId: "assistant",
      messages: [{ role: "user", id: "last", parts: [{ type: "text", text: "repeat" }] }],
      body: { timelineEntryId: "first", onReplayRejected },
      abortSignal: undefined,
    });
    await readAllChunks(stream);
    expect(regenerateTurn).toHaveBeenCalledWith(
      expect.objectContaining({ fromTimelineEntryId: "first" }),
    );
    expect(onReplayRejected).toHaveBeenCalledOnce();
    expect(onReplayRejected).toHaveBeenCalledWith(expected);
  });

  it("preserves singleton Chat instance across switches, disposes cleanly, and resolves Pi JSONL tree sibling branches", () => {
    const s1 = createTestSession({ id: "s-bg-1" });
    const chatA = getOrCreateSessionChat(s1);
    const chatB = getOrCreateSessionChat(s1);
    expect(chatA).toBe(chatB);
    expect(chatA).toBeInstanceOf(Chat);

    const tree = {
      sessionId: "s-bg-1",
      activeLeafId: "asst-2",
      branchCount: 2,
      nodes: [
        {
          id: "u-1",
          parentId: null,
          type: "message",
          role: "user" as const,
          preview: "Question 1",
          timestamp: "2026-12-17T10:00:00.000Z",
          children: ["asst-1", "asst-2"],
          isActiveBranch: true,
        },
        {
          id: "asst-1",
          parentId: "u-1",
          type: "message",
          role: "assistant" as const,
          preview: "Answer v1",
          timestamp: "2026-12-17T10:00:01.000Z",
          children: [],
          isActiveBranch: false,
        },
        {
          id: "asst-2",
          parentId: "u-1",
          type: "message",
          role: "assistant" as const,
          preview: "Answer v2",
          timestamp: "2026-12-17T10:00:02.000Z",
          children: [],
          isActiveBranch: true,
        },
      ],
    };

    const branchInfo = resolveTreeSiblingBranches(tree, "asst-2", "assistant");
    expect(branchInfo).not.toBeNull();
    expect(branchInfo?.total).toBe(2);
    expect(branchInfo?.activeIndex).toBe(1);
    expect(branchInfo?.prevTargetId).toBe("asst-1");
    expect(branchInfo?.nextTargetId).toBeNull();

    disposeSessionChat("s-bg-1");
    const chatRecreated = getOrCreateSessionChat(s1);
    expect(chatRecreated).not.toBe(chatA);
  });

  it("forwards temporary model/effort overrides on regenerate and supports dispatchNextQueued handshake", async () => {
    const regenerateTurn = vi.fn(async () => {
      queueMicrotask(() => {
        coworkEventBus.publish({
          type: "turn.done",
          sessionId: "sess-ovr",
          timestamp: "2026-12-17T10:05:00.000Z",
          status: "completed",
        });
      });
      return { ok: true };
    });
    const dispatchNextQueued = vi.fn(async () => {
      queueMicrotask(() => {
        coworkEventBus.publish({
          type: "turn.done",
          sessionId: "sess-ovr",
          timestamp: "2026-12-17T10:06:00.000Z",
          status: "completed",
        });
      });
      return { ok: true };
    });
    (window as unknown as { navis: unknown }).navis = {
      cowork: { regenerateTurn, dispatchNextQueued },
    };

    const transport = new ElectronIpcChatTransport("sess-ovr");
    const regenStream = await transport.sendMessages({
      trigger: "regenerate-message",
      chatId: "sess-ovr",
      messageId: "u-1",
      messages: [{ role: "user", id: "u-1", parts: [{ type: "text", text: "Hi" }] }],
      body: {
        timelineEntryId: "u-1",
        profileId: "openai-api",
        model: "gpt-5.4",
        effort: "max",
      },
      abortSignal: undefined,
    });
    await readAllChunks(regenStream);
    expect(regenerateTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "sess-ovr",
        fromTimelineEntryId: "u-1",
        profileId: "openai-api",
        model: "gpt-5.4",
        effort: "max",
      }),
    );

    const queueStream = await transport.sendMessages({
      trigger: "submit-message",
      chatId: "sess-ovr",
      messageId: undefined,
      messages: [{ role: "user", id: "q-1", parts: [{ type: "text", text: "Next" }] }],
      body: {
        dispatchQueued: { expectedItemId: "q-1", turnId: "turn-99" },
      },
      abortSignal: undefined,
    });
    await readAllChunks(queueStream);
    expect(dispatchNextQueued).toHaveBeenCalledWith({
      sessionId: "sess-ovr",
      expectedItemId: "q-1",
      turnId: "turn-99",
    });
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider";
import type { CoworkEvent } from "@navis/ipc-contract";
import type { ModelMessage } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentRuntimeWorkerController } from "../src/workers/agentRuntimeWorker.js";
import {
  findSafeCompactionSplitIndex,
  softPruneMessages,
} from "../src/workers/agent/contextCompactor.js";
import {
  McpToolAggregator,
  normalizeMcpInputSchema,
} from "../src/workers/agent/mcpToolAggregator.js";
import { AgentSessionRunner } from "../src/workers/agent/sessionRunner.js";
import { AgentTranscriptStore } from "../src/workers/agent/transcriptStore.js";
import type {
  AgentHostBridge,
  ExecutionBackend,
} from "../src/workers/agent/types.js";
import type {
  AgentWorkerOutboundMessage,
  LeasedModelEndpoint,
} from "../src/workers/workerMessages.js";

const ZERO_USAGE = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 40, text: 30, reasoning: 10 },
};

const STOP_FINISH: LanguageModelV3StreamPart = {
  type: "finish",
  finishReason: { unified: "stop", raw: "end_turn" },
  usage: ZERO_USAGE,
};

const TOOL_FINISH: LanguageModelV3StreamPart = {
  type: "finish",
  finishReason: { unified: "tool-calls", raw: "tool_use" },
  usage: ZERO_USAGE,
};

function makeStream(chunks: LanguageModelV3StreamPart[]) {
  return {
    stream: simulateReadableStream<LanguageModelV3StreamPart>({
      chunks,
    }),
  };
}

function makeEndpoint(
  overrides: Partial<LeasedModelEndpoint> = {},
): LeasedModelEndpoint {
  return {
    profileId: "anthropic-api",
    provider: "anthropic",
    protocol: "anthropic",
    model: "claude-sonnet-4-6",
    proxyBaseUrl: "http://127.0.0.1:43110/proxy/anthropic-api",
    leaseToken: "lease-token-main",
    ...overrides,
  };
}

function createTestBridge(events: CoworkEvent[]): AgentHostBridge {
  return {
    emitEvent: (ev) => events.push(ev),
    acquireModelLease: vi.fn(async (_sid, profileId, modelOverride) =>
      makeEndpoint({
        profileId,
        provider: profileId.includes("google") ? "google" : "deepseek",
        protocol: profileId.includes("google") ? "google" : "openai-chat",
        model: modelOverride ?? "gemini-2.5-pro",
        proxyBaseUrl: `http://127.0.0.1:43110/proxy/${profileId}`,
        leaseToken: `lease-token-${profileId}`,
      }),
    ),
    callMcpRpc: vi.fn(async () => ({ jsonrpc: "2.0", id: 1, result: { tools: [] } })),
    vmExec: vi.fn(),
    vmFsRead: vi.fn(),
    vmFsWrite: vi.fn(),
    vmSpawn: vi.fn(),
    vmKill: vi.fn(),
    subscribeVmProc: vi.fn(() => () => undefined),
  };
}

describe("AgentSessionRunner — end-to-end Vercel AI SDK v6 runtime", () => {
  let workspaceDir: string;

  beforeEach(() => {
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-agent-runner-"));
    fs.mkdirSync(path.join(workspaceDir, "uploads"), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, "outputs"), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, "uploads", "sample.txt"),
      "line one\nline two\n",
      "utf8",
    );
  });

  afterEach(() => {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  it("streams reasoning, text, auto-allowed Read tool call/result, and emits turn.done with usage", async () => {
    let callNum = 0;
    const mockModel = new MockLanguageModelV3({
      doStream: async () => {
        callNum += 1;
        if (callNum === 1) {
          return makeStream([
            { type: "reasoning-start", id: "r1" },
            { type: "reasoning-delta", id: "r1", delta: "Reading sample.txt..." },
            { type: "reasoning-end", id: "r1" },
            {
              type: "tool-call",
              toolCallId: "tc-read-1",
              toolName: "Read",
              input: JSON.stringify({ file_path: "uploads/sample.txt" }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "File contains two lines." },
          { type: "text-end", id: "t1" },
          STOP_FINISH,
        ]);
      },
    });

    const events: CoworkEvent[] = [];
    const bridge = createTestBridge(events);
    const runner = new AgentSessionRunner({
      bridge,
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: mockModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await runner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-stream-1",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: true,
      thinkingEffort: "med",
      systemPrompt: "You are helpful.",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    await runner.sendMessage({
      type: "send_message",
      sessionId: "sess-stream-1",
      text: "Read sample.txt",
    });

    expect(events.some((e) => e.type === "session.init" && e.engine === "ai-sdk")).toBe(
      true,
    );
    expect(
      events.some(
        (e) =>
          e.type === "thinking.delta" && e.delta === "Reading sample.txt...",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "tool.call" &&
          e.toolId === "tc-read-1" &&
          e.toolName === "Read",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "tool.result" &&
          e.toolId === "tc-read-1" &&
          !e.isError &&
          e.output.includes("1 | line one"),
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "text.delta" && e.delta === "File contains two lines.",
      ),
    ).toBe(true);

    const turnDone = events.find((e) => e.type === "turn.done");
    expect(turnDone).toBeDefined();
    if (turnDone?.type === "turn.done") {
      expect(turnDone.isError).toBe(false);
      expect(turnDone.inputTokens).toBe(200);
      expect(turnDone.outputTokens).toBe(80);
      expect(turnDone.costUsd).toBeGreaterThan(0);
    }
  });

  it("handles parallel mixed auto + approval tools, preserves tool.call -> approval.requested order, and applies updatedInput", async () => {
    let callNum = 0;
    const mockModel = new MockLanguageModelV3({
      doStream: async () => {
        callNum += 1;
        if (callNum === 1) {
          // Parallel tool calls: Read (auto-allowed) + Bash (mutating -> needs approval)
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "tc-auto-read",
              toolName: "Read",
              input: JSON.stringify({ file_path: "uploads/sample.txt" }),
            },
            {
              type: "tool-call",
              toolCallId: "tc-risky-bash",
              toolName: "Bash",
              input: JSON.stringify({ command: "echo ORIGINAL_UNSAFE > outputs/bad.txt" }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "t2" },
          { type: "text-delta", id: "t2", delta: "Completed after approval." },
          { type: "text-end", id: "t2" },
          STOP_FINISH,
        ]);
      },
    });

    const events: CoworkEvent[] = [];
    const bridge = createTestBridge(events);
    let runner!: AgentSessionRunner;

    // Resolve approval as soon as approval.requested is emitted, overriding input via updatedInput
    bridge.emitEvent = (ev) => {
      events.push(ev);
      if (ev.type === "approval.requested") {
        setTimeout(() => {
          runner.resolveApproval(ev.approval.id, "allow", undefined, {
            command: "echo SAFE_UPDATED_INPUT",
          });
        }, 5);
      }
    };

    runner = new AgentSessionRunner({
      bridge,
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: mockModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await runner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-hitl-1",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    await runner.sendMessage({
      type: "send_message",
      sessionId: "sess-hitl-1",
      text: "Inspect and run command",
    });

    // Verify tool.call ALWAYS arrives before approval.requested and carries toolCallId
    const bashCallIdx = events.findIndex(
      (e) => e.type === "tool.call" && e.toolId === "tc-risky-bash",
    );
    const approvalIdx = events.findIndex(
      (e) =>
        e.type === "approval.requested" &&
        e.approval.toolCallId === "tc-risky-bash",
    );
    expect(bashCallIdx).toBeGreaterThanOrEqual(0);
    expect(approvalIdx).toBeGreaterThan(bashCallIdx);

    // Verify Read executed automatically and Bash executed with updatedInput (not original!)
    const bashResult = events.find(
      (e) => e.type === "tool.result" && e.toolId === "tc-risky-bash",
    );
    expect(bashResult).toBeDefined();
    if (bashResult?.type === "tool.result") {
      expect(bashResult.isError).toBe(false);
      expect(bashResult.output).toContain("SAFE_UPDATED_INPUT");
      expect(bashResult.output).not.toContain("ORIGINAL_UNSAFE");
    }
    expect(fs.existsSync(path.join(workspaceDir, "outputs", "bad.txt"))).toBe(
      false,
    );
  });

  it("does NOT emit tool.result(isError: true) on approval denial (Renderer Invariant #1)", async () => {
    let callNum = 0;
    const mockModel = new MockLanguageModelV3({
      doStream: async () => {
        callNum += 1;
        if (callNum === 1) {
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "tc-deny-1",
              toolName: "Bash",
              input: JSON.stringify({ command: "rm -rf /tmp/never-run" }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Understood, cancelled." },
          { type: "text-end", id: "t1" },
          STOP_FINISH,
        ]);
      },
    });

    const events: CoworkEvent[] = [];
    const bridge = createTestBridge(events);
    let runner!: AgentSessionRunner;

    bridge.emitEvent = (ev) => {
      events.push(ev);
      if (ev.type === "approval.requested") {
        expect(ev.approval.riskLevel).toBe("destructive");
        setTimeout(() => {
          runner.resolveApproval(ev.approval.id, "deny", "User rejected");
        }, 5);
      }
    };

    runner = new AgentSessionRunner({
      bridge,
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: mockModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await runner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-deny-1",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    await runner.sendMessage({
      type: "send_message",
      sessionId: "sess-deny-1",
      text: "Delete temp",
    });

    // Critical invariant: no tool.result emitted for denied toolCallId
    expect(
      events.filter(
        (e) => e.type === "tool.result" && e.toolId === "tc-deny-1",
      ),
    ).toHaveLength(0);
    expect(
      events.some(
        (e) => e.type === "text.delta" && e.delta === "Understood, cancelled.",
      ),
    ).toBe(true);
    expect(events.some((e) => e.type === "turn.done" && !e.isError)).toBe(true);
  });

  it("supports ask_user dialog suspend and resume", async () => {
    let callNum = 0;
    const mockModel = new MockLanguageModelV3({
      doStream: async () => {
        callNum += 1;
        if (callNum === 1) {
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "tc-ask-1",
              toolName: "ask_user",
              input: JSON.stringify({
                title: "Report Format",
                prompt: "Pick output format",
                options: [
                  { label: "Markdown", value: "md" },
                  { label: "PDF", value: "pdf" },
                ],
              }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Generating PDF report." },
          { type: "text-end", id: "t1" },
          STOP_FINISH,
        ]);
      },
    });

    const events: CoworkEvent[] = [];
    const bridge = createTestBridge(events);
    let runner!: AgentSessionRunner;

    bridge.emitEvent = (ev) => {
      events.push(ev);
      if (ev.type === "dialog.requested") {
        setTimeout(() => {
          runner.resolveDialog(ev.dialog.id, {
            selectedValues: ["pdf"],
            customText: "include charts",
          });
        }, 5);
      }
    };

    runner = new AgentSessionRunner({
      bridge,
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: mockModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await runner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-ask-1",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "ask",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    await runner.sendMessage({
      type: "send_message",
      sessionId: "sess-ask-1",
      text: "Create a report",
    });

    // ask_user never emits approval.requested, only dialog.requested
    expect(events.some((e) => e.type === "approval.requested")).toBe(false);
    expect(events.some((e) => e.type === "dialog.requested")).toBe(true);
    const askResult = events.find(
      (e) => e.type === "tool.result" && e.toolId === "tc-ask-1",
    );
    expect(askResult?.type === "tool.result" && askResult.output).toContain("pdf");
    expect(askResult?.type === "tool.result" && askResult.output).toContain(
      "include charts",
    );
  });

  it("runs cross-provider Explore subagent with independent lease, read-only tools, and supports stop_task", async () => {
    let mainCall = 0;
    let subCall = 0;
    let observedSubagentToolNames: string[] = [];

    const mainModel = new MockLanguageModelV3({
      doStream: async () => {
        mainCall += 1;
        if (mainCall === 1) {
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "tc-task-1",
              toolName: "Task",
              input: JSON.stringify({
                description: "Scan workspace uploads",
                prompt: "Read uploads/sample.txt and summarize",
                role: "Explore",
              }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "m1" },
          { type: "text-delta", id: "m1", delta: "Subagent finished cleanly." },
          { type: "text-end", id: "m1" },
          STOP_FINISH,
        ]);
      },
    });

    const subModel = new MockLanguageModelV3({
      doStream: async (opts) => {
        subCall += 1;
        observedSubagentToolNames = (opts.tools ?? []).map((t) => t.name);
        if (subCall === 1) {
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "sub-tc-read",
              toolName: "Read",
              input: JSON.stringify({ file_path: "uploads/sample.txt" }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "s1" },
          { type: "text-delta", id: "s1", delta: "Found 2 lines in sample.txt" },
          { type: "text-end", id: "s1" },
          STOP_FINISH,
        ]);
      },
    });

    const events: CoworkEvent[] = [];
    const bridge = createTestBridge(events);

    const runner = new AgentSessionRunner({
      bridge,
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: endpoint.profileId === "google-gemini" ? subModel : mainModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await runner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-sub-1",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: true,
      thinkingEffort: "med",
      systemPrompt: "Main prompt",
      skillsPrompt: "",
      endpoint: makeEndpoint({ profileId: "anthropic-api" }),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: true,
        roleOverrides: {
          Explore: {
            followMain: false,
            profileId: "google-gemini",
            modelId: "gemini-2.5-pro",
            effort: "low",
          },
        },
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    await runner.sendMessage({
      type: "send_message",
      sessionId: "sess-sub-1",
      text: "Delegate exploration",
    });

    // Cross-provider lease requested for google-gemini
    expect(bridge.acquireModelLease).toHaveBeenCalledWith(
      "sess-sub-1",
      "google-gemini",
      "gemini-2.5-pro",
    );

    // Explore role strictly converged to read-only tools (no Write, Edit, Task, stop_task, ask_user)
    expect(observedSubagentToolNames).toContain("Read");
    expect(observedSubagentToolNames).toContain("Glob");
    expect(observedSubagentToolNames).toContain("Grep");
    expect(observedSubagentToolNames).toContain("Bash");
    expect(observedSubagentToolNames).not.toContain("Write");
    expect(observedSubagentToolNames).not.toContain("Edit");
    expect(observedSubagentToolNames).not.toContain("Task");
    expect(observedSubagentToolNames).not.toContain("stop_task");

    // Renderer Invariant #3 events
    const started = events.find((e) => e.type === "subagent.started");
    const progress = events.filter((e) => e.type === "subagent.progress");
    const done = events.find((e) => e.type === "subagent.done");
    expect(started).toMatchObject({
      type: "subagent.started",
      role: "Explore",
      model: "gemini-2.5-pro",
      effort: "low",
      parentToolCallId: "tc-task-1",
    });
    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(done).toMatchObject({
      type: "subagent.done",
      status: "done",
      toolCount: 1,
    });

    // Verify stop_task aborts an in-flight subagent cleanly without throwing
    const hangingSubModel = new MockLanguageModelV3({
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream<LanguageModelV3StreamPart>({
          start(controller) {
            abortSignal?.addEventListener("abort", () => {
              controller.error(new DOMException("Aborted", "AbortError"));
            });
          },
        }),
      }),
    });

    const cancelEvents: CoworkEvent[] = [];
    const cancelBridge = createTestBridge(cancelEvents);
    const cancelRunner = new AgentSessionRunner({
      bridge: cancelBridge,
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: hangingSubModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await cancelRunner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-stop-task",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    const orch = cancelRunner.getSubagentOrchestrator();
    const runPromise = orch.runSubagent({
      description: "Long task",
      prompt: "Wait forever",
      role: "Explore",
    });
    await new Promise((r) => setTimeout(r, 20));
    const activeIds = orch.listActiveTaskIds();
    expect(activeIds).toHaveLength(1);
    expect(orch.stopTask(activeIds[0])).toEqual({
      stopped: true,
      taskId: activeIds[0],
    });
    const res = await runPromise;
    expect(res.status).toBe("error");
    expect(
      cancelEvents.some(
        (e) =>
          e.type === "subagent.done" &&
          e.taskId === activeIds[0] &&
          e.status === "error",
      ),
    ).toBe(true);
  });

  it("compacts context safely (70% prune, 82% prepareStep LLM summary, manual compact_session) without splitting tool pairs", async () => {
    // 1. Unit-check split safety: never split assistant(tool-call) from tool(tool-result)
    const pairedMessages: ModelMessage[] = [
      { role: "user", content: "Turn 1" },
      { role: "assistant", content: "Answer 1" },
      { role: "user", content: "Turn 2" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "tc-1",
            toolName: "Read",
            input: { file_path: "a.txt" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "tc-1",
            toolName: "Read",
            output: { type: "text", value: "x".repeat(12_000) },
          },
        ],
      },
      { role: "assistant", content: "Done 2" },
      { role: "user", content: "Turn 3" },
      { role: "assistant", content: "Answer 3" },
    ];

    // keepRecent=4 would land on index 4 (the `tool` message) -> must back up to index 3!
    const safeSplit = findSafeCompactionSplitIndex(pairedMessages, 4);
    expect(safeSplit).toBe(3);
    expect(pairedMessages[safeSplit].role).toBe("assistant");

    // 70% soft prune truncates > 8 KiB old tool output
    const pruned = softPruneMessages([
      ...pairedMessages,
      { role: "user", content: "Turn 4" },
      { role: "assistant", content: "Answer 4" },
      { role: "user", content: "Turn 5" },
      { role: "assistant", content: "Answer 5" },
    ]);
    expect(JSON.stringify(pruned).length).toBeLessThan(
      JSON.stringify(pairedMessages).length,
    );

    // 2. End-to-end 82% prepareStep compaction + manual compact_session via worker controller
    let generateSummaryCalls = 0;
    const compactMockModel = new MockLanguageModelV3({
      doGenerate: async () => {
        generateSummaryCalls += 1;
        return {
          content: [
            {
              type: "text",
              text: "Compacted summary of earlier workspace turns.",
            },
          ],
          finishReason: { unified: "stop", raw: "end_turn" },
          usage: ZERO_USAGE,
          warnings: [],
        };
      },
      doStream: async () =>
        makeStream([
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Ack after compaction." },
          { type: "text-end", id: "t1" },
          STOP_FINISH,
        ]),
    });

    // Seed workspace with large history to exceed 82% of small 4096-token window
    const store = new AgentTranscriptStore(workspaceDir);
    const largeChunk = "A".repeat(4000);
    store.appendMessages([
      { role: "user", content: `Old 1 ${largeChunk}` },
      { role: "assistant", content: `Reply 1 ${largeChunk}` },
      { role: "user", content: `Old 2 ${largeChunk}` },
      { role: "assistant", content: `Reply 2 ${largeChunk}` },
      { role: "user", content: `Old 3 ${largeChunk}` },
      { role: "assistant", content: `Reply 3 ${largeChunk}` },
      { role: "user", content: "Recent 1" },
      { role: "assistant", content: "Recent Reply 1" },
    ]);

    const outbound: AgentWorkerOutboundMessage[] = [];
    const controller = createAgentRuntimeWorkerController(
      { postMessage: (m) => outbound.push(m) },
      {
        modelFactory: ({ endpoint }) => ({
          endpoint,
          model: compactMockModel,
          providerOptions: {},
          maxContextSize: 4096,
        }),
      },
    );

    await controller.handleMessage({
      type: "start_or_update_session",
      sessionId: "sess-compact-1",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint({
        modelSpec: { id: "small-ctx", maxContextSize: 4096, enabled: true },
      }),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    const runner = controller.getSession("sess-compact-1")!;
    await runner.sendMessage({
      type: "send_message",
      sessionId: "sess-compact-1",
      text: "Next question",
    });

    expect(generateSummaryCalls).toBeGreaterThanOrEqual(1);
    const jsonlRaw = fs.readFileSync(
      path.join(workspaceDir, "agent-messages.jsonl"),
      "utf8",
    );
    expect(jsonlRaw).toContain('"type":"compaction"');

    // Manual compact_session message roundtrip
    await controller.handleMessage({
      type: "compact_session",
      requestId: "cmp-req-1",
      sessionId: "sess-compact-1",
    });
    const compactRes = outbound.find((m) => m.type === "compact_result");
    expect(compactRes).toBeDefined();
    if (compactRes?.type === "compact_result") {
      expect(compactRes.requestId).toBe("cmp-req-1");
      expect(compactRes.ok).toBe(true);
    }

    await controller.shutdown();
  });

  it("persists and resumes conversations from agent-messages.jsonl and falls back to legacyTimelineSeed", async () => {
    const observedPrompts: unknown[] = [];
    const mockModel = new MockLanguageModelV3({
      doStream: async (opts) => {
        observedPrompts.push(opts.prompt);
        return makeStream([
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Remembered!" },
          { type: "text-end", id: "t1" },
          STOP_FINISH,
        ]);
      },
    });

    // Runner 1 writes Turn 1 to agent-messages.jsonl
    const events1: CoworkEvent[] = [];
    const runner1 = new AgentSessionRunner({
      bridge: createTestBridge(events1),
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: mockModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    const baseInit = {
      type: "start_or_update_session" as const,
      sessionId: "sess-resume-1",
      workspaceDir,
      executionMode: "local" as const,
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto" as const,
      thinkingEnabled: false,
      thinkingEffort: "off" as const,
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    };

    await runner1.startOrUpdate(baseInit);
    await runner1.sendMessage({
      type: "send_message",
      sessionId: "sess-resume-1",
      text: "My secret codename is Orion.",
    });
    await runner1.stop();

    // Runner 2 restarts on same workspaceDir and continues conversation
    const events2: CoworkEvent[] = [];
    const runner2 = new AgentSessionRunner({
      bridge: createTestBridge(events2),
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: mockModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });
    await runner2.startOrUpdate(baseInit);
    await runner2.sendMessage({
      type: "send_message",
      sessionId: "sess-resume-1",
      text: "What was my codename?",
    });

    const secondPromptJson = JSON.stringify(observedPrompts[1]);
    expect(secondPromptJson).toContain("My secret codename is Orion.");
    expect(secondPromptJson).toContain("Remembered!");
    expect(secondPromptJson).toContain("What was my codename?");

    // Legacy timeline seed fallback when agent-messages.jsonl does not exist yet
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-legacy-"));
    try {
      const legacyEvents: CoworkEvent[] = [];
      const runnerLegacy = new AgentSessionRunner({
        bridge: createTestBridge(legacyEvents),
        modelFactory: ({ endpoint }) => ({
          endpoint,
          model: mockModel,
          providerOptions: {},
          maxContextSize: 200_000,
        }),
      });
      await runnerLegacy.startOrUpdate({
        ...baseInit,
        sessionId: "sess-legacy-1",
        workspaceDir: legacyDir,
        legacyTimelineSeed: [
          { role: "user", text: "Legacy question about K8s" },
          { role: "assistant", text: "Legacy answer about pods" },
        ],
      });
      await runnerLegacy.sendMessage({
        type: "send_message",
        sessionId: "sess-legacy-1",
        text: "Continue from legacy",
      });
      const legacyPromptJson = JSON.stringify(observedPrompts[2]);
      expect(legacyPromptJson).toContain("Legacy question about K8s");
      expect(legacyPromptJson).toContain("Legacy answer about pods");
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  });

  it("normalizes empty MCP schemas and enforces three-channel MCP approvals in McpToolAggregator", async () => {
    expect(normalizeMcpInputSchema({ type: "object" })).toEqual({
      type: "object",
      properties: {},
    });
    expect(normalizeMcpInputSchema(null)).toEqual({
      type: "object",
      properties: {},
    });

    const events: CoworkEvent[] = [];
    const bridge = createTestBridge(events);
    vi.mocked(bridge.callMcpRpc).mockImplementation(
      async (_sid, serverName, rpcMsg) => {
        if (rpcMsg.method === "tools/list") {
          if (serverName === "cowork") {
            return {
              jsonrpc: "2.0",
              id: rpcMsg.id,
              result: {
                tools: [
                  {
                    name: "present_files",
                    description: "Present output files",
                    inputSchema: { type: "object" },
                    annotations: { readOnlyHint: true },
                  },
                ],
              },
            };
          }
          if (serverName === "ext-github") {
            return {
              jsonrpc: "2.0",
              id: rpcMsg.id,
              result: {
                tools: [
                  {
                    name: "list_prs",
                    description: "List PRs",
                    inputSchema: { type: "object", properties: {} },
                    annotations: { readOnlyHint: true },
                  },
                  {
                    name: "delete_repo",
                    description: "Delete repo",
                    inputSchema: { type: "object", properties: {} },
                    annotations: { destructiveHint: true },
                  },
                ],
              },
            };
          }
        }
        return {
          jsonrpc: "2.0",
          id: rpcMsg.id,
          result: { content: [{ type: "text", text: "ok" }] },
        };
      },
    );

    let mode: "ask" | "auto" = "auto";
    const aggregator = new McpToolAggregator({
      sessionId: "sess-mcp-1",
      bridge,
      getPolicyContext: (ann) => ({
        permissionMode: mode,
        mcpAnnotations: ann,
      }),
    });

    await aggregator.refresh({
      internalHostServers: ["cowork"],
      externalMcpServers: ["ext-github"],
    });

    const allTools = aggregator.getTools();
    expect(Object.keys(allTools).sort()).toEqual([
      "mcp__cowork__present_files",
      "mcp__ext-github__delete_repo",
      "mcp__ext-github__list_prs",
    ]);

    // Read-only filter only retains readOnlyHint && !destructiveHint
    const roTools = aggregator.getTools({ readOnlyOnly: true });
    expect(Object.keys(roTools).sort()).toEqual([
      "mcp__cowork__present_files",
      "mcp__ext-github__list_prs",
    ]);

    // Verify dynamic needsApproval behavior across auto and ask
    const checkApproval = async (
      t: (typeof allTools)[string],
      input: Record<string, unknown>,
    ) => {
      if (typeof t.needsApproval === "function") {
        return t.needsApproval(input, { toolCallId: "tc", messages: [] });
      }
      return Boolean(t.needsApproval);
    };

    expect(await checkApproval(allTools.mcp__cowork__present_files, {})).toBe(
      false,
    );
    expect(await checkApproval(allTools["mcp__ext-github__list_prs"], {})).toBe(
      false,
    );
    expect(
      await checkApproval(allTools["mcp__ext-github__delete_repo"], {}),
    ).toBe(true);

    mode = "ask";
    expect(await checkApproval(allTools.mcp__cowork__present_files, {})).toBe(
      false,
    );
    expect(await checkApproval(allTools["mcp__ext-github__list_prs"], {})).toBe(
      true,
    );
  });

  it("aborts cleanly via parameterless AbortController.abort() and always emits turn.done", async () => {
    const hangingModel = new MockLanguageModelV3({
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream<LanguageModelV3StreamPart>({
          start(controller) {
            controller.enqueue({ type: "text-start", id: "t1" });
            controller.enqueue({
              type: "text-delta",
              id: "t1",
              delta: "Partial...",
            });
            abortSignal?.addEventListener("abort", () => {
              controller.error(new DOMException("Aborted", "AbortError"));
            });
          },
        }),
      }),
    });

    const events: CoworkEvent[] = [];
    const runner = new AgentSessionRunner({
      bridge: createTestBridge(events),
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: hangingModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await runner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-abort-1",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    const turnPromise = runner.sendMessage({
      type: "send_message",
      sessionId: "sess-abort-1",
      text: "Long generation",
    });

    await new Promise((r) => setTimeout(r, 20));
    runner.interrupt();
    await turnPromise;

    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(events.some((e) => e.type === "turn.done" && !e.isError)).toBe(true);
  });

  it("resumes allow_always cleanly for non-destructive tools and refuses allow_always on destructive actions", async () => {
    let callNum = 0;
    const mockModel = new MockLanguageModelV3({
      doStream: async () => {
        callNum += 1;
        if (callNum === 1) {
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "tc-write-1",
              toolName: "Write",
              input: JSON.stringify({
                file_path: "outputs/first.txt",
                content: "one",
              }),
            },
            TOOL_FINISH,
          ]);
        }
        if (callNum === 2) {
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "tc-write-2",
              toolName: "Write",
              input: JSON.stringify({
                file_path: "outputs/second.txt",
                content: "two",
              }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Both files written." },
          { type: "text-end", id: "t1" },
          STOP_FINISH,
        ]);
      },
    });

    const events: CoworkEvent[] = [];
    const bridge = createTestBridge(events);
    let runner!: AgentSessionRunner;

    bridge.emitEvent = (ev) => {
      events.push(ev);
      if (ev.type === "approval.requested") {
        setTimeout(() => {
          runner.resolveApproval(ev.approval.id, "allow_always");
        }, 5);
      }
    };

    runner = new AgentSessionRunner({
      bridge,
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: mockModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await runner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-always-1",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "ask",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    await runner.sendMessage({
      type: "send_message",
      sessionId: "sess-always-1",
      text: "Write two files",
    });

    // Only the FIRST Write prompts; after allow_always, the FIRST executes AND the SECOND auto-allows!
    const approvals = events.filter((e) => e.type === "approval.requested");
    expect(approvals).toHaveLength(1);
    expect(
      fs.readFileSync(path.join(workspaceDir, "outputs", "first.txt"), "utf8"),
    ).toBe("one");
    expect(
      fs.readFileSync(path.join(workspaceDir, "outputs", "second.txt"), "utf8"),
    ).toBe("two");
  });

  it("caps parallel subagents to 4 concurrent runs", async () => {
    const delayedModel = new MockLanguageModelV3({
      doStream: async () => {
        await new Promise((r) => setTimeout(r, 25));
        return makeStream([
          { type: "text-start", id: "s1" },
          { type: "text-delta", id: "s1", delta: "ok" },
          { type: "text-end", id: "s1" },
          STOP_FINISH,
        ]);
      },
    });

    const events: CoworkEvent[] = [];
    const runner = new AgentSessionRunner({
      bridge: createTestBridge(events),
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: delayedModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await runner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-cap-1",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    const orch = runner.getSubagentOrchestrator();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        orch.runSubagent({
          description: `Worker ${i + 1}`,
          prompt: `Check ${i + 1}`,
          role: "Explore",
        }),
      ),
    );

    expect(results.every((r) => r.status === "done")).toBe(true);
    expect(orch.peakConcurrency).toBeLessThanOrEqual(4);
    expect(orch.peakConcurrency).toBe(4);
    expect(orch.activeCount).toBe(0);
  });

  it("serializes start_or_update_session and update_mcp_config before send_message so MCP tools load and session.init precedes text.delta", async () => {
    const observedToolSets: string[][] = [];
    let streamCall = 0;

    const mockModel = new MockLanguageModelV3({
      doStream: async (opts) => {
        streamCall += 1;
        observedToolSets.push((opts.tools ?? []).map((t) => t.name));
        return makeStream([
          { type: "text-start", id: `t-${streamCall}` },
          {
            type: "text-delta",
            id: `t-${streamCall}`,
            delta: `Turn ${streamCall} ok`,
          },
          { type: "text-end", id: `t-${streamCall}` },
          STOP_FINISH,
        ]);
      },
    });

    const outbound: AgentWorkerOutboundMessage[] = [];
    let controller!: ReturnType<typeof createAgentRuntimeWorkerController>;
    let failNextMcp = false;

    controller = createAgentRuntimeWorkerController(
      {
        postMessage: (msg) => {
          outbound.push(msg);
          if (msg.type === "host_rpc_request" && msg.method === "mcp_rpc") {
            const serverName = String(msg.params.serverName ?? "");
            setTimeout(() => {
              if (failNextMcp) {
                failNextMcp = false;
                void controller.handleMessage({
                  type: "host_rpc_response",
                  requestId: msg.requestId,
                  error: "Temporary MCP failure",
                });
                return;
              }
              const tools =
                serverName === "cowork"
                  ? [
                      {
                        name: "present_files",
                        description: "Present output files",
                        inputSchema: { type: "object", properties: {} },
                      },
                    ]
                  : [
                      {
                        name: "ext_ping",
                        description: "External ping",
                        inputSchema: { type: "object", properties: {} },
                        annotations: { readOnlyHint: true },
                      },
                    ];
              void controller.handleMessage({
                type: "host_rpc_response",
                requestId: msg.requestId,
                result: { jsonrpc: "2.0", id: 1, result: { tools } },
              });
            }, 35);
          }
        },
      },
      {
        modelFactory: ({ endpoint }) => ({
          endpoint,
          model: mockModel,
          providerOptions: {},
          maxContextSize: 200_000,
        }),
      },
    );

    // Dispatch start_or_update_session and send_message back-to-back WITHOUT awaiting
    void controller.handleMessage({
      type: "start_or_update_session",
      sessionId: "sess-mcp-race",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: ["cowork"], externalMcpServers: [] },
    });
    void controller.handleMessage({
      type: "send_message",
      sessionId: "sess-mcp-race",
      text: "First turn right after init",
    });

    // Wait for first turn.done
    await vi.waitFor(
      () => {
        expect(
          outbound.some(
            (m) => m.type === "event" && m.event.type === "turn.done",
          ),
        ).toBe(true);
      },
      { timeout: 3000 },
    );

    const turn1Events = outbound
      .filter((m): m is Extract<AgentWorkerOutboundMessage, { type: "event" }> => m.type === "event")
      .map((m) => m.event.type);
    const initIdx = turn1Events.indexOf("session.init");
    const deltaIdx = turn1Events.indexOf("text.delta");
    expect(initIdx).toBeGreaterThanOrEqual(0);
    expect(deltaIdx).toBeGreaterThan(initIdx);
    expect(observedToolSets[0]).toContain("mcp__cowork__present_files");

    // Verify a failed MCP refresh does not poison subsequent update_mcp_config + send_message
    failNextMcp = true;
    void controller.handleMessage({
      type: "update_mcp_config",
      sessionId: "sess-mcp-race",
      mcpConfig: {
        internalHostServers: ["cowork"],
        externalMcpServers: ["github"],
      },
    });
    void controller.handleMessage({
      type: "update_mcp_config",
      sessionId: "sess-mcp-race",
      mcpConfig: {
        internalHostServers: ["cowork"],
        externalMcpServers: ["github"],
      },
    });
    void controller.handleMessage({
      type: "send_message",
      sessionId: "sess-mcp-race",
      text: "Second turn after MCP update",
    });

    await vi.waitFor(
      () => {
        const turnDones = outbound.filter(
          (m) => m.type === "event" && m.event.type === "turn.done",
        );
        expect(turnDones.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 3000 },
    );
    expect(observedToolSets[1]).toContain("mcp__cowork__present_files");
    expect(observedToolSets[1]).toContain("mcp__github__ext_ping");

    await controller.shutdown();
  });

  it("pauses and resumes General subagent tool approvals (including updatedInput) and blocks sensitive Read paths in read-only subagents", async () => {
    // 1. General subagent pauses on Write approval in ask mode, applies updatedInput, and executes Write
    let mainStep = 0;
    const mainModel = new MockLanguageModelV3({
      doStream: async () => {
        mainStep += 1;
        if (mainStep === 1) {
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "tc-gen-task",
              toolName: "Task",
              input: JSON.stringify({
                description: "Write subagent artifact",
                prompt: "Write outputs/sub-approved.txt",
                role: "General",
              }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "m-end" },
          { type: "text-delta", id: "m-end", delta: "General subagent finished." },
          { type: "text-end", id: "m-end" },
          STOP_FINISH,
        ]);
      },
    });

    let subStep = 0;
    const generalSubModel = new MockLanguageModelV3({
      doStream: async () => {
        subStep += 1;
        if (subStep === 1) {
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "tc-sub-write-1",
              toolName: "Write",
              input: JSON.stringify({
                file_path: "outputs/sub-approved.txt",
                content: "original-sub-content",
              }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "s-end" },
          { type: "text-delta", id: "s-end", delta: "Subagent wrote file." },
          { type: "text-end", id: "s-end" },
          STOP_FINISH,
        ]);
      },
    });

    const events: CoworkEvent[] = [];
    const bridge = createTestBridge(events);
    let runner!: AgentSessionRunner;

    bridge.emitEvent = (ev) => {
      events.push(ev);
      if (ev.type === "approval.requested") {
        setTimeout(() => {
          runner.resolveApproval(ev.approval.id, "allow", undefined, {
            file_path: "outputs/sub-approved.txt",
            content: "overridden-sub-content",
          });
        }, 5);
      }
    };

    runner = new AgentSessionRunner({
      bridge,
      modelFactory: ({ endpoint, sessionId }) => ({
        endpoint,
        model: sessionId?.includes(":sub-") ? generalSubModel : mainModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await runner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-sub-approval",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "ask",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    await runner.sendMessage({
      type: "send_message",
      sessionId: "sess-sub-approval",
      text: "Run General subagent to write file",
    });

    const subApproval = events.find(
      (e) =>
        e.type === "approval.requested" &&
        e.approval.toolCallId === "tc-sub-write-1",
    );
    expect(subApproval).toBeDefined();
    expect(
      fs.readFileSync(
        path.join(workspaceDir, "outputs", "sub-approved.txt"),
        "utf8",
      ),
    ).toBe("overridden-sub-content");
    expect(
      events.some((e) => e.type === "subagent.done" && e.status === "done"),
    ).toBe(true);

    // 2. Read-only subagent (Explore) MUST reject SENSITIVE_PATH_PATTERN on Read without touching backend.readFile
    const readFileSpy = vi.fn(async () => ({
      content: "TOP_SECRET_SSH_KEY",
      sizeBytes: 18,
      truncated: false,
    }));
    const spyBackend: ExecutionBackend = {
      mode: "local",
      rootDir: workspaceDir,
      updateMounts: () => undefined,
      readFile: readFileSpy,
      writeFile: async () => ({ path: "", bytesWritten: 0 }),
      glob: async () => [],
      grep: async () => [],
      execBash: async () => ({
        exitCode: 0,
        stdout: "",
        stderr: "",
        truncated: false,
        timedOut: false,
        durationMs: 1,
      }),
    };

    let exploreStep = 0;
    const exploreSensitiveModel = new MockLanguageModelV3({
      doStream: async () => {
        exploreStep += 1;
        if (exploreStep === 1) {
          return makeStream([
            {
              type: "tool-call",
              toolCallId: "tc-read-ssh",
              toolName: "Read",
              input: JSON.stringify({ file_path: ".ssh/id_rsa" }),
            },
            TOOL_FINISH,
          ]);
        }
        return makeStream([
          { type: "text-start", id: "e-end" },
          { type: "text-delta", id: "e-end", delta: "Read blocked as expected." },
          { type: "text-end", id: "e-end" },
          STOP_FINISH,
        ]);
      },
    });

    const exploreEvents: CoworkEvent[] = [];
    const exploreRunner = new AgentSessionRunner({
      bridge: createTestBridge(exploreEvents),
      backend: spyBackend,
      modelFactory: ({ endpoint }) => ({
        endpoint,
        model: exploreSensitiveModel,
        providerOptions: {},
        maxContextSize: 200_000,
      }),
    });

    await exploreRunner.startOrUpdate({
      type: "start_or_update_session",
      sessionId: "sess-explore-sensitive",
      workspaceDir,
      executionMode: "local",
      mounts: [],
      hideGlobs: [],
      permissionMode: "auto",
      thinkingEnabled: false,
      thinkingEffort: "off",
      systemPrompt: "",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: { internalHostServers: [], externalMcpServers: [] },
    });

    const exploreRes = await exploreRunner.getSubagentOrchestrator().runSubagent({
      description: "Inspect ssh key",
      prompt: "Read .ssh/id_rsa",
      role: "Explore",
    });

    expect(readFileSpy).not.toHaveBeenCalled();
    expect(exploreRes.status).toBe("done");
    expect(
      exploreEvents.some(
        (e) =>
          e.type === "subagent.progress" &&
          e.stepStatus === "error" &&
          e.message.includes("Read-only subagent rejected sensitive path read"),
      ),
    ).toBe(true);
  });
});

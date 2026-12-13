import { describe, expect, it } from "vitest";
import type { CoworkEvent } from "@navis/ipc-contract";
import {
  buildClaudeCliArgs,
  ClaudeControlProtocol,
} from "../src/workers/protocol/claudeControlProtocol.js";
import { CodexAppServerProtocol } from "../src/workers/protocol/codexAppServerProtocol.js";

describe("ClaudeControlProtocol bidirectional stream-json engine", () => {
  it("builds full Claude Desktop Cowork CLI arguments", () => {
    const args = buildClaudeCliArgs({
      model: "claude-sonnet-4-5",
      permissionMode: "auto-edit",
      resumeSessionId: "cli-sess-42",
      mcpConfigPath: "/tmp/navis-mcp.json",
    });

    expect(args).toContain("--input-format");
    expect(args).toContain("stream-json");
    expect(args).toContain("--output-format");
    expect(args).toContain("--verbose");
    expect(args).toContain("--await-initialize");
    expect(args).toContain("--include-partial-messages");
    expect(args).toContain("--include-hook-events");
    expect(args).toContain("--replay-user-messages");
    expect(args).toContain("--permission-prompt-tool=stdio");
    expect(args).toContain("--permission-mode");
    expect(args).toContain("acceptEdits");
    expect(args).toContain("--resume");
    expect(args).toContain("cli-sess-42");
  });

  it("handles initialize handshake, can_use_tool approvals, elicitation dialogs, subagents, and interrupt", async () => {
    const outbound: Array<Record<string, unknown>> = [];
    const events: CoworkEvent[] = [];

    const proto = new ClaudeControlProtocol("cw-test-1", {
      writeLine: (line) => outbound.push(JSON.parse(line) as Record<string, unknown>),
      emitEvent: (ev) => events.push(ev),
    });

    // 1. Initialize handshake
    const initPromise = proto.sendInitialize({
      permissionMode: "ask",
      skillsPrompt: "Skill: cowork-workspace",
      mcpServers: { navis: { type: "http", url: "http://127.0.0.1:9999/mcp" } },
    });
    expect(outbound).toHaveLength(1);
    const initReq = outbound[0];
    expect(initReq.type).toBe("control_request");
    expect((initReq.request as { subtype: string }).subtype).toBe("initialize");

    proto.handleLine(
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: initReq.request_id,
          response: { ok: true },
        },
      }),
    );
    await expect(initPromise).resolves.toEqual({ ok: true });
    expect(proto.isInitialized).toBe(true);

    // 2. System init + streaming text/thinking deltas + tool call/result
    proto.handleLine(
      JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: "cli-abc-123",
        model: "claude-sonnet-4-5",
        mcp_servers: [{ name: "navis", status: "connected" }],
      }),
    );
    expect(proto.currentCliSessionId).toBe("cli-abc-123");

    proto.handleLine(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "thinking_delta", thinking: "Inspecting workspace..." },
        },
      }),
    );
    proto.handleLine(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Hello " },
        },
      }),
    );
    // Assistant message with duplicate text should NOT emit duplicate text.delta
    proto.handleLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "Hello " },
            {
              type: "tool_use",
              id: "tool-1",
              name: "Bash",
              input: { command: "ls -la" },
            },
          ],
        },
      }),
    );

    const textDeltas = events.filter((e) => e.type === "text.delta");
    expect(textDeltas).toHaveLength(1);

    // 3. CLI -> Host can_use_tool HITL pause & allow_always response
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "cli-req-tool-1",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "ls -la" },
        },
      }),
    );

    const approvalEvt = events.find((e) => e.type === "approval.requested");
    expect(approvalEvt).toBeDefined();
    if (approvalEvt?.type !== "approval.requested") throw new Error("Expected approval");

    const ok = proto.respondToToolApproval(approvalEvt.approval.id, "allow_always");
    expect(ok).toBe(true);

    const reply = outbound[outbound.length - 1] as {
      type: string;
      response: { subtype: string; request_id: string; response: { behavior: string } };
    };
    expect(reply.type).toBe("control_response");
    expect(reply.response.request_id).toBe("cli-req-tool-1");
    expect(reply.response.response.behavior).toBe("allow");

    // Subsequent Bash call should auto-allow immediately without emitting another approval
    const beforeCount = events.filter((e) => e.type === "approval.requested").length;
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "cli-req-tool-2",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "pwd" },
        },
      }),
    );
    expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(beforeCount);
    expect(
      (outbound[outbound.length - 1] as { response: { request_id: string } }).response
        .request_id,
    ).toBe("cli-req-tool-2");

    // 4. CLI -> Host request_user_dialog (elicitation)
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "cli-req-dlg-1",
        request: {
          subtype: "request_user_dialog",
          title: "Output Format",
          prompt: "Choose report format",
          options: [
            { label: "Markdown", value: "md" },
            { label: "DOCX", value: "docx" },
          ],
        },
      }),
    );
    const dlgEvt = events.find((e) => e.type === "dialog.requested");
    expect(dlgEvt).toBeDefined();
    if (dlgEvt?.type !== "dialog.requested") throw new Error("Expected dialog");

    proto.respondToUserDialog(dlgEvt.dialog.id, {
      selectedValues: ["docx"],
      customText: "include charts",
    });
    const dlgReply = outbound[outbound.length - 1] as {
      response: { request_id: string; response: { answers: string[] } };
    };
    expect(dlgReply.response.request_id).toBe("cli-req-dlg-1");
    expect(dlgReply.response.response.answers).toEqual(["docx", "include charts"]);

    // 5. Subagent lifecycle events
    proto.handleLine(
      JSON.stringify({
        type: "system",
        subtype: "task_started",
        task_id: "sub-99",
        title: "Scan logs",
      }),
    );
    proto.handleLine(
      JSON.stringify({
        type: "system",
        subtype: "task_progress",
        task_id: "sub-99",
        message: "Processed 500 lines",
      }),
    );
    proto.handleLine(
      JSON.stringify({
        type: "system",
        subtype: "task_notification",
        task_id: "sub-99",
        status: "done",
        summary: "Zero errors found",
      }),
    );

    expect(events.some((e) => e.type === "subagent.started")).toBe(true);
    expect(events.some((e) => e.type === "subagent.progress")).toBe(true);
    expect(events.some((e) => e.type === "subagent.done")).toBe(true);

    // 6. Host -> CLI interrupt + set_model + set_permission_mode
    const intPromise = proto.sendInterrupt();
    const intReq = outbound[outbound.length - 1];
    expect((intReq.request as { subtype: string }).subtype).toBe("interrupt");
    proto.handleLine(
      JSON.stringify({
        type: "control_response",
        response: { subtype: "success", request_id: intReq.request_id, response: {} },
      }),
    );
    await expect(intPromise).resolves.toEqual({});

    // 7. Turn done
    proto.handleLine(
      JSON.stringify({
        type: "result",
        result: "All done",
        duration_ms: 1450,
        total_cost_usd: 0.012,
        usage: { input_tokens: 400, output_tokens: 120 },
        is_error: false,
      }),
    );
    const doneEvt = events.find((e) => e.type === "turn.done");
    expect(doneEvt).toBeDefined();
    if (doneEvt?.type === "turn.done") {
      expect(doneEvt.costUsd).toBe(0.012);
      expect(doneEvt.inputTokens).toBe(400);
    }
  });
});

describe("CodexAppServerProtocol JSON-RPC engine", () => {
  it("completes initialize -> thread/start -> turn/start and streams deltas + approvals", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const events: CoworkEvent[] = [];

    const proto = new CodexAppServerProtocol("cw-codex-1", {
      writeLine: (line) => {
        const msg = JSON.parse(line) as Record<string, unknown>;
        sent.push(msg);
        // Auto-reply to RPC requests
        if (msg.method === "initialize") {
          proto.handleLine(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
        } else if (msg.method === "thread/start") {
          proto.handleLine(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { model: "gpt-5.3-codex", thread: { id: "thr-77" } },
            }),
          );
        } else if (msg.method === "mcpServerStatus/list") {
          proto.handleLine(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ name: "navis", tools: { ops_health: {} } }] },
            }),
          );
        } else if (msg.method === "turn/start") {
          proto.handleLine(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
        }
      },
      emitEvent: (ev) => events.push(ev),
    });

    const threadId = await proto.initialize({ permissionMode: "ask" });
    expect(threadId).toBe("thr-77");
    expect(events.some((e) => e.type === "session.init" && e.mcpStatus === "connected")).toBe(
      true,
    );

    await proto.sendTurn("Check pod logs");
    proto.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: "srv-apr-1",
        method: "execCommand/requestApproval",
        params: { command: "kubectl get pods" },
      }),
    );
    const apr = events.find((e) => e.type === "approval.requested");
    expect(apr).toBeDefined();
    if (apr?.type === "approval.requested") {
      expect(proto.respondToApproval(apr.approval.id, "allow")).toBe(true);
      const decisionMsg = sent[sent.length - 1] as { result: { decision: string } };
      expect(decisionMsg.result.decision).toBe("accept");
    }

    proto.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/agentMessage/delta",
        params: { delta: "All pods healthy." },
      }),
    );
    proto.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: { turn: { status: "completed", durationMs: 850 } },
      }),
    );

    expect(events.some((e) => e.type === "text.delta" && e.delta === "All pods healthy.")).toBe(
      true,
    );
    expect(events.some((e) => e.type === "turn.done" && !e.isError)).toBe(true);
  });
});

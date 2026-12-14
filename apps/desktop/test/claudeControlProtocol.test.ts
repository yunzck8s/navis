import { describe, expect, it } from "vitest";
import type { CoworkEvent } from "@navis/ipc-contract";
import {
  buildClaudeCliArgs,
  ClaudeControlProtocol,
  isSafeReadOnlyBashCommand,
} from "../src/workers/protocol/claudeControlProtocol.js";
import { CodexAppServerProtocol } from "../src/workers/protocol/codexAppServerProtocol.js";

describe("ClaudeControlProtocol bidirectional stream-json engine", () => {
  it("builds full Claude Desktop Cowork CLI arguments", () => {
    const args = buildClaudeCliArgs({
      model: "claude-sonnet-4-5",
      permissionMode: "auto",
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
    expect(args).toContain("auto");
    expect(args).toContain("--allow-dangerously-skip-permissions");
    expect(args).toContain("--resume");
    expect(args).toContain("cli-sess-42");

    const bypassArgs = buildClaudeCliArgs({
      permissionMode: "bypass",
    });
    expect(bypassArgs).toContain("bypassPermissions");
    expect(bypassArgs).toContain("--allow-dangerously-skip-permissions");

    const adaptiveArgs = buildClaudeCliArgs({
      permissionMode: "ask",
      thinkingEnabled: true,
      thinkingEffort: "high",
    });
    expect(adaptiveArgs).toContain("--thinking=adaptive");
    expect(adaptiveArgs).toContain("--thinking-display");
    expect(adaptiveArgs).toContain("summarized");
    expect(adaptiveArgs).toContain("--effort");
    expect(adaptiveArgs).toContain("high");

    const disabledArgs = buildClaudeCliArgs({
      permissionMode: "ask",
      thinkingEnabled: false,
      thinkingEffort: "med",
    });
    expect(disabledArgs).toContain("--thinking=disabled");
    expect(disabledArgs).not.toContain("--effort");
  });

  it("sends apply_flag_settings and set_max_thinking_tokens on live thinking toggle", async () => {
    const outbound: Array<Record<string, unknown>> = [];
    const proto = new ClaudeControlProtocol("cw-test-think", {
      writeLine: (line) => outbound.push(JSON.parse(line) as Record<string, unknown>),
      emitEvent: () => undefined,
    });

    const pEnable = proto.sendThinkingConfig(true, "max");
    expect(outbound).toHaveLength(1);
    const req1 = outbound[0] as { request_id: string; request: Record<string, unknown> };
    expect(req1.request).toEqual({
      subtype: "apply_flag_settings",
      settings: { effortLevel: "max" },
    });
    proto.handleLine(
      JSON.stringify({
        type: "control_response",
        response: { subtype: "success", request_id: req1.request_id, response: {} },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(outbound).toHaveLength(2);
    const req2 = outbound[1] as { request_id: string; request: Record<string, unknown> };
    expect(req2.request).toEqual({
      subtype: "set_max_thinking_tokens",
      max_thinking_tokens: null,
      thinking_display: "summarized",
    });
    proto.handleLine(
      JSON.stringify({
        type: "control_response",
        response: { subtype: "success", request_id: req2.request_id, response: {} },
      }),
    );
    await pEnable;

    const pDisable = proto.sendThinkingConfig(false, "med");
    expect(outbound).toHaveLength(3);
    const req3 = outbound[2] as { request_id: string; request: Record<string, unknown> };
    expect(req3.request).toEqual({
      subtype: "set_max_thinking_tokens",
      max_thinking_tokens: 0,
      thinking_display: "omitted",
    });
    proto.handleLine(
      JSON.stringify({
        type: "control_response",
        response: { subtype: "success", request_id: req3.request_id, response: {} },
      }),
    );
    await pDisable;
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

  it("classifies read-only vs risky Bash commands and gates can_use_tool by ask/auto/bypass modes", async () => {
    // 1. Safe read-only Bash inspection queries
    expect(isSafeReadOnlyBashCommand("kubectl config get-contexts 2>&1 | head -50")).toBe(true);
    expect(isSafeReadOnlyBashCommand("kubectl --context ms get nodes -o wide")).toBe(true);
    expect(
      isSafeReadOnlyBashCommand(
        'echo "=== PODS ==="; kubectl -n vmks get deploy,sts 2>&1 | grep -i vm',
      ),
    ).toBe(true);
    expect(isSafeReadOnlyBashCommand("helm list -A")).toBe(true);
    expect(isSafeReadOnlyBashCommand("git status && git log -n 5")).toBe(true);

    // 2. Risky / mutating commands must fail closed
    expect(isSafeReadOnlyBashCommand("kubectl --context ms delete pod foo")).toBe(false);
    expect(isSafeReadOnlyBashCommand("kubectl exec my-pod -- sh")).toBe(false);
    expect(isSafeReadOnlyBashCommand("rm -rf /tmp/x")).toBe(false);
    expect(isSafeReadOnlyBashCommand("echo bad > /etc/hosts")).toBe(false);
    expect(isSafeReadOnlyBashCommand("sed -i 's/a/b/' file.txt")).toBe(false);
    expect(isSafeReadOnlyBashCommand("curl -X POST https://api.example.com")).toBe(false);
    expect(isSafeReadOnlyBashCommand("kubectl get pods $(whoami)")).toBe(false);

    // 3. Protocol can_use_tool enforcement across ask / auto / bypass
    const sent: Array<Record<string, unknown>> = [];
    const events: CoworkEvent[] = [];
    const proto = new ClaudeControlProtocol("cw-perm-test", {
      writeLine: (line) => sent.push(JSON.parse(line) as Record<string, unknown>),
      emitEvent: (ev) => events.push(ev),
      initialPermissionMode: "auto",
    });

    // Safe kubectl query in `auto` mode -> auto-allows without approval.requested
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "req-safe-1",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "kubectl --context ms get nodes -o wide" },
        },
      }),
    );
    expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(0);
    expect(sent.at(-1)).toMatchObject({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req-safe-1",
        response: { behavior: "allow" },
      },
    });

    // Risky kubectl delete in `auto` mode -> emits approval.requested
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "req-risk-1",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "kubectl --context ms delete pod bad-pod" },
        },
      }),
    );
    expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(1);

    // Switch mid-session to `bypass` -> even risky delete auto-approves immediately
    void proto.sendSetPermissionMode("bypass");
    expect(sent.at(-1)).toMatchObject({
      type: "control_request",
      request: { subtype: "set_permission_mode", mode: "bypassPermissions" },
    });
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "req-risk-bypass",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "kubectl --context ms delete pod bad-pod" },
        },
      }),
    );
    expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req-risk-bypass",
        response: { behavior: "allow" },
      },
    });

    // Switch mid-session to `ask` -> even safe read query asks for approval
    void proto.sendSetPermissionMode("ask");
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "req-safe-ask",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "kubectl get nodes" },
        },
      }),
    );
    expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(2);
  });
});

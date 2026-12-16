import type { AgentWorkerInboundMessage } from "./workerMessages.js";
import {
  HostToolBridge,
  type WorkerPortSender,
} from "./agent/hostToolBridge.js";
import {
  AgentSessionRunner,
  type SessionRunnerOptions,
} from "./agent/sessionRunner.js";

export interface AgentWorkerController {
  handleMessage(msg: AgentWorkerInboundMessage): Promise<void>;
  getSession(sessionId: string): AgentSessionRunner | undefined;
  shutdown(): Promise<void>;
}

/**
 * Creates the message dispatcher for `agentRuntimeWorker` (`serviceName: "navis-agent-runtime"`).
 * Exported so tests can drive the full worker protocol in-process without Electron IPC.
 */
export function createAgentRuntimeWorkerController(
  port: WorkerPortSender,
  runnerOverrides?: Partial<Omit<SessionRunnerOptions, "bridge">>,
): AgentWorkerController {
  const bridge = new HostToolBridge(port);
  const sessions = new Map<string, AgentSessionRunner>();

  const getOrCreateSession = (sessionId: string): AgentSessionRunner => {
    let runner = sessions.get(sessionId);
    if (!runner) {
      runner = new AgentSessionRunner({
        bridge,
        ...runnerOverrides,
      });
      sessions.set(sessionId, runner);
    }
    return runner;
  };

  const handleMessage = async (
    msg: AgentWorkerInboundMessage,
  ): Promise<void> => {
    switch (msg.type) {
      case "start_or_update_session": {
        const runner = getOrCreateSession(msg.sessionId);
        await runner.startOrUpdate(msg);
        return;
      }

      case "regenerate_turn":
      case "edit_and_resend":
      case "send_message": {
        const runner = sessions.get(msg.sessionId);
        if (!runner) {
          bridge.emitEvent({
            type: "error",
            sessionId: msg.sessionId,
            timestamp: new Date().toISOString(),
            code: "SESSION_NOT_INITIALIZED",
            message: `Agent session "${msg.sessionId}" is not initialized`,
          });
          bridge.emitEvent({
            type: "turn.done",
            sessionId: msg.sessionId,
            timestamp: new Date().toISOString(),
            isError: true,
          });
          return;
        }
        // Dispatch asynchronously so concurrent `interrupt`, `approval_decision`,
        // `dialog_answer`, `host_rpc_response`, and `vm_proc_event` messages
        // are processed while the turn is streaming.
        const turn =
          msg.type === "send_message"
            ? runner.sendMessage(msg)
            : msg.type === "regenerate_turn"
              ? runner.regenerateTurn(msg)
              : runner.editAndResend(msg);
        void turn.catch((err) => {
          bridge.emitEvent({
            type: "error",
            sessionId: msg.sessionId,
            timestamp: new Date().toISOString(),
            code: "AGENT_UNHANDLED_ERROR",
            message: err instanceof Error ? err.message : String(err),
          });
          bridge.emitEvent({
            type: "turn.done",
            sessionId: msg.sessionId,
            timestamp: new Date().toISOString(),
            isError: true,
          });
        });
        return;
      }

      case "steer_message": {
        const runner = sessions.get(msg.sessionId);
        let delivered = false;
        try {
          if (runner) delivered = (await runner.steerMessage(msg)).delivered;
        } finally {
          port.postMessage({
            type: "steer_result",
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            delivered,
          });
        }
        return;
      }

      case "stop_subagent": {
        sessions.get(msg.sessionId)?.stopSubagent(msg.taskId);
        return;
      }

      case "interrupt": {
        sessions.get(msg.sessionId)?.interrupt();
        return;
      }

      case "stop_session": {
        const runner = sessions.get(msg.sessionId);
        if (runner) {
          sessions.delete(msg.sessionId);
          await runner.stop();
        }
        return;
      }

      case "update_model": {
        sessions.get(msg.sessionId)?.updateModel(msg.endpoint);
        return;
      }

      case "update_permission_mode": {
        sessions.get(msg.sessionId)?.updatePermissionMode(msg.mode);
        return;
      }

      case "update_thinking_config": {
        sessions
          .get(msg.sessionId)
          ?.updateThinkingConfig(msg.thinkingEnabled, msg.thinkingEffort);
        return;
      }

      case "update_mounts": {
        sessions
          .get(msg.sessionId)
          ?.updateMounts(msg.mounts, msg.hideGlobs);
        return;
      }

      case "update_agent_model_config": {
        sessions
          .get(msg.sessionId)
          ?.updateAgentModelConfig(msg.agentModelConfig);
        return;
      }

      case "update_mcp_config": {
        const runner = sessions.get(msg.sessionId);
        if (runner) {
          await runner.updateMcpConfig(msg.mcpConfig);
        }
        return;
      }

      case "approval_decision": {
        sessions
          .get(msg.sessionId)
          ?.resolveApproval(
            msg.approvalId,
            msg.decision,
            msg.reason,
            msg.updatedInput,
          );
        return;
      }

      case "dialog_answer": {
        sessions.get(msg.sessionId)?.resolveDialog(msg.dialogId, {
          selectedValues: msg.selectedValues,
          customText: msg.customText,
          cancelled: msg.cancelled,
        });
        return;
      }

      case "compact_session": {
        const runner = sessions.get(msg.sessionId);
        if (!runner) {
          bridge.postCompactResult({
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            ok: false,
            compacted: false,
            beforeTokens: 0,
            afterTokens: 0,
            message: `Agent session "${msg.sessionId}" is not active`,
          });
          return;
        }
        const outcome = await runner.compactSession();
        bridge.postCompactResult({
          requestId: msg.requestId,
          sessionId: msg.sessionId,
          ...outcome,
        });
        return;
      }

      case "host_rpc_response": {
        bridge.handleRpcResponse(msg);
        return;
      }

      case "vm_proc_event": {
        bridge.handleVmProcEvent(msg);
        return;
      }
    }
  };

  const shutdown = async (): Promise<void> => {
    const runners = Array.from(sessions.values());
    sessions.clear();
    await Promise.all(runners.map((r) => r.stop().catch(() => undefined)));
    bridge.dispose("Agent worker shutting down");
  };

  return {
    handleMessage,
    getSession: (sessionId) => sessions.get(sessionId),
    shutdown,
  };
}

if (process.parentPort) {
  const parentPort = process.parentPort;
  const controller = createAgentRuntimeWorkerController(
    {
      postMessage: (msg) => parentPort.postMessage(msg),
    },
    { streamRetries: 1 },
  );

  parentPort.on("message", (evt) => {
    void controller
      .handleMessage(evt.data as AgentWorkerInboundMessage)
      .catch((err) => {
        console.error("[navis:agentRuntimeWorker] Unhandled message error:", err);
      });
  });

  parentPort.postMessage({ type: "ready" });
}

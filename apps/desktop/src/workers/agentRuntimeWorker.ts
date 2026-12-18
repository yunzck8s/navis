import type { AgentWorkerInboundMessage, InvestigationRequest } from "./workerMessages.js";
import { Investigations } from "./pi/investigations.js";
import {
  PiWorkerHostToolBridge,
  type WorkerPortSender,
} from "./pi/hostToolBridge.js";
import {
  type PiManagedSession,
  PiSessionHost,
  type PiSessionHostOptions,
} from "./pi/piSessionHost.js";

export type AgentRuntimeEngine = "pi";

export interface AgentWorkerController {
  readonly engine: AgentRuntimeEngine;
  handleMessage(msg: AgentWorkerInboundMessage): Promise<void>;
  getSession(sessionId: string): PiManagedSession | undefined;
  shutdown(): Promise<void>;
}

export type PiAgentWorkerController = AgentWorkerController;

export interface AgentWorkerControllerOptions {
  /** Optional overrides forwarded to `PiSessionHost`. */
  piOptions?: Partial<Omit<PiSessionHostOptions, "bridge">>;
}

/**
 * Creates the message dispatcher for `agentRuntimeWorker` (`serviceName: "navis-agent-runtime"`).
 *
 * Unconditionally runs the embedded Pi 1.10.0 engine (`PiSessionHost`).
 */
export function createAgentRuntimeWorkerController(
  port: WorkerPortSender,
  options?: AgentWorkerControllerOptions,
): PiAgentWorkerController {
  const investigations = new Investigations(msg=>port.postMessage(msg));
  const bridge = new PiWorkerHostToolBridge(port);
  const host = new PiSessionHost({
    bridge,
    ...options?.piOptions,
  });

  return {
    engine: "pi",
    handleMessage: (msg) => msg.type.startsWith("investigat")
      ? investigations.handle(msg as InvestigationRequest)
      : host.handleMessage(msg),
    getSession: (sessionId) => host.getSession(sessionId),
    shutdown: () => { investigations.shutdown(); return host.shutdown(); },
  };
}

async function configureLongHttpDispatcher(): Promise<void> {
  try {
    const undici = (await import("undici")) as {
      Agent?: new (opts: { headersTimeout: number; bodyTimeout: number }) => unknown;
      setGlobalDispatcher?: (dispatcher: unknown) => void;
    };
    if (undici.Agent && undici.setGlobalDispatcher) {
      undici.setGlobalDispatcher(
        new undici.Agent({
          headersTimeout: 360_000,
          bodyTimeout: 360_000,
        }),
      );
    }
  } catch {
    // Non-fatal if undici is not directly resolvable in this runtime
  }
}

if (process.parentPort) {
  void configureLongHttpDispatcher();
  const parentPort = process.parentPort;
  const controller = createAgentRuntimeWorkerController({
    postMessage: (msg) => parentPort.postMessage(msg),
  });

  parentPort.on("message", (evt) => {
    void controller
      .handleMessage(evt.data as AgentWorkerInboundMessage)
      .catch((err) => {
        console.error("[navis:agentRuntimeWorker] Unhandled message error:", err);
      });
  });

  parentPort.postMessage({ type: "ready" });
}

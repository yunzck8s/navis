import type {
  ApprovalDecision,
  CoworkEvent,
  HarnessKind,
  PermissionMode,
  TranscriptSearchHit,
} from "@navis/ipc-contract";

/* -------------------------------------------------------------------------- */
/*  cliSpawnHostWorker messages                                               */
/* -------------------------------------------------------------------------- */

export type CliWorkerInboundMessage =
  | {
      type: "start_session";
      sessionId: string;
      harness: HarnessKind;
      cwd: string;
      model?: string;
      permissionMode: PermissionMode;
      resumeSessionId?: string;
      env: Record<string, string>;
      unsetKeys?: string[];
      mcpServers?: Record<string, unknown>;
      mcpUrl?: string;
      mcpBearerEnvVar?: string;
      appendSystemPrompt?: string;
      skillsPrompt?: string;
    }
  | {
      type: "send_message";
      sessionId: string;
      text: string;
      attachments?: string[];
    }
  | { type: "interrupt"; sessionId: string }
  | { type: "set_model"; sessionId: string; model: string }
  | { type: "set_permission_mode"; sessionId: string; mode: PermissionMode }
  | {
      type: "approval_decision";
      sessionId: string;
      approvalId: string;
      decision: ApprovalDecision;
      reason?: string;
      updatedInput?: Record<string, unknown>;
    }
  | {
      type: "dialog_answer";
      sessionId: string;
      dialogId: string;
      selectedValues?: string[];
      customText?: string;
      cancelled?: boolean;
    }
  | { type: "stop_session"; sessionId: string };

export type CliWorkerOutboundMessage =
  | { type: "ready" }
  | { type: "event"; event: CoworkEvent }
  | { type: "session_exited"; sessionId: string; code: number | null; stderr: string };

/* -------------------------------------------------------------------------- */
/*  mcpRuntimeWorker messages                                                 */
/* -------------------------------------------------------------------------- */

export type McpWorkerInboundMessage =
  | {
      type: "start_server";
      serverId: string;
      name: string;
      transport: "stdio" | "http";
      command?: string;
      args?: string[];
      url?: string;
      env?: Record<string, string>;
    }
  | { type: "stop_server"; serverId: string }
  | { type: "health_check"; serverId: string };

export type McpWorkerOutboundMessage =
  | { type: "ready" }
  | {
      type: "server_status";
      serverId: string;
      status: "connected" | "stopped" | "error" | "starting";
      toolCount: number;
      lastError?: string;
    };

/* -------------------------------------------------------------------------- */
/*  transcriptSearchWorker messages                                           */
/* -------------------------------------------------------------------------- */

export type SearchWorkerInboundMessage = {
  type: "search";
  requestId: string;
  sessionsDir: string;
  query: string;
  limit: number;
  sessionTitles: Record<string, string>;
};

export type SearchWorkerOutboundMessage =
  | { type: "ready" }
  | {
      type: "search_result";
      requestId: string;
      hits: TranscriptSearchHit[];
    };

/* -------------------------------------------------------------------------- */
/*  stallSamplerWorker messages                                               */
/* -------------------------------------------------------------------------- */

export type StallWorkerInboundMessage =
  | { type: "configure"; intervalMs: number; warnThresholdMs: number }
  | { type: "pong"; seq: number; sentAt: number };

export type StallWorkerOutboundMessage =
  | { type: "ready" }
  | { type: "ping"; seq: number; sentAt: number }
  | { type: "stall_detected"; lagMs: number; seq: number };

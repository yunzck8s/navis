import type {
  ApprovalDecision,
  CoworkEvent,
  HarnessKind,
  McpToolInfo,
  PermissionMode,
  ThinkingEffortLevel,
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
      sdkMcpServers?: string[];
      sdkMcpServerManifests?: Record<string, unknown>;
      mcpUrl?: string;
      mcpBearerEnvVar?: string;
      appendSystemPrompt?: string;
      skillsPrompt?: string;
      thinkingEnabled?: boolean;
      thinkingEffort?: ThinkingEffortLevel;
      claudeBinPath?: string;
      codexBinPath?: string;
    }
  | {
      type: "send_message";
      sessionId: string;
      text: string;
      attachments?: string[];
      thinkingEnabled?: boolean;
      thinkingEffort?: ThinkingEffortLevel;
    }
  | { type: "interrupt"; sessionId: string }
  | { type: "set_model"; sessionId: string; model: string }
  | { type: "set_permission_mode"; sessionId: string; mode: PermissionMode }
  | {
      type: "set_thinking_config";
      sessionId: string;
      thinkingEnabled: boolean;
      thinkingEffort: ThinkingEffortLevel;
    }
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
  | {
      type: "mcp_response";
      requestId: string;
      sessionId: string;
      response?: unknown;
      error?: string;
    }
  | {
      type: "mcp_set_servers";
      sessionId: string;
      servers: Record<string, unknown>;
    }
  | { type: "stop_session"; sessionId: string };

export type CliWorkerOutboundMessage =
  | { type: "ready" }
  | { type: "event"; event: CoworkEvent }
  | {
      type: "mcp_request";
      requestId: string;
      sessionId: string;
      serverName: string;
      message: unknown;
    }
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
  | {
      type: "reload_server";
      serverId: string;
      name: string;
      transport: "stdio" | "http";
      command?: string;
      args?: string[];
      url?: string;
      env?: Record<string, string>;
    }
  | { type: "stop_server"; serverId: string }
  | { type: "health_check"; serverId: string }
  | {
      type: "mcp_rpc";
      rpcId: string;
      serverId: string;
      message: Record<string, unknown>;
    };

export type McpWorkerOutboundMessage =
  | { type: "ready" }
  | {
      type: "server_status";
      serverId: string;
      status: "connected" | "stopped" | "error" | "starting";
      toolCount: number;
      tools?: McpToolInfo[];
      lastError?: string;
    }
  | {
      type: "mcp_rpc_response";
      rpcId: string;
      response?: unknown;
      error?: string;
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

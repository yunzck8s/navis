import type {
  AgentModelConfig,
  ApprovalDecision,
  CoworkEvent,
  ExecutionMode,
  FolderMount,
  McpToolInfo,
  ModelCapabilitySpec,
  ModelProtocol,
  PermissionMode,
  ThinkingEffortLevel,
  TranscriptSearchHit,
} from "@navis/ipc-contract";

/* -------------------------------------------------------------------------- */
/*  agentRuntimeWorker messages (Vercel AI SDK v7 core)                       */
/* -------------------------------------------------------------------------- */

export interface LeasedModelEndpoint {
  profileId: string;
  provider: string;
  protocol: ModelProtocol;
  model: string;
  /** 形如 http://127.0.0.1:<port>/proxy/<profileId>（或无密本地 Ollama baseUrl） */
  proxyBaseUrl: string;
  /** 仅 256-bit 临时租约令牌或 "navis-local-no-key"，绝不允许原始 API Key */
  leaseToken: string;
  modelSpec?: ModelCapabilitySpec;
}

export interface SessionMcpRuntimeConfig {
  /** ops-daemon /mcp Streamable HTTP（使用会话 Lease Token） */
  navisMcp?: { url: string; token: string };
  /** 进程内 Cowork 宿主工具元数据（cowork / scheduled-tasks / skills） */
  internalHostServers: string[];
  /** 已启用且由 mcpRuntimeWorker 托管的第三方外部 MCP 服务名列表 */
  externalMcpServers: string[];
}

export interface TurnHistoryEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
  attachments?: string[];
}

export type AgentWorkerInboundMessage =
  | {
      type: "start_or_update_session";
      sessionId: string;
      workspaceDir: string;
      executionMode: ExecutionMode;
      mounts: FolderMount[];
      hideGlobs: string[];
      permissionMode: PermissionMode;
      thinkingEnabled: boolean;
      thinkingEffort: ThinkingEffortLevel;
      systemPrompt: string;
      skillsPrompt: string;
      endpoint: LeasedModelEndpoint;
      agentModelConfig: AgentModelConfig;
      mcpConfig: SessionMcpRuntimeConfig;
      /** 当无 agent-messages.jsonl 时，用于老会话无缝续聊的历史摘要 */
      legacyTimelineSeed?: Array<{ role: "user" | "assistant"; text: string }>;
    }
  | {
      type: "send_message";
      entryId?: string;
      sessionId: string;
      text: string;
      attachments?: string[];
      thinkingEnabled?: boolean;
      thinkingEffort?: ThinkingEffortLevel;
      /** 若本轮前动态更新了系统提示/上下文（如 K8s/SSH 活跃上下文变化） */
      systemPrompt?: string;
    }
  | {
      type: "steer_message";
      requestId: string;
      sessionId: string;
      text: string;
      attachments?: string[];
      interrupt?: boolean;
    }
  | {
      type: "regenerate_turn";
      entryId: string;
      history: TurnHistoryEntry[];
      sessionId: string;
      thinkingEnabled?: boolean;
      thinkingEffort?: ThinkingEffortLevel;
      systemPrompt?: string;
    }
  | {
      type: "edit_and_resend";
      sessionId: string;
      text: string;
      attachments?: string[];
      entryId: string;
      history: TurnHistoryEntry[];
      thinkingEnabled?: boolean;
      thinkingEffort?: ThinkingEffortLevel;
      systemPrompt?: string;
    }
  | {
      type: "stop_subagent";
      sessionId: string;
      taskId: string;
    }
  | { type: "interrupt"; sessionId: string }
  | { type: "stop_session"; sessionId: string }
  | {
      type: "update_model";
      sessionId: string;
      endpoint: LeasedModelEndpoint;
    }
  | {
      type: "update_permission_mode";
      sessionId: string;
      mode: PermissionMode;
    }
  | {
      type: "update_thinking_config";
      sessionId: string;
      thinkingEnabled: boolean;
      thinkingEffort: ThinkingEffortLevel;
    }
  | {
      type: "update_mounts";
      sessionId: string;
      mounts: FolderMount[];
      hideGlobs?: string[];
    }
  | {
      type: "update_agent_model_config";
      sessionId: string;
      agentModelConfig: AgentModelConfig;
    }
  | {
      type: "update_mcp_config";
      sessionId: string;
      mcpConfig: SessionMcpRuntimeConfig;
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
      type: "compact_session";
      requestId: string;
      sessionId: string;
    }
  | {
      type: "host_rpc_response";
      requestId: string;
      result?: unknown;
      error?: string;
    }
  | {
      type: "vm_proc_event";
      processId: string;
      kind: "stdout" | "stderr" | "exit";
      data?: string;
      exitCode?: number;
    };

export type AgentWorkerOutboundMessage =
  | {
      type: "steer_result";
      requestId: string;
      sessionId: string;
      delivered: boolean;
    }
  | { type: "ready" }
  | { type: "event"; event: CoworkEvent }
  | {
      type: "compact_result";
      requestId: string;
      sessionId: string;
      ok: boolean;
      compacted: boolean;
      beforeTokens: number;
      afterTokens: number;
      summary?: string;
      message?: string;
    }
  | {
      /** Worker -> Main 单向请求（由 host_rpc_response 回复）：
       *  - acquire_model_lease: 为跨供应商子 Agent 申请独立 256-bit Lease Token
       *  - mcp_rpc: 转发给内部 CoworkHostTools 或 mcpRuntimeWorker 外部 MCP
       *  - vm_exec / vm_fs_read / vm_fs_write / vm_spawn / vm_kill: 经 Main VmClient 路由至 guestd -> fsguard
       */
      type: "host_rpc_request";
      requestId: string;
      sessionId: string;
      method:
        | "acquire_model_lease"
        | "mcp_rpc"
        | "vm_exec"
        | "vm_fs_read"
        | "vm_fs_write"
        | "vm_spawn"
        | "vm_kill";
      params: Record<string, unknown>;
    };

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

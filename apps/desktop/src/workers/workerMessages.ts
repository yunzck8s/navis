import type {
  AgentModelConfig,
  ApprovalDecision,
  ChannelBDecisionAction,
  ContextSnapshot,
  CoworkEvent,
  ExecutionMode,
  FolderMount,
  McpToolInfo,
  ModelCapabilitySpec,
  ModelProtocol,
  PermissionMode,
  QueuedMessageItem,
  SessionTreeSnapshot,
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

export type InvestigationRequest =
  | {
      type: "investigate";
      sessionId: string;
      attemptId: string;
      runId: string;
      leafId: string;
      targetId: string;
      clusterId: string;
      namespace: string;
      profile: import("@navis/ipc-contract").InvestigationProfile;
      goal: string;
      instructions: string;
      allowedRefs: string[];
      deadline: number;
    }
  | {
      type: "investigation_lease";
      attemptId: string;
      endpoint: LeasedModelEndpoint;
      mcpEndpoint?: { url: string; token: string };
    }
  | { type: "investigation_stop"; attemptId: string }
  | { type: "investigation_steer"; attemptId: string; text: string }
  | { type: "investigation_preview"; attemptId: string; ref: string; requestId: string }
  | { type: "investigation_clear"; sessionId: string; runId?: string };

export type InvestigationReply =
  | { type: "investigation_preview_result"; requestId: string; text?: string }
  | { type: "investigation_ready"; attemptId: string }
  | {
      type: "investigation_progress";
      attemptId: string;
      seq: number;
      toolCount?: number;
      tokens?: number;
      instruction?: string;
    }
  | {
      type: "investigation_result";
      attemptId: string;
      seq: number;
      status: "done" | "stopped" | "error" | "truncated";
      summary: string;
      evidenceRefs: string[];
      toolCount: number;
      tokens: number;
      costUsd?: number;
    };

export type AgentWorkerInboundMessage =
  | InvestigationRequest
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
      readOnlySession?: boolean;
      activeLeafId?: string | null;
      skillPaths?: string[];
      systemPrompt: string;
      skillsPrompt: string;
      memoryConfig?: { enabled: boolean; autoExtract: boolean };
      endpoint: LeasedModelEndpoint;
      agentModelConfig: AgentModelConfig;
      mcpConfig: SessionMcpRuntimeConfig;
      /** 当无 agent-messages.jsonl 时，用于老会话无缝续聊的历史摘要 */
      legacyTimelineSeed?: Array<{ role: "user" | "assistant"; text: string }>;
    }
  | {
      type: "send_message";
      summarizeTitle?: string;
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
      profileId?: string;
      model?: string;
      effort?: ThinkingEffortLevel;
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
      type: "stop_subagent" | "stop_background_task";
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
      type: "update_memory_config";
      sessionId: string;
      enabled: boolean;
      autoExtract: boolean;
    }
  | {
      type: "consolidate_memory";
      requestId: string;
      sessionId: string;
      scopeId: string;
      files: Array<{ file: string; content: string }>;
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
      action?: ChannelBDecisionAction;
      decision: ApprovalDecision;
      revision?: number;
      confirmToken?: string;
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
      customInstructions?: string;
    }
  | {
      type: "queue_followup";
      itemId?: string;
      requestId?: string;
      sessionId: string;
      text: string;
      attachments?: string[];
    }
  | {
      type: "dispatch_next_queued";
      requestId: string;
      sessionId: string;
      expectedItemId: string;
      turnId: string;
    }
  | {
      type: "reorder_queue";
      requestId: string;
      sessionId: string;
      orderedIds: string[];
    }
  | {
      type: "update_queued";
      requestId: string;
      sessionId: string;
      itemId: string;
      text: string;
      attachments?: string[];
    }
  | {
      type: "promote_queued_to_steer";
      requestId: string;
      sessionId: string;
      itemId: string;
    }
  | {
      type: "resume_queue";
      requestId: string;
      sessionId: string;
    }
  | {
      type: "remove_queued";
      requestId: string;
      sessionId: string;
      itemId: string;
    }
  | {
      type: "clear_queue";
      requestId?: string;
      sessionId: string;
    }
  | {
      type: "get_context_snapshot";
      requestId: string;
      sessionId: string;
    }
  | {
      type: "get_session_tree";
      requestId: string;
      sessionId: string;
    }
  | {
      type: "navigate_branch";
      requestId: string;
      sessionId: string;
      targetEntryId: string;
    }
  | {
      type: "fork_session";
      requestId: string;
      sessionId: string;
      fromEntryId: string;
      targetSessionId: string;
      targetWorkspaceDir: string;
      title?: string;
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
  | InvestigationReply
  | { type: "background_task"; task: import("@navis/ipc-contract").BackgroundTask }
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
      type: "dispatch_next_queued_result";
      requestId: string;
      sessionId: string;
      ok: boolean;
      reason?: string;
      error?: string;
    }
  | {
      type: "queue_mutation_result";
      requestId: string;
      sessionId: string;
      ok: boolean;
      code?: string;
      error?: string;
      items?: QueuedMessageItem[];
    }
  | {
      type: "context_snapshot_result";
      requestId: string;
      sessionId: string;
      snapshot: ContextSnapshot;
    }
  | {
      type: "session_tree_result";
      requestId: string;
      sessionId: string;
      tree: SessionTreeSnapshot;
    }
  | {
      type: "navigate_branch_result";
      requestId: string;
      sessionId: string;
      ok: boolean;
      activeLeafId?: string | null;
      cancelled?: boolean;
      code?: string;
      error?: string;
    }
  | {
      type: "fork_session_result";
      requestId: string;
      sessionId: string;
      ok: boolean;
      targetSessionId?: string;
      activeLeafId?: string | null;
      code?: string;
      error?: string;
    }
  | {
      type: "consolidate_memory_result";
      requestId: string;
      sessionId: string;
      ok: boolean;
      summary: string;
      ops: Array<{ op: "write" | "delete"; file: string; content?: string }>;
      error?: string;
    }
  | {
      /** Worker -> Main 单向请求（由 host_rpc_response 回复）：
       *  - acquire_model_lease / acquire_mcp_lease / revoke_task_scope_leases: 租约生命周期管理
       *  - cancel_mcp_approval_by_invocation: R07 显式按 (taskScope, invocationId) 取消 Go 审批等待器
       *  - mcp_rpc: 转发给内部 CoworkHostTools 或 mcpRuntimeWorker 外部 MCP
       *  - vm_exec / vm_fs_read / vm_fs_write / vm_spawn / vm_kill: 经 Main VmClient 路由至 guestd -> fsguard
       */
      type: "host_rpc_request";
      requestId: string;
      sessionId: string;
      method:
        | "acquire_model_lease"
        | "acquire_mcp_lease"
        | "revoke_task_scope_leases"
        | "cancel_mcp_approval_by_invocation"
        | "mcp_rpc"
        | "vm_exec"
        | "vm_fs_read"
        | "vm_fs_write"
        | "vm_spawn"
        | "vm_kill"
        | "memory_rpc";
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

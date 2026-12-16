# Plan: 去除外部黑盒 CLI，全面迁移至 Vercel AI SDK v6 自控多模型内核

- 日期：2026-12-16
- 状态：已完成（Stage 1–3 全量落地、缺陷清零并实测通过全部硬门禁）
- 架构决策记录：[ADR-0002：全面迁移至 Vercel AI SDK v6 多模型内核](../../docs/adr/0002-vercel-ai-sdk-v6-core.md)
- 调研基线：看板 `#6`（`ui-audit` 契约与前端全量审计）、`#7`（`go-audit` Go 网关/MCP/VM/Swift/Native 全量审计）、`#8`（`sdk-scout` Vercel AI SDK v6 实测版本与 `.d.ts` 签名核验）
- 目标：
  1. 彻底移除外部黑盒 CLI（Claude Code / Codex）依赖与消费级官方订阅轨道，将 AI 引擎迁入宿主机 Electron Utility Process（`agentRuntimeWorker.ts`）内基于 **Vercel AI SDK v6** 的自控多模型内核。
  2. 严守全部安全硬不变量：6 项 Electron Fuses、`sandbox: true`、Typed EIPC、**零真实 API Key 进入 Agent Worker 或 Micro-VM**（全程经 `ops-daemon` 256-bit Lease Token 代理并记录 SQLite 用量/费用）、`ask`/`auto`/`bypass` 三档权限零退化、Local 走 `@navis/native`（`safe_fs` + Job Object）、VM 全部文件与 Shell 经 `vmproto -> guestd` 落入 `fsguard`（`ro`/`rw` 禁删/`rwd`/`hidefs`）保护。
  3. 完整闭环：四原生协议（Anthropic / OpenAI Responses / OpenAI-Compatible / Google）与国产模型支持、思考/推理流与 5 档强度切换、三层工具（内置文件/Shell + 进程内 Cowork 宿主工具 + `@ai-sdk/mcp` 接 `ops-daemon /mcp` 与 `mcpRuntimeWorker` 外部 MCP）、真正跨供应商主/子 Agent（含 `stop_task` 与 `SubagentTreeCard`）、`ask_user` 追问卡、自动/手动上下文压缩、自管 `agent-messages.jsonl` 断点续聊、老配置平滑迁移与黑盒 CLI 残留彻底删除。

---

## 1. 总体进程拓扑与数据流

```mermaid
flowchart TB
  subgraph Electron["Electron 应用 (6 项 Fuses 全锁 + sandbox: true + Typed EIPC)"]
    UI["Renderer (React 19, 严禁 import ai/*)\nTurnStatus / ApprovalCard / SubagentTreeCard / ModelsTab / AgentRoutingTab"]
    Preload["Preload (origin + top-frame 强校验, 零裸 ipcRenderer)"]
    Main["Main Process\nCoworkManager / OpsDaemonClient / VmClient(单例) / CoworkHostTools(internalMcp) / SettingsStore"]

    subgraph Workers["Utility Process 隔离池"]
      AgentW["agentRuntimeWorker (NEW — Vercel AI SDK v6)\nstreamText + ProviderFactory + toolRiskPolicy + BuiltinTools\nLocal/VmExecutionBackend + @ai-sdk/mcp + SubagentOrchestrator + ContextCompactor + transcriptStore"]
      McpW["mcpRuntimeWorker (保留)\n第三方外部 Stdio/HTTP MCP 隔离 (Job Object + 代理环境)"]
      SearchW["transcriptSearchWorker (保留)\n全文检索 transcript.jsonl"]
      OtherW["stallSamplerWorker / ptyHostWorker (保留)"]
    end
  end

  subgraph GoSwift["宿主机系统服务与原生层"]
    Native["@navis/native (Rust napi-rs)\nsafe_fs / Windows JobObject / DPAPI / Keychain / RootCA"]
    OpsD["navis-ops-daemon (Go 1.26 纯 Go)\n四协议原生直通网关 + 256-bit Lease Token + SQLite usage\n/mcp Streamable HTTP (SSE 30s Keep-Alive, 33 K8s/SSH/WS 工具 + ApprovalGate)"]
    VmHost["navis-cowork-svc (Windows HCS+Plan9) / navis-vm-darwin (macOS VZ+VirtioFS)\nvmproto 帧协议 + 并发派发 + 不丢控制事件"]
  end

  subgraph MicroVM["Linux Micro-VM (仅文件/Shell 沙箱，零 LLM 密钥)"]
    GuestD["navis-guestd (Go 静态, vsock:5000)\nexec / fsRead / fsWrite / spawn / kill (-pgid)\n硬限制 /sessions/，拒 /run/navis/9p 与 /mnt/host"]
    FsGuard["navis-fsguard (FUSE: ro / rw禁删 / rwd / hidefs)"]
  end

  UI <-->|"Typed EIPC (15 CoworkEvent)"| Main
  Preload --- UI
  Main <-->|"AgentWorker 消息协议"| AgentW
  Main <-->|"mcp_rpc"| McpW
  Main <-->|"127.0.0.1 控制面 + /ws"| OpsD
  Main <-->|"Named Pipe / UDS (vmproto)"| VmHost
  AgentW -->|"仅 256-bit Lease Token\n/proxy/<profileId>/* & /mcp"| OpsD
  AgentW -->|"Local 模式: safe_fs + JobObject"| Native
  AgentW -.->|"VM 模式: 经 Main VmClient 代理"| VmHost
  VmHost <-->|"HvSocket / vsock"| GuestD
  GuestD -->|"内核 VFS 强制经过"| FsGuard
```

---

## 2. 精确依赖版本清单与兼容守则（基于 `#8` 实测）

> **严禁裸装 `npm i ai`！** npm `latest` 已推进至不兼容的 **AI SDK v7**（`ai@7.1.7` / `@ai-sdk/provider@4.x`）。必须显式锁定以下 **`ai-v6`（`LanguageModelV3` / `@ai-sdk/provider@3.0.19`）** 稳定版本：

| 工作区 | 包名 | 锁定版本 | 用途与备注 |
| :--- | :--- | :--- | :--- |
| `packages/ipc-contract` | `zod` | `^3.25.76` | 从 `^3.24.2` 升级，满足 AI SDK v6 `zod/v4` 子路径导入要求，100% 兼容存量 Zod v3 Schema |
| `apps/desktop` | `zod` | `^3.25.76` | 与 `ipc-contract` 对齐，避免旧锁文件落入 `3.24.x` 触发 `ERR_PACKAGE_PATH_NOT_EXPORTED` |
| `apps/desktop` | `ai` | `^6.0.348` | 核心 `streamText` / `generateText` / `tool` / `dynamicTool` / `jsonSchema` / `stepCountIs` / `pruneMessages` / `wrapLanguageModel` / `extractReasoningMiddleware` |
| `apps/desktop` | `@ai-sdk/anthropic` | `^3.0.148` | Anthropic Messages 原生直通（含 Adaptive/Budget Thinking 与 Ephemeral Prompt Caching） |
| `apps/desktop` | `@ai-sdk/openai` | `^3.0.149` | OpenAI Responses API 原生直通（默认 `openai(id)`，含 `reasoningEffort`/`reasoningSummary`/`store: false`/`reasoning.encrypted_content`） |
| `apps/desktop` | `@ai-sdk/openai-compatible` | `^2.0.96` | DeepSeek / Kimi / GLM / Qwen / MiniMax / OpenRouter / Ollama / 自建网关（原生解析并多轮回传 `reasoning_content`；**必设 `includeUsage: true`**） |
| `apps/desktop` | `@ai-sdk/google` | `^3.0.155` | Google Gemini `streamGenerateContent` 原生直通（`x-goog-api-key`、`thinkingConfig`、`thoughtSignature` 往返） |
| `apps/desktop` | `@ai-sdk/mcp` | `^1.0.110` | Streamable HTTP 客户端对接 `ops-daemon /mcp`（自动携带自定义 Headers 与 `mcp-session-id`，透传 `annotations` 至 `tool.metadata`） |

*注：`@ai-sdk/deepseek@^2.0.84` 暂不引入（`@ai-sdk/openai-compatible@^2.0.96` 已覆盖 DeepSeek `reasoning_content` 与 `providerOptions` 透传），保留为可选扩展。*

### 必须牢记的 6 条 AI SDK v6 运行时硬坑点（来自 `#8` 实测）

1. **`AbortController.abort()` 严禁传普通字符串**：AI SDK v6 内部判定 `isAbortError(error) && abortSignal?.aborted`；传字符串会导致 `fullStream` 直接 `throw` 且不触发 `onAbort`。**一律调用无参 `ac.abort()` 或 `ac.abort(new DOMException(reason, "AbortError"))`**。
2. **`fullStream` 文本字段名为 `chunk.text`**：`text-delta` 与 `reasoning-delta` 的增量字段都是 `chunk.text`（而非 `chunk.delta`；只有 `tool-input-delta` 是 `chunk.delta`）。
3. **`@ai-sdk/anthropic` 不可同时传 `apiKey` 和 `authToken`**：同时传入会直接抛出 `InvalidArgumentError`。代理模式下统一只传 `apiKey: leaseToken`（Go `ops-daemon` 剥离后按 Profile 的 `authHeader` 替换为真实 `x-api-key` 或 `Authorization: Bearer`）。
4. **`@ai-sdk/openai-compatible` 必设 `includeUsage: true` 且 `providerOptions` 键名用 `name`**：默认不发 `stream_options.include_usage`；`providerOptions` 必须使用创建时传入的 `name`（禁止使用已弃用的 `'openai-compatible'`）。
5. **`@ai-sdk/openai` Responses 无状态多轮必设 `store: false` + `include: ['reasoning.encrypted_content']`**：确保跨多轮工具调用及断点续聊保留推理状态而不依赖 OpenAI 服务端持久化。
6. **`@ai-sdk/google` `apiKey` 不可为空**：即便代理模式也必须传 `apiKey: leaseToken`（走 `x-goog-api-key` 请求头），否则 `loadApiKey` 直接报错。

---

## 3. 核心 TypeScript & `vmproto` 接口签名（所有并行作者的唯一真值契约）

### 3.1 `@navis/ipc-contract` 变更签名（`packages/ipc-contract/src/`）

```ts
// packages/ipc-contract/src/schemas.ts
export const ModelTrackSchema = z.enum(["api-key", "external-gateway"]);
export type ModelTrack = z.infer<typeof ModelTrackSchema>;

export const ModelProtocolSchema = z.enum([
  "anthropic",
  "openai-chat",
  "openai-responses",
  "google",
]);
export type ModelProtocol = z.infer<typeof ModelProtocolSchema>;

export const AuthHeaderModeSchema = z.enum([
  "bearer",
  "x-api-key",
  "x-goog-api-key",
  "none",
]);
export type AuthHeaderMode = z.infer<typeof AuthHeaderModeSchema>;

// 替换 AuthStatusSchema（删除 CliAuthStateSchema / TriggerOfficialLogin*）
export const GatewayStatusSchema = z.object({
  opsDaemonConnected: z.boolean(),
  opsDaemonAddr: z.string().optional(),
});
export type GatewayStatus = z.infer<typeof GatewayStatusSchema>;

// PendingApprovalSchema 新增可选 toolCallId 精确关联并发工具调用
// PendingApprovalKindSchema 保持 "can_use_tool" | "upgrade_rwd" | "mcp_mutating"
// FetchProfileModelsResultSchema.source 改为 z.enum(["remote-api", "curated-catalog", "error"])
// CreateScheduleRequestSchema.profileId 移除 .default("claude-subscription")，改为 z.string().optional()，新增 model: z.string().optional()
// AppSettingsSchema 删除 claudeBinPath / codexBinPath
// CoworkSessionSummarySchema / CoworkSessionSchema / CreateSessionRequestSchema / SetSessionModelRequestSchema /
// ModelProfileSchema / SaveModelProfileRequestSchema / FetchProfileModelsRequestSchema / ScheduleItemSchema：
//   全部删除 harness 与 cliSessionId 字段（Zod 默认 strip 兼容旧磁盘 JSON）

// 新增手动压缩上下文请求与结果
export const CompactSessionRequestSchema = z.object({
  sessionId: z.string().min(1),
});
export type CompactSessionRequest = z.infer<typeof CompactSessionRequestSchema>;

export const CompactSessionResultSchema = z.object({
  ok: z.boolean(),
  compacted: z.boolean(),
  beforeTokens: z.number().int().nonnegative(),
  afterTokens: z.number().int().nonnegative(),
  summary: z.string().optional(),
  message: z.string().optional(),
});
export type CompactSessionResult = z.infer<typeof CompactSessionResultSchema>;
```

```ts
// packages/ipc-contract/src/events.ts
// 其余 14 种事件 100% 保持不变；仅 SessionInitEventSchema 去除 harness / cliSessionId：
export const SessionInitEventSchema = z.object({
  sessionId: z.string(),
  timestamp: z.string(),
  type: z.literal("session.init"),
  engine: z.string().default("ai-sdk"),
  provider: z.string().optional(),
  model: z.string(),
  mcpStatus: z.string(),
});
```

```ts
// packages/ipc-contract/src/channels.ts & api.ts & preload/index.ts
// cowork 域新增：
//   compactSession: eipcMessageChannel("cowork", "compactSession")
// models 域变更：
//   删除 triggerOfficialLogin
//   getAuthStatus -> getGatewayStatus (返回 Promise<GatewayStatus>)
```

### 3.2 Worker ↔ Main 强类型协议（`apps/desktop/src/workers/workerMessages.ts`）

```ts
import type {
  AgentModelConfig,
  ApprovalDecision,
  CoworkEvent,
  ExecutionMode,
  FolderMount,
  ModelCapabilitySpec,
  ModelProtocol,
  PermissionMode,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";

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
      sessionId: string;
      text: string;
      attachments?: string[];
      thinkingEnabled?: boolean;
      thinkingEffort?: ThinkingEffortLevel;
      /** 若本轮前动态更新了系统提示/上下文（如 K8s/SSH 活跃上下文变化） */
      systemPrompt?: string;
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
```

### 3.3 AI SDK v6 内核内部契约（`apps/desktop/src/workers/agent/types.ts`）

```ts
import type { LanguageModel, ModelMessage, ToolSet } from "ai";
import type {
  AgentModelConfig,
  ApprovalDecision,
  CoworkEvent,
  ExecutionMode,
  FolderMount,
  PermissionMode,
  SubagentRole,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";
import type { LeasedModelEndpoint, SessionMcpRuntimeConfig } from "../workerMessages.js";

export interface ExecCommandOptions {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  onOutputChunk?: (stream: "stdout" | "stderr", chunk: string) => void;
}

export interface ExecCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

export interface FileReadResult {
  content: string;
  sizeBytes: number;
  truncated: boolean;
  isBinary?: boolean;
}

export interface FileWriteResult {
  path: string;
  bytesWritten: number;
}

export interface GlobOptions {
  pattern: string;
  cwd?: string;
  limit?: number;
  signal?: AbortSignal;
}

export interface GrepOptions {
  pattern: string;
  cwd?: string;
  glob?: string;
  caseInsensitive?: boolean;
  limit?: number;
  signal?: AbortSignal;
}

export interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

export interface ExecutionBackend {
  readonly mode: ExecutionMode;
  readonly rootDir: string;
  updateMounts(mounts: FolderMount[], hideGlobs: string[]): void;
  readFile(targetPath: string, maxBytes?: number): Promise<FileReadResult>;
  writeFile(targetPath: string, content: string): Promise<FileWriteResult>;
  glob(opts: GlobOptions): Promise<string[]>;
  grep(opts: GrepOptions): Promise<GrepMatch[]>;
  execBash(opts: ExecCommandOptions): Promise<ExecCommandResult>;
}

export interface AgentHostBridge {
  emitEvent(event: CoworkEvent): void;
  acquireModelLease(
    sessionId: string,
    profileId: string,
    modelOverride?: string,
  ): Promise<LeasedModelEndpoint>;
  callMcpRpc(
    sessionId: string,
    serverName: string,
    rpcMessage: Record<string, unknown>,
  ): Promise<unknown>;
  vmExec(
    sessionId: string,
    params: {
      command: string;
      args: string[];
      cwd: string;
      env?: Record<string, string>;
      timeoutMs?: number;
      maxOutputBytes?: number;
    },
  ): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
    truncated: boolean;
    timedOut: boolean;
    durationMs: number;
  }>;
  vmFsRead(
    sessionId: string,
    params: { path: string; offset?: number; maxBytes?: number },
  ): Promise<{ content: string; encoding: string; sizeBytes: number; truncated: boolean }>;
  vmFsWrite(
    sessionId: string,
    params: { path: string; content: string; createDirs?: boolean; allowOverwrite?: boolean },
  ): Promise<{ path: string; bytesWritten: number }>;
  vmSpawn(
    sessionId: string,
    params: { command: string; args: string[]; cwd: string; env?: Record<string, string> },
  ): Promise<{ processId: string }>;
  vmKill(sessionId: string, processId: string, signal?: string): Promise<void>;
  subscribeVmProc(
    processId: string,
    listener: (ev: { kind: "stdout" | "stderr" | "exit"; data?: string; exitCode?: number }) => void,
  ): () => void;
}

export interface ResolvedModelBinding {
  endpoint: LeasedModelEndpoint;
  model: LanguageModel;
  providerOptions: Record<string, Record<string, unknown>>;
  maxContextSize: number;
}

export interface SubagentRunRequest {
  description: string;
  prompt: string;
  role: SubagentRole;
  parentToolCallId?: string;
  signal?: AbortSignal;
}

export interface SubagentRunResult {
  taskId: string;
  status: "done" | "error";
  summary: string;
  toolCount: number;
  tokens: number;
  durationMs: number;
}

export interface ToolRiskDecision {
  needsApproval: boolean;
  riskLevel: "low" | "medium" | "high" | "destructive";
  kind: "can_use_tool" | "upgrade_rwd";
  title: string;
  summary: string;
  targetPath?: string;
  diffPreview?: string;
  reason?: string;
}

export interface PendingApprovalEntry {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  riskLevel: "low" | "medium" | "high" | "destructive";
}

export interface TranscriptRecord {
  v: 1;
  type: "message" | "compaction" | "approval_checkpoint";
  timestamp: string;
  message?: ModelMessage;
  summary?: string;
  compactedCount?: number;
  pendingApprovalIds?: string[];
}

export interface AgentSessionRuntimeState {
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
  alwaysAllowedTools: Set<string>;
}

export type ToolSetProvider = () => Promise<ToolSet>;
```

### 3.4 `vmproto` 新增 3 个最小 RPC 契约（`services/pkg/vmproto/types.go`）

```go
const (
    MethodExec    = "exec"
    MethodFSRead  = "fsRead"
    MethodFSWrite = "fsWrite"

    ErrCodeReadOnly    = -32022
    ErrCodePathBlocked = -32023
)

type ExecParams struct {
    SessionID      string            `json:"sessionId,omitempty"`
    Command        string            `json:"command"`
    Args           []string          `json:"args,omitempty"`
    Cwd            string            `json:"cwd,omitempty"`
    Env            map[string]string `json:"env,omitempty"`
    Stdin          string            `json:"stdin,omitempty"`
    StdinEncoding  string            `json:"stdinEncoding,omitempty"` // "utf8" | "base64"
    TimeoutMs      int               `json:"timeoutMs,omitempty"`     // 默认 30000，上限 300000
    MaxOutputBytes int               `json:"maxOutputBytes,omitempty"` // 默认 262144，上限 4194304
}

type ExecResult struct {
    ExitCode   int    `json:"exitCode"`
    Signal     string `json:"signal,omitempty"`
    Stdout     string `json:"stdout"`
    Stderr     string `json:"stderr"`
    Truncated  bool   `json:"truncated"`
    TimedOut   bool   `json:"timedOut"`
    DurationMs int64  `json:"durationMs"`
}

type FSReadParams struct {
    SessionID string `json:"sessionId,omitempty"`
    Path      string `json:"path"`               // 必须位于 /sessions/ 内，硬拒 /run/navis/9p 与 /mnt/host
    Offset    int64  `json:"offset,omitempty"`
    MaxBytes  int    `json:"maxBytes,omitempty"` // 默认 1048576，上限 8388608
}

type FSReadResult struct {
    Content   string `json:"content"`
    Encoding  string `json:"encoding"` // "utf8" | "base64"
    SizeBytes int64  `json:"sizeBytes"`
    Truncated bool   `json:"truncated"`
    IsDir     bool   `json:"isDir"`
    MtimeMs   int64  `json:"mtimeMs"`
}

type FSWriteParams struct {
    SessionID      string `json:"sessionId,omitempty"`
    Path           string `json:"path"` // 必须位于 /sessions/ 内
    Content        string `json:"content"`
    Encoding       string `json:"encoding,omitempty"` // "utf8" | "base64"
    CreateDirs     bool   `json:"createDirs,omitempty"`
    AllowOverwrite *bool  `json:"allowOverwrite,omitempty"`
}

type FSWriteResult struct {
    Path         string `json:"path"`
    BytesWritten int    `json:"bytesWritten"`
}
```

---

## 4. 关键子系统设计细则

### 4.1 四协议模型工厂、思考档位与 Prompt Caching（`providerFactory.ts`）

- **`anthropic`**（`@ai-sdk/anthropic@^3.0.148`）：
  - `createAnthropic({ baseURL: `${proxyBaseUrl}/v1`, apiKey: leaseToken })`（严禁同时传 `authToken`）。
  - Claude 4.6+ 模型启用自适应思考 `thinking: { type: "adaptive", display: "summarized" }` + `effort: "low"|"medium"|"high"|"max"`；其他 Anthropic / 国产 Anthropic 兼容（DeepSeek/Kimi/GLM/Qwen/MiniMax）启用预算思考 `thinking: { type: "enabled", budgetTokens }`（`min:2048 / low:4096 / med:10240 / high:20480 / max:32768`）+ `sendReasoning: true`；关闭时 `thinking: { type: "disabled" }`。
  - 原生 Anthropic 端点在 System 消息附加 `providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } }`。
- **`openai-responses`**（`@ai-sdk/openai@^3.0.149`）：
  - `createOpenAI({ baseURL: proxyBaseUrl, apiKey: leaseToken })(modelId)`（默认 Responses API；Go `joinUpstreamPath` 按需自动补 `/v1` 并避免 `/v4` 误拼 `/v1`）。
  - `providerOptions.openai`：`store: false`、`include: ["reasoning.encrypted_content"]`、`promptCacheKey: sessionId`、`reasoningEffort`（`off→none / min→minimal / low→low / med→medium / high→high / max→xhigh`）、`reasoningSummary: "auto"`。
- **`openai-chat`**（`@ai-sdk/openai-compatible@^2.0.96`）：
  - `createOpenAICompatible({ name: providerKey, baseURL: proxyBaseUrl, apiKey: leaseToken, includeUsage: true })(modelId)`。
  - 原生解析并多轮回传 `reasoning_content`；对本地 Ollama/vLLM 模型额外包裹 `wrapLanguageModel({ model, middleware: extractReasoningMiddleware({ tagName: "think" }) })` 兜底 `<think>` 标签。
  - 按 `provider` 注入 `providerOptions[providerKey]`：Qwen `{ enable_thinking }`、DeepSeek/Zhipu/MiniMax `{ thinking: { type: "enabled"|"disabled" } }`、通用 `{ reasoningEffort }`。
- **`google`**（`@ai-sdk/google@^3.0.155`）：
  - `createGoogleGenerativeAI({ baseURL: `${proxyBaseUrl}/v1beta`, apiKey: leaseToken })(modelId)`（发送 `x-goog-api-key: <leaseToken>`）。
  - `providerOptions.google.thinkingConfig`：关闭 `{ thinkingBudget: 0, includeThoughts: false }`；Gemini 2.5 用 `thinkingBudget`（`1024..24576`），Gemini 3+ 用 `thinkingLevel`（`minimal|low|medium|high`），均设 `includeThoughts: true`。

### 4.2 引擎无关风险策略与三通道无重复审批（`toolRiskPolicy.ts` + `approvalGate.ts`）

- **完整抽离**：将 `claudeControlProtocol.ts:173-823` 的只读 Shell 词法分析器（`scanShellScript`、`isSafeSegment`、`isSafeReadOnlyBashCommand`、`evaluateAutoModeRisk`、`SENSITIVE_PATH_PATTERN`、`SENSITIVE_EDIT_PATTERN`）原样抽离为 `toolRiskPolicy.ts`，并补齐以下规则：
  - `mcp__navis__*`（33 个 `ops-daemon /mcp` 工具）：客户端策略返回 `needsApproval: false`，完全交由 Go `policy.ApprovalGate` 执行权威审批（避免双重弹窗）。
  - `INTERNAL_AUTO_ALLOW_MCP_TOOLS`（`present_files` / `list_session_workspace` / `request_cowork_directory` / `allow_cowork_file_delete` / `list_scheduled_tasks` / `list_skills`）与 `ask_user` / `Task` / `stop_task`：客户端免重复弹窗（其中目录挂载与 `upgrade_rwd` 由宿主处理器自带专属审批卡）。
  - 外部用户 MCP 工具（`mcp__<external>__*`）：在 `auto` 模式下，仅当 MCP `annotations.readOnlyHint === true` 且 `destructiveHint !== true` 时自动放行，否则要求人工审批；`ask` 模式均需审批；`bypass` 模式放行。
  - `destructive` 风险等级在 UI 与后端均硬禁止 `allow_always`。
- **AI SDK v6 暂停/恢复审批闭环**：
  - `fullStream` 遇到 `tool-call` 先发 `CoworkEvent("tool.call")`；遇到 `tool-approval-request` 发 `CoworkEvent("approval.requested")`（携带 `id: chunk.approvalId`、`toolCallId: chunk.toolCall.toolCallId`），等待该步全部 `approvalId` 决议。
  - 若用户决策含 `updatedInput`：恢复前在最后一条 `assistant` 消息中将对应 `tool-call` 的 `input` 替换为 `updatedInput`。
  - 若用户决策为 `upgrade_rwd`：Main 先升级挂载模式至 `rwd`（同步 `vmClient.mountPath` 与 `update_mounts`），再向 Worker 发 `approval_decision` 恢复执行。
  - 收集所有决议构造 `{ role: "tool", content: [{ type: "tool-approval-response", approvalId, approved, reason }] }` 追加到消息数组并重启 `streamText`；遇到 `tool-output-denied` 时不发送 `tool.result(isError: true)`，并在 `useAppStore.ts` `foldTimeline` 保护 `status === "denied"` 不被覆盖（对齐 `#6` 不变量 #1）。

### 4.3 跨供应商主/子 Agent 调度与上下文压缩（`subagentOrchestrator.ts` + `contextCompactor.ts` + `transcriptStore.ts`）

- **子 Agent 调度**：
  - `Task` 工具根据 `role`（`Explore`/`Plan`/`Review`/`General`）解析 `AgentModelConfig`，若目标 `profileId` 与主会话不同，向 Main 调用 `acquire_model_lease` 取得目标供应商的 256-bit Lease Token（Main 计入 `sessionLeaseTokens` 统一回收）。
  - 角色权限收敛：`Explore`/`Plan`/`Review` 仅授予只读工具集（`Read`/`Glob`/`Grep`/只读 `Bash`/只读 MCP）；所有子 Agent 禁用 `Task`（最大深度 1），每会话并发上限 4，最大步数 25。
  - 每步实时发射 `subagent.started` / `subagent.progress` / `subagent.done`（含 `role`/`model`/`effort`/`parentToolCallId`/`tool`/`arg`/`toolCount`/`tokens`/`durationMs`），100% 驱动现有 `SubagentTreeCard` 与 `ParallelSubagentGroup`。
  - `stop_task` 工具调用子任务独立 `AbortController.abort()`（无参），立即取消子流并回收状态。
- **上下文压缩与断点续聊**：
  - `<workspaceDir>/agent-messages.jsonl` 追加存储完整 `ModelMessage[]`、`compaction` 摘要锚点与 `approval_checkpoint`；既有 `transcript.jsonl` 保持原 `TimelineEntry` 格式供 `transcriptSearchWorker` 全文检索。
  - `prepareStep` 每次 LLM 调用前评估上下文占比（基于上步 `usage.inputTokens` + 增量估算 / `modelSpec.maxContextSize`）：`>= 70%` 执行 `pruneMessages` + 超大旧工具输出截断（> 8 KiB）；`>= 82%` 执行 LLM 摘要压缩并写 `compaction` 锚点（保留最近完整回合，绝不拆散 `tool-call`/`tool-result` 配对）。
  - 暴露 `cowork.compactSession` EIPC 与前端 `/compact` 命令支持用户手动触发摘要压缩。

### 4.4 Go 网关、MCP 与 VM/Swift 最小增量（对齐 `#7`）

1. **`services/ops-daemon`**：
   - `internal/store/store.go`：新增 `ProtocolGoogle = "google"`、`AuthXGoogAPIKey = "x-goog-api-key"`；保留 `TrackSubscription`/`ProtocolNativeCLI` 常量仅做旧库读取兼容；`sessions.harness` 默认改 `"ai-sdk"`；启动时静默停用遗留 `claude-subscription` / `chatgpt-codex-subscription` 预设行。
   - `internal/gateway/`：删除 `translate.go` 中 ~950 行双向翻译代码与 `gateway.go` Mode 1/2 翻译分支；拆分保留 `usage.go`（补齐 Google `usageMetadata`、OpenAI Responses `input_tokens_details.cached_tokens`、OpenAI Chat `prompt_tokens_details.cached_tokens`、Anthropic `cache_read/cache_creation` + SSE 预筛）与 `compat_anthropic.go`（~105 行国产工具 Schema 兜底）；新增 `x-goog-api-key` 鉴权头提取/剥离/注入；泛化 `joinUpstreamPath`（支持 `/v1`/`/v1beta`/`/v1alpha`/任意 `/vN` 去重 + 缺失版本自动补齐）；改 `http.Client{Timeout: 0}` + `ResponseHeaderTimeout: 2 * time.Minute`；同协议 Fallback 过滤；`presets.go` 删除 Track 1 预设并新增 `google-gemini` 预设与 Gemini 价格表；`models_fetch.go` 与 `TestProfile` 支持 Google `/v1beta`。
   - `internal/mcp/server.go:97`：`JSONResponse: false` 开启 `go-sdk@v1.9.1` 30s SSE Keep-Alive，避免 5 分钟 HITL 审批阻塞触发 `UND_ERR_HEADERS_TIMEOUT`（同步更新 `mcp/server_test.go` 与 `api/e2e_test.go`）。
2. **`services/pkg/vmproto` + `services/guestd` + `services/cowork-svc` + `services/fsguard` + `packages/navis-swift`**：
   - `vmproto` 新增 `exec` / `fsRead` / `fsWrite` 与 `ErrCodeReadOnly` / `ErrCodePathBlocked`。
   - `guestd` 新增 `exec.go` + `fs_ops.go`（路径严格锁定 `/sessions/`，硬拒 `/run/navis/9p` 与 `/mnt/host` 与越界符号链接，透传 `EACCES`/`EROFS`）；修复 `process.go` + `signal_unix.go`（`Setpgid: true` + `syscall.Kill(-pid, sig)` + 退出 60s 后回收 `d.procs`）；修复 `mount_linux.go`（`/run/navis/9p` 权限 `0o700` + macOS VirtioFS `/mnt/host/<shareName>` 自动识别）；`fsguard/internal/fusefs/fuse_linux.go` 启用 `AllowOther: true`。
   - `cowork-svc`：`manager.go` 转发 `exec`/`fsRead`/`fsWrite`（`exec` 注入 proxy env）；修复 `pipe/server.go` 避免高吞吐 `stdout` 挤丢 `EventExit`/`EventFSDeleteBlocked`/`EventVMStateChanged`。
   - `navis-swift`：`main.swift` 将 `dispatch` 改为并发队列派发避免 30s `exec` 阻塞 `kill`/`fsRead`；白名单增加 `exec`/`fsRead`/`fsWrite`/`subscribeEvents`/`diagnostics`/`status` 并按 `timeoutMs` 动态算超时；顺带修复 `VMProto.swift` `shareName`/`hideGlobs`、`syncTime` `unixNano` 及 UDS 路径对齐。

---

## 5. 零文件冲突的并行作者切分表（Stage 2 执行蓝图）

> **调度原则**：分为 **Wave 1（3 路完全并行）→ Wave 2（3 路完全并行）→ Wave 3（1 路收口集成与验证）**。同一 Wave 内任意两位作者的文件集合交集严格为空（`∅`），且每位作者均可在独立 `workspace:"share"` 副本中独立完成编译与单测，零跨作者缺模块报错。

| Wave | 作者代号 | 职责摘要 | 精确拥有目录 / 文件（仅可修改以下路径） | 绝不可碰的文件（禁区） | 独立验收命令 |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **W1** | `contract-deps` | 升级 Zod、锁定安装 AI SDK v6、更新 IPC 契约/Preload 与 Worker 强类型协议接口 | - `packages/ipc-contract/**`<br>- `apps/desktop/package.json`<br>- `package-lock.json`<br>- `apps/desktop/src/preload/index.ts`<br>- `apps/desktop/src/workers/workerMessages.ts`<br>- `apps/desktop/src/workers/agent/types.ts` *(新建纯接口文件)* | `services/**`<br>`packages/navis-swift/**`<br>`apps/desktop/src/main/**`<br>`apps/desktop/src/renderer/**`<br>`apps/desktop/electron.vite.config.ts`<br>`apps/desktop/src/workers/agent/*.ts`（除 `types.ts`） | `npm run typecheck --workspace=@navis/ipc-contract; npm run test --workspace=@navis/ipc-contract; node -e "import('ai').then(m=>console.log(typeof m.streamText))"` |
| **W1** | `go-gateway` | Go `ops-daemon` 网关去翻译垫片、补 Google/四协议 SSE 用量/长流超时与 `/mcp` SSE Keep-Alive | - `services/ops-daemon/**` | `services/pkg/vmproto/**`<br>`services/guestd/**`<br>`services/cowork-svc/**`<br>`services/fsguard/**`<br>`packages/**`<br>`apps/**` | `cd services/ops-daemon; go vet ./...; go test ./...` |
| **W1** | `vm-backend` | `vmproto` 新增 `exec`/`fsRead`/`fsWrite` 及 `guestd`/`cowork-svc`/`fsguard`/`navis-swift` 升级与并发修复 | - `services/pkg/vmproto/**`<br>- `services/guestd/**`<br>- `services/cowork-svc/**`<br>- `services/fsguard/**`<br>- `packages/navis-swift/**` | `services/ops-daemon/**`<br>`packages/ipc-contract/**`<br>`apps/**` | `cd services/pkg/vmproto; go test ./...; cd ../guestd; go test ./...; cd ../cowork-svc; go test ./...; cd ../fsguard; go test ./...` |
| **W2**<br>*(W1 合入后)* | `agent-core` | 实现 Vercel AI SDK v6 全套自控内核（四协议工厂、风险策略、Local/VM 后端、三层工具、HITL、跨供应商子 Agent、压缩、续聊） | - `apps/desktop/src/workers/agent/{providerFactory,toolRiskPolicy,executionBackend,builtinTools,hostToolBridge,mcpToolAggregator,approvalGate,subagentOrchestrator,contextCompactor,transcriptStore,sessionRunner}.ts`<br>- `apps/desktop/src/workers/agentRuntimeWorker.ts`<br>- `apps/desktop/test/{toolRiskPolicy,providerFactory,agentSessionRunner,executionBackend}.test.ts` | `apps/desktop/src/main/**`<br>`apps/desktop/src/renderer/**`<br>`apps/desktop/src/preload/**`<br>`apps/desktop/src/workers/workerMessages.ts`<br>`apps/desktop/src/workers/agent/types.ts`<br>`apps/desktop/electron.vite.config.ts`<br>`packages/**`、`services/**` | `npx --workspace=@navis/desktop vitest run test/toolRiskPolicy.test.ts test/providerFactory.test.ts test/agentSessionRunner.test.ts test/executionBackend.test.ts` |
| **W2**<br>*(W1 合入后)* | `main-integration` | 接入 `agentRuntimeWorker`、更新 `CoworkManager`/`opsDaemonClient`/`vmClient`/`ipcHandlers`/`internalMcp`、重构 `modelPresets.ts`、**彻底删除黑盒 CLI 文件**并更新主进程单测 | - `apps/desktop/src/main/**`（含新建 `modelPresets.ts`、删除 `authEnvBuilder.ts` 与 `codexModelDiscovery.ts`）<br>- `apps/desktop/electron.vite.config.ts`<br>- **删除**：`apps/desktop/src/workers/{cliSpawnHostWorker.ts,cliBinaryResolver.ts,protocol/claudeControlProtocol.ts,protocol/codexAppServerProtocol.ts}`<br>- `apps/desktop/test/{coworkManager,modelPresets,modelDiscovery,internalSdkMcp,wireAlignment,vmProtoAndConsent,coworkSshContext,k8sBridge,sshBridgeDiagnosis}.test.ts`<br>- **删除**：`apps/desktop/test/{claudeControlProtocol,authEnvBuilder}.test.ts` | `apps/desktop/src/workers/agent/**`<br>`apps/desktop/src/workers/agentRuntimeWorker.ts`<br>`apps/desktop/src/workers/workerMessages.ts`<br>`apps/desktop/src/renderer/**`<br>`apps/desktop/src/preload/**`<br>`packages/**`、`services/**` | `npx --workspace=@navis/desktop vitest run test/coworkManager.test.ts test/modelPresets.test.ts test/modelDiscovery.test.ts test/internalSdkMcp.test.ts test/wireAlignment.test.ts test/vmProtoAndConsent.test.ts` |
| **W2**<br>*(W1 合入后)* | `renderer-ui` | 改造 `#6` 清点的 16 个前端文件（去订阅与 CLI 路径、支持 Google、解锁跨供应商子 Agent 路由、新增 `/compact` 与 `denied` 防覆写）及前端单测 | - `apps/desktop/src/renderer/**`<br>- `apps/desktop/test/{ui.smoke.test.tsx,navisClient.test.tsx,modelConfigProtocol.test.ts,turnStatus.test.tsx}` | `apps/desktop/src/main/**`<br>`apps/desktop/src/workers/**`<br>`apps/desktop/src/preload/**`<br>`packages/**`、`services/**` | `npx --workspace=@navis/desktop tsc -p tsconfig.web.json --noEmit; npx --workspace=@navis/desktop vitest run test/ui.smoke.test.tsx test/navisClient.test.tsx test/modelConfigProtocol.test.ts src/renderer/src/components/CommandPalette.test.tsx` |
| **W3**<br>*(W2 合入后)* | `integrator-verifier` | 刷新 Go Sidecar 二进制、更新 `scripts/inspect-latest-session.mjs` 与 `docs/architecture.md` / `CODING_STANDARDS.md`、执行全仓门禁与黑盒 CLI 零残留审计 | - `services/bin/**`（由 `npm run build:go` 生成）<br>- `scripts/inspect-latest-session.mjs`<br>- `docs/architecture.md`<br>- `CODING_STANDARDS.md`<br>- 联调修复（仅在 `npm run check` 暴露跨模块接缝问题时定向修复） | 不得回退任何安全不变量或引入 `ai@7` | `npm run build:go; npm run check; npm run build; npm run test:native` + 残留审计命令 |

---

## 6. 分阶段实施清单与验收标准

### 阶段 1（Wave 1）：基础契约、依赖锁定与 Go/VM 底层就绪

- [x] **1.1 (`contract-deps`) 依赖与契约更新**
  - 升级 `packages/ipc-contract/package.json` 与 `apps/desktop/package.json` 的 `zod` 至 `^3.25.76`；在 `apps/desktop` 锁定安装 6 个 `ai-v6` 包。
  - 更新 `packages/ipc-contract/src/{schemas,events,channels,api}.ts` 与 `test/contract.test.ts`；同步更新 `apps/desktop/src/preload/index.ts`。
  - 重写 `apps/desktop/src/workers/workerMessages.ts`（`AgentWorker*` 协议）并落盘 `apps/desktop/src/workers/agent/types.ts`。
  - → **验证**：`npm run typecheck --workspace=@navis/ipc-contract; npm run test --workspace=@navis/ipc-contract` 全绿；核查 `package-lock.json` 中 `ai` 为 `6.x` 且 `@ai-sdk/provider` 为 `3.x`。
- [x] **1.2 (`go-gateway`) `ops-daemon` 网关精简、四协议直通与 `/mcp` SSE 心跳**
  - 删除 `translate.go` 双向翻译垫片（拆分 `usage.go` + `compat_anthropic.go`）；补齐 Google 协议（`ProtocolGoogle` / `AuthXGoogAPIKey` / `x-goog-api-key` / `google-gemini` 预设 / 价格与模型探测）；泛化 `joinUpstreamPath`；改为 `Client.Timeout = 0` + `ResponseHeaderTimeout = 2m`；同协议 Fallback 过滤；补齐四协议 SSE/JSON 用量与缓存 Token 提取；停用老订阅预设并兼容旧 SQLite 库读取。
  - `internal/mcp/server.go:97` 切换 `JSONResponse: false` 开启 30s SSE Keep-Alive，并更新 `mcp/server_test.go` 与 `api/e2e_test.go`。
  - → **验证**：`cd services/ops-daemon; go vet ./...; go test -race ./...` 全绿，覆盖 4 协议原生直通 SSE、缓存/思考 Token 记账、Google `x-goog-api-key` 剥离与替换、`/mcp` SSE 响应。
- [x] **1.3 (`vm-backend`) `vmproto` + `guestd` + `cowork-svc` + `fsguard` + `navis-swift` 增量升级**
  - 新增 `exec` / `fsRead` / `fsWrite` RPC，在 `guestd` 强制 `/sessions/` 路径守卫并硬拒 `/run/navis/9p` 与 `/mnt/host`；补 `Setpgid: true` + 进程组查杀 + `d.procs` 回收 + `0o700` + `AllowOther: true` + macOS VirtioFS backing-dir 检测。
  - `cowork-svc` 转发新 RPC 并在 `pipe/server.go` 保障 `EventExit`/`EventFSDeleteBlocked`/`EventVMStateChanged` 永不丢帧；`navis-swift` 修复串行阻塞为并发派发、补齐白名单与动态超时及 `VMProto.swift`/`syncTime`/socket 路径对齐。
  - → **验证**：`services/{pkg/vmproto,guestd,cowork-svc,fsguard}` 全部 `go vet ./...` 与 `go test ./...` 通过（含 `/run/navis/9p` 逃逸拒绝单测与 `EACCES` 透传单测）。

### 阶段 2（Wave 2）：AI SDK v6 内核、主进程集成与前端升级

- [x] **2.1 (`agent-core`) Vercel AI SDK v6 自控多模型内核落地**
  - 实现 `toolRiskPolicy.ts`（完整保留 ~610 行只读 Shell 扫描与 `ask`/`auto`/`bypass` 判定 + MCP `annotations` 门控）、`providerFactory.ts`（四协议 + 思考档位 + Prompt Caching + `<think>` 中间件）、`executionBackend.ts`（Local `@navis/native` `safe_fs`/JobObject 与 VM `vmproto` 后端）、`builtinTools.ts`（`Read`/`Write`/`Edit`/`Glob`/`Grep`/`Bash`/`ask_user`/`Task`/`stop_task`）、`hostToolBridge.ts`、`mcpToolAggregator.ts`（`@ai-sdk/mcp` 连 `/mcp` + RPC 连 `mcpRuntimeWorker` + 空 `properties:{}` 规范化）、`approvalGate.ts`、`subagentOrchestrator.ts`（真正跨供应商动态 Lease + 并发上限 + `stop_task`）、`contextCompactor.ts`（70% `pruneMessages` + 82% LLM 摘要 + 手动 `/compact`）、`transcriptStore.ts`（`agent-messages.jsonl` + 老会话回填）、`sessionRunner.ts` 与 `agentRuntimeWorker.ts`。
  - → **验证**：4 组 Vitest 单测全绿（含 `MockLanguageModelV3` 端到端测试：流式文本/思考、并行工具混合自动+审批暂停恢复、`updatedInput` 覆写、拒绝不覆写 `denied`、`ask_user`、`Task` 跨供应商子 Agent + `stop_task` 无参 Abort、`prepareStep` 70%/82% 自动压缩与手动压缩、`agent-messages.jsonl` 断点续聊）。
- [x] **2.2 (`main-integration`) 主进程全面切接 `agentRuntimeWorker` 并彻底清除黑盒 CLI**
  - 更新 `electron.vite.config.ts`、`main/index.ts`（fork `workers/agentRuntimeWorker.js`）、`main/coworkManager.ts`（转发 `host_rpc_request` 的 `acquire_model_lease`/`mcp_rpc`/`vm_*`、补 `compactSession`、清理 `vmSessions` 旧协议驱动与 `runningCliSessions`、老会话 `claude-subscription`/`chatgpt-codex-subscription` 静默迁移）、`main/ipcHandlers.ts`（删 `triggerOfficialLogin`、换 `getGatewayStatus`、加 `compactSession`）、`main/opsDaemonClient.ts`（去订阅逻辑与 `codexModelDiscovery`，新增 `google-gemini` 预设与老配置过滤）、`main/vmClient.ts`（新增 `execInVm`/`fsReadInVm`/`fsWriteInVm`）、`main/modelCatalog.ts`（支持 `google` 协议）、`main/internalMcp/{coworkSdkServer,sdkMcpHost}.ts`（去 `claude-subscription` 默认值与 `harness`），新增 `main/modelPresets.ts`。
  - 物理删除 6 个黑盒 CLI 源码文件与 2 个旧测试文件，更新全部受影响主进程单测。
  - → **验证**：`npx --workspace=@navis/desktop tsc -p tsconfig.node.json --noEmit` 与主进程 Vitest 单测全绿；验证零真实 API Key 传给 `agentRuntimeWorker`。
- [x] **2.3 (`renderer-ui`) 前端清理订阅/CLI 耦合、开放跨供应商路由与 `/compact`**
  - 按 `#6` 审计清单逐文件改造 8 个核心文件（`modelConfig.ts`、`ModelsTab.tsx`、`AgentRoutingTab.tsx`、`AgentsTab.tsx`、`useAppStore.ts`、`navisClient.ts`、`SchedulesView.tsx`、`ComposerCard.tsx`）与 8 个轻量文案/导航/夹具文件。
  - 重点落实：解除 `AgentRoutingTab` 跨供应商限制与黄色警告、删除官方订阅卡片与 CLI 路径设置、`ModelsTab` 支持 `google` 协议、`ComposerCard` 支持 `/compact`、`navisClient.ts` 补齐 `noopFallback`（符合 `CODING_STANDARDS.md`）、`useAppStore.ts` 保护 `denied` 工具状态不被 `tool.result` 覆写、确认 `renderer/` 零 import `ai`/`@ai-sdk/*`。
  - → **验证**：`npx --workspace=@navis/desktop tsc -p tsconfig.web.json --noEmit` 与前端 Vitest 单测全绿。

### 阶段 3（Wave 3）：全栈合入、Go Sidecar 刷新、硬门禁验收与文档同步

- [x] **3.1 (`integrator-verifier`) 二进制构建、脚本与文档同步、全量验收**
  - 执行 `npm run build:go` 刷新 `services/bin/navis-ops-daemon.exe`；更新 `scripts/inspect-latest-session.mjs`、`docs/architecture.md` 与 `CODING_STANDARDS.md`。
  - 执行全仓硬门禁与残留扫描（Windows PowerShell 5.1 语法）：
    ```powershell
    npm run build:go; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run test:native; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    ```
  - 执行黑盒 CLI 零残留与 Renderer 隔离审计：
    ```powershell
    rg "claudeControlProtocol|codexAppServerProtocol|cliSpawnHostWorker|cliBinaryResolver|codexModelDiscovery|triggerOfficialLogin|claudeBinPath|codexBinPath|cli-native" apps/desktop/src packages/ipc-contract/src
    rg "from ['\"]ai['\"]|from ['\"]@ai-sdk/" apps/desktop/src/renderer
    ```
    两项检索输出必须均为空（退出码 1）。
  - 验收清单：
    1. 6 项 Electron Fuses 验证通过（`npm run check:fuses`）且 `preload/index.ts` 与 `sandbox: true` 未退化；
    2. `npm run check`（lint / typecheck / test / check:skills / check:fuses / vet:go / test:go / check:go-fresh）零报错；
    3. 实测或模拟验证 4 协议流式对话、思考过程展开、HITL 批准/拒绝、`ask_user` 追问卡、跨供应商子 Agent `SubagentTreeCard` + `stop_task`、`/compact` 压缩、重启恢复会话与老 `session.json`/`settings.json` 无崩溃加载。

---

## 7. 评审与验证记录

- **2026-12-16 架构定稿**：融合 `#6`（`ui-audit`）、`#7`（`go-audit`）、`#8`（`sdk-scout`）三路只读调研与实测结论，形成 [ADR-0002](../../docs/adr/0002-vercel-ai-sdk-v6-core.md) 及本实施计划。
- **2026-12-16 Stage 2 并行实施与 Stage 3 集成收口实测**：
  - Wave 1（`contract-deps` / `go-gateway` / `vm-backend`）与 Wave 2（`agent-core` / `main-integration` / `renderer-ui`）全量合入；
  - 响应独立验证员 `verifier` Phase 1 安全与代码审计（看板 `#26`），定向修复 3 项跨模块缺陷并补齐回归单测：
    1. `[P0]` `AgentSessionRunner` 为 `startOrUpdate` 与 `updateMcpConfig` 建立串行 `readyPromise`（失败自愈不毒化链），并在 `sendMessage` / `compactSession` 入口等待完成，根治首轮丢失 MCP 工具与 `session.init` 乱序竞态；
    2. `[P1]` `CoworkManager.enrichApprovalWithMountPolicy` 增加 `isDeleteApprovalRequest` 判定，严格排除 `Read`/`Write`/`Edit`/`Glob`/`Grep`，彻底消除 `rw` 挂载被静默提权为 `rwd` 的安全隐患；
    3. `[P1]` `SubagentOrchestrator` 接入 `SessionApprovalGate` 与共享 `resumingApprovedToolCallIds` 补齐 `General` 子代理 `while` 审批暂停/恢复循环（支持 `updatedInput`），同时在 `builtinTools.ts` 只读模式显式拦截 `SENSITIVE_PATH_PATTERN`；
  - 同步更新 `scripts/inspect-latest-session.mjs`（支持 `agent-messages.jsonl` 与兼容老 `transcript.jsonl`，实测冒烟通过）、`docs/architecture.md` 与 `CODING_STANDARDS.md`；
  - **全量实测验收输出**：
    - `npm run build:go`：exit 0，刷新 `services/bin/navis-ops-daemon.exe`（96.03 MiB）、`services/bin/navis-cowork-svc.exe`（16.74 MiB）、`services/bin/linux-amd64/navis-guestd`（7.02 MiB）、`services/bin/linux-amd64/navis-fsguard`（5.11 MiB）；
    - `npm run check`：exit 0 — `biome lint`（265 files, 0 issues）、`typecheck`（`@navis/ipc-contract` + `@navis/desktop` node/web 0 errors）、`vitest`（`@navis/ipc-contract` 2 files / 13 tests PASS；`@navis/desktop` 61 files / 289 tests PASS）、`check:skills`（4 built-in skills PASS）、`check:fuses`（6/6 Electron security fuses PASS）、`vet:go`（5 modules PASS）、`test:go`（28 packages PASS）、`check:go-fresh`（`services/bin/navis-ops-daemon.exe` fresh）；
    - `npm run build`：exit 0 — `electron-vite build` 产出 `apps/desktop/out/main/workers/agentRuntimeWorker.js`（142.03 kB，Node ESM 实测加载通过），零 `cliSpawnHostWorker.js`；
    - `npm run test:native`：exit 0 — Rust 11 tests PASS + release `.node` 构建 + JS 冒烟测试全部通过；
    - 黑盒 CLI 零残留与渲染层隔离审计：`rg` 扫描 `apps/desktop/src` 与 `packages/ipc-contract/src` 退出码 1（零残留）；`rg` 扫描 `apps/desktop/src/renderer` 退出码 1（零 `ai` / `@ai-sdk/*` 导入）；锁文件核验 `ai@6.0.348` / `@ai-sdk/provider@3.0.19` / `zod@3.25.76`（零 `ai@7` / `@ai-sdk/provider@4`）。

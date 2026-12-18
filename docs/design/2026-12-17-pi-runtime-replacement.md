# Navis AI 运行时全面替换架构设计：从自定义 Vercel AI SDK v7 迁移至 Pi (`@earendil-works/pi-*@1.10.0`)

> **文档状态**：Architecture Design Specification（ADR 决策见 `docs/adr/0004-pi-agent-runtime.md`，须于 Phase 0 收尾 / Phase 1 正式切换 Worker 前批准并同步 `CODING_STANDARDS.md`，替代 [ADR-0002](../adr/0002-vercel-ai-sdk-v6-core.md) 及 [ADR-0003](../adr/0003-vercel-ai-sdk-v7-and-chat-ui.md) 中 Worker 侧决策；已纳入 2026-12-17 Astra 首轮、第二轮、第三轮及第四轮外部评审全部运行时修订：**R01–R11、R14、R18、R19（P0）、R20、R21、R22、R23（新增 P1）**；当前处于**隔离 Phase 0 验证准备阶段，暂缓 0.3 契约冻结与正式运行时切换**）  
> **日期**：2026-12-17  
> **适用仓库**：`e:\project\navis`（仅覆盖活跃栈 `apps/desktop/`、`packages/`、`services/`；忽略根级已退役 Wails 归档目录 `frontend/`、`internal/`、`main.go`）  
> **运行时基线**：Electron `^45.7.0`（Node 24 / React `^19.3.1` / Tailwind CSS v4 / TypeScript `5.8.3` / `electron-vite ^6.0.0`）+ Rust `napi-rs`（`@navis/native`）+ Go 1.26（`ops-daemon` / `cowork-svc` / `guestd` / `fsguard`）+ Swift（`navis-vm-darwin`）  
> **目标 AI 内核**：**Pi 1.10.0**（`earendil-works/pi`，MIT 许可）：`@earendil-works/pi-coding-agent@1.10.0`、`@earendil-works/pi-agent-core@1.10.0`、`@earendil-works/pi-ai@1.10.0`、`@earendil-works/pi-mcp@1.10.0`（按决策 3A，Phase 0–3 Navis 不直接声明、不启用、不向模型暴露 Codemode，也不 Fork Pi 或强删上游传递依赖，显式记录上游传递依赖 `@earendil-works/pi-codemode@1.10.0` + `quickjs-wasi@3.6.2` 及其打包增量，延后至总计划 Phase 4 实测评估后再定）

---

## 执行摘要（Executive Summary）

Navis 当前的 AI 执行内核位于 `apps/desktop/src/workers/agent/`（16 个模块，共 **7,113 LOC**），基于自定义编排的 **Vercel AI SDK v7**（`ai@^7.1.7` + 4 个 `@ai-sdk/*` 供应商包 + `@ai-sdk/mcp@^2.0.116`）。虽然该内核完成了从黑盒外部 CLI 到自控 Utility Process 的历史跨越，但随着 Cowork、K8s 多集群与 Linux SSH/SFTP 三工作台深度演进，自研编排层已暴露出显著的结构性维护债：

1. **审批暂停/恢复状态机脆弱**：`sessionRunner.ts`（1,120 LOC）与 `approvalGate.ts`（435 LOC）必须手动拦截 `tool-approval-request`、持久化 `approval_checkpoint`、重写 assistant 消息的 `tool-call.input` 并在恢复回合中维护 `resumingApprovedToolCallIds` 集合，以规避 AI SDK 重入校验将已批准工具误判为 `denied` 的缺陷。
2. **会话持久化与分支割裂**：模型消息线性追加在 `agent-messages.jsonl`，编辑重发 / 重新生成依赖原子覆写整份文件（`rewriteMessages`），而分支切换状态仅存于 Renderer 内存 `branchStore`（重启即丢失）。
3. **Mid-Turn Steering 竞态与无原生队列**：基于 `experimental_createSteering()` 的单次注入逻辑在 HITL 审批挂起期间需手动维护 `queuedSteers` 等待队列，且缺乏原生 Follow-Up 队列与 `queue_update` 语义。
4. **Skills 与上下文工程受限**：`skillLoader.ts` 将所有已启用 `SKILL.md` 正文按 `1,200` 字符硬截断并全量塞入 System Prompt，既浪费 Token 又导致 `references/`、`scripts/` 规范失真；缺乏 `AGENTS.md` 目录上下文自动发现。
5. **Cron 定时任务只读边界不彻底**：`coworkManager.ts` 在触发 `readOnly: true` 定时任务时仅设置 `permissionMode: "ask"`，未从工具注册表物理剥离写/删工具，无人值守场景下仍可能触发审批挂起或被提示词注入诱导写操作。

本规范提出以 **Pi (`@earendil-works/pi-*@1.10.0`)** 彻底替换 `apps/desktop/src/workers/agent/*` 中的 Vercel AI SDK v7 服务端内核，同时**100% 守护 Navis 全部核心安全不变量与前端零破坏体验**：

- **零真实凭据硬不变量**：宿主机真实 API Key（DPAPI/Keychain）、`~/.kube/config`、SSH 私钥与带凭据代理 URL 永不进入 Pi Worker 或 Micro-VM；Main 在 `utilityProcess.fork()` 启动 `agentRuntimeWorker` 时**显式构建最小白名单 `env` 且过滤任何含 `userinfo`（`user:pass@`）或不可解析认证段的代理变量**（大小写变体全覆盖，带认证代理由可信宿主层 `ops-daemon`/Main 独占处理），叠加**每会话/每子任务独立隔离的 `ModelRuntime` + `NavisLeaseCredentialStore`** 仅持 256-bit 短效 Lease Token 访问 `ops-daemon /proxy/<profileId>`，且 `/mcp` 一律使用经 `/api/leases` 或 `/api/mcp-leases` 签发的独立可信租约（无密本地模型亦禁止向 `/mcp` 传入模型哨兵值）。
- **双执行后端零退化与数据完整性守护**：通过 Pi 可插拔 `ReadOperations`/`WriteOperations`/`EditOperations`/`BashOperations`/`LsOperations`/`FindOperations` 与自定义 `grep`/`bash` 包装，完整保留 `LocalExecutionBackend`（Rust `@navis/native` `safe_fs` + Job Object + `hideGlobs`）与 `VmExecutionBackend`（`vmproto` → `guestd` → `fsguard` 的 `ro`/`rw` 禁删→`upgrade_rwd`/`rwd`/`hidefs`）；同时在 `HostToolBridge.vmFsRead` 补齐 `isDir`/`mtimeMs` 返回类型并在 `VmOperations` 严格透传 `guestd` 8 MiB `truncated` 标志，编辑遇到截断读取立即硬拒绝写回（零 `O_TRUNC` 尾部截断风险，保持 `guestd` 不变）。
- **审批扩展 Fail-Closed 与三通道无重复 HITL（R19 P0 + R02/R03/R05/R06/R07）**：主会话启动、子 Agent 启动与任意 `reload()` 路径均强制检查 `extensionsResult.errors` 及 `navisApprovalExtension` 注册哨兵与 `tool_call` 处理器就绪状态，任一必需扩展异常或审批钩子未就绪即**立即中止/销毁会话、释放全部租约与并发名额并抛出 `ApprovalExtensionInitError`（0 模型回合、0 写/Shell 执行）**；Channel B 实行**按 `action` 区分的严格判别联合、全链路单一规范授权范围字段 `decision`（旧版 `allowAlways` 仅在 Main IPC 边界单次兼容转换，任何矛盾载荷直接校验拒收、Worker 零逻辑或合并）与必填 `revision` + `confirmToken` 权威审批生命周期**（严禁缺令牌/缺动作推断或矛盾载荷放行；Main/Renderer 绝不提前删卡，仅按 Worker 权威 `approval.updated` 原位刷新错误/二次确认态、按 `approval.resolved` 移卡），`webfetch` 坚持默认端口（`80`/`443`）且**重定向每一跳发出前校验 Origin 授权**；Go `ops-daemon` 前置加固覆盖 PROD 判定（环境元信息查询失败 fail-closed 禁自动授权）与 `sessionID:targetScope:toolName` 隔离、Main 签发租约前经**非破坏身份登记接口 `POST /api/sessions/identity`（`RegisterSessionIdentity`）** 仅更新身份列（保留标题/模型/Profile/权限/状态/挂载等原元数据，且统一桥接 `SessionIDFromContext` 供 `ssh_tools_mutating.go` 等工具读取可信根会话 ID）、`/api/leases` 与 `/api/mcp-leases` 双入口统一绑定可信 `LeaseClaims { WorkspaceSessionID, TaskScope, ReadOnly }` 并对缺记录/空目录/存储报错一律 Fail-Closed（**严禁回退共享 `defaultWS` / `dataDir/sessions`**）、外部只读 MCP 白名单按注册时稳定 `{ serverId, rawToolName }` 映射匹配 `${serverId}:${rawToolName}`、MCP `2026-07-28` + `PropagateRequestCancellation: true` + 每次执行内部唯一生成 `invocationId`（不可外部覆盖，Go 对重复活跃键返回 `ErrDuplicateInvocationID` 拒绝覆盖，严格校验非空媒体 `data`/`mimeType`，保留 `toolCallId` 关联模型消息）与 `cancel-by-invocation` 兜底及 `npm run build:go`。
- **Renderer 零破坏演进、严格回合边界与主子共享尝试取消守卫（R10/R11/R22/R23）**：保留前端 `@ai-sdk/react`（`Chat<NavisUIMessage>` + `ElectronIpcChatTransport`）与 `CoworkEvent` 契约，平滑叠加固定文件绑定（`pi-session.jsonl`）+ 「查看分支（`resolveBranchDisplayLeaf`）」与「编辑历史消息」职责分离 + `regenerateTurn`/`editAndResend` 直接调用 Pi 1.10.0 真实 `session.refreshContext()` 启动前回滚 + `activeLeafId` 持久化恢复 + 非破坏隔离 Fork 的 JSONL Tree、单一 `NavisQueueCoordinator` 协调的 `status: "starting"` 预启动状态 + 取消尝试事件隔离与泄漏用户节点按 `preStartLeafId` + `session.refreshContext()` 回滚 + `queue.updated` 透传 `unwinding`/`canResume` 并在 `finally` 广播 + Worker 锁定 `"starting"` 重排守卫、主子共享三入口尝试取消守卫（迟到启动/模型流/工具执行 + 清理前等待运行退出，R23）、子任务 `stopReason: "length"` 截断与缺终态显式处理（R22）与 `read_pdf` 多模态支持。
- **Electron 45 6 项生产安全 Fuses 全锁通过**：静态内联全部 Navis 扩展（零运行时 `jiti` 文件编译），显式处理 `photon_rs_bg.wasm`、`worker_threads` 与 `undici@8` 超时治理；按决策 3A，Phase 0–3 Navis 不直接声明、不启用、不向模型暴露 Codemode（不 Fork Pi、不强删上游传递依赖，显式记录 `@earendil-works/pi-codemode@1.10.0` + `quickjs-wasi@3.6.2` 传递依赖与打包增量，延后至总计划 Phase 4 实测评估）。

---

## 1. 总体架构与系统进程拓扑（Architecture Overview & System Topology）

### 1.1 目标多进程拓扑图

```mermaid
flowchart TB
  subgraph Electron["Electron 45 应用进程群 (6 项 Fuses 全锁 / sandbox=true / Typed EIPC)"]
    UI["Renderer (React 19 + Tailwind v4)\n保留 @ai-sdk/react Chat + ElectronIpcChatTransport\nCowork / TurnStatus / ApprovalCard / SubagentTreeCard / K8s & SSH"]
    Preload["preload/index.ts\nOrigin & Top-Frame 校验 / 冻结 window.navisApi"]
    Main["Slimmed Main Process\nCoworkManager (EIPC / Lease 生命周期 / OutputWatcher / 通知)\nOpsDaemonClient / VmClient (单例) / internalMcp (cowork/schedules/skills)\nSkillLoader (UI 元数据与开关) / SettingsStore"]
    Rust["@navis/native (Rust napi-rs .node)\nsafe_fs / JobObject / DPAPI & Keychain / WinINet & RootCA"]

    subgraph Workers["Utility Process 隔离池 (utilityProcess.fork + 最小白名单 env)"]
      PiW["agentRuntimeWorker (serviceName: navis-agent-runtime)\n最小白名单 env (零宿主凭据与含认证代理 URL) + NO_PROXY 环回直连\n@earendil-works/pi-coding-agent@1.10.0 + pi-agent-core + pi-ai + pi-mcp (2026-07-28)\nNavisPiSessionHost / Per-Task 独立 ModelRuntime (NavisLeaseCredentialStore)\nLocalOperations & VmOperations (8 MiB 截断拒写) / navisApprovalExtension (R19 Fail-Closed + 版本化 revision)\nPiSubagentOrchestrator (noTools: builtin + getToolDefinition 核验 + 即时 try/finally) / SessionManager / ReadPdf / WebFetch(逐跳源站授权)"]
      McpW["mcpRuntimeWorker (第三方外部 Stdio/HTTP MCP 隔离宿主)\nRust JobObject + 代理继承 + 只读会话显式可信白名单"]
      SearchW["transcriptSearchWorker (transcript.jsonl 离线全文检索)"]
      StallW["stallSamplerWorker (主进程事件循环卡顿看门狗)"]
      PtyW["ptyHostWorker (本地终端 PTY 隔离)"]
    end
  end

  subgraph GoSwift["宿主机系统服务层 (Go 1.26 / Swift)"]
    OpsD["navis-ops-daemon (零 CGo 纯 Go Sidecar)\n四协议原生直通 /proxy/<profileId> + POST /api/sessions/identity 非破坏根会话身份登记 + /api/leases & /api/mcp-leases 可信 LeaseClaims {workspaceSessionId,taskScope,readOnly} (零 defaultWS 回退) + 统一 SessionIDFromContext + SQLite 账本\n/mcp Streamable HTTP (2026-07-28 + PropagateRequestCancellation:true + SSE 30s Keep-Alive + 33 K8s/SSH/WS 工具)\nApprovalGate (session:target:tool 隔离 + PROD/查元失败禁 allow_always + 只读终态硬拒 + 全路径终态广播 + TaskScope:invocationId 禁重复覆盖 & cancel-by-invocation)\nK8s (client-go/Helm) + SSH/SFTP + Cron 调度"]
    VmHost["navis-cowork-svc (Windows HCS+Plan9) / navis-vm-darwin (macOS VZ+VirtioFS)\nvmproto 帧协议 + 并发派发 + 控制事件永不丢帧"]
  end

  subgraph MicroVM["Linux Micro-VM (4 盘开源沙箱，零 LLM API Key)"]
    GuestD["/usr/local/bin/navis-guestd (vsock:5000)\nexec / fsRead / fsWrite / spawn / kill (-pgid)\n硬锁 /sessions/，拒 /run/navis/9p 与 /mnt/host"]
    FsGuard["/usr/local/bin/navis-fsguard (Go FUSE)\nro / rw 禁删 (EACCES -> upgrade_rwd) / rwd / hidefs"]
    Toolchain["Debian bookworm-slim 工具链\nBash / Python3 / Node 22 / Git / jq / rg / fuse3"]
  end

  UI <-->|"Typed EIPC (12 域 + CoworkEvent)"| Main
  UI <-->|"127.0.0.1 鉴权 WS (K8s / SSH / Events)"| OpsD
  Preload --- UI
  Main --> Rust
  Main <-->|"AgentWorkerInbound / Outbound + host_rpc"| PiW
  Main <-->|"mcp_rpc"| McpW
  Main <--> SearchW
  Main <--> StallW
  Main <--> PtyW
  Main <-->|"127.0.0.1 REST + /ws"| OpsD
  Main <-->|"Named Pipe / UDS (vmproto)"| VmHost
  PiW -->|"仅 256-bit Lease Token\n/proxy/<profileId>/* & /mcp (SSE 360s)"| OpsD
  PiW -->|"Local 模式: safe_fs + JobObject"| Rust
  VmHost <-->|"HvSocket / vsock (vmproto)"| GuestD
  GuestD -->|"内核 VFS 强制经过"| FsGuard
  GuestD --> Toolchain
  OpsD -->|"真实 API Key (宿主机 DPAPI/Keychain 注入)"| Cloud["Anthropic / OpenAI / Google / 国产与自建网关"]
```

### 1.2 核心职责重划分：旧内核 vs Pi 1.10.0 内核

| 关注域 | 现有实现（Vercel AI SDK v7 自定义内核） | 目标实现（Pi 1.10.0 运行时） | 架构收益 |
| :--- | :--- | :--- | :--- |
| **回合循环与流式引擎** | `sessionRunner.ts` 手写 `while` + `streamText` + `fullStream` 映射（1,120 LOC） | `AgentSession` + `Agent` 事件订阅（`message_update`/`tool_execution_*`/`turn_end`/`agent_settled`）+ 显式 `turnId` 边界 | 去除手写状态机与恢复循环，内置自动重试与溢出恢复，严格以 `agent_settled` 界定回合终态 |
| **模型与四协议适配** | `providerFactory.ts`（515 LOC）依赖 5 个 `@ai-sdk/*` 包 | **每会话/每子任务独立 `ModelRuntime`** + `@earendil-works/pi-ai@1.10.0`（四原生 API + `compat` Schema + `registerVirtualModel`）+ Main 最小白名单 Worker `env`（剔除含凭据代理 URL） | 统一 `Usage`（含 `cacheWrite`/`reasoning`/`cost`）、进程级零宿主/代理凭据继承、并发同 Profile 租约完全隔离与原生跨协议虚拟路由 |
| **HITL 审批拦截** | AI SDK `toolApproval` 暂停流 + `applyUpdatedToolCallInput` 手改历史消息 + `resumingApprovedToolCallIds` | `navisApprovalExtension` Fail-Closed 启动/重载守卫（R19 P0）+ `tool_call` 钩子异步门控 + Channel B **单调 `revision` 版本化审批与 `approval.updated` 权威生命周期**（Main/Renderer 仅按权威终态移卡）+ Go `ApprovalGate` 按 `session:target:tool` 隔离与 PROD/元信息失败/只读强保护 | 杜绝扩展加载失败静默放行、旧视图迟到覆盖改参、无效改参提前移卡或跨环境/PROD 缓存泄漏，逻辑缩减 ~60% |
| **内置文件/Shell 工具** | `builtinTools.ts`（460 LOC）+ `executionBackend.ts`（1,182 LOC）手写行号/截断/Edit Diff | Pi `createRead/Write/Edit/Ls/FindToolDefinition` 注入 `VmOperations`（8 MiB 截断拒写保护 + `isDir`/`mtimeMs`）/`LocalOperations` + 定制 `grep`/`bash`/`webfetch`（默认端口 + 逐跳重定向源站授权）/`read_pdf` | 获得 Pi 多块 `edits[]` Diff 引擎、流式读取、图片自动缩放，同时 100% 保留 `safe_fs`/`fsguard`、跨源跳转防绕过与大文件完整性 |
| **会话持久化与分支** | `agent-messages.jsonl` 线性追加 + `rewriteMessages` 覆写 + Renderer RAM `branchStore` | `SessionManager.open(<workspaceDir>/pi-session.jsonl)` 固定路径绑定 + **分离「查看分支（`resolveBranchDisplayLeaf`）」与「编辑历史消息」** + `session.json` 持久化/校验恢复 `activeLeafId` + 隔离非破坏 Fork | 避免点击历史用户节点误退回父节点/`null`，刷新/重启精确恢复所选分支，无损编辑重发与重新生成，Fork 不污染源会话，保留 `transcript.jsonl` 检索兼容 |
| **上下文压缩** | `contextCompactor.ts`（373 LOC）手写 `pruneMessages` + `generateText` | Pi 原生 `compact()` + `CompactionEntry` + `session_before_compact` 钩子（保留 70% 工具输出软裁剪） | 与 JSONL Tree 原生融合，自动追踪 `readFiles`/`modifiedFiles`，支持溢出自动压缩重试 |
| **Mid-Turn Steering** | `experimental_createSteering()` + `queuedSteers` 补丁 | 单一 `NavisQueueCoordinator`：实时 `session.steer()` + `turn.done` 后经下轮订阅握手置 `status: "starting"` 并于 `preflightResult("started")` 才真正出队（启动前失败保留原消息与附件、暂停并幂等闭合订阅）+ Stop 暂停保护 | 消除 `agent_end`/`agent_settled` 竞态、首段丢帧与启动失败丢队首/挂起订阅，确保暂停态与引导态语义 100% 一致 |
| **Skills 与上下文文件** | `skillLoader.ts` 1,200 字符硬截断塞入 System Prompt | Pi 原生 `DefaultResourceLoader` 渐进式 `SKILL.md` 索引 + 授权挂载内 `AGENTS.md` | 节省常驻上下文 Token，完整按需读取 `SKILL.md` 与 `references/` |
| **MCP 集成** | `@ai-sdk/mcp` 直连 `/mcp` + `mcpRuntimeWorker` 手写 JSON-RPC | `@earendil-works/pi-mcp@1.10.0`（锁定 `protocol: "2026-07-28"` + `request("tools/call", { _meta: { navisInvocationId, navisToolCallId } })` + Go `PropagateRequestCancellation: true` + `cancel-by-invocation` 兜底 + 360s 长超时 + 严格 `CallToolResult` 块校验）+ `mcpModelOutput` 预算 | 按唯一 `TaskScope:invocationId` 精准取消单次 Go 审批等待器而不波及并发同名/同模型 ID 调用，保持 `mcpRuntimeWorker` 外部进程隔离 |

### 1.3 `apps/desktop/package.json` 依赖变更边界

经实测核验 `node_modules/@ai-sdk/react/package.json`（`4.0.203`），`@ai-sdk/react` 在其 `dependencies` 中直接依赖 `ai@7.1.7`，且 `apps/desktop/src/renderer/src/lib/chat/electronIpcChatTransport.ts` 与 `navisUIMessage.ts` 直接使用 `ai` 导出的 `ChatTransport`、`UIMessageChunk`、`UIMessage` 类型。因此必须执行精准的依赖隔离策略：

| 依赖包 | 变更动作 | 原因与强约束 |
| :--- | :--- | :--- |
| `@ai-sdk/anthropic`、`@ai-sdk/openai`、`@ai-sdk/openai-compatible`、`@ai-sdk/google`、`@ai-sdk/mcp`、`@ai-sdk/provider` | **彻底移除** | 服务端 LLM/MCP 运行时完全由 Pi 1.10.0 接管 |
| `@ai-sdk/react`（`^4.0.203`）、`ai`（`^7.1.7`） | **仅保留给 Renderer UI 层** | 保持 `Chat<NavisUIMessage>`、`ElectronIpcChatTransport` 与全部前端对话组件零重写；于 Phase 0 收尾 / Phase 1 正式切换 Worker 前批准 `docs/adr/0004-pi-agent-runtime.md` 并同步 `CODING_STANDARDS.md`，在 `npm run check` 新增静态门禁：**`apps/desktop/src/main/` 与 `apps/desktop/src/workers/` 严禁 `import` `ai` 或 `@ai-sdk/*`** |
| `@earendil-works/pi-coding-agent` | **新增并锁定 `1.10.0`** | 核心 `AgentSession`、`SessionManager`、`ModelRuntime`、内置工具工厂、扩展运行时（注：上游生产依赖树包含传递依赖 `@earendil-works/pi-codemode@1.10.0` 与 `quickjs-wasi@3.6.2`，见下表说明） |
| `@earendil-works/pi-agent-core` | **新增并锁定 `1.10.0`** | `Agent` 事件类型、`ThinkingLevel`、`AgentMessage`、`AgentTool` 类型 |
| `@earendil-works/pi-ai` | **新增并锁定 `1.10.0`** | 四协议模型类型、`InMemoryCredentialStore`、`Usage`、`AssistantMessageEvent` |
| `@earendil-works/pi-mcp` | **新增并锁定 `1.10.0`** | `McpClient`、`StreamableHttpTransport`（MCP `2026-07-28` 无状态 HTTP 中止取消传播与 `request("tools/call")` `_meta` 透传） |
| `@earendil-works/pi-codemode`、`quickjs-wasi` | **Phase 0–3 不直接声明、不启用、不暴露（上游传递依赖存在，Phase 4 评估）** | **已锁定决策 3A**：不 Fork Pi、不强行剥离上游依赖；Navis 在 `apps/desktop/package.json` 中**不直接声明**两包，运行时通过 `disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"]` 保持逻辑关闭，模型可见工具零 Codemode 入口。同时显式记录上游 `@earendil-works/pi-coding-agent@1.10.0` 的生产传递依赖为 `@earendil-works/pi-codemode@1.10.0`（解包 `551,361 B ≈ 0.53 MiB`）与 `quickjs-wasi@3.6.2`（解包 `1,524,119 B ≈ 1.45 MiB`，合计约 `2.08 MB` 解包 / 压缩进 `app.asar` 约 `~0.7 MB`，Phase 0–3 不列入 `asarUnpack`）；待总计划 Phase 4 实测 33+ MCP 工具 Token/延迟收益后再决定是否交付只读实验开关 |
| `typebox`（`^1.1.0`，对齐 Pi 1.10.0 传递依赖 `1.3.27`） | **新增（对齐 Pi 依赖）** | 定义自定义 Pi `ToolDefinition`（`navisBash`、`grep`、`webfetch`、`read_pdf`、`ask_user`、`task`、`stop_task`）的静态类型 Schema |
| `pdfjs-dist`（`^5.x`，纯 JS/WASM） | **新增（PDF 管线）** | `uploads/` 本地 PDF 文本提取与分页光栅化（无需外部 `poppler`/`pdftoppm` 二进制，Windows/macOS 开箱一致） |

### 1.4 `CoworkEvent` 契约兼容性策略

`packages/ipc-contract/src/events.ts` 现有 **18 种**判别联合事件（`session.init`、`session.title`、`text.delta`、`thinking.delta`、`tool.call`、`tool.result`、`approval.requested`、`dialog.requested`、`subagent.started`、`subagent.progress`、`subagent.done`、`output.updated`、`mounts.updated`、`mcp.status`、`source.added`、`user.steered`、`turn.done`、`error`）**100% 保持既有字段语义与前端消费兼容**，并按需做以下向后兼容扩展：

- **既有事件可选字段补强**：
  - `session.init`：`engine` 字段由 `"ai-sdk"` 切换为 `"pi"`（保留 `z.string().default("pi")` 兼容读取旧会话持久化记录）；
  - 流式事件与 `turn.done`：新增可选 **`turnId?: string`** 用于按回合严格隔离流式事件并协同 `NavisQueueCoordinator` 下轮订阅握手（R11）；`turn.done` 新增可选 `status?: "completed" | "failed" | "cancelled"`、`error?: string`（用于启动前认证/preflight 失败或即时 Stop 时按 `turnId` 幂等闭合前端订阅并展示失败原因）与 `cacheWriteTokens?: number` 字段（完整透传 Pi `Usage.cacheWrite`）；
  - `subagent.started`：新增可选 `provider?: string`（配合 `model`、`effort` 在 `SubagentTreeCard` 展示 `Provider · Model · Effort` 与跨商微标）；
  - `subagent.done`：终态 `status` 明确扩展为 `"done" | "truncated" | "stopped" | "error"`（R22：仅完整结束的 `"stop" | "end_turn" | "toolUse"` 允许上报 `"done"`；`stopReason === "length"` 有部分正文时保留正文并上报 `status: "truncated"`、无正文或缺失最终助手消息时上报 `status: "error"`），新增可选 `truncated?: boolean`、`incomplete?: boolean`、`stopReason?: string`、`costUsd?: number`（累计子会话费用，对齐前端单卡与组头费用汇总）。
- **新增 7 种纯增量可选事件**（老 UI 忽略不报错，新 UX / 动效规范直接消费）：
  - `tool.delta`：`{ toolCallId: string; toolName: string; stream: "stdout" | "stderr" | "progress"; chunk?: string; progress?: { currentPage?: number; totalPages?: number; pageRange?: string; phase?: string } }`（在 `piEventBridge.ts` 映射自 Pi `tool_execution_update`、`BashOperations.onData` 实时终端流与 `read_pdf` 分页读取进度）；
  - `skill.activated`：`{ skillId: string; name: string; skillPath: string; toolCallId: string }`（当 `read` 命中会话 `activeSkillPaths` 中任一已启用 `SKILL.md` 时由 `piEventBridge.ts` 发射，驱动前端渐进技能激活行与上下文检查器）；
  - `approval.updated`：**（R06 新增跨进程原位更新事件）**`{ approvalId: string; toolCallId: string; revision: number; confirmToken: string; status: "validation_error" | "reconfirm_required"; validationError?: string; riskLevel?: ApprovalRiskLevel; riskReason?: string; title?: string; summary?: string; input?: Record<string, unknown>; diffPreview?: string; originalInput?: Record<string, unknown>; editableInput?: boolean; requiresReconfirmation?: boolean }`（Worker 在 Channel B 改参 Schema/边界校验失败或触发风险升级二次确认时携带必填 `revision` + `confirmToken` 回传 Main → Renderer，原地更新待审批卡片且绝不移除卡片或发射伪终态）；
  - `approval.resolved`：`{ approvalId: string; toolCallId?: string; invocationId?: string; outcome: "approved" | "rejected" | "cancelled" | "timed_out"; reason?: string; edited?: boolean; originalInput?: Record<string, unknown>; editedInput?: Record<string, unknown> }`（全链路统一四终态枚举，替代旧计划表述的“三态”；以 `approvalId ↔ invocationId ↔ toolCallId` 幂等收敛全视图审批卡，**Channel B 仅在 Worker 发出本权威终态事件后才从 Main 与 Renderer 移除审批卡**，杜绝无效改参提前移卡、旧视图迟到批准执行新参数或僵尸审批卡）；
  - `queue.updated`：`{ steering: QueuedMessageItem[]; followUp: QueuedMessageItem[]; paused: boolean; unwinding: boolean; canResume: boolean }`，其中 `QueuedMessageItem = { id: string; text: string; attachments?: string[]; createdAt: string; status: "queued" | "starting" | "steering"; steering?: boolean }`（带稳定 `id`、启动前 `status: "starting"` 过渡态及旧尝试收尾态 `unwinding` / 可恢复标记 `canResume`，支撑 `Reorder.Item` 仅重排可移动区、Worker 复核锁定 `"starting"` 项、行内编辑、转立即引导、启动前失败/取消无损回退与 `finally` 收尾广播及 Stop 后 `paused: true` 保护；暂停期间删/改/重排单条均保持 `paused: true`）；
  - `session.tree.updated`：`{ activeLeafId: string | null; branchCount: number }`（分支创建/导航后立即回写 `session.json.activeLeafId` 并通知前端刷新双向分支导航器 `< m / n >`）；
  - `compaction.status`：`{ phase: "start" | "done" | "failed"; reason: "manual" | "threshold" | "overflow"; beforeTokens?: number; afterTokens?: number; message?: string }`（映射自 Pi `compaction_start` / `compaction_end`）。
- **配套 Schema & EIPC 增量契约**：
  - `PendingApprovalSchema` 新增 `revision?: number`（Channel B **必填**，起始为 `1`，每次有效改参进入二次确认单调递增）、`confirmToken?: string`（Channel B **必填**，单次版本确认令牌，在 `approval.requested`、`approval.updated` 与恢复快照中始终与 `revision` 同步出现，双重防过期重放与缺令牌绕过）、`invocationId?: string`（Channel A 每次实际执行的唯一调用标识，R07）、`validationError?: string`、`expiresAt?: string`、`timeoutMs?: number`（Channel A 默认 `300_000`）、`editableInput?: boolean`（仅 Channel B `kind: "can_use_tool"` 初始及二次确认回退可设为 `true`；重定向中途单跳审批、Channel A `mcp_mutating` 与 Channel C `upgrade_rwd` 均为 `false` 且 Main/Go 服务端硬拒 `updatedInput`）、`isProdTarget?: boolean`（PROD 目标与环境查询失败目标在服务端与 UI 双端禁止 `allow_always`）、`requiresReconfirmation?: boolean`（Channel B 改参触发风险升级/策略变化时的显式二次确认标记）及 `originalInput?: Record<string, unknown>`；
  - `DecideApprovalRequestSchema` 对 Channel B 定义为**按 `action` 严格区分的判别联合**，且**从 Renderer → Main → Worker 仅保留单一规范授权范围字段 `decision`**（必须同时携带 `approvalId`、当前 `revision: number`、当前 `confirmToken: string` 与显式 `action`：`approve` 必带规范 `decision: "allow" | "allow_always"` 且严禁携带 `updatedInput`；`reconfirm` 必为 `decision: "allow"` 且严禁携带 `updatedInput` 或 `allow_always`；`edit_and_approve` 必填 `updatedInput` 与 `decision: "allow"` 且严禁 `allow_always`；`reject` 为 `decision?: "deny"` 与可选 `reason?: string`；系统超时与取消走独立非用户终止通道；若兼容旧版 `allowAlways` 布尔字段，仅在 Main IPC 边界单次转换并剥离，任何与 `decision` 矛盾的输入如 `decision: "allow", allowAlways: true` 或 `decision: "allow_always", allowAlways: false` 一律返回 `validation_error` 硬拒——0 执行、0 缓存写入、0 批准终态，原卡保持可操作）；
  - `UploadedFileSchema` 新增可选 PDF 预处理元数据：`pageCount?: number`、`pdfStatus?: "pending" | "ready" | "error"`、`pdfError?: string`；
  - `RegenerateTurnRequestSchema` 新增临时覆写字段 `profileId?: string`、`model?: string`、`effort?: ThinkingEffort`；`CompactSessionRequestSchema` 新增 `customInstructions?: string`；
  - 新增 `cowork.dispatchNextQueued({ sessionId, expectedItemId, turnId })`（Follow-Up 队列在 `turn.done` 且 Renderer 下轮订阅就绪后的显式出队握手通道，详见 Ch.8.3）、`cowork.getContextSnapshot({ sessionId })`（返回 4 段 Token 占比、已加载 `AGENTS.md`、已激活技能与压缩锚点）以及结构化诊断交接附件 `DiagnosticContextAttachment`（快照写入 `uploads/.context/<id>.json`，详见 Ch.3 / Ch.8）。

---

## 2. 精准代码库替换与重构映射表（Exact Codebase Replacement & Refactoring Map）

### 2.1 `apps/desktop/src/workers/agent/` 全部 16 文件处置清单（当前总计 7,113 LOC）

| 原文件路径 | 当前 LOC | 处置 | 目标模块路径 | 预估新 LOC | 迁移与重构说明 |
| :--- | ---: | :--- | :--- | ---: | :--- |
| `workers/agent/sessionRunner.ts` | 1,120 | **Replace** | `workers/pi/piSessionHost.ts` + `workers/pi/piEventBridge.ts` | ~720 | 彻底移除 `streamText` 循环、`experimental_createSteering`、暂停恢复补丁；改为驱动 Pi `AgentSession` 并强制执行 **R19 审批扩展 Fail-Closed 启动与重载守卫**、订阅 `AgentSessionEvent` 映射至 `CoworkEvent`，落地 **R10 查看/编辑分支分离**与 **R11 `status: "starting"` + `preflightResult("started")` 队列提交边界** |
| `workers/agent/providerFactory.ts` | 515 | **Replace** | `workers/pi/piModelBridge.ts` + `workers/pi/thinkTagStream.ts` | ~400 | 改为基于**按会话/按子任务完全隔离的 `ModelRuntime` + `NavisLeaseCredentialStore`（R20）** + 四协议 `Model<Api>` 构造、`compat` 映射、`registerVirtualModel` 跨协议 Fallback 与本地 `<think>` 拆分 |
| `workers/agent/approvalGate.ts` | 435 | **Refactor** | `workers/pi/navisApprovalExtension.ts` + `workers/pi/approvalWaiter.ts` | ~410 | 彻底删除 `createStreamToolApproval` 与 `applyUpdatedToolCallInput`；改为命名内联扩展 `<inline:navis-approval>` + **`ApprovalExtensionHandle` / `assertRequiredNavisExtensionsReady()` Fail-Closed 守卫（R19 P0）** + `tool_call` 钩子异步门控 + Channel B **单调 `revision` 版本化审批、`approval.updated` 跨进程原位反馈与五步 `updatedInput` 校验（R06）** + `ask_user` 对话等待器；扩展 Diff 预览支持 Pi `edit.edits[]` |
| `workers/agent/builtinTools.ts` | 460 | **Replace** | `workers/pi/navisToolsFactory.ts` + `workers/pi/readPdfTool.ts` | ~420 | 组合 Pi `createRead/Write/Edit/Ls/FindToolDefinition`（注入 `Local/VmOperations`）+ 自定义 `grep`/`bash`/`webfetch`（默认端口 + 逐跳重定向源站授权，R05）/`read_pdf`/`ask_user`/`task`/`stop_task` |
| `workers/agent/executionBackend.ts` | 1,182 | **Refactor** | `workers/pi/executionCore.ts` + `workers/pi/localOperations.ts` + `workers/pi/vmOperations.ts` | ~990 | 完整保留 `LocalExecutionBackend`（`safe_fs`/JobObject/`hideGlobs` + 子进程环境剥离含凭据代理 URL，R04）与 `VmExecutionBackend`（`vmproto`/`fsguard`/`upgrade_rwd`）核心路径校验与执行代码，拆分适配为 Pi `Read/Write/Edit/Bash/Ls/FindOperations`；`VmOperations` 严格透传 `guestd` 8 MiB `truncated` 标志并硬拒截断编辑写回（保持 `guestd` 不变） |
| `workers/agent/subagentOrchestrator.ts` | 676 | **Replace** | `workers/pi/piSubagentOrchestrator.ts` | ~610 | 用子 `createAgentSession({ noTools: "builtin", customTools: roleTools, modelRuntime: isolatedRuntime, ... })` 替代手写子 `streamText` 循环；强制落实 **R19 审批扩展 Fail-Closed**、**R03 先分配 `taskScope` 并分别获取独立模型租约与真实 `/api/mcp-leases` 租约（不改写父权限）**、**R20 每任务独立 `ModelRuntime`**、**R09 `ROLE_REQUIRED_TOOLS` + `getToolDefinition` 实际注册定义/来源/`execute` 引用核验**、**R21 签发方部分失败回滚 + 初始/轮换/备用租约按 `taskScope` 统一追踪重试回收 + 隔离 `finally` 名额释放**、**R22 显式允许成功终态（`stop`/`end_turn`/`toolUse`）+ `stopReason: "length"` 截断保留部分正文标 `truncated`（空正文或缺失最终助手消息报 `error`）** 与 **R23 主子共享单次尝试取消守卫（迟到启动/模型流入口/工具执行三门控 + 清理等待运行退出，鉴权期父取消或 `stop_task` 零模型请求、零工具执行）** |
| `workers/agent/mcpToolAggregator.ts` | 394 | **Replace** | `workers/pi/piMcpBridge.ts` | ~425 | 用 `@earendil-works/pi-mcp` `McpClient({ protocol: "2026-07-28" })` + `StreamableHttpTransport`（360s 超时 + 每次实际执行内部强制生成不可外部覆盖的唯一 `invocationId` 经 `client.request("tools/call", { name, arguments, _meta: { navisInvocationId, navisToolCallId } }, { signal, timeoutMs })` 透传并严格校验非空媒体 `data`/`mimeType` 的 `CallToolResult` 块 + HTTP POST 中止直连 Go `PropagateRequestCancellation: true` + `cancel-by-invocation` 兜底，R07）替代 `@ai-sdk/mcp` 直连 `/mcp`；保留 `HostToolBridge` `mcp_rpc` 注册内部宿主工具与外部 `mcpRuntimeWorker` 工具为 Pi `ToolDefinition`（注册时为每条外部工具保存稳定 `{ serverId, rawToolName }` 元数据，只读会话按 `${serverId}:${rawToolName}` 精确匹配白名单，不受服务显示名改名影响，绝不轻信 `readOnlyHint`，R03） |
| `workers/agent/contextCompactor.ts` | 373 | **Delete / Slim** | `workers/pi/navisCompactionExtension.ts` | ~110 | 删除手写 `pruneMessages`/`generateText` 压缩器；复用 Pi 原生 `compact()`，仅保留 `estimateTextTokens`（CJK 感知）与 `context` 钩子 70% 水位大工具输出软截断 |
| `workers/agent/transcriptStore.ts` | 259 | **Replace** | `workers/pi/legacySessionMigration.ts` | ~220 | 删除 `AgentTranscriptStore`（`agent-messages.jsonl` 由 Pi `SessionManager.open(<workspaceDir>/pi-session.jsonl)` 替代）；保留一次性老会话无损迁移器，**按 `approvalId` + `toolCallId` 完整对账历史审批**（保留拒绝原因；已批准但缺工具结果者显式标为「执行结果未知，禁止自动重试」；绝不重复回放或重执行） |
| `workers/agent/toolRiskPolicy.ts` | 840 | **Preserve + Patch** | `workers/pi/toolRiskPolicy.ts` | ~890 | **核心资产 98% 原样保留**（只读 Shell 词法分析器、敏感路径、`ask`/`auto`/`bypass`、`destructive` 禁 `allow_always`）；抽取共享 `normalizePolicyToolName()` 同时供 `evaluateToolRisk` 与 `approvalScope` 调用（修复 `WebFetch`/`webfetch` 大小写特判缺口），锁定 `webfetch` 仅允许默认端口（`80`/`443`）且按 **Origin（`scheme://host`）** 逐跳首次确认（R05）；增补 `find`/`read_pdf` 只读白名单及 Pi `edit` 参数提取 |
| `workers/agent/hostToolBridge.ts` | 253 | **Preserve + Patch** | `workers/pi/hostToolBridge.ts` | ~300 | 保留全部 `acquire_model_lease`/`mcp_rpc`/`vm_*` RPC 与 `subscribeVmProc`；**R01 补齐 `vmFsRead` 返回类型中的 `isDir: boolean` 与 `mtimeMs: number`（与 `apps/desktop/src/main/vmClient.ts:669` 对齐）**；新增 `acquire_mcp_lease`、`revoke_task_scope_leases`（按 `taskScope` 统一吊销初始/轮换/备用与部分签发租约，R21）与 `cancel_mcp_approval_by_invocation`（携 `taskScope` + `invocationId`，R07）RPC，为 `callMcpRpc` 增补 `AbortSignal` 取消通知转发 |
| `workers/agent/mcpModelOutput.ts` | 140 | **Refactor** | `workers/pi/mcpModelOutput.ts` | ~130 | 解除对 `ai` 的 `ToolResultPart` 类型依赖，改为返回 Pi `AgentToolResult` / `ToolResultEventResult` 形状，完整保留 6 类 K8s 工具分级 Token 预算与分页保护 |
| `workers/agent/backgroundTasks.ts` | 58 | **Preserve** | `workers/pi/backgroundTasks.ts` | ~60 | 完整保留后台 Bash 任务管理器（4 路并发上限、32 KiB 滚动日志、250ms 推送节流、独立 `AbortController`） |
| `workers/agent/vmKubectl.ts` | 46 | **Preserve** | `workers/pi/vmKubectl.ts` | ~46 | 完整保留 `navis-ensure-kubectl vX.Y.Z` 固定位置参数脚本与 SHA-256 校验逻辑 |
| `workers/agent/webFetch.ts` | 159 | **Refactor (Security Fix)** | `workers/pi/webFetch.ts` | ~210 | 保留无凭据 SSRF/DNS-rebinding 与默认端口（`80`/`443`，拒 `:8443`）防护，**新增每跳重定向前置 `authorizeHop` 回调（R05）**：跨源跳转在发出下一跳 HTTP 请求前必须取得 Origin 授权，拒绝时目标 Origin B 收到 0 请求 |
| `workers/agent/types.ts` | 203 | **Replace** | `workers/pi/types.ts` | ~160 | 解除 `ai` 的 `LanguageModel`/`ModelMessage`/`ToolSet` 类型导入，切换为 `@earendil-works/pi-*` 类型 |

### 2.2 外围模块（Workers / Main / IPC Contract / Renderer）映射表

| 文件路径 | 当前 LOC | 处置 | 预估 LOC 变化 | 关键变更要点 |
| :--- | ---: | :--- | ---: | :--- |
| `apps/desktop/src/workers/agentRuntimeWorker.ts` | 239 | **Refactor** | +55 | 入口启动时调用 `configureHttpDispatcher(360_000)`；改调 `NavisPiSessionHost`；新增 `queue_followup`/`dispatch_next_queued`/`reorder_queue`/`update_queued`/`promote_queued_to_steer`/`resume_queue`/`remove_queued`/`clear_queue`/`get_session_tree`/`navigate_branch`/`fork_session`/`get_context_snapshot` 消息分发 |
| `apps/desktop/src/workers/workerMessages.ts` | 289 | **Refactor** | +115 | 增补 `readOnlySession?: boolean`、`skillPaths?: string[]`、`compact_session.customInstructions?: string`、`regenerate_turn.{profileId?,model?,effort?}`、队列完整指令集（`queue_followup`/`dispatch_next_queued`/`reorder_queue`/`update_queued`/`promote_queued_to_steer`/`resume_queue`/`remove_queued`/`clear_queue`）、树分支指令与 `get_context_snapshot` 及对应响应消息；保留其余消息零破坏 |
| `apps/desktop/src/workers/mcpRuntimeWorker.ts` | 473 | **Refactor** | -40 | **保留独立 Utility Process 隔离与 Rust JobObject**；在 `handleMcpRpc` 增补 `notifications/cancelled` 取消支持（Phase 2 可选将底层 stdio/HTTP 传输切为 `@earendil-works/pi-mcp`） |
| `apps/desktop/src/workers/mcpToolPages.ts` | 37 | **Preserve** | 0 | 保持不变（或随 Phase 2 切 `pi-mcp` 后移除） |
| `apps/desktop/src/workers/transcriptSearchWorker.ts` | 98 | **Preserve** | 0 | 继续扫描 `<workspaceDir>/transcript.jsonl`，全文检索 100% 兼容 |
| `apps/desktop/src/workers/ptyHostWorker.ts` / `stallSamplerWorker.ts` | 292 | **Preserve** | 0 | 与 AI 内核解耦，零改动 |
| `apps/desktop/src/main/index.ts` | 534 | **Security Fix (Phase 0)** | +65 | `wrapUtilityProcess` 启动 `agentRuntimeWorker` 时**显式构建最小白名单 `env`** 传入 `utilityProcess.fork(fullPath, [], { serviceName, env })`（严禁继承宿主机 `process.env` 中的 API Key/云凭据/KUBECONFIG；**解析所有大小写变体代理 URL，凡含 `username`/`password` 或不可解析认证段一律剔除不传入 Worker**，带认证代理由宿主层独占处理，仅保留无认证代理与环回 `NO_PROXY`，R04） |
| `apps/desktop/src/main/opsDaemonClient.ts` | 2,290 | **Security & Parity Fix** | +115 | (1) `connectWebSocket()` 增补消费 Go `approval.decided` 事件并归一化映射至 `approval.resolved`（统一四终态 `approved`/`rejected`/`cancelled`/`timed_out` + `approvalId ↔ invocationId ↔ toolCallId` 关联）；(2) 新增 `registerSessionIdentity()` 调用非破坏身份登记端点 **`POST /api/sessions/identity`** 在签发任意租约前登记根会话 `{ id: workspaceSessionId, workspaceDir, readOnly }`（绝不调用覆写全列的 `POST /api/sessions` 冲掉标题/模型/Profile/权限/状态/挂载），`issueLease()` 与 `createMcpLease()` 双入口均传递 `{ sessionId (workspaceSessionId), taskScope, readOnly }`（R03）；(3) 新增 `cancelMcpApprovalByInvocation(taskScope, invocationId, reason)` 调用 Go 显式取消兜底端点 `POST /api/approvals/cancel-by-invocation`（R07） |
| `apps/desktop/src/main/coworkManager.ts` | 3,199 | **Refactor (Slim)** | -180 / +285 | (1) **R03 非破坏根会话身份登记与双租约入口 + R21 签发方部分失败回滚**：创建/启动会话及派发子任务前必须先调 `opsDaemonClient.registerSessionIdentity({ id: workspaceSessionId, workspaceDir, readOnly })` 经 Go **`POST /api/sessions/identity`** 登记身份列（保留已有会话的 `title`/`model`/`profile_id`/`permission_mode`/`status`/`mounts_json`，且根 `read_only` 严格由 Main 根记录决定）；签发初始/轮换/备用模型租约与 `/api/mcp-leases` 时按 `taskScope` 立即登记（`registerTaskLease(taskScope, token)`），**任一步分阶段失败立即由 Main（签发方）回滚吊销该 `taskScope` 已签发全部租约后再返回错误**，并对吊销失败入队 `pendingLeaseRevocations` 可追踪重试；无密本地模型亦须申请真实 `/api/mcp-leases` 令牌，临时只读子任务绝不改写父会话权限；(2) **`decideApproval`（原 L1646）严禁在转发 Channel B 决策前删除 `pendingApprovals`！** Channel B 在 Main IPC 边界单次运行 `normalizeChannelBDecisionAtIpcBoundary()`（兼容旧版 `allowAlways` 并对任何 `decision` vs `allowAlways` 矛盾载荷直接返回 `validation_error` 硬拒、剥离旧字段后仅透传单一规范字段 `decision`），仅接受含必填 `revision` + `confirmToken` + 显式判别 `action` 的决策，在 Worker 发出权威 `approval.resolved` 时移除、收到 `approval.updated` 时原位更新 `revision`/`confirmToken`/错误/重确认载荷；Channel A/C 继续硬拒 `updatedInput` 并按 `approvalId ↔ invocationId ↔ toolCallId` 幂等收敛所有终态（R06/R07）；(3) `startOrUpdateAgentSession` 改传 `skillPaths`、读取并透传 `session.json.activeLeafId`、维护按 `${serverId}:${rawToolName}` 键入的 `trustedReadOnlyExternalMcpTools`；(4) `regenerateTurn` 与 `editAndResend` 共用直接调用 Pi 1.10.0 `session.refreshContext()` 的启动前回滚契约（未启动失败绝不落盘祖先/`null` 或发 `session.tree.updated`，R10），`navigateBranch` 分离查看与编辑语义，`compactSession` 透传 `customInstructions?`，`forkSession` 独立创建目标工作区而不修改源会话；(5) 新增 `dispatchNextQueued` 握手通道与 `getContextSnapshot`、写入 `uploads/.context/<id>.json` |
| `services/ops-daemon/internal/policy/gate.go` & `store/store.go` & `api/server.go` | ~2,160 | **Go Security Pre-Fix (前置必做 + `npm run build:go`)** | +265 | **独立前置安全修复（早于 Phase 1 切换）**：(1) **R02**：查缓存前按可信集群/主机元数据判定 PROD 风险（**元信息查询失败时按 fail-closed 禁用自动授权 `allow_always`**），缓存键改为 `sessionID + ":" + targetScope(k8s:<clusterId>/ssh:<hostId>) + ":" + toolName`，PROD 变更禁读禁写且 `Decide()` 服务端硬拒 `allow_always`；(2) **R03**：新增专用非破坏身份登记端点 **`POST /api/sessions/identity`**（`handleRegisterSessionIdentity` → `s.store.RegisterSessionIdentity(ctx, id, workspaceDir, readOnly)`，`ON CONFLICT(id) DO UPDATE SET workspace_dir = excluded.workspace_dir, read_only = excluded.read_only, updated_at = excluded.updated_at`，严禁覆盖已有会话的 `title`/`model`/`profile_id`/`permission_mode`/`status`/`mounts_json`），`/api/leases` 与 `/api/mcp-leases`（`api/server.go:418`）签发前校验根会话已在 `store` 登记且 `WorkspaceDir` 非空，连同 `validMCPLeaseToken`（`api/server.go:114`）统一签发并返回完整 `LeaseClaims { WorkspaceSessionID, TaskScope, ReadOnly }`，临时只读租约不改写父会话权限，`gate.go` 按上下文可信 `readOnlySession` 对 `risk != RiskReadOnly` 立即硬拒（零执行、零审批卡）；(3) **R07**：按 `claims.TaskScope + ":" + invocationId` 索引等待器且**对重复活跃键立即返回 `ErrDuplicateInvocationID` 拒绝覆盖现有等待器**（绝不按易碰撞的 `sessionID:toolCallId`），原子 CAS 状态转移保护全路径 `approval.decided` 广播（用户决策、超时、`ctx.Done()` Stop 取消及新增显式取消端点 `POST /api/approvals/cancel-by-invocation` 校验 `claims.TaskScope` 匹配），并在 `api/server.go` 拒绝 `updatedInput`；修改后同步执行 `npm run build:go` |
| `services/ops-daemon/internal/mcp/server.go` & `k8s_tools.go` & `ssh_tools.go` & `gateway/gateway.go` | ~2,560 | **Go Security Pre-Fix (前置必做 + `npm run build:go`)** | +205 | **同步纳入前置 Go 修复**：(1) **R03**：`gateway.IssueLease` 与 `api/server.go` `mcpLeases` 统一存储 `LeaseClaims { WorkspaceSessionID, TaskScope, ReadOnly }`；**统一桥接 `SessionIDFromContext(ctx)`（`mcp/server.go:30`）至 `WorkspaceSessionIDFromContext(ctx)`**，保证 `ssh_tools_mutating.go:87` 及全部 Go MCP 工具始终读取同一可信根会话 ID（绝不拿到空串）；`mcp/server.go:137` 核验 `X-Navis-Session-Id` 头与租约 claims 一致（不一致立即返回 `403` / `ErrLeaseSessionMismatch`），`isRootSessionReadOnly(ctx, wsSessionID) (bool, error)` 与 `resolveWorkspace(ctx)` 严格 Fail-Closed（根记录缺失、Store 报错或 `WorkspaceDir` 为空立即拒绝，**严禁回退 `s.defaultWS` / `dataDir/sessions`**；无会话诊断模式独立隔离且禁止枚举 `dataDir/sessions`）；(2) **R07**：`mcp/server.go:98` 启用 `&sdk.StreamableHTTPOptions{ Stateless: true, JSONResponse: false, PropagateRequestCancellation: true }` 配合 `2026-07-28` 协议实现 HTTP POST 中止直接取消工具 `ctx`，并通过 `srv.AddReceivingMiddleware` 同时提取 `_meta.navisInvocationId`（每次执行内部唯一生成）与 `_meta.navisToolCallId`（模型消息关联）注入上下文；(3) **R02**：`k8s_tools.go` 补齐 `isProdK8sCluster()`（失败 fail-closed）与 `TargetScope: "k8s:" + in.ClusterID`、`IsProdTarget`（与 `ssh_tools.go` 对齐） |
| `apps/desktop/src/main/skillLoader.ts` | 216 | **Refactor** | -50 | **移除 `buildActiveSkillsPrompt()` 中的 `s.body.slice(0, 1200)` 截断逻辑**；新增 `getActiveSkillPaths(): string[]` 返回启用技能的 `SKILL.md` 绝对路径（兼顾开发态 `skills/` 与打包态 `process.resourcesPath/skills`）供 Pi `DefaultResourceLoader` 原生渐进加载；保留中文元数据与 `skills-state.json` 启停管理 |
| `apps/desktop/src/main/internalMcp/coworkSdkServer.ts` & `sdkMcpHost.ts` | 902 | **Preserve** | +15 | 保持 100% 进程内宿主工具业务处理器不变；仅在 `sdkMcpHost.ts` 支持传递可选 `AbortSignal` 以便取消挂起中的目录/提权审批 |
| `apps/desktop/src/main/modelPresets.ts` & `pathSecurity.ts` & `vmClient.ts` | 1,757 | **Preserve** | +25 | `modelPresets.ts` 保留 `acquireLeasedModelEndpoint` 与 `resolveSubagentRoute`，增加可选 `readOnly?: boolean`（R03）与 `fallbackProfileIds?: string[]` 透传 |
| `packages/ipc-contract/src/events.ts` / `schemas.ts` / `api.ts` / `channels.ts` | 2,040 | **Refactor (Additive)** | +245 | 仅做向后兼容增量扩展：`CreateSessionRequest.readOnlySession?`、`CoworkSession.{readOnlySession?,activeLeafId?}`、`PendingApprovalSchema.{revision?,confirmToken?,invocationId?,validationError?,expiresAt?,timeoutMs?,editableInput?,isProdTarget?,requiresReconfirmation?,originalInput?}`（Channel B 必填 `revision` + `confirmToken`）、`DecideApprovalRequest`（Channel B 升级为按 `action` 区分的严格判别联合，必填 `revision` + `confirmToken` + 显式 `action`）、`UploadedFileSchema.{pageCount?,pdfStatus?,pdfError?}`、`RegenerateTurnRequest.{profileId?,model?,effort?}`、`CompactSessionRequest.customInstructions?`、`DiagnosticContextAttachment`、`ContextSnapshot`、`cowork.getContextSnapshot`、`cowork.dispatchNextQueued`、树分支与结构化队列通道（含 `QueuedMessageItem.status`）、**7 种增量 `CoworkEvent`**（含 `approval.updated`、`turnId?`、`turn.done.{status?,error?}` 及统一四终态 `approved`/`rejected`/`cancelled`/`timed_out`）、`subagent.started.provider?`/`subagent.done.costUsd?`、`engine` 默认值改为 `"pi"` |
| `apps/desktop/src/renderer/src/lib/chat/sessionChatRegistry.ts` | 227 | **Refactor** | -30 | 从 RAM-only `branchStore` 切换为以 Main/Worker 返回的持久化 `SessionTreeSnapshot` 与 `activeLeafId` 为数据源（重启后分支导航器仍完整可用） |
| `apps/desktop/src/renderer/src/store/useAppStore.ts` | 2,135 | **Patch (R06)** | +45 | **`decideApproval`（原 L1712）停止对 Channel B 审批卡执行乐观移除**：仅标记本地提交态，收到 `approval.updated` 时原位刷新 `revision`/内联校验错误/二次确认态，**仅在收到权威 `approval.resolved` 时才移除 Channel B 卡片并收敛时间线状态** |
| `apps/desktop/src/renderer/src/lib/chat/electronIpcChatTransport.ts` | 590 | **Preserve + Patch** | +65 | 保持 `@ai-sdk/react` `ChatTransport` 核心不变；按 `turnId` 严格过滤事件流，收到 `turn.done`（含预启动失败/取消的 `status: "failed" \| "cancelled"`）幂等关闭当前订阅；若存在未暂停 Follow-Up，于下轮订阅挂载就绪时发 `cowork.dispatchNextQueued` 握手（零丢首段/零混轮）；监听 `tool.delta`/`skill.activated`/`approval.updated`/`approval.resolved`/`queue.updated`/`session.tree.updated`/`compaction.status` |
| `apps/desktop/src/renderer/src/lib/modelConfig.ts` | 1,012 | **Patch** | +20 | `formatToolAction` 增补 `find`、`ls`、`read_pdf` 中文语义标签，确保 `TurnStatus` 3 层工作组零回归 |
| `apps/desktop/electron.vite.config.ts` & `electron-builder.yml` | 167 | **Patch** | +25 | 配置 `@earendil-works/pi-*` 外部化与精细化 `asarUnpack`（`**/node_modules/@silvia-odwyer/photon-node/**` + `image-resize-worker.js`，Phase 0–3 不解包 `quickjs-wasi`） |
| `docs/adr/0004-pi-agent-runtime.md` & `CODING_STANDARDS.md` | — / 33 | **Governance (Phase 0 收尾 / Phase 1 切入前)** | +90 / +15 | **R18 前置治理**：正式切换 Worker 前完成 `ADR-0004` 决策（明确保留 Renderer 边界、旧引擎回退条件、迁移与撤回策略）并同步更新 `CODING_STANDARDS.md` 第 28–32 行与 `npm run check` 静态检查规则；Phase 4 归档最终验证结论 |

### 2.3 LOC 影响汇总与目标目录结构

- **`workers/agent/*` → `workers/pi/*`**：**7,113 LOC → ~5,300 LOC**（净减少约 **1,810 LOC**，下降 **25.5%**；其中最脆弱的状态机/审批重入/手写压缩/双文件重写代码被 Pi 原生原语彻底替换）。
- **目标 `apps/desktop/src/workers/pi/` 目录布局**：

```text
apps/desktop/src/workers/pi/
├── types.ts                     # Pi 会话状态与宿主桥接契约（零 ai/@ai-sdk 导入）
├── hostToolBridge.ts            # Worker <-> Main 异步 RPC 桥（acquire_model_lease / mcp_rpc / vm_*）
├── toolRiskPolicy.ts            # 引擎无关安全风控与只读 Shell 词法分析器（核心资产复用）
├── executionCore.ts             # 路径规范化、hideGlobs、敏感环境剥离、ExecutionAccessError
├── localOperations.ts           # Local 模式 Pi Operations（@navis/native safe_fs + JobObject）
├── vmOperations.ts              # VM 模式 Pi Operations（vmproto -> guestd -> fsguard + Windows 路径脱敏）
├── backgroundTasks.ts           # 后台 Bash 任务管理器（并发 4 / 32 KiB 环形缓冲）
├── vmKubectl.ts                 # navis-ensure-kubectl SHA-256 固定位置参数脚本
├── webFetch.ts                  # 无凭据防 SSRF/DNS-rebinding 公网抓页
├── readPdfTool.ts               # uploads/ PDF 元数据、文本提取与分页光栅化工具
├── navisToolsFactory.ts         # 装配内置 Pi 工具 + 定制 grep/bash/webfetch/read_pdf/ask_user/task/stop_task
├── piModelBridge.ts             # ModelRuntime + NavisLeaseCredentialStore + 4 协议与跨协议虚拟路由
├── thinkTagStream.ts            # 本地 Ollama/vLLM <think>...</think> 流式思考拆分包装器
├── navisApprovalExtension.ts    # 三通道无重复 HITL 扩展（tool_call 拦截 + 原地 event.input 覆写）
├── approvalWaiter.ts            # 审批与 ask_user 对话挂起队列（AbortSignal 感知）
├── piMcpBridge.ts               # @earendil-works/pi-mcp 直连 /mcp (360s) + RPC 聚合内部/外部 MCP
├── mcpModelOutput.ts            # K8s/SSH/外部 MCP 分级 Token 预算裁剪与分页保护
├── navisCompactionExtension.ts  # 70% 工具输出软裁剪 + CJK Token 估算 + Pi compaction 挂钩
├── piSubagentOrchestrator.ts    # 轻量 child createAgentSession 跨供应商角色子 Agent 编排
├── legacySessionMigration.ts    # agent-messages.jsonl / timeline -> pi-session.jsonl v3 迁移器
├── piEventBridge.ts             # AgentSessionEvent -> CoworkEvent (18+7) 无损映射 + turnId 隔离 + denied 态保护
└── piSessionHost.ts             # 单会话 Pi AgentSession 生命周期控制器（prompt/steer/followUp/tree/compact）
```

---

## 3. 可插拔执行后端设计（`VmOperations` & `LocalOperations`）

### 3.1 Pi 1.10.0 工具 Operations 实测边界与三大工程陷阱

直接核验 `@earendil-works/pi-coding-agent@1.10.0` `dist/core/tools/*.d.ts` 与 `dist/utils/paths.js` 后，发现三个必须在架构期正面解决的硬边界：

1. **陷阱 A：Windows 宿主机下 `resolveToCwd()` 会污染 Linux VM 路径 `/sessions/<id>/...`**
   - Pi `createReadToolDefinition` / `createWriteToolDefinition` / `createEditToolDefinition` / `createLsToolDefinition` / `createFindToolDefinition` 在调用 `operations.*(absolutePath)` 之前，均通过 `resolveToCwd(filePath, cwd)` → `node:path.resolve()` 解析路径。
   - 在 Windows（`process.platform === "win32"`）上，`path.resolve("/sessions/sess-1/outputs/a.md")` 会被 Node.js 自动改写为 **`E:\sessions\sess-1\outputs\a.md`**（拼上当前盘符并把 `/` 变为 `\`）！
   - **架构根治**：
     1. 为全部 VM 模式工具附加 `prepareArguments` 前置校验（在 `resolveToCwd` 之前运行！）：明确拒绝任何原始 Windows 盘符路径（`/^[a-zA-Z]:[\\/]/`）或 UNC 路径（`^\\\\`），杜绝模型探测宿主机路径；
     2. 在 `VmOperations` 内部通过 `normalizeVmOperationPath(rawPath, sessionRoot)` 将 `node:path.resolve()` 在 Windows 上产生的盘符前缀 `^[A-Za-z]:[\\/]sessions[\\/]` 精确还原为 POSIX `/sessions/`，并再次执行 `/sessions/<sessionId>` 根目录锁定、`/run/navis/9p` 与 `/mnt/host` 硬拒、以及 `hideGlobs` 过滤。
2. **陷阱 B：Pi `GrepOperations` 不委派内容搜索，默认直跑宿主机本地 `rg`**
   - Pi 1.10.0 `core/tools/grep.d.ts` 源码明确声明：
     > *"The search itself always runs the local ripgrep; to search a remote system, override the tool's execute()."*
   - 若直接复用 Pi 默认 `createGrepToolDefinition`，在 **VM 模式** 下会因访问不到 Linux Micro-VM 内的 `/sessions/<id>/` 而直接报错；在 **Local 模式** 下，裸 `rg` 子进程会绕过 `@navis/native` `safe_fs` 符号链接重解析点检查以及 `hideGlobs` 动态屏蔽规则！
   - **架构根治**：**无论 Local 还是 VM 模式，均不采用 `GrepOperations`，而是用 `defineTool({ name: "grep", ... })` 覆写 `execute()`**，保持与 Pi 1.10.0 完全一致的入参 Schema（`pattern`、`path?`、`glob?`、`ignoreCase?`、`literal?`、`context?`、`limit?`）和截断输出格式（`truncateHead`），底层直调 `LocalExecutionCore.grep()`（`safe_fs` 遍历 + `hideGlobs`）或 `VmExecutionCore.grep()`（经 `vmExec("rg", ...)` 或 `grep -rnE` 在 VM 内通过 `fsguard` FUSE 检索）。
3. **陷阱 C：Pi 内置 `bash` Schema 缺少 `cwd` 与 `run_in_background`，且 `timeout` 单位为秒**
   - Pi 1.10.0 `bashSchema` 仅含 `{ command: string, timeout?: number }`（秒），不含 Navis 依赖的 `cwd?`、`run_in_background?`、`timeout_ms?`（兼容别名），也不包含 Navis 的 `controlledWebCommand`（本地受控下载保护）与 `navis-ensure-kubectl vX.Y.Z` 位置参数防注入路由。
   - **架构根治**：实现 `createNavisBashToolDefinition(ctx)`（工具名 `"bash"`）：
     - Schema 同时支持 `{ command, cwd?, timeout?, timeout_ms?, run_in_background? }`（优先取 `timeout` 秒，兼容 `timeout_ms` 毫秒，上限硬锁 300 秒）；
     - 执行流先检查 `navis-ensure-kubectl` 合法性与 `readOnlyOnly` 只读校验 → 再检查 `controlledWebCommand`（绝不将自动放行的网络命令交给真实 Shell）→ 再分支 `run_in_background: true` 交给 `BackgroundTasks.start()`（独立 `AbortController`、最大 4 路并发、禁止在子 Agent/只读模式/kubectl 安装中使用）→ 前台执行统一委派给 `LocalBashOperations` 或 `VmBashOperations`，并复用 Pi 的 `truncateTail` 尾截断与实时 `onUpdate` 流式输出推送！

### 3.2 统一后端接口与 Pi Operations 精准映射（TypeScript 蓝图）

```ts
// apps/desktop/src/workers/pi/types.ts
import type {
  BashOperations,
  EditOperations,
  FindOperations,
  LsOperations,
  ReadOperations,
  WriteOperations,
} from "@earendil-works/pi-coding-agent";
import type { ExecutionMode, FolderMount } from "@navis/ipc-contract";

export interface NavisGrepParams {
  pattern: string;
  path?: string;
  glob?: string;
  ignoreCase?: boolean;
  literal?: boolean;
  context?: number;
  limit?: number;
  signal?: AbortSignal;
}

export interface NavisGrepResult {
  matches: Array<{ path: string; line: number; text: string; isContext?: boolean }>;
  matchLimitReached: boolean;
}

/**
 * 统一封装 Local 与 VM 双模式对 Pi 1.10.0 全部文件与 Shell 操作的映射。
 * 任何挂载变更（ro/rw/rwd/off 或 hideGlobs）实时生效，无需重建 AgentSession。
 */
export interface NavisOperationsBundle {
  readonly mode: ExecutionMode;
  readonly rootDir: string; // Local: 规范化宿主机 workspaceDir；VM: `/sessions/${sessionId}`
  updateMounts(mounts: FolderMount[], hideGlobs: string[]): void;

  /** 直接注入 Pi createRead/Write/Edit/Ls/Find/BashToolDefinition */
  readonly readOps: ReadOperations;
  readonly writeOps: WriteOperations;
  readonly editOps: EditOperations;
  readonly lsOps: LsOperations;
  readonly findOps: FindOperations;
  readonly bashOps: BashOperations;

  /** 自定义 grep 工具 execute() 与后台任务执行入口 */
  grep(params: NavisGrepParams): Promise<NavisGrepResult>;
  execBackgroundBash(opts: {
    command: string;
    cwd?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    onOutputChunk?: (stream: "stdout" | "stderr", chunk: string) => void;
  }): Promise<{ exitCode: number; timedOut: boolean; durationMs: number }>;

  /** 前置路径安全校验（供 prepareArguments 在 resolveToCwd 之前拦截宿主机路径泄漏） */
  validateRawInputPath(rawPath: string): void;
}
```

### 3.3 `VmOperations` 实现细节（100% 经 `vmproto` → `guestd` → `fsguard`，永不直写宿主机盘）

| Pi Operations 接口 | 方法签名 | `VmOperations` 底层路由与安全护栏 |
| :--- | :--- | :--- |
| **`ReadOperations`** | `access(absPath)` | `normalizeVmOperationPath()` → 校验 `/sessions/<id>`、拒 `/run/navis/9p` & `/mnt/host`、校验 `hideGlobs` → `bridge.vmFsRead(sid, { path, maxBytes: 1 })`（或 `vmExec("test", ["-r", vmPath])`），透传 `ExecutionAccessError("PATH_BLOCKED"\|"HIDDEN_PATH"\|"EACCES")` |
| | `readFile(absPath)` | 通过内部 `readVmFileWithMeta(vmPath, VM_MAX_FS_READ_BYTES)` 调用 `bridge.vmFsRead(sid, { path: vmPath, maxBytes: 8 * 1024 * 1024 })`（**与 `services/guestd/internal/daemon/fs_ops.go:24` `maxFSReadBytes = 8 MiB` 精确对齐**，并透传 `truncated`、`sizeBytes` 元数据）；若 `encoding === "base64"` 则 `Buffer.from(content, "base64")`（保留原始图片/二进制字节流，使 Pi 原生 `read` 可读取 VM 内图片并经 `detectImageMimeType` 返回 `ImageContent`），否则 `Buffer.from(content, "utf8")`；供只读 `read` 工具展示时如 `truncated === true` 保留截断提示而不破坏原文件 |
| | `detectImageMimeType(absPath)` | 仅读取前 16 字节魔数（`vmFsRead({ maxBytes: 16 })`）识别 PNG/JPEG/GIF/WebP，不拉取大文件 |
| | `createReadStream` | 省略（由 `readFile` 加载受 `guestd` 8 MiB 上限保护的受控缓冲区，保持 `guestd` 协议不变） |
| **`WriteOperations`** | `mkdir(dir)` | `resolveVmPath(dir, "write")` → 检查 `uploads/` 只读拦截（`EROFS`）与 `evaluateMountMode(mount, "write")` → `bridge.vmExec(sid, { command: "mkdir", args: ["-p", "--", vmDir], cwd: rootDir })`（使用 `args` 数组零 Shell 注入） |
| | `writeFile(absPath, content)` | `resolveVmPath(absPath, "write")` → `bridge.vmFsWrite(sid, { path: vmPath, content, createDirs: true, allowOverwrite: true })` → 捕获 `vmproto` 错误码 `-32022`（`EROFS`）、`-32021`（`EACCES` 禁删/禁覆写 → `requiresUpgradeRwd: true`，附带 `mcp__cowork__allow_cowork_file_delete` 引导提示）、`-32023`（`PATH_BLOCKED`） |
| **`EditOperations`** | `access` / `readFile` / `writeFile` | **【R01 数据完整性硬不变量，严禁直接复用忽略 `truncated` 的 `readOps.readFile`】**<br>1. `access` 校验 `resolveVmPath(absPath, "write")`（在读取与计算 Diff 前即阻断 `ro` 挂载与 `uploads/` 编辑）；<br>2. **`editOps.readFile(absPath)` 独立包装 `readVmFileWithMeta()`**：当 `guestd` 返回 `truncated === true` 或 `sizeBytes > VM_MAX_FS_READ_BYTES`（8 MiB）时，**立即抛出明确错误阻断编辑与写回**，绝不将截断缓冲区交给 Pi `edit.js` 计算新全文、绝不触发 `guestd` `O_TRUNC` 覆写导致文件尾部数据永久丢失！<br>3. **`services/guestd` 保持零改动**（按锁定决策 R01，分块读写延后至有明确 >8 MiB VM 编辑需求时再评估） |
| **`LsOperations`** | `exists` / `stat` / `readdir` | 经 `bridge.vmExec(sid, { command: "ls", args: ["-1Ap", "--", vmPath], cwd: rootDir })` 获取目录项并按 `hideGlobs` 与内部会话文件白名单过滤（`stat` 通过尾部 `/` 判断目录，`exists` 通过 `vmFsRead` 或 `test -e`） |
| **`FindOperations`** | `exists` / `glob(pattern, cwd, opts)` | 经 `bridge.vmExec(sid, { command: "find", args: [".", "-maxdepth", "12", "-not", "-path", "*/.git/*", "-not", "-path", "*/node_modules/*", "-type", "f"], cwd: vmCwd, timeoutMs: 15_000 })`，在 Worker 侧执行 `matchesHideGlobs`、`opts.ignore` 与 `globToRegExp` 过滤，严格保证 `hidefs` 与 `hideGlobs` 双重一致 |
| **`BashOperations`** | `exec(command, cwd, opts)` | 1. 解析 `vmCwd = resolveVmPath(cwd, "read")`；<br>2. 若匹配 `kubectlSetupCommand`（`/^navis-ensure-kubectl (v\d+\.\d+\.\d+)$/`），以位置参数 `["-c", ensureKubectlScript, "navis-ensure-kubectl", version, rootDir]` 调用 `vmExec`（**绝不将模型输入拼接到脚本源码**），超时默认 200s；<br>3. 常规命令：优先使用 `bridge.vmSpawn` + `bridge.subscribeVmProc` 实现**真正实时流式 `onData(Buffer)` 回调**，超时或 `opts.signal` 中断时调用 `bridge.vmKill(sid, processId, "SIGKILL")` 查杀 Linux 整个进程组 `-pgid`！（对比旧版 `vmExec` 需等命令结束才吐全量 stdout，体验质变；短命令/兼容场景可配置回落 `vmExec`） |

> **关键设计升级**：旧版 `VmExecutionBackend.execBash` 前台命令使用阻塞式 `vmExec`，导致 `npm test` / `kubectl logs` 等长命令在前台无实时输出且 `AbortSignal` 仅断开前端等待而不通知 Guest 杀进程。切换至 Pi `BashOperations.exec({ onData, signal })` 后，**前台与后台 VM Shell 统一使用 `vmSpawn` + `subscribeVmProc` + `vmKill(-pgid)`**，既为 Pi `tool_execution_update` 提供真正的逐行实时终端流，又确保用户点击 Stop 时 Linux Guest 进程树立即被内核回收！

#### R01 专项护栏：`VmOperations` 8 MiB 截断检测与写回硬拒绝（TypeScript 蓝图）

`services/guestd/internal/daemon/fs_ops.go`（L24、L305–307、L363–369）将单次 `fsRead` 硬封顶为 `maxFSReadBytes = 8 * 1024 * 1024`（8 MiB）并在超出时返回 `truncated: true`，而 `handleFSWrite`（L449–452）在允许覆写时以 `O_TRUNC` 截断重写目标文件；同时 Pi `edit.js:114–127` 基于 `EditOperations.readFile()` 返回的全文计算替换结果再调用 `writeFile()`。为在不改动 `guestd` 的前提下 100% 杜绝文件尾部静默截断，须先将 **`HostToolBridge.vmFsRead` 返回类型补齐 `isDir: boolean` 与 `mtimeMs: number`**（`apps/desktop/src/main/vmClient.ts:665–672` 已完整返回这两个字段，仅旧版 `apps/desktop/src/workers/agent/hostToolBridge.ts:164–174` 类型声明漏标），并强制在 **`VmOperations` 中拆分 `readOps.readFile` 与 `editOps.readFile`**：

```ts
// apps/desktop/src/workers/pi/hostToolBridge.ts (R01 类型补齐，与 main/vmClient.ts:669 严格一致)
export interface VmFsReadRpcResult {
  content: string;
  encoding: string;
  sizeBytes: number;
  truncated: boolean;
  isDir: boolean;
  mtimeMs: number;
}
// vmFsRead(sessionId: string, params: { path: string; offset?: number; maxBytes?: number }): Promise<VmFsReadRpcResult>

// apps/desktop/src/workers/pi/vmOperations.ts
export const VM_MAX_FS_READ_BYTES = 8 * 1024 * 1024; // 与 guestd fs_ops.go maxFSReadBytes 严格一致

export interface VmReadFileMeta {
  buffer: Buffer;
  truncated: boolean;
  sizeBytes: number;
  mtimeMs: number;
}

export class VmTruncatedEditError extends Error {
  readonly code = "VM_EDIT_TRUNCATED_READ";
  constructor(vmPath: string, sizeBytes: number) {
    super(
      `拒绝编辑 ${vmPath}：文件大小 (${sizeBytes} 字节) 超过 VM 单次读取上限 (${VM_MAX_FS_READ_BYTES} 字节 / 8 MiB)，` +
      `guestd 返回了截断内容；为防止写回时丢失文件尾部数据，已中止本次 edit 且原文件未被修改。`,
    );
    this.name = "VmTruncatedEditError";
  }
}

async function readVmFileWithMeta(
  bridge: HostToolBridge,
  sessionId: string,
  vmPath: string,
): Promise<VmReadFileMeta> {
  const res = await bridge.vmFsRead(sessionId, {
    path: vmPath,
    maxBytes: VM_MAX_FS_READ_BYTES,
  });
  if (res.isDir) {
    throw new Error(`EISDIR: ${vmPath} is a directory`);
  }
  const buffer =
    res.encoding === "base64"
      ? Buffer.from(res.content, "base64")
      : Buffer.from(res.content, "utf8");
  return {
    buffer,
    truncated: Boolean(res.truncated),
    sizeBytes: res.sizeBytes,
    mtimeMs: res.mtimeMs,
  };
}

// 1. ReadOperations：只读展示，不写回
const readOps: ReadOperations = {
  access: async (absPath) => { /* normalizeVmOperationPath + 路径/hideGlobs/可读性校验 */ },
  readFile: async (absPath) => {
    const vmPath = resolveVmPath(absPath, "read");
    const { buffer } = await readVmFileWithMeta(bridge, sessionId, vmPath);
    return buffer;
  },
  detectImageMimeType: async (absPath) => { /* vmFsRead maxBytes=16 魔数探测 */ },
};

// 2. EditOperations：编辑前强制断言读取完整，截断即硬拒（零 O_TRUNC 写回）
const editOps: EditOperations = {
  access: async (absPath) => {
    resolveVmPath(absPath, "write"); // 预先阻断 ro 挂载与 uploads/
    await readOps.access(absPath);
  },
  readFile: async (absPath) => {
    const vmPath = resolveVmPath(absPath, "write");
    const { buffer, truncated, sizeBytes } = await readVmFileWithMeta(bridge, sessionId, vmPath);
    if (truncated || sizeBytes > VM_MAX_FS_READ_BYTES) {
      throw new VmTruncatedEditError(vmPath, sizeBytes);
    }
    return buffer;
  },
  writeFile: async (absPath, content) => writeOps.writeFile(absPath, content),
};
```

- **Local 模式对称保障**：`LocalOperations.editOps.readFile` 调用 Rust `native.readSafeFile(matchedRoot, relPath, 10 * 1024 * 1024)`，当文件超过上限时由原生侧直接报错而非返回截断字节，同样禁止截断内容流入 `editOps.writeFile`。
- **强制回归测试矩阵（R01 验收）**：在 VM 可覆写目录构造 3 组含唯一尾部哨兵标记（如 `__NAVIS_EOF_SENTINEL_<uuid>__`）的文件，仅修改第 1 行：
  1. **`< 8 MiB`**（如 7.5 MiB）：编辑成功，除首行预期改动外其余全部字节（含尾部哨兵）逐字节完全一致；
  2. **`= 8 MiB`**（精确 `8,388,608` 字节，尾部哨兵紧贴末尾）：`guestd` 返回 `truncated: false`，编辑成功且其余字节逐字节一致；
  3. **`9 MiB`**（`9,437,184` 字节）：`guestd` 返回 `truncated: true`，`editOps.readFile` 立即抛出 `VmTruncatedEditError`，`vmFsWrite` 调用次数严格为 `0`，原文件 SHA-256 哈希 100% 不变。

### 3.4 `LocalOperations` 实现细节（`@navis/native` `safe_fs` + Job Object + `hideGlobs`）

| Pi Operations 接口 | `LocalOperations` 安全实现要点 |
| :--- | :--- |
| **路径解析与分区隔离** | 完整复用 `LocalExecutionBackend.resolveLocalPath(targetPath, op)`：优先经 `SessionPathTranslator` 支持 `/sessions/<id>/...` 映射，按 `uploads/`（强制只读 `EROFS`）→ `outputs/`（读写删）→ 授权 `mounts[]`（`evaluateMountMode`）→ `workspaceDir`（拦截修改 `session.json` / `transcript.jsonl` / `agent-messages.jsonl` / **`pi-session.jsonl`**）顺序通过 Rust `native.validatePathWithinRoot`（Windows `FILE_FLAG_OPEN_REPARSE_POINT` + `GetFinalPathNameByHandleW` / Unix `O_NOFOLLOW`）防符号链接与 `..` 逃逸，随后强制校验 `matchesHideGlobs`。 |
| **`ReadOperations`** | `readFile` 通过 `native.readSafeFile(matchedRoot, relPath, 10 * 1024 * 1024)` 返回原始 `Buffer`（支持图片与文本）；`createReadStream` 对大文本文件在 `validatePathWithinRoot` 校验通过后按 64 KiB 分块流式读取并响应 `signal.aborted`。 |
| **`WriteOperations` & `EditOperations`** | `mkdir` 对逐层目标先做 `resolveLocalPath(dir, "write")` 再 `fs.mkdirSync(..., { recursive: true })`；`writeFile` 全部走 Rust `native.writeSafeFile(matchedRoot, relPath, Buffer.from(content, "utf8"), true)`，句柄级防写入期重解析点替换攻击（TOCTOU）。 |
| **`LsOperations` & `FindOperations` & 自定义 `grep`** | 遍历每个子项前均执行 `tryValidateInRoot(base.matchedRoot, fullPath)` 跳过逃逸符号链接、过滤 `matchesHideGlobs` 与内部元数据文件（含 `pi-session.jsonl` 与 `.navis-cache/`），文件读取走 `native.readSafeFile`。 |
| **`BashOperations`** | 1. 继承 `resolveWindowsShell()`（Git Bash 优先，无则降级 `powershell.exe -NoProfile -NonInteractive -Command`）与 `sanitizeChildProcessEnv()`（剥离全部 `*_API_KEY`、`*_AUTH_TOKEN`、`NAVIS_*_TOKEN` 等敏感环境变量，**同时设置 `exposeSessionEnvironment: false` 防止 Pi 注入多余环境信息**）；<br>2. 子进程 `spawn` 后立即调用 `native.createProcessJob(child.pid, true)` 绑定 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）；<br>3. 超时或 `signal.abort` 时执行 `native.terminateProcessJob(jobId, 1)`（Unix 使用 `process.kill(-child.pid, "SIGKILL")`），进程关闭后 `native.closeProcessJob(jobId)` 释放句柄。 |

> **结构化诊断快照目录（`uploads/.context/<id>.json`）可读性保证**：当用户从 K8s / SSH 工作区触发「AI 诊断」交接（`DiagnosticContextAttachment`）时，Main 将脱敏后的结构化诊断 JSON 写入 `<workspaceDir>/uploads/.context/<id>.json`（VM 路径为 `/sessions/<id>/uploads/.context/<id>.json`）。`LocalOperations` 与 `VmOperations` 均须明确保证：① `uploads/.context/*.json` 位于只读 `uploads/` 分区内，**允许 `read` / `grep` 正常读取**，且**不受 `DEFAULT_HIDE_GLOBS`（默认 6 条：`.env`、`.env.*`、`*.pem`、`*.key`、`.ssh/**`、`.aws/**`）或通用点目录过滤规则拦截**；② 任何对 `uploads/.context/**` 的写入、修改或删除请求均与普通上传文件一致，强制返回只读错误 `EROFS`。

### 3.5 工具命名规范与兼容矩阵

| Pi 工具名 | 原 Navis 工具名 | 来源层 | 只读子 Agent / Cron 暴露 | 前端 `formatToolAction` 兼容 |
| :--- | :--- | :--- | :--- | :--- |
| `read` | `Read` | 层一（Pi 内置 + `ReadOperations`） | 允许（禁敏感路径） | 已兼容（`clean.toLowerCase()`） |
| `write` | `Write` | 层一（Pi 内置 + `WriteOperations`） | **物理剔除** | 已兼容 |
| `edit` | `Edit` | 层一（Pi 内置 + `EditOperations`） | **物理剔除** | 已兼容（新增 `edits[]` Diff 渲染支持） |
| `ls` | —（新增） | 层一（Pi 内置 + `LsOperations`） | 允许（禁敏感路径） | 增补 `case "ls":` |
| `find` | `Glob` | 层一（Pi 内置 + `FindOperations`） | 允许（禁敏感路径） | 增补 `case "find":` |
| `grep` | `Grep` | 层一（自定义覆写 `execute()`） | 允许（禁敏感路径） | 已兼容 |
| `bash` | `Bash` | 层一（定制包装 `BashOperations` + `BackgroundTasks`） | 允许，但硬锁 `isSafeReadOnlyBashCommand` + 禁后台/禁下载 | 已兼容 |
| `webfetch` | `WebFetch` | 层一（自定义，复用 `webFetch.ts`；`toolRiskPolicy.ts` 经共享 `normalizePolicyToolName` 归一化，仅默认端口 `80`/`443` 且按 Origin 逐跳确认，R05） | 允许（按 Origin 策略，跨源未授权跳转硬拒零请求） | 已兼容 |
| `read_pdf` | —（新增） | 层一（自定义，本地 PDF 文本/分页图像） | 允许（禁敏感路径） | 增补 `case "read_pdf":` |
| `ask_user` | `ask_user` | 层一（自定义，主会话专属） | **物理剔除** | 已兼容 |
| `task` / `stop_task` | `Task` / `stop_task` | 层一（自定义，主会话专属） | **物理剔除**（子 Agent 深度硬锁 1） | 已兼容 |
| `mcp__cowork__*` / `mcp__scheduled-tasks__*` / `mcp__skills__*` | 同左 | 层二（Main `internalMcp` 经 `mcp_rpc`） | 仅保留 Navis 内部只读白名单子集 | 已兼容 |
| `mcp__navis__*`（33 工具） | 同左 | 层三（`@earendil-works/pi-mcp` 直连 `/mcp`） | 客户端按只读子集筛选 + **Go `ApprovalGate` 绑定可信只读 Lease 按最终参数展开风险硬拒**（R03） | 已兼容 |
| `mcp__<external>__*` | 同左 | 层三（`mcpRuntimeWorker` 经 `mcp_rpc`） | **默认全部拒绝**；仅暴露显式配置于 `trustedReadOnlyExternalMcpTools` 可信白名单的工具，**不轻信第三方自报 `readOnlyHint`**（R03） | 已兼容 |

---

## 4. 四协议 LLM 与零凭据 Lease Token 集成（`ModelRuntime` & `@earendil-works/pi-ai`）

### 4.1 双轨四协议到 `@earendil-works/pi-ai@1.10.0` 的精确映射

Navis 的模型抽象保持 **双轨（`api-key` / `external-gateway`）× 四原生协议（`anthropic` / `openai-responses` / `openai-chat` / `google`）** 不变。在 Pi Worker 内部，所有配置由 `piModelBridge.ts` 转换为 `@earendil-works/pi-ai@1.10.0` 的 `Model<KnownApi>`，并将 `model.baseUrl` 统一指向 `ops-daemon` 本地代理（无密本地 Ollama/vLLM 除外）：

| Navis `ModelProtocol` | Pi `KnownApi` | 构造后 `model.baseUrl` | Pi 客户端发送的鉴权头 | `ops-daemon /proxy/<profileId>` 处理验证 |
| :--- | :--- | :--- | :--- | :--- |
| **`anthropic`** | `"anthropic-messages"` | `stripTrailingSlash(proxyBaseUrl)`（如 `http://127.0.0.1:<port>/proxy/<profileId>`；`@anthropic-ai/sdk` 自动追加 `/v1/messages`，`ops-daemon` `joinUpstreamPath` 自动去重版本段并兼容国产 `/v4`） | 仅 `x-api-key: <leaseToken>`（经核验 `anthropic-messages.js:948`，普通 64 位十六进制 Lease Token 绝不触发 `isOAuthToken`，`authToken: null`，永不双传） | `extractLeaseToken` 提取 `x-api-key` → 校验 Lease → 剥离后按 `prof.AuthHeader` 注入真实 `x-api-key` 或 `Bearer`；非官方 Anthropic 端点保留 `compat_anthropic.go` 防御性 Schema 归一化 |
| **`openai-responses`** | `"openai-responses"` | `stripTrailingSlash(proxyBaseUrl)`（`openai` SDK 追加 `/responses`，`ops-daemon` 补 `/v1/responses` 或与上游版本段合并） | `Authorization: Bearer <leaseToken>` | `extractLeaseToken` 提取 Bearer → 替换真实上游 Key；`pi-ai` 原生发送 `store: false`、`include: ["reasoning.encrypted_content"]` 与 `prompt_cache_key: sessionId` |
| **`openai-chat`** | `"openai-completions"` | `stripTrailingSlash(proxyBaseUrl)`（本地无密 Ollama/vLLM 模型代理直接指向如 `http://127.0.0.1:11434/v1`，模型侧允许使用哨兵 `"navis-local-no-key"`；**R03 硬不变量：该哨兵绝不可用于 `/mcp`，无密模型访问 `/mcp` 仍必须经 `POST /api/mcp-leases` 申请真实 256-bit 租约令牌**） | `Authorization: Bearer <leaseToken>` | `extractLeaseToken` 提取 Bearer；`compat.supportsUsageInStreaming: true` 保证流式用量回传；`compat.requiresReasoningContentOnAssistantMessages: true` 保证 DeepSeek/GLM/Qwen/Kimi 多轮工具调用 `reasoning_content` 无损往返 |
| **`google`** | `"google-generative-ai"` | `normalizeGoogleBaseUrl(proxyBaseUrl)`（**必须以 `/v1beta` 结尾**，如 `http://127.0.0.1:<port>/proxy/<profileId>/v1beta`；经核验 `google-generative-ai.js:275-276`，Pi 强制设 `httpOptions.apiVersion = ""` 并直接拼接 `/models/<id>:streamGenerateContent`） | `x-goog-api-key: <leaseToken>`（`@google/genai` 默认行为） | `extractLeaseToken` 提取 `x-goog-api-key`（并由 `stripSensitiveQueryParams` 剥离任何 `?key=` 防泄漏），替换为真实上游 `x-goog-api-key` |

### 4.2 零真实凭据、每任务隔离 `ModelRuntime`（R20）与代理凭据剔除（R04）

Pi 1.10.0 的 `ModelRuntime` 每次发起请求前均经 `prepareRequest()` → `getAuth(model)`（`model-runtime.js:428–432, 467–475, 680–698`）按 `providerId` 查询 `extensionProviders`（含 `headers`）与 `credentials`（运行时密钥），**并严禁向用户主目录 `~/.pi/agent/auth.json` 落盘任何 Navis 密钥**。

> **R20 硬隔离约束（并发同 Profile 严禁共享 `ModelRuntime`）**：如果父会话与并发子 Agent（或多个同 Profile 并发子 Agent）共享同一个 `ModelRuntime` 实例，且均以 `providerId = navis:<profileId>` 注册，后启动任务的 `registerProvider` + `setRuntimeApiKey` 会覆盖前一个任务的 `X-Navis-Session-Id` 头与 Lease Token，导致 Go 网关（`services/ops-daemon/internal/gateway/gateway.go:264`）把用量记错会话，且一方轮换/吊销租约时会打断另一方！因此**每个主会话与每个子 Agent 任务均必须通过 `createScopedLeaseModelManager(taskScope)` 创建完全独立的 `ModelRuntime` + `NavisLeaseCredentialStore` 实例**，各自独占租约与请求头，任务结束时随 `dispose()` 清空并吊销临时租约。

```ts
// apps/desktop/src/workers/pi/piModelBridge.ts (已纳入 R20 每任务独立隔离)
import {
  InMemoryCredentialStore,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { LeasedModelEndpoint } from "../workerMessages.js";

/**
 * 进程内零落盘、按任务作用域独占的 Lease Token 凭据管理器（R20）。
 * 每个主会话与每个子 Agent 任务各自持有独立的 InMemoryCredentialStore + ModelRuntime，
 * 彻底杜绝同 profileId 并发任务相互覆盖 Lease Token、X-Navis-Session-Id 或 Go token_usage 归属。
 */
export class NavisLeaseModelManager {
  readonly taskScope: string;
  private readonly credentials = new InMemoryCredentialStore();
  private readonly leases = new Map<string, LeasedModelEndpoint>();
  /** R21：完整登记本任务作用域内签发过的全部真实模型租约（初始、轮换、备用模型），供统一按 taskScope 回收 */
  private readonly issuedLeaseTokens = new Set<string>();
  private runtime!: ModelRuntime;
  private disposed = false;

  constructor(taskScope: string) {
    this.taskScope = taskScope;
  }

  private recordIssuedToken(token: string | undefined): void {
    const trimmed = token?.trim();
    if (trimmed && trimmed !== "navis-local-no-key") {
      this.issuedLeaseTokens.add(trimmed);
    }
  }

  /** 返回本任务作用域内已登记的全部模型租约令牌（初始 + 轮换 + 备用模型），供 revokeTaskScopeLeases 统一吊销 */
  getIssuedLeaseTokens(): string[] {
    return Array.from(this.issuedLeaseTokens);
  }

  async init(): Promise<ModelRuntime> {
    this.runtime = await ModelRuntime.create({
      credentials: this.credentials,
      modelsPath: null,           // 禁用 ~/.pi/agent/models.json 磁盘加载
      allowModelNetwork: false,   // 禁用启动期自动外网拉取模型目录
      refreshOnCreate: false,
    });
    return this.runtime;
  }

  getRuntime(): ModelRuntime {
    if (this.disposed || !this.runtime) {
      throw new Error(`NavisLeaseModelManager (${this.taskScope}) is not initialized or already disposed`);
    }
    return this.runtime;
  }

  /**
   * 在本任务独立 ModelRuntime 内原子注册或热更新某个 Profile 的 Lease Token 与物理模型定义。
   * 仅作用于当前 taskScope，绝不影响其他并发会话或子任务的同 profileId 认证状态。
   */
  async upsertLeasedEndpoint(
    endpoint: LeasedModelEndpoint,
    taskScope: string = this.taskScope,
  ): Promise<Model<Api>> {
    if (this.disposed) {
      throw new Error(`Cannot register endpoint on disposed NavisLeaseModelManager (${this.taskScope})`);
    }
    const providerId = `navis:${endpoint.profileId}`;
    const api = mapNavisProtocolToPiApi(endpoint.protocol);
    const baseUrl = normalizeBaseUrlForPiApi(api, endpoint.proxyBaseUrl);
    // 仅用于模型代理链路（无密本地 Ollama/vLLM 允许哨兵）；/mcp 绝不使用此哨兵（R03）
    const leaseToken = endpoint.leaseToken.trim() || "navis-local-no-key";
    const compat = buildPiCompatConfig(endpoint);

    this.leases.set(providerId, endpoint);
    this.recordIssuedToken(leaseToken);

    this.runtime.registerProvider(providerId, {
      name: `Navis (${endpoint.provider})`,
      baseUrl,
      api,
      apiKey: leaseToken,
      headers: {
        "X-Navis-Session-Id": taskScope,
      },
      models: [
        {
          id: endpoint.model,
          name: endpoint.modelSpec?.displayName ?? endpoint.model,
          api,
          baseUrl,
          reasoning: resolveSupportsReasoning(endpoint),
          thinkingLevelMap: buildThinkingLevelMap(endpoint),
          input: resolveInputModalities(endpoint), // ["text", "image"] | ["text"]
          cost: resolveCatalogCostRates(endpoint.provider, endpoint.model),
          contextWindow: resolveMaxContextSize(endpoint),
          maxTokens: resolveDefaultMaxOutputTokens(endpoint) ?? 16384,
          compat,
        },
      ],
    });

    // 同步写入本实例独占的 InMemoryCredentialStore
    await this.runtime.setRuntimeApiKey(providerId, leaseToken);

    const model = this.runtime.getPhysicalModel(providerId, endpoint.model);
    if (!model) {
      throw new Error(`Failed to register Pi model ${providerId}/${endpoint.model}`);
    }
    return model;
  }

  /** 动态租约轮换：替换本任务独占 ModelRuntime 内的 Lease Token，并将新旧令牌均保留在 taskScope 回收清单（R21） */
  async rotateLeaseToken(profileId: string, newLeaseToken: string): Promise<void> {
    if (this.disposed) return;
    const providerId = `navis:${profileId}`;
    const prev = this.leases.get(providerId);
    if (prev) {
      this.leases.set(providerId, { ...prev, leaseToken: newLeaseToken });
    }
    this.recordIssuedToken(newLeaseToken);
    await this.runtime.setRuntimeApiKey(providerId, newLeaseToken);
  }

  /** 任务结束/失败/取消时清空内存凭据与 Provider 注册，防止悬空状态复用（服务端吊销由 revokeTaskScopeLeases 统一追踪重试） */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const providerId of this.leases.keys()) {
      await this.runtime?.removeRuntimeApiKey(providerId).catch(() => undefined);
      this.runtime?.unregisterProvider(providerId);
    }
    this.leases.clear();
  }
}

/** 工厂入口：每个主会话与每个子 Agent 任务各调用一次，获取互不干扰的 ModelRuntime */
export async function createScopedLeaseModelManager(
  taskScope: string,
): Promise<NavisLeaseModelManager> {
  const manager = new NavisLeaseModelManager(taskScope);
  await manager.init();
  return manager;
}
```

- **R20 强制验收测试**：使用**同一个 `profileId`** 同时启动 2 个并发任务（如父会话 + 子 Agent，或 2 个并发子 Agent）交错执行多轮请求；在运行中途轮换或吊销任务 B 的 Lease Token → 断言任务 A 后续轮次仍全部成功，其请求模型、`X-Navis-Session-Id` 头、所用 Lease Token 及 Go `ops-daemon` SQLite `token_usage` 账本归属 100% 准确无串扰。

**关键安全隔离收益（三层纵深防御，R04 进程级硬隔离 + 代理凭据剥离）**：
1. **第一层（进程启动期白名单 + 剥离含凭据代理 URL — `apps/desktop/src/main/index.ts`）**：Electron [`utilityProcess.fork()`](https://www.electronjs.org/docs/latest/api/utility-process#utilityprocessforkmodulepath-args-options) 在省略 `env` 参数时**默认继承宿主机完整 `process.env`**（当前 `apps/desktop/src/main/index.ts:84` 即未传 `env`）；同时若直接原样复制 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`（大小写任意变体），代理 URL 中的 `user:pass@` 凭据仍会被泄漏至 Worker 与其派生的子 Shell（`executionBackend.ts:175` `sanitizeChildProcessEnv` 不按 URL 内容过滤）。
   - **架构根治（R04）**：**带认证信息的企业代理完全交由可信宿主层（`ops-daemon` / Electron Main）处理**；`agentRuntimeWorker` 仅访问环回 `127.0.0.1`（`/proxy/*`、`/mcp`）与无认证公网 `webfetch`，**严禁接收任何含 `username`/`password`、`@` 或不可解析认证段的代理环境变量**！

```ts
// apps/desktop/src/main/index.ts (R04 修订：禁止原样复制含凭据代理 URL)
const AGENT_WORKER_ENV_ALLOWLIST = [
  // OS / Node 运行时基础项
  "PATH", "SYSTEMROOT", "COMSPEC", "WINDIR",
  "TEMP", "TMP", "TMPDIR",
  "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "LANG", "LC_ALL", "LC_CTYPE", "TZ", "NODE_ENV",
  // 非凭据网络与 TLS 根证书（严禁把 *_PROXY 放入原样白名单！）
  "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE",
  // Navis 非敏感运行开关
  "NAVIS_AGENT_ENGINE", "NAVIS_LOG_LEVEL",
] as const;

const PROXY_ENV_CANONICAL_NAMES = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]);
const ALLOWED_PROXY_PROTOCOLS = new Set(["http:", "https:", "socks5:", "socks5h:", "socks4:", "socks4a:"]);

/**
 * R04 代理 URL 安全校验：仅放行严格不含 userinfo、不含 @、不含查询串的合法代理 URL；
 * 凡包含 username/password、@ 或不可解析格式一律返回 null（拒绝传入 Worker，带认证代理由 ops-daemon/Main 处理）。
 */
export function sanitizeCredentialFreeProxyUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\s\r\n\0]/.test(trimmed) || trimmed.includes("@")) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) return null;
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !parsed.hostname
  ) {
    return null;
  }
  return `${parsed.protocol}//${parsed.host}`;
}

export function buildMinimalAgentWorkerEnv(
  hostEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  const allowSet = new Set<string>(AGENT_WORKER_ENV_ALLOWLIST.map((k) => k.toUpperCase()));
  const noProxyParts: string[] = [];

  for (const [rawKey, rawVal] of Object.entries(hostEnv)) {
    if (typeof rawVal !== "string" || rawVal.length === 0) continue;
    const upper = rawKey.toUpperCase();

    // 1. 任何大小写变体的 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY：严格解析，含凭据或不可解析直接剔除
    if (PROXY_ENV_CANONICAL_NAMES.has(upper)) {
      const safeProxy = sanitizeCredentialFreeProxyUrl(rawVal);
      if (safeProxy) {
        out[rawKey] = safeProxy;
      }
      continue;
    }

    // 2. 收集全部大小写变体的 NO_PROXY
    if (upper === "NO_PROXY") {
      noProxyParts.push(...rawVal.split(",").map((s) => s.trim()).filter(Boolean));
      continue;
    }

    // 3. 普通最小白名单项（零 *_API_KEY / *_TOKEN / *_SECRET / KUBECONFIG）
    if (allowSet.has(upper)) {
      out[rawKey] = rawVal;
    }
  }

  // 强制合并环回豁免，保证 /proxy/* 与 /mcp 100% 直连 127.0.0.1
  const merged = Array.from(new Set([...noProxyParts, "127.0.0.1", "localhost", "::1"])).join(",");
  out.NO_PROXY = merged;
  out.no_proxy = merged;
  return out;
}

// wrapUtilityProcess 针对 navis-agent-runtime 强制传入 env: buildMinimalAgentWorkerEnv()
const proc = utilityProcess.fork(fullPath, [], {
  serviceName,
  ...(serviceName === "navis-agent-runtime" ? { env: buildMinimalAgentWorkerEnv() } : {}),
});
```

2. **第二层（Pi 运行时零回退、每任务独立隔离与双租约绑定）**：全部 Profile 使用命名空间化 `providerId = "navis:<profileId>"` + **每任务独立的 `ModelRuntime` + `InMemoryCredentialStore`（R20）** + `modelsPath: null`；对只读 Cron 与只读子 Agent（`Explore`/`Plan`/`Review`），Main 向 Go `POST /api/leases` 与 `POST /api/mcp-leases` 签发带 `{ workspaceSessionId, taskScope, readOnly: true }` 的可信租约（详见 Ch.5.4 / Ch.6.3 / Ch.7.2）。
3. **第三层（Local Shell 子进程二次清洗）**：`LocalOperations.bashOps` 在派发本地 Bash 子进程前继续执行 `sanitizeChildProcessEnv()`（**同步复用 `sanitizeCredentialFreeProxyUrl()` 二次过滤所有大小写变体代理变量**作为纵深防御）并设 `exposeSessionEnvironment: false`。
4. **R04 强制验收测试矩阵**：
   - **宿主机凭据哨兵用例**：在宿主机环境注入假凭据哨兵（`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`、`AWS_SECRET_ACCESS_KEY`、`KUBECONFIG`），断言 Worker `process.env` 与派生子 Shell 均读不到任何哨兵变量；
   - **带凭据代理 URL 与大小写变体用例**：同时注入 `HTTP_PROXY=http://alice:NAVIS_PROXY_SENTINEL_1@127.0.0.1:8888`、`https_proxy=https://bob:NAVIS_PROXY_SENTINEL_2@proxy.corp:8443`、`All_Proxy=user:NAVIS_PROXY_SENTINEL_3@proxy.corp:3128`（混合大小写 + 不可解析认证串），断言 **Worker `process.env`、子 Shell（Bash/PowerShell）环境变量与 dev/诊断日志中出现凭据哨兵标记的次数均为 `0`**，且环回 `/proxy/*` 与 `/mcp` 连接正常；
   - **无认证代理用例**：注入无凭据 `HTTPS_PROXY=http://proxy.corp.local:8080`，断言无凭据值被规范保留，同时 `NO_PROXY` 包含 `127.0.0.1,localhost,::1` 使环回直连正常。

### 4.3 思考/推理强度 6 档精确映射、Prompt Caching 与本地 `<think>` 兼容

#### 1) Navis 6 档 `ThinkingEffortLevel` → Pi 7 档 `ThinkingLevel` 映射

| Navis `thinkingEnabled` + `thinkingEffort` | Pi `ThinkingLevel` | Anthropic (`anthropic-messages`) | OpenAI Responses (`openai-responses`) | OpenAI Chat Compat (`openai-completions`) | Google Gemini (`google-generative-ai`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `false` 或 `"off"` | `"off"` | 关闭 thinking | `reasoning: { effort: "none" }` | 按 `thinkingFormat` 发送禁用参数（`enable_thinking: false` / `thinking: { type: "disabled" }`） | `thinkingBudget: 0`, `includeThoughts: false` |
| `"min"` | `"minimal"` | Claude 4.6+: `adaptive` + `low`；旧版/兼容: `budget=2048` | `effort: "minimal"`, `summary: "auto"` | `reasoning_effort: "low"` 或开启 thinking | Gemini 3+: `minimal`；Gemini 2.5: `budget=1024` |
| `"low"` | `"low"` | Claude 4.6+: `adaptive` + `low`；旧版/兼容: `budget=4096` | `effort: "low"`, `summary: "auto"` | `reasoning_effort: "low"` 或开启 thinking | Gemini 3+: `low`；Gemini 2.5: `budget=4096` |
| `"med"` | `"medium"` | Claude 4.6+: `adaptive` + `medium`；旧版/兼容: `budget=10240` | `effort: "medium"`, `summary: "auto"` | `reasoning_effort: "medium"` 或开启 thinking | Gemini 3+: `medium`；Gemini 2.5: `budget=8192` |
| `"high"` | `"high"` | Claude 4.6+: `adaptive` + `high`；旧版/兼容: `budget=20480` | `effort: "high"`, `summary: "auto"` | `reasoning_effort: "high"` 或开启 thinking | Gemini 3+: `high`；Gemini 2.5: `budget=16384` |
| `"max"` | `"max"`（OpenAI 经 `thinkingLevelMap` 夹紧至 `"xhigh"`） | Claude 4.6+: `adaptive` + `max`；旧版/兼容: `budget=32768` | `effort: "xhigh"`, `summary: "auto"` | `reasoning_effort: "high"` 或开启 thinking | Gemini 3+: `high`；Gemini 2.5: `budget=24576` |

- **国产 OpenAI Chat 兼容端点精确 `OpenAICompletionsCompat` 映射**：
  - `qwen` / `dashscope` → `thinkingFormat: "qwen"` + `supportsUsageInStreaming: true` + `requiresReasoningContentOnAssistantMessages: true`；
  - `deepseek` → `thinkingFormat: "deepseek"` + `supportsUsageInStreaming: true` + `requiresReasoningContentOnAssistantMessages: true`；
  - `zhipu` / `glm` / `zai` → `thinkingFormat: "zai"` + `zaiToolStream: true` + `supportsUsageInStreaming: true`；
  - `minimax` / 其他 → `thinkingFormat: "openai"` + `supportsReasoningEffort: true` + `supportsUsageInStreaming: true`。
- **本地 Ollama / vLLM `<think>...</think>` 流式拆分（`thinkTagStream.ts`）**：
  - `@earendil-works/pi-ai@1.10.0` `openai-completions.js` 原生解析 `delta.reasoning_content` / `delta.reasoning` / `delta.reasoning_details`，但部分本地 Ollama/vLLM 量化模型将思考内容以内联 `<think>...</think>` 混排在 `delta.content` 中。
  - 当 `isLocalThinkTagProvider(endpoint.provider, endpoint.proxyBaseUrl)` 为真时，通过自定义 `ProviderConfigInput.streamSimple` 包裹 `wrapStreamWithThinkTagExtractor(baseStreamSimple)`（~60 LOC 有限状态机），实时将 `<think>...</think>` 区间的 `text_delta` 拆分为 `thinking_start` / `thinking_delta` / `thinking_end`，使其无缝进入 Navis 前端思考折叠区。
- **Prompt Caching**：
  - 在 `Agent` / `SettingsManager` 中默认配置 `cacheRetention: "short"`（支持长会话策略按需升级 `"long"` 1h TTL）：Anthropic 自动在 System Prompt 与对话尾部挂载 `cache_control: { type: "ephemeral" }`（`supportsCacheControlOnTools: true`）；OpenAI Responses 自动注入 `prompt_cache_key: sessionId`；国产 Anthropic 兼容端点显式设置 `supportsLongCacheRetention: false`、`supportsCacheControlOnTools: false` 防止非标字段触发 400。

### 4.4 跨供应商 Fallback 编排（两层协同）

Navis 保持清晰的两层容错分工：
1. **同协议快速热切（Go `ops-daemon` 层）**：`services/ops-daemon/internal/gateway/gateway.go` 保持 `fb.Protocol == primary.Protocol` 的 429/5xx 透明重试链（零 Worker 往返延迟）。
2. **跨协议 Fallback 编排（Pi `1.10.0` 原生 `VirtualModel` 层）**：
   - 当主 Profile 配置了跨协议 `fallbackIds`（例如主用 Anthropic Claude，备选 OpenAI GPT-5 或 Google Gemini）时，`piModelBridge.ts` 通过 `pi.registerVirtualModel({ provider: "navis-router", id: sessionId, route })` 注册会话级虚拟路由模型：
     - `reason === "user" | "continuation"`：优先路由至当前主物理模型（若当前处于冷却期则沿用上次成功的备用物理模型）；
     - `reason === "retry"` 且 `request.failed` 为 429 / 5xx / 网络中断（非用户取消、非 400 参数错误、非上下文溢出）：通过 `HostToolBridge.acquireModelLease(workspaceSessionId, nextFallbackProfileId, { taskScope })` 按需向 Main 申请备用 Profile 的 256-bit Lease Token（**R21：Main 签发后立即调用 `registerTaskLease(taskScope, fallbackToken)` 登记到该 `taskScope` 的回收清单，同时 Worker 侧 `upsertLeasedEndpoint()` 也会将其记入 `issuedLeaseTokens`，任务结束/取消时随 `revokeTaskScopeLeases(taskScope)` 与初始、轮换令牌统一吊销**），调用 `upsertLeasedEndpoint()` 注册为物理模型并返回 `{ model: fallbackPhysicalModel, thinkingLevel: clamp(request.thinkingLevel) }`；
     - Pi `AgentSession` 自动记录真实响应的物理模型至 `AssistantMessage.provider`/`model`，并维持完整多轮上下文无缝衔接（`pi-ai` `transformMessages` 自动完成跨协议思考签名降级与工具 ID 规范化）。

### 4.5 统一 `Usage` 与费用记账对账

Pi `AssistantMessage.usage` 原生提供全字段账单结构：
- `input`、`output`、`cacheRead`、`cacheWrite`（及可选 `cacheWrite1h`）、`reasoning`（为 `output` 子集）、`totalTokens`、`cost.{ input, output, cacheRead, cacheWrite, total, totalFromProvider }`。
- **双端一致记账**：
  - `ops-daemon` SQLite `token_usage` 表继续作为**权威持久化账本**（拦截每个 `/proxy/<profileId>` 响应的 SSE/JSON usage 落库）；
  - Pi Worker 的 `piEventBridge.ts` 在每轮 `turn_end` 累加本轮所有步的 `usage`（并取最后一步的 `calculateContextTokens(usage)` 作为精确 `contextTokens` 驱动前端 Context Window 仪表盘），**严格仅在 `agent_settled` 时**发射携带当前 `turnId` 的 `CoworkEvent("turn.done")`（绝不在中间 `agent_end` 提前触发，避免与自动重试、溢出压缩或 Follow-Up 出队产生回合边界错乱，详见 Ch.8.3），完整携带 `turnId`、`inputTokens`、`outputTokens`、`reasoningTokens`、`cacheReadTokens`、`cacheWriteTokens`、`contextTokens`、`contextWindow`、`costUsd`（优先用 `usage.cost.total`，若自定义网关未命中目录单价则回落 Navis 本地费率表 `estimateTurnCostUsd`）。

---

## 5. 三通道无重复 HITL 与安全策略（`navisApprovalExtension`）

### 5.1 Pi 1.10.0 工具调用管线时序与不变量证明

直接核验 `@earendil-works/pi-agent-core@1.10.0` `dist/agent-loop.js`（第 380-460 行）与 `@earendil-works/pi-coding-agent@1.10.0` `dist/core/agent-session.js`（第 393-418 行），Pi 的工具执行顺序为：

```mermaid
sequenceDiagram
  autonumber
  participant Loop as Pi agent-loop (parallel/sequential)
  participant Bridge as piEventBridge (AgentSession.subscribe)
  participant Hook as navisApprovalExtension (tool_call hook)
  participant Gate as approvalWaiter / CoworkManager
  participant Tool as Tool.execute()
  participant OpsD as ops-daemon /mcp (Go ApprovalGate)

  Loop->>Bridge: 1. emit("tool_execution_start", { toolCallId, toolName, args })
  Bridge->>Gate: CoworkEvent("tool.call")  [严格先于 approval.requested !]

  Loop->>Hook: 2. beforeToolCall -> emitToolCall({ toolCallId, toolName, input: args })

  alt Channel A: mcp__navis__* (ops-daemon /mcp)
    Hook-->>Loop: return undefined (客户端零弹窗，直接放行；只读会话携 /api/leases 或 /api/mcp-leases 签发的只读 LeaseClaims)
    Loop->>Tool: execute(toolCallId, args, signal)
    Tool->>OpsD: POST /mcp (protocol=2026-07-28, request("tools/call", { _meta: { navisInvocationId, navisToolCallId } }), SSE 30s Keep-Alive, timeout=360s)
    Note over OpsD: Go ApprovalGate: (1) 校验 LeaseClaims、已登记根会话与 X-Navis-Session-Id 一致(缺记录/空目录/DB报错 Fail-Closed，禁回退 defaultWS); (2) 判定可信 PROD 目标(查元失败 fail-closed 禁 allow_always); (3) 若只读 Lease 且最终风险!=read_only 立即硬拒(零弹窗); (4) 非 PROD 查 session:targetScope:toolName 缓存
    OpsD->>Gate: EventBus approval.requested (kind="mcp_mutating", editableInput=false, isProdTarget, expiresAt=+5m, 含 SSA Diff, 携 invocationId & toolCallId)
    Note over OpsD,Gate: Go ApprovalGate 阻塞最长 5 分钟等待审批（Main/Go 硬拒 updatedInput；PROD/查元失败 服务端硬拒 allow_always）
    Gate->>OpsD: POST /api/approvals/:id/decide (allow/allow_always/deny) 或 Stop 中止 HTTP POST(Go PropagateRequestCancellation:true) + cancel-by-invocation(校验 TaskScope) 兜底
    OpsD-->>Gate: EventBus approval.decided (决策/超时/Stop 全路径 CAS 唯一终态，携 invocationId & toolCallId) -> Main 映射 approval.resolved(approved/rejected/cancelled/timed_out)
    OpsD-->>Tool: SSE 返回工具结果或 ErrApprovalDenied / ErrApprovalTimeout / ErrReadOnlySessionBlocked
  else Channel B: 内置高危工具 / 外部第三方 MCP (前提: R19 启动与重载均已确认 <inline:navis-approval> 零错误且 tool_call 就绪!)
    Hook->>Hook: evaluateToolRisk(normalizePolicyToolName(toolName), event.input, policyCtx)
    Note over Hook: 只读会话(readOnlySession=true) 凡需审批或非可信白名单外部 MCP -> 直接 { block: true }(零弹窗)
    opt needsApproval === true
      Hook->>Gate: CoworkEvent("approval.requested", { approvalId, toolCallId, revision: 1, confirmToken, editableInput: true, riskLevel, diffPreview })
      Note over Hook,Gate: Main(coworkManager:1646) 与 Renderer(useAppStore:1712) 严禁提前删卡！仅在收到权威 approval.resolved 时移卡
      Gate-->>Hook: 严格判别联合 { approvalId, revision, confirmToken, action: "approve"|"reconfirm"|"edit_and_approve"|"reject", decision } (单一规范字段 decision，IPC 边界单次兼容旧 allowAlways 并拒矛盾)
      alt revision 过期 / confirmToken 缺失或失配 / action 缺失 / decision 与 allowAlways 矛盾或载荷非法
        Hook-->>Gate: 拒绝 stale_revision / invalid_confirm_token / invalid_action / validation_error (0 执行、0 缓存、不发 approval.resolved、原卡保持当前 revision 可操作)
      else action === "reject" 或 cancelled / timed_out
        Hook->>Gate: CoworkEvent("approval.resolved", { approvalId, toolCallId, outcome: "rejected"|"cancelled"|"timed_out" })
        Hook->>Bridge: markToolCallDenied(toolCallId) (仅 rejected)
        Hook-->>Loop: return { block: true, reason }
        Loop->>Bridge: emit("tool_execution_end", { isError: true })
        Note over Bridge: 命中 deniedToolCallIds -> 抑制 tool.result(isError:true)，保护前端 denied 态
      else action === "edit_and_approve" (decision="allow"，严禁写入 allow_always!)
        Hook->>Hook: 1. 完整工具 Schema 校验 (TypeBox/Zod) -> 失败发 approval.updated(status="validation_error") 原位报错，不执行
        Hook->>Hook: 2. 重算 evaluateToolRisk + 路径/Shell/URL 安全规则 -> 越界发 approval.updated(status="validation_error")，不执行
        opt 风险升级 或 目标路径/域名/策略变化
          Hook->>Gate: 3. revision++ / 轮换 confirmToken，发 approval.updated(status="reconfirm_required", revision, diffPreview, originalInput)
          Gate-->>Hook: 新版本 action="reconfirm" (携带最新 revision + confirmToken + decision="allow"，禁 allow_always)
        end
        Hook->>Gate: 4. 验证全部通过后才发射权威 approval.resolved({ approvalId, toolCallId, outcome: "approved", edited })
        Hook->>Hook: 5. 原地变更 event.input + 双参留痕审计 (originalInput + editedInput)
        Hook-->>Loop: return undefined (单次执行)
        Loop->>Tool: execute(toolCallId, validatedArgs, signal)
      else action === "approve" (revision=1 且非二次确认态) 或 action === "reconfirm" (匹配最新 revision)
        Hook->>Gate: 发射权威 approval.resolved({ approvalId, toolCallId, outcome: "approved", edited })
        Hook-->>Loop: return undefined (单次执行)
        Loop->>Tool: execute(toolCallId, validatedArgs, signal)
      end
    end
  else Channel C: ask_user / request_cowork_directory / allow_cowork_file_delete / fsguard EACCES
    Hook-->>Loop: return undefined (自门控工具不重复弹窗；Main 硬拒 updatedInput)
    Loop->>Tool: execute(toolCallId, args, signal)
    Tool->>Gate: dialog.requested / 原生文件夹选择器 / upgrade_rwd 审批卡 (editableInput=false, 响应 AbortSignal)
  end
```

**关键架构红利与跨通道安全边界**：
- **彻底消除 AI SDK v7 的暂停/重入校验补丁**：旧版必须中止当前 `streamText` → 落盘 `approval_checkpoint` → 修改历史 `ModelMessage[]` 的 `tool-call.input` → 构造 `tool-approval-response` → 再次发起 `streamText`（并用 `resumingApprovedToolCallIds` 躲避 `validateApprovedToolApprovals` 重算）。在 Pi 中，整个审批等待与五步校验完全封装在 `tool_call` 钩子的单次 `async` 挂起内，全部校验通过后 Pi 直接带着**原地变更后的 `event.input`** 单次调用 `tool.execute()`！
- **Renderer Invariant #1 天然成立**：`tool_execution_start` 永远早于 `beforeToolCall`（即 `tool_call` 钩子）触发，因此 `tool.call` 永远严格先于 `approval.requested` 到达前端；拒绝时由 `deniedToolCallIds` 阻止 `tool_execution_end` 发出 `tool.result(isError: true)`，前端乐观 `denied` 状态绝不被覆盖。
- **`updatedInput` 内联改参边界、版本化审批（`revision`）与权威 Channel B 生命周期（R06 硬约定）**：经核验 Go `services/ops-daemon/internal/policy/gate.go:234`、`api/server.go:568`、`coworkManager.ts:1646` 与 `useAppStore.ts:1712`，统一约定：
  1. **仅 Channel B（`kind: "can_use_tool"`，内置工具 + 外部第三方 MCP）设置 `editableInput: true` 并支持内联编辑 `updatedInput`**（注：`webfetch` 跨源重定向中途单跳审批设 `editableInput: false`）；全程保留稳定 `approvalId`，并为每版待确认参数维护**单调递增 `revision: number`（起始为 `1`）与必填一次性 `confirmToken: string`**（`approval.requested`、`approval.updated`、恢复快照 `PendingApprovalSchema` 与提交载荷四处强制带齐）；用户决策定义为按 `action` 严格区分的 TypeScript 判别联合，且**从 Renderer → Main → Worker 全链路仅保留单一规范授权范围字段 `decision`**（`approve` 必带 `decision: "allow" | "allow_always"` 且禁带 `updatedInput`；`reconfirm` 必为 `decision: "allow"` 且禁带 `updatedInput` 与 `allow_always`；`edit_and_approve` 必带 `updatedInput` 与 `decision: "allow"` 且禁 `allow_always`；`reject` 为 `decision?: "deny"` 与可选 `reason`；系统超时/取消走独立非用户路径；若需兼容旧版 `allowAlways` 布尔字段，仅在 Main IPC 边界经 `normalizeChannelBDecisionAtIpcBoundary()` 转换一次并剥离，任何与 `decision` 矛盾的组合如 `{ decision: "allow", allowAlways: true }` 或 `{ decision: "allow_always", allowAlways: false }` 一律返回 `validation_error` 硬拒，Worker 严禁对 `allowAlways` 与 `decision` 做逻辑或合并且纵深拒绝任何未剥离的旧字段），**彻底禁止缺 `confirmToken` 或缺 `action` 的自动推断回退，且任何版本过期、令牌缺失/失配、动作缺失或载荷矛盾一律硬拒（0 执行、0 `allow_always` 缓存、不发已批准终态，原卡保持可操作）**；
  2. **跨进程原位反馈与权威移卡（强制修复 `coworkManager.ts:1646` 与 `useAppStore.ts:1712`）**：Schema 校验失败、策略越界或触发风险升级二次确认时，Worker 发射显式 **`approval.updated`** 事件（`status: "validation_error" | "reconfirm_required"`，携当前 `revision` 与 `confirmToken`）回传 Main → Renderer 原位更新审批卡；**Main（`coworkManager.ts:1646`）严禁在转发 Channel B 决策前删除 `pendingApprovals`，Renderer（`useAppStore.ts:1712`）严禁对 Channel B 审批卡做乐观移除**——Channel B 审批卡**仅在收到 Worker 权威 `approval.resolved` 事件后才移除**；
  3. **Channel A（`mcp_mutating`）与 Channel C（`upgrade_rwd`）强制 `editableInput: false`**，且 **Main `coworkManager.decideApproval()` 与 Go `api/server.go handleDecideApproval()` 双端显式拒绝携带 `updatedInput` 的请求**（返回错误 / HTTP `400 Bad Request`，绝不静默忽略或透传）。
- **审批终态广播与幂等收敛（R07 零僵尸审批卡）**：`PendingApprovalSchema` 增补 `expiresAt?: string` / `timeoutMs?: number`（Channel A 对应 Go `ApprovalGate` 5 分钟上限 `300_000`）与 `invocationId?: string`，并全链路统一 `approval.resolved` 四终态枚举 **`"approved" | "rejected" | "cancelled" | "timed_out"`**；Pi `pi-mcp` 为每次实际执行分配全局唯一 `invocationId`（经 `_meta.navisInvocationId` 与 `_meta.navisToolCallId` 同步透传），锁定 `protocol: "2026-07-28"` 配合 Go `sdk.StreamableHTTPOptions{ Stateless: true, JSONResponse: false, PropagateRequestCancellation: true }` 实现 HTTP POST 中止直接取消原 Go 等待器，辅以显式取消端点 `POST /api/approvals/cancel-by-invocation`（绑定 `claims.TaskScope` 校验）兜底旧协议/网络延迟，连同 `opsDaemonClient.ts` 订阅映射、`coworkManager.ts` 按 `approvalId ↔ invocationId ↔ toolCallId` 幂等收敛及 `npm run build:go` 打包为**同一原子任务**（详见 Ch.5.4）。
- **`ops-daemon /mcp` 33 工具风险分级基准**（直核 `services/ops-daemon/internal/mcp/`）：共 33 个注册 MCP 工具 = 3 Workspace（`navis_workspace_info`、`navis_list_outputs`、`navis_read_context`）+ 16 K8s（`k8s_tools.go`）+ 14 SSH（`ssh_tools.go`、`ssh_tools_mutating.go`），外加 1 条内部 `RiskMutating` 审批规则 `k8s_read_secret_values`（由 `k8s_get_resource(includeSecretValues: true)` 触发）；其中 SSH 14 工具构成为：只读 7、**变更 3**（`ssh_sftp_write_diff`、`ssh_systemd_reload_or_restart`、`ssh_sftp_chmod_chown`）、**破坏性 4**（**`ssh_exec_command`**、`ssh_sudo_exec`、`ssh_sftp_delete`、`ssh_signal_process`，Go 侧全部硬拒 `allow_always`）；K8s 全部 6 个变更类规则（含 `k8s_read_secret_values`、`k8s_apply_yaml_diff`、`k8s_scale`、`k8s_rollout_restart`、`k8s_cordon`、`k8s_helm_upgrade`）在命中 PROD 集群时由 Go `policy/gate.go` 强制逐次确认并硬拒 `allow_always`（详见 Ch.5.4）。

### 5.2 工具名规范化与逐跳源站授权（R05）、审批扩展 Fail-Closed 守卫（R19 P0）及版本化审批算法（R03 / R06 / R07）

#### 0) R19（P0 最高优先级）：审批扩展启动与重载 Fail-Closed 守卫（主会话 + 子会话 + `reload()`）

经实测 `@earendil-works/pi-coding-agent@1.10.0` 源码：
- `DefaultResourceLoader.loadExtensionFactories()`（`resource-loader.js:898–917`）会捕获内联扩展工厂抛出的异常并推入 `extensionsResult.errors`（**不会抛出中止 `loader.reload()` 或 `createAgentSession()`**）；
- `createAgentSession()`（`sdk.js:322–327`）返回 `{ session, extensionsResult, modelFallbackMessage }`；
- `AgentSession._beforeToolCall()`（`agent-session.js:398–402`）在 `!this._extensionRunner.hasHandlers("tool_call")` 时直接 `return undefined`（**Fail-Open 放行全部工具执行**！）；
- `AgentSession.reload()`（`agent-session.js:3159–3196`）会重新调用 `this._resourceLoader.reload()` 并重建 `this._extensionRunner`。

**强制 Fail-Closed 守卫规范（同时覆盖 `piSessionHost.ts` 主会话启动、`PiSubagentOrchestrator` 子会话启动与任何 `session.reload()` 路径）**：
1. 审批扩展必须以**具名内联扩展** `{ name: "navis-approval", factory }`（对应路径 `<inline:navis-approval>`）注册，并配对一个显式注册句柄 `ApprovalExtensionHandle`（内置单调递增 `generation` 哨兵：每次启动/重载前递增 `expectedGeneration`，工厂仅在成功完成 `pi.on("tool_call", ...)` 注册后才写入 `registeredGeneration = expectedGeneration`）。
2. 每次 `createAgentSession()` 返回后、以及每次 `session.reload()` 返回后，**在允许任何模型回合前必须同步调用 `assertRequiredNavisExtensionsReady()`**，同时满足全部 4 项条件方可视为就绪：
   - ① `extensionsResult.errors.length === 0`（任何必需 Navis 内联扩展产生加载错误一律拒绝）；
   - ② `extensionsResult.extensions` 中存在 `ext.path === "<inline:navis-approval>"` 且其 `ext.handlers.get("tool_call")?.length >= 1`（即使其他无关扩展成功加载，只要审批扩展缺失或未注册 `tool_call` 处理器也立即拒绝）；
   - ③ `approvalHandle.isRegistered(expectedGeneration) === true`（显式哨兵确证正是本轮 Navis 审批扩展完成初始化）；
   - ④ `session.extensionRunner.hasHandlers("tool_call") === true`（确证当前绑定在 `session.agent.beforeToolCall` 上的活体 `ExtensionRunner` 确实持有 `tool_call` 处理器）。
3. **失败即立刻止损**：任一校验失败时，立即 `session.dispose()`、标记会话不可用（禁止后续任何 `prompt()`/`steer()`/`followUp()`）、关闭已创建的 `McpClient`、吊销已申请租约并释放子任务并发名额，抛出 **`ApprovalExtensionInitError`**——**保证 0 模型回合、0 写文件/Shell 工具执行**。

```ts
// apps/desktop/src/workers/pi/navisApprovalExtension.ts (R19 Fail-Closed 守卫蓝图)
export const NAVIS_APPROVAL_EXTENSION_NAME = "navis-approval";
export const NAVIS_APPROVAL_EXTENSION_PATH = `<inline:${NAVIS_APPROVAL_EXTENSION_NAME}>`;

export class ApprovalExtensionInitError extends Error {
  readonly code = "APPROVAL_EXTENSION_INIT_FAILED";
  readonly details: {
    errors: Array<{ path: string; error: string }>;
    missingExtensions: string[];
    approvalHandlerReady: boolean;
  };
  constructor(
    message: string,
    details: {
      errors: Array<{ path: string; error: string }>;
      missingExtensions: string[];
      approvalHandlerReady: boolean;
    },
  ) {
    super(message);
    this.name = "ApprovalExtensionInitError";
    this.details = details;
  }
}

export interface ApprovalExtensionHandle {
  /** 在每次 loader.reload() / session.reload() 之前推进期望代次，清除上一代就绪标志 */
  beginLoadCycle(): number;
  /** 仅当 navisApprovalExtension 工厂成功调用 pi.on("tool_call", ...) 后标记本代就绪 */
  markRegistered(generation: number): void;
  isRegistered(expectedGeneration: number): boolean;
}

export function createApprovalExtensionHandle(): ApprovalExtensionHandle {
  let currentGeneration = 0;
  let confirmedGeneration = -1;
  return {
    beginLoadCycle() {
      currentGeneration += 1;
      return currentGeneration;
    },
    markRegistered(generation: number) {
      if (generation === currentGeneration) {
        confirmedGeneration = generation;
      }
    },
    isRegistered(expectedGeneration: number) {
      return expectedGeneration > 0 && confirmedGeneration === expectedGeneration;
    },
  };
}

export function assertRequiredNavisExtensionsReady(params: {
  session: Pick<AgentSession, "extensionRunner">;
  extensionsResult: Pick<LoadExtensionsResult, "extensions" | "errors">;
  requiredExtensionNames: readonly string[];
  approvalHandle: ApprovalExtensionHandle;
  expectedGeneration: number;
}): void {
  const { session, extensionsResult, requiredExtensionNames, approvalHandle, expectedGeneration } = params;
  const requiredPaths = requiredExtensionNames.map((n) => `<inline:${n}>`);

  // 1. 任何必需扩展或内联扩展报错一律 fail-closed
  const relevantErrors = extensionsResult.errors.filter(
    (e) => requiredPaths.includes(e.path) || e.path.startsWith("<inline:"),
  );

  // 2. 确认全部必需扩展均已成功装载
  const loadedByPath = new Map(extensionsResult.extensions.map((ext) => [ext.path, ext]));
  const missingExtensions = requiredPaths.filter((p) => !loadedByPath.has(p));

  // 3. 确认 <inline:navis-approval> 自身注册了 tool_call 处理器、哨兵匹配本代、且活体 ExtensionRunner 确实挂有 tool_call
  const approvalExt = loadedByPath.get(NAVIS_APPROVAL_EXTENSION_PATH);
  const extHasToolCall = (approvalExt?.handlers.get("tool_call")?.length ?? 0) > 0;
  const sentinelReady = approvalHandle.isRegistered(expectedGeneration);
  const runnerHasToolCall = session.extensionRunner.hasHandlers("tool_call");
  const approvalHandlerReady = extHasToolCall && sentinelReady && runnerHasToolCall;

  if (relevantErrors.length > 0 || missingExtensions.length > 0 || !approvalHandlerReady) {
    throw new ApprovalExtensionInitError(
      `Fail-closed abort: Navis approval extension not ready (errors=${relevantErrors.length}, missing=[${missingExtensions.join(",")}], handlerReady=${approvalHandlerReady})`,
      {
        errors: relevantErrors,
        missingExtensions,
        approvalHandlerReady,
      },
    );
  }
}

// 主会话 piSessionHost.ts 启动与重载模式（子会话见 Ch.7.2，遵循完全相同的 fail-closed 模式）：
// const expectedGen = approvalHandle.beginLoadCycle();
// await loader.reload();
// const { session, extensionsResult } = await createAgentSession({ ..., resourceLoader: loader });
// try {
//   assertRequiredNavisExtensionsReady({
//     session,
//     extensionsResult,
//     requiredExtensionNames: [NAVIS_APPROVAL_EXTENSION_NAME, "navis-compaction"],
//     approvalHandle,
//     expectedGeneration: expectedGen,
//   });
// } catch (err) {
//   session.dispose();
//   await cleanupLeasesAndMcpClients();
//   throw err; // 0 模型回合、0 写/Shell 执行
// }
//
// // reload() 路径同样 fail-closed：
// async reloadSession(): Promise<void> {
//   this.approvalGuardArmed = false;
//   const expectedGen = this.approvalHandle.beginLoadCycle();
//   try {
//     await this.session.reload();
//     assertRequiredNavisExtensionsReady({
//       session: this.session,
//       extensionsResult: this.loader.getExtensions(),
//       requiredExtensionNames: [NAVIS_APPROVAL_EXTENSION_NAME, "navis-compaction"],
//       approvalHandle: this.approvalHandle,
//       expectedGeneration: expectedGen,
//     });
//     this.approvalGuardArmed = true;
//   } catch (err) {
//     this.session.dispose();
//     await this.cleanupAllResources();
//     throw err; // 彻底销毁并拒绝后续 prompt()
//   }
// }
```

- **R19 强制故障注入验收测试（P0 必过）**：
  - **(a) 审批扩展工厂抛异常**：分别在主会话启动、General 子会话启动与 `session.reload()` 注入抛错的 `navisApprovalExtension` 工厂 → 断言抛出 `ApprovalExtensionInitError`、会话已 `dispose()`、租约与并发名额归零释放、模型调用次数为 `0`、受控写文件与 Shell 工具执行次数均为 `0`；
  - **(b) 其他扩展正常但审批 `tool_call` 处理器缺失**：其他必需扩展（如 `navis-compaction`）成功加载且无 `extensionsResult.errors`，但注入省略 `pi.on("tool_call", ...)` 的审批扩展（或另一扩展注册无关钩子而审批扩展未确认哨兵）→ 断言同样抛出 `ApprovalExtensionInitError`，模型调用次数为 `0`、受控写文件与 Shell 工具执行次数均为 `0`。

#### 1) 共享工具名规范化、默认端口限制与重定向逐跳源站授权（R05，`toolRiskPolicy.ts` + `webFetch.ts`）

现有 `apps/desktop/src/workers/agent/toolRiskPolicy.ts` 在 `evaluateToolRisk`（L789）与 `approvalScope`（L605）中对 `"WebFetch"` 硬编码了区分大小写的特判，且现有 `apps/desktop/src/workers/agent/webFetch.ts:92` 默认跟随重定向时仅检查公网地址与协议降级、未在发出下一跳请求前校验跨源 Origin 授权；同时 `webFetch.ts:36` 已明令禁止非默认端口（`if (url.port || url.username || url.password) throw invalid`）。重构后的 `workers/pi/toolRiskPolicy.ts` 与 `workers/pi/webFetch.ts` 强制统一如下：

```ts
// apps/desktop/src/workers/pi/toolRiskPolicy.ts (R05 关键修订片段)
const CANONICAL_TOOL_ALIASES: Record<string, string> = {
  webfetch: "webfetch",
  web_fetch: "webfetch",
  bash: "bash",
  shell: "bash",
  run_command: "bash",
  read: "read",
  write: "write",
  edit: "edit",
  ls: "ls",
  find: "find",
  glob: "find",
  grep: "grep",
  read_pdf: "read_pdf",
  task: "task",
  stop_task: "stop_task",
  ask_user: "ask_user",
};

/** 供 evaluateToolRisk / approvalScope / evaluateAutoModeRisk / classifyBaseRisk 共享的唯一工具名归一化入口 */
export function normalizePolicyToolName(toolName: string): string {
  const trimmed = toolName.trim();
  if (trimmed.startsWith("mcp__")) return trimmed; // MCP 全名保持原样
  const lower = trimmed.toLowerCase();
  return CANONICAL_TOOL_ALIASES[lower] ?? lower;
}

/**
 * 提取外网目标 Origin（仅允许 HTTP 默认 80 / HTTPS 默认 443 端口，与 webFetch.ts:36 严格一致！）。
 * 凡显式指定非默认端口（如 :8443）或含凭据的 URL 一律返回 null 并由 validateToolPolicyBounds / publicUrl 硬拒。
 */
export function extractWebFetchOrigin(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.port !== "" || parsed.username !== "" || parsed.password !== "") return null; // 仅默认端口 80/443（URL 自动归一化 :80/:443 为 ""）
    return parsed.origin.toLowerCase(); // scheme://host
  } catch {
    return null;
  }
}

export function approvalScope(toolName: string, input: Record<string, unknown>): string {
  const canonical = normalizePolicyToolName(toolName);
  if (canonical === "webfetch") {
    const origin = extractWebFetchOrigin(input.url);
    // 非法 URL 或非默认端口永不命中缓存键
    return origin ? JSON.stringify(["webfetch", origin]) : JSON.stringify(["webfetch", "__invalid__"]);
  }
  if (canonical === "bash") {
    return JSON.stringify([
      "bash",
      input.command,
      input.cwd,
      input.run_in_background === true,
      input.timeout ?? input.timeout_ms,
    ]);
  }
  return canonical;
}

// apps/desktop/src/workers/pi/webFetch.ts (R05 每跳重定向前置 Origin 授权蓝图)
export interface WebFetchRedirectHop {
  fromUrl: URL;
  toUrl: URL;
  hopIndex: number;
}

export async function fetchPublicText(
  raw: string,
  options?: {
    signal?: AbortSignal;
    followRedirects?: boolean;
    /**
     * 每一跳跨源重定向发出 HTTP 请求之前强制调用：
     * 仅当用户/策略已授权 toUrl.origin 时返回；拒绝/取消/只读拦截则抛出异常，
     * 保证未授权的 Origin B 收到严格 0 次 HTTP 请求！
     */
    authorizeRedirectHop?: (hop: WebFetchRedirectHop) => Promise<void>;
  },
) {
  const followRedirects = options?.followRedirects ?? true;
  let url = publicUrl(raw); // 强制公网地址、无凭据、仅默认端口 80/443（拒绝 :8443）

  for (let hop = 0; ; hop++) {
    options?.signal?.throwIfAborted();
    // 每一跳独立计算 20s 网络超时，避免跨源审批等待耗尽后续网络超时
    const hopTimeout = AbortSignal.timeout(20_000);
    const hopSignal = options?.signal ? AbortSignal.any([options.signal, hopTimeout]) : hopTimeout;
    const response = await get(url, hopSignal);
    try {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location;
        if (!followRedirects || !location || hop >= MAX_REDIRECTS || !URL.canParse(location, url)) {
          throw new Error("网页重定向未获允许或次数过多");
        }
        // 1. 先校验公网地址、无凭据、仅默认端口（80/443）
        const next = publicUrl(new URL(location, url).href);
        // 2. 禁止 HTTPS -> HTTP 协议降级
        if (url.protocol === "https:" && next.protocol !== "https:") {
          throw new Error("拒绝降级至 HTTP");
        }
        // 3. R05 核心：跨源重定向在发出下一跳 HTTP 请求前必须取得 Origin B 授权！
        if (next.origin.toLowerCase() !== url.origin.toLowerCase()) {
          if (!options?.authorizeRedirectHop) {
            throw new Error(`跨源重定向未配置源站授权处理器：${url.origin} -> ${next.origin}`);
          }
          await options.authorizeRedirectHop({ fromUrl: url, toUrl: next, hopIndex: hop + 1 });
        }
        url = next;
        continue;
      }
      // ... 既有 2xx、content-type、2 MiB 限额与解码逻辑保持不变 ...
    } finally {
      response.destroy();
    }
  }
}
```

- **锁定授权粒度与重定向约束（R05）**：
  1. **仅允许默认端口（`80`/`443`，保持 `webFetch.ts:36` 既有约束）**：任何显式非默认端口（如 `:8443`）无论是初始 URL 还是重定向目标均在发起 HTTP 请求前立即拒绝（交互规范示例同步移除 `:8443`）；
  2. **按 Origin（`scheme://host`）逐跳授权**：同一 Origin 下重定向与后续路径复用本会话授权；重定向至不同 Origin B 且尚未在 `alwaysAllowedTools` 中获批时，在 `webfetch` 工具 `authorizeRedirectHop` 中暂停并经 `approvalWaiter` 弹出单跳确认卡（标明 `Origin A → Origin B`、`editableInput: false`；若 `readOnlySession === true` 则直接拒绝不弹窗）；用户拒绝时直接终止，**Origin B 收到严格 0 次 HTTP 请求**；用户批准后可按需记忆 Origin B（`allow_always`）并继续抓取；
  3. **R05 强制验收测试（基于仓库真实 `apps/desktop/src/workers/agent/webFetch.ts:33–50` `publicUrl` 规则，仅模拟 DNS 与网络请求）**：① `"WebFetch"` 与 `"webfetch"` 首次访问公开 URL 均需确认；② 同源重定向（`https://a.example.com/1` → `https://a.example.com/2`）无二次弹窗成功；③ 跨源重定向拒绝（`https://a.example.com/start` → `302 https://b.example.com/next`）暂停审批，拒绝后断言 Origin A 收到 `1` 次请求、Origin B 服务端记录 **`0` 次请求**、审批触发 `1` 次；④ 跨源重定向批准后 Origin B 收到 `1` 次请求并返回正文；⑤ 非默认端口 `https://a.example.com:8443/doc`（初始及跳转目标）均在发请求前被直接拒绝且 `0` 次请求；⑥ **非法/保留域名独立前置拦截用例**：验证 `https://a.example/1`、`https://b.example/2`（以及回环/内网地址）在发起任何 HTTP 请求或触发重定向审批弹窗之前即被真实 `publicUrl()` 规则直接拒绝（`0` 次 HTTP 请求、`0` 次审批弹窗）。

#### 2) `navisApprovalExtension` 版本化审批（`revision` + `approval.updated`）与权威生命周期（R03 / R06 / R07）

为彻底消除「A 视图改参升级风控期间，B 视图基于旧参数迟到提交批准导致直接执行高危参数」以及「Main `coworkManager.ts:1646` 转发即删 pending + Renderer `useAppStore.ts:1712` 乐观移卡导致校验失败/二次确认丢卡」两类竞态与脱节，Channel B 强制实行**版本号（`revision`）+ 显式动作（`action`）+ 权威终态移卡**协议：

- **Main（`apps/desktop/src/main/coworkManager.ts:1646`）权威生命周期规则**：
  - 在 Main IPC 边界单次运行 `normalizeChannelBDecisionAtIpcBoundary()`：兼容转换遗留 `allowAlways` 字段并剥离，若同时出现相互矛盾的 `decision` 与 `allowAlways`（如 `decision: "allow", allowAlways: true` 或 `decision: "allow_always", allowAlways: false`）则**直接返回 `validation_error` 拒收、不转发给 Worker、不改卡状态**；
  - 转发 Channel B（`kind: "can_use_tool"`）决策给 Worker 时**严禁删除 `this.pendingApprovals.get(approvalId)`**！仅将该项标记 `submitting: true` 并透传单一规范载荷 `{ approvalId, revision, confirmToken, action, decision, reason, updatedInput }`（不含遗留 `allowAlways`）；
  - 收到 Worker 发回的 `CoworkEvent("approval.updated")` 时，原位更新 `pendingApprovals.get(approvalId)`（刷新 `revision`、`confirmToken`、`validationError`、`riskLevel`、`input`、`diffPreview`、`requiresReconfirmation`、`submitting: false`）并透传给所有活跃 Renderer；
  - **仅当收到 Worker 权威 `CoworkEvent("approval.resolved")` 时**，才从 `this.pendingApprovals` 删除并按 `approvalId ↔ toolCallId` 幂等收敛时间线与角标计数。
- **Renderer（`apps/desktop/src/renderer/src/store/useAppStore.ts:1712`）权威生命周期规则**：
  - 点击 Channel B 审批卡按钮时**严禁乐观从 `pendingApprovals` 移除该卡**！仅将卡片置为 `submitting: true` 禁用重复提交；
  - 收到 `approval.updated` 时取消 `submitting`，在原卡内联展示 `validationError`（允许修正后重提）或切换至「风险变更二次确认」（更新新 `revision`/`confirmToken`/`diffPreview`，并保留 `[← 返回修改]`）；
  - **仅当收到权威 `approval.resolved` 时**才移除 Channel B 卡片并收敛时间线工具状态。

```ts
// apps/desktop/src/workers/pi/navisApprovalExtension.ts (R19 + R03 + R06 + R07 完整算法蓝图)
import { randomUUID } from "node:crypto";
import type {
  ExtensionFactory,
  InlineExtension,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import type { CoworkEvent } from "@navis/ipc-contract";
import {
  approvalScope,
  canAllowAlways,
  CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS,
  evaluateToolRisk,
  INTERNAL_AUTO_ALLOW_MCP_TOOLS,
  isMcpTool,
  isNavisMcpTool,
  isSafeReadOnlyBashCommand,
  normalizePolicyToolName,
  SENSITIVE_PATH_PATTERN,
  type McpToolAnnotations,
  type ToolPolicyContext,
  type ToolRiskDecision,
} from "./toolRiskPolicy.js";
import type { ApprovalWaiter } from "./approvalWaiter.js";

const RISK_RANK: Record<ToolRiskDecision["riskLevel"], number> = {
  low: 0,
  medium: 1,
  high: 2,
  destructive: 3,
};

export type ChannelBDecisionAction = "approve" | "reconfirm" | "edit_and_approve" | "reject";

export type ChannelBDecisionAck = (res: {
  ok: boolean;
  errorCode?:
    | "stale_revision"
    | "already_resolved"
    | "validation_error"
    | "reconfirm_required"
    | "invalid_confirm_token"
    | "invalid_action";
  message?: string;
}) => void;

export interface ChannelBBaseUserDecision {
  approvalId: string;
  revision: number;
  confirmToken: string;
  approved?: boolean;
  /** 同步反馈给 Main/IPC 调用方（用于 stale_revision / invalid_confirm_token / invalid_action / validation_error 显式拒收） */
  ackDecision?: ChannelBDecisionAck;
}

/** R06 严格按 action 区分的 Channel B 用户决策判别联合（全链路 Renderer -> Main -> Worker 单一规范授权范围字段：decision） */
export type ChannelBUserDecision =
  | (ChannelBBaseUserDecision & {
      action: "approve",
      decision: "allow" | "allow_always",
      updatedInput?: never,
    })
  | (ChannelBBaseUserDecision & {
      action: "reconfirm",
      decision: "allow",
      updatedInput?: never,
    })
  | (ChannelBBaseUserDecision & {
      action: "edit_and_approve",
      decision: "allow",
      updatedInput: Record<string, unknown>,
    })
  | (ChannelBBaseUserDecision & {
      action: "reject",
      decision?: "deny",
      reason?: string,
      updatedInput?: never,
    });

/** 系统非用户终止路径（Stop 取消 / 超时），与用户决策严格分离，不走用户 action 校验 */
export interface ChannelBSystemTermination {
  approvalId: string;
  cancelled?: boolean;
  timedOut?: boolean;
  reason?: string;
  approved?: false;
  ackDecision?: ChannelBDecisionAck;
}

export type ChannelBDecisionInput = ChannelBUserDecision | ChannelBSystemTermination;

/**
 * R06 IPC 边界单次兼容归一化器（仅由 Main coworkManager.decideApproval 在 IPC 边界调用一次）：
 * - 统一把旧版 `allowAlways` 布尔字段转换为唯一规范字段 `decision` 并剥离 `allowAlways`；
 * - 发现 `decision` 与 `allowAlways` 语义矛盾（如 decision="allow"+allowAlways=true、
 *   decision="allow_always"+allowAlways=false 或 reject+allowAlways=true）立即返回 validation_error 拒收，
 *   保证 0 执行、0 allow_always 缓存写入、0 批准终态，原审批卡保持可操作。
 */
export function normalizeChannelBDecisionAtIpcBoundary(
  raw: Record<string, unknown>,
):
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; errorCode: "validation_error"; message: string } {
  const hasLegacyAllowAlways = "allowAlways" in raw && raw.allowAlways !== undefined;
  if (!hasLegacyAllowAlways) {
    return { ok: true, payload: { ...raw } };
  }
  if (typeof raw.allowAlways !== "boolean") {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "旧版 allowAlways 字段必须为布尔值，已拒绝执行。",
    };
  }
  const legacyScope: "allow" | "allow_always" = raw.allowAlways ? "allow_always" : "allow";
  if ("decision" in raw && raw.decision !== undefined) {
    if (raw.decision !== legacyScope) {
      return {
        ok: false,
        errorCode: "validation_error",
        message: `授权范围字段矛盾（decision="${String(raw.decision)}" 与 allowAlways=${String(raw.allowAlways)} 冲突），已拒绝执行。`,
      };
    }
  }
  if (raw.action === "reject" && raw.allowAlways) {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "reject 动作与 allowAlways=true 矛盾，已拒绝执行。",
    };
  }
  const { allowAlways: _stripped, ...rest } = raw;
  if (rest.action !== "reject" && rest.decision === undefined) {
    rest.decision = legacyScope;
  }
  return { ok: true, payload: rest };
}

export interface ExternalMcpToolIdentity {
  /** 稳定外部 MCP 服务 ID（不随用户改名显示名称而变） */
  serverId: string;
  /** MCP tools/list 返回的原始工具名（如 "query"） */
  rawToolName: string;
}

export interface InputAuditRecord {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  originalInput: Record<string, unknown>;
  editedInput: Record<string, unknown>;
  reconfirmed: boolean;
  finalRevision: number;
}

export interface NavisApprovalExtensionDeps {
  sessionId: string;
  readOnlySession: boolean;
  subagentTaskId?: string;
  /** R19 显式注册就绪哨兵句柄（每次启动/重载由宿主递增期望代次） */
  approvalHandle: ApprovalExtensionHandle;
  getExpectedLoadGeneration: () => number;
  /** R03：仅当 readOnlySession=true 时生效：按稳定 "${serverId}:${rawToolName}" 键入的用户显式可信外部只读 MCP 白名单 */
  trustedReadOnlyExternalMcpTools: ReadonlySet<string>;
  /** R03：查询外部 MCP 工具注册时保存的稳定 { serverId, rawToolName } 元数据（不受服务显示名改名影响） */
  getExternalMcpToolIdentity?: (qualifiedName: string) => ExternalMcpToolIdentity | undefined;
  /** R11 / R23 门控 3：同一次尝试已取消时立即在工具执行入口阻断 */
  isAttemptCancelled?: () => boolean;
  getPolicyContext: (annotations?: McpToolAnnotations) => ToolPolicyContext;
  getToolAnnotations: (toolName: string) => McpToolAnnotations | undefined;
  /** 步骤 1：按工具完整 TypeBox / Zod Schema 严格校验改参后的对象 */
  validateToolInputSchema: (
    toolName: string,
    candidate: unknown,
  ) => { ok: true; value: Record<string, unknown> } | { ok: false; errors: string[] };
  /** 步骤 2：后端路径/挂载/hideGlobs/VM路径/默认端口公网 URL 硬边界校验 */
  validateToolPolicyBounds: (
    toolName: string,
    candidate: Record<string, unknown>,
  ) => { ok: true } | { ok: false; reason: string };
  approvalWaiter: ApprovalWaiter;
  alwaysAllowedTools: Set<string>;
  deniedToolCallIds: Set<string>;
  emitEvent: (ev: CoworkEvent) => void;
  /** 审计回调：持久化并同步原始参数与修改后参数对照记录 */
  onInputMutated?: (record: InputAuditRecord) => void;
}

/** 原地覆写 Pi 可变 event.input 对象（Pi 1.10.0 官方契约：保留同一对象引用，无二次 Schema 重验） */
function mutateEventInputInPlace(
  target: Record<string, unknown>,
  updated: Record<string, unknown>,
): void {
  for (const key of Object.keys(target)) {
    if (!(key in updated)) {
      delete target[key];
    }
  }
  Object.assign(target, updated);
}

/** 兼容 Pi `edit` 工具的 `edits: [{ oldText, newText }]` 与旧版 `old_string`/`new_string` */
function synthesizePiDiffPreview(
  toolName: string,
  input: Record<string, unknown>,
  explicitDiff?: string,
): string | undefined {
  if (explicitDiff) return explicitDiff;
  if (normalizePolicyToolName(toolName) === "edit" && Array.isArray(input.edits)) {
    const hunks: string[] = [];
    for (const item of input.edits.slice(0, 6)) {
      if (!item || typeof item !== "object") continue;
      const oldText = String((item as Record<string, unknown>).oldText ?? "");
      const newText = String((item as Record<string, unknown>).newText ?? "");
      const minus = oldText.split(/\r?\n/).slice(0, 12).map((l) => `- ${l}`);
      const plus = newText.split(/\r?\n/).slice(0, 12).map((l) => `+ ${l}`);
      hunks.push([...minus, ...plus].join("\n"));
    }
    if (hunks.length > 0) return hunks.join("\n---\n").slice(0, 1600);
  }
  return undefined;
}

/** 判断修改参数是否引起风险升级、目标路径/域名变更或新安全提示 */
function requiresEditReconfirmation(
  toolName: string,
  originalDecision: ToolRiskDecision,
  originalInput: Record<string, unknown>,
  recomputedDecision: ToolRiskDecision,
  editedInput: Record<string, unknown>,
): boolean {
  if (RISK_RANK[recomputedDecision.riskLevel] > RISK_RANK[originalDecision.riskLevel]) {
    return true;
  }
  if (recomputedDecision.targetPath !== originalDecision.targetPath) {
    return true;
  }
  if (recomputedDecision.reason && recomputedDecision.reason !== originalDecision.reason) {
    return true;
  }
  if (
    normalizePolicyToolName(toolName) === "webfetch" &&
    approvalScope(toolName, editedInput) !== approvalScope(toolName, originalInput)
  ) {
    return true;
  }
  return false;
}

export function createNavisApprovalExtension(
  deps: NavisApprovalExtensionDeps,
): InlineExtension {
  const factory: ExtensionFactory = (pi) => {
    pi.on("tool_call", async (event: ToolCallEvent, ctx): Promise<ToolCallEventResult | void> => {
      const toolName = event.toolName;
      const canonical = normalizePolicyToolName(toolName);
      const inputObj = (event.input ?? {}) as Record<string, unknown>;

      // -1. R11 / R23 门控 3：同一次尝试已取消或信号已中止时，在工具执行入口立即阻断（0 工具执行）
      if (ctx.signal?.aborted || deps.isAttemptCancelled?.()) {
        return { block: true, reason: `当前尝试已取消，阻断工具执行：${toolName}` };
      }

      // 0. 只读会话（定时巡检 / Explore/Plan/Review 子 Agent）纵深硬阻断（零弹窗，不可由权限模式切换解除）
      if (deps.readOnlySession) {
        if (canonical === "write" || canonical === "edit" || canonical === "task" || canonical === "ask_user") {
          return { block: true, reason: `只读会话禁止调用工具：${toolName}` };
        }
        if (canonical === "bash") {
          const cmd = typeof inputObj.command === "string" ? inputObj.command : "";
          if (!isSafeReadOnlyBashCommand(cmd)) {
            return { block: true, reason: `只读会话硬拒绝非只读命令：${cmd}` };
          }
        }
        const targetPath = typeof inputObj.path === "string"
          ? inputObj.path
          : typeof inputObj.file_path === "string"
            ? inputObj.file_path
            : undefined;
        if (targetPath && SENSITIVE_PATH_PATTERN.test(targetPath)) {
          return { block: true, reason: `只读会话禁止读取敏感路径：${targetPath}` };
        }
        // R03：第三方外部 MCP 必须经注册时保存的稳定 { serverId, rawToolName } 映射拼接 "${serverId}:${rawToolName}" 查表，
        // 严禁直接对易受改名/同名影响的显示限定名执行 .has(toolName)，亦绝不轻信工具自报 readOnlyHint！
        if (isMcpTool(toolName) && !isNavisMcpTool(toolName) && !INTERNAL_AUTO_ALLOW_MCP_TOOLS.has(toolName)) {
          const identity = deps.getExternalMcpToolIdentity?.(toolName);
          const serverId = identity?.serverId?.trim();
          const rawToolName = identity?.rawToolName?.trim();
          const allowlistKey = serverId && rawToolName ? `${serverId}:${rawToolName}` : null;
          if (!allowlistKey || !deps.trustedReadOnlyExternalMcpTools.has(allowlistKey)) {
            return {
              block: true,
              reason: `只读会话拒绝未列入可信只读白名单的外部 MCP 工具：${toolName}${allowlistKey ? ` (${allowlistKey})` : " (缺少 serverId:rawToolName 元数据映射)"}`,
            };
          }
        }
      }

      // 1. Channel A: ops-daemon /mcp 工具由 Go policy.ApprovalGate 独占审批（只读会话通过只读 LeaseClaims 由 Go 按最终展开风险硬拒）
      if (isNavisMcpTool(toolName)) {
        return undefined;
      }

      // 2. Channel C 自门控工具（ask_user / task / stop_task / cowork 目录挂载与提权；Main 侧硬拒 updatedInput）
      if (
        INTERNAL_AUTO_ALLOW_MCP_TOOLS.has(toolName) ||
        CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS.has(toolName) ||
        canonical === "task"
      ) {
        return undefined;
      }

      // 3. Channel B: 评估内置工具与外部第三方 MCP 风险（复用共享 normalizePolicyToolName）
      const annotations = deps.getToolAnnotations(toolName);
      const policyCtx = deps.getPolicyContext(annotations);
      const decision = evaluateToolRisk(toolName, inputObj, policyCtx);

      if (!decision.needsApproval) {
        return undefined;
      }

      // R03 二次兜底：只读会话下任何需要交互审批的 Channel B 调用均直接拒绝，绝不弹出审批卡
      if (deps.readOnlySession) {
        return {
          block: true,
          reason: `只读会话禁止触发交互审批操作（${toolName}）：${decision.reason ?? "需写/高危权限"}`,
        };
      }

      // 4. Channel B 版本化审批循环（R06 + R07）：
      // 稳定 approvalId + 单调递增 revision + 一次性 confirmToken；
      // 任何校验失败或风险升级均经跨进程 approval.updated 原位刷新，仅权威终态发射唯一 1 次 approval.resolved！
      const originalInput = structuredClone(inputObj);
      const approvalId = `apr-${randomUUID().slice(0, 12)}`;
      let revision = 1;
      let confirmToken = randomUUID();
      let currentInput = structuredClone(inputObj);
      let currentDecision = decision;
      let isReconfirmation = false;

      const emitResolved = (
        outcome: "approved" | "rejected" | "cancelled" | "timed_out",
        extra?: { reason?: string; edited?: boolean; editedInput?: Record<string, unknown> },
      ) => {
        deps.emitEvent({
          type: "approval.resolved",
          sessionId: deps.sessionId,
          timestamp: new Date().toISOString(),
          approvalId,
          toolCallId: event.toolCallId,
          outcome,
          ...(extra?.reason ? { reason: extra.reason } : {}),
          ...(extra?.edited ? { edited: true, originalInput, editedInput: extra.editedInput } : {}),
        });
      };

      const emitUpdated = (
        status: "validation_error" | "reconfirm_required",
        validationError?: string,
      ) => {
        const diffPreview = synthesizePiDiffPreview(toolName, currentInput, currentDecision.diffPreview);
        deps.emitEvent({
          type: "approval.updated",
          sessionId: deps.sessionId,
          timestamp: new Date().toISOString(),
          approvalId,
          toolCallId: event.toolCallId,
          revision,
          confirmToken,
          status,
          ...(validationError ? { validationError } : {}),
          riskLevel: currentDecision.riskLevel,
          riskReason: currentDecision.reason,
          title: deps.subagentTaskId
            ? `[子任务] ${currentDecision.title}`
            : isReconfirmation
              ? `[风险变更二次确认] ${currentDecision.title}`
              : currentDecision.title,
          summary: currentDecision.summary,
          input: structuredClone(currentInput),
          ...(isReconfirmation ? { originalInput } : {}),
          ...(diffPreview ? { diffPreview } : {}),
          editableInput: true,
          requiresReconfirmation: isReconfirmation,
        });
      };

      const buildPendingPayload = () => {
        const diffPreview = synthesizePiDiffPreview(toolName, currentInput, currentDecision.diffPreview);
        return {
          id: approvalId,
          sessionId: deps.sessionId,
          requestId: approvalId,
          toolCallId: event.toolCallId,
          revision,
          confirmToken,
          kind: currentDecision.kind, // Channel B: "can_use_tool"
          editableInput: true,
          requiresReconfirmation: isReconfirmation,
          toolName,
          title: deps.subagentTaskId
            ? `[子任务] ${currentDecision.title}`
            : isReconfirmation
              ? `[风险变更二次确认] ${currentDecision.title}`
              : currentDecision.title,
          summary: currentDecision.summary,
          riskReason: currentDecision.reason,
          input: structuredClone(currentInput),
          ...(isReconfirmation ? { originalInput } : {}),
          ...(diffPreview ? { diffPreview } : {}),
          riskLevel: currentDecision.riskLevel,
          ...(currentDecision.targetPath ? { targetPath: currentDecision.targetPath } : {}),
          createdAt: new Date().toISOString(),
        };
      };

      deps.approvalWaiter.openApproval(buildPendingPayload());

      while (true) {
        const resolution: ChannelBDecisionInput = await deps.approvalWaiter.waitNextDecision(
          approvalId,
          ctx.signal,
        );

        // 4a. 系统非用户终止路径：Stop 取消 / 超时（独立于用户判别联合，立即终结并释放）
        if (
          ("cancelled" in resolution && resolution.cancelled) ||
          ("timedOut" in resolution && resolution.timedOut)
        ) {
          const outcome =
            "cancelled" in resolution && resolution.cancelled ? "cancelled" : "timed_out";
          deps.approvalWaiter.closeApproval(approvalId);
          emitResolved(outcome, { reason: resolution.reason });
          return {
            block: true,
            reason: `操作未获批准（${outcome}）${toolName}。`,
          };
        }

        // 4b. R06 强制校验：所有用户交互决策均必须显式携带当前 revision、非空匹配 confirmToken、合法判别 action 与单一规范授权范围字段 decision
        //     严禁对缺失 confirmToken 或缺失 action 做任何自动推断/回退；严禁在 Worker 内 OR 合并 decision 与旧版 allowAlways！
        const raw = resolution as unknown as Record<string, unknown>;
        const rawRevision = raw.revision;
        const rawToken = raw.confirmToken;
        const rawAction = raw.action;
        const rawUpdatedInput = raw.updatedInput;
        const hasUpdatedInput = "updatedInput" in raw && rawUpdatedInput !== undefined;
        const ackDecision = resolution.ackDecision;

        if (typeof rawToken !== "string" || rawToken.length === 0) {
          const msg = "审批决策缺少必填 confirmToken，已拒绝执行。";
          ackDecision?.({ ok: false, errorCode: "invalid_confirm_token", message: msg });
          emitUpdated(
            isReconfirmation ? "reconfirm_required" : "validation_error",
            isReconfirmation ? undefined : msg,
          );
          continue;
        }
        if (typeof rawRevision !== "number" || rawRevision !== revision) {
          ackDecision?.({
            ok: false,
            errorCode: "stale_revision",
            message: `审批版本已过期（收到 rev=${String(rawRevision)}，当前 rev=${revision}），已拒绝执行。`,
          });
          // 同步刷新最新卡片状态给落后视图，绝不执行、不写缓存、不发 approval.resolved
          emitUpdated(isReconfirmation ? "reconfirm_required" : "validation_error");
          continue;
        }
        if (rawToken !== confirmToken) {
          const msg = "审批确认令牌 confirmToken 无效或已失效，已拒绝执行。";
          ackDecision?.({ ok: false, errorCode: "invalid_confirm_token", message: msg });
          emitUpdated(
            isReconfirmation ? "reconfirm_required" : "validation_error",
            isReconfirmation ? undefined : msg,
          );
          continue;
        }
        if (
          rawAction !== "approve" &&
          rawAction !== "reconfirm" &&
          rawAction !== "edit_and_approve" &&
          rawAction !== "reject"
        ) {
          const msg = `审批决策缺少或包含非法显式动作 action（收到 ${String(rawAction)}），已拒绝执行。`;
          ackDecision?.({ ok: false, errorCode: "invalid_action", message: msg });
          emitUpdated(
            isReconfirmation ? "reconfirm_required" : "validation_error",
            isReconfirmation ? undefined : msg,
          );
          continue;
        }
        const action: ChannelBDecisionAction = rawAction;

        // R06 纵深校验：旧版 allowAlways 字段必须在 Main IPC 边界单次校验并剥离；
        // 若 Worker 直接收到任何含 allowAlways 的未归一化/矛盾载荷（如 decision="allow"+allowAlways=true 或 decision="allow_always"+allowAlways=false），
        // 一律直接返回 validation_error 拒收（0 执行、0 缓存、0 批准终态，原卡保持可操作）！
        if ("allowAlways" in raw && raw.allowAlways !== undefined) {
          const msg =
            "Worker 仅接受单一规范授权范围字段 decision，拒绝携带旧版或矛盾 allowAlways 字段的载荷。";
          ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
          emitUpdated(
            isReconfirmation ? "reconfirm_required" : "validation_error",
            isReconfirmation ? undefined : msg,
          );
          continue;
        }

        const canonicalDecision = raw.decision;
        const wantsAllowAlways = canonicalDecision === "allow_always";

        // 4c. 显式拒绝（禁止与 updatedInput / decision="allow"|"allow_always" / approved=true 矛盾）
        if (action === "reject") {
          if (
            hasUpdatedInput ||
            canonicalDecision === "allow" ||
            canonicalDecision === "allow_always" ||
            raw.approved === true
          ) {
            const msg = "reject 动作禁止携带 updatedInput、allow/allow_always 或 approved=true 等矛盾字段。";
            ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
            emitUpdated(
              isReconfirmation ? "reconfirm_required" : "validation_error",
              isReconfirmation ? undefined : msg,
            );
            continue;
          }
          const rejectReason = typeof raw.reason === "string" ? raw.reason : undefined;
          deps.approvalWaiter.closeApproval(approvalId);
          ackDecision?.({ ok: true });
          emitResolved("rejected", { reason: rejectReason });
          deps.deniedToolCallIds.add(event.toolCallId);
          return {
            block: true,
            reason: rejectReason?.trim()
              ? `用户拒绝执行 ${toolName}：${rejectReason.trim()}`
              : `用户未批准执行 ${toolName}（rejected）。请尊重决定，不要重复尝试同一操作。`,
          };
        }

        // 4d. 普通批准 ("approve") / 升险后显式二次确认 ("reconfirm")：仅认单一规范字段 decision，严禁携带 updatedInput 或语义矛盾字段！
        if (action === "approve" || action === "reconfirm") {
          if (
            raw.approved === false ||
            canonicalDecision === "deny" ||
            (action === "approve" && canonicalDecision !== "allow" && canonicalDecision !== "allow_always") ||
            (action === "reconfirm" && canonicalDecision !== undefined && canonicalDecision !== "allow" && canonicalDecision !== "allow_always")
          ) {
            const msg = `动作 "${action}" 的授权范围字段 decision（收到 ${String(canonicalDecision)}）非法或与 approved=false 矛盾，已拒绝执行。`;
            ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
            emitUpdated(
              isReconfirmation ? "reconfirm_required" : "validation_error",
              isReconfirmation ? undefined : msg,
            );
            continue;
          }
          // 拦截矛盾载荷：仅 edit_and_approve 允许携带 updatedInput（杜绝 approve/reconfirm 夹带改参 + allow_always 放行原参并污染缓存）
          if (hasUpdatedInput) {
            const msg = `动作 "${action}" 禁止携带 updatedInput（仅 edit_and_approve 允许修改参数），已拒绝执行。`;
            ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
            emitUpdated(
              isReconfirmation ? "reconfirm_required" : "validation_error",
              isReconfirmation ? undefined : msg,
            );
            continue;
          }
          // 处于二次确认态时，旧视图发出的普通 "approve" 必须被硬拒（仅接受显式 action: "reconfirm"）
          if (isReconfirmation && action !== "reconfirm") {
            ackDecision?.({
              ok: false,
              errorCode: "reconfirm_required",
              message: "参数变更已触发风险二次确认，请核对最新参数后点击确认执行。",
            });
            emitUpdated("reconfirm_required");
            continue;
          }
          // 非二次确认态拒绝凭空提交 "reconfirm"
          if (!isReconfirmation && action === "reconfirm") {
            const msg = "当前审批未处于二次确认态，禁止提交 action: \"reconfirm\"。";
            ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
            emitUpdated("validation_error", msg);
            continue;
          }
          // 二次确认态（参数已被修改）严禁写入 allow_always
          if (isReconfirmation && wantsAllowAlways) {
            const msg = "带参数修改的审批禁止设为“本次会话总是允许”，请使用单次允许。";
            ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
            emitUpdated("validation_error", msg);
            continue;
          }

          deps.approvalWaiter.closeApproval(approvalId);
          ackDecision?.({ ok: true });
          emitResolved("approved", {
            edited: isReconfirmation,
            ...(isReconfirmation ? { editedInput: currentInput } : {}),
          });

          if (
            !isReconfirmation &&
            action === "approve" &&
            wantsAllowAlways &&
            canAllowAlways(currentDecision.riskLevel)
          ) {
            deps.alwaysAllowedTools.add(approvalScope(toolName, currentInput));
          }

          if (isReconfirmation) {
            mutateEventInputInPlace(inputObj, currentInput);
            deps.onInputMutated?.({
              approvalId,
              toolCallId: event.toolCallId,
              toolName,
              originalInput,
              editedInput: currentInput,
              reconfirmed: true,
              finalRevision: revision,
            });
          }
          return undefined;
        }

        // 4e. action === "edit_and_approve"（含二次确认态点击 [← 返回修改] 重新提交）：严格重跑 Step 1–3
        if (raw.approved === false || raw.decision === "deny") {
          const msg = "edit_and_approve 与 approved=false / decision=deny 矛盾，已拒绝执行。";
          ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
          emitUpdated("validation_error", msg);
          continue;
        }
        if (wantsAllowAlways) {
          const msg = "带参数修改的审批禁止设为“本次会话总是允许”，请使用单次允许。";
          ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
          emitUpdated("validation_error", msg);
          continue;
        }
        if (!hasUpdatedInput || typeof rawUpdatedInput !== "object" || rawUpdatedInput === null || Array.isArray(rawUpdatedInput)) {
          const msg = "edit_and_approve 缺少合法对象类型的修改后参数 updatedInput。";
          ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
          emitUpdated("validation_error", msg);
          continue;
        }

        // Step 1: 完整工具 Schema 校验（TypeBox / Zod）
        const schemaCheck = deps.validateToolInputSchema(toolName, rawUpdatedInput);
        if (!schemaCheck.ok) {
          const msg = `修改后的参数不符合工具 Schema：${schemaCheck.errors.join("; ")}`;
          ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
          emitUpdated("validation_error", msg);
          continue;
        }
        const validatedInput = schemaCheck.value;

        // Step 2: 重算风险与路径/Shell/默认端口 URL 安全边界
        const boundsCheck = deps.validateToolPolicyBounds(toolName, validatedInput);
        if (!boundsCheck.ok) {
          const msg = `修改后的参数违反安全策略边界：${boundsCheck.reason}`;
          resolution.ackDecision?.({ ok: false, errorCode: "validation_error", message: msg });
          emitUpdated("validation_error", msg);
          continue;
        }
        const recomputedDecision = evaluateToolRisk(toolName, validatedInput, {
          ...policyCtx,
          alwaysAllowedTools: undefined, // 二次风控评估严禁跳过风险定级
        });

        // Step 3: 若风险升级或路径/域名/策略变化 -> 递增 revision、轮换 confirmToken、原位发 approval.updated(reconfirm_required)
        if (
          requiresEditReconfirmation(
            toolName,
            decision,
            originalInput,
            recomputedDecision,
            validatedInput,
          )
        ) {
          revision += 1;
          confirmToken = randomUUID();
          currentInput = structuredClone(validatedInput);
          currentDecision = recomputedDecision;
          isReconfirmation = true;
          deps.approvalWaiter.updateApproval(approvalId, buildPendingPayload());
          resolution.ackDecision?.({ ok: true });
          emitUpdated("reconfirm_required");
          continue;
        }

        // Step 4: Schema 与风控均通过且无风险升级 -> 关闭等待器并发射唯一 1 次权威 approval.resolved(approved)
        deps.approvalWaiter.closeApproval(approvalId);
        resolution.ackDecision?.({ ok: true });
        emitResolved("approved", {
          edited: true,
          editedInput: validatedInput,
        });

        // Step 5: 原地变更 event.input、双参留痕审计并单次执行（绝不写入 alwaysAllowedTools）
        mutateEventInputInPlace(inputObj, validatedInput);
        deps.onInputMutated?.({
          approvalId,
          toolCallId: event.toolCallId,
          toolName,
          originalInput,
          editedInput: validatedInput,
          reconfirmed: false,
          finalRevision: revision,
        });
        return undefined;
      }
    });

    // R19：仅在 pi.on("tool_call", ...) 成功注册完毕后标记本加载代次就绪
    deps.approvalHandle.markRegistered(deps.getExpectedLoadGeneration());
  };

  return {
    name: NAVIS_APPROVAL_EXTENSION_NAME,
    factory,
  };
}
```

- **R06 强制验收测试矩阵**：
  1. **旧视图迟到批准拦截**：A 视图基于 `revision: 1` 将参数改为高危版本（Worker 递增至 `revision: 2`、轮换 `confirmToken` 并发 `approval.updated(status: "reconfirm_required")`），随后 B 视图提交基于 `revision: 1` 的 `{ action: "approve", revision: 1, confirmToken: oldToken }` → 断言 Worker 返回 `stale_revision`、工具执行次数 `0`、不发 `approval.resolved`、卡片仍维持 `revision: 2` 等待显式 `reconfirm`；
  2. **缺令牌 / 错令牌 / 缺动作硬拒**：风险升级至 `revision: 2` 后分别提交 ① 缺 `confirmToken` 且缺 `action`（即便 `revision: 2, approved: true, decision: "allow"`）、② 仅缺 `confirmToken`（含 `action: "reconfirm"`）、③ 仅缺 `action`（含正确 `confirmToken`）、④ 伪造错误 `confirmToken` → 全部断言返回 `ok: false`、**`0` 次工具执行、`0` 次 `allow_always` 缓存写入、无 `approval.resolved(approved)`、`reconfirmed === false`**；
  3. **矛盾载荷拦截（矛盾 `decision` vs `allowAlways`、普通 `approve` 夹带编辑与 `allow_always` / `reconfirm` 夹带编辑 / `edit_and_approve` 请求 `allow_always`）**：① 固定有效 `revision`/`confirmToken`/`action: "approve"`，分别提交 `{ decision: "allow", allowAlways: true }` 与 `{ decision: "allow_always", allowAlways: false }` → 断言 IPC 边界归一化器与 Worker 均返回 `validation_error` 硬拒、**`0` 次工具执行、`0` 次 `allow_always` 缓存写入、`0` 次批准终态，原审批卡保持打开且可操作**，随后提交干净单字段 `{ action: "approve", decision: "allow" }` 单次执行成功且缓存仍为空；② 提交 `{ action: "approve", revision: 1, confirmToken, decision: "allow_always", updatedInput }`（及单次 `decision: "allow"` + `updatedInput`）→ 断言硬拒 `validation_error`、**`0` 次执行、`0` 缓存写入、无批准终态**（绝不忽略 `updatedInput` 批准原参数）；③ 提交 `{ action: "reconfirm", revision: 2, confirmToken, updatedInput }` → 断言硬拒、**`0` 次执行**；④ 提交 `{ action: "edit_and_approve", decision: "allow_always", updatedInput }` → 断言硬拒、**`0` 次执行、`0` 缓存写入**；
  4. **非法改参原位报错与重提成功**：提交缺必填字段或越界路径的 `edit_and_approve` → 断言 Main 与 Renderer **均未移卡**，Worker 发回 `approval.updated(status: "validation_error", validationError, revision, confirmToken)` 原位展示错误且工具执行次数 `0`；用户修正参数后重提 → 工具执行 `1` 次并发射唯一 `approval.resolved("approved")` 后卡片消失；
  5. **合法显式 `reconfirm` 单次执行、重复确认幂等与 Stop 并发竞态**：使用最新 `revision: 2` + `confirmToken` 提交显式 `{ action: "reconfirm" }`（无 `updatedInput`、无 `allowAlways`）→ 断言工具严格执行 `1` 次、`alwaysAllowedTools.size === 0`、审计 `reconfirmed === true`、仅 `1` 个 `approval.resolved`；重复提交返回 `already_resolved`；`reconfirm` 与 Stop `AbortSignal` 并发到达时原子单一胜出者收敛。

### 5.3 Channel C 专项护栏：`fsguard` `upgrade_rwd` 与宿主机目录挂载

- **被动触发（`fs_delete_blocked`）**：VM 内 `fsguard` 拦截 `rw` 目录删除并返回 `EACCES (-32021)`，同时通过 `vmproto` 推送 `fs_delete_blocked` 控制帧（永不丢帧）→ Main `CoworkManager.handleVmEvent` 弹出 `kind: "upgrade_rwd"` 审批卡（`editableInput: false`）；工具返回 `[EACCES] ... (Hint: call mcp__cowork__allow_cowork_file_delete ...)` 提示模型等待或显式请求提权。用户批准 `upgrade_rwd` 后，Main **先**调用 `updateFolderMountMode("rwd")`（同时刷新 `vmClient.mountPath` 与向 Pi Worker 发送 `update_mounts`），确保后续任何操作立即可见 `rwd` 权限；若调用方在 `upgrade_rwd` 审批中传入 `updatedInput`，Main `decideApproval()` 立即硬拒。
- **主动触发（`mcp__cowork__allow_cowork_file_delete` / `mcp__cowork__request_cowork_directory`）**：列入 `INTERNAL_AUTO_ALLOW_MCP_TOOLS`，客户端 `tool_call` 不重复弹窗，直接进入 Main `coworkSdkServer.ts` 的专用弹窗 / 原生文件夹选择器，支持响应 `AbortSignal` 取消。
- **并行多工具审批体验**：Pi 1.10.0 `executeToolCallsParallel` 会按序逐个执行 `prepareToolCall`（触发 `tool_call`），随后将所有获批工具并发 `Promise.all` 执行——既避免了单回合弹出 N 张叠加审批卡造成用户混乱，又保留了只读/已放行工具的并发执行性能。

### 5.4 Go `ops-daemon` 审批策略与终态广播前置安全修复（R02 + R03 + R07，独立前置 + `npm run build:go`）

本节定义的三项 Go 侧安全与契约修复**独立且前置实施**（须在 Phase 1 正式切换 Worker 之前完成并合入，且每次改动 `services/ops-daemon/**/*.go` 后**必须在同一任务内执行 `npm run build:go`** 刷新 `services/bin/navis-ops-daemon(.exe)`）：

#### 1) R02 (P0)：PROD 目标风险判定（含查询失败 Fail-Closed）与跨环境自动授权隔离

- **现状漏洞**：`services/ops-daemon/internal/policy/gate.go:154` 仅以 `sessionKey := sessionID + ":" + toolName` 查询与写入 `allowAlways` 缓存，且 `k8s_tools.go:554` 等 K8s 变更工具仅传 `ClusterID` 未做生产集群风险升级。同一会话在 Dev 集群选择「本会话允许」后，调用同一工具操作另一 Dev 集群或 PROD 集群会直接命中缓存跳过审批。
- **确定性修复规范**：
  1. **查缓存前基于可信元数据判定 PROD 目标（元信息查询失败一律 Fail-Closed 禁用自动授权）**：
     - 扩展 `policy.ApprovalMeta` 与 `store.Approval`：新增 `TargetScope string`（统一格式 `"k8s:" + clusterId` 或 `"ssh:" + hostId`）、`IsProdTarget bool`、`ToolCallID string`；
     - 在 `services/ops-daemon/internal/mcp/k8s_tools.go` 新增 `isProdK8sCluster(ctx, clusterID) (isProd bool, known bool)`（镜像 `apps/desktop/src/renderer/src/lib/opsTheme.ts` `isProdEnv` 与 `ssh_validators.go` `IsProdSSHHost`：读取可信 `ClusterSummary.CustomLabels["env"|"environment"]`、`Alias`、`Name`、`ContextName`，绝不轻信模型参数），所有 K8s 变更工具（`k8s_scale`、`k8s_rollout_restart`、`k8s_apply_yaml_diff`、`k8s_cordon`、`k8s_helm_upgrade`、`k8s_read_secret_values`）均填充 `TargetScope: "k8s:" + in.ClusterID` 与 `IsProdTarget: isProd`（SSH 工具填充 `TargetScope: "ssh:" + in.HostID` 与 `IsProdTarget: isProd`）；
     - 在 `policy.ApprovalGate` 注入可信环境分类器 `SetProdTargetClassifier(fn func(ctx context.Context, targetScope string) (isProd bool, err error))`，确保 `authorize(...)` **在查询 `g.allowAlways` 之前**独立复核：
       - 若 `classifyProd(ctx, targetScope)` 返回 `err != nil`（例如集群/主机元信息查询失败、记录缺失或存储异常），按 **Fail-Closed 原则设 `envLookupFailed = true`**：**立即禁用 `allow_always` 的读写（本次必须弹窗确认）并在服务端拒绝该审批的 `DecisionAllowAlways`**，绝不因查不到元数据而静默退化为非 PROD 自动放行！
       - 凡 `isProd && risk != RiskReadOnly` 均将风险提升至 `RiskDestructive` 并置 `IsProdTarget: true`。
  2. **按会话、目标与工具三维隔离缓存键**：
     - 缓存键硬改写为 **`cacheKey := workspaceSessionID + ":" + targetScope + ":" + toolName`**（例如 `sess-1:k8s:dev-a:k8s_scale`、`sess-1:ssh:host-dev-1:ssh_sftp_write_diff`）；
     - 若 K8s/SSH 变更工具缺少非空 `targetScope`，或 `envLookupFailed == true`，按 fail-closed 原则禁止读写 `allowAlways`。
  3. **PROD 变更与未核实环境彻底禁读、禁写、服务端硬拒 `allow_always`**：
     - **禁读**：`authorize()` 在 `isProdMutation || envLookupFailed || risk == RiskDestructive` 时直接跳过 `g.allowAlways` 查找，每次必弹窗；
     - **禁写**：收到 `DecisionAllowAlways` 时，若 `isProdMutation || envLookupFailed || risk == RiskDestructive`，严禁写入 `g.allowAlways`；
     - **服务端 API 硬拒**：`policy/gate.go` `Decide()` 与 `api/server.go` `POST /api/approvals/:id/decide` 校验 `if decision == DecisionAllowAlways && (rec.RiskLevel == RiskDestructive || rec.IsProdTarget || rec.EnvUnverified) { return store.Approval{}, ErrAllowAlwaysDisallowed }`（返回 HTTP `400 Bad Request`），即使绕过前端直接调 REST API 也必然失败；同时 `handleDecideApproval` 显式拒绝请求体中的 `updatedInput` 字段（R06）。

```go
// services/ops-daemon/internal/policy/gate.go (R02 + R03 + R07 核心流程蓝图)
func (g *ApprovalGate) authorize(
    ctx context.Context,
    workspaceSessionID, taskScope, toolName, risk string,
    meta ApprovalMeta,
    inputBytes []byte,
) (string, error) {
    targetScope := normalizeTargetScope(meta.TargetScope, meta.ClusterID)
    classifiedProd, envErr := g.classifyProd(ctx, targetScope)
    envLookupFailed := targetScope != "" && envErr != nil
    isProd := meta.IsProdTarget || classifiedProd
    if isProd && risk != RiskReadOnly {
        risk = RiskDestructive // 查缓存前即锁定 PROD 变更风险，逐次确认、禁 allow_always
    }

    // R03: 可信只读身份（仅绑定自当前请求 LeaseClaims 或根会话只读标记，不改写父会话）按最终展开风险直接硬拒
    if ReadOnlySessionFromContext(ctx) && risk != RiskReadOnly {
        return DecisionDeniedReadOnly, fmt.Errorf("%w: %s (risk=%s)", ErrReadOnlySessionBlocked, toolName, risk)
    }

    if risk == RiskReadOnly {
        return "auto_allow", nil
    }

    // R02: 三维隔离缓存键；PROD、Destructive、环境元信息查询失败或空 targetScope 一律禁读写 allowAlways
    allowCacheEligible := !isProd && !envLookupFailed && risk != RiskDestructive && workspaceSessionID != "" && targetScope != ""
    cacheKey := workspaceSessionID + ":" + targetScope + ":" + toolName
    if allowCacheEligible {
        g.mu.Lock()
        allowed := g.allowAlways[cacheKey]
        g.mu.Unlock()
        if allowed {
            return DecisionAllowAlways, nil
        }
    }

    // ... 持久化 store.Approval（含 WorkspaceSessionID, TaskScope, TargetScope, IsProdTarget, EnvUnverified, InvocationID, ToolCallID），发布 EventApprovalRequested ...
    // R07: Decide / CancelByInvocation / timer.C / ctx.Done() 共享原子 CAS 状态迁移（仅首个胜出者写库并发布 EventApprovalDecided）
}
```

#### 2) R03 (P1)：全入口可信 `LeaseClaims`（`/api/leases` + `/api/mcp-leases`）、根会话登记所有权、Fail-Closed 工作区解析（禁回退 `defaultWS`）与父子权限隔离

- **现状漏洞（实核工作区源码）**：
  1. `apps/desktop/src/main/coworkManager.ts:2627` 在无密本地模型等场景会调用独立入口 `POST /api/mcp-leases`（`services/ops-daemon/internal/api/server.go:418`），而当前 `s.mcpLeases` 仅为 `map[string]string`、`validMCPLeaseToken`（`api/server.go:114`）与 `mcp.Server.tokenValidator`（`mcp/server.go:50`）都只返回单个 `sessionID` 字符串，完全丢失 `readOnly` 与 `workspaceSessionId` / `taskScope` 区分；
  2. `mcp/server.go:137` 优先采用未经核验的 `X-Navis-Session-Id` 请求头覆盖租约身份，且 `resolveWorkspace(ctx)`（`mcp/server.go:146`）在根记录不存在、数据库报错或目录为空时回退返回 `s.defaultWS`——而 Main（`opsDaemonClient.ts:582–593`）把 `dataDir/sessions` 作为默认目录传给 `navis-ops-daemon`（`main.go:161`），`navis_workspace_info`（`mcp/server.go:180–196`）会直接列出该公共父目录造成**跨会话目录枚举**（只读权限无法阻挡此泄漏）；同时现有全量写入接口 `POST /api/sessions`（`api/server.go:485–504`）与 `Store.UpsertSession`（`store/store.go:626–666`）会在冲突时补默认值并覆盖 `title`、`harness`、`profile_id`、`model`、`sandbox_mode`、`permission_mode`、`status`、`mounts_json`，绝不可仅凭 3 个身份字段反复调用；此外现有 `SessionIDFromContext(ctx)`（`mcp/server.go:30`）只读旧键 `ctxKeySessionID{}`，被 `ssh_tools_mutating.go:87` 等工具直接调用，若注入端仅写新键会导致审批/审计拿到空会话 ID；
  3. 此前子 Agent 蓝图在申请租约之后才构造 `taskScope`，且对无密本地模型可能误把模型哨兵 `"navis-local-no-key"` 传给 `/mcp`；同时第三方外部 MCP 只读白名单在 L2197 按 `serverId:toolName` 定义，而此前 `navisApprovalExtension` 却直接对含服务显示名的限定名（`mcpToolAggregator.ts:357`：`mcp__${serverName}__${toolName}`）执行 `.has(toolName)`，存在同名碰撞与服务改名失配风险。
- **确定性修复规范**：
  1. **非破坏身份登记所有权（专用 `POST /api/sessions/identity` + `RegisterSessionIdentity`，绝不覆盖已有元数据，双租约入口签发前强制复核）**：
     - **谁负责登记根会话与如何保留原元数据**：Electron Main `CoworkManager` 是登记根会话身份 `{ id: workspaceSessionId, workspaceDir, readOnly }` 的唯一权威方——在创建、恢复、更新任意 Cowork 会话（含普通会话、Cron 只读会话与父会话派发子任务之前），Main **必须在调用 `POST /api/leases` 或 `POST /api/mcp-leases` 之前**先经 `opsDaemonClient.registerSessionIdentity()` 调用 Go 新增的**专用非破坏身份登记接口 `POST /api/sessions/identity`**（`handleRegisterSessionIdentity` → `s.store.RegisterSessionIdentity(ctx, id, workspaceDir, readOnly)`）。严禁以 3 字段去调用会重置全列的 `handleUpsertSession` / `s.store.UpsertSession`！
     - **仅更新身份列、完整保留其余元数据列**：`RegisterSessionIdentity` 使用 `INSERT ... ON CONFLICT(id) DO UPDATE SET workspace_dir = excluded.workspace_dir, read_only = excluded.read_only, updated_at = excluded.updated_at`，冲突时**100% 保留已有会话的 `title`、`harness`、`profile_id`、`model`、`sandbox_mode`、`permission_mode`、`status`、`mounts_json`、`created_at`**；且根 `read_only` 严格由 Main 持有的根会话权威记录决定（临时只读子任务绝不以 `readOnly: true` 覆盖可写父会话）。
     ```go
     // services/ops-daemon/internal/store/store.go & api/server.go (R03 非破坏根会话身份登记蓝图)
     var ErrInvalidSessionIdentity = errors.New("store: session id and workspaceDir are required")

     // RegisterSessionIdentity 仅维护身份列（id / workspace_dir / read_only / updated_at），
     // 对已有会话冲突时 100% 保留原 title / harness / profile_id / model / sandbox_mode / permission_mode / status / mounts_json！
     func (s *Store) RegisterSessionIdentity(ctx context.Context, id, workspaceDir string, readOnly bool) error {
         id = strings.TrimSpace(id)
         workspaceDir = strings.TrimSpace(workspaceDir)
         if id == "" || workspaceDir == "" {
             return ErrInvalidSessionIdentity
         }
         now := formatTime(time.Now().UTC())
         roInt := 0
         if readOnly {
             roInt = 1
         }
         _, err := s.db.ExecContext(ctx, `
     INSERT INTO sessions (
         id, title, harness, profile_id, model, workspace_dir, sandbox_mode,
         permission_mode, status, mounts_json, read_only, created_at, updated_at
     ) VALUES (?, 'New Cowork Session', 'pi', '', '', ?, 'vm', 'auto', 'idle', '[]', ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
         workspace_dir = excluded.workspace_dir,
         read_only     = excluded.read_only,
         updated_at    = excluded.updated_at
     `, id, workspaceDir, roInt, now, now)
         return err
     }

     // POST /api/sessions/identity — 供 Main 在签发 /api/leases 与 /api/mcp-leases 之前登记根会话身份（不触发全量覆盖与默认标题重置）
     func (s *Server) handleRegisterSessionIdentity(w http.ResponseWriter, r *http.Request) {
         var req struct {
             ID           string `json:"id"`
             WorkspaceDir string `json:"workspaceDir"`
             ReadOnly     bool   `json:"readOnly"`
         }
         if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
             writeErr(w, http.StatusBadRequest, err)
             return
         }
         if strings.TrimSpace(req.ID) == "" || strings.TrimSpace(req.WorkspaceDir) == "" {
             writeErr(w, http.StatusBadRequest, store.ErrInvalidSessionIdentity)
             return
         }
         if err := s.store.RegisterSessionIdentity(r.Context(), req.ID, req.WorkspaceDir, req.ReadOnly); err != nil {
             writeErr(w, http.StatusInternalServerError, err)
             return
         }
         writeJSON(w, http.StatusOK, map[string]any{
             "id":           strings.TrimSpace(req.ID),
             "workspaceDir": strings.TrimSpace(req.WorkspaceDir),
             "readOnly":     req.ReadOnly,
         })
     }
     ```
     - **双租约入口签发前置强校验**：Go **`POST /api/leases`**（`api/server.go:394`）与 **`POST /api/mcp-leases`**（`api/server.go:418`）在签发任意携带 `sessionId` 的租约前，均必须先查询 `s.store.GetSession(ctx, sessionId)` 验证该根会话记录存在且 `strings.TrimSpace(sess.WorkspaceDir) != ""`（记录缺失返 `404` / `ErrWorkspaceNotFound`，空目录返 `400`，Store 报错返 `503` / `ErrSessionStoreUnavailable`；**绝不签发指向未登记根会话的租约**）。
  2. **先分配 `taskScope` 身份，再申请任意租约**：子 Agent（`PiSubagentOrchestrator`）与定时任务（`runScheduleNow`）一律先生成不可变身份 `{ workspaceSessionId, taskScope, readOnly }`（主会话/Cron：`taskScope = workspaceSessionId`；子 Agent：`taskScope = "${workspaceSessionId}:${taskId}"`），再向 Main / Go 申请模型租约与 MCP 租约。
  3. **升级 Go 双租约入口与校验器为完整 `LeaseClaims`**：
     ```go
     // services/ops-daemon/internal/mcp/server.go & api/server.go (R03 统一租约声明)
     type LeaseClaims struct {
         WorkspaceSessionID string // SQLite 中已登记的父/根 Cowork 会话 ID（用于 resolveWorkspace 与审批/事件路由）
         TaskScope          string // 具体执行作用域（主会话/Cron 为 WorkspaceSessionID；子任务为 "<workspaceSessionId>:<taskId>"）
         ReadOnly           bool   // 仅绑定于当前租约的可信只读标志（绝不改写父会话权限！）
     }
     ```
     - **`POST /api/leases`（`api/server.go:394`）** 与 **`POST /api/mcp-leases`（`api/server.go:418`）** 均接收 `{ sessionId (workspaceSessionId), taskScope?, readOnly?: bool }`（`taskScope` 为空时默认等于 `sessionId`），均在校验根会话已登记后于服务端存储完整 `LeaseClaims`（`gateway` 租约与 `s.mcpLeases map[string]mcp.LeaseClaims`）；
     - **`validMCPLeaseToken(tok string) (mcp.LeaseClaims, bool)`**（`api/server.go:114`）与 `mcpSrv.SetTokenValidator(func(string) (LeaseClaims, bool))` 升级为返回完整 `LeaseClaims`（租约过期或已吊销时返回 `false` → `/mcp` 立即 `401 Unauthorized`）。
  4. **无密本地模型（Ollama / vLLM）必须申请真实 `/api/mcp-leases` 令牌**：
     - 当 `endpoint` 无需模型代理密钥（使用 `"navis-local-no-key"` 哨兵直连本地推理端口）时，Main 与子 Agent 仍**必须在确认根会话已登记后调用 `POST /api/mcp-leases` 申请带 `{ workspaceSessionId, taskScope, readOnly }` 的真实 256-bit MCP Lease Token** 连接 `/mcp`；**绝对禁止把 `"navis-local-no-key"` 或任何模型哨兵传给 `/mcp`**（Go `/mcp` 鉴权直接对哨兵返回 `401 Unauthorized`）。
  5. **严格父子权限隔离（临时只读子任务绝不污染父会话）**：
     - 仅当创建只读根会话（如 `readOnly: true` Cron 定时任务）时才由 Main 经 `POST /api/sessions/identity` 写入 `store.Session.ReadOnly = true`；
     - 临时只读子任务（`Explore`/`Plan`/`Review`）的 `ReadOnly: true` **仅存在于该子任务独占的 `LeaseClaims` 中，严禁修改父会话 `store.Session.ReadOnly` 或父会话 `permissionMode`**，确保同一父会话下并发运行的 `General` 子任务及主会话本身仍保持正常可写审批能力。
  6. **统一桥接 Go `SessionIDFromContext(ctx)`（修复 `ssh_tools_mutating.go:87` 等旧调用方空身份隐患）、请求头越权拦截、Fail-Closed 根会话查询与零 `defaultWS` 回退**：
     - **统一 Go 身份读取入口**：将 `services/ops-daemon/internal/mcp/server.go:30` 的旧 getter `SessionIDFromContext(ctx)` 直接桥接委托至 `WorkspaceSessionIDFromContext(ctx)`（从同一可信 `ctxKeyWorkspaceSessionID{}` 读取 `claims.WorkspaceSessionID`），确保 `services/ops-daemon/internal/mcp/ssh_tools_mutating.go:87` 及所有 K8s/SSH/Workspace 工具在审批与审计中始终读到同一非空可信根会话 ID（绝不因旧键未注入而拿到 `""`）；
     - **核心红线**：任何携带会话或租约身份的请求，在根记录缺失、Store 不可用/数据库报错、`WorkspaceDir` 为空或 `isRootSessionReadOnly` 失败时一律 **Fail-Closed 拒绝**，**禁止回退公共目录 `s.defaultWS`（`dataDir/sessions`）**；
     - **无会话模式独立隔离**：若存在非 Cowork 的独立无会话 K8s/SSH 诊断模式（仅主令牌显式以空 `WorkspaceSessionID` 进入独立诊断作用域），仅允许纯 K8s/SSH 工具运行，**严禁调用工作区文件系统工具或枚举 `dataDir/sessions`**（`resolveWorkspace` 直接返回 `ErrSessionlessWorkspaceDenied`）。
     ```go
     // services/ops-daemon/internal/mcp/server.go (R03 统一 SessionIDFromContext、Fail-Closed Handler、isRootSessionReadOnly 与 resolveWorkspace 蓝图)
     var (
         ErrLeaseSessionMismatch       = errors.New("mcp: X-Navis-Session-Id header does not match lease claims")
         ErrSessionStoreUnavailable    = errors.New("mcp: session store unavailable")
         ErrWorkspaceNotFound          = errors.New("mcp: root session record missing or workspaceDir empty")
         ErrSessionlessWorkspaceDenied = errors.New("mcp: sessionless diagnostic scope cannot access workspace filesystem")
     )

     // WorkspaceSessionIDFromContext 返回经 LeaseClaims 核验的可信根会话 ID。
     func WorkspaceSessionIDFromContext(ctx context.Context) string {
         v, _ := ctx.Value(ctxKeyWorkspaceSessionID{}).(string)
         return v
     }

     // SessionIDFromContext 统一桥接旧调用方（如 ssh_tools_mutating.go:87 等全部 MCP 工具）至可信根会话 ID，绝不返回空串！
     func SessionIDFromContext(ctx context.Context) string {
         return WorkspaceSessionIDFromContext(ctx)
     }

     // isRootSessionReadOnly 必须返回 (bool, error)：查不到可信根记录、空目录或 DB 报错一律 Fail-Closed，绝不静默返回 false！
     func (s *Server) isRootSessionReadOnly(ctx context.Context, wsSessionID string) (bool, error) {
         if strings.TrimSpace(wsSessionID) == "" {
             return false, ErrWorkspaceNotFound
         }
         if s.store == nil {
             return false, ErrSessionStoreUnavailable
         }
         sess, err := s.store.GetSession(ctx, wsSessionID)
         if err != nil {
             return false, fmt.Errorf("%w: %v", ErrWorkspaceNotFound, err)
         }
         if strings.TrimSpace(sess.WorkspaceDir) == "" {
             return false, ErrWorkspaceNotFound
         }
         return sess.ReadOnly, nil
     }

     // 在 Handler() 鉴权通过取得 claims (LeaseClaims) 后：
     hdrSess := strings.TrimSpace(r.Header.Get(SessionIDHeader))
     if !isMasterToken && hdrSess != "" &&
         hdrSess != claims.WorkspaceSessionID && hdrSess != claims.TaskScope {
         http.Error(w, ErrLeaseSessionMismatch.Error(), http.StatusForbidden) // 明确 403 硬拒
         return
     }
     // 携租约/会话身份的请求必须经 isRootSessionReadOnly 核验可信根记录，任何异常立即 Fail-Closed 拒绝
     var rootReadOnly bool
     if claims.WorkspaceSessionID != "" || !isMasterToken {
         ro, err := s.isRootSessionReadOnly(r.Context(), claims.WorkspaceSessionID)
         if err != nil {
             status := http.StatusForbidden
             if errors.Is(err, ErrSessionStoreUnavailable) {
                 status = http.StatusServiceUnavailable
             }
             http.Error(w, err.Error(), status)
             return
         }
         rootReadOnly = ro
     }
     ctx := context.WithValue(r.Context(), ctxKeyWorkspaceSessionID{}, claims.WorkspaceSessionID)
     ctx = context.WithValue(ctx, ctxKeyTaskScope{}, claims.TaskScope)
     ctx = context.WithValue(ctx, ctxKeyReadOnlySession{}, claims.ReadOnly || rootReadOnly)

     // resolveWorkspace(ctx) 严格 Fail-Closed：携会话身份查询失败/缺记录/空目录直接报错，绝不回退 s.defaultWS (dataDir/sessions)！
     func (s *Server) resolveWorkspace(ctx context.Context) (string, error) {
         wsSessionID := WorkspaceSessionIDFromContext(ctx)
         if wsSessionID != "" {
             if s.store == nil {
                 return "", ErrSessionStoreUnavailable
             }
             sess, err := s.store.GetSession(ctx, wsSessionID)
             if err != nil {
                 return "", fmt.Errorf("%w: %v", ErrWorkspaceNotFound, err)
             }
             wsDir := strings.TrimSpace(sess.WorkspaceDir)
             if wsDir == "" {
                 return "", ErrWorkspaceNotFound
             }
             return wsDir, nil
         }
         // 独立无会话诊断作用域：仅限非 Cowork 纯 K8s/SSH 诊断，禁止回退公共父目录枚举其他会话
         return "", ErrSessionlessWorkspaceDenied
     }
     ```
  7. **按最终参数展开风险零审批硬拒 & 外部 MCP 稳定 `(serverId, rawToolName)` 白名单映射**：
     - `policy/gate.go` 在 `escalateRisk(g.Classify(toolName), meta.RiskOverride)` 与 PROD 分类完成之后，若 `ReadOnlySessionFromContext(ctx) && risk != RiskReadOnly`，**立即返回 `ErrReadOnlySessionBlocked`** 并写入 `denied_readonly` 审计日志（附 `TaskScope` 与经统一 `SessionIDFromContext` 读取的可信根会话 ID）——**零执行、零 `store.Approval` 记录、零 `approval.requested` 事件、零审批卡**！
     - 第三方外部 MCP 工具在聚合注册时（对应原 `apps/desktop/src/workers/agent/mcpToolAggregator.ts:357` 生成 `mcp__${serverName}__${toolName}` 之处）同步保存稳定元数据 `{ serverId, rawToolName }` 至 `externalMcpToolIdentities`（`serverId` 不随用户更改服务显示名变化）；只读白名单 `trustedReadOnlyExternalMcpTools` 统一按 **`${serverId}:${rawToolName}`** 键入，执行期由 `navisApprovalExtension` 经 `deps.getExternalMcpToolIdentity(toolName)` 查回同一映射再比对白名单（**严禁直接 `.has(toolName)`**，未映射项 Fail-Closed 硬拒）。
  8. **R03 双入口（`/api/leases` 与 `/api/mcp-leases`）强制验收矩阵**：对两个租约入口分别测试 ① **真实 SQLite 已有会话重复登记不丢元数据 + 并发父子权限与审计归属测试**：构造含自定义 `title`、`model`、`profile_id`、`permission_mode`、`status`、`mounts_json` 的已有 SQLite 会话，连续两次调用 `POST /api/sessions/identity`（`RegisterSessionIdentity`），再并发派发只读 `Explore` 与可写 `General` 子任务 → 断言原 6 项元数据列 100% 不变、Go 审批与 `ssh_tools_mutating.go` 等工具经统一 `SessionIDFromContext` 拿到同一非空可信根会话 ID、父会话权限不变、`Explore` 升险 0 执行 0 审批卡、`General` 正常审批执行；② **缺记录**（未先调用 `POST /api/sessions/identity` 登记根会话）→ 签发与 `/mcp` 访问均被拒绝且零枚举 `dataDir/sessions`；③ **空目录**（`WorkspaceDir` 为空）→ 立即拒绝且零枚举 `dataDir/sessions`；④ **存储报错 / 数据库报错**（注入 `store.GetSession` 错误或 `store == nil`）→ `isRootSessionReadOnly` 与 `resolveWorkspace` 双双 Fail-Closed 返回 `503`/`403` 且零回退 `s.defaultWS`；⑤ **过期租约 / 已吊销租约** → 返回 `401 Unauthorized`；⑥ **外部 MCP 同名工具与服务改名白名单测试**：配置两个外部 MCP 服务均暴露原始工具 `"query"`（`srvA:query` 在白名单、`srvB:query` 不在白名单）并将服务 A 显示名改为 `AlphaRenamed`（注册名 `mcp__AlphaRenamed__query` vs `mcp__Beta__query`）→ 断言仅允许 `srvA:query`、硬拒 `srvB:query` 与未映射外部工具。

#### 3) R07 (P1)：每次执行唯一 `invocationId`（绑定 `claims.TaskScope`）、取消传播与严格 `CallToolResult` 块校验（单任务打包）

经直核 `@earendil-works/pi-mcp@1.10.0`（`dist/client.d.ts:38–43,114,149`、`dist/client.js:206,268,396–412,525`、`dist/transports/streamable-http.js:254–275`）、`@earendil-works/pi-ai@1.10.0`（`openai-completions.js:241–242,383–385`）、`@earendil-works/pi-agent-core@1.10.0`（`agent-loop.js:574`）与 `github.com/modelcontextprotocol/go-sdk@v1.9.1`（`mcp/streamable.go:227–235,458,510`、`mcp/server.go:2113`），必须同时解决以下三项 SDK 事实边界：
- **供应商 `toolCallId` 无跨任务唯一保证**：`pi-ai` 直接接收模型供应商返回的 `toolCallId` 并由 `agent-loop` 原样传给工具。当同一父会话下两个并发 `General` 子任务共用 `WorkspaceSessionID` 且同时收到供应商分配的 `call_1` 时，若 Go 等待器仍按 `sessionID + ":" + toolCallId` 建索引，停止任务 A 触发的兜底取消 RPC 可能误命中并取消任务 B！
- **无状态 MCP `2026-07-28` 取消语义**：Pi `StreamableHttpTransport` 在 `2026-07-28` 下显式跳过 `notifications/cancelled`，改以直接中止该次 HTTP POST/SSE 连接表达取消；而 Go SDK `v1.9.1` 默认 `PropagateRequestCancellation: false`，必须显式开启 `PropagateRequestCancellation: true` 才将 HTTP POST 上下文取消传播给工具处理器 `ctx`；
- **`CallToolResult` 内容块必须按类型校验必填字段**：仅检查 `typeof block.type === "string"` 会放行 `{ content: [{ type: "text" }] }`（缺少必填 `text`）、错误字段类型（`text: 123`）或不支持的块类型。

将以下 **4 项确定性改动**严格纳入**同一个开发与验收任务**：
1. **每次执行内部唯一生成 `invocationId`（不可外部覆盖）与绑定 `claims.TaskScope` 且拒重复活跃键覆盖的等待器索引（Pi `piMcpBridge.ts` + Go `mcp/server.go` + `policy/gate.go`）**：
   - **唯一标识内部生成与双字段透传**：`callNavisOpsMcpTool` **不接受调用方外部传入或覆盖 `invocationId`**，而是为**每一次实际 MCP 调用**在内部强制调用 `crypto.randomUUID()` 生成全局唯一 **`invocationId`**，通过 **`client.request("tools/call", { name, ...(args === undefined ? {} : { arguments: args }), _meta: { navisInvocationId: invocationId, navisToolCallId: toolCallId } }, { signal, timeoutMs })`** 同步透传（保留原 `navisToolCallId` 关联模型消息，使用内部生成的 `navisInvocationId` 唯一标识本次执行）；
   - **Go `AddReceivingMiddleware` 提取双元信息**：Go `services/ops-daemon/internal/mcp/server.go` 通过 `srv.AddReceivingMiddleware(...)` 提取 `req.GetParams().GetMeta()["navisInvocationId"]` 与 `["navisToolCallId"]` 分别注入 `ctxKeyInvocationID` 与 `ctxKeyToolCallID`（若 `_meta.navisInvocationId` 缺失则由服务端为该次请求兜底生成独立 UUID，绝不退化复用 `toolCallId`）；
   - **Go `ApprovalGate` 绑定 `claims.TaskScope` 的唯一索引并拒绝覆盖重复活跃键**：`ApprovalGate.ExecuteWithMeta` 将 `InvocationID` 与 `ToolCallID`、`TaskScope` 同步写入 `store.Approval` 及 `approval.requested` / `approval.decided` 事件，并以 **`waiterKey := claims.TaskScope + ":" + invocationId`** 注册至 `g.pendingByInvocation`（**严禁使用会跨兄弟任务碰撞的根 `sessionID + ":" + toolCallId` 作为等待器键！**）；**在加锁插入 `g.pendingByInvocation[waiterKey]` 前必须检查是否已存在活跃等待器：若该 `waiterKey` 已存在，立即返回 `ErrDuplicateInvocationID` 拒绝本次重复调用，绝不覆盖既有活跃等待器**（确保旧调用取消绝不会误伤或劫持后续调用）。
2. **两端协议对齐与取消双保险（Go `mcp/server.go:98` + `policy/gate.go` + `api/server.go`）**：
   - **主取消路径（MCP `2026-07-28` + HTTP POST 中止传播）**：
     - Go `services/ops-daemon/internal/mcp/server.go:98` 显式开启 **`PropagateRequestCancellation: true`**：
       ```go
       s.httpHandler = sdk.NewStreamableHTTPHandler(
           func(*http.Request) *sdk.Server { return srv },
           &sdk.StreamableHTTPOptions{
               Stateless:                    true,
               JSONResponse:                 false,
               PropagateRequestCancellation: true, // go-sdk v1.9.1 streamable.go:235,458：将 >=2026-07-28 POST 中止直接传播给工具 handler ctx！
           },
       )
       ```
     - Pi Worker `piMcpBridge.ts` 连接 `/mcp` 时显式锁定 **`protocol: "2026-07-28"`**（`STATELESS_PROTOCOL_VERSION`）+ `openGetStream: false` + `requestTimeoutMs: 360_000`；当单个工具调用的 `AbortSignal` 触发时，Pi 立即中止**仅该次调用的 HTTP POST/SSE 连接**，Go SDK 立刻取消该次调用对应的 `ctx`，驱动 `policy/gate.go` 进入 `<-ctx.Done()` 退出并广播唯一 `approval.decided(outcome="cancelled", invocationId, toolCallId)`；
   - **兜底显式取消 RPC（严格核验 `claims.TaskScope` + `invocationId`）**：
     - 在 Go `api/server.go` 新增受主令牌鉴权的控制面接口 **`POST /api/approvals/cancel-by-invocation`**（接收 `{ taskScope, invocationId, reason? }`）及 `POST /api/approvals/{id}/cancel`，调用 **`g.CancelByInvocation(taskScope, invocationId, reason)`**；该方法**必须校验待决等待器的可信 `claims.TaskScope == taskScope` 且 `InvocationID == invocationId`**，并与 `Decide()`、`<-timer.C`、`<-ctx.Done()` 共享同一互斥锁与 SQLite 条件更新（`WHERE id=? AND status='pending'`），确保传输层中止与显式取消同时到达时严格产生单一胜出终态，且迟到的旧 `invocationId` 取消对后续同 `toolCallId` 调用完全无害！
3. **严格 `CallToolResult` 按内容块类型校验与全链路四终态幂等收敛**：
   - `piMcpBridge.ts` 的 `validateCallToolResult` 逐块校验 `content[]`（详见 Ch.6.1 蓝图）：`text` 要求 `typeof text === "string"`；`image` / `audio` 要求非空字符串 `data` 与 `mimeType`；`resource` 要求合法 `resource` 对象含非空字符串 `uri` 及字符串 `text` 或 `blob`；任何缺失必填字段、类型错误或不支持的块类型一律抛错拒收；
   - 全链路统一四终态枚举 `"approved" | "rejected" | "cancelled" | "timed_out"`，`opsDaemonClient.ts` 将 Go `approval.decided` 归一化映射为 `approval.resolved`（携 `approvalId`、`invocationId`、`toolCallId`），`coworkManager.ts` 按 `approvalId` 幂等收敛并同步清理 `pendingApprovals` 与角标计数。
4. **刷新二进制产物**：任务内执行 `npm run build:go` 更新 `services/bin/navis-ops-daemon(.exe)`，确保 `npm run check` sidecar 新鲜度门禁通过。

- **Ch.5.4 强制验收测试矩阵（R02 + R03 + R07）**：
  - **R02**：① 同一会话先对 `dev-cluster-A` 调用 `k8s_scale` 选 `allow_always` → 再对 `dev-cluster-B` 调用 `k8s_scale`（必须弹窗，不得复用 A 缓存）→ 再对 `prod-cluster` 连续两次调用 `k8s_scale`（两次均必须弹窗）；直调 `POST /api/approvals/:id/decide` 提交 PROD 变更 `allow_always` 返回 400 `ErrAllowAlwaysDisallowed`；SSH 同理验证；② **Fail-Closed 环境元信息查询失败测试**：模拟集群/主机元数据查询失败（返回 error 或记录缺失）→ 断言自动授权（`allow_always` 读写）完全禁用、强制弹窗审批且 API 拒绝 `allow_always`。
  - **R03**：① **真实 SQLite 重复身份登记不丢元数据 + 并发父子权限与审计归属**：先写入含自定义 `title`、`model`、`profile_id`、`permission_mode`、`status`、`mounts_json` 的会话记录，连续两次调 `POST /api/sessions/identity`（`RegisterSessionIdentity`），再并发运行 `Explore` + `General` → 验证已有元数据列 100% 不变、Go 审批与 `ssh_tools_mutating.go` 等工具经统一 `SessionIDFromContext` 拿到同一非空可信根会话 ID、两子任务均通过 `claims.WorkspaceSessionID` 准确读取父会话工作区且零跨会话枚举、`Explore` 触发 `k8s_get_resource(includeSecretValues: true)` / `ssh_sftp_read_text("/etc/shadow")` / `ssh_exec_readonly` 越权命令均立即被拒（`ErrReadOnlySessionBlocked`，0 执行、0 审批卡）、父会话权限未被改写、同时并发的 `General` 仍可通过正常审批执行变更工具；② **双租约入口（`/api/leases` 与 `/api/mcp-leases`）Fail-Closed 异常矩阵**：分别测试缺根会话记录、空 `WorkspaceDir`、Store/DB 查询报错与过期/已吊销租约 → 断言均明确拒绝、**绝不回退 `s.defaultWS`（`dataDir/sessions`）且零跨会话目录列出**；③ **无密本地模型（Ollama/vLLM）运行 `readOnly: true` Cron**：验证 Main 经 `POST /api/sessions/identity` 登记只读根会话后向 `/api/mcp-leases` 申请真实只读令牌（传模型哨兵给 `/mcp` 返回 `401`），合法只读巡检与工作区读取成功，风险升级请求 0 执行、0 审批卡立即拒绝；④ **Header 越权校验**：携有效租约但篡改 `X-Navis-Session-Id` 为其他会话 ID → 断言 `/mcp` 返回 HTTP `403`（`ErrLeaseSessionMismatch`）；⑤ **外部 MCP 同名工具与服务改名白名单测试**：双服务暴露同名原始工具 `"query"` + 服务 A 改名（`mcp__AlphaRenamed__query` vs `mcp__Beta__query`）→ 仅放行白名单 `srvA:query`，硬拒 `srvB:query` 与未映射工具。
  - **R07（以可观察结果取代“必发某通知”断言）**：① **并发双兄弟 General 同模型 `toolCallId = "call_1"` 精确取消隔离 + 内部 `invocationId` 不可覆写与 Go 重复活跃键硬拒测试**：同一父会话下 2 个并发 `General` 子任务（`taskScope` 分别为 `sess-1:sub-A` 与 `sess-1:sub-B`）故意使用**完全相同的模型 `toolCallId = "call_1"`** 同时发起 `k8s_scale` 并阻塞在 Go `ApprovalGate` → 停止任务 A 并让**传输层中止与 `POST /api/approvals/cancel-by-invocation` 同时到达** → 断言任务 A 严格仅取消 `1` 次（`0` 次执行、唯一 `cancelled` 终态），**任务 B 保持待审批并在用户批准后严格执行 `1` 次**，随后任务 A 再次发起 `toolCallId = "call_1"` 新调用时，迟到的旧 `invocationId` 取消请求被忽略且零影响；同时验证 `callNavisOpsMcpTool` 忽略任何外部传入的 `invocationId` 始终内部生成不同 UUID，且 Go `ApprovalGate` 对重复活跃 `claims.TaskScope + ":" + invocationId` 键返回 `ErrDuplicateInvocationID` 拒绝覆盖现有等待器；② **`CallToolResult` 严格内容块校验测试**：注入 `{ content: [{ type: "text" }] }`（缺必填 `text`）、`{ content: [{ type: "text", text: 123 }] }`（类型错误）、`{ content: [{ type: "unsupported_xyz" }] }`（不支持块类型）、**空 `data: ""` 与空 `mimeType: ""` 的 `image`/`audio` 块**以及缺失 `uri`/`text|blob` 的 `resource` → 全部断言拒绝；合法非空 `text`/`image`/`audio`/`resource` 通过；③ 验证正常决策、5 分钟超时（`timed_out`）、跨工作区抽屉决策与 **Stop + Approve 并发竞态**（严格单一终态、零误执行、零僵尸卡）。

---

## 6. MCP、Skills、`AGENTS.md`、Hooks 与 Cron 加固

### 6.1 MCP 分层策略：`@earendil-works/pi-mcp@1.10.0` vs `mcpRuntimeWorker` vs `@earendil-works/pi-codemode`

经源码实测 `@earendil-works/pi-mcp@1.10.0`（`dist/client.js` 与 `dist/transports/streamable-http.js`），给出三层 MCP 清晰边界：

| MCP 层级 | 传输与宿主 | 选型决策 | 关键加固配置 |
| :--- | :--- | :--- | :--- |
| **层三 A：`ops-daemon /mcp`（33 个 Workspace/K8s/SSH 工具）** | Pi Worker 直连 `http://127.0.0.1:<port>/mcp` | **改用 `@earendil-works/pi-mcp@1.10.0` 的 `McpClient({ protocol: "2026-07-28" })` + `StreamableHttpTransport`**（替代 `@ai-sdk/mcp`） | 1. **破除 30s 默认超时陷阱**：`pi-mcp` `DEFAULT_REQUEST_TIMEOUT_MS = 30_000`！实例化 `McpClient` 时必须显式传 **`protocol: "2026-07-28"`**（`STATELESS_PROTOCOL_VERSION`）、**`requestTimeoutMs: 360_000`**（6 分钟 > Go `ApprovalGate` 5 分钟阻塞上限）、`connectTimeoutMs: 10_000`；<br>2. **`openGetStream: false`**：`ops-daemon /mcp` 以 `Stateless: true, JSONResponse: false, PropagateRequestCancellation: true` 运行（每个 POST 响应独立走 30s SSE Keep-Alive），关闭冗余 GET 流可避免无谓 405 日志与重连循环；<br>3. **自定义 loopback `fetch`**：使用专用 `undici.Agent({ headersTimeout: 360_000, bodyTimeout: 360_000 })` 直连 `127.0.0.1`（绕过企业代理）；<br>4. **SDK 对齐的取消传播、内部唯一 `invocationId` 注入与严格非空媒体块校验（R07）**：`pi-mcp` `callTool()` 的 `McpRequestOptions` 不支持自定义 `_meta`/Header，因此统一由 `callNavisOpsMcpTool` 在内部为每次实际执行强制生成全局唯一 **`invocationId`**（`randomUUID()`，严禁外部覆盖；Go `ApprovalGate` 对重复活跃 `TaskScope:invocationId` 键返回 `ErrDuplicateInvocationID` 拒绝覆盖）并通过 **`client.request("tools/call", { name, arguments: args, _meta: { navisInvocationId: invocationId, navisToolCallId: toolCallId } }, { signal, timeoutMs })`** 发起调用，同时经 `validateCallToolResult` 按内容块类型（`text`/`image`/`audio`/`resource`）严格校验全部必填字段（含 `image`/`audio` 非空 `data` 与非空 `mimeType`）；在 `2026-07-28` 下触发 `AbortSignal` 时，`StreamableHttpTransport` 直接中止该次 HTTP POST/SSE 连接（跳过无状态模式下无效的 `notifications/cancelled`），Go `PropagateRequestCancellation: true` 立即取消该工具 `ctx` 唤醒 `<-ctx.Done()`；同时在 Stop 路径兜底调用 `POST /api/approvals/cancel-by-invocation`（校验 `claims.TaskScope` + `invocationId`）覆盖旧协议/网络延迟；<br>5. **非破坏根会话身份登记、双入口只读 `LeaseClaims` 与无密模型合规（R03）**：签发任意租约前由 Main 经 `POST /api/sessions/identity`（`RegisterSessionIdentity`）非破坏登记根会话（保留原元数据，统一桥接 `SessionIDFromContext`），任何主会话、Cron 或子 Agent 连接 `/mcp` **均必须持有经 `/api/leases` 或 `/api/mcp-leases` 签发的真实 256-bit 租约令牌**（绑定 `{ workspaceSessionId, taskScope, readOnly }`），**绝不把无密本地模型的 `"navis-local-no-key"` 哨兵传给 `/mcp`**，且根记录缺失/空目录/Store 报错一律 Fail-Closed 禁回退 `s.defaultWS`；<br>6. **Token 预算裁剪**：在 Pi `tool_result` 钩子或工具 `execute` 封装层接入重构后的 `mcpModelOutput.ts`（`k8s_list_clusters` 1,000 / `v1/nodes` 2,000 / `k8s_get_events` 3,000 / `k8s_list_resources` 4,000 / `k8s_get_pod_logs` 6,000 / 默认 8,000 tokens + 结构化分页保留 + `k8s_get_resource` 重复 `raw` 折叠），仅将裁剪后结果返回模型上下文，同时在 `details` 保留完整摘要供前端展开查看。 |
| **层二：进程内宿主工具（`cowork` / `scheduled-tasks` / `skills`）** | Main `internalMcp/coworkSdkServer.ts` | **保留 Main 进程内托管**，Pi Worker 通过 `HostToolBridge.callMcpRpc()` 注册为标准 Pi `ToolDefinition`（保留 `mcp__cowork__*` 等命名与 `annotations`） | 涉及 Electron `dialog.showOpenDialog`、Main `CoworkManager` 会话元数据与 `VmClient.mountPath`，留在 Main 最简洁安全；在 `HostToolBridge` 增补 `AbortSignal` 通知取消机制。 |
| **层三 B：用户第三方外部 MCP（Stdio / HTTP）** | 独立 `mcpRuntimeWorker` Utility Process | **保留 `mcpRuntimeWorker` 进程隔离**（不把不受信任的第三方 Stdio 子进程直接放进 Pi Worker），经 `mcp_rpc` 桥接注册为带 `annotations` 的 Pi `ToolDefinition` | 保留 Rust Windows Job Object 进程树查杀与系统代理继承，隔离第三方崩溃/内存泄漏；**只读会话（Cron / 只读子 Agent）默认全拒外部第三方 MCP，仅放行用户显式配置的 `trustedReadOnlyExternalMcpTools` 可信白名单，绝不轻信第三方自报的 `readOnlyHint`**（R03）；Phase 1 在 `mcpRuntimeWorker` 增加 `notifications/cancelled` 转发与空 `inputSchema.properties: {}` 归一化；Phase 2 可选在 `mcpRuntimeWorker` 内部改用 `@earendil-works/pi-mcp`（`StdioTransport` / `StreamableHttpTransport` + OAuth）替代手写传输代码。 |

#### `piMcpBridge.ts` 精确调用与严格 `CallToolResult` 块校验蓝图（R07）

```ts
// apps/desktop/src/workers/pi/piMcpBridge.ts (R07: 2026-07-28 + 唯一 _meta.navisInvocationId + _meta.navisToolCallId + 严格块校验)
import { randomUUID } from "node:crypto";
import {
  McpClient,
  STATELESS_PROTOCOL_VERSION,
  StreamableHttpTransport,
  type CallToolResult,
} from "@earendil-works/pi-mcp";

/** R07：按支持的内容块类型逐项校验必填字段与类型，拒绝缺正文/字段类型错误/不支持块类型 */
export function validateCallToolResult(raw: unknown, toolName: string): CallToolResult {
  if (!raw || typeof raw !== "object") {
    throw new Error(`Invalid MCP tools/call result for ${toolName}: expected object`);
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.content)) {
    throw new Error(`Invalid MCP tools/call result for ${toolName}: missing content array`);
  }
  for (let i = 0; i < obj.content.length; i++) {
    const rawBlock = obj.content[i];
    if (!rawBlock || typeof rawBlock !== "object") {
      throw new Error(`Invalid MCP content block[${i}] in ${toolName} result: expected object`);
    }
    const block = rawBlock as Record<string, unknown>;
    const blockType = block.type;
    if (blockType === "text") {
      if (typeof block.text !== "string") {
        throw new Error(`Invalid MCP text content block[${i}] in ${toolName}: missing or non-string text`);
      }
    } else if (blockType === "image" || blockType === "audio") {
      if (
        typeof block.data !== "string" ||
        block.data.trim().length === 0 ||
        typeof block.mimeType !== "string" ||
        block.mimeType.trim().length === 0
      ) {
        throw new Error(
          `Invalid MCP ${blockType} content block[${i}] in ${toolName}: requires non-empty string data and non-empty mimeType`,
        );
      }
    } else if (blockType === "resource") {
      const resource = block.resource as Record<string, unknown> | undefined;
      if (!resource || typeof resource !== "object" || typeof resource.uri !== "string" || resource.uri.length === 0) {
        throw new Error(`Invalid MCP resource content block[${i}] in ${toolName}: requires resource with string uri`);
      }
      const hasValidText = typeof resource.text === "string";
      const hasValidBlob = typeof resource.blob === "string";
      if (!hasValidText && !hasValidBlob) {
        throw new Error(
          `Invalid MCP resource content block[${i}] in ${toolName}: resource requires string text or blob`,
        );
      }
      if (resource.text !== undefined && typeof resource.text !== "string") {
        throw new Error(`Invalid MCP resource content block[${i}] in ${toolName}: resource.text must be string`);
      }
      if (resource.blob !== undefined && typeof resource.blob !== "string") {
        throw new Error(`Invalid MCP resource content block[${i}] in ${toolName}: resource.blob must be string`);
      }
    } else {
      throw new Error(
        `Invalid MCP content block[${i}] in ${toolName}: unsupported content block type "${String(blockType)}"`,
      );
    }
  }
  if (obj.isError !== undefined && typeof obj.isError !== "boolean") {
    throw new Error(`Invalid MCP tools/call result for ${toolName}: isError must be boolean`);
  }
  return raw as CallToolResult;
}

export async function createNavisOpsMcpClient(opts: {
  mcpUrl: string;
  mcpLeaseToken: string; // 必须来自 /api/leases 或 /api/mcp-leases，严禁传 "navis-local-no-key"（R03）
  taskScope: string;
  loopbackFetch: typeof fetch;
}): Promise<McpClient> {
  if (!opts.mcpLeaseToken || opts.mcpLeaseToken === "navis-local-no-key") {
    throw new Error("Refusing to connect /mcp without a real ops-daemon lease token (R03)");
  }
  const client = new McpClient({
    name: "navis-agent-worker",
    version: "3.0.0",
    protocol: STATELESS_PROTOCOL_VERSION, // 锁定 "2026-07-28"，启用 HTTP POST 中止直接传播至 Go PropagateRequestCancellation
    requestTimeoutMs: 360_000,
    connectTimeoutMs: 10_000,
  });
  const transport = new StreamableHttpTransport({
    url: opts.mcpUrl,
    openGetStream: false,
    fetch: opts.loopbackFetch,
    headers: {
      Authorization: `Bearer ${opts.mcpLeaseToken}`,
      "X-Navis-Session-Id": opts.taskScope,
    },
  });
  await client.connect(transport);
  return client;
}

export interface AbortFallbackCancelTarget {
  invocationId: string;
  toolCallId: string;
  taskScope: string;
}

export async function callNavisOpsMcpTool(params: {
  client: McpClient;
  toolName: string;
  args?: Record<string, unknown>;
  toolCallId: string;
  taskScope: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onAbortFallbackCancel?: (target: AbortFallbackCancelTarget) => void;
}): Promise<CallToolResult> {
  // R07：严禁外部指定或覆写 invocationId；每次实际执行均由内部强制生成全新全局唯一 UUID（Go ApprovalGate 同时拒收重复活跃键）
  const invocationId = randomUUID();
  const onAbort = () =>
    params.onAbortFallbackCancel?.({
      invocationId,
      toolCallId: params.toolCallId,
      taskScope: params.taskScope,
    });
  params.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    // pi-mcp callTool() 不接受自定义 _meta，改用 client.request("tools/call", ...) 显式携带 navisInvocationId 与 navisToolCallId
    const raw = await params.client.request<unknown>(
      "tools/call",
      {
        name: params.toolName,
        ...(params.args === undefined ? {} : { arguments: params.args }),
        _meta: {
          navisInvocationId: invocationId,
          navisToolCallId: params.toolCallId,
        },
      },
      { signal: params.signal, timeoutMs: params.timeoutMs ?? 360_000 },
    );
    return validateCallToolResult(raw, params.toolName);
  } finally {
    params.signal?.removeEventListener("abort", onAbort);
  }
}
```

#### `@earendil-works/pi-codemode@1.10.0` 工程评估与采用路线

- **能力价值**：`pi-codemode` 利用 `quickjs-wasi`（WASM 沙箱 + `worker_threads` + `SharedArrayBuffer` 中断标志）让模型编写短 JS 脚本在单回合内并发聚合多个工具调用（例如一次性拉取 K8s 多个 Namespace 的 Pods + Events + Metrics 并在脚本内过滤排序，仅将最终精炼结果注入上下文），显著降低 33+ MCP 工具的 Schema Token 占用与多步往返延迟。
- **在 Navis 落地时的 3 项硬约束**：
  1. **HITL 与副作用透明度**：虽然 `ctx.executeTool()` 仍会触发 `_beforeToolCall` / `navisApprovalExtension`，但脚本内 `Promise.all` 触发多个写操作审批或被部分拒绝时，用户难以在单张卡片理解整段 JS 的执行上下文，与云原生生产运维“一次变更、一次明文审批 + SSA Diff”原则冲突；
  2. **Electron ASAR 打包成本**：`CodemodeSandbox` 启动 `new Worker(new URL("./worker.js", import.meta.url))` + 读取 `quickjs-wasi/quickjs.wasm` + 依赖 `SharedArrayBuffer`（需确认 Utility Process 内存/打包路径解包）；
  3. **模型能力依赖**：中小开源模型/国产兼容模型编写无误 Codemode 脚本的成功率低于直接 Function Calling。
- **最终决策（已锁定决策 3A · R08 统一口径）**：
  - **Phase 0–3（主计划范围 — 保留逻辑禁用，不 Fork Pi、不强删上游传递依赖）**：
    1. Navis 在 `apps/desktop/package.json` 中**不直接声明** `@earendil-works/pi-codemode` 或 `quickjs-wasi`，运行时通过 `DefaultResourceLoader({ disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"] })` 保持**逻辑关闭**，**不向模型暴露任何 Codemode 工具**，全部 33 个 `ops-daemon /mcp` 工具与外部 MCP 工具均以 `exposure: "direct"` 直接声明；
    2. **显式记录上游传递依赖与打包增量**：经核验 `@earendil-works/pi-coding-agent@1.10.0` 上游 `package.json`，其生产依赖树包含 `@earendil-works/pi-codemode@1.10.0`（解包 `551,361 B ≈ 0.53 MiB`）与 `quickjs-wasi@3.6.2`（解包 `1,524,119 B ≈ 1.45 MiB`），合计解包约 **`2.08 MB`**（压缩进 `app.asar` 净增约 **`~0.7 MB`**）；Navis **不 Fork Pi 亦不通过脆弱的 postinstall 脚本强删上游传递依赖**，但在 Phase 0–3 将 `electron-builder.yml` 的 `asarUnpack` 精确收口至 `photon-node`（不解包 `quickjs-wasi` / `pi-codemode`），并在干净安装后逐项核验依赖树、打包文件清单、实际启用扩展列表与模型可调用工具清单；
  - **Phase 4（实测评估后决策）**：待总计划 Phase 4 基于 33+ MCP 工具在真实多步运维会话中的 Token 占用与往返延迟实测收益完成评估，再决定是否交付 Settings 实验开关「启用只读 Codemode 批处理」及 `quickjs-wasi` 解包；若评估决定引入，仅允许 **`readOnlyHint === true && destructiveHint !== true`** 且经 Navis 认证的只读工具设为 `exposure: "codemode"`（所有变更/破坏类工具永久保持 `exposure: "direct"` 接受明文 HITL 审批），彻底兼顾省 Token 与生产安全。

### 6.2 Skills 与 `AGENTS.md`：从 1,200 字符硬截断升级为 Pi 原生渐进加载

1. **彻底消除截断失真**：
   - 删除 `apps/desktop/src/main/skillLoader.ts` 第 199 行的 `s.body.slice(0, 1200)`；
   - `SkillLoader` 保留内置技能目录探测（开发态 `skills/` 与打包态 `process.resourcesPath/skills`）、中文 UI 展示元数据（`BUNDLED_SKILL_ZH`）与 `skills-state.json` 启停开关，新增 `getActiveSkillEntries(): Array<{ id: string; skillMdPath: string; baseDir: string }>` 经 `start_or_update_session` 传给 Pi Worker。
2. **Pi 原生渐进式 `SKILL.md`（Agent Skills 标准）**：
   - Pi Worker 使用 `DefaultResourceLoader` + `loadSkillsFromDir()` + `formatSkillsForPrompt(activeSkills, "read")` 在系统提示中仅注入轻量 XML 索引 `<available_skills>`（每个技能仅 ~50 Tokens：名称、描述、路径），模型仅在任务匹配时调用 `read` 按需加载完整 `SKILL.md` 及同级 `references/*.md`、`scripts/*.py`（如 `ops-report-docx-xlsx/scripts/generate_postmortem_docx.py`）。
   - **VM 模式技能路径可读性闭环（关键细节）**：
     - Local 模式下，为 `LocalOperations.readOps` 增加只读白名单根 `bundledSkillsDir`（经 Rust `safe_fs` 强校验只读），使模型可直接 `read` 宿主机 `resources/skills/<id>/SKILL.md` 与 `references/`；
     - **VM 模式下**，宿主机 `resources/skills/` 并不在 Linux Micro-VM 的 `/sessions/<id>/` 内！因此采取轻量双保险方案：在 `startOrUpdateAgentSession` 挂载或同步内置只读技能目录至会话只读目录（或在 `navis-bin` 镜像 / `/sessions/.navis/skills/` 以只读挂载暴露，并在 `skillsOverride` 中将 `skill.filePath` 重写为对应的 VM 路径 `/sessions/.navis/skills/<id>/SKILL.md`），同时确保 `ReadOperations` 可直接读取，零路径报错。
3. **受控 `AGENTS.md` 目录上下文发现**：
   - 通过 `DefaultResourceLoader` 的 `noContextFiles: true` + `agentsFilesOverride` 接管上下文文件加载：**仅扫描会话当前已授权且 `mode !== "off"` 的挂载目录根（及其显式子目录）中的 `AGENTS.md` / `CLAUDE.md`**，绝不让 Pi 默认 `loadProjectContextFiles()` 沿宿主机磁盘向上爬升至 `C:\Users\` 或 `/` 误读未授权全局配置；单文件硬限 32 KiB 且受 `hideGlobs` 过滤。
4. **Pi 生命周期 Hooks 治理**：
   - 所有 Navis 扩展（`navisApprovalExtension`、`navisCompactionExtension`、`navisMcpExtension`、`navisSystemPromptExtension`）均以静态内联 `ExtensionFactory` 传入 `DefaultResourceLoader({ noExtensions: true, extensionFactories: [...] })`，不自动加载仓库内不可信 `.pi/extensions/*.ts`，杜绝项目目录恶意代码执行风险。

### 6.3 Cron 定时任务 `readOnly: true` 硬性工具集加固

**现状漏洞定位**：`apps/desktop/src/main/coworkManager.ts` 第 1892-1897 行：
```ts
const session = await this.createSession({
  title: `[定时任务] ${item.name}`,
  profileId: usableProfileId,
  model: item.model,
  permissionMode: item.readOnly ? "ask" : "auto", // 漏洞：未剥离写工具，无人值守将挂起或遭诱导！
});
```

**四道端到端硬锁加固设计（R03 — 同步覆盖只读 Cron 与只读子 Agent `Explore`/`Plan`/`Review`）**：
1. **契约层（不可变身份）**：在 `CreateSessionRequestSchema`、`CoworkSessionSchema` 与 `AgentWorkerInboundMessage("start_or_update_session")` 新增不可变字段 `readOnlySession?: boolean`。**创建后永久不可解除**：`CoworkManager.setPermissionMode()` 对 `readOnlySession === true` 的会话拒绝放开写权限（即便 UI 切换为 `auto` 或 `bypass`，只读锁定仍无条件生效）。`runScheduleNow` 当 `item.readOnly !== false` 时传 `readOnlySession: true`（且默认 `permissionMode: "auto"` 避免对合法只读巡检误弹窗）。
2. **Go `ops-daemon` 服务端可信只读执行层（最关键防线，覆盖双租约入口与无密本地模型）**：
   - 客户端按静态 `readOnlyHint` 筛选无法拦截运行时才展开高风险的参数调用：`k8s_get_resource(includeSecretValues: true)`（`k8s_tools.go:222`）、`ssh_sftp_read_text` 读取凭据等敏感路径（`ssh_tools.go:393`）、`ssh_exec_readonly` 含非只读命令或重定向（`ssh_tools.go:437`）；
   - Main 在启动只读 Cron（先经 `POST /api/sessions/identity` 非破坏登记只读根会话并分配 `{ workspaceSessionId, taskScope: workspaceSessionId, readOnly: true }`）及只读子 Agent（确保父根会话已登记且不改动父 `read_only`，先分配 `{ workspaceSessionId, taskScope: "${workspaceSessionId}:${taskId}", readOnly: true }`）时，向 Go **`POST /api/leases` 与 `POST /api/mcp-leases`** 双入口均传入完整 `LeaseClaims`（仅只读 Cron 写 `store.Session.ReadOnly = true`，而临时只读子任务绝不改写父会话权限）；**即便 Cron 使用无密本地模型（Ollama/vLLM），也必须通过 `POST /api/mcp-leases` 申请真实 `ReadOnly: true` 令牌连接 `/mcp`，严禁将 `"navis-local-no-key"` 哨兵传给 `/mcp`**；
   - Go `mcp/server.go` 鉴权时从可信 `LeaseClaims` 与 `isRootSessionReadOnly(ctx, claims.WorkspaceSessionID) (bool, error)`（Fail-Closed，缺记录/空目录/DB 报错直接拒收且禁止回退 `s.defaultWS`）注入 `ctxKeyWorkspaceSessionID`、`ctxKeyTaskScope` 与 `ctxKeyReadOnlySession`（并统一桥接 `SessionIDFromContext(ctx)` 至 `WorkspaceSessionIDFromContext(ctx)` 供 `ssh_tools_mutating.go` 等所有工具读取同一可信根会话 ID），校验 `X-Navis-Session-Id` 一致性（不一致返回 `403` / `ErrLeaseSessionMismatch`），并按 `claims.WorkspaceSessionID` 解析工作区；`policy/gate.go` 在最终展开风险（`escalateRisk` + PROD 分类）完成后，凡 `ReadOnlySessionFromContext(ctx) && risk != RiskReadOnly` **立即返回 `ErrReadOnlySessionBlocked`**——零执行、零审批卡、立即返回明确拒绝原因，而合法只读巡检正常完成。
3. **工具注册层（物理剥离 + 第三方 MCP 稳定 `(serverId, rawToolName)` 白名单）**：当 `readOnlySession === true` 时，`createAgentSession` 仅装配受控只读工具集合：
   - 层一内置工具仅注册 `["read", "ls", "find", "grep", "webfetch", "read_pdf", "bash"]`；**物理不注册** `write`、`edit`、`ask_user`、`task`、`stop_task`（并令 `bash` 禁用 `run_in_background`、`navis-ensure-kubectl` 与文件下载）；
   - 层二内部宿主 MCP 与层三 A `ops-daemon /mcp` 仅注册 Navis 自研只读子集（并由第 2 道 Go 服务端闸门兜底所有运行时风险升级）；
   - **层三 B 第三方外部 MCP（`mcp__<external>__*`）**：**严禁轻信第三方工具自报的 `annotations.readOnlyHint`**！由于聚合器（原 `apps/desktop/src/workers/agent/mcpToolAggregator.ts:357`）向模型暴露的是带服务显示名的限定名 `mcp__${serverName}__${rawToolName}`，注册工具时必须同步为每条外部工具保存稳定 `{ serverId, rawToolName }` 元数据映射（不随服务显示名改名而变）；在只读会话（Cron 与只读子 Agent）中**默认全部拒绝外部第三方 MCP**，仅当经该元数据映射解析出的 **`${serverId}:${rawToolName}`** 显式列入用户/管理员配置的可信白名单 `trustedReadOnlyExternalMcpTools` 时才允许注册与执行（绝不对限定名直接执行 `.has(toolName)`）。
4. **Worker 运行时钩子层（纵深硬阻断）**：`navisApprovalExtension` 检查 `deps.readOnlySession === true` 时，对 `bash` 强制校验 `isSafeReadOnlyBashCommand(command)`、拦截敏感路径（`SENSITIVE_PATH_PATTERN`）、通过 `deps.getExternalMcpToolIdentity(toolName)` 查回 `{ serverId, rawToolName }` 并校验 `${serverId}:${rawToolName}` 命中 `trustedReadOnlyExternalMcpTools`（缺失映射或未命中一律硬拒），且对**任何需要交互审批（`decision.needsApproval === true`）的 Channel B 调用一律直接返回 `{ block: true, reason }`**，绝不发 `approval.requested` 造成无人值守任务或只读子 Agent 挂起。

---

## 7. 跨供应商角色化子 Agent 编排（`task` + `stop_task`）

### 7.1 架构选型对比：进程内薄子 `createAgentSession()` vs `nicobailon/pi-subagents`

| 评估维度 | **方案 A：薄封装进程内子 `createAgentSession()`（推荐）** | **方案 B：直接集成 `nicobailon/pi-subagents`** |
| :--- | :--- | :--- |
| **Electron 45 `RunAsNode=false` 兼容性** | **100% 原生兼容**：所有子会话运行在同一个 `agentRuntimeWorker` Utility Process 内，零子进程派生 | 后台异步模式默认通过独立 runner 进程 / CLI 启动，在锁定 `RunAsNode=false` 与 `OnlyLoadAppFromAsar=true` 的打包桌面壳中需额外改写执行器 |
| **零真实凭据跨供应商 Lease Token** | 先分配子任务 `taskScope` 身份，向 Main 分别申请独立模型租约与真实 `/api/mcp-leases` 租约（无密模型亦不传哨兵给 `/mcp`，R03），注入**每子任务完全隔离的 `ModelRuntime` + `NavisLeaseCredentialStore`（R20）** | 依赖 `~/.pi/agent/auth.json` 与磁盘 `.md` 代理配置，无法感知 Navis `ops-daemon` 租约生命周期与会话级吊销 |
| **Navis 角色配置与前端零破坏兼容** | 原生消费 `AgentModelConfig`（`subagentDefault` + `Explore`/`Plan`/`Review`/`General` 角色覆写）并精确映射至 `subagent.started`/`progress`/`done` 驱动 `SubagentTreeCard` | 需要编写完整转换垫片，且其链式/文件系统 Agent 发现范式与 Navis Settings「模型路由」面板语义不匹配 |
| **HITL 审批冒泡与 `stop_task`** | 共享父会话 `ApprovalWaiter`，`General` 子 Agent 触发的高危操作直接冒泡到主聊天流审批卡；`stop_task(taskId)` 直接调用 `await childSession.abort()` | 审批与中断语义偏向 TUI 交互，难以无缝融入 Navis 三通道审批与 `SubagentTreeCard` 单任务终止按钮 |
| **内存与代码体积** | 仅需 ~420 LOC（`piSubagentOrchestrator.ts`），单子会话 `SessionManager.inMemory()` 零磁盘 I/O | 引入额外第三方扩展维护面与版本漂移风险 |

**结论**：借鉴 `nicobailon/pi-subagents` 前台子会话的核心设计范式（`createAgentSession` 进程内隔离上下文），由 Navis 自研极薄的 `PiSubagentOrchestrator`（~420 LOC）直接编排子 `createAgentSession()`。

### 7.2 `PiSubagentOrchestrator` 精确设计与运行不变量

1. **硬性约束不变量**：
   - **最大并发上限 = 4**（`MAX_CONCURRENT_SUBAGENTS = 4`）：复用信号量队列 `acquireSlot(signal)` / `releaseSlot()`，排队期间严格响应父级 `AbortSignal` 取消。
   - **最大嵌套深度 = 1**：所有子会话均**物理不注册** `task`、`stop_task` 与 `ask_user`，彻底杜绝递归派生。
   - **单子任务最大步数 = 25**（`MAX_SUBAGENT_STEPS = 25`）：经核验 Pi 1.10.0 源码（`agent-session.js:594-605` 与 `agent-loop.js:184-189`），扩展 `turn_end` 的 `BoundaryResult` 仅支持 `{ continue?: boolean }`（用于显式强制继续，返回 `{ continue: false }` 并不能中止带 `toolCalls` 的循环）；真正控制提前优雅收束的是 `pi-agent-core` 的 **`childSession.agent.finishTurn`** 钩子（返回 `AgentTurnDecision` = `{ action: "end" }`）。因此在 `createAgentSession()` 之后包装链式 `childSession.agent.finishTurn`（先执行原有 `prevFinishTurn` 保持内部边界派发完整），当 `stepCount >= 25` 时标记 `stepLimitReached = true` 并返回 **`{ action: "end" }`**，使 `agent-loop` 干净触发 `agent_end` 而不抛出中断异常，并在最终 `summary` 附注截断说明。
   - **角色权限硬收敛与双入口只读租约（R03 + R09 + R19 + R20 + R21 + R22 + R23 七重守护）**：
     - **先分配身份再申租约（R03）**：进入 `try/finally` 后第一步即生成 `taskId` 与 `taskScope = "${this.sessionId}:${taskId}"`，确保 Main 已通过非破坏接口 `POST /api/sessions/identity`（`RegisterSessionIdentity`，绝不覆写父会话元数据）登记根会话后再申请模型租约与真实 `/api/mcp-leases` 租约（绑定 `{ workspaceSessionId: this.sessionId, taskScope, readOnly }`；无密本地模型同样必须申请真实 `/api/mcp-leases` 令牌，严禁把 `"navis-local-no-key"` 传给 `/mcp`）；临时只读子任务**绝不改写父会话 `store.Session.ReadOnly` 或权限模式**；
     - **每任务独立 `ModelRuntime`（R20）**：每个子任务创建全新的 `createScopedLeaseModelManager(taskScope)`（独立 `ModelRuntime` + `InMemoryCredentialStore`），绝不与父会话或同 Profile 并发子任务共享认证状态；
     - **审批扩展 Fail-Closed（R19 P0）**：`createAgentSession()` 返回后、允许任何模型回合前，必须执行 `assertRequiredNavisExtensionsReady(...)` 核验 `extensionsResult.errors.length === 0`、`<inline:navis-approval>` 存在且注册了 `tool_call` 处理器、注册哨兵与 `childSession.extensionRunner.hasHandlers("tool_call")` 全部就绪；任一失败立即抛出 `ApprovalExtensionInitError` 并进入 `finally` 彻底释放资源（0 模型回合、0 写/Shell 执行）；
     - **签发方部分失败回滚、全生命周期租约追踪重试与隔离名额释放（R21）**：
       1. **Main 签发方立即按 `taskScope` 登记并在部分失败时原子回滚**：Main 在为某个 `taskScope` 签发每一枚租约（初始模型租约、`/api/mcp-leases` 租约、动态轮换租约、跨协议备用模型 `fallback` 租约）后**立即调用 `registerTaskLease(taskScope, token)` 登记**；若多租约签发链路中任意一步失败（例如模型租约已在 Go 服务端签发成功，随后 MCP 租约签发失败），**签发方（Main）必须在返回错误之前立即回滚并吊销该 `taskScope` 已签发的全部租约**；
       2. **统一按 `taskScope` 追踪回收并禁用静默吞错**：`PiSubagentOrchestrator` 汇总初始、轮换与备用模型令牌并调用 `revokeTaskScopeLeases(taskScope, tokens)` 统一吊销（**严禁 `.catch(() => undefined)` 静默吞掉服务端吊销失败**）；首次吊销失败时记录日志、入队 `pendingLeaseRevocations` 并触发受控重试（立即重试 + 后台守护进程重试队列），确保新旧令牌均被服务端拒绝；
       3. **隔离 `finally` 保护名额释放**：获取并发名额后**立刻进入 `try/finally`**，首个异步步骤前注册父级 `AbortSignal` 与 `activeSessions`，每阶段前检查 `throwIfAborted()`，并将 **`releaseSlot()` 置于独立内层 `finally` 守卫**中——即便租约吊销或 `McpClient.close()` 抛错，并发名额也 100% 释放，第 5 个子任务永不死锁；
     - **主子共享单次尝试取消守卫（R23 新增 P1，已纳入 `P0-A3`）**：经实测 Pi 1.10.0 `agent-session.js` L1761–1785、L2133–2143 与 L1530–1532，`childSession.abort()` 在鉴权等待期（`_isAgentRunActive === false`）不会写入中止标志，而 `_startRun()` 开始新运行时会重置内部中止标志。因此主会话与 `PiSubagentOrchestrator` 共用 `createAttemptCancellationGuard()`，在**全部三道入口**核查同一次尝试的中止态：① **迟到 `preflightResult("started")` 回调**（绝不抛错，立即异步触发 `childSession.abort()`）；② **模型流请求入口**（包装 `childSession.agent.streamFn` / `ModelRuntime` 传输层，已取消尝试在发起请求前直接中止，**绝不以 `signal.aborted === false` 发起真实模型请求**，且通过 `AbortSignal.any` 绑定尝试级信号）；③ **工具执行入口**（`navisApprovalExtension` 的 `isAttemptCancelled` 与内联 `navis-attempt-cancel-guard` 的 `before_agent_start`/`tool_call` 双重阻断，**0 工具执行**）；并在 `finally` 清理阶段**先等待实际 `promptPromise` 与 `childSession.waitForIdle()` 彻底退出后再执行 `childSession.dispose()` 与释放租约/MCP/并发名额**，保证父级取消与 `stop_task` 在鉴权等待期均满足 0 有效信号模型请求、0 工具执行、唯一 `1` 次 `subagent.done(status: "stopped")` 与 0 资源泄漏；
     - **显式允许成功终态与 `stopReason: "length"` 截断 / 缺终态处理（R22）**：`PiSubagentOrchestrator` 在事件订阅中记录本次运行的最终 `AssistantMessage`（`lastAssistantMessage`、`stopReason`、`errorMessage` 与本轮文本，**绝不盲目信任 `childSession.getLastAssistantText()`**，因为 Pi `agent-session.js:3747–3762` 会跳过无正文的错误消息从而误读早先旧答复！）。待重试全部收束后按显式白名单判定唯一终态：
       1. 用户取消/中止（`wasAborted || finalStopReason === "aborted"`）→ **`"stopped"`**；
       2. **缺失最终助手消息（`!lastAssistantMessage`）** → 返回可诊断 **`"error"`**（严禁误报 `"done"` 或 `"Subagent completed."`）；
       3. `finalStopReason === "error"` → **`"error"`** 并透传 `errorMessage`（严禁复用旧答复）；
       4. **`finalStopReason === "length"`**（Pi `pi-agent-core/dist/agent-loop.js:165–169` 标明输出因最大 Token 上限被截断）：若本轮文本为空 → 返回可诊断 **`"error"`**（严禁 `"done"` / `"Subagent completed."`）；若存在部分文本 → **保留部分正文并显式标明截断未完成**（`status: "truncated"`、`truncated: true`、`incomplete: true`、`stopReason: "length"`，绝不静默报干净 `"done"`）；
       5. **仅当 `finalStopReason` 命中显式允许的完成态集合 `{"stop", "end_turn", "toolUse"}` 且存在有效最终助手消息** → 返回 **`"done"`**；其余未知 `stopReason` 一律 Fail-Closed 返回可诊断 **`"error"`**。所有终态均同步一致地返回给父任务工具结果并发射唯一 `1` 次 `subagent.done`；
     - `Explore` / `Plan` / `Review` → `readOnly = true`：仅注册受控只读自定义工具（`read`/`ls`/`find`/`grep`/`webfetch`/`read_pdf`/`bash` 强锁 `isSafeReadOnlyBashCommand`）+ 绑定只读 `LeaseClaims` 的 `/mcp` 客户端 + 按稳定 `${serverId}:${rawToolName}` 映射的 `trustedReadOnlyExternalMcpTools` 显式白名单，`navisApprovalExtension` 设为 `readOnlySession: true`；
     - `General` → `readOnly = false`：继承完整受控工具集（不含 `task`/`stop_task`/`ask_user`）与父会话 `permissionMode`，共享父会话 `ApprovalWaiter` 与 `alwaysAllowedTools`，高危调用实时冒泡到前端 `ApprovalCard`（标题前缀 `[子任务]`）并同步发射 `subagent.progress("等待审批：...")`。
   - **Pi 1.10.0 `noTools: "builtin"` 与实际已注册工具定义核验（R09 避坑）**：
     - 经核验 Pi 1.10.0 源码（`sdk.ts` 与 `dist/core/agent-session.js:3036–3045`），当未显式传 `tools` 时，**`noTools: "all"` 会生成空允许列表 `[]` 并把过滤器同样应用于 `customTools`**，导致子 Agent 实际激活工具数为 0；
     - 因此 `createAgentSession()` **必须使用 `noTools: "builtin"` 配合受控 `customTools: roleTools`**；创建后立即调用 `assertSubagentActiveTools()`：**按角色独立校验非空必需工具基准（`ROLE_REQUIRED_TOOLS`）**，并**逐一查询 `childSession.getToolDefinition(name)`（而非遍历输入清单）**，严格核验实际已注册定义存在、`def[NAVIS_TOOL_ORIGIN]` 与预期后端（`"vm"` / `"local"` / `"navis-host"` 等）一致、且 **`def.execute === expectedDef.execute` 引用完全一致**（彻底阻断同名 Local 或宿主机 Pi 内置工具冒充 VM 受控工具！）。

2. **跨供应商 Lease 与生命周期核心实现骨架（已纳入 R19 + R03 + R09 + R20 + R21 + R22 + R23 全部修订）**：

```ts
// apps/desktop/src/workers/pi/piSubagentOrchestrator.ts (核心骨架，可直接提取至 Node 验证 R09-1 / R09-2)
const NAVIS_TOOL_ORIGIN = Symbol.for("navis.controlledToolOrigin");

type NavisToolOrigin = "local" | "vm" | "navis-host" | "mcp-navis" | "mcp-internal" | "mcp-external";

type NavisControlledToolDefinition = ToolDefinition & {
  [NAVIS_TOOL_ORIGIN]: NavisToolOrigin;
};

const CORE_BACKEND_TOOLS = new Set(["read", "write", "edit", "ls", "find", "grep", "bash"]);

const ROLE_REQUIRED_TOOLS: Record<SubagentRole, readonly string[]> = {
  Explore: ["read", "ls", "find", "grep", "bash"],
  Plan: ["read", "ls", "find", "grep", "bash"],
  Review: ["read", "ls", "find", "grep", "bash"],
  General: ["read", "write", "edit", "ls", "find", "grep", "bash"],
};

const FORBIDDEN_ALL_SUBAGENTS = ["task", "stop_task", "ask_user"] as const;
const FORBIDDEN_READONLY_SUBAGENTS = ["write", "edit"] as const;

/**
 * R09 强校验：拒绝空集合，按角色核验必需工具基准，并直接通过 childSession.getToolDefinition(name)
 * 核验会话中「实际已注册定义」的存在性、来源标签与 execute 函数引用（彻底杜绝空集放行与同名实现冒充）。
 */
export function assertSubagentActiveTools(
  childSession: Pick<AgentSession, "getActiveToolNames" | "getToolDefinition">,
  expectedTools: readonly NavisControlledToolDefinition[],
  role: SubagentRole,
  readOnly: boolean,
  backendMode: ExecutionMode,
): void {
  const requiredTools = ROLE_REQUIRED_TOOLS[role];
  if (!requiredTools || requiredTools.length === 0) {
    throw new Error(`Unknown or empty required tool baseline for subagent role "${String(role)}"`);
  }
  if (expectedTools.length === 0) {
    throw new Error(`Subagent expected tool list must not be empty for role "${role}"`);
  }

  const actualNames = new Set(childSession.getActiveToolNames());
  if (actualNames.size === 0) {
    throw new Error(`Subagent active tool set is empty for role "${role}"`);
  }

  const expectedByName = new Map<string, NavisControlledToolDefinition>();
  for (const def of expectedTools) {
    if (expectedByName.has(def.name)) {
      throw new Error(`Duplicate expected tool definition "${def.name}" for role "${role}"`);
    }
    expectedByName.set(def.name, def);
  }

  // 1. 强制校验角色必需核心工具在预期集合与实际激活集合中均完整存在
  for (const requiredName of requiredTools) {
    if (!expectedByName.has(requiredName) || !actualNames.has(requiredName)) {
      throw new Error(
        `Subagent role "${role}" missing required tool "${requiredName}": actual=[${[...actualNames].join(",")}]`,
      );
    }
  }

  // 2. 精确校验实际激活集合与预期集合 100% 一致
  if (actualNames.size !== expectedByName.size || [...expectedByName.keys()].some((n) => !actualNames.has(n))) {
    throw new Error(
      `Subagent active tool mismatch: actual=[${[...actualNames].join(",")}] expected=[${[...expectedByName.keys()].join(",")}]`,
    );
  }

  // 3. 角色边界硬禁：严禁递归派生或交互弹窗；只读角色严禁写/改工具
  const forbidden = [...FORBIDDEN_ALL_SUBAGENTS, ...(readOnly ? FORBIDDEN_READONLY_SUBAGENTS : [])];
  for (const name of forbidden) {
    if (actualNames.has(name)) {
      throw new Error(`Subagent active tools violated role boundary: unexpected "${name}"`);
    }
  }

  // 4. 查询 childSession.getToolDefinition(name) 校验「实际已注册工具定义」的来源标签与 execute 引用一致性
  for (const name of actualNames) {
    const expectedDef = expectedByName.get(name)!;
    const registeredDef = childSession.getToolDefinition(name) as
      | (ToolDefinition & { [NAVIS_TOOL_ORIGIN]?: unknown })
      | undefined;
    if (!registeredDef) {
      throw new Error(`Subagent active tool "${name}" has no registered ToolDefinition in session`);
    }
    const expectedOrigin: NavisToolOrigin = CORE_BACKEND_TOOLS.has(name)
      ? backendMode
      : expectedDef[NAVIS_TOOL_ORIGIN];
    if (registeredDef[NAVIS_TOOL_ORIGIN] !== expectedOrigin) {
      throw new Error(
        `Registered tool "${name}" origin mismatch: expected "${expectedOrigin}", got "${String(registeredDef[NAVIS_TOOL_ORIGIN])}"`,
      );
    }
    if (typeof registeredDef.execute !== "function" || registeredDef.execute !== expectedDef.execute) {
      throw new Error(
        `Registered tool "${name}" execute implementation mismatch (possible fallback to host built-in tool)`,
      );
    }
  }
}

export class SubagentAbortedBeforeStartError extends Error {
  readonly code = "SUBAGENT_ABORTED_BEFORE_START";
  constructor(taskId: string) {
    super(`Subagent ${taskId} aborted during initialization before model turn`);
    this.name = "SubagentAbortedBeforeStartError";
  }
}

/** R22 显式允许上报干净 status: "done" 的完成 stopReason 白名单（绝不把 "length" 或缺失终态误判为完成） */
const ALLOWED_CLEAN_SUCCESS_STOP_REASONS = new Set<string>(["stop", "end_turn", "toolUse"]);

/**
 * R11 + R23 主会话与子 Agent 共用的单次尝试取消守卫：
 * 跨全部三道入口检查同一次尝试的中止态（迟到 preflightResult("started")、模型流 streamFn 入口、工具执行入口），
 * 彻底杜绝 Pi 1.10.0 在鉴权等待期 abort() 无效及 _startRun() 重置内部标志导致的幽灵启动。
 */
export interface AttemptCancellationGuard {
  readonly signal: AbortSignal;
  isCancelled(): boolean;
  cancel(reason?: string): void;
  /** 门控 1：迟到 preflightResult("started") 拦截（绝不抛错，立即异步触发 session.abort()） */
  handleLateStart(session: Pick<AgentSession, "abort">): boolean;
  /** 门控 2：包装模型流入口，已取消尝试绝不以 signal.aborted===false 发起真实模型请求 */
  wrapStreamFn<TStreamFn extends (...args: any[]) => any>(baseStreamFn: TStreamFn): TStreamFn;
  /** 门控 3：工具执行入口检查 */
  checkToolEntry(toolName: string): { block: true; reason: string } | undefined;
}

export function createAttemptCancellationGuard(opts?: {
  parentSignal?: AbortSignal;
  isExternallyCancelled?: () => boolean;
}): AttemptCancellationGuard {
  const controller = new AbortController();
  const isCancelled = () =>
    Boolean(
      controller.signal.aborted ||
        opts?.parentSignal?.aborted ||
        opts?.isExternallyCancelled?.(),
    );

  const cancel = (reason = "Attempt cancelled") => {
    if (!controller.signal.aborted) {
      controller.abort(new Error(reason));
    }
  };

  return {
    signal: controller.signal,
    isCancelled,
    cancel,
    handleLateStart(session) {
      if (!isCancelled()) return false;
      cancel("Late start aborted");
      void session.abort().catch(() => undefined);
      return true;
    },
    wrapStreamFn<TStreamFn extends (...args: any[]) => any>(baseStreamFn: TStreamFn): TStreamFn {
      return ((
        model: unknown,
        context: unknown,
        streamOpts?: { signal?: AbortSignal; [key: string]: unknown },
      ) => {
        if (isCancelled()) {
          throw new Error("Attempt cancelled before model stream request (R23)");
        }
        const combinedSignal = streamOpts?.signal
          ? AbortSignal.any([streamOpts.signal, controller.signal])
          : controller.signal;
        if (combinedSignal.aborted) {
          throw new Error("Attempt cancelled before model stream request (R23)");
        }
        return baseStreamFn(model, context, { ...(streamOpts ?? {}), signal: combinedSignal });
      }) as TStreamFn;
    },
    checkToolEntry(toolName: string) {
      if (!isCancelled()) return undefined;
      return { block: true, reason: `当前尝试已取消，阻断工具执行：${toolName}` };
    },
  };
}

/** 从本次运行实际观测到的最终 AssistantMessage 提取文本（避免 Pi getLastAssistantText 跳过失败消息读取历史旧答复，R22） */
function extractAssistantMessageText(msg: { content?: unknown } | undefined): string {
  if (!msg || !Array.isArray(msg.content)) return "";
  return msg.content
    .filter(
      (b): b is { type: "text"; text: string } =>
        Boolean(
          b &&
            typeof b === "object" &&
            (b as Record<string, unknown>).type === "text" &&
            typeof (b as Record<string, unknown>).text === "string",
        ),
    )
    .map((b) => b.text)
    .join("")
    .trim();
}

export class PiSubagentOrchestrator {
  private readonly activeSessions = new Map<
    string,
    { abort: () => Promise<void>; session?: AgentSession }
  >();
  /** R21：服务端租约吊销失败的可追踪重试队列（严禁 .catch(() => undefined) 静默丢弃） */
  private readonly pendingLeaseRevocations = new Map<
    string,
    { taskScope: string; tokens: Set<string>; attempts: number; lastError?: string }
  >();

  private async revokeTaskScopeWithRetry(taskScope: string, tokens: string[]): Promise<void> {
    const maxImmediateAttempts = 2;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxImmediateAttempts; attempt++) {
      try {
        await this.revokeTaskScopeLeases(taskScope, tokens);
        this.pendingLeaseRevocations.delete(taskScope);
        return;
      } catch (err) {
        lastErr = err;
        const entry = this.pendingLeaseRevocations.get(taskScope) ?? {
          taskScope,
          tokens: new Set<string>(),
          attempts: 0,
        };
        for (const t of tokens) entry.tokens.add(t);
        entry.attempts += 1;
        entry.lastError = err instanceof Error ? err.message : String(err);
        this.pendingLeaseRevocations.set(taskScope, entry);
        this.onLeaseRevocationFailed?.({
          taskScope,
          tokens: Array.from(entry.tokens),
          attempt: entry.attempts,
          error: entry.lastError,
        });
      }
    }
    const pending = this.pendingLeaseRevocations.get(taskScope);
    if (pending) {
      this.scheduleLeaseRevocationRetry?.({
        taskScope,
        tokens: Array.from(pending.tokens),
        attempts: pending.attempts,
        error: pending.lastError ?? String(lastErr),
      });
    }
  }

  async runSubagent(req: SubagentRunRequest): Promise<SubagentRunResult> {
    await this.acquireSlot(req.signal);

    // R21：获取并发名额后立即进入 try/finally 保护，所有资源指针与守卫集中在最外层管理
    let slotAcquired = true;
    const taskId = `sub-${randomUUID().slice(0, 8)}`;
    const readOnly = READ_ONLY_SUBAGENT_ROLES.has(req.role);
    // R03：在申请任何租约之前先分配唯一子任务作用域（workspaceSessionId 保持父会话 ID，绝不改写父权限）
    const taskScope = `${this.sessionId}:${taskId}`;
    const startedAt = Date.now();

    // R23：实例化主子共享的单次尝试取消守卫（覆盖迟到启动、模型流入口与工具执行三道门控）
    const attemptGuard = createAttemptCancellationGuard({
      parentSignal: req.signal,
      isExternallyCancelled: () => this.stoppedTaskIds.has(taskId),
    });
    const trackedLeaseTokens = new Set<string>();
    let leaseScopeAllocated = false;
    let childModelManager: NavisLeaseModelManager | undefined;
    let childNavisMcpClient: McpClient | undefined;
    let childSession: AgentSession | undefined;
    let promptPromise: Promise<void> | undefined;
    let unsub: (() => void) | undefined;
    let startedEmitted = false;
    let terminalEmitted = false;
    let toolCount = 0;
    let totalTokens = 0;
    let totalCostUsd = 0;
    let stepCount = 0;
    let stepLimitReached = false;
    // R22：显式追踪本次运行的最终助手消息（含 stopReason / errorMessage / 本轮文本），跨重试以最终消息为准
    let lastAssistantMessage:
      | { stopReason?: string; errorMessage?: string; content?: unknown }
      | undefined;
    let lastAssistantText = "";

    const recordLeaseToken = (token: string | undefined) => {
      const trimmed = token?.trim();
      if (trimmed && trimmed !== "navis-local-no-key") {
        trackedLeaseTokens.add(trimmed);
      }
    };

    const emitDoneOnce = (
      status: "done" | "truncated" | "stopped" | "error",
      summary: string,
      meta?: { truncated?: boolean; incomplete?: boolean; stopReason?: string },
    ) => {
      if (terminalEmitted || !startedEmitted) return;
      terminalEmitted = true;
      const durationMs = Date.now() - startedAt;
      const costUsd = totalCostUsd > 0 ? Number(totalCostUsd.toFixed(6)) : undefined;
      this.emit({
        type: "subagent.done",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        taskId,
        status,
        summary,
        ...(meta?.truncated ? { truncated: true } : {}),
        ...(meta?.incomplete ? { incomplete: true } : {}),
        ...(meta?.stopReason ? { stopReason: meta.stopReason } : {}),
        durationMs,
        toolCount,
        tokens: totalTokens,
        ...(costUsd !== undefined ? { costUsd } : {}),
      });
    };

    const abortChild = async () => {
      // 必须同步设置取消态后再异步触发 childSession.abort()，确保鉴权期迟到启动/流入口立即可见
      attemptGuard.cancel("Subagent cancelled");
      await childSession?.abort().catch(() => undefined);
    };

    const onParentAbort = () => {
      void abortChild();
    };

    const throwIfAborted = () => {
      if (attemptGuard.isCancelled()) {
        throw new SubagentAbortedBeforeStartError(taskId);
      }
    };

    try {
      // R21：在第一个异步初始化步骤之前即注册父级 AbortSignal 与 stop_task 入口
      this.activeSessions.set(taskId, { abort: abortChild });
      req.signal?.addEventListener("abort", onParentAbort, { once: true });
      throwIfAborted();

      // 1. 解析角色路由并基于已分配的 { workspaceSessionId, taskScope, readOnly } 申请模型租约 + 真实 MCP 租约（R03 + R21）
      //    R21 契约：Main 每签发一枚租约立即按 taskScope 登记（registerTaskLease），多步签发任一失败时签发方立即回滚；
      //    同时通过 onLeaseIssued 回调 + finally 按 taskScope 统一吊销形成双保险，绝不泄漏部分签发租约！
      leaseScopeAllocated = true;
      const { endpoint, mcpEndpoint, thinkingLevel } = await this.resolveRoleEndpoint(req.role, {
        workspaceSessionId: this.sessionId,
        taskScope,
        readOnly,
        signal: attemptGuard.signal,
        onLeaseIssued: (tok: string) => recordLeaseToken(tok),
      });
      recordLeaseToken(endpoint.leaseToken);
      recordLeaseToken(mcpEndpoint?.token);
      throwIfAborted();

      // 2. R20：为本子任务实例化完全隔离的 ModelRuntime + InMemoryCredentialStore（绝不与父/并发子任务共享！）
      childModelManager = await createScopedLeaseModelManager(taskScope);
      const model = await childModelManager.upsertLeasedEndpoint(endpoint, taskScope);
      throwIfAborted();

      // 3. 使用子任务专属的真实 MCP 租约连接 ops-daemon /mcp（protocol: "2026-07-28"，R03 + R07）
      if (mcpEndpoint) {
        childNavisMcpClient = await this.mcpBridge.createScopedNavisClient({
          mcpUrl: mcpEndpoint.url,
          mcpLeaseToken: mcpEndpoint.token,
          taskScope,
        });
      }
      throwIfAborted();

      // 4. 构建极简内存子 ResourceLoader + R19 审批扩展注册句柄 + R23 工具/启动前取消守卫
      const approvalHandle = createApprovalExtensionHandle();
      let expectedLoadGeneration = approvalHandle.beginLoadCycle();
      const childLoader = new DefaultResourceLoader({
        cwd: this.backend.rootDir,
        agentDir: this.ephemeralAgentDir,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        disabledBuiltinExtensions: ["mcp", "codemode", "tool-search"],
        systemPrompt: buildSubagentSystemPrompt(req.role, this.getBaseSystemPrompt(), readOnly),
        extensionFactories: [
          createNavisApprovalExtension({
            sessionId: this.sessionId,
            readOnlySession: readOnly,
            subagentTaskId: taskId,
            approvalHandle,
            getExpectedLoadGeneration: () => expectedLoadGeneration,
            trustedReadOnlyExternalMcpTools: this.trustedReadOnlyExternalMcpTools,
            getExternalMcpToolIdentity: (name) => this.mcpBridge.getExternalMcpToolIdentity?.(name),
            isAttemptCancelled: () => attemptGuard.isCancelled(),
            getPolicyContext: (ann) => this.getPolicyContext(ann),
            getToolAnnotations: (name) => this.mcpBridge.getToolAnnotations(name),
            validateToolInputSchema: (name, cand) => this.validateToolInputSchema(name, cand),
            validateToolPolicyBounds: (name, cand) => this.validateToolPolicyBounds(name, cand),
            approvalWaiter: this.parentApprovalWaiter, // General HITL 冒泡至主会话审批卡；readOnly=true 永不触达
            alwaysAllowedTools: this.alwaysAllowedTools,
            deniedToolCallIds: this.deniedToolCallIds,
            emitEvent: this.emit,
          }),
          // R23 门控 3（双保险）：无论审批扩展是否处于测试替身态，均在 before_agent_start 与 tool_call 入口拦截已取消尝试
          {
            name: "navis-attempt-cancel-guard",
            factory: (pi) => {
              pi.on("before_agent_start", async () => {
                if (attemptGuard.isCancelled()) {
                  throw new Error(`Subagent ${taskId} cancelled before agent start (R23)`);
                }
              });
              pi.on("tool_call", async (ev: { toolName: string }) =>
                attemptGuard.checkToolEntry(ev.toolName),
              );
            },
          },
        ],
      });
      await childLoader.reload();
      throwIfAborted();

      // 5. 创建隔离内存子会话（R09：必须 noTools: "builtin" + 受控 customTools；R20：传入独立 modelRuntime）
      const roleTools = this.buildSubagentToolDefinitions({
        role: req.role,
        readOnly,
        navisMcpClient: childNavisMcpClient,
        trustedReadOnlyExternalMcpTools: this.trustedReadOnlyExternalMcpTools,
      });
      const { session, extensionsResult } = await createAgentSession({
        cwd: this.backend.rootDir,
        agentDir: this.ephemeralAgentDir,
        modelRuntime: childModelManager.getRuntime(),
        model,
        thinkingLevel,
        noTools: "builtin",
        customTools: roleTools,
        resourceLoader: childLoader,
        sessionManager: SessionManager.inMemory(this.backend.rootDir),
        settingsManager: this.inMemorySettingsManager,
      });
      childSession = session;
      // R23 门控 2：包装底层模型流入口，确保鉴权期取消后绝不携带 signal.aborted===false 发起真实模型流请求
      if (typeof childSession.agent.streamFn === "function") {
        const rawStreamFn = childSession.agent.streamFn.bind(childSession.agent);
        childSession.agent.streamFn = attemptGuard.wrapStreamFn(rawStreamFn);
      }
      this.activeSessions.set(taskId, { session: childSession, abort: abortChild });
      throwIfAborted();

      // 6. R19 (P0)：Fail-Closed 核验审批扩展零错误、tool_call 处理器与哨兵均就绪（失败直接进 finally，0 模型回合）
      assertRequiredNavisExtensionsReady({
        session: childSession,
        extensionsResult,
        requiredExtensionNames: [NAVIS_APPROVAL_EXTENSION_NAME],
        approvalHandle,
        expectedGeneration: expectedLoadGeneration,
      });

      // 7. R09：核验实际已注册工具集、角色必需基准、NAVIS_TOOL_ORIGIN 与 execute 引用一致性
      assertSubagentActiveTools(childSession, roleTools, req.role, readOnly, this.backend.mode);
      throwIfAborted();

      // 链式包装 `agent.finishTurn` 返回 `{ action: "end" }` 控制最大步数优雅收束
      const prevFinishTurn = childSession.agent.finishTurn;
      childSession.agent.finishTurn = async (turn, signal) => {
        const prevDecision = await prevFinishTurn?.(turn, signal);
        stepCount += 1;
        if (stepCount >= this.maxSteps) {
          stepLimitReached = true;
          return { action: "end" };
        }
        return prevDecision;
      };

      // 8. 发射 subagent.started 并订阅事件流（严格在所有安全校验与中止检查通过之后！）
      startedEmitted = true;
      this.emit({
        type: "subagent.started",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        taskId,
        title: req.description,
        description: req.description,
        role: req.role,
        provider: endpoint.provider,
        model: endpoint.model,
        effort: mapPiThinkingToNavisEffort(thinkingLevel),
        ...(req.parentToolCallId ? { parentToolCallId: req.parentToolCallId } : {}),
      });

      unsub = childSession.subscribe((ev) => {
        if (ev.type === "tool_execution_start") {
          toolCount += 1;
          const arg = summarizeToolArg(ev.args);
          this.emit({
            type: "subagent.progress",
            sessionId: this.sessionId,
            timestamp: nowIso(),
            taskId,
            message: arg ? `${ev.toolName}: ${arg}` : ev.toolName,
            tool: ev.toolName,
            ...(arg ? { arg } : {}),
            stepStatus: "running",
            toolCount,
            tokens: totalTokens,
          });
        } else if (ev.type === "tool_execution_end") {
          this.emit({
            type: "subagent.progress",
            sessionId: this.sessionId,
            timestamp: nowIso(),
            taskId,
            message: ev.isError ? `${ev.toolName} error` : `${ev.toolName} completed`,
            tool: ev.toolName,
            stepStatus: ev.isError ? "error" : "done",
            toolCount,
            tokens: totalTokens,
          });
        } else if (ev.type === "message_end" && ev.message.role === "assistant") {
          // R22：每次重试或新轮次结束均覆盖记录本次运行的最终助手消息与本轮文本
          lastAssistantMessage = ev.message;
          lastAssistantText = extractAssistantMessageText(ev.message);
          totalTokens += ev.message.usage.totalTokens;
          totalCostUsd += ev.message.usage.cost?.total ?? 0;
          this.recordParentUsage({
            kind: "subagent",
            provider: ev.message.provider,
            model: ev.message.model,
            usage: ev.message.usage,
            note: `${req.role}:${taskId}`,
          });
        }
      });

      throwIfAborted();
      promptPromise = childSession.prompt(req.prompt, {
        expandPromptTemplates: false,
        preflightResult: (res) => {
          // R23 门控 1：鉴权等待期间若已取消，迟到 preflightResult("started") 绝不抛错，立即异步触发 childSession.abort()
          if (res === "started" && attemptGuard.isCancelled()) {
            attemptGuard.handleLateStart(childSession!);
          }
        },
      });
      await promptPromise;

      // 9. R22：待重试完全收束后，按显式允许的完成态严格判定唯一终态（stopped / error / truncated / done）
      const wasAborted = attemptGuard.isCancelled();
      const finalStopReason = lastAssistantMessage?.stopReason;
      const durationMs = Date.now() - startedAt;
      const costUsd = totalCostUsd > 0 ? Number(totalCostUsd.toFixed(6)) : undefined;

      if (wasAborted || finalStopReason === "aborted") {
        const stopSummary =
          lastAssistantMessage?.errorMessage?.trim() || "Subagent cancelled by user.";
        emitDoneOnce("stopped", stopSummary, { stopReason: "aborted" });
        return {
          taskId,
          status: "stopped",
          summary: stopSummary,
          stopReason: "aborted",
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      if (!lastAssistantMessage) {
        // R22：本次运行未收到任何有效最终助手消息 -> 返回可诊断 error，严禁误报 "done" 或 "Subagent completed."
        const errMsg = "Subagent finished without a valid final assistant message (missing assistant message_end).";
        emitDoneOnce("error", errMsg);
        return {
          taskId,
          status: "error",
          summary: errMsg,
          errorMessage: errMsg,
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      if (finalStopReason === "error") {
        // 严禁把 stopReason="error" 上报为 "done"，严禁输出 "Subagent completed." 或复用早先轮次的旧文本！
        const errMsg =
          lastAssistantMessage.errorMessage?.trim() ||
          "Subagent model request failed (stopReason=error)";
        emitDoneOnce("error", errMsg, { stopReason: "error" });
        return {
          taskId,
          status: "error",
          summary: errMsg,
          errorMessage: errMsg,
          stopReason: "error",
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      if (finalStopReason === "length") {
        // R22（对齐 Pi agent-loop.js:165-169）：输出因达到 Token 上限被截断，绝不静默上报干净 "done"！
        if (!lastAssistantText) {
          const errMsg = "Subagent output truncated at max token limit with empty content (stopReason=length).";
          emitDoneOnce("error", errMsg, { truncated: true, incomplete: true, stopReason: "length" });
          return {
            taskId,
            status: "error",
            summary: errMsg,
            errorMessage: errMsg,
            truncated: true,
            incomplete: true,
            stopReason: "length",
            toolCount,
            tokens: totalTokens,
            ...(costUsd !== undefined ? { costUsd } : {}),
            durationMs,
          };
        }
        const truncatedSummary = `${lastAssistantText}\n\n[注：模型输出因达到最大长度上限被截断 (stopReason=length)，结果未完成]`;
        emitDoneOnce("truncated", truncatedSummary, {
          truncated: true,
          incomplete: true,
          stopReason: "length",
        });
        return {
          taskId,
          status: "truncated",
          summary: truncatedSummary,
          truncated: true,
          incomplete: true,
          stopReason: "length",
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      if (!finalStopReason || !ALLOWED_CLEAN_SUCCESS_STOP_REASONS.has(finalStopReason)) {
        const errMsg = `Subagent finished with unexpected stopReason="${String(finalStopReason)}"`;
        emitDoneOnce("error", errMsg, { ...(finalStopReason ? { stopReason: finalStopReason } : {}) });
        return {
          taskId,
          status: "error",
          summary: errMsg,
          errorMessage: errMsg,
          ...(finalStopReason ? { stopReason: finalStopReason } : {}),
          toolCount,
          tokens: totalTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
          durationMs,
        };
      }

      // 仅对显式允许的完成态 ("stop" / "end_turn" / "toolUse") 且存在有效最终助手消息上报干净 "done"
      const rawSummary = lastAssistantText || "Subagent completed.";
      const summary = stepLimitReached
        ? `${rawSummary}\n\n[注：已达到子任务最大步数上限 (${this.maxSteps})，已提前收敛返回当前结论]`
        : rawSummary;
      emitDoneOnce("done", summary, { stopReason: finalStopReason });
      return {
        taskId,
        status: "done",
        summary,
        stopReason: finalStopReason,
        toolCount,
        tokens: totalTokens,
        ...(costUsd !== undefined ? { costUsd } : {}),
        durationMs,
      };
    } catch (err) {
      const wasAborted =
        err instanceof SubagentAbortedBeforeStartError || attemptGuard.isCancelled();
      const errMsg = err instanceof Error ? err.message : String(err);
      emitDoneOnce(wasAborted ? "stopped" : "error", errMsg);
      throw err;
    } finally {
      // R21 + R23：先等待实际运行彻底退出，再隔离释放会话/MCP/模型运行时/租约与并发名额
      try {
        if (promptPromise) {
          try {
            await promptPromise;
          } catch {
            // 运行错误或中止已在主路径处理，此处仅确保 run 彻底退出
          }
        }
        if (childSession) {
          try {
            await childSession.waitForIdle?.();
          } catch {
            // 清理阶段不阻断后续资源回收与名额释放
          }
        }
        unsub?.();
        req.signal?.removeEventListener("abort", onParentAbort);
        this.activeSessions.delete(taskId);
        this.stoppedTaskIds.delete(taskId);
        try {
          childSession?.dispose();
        } catch {
          // 清理阶段不阻断后续资源回收与名额释放
        }
        if (childNavisMcpClient) {
          try {
            await childNavisMcpClient.close();
          } catch {
            // 不阻断租约吊销与名额释放
          }
        }
        if (childModelManager) {
          for (const tok of childModelManager.getIssuedLeaseTokens?.() ?? []) {
            recordLeaseToken(tok);
          }
          try {
            await childModelManager.dispose();
          } catch {
            // 不阻断租约吊销与名额释放
          }
        }
        // R21：按 taskScope 统一吊销初始、轮换、备用与部分签发租约，失败显式记录并重试（严禁静默吞错）
        if (leaseScopeAllocated || trackedLeaseTokens.size > 0) {
          await this.revokeTaskScopeWithRetry(taskScope, Array.from(trackedLeaseTokens));
        }
      } finally {
        if (slotAcquired) {
          slotAcquired = false;
          this.releaseSlot();
        }
      }
    }
  }

  /** stop_task 精确取消单个子任务（包括尚在初始化阶段的子任务） */
  stopTask(taskId: string): { stopped: boolean; taskId: string } {
    this.stoppedTaskIds.add(taskId);
    const entry = this.activeSessions.get(taskId);
    if (!entry) return { stopped: false, taskId };
    void entry.abort();
    return { stopped: true, taskId };
  }
}
```

- **Ch.7.2 强制验收测试矩阵（R09 + R19 + R20 + R21 + R22 + R23，全部纳入 `P0-A3`）**：
  - **R09**：独立提取 `assertSubagentActiveTools` 验证 ① `R09-1` 空预期与空实际集合立即拒启动；② `R09-2` 预期 VM `read` 而实际 `getToolDefinition("read")` 为同名 Local 实现（或 `execute` 引用不匹配）立即拒启动；③ 在 Local 与 VM 双模式下分别执行一次受控读取，确认调用确实抵达对应目标后端；
  - **R19（子 Agent P0）**：向 General 子 Agent 注入抛出异常的审批扩展工厂及缺失 `tool_call` 处理器的扩展 → 断言抛出 `ApprovalExtensionInitError`、并发名额归还、模型调用 `0` 次、受控写入/Shell 执行 `0` 次；
  - **R20**：2 个同 Profile 任务（父+子或双子任务）交错多轮请求，中途轮换/吊销一方租约 → 另一方持续成功且模型、请求头与 Go `token_usage` 归属正确；
  - **R21**：① **部分签发回滚**：模拟模型租约已在服务端签发成功、随后 MCP 租约签发失败 → 断言签发方（Main）与 `finally` 双保险立即回滚，服务端残留有效租约数严格为 `0`、并发名额释放；② **初始 + 轮换 + 备用模型租约回收与首次吊销失败重试**：运行中发生 `rotateLeaseToken` 换租与备用模型 `fallback` 租约申请，并注入首次吊销瞬时失败 → 断言失败被显式记录/入队重试（零静默吞错）、服务端最终拒绝旧令牌与新令牌（残留 `0` 租约）、兄弟任务持续可用且独立 `finally` 保证并发名额释放；③ 在并发上限 4 下连续注入 4 类初始化故障（部分签发失败、审批扩展加载失败、工具断言失败、初始化中途取消）→ 断言 0 模型调用、0 残留 `McpClient`/租约、0 重复终态，且**第 5 个子任务立即正常启动并完成**；
  - **R22**：单测及集成验证 8 类子任务终态场景：① **不可重试 400 错误**（`message_end(stopReason: "error", errorMessage: "400 ...")` 且 `prompt()` 正常返回空正文）→ `status: "error"`、透传 `errorMessage`、绝不输出 `"Subagent completed."`；② **重试耗尽失败** → `status: "error"` 并同步至父工具结果与唯一 `1` 次 `subagent.done`；③ **先瞬时失败后重试成功**（503 后重试 `stopReason: "stop"`）→ `status: "done"` 且返回恢复后的最终结论；④ **已有旧正文后再在最终回合失败**（早期 `toolUse` 有文本、末轮 `stopReason: "error"` 空文本）→ 断言 `status: "error"`、**绝不复用早先旧答复**；⑤ **`stopReason: "length"` 空正文** → 断言 `status: "error"`（绝不 `"done"` / `"Subagent completed."`）；⑥ **`stopReason: "length"` 部分正文** → 断言**保留部分正文**并显式标记未完成（`status: "truncated"`、`truncated: true`、`stopReason: "length"`，同步至父工具结果与唯一 `subagent.done`）；⑦ **缺失最终助手消息**（`prompt()` 正常返回且无任何助手 `message_end`）→ 断言 `status: "error"`（绝不 `"done"` / `"Subagent completed."`）；⑧ **用户取消** → `status: "stopped"` 且仅 `1` 个终态事件；
  - **R23（新增 P1，纳入 `P0-A3`）**：分别注入 ① **父级 `AbortSignal` 取消** 与 ② **`stop_task(taskId)` 取消**，均在子任务进入 `_validateModelAndAuth()` 鉴权等待期时触发取消，再释放鉴权等待 → 断言**不会带有效信号（`signal.aborted === false`）发起模型请求**、**真实出网模型请求为 `0`**、**工具执行次数为 `0`**、清理前已等待实际运行退出（`dispose()` 绝不在运行活跃期内提前调用）、仅发射唯一 `1` 次 `subagent.done(status: "stopped")` 且租约、MCP 客户端、`ModelRuntime` 与并发名额 100% 释放。

---

## 8. 会话持久化（JSONL Tree）、上下文压缩、Steering/Follow-Up 与 PDF 多模态策略

### 8.1 持久化演进：从 `agent-messages.jsonl` + 内存 `branchStore` 迁至 Pi `SessionManager` JSONL Tree

#### 1) 会话目录文件布局（`<workspaceDir>/`）

| 文件 | 角色与写入者 | 变更说明 |
| :--- | :--- | :--- |
| **`pi-session.jsonl`**（新主真相源） | Pi `SessionManager` v3 树形 JSONL（`SessionHeader` + `SessionEntry` 节点含 `id` / `parentId` / `timestamp`），通过 **`SessionManager.open(path.join(workspaceDir, "pi-session.jsonl"), workspaceDir, rootDir)`** 显式绑定固定路径（**不使用 `SessionManager.create()` 的时间戳文件名**） | **替代 `agent-messages.jsonl` 与 Renderer 内存 `branchStore`**；所有分支、编辑重发、重新生成、模型切换、压缩摘要与用量均以不可变 append-only 树节点落盘 |
| **`transcript.jsonl`**（检索索引保留） | Main `CoworkManager.appendTranscript()` 持续追加 `TimelineEntry` | **100% 保持原格式**，确保 `transcriptSearchWorker` 离线全文检索零改造无缝工作（Fork 新会话在独立目标工作区同步生成独立 `transcript.jsonl`） |
| **`session.json`**（轻量元数据与活跃分支快照） | Main `CoworkManager.persistSession()` | 保存标题、挂载、产出物、权限、`readOnlySession`、**持久化 `activeLeafId`**（分支切换后即便不发新消息也立即落盘）与活跃分支投影 `timeline` 供秒开展示 |
| **`agent-messages.jsonl.migrated`**（只读归档） | 一次性迁移后重命名保留 | 永不直接删除用户历史文件，保障可回溯审计与 Phase 1 应急撤回能力 |

#### 2) 固定路径绑定、`activeLeafId` 恢复、隔离 Fork 与外层 `regenerateTurn`（R10 + R11）

经核验 Pi 1.10.0 `packages/coding-agent/src/core/session-manager.ts` 与 `agent-session.ts`，必须遵循以下 **4 项严格契约**（彻底淘汰旧版 `rewriteMessages` 并规避 Pi 原始 API 陷阱）：

1. **统一固定路径打开与 `activeLeafId` 校验恢复（R10）**：
   - `SessionManager.create(rootDir, workspaceDir)` 会自动生成带时间戳与会话 ID 的文件名，且 `SessionManager.branch(entryId)` 仅修改内存 `leafId` 指针——重新打开文件重建索引时 Pi 默认指向 JSONL 末尾记录而非上次选中的旧分支！
   - 因此新建、迁移后首次加载、重开会话**统一走单一入口 `openNavisSessionManager()`**：若 `<workspaceDir>/pi-session.jsonl` 尚不存在则先原子写入合法 v3 `SessionHeader`（`{ type: "session", version: 3, id: sessionId, timestamp, cwd: rootDir }`），再统一调用 **`SessionManager.open(sessionFile, workspaceDir, rootDir)`**；随后在调用 `createAgentSession()` / `buildSessionContext()` **之前**，读取 `session.json` 中持久化的 `activeLeafId` 并校验其存在于树中，显式调用 `sessionManager.branch(savedActiveLeafId)`（若为根复位 `null` 则调 `resetLeaf()`）恢复精准分支指针！

```ts
// apps/desktop/src/workers/pi/piSessionPersistence.ts (R10 核心蓝图)
import fs from "node:fs";
import path from "node:path";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";

export const PI_SESSION_FILENAME = "pi-session.jsonl";

function ensureSessionHeaderFile(sessionFile: string, sessionId: string, rootDir: string): void {
  if (fs.existsSync(sessionFile)) return;
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  const header = {
    type: "session",
    version: 3,
    id: sessionId,
    timestamp: new Date().toISOString(),
    cwd: rootDir,
  };
  const tmpFile = `${sessionFile}.init.tmp`;
  fs.writeFileSync(tmpFile, `${JSON.stringify(header)}\n`, "utf8");
  fs.renameSync(tmpFile, sessionFile);
}

/** 统一新建、迁移与重开流程：显式绑定 <workspaceDir>/pi-session.jsonl 并在构建上下文前恢复 activeLeafId */
export function openNavisSessionManager(opts: {
  sessionId: string;
  workspaceDir: string;
  rootDir: string;
  savedActiveLeafId?: string | null;
}): { sessionManager: SessionManager; restoredLeafId: string | null } {
  const sessionFile = path.join(opts.workspaceDir, PI_SESSION_FILENAME);
  ensureSessionHeaderFile(sessionFile, opts.sessionId, opts.rootDir);

  const sessionManager = SessionManager.open(sessionFile, opts.workspaceDir, opts.rootDir);
  if (path.resolve(sessionManager.getSessionFile() ?? "") !== path.resolve(sessionFile)) {
    throw new Error(`SessionManager file binding mismatch: expected ${sessionFile}`);
  }

  // 在 createAgentSession / buildSessionContext 之前校验并恢复持久化分支指针
  if (opts.savedActiveLeafId === null) {
    sessionManager.resetLeaf();
  } else if (typeof opts.savedActiveLeafId === "string" && opts.savedActiveLeafId.length > 0) {
    const target = sessionManager.getEntry(opts.savedActiveLeafId);
    if (target) {
      sessionManager.branch(opts.savedActiveLeafId);
    }
    // 若因异常崩溃导致悬空 ID，安全回落至最新有效叶节点并在后续回写修复 session.json
  }
  return { sessionManager, restoredLeafId: sessionManager.getLeafId() };
}

/**
 * R10 隔离非破坏 Fork：
 * 严禁在源会话 live SessionManager 上直接调用 createBranchedSession()（会就地篡改源会话 ID/文件路径/条目集！）。
 * 改为只读提取 root -> fromEntryId 祖先链，原子写入目标工作区独立 pi-session.jsonl 并用全新 SessionManager 打开。
 */
export function forkNavisSessionIsolated(opts: {
  sourceManager: SessionManager;
  fromEntryId: string;
  targetSessionId: string;
  targetWorkspaceDir: string;
  targetRootDir: string;
}): { targetSessionFile: string; targetLeafId: string | null; entries: SessionEntry[] } {
  const branchEntries = opts.sourceManager.getBranch(opts.fromEntryId);
  if (branchEntries.length === 0) {
    throw new Error(`Fork entry not found in source session: ${opts.fromEntryId}`);
  }

  fs.mkdirSync(opts.targetWorkspaceDir, { recursive: true });
  const targetSessionFile = path.join(opts.targetWorkspaceDir, PI_SESSION_FILENAME);
  const header = {
    type: "session",
    version: 3,
    id: opts.targetSessionId,
    timestamp: new Date().toISOString(),
    cwd: opts.targetRootDir,
    parentSession: opts.sourceManager.getSessionFile(),
  };

  const lines = [JSON.stringify(header), ...branchEntries.map((e) => JSON.stringify(e))];
  const tmpFile = `${targetSessionFile}.fork.tmp`;
  fs.writeFileSync(tmpFile, `${lines.join("\n")}\n`, "utf8");
  fs.renameSync(tmpFile, targetSessionFile);

  // 用独立 SessionManager 校验新文件可读且分支指针精确落在 fromEntryId
  const forkedManager = SessionManager.open(targetSessionFile, opts.targetWorkspaceDir, opts.targetRootDir);
  forkedManager.branch(opts.fromEntryId);
  return {
    targetSessionFile,
    targetLeafId: forkedManager.getLeafId(),
    entries: branchEntries,
  };
}

/**
 * 判断该节点在 Pi `resolveTreeNavigationTarget()` (agent-session.js:93–101) 中是否会被回退至 parentId。
 * Pi 对 user 消息和 custom_message 会返回 `{ newLeafId: entry.parentId, editorText }`（首条用户消息的 parentId 为 null！）。
 */
function isPiRewindingEntry(entry: SessionEntry): boolean {
  return (
    entry.type === "custom_message" ||
    (entry.type === "message" && entry.message.role === "user")
  );
}

/**
 * R10「查看/切换分支」目标叶节点解析器：
 * 严格将「无损查看分支」与「编辑历史消息」分离。
 * - 若目标本身是非回退节点（如 assistant 回复 / toolResult / compaction）：直接以该节点为显示叶节点；
 * - 若目标为 user / custom_message（含首条用户消息或编辑重发的兄弟分支）：
 *   沿其子树向下解析该分支最新的实际展示叶节点（如该分支最近的 assistant 回复叶节点），
 *   彻底避免直接调 `session.navigateTree(userEntryId)` 误退回 parentId 甚至持久化 `null`！
 * - 若该用户节点尚无任何非回退后代（例如首条未回答/中断的用户消息）：返回 `useDirectBranch: true`，
 *   由宿主直接 `sessionManager.branch(targetEntryId)` 并同步上下文，绝不持久化 `null`。
 */
export function resolveBranchDisplayLeaf(
  sessionManager: Pick<SessionManager, "getEntry" | "getChildren">,
  targetEntryId: string,
  preferredDescendantLeafId?: string,
): { displayLeafId: string; useDirectBranch: boolean } {
  const target = sessionManager.getEntry(targetEntryId);
  if (!target) {
    throw new Error(`Target entry not found in session tree: ${targetEntryId}`);
  }
  if (!isPiRewindingEntry(target)) {
    return { displayLeafId: target.id, useDirectBranch: false };
  }

  // 若调用方记录了该分支此前停留的有效非回退后代叶节点，优先沿该后代恢复
  if (preferredDescendantLeafId) {
    let cursor = sessionManager.getEntry(preferredDescendantLeafId);
    while (cursor) {
      if (cursor.id === target.id) {
        const prefEntry = sessionManager.getEntry(preferredDescendantLeafId)!;
        if (!isPiRewindingEntry(prefEntry)) {
          return { displayLeafId: prefEntry.id, useDirectBranch: false };
        }
        break;
      }
      cursor = cursor.parentId ? sessionManager.getEntry(cursor.parentId) : undefined;
    }
  }

  // 向下沿最新子节点推进至该分支的实际叶节点，并回溯确保最终落点不是会触发 Pi 回退的用户节点
  let current: SessionEntry = target;
  let lastNonRewinding: SessionEntry | undefined;
  const visited = new Set<string>([current.id]);
  while (true) {
    const children = sessionManager.getChildren(current.id);
    if (children.length === 0) break;
    // 取时间戳最新（或追加顺序最晚）的子节点作为该分支默认展示叶
    const next = children[children.length - 1]!;
    if (visited.has(next.id)) break;
    visited.add(next.id);
    current = next;
    if (!isPiRewindingEntry(current)) {
      lastNonRewinding = current;
    }
  }

  if (lastNonRewinding) {
    return { displayLeafId: lastNonRewinding.id, useDirectBranch: false };
  }
  // 极端兜底：无任何助手/工具/锚点后代的悬空用户节点（例如首条未完成消息）——直切分支且严禁持久化 null
  return { displayLeafId: target.id, useDirectBranch: true };
}
```

2. **双向锚点映射**：每条用户消息落盘后，通过 `sessionManager.appendCustomEntry("navis.timeline_anchor", { timelineEntryId, messageEntryId, regenerateOf? })` 建立 `TimelineEntry.id ↔ Pi SessionEntry.id` 的持久双向映射。
3. **`regenerateTurn(fromTimelineEntryId, override?)` 与 `editAndResend` 共享启动前回滚契约（R10 + R11 — 严禁绕过 `AgentSession` 外层流直接调 `session.agent.continue()`）**：
   - `RegenerateTurnRequestSchema` 与 Worker `regenerate_turn` 增量扩展可选字段：`profileId?: string`、`model?: string`、`effort?: ThinkingEffort`（支持前端 `↻ 重试 [▾]`「切换模型或思考强度重试」而不修改会话全局默认配置）：
   - **陷阱规避**：Pi 1.10.0 `AgentSession` 仅在自身外层回合入口（`_isAgentRunActive = true` → `_handlePostAgentRun()` → `_emitAgentSettled()`）内负责驱动自动重试、溢出压缩与发射 `agent_settled`。若直接调底层 `session.agent.continue()`，将绕过外层生命周期导致漏发 `agent_settled` / `turn.done`！同时，**若在切至 `userEntry.parentId`（首条消息为 `null`）后、新消息尚未写入前的鉴权/预检阶段失败，若在 `finally` 中无条件持久化当前叶并广播 `session.tree.updated`，将把重启后的活跃分支错误落到祖先节点甚至 `null`**！
   - **确定性执行步骤与启动前回滚蓝图（`regenerateTurn` 与 `editAndResend` 共用 `regenerateTurnWithRollback`）**：
     1. 校验当前无运行中回合，分配新 `turnId`，**在切换分支之前先快照 `previousLeafId = sessionManager.getLeafId()` 与当前模型上下文**，解析目标用户消息对应的 Pi `userEntry`（含原 `parentId`、文本与附件图像）；
     2. 若传入临时 `profileId` / `model` / `effort`：先记录会话当前 `prevModel` 与 `prevThinkingLevel`，通过 `HostToolBridge.acquireModelLease(...)` 动态申请临时租约并经 `session.setModel()` / `session.setThinkingLevel()` 切换；
     3. **分支回退、直接调用 Pi 1.10.0 `session.refreshContext()` 刷新上下文与经由 `AgentSession` 外层回合入口执行**：将叶指针移回 `userEntry.parentId`（若 `parentId === null` 调用 `sessionManager.resetLeaf()`，否则 `sessionManager.branch(parentId)`）并**直接调用 Pi 1.10.0 真实接口 `session.refreshContext()`（见 `agent-session.d.ts:422` 与 `agent-session.js:642–649, 1111–1113`）** 同步刷新 `session.agent.state.messages` 与压缩判断基线，随后调用 **`await session.prompt(promptText, { images, expandPromptTemplates: false, preflightResult })`**（在 `navis.timeline_anchor` 写入 `regenerateOf: userEntry.id` 供 UI 将重试兄弟分支归组展示为 `< 2 / 2 >`；**任何情况下绝对禁止直接调用 `session.agent.continue()`**）；
     4. **启动前失败原子回滚 vs 启动后持久化提交**：
        - **启动前失败**（例如鉴权/租约错误发生在新条目尚未写入且 `preflightResult("started")` 未触发之前）：立即回滚 `sessionManager.branch(previousLeafId)`（或 `resetLeaf()` 若原为 `null`）并**直接调用 `session.refreshContext()` 恢复模型上下文**；**严禁将父节点或 `null` 持久化到 `session.json`，严禁广播 `session.tree.updated`**！
        - **新回合真正启动并写入新条目后**：才持久化新 `activeLeafId` 至 `session.json` 并广播 `session.tree.updated`；
     5. `finally` 中**仅**负责恢复临时覆写的 `prevModel` 与 `prevThinkingLevel`（绝不在 `finally` 无条件持久化 `activeLeafId` 或广播 `session.tree.updated`）。

```ts
// apps/desktop/src/workers/pi/piSessionPersistence.ts (R10 regenerateTurn & editAndResend 共享启动前回滚蓝图)
export interface RewindPromptRollbackOptions {
  sessionManager: {
    getLeafId(): string | null;
    getEntry(id: string): { id: string; parentId: string | null } | undefined;
    resetLeaf(): void;
    branch(id: string): void;
  };
  /** Pi 1.10.0 AgentSession 真实接口（agent-session.d.ts:422）：分支切换与回滚后直接调用 session.refreshContext() */
  session: {
    refreshContext(): void;
    prompt(
      text: string,
      opts?: {
        images?: unknown[];
        expandPromptTemplates?: boolean;
        preflightResult?: (res: "started" | "handled") => void;
      },
    ): Promise<void>;
  };
  targetUserEntryId: string;
  targetParentId?: string | null;
  promptText: string;
  images?: unknown[];
  persistActiveLeaf: (leafId: string) => void;
  emitTreeUpdated: (ev: { activeLeafId: string }) => void;
  restoreTemporaryOverride?: () => Promise<void> | void;
}

/**
 * R10 共享启动前回滚契约（同时服务 regenerateTurn 与 editAndResend）：
 * - 切至目标父节点前先快照 previousLeafId，切换后直接调用 Pi 1.10.0 真实 `session.refreshContext()` 刷新上下文投影；
 * - 若启动前鉴权/预检失败且未写入新条目，立即回滚至 previousLeafId 并再次调用 `session.refreshContext()`，
 *   绝不修改 session.json.activeLeafId，绝不发射 session.tree.updated；
 * - 仅在新回合实际启动并写入新叶节点后才持久化 activeLeafId 并广播 session.tree.updated。
 */
export async function regenerateTurnWithRollback(
  opts: RewindPromptRollbackOptions,
): Promise<{ activeLeafId: string | null; rolledBack: boolean }> {
  const previousLeafId = opts.sessionManager.getLeafId();
  const targetEntry = opts.sessionManager.getEntry(opts.targetUserEntryId);
  if (!targetEntry) {
    throw new Error(`Target user entry not found in session tree: ${opts.targetUserEntryId}`);
  }
  const rewindParentId =
    opts.targetParentId !== undefined ? opts.targetParentId : targetEntry.parentId;

  const restorePreviousBranch = () => {
    if (previousLeafId === null) {
      opts.sessionManager.resetLeaf();
    } else {
      opts.sessionManager.branch(previousLeafId);
    }
    // 直接调用 Pi 1.10.0 真实方法 session.refreshContext()（agent-session.d.ts:422）刷新 agent.state.messages
    opts.session.refreshContext();
  };

  // 1. 切回目标用户消息父节点并立即调用 Pi 1.10.0 session.refreshContext()（首条用户消息 parentId === null -> resetLeaf）
  if (rewindParentId === null) {
    opts.sessionManager.resetLeaf();
  } else {
    opts.sessionManager.branch(rewindParentId);
  }
  opts.session.refreshContext();

  let started = false;
  try {
    await opts.session.prompt(opts.promptText, {
      images: opts.images,
      expandPromptTemplates: false,
      preflightResult: (res) => {
        if (res === "started") {
          started = true;
        }
      },
    });

    const newLeafId = opts.sessionManager.getLeafId();
    const wroteNewEntry = newLeafId !== null && (started || newLeafId !== rewindParentId);
    if (!wroteNewEntry) {
      restorePreviousBranch();
      return { activeLeafId: previousLeafId, rolledBack: true };
    }

    // 仅在新回合实际启动/写入新节点后才持久化新叶并广播 session.tree.updated
    opts.persistActiveLeaf(newLeafId);
    opts.emitTreeUpdated({ activeLeafId: newLeafId });
    return { activeLeafId: newLeafId, rolledBack: false };
  } catch (err) {
    const currentLeafAfterErr = opts.sessionManager.getLeafId();
    const wroteNewEntry =
      started || (currentLeafAfterErr !== null && currentLeafAfterErr !== rewindParentId);
    if (!wroteNewEntry) {
      // 启动前失败（如鉴权/租约错误）：原位恢复 previousLeafId 并经 session.refreshContext() 恢复模型上下文，不落盘、不广播切换事件
      restorePreviousBranch();
    } else if (currentLeafAfterErr !== null) {
      opts.persistActiveLeaf(currentLeafAfterErr);
      opts.emitTreeUpdated({ activeLeafId: currentLeafAfterErr });
    }
    throw err;
  } finally {
    // finally 仅恢复临时模型/思考强度覆写，绝不无条件覆写 session.json.activeLeafId 或发射 session.tree.updated
    await opts.restoreTemporaryOverride?.();
  }
}
```

4. **严格分离「查看/切换分支」与「编辑历史消息」（R10 核心契约）**：
   - **操作 A · 查看/切换分支（`cowork.navigateBranch({ sessionId, targetEntryId })`）**：
     1. 先调用 **`resolveBranchDisplayLeaf(sessionManager, targetEntryId)`** 解析该分支的实际展示叶节点 `{ displayLeafId, useDirectBranch }`；
     2. 若 `useDirectBranch === false`（99% 场景，含首条用户消息、编辑重发的兄弟分支与助手回复）：调用 `const navRes = await session.navigateTree(displayLeafId, { summarize: false })`；若 `navRes.cancelled === true`，直接中止且**不回写 `session.json`、不发 `session.tree.updated`**；
     3. 若 `useDirectBranch === true`（悬空无后代的首条用户消息）：直接执行 `sessionManager.branch(displayLeafId)` 并直接调用 Pi 1.10.0 **`session.refreshContext()`** 刷新 `session.agent.state.messages`，**绝不调用 `navigateTree(userEntryId)` 回退到 `parentId: null`**；
     4. 仅在确认 `!cancelled` 且 `activeLeafId` 为有效非空节点后，立即将新 `activeLeafId` 与投影后的活跃分支 `timeline` 持久化回写 `session.json` 并广播 `session.tree.updated`（即便用户切换后不发新消息立即重启，重开后 UI、`activeLeafId` 与下轮模型上下文三者 100% 一致）。
   - **操作 B · 编辑历史消息（`editAndResend(entryId, newText, newAttachments)`，独立显式流程，复用 `regenerateTurnWithRollback`）**：
     1. 进入编辑态时仅回填目标用户消息文本至 Composer（或经显式编辑准备流读取 `editorText`），**用户点击取消编辑前绝不覆盖 `session.json.activeLeafId` 亦绝不落盘 `null`**；
     2. 用户确认提交修改后：直接复用上述 **`regenerateTurnWithRollback()`**——先快照 `previousLeafId`，回退至 `userEntry.parentId` 并直接调用 `session.refreshContext()` 同步刷新模型上下文，再分配新 `turnId` 调用 `session.prompt(newText, { images, expandPromptTemplates: false })`；若启动前鉴权/预检失败则立即回滚 `previousLeafId` 并调用 `session.refreshContext()`、不落盘且不发 `session.tree.updated`，原用户消息及其整棵子树完好无损。
   - **操作 C · 隔离 Fork（`cowork.forkSession({ sessionId, fromEntryId })`）**：
     - 调用上述 `forkNavisSessionIsolated()` 在全新目标工作区写入独立 `pi-session.jsonl`、生成独立 `session.json` 与 `transcript.jsonl`（确保 `transcriptSearchWorker` 按新 `targetSessionId` 独立检索）；源会话的 `SessionManager` 实例、会话 ID、文件路径与活跃叶节点保持 100% 不变。
   - **R10 强制验收测试**：① **查看/切换分支重启一致性**：构造含首条用户消息（`U1 → A1`）、编辑重发兄弟分支（`U1b → A1b`）与后续助手回复（`U2 → A2`）的会话；依次点击首条用户消息 `U1`、兄弟分支 `U1b`、助手回复 `A1`，**每次点击后不发送任何新消息立即重启 Electron** → 断言三者重启后的 UI 渲染内容、持久化 `session.json.activeLeafId`、`sessionManager.getLeafId()` 与下一轮模型输入上下文 100% 一致（绝无误退回父节点或 `null`）；并测试取消「编辑历史消息」后 `activeLeafId` 与原树完全不变；② **`regenerateTurn` / `editAndResend` 真实 Pi 1.10.0 `session.refreshContext()` 首条与中间消息回滚测试**：测试替身严格仅提供 Pi 1.10.0 真实接口 `session.refreshContext()`（**不注入任何额外伪刷新回调或非真实方法**），分别对**首条用户消息 `U1`（`parentId: null`）**与**中间线程用户消息 `U2`（`parentId: "a1"`）**注入鉴权失败 → 同时断言：① **进入 `prompt()` 瞬间** `session.agent.state.messages` 已通过 `session.refreshContext()` 刷新为目标父分支（`[]` / `["u1", "a1"]`，绝无残留 `["u1", "a1", "u2", "a2"]`）；② **鉴权失败回滚后** `activeLeafId` 与 `session.agent.state.messages` 均经第二次 `session.refreshContext()` 精确恢复至 `previousLeafId`（`a2` / `["u1", "a1", "u2", "a2"]`）、`session.json` 持久化未变、`session.tree.updated` 广播数为 `0`，且重启后时间线、活跃叶与下次模型上下文 100% 一致。

#### 3) 老会话一次性无损迁移与历史审批对账算法（R14，`legacySessionMigration.ts`）

会话首次启动加载时（检测到 `<workspaceDir>/pi-session.jsonl` 不存在）：
1. **路径 A（存在非空 `agent-messages.jsonl`）**：
   - 逐行容错解析旧 `TranscriptRecord`（从最后一个 `compaction` 锚点起始，或全量读取）；
   - **历史审批按 `approvalId` + `toolCallId` 完整对账（R14，继承并扩展旧版 `transcriptStore.ts:43–78` `restoreMissingApprovalResults` 修复语义）**：
     - 对每条 `assistant` 消息中的 `tool-call` 与 `tool-approval-request`，扫描紧随其后的 `role: "tool"` 消息中的 `tool-result` 与 `tool-approval-response`（跳过 `providerExecuted === true`），按 **`approvalId` → `toolCallId`** 精确配对并分 4 类确定性处理：
       1. **已有真实 `tool-result`**：按原样转换为 Pi `ToolResultMessage`（绝不重复补写）；
       2. **已拒绝（`tool-approval-response.approved === false`）且缺 `tool-result`**：**不丢弃**，合成 1 条 Pi `ToolResultMessage`（`isError: true`，`details: { migratedApprovalState: "denied", approvalId }`），完整保留原拒绝原因（如 `part.reason ? "用户已拒绝执行该工具：" + part.reason : "用户已拒绝执行该工具"`）；
       3. **已批准（`tool-approval-response.approved === true`）但缺 `tool-result`**：**绝不忽略、绝不自动重执行**，合成 1 条 Pi `ToolResultMessage`（`isError: true`，`details: { migratedApprovalState: "approved_result_unknown", approvalId }`），正文显式标注 **「执行结果未知，禁止自动重试」**（`"Historical approval succeeded without a recorded tool result. 执行结果未知，禁止自动重试。"`）；
       4. **崩溃遗留未决审批（存在 `tool-approval-request` / `approval_checkpoint` 但既无 `tool-approval-response` 也无 `tool-result`）**：合成 1 条 Pi `ToolResultMessage`（`isError: true`，`details: { migratedApprovalState: "interrupted_pending", approvalId }`），正文标明「审批因会话中断未完成，工具未执行，禁止自动重试」。
   - 其余 `ModelMessage` 确定性映射为 Pi `SessionEntry`：
     - `role: "user"` → Pi `UserMessage`（文本 + 保留图片 `ImageContent`；PDF `file` 块转为文字附注指向 `uploads/<filename>`）；
     - `role: "assistant"` → Pi `AssistantMessage`（`text`/`reasoning`/`tool-call` → `TextContent`/`ThinkingContent`/`ToolCall`，补齐默认零值 `usage`、`stopReason: "stop"`）；
     - `type: "compaction"` → Pi `appendCompaction(summary, firstKeptEntryId, estimatedTokens)`。
   - **原子单次落盘与重启幂等**：原子写入 `pi-session.jsonl.tmp` → `fs.renameSync` 至 `pi-session.jsonl`（带标准 v3 `SessionHeader`），并将旧文件重命名为 `agent-messages.jsonl.migrated`；后续重启统一经 `openNavisSessionManager()` 直接打开 `pi-session.jsonl`，绝不重复运行迁移、绝不补写重复结果、绝不重执行历史工具。
2. **路径 B（无 `agent-messages.jsonl`，但 `session.json` 存在历史 `timeline`）**：
   - 将 `legacyTimelineSeed`（归并后的 `user`/`assistant` 文本对）按序写入带 v3 `SessionHeader` 的 `<workspaceDir>/pi-session.jsonl`，再经 `openNavisSessionManager()` 打开。
3. **路径 C（全新会话）**：直接调用 `openNavisSessionManager({ sessionId, workspaceDir, rootDir })` 初始化并绑定固定路径 `<workspaceDir>/pi-session.jsonl`。

### 8.2 上下文压缩：Pi 原生压缩 + Navis 70% 软裁剪护航

- **自动两级治理**：
  - **第一级（70% 软裁剪，低成本无 LLM 调用）**：在 `navisCompactionExtension` 注册 `context` 钩子；当 `estimateContextTokens` 达 `>= 70% * contextWindow`（使用 CJK 感知公式 `cjk * 1.5 + other * 0.28`，避免中文对话在 Pi 默认 `chars/4` 下严重低估 Token！）时，对倒数 4 条之外的超长旧 `ToolResultMessage`（> 8 KiB）做非破坏性请求期截断（保留原 JSONL 树完整内容）。
  - **第二级（82% 阈值与上下文溢出自动恢复）**：通过 `SettingsManager` 配置 Pi 原生 `compaction: { enabled: true, reserveTokens: Math.max(16384, Math.floor(contextWindow * 0.18)), keepRecentTokens: 20000 }`：
    - 达到 82% 水位或上游返回上下文溢出错误时，Pi 自动调用 `compact()` 生成带 `readFiles` / `modifiedFiles` 追踪的迭代式结构化摘要，落盘 `CompactionEntry`（保证绝不拆散 `toolCall` 与 `toolResult` 配对），溢出场景自动回退并重试失败轮次；
    - 通过 `session_before_compact` 注入 Navis 运维专属摘要提示（强制保留 K8s Cluster/Namespace/Pod 名、SSH Host、已修改文件路径与审批状态）。
- **手动 `/compact`（`cowork.compactSession` EIPC）**：
  - 扩展 `CompactSessionRequestSchema`（当前 `packages/ipc-contract/src/schemas.ts:497` 仅含 `sessionId`）与 Worker `compact_session`（`workerMessages.ts:162` 仅含 `sessionId`）增补可选字段 **`customInstructions?: string`**（承载 `/compact [可选焦点]` 焦点保留指令）；
  - Worker 直接调用 `const result = await session.compact(customInstructions)`；
  - 将 `CompactionResult`（`tokensBefore`、`estimatedTokensAfter`、`summary`）通过 `compact_result` 回传 Main 并同步更新 `session.contextTokens` 与前端 Context Gauge。
- **上下文检查器数据快照（`cowork.getContextSnapshot` EIPC & `get_context_snapshot` Worker RPC）**：
  - 支撑前端 `ComposerContextGauge` 300px 弹层与 `Inspector → 会话与上下文` Tab 精确展示 4 段 Token 构成与已注入指令透明化，返回统一结构：
    ```ts
    export interface ContextSnapshot {
      contextWindow: number;
      totalTokens: number;
      percent: number;
      breakdown: {
        systemAndRules: number; // System Prompt + AGENTS.md + 已激活技能目录/正文
        history: number;        // User / Assistant 文本对话历史
        toolCache: number;      // ToolCall 参数与 ToolResult 载荷缓存
        reasoning: number;      // Thinking / Reasoning 块估算
      };
      loadedAgentsFiles: Array<{ path: string; bytes: number; preview: string }>;
      activeSkills: Array<{ id: string; name: string; path: string; activatedAt?: string }>;
      compactionAnchors: Array<{
        entryId: string;
        timestamp: string;
        tokensBefore: number;
        tokensAfter: number;
        summaryPreview: string;
      }>;
    }
    ```

### 8.3 原生 Mid-Turn Steering、单一协调器 Follow-Up 队列与预启动提交边界（R11）

彻底替代不稳定且竞态频发的 `experimental_createSteering()`，由 **`NavisQueueCoordinator` 作为唯一队列与出队协调者**（仅将实时纠偏交由 `session.steer()`，**绝不向 Pi 内部 `session.followUp()` 双重入队，亦绝不在中间 `agent_end` 提前出队**）：对外为每条排队消息赋予稳定 `id` 与显式状态 **`QueuedMessageItem = { id: string; text: string; attachments?: string[]; createdAt: string; status: "queued" | "starting" | "steering"; steering?: boolean }`**、队列暂停态 `paused: boolean`，并为每个活跃回合分配唯一 **`turnId`**。

#### Follow-Up 预启动 `"starting"` 状态、取消事件隔离与泄漏用户消息回滚、收尾状态广播及锁定重排守卫（R11）

经直核 `@earendil-works/pi-coding-agent@1.10.0` `dist/core/agent-session.js:781–785, 831–843, 1530–1580, 1739–1797, 2133–2143` 与 `@earendil-works/pi-agent-core@1.10.0` `dist/agent-loop.js:55–61`：
- `session.prompt(text, { images, expandPromptTemplates: false, preflightResult })` 在启动运行前依次执行 `_preparePrompt()` → `_validateModelAndAuth()`（L1761–1785，可异步等待鉴权/租约）→ `_prepareRun()`；且 **`abort()`（L2133–2143）仅向已活跃的运行写入取消标记**；
- **`onStarted` / `preflightResult("started")`（L1548）调用时机早于 L1555 的 `try { ... } finally { _emitAgentSettled() }`**（因此**严禁在 `preflightResult` 回调内直接抛错**！）；若 Stop 在 `_validateModelAndAuth()` 鉴权等待期间到达而旧检查只写在进入 `prompt()` 之前，迟到的 `preflightResult("started")` 仍会弹出队首并丢失消息与附件；
- **Pi 1.10.0 迟到中止仍会泄漏写入一条用户消息**：即便在迟到的 `preflightResult("started")` 立刻调用了 `session.abort()`，`agent-session.js:781–785` 在 `agent_start` 再次中止后，`agent-loop.js:55–61` 仍会发射初始用户 `message_start`/`message_end` 事件，且 `agent-session.js:831–843` 会把该用户消息追加到 `SessionManager` 活跃分支和 `agent.state.messages`！若不回滚该泄漏节点，随后用户恢复发送同一队首时，模型输入上下文会从 `[probe]` 变成重复的 `[probe, probe]`！
- **收尾态透传与锁定重排**：旧尝试在 `prompt()` 退出前处于 `unwinding: true`（`canResume: false`），UI 必须在此期间禁用 `[▶ 继续发送下一条]`，且 `dispatchNextQueued` 在 `finally` 清理 `activeStartingAttempt` 后**必须再次广播 `queue.updated`** 通知 UI 恢复按钮；同时拖拽与键盘重排（`Alt+↑/↓`）及 Worker `reorderQueue` 均必须把 `status === "starting"` 的锁定项固定在原索引位，绝不允许把 `"queued"` 项排到 `"starting"` 之前；
- 此外 `agent-session.js` L1752、L1797 还存在 **`preflightResult("handled")`** 路径（以及 `prompt()` 正常返回却从未触发 `"started"` 或异常的边界），若不显式收尾，队首会永久卡死在 `status: "starting"` 且 `turn.done` 为 `0`。
- **确定性修复规则**：按每次启动的 **`turnId`** 保存独立尝试态 `activeStartingAttempt = { turnId, itemId, preStartLeafId, cancelled, started, lateStartAborted, handled, settled }`：
  1. 进入 `prompt()` 之前先保存 **`preStartLeafId = this.sessionManager.getLeafId()`**；Stop 在预启动/鉴权等待期到达时置 `attempt.cancelled = true`、立即将队首从 `"starting"` 恢复为 `"queued"`、`paused = true`，向 UI 广播带 `unwinding: true, canResume: false` 的 `queue.updated` 并幂等发射唯一 `turn.done(cancelled)`；同时 `piEventBridge` 经 `shouldSuppressSessionEvent()` 隔离未提交取消尝试期间的泄漏事件，绝不向 Renderer 时间线追加幽灵用户气泡；
  2. 在 `preflightResult("started")` 回调内**先核对 `attempt.cancelled` 与当前尝试身份**：若已取消则**严禁抛错、严禁弹出队首**，标记 `attempt.lateStartAborted = true` 并立即异步调用 `void this.session.abort()` 中止迟到的运行（首次 Stop 中止与迟到启动中止分别计数、缺一不可）；
  3. **等待旧运行彻底退出后精确回滚泄漏用户节点并刷新投影**：`prompt()` 退出且 `waitForIdle()` 完成后，若该尝试未提交正式启动且当前叶节点是从 `preStartLeafId` 派生的泄漏后代，立即经 `resetLeaf()`（`preStartLeafId === null`）或 `branch(preStartLeafId)` 回滚活跃分支并直接调用 Pi 1.10.0 **`session.refreshContext()`** 清除 `agent.state.messages` 中泄漏的用户消息（仅回滚本尝试派生后代，绝不覆盖其间合法的其他分支事件），保证恢复后模型输入、会话树与重启后时间线均只包含 **1 份 `[probe]`**；
  4. **旧取消尝试完全收尾前禁用恢复，并在 `finally` 再次广播 `queue.updated`**：`attempt.settled === false` 期间 `dispatchNextQueued` 返回 `PREVIOUS_ATTEMPT_UNWINDING` 且 `queue.updated` 携带 `{ unwinding: true, canResume: false }`；`finally` 置 `attempt.settled = true` 并清空 `activeStartingAttempt` 后**强制再次调用 `this.emitQueueUpdated()`** 广播 `{ unwinding: false, canResume: true }` 唤醒 UI 恢复按钮；
  5. **Worker `reorderQueue(orderedIds)` 锁定 `"starting"` 项守卫**：校验任何 `status === "starting"` 的条目必须停留在其原有索引位（如索引 `0`），对 `["B", "A", "C"]` 等非法移动返回 `{ ok: false, errorCode: "LOCKED_STARTING_ITEM" }` 并保持原队列不变；仅允许重排可移动 `"queued"` 区间，且严格保持 `paused` 状态不变；
  6. 显式处理 **`preflightResult("handled")`**（提交消化该条目并发射唯一 `turn.done(completed)`）与 **`prompt()` 正常返回但既未 `"started"` 也未 `"handled"`**（回滚泄漏叶节点、恢复队首为 `"queued"`、`paused = true` 并发射唯一 `turn.done(failed)`），**确保永不遗留 `"starting"` 卡死或 `0` 终态**。

```text
Turn N 执行中 (含 Pi 自动重试 / 溢出压缩)
  ──► 中间 agent_end：不发射 turn.done、不出队 Follow-Up！
  ──► 全部后置步骤稳定，Pi 触发 agent_settled
  ──► piEventBridge 发射 turn.done({ turnId: N, status: "completed", ... })，标记 isTurnActive = false
  ──► Renderer ElectronIpcChatTransport 收到 turn.done(N)，干净关闭 Turn N 流订阅
  ──► 若 NavisQueueCoordinator 存在 followUp[0] (status="queued") 且 paused === false（且无未收尾的旧尝试）：
        1. 有活跃 Renderer 视图时：Main 通知 Renderer 下条待发项 -> Renderer 同步挂载 Turn N+1
           事件订阅并显式回发 cowork.dispatchNextQueued({ sessionId, expectedItemId, turnId: N+1 })
        2. Worker 收到握手确认（幂等校验 turnId/expectedItemId/paused/isTurnActive/unwinding）：
           - 绝不提前弹出队首！快照 preStartLeafId = sessionManager.getLeafId()，建立按 turnId 追踪的 activeStartingAttempt，将 followUp[0].status 置为 "starting" 并发射 queue.updated({ unwinding: true, canResume: false })
           - 调用 session.prompt(item.text, { images, expandPromptTemplates: false, preflightResult })
           - [成功越过预检且未取消] 收到 preflightResult("started") -> 核对 attempt.cancelled === false 后才正式从 followUp 提交移除该条目（回调内严禁抛错）！
           - [鉴权/准备等待期间 Stop 随后迟到 preflightResult("started")]：
               a. Stop 到达瞬间即标 attempt.cancelled = true、隔离取消尝试事件、恢复队首 "queued"（保留正文与附件）、置 paused = true、发 queue.updated({ unwinding: true, canResume: false }) 与唯一 turn.done(cancelled)
               b. 迟到的 preflightResult("started") 检测到 attempt.cancelled === true：不抛错、不弹出队首，立即调用 session.abort() 中止迟到运行（0 模型请求、0 工具执行）
               c. 等待旧运行退出后，若 Pi 泄漏追加了用户节点（agent-session.js:831-843），精确回滚回 preStartLeafId 并调用 session.refreshContext() 刷新投影（保证恢复重发只出现 1 份 [probe]）
               d. finally 置 attempt.settled = true、清空 activeStartingAttempt 后强制再次广播 queue.updated({ unwinding: false, canResume: true }) 解锁 UI 恢复按钮
           - [preflightResult("handled")]：提交移除已消化条目并发射唯一 turn.done(completed)（不卡 "starting"）
           - [启动前失败 / 正常返回未启动]：回滚可能泄漏节点、恢复队首 "queued"（100% 保留 text 与 attachments）、置 paused = true、发射唯一 turn.done(failed | cancelled)
           - [启动后失败]（已确认非取消启动并出队）：严禁盲目重新入队或重发！由 Pi agent_settled / catch 发射唯一 turn.done 并暂停剩余队列。
        3. 无头/后台 Cron 会话无前端订阅时：Worker 沿用同一按 turnId 追踪的状态机按序启动。
```

```ts
// apps/desktop/src/workers/pi/piSessionHost.ts (R11 取消事件隔离 + 泄漏用户消息回滚 + unwinding 广播 + Worker reorderQueue 锁定守卫蓝图)
async dispatchNextQueued(req: { expectedItemId: string; turnId: string }): Promise<{ ok: boolean; reason?: string }> {
  // 1. 重复握手 / 旧取消尝试尚未完全收尾 / 状态冲突幂等守卫
  if (this.dispatchedTurnIds.has(req.turnId)) {
    return { ok: false, reason: "DUPLICATE_HANDSHAKE" };
  }
  if (this.activeStartingAttempt && !this.activeStartingAttempt.settled) {
    return { ok: false, reason: "PREVIOUS_ATTEMPT_UNWINDING" };
  }
  if (this.isTurnActive || this.queue.paused) {
    return { ok: false, reason: this.queue.paused ? "QUEUE_PAUSED" : "TURN_ALREADY_ACTIVE" };
  }
  const head = this.queue.followUp[0];
  if (!head || head.id !== req.expectedItemId || head.status !== "queued") {
    return { ok: false, reason: "QUEUE_HEAD_MISMATCH" };
  }

  // 2. 不出队！启动前先快照活跃叶节点 preStartLeafId，建立按 turnId 追踪的独立尝试记录，保留完整 text 与 attachments
  const preStartLeafId = this.sessionManager.getLeafId();
  const attempt = {
    turnId: req.turnId,
    itemId: head.id,
    preStartLeafId,
    cancelled: false,
    started: false,
    lateStartAborted: false,
    handled: false,
    settled: false,
  };
  this.dispatchedTurnIds.add(req.turnId);
  head.status = "starting";
  this.activeTurnId = req.turnId;
  this.activeStartingAttempt = attempt;
  this.startingCancelRequested = false;
  this.emitQueueUpdated();

  const isAttemptCancelled = () =>
    attempt.cancelled || this.cancelledTurnIds.has(req.turnId) || this.startingCancelRequested;

  const revertStartingHeadToPaused = () => {
    const curHead = this.queue.followUp.find((i) => i.id === head.id);
    if (curHead && curHead.status === "starting") {
      curHead.status = "queued";
    }
    this.queue.paused = true;
    this.emitQueueUpdated();
  };

  /** 判断某叶节点是否由本次未提交尝试从 preStartLeafId 派生，避免误覆盖其间合法的其他分支事件 */
  const isLeakedDescendantOfPreStart = (leafId: string | null): boolean => {
    if (leafId === null || leafId === attempt.preStartLeafId) return false;
    let cursor = this.sessionManager.getEntry(leafId);
    while (cursor) {
      if (cursor.parentId === attempt.preStartLeafId) return true;
      cursor = cursor.parentId ? this.sessionManager.getEntry(cursor.parentId) : undefined;
    }
    return false;
  };

  /** R11：等待旧运行退出后回滚 Pi agent-session.js:831-843 泄漏追加的用户节点，并调用真实 session.refreshContext() 刷新投影 */
  const rollbackLeakedPreStartEntry = async () => {
    await this.session.waitForIdle?.().catch(() => undefined);
    const currentLeafId = this.sessionManager.getLeafId();
    if (isLeakedDescendantOfPreStart(currentLeafId)) {
      if (attempt.preStartLeafId === null) {
        this.sessionManager.resetLeaf();
      } else {
        this.sessionManager.branch(attempt.preStartLeafId);
      }
      this.session.refreshContext();
      this.emitSessionTreeUpdated({ activeLeafId: this.sessionManager.getLeafId() });
    }
  };

  try {
    const resolvedImages = await this.resolveQueuedAttachments(head.attachments);
    if (isAttemptCancelled()) {
      attempt.cancelled = true;
      revertStartingHeadToPaused();
      this.emitTurnDoneOnce(req.turnId, { status: "cancelled" });
      return { ok: false, reason: "cancelled" };
    }

    await this.session.prompt(head.text, {
      images: resolvedImages,
      expandPromptTemplates: false,
      preflightResult: (res) => {
        // 注意 Pi agent-session.js:1548：onStarted 回调早于 L1555 try/finally 执行，严禁在回调内抛错！
        if (res === "started") {
          if (isAttemptCancelled() || this.activeStartingAttempt !== attempt) {
            // R11：Stop 已在鉴权/预检等待期间到达！不抛错、不弹出队首，立即异步中止迟到的运行（与首次 Stop 分别计数）
            attempt.cancelled = true;
            attempt.lateStartAborted = true;
            void this.session.abort().catch(() => undefined);
            return;
          }
          attempt.started = true;
          this.isTurnActive = true;
          // 仅对未取消的当前尝试正式提交出队
          this.queue.commitStartedHead(head.id);
          this.emitQueueUpdated();
        } else if (res === "handled") {
          // R11：Pi 内置/扩展已直接处理输入（agent-session.js:1752/1797），不进入模型回合
          attempt.handled = true;
          if (!isAttemptCancelled()) {
            this.queue.commitStartedHead(head.id);
            this.emitQueueUpdated();
          }
        }
      },
    });

    // prompt() 正常返回后的确定性收尾分流（绝不遗留 "starting" 卡死、泄漏用户节点或 0 终态）
    if (isAttemptCancelled()) {
      if (!attempt.started) {
        await rollbackLeakedPreStartEntry();
        revertStartingHeadToPaused();
      }
      this.emitTurnDoneOnce(req.turnId, { status: "cancelled" });
      return { ok: false, reason: "cancelled" };
    }
    if (attempt.handled) {
      this.emitTurnDoneOnce(req.turnId, { status: "completed" });
      return { ok: true, reason: "handled" };
    }
    if (!attempt.started) {
      await rollbackLeakedPreStartEntry();
      revertStartingHeadToPaused();
      this.emitTurnDoneOnce(req.turnId, {
        status: "failed",
        error: "Prompt returned without starting a run",
      });
      return { ok: false, reason: "NO_START_SETTLED" };
    }
    return { ok: true };
  } catch (err) {
    const cancelled = isAttemptCancelled();
    if (!attempt.started) {
      // 启动前失败（租约过期 / auth 失败 / preflight 抛错 / 启动前即时 Stop）：
      // 先回滚任何泄漏追加的节点并刷新投影，再保留正文与附件回退 "queued"、暂停队列并按 turnId 幂等结束订阅！
      await rollbackLeakedPreStartEntry();
      revertStartingHeadToPaused();
      const status = cancelled ? "cancelled" : "failed";
      this.emitTurnDoneOnce(req.turnId, {
        status,
        ...(cancelled ? {} : { error: err instanceof Error ? err.message : String(err) }),
      });
      return { ok: false, reason: status };
    }
    // 启动后失败：严禁盲目重排或重发（防副作用重放），仅保障唯一 turn.done 并暂停剩余队列
    this.queue.paused = true;
    this.emitQueueUpdated();
    this.emitTurnDoneOnce(req.turnId, {
      status: cancelled ? "cancelled" : "failed",
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reason: "POST_START_ERROR" };
  } finally {
    attempt.settled = true;
    if (this.activeStartingAttempt === attempt) {
      this.activeStartingAttempt = null;
    }
    if (this.activeTurnId === req.turnId) {
      this.isTurnActive = false;
    }
    // R11：旧尝试彻底收尾后必须重新广播 queue.updated（unwinding: false, canResume: true），通知 UI 解锁「继续发送下一条」按钮！
    this.emitQueueUpdated();
  }
}

cancelledTurnIds = new Set<string>();
activeStartingAttempt: {
  turnId: string;
  itemId: string;
  preStartLeafId: string | null;
  cancelled: boolean;
  started: boolean;
  lateStartAborted: boolean;
  handled: boolean;
  settled: boolean;
} | null = null;

/** R11：当未提交的取消尝试仍在收尾时，事件桥接层隔离其泄漏的 message_start / message_end 事件 */
shouldSuppressSessionEvent(): boolean {
  return Boolean(
    this.activeStartingAttempt &&
      this.activeStartingAttempt.cancelled &&
      !this.activeStartingAttempt.started,
  );
}

/** R11：Worker 侧重排校验——任何 status === "starting" 的锁定项必须保持在原索引位不可移动，仅重排可移动 "queued" 区且保留 paused 状态 */
reorderQueue(orderedIds: string[]): {
  ok: boolean;
  errorCode?: "LOCKED_STARTING_ITEM" | "INVALID_ORDER";
  items: Array<{ id: string; text: string; attachments?: string[]; status: string }>;
} {
  const current = this.queue.followUp;
  if (!Array.isArray(orderedIds) || orderedIds.length !== current.length) {
    return { ok: false, errorCode: "INVALID_ORDER", items: current };
  }
  const byId = new Map(current.map((item) => [item.id, item]));
  if (new Set(orderedIds).size !== current.length || orderedIds.some((id) => !byId.has(id))) {
    return { ok: false, errorCode: "INVALID_ORDER", items: current };
  }
  for (let i = 0; i < current.length; i++) {
    if (current[i].status === "starting" && orderedIds[i] !== current[i].id) {
      return { ok: false, errorCode: "LOCKED_STARTING_ITEM", items: current };
    }
  }
  this.queue.followUp = orderedIds.map((id) => byId.get(id)!);
  this.emitQueueUpdated();
  return { ok: true, items: this.queue.followUp };
}

/** R11：Stop 中断当前回合或预启动/鉴权等待期尝试（绝不丢队首，标记 turnId 阻断迟到 onStarted 并广播 unwinding=true） */
async abortTurn(): Promise<void> {
  const attempt = this.activeStartingAttempt;
  if (attempt && !attempt.settled) {
    attempt.cancelled = true;
    this.cancelledTurnIds.add(attempt.turnId);
    this.startingCancelRequested = true;
    if (!attempt.started) {
      const curHead = this.queue.followUp.find((i) => i.id === attempt.itemId);
      if (curHead && curHead.status === "starting") {
        curHead.status = "queued";
      }
      this.queue.paused = true;
      this.emitQueueUpdated();
      this.emitTurnDoneOnce(attempt.turnId, { status: "cancelled" });
    } else {
      this.queue.paused = true;
      this.emitQueueUpdated();
    }
    await this.session.abort().catch(() => undefined);
    return;
  }
  if (this.isTurnActive) {
    this.queue.paused = true;
    this.emitQueueUpdated();
    await this.session.abort().catch(() => undefined);
  }
}
```

| 用户交互行为 | EIPC / Worker 消息 | `NavisQueueCoordinator` + Pi `AgentSession` 动作 | 执行语义与前端反馈 |
| :--- | :--- | :--- | :--- |
| **流式期间发送即时纠偏（Steering）** | `steer_message { sessionId, text, attachments }` | 仅当 `isTurnActive === true` 写入 `steering`（`status: "steering"`）并调用 `await session.steer(text, images)` | 在当前工具批次完成后、下一次 LLM 请求前立即注入上下文；发射 `user.steered` + `queue.updated { steering, followUp, paused, unwinding, canResume }` |
| **流式期间排队追问（Follow-Up）** | `queue_followup { sessionId, text, attachments }`（新增） | 生成稳定 `id` 与 `status: "queued"` 仅追加至 `NavisQueueCoordinator.followUp`（**不重复写入 `session.followUp()`**）；严格等待 **`agent_settled` → `turn.done({ turnId })` + 下轮订阅就绪握手（`dispatchNextQueued`）→ `status: "starting"` → `preflightResult("started")` 提交出队** | 保证自动重试/溢出压缩期间绝不提前混入下一轮，订阅就绪后再发首段零丢失，启动前失败保留原消息与附件且不悬空订阅 |
| **拖拽 / 键盘重排队列顺序** | `reorder_queue { sessionId, orderedIds: string[] }`（新增） | 前端 `ComposerQueueBar` 将锁定中的 `"starting"` 项与可移动 `"queued"` 区间分离（`Alt+↑` 遇锁定项直接无效）；Worker `reorderQueue(orderedIds)` 复核所有 `status === "starting"` 项停留在原索引位（拒收如 `["B", "A", "C"]` 等非法移动，返 `LOCKED_STARTING_ITEM`）；**若当前 `paused === true`，严格保持 `paused: true` 不变** | 立即发射 `queue.updated`，匹配前端 `Reorder.Item`（`Alt+↑/↓` 键盘与拖拽无撕裂，暂停态绝不意外续发） |
| **行内编辑排队条目** | `update_queued { sessionId, id, text }`（新增） | 原地更新指定 `id` 条目的 `text`（处于 `"starting"` 或 `"steering"` 锁定态的条目拒绝修改）；**若当前 `paused === true`，严格保持 `paused: true` 不变** | 立即发射 `queue.updated` 同步 UI |
| **转为立即引导（Promote to Steer）** | `promote_queued_to_steer { sessionId, id }`（新增） | **前置强校验 `isTurnActive === true`**（且目标条目为 `"queued"`）：若当前**无活动回合**，立即拒绝返回 `{ ok: false, errorCode: "NO_ACTIVE_TURN" }`（保持队列与 `paused` 状态不变）；仅当有活动回合时移出 `followUp`、标 `status: "steering"` 并调 `await session.steer(item.text, images)` | 有活动回合时注入当前回合下一步 LLM 请求并同步 `queue.updated`；空闲态拒转引导，引导用户使用「继续发送下一条」 |
| **Stop 中断暂停保护、收尾态广播与显式恢复** | `abort_turn` → **`resume_queue { sessionId }`**（新增） | **用户点击 Stop 中断当前回合或 `"starting"` 预启动阶段时，绝不丢弃未消费 Follow-Up**：若尚未触发 `preflightResult("started")` 则将 `"starting"` 队首回退为 `"queued"`、置 `paused: true`、广播 `queue.updated({ unwinding: true, canResume: false })` 并按 `turnId` 发射唯一 `turn.done({ status: "cancelled" })`；迟到启动立即 `session.abort()`、等待退出并经 `preStartLeafId` + `session.refreshContext()` 回滚 Pi 泄漏追加的用户消息；`finally` 收尾后强制再次广播 `queue.updated({ unwinding: false, canResume: true })` 解锁 UI；仅当用户显式发送 `resume_queue`（或队列清空至 0 条）时清除 `paused` | 收尾期间前端禁用 `[▶ 继续发送下一条]`，收尾广播到达后自动启用；点击 `resume_queue` 后置 `paused: false` 并经下轮订阅就绪握手恢复重发（上下文与时间线仅出现 1 份消息） |
| **删除单条 / 清空队列** | `remove_queued { sessionId, id }` / `clear_queue { sessionId }`（新增） | **`remove_queued`**：仅移除指定 `id`（`"starting"` 态不可误删）；**若队列仍有剩余条目且 `paused === true`，必须维持 `paused: true`（绝不自动恢复发送！）**；仅当删除最后一条使 `followUp.length === 0` 或调用 **`clear_queue`** 清空全部条目时才将 `paused` 复位为 `false` | 立即同步 `queue.updated`，确保用户在暂停期间删除/编辑/重排单条后剩余条目保持暂停保护 |
| **Pi 底层排空模式** | 默认配置 | `session.setSteeringMode("one-at-a-time")`；Follow-Up 完全由单一 `NavisQueueCoordinator` 调度（不启用 Pi 内置自动排空） | 逐条清晰交付，单一所有权消除双队列竞态 |

- **R11 启动失败、延迟鉴权竞态、防重复消息回滚与锁定重排强制验收测试矩阵**：
  1. **租约过期 / 认证失败**：握手触发 `dispatchNextQueued` 时模拟 Lease 过期使 `_validateModelAndAuth()` 抛错 → 断言队首由 `"starting"` 回退 `"queued"` 且正文与附件完整保留、`paused === true`、Renderer 收到精确 `turn.done({ turnId, status: "failed", error })` 干净关闭订阅并展示错误原因；
  2. **真实 Pi 延迟鉴权期间 Stop + 迟到 `onStarted` + 防重复用户消息回滚（新会话与中间线程双场景）**：在 `prompt()` 内部忠实复现 `agent-session.js:781–785, 831–843` 与 `agent-loop.js:55–61`（`_validateModelAndAuth()` 期间执行 `abortTurn()`，随后鉴权返回触发迟到 `preflightResult("started")` 并模拟 Pi 泄漏追加用户消息）→ **分别统计首次 Stop（`initialAbortCalls === 1`）与迟到启动中止（`lateAbortCalls === 1`）**，断言回调不抛错、不弹出队首（原正文与附件保留）、取消尝试 **`0` 次真实模型请求、`0` 次工具执行、唯一 `1` 次 `cancelled` 终态**、活跃叶回滚至 `preStartLeafId` 且调用 `session.refreshContext()` 清除泄漏消息；随后显式恢复发送并验证 Stop 后直接重启与恢复后重启，断言活跃分支、Renderer 时间线与模型输入中正文与附件**严格仅出现 1 次（`[probe]`，绝不出现 `[probe, probe]`）**；
  3. **`unwinding`/`canResume` 状态透传与收尾广播**：验证取消尝试收尾期间 `queue.updated` 携带 `unwinding: true, canResume: false` 且 `ComposerQueueBar` 禁用恢复按钮；`finally` 结束时再次广播 `queue.updated({ unwinding: false, canResume: true })` 并解锁恢复按钮；
  4. **锁定 `"starting"` 项重排守卫（UI + Worker 双端）**：在 `[A(starting), B(queued), C(queued)]` 下对 B 按 `Alt+↑`、拖拽越界或向 Worker 提交 `reorderQueue(["B", "A", "C"])` → 断言双端均拒绝将 B 移至 A 前（A 锁定在索引 `0`，保持 `paused`）；对可移动区提交 `["A", "C", "B"]`（或对 C 按 `Alt+↑`）正常重排为 `["A", "C", "B"]`；
  5. **`preflightResult("handled")` 与无启动正常返回收尾**：分别测试 ① `prompt()` 触发 `preflightResult("handled")`、② `prompt()` 正常返回却既未触发 `"started"` 也未抛错 → 断言队首均**绝不卡死在 `"starting"`** 且严格发射唯一 `1` 个终态 `turn.done`；
  6. **准备阶段抛错、重复握手幂等与启动后 Stop**：模拟 `_prepareRun()` 抛错验证无损回退与暂停；对同一 `turnId` 连续提交两次 `dispatchNextQueued` 返回 `DUPLICATE_HANDSHAKE` 且 `session.prompt()` 仅调用 `1` 次；已非取消启动后触发 `abortTurn()` 绝不盲目重入队或重发。

### 8.4 PDF 多模态完整解决方案（应对 `pi-ai` 缺乏原生 PDF 模态）

经核验 `@earendil-works/pi-ai@1.10.0` `dist/providers/model-schema.d.ts:4`：
```ts
export declare const MODEL_INPUT_MODALITIES: readonly ["text", "image"];
```
`pi-ai@1.10.0` 的 `UserMessage["content"]` 仅支持 `TextContent | ImageContent`，**不支持原生 `DocumentContent`（`application/pdf`）**。

#### 1) 生产主方案（Phase 1 必选，零上游魔改，四协议 100% 通用）

设计 **「`uploads/` 本地 PDF 预处理 + 内置 `read_pdf` 工具」** 管线，彻底解决 PDF 阅读同时规避大 PDF 爆上下文与跨模型热切崩溃问题：

```text
用户拖拽/粘贴/上传 PDF ──► <workspaceDir>/uploads/<name>.pdf (只读，经 safe_fs 校验)
                                  │
      ┌───────────────────────────┴───────────────────────────┐
      ▼                                                       ▼
[1. 发送消息附注]                                    [2. 模型按需调用 read_pdf 工具]
快速解析页数/大小/目录（<50ms，缓存于                mode="info"  -> 返回页数、标题、目录大纲与文本密度评估
.navis-cache/pdf/<sha256>/meta.json）                mode="text"  -> 指定 pages="1-10" 提取带 [Page N] 锚点文本
在 UserMessage 附加：                                mode="pages" -> 指定 pages="3-5" (单次上限 5 页) 用 pdfjs-dist
"[Attached PDF: uploads/report.pdf (14 pages)                        光栅化为 PNG (150 DPI) 并经 Pi resizeImage 压缩，
 — call read_pdf to inspect text or page images]"                    返回标准 ImageContent[] 给任意视觉模型！
（<=3 页且为扫描件/图表 PDF 时，可选自动附带第 1-2 页缩略图）
```

- **核心工程细节**：
  - **纯 JS/WASM 零外部二进制依赖**：使用 `pdfjs-dist`（Worker 进程内关闭嵌套 WebWorker：`disableWorker: true`），纯文本提取不依赖原生 Canvas；分页光栅化优先采用 `@napi-rs/canvas` 或轻量化 Electron 离屏渲染 / `pdfjs-dist` SVG→PNG 桥接（**Phase 0 Spike 必须对比验证 `@napi-rs/canvas` vs 隐藏离屏 `BrowserWindow`/`OffscreenCanvas` 的安装包体积与渲染速度**，后者可实现 **0 MB 额外原生依赖**，经 Main `host_rpc("render_pdf_pages")` 使用 Chromium 原生 Skia 渲染 PDF 页面为 PNG！）。
  - **推荐零增量原生依赖方案**：
    - **文本提取与元数据**：Pi Worker 内直接用 `pdfjs-dist`（纯 JS，~2 MB，跨 Win/macOS 一致，零 `.node` 风险）；
    - **页面光栅化为图像**：当模型调用 `read_pdf({ path, mode: "pages", pages: "1-3" })` 时，通过 `HostToolBridge` 调用 Main 侧轻量离屏渲染器（或复用 Chromium 隐藏渲染管线 + `pdfjs-dist` Canvas 2D，**零额外 C++/Rust 原生库**）将指定页渲染为 PNG 缓存至 `<workspaceDir>/.navis-cache/pdf/<sha256>/page-<n>.png`，再以 `ImageContent` 返回给 Pi！
  - **附件元数据与实时阅读进度契约**：
    - `UploadedFileSchema` 新增可选字段 `pageCount?: number`、`pdfStatus?: "pending" | "ready" | "error"`、`pdfError?: string`（用户上传 PDF 后由 Main/Worker 异步探测元数据并回写 `session.json`，驱动 Composer 附件芯片呈现「解析中 / 28 页 / 已加密无法解析」完整生命周期）；
    - `read_pdf` 执行期间通过 Pi `AgentToolUpdateCallback`（`onUpdate`）发射分页进度，经 `piEventBridge.ts` 映射为 `CoworkEvent("tool.delta", { stream: "progress", progress: { currentPage, totalPages, pageRange, phase } })`，驱动对话气泡附件芯片与 `TurnStatus` 联动展示 `正在阅读第 1–5 页 / 28`；
    - 与此类似，跨区诊断交接的 `DiagnosticContextAttachment` 快照写入 `<workspaceDir>/uploads/.context/<id>.json`，复用同一只读 `uploads/` 分区向 `LocalOperations`/`VmOperations` 开放读取（详见 Ch.3.4）。
  - **安全约束**：`read_pdf` 仅允许读取通过 `LocalOperations`/`VmOperations` 校验的路径（VM 模式下，会话 `uploads/` 本身由宿主机 `<workspaceDir>/uploads/` 映射，受 20 MiB 上限与只读保护；若通过 `vmFsRead` 读取 VM 内其他授权目录的 PDF，则同步受 `guestd` 8 MiB 单次读取上限与 `hideGlobs` 约束，遇 `truncated: true` 明确报错而不解析残缺字节流）。
  - **跨模型无损切换优势**：因为会话历史中保存的是纯文本与标准 `ImageContent`，用户在会话中途从 Claude 切换至 DeepSeek/Qwen/GLM/OpenAI/Ollama 时，Pi `pi-ai` 可自动对无视觉模型做 `image` 占位符降级，**永远不会因上游不支持原生 `document` block 而报 400**！

#### 2) 可选演进方案（Upstream `pi-ai` `DocumentContent` 补丁评估）

- 若未来希望针对 Anthropic Claude 与 Google Gemini 开放原生态 PDF 字节直传（利用官方原生排版/表格理解）：
  - 需向上游 `earendil-works/pi` 提交或维护 4 处补丁：`model-schema.ts`（扩展 `MODEL_INPUT_MODALITIES` 增加 `"pdf"`）、`types.ts`（新增 `DocumentContent { type: "document"; data: string; mimeType: "application/pdf"; filename?: string }`）、`anthropic-messages.ts`（映射为 `type: "document", source: { type: "base64", media_type: "application/pdf" }`）、`google-generative-ai.ts`（映射为 `inlineData`）、`openai-responses.ts`（映射为 `input_file`）及 `transform-messages.ts`（对不支持 `"pdf"` 的协议自动降级为文本/页面图）。
- **明确决策**：**Phase 1-2 不维护 `pi-ai` Fork 补丁**，以 `read_pdf` + `ImageContent` 方案确保 100% 上游升级平滑性与四协议全覆盖；仅在评估原生 PDF 收益显著且上游合入 RFC 后在 Phase 3 以后按需开启。

---

## 9. Electron 45 Fuses、ASAR 打包陷阱与分阶段实施计划

### 9.1 Electron 45 6 项生产安全 Fuses & ASAR 兼容性审计

Navis 在 `apps/desktop/scripts/flip-fuses.mjs` 中强制锁定 6 项不可绕过安全熔丝（`npm run check:fuses` 门禁）：
- `RunAsNode = false`
- `EnableCookieEncryption = true`
- `EnableNodeOptionsEnvironmentVariable = false`
- `EnableNodeCliInspectArguments = false`
- `EnableEmbeddedAsarIntegrityValidation = true`
- `OnlyLoadAppFromAsar = true`

基于对 `@earendil-works/pi-*@1.10.0` 真实依赖树与源码的逐项审计，识别出 **6 项打包与运行陷阱及确定性解法**：

| # | 审计对象 | 实测隐患（直接源于 `1.10.0` 源码） | 确定性修复方案 |
| :-: | :--- | :--- | :--- |
| **1** | `jiti@2.7.0`（`core/extensions/jiti-loader.js`） | Pi 默认用 `jiti` 从磁盘动态转译加载外部 `.ts` 扩展，与 `OnlyLoadAppFromAsar=true` + 安全防线冲突 | 所有 Navis 扩展（审批、压缩、MCP、系统提示）均通过 `DefaultResourceLoader({ noExtensions: true, extensionFactories: [...] })` 静态内联传入；运行时零触发 `jiti` 动态加载 |
| **2** | `@silvia-odwyer/photon-node@0.3.4`（`utils/photon.js`）+ `image-resize.js` | `photon-node` 通过 `fs.readFileSync(__dirname + '/photon_rs_bg.wasm')` 读 WASM；`image-resize.js` 启动 `new Worker(new URL("./image-resize-worker.js", import.meta.url))`（`node:worker_threads`） | 1. `electron.vite.config.ts` 保持 `@earendil-works/pi-coding-agent` 与 `@silvia-odwyer/photon-node` 为 **externalized deps**（严禁 Rolldown 内联打包破坏 `import.meta.url`）；<br>2. `electron-builder.yml` `asarUnpack` 精准解包 `"**/node_modules/@silvia-odwyer/photon-node/**"`（覆盖 `photon_rs_bg.wasm`，避免用宽泛 `"**/*.wasm"` 在 Phase 0–3 误解包未启用的 `quickjs-wasi`）与 `image-resize-worker.js`（保留原 `"**/*.node"` 与 `@navis/native`）；<br>3. Phase 0 在真实 `app.asar` 锁定 Fuses 环境下实测 `resizeImage()`（即使 `worker_threads` 在 ASAR 内受限，`image-resize.js:83` 也会优雅回落 `resizeImageInProcess`） |
| **3** | `quickjs-wasi@3.6.2` + `@earendil-works/pi-codemode@1.10.0`（上游传递依赖 · R08） | `@earendil-works/pi-coding-agent@1.10.0` 上游 `package.json` 将两包列为生产传递依赖（`pi-codemode@1.10.0` 解包 `551,361 B ≈ 0.53 MiB` + `quickjs-wasi@3.6.2` 解包 `1,524,119 B ≈ 1.45 MiB`，合计约 `2.08 MB` 解包 / 进 `app.asar` 压缩后约 `~0.7 MB`）；`wasm.js:10` 调用 `createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm")`、`host.js:30` 用 `worker_threads` + `SharedArrayBuffer(4)` | **已锁定决策 3A（R08 统一口径）**：不 Fork Pi、不强删上游传递依赖；Phase 0–3 Navis 在 `package.json` 中**不直接声明**两包、运行时通过 `disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"]` 保持逻辑关闭且零暴露给模型，并将 `asarUnpack` 精确限定至 `photon-node` 避免多余解包 `quickjs.wasm`；同时在 Phase 0 干净安装后如实记录依赖树与打包文件清单增量。仅在总计划 Phase 4 实测评估决定启用只读实验 Codemode 时，再将 `quickjs-wasi` 与 `pi-codemode` 加入 `asarUnpack` 并显式传递解包后的 `wasm` 路径 |
| **4** | `FuseV1Options.RunAsNode = false` | 任何试图 `spawn(process.execPath, ...)` + `ELECTRON_RUN_AS_NODE=1` 的代码均会失效 | Pi 子 Agent 运行在同 Utility Process 内存；`bash` 与外部 Stdio MCP 仅调用 OS 原生 Shell（Git Bash / PowerShell / `/bin/sh`）或用户显式配置的外部命令，**绝不复用 `process.execPath` 充当 Node 运行时** |
| **5** | `electron.vite.config.ts` `externalizeDeps` | 当前配置仅排除了 `@navis/ipc-contract`，其余 `dependencies` 均默认 externalize——这恰恰有利于 `@earendil-works/pi-*` 保留真实 `node_modules` 文件布局与 `import.meta.url` 路径解析 | 显式验证 `out/main/workers/agentRuntimeWorker.js` 保持 `@earendil-works/pi-*`、`@anthropic-ai/sdk`、`openai`、`@google/genai`、`undici`、`typebox`、`pdfjs-dist` 为外部 ESM `import`，禁止打包器静态合并它们；确保 `apps/desktop/package.json` 的 `"type": "module"` 与 ESM 加载链一致 |
| **6** | `undici@8.12.4` 全局 Dispatcher、企业代理与 Worker 环境变量（R04） | 1. Main `utilityProcess.fork()` 默认继承宿主机完整 `process.env`，可能把真实 API Key/云凭据带入 Worker；<br>2. 原样复制 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`（含任意大小写变体）会把 `user:pass@` 代理凭据泄漏给 Worker 及子 Shell；<br>3. Pi 内置 `configureHttpDispatcher()` 默认 `headersTimeout = bodyTimeout = 300_000`（5 分钟），且 `EnvHttpProxyAgent` 若受 `HTTP_PROXY` 影响可能错误将 `127.0.0.1` 转发至外部企业代理 | 1. **Main 进程启动期白名单隔离 + 剔除含凭据代理 URL（R04）**：`apps/desktop/src/main/index.ts` 启动 `agentRuntimeWorker` 时通过 `buildMinimalAgentWorkerEnv()` + `sanitizeCredentialFreeProxyUrl()` 剥离全部宿主机凭据变量及任何含 `username`/`password`/`@` 或不可解析认证段的代理变量（大小写变体全覆盖；带认证代理由 `ops-daemon`/Main 宿主层独占处理），同时自动合并 `NO_PROXY=127.0.0.1,localhost,::1`，并在子 Shell 清洗中二次防御；<br>2. 在 `agentRuntimeWorker.ts` 入口显式调用 `configureHttpDispatcher(360_000)`（6 分钟，覆盖 5 分钟 `/mcp` HITL 审批阻塞），保证 `/proxy/*` 与 `/mcp` 100% 环回直连 |

#### `apps/desktop/electron-builder.yml` 目标 `asarUnpack` 片段

```yaml
asar: true
asarUnpack:
  - "**/*.node"
  - "**/node_modules/@navis/native/**"
  - "**/node_modules/@silvia-odwyer/photon-node/**"
  - "**/node_modules/@earendil-works/pi-coding-agent/dist/utils/image-resize-worker.js"
  # 注（决策 3A / R08）：不使用宽泛 "**/*.wasm"，避免在 Phase 0–3 解包上游传递依赖 quickjs-wasi/quickjs.wasm。
  # Phase 0–3 不直接声明、不启用、不暴露 Codemode；仅在总计划 Phase 4 实测评估决定启用只读实验 Codemode 时取消注释：
  # - "**/node_modules/quickjs-wasi/**"
  # - "**/node_modules/@earendil-works/pi-codemode/**"
```

---

### 9.2 分阶段实施计划与二元通过门禁（安全前置 + Phase 0 Spike → Phase 3）

#### 安全前置与 Phase 0：Electron 45 + Pi 1.10.0 核心原语验证、Go 策略修复与 ADR 决策（建议 3–4 天）

- **目标**：在正式切换 AI Worker 运行时前，独立完成 Go `ops-daemon` 安全前置修复（R02/R03/R07 + `npm run build:go`）、Main 最小 Worker `env` 隔离（R04），并在隔离分支实测扫清全部 Pi 1.10.0 打包与原语不确定性，随后批准 `ADR-0004` 并同步 `CODING_STANDARDS.md`（R18）。
- **交付物**：
  1. **Go `ops-daemon` 安全前置修复 PR（独立于 Pi 切换，可优先合入）**：落地 Ch.5.4 的 PROD 判定 + `sessionID:targetScope:toolName` 隔离（R02）、可信只读 Lease 与 Go 终态硬拒（R03）、Go 决策/超时/Stop 全路径 `approval.decided` 广播 + Main `opsDaemonClient.ts` 订阅映射 + `npm run build:go`（R07）；
  2. **Main 进程最小环境变量隔离（R04）**：落地 `apps/desktop/src/main/index.ts` `buildMinimalAgentWorkerEnv()`；
  3. **Pi 1.10.0 打包与原语 Spike**：在 `apps/desktop/package.json` 声明 `@earendil-works/pi-coding-agent@1.10.0`、`@earendil-works/pi-agent-core@1.10.0`、`@earendil-works/pi-ai@1.10.0`、`@earendil-works/pi-mcp@1.10.0` + `typebox`（**不直接声明 `pi-codemode` / `quickjs-wasi`**），执行完整 `npm run pack:win --workspace=@navis/desktop`（锁定 6 项 Fuses + ASAR 完整性校验）并启动打包后 `.exe` 跑通探针；
  4. **切换前治理文档同步（R18）**：在进入 Phase 1 正式切换 Worker **之前**，完成并批准 `docs/adr/0004-pi-agent-runtime.md`（明确保留的 Renderer `@ai-sdk/react` 边界、Pi Worker 架构决策、旧引擎回退触发条件、非破坏会话迁移与撤回步骤），同步更新 `CODING_STANDARDS.md`（第 28–32 行）与静态检查规划。
- **二元通过门禁（Pass/Fail Gates — 全部 PASS 方可进入 Phase 1 正式切换）**：
  - [ ] **G0.0（P0 最高优先级 — 审批扩展 Fail-Closed 启动与重载门禁 · R19）**：对主会话启动、General 子会话启动与 `session.reload()` 注入两类故障：① 审批扩展工厂抛异常；② 其他必需扩展正常无错但 `<inline:navis-approval>` 未注册 `tool_call` 处理器（或哨兵未确认）→ 全部断言立即抛出 `ApprovalExtensionInitError`、会话已 `dispose()`、租约与并发名额归零释放、模型回合数 `0`、受控写文件与 Shell 执行次数均为 `0`。
  - [ ] **G0.1（Fuses、ASAR 与 3A 传递依赖核验 — R08）**：干净安装后逐项检查并归档：① `apps/desktop/package.json` 零直接声明 `pi-codemode`/`quickjs-wasi`、`npm ls` 记录上游传递版本（`@earendil-works/pi-codemode@1.10.0` + `quickjs-wasi@3.6.2`）与打包增量；② 打包清单确认 `app.asar.unpacked` 仅含预期模块（零 `quickjs.wasm` 解包）；③ 运行时已启用扩展不含 `codemode` 且模型可见工具清单零 Codemode 入口；④ 根目录 `npm run check:fuses` 返回 exit code `0`，打包后 `.exe` 成功拉起 `agentRuntimeWorker` 并完成 `createAgentSession()`。
  - [ ] **G0.2（WASM 图像缩放）**：打包态下调用 `resizeImage()` 处理一张 4K PNG 图片成功返回缩放后字节，零 `ENOENT photon_rs_bg.wasm` 或 `worker_threads` 崩溃。
  - [ ] **G0.3（最小 Worker `env`、剥离含凭据代理 URL 与四协议零凭据探针 — R04 / R20）**：在宿主机环境注入假凭据哨兵（`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`、`AWS_SECRET_ACCESS_KEY`、`KUBECONFIG`）以及带凭据标记的大小写代理 URL（`HTTP_PROXY`、`https_proxy`、`All_Proxy` 含 `user:pass@` 与不可解析认证串）和无认证代理，断言 **Worker `process.env`、派生子 Shell 与日志中均出现 0 次凭据标记**、环回 `/proxy/*` 与 `/mcp` 连接正常；同时通过每任务独立的 `NavisLeaseModelManager` + `ops-daemon /proxy/<profileId>` 跑通四协议最小流式对话与双并发同 Profile 租约轮换/吊销隔离测试（R20），验证 SQLite `token_usage` 准确记账。
  - [ ] **G0.4（VM 路径防污染、`isDir`/`mtimeMs` 类型齐备与 8 MiB 截断完整性 — R01）**：验证 `HostToolBridge.vmFsRead` 返回类型含 `isDir`/`mtimeMs` 与 `vmClient.ts:669` 精确对齐；Windows 宿主机下 `VmOperations` 对 `/sessions/<id>/outputs/test.txt` 无 `E:\sessions\...` 逃逸；在 VM 可覆写目录用 `< 8 MiB`、`= 8 MiB`、`9 MiB` 三份带唯一尾部哨兵标记的文件仅改首行，验证 `< 8 MiB` 与 `= 8 MiB` 成功且尾部字节 100% 逐字节保留、`9 MiB` 立即抛出 `VmTruncatedEditError` 且 `vmFsWrite` 调用 0 次、原文件 SHA-256 哈希不变（`services/guestd` 零改动）。
  - [ ] **G0.5（PDF 管线探针）**：验证 `pdfjs-dist` 文本提取 + 离屏渲染 PNG 方案耗时（单页 < 300ms）与安装包增量（< 5 MB）。
  - [ ] **G0.6（Go `ops-daemon` 安全前置门禁 — R02 / R03 / R07）**：① R02：同会话依次访问 `dev-cluster-A`（`allow_always`）、`dev-cluster-B`（必须弹窗）、`prod-cluster` 连续两次（两次均弹窗）并直接 POST `allow_always` 至 PROD 审批（返回 400 `ErrAllowAlwaysDisallowed`），SSH 同测通过；**另测集群/主机环境元信息查询失败时自动授权完全禁用（fail-closed）**；② R03：Main 签发租约前经非破坏接口 **`POST /api/sessions/identity`（`RegisterSessionIdentity`）** 登记根会话（真实 SQLite 双重登记验证已有 `title`/`model`/`profile_id`/`permission_mode`/`status`/`mounts_json` 100% 不变，统一桥接 `SessionIDFromContext` 供 `ssh_tools_mutating.go` 等工具读取可信根会话 ID），`/api/leases` 与 `/api/mcp-leases` 双入口统一校验根会话并绑定 `LeaseClaims { WorkspaceSessionID, TaskScope, ReadOnly }`，对缺记录、空目录、Store 报错与过期租约全部 Fail-Closed 拒绝且**严禁回退 `s.defaultWS`（`dataDir/sessions`）**；同一父会话并发运行 `Explore` + `General`，再以无密本地模型跑 `readOnly: true` Cron（走真实 `/api/mcp-leases` 令牌，传模型哨兵给 `/mcp` 返回 `401`），验证两者正确读取父工作区且零跨会话枚举、`Explore` 与 Cron 风险升级立即被拒（`ErrReadOnlySessionBlocked`，0 执行 0 审批卡）、父会话权限未被改写、`General` 仍可正常审批，篡改 `X-Navis-Session-Id` 头返回 `403`（`ErrLeaseSessionMismatch`），且外部只读 MCP 按注册时 `{ serverId, rawToolName }` 映射匹配 `${serverId}:${rawToolName}`（双服务同名 `"query"` + 改名验证仅放行 `srvA:query`）；③ R07：Pi `McpClient({ protocol: "2026-07-28" })` + `callNavisOpsMcpTool` 内部强制唯一 UUID `invocationId`（不可外部覆盖）+ `validateCallToolResult` 拒绝空 `data`/`mimeType` 媒体块与 Go `PropagateRequestCancellation: true` + `pendingByInvocation[claims.TaskScope + ":" + invocationId]`（重复活跃键返 `ErrDuplicateInvocationID` 拒绝覆盖）+ `POST /api/approvals/cancel-by-invocation` 联调验证：2 个并发 General 兄弟任务故意共用同一模型 `toolCallId = "call_1"` 等待审批时停止任务 A（传输取消与显式取消同时到达）→ A 仅取消 1 次，B 保持待审批并在批准后仅执行 1 次，迟到 A 取消不影响下次调用；外加超时、`Stop+Approve` 并发竞态与 `npm run build:go` / `npm run check` 全绿。
  - [ ] **G0.7（Pi 1.10.0 子 Agent、持久化与预启动队列原语探针 — 对应总计划 `P0-A3`：R06 / R09 / R10 / R11 / R21 / R22 / R23）**：验证 R06 单一规范授权范围字段 `decision`（Worker 零 OR 合并、IPC 边界单次兼容并拒 `decision="allow"+allowAlways=true` 及 `decision="allow_always"+allowAlways=false` 矛盾载荷，0 执行 0 缓存原卡可操作）；验证 `noTools: "builtin"` + `assertSubagentActiveTools`（`R09-1` 空集拒启、`R09-2` 同名 Local 冒充 VM 拒启与 `execute` 引用校验）及 Local/VM 真实受控读取；验证 `SessionManager.open(<workspaceDir>/pi-session.jsonl)`、`resolveBranchDisplayLeaf()` 分离查看/编辑分支、`regenerateTurnWithRollback()` 直接调用 Pi 1.10.0 真实 `session.refreshContext()`（零额外伪刷新器，断言进入 `prompt()` 前与失败回滚后的 `agent.state.messages`），以及 `forkNavisSessionIsolated()` 不修改源会话；验证 R11 忠实 Pi 探针下延迟鉴权期间 Stop 分别计入 `initialAbortCalls=1`/`lateAbortCalls=1`、回滚泄漏用户节点并经 `session.refreshContext()` 刷新后恢复仅出现 1 份 `[probe]`、`queue.updated` 透传 `unwinding`/`canResume` 且 `finally` 再次广播、UI 与 Worker `reorderQueue` 锁定 `"starting"` 项及 `handled`/无启动收尾；验证 R21 签发方部分失败回滚、初始/轮换/备用租约追踪重试回收与隔离 `finally` 释放并发名额；验证 R22 显式允许成功终态（`stop`/`end_turn`/`toolUse`）、`stopReason: "length"` 空正文报 `"error"` / 部分正文保留正文标 `"truncated"`、缺失最终助手消息报 `"error"`；**验证 R23（纳入 `P0-A3`）父取消与 `stop_task` 在子任务鉴权等待期均满足 0 有效信号模型请求、0 工具执行、清理前等待运行退出、唯一 `1` 次 `subagent.done(stopped)` 与 0 资源泄漏**。
  - [ ] **G0.8（正式切换前 ADR 与编码标准同步 — R18）**：`docs/adr/0004-pi-agent-runtime.md` 已批准（涵盖保留的 Renderer `@ai-sdk/react` 边界、旧引擎回退条件、非破坏迁移与撤回方案），且 `CODING_STANDARDS.md` 第 28–32 行已同步更新。

#### Phase 1：AI 运行时内核完整替换（Feature Parity + 核心加固，建议 5-7 天）

- **目标**：在满足 Phase 0 全门禁（含 `G0.0` R19 P0 门禁、`G0.6` Go 安全前置与 `G0.8` ADR-0004 批准）后，以 `apps/desktop/src/workers/pi/*` 100% 替换 `apps/desktop/src/workers/agent/*`，所有既有 Cowork / K8s / SSH 核心能力零退化并通过全量单测与集成测试。
- **实施顺序**：
  1. 落地 `types.ts`、`hostToolBridge.ts`（补齐 `isDir`/`mtimeMs` 与 `acquire_mcp_lease`/`revoke_leases`/`cancel_mcp_approval`）、`toolRiskPolicy.ts`（含 R05 共享归一化、默认端口 `80`/`443` 约束与按 Origin 授权）、`executionCore.ts`（含 R04 代理凭据二次过滤）、`localOperations.ts`、`vmOperations.ts`（含 R01 8 MiB 截断拒写）、`backgroundTasks.ts`、`vmKubectl.ts`、`webFetch.ts`（含 R05 每跳重定向前置 Origin 授权）、`readPdfTool.ts`、`navisToolsFactory.ts`；
  2. 落地 `piModelBridge.ts`（R20 每任务独立 `ModelRuntime` + `NavisLeaseCredentialStore`）、`thinkTagStream.ts`、`navisApprovalExtension.ts`（含 R19 P0 Fail-Closed 守卫 + R06 版本化 `revision`/`approval.updated` + R03 纵深硬拒）、`approvalWaiter.ts`、`piMcpBridge.ts`（R07 `2026-07-28` + `request("tools/call", _meta)` + 校验）、`mcpModelOutput.ts`、`navisCompactionExtension.ts`；
  3. 落地 `piSubagentOrchestrator.ts`（R19 + R03 + R09 + R20 + R21 全量集成）、`piSessionPersistence.ts`（R10 `resolveBranchDisplayLeaf`）、`legacySessionMigration.ts`（含 R14 历史审批对账）、`piEventBridge.ts`（含 `turnId` 与 `agent_settled`）、`piSessionHost.ts`（R19 启动/重载 Fail-Closed + R11 `"starting"` 预启动队列）并切换 `agentRuntimeWorker.ts`；
  4. 更新 `coworkManager.ts`（不可变 `readOnlySession`、双租约入口与无密本地模型真实 `/api/mcp-leases`、**Channel B 转发不删 `pendingApprovals` 而仅按 `approval.updated`/`approval.resolved` 更新移卡**、Channel A/C 硬拒 `updatedInput`、`activeLeafId` 持久化、隔离 Fork）、`useAppStore.ts`（Channel B 禁乐观移卡）、`skillLoader.ts`（去除 1,200 字符截断，传 `skillPaths`）、`modelConfig.ts`（补 `ls`/`find`/`read_pdf`）。
- **二元通过门禁（Pass/Fail Gates）**：
  - [ ] **G1.0（P0 审批扩展 Fail-Closed 集成回归 — R19）**：主会话启动、General 子会话启动与 `session.reload()` 均通过工厂抛错与审批 `tool_call` 处理器缺失两项故障注入测试（0 模型回合、0 写/Shell 执行、零资源泄漏）。
  - [ ] **G1.1（双沙箱安全与大文件完整性 — R01）**：Local 模式 `safe_fs` 符号链接逃逸、`hideGlobs`、Windows Job Object 进程树查杀测试 100% 通过；VM 模式 `ro` 禁写、`rw` 禁删返回 `EACCES (-32021)` 触发 `upgrade_rwd`、硬拒 `/run/navis/9p` 与 `/mnt/host`、`navis-ensure-kubectl` 位置参数防注入测试 100% 通过；**VM 大文件编辑 `< 8 MiB` / `= 8 MiB` / `9 MiB` 尾部哨兵回归测试 100% 通过（成功逐字节一致，超限拒写且原文件哈希不变）**。
  - [ ] **G1.2（三通道 HITL、版本化改参、逐跳源站授权与精准取消 — R02 / R05 / R06 / R07）**：
    - **R02**：Dev-A `allow_always` 不适用于 Dev-B 与 PROD；PROD 连续两次变更均需确认；直调审批 API 提交 PROD `allow_always` 失败；**集群/主机环境元信息查询失败时自动授权完全禁用**；
    - **R05**：`"WebFetch"` 与 `"webfetch"` 首次访问公开 URL 均需确认；基于真实 `webFetch.ts:33–50` 校验，同源重定向（`a.example.com`）无二次弹窗成功；跨源重定向（`https://a.example.com/start` → `302 https://b.example.com/next`）暂停审批，**拒绝时 Origin A 收 `1` 次、Origin B 收 `0` 次 HTTP 请求、审批 `1` 次**，批准后 Origin B 收 `1` 次请求；非默认端口 `https://a.example.com:8443/doc`（初始及跳转）以及非法保留域名 `https://a.example/1` / `https://b.example/2` 均在发请求前被直接拒绝（`0` HTTP 请求、`0` 审批弹窗）；
    - **R06**：Channel B 严格判别联合、单一规范授权范围字段 `decision` 与必填 `revision` + `confirmToken` 测试覆盖：① A 视图改高危（`revision: 2` + 轮换 `confirmToken`）后 B 视图迟到提交旧 `revision: 1` 批准被 `stale_revision` 拒绝（0 执行）；② 缺 `confirmToken`、错 `confirmToken`、缺 `action` 全部硬拒（0 执行、0 缓存、无批准终态）；③ 矛盾授权范围载荷（`decision="allow", allowAlways=true` 与 `decision="allow_always", allowAlways=false`）在 IPC 边界与 Worker 均硬拒 `validation_error`（0 执行、0 缓存、0 批准终态，原卡保持可操作；Worker 零 OR 合并）；④ 矛盾动作载荷（普通 `approve` 夹带 `updatedInput` + `allow_always`、`reconfirm` 夹带 `updatedInput`、`edit_and_approve` 请求 `allow_always`）全部硬拒（0 执行、0 缓存、无批准终态）；⑤ 非法改参时不移卡，经 `approval.updated(validation_error)` 原位报错，修正重提后执行 1 次并经 `approval.resolved` 移卡；⑥ 合法显式 `reconfirm` 执行 1 次、重复确认幂等与 Stop 并发原子收敛；⑦ Channel A（`mcp_mutating`）与 Channel C（`upgrade_rwd`）提交 `updatedInput` 被 Main 与 Go API 硬拒；
    - **R07**：`callNavisOpsMcpTool` 忽略外部 `invocationId` 始终内部生成唯一 UUID，Go `ApprovalGate` 拒收重复活跃 `TaskScope:invocationId` 键（`ErrDuplicateInvocationID`，绝不覆盖既有等待器）；2 个并发 General 兄弟任务故意共用同一模型 `toolCallId = "call_1"` 阻塞审批，停止任务 A（传输中止与 `cancel-by-invocation` 同时到达）→ A 仅取消 1 次（0 执行），B 保持待审批并在批准后执行 1 次，迟到 A 取消不影响下次调用；`validateCallToolResult` 拒绝缺 `text`、字段类型错误、不支持块类型、**空 `data`/`mimeType` 的 `image`/`audio`** 及非法 `resource`；外加超时（`timed_out`）、跨工作区抽屉决策与 **Stop + Approve 并发竞态**——断言统一四终态收敛、零僵尸卡，拒绝后前端工具态保持 `denied` 不被 `isError: true` 覆盖。
  - [ ] **G1.3（跨供应商子 Agent 隔离、工具真实定义核验、租约全回收、终态判定与鉴权期取消 — R03 / R09 / R20 / R21 / R22 / R23）**：① R09：`R09-1` 空集与 `R09-2` Local 冒充 VM（及 `execute` 引用失配）均拒启动，并在 Local 与 VM 双模式各完成 1 次真实受控读取；② R03：Main 经非破坏 `POST /api/sessions/identity`（`RegisterSessionIdentity`）双重登记已有 SQLite 会话不丢元数据且统一桥接 `SessionIDFromContext`，双入口异常（缺记录/空目录/DB 报错/过期租约）Fail-Closed 零枚举 `dataDir/sessions`；同一可写父会话并发运行 `Explore` + `General`，均准确读取父工作区，`Explore` 风险升级 0 执行 0 审批卡立即被拒、不污染父权限，`General` 正常审批执行；外部只读 MCP 双服务同名工具 + 改名按 `${serverId}:${rawToolName}` 精准放行；③ R20：2 个同 Profile 任务交错多轮，中途轮换/吊销一方租约，另一方模型/头/Go `token_usage` 归属完好；④ R21：部分签发失败由签发方立即回滚（服务端 0 残留租约），初始/轮换/备用租约按 `taskScope` 统一吊销且首次吊销失败可追踪重试，并发上限 4 下连续注入 4 类初始化故障断言 0 泄漏且第 5 个任务正常启动完成；⑤ R22：单测及集成覆盖不可重试 400、重试耗尽、先失败后重试成功、已有旧正文后再末轮失败、`stopReason: "length"` 空正文（`error`）与部分正文（保留正文标 `truncated`）、缺失最终助手消息（`error`）与用户取消，每任务严格 1 个终态同步至父工具结果与 `subagent.done`；⑥ **R23**：父级取消与 `stop_task` 在子任务鉴权等待期均零有效信号模型请求、零工具执行、等待实际运行退出后释放资源，仅 1 次 `subagent.done(stopped)` 且 0 泄漏。
  - [ ] **G1.4（Cron 只读端到端硬锁含无密本地模型 — R03）**：`readOnly: true` 定时任务（含无密 Ollama/vLLM 经 `/api/mcp-leases` 申请真实只读令牌）中，对 `k8s_get_resource(includeSecretValues: true)`、`ssh_sftp_read_text` 敏感路径、`ssh_exec_readonly` 非只读命令、写 Shell 命令及未入白名单的第三方 MCP 分别验证**零执行、零审批卡、立即返回拒绝原因**；合法巡检与工作区读取顺利完成；切换 `permissionMode`（如改为 `auto`/`bypass`）无法解除只读锁定；传模型哨兵给 `/mcp` 返回 `401`。
  - [ ] **G1.5（PDF、Skills 与诊断快照）**：上传 10 页含图表 PDF，`UploadedFileSchema` 回写 `pageCount`/`pdfStatus: "ready"`，调用 `read_pdf(mode="info"|"text"|"pages")` 均正常返回并发射 `tool.delta` 阅读进度；`SKILL.md` 不再被 1,200 字符截断且读取时发射 `skill.activated`；`uploads/.context/<id>.json` 诊断快照在 Local 与 VM 模式下均可读且写操作返回 `EROFS`。
  - [ ] **G1.6（老会话迁移、历史审批对账与检索 — R14）**：覆盖拒绝缺结果（保留拒绝原因）、已批准但缺结果（显式标记「执行结果未知，禁止自动重试」）、已有真实结果（原样无重复）及崩溃未决四类 `agent-messages.jsonl` 历史样本，以及仅含 `session.json` 样本，自动迁移为 `pi-session.jsonl`；连续重启两次验证零重复补写、零自动重执行工具，`transcriptSearchWorker` 全文检索老/新会话均命中。
  - [ ] **G1.7（静态与回归门禁）**：`npm run typecheck`、`npm run test`、`npm run check`、`npm run check:fuses` 全绿。

#### Phase 2：释放 Pi 原生高阶能力（JSONL Tree 分支 + Follow-Up 队列 + 跨协议虚拟路由，建议 3-4 天）

- **目标**：对接前端 UX 规范，全面启用 Pi 原生持久化分支树、单一协调器 Follow-Up 队列托盘、授权目录 `AGENTS.md` 与跨协议 Fallback 虚拟模型。
- **二元通过门禁（Pass/Fail Gates）**：
  - [ ] **G2.1（持久化树分支、查看/编辑分离、真实 `refreshContext()` 启动前回滚、重启恢复与隔离 Fork — R10 / R11）**：① 对首条用户消息（`U1 → A1`）、编辑重发兄弟分支（`U1b → A1b`）与助手回复（`A1`）分别点击查看分支，**每次不发送任何新消息立即重启 Electron 应用**，验证 UI 展示、持久化 `session.json.activeLeafId`（永不为 `null`）与下一轮模型上下文三者 100% 一致；测试取消「编辑历史消息」不篡改原 `activeLeafId`；对**首条（`parent: null`）与中间消息**的 `regenerateTurn` / `editAndResend`（仅依赖 Pi 1.10.0 真实 `session.refreshContext()`，零额外伪刷新器）注入启动前鉴权失败，断言进入 `prompt()` 前与回滚后的 `agent.state.messages` 均准确刷新，重启后活跃叶与模型上下文精确回滚至原叶且 0 次 `session.tree.updated`；验证 `regenerateTurn` 临时 `profileId`/`model`/`effort` 覆写及下轮自动恢复默认模型；② 执行 `cowork.forkSession` 后分别在源会话与 Fork 新会话发送消息，核验两个 `pi-session.jsonl` 各自独立增长、会话 ID 与文件路径零篡改、`transcriptSearchWorker` 检索归属互不污染。
  - [ ] **G2.2（回合边界、延迟鉴权回滚、收尾态广播、锁定重排与 Stop 暂停语义 — R11）**：① 连续排队 2 条 Follow-Up，在首轮模拟可重试 503 触发 Pi 自动重试，并额外执行 1 次手动 `regenerateTurn`，验证每轮仅 1 个 `turn.done({ turnId })`、无提前出队混轮、下一轮首段零丢失、消息零重复；② **预启动失败、延迟鉴权防重复消息回滚与 `handled`/无启动全覆盖测试**：分别注入租约过期、preflight 抛错、重复握手、**延迟鉴权期间 Stop 后触发迟到 `onStarted`**（分别验证 `initialAbortCalls=1` 与 `lateAbortCalls=1`、不抛错、不弹出队首、回滚 Pi 泄漏追加的用户消息并调用 `session.refreshContext()`、Stop 后直接重启及恢复后再重启均严格仅出现 1 份 `[probe]`、`0` 模型/工具执行、仅 1 次 `cancelled` 终态）、`unwinding`/`canResume` 状态透传与 `finally` 再次广播解锁恢复按钮、`ComposerQueueBar` 与 Worker `reorderQueue` 均保护锁定 `"starting"` 项、`preflightResult("handled")`、无启动正常返回、启动后 Stop 及恢复重发；③ 暂停期间 `remove_queued`/`update_queued`/`reorder_queue` 维持 `paused: true`，空闲态拒绝 `promote_queued_to_steer`（`NO_ACTIVE_TURN`）。
  - [ ] **G2.3（跨协议 Fallback）**：模拟主 Anthropic Profile 返回 503，Pi 虚拟路由器自动向 Main 申请备用 OpenAI/Gemini Profile Lease Token 并无感完成本轮响应。
  - [ ] **G2.4（`AGENTS.md` 边界安全）**：挂载目录内 `AGENTS.md` 被自动注入上下文；未挂载父目录及宿主机 `~` 下的 `AGENTS.md` **绝对不被读取**。

#### Phase 3（对应总计划 Phase 4）：旧内核彻底清理、ADR 终验归档与 Codemode 收益评估（建议 2 天）

- **目标**：彻底删除所有遗留 Vercel AI SDK 服务端代码与依赖，在已批准的 `docs/adr/0004-pi-agent-runtime.md` 中归档全量端到端验证与双平台打包实测结论（R18），核对 ADR、编码标准、依赖清单与静态检查规则 100% 一致，并按决策 3A 基于 33+ MCP 工具真实会话完成 Token/上下文收益基准评估，再决定是否启用只读 Codemode 实验开关（R08）。
- **二元通过门禁（Pass/Fail Gates）**：
  - [ ] **G3.1（彻底去债与治理一致性校验 — R18）**：彻底删除 `apps/desktop/src/workers/agent/` 目录及过渡期 `NAVIS_AGENT_ENGINE` 开关；从 `apps/desktop/package.json` 移除 `@ai-sdk/anthropic`、`@ai-sdk/openai`、`@ai-sdk/openai-compatible`、`@ai-sdk/google`、`@ai-sdk/mcp`、`@ai-sdk/provider`；`npm run check` 静态规则强制校验 `apps/desktop/src/main/` 与 `apps/desktop/src/workers/` 零 `ai` / `@ai-sdk/*` 导入；核对 `docs/adr/0004-pi-agent-runtime.md`（已追加终验结果归档）、`CODING_STANDARDS.md`、`apps/desktop/package.json` 与 `npm run check` 规则完全一致。
  - [ ] **G3.2（发布包端到端验收）**：Windows NSIS/MSIX 与 macOS DMG 打包产物在全新干净环境中通过 Cowork（Local + VM）、K8s MCP 审批、SSH MCP 审批、跨供应商子 Agent、PDF 阅读、分支切换、隔离 Fork、`/compact` 全链路冒烟测试。
  - [ ] **G3.3（决策 3A 收益评估与条件门禁 — R08）**：输出 33+ MCP 工具真实会话的 Token/往返延迟对比评估结论；若评估维持关闭，干净安装后复核 `apps/desktop/package.json` 零直接声明、`electron-builder.yml` `asarUnpack` 零 `quickjs-wasi`/`pi-codemode` 解包、实际启用扩展与模型可调用工具零 Codemode 暴露，并更新上游传递依赖打包体积基线；仅当评估通过并决定引入只读实验开关时，验证 `quickjs.wasm` 解包正常、仅受认证只读工具暴露给 Codemode、脚本死循环可被 `SharedArrayBuffer` 超时硬中断，且任何写/破坏类工具越权调用均被硬阻断。

---

### 9.3 关键工程风险与缓解矩阵

| 风险项 | 严重度 | 根因 | 缓解与兜底方案 |
| :--- | :---: | :--- | :--- |
| **审批扩展加载失败后静默 Fail-Open 绕过 Channel B 审批（R19 · P0）** | **极高** | Pi `ResourceLoader` 捕获内联工厂异常写入 `extensionsResult.errors` 不抛出，且 `agent-session.js:398–402` 无 `tool_call` 处理器时直接放行 | 主会话、子会话与 `reload()` 均强制检查 `extensionsResult.errors`、`<inline:navis-approval>` `tool_call` 处理器、`ApprovalExtensionHandle` 代次哨兵及 `session.extensionRunner.hasHandlers("tool_call")`，失败立即销毁释放资源并抛 `ApprovalExtensionInitError`（0 回合、0 执行） |
| **VM 大文件 `edit` 静默截断原文件尾部（R01）** | **极高** | `guestd` `maxFSReadBytes = 8 MiB` 返回 `truncated: true`，而 `edit.js` 以读入内容覆写触发 `O_TRUNC` | 保持 `guestd` 不变，`HostToolBridge.vmFsRead` 补齐 `isDir`/`mtimeMs`，`VmOperations.editOps.readFile` 严格校验 `truncated === true \|\| sizeBytes > 8 MiB` 立即抛 `VmTruncatedEditError` 阻断写回，配 `<8MiB / =8MiB / 9MiB` 尾部哨兵哈希回归测试 |
| **K8s/SSH 跨集群、生产环境或查元失败复用开发集群 `allow_always`（R02）** | **极高** | 现有 Go `policy/gate.go` 仅按 `sessionID:toolName` 缓存且 K8s 未对 PROD 升险 | 独立前置修复 Go `policy/gate.go` + `k8s_tools.go`：查缓存前判定可信 PROD 风险（元信息查询失败 fail-closed 禁自动授权），缓存键改为 `workspaceSessionID:targetScope:toolName`，PROD/未核实环境禁读禁写且服务端 API 硬拒 `allow_always`，同步 `npm run build:go` |
| **Worker 经 `utilityProcess.fork()` 或含认证代理 URL 泄漏凭据（R04）** | **高** | `apps/desktop/src/main/index.ts` 未传 `env` 继承完整 `process.env`，且原样复制 `*_PROXY` 可能透传 `user:pass@` 给 Worker 与子 Shell | Main `buildMinimalAgentWorkerEnv()` + `sanitizeCredentialFreeProxyUrl()` 显式白名单构建最小 `env`、全大小写剔除任何含凭据/不可解析代理 URL（带认证代理由宿主层处理）并合并环回 `NO_PROXY`，子 Shell 二次过滤 + Phase 0 凭据/代理哨兵验证 |
| **只读 Cron / 只读子 Agent 绕过 `/api/mcp-leases`、覆盖根会话元数据、旧 getter 空身份、外部 MCP 改名绕过或父子权限串扰（R03）** | **高** | `UpsertSession` 仅传 3 字段会覆盖原会话 6 项元数据；`SessionIDFromContext` 读旧键导致 `ssh_tools_mutating.go` 拿空 ID；外部白名单查显示限定名 `.has(toolName)`；`resolveWorkspace` 失败回退 `s.defaultWS` | 新增非破坏 `POST /api/sessions/identity`（`RegisterSessionIdentity`，`ON CONFLICT(id) DO UPDATE SET` 仅改身份列保留其余元数据）；桥接 `SessionIDFromContext` 至 `WorkspaceSessionIDFromContext`；外部 MCP 按注册时 `{ serverId, rawToolName }` 映射查 `${serverId}:${rawToolName}`；双租约入口与 `resolveWorkspace` Fail-Closed 严禁回退 `s.defaultWS`；临时只读子任务绝不改写父权限 |
| **`webfetch` 跨源重定向绕过源站授权、非默认端口冲突或测试域失真（R05）** | **高** | 仅校验初始 URL 而跟随重定向未再鉴权 Origin；`.example` 保留域名在进逐跳审批前即被 `webFetch.ts:33–50` 拦截 | 保持仅允许默认端口（`80`/`443`，拒 `:8443`）；`webFetch.ts` 重定向每一跳发出 HTTP 请求前强制校验公网 IP、防协议降级与 `authorizeRedirectHop` Origin 授权（拒绝时 Origin B 收 0 请求）；测试使用合法公网域 `a.example.com` / `b.example.com` 并保留 `.example` 独立前置拦截用例 |
| **Channel B 矛盾授权字段扩权、缺令牌绕过、矛盾载荷放行、旧视图迟到覆盖与 Main/Renderer 提前移卡（R06）** | **高** | 并存 `decision` 与 `allowAlways` 并在 Worker 做逻辑或合并，导致矛盾载荷将单次批准扩大为会话授权；`coworkManager.ts:1646` 转发即删、`useAppStore.ts:1712` 乐观移卡 | 全链路仅保留单一规范授权范围字段 `decision`，旧 `allowAlways` 仅在 Main IPC 边界单次兼容转换并硬拒任何矛盾组合（Worker 零 OR 合并且纵深拒绝旧字段）；按 `action` 严格区分判别联合与必填 `revision` + `confirmToken`，Main/Renderer 仅在权威 `approval.resolved` 移卡 |
| **并发同 Profile 子任务覆盖共享 `ModelRuntime` 租约与记账（R20）** | **高** | 共享 `ModelRuntime` 按 `navis:<profileId>` 覆写 `headers` 与 `credentials` | 每主会话与每子任务创建完全独立的 `ModelRuntime` + `NavisLeaseCredentialStore`（`createScopedLeaseModelManager`），结束即清空并吊销临时租约 |
| **子任务部分签发、轮换/备用租约漏回收与清理异常泄漏并发名额（R21）** | **高** | 多租约签发中途失败调用方拿不到已发令牌；轮换/备用模型租约未登记；`.catch(() => undefined)` 吞掉吊销失败 | Main 每签发即按 `taskScope` 登记并在部分失败时由签发方回滚；初始/轮换/备用模型令牌经 `revokeTaskScopeLeases` 统一吊销并对失败入队 `pendingLeaseRevocations` 可追踪重试；`releaseSlot()` 置于独立内层 `finally` 保证第 5 任务永不死锁 |
| **子任务模型失败（`stopReason: "error"`）、截断（`"length"`）或缺失最终助手消息误报完成（R22）** | **高** | 未限定允许成功的 `stopReason` 白名单，空正文 `"length"` 或缺失最终助手消息误返 `"done"`/`"Subagent completed."`；Pi `getLastAssistantText()` 跳过错误消息误读旧答复 | 仅对显式完成态 `{"stop","end_turn","toolUse"}` 且存在有效最终助手消息上报 `"done"`；`"length"` 空正文及缺失最终消息报 `"error"`，`"length"` 部分正文保留正文并标 `"truncated"`（`truncated: true`），同步至父工具结果与唯一 `subagent.done` |
| **子任务在鉴权等待期被取消后仍启动模型流或工具（R23 · 新增 P1）** | **高** | Pi `agent-session.js:2133–2143` 在鉴权等待期 `abort()` 不生效，L1530–1532 启动新运行时重置中止标志，仅凭最终 `stopped` 无法阻断中间执行 | 主子共享 `createAttemptCancellationGuard()`，在迟到 `preflightResult("started")`、模型流 `streamFn` 入口与工具执行 `tool_call` 三门控核查同一次尝试取消态，清理前等待实际运行退出，保证父取消与 `stop_task` 均 0 有效信号模型请求、0 工具执行与 0 泄漏 |
| **Windows 下 Pi `resolveToCwd` 破坏 VM `/sessions/...` 路径** | **高** | `paths.js` 调用 `node:path.resolve()` 会给 `/sessions/...` 加上 Windows 盘符 | `prepareArguments` 前置拦截真实 Windows 盘符/UNC 输入 + `VmOperations` 内 `normalizeVmOperationPath` 剥离盘符还原 POSIX 路径，配 100% 单元测试覆盖 |
| **Pi 子 Agent 误用 `noTools: "all"` 或空集/同名工具冒充绕过校验（R09）** | **高** | `noTools: "all"` 过滤 `customTools`；原断言遍历输入清单未核验实际注册定义且放行空集 | 改用 `noTools: "builtin"` + `ROLE_REQUIRED_TOOLS` 非空基准 + 逐一查询 `childSession.getToolDefinition(name)` 核验定义存在、`NAVIS_TOOL_ORIGIN` 与 `execute` 函数引用一致性，辅以 Local/VM 实测读取 |
| **Pi `navigateTree` 退回父节点/`null`、`regenerateTurn` 未调真实 `refreshContext()` 与 Fork 篡改源会话（R10）** | **高** | `resolveTreeNavigationTarget` 对用户节点返回 `parentId`；调用非 Pi 1.10.0 真实刷新方法导致进入 `prompt()` 时 `agent.state.messages` 残留旧分支 | 严格分离「查看分支（`resolveBranchDisplayLeaf`）」与「编辑历史消息」；`regenerateTurnWithRollback` 在切分支前与启动前失败回滚时直接调用 Pi 1.10.0 真实 `session.refreshContext()`（零伪方法）；`SessionManager.open` 固定文件名 + 隔离 Fork |
| **Follow-Up 延迟鉴权期间 Stop 后泄漏重复用户消息、恢复按钮卡死与重排越界锁定项（R11）** | **高** | 迟到中止后 Pi `agent-session.js:831–843` 仍向活跃分支追加用户消息致恢复变成 `[probe, probe]`；`queue.updated` 缺 `unwinding` 且 `finally` 未广播；队列重排可移动 `"starting"` 项 | 取消尝试事件隔离 + 保存 `preStartLeafId` 等退出后回滚泄漏用户节点并调 `session.refreshContext()`；`queue.updated` 透传 `unwinding`/`canResume` 且 `finally` 强制再广播；UI 与 Worker `reorderQueue` 双端锁定 `"starting"` 项；显式收尾 `handled` 与无启动正常返回 |
| **`pi-mcp` 30s 超时、外部覆写 `invocationId` 覆盖活跃等待器与媒体空块校验缺口（R07）** | **高** | 允许外部传入 `invocationId` 易碰撞覆盖活跃等待器；`validateCallToolResult` 放行 `data=""` 的媒体块 | `callNavisOpsMcpTool` 仅内部生成唯一 UUID `invocationId`（移除外部覆盖）；Go 对重复活跃 `claims.TaskScope + ":" + invocationId` 返 `ErrDuplicateInvocationID` 拒绝覆盖；`validateCallToolResult` 严格拒绝空 `data` 与空 `mimeType` 的 `image`/`audio` 块 |
| **Pi `GrepOperations` 忽略远程/沙箱，直跑本地 `rg`** | **高** | Pi 1.10.0 `grep` 工具源码固定调用本地 `rg` | 全模式用自定义 `grep` `ToolDefinition` 覆写 `execute()`，100% 经 `LocalOperations`（`safe_fs`+`hideGlobs`）或 `VmOperations`（`vmExec`+`fsguard`） |
| **中文上下文估算偏差导致过晚压缩或频繁溢出** | **中** | Pi 默认 `chars/4` 对 CJK 文本低估约 4-6 倍 | `navisCompactionExtension` 引入 CJK 感知估算器并在 70% 水位执行软裁剪，叠加 Pi 原生 `overflow` 捕获自动压缩重试作为最后防线 |
| **打包后 `photon_rs_bg.wasm` 或 `image-resize-worker.js` 在 ASAR 内加载失败** | **中** | CJS `fs.readFileSync` 与 `node:worker_threads` 在 Electron ASAR 路径映射上的历史坑 | `electron.vite.config.ts` 保持 Pi 外部化 + `electron-builder.yml` `asarUnpack` 精准解包 `photon-node` 与 `image-resize-worker.js` + Phase 0 打包 `.exe` 实测门禁 G0.2 |
| **审批挂起期间用户取消或关闭窗口导致 Promise / 锁泄漏** | **中** | `tool_call` 异步挂起等待 `ApprovalWaiter` | `ApprovalWaiter` 严格绑定 `ctx.signal`（`AbortSignal`）与 `session.dispose()` 清理，中断时立即 reject/cancel 并发射 `approval.resolved(cancelled)` 清理 `pendingApprovals` |
| **第三方外部 MCP 工具崩溃影响 Pi Worker 稳定性** | **中** | 外部 Stdio MCP 质量参差不齐 | 保留独立 `mcpRuntimeWorker` Utility Process + Rust Job Object 进程隔离，绝不将第三方 Stdio 子进程直接放进 `agentRuntimeWorker` |
| **Pi `1.10.0` 上游传递依赖体积增量（含 Codemode/QuickJS · R08）** | **低** | `@earendil-works/pi-ai` 含多云 SDK，`pi-coding-agent@1.10.0` 含传递依赖 `pi-codemode@1.10.0`（~0.53 MiB）+ `quickjs-wasi@3.6.2`（~1.45 MiB） | 保留 3A 逻辑禁用且不 Fork Pi，精确限定 `asarUnpack` 避免解包 `quickjs.wasm`，在 Phase 0 对比移除 6 个 `@ai-sdk/*` 包后的净体积增量并归档 |
| **平滑灰度、ADR 前置治理与快速回滚（R18）** | **低** | 大规模内核切换可能暴露长尾兼容问题或与既有编码规范脱节 | Phase 0 收尾即批准 `ADR-0004` 并同步 `CODING_STANDARDS.md`；Phase 1 保留短期特性开关 `NAVIS_AGENT_ENGINE=pi\|legacy` 及完整未删的 `agent-messages.jsonl.migrated` 以确保可控撤回，Phase 3 终验归档并清理旧代码 |

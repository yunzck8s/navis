---
status: accepted
date: 2026-12-17
supersedes: ADR-0002 (Worker runtime) & ADR-0003 (partial — Worker AI SDK v7; strictly retains ADR-0003 Renderer @ai-sdk/react + ai-elements + Streamdown 2.x boundary)
---

# ADR-0004: Worker AI 运行时全面迁移至嵌入式 Pi 1.10.0，保留 Renderer `@ai-sdk/react` 边界与零退化安全护栏

> _替代 [ADR-0002](0002-vercel-ai-sdk-v6-core.md)（Worker AI 运行时部分）并局部修订 [ADR-0003](0003-vercel-ai-sdk-v7-and-chat-ui.md)（仅替代 Worker 侧 Vercel AI SDK v7 运行时）；**严格保留 ADR-0003 中 Renderer 侧 `@ai-sdk/react` + `ai` + `shadcn/ui` + `ai-elements` + Streamdown 2.x 受控 UI 边界**，完整继承 ADR-0001 / ADR-0002 的 Electron 6 项 Fuses、Rust `@navis/native`、Go `ops-daemon` 与开源 4 盘 Micro-VM 双沙箱、零真实凭据直达 Worker/VM 及三通道无重复 HITL 护栏。_

## 背景与动机

在 ADR-0002 / ADR-0003 将 AI 内核迁入宿主机 Electron Utility Process 后，位于 `apps/desktop/src/workers/agent/` 的自研编排层（16 个模块，共 **7,113 LOC**）已随 Cowork、K8s 与 SSH 三工作台演进暴露出结构性维护债：

1. **与 Vercel AI SDK v7 实验内部深度耦合**：`sessionRunner.ts`（1,120 LOC）与 `approvalGate.ts`（435 LOC）必须手写流式恢复状态机、依赖 `experimental_createSteering()` 补丁排队，并在 HITL 审批恢复时手改历史 assistant 消息的 `tool-call.input`、维护 `resumingApprovedToolCallIds` 集合以绕开 SDK 重入校验陷阱。
2. **原生树持久化、渐进式技能与扩展钩子缺失**：模型消息线性写入 `agent-messages.jsonl`，编辑重发与重新生成依赖整文件覆写（`rewriteMessages`），分支状态仅存于 Renderer 内存 `branchStore`（重启即失）；`skillLoader.ts` 将已启用 `SKILL.md` 硬截断至 1,200 字符塞入 System Prompt，既浪费上下文又丢失 `references/`、`scripts/`；缺少标准化的内联扩展生命周期与钩子（`tool_call`、`context`、`session_before_compact`）。
3. **只读定时任务与多任务隔离边界承压**：旧实现依赖外层 `permissionMode` 软约束，缺少与 Go `ops-daemon` 策略层联动的不可变只读身份与每任务独立模型运行时隔离。

经对 20+ 开源 AI Agent Harness 进行一手源码、许可、沙箱可插拔性与桌面端嵌入式适配度核验后，决定选定 MIT 许可、纯 TypeScript 进程内嵌入式内核 **`@earendil-works/pi-*@1.10.0`**（`pi-coding-agent`、`pi-agent-core`、`pi-ai`、`pi-mcp`）作为 Navis Worker 侧新一代 AI 执行运行时。

## 架构决策

### 1. Pi 1.10.0 进程内嵌入式内核 + 明确保留 Renderer `@ai-sdk/react` 边界

- **Worker 侧迁至 `@earendil-works/pi-*@1.10.0`**：
  - 继续运行在独立隔离的宿主机 Electron Utility Process（`utilityProcess.fork()`，`serviceName: "navis-agent-runtime"`），直接嵌入 `@earendil-works/pi-coding-agent@1.10.0`、`@earendil-works/pi-agent-core@1.10.0`、`@earendil-works/pi-ai@1.10.0`、`@earendil-works/pi-mcp@1.10.0`（MIT），配套 `typebox@^1.1.0`（自定义 `ToolDefinition` Schema 与 Channel B 改参校验）及 `pdfjs-dist@^5.x`（纯 JS/WASM 本地 PDF 阅读与光栅化管线，零外部原生二进制）。
  - 通过 Pi 可插拔 `Read/Write/Edit/Bash/Ls/FindOperations` 完整承接既有 `LocalOperations`（Rust `safe_fs` + Job Object + `hideGlobs`）与 `VmOperations`（`vmproto` → `guestd` → `fsguard`），保留四原生协议直通（`anthropic-messages` / `openai-responses` / `openai-completions` / `google-generative-ai`）与跨协议虚拟路由。
  - **严格模块导入边界**：`apps/desktop/src/main/` 与 `apps/desktop/src/workers/pi/` **严禁导入 `ai` 或 `@ai-sdk/*`**（旧 `apps/desktop/src/workers/agent/` 在过渡期保持冻结直至 Phase 4 彻底删除）。
- **明确保留 Renderer `@ai-sdk/react` 边界（继承 ADR-0003）**：
  - 经核验 `@ai-sdk/react@^4.0.203` 直接依赖 `ai@^7.1.7`。`apps/desktop/src/renderer/` 继续保留 `@ai-sdk/react`（`Chat` / `useChat`）、`ai` 浏览器安全 UI 类型（`UIMessage` / `UIMessageChunk` / `ChatTransport`）、`shadcn/ui`、`ai-elements` 与 `streamdown@2.x`，完全通过既有 18 种 + 增量 7 种 `CoworkEvent`（`tool.delta`、`skill.activated`、`approval.updated`、`approval.resolved`、`queue.updated`、`session.tree.updated`、`compaction.status`）及 `ElectronIpcChatTransport` 解耦，实现前端对话与三工作区 UI **零重写**。
  - 继续严禁 `apps/desktop/src/renderer/` 导入任何模型提供商 SDK、服务端生成函数（`streamText`/`generateText` 等）或直连外部 LLM / 接触凭据。

### 2. 已锁定工程决策（1B / 2A / 3A·R08 / R01）

1. **决策 `1B` — 5 套离线可变字体打包**：正式纳入 `@fontsource-variable/{geist,jetbrains-mono,newsreader,atkinson-hyperlegible-next}`（`^5.3.1`）与 `@fontsource-variable/noto-sans-sc@^5.3.2`（总计 ~6.7 MB 解包），以 `'Noto Sans SC Variable'` 承接主力中文、彻底消除 Windows `Microsoft YaHei` 回退，并以 R17 三段式离线门禁验证资产完整性、首屏真实字形与断网 `document.fonts.load(...)`。
2. **决策 `2A` — Phase 0–1 双轨并行**：Phase 0 与 Phase 1 并行推进 Track A（Go 安全前置 + Pi 运行时 + IPC 契约）与 Track B（视觉设计系统 / 离线字体 / 壳层 / 动效 / Sonner）；IPC 契约冻结与本 ADR 批准置于 Phase 0 隔离实证全绿之后、Phase 1 正式切换 Worker 之前，并于 Phase 2 汇合联调。
3. **决策 `3A / R08` — Phase 0–3 逻辑禁用 Codemode、不 Fork Pi、精确控制 ASAR 解包**：
   - Phase 0–3 在 `apps/desktop/package.json` **不直接声明** `@earendil-works/pi-codemode` 或 `quickjs-wasi`，运行时通过 `disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"]` 逻辑禁用 Codemode 且不向模型暴露任何 Codemode 工具；
   - 不 Fork Pi、不强行剥离上游依赖，如实登记 `@earendil-works/pi-coding-agent@1.10.0` 的生产传递依赖 `@earendil-works/pi-codemode@1.10.0`（~551 KB 解包）与 `quickjs-wasi@3.6.2`（~1.52 MB 解包，合计 ~2.08 MB 解包 / 压缩进 `app.asar` ~0.7 MB）；
   - `apps/desktop/electron-builder.yml` 锁定 **`asar: { smartUnpack: false }`** 并移除宽泛 `**/*.wasm` 通配，仅精确解包 `.node`、`@navis/native`、`@silvia-odwyer/photon-node` 与 `image-resize-worker.js`，确保 `app.asar.unpacked` 零 `quickjs.wasm`；
   - 待 Phase 4 基于 33+ Ops MCP 真实多步会话完成收益与安全评估后，再决定是否交付只读 Codemode 实验开关。
4. **决策 `R01` — VM 8 MiB 读截断直接拒写，保持 `guestd` 不变**：补齐 `HostToolBridge.vmFsRead` 返回类型 `isDir`/`mtimeMs`；当 `VmOperations.editOps.readFile` 遇 `guestd` `maxFSReadBytes = 8 MiB` 截断（`truncated === true`）时，**立即抛出 `VmTruncatedEditError` 拒绝写回**（0 次 `vmFsWrite` 调用、彻底消除 `O_TRUNC` 尾部丢数风险），保持 `services/guestd` 零改动。

### 3. 零退化安全不变量（R01–R23 全量固化）

所有既有安全边界与五轮外部评审确立的硬不变量作为持续 CI 门禁固化如下：

- **Electron 6 项 Fuses 与零 `jiti` 内联扩展**：继续全锁 6 项生产 Fuses（`RunAsNode=false`、`EnableCookieEncryption=true`、`EnableNodeOptionsEnvironmentVariable=false`、`EnableNodeCliInspectArguments=false`、`EnableEmbeddedAsarIntegrityValidation=true`、`OnlyLoadAppFromAsar=true`，`npm run check:fuses` 门禁）；全部 Navis Pi 扩展通过 `DefaultResourceLoader({ noExtensions: true, extensionFactories })` 静态内联加载，运行时零 `jiti` 动态转译。
- **R19（P0 审批扩展 Fail-Closed 启动与重载守卫）**：主会话、子 Agent 与任意 `session.reload()` 路径必须校验 `extensionsResult.errors` 为空、具名内联扩展 `<inline:navis-approval>` 代次哨兵（`ApprovalExtensionHandle`）有效且 `session.extensionRunner.hasHandlers("tool_call") === true`；任一条件不满足即立即 `session.dispose()`、释放全部租约/MCP/并发名额并抛出 `ApprovalExtensionInitError`（0 模型回合、0 写/Shell 执行）。
- **R02（Go 查缓存前 PROD 分类、查元失败禁用自动授权与靶域隔离）**：Go `policy/gate.go` 在查缓存前先依据可信集群/主机元数据（`isProdK8sCluster` / `IsProdSSHHost`）完成 PROD 判定，**环境元信息查询失败时按 Fail-Closed 禁用自动授权（`allow_always`）**；缓存键隔离为 **`session:target:tool`**（`workspaceSessionID:k8s:<clusterId>|ssh:<hostId>:toolName`），PROD 与未核实环境禁读禁写 `allow_always` 且服务端 `Decide()` 硬拒 `allow_always`（HTTP 400 `ErrAllowAlwaysDisallowed`）。
- **R03（非破坏身份登记、双租约 `LeaseClaims`、零 `defaultWS` 回退与外部只读 MCP 映射）**：Main 签发 `/api/leases` 或 `/api/mcp-leases` 前必须先经非破坏性 **`POST /api/sessions/identity`（`RegisterSessionIdentity`）** 登记根会话 `{ workspaceSessionId, workspaceDir, readOnly }`（仅更新身份列，保留标题/模型/权限/状态/挂载等既有元数据）；双租约入口统一校验并签发可信 `LeaseClaims { WorkspaceSessionID, TaskScope, ReadOnly }`（无密本地模型访问 `/mcp` 亦必须经 `/api/mcp-leases` 取得真实令牌，严禁传模型哨兵给 `/mcp`；`X-Navis-Session-Id` 失配返 `403`）；Go 桥接 **`SessionIDFromContext(ctx)`** 直读可信根 ID，`isRootSessionReadOnly` 与 `resolveWorkspace` 对缺记录/空目录/Store 报错一律 **Fail-Closed 拒绝、零 `defaultWS` 回退**；只读会话（含只读 Cron 与只读子 Agent）风险升级由 Go `ApprovalGate` 硬拒（`ErrReadOnlySessionBlocked`，零执行零弹窗）且子任务绝不改写父权限；外部只读 MCP 白名单严格按注册期稳定 **`(serverId, rawToolName)`** 映射键 `${serverId}:${rawToolName}` 校验。
- **R04（Main 最小白名单 Worker `env` 剥离含凭据代理 URL）**：Main 调用 `utilityProcess.fork()` 启动 `agentRuntimeWorker` 时通过 `buildMinimalAgentWorkerEnv()` + `sanitizeCredentialFreeProxyUrl()` 构建最小白名单环境，零宿主 LLM 凭据继承，跨大小写变体剥离含 `username`/`password`/`@`/query 或不可解析认证段的代理 URL（带认证代理由宿主层独占处理），合并 `NO_PROXY=127.0.0.1,localhost,::1`，本地 Shell 子进程二次过滤。
- **R05（`webfetch` 默认端口 `80`/`443` 与逐跳重定向授权）**：`toolRiskPolicy.ts` 统一 `normalizePolicyToolName()`；`webFetch.ts` 坚持**仅默认端口 `80`/`443`**（硬拒 `:8443` 等非默认端口）与无凭据 SSRF/DNS-rebinding 校验，并在每一跳重定向发出 HTTP 请求前执行 `authorizeRedirectHop` 跨源 Origin 授权（拒绝时目标 Origin 收到严格 0 次请求）。
- **R06（Channel B 判别联合、单一规范字段 `decision` 与必填 `revision`/`confirmToken`）**：由 Main 与 Worker 共享单一校验模块 `apps/desktop/src/shared/channelBApprovalValidation.ts` 实施按 `action`（`approve` / `reconfirm` / `edit_and_approve` / `reject`）严格区分的判别联合与单一规范字段 `decision`（兼容旧 `allowAlways` 仅在 Main IPC 边界单次转换并剥离，矛盾输入直接报 `validation_error` 拒收、Worker 零 OR 合并），强制要求 `revision` 与 `confirmToken`；Channel B 经 `approval.updated` 原位刷新校验错误或升险二次确认，Main/Renderer 禁乐观移卡，仅在 Worker 权威 `approval.resolved` 后移卡；Channel A/C 双端硬拒 `updatedInput`。
- **R07（内部唯一 UUID `invocationId`、Go SQLite CAS 决胜与取消传播）**：`pi-mcp` 锁定 `protocol: "2026-07-28"`（360s 超时、`openGetStream: false`），每次执行仅内部生成不可覆写的唯一 UUID `invocationId` 经 `_meta.navisInvocationId` 透传并严格校验非空 `CallToolResult` 块；Go 端启用 **`PropagateRequestCancellation: true`**、`pendingByInvocation[TaskScope:invocationId]` 拒绝重复活跃键（`ErrDuplicateInvocationID`）与兜底取消端点 `POST /api/approvals/cancel-by-invocation`，审批收敛前先经 **Go SQLite 原子 CAS 决胜（`won && err == nil`）** 才允许写缓存、放行执行或广播四终态 `approval.decided`（`approved | rejected | cancelled | timed_out`）。
- **R09 / R10 / R11 / R12 / R13 / R15 / R16 / R17（原语与体验不变量）**：子 Agent `noTools: "builtin"` + `getToolDefinition` 注册核验（R09）；固定路径 `pi-session.jsonl` + 查看/编辑分支分离 + `regenerateTurnWithRollback` 直调真实 `session.refreshContext()` + 隔离 Fork（R10）；单一 `NavisQueueCoordinator` 预启动 `starting` 态 + 按 `entryId` 回滚泄漏用户节点至 `preStartLeafId` + `unwinding`/`canResume` 广播 + 末轮 `stopReason="error"` 判失败并暂停队列（R11）；以及无具名容器 `id` 的单一 `<NavisToaster />`（R12）、Keep-Alive 集中式审批快捷键仲裁（R13）、`:root:where(...)` 双门控降透（R15）、实底白字按钮 ≥ `4.87:1` 渲染态 RGB 对比度（R16）与五字体三段式离线门禁（R17）。
- **R20（每任务独立 `ModelRuntime`）**：每个主会话与每个子任务均持有完全隔离的 `ModelRuntime` + `InMemoryCredentialStore`，杜绝同 Profile 并发任务租约轮换、请求头或 Go `token_usage` 账本串扰。
- **R21（签发方回滚、追踪重试与隔离名额释放）**：Main 按 `taskScope` 登记租约并在多步部分失败时由签发方立即回滚；初始/轮换/备用令牌统一按 `taskScope` 追踪回收，失败入队 `pendingLeaseRevocations` 可追踪重试（禁静默吞错）；子任务并发名额释放置于独立内层 `finally` 不受其他清理异常阻断。
- **R22（子任务 `stopReason` 白名单与 `truncated`/`error` 终态）**：明示干净成功 `stopReason` 白名单（`stop` / `end_turn` / `toolUse`）且要求存在本轮有效最终助手消息；`stopReason === "length"` 含部分正文返 `status: "truncated"` 保留正文；空 `length` 或缺最终助手消息一律返可诊断 `status: "error"`，绝不误报 `"done"` 或复用旧答复。
- **R23（主子任务共用尝试取消守卫）**：主会话与子任务共用 `createAttemptCancellationGuard()` + `installStreamCancellationGuard()`（基于真实 `session.modelRuntime.streamSimple` / `session.agent.streamFunction` 拦截模型流，保持 Pi `runtimeStreamFunctions` WeakMap 身份完整），在迟到启动、模型流入口与工具执行三入口拦截中止（使用 `new DOMException(reason, "AbortError")` 或无参 `abort()`，清理父信号监听防泄漏），且 `finally` 等待运行实际退出后再 `dispose()` 释放资源。

### 4. 渐进切换、旧引擎回退触发条件、非破坏迁移与撤回策略（R14 / R18）

- **过渡期双引擎特性开关**：Phase 1–3 在 Worker 入口保留过渡期环境变量开关 **`NAVIS_AGENT_ENGINE=pi|legacy`**。在 Phase 1 全部门禁通过后默认切为 `pi`；旧 `apps/desktop/src/workers/agent/` 在过渡期保持冻结、不叠加新功能。遇严重回归或生产事故时，可即时切回 `NAVIS_AGENT_ENGINE=legacy`，无需回滚 SQLite 数据库或删除任何会话文件。
- **旧引擎回退触发条件**（触发任一条件即切回 `legacy` 并阻断发布）：
  1. **(a) 安全或审批护栏回归**：R19 审批扩展启动/重载异常，或任一安全不变量（R01–R07 / R19–R23）出现逃逸、越权或重复执行回归；
  2. **(b) 主路径不可恢复阻塞**：四协议原生直通、流式输出中断、回合边界错乱或 HITL 审批死锁导致核心工作流不可恢复阻塞；
  3. **(c) 历史会话迁移数据损坏**：老会话迁移出现消息丢失、审批对账异常或重启后无法续聊。
- **非破坏会话迁移与无损撤回（R14）**：
  - 既有 `<workspaceDir>/agent-messages.jsonl` 与 `<workspaceDir>/transcript.jsonl` 原文件**只读保留、绝不删除或就地覆写**（同时保证 `transcriptSearchWorker` 全文检索 100% 兼容）；
  - 首次以 Pi 打开历史会话时生成独立 `<workspaceDir>/pi-session.jsonl`，由 `legacySessionMigration.ts` 按 `approvalId` + `toolCallId` 精确对账四类历史审批：① 拒绝缺结果（完整保留拒绝原因）；② 已批准缺结果（显式标记为「**执行结果未知，禁止自动重试**」，绝不自动重执行）；③ 已有工具结果（原样保留不重复）；④ 崩溃未决审批（安全收口不自动放行），确保双重启零重复写与零自动重执行；
  - 若需撤回至旧引擎，只需切回 `NAVIS_AGENT_ENGINE=legacy` 即可继续读取未改动的原 `agent-messages.jsonl`。
- **Phase 4 收口与终验归档**：待 Pi 稳定运行并通过全量终验门禁后，删除 `apps/desktop/src/workers/agent/`、清理 `NAVIS_AGENT_ENGINE` 开关、从 `apps/desktop/package.json` 移除 6 个服务端 `@ai-sdk/*` 包（`@ai-sdk/anthropic`、`@ai-sdk/openai`、`@ai-sdk/openai-compatible`、`@ai-sdk/google`、`@ai-sdk/mcp`、`@ai-sdk/provider`），将 `npm run check` 静态边界门禁升级覆盖整个 `apps/desktop/src/main/` 与 `apps/desktop/src/workers/`，并在本 ADR 末尾归档终验结论及 `ADR-0004` / `CODING_STANDARDS.md` / `apps/desktop/package.json` / `scripts/run-check.mjs` 四方一致性核对结果。

## 考虑过的备选方案

经对 20+ 开源 AI Agent Harness 的源码与架构评估，以下主要候选方案因与 Navis 桌面安全沙箱及多协议定位不匹配而被淘汰：

- **OpenCode**：围绕自有独立 Server/TUI、Bun 生态与内置配置/工具循环构建，难以作为轻量 TypeScript 库零侵入嵌入 Electron Utility Process，与 Navis 既有的 Go `ops-daemon` 零凭据 Lease 网关、Local/VM 双沙箱及三通道 HITL 存在重度架构冲突。
- **LangChain Deep Agents JS**：深层绑定 LangChain / LangGraph 图状态机与 Checkpointer 生态，抽象层级厚、依赖耦合重，在 Electron Fuses/ASAR 打包可控性、精细 `Operations` 双沙箱替换、版本化 Channel B 审批与原生 JSONL 树分支上远不如 Pi 直接透明。
- **Mastra Core**：面向服务端 Web 应用与通用工作流编排（Workflow / Memory / RAG），缺少桌面编码 Agent 核心原语（JSONL 树持久化、渐进式 `SKILL.md`、`AGENTS.md` 发现、可插拔文件/Shell `Operations`）。
- **Goose（Block）**：Rust 主体独立 Agent 与 MCP 运行时，接入 Electron 需额外维护常驻跨语言服务与双套状态/工具编排，与 Navis 现有 TypeScript Utility Process 编排层及 Go `ops-daemon` 策略网关功能重叠且集成摩擦高。
- **Docker Agent**：强依赖本地 Docker Daemon 与容器运行时，与 Navis 自研开源 4 盘 Linux Micro-VM（HCS/VZ + `fsguard`）及无虚拟化/无 Docker 环境下的本机 `safe_fs` 降级路线相悖。
- **Claude Agent SDK + Codex 双引擎**：实质回归 ADR-0002 已淘汰的外部双黑盒 CLI/SDK 轨道，受限于厂商进程边界无法实现真正的跨供应商主/子 Agent 路由，且需同时维护两套异构协议、审批隧道与国产/自建模型兼容翻译层。
- **Kimi Code v2**：Python 栈终端编码 Agent，随桌面端分发 Python 运行时会带来显著包体膨胀、冷启动开销与跨进程协议桥接债（延续 ADR-0001 拒绝打包 Python 运行时的原则），亦无法直接复用 Navis TypeScript 类型契约与进程内对象。

## 影响与后续约束

- **总实施计划与架构规范**：完整分阶段任务、门禁与接口细节见 [2026-12-17-pi-harness-and-design-system.md](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md) 与 [2026-12-17-pi-runtime-replacement.md](../design/2026-12-17-pi-runtime-replacement.md)。
- **编码标准与静态边界门禁**：[CODING_STANDARDS.md](../../CODING_STANDARDS.md) 同步确立 Pi 1.10.0 运行时、Renderer `@ai-sdk/react` 保留边界、R08 打包纪律、R19 Fail-Closed 守卫与 R06 共享校验器规则；Phase 0–3 严禁 `apps/desktop/src/main/` 与 `apps/desktop/src/workers/pi/` 导入 `ai` 或 `@ai-sdk/*`，Phase 4 清理旧内核后升级 `npm run check` 静态扫描覆盖整个 `src/main/` 与 `src/workers/`。
- **打包与 Go Sidecar 同步**：`apps/desktop/electron-builder.yml` 须保持 `asar: { smartUnpack: false }`、精确 `asarUnpack` 与 6 项 Fuses 全锁（`npm run check:fuses`）；任何 `services/ops-daemon` 或 `services/pkg/vmproto` 变更仍须运行 `npm run build:go` 刷新 `services/bin/navis-ops-daemon(.exe)`。

## 终验归档（Phase 4 补记 · 2026-12-17）

### 1. Phase 0–4 收口与终验结论

- **旧内核彻底清理与无条件切换（`4.1`）**：已彻底删除 `apps/desktop/src/workers/agent/` 全部 16 个遗留模块（原 7,113 LOC）、移除 `agentRuntimeWorker.ts` / `coworkManager.ts` / `workerEnv.ts` 中的过渡期 `NAVIS_AGENT_ENGINE` 双引擎开关，删除遗留 `agentSessionRunner.test.ts` 与 `providerFactory.test.ts`，并将 `webFetch` / `vmKubectl` / `mcpModelOutput` / `toolRiskPolicy` / `executionBackend` 单元测试全面迁至 `apps/desktop/src/workers/pi/`；从 `apps/desktop/package.json` 移除 6 个服务端 `@ai-sdk/*` 依赖（`@ai-sdk/anthropic`、`@ai-sdk/openai`、`@ai-sdk/openai-compatible`、`@ai-sdk/google`、`@ai-sdk/mcp` 与开发依赖 `@ai-sdk/provider`），并明确保留 Renderer 专用 `@ai-sdk/react@^4.0.203` 与 `ai@^7.1.7`。
- **静态边界与设计系统自动化门禁（`npm run check:guards`）**：新增 `scripts/check-pi-and-design-guards.mjs` 并接入 `scripts/run-check.mjs`，在每次 `npm run check` 中确定性校验：
  1. `apps/desktop/src/workers/agent/` 不存在且 `apps/desktop/src/` 零 `NAVIS_AGENT_ENGINE` 残留；
  2. `apps/desktop/src/main/` 与 `apps/desktop/src/workers/` 零 `ai` / `@ai-sdk/*` 导入；Renderer 零服务端 `@ai-sdk/*` 提供商导入；
  3. `apps/desktop/package.json` 保留 `@ai-sdk/react` + `ai`、锁定 4 个 Pi `1.10.0` 核心包，零直接声明 6 个已移除服务端 `@ai-sdk/*` 包、零直接声明 `@earendil-works/pi-codemode` / `quickjs-wasi`；
  4. Renderer 全量 246 个文件零 `--claude` / `--codex-purple` / `ClaudeStarburst` / `useToastStore` / `ToastViewport` / `id="navis-main-toaster"` / `data-transparency="opaque"` / `transition-all`，`ApprovalCard.tsx` 零 `window` `keydown` 监听与 `isPrimary`，所有 `visualDuration` 弹簧配置均配对 `bounce`，K8s 工作区（43 文件）零 `backdrop-filter` / `backdrop-blur`。
- **全量自动化门禁与 Windows 实机打包 `.exe` 终验**：
  - `npm run check`（9/9 门禁：`lint`、`typecheck`、`test`、`check:skills`、`check:fuses`、`check:guards`、`vet:go`、`test:go`、`check:go-fresh`）：全部 **exit `0`**（Biome 0 错，TypeScript node & web 0 错，Vitest **86 文件 / 542 测试全通**〔`@navis/ipc-contract` 2/15 + `@navis/desktop` 84/527〕，Go 5 模块 `vet` & 29/29 被测包全通，`services/bin/navis-ops-daemon.exe` 新鲜）；
  - **Windows 6 项 Fuses 全锁实机打包冒烟**（`electron-vite build` + `electron-builder --win --dir` + `release/0.2.0/win-unpacked/Navis Cowork.exe --navis-phase0-smoke`，Electron `45.7.0` / Chromium `156.0.8078.129` / win32 x64）：`exit 0`、`"passed": true` —— `@electron/fuses` `getCurrentFuseWire` 二进制实核 6 项生产安全熔丝全锁；`app.asar` **`523.34 MiB`**（较 Phase 0 基线 `531.57 MiB` 净减 **`8.23 MiB`**，Worker 入口 `out/main/workers/agentRuntimeWorker.js` `331.90 kB`）；`app.asar.unpacked` **27 文件 / `29.54 MiB`**（**`0` 份 `quickjs*`/`codemode*`**）；`checkA_piAsarRuntime`（368ms，ASAR 内 `createAgentSession()` 零扩展/零 `jiti`/零 Codemode 错误 + 解包 Photon WASM `resizeImage` `3200×800→2000×500`）、`checkB_offlineFonts`（断网 0 错误、5 套 `@fontsource-variable/*` 全 `loaded`、零 `Microsoft YaHei` 主力回退）、`checkC_chromiumR16R15`（R16 实测 16/16 全 ≥ `4.8:1` 最低 `4.894:1`；R15 16/16 级联降透全通）与 `checkD_launchHealth`（`opsDaemonHealthz: ok`、0 异常/0 崩溃）全部 PASS。
  - **诚实环境边界声明**：本轮在 Windows 11 x64 宿主机完成全量自动化门禁与 `--win --dir` 6 项 Fuses 实机打包 `.exe` 冒烟；macOS 原生 `Vibrancy` / `trafficLightPosition` 硬件视觉检查、macOS `.dmg` 打包与 Windows NSIS/APPX 安装器封装未在本 Windows 宿主机执行，保留为对应发布环境人工复核项。

### 2. 决策 3A / R08 Phase 4 Codemode 评估结论

- **评审结论：GA 阶段维持 Codemode 逻辑关闭**（`disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"]`，模型工具面零暴露）。
- **核心依据**：
  1. 当前 `mcpModelOutput.ts` 已对 33+ `ops-daemon /mcp` 工具实施 6 级 Token 预算与分页裁切（`list_clusters` 1000、`v1/nodes` 2000、`events` 3000、`v1/pods` 4000、`pod_logs` 6000、外部工具 8000），配合 Pi 原生 70% 软修剪 + 82% 结构化摘要压缩，已满足高密 K8s/SSH 多步运维上下文预算；
  2. 维持关闭可彻底规避在 `app.asar.unpacked` 解包 `quickjs-wasi` / `quickjs.wasm`、`SharedArrayBuffer` 跨线程硬中断安全边界及二次沙箱逃逸面；
  3. 打包实测确认：`apps/desktop/package.json` 零直接声明 `@earendil-works/pi-codemode` / `quickjs-wasi`，`apps/desktop/electron-builder.yml` 锁定 `asar: { smartUnpack: false }`，`app.asar.unpacked` 中 `quickjs*` 与 `codemode*` 数量严格为 **`0`**（总解包仅 27 文件 / `29.54 MiB`），`app.asar` 因移除 6 个服务端 `@ai-sdk/*` 与遗留内核反降 `8.23 MiB` 至 `523.34 MiB`。后续仅在出现明确多步批量编排瓶颈且完成只读沙箱安全专项评审后，再另案评估是否引入受控实验开关。

### 3. 四方治理一致性核对（R18 — `check:guards` 自动化断言通过）

| 治理制品 | 核对内容 | 一致性状态 |
| :--- | :--- | :--- |
| **`docs/adr/0004-pi-agent-runtime.md`** | `status: accepted`；明确 Worker 独占 Pi 1.10.0、保留 Renderer `@ai-sdk/react` + `ai`、移除 6 个服务端 `@ai-sdk/*` 与 `workers/agent/`、GA 关闭 Codemode 并锁定 `smartUnpack: false` | ✅ 已对齐 |
| **`CODING_STANDARDS.md`** | 同步声明 Worker 独占 Pi 1.10.0、全量禁止 `src/main/` 与 `src/workers/` 导入 `ai`/`@ai-sdk/*`、保留 Renderer 边界、R08 打包纪律、R19/R06/R07 与 Renderer 设计系统静态守卫 | ✅ 已对齐 |
| **`apps/desktop/package.json` & `electron-builder.yml`** | 锁定 4 个 `@earendil-works/pi-*@1.10.0`、保留 `@ai-sdk/react` + `ai`、零 6 个服务端 `@ai-sdk/*`、零直接 `pi-codemode`/`quickjs-wasi`、`asar: { smartUnpack: false }` | ✅ 已对齐 |
| **`scripts/run-check.mjs` & `scripts/check-pi-and-design-guards.mjs`** | `npm run check` 自动串联 `check:fuses` + `check:guards` 校验上述全部边界与四方一致性，任一漂移立即红灯阻断 | ✅ 已对齐 |

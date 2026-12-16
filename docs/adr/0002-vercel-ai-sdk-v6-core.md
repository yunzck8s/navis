---
status: accepted
date: 2026-12-16
supersedes: ADR-0001 (partial — Decision #4: External CLI Harnesses & Track 1 Subscriptions)
---

# ADR-0002: 去除外部黑盒 CLI，全面迁移至 Electron Utility Process 内自控 Vercel AI SDK v6 多模型内核

> _局部修订 [ADR-0001](0001-electron-cowork-stack.md) 第 4 项决策（「不自研底层 LLM Agent 循环，直接驱动官方 `claude`/`codex` CLI 与三轨订阅认证」）；完整保留 ADR-0001 第 1、2、3、5、6 项架构决策（Electron 6 项 Fuses / Typed EIPC / Utility Process、Rust `@navis/native`、Go `ops-daemon`/`cowork-svc`/`guestd`/`fsguard` + Swift `navis-vm-darwin`、开源 4 盘 Micro-VM + 本机降级、原生毛玻璃与 AI-First 演进）。_

## 背景与动机

在完成 Phase 0-AI、K8s 与 SSH 运维工作台闭环后，依赖外部黑盒 CLI（`claude` 双向 `stream-json` 与 `codex app-server`）作为 AI 执行内核暴露出以下结构性瓶颈：

1. **安装门槛与外部黑盒脆弱性**：用户必须在本机或 VM 额外安装并维护特定版本的 `@anthropic-ai/claude-code` / `@openai/codex`；上游 CLI 协议字段、参数名或握手时序一旦变更即导致运行时回归。
2. **协议转换失真与维护膨胀**：为让国产模型（DeepSeek / Kimi / GLM / Qwen / MiniMax）与 OpenAI-Compatible 端点接入 `claude` CLI，`services/ops-daemon/internal/gateway/translate.go` 累积了 ~950 行 Anthropic ↔ OpenAI 双向 JSON/SSE 翻译垫片，仍难以完整保留各家原生推理（`reasoning_content`、`reasoning.encrypted_content`、Gemini `thoughtSignature`）与缓存语义。
3. **主/子 Agent 无法真正跨供应商路由**：受限于 `claude` CLI 单进程环境变量（`ANTHROPIC_DEFAULT_*_MODEL`），`AgentRoutingTab` 不得不拦截跨供应商子 Agent 路由（例如主 Agent 用 Claude/GPT，子 Agent `Explore` 用 DeepSeek/Gemini），产品能力被黑盒锁死。
4. **控制力受限**：上下文窗口自动/手动压缩、会话断点续聊（`transcript` 状态）、自定义工具审批与并发流控制都受限于外部 CLI 的黑盒实现。
5. **产品优先级变化**：用户已明确消费级官方 OAuth 订阅（Track 1 `claude /login` / `codex login`）不再是目标场景，核心诉求转向 **API Key / Coding Plan / 本地模型 / 外部兼容网关** 的可控多模型体验。

## 架构决策

### 1. AI 核心迁入宿主机 Electron Utility Process（`agentRuntimeWorker` + Vercel AI SDK v6）

- 新建独立隔离 Utility Process `apps/desktop/src/workers/agentRuntimeWorker.ts`（`serviceName: "navis-agent-runtime"`），彻底替代 `cliSpawnHostWorker.ts` 及 `claudeControlProtocol.ts` / `codexAppServerProtocol.ts`。
- 锁定 **Vercel AI SDK v6（`ai-v6` 分支线）**，严禁混装不兼容的 npm `latest`（v7）：
  - `ai@^6.0.348`、`@ai-sdk/anthropic@^3.0.148`、`@ai-sdk/openai@^3.0.149`、`@ai-sdk/openai-compatible@^2.0.96`、`@ai-sdk/google@^3.0.155`、`@ai-sdk/mcp@^1.0.110`，并将 `packages/ipc-contract` 与 `apps/desktop` 的 `zod` 统一升至 `^3.25.76`（满足 AI SDK v6 对 `zod/v4` 子路径的 peer 要求，同时 100% 兼容存量 Zod v3 Schema）。
- 核心回合循环封装 `streamText` + `stopWhen: stepCountIs(50)` + `prepareStep`（而非 `ToolLoopAgent`，因 `ToolLoopAgentSettings` 不暴露 `onError`/`onAbort`/`onChunk` 且 `agent.stream` 为异步包装），将 `fullStream` 精确映射为既有 15 种 `CoworkEvent`，使前端 `TurnStatus`、`narrationClassifier`、`ApprovalCard`、`SubagentTreeCard` 等核心对话 UI 零破坏复用。
- **渲染层隔离红线**：`apps/desktop/src/renderer/` 严禁 `import` `ai` 或 `@ai-sdk/*`。

### 2. 双轨统一模型与四协议原生直通（零真实 API Key 进 Worker 或 Micro-VM）

- 取消 Track 1（消费级官方 CLI 订阅），模型配置收敛为 **双轨（`api-key` / `external-gateway`）× 四原生协议（`anthropic` / `openai-responses` / `openai-chat` / `google`）**。
- **零凭据硬不变量**：真实 API Key 仍仅存于宿主机 `ops-daemon`（及 Main 的 DPAPI/Keychain 加密库），**绝不注入 `agentRuntimeWorker` 或 Linux Micro-VM**。
  - Main 为每个 `(sessionId, profileId)` 向 `ops-daemon` 申请 256-bit 短效 Lease Token（`POST /api/leases`），支持跨供应商子 Agent 按需追加独立 Lease，并在会话停止/删除时全部吊销。
  - `ops-daemon/internal/gateway` 删除 ~950 行 Anthropic ↔ OpenAI 双向翻译垫片，保留四协议原生直通、路径版本段去重（`/v1`/`/v1beta`/`/v1alpha`/自定义 `/v4`）、`x-goog-api-key` 鉴权头替换、零总体流超时（`Client.Timeout = 0` + `ResponseHeaderTimeout = 2m`）、以及四协议精准 SSE/JSON 用量与缓存 Token 记账（写入 SQLite `token_usage`）。仅保留 ~105 行国产 Anthropic 兼容上游的 `sanitizeAnthropicRequestForCompatibleUpstream` 防御性工具 Schema 补齐。
  - 同协议 Fallback 留在 `ops-daemon`；跨协议 Fallback 与重试由上层 AI SDK v6 内核编排。

### 3. 三层统一工具体系与安全护栏零退化

1. **层一：内置文件/Shell/编排工具**（规范工具名 `Read` / `Write` / `Edit` / `Glob` / `Grep` / `Bash` / `ask_user` / `Task` / `stop_task`）：
   - **安全风险策略**：从 `claudeControlProtocol.ts` 完整抽离 ~610 行只读 Shell 词法分析器与敏感路径检测逻辑为引擎无关的 `toolRiskPolicy.ts`，继续严格执行 `ask` / `auto` / `bypass` 三档权限。
   - **Local 模式（`LocalExecutionBackend`）**：所有文件读写经 `SessionPathTranslator` + Rust `@navis/native` `safe_fs`（防 `..` 与符号链接/重解析点逃逸）+ `hideGlobs` 过滤；所有 Shell 进程剥离宿主环境 LLM 凭据并绑定 Windows Job Object（`KILL_ON_JOB_CLOSE`）防进程树泄漏。
   - **VM 模式（`VmExecutionBackend`）**：AI SDK v6 仍在宿主机 Utility Process 运行，但全部文件读写与 Shell 命令经 Main 单例 `VmClient` → `vmproto`（新增 `exec` / `fsRead` / `fsWrite` + 复用 `spawn` / `writeStdin` / `kill`）→ `navis-guestd` 在 Linux Micro-VM 的 `/sessions/<id>/` 内执行；`guestd` 硬拒绝 `/run/navis/9p` 与 `/mnt/host` 原始后端路径，**确保 100% 经过 `navis-fsguard` FUSE（`ro` / `rw` 禁删 / `rwd` / `hidefs`）保护**，遇到 `EACCES` 时沿用既有 `fs_delete_blocked` → `upgrade_rwd` 审批流，绝不回落宿主盘直写。
2. **层二：进程内 Cowork 宿主工具**（`cowork` / `scheduled-tasks` / `skills`）：
   - 复用 `apps/desktop/src/main/internalMcp/coworkSdkServer.ts` 全部真实业务处理器，通过 Worker ↔ Main 轻量 RPC 桥接为 AI SDK 工具（保留 `mcp__cowork__*` / `mcp__scheduled-tasks__*` / `mcp__skills__*` 命名），免除外部 CLI `mcp_message` 隧道依赖。
3. **层三：MCP 生态工具**：
   - `ops-daemon /mcp`（33 个 Workspace / K8s / SSH 工具）：由 `agentRuntimeWorker` 通过 `@ai-sdk/mcp`（Streamable HTTP + Lease Token + `X-Navis-Session-Id`）直连；`ops-daemon` `/mcp` 切为 `JSONResponse: false`（自动开启 30s SSE Keep-Alive 心跳），根治 5 分钟 HITL 审批阻塞下的 `UND_ERR_HEADERS_TIMEOUT`；该组工具由 Go `ApprovalGate` 独占审批，客户端免重复弹窗。
   - 用户自定义外部 MCP（Stdio / HTTP）：继续由 `mcpRuntimeWorker` 隔离托管（保留 Windows Job Object 与代理环境变量继承），经 Main RPC 暴露给 `agentRuntimeWorker` 包装为带 `needsApproval` 与 `annotations` 风险门控的 AI SDK 工具。

### 4. 三通道无重复 HITL 审批、真正跨供应商子 Agent、上下文压缩与自管断点续聊

- **三通道统一 HITL**：
  1. 内置高危工具与外部用户 MCP → 使用 AI SDK v6 原生 `needsApproval` 暂停 `streamText` 并通过 `tool-approval-response` 恢复（支持并行工具调用混合自动/审批、崩溃后断点恢复审批，以及恢复前对 `updatedInput` 的安全覆写）。
  2. `ops-daemon /mcp` 变更/破坏类工具 → 由 Go `policy.ApprovalGate` 阻塞审批（保留 K8s SSA Diff 与 PROD 升级护栏）。
  3. `ask_user` / 宿主目录挂载 / `rw → rwd` 提权 → 工具内 Promise 挂起并响应 `AbortSignal` 取消。
- **真正跨供应商主/子 Agent**：`Task` 工具按 `AgentModelConfig`（全局默认 + `Explore`/`Plan`/`Review`/`General` 角色覆写）动态向 Main 申请对应供应商的 256-bit Lease Token 并实例化原生 `LanguageModel`，支持最多 4 路并发、`Explore`/`Plan`/`Review` 只读工具集收敛、深度限制防递归、`stop_task` 精确取消（调用无参 `AbortController.abort()` 规避 AI SDK v6 `isAbortError` 陷阱），并完整发射 `subagent.started` / `subagent.progress` / `subagent.done` 零改驱动前端 `SubagentTreeCard`。
- **上下文压缩与双文件持久化**：
  - 保留原有 `<workspaceDir>/transcript.jsonl`（`TimelineEntry` 行格式，保证 `transcriptSearchWorker` 全文检索 100% 兼容）；新增 `<workspaceDir>/agent-messages.jsonl` 追加持久化完整 AI SDK v6 `ModelMessage[]` 与审批检查点，实现跨重启、跨模型热切的无损断点续聊（老会话自动从 `session.timeline` 合成历史上下文）。
  - 在 `prepareStep` 中实施两级自动压缩（`>= 70%` 调用 `pruneMessages` 软裁剪；`>= 82%` 调用 LLM 生成结构化摘要并落盘 `compaction` 标记），同时提供 `cowork.compactSession` EIPC 与 `/compact` 手动压缩入口。

### 5. 老配置平滑迁移与黑盒 CLI 彻底清理

- Zod 默认剥离老配置中多余的 `harness`、`cliSessionId`、`claudeBinPath`、`codexBinPath`；后端在加载历史 `session.json`、`schedules.json`、`ops-fallback-store.json` 与 SQLite `model_profiles` 时自动忽略/静默迁移遗留 `subscription` / `cli-native` 条目（保留历史 `token_usage` 账本不丢失）。
- 彻底删除 `cliSpawnHostWorker.ts`、`cliBinaryResolver.ts`、`claudeControlProtocol.ts`、`codexAppServerProtocol.ts`、`codexModelDiscovery.ts`、`authEnvBuilder.ts`（重构为纯预设模块 `modelPresets.ts`）及 `gateway/translate.go` 双向翻译代码，并清理 UI 中全部官方订阅/CLI 路径配置项。

## 考虑过的备选方案

1. **备选 A：把 Vercel AI SDK v6 放入 Linux Micro-VM 内运行（替代原 `claude` CLI）**
   - *拒绝原因*：需要在 VM 镜像内打包维护完整 AI SDK 依赖、宿主内嵌工具（目录选择器、产出物展示、定时任务、外部 `mcpRuntimeWorker`）均需跨 vsock 反向 RPC 回宿主机，延迟高且调试困难；而在宿主机 Utility Process 跑 AI SDK v6、仅把文件与 Shell 工具经 `vmproto -> guestd -> fsguard` 委派进 VM，既保持与原 VM 沙箱同等的文件/进程隔离强度，又免去 VM 内 Node 依赖同步负担。
2. **备选 B：继续保留 `claude` / `codex` 作为可选旧引擎与 AI SDK v6 并存**
   - *拒绝原因*：维护两套完全不同的协议栈、权限网关、MCP 隧道与设置界面会带来持续双倍测试矩阵和状态分叉风险；在确认消费级官方订阅不再需要后，彻底清理黑盒 CLI 残留是更简洁、根治技术债的方案。
3. **备选 C：使用 AI SDK v7（npm `latest`）**
   - *拒绝原因*：当前需求明确锁定成熟的 AI SDK v6（`LanguageModelV3` / `@ai-sdk/provider@3.x`），其 `needsApproval`、`@ai-sdk/mcp`、`@ai-sdk/openai-compatible` 推理支持与 Zod `3.25.76` 均已通过本仓环境实测验证；避免追新 v7 引入不稳定生态破坏。

## 影响与后续约束

- **所有 6 项 Electron Fuses、Typed EIPC、`sandbox: true`、Rust `safe_fs`/JobObject 与 Linux `fsguard` 护栏继续作为 CI 硬门禁**（`npm run check`）。
- **依赖版本纪律**：`apps/desktop/package.json` 中的 `ai` 与 `@ai-sdk/*` 必须锁定在 `ai-v6` 主版本线（`ai@^6`、`@ai-sdk/anthropic@^3`、`@ai-sdk/openai@^3`、`@ai-sdk/openai-compatible@^2`、`@ai-sdk/google@^3`、`@ai-sdk/mcp@^1`），升级主版本前须独立评审。
- **Go Sidecar 与 VM 二进制同步**：每次修改 `services/ops-daemon` 或 `services/pkg/vmproto` 须执行 `npm run build:go` 刷新 `services/bin/navis-ops-daemon(.exe)`；VM 工具盘（`navis-bin`）与 macOS `navis-vm-darwin` 发版时需同步合入 `guestd`、`cowork-svc`、`fsguard` 与 `packages/navis-swift` 的本次 `vmproto` 增量更新。
- **详细实施蓝图、接口契约与并行切分**：见 [2026-12-16-vercel-ai-sdk-v6-core.md](../../tasks/plan/2026-12-16-vercel-ai-sdk-v6-core.md)。

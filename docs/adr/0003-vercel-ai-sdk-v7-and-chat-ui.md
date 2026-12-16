---
status: accepted
date: 2026-12-16
supersedes: ADR-0002 (partial — AI SDK v6 version lock and strict zero-@ai-sdk/react renderer clause)
---

# ADR-0003: 升级至 Vercel AI SDK v7.1.7 内核，并在 Renderer 引入受控 UI 层（`@ai-sdk/react` + `shadcn/ui` + `ai-elements` + Streamdown 2.x）

> _局部修订 [ADR-0002](0002-vercel-ai-sdk-v6-core.md) 中的「AI SDK v6 锁版本纪律」与「Renderer 严禁 `import` `ai` 或 `@ai-sdk/*`」条款；完整保留 ADR-0001 与 ADR-0002 的零凭据隔离（真实 API Key 仅存宿主机 `ops-daemon`/OS Vault，Worker/VM 仅持短效 Lease Token）、Electron 6 项 Fuses、三层工具与三通道无重复 HITL 护栏。_

## 背景与动机

在 ADR-0002 成功落地宿主机 Utility Process `agentRuntimeWorker` 后，Vercel AI SDK 已演进至 **v7.1.x**，并在官方生态中完善了生产级 Agent 运行时特性以及面向聊天界面的 **AI Elements** + **Streamdown 2.x** 组件体系：

1. **核心内核升级收益（v6 → v7.1.7）**：
   - `LanguageModelV4` / `ProviderV4` 标准化接口与统一的顶层 `reasoning` / `reasoningTokens` 追踪；
   - `streamText` 原生 `instructions`、`isStepCount`、集中式 `toolApproval` 策略、流断连步内重试（`streamRetries`）、首块超时保护与中途纠偏（steering）；
   - `source` 引用流块与原生多模态附件（`image` / `file`）支持。
2. **渲染层输出与交互瓶颈**：
   - 现有 `MarkdownView.tsx` 为手写正则解析，存在流式未闭合代码块闪烁、无语法高亮、数学公式/Mermaid 图表缺失、外链点击无效与每 token 全历史重算问题；
   - 自建事件折叠虽精准复刻了 Claude Desktop `TurnStatus`，但在流式 `UIMessage` 模型、附件预览、来源引用、内联产物、响应分支与上下文窗口用量展示上缺少统一标准层。

## 架构决策

### 1. Worker 内核升级至 Vercel AI SDK v7.1.7

- `apps/desktop/package.json` 升级至 `ai@^7.1.7`、`@ai-sdk/anthropic@^4.0.121`、`@ai-sdk/openai@^4.0.136`、`@ai-sdk/openai-compatible@^3.0.106`、`@ai-sdk/google@^4.0.141`、`@ai-sdk/mcp@^2.0.116`，开发依赖显式声明 `@ai-sdk/provider@^4.0.41`。
- `zod` 保持 `^3.25.76`（经实测与 AI SDK v7 全系列 peer 兼容），避免破坏 `packages/ipc-contract` 既有 Zod v3 契约。
- `agentRuntimeWorker` 继续独占全部模型实例化、`streamText`/`generateText` 调用、`@ai-sdk/mcp` 连接与工具执行。

### 2. Renderer 受控 UI 层边界修订（允许 `@ai-sdk/react` UI 抽象，严禁模型与凭据直连）

- **允许在 `apps/desktop/src/renderer/` 引入**：
  - `@ai-sdk/react`（`Chat`、`useChat`）作为标准前端消息流状态机；
  - `ai` 中纯浏览器安全的 UI 类型与传输辅助（`UIMessage`、`UIMessageChunk`、`ChatTransport`、`DynamicToolUIPart`、`ToolUIPart`、`isToolUIPart`）；
  - `streamdown@2.x`、`@streamdown/*`、`use-stick-to-bottom`、`shadcn/ui`（`@radix-ui/*` + `class-variance-authority`）与官方 `ai-elements` 组件。
- **继续严格禁止在 `apps/desktop/src/renderer/` 引入**：
  - 任何模型提供商包（`@ai-sdk/anthropic`、`@ai-sdk/openai`、`@ai-sdk/google`、`@ai-sdk/openai-compatible`、`@ai-sdk/mcp`、`@ai-sdk/gateway`）；
  - 任何服务端生成函数（`streamText`、`generateText`、`generateObject` 等）；
  - 任何真实 API Key、Lease Token 或从渲染进程直接发起的外部 LLM 请求。
- Renderer 仅通过自定义 `ElectronIpcChatTransport` 桥接 Preload EIPC（`cowork.sendMessage` / `cowork.onEvent`），并由模块级 `sessionChatRegistry` 托管多会话后台并发流生命周期，确保切换会话或切换 K8s/SSH 面板不中断后台流。

### 3. `shadcn/ui` 与 `ai-elements` 隔离目录与样式约定

- 为避免在 Windows 大小写不敏感文件系统上与既有 `src/renderer/src/components/ui/` 原语（`Button.tsx`、`Popover.tsx` 等）冲突，`apps/desktop/components.json` 将 shadcn 原语目录固定映射到 `@/components/shadcn`，将官方 AI Elements 映射到 `@/components/ai-elements`。
- `globals.css` 保留既有 Navis `--accent` 主色语义，通过 `@theme inline` 将 shadcn 语义变量桥接到 Navis 暗/亮双主题 Token，并继续遵守主聊天区禁用大面积 `backdrop-filter: blur()` 的原生材质规范。
- 完整保留 Navis 特色的 Claude Desktop 1:1 `TurnStatus` 三层防闪烁、`narrationClassifier`、`CodexPowerSlider` 与 K8s/SSH/VM 三通道 HITL 审批。

## 影响与后续约束

- Worker 迁移必须同步升级 `apps/desktop/test/agentSessionRunner.test.ts` 至 `MockLanguageModelV4` / `LanguageModelV4StreamPart`，并验证历史 `agent-messages.jsonl` 回放兼容性。
- Renderer 引入 `streamdown` 与 `@streamdown/code` 时必须满足 `apps/desktop/src/renderer/index.html` 严格 CSP（无外网 CDN、无未授权 WASM 执行）。
- 所有新增 `NavisPreloadApi` 方法均须在 `apps/desktop/src/renderer/src/lib/navisClient.ts` 补齐 `noopFallback`。

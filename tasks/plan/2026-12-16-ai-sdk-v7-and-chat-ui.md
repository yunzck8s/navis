# 升级至 Vercel AI SDK v7.1.7 + Renderer `@ai-sdk/react` (`useChat` + `ElectronIpcChatTransport`) + `shadcn/ui` & `ai-elements` + Streamdown 2.x

- **日期**：2026-12-16
- **关联 ADR**：[ADR-0003](../../docs/adr/0003-vercel-ai-sdk-v7-and-chat-ui.md)（局部替代 ADR-0002）
- **核心目标**：
  1. 将宿主机 `agentRuntimeWorker` 内核升级至 **Vercel AI SDK v7.1.7**（`LanguageModelV4`、`instructions`、`isStepCount`、`toolApproval`、`streamRetries`、多模态附件、源码引用、`reasoningTokens` 与中途纠偏）；
  2. 在遵循安全红线的前提下修订 Renderer 边界，引入 `@ai-sdk/react`（`useChat` / `Chat`）+ `ElectronIpcChatTransport` 驱动多会话后台并发与 3 通道 HITL；
  3. 初始化 `shadcn/ui`（映射至 `components/shadcn/` 防 Windows 大小写碰撞）与官方 `ai-elements` 组件及 `streamdown@2.x` + `use-stick-to-bottom`，在保留 Claude Desktop 1:1 `TurnStatus`、`narrationClassifier` 与 `CodexPowerSlider` 的前提下彻底优化流式输出与交互体验，并修复已排查的全部前端 Bug。

---

## Step 0: 任务跟踪与架构决策文档
- [x] 新建本计划文件 `tasks/plan/2026-12-16-ai-sdk-v7-and-chat-ui.md`
- [x] 更新 `tasks/todo.md`「进行中」条目
- [x] 新建 `docs/adr/0003-vercel-ai-sdk-v7-and-chat-ui.md`
- [x] 更新 `CODING_STANDARDS.md` 第 28–33 行引用 ADR-0003

## Phase 1: AI SDK v7.1.7 内核升级与 IPC 契约扩展
- [x] **1.1 依赖升级**（`apps/desktop/package.json`）：升级 `ai@^7.1.7`、`@ai-sdk/anthropic@^4.0.121`、`@ai-sdk/openai@^4.0.136`、`@ai-sdk/openai-compatible@^3.0.106`、`@ai-sdk/google@^4.0.141`、`@ai-sdk/mcp@^2.0.116`、`@ai-sdk/react@^4.0.203`，新增 devDependency `@ai-sdk/provider@^4.0.41`，保持 `zod@^3.25.76`
- [x] **1.2 IPC 契约扩展**（`packages/ipc-contract/`）：新增 `source.added` 事件、`TurnDoneEventSchema` 推理/缓存/上下文窗口扩展、`window.openExternal`、`cowork.removeUploadedFile`、`cowork.uploadPastedFile`、`cowork.regenerateTurn`、`cowork.editAndResend`、`cowork.steerMessage`、`cowork.stopSubagent`；同步更新 `navisClient.ts` `noopFallback` 与 `contract.test.ts`
- [x] **1.3 Worker 迁移至 v7**（`apps/desktop/src/workers/agent/*.ts`）：核验 `node_modules/ai` 真实 `.d.ts` 后迁移 `providerFactory.ts`、`contextCompactor.ts`、`transcriptStore.ts`、`approvalGate.ts`、`builtinTools.ts`、`mcpToolAggregator.ts`、`sessionRunner.ts`、`subagentOrchestrator.ts` 与 `agentRuntimeWorker.ts`；对接 Main `coworkManager.ts`、`ipcHandlers.ts`、`preload/index.ts`
- [x] **1.4 Phase 1 验证**：迁移 `agentSessionRunner.test.ts`（`MockLanguageModelV4`）并补充 v7 新特性单测；运行 `npm run typecheck`、`npm run test`、`npm run lint`、`npm run build` 全部通过

## Phase 2: `shadcn/ui` + `ai-elements` + Streamdown 2.x + `@ai-sdk/react` 传输层
- [x] **2.1 初始化 `shadcn/ui` & `ai-elements`**：配置 `apps/desktop/tsconfig.json` 与 `apps/desktop/components.json`（`ui: "@/components/shadcn"`）；安装 `streamdown@2.x`、`@streamdown/*`、`use-stick-to-bottom`、`class-variance-authority` 及官方 `@ai-elements/*` 组件并完成卫生清理
- [x] **2.2 主题桥接与严格 CSP 适配**：在 `globals.css` 添加 `@theme inline`（不修改 `--accent` 原语）、`@source` 与 `katex.min.css`；验证 Shiki 在严格 CSP 下无 WASM/CDN 报错；以 Streamdown 2.x 重构 `MarkdownView.tsx` 并接通 `renderDiagrams` 与外链安全跳转
- [x] **2.3 Renderer `@ai-sdk/react` 状态与传输层**：落地 `navisUIMessage.ts`、`coworkEventBus.ts`（含 rAF delta 合批）、`timelineToUIMessages.ts`、`electronIpcChatTransport.ts`、`sessionChatRegistry.ts`
- [x] **2.4 Phase 2 验证**：运行 `npm run typecheck`、`npm run lint`、`npm run test`、`npm run build` 确认 Renderer 打包无 Node 内置模块/CSP 问题

## Phase 3: AI Elements 交互融合与存量 Bug 根治
- [x] **3.1 `Conversation` 与自动滚动**：`use-stick-to-bottom` 替换手动滚动，修复 `autoScrollOnSend`、悬浮滚动按钮跳动、长会话性能 memo 与 `role="log"`
- [x] **3.2 `Message` / `Sources` / `Artifact` / `MessageBranch`**：渲染来源引用、内联产物卡、真正的原地重生与分支切换、用户消息编辑重发、错误重试按钮
- [x] **3.3 `TurnStatus` 拆分与升级**：拆分为 `components/turnStatus/`，融合 `Reasoning` + `Shimmer` + 按工具类型特化的 `ToolStepView`（Diff/终端/文件），`SubagentTreeCard` 支持单任务停止
- [x] **3.4 HITL 状态机与 `Confirmation`**：统一 `isTurnActive`（覆盖 `waiting_approval`/`waiting_dialog`），`ApprovalCard` 修复弹窗热键劫持、增加参数编辑与本地化
- [x] **3.5 Composer 拆分与升级**：拆分为 `components/composer/`，修复 Electron 45 拖拽上传（`getPathForFile`）、支持图片粘贴、单消息附件与删除、宽屏宽度对齐、`reducedMotion` 应用设置、Portal 弹层、`Context` 用量环与 `Queue` 排队/中途纠偏

## Phase 4: 模块收敛、无障碍与全量验收
- [x] **4.1 模块内聚与规范检查**：确保拆分子模块遵守 `CODING_STANDARDS.md`
- [x] **4.2 补充前后端单测**：新增 `electronIpcChatTransport.test.ts`、`markdownStreamdown.test.tsx`，更新 `turnStatus.test.tsx` 与 `ui.smoke.test.tsx`
- [x] **4.3 文档与任务归档**：追加验证结果至本计划并更新 `tasks/todo.md`
- [x] **4.4 终验门禁**：`npm run check` 与 `npm run build` 全部通过，检查 `out/renderer/` 产物合规

---

## 终验结果摘要（2026-12-16）
- `npm run check`：通过（exit 0）：
  - `biome lint`：320 个文件检查通过，0 报错。
  - `typecheck`：`@navis/ipc-contract` 与 `@navis/desktop`（`tsconfig.node.json` + `tsconfig.web.json`）均通过。
  - `vitest`：`@navis/ipc-contract` 2 个测试文件 / 13 条用例通过；`@navis/desktop` 63 个测试文件 / 306 条用例全部通过（含 `agentSessionRunner.test.ts` 16/16、`electronIpcChatTransport.test.ts` 4/4、`markdownStreamdown.test.tsx` 4/4、`turnStatus.test.tsx` 18/18、`ApprovalCard.test.tsx` 2/2、`ui.smoke.test.tsx` 22/22）。
- `npm run build`：`electron-vite build` 成功（`built in 2.19s`）。
- 产物检查：`apps/desktop/out/renderer/` 中无任何 `createAnthropic` / `createOpenAI` / `createGoogleGenerativeAI` / `cross-spawn` / `@ai-sdk/mcp` 运行时泄漏（`index-*.js` 内仅含 `tokenlens` 静态目录元数据字符串）。

# 打通 Navis 思考过程全链路并 1:1 对齐 Claude Desktop 19.9903.1

- **目标**：根治“发消息后思考态空白、思考内容不展示、底部思考档位未生效”三层问题，并 1:1 对齐本机 Claude Desktop `19.9903.1.0`（`ion-dist.asar` + `app.asar`）的思考协议与 UI 展示体验。

## 实施步骤与验证标准

- [x] **Step 1**：创建本计划文件并在 `tasks/todo.md` 登记索引 → 验证：计划路径与索引链接完整。
- [x] **Step 2**：升级 `services/ops-daemon/internal/gateway/translate.go`，打通 OpenAI Chat ↔ Anthropic Messages 思考流/非流式转换（支持 `reasoning_content` / `reasoning` / `reasoning_details` 与跨 chunk `<think>...</think>` 切分），补充 `gateway_test.go` 单测并重编 `navis-ops-daemon.exe` → 验证：`npm run test:go` 通过、二进制更新。
- [x] **Step 3**：扩展 `@navis/ipc-contract`（`TimelineEntry.thinking` 的 `startedAt`/`durationMs`、`thinkingEnabled`/`thinkingEffort`、`setThinkingConfig` IPC）及 Preload/Main/Client 桥接与 `contract.test.ts` → 验证：`@navis/ipc-contract` 单测与类型检查通过。
- [x] **Step 4**：升级 `ClaudeControlProtocol`、`CodexAppServerProtocol`、`workerMessages.ts`、`cliSpawnHostWorker.ts` 与 `CoworkManager`（启动 `--thinking=adaptive --thinking-display summarized --effort ...` / `--thinking=disabled`、运行时 `apply_flag_settings` + `set_max_thinking_tokens` 热切换、思考结束时间计算）并补充单测 → 验证：`claudeControlProtocol.test.ts` 与 `coworkManager.test.ts` 通过。
- [x] **Step 5**：修复 `useAppStore.ts` 与 `CoworkWorkspace.tsx`（基于可见 `renderBlocks` 的等待态 `正在思考…` 防空白、纯思考耗时 `已思考 X 秒`、思考卡片标题栏与 `setThinkingConfig` 热切换）并补充 `ui.smoke.test.tsx` 单测 → 验证：`ui.smoke.test.tsx` 通过。
- [x] **Step 6**：运行全量 `npm run test:go`、`npm run typecheck`、`npm test`、`npm run build` → 验证：全部 0 报错通过。
- [x] **Step 7**：勾选计划项、补充评审结果并更新 `tasks/todo.md`。

## 评审与验证结果

- **Go 模块测试（`npm run test:go`）**：全量通过；`gateway_test.go` 新增 `TestOpenAIChatReasoningToAnthropicThinkingJSONAndSSE`，覆盖 `reasoning_content`、`reasoning_details`、跨 chunk `<think>...</think>` 切分、非流式转换及历史 `thinking` 块过滤。
- **二进制产物**：`services/bin/navis-ops-daemon.exe` 已重编更新（`20,353,536` 字节）。
- **类型检查（`npm run typecheck`）**：`@navis/ipc-contract` 与 `@navis/desktop`（node + web）均 0 报错。
- **单测 / UI 测试（`npm test`）**：`@navis/ipc-contract` 3 项 + `@navis/desktop` 9 个文件 39 项（共 42 项）全部通过，含 `claudeControlProtocol.test.ts` 新增思考参数/热切换用例与 `ui.smoke.test.tsx` 新增 `session.init` 防空白、`已思考 3 秒`、`setThinkingConfig` 热切换用例。
- **全量构建（`npm run build`）**：`@navis/ipc-contract` 与 `electron-vite build` 全部构建通过。

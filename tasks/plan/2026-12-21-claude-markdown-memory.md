# Claude Code 风格自动沉淀 + 人工可编辑 Markdown 记忆系统重构

> 日期：2026-12-21 · 范围：`packages/ipc-contract`、`apps/desktop`（Main / Preload / Worker / Renderer）

## 目标与确认决策

1. **双通道自动沉淀**：
   - 会话内模型主动读写：`memory_read`、`memory_write`、`memory_delete`（受系统提示引导）。
   - 后台与压缩前静默兜底沉淀：在符合条件的轮次结束（`onTurnSettled`）和 `session_before_compact` 触发，复用当前会话模型 `ModelRuntime.completeSimple`，可通过 `memoryAutoExtract` 独立关闭。
2. **彻底替换旧版人工审核项目记忆（`agent-memory`）**：
   - 删除 `ProjectMemory`、`library.memory`、`library.selectMemory`、`MemoryReview`、`MemoryDraftPicker`。
   - 启动及 `rebindDataDir` 时做一次尽力迁移，将旧版 `<dataDir>/agent-memory/` 中未过期的 `approved` 条目写入 `<dataDir>/memory/global/legacy-migrated.md` 并更新 `global/MEMORY.md`。
3. **入口与可见性**：
   - 设置 → 个性化：总开关、后台沉淀开关、管理记忆文件、打开目录、重置全部记忆。
   - 侧边栏「记忆」完整管理页 + 设置 → 自定义「记忆」子页签。
   - 对话内 `/memory` 斜杠命令抽屉 + 会话级记忆开关 + `ComposerContextGauge` / `InspectorDrawer` 已加载记忆展示 + `TurnStatus` 记忆活动提示。
4. **顺手修复既有热更新问题**：
   - 通过 Pi 1.10.0 `before_agent_start` 的 `event.systemPromptOptions` 动态注入 `<memory>` section，并同步最新的 `customPrompt` / `contextFiles`（`AGENTS.md`） / `skills`，无需重型 `session.reload()`。

## 实施步骤

- [x] **Step 0**：创建本计划文件并在 `tasks/todo.md`「进行中」顶部登记。
- [x] **Step 1**：`packages/ipc-contract` 新增 `memory.ts`、扩展 `schemas.ts` / `channels.ts` / `api.ts`，移除 `library.ts` 旧记忆契约。
  - 验证：`npm run build --workspace=@navis/ipc-contract` 通过。
- [x] **Step 2**：`apps/desktop/src/main/markdownMemory.ts` 实现存储、精准脱敏、乐观并发、索引清理与旧数据迁移；删除 `projectMemory.ts`；提取纯共享模块 `src/shared/memoryScope.ts`；接线 `index.ts`、`storageManager.ts`、`coworkManager.ts`、`ipcHandlers.ts`、`preload/index.ts`、`navisClient.ts`。
- [x] **Step 3**：Worker 接入 `memory_rpc`、`memoryTools.ts`、`toolRiskPolicy.ts` / `navisApprovalExtension.ts`（Gate 0 拦截只读会话写删，Gate 2 放行普通会话）、`navisMemoryExtension.ts`、`memoryExtractor.ts`（整理操作改为 Main 下发文件、Worker 返回纯 ops、Main 校验落盘），接线 `piSessionHost.ts`、`navisCompactionExtension.ts`。
- [x] **Step 4**：Renderer 新增 `MemoryWorkspacePanel.tsx` 与 `MemorySessionDrawer.tsx`，接线侧边栏、TitleBar、设置（个性化与自定义子页签）、`/memory`、上下文仪表盘、InspectorDrawer、TurnStatus；移除旧版 `MemoryReview` / `MemoryDraftPicker`。
- [x] **Step 5**：新增 `markdownMemory.test.ts`、`piMemoryIntegration.test.ts`、`memoryWorkspace.test.tsx`，更新受影响测试；跑通 `npm run check` 并清理测试临时目录。

## 验证结果

- `npm run check` 全部通过（exit code `0`）：
  - `biome lint`: Checked 434 files, no issues.
  - `typecheck`: `@navis/ipc-contract` 与 `@navis/desktop`（node + web）均通过。
  - `test`: `@navis/ipc-contract` 2 files / 15 tests 通过；`@navis/desktop` 103 files / 704 tests 通过。
  - `check:skills`: 4 个内置 Cowork 技能校验通过。
  - `check:fuses`: 生产安全 fuse 配置校验通过。
  - `check:guards`: 0 server `@ai-sdk/*` imports、renderer hygiene (253 files)、K8s opacity (43 files)、4-way governance 全部通过。
  - `vet:go` / `test:go` / `check:go-fresh`: 全部通过。
- 实测确认（`test/piMemoryIntegration.test.ts`）：Pi 1.10.0 `before_agent_start` 在 `createAgentSession` 中可动态注入 `<memory>` section，并实时刷新 `customPrompt` 与 `AGENTS.md` `contextFiles`（停用记忆后下一轮自动移除 `<memory>`），无需调用 `session.reload()`。
- 实测确认（`test/piMemoryIntegration.test.ts`）：补充临时目录隔离后，重新运行未在 `apps/desktop/` 残留 `auth.json` / `models-store.json`。
- 遗留无关目录说明：`apps/desktop/   /` 为改动前已存在的未跟踪目录，本次未触碰。

## 验收标准

- 所有目标单测与 `npm run check`（lint、typecheck、test、`check:skills`、`check:guards`、`check:fuses`、`check:go-fresh`）全部通过。
- `checkFact` 误杀问题消除：长 URL、路径、镜像名、Pod 名、多行 Markdown 与以“运行”开头的正常中文均可写入，真正凭据与审批绕过指令被拦截。
- `before_agent_start` 能动态注入 `<memory>` 并刷新 `customPrompt` / `AGENTS.md`。
- `readOnlySession` 物理移除且 Gate 0 硬拒绝写删记忆工具；子代理不含记忆工具。
- 完成后将验证结果追加到本文末尾并更新 `tasks/todo.md`。

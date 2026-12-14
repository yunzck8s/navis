# Navis 模型动态发现、主/子 Agent 分层配置与 Claude 风格子 Agent 聊天树落地计划

## 背景与确认方案
- **模型发现与同步**：
  - 官方订阅（Codex / Claude）：严格遵守 ADR-0001（零 OAuth 令牌读取/抓取）。Codex 订阅通过官方 `codex app-server --stdio` JSON-RPC 2.0 `model/list` 自动拉取真实可用模型、思考强度与能力；Claude 订阅通过官方 CLI 登录态检测并同步策划目录。
  - API Key / 编程套餐 / 外部网关：支持一键「拉取模型列表」，采用 Kimi 风格多候选 URL 探测（剥离 `/anthropic`、`/apps/anthropic`、`/api/anthropic`、`/coding`、`/claudecode`、`/step_plan` 等兼容后缀后依次探测 `/v1/models` 与 `/models`），错误消息密钥脱敏，404/405 非鉴权失败优雅融合推荐目录。
  - **视觉规范**：严禁在表格或列表中出现 `divide-y` 刺眼白线；上下文窗口统一以 `K`/`M` 显示与编辑（如 `256K`、`400K`、`1M`）。
- **主 Agent / 子 Agent 分层配置（Kimi 两层模式）**：
  - 设置新增「Agent 调度」标签页，提供第 1 层「全局子 Agent 默认（跟随主模型或指定模型+支持思考强度）」与第 2 层「按角色（Explore / Plan / Review / General）高级覆盖」及实时 CLI 环境变量映射预览。
  - 接入运行时 `buildSessionHarnessEnv`（`CLAUDE_CODE_SUBAGENT_MODEL` 与 `ANTHROPIC_DEFAULT_{HAIKU,SONNET,OPUS}_MODEL`）。
- **聊天子 Agent 展示（Claude 风格内联可折叠树）**：
  - 单列居中对话流内联可折叠卡片（无底部 Dock、无右侧抽屉），支持角色徽章、模型与思考强度芯片、运行态微光步骤、工具数/Token（`K`/`M`）/耗时指标、可点击展开子步骤树、Markdown 总结与并行组头（全部展开/收起）。

## 执行清单
- [x] **步骤 1**：建立计划文件与 `tasks/todo.md` 索引 → 验证：链接与结构完整
- [x] **步骤 2**：扩展 `packages/ipc-contract` 契约、`preload`、`navisClient` 与测试 Mock → 验证：`npm run typecheck --workspace=@navis/ipc-contract; npm run test --workspace=@navis/ipc-contract`
- [x] **步骤 3**：升级 Go `ops-daemon`（预设统一、模型透传修复、多候选 `/models` 拉取与 API 路由） → 验证：`npm run test:go`
- [x] **步骤 4**：实现 Electron 主进程动态发现（`modelCatalog.ts`、`codexModelDiscovery.ts`）、`authEnvBuilder.ts`、`opsDaemonClient.ts`、`coworkManager.ts` 与 `claudeControlProtocol.ts` → 验证：`npm run test --workspace=@navis/desktop`
- [x] **步骤 5**：升级前端工具（`modelConfig.ts`）、`useAppStore.ts`、`ModelSpecsTable.tsx`、`AgentRoutingTab.tsx`、`SettingsModal.tsx` 与 `ComposerCard.tsx` → 验证：`npm run typecheck`
- [x] **步骤 6**：实现 Claude 风格内联子 Agent 树卡片 `SubagentTreeCard.tsx` 并在 `CoworkWorkspace.tsx` 集成与补齐 UI 冒烟测试 → 验证：`npm run test`
- [x] **步骤 7**：全量构建与测试验证（`typecheck`、`test`、`test:go`、`build`、`build:go`）并完成归档评审

## 评审与验证结果
- `npm run typecheck`：退出码 0（`@navis/ipc-contract` 与 `@navis/desktop` 前后端均通过）
- `npm run test`：退出码 0（`@navis/ipc-contract`: 1 文件 3 用例通过；`@navis/desktop`: 8 文件 32 用例全部通过，含新增 `modelDiscovery.test.ts` 5 用例与 `ui.smoke.test.tsx` 新增 2 用例）
- `npm run test:go`：退出码 0（`pkg/vmproto`, `ops-daemon/internal/{api,gateway,scheduler,store}`, `cowork-svc`, `fsguard`, `guestd` 全绿通过，含新增 `TestBuildModelsProbeCandidatesAndFetchModels` 与 `TestTranslatePreservesExplicitModelOverride`）
- `npm run build` & `npm run build:go`：退出码 0（成功构建 Vite/Electron 产物与 Go 服务端二进制）
- 视觉与合规自检：无 `divide-y` 白色分割线；上下文窗口统一 `K`/`M` 显示编辑；Codex 订阅通过 `codex app-server --stdio` `model/list` 获取模型，严格遵守 ADR-0001 零 OAuth 令牌抓取约束。

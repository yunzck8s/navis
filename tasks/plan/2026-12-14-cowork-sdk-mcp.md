# Navis 移植 Claude Cowork 进程内 SDK MCP 架构与 MCP 管理页净化计划

- **目标**：1:1 对齐 Claude Desktop / Cowork (`19.9903.1`) 的 MCP 架构：
  1. 内置能力拆分为进程内 `type: "sdk"` MCP Server（`cowork`、`scheduled-tasks`、`skills`），通过 Claude Code 双向 `stream-json` 控制信道（`initialize.sdkMcpServers` + `control_request.subtype="mcp_message"`）隧道通信，零本地 HTTP 端口、零临时 `--mcp-config` 凭据文件。
  2. 外部 MCP 服务经 `mcpRuntimeWorker` 代理为 `type: "sdk"`，秘密环境变量不出宿主进程，支持 VM 模式及会话中 `mcp_set_servers` 热更新。
  3. 从用户可见的「MCP 工具服务」列表彻底移除 `Navis 内置 MCP`（`127.0.0.1:xxxxx/mcp`），补全空状态、工具列表展开、环境变量输入与重载按钮，并在「设置 → 高级」展示只读内部能力诊断；保留 Codex 对 `ops-daemon /mcp` 的兼容性。

## 实施步骤与验证标准

- [x] **Step 1**：创建本计划文件并更新 `tasks/todo.md` 索引 → 验证：计划路径与索引链接完整。
- [x] **Step 2**：扩展 `@navis/ipc-contract`（`McpToolInfo`、`tools`、`mcp.reloadServer`、`mounts.updated`、`mcp.status`、`OutputUpdatedEvent.presentedPaths`）及 Preload/Client 桥接 → 验证：`npm run test --workspace=@navis/ipc-contract` 与 `npm run typecheck --workspace=@navis/ipc-contract` 通过。
- [x] **Step 3**：在 `apps/desktop/src/main/internalMcp/` 实现进程内 `SdkMcpServer`/`SdkMcpRegistry` 与 `cowork` / `scheduled-tasks` / `skills` 内置 MCP 工具（`present_files`、`request_cowork_directory`、`allow_cowork_file_delete`、`list_session_workspace` 等） → 验证：单测覆盖 JSON-RPC 2.0 握手、工具调用、路径安全与宿主审批闭环。
- [x] **Step 4**：升级 `ClaudeControlProtocol`、`workerMessages.ts`、`cliSpawnHostWorker.ts` 与 `mcpRuntimeWorker.ts`，打通 `sdkMcpServers`、`mcp_message` 隧道、`mcp_set_servers` 热更新及外部 stdio/HTTP 代理 → 验证：协议单测 + Worker 消息流转无临时密钥文件泄漏。
- [x] **Step 5**：在 `CoworkManager`、`main/index.ts`、`ipcHandlers.ts` 接入内置/外部 SDK MCP 路由、宿主审批挂起、移除 `navis-builtin` 列表项、保留名防冲突与 `reloadMcpServer` → 验证：`coworkManager.test.ts` 与新集成测试全绿。
- [x] **Step 6**：更新前端 `modelConfig.ts`、`useAppStore.ts`、`SkillsMcpView.tsx`、`SettingsModal.tsx`（移除内置 MCP 卡片、空状态、工具展开、环境变量配置、重载、自动打开产出物抽屉、高级诊断只读行） → 验证：`ui.smoke.test.tsx` 与 `typecheck` 通过。
- [x] **Step 7**：新增 `internalSdkMcp.test.ts` 与更新 `ui.smoke.test.tsx`，执行全量 `npm run typecheck`、`npm test`、`npm run build`、Go 测试，并用本机 `claude` CLI 实机跑通 3 个内置 `sdkMcpServers` 握手 + `mcp_status` 验证 → 验证：全部测试与构建 0 报错，真机 `claude` 返回 `transport: "sdk"` 且 `status: "connected"`。
- [x] **Step 8**：勾选计划项、补充评审结果并更新 `tasks/todo.md`。

## 评审与验证结果

- **类型检查（`npm run typecheck`）**：`@navis/ipc-contract` 与 `@navis/desktop`（`tsconfig.node.json` + `tsconfig.web.json`）均通过，0 错误。
- **单元 / 集成 / UI 测试（`npm test`）**：共 9 个测试文件、40 项用例全部通过（`@navis/ipc-contract` 3 项 + `@navis/desktop` 37 项，含新增 [internalSdkMcp.test.ts](../../apps/desktop/test/internalSdkMcp.test.ts) 3 项与更新后的 [ui.smoke.test.tsx](../../apps/desktop/test/ui.smoke.test.tsx) 12 项）。
- **全量构建（`npm run build`）**：`@navis/ipc-contract` 与 `electron-vite build`（Main / Preload / Renderer / 4 个 Utility Workers）打包通过。
- **Go 服务端测试（`npm run test:go`）**：`services/` 下全部 Go 模块测试通过（Codex 与 `ops-daemon` `/mcp` 路径保持完整兼容）。
- **真机 `claude` CLI (`2.1.337`) 握手实测**：零 `--mcp-config` 临时文件、零本地 HTTP 端口下，通过 `initialize.sdkMcpServers` + `sdkMcpServerManifests` 与 `mcp_message` 隧道成功注册 `cowork`、`scheduled-tasks`、`skills`，`mcp_status` 全部返回 `status: "connected", transport: "sdk"`，且 `mcp_set_servers` 热添加 `ext-demo` 成功。

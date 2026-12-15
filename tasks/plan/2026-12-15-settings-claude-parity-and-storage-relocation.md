# Plan: 1:1 Claude Desktop 设置菜单复刻与统一跨盘存储迁移

- 日期：2026-12-15
- 目标：
  1. 移除独立的「高级」Tab：将只读 VM 磁盘空间明细纳入「桌面应用 → 存储 → 管理」弹窗（1:1 对齐 Claude Desktop `DeviceStorageDialog`），将 Micro-VM 诊断、启停与 CPU/RAM/空闲超时调节收进「开发者」底部的可折叠诊断区。
  2. 实现统一根目录换盘迁移（如 `D:\Navis` 同时托管 `<root>/data` 与 `<root>/vm-bundle`），安全停止守护进程与 VM、跨盘流式复制并校验、重写历史会话 `workspaceDir`、更新配置指针并支持热重绑与清理选项。
  3. 1:1 复刻 Claude Desktop `19.9903.1.0` 四组 12 项设置界面（`models` / `usage` / `agents` | `appearance` / `personalization` / `capabilities` / `notifications` / `privacy` | `cowork` / `customize` | `desktop` / `developer` + 键盘快捷键钻入页 + `DeviceStorageDialog` + `StorageRelocateDialog`），所有设置项接通真实 Electron 主进程 / 渲染进程 / Ops Daemon / Micro-VM 能力。

## 实施清单

- [x] **Step 0**：创建本计划文件并在 `tasks/todo.md`「进行中」登记任务
- [x] **Step 1**：扩展 `packages/ipc-contract`（`channels.ts` / `schemas.ts` / `api.ts`）、`preload/index.ts` 与 `navisClient.ts` 对等兜底，补充契约测试
- [x] **Step 2**：对齐 Go 服务端（`cowork-svc` `ResolveArtifactPaths` / `Configure` 路径与 `hideGlobs` 逻辑，`ops-daemon` 启动时 `NormalizeSessionWorkspaceDirs`），执行 `npm run build:go` / `test:go` / `vet:go`
- [x] **Step 3**：实现主进程 `SettingsStore`、`StorageManager`（校验/磁盘统计/跨盘迁移/热重绑）、`DesktopIntegration`（开机自启/托盘/全局热键/防休眠/系统通知/缩放），并更新 `index.ts`、`ipcHandlers.ts`、`vmClient.ts`、`opsDaemonClient.ts`、`coworkManager.ts`、`skillLoader.ts`、`authEnvBuilder.ts`、`codexModelDiscovery.ts`、worker CLI 解析与 `scripts/inspect-latest-session.mjs`
- [x] **Step 4**：升级渲染层样式变量（`globals.css`）、快捷键工具（`lib/shortcuts.ts`）、`useAppStore.ts`、`App.tsx`、`CoworkWorkspace.tsx`、`ComposerCard.tsx`、`CommandPalette.tsx`，从 `SkillsMcpView.tsx` 抽取共享 `<SkillsSection />` 与 `<McpServersSection />`
- [x] **Step 5**：拆分构建 1:1 Claude Desktop 设置体系（`components/settings/*`：原语、搜索目录、12 个 Tab、快捷键钻入页、`DeviceStorageDialog`、`StorageRelocateDialog`）
- [x] **Step 6**：编写 `settingsAndStorage.test.ts` 与更新 `ui.smoke.test.tsx`，运行 `npm run build:go`、`npm run test:go`、`npm run vet:go`、`npm run check`、`npm run build` 全量验证通过
- [x] **Step 7**：回填验证结果并更新 `tasks/todo.md` 至「已完成」

## 验证与评审记录
- `npm run check`：通过（Biome lint 101 文件 0 问题、`@navis/ipc-contract` & `@navis/desktop` TypeScript 类型检查通过、Vitest 全量测试通过、Go tests & `check:go-fresh` 通过）
- `npm run build`：通过（`@navis/ipc-contract` + `electron-vite` main/preload/renderer 生产打包成功）
- `npm run test:go` & `npm run vet:go` & `npm run check:go-fresh`：全部通过

## 验收标准
1. `npm run check`、`npm run test:go`、`npm run vet:go`、`npm run build` 全部通过（exit code 0）。
2. `SettingsModal` 严格呈现 Claude Desktop 1:1 顶部通栏、`220px` 4 组侧栏、扁平细线行与搜索跳转；原「高级」Tab 已移除，功能分别进入 `DeviceStorageDialog` 与 `开发者` 折叠诊断区。
3. 存储迁移校验、真实字节统计、跨盘复制校验、`session.json` `workspaceDir` 重写与 `storage-config.json` 提交通过单元测试验证。

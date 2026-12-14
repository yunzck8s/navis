# 对齐 Claude 权限三档体系（`请求批准` / `帮我批准 auto` / `完全访问权限 bypassPermissions`）

- **创建日期**：2026-12-14
- **依据分析**：本机 `Claude Desktop` 权限设计（`default` / `auto` / `bypassPermissions` + `--allow-dangerously-skip-permissions`）与用户指定三档交互样式
- **目标范围**：`packages/ipc-contract/`、`apps/desktop/src/workers/protocol/`、`apps/desktop/src/main/coworkManager.ts`、`apps/desktop/src/renderer/`、`services/ops-daemon/internal/store/store.go`、`apps/desktop/test/`

---

## 实施步骤与验证标准

- [x] **Step 1**：创建本计划文件并在 `tasks/todo.md`「进行中」顶部登记索引 → 验证：链接完整且历史记录完好
- [x] **Step 2**：升级 `packages/ipc-contract/src/schemas.ts`（`PermissionModeSchema = z.enum(["ask", "auto", "bypass"])` + `normalizePermissionMode` 兼容历史会话）并构建 `@navis/ipc-contract` → 验证：`dist/` 类型同步更新
- [x] **Step 3**：升级 `claudeControlProtocol.ts`、`codexAppServerProtocol.ts`、`cliSpawnHostWorker.ts`、`coworkManager.ts` 与 `store.go`（`auto`/`bypassPermissions` 映射、`--allow-dangerously-skip-permissions`、`isSafeReadOnlyBashCommand` + `evaluateAutoModeRisk` 在 `auto` 模式下自动放行安全只读查询、`bypass` 模式下全放行） → 验证：协议层行为与实时切换生效
- [x] **Step 4**：更新 `globals.css`、`modelConfig.ts`、`useAppStore.ts` 与 `ComposerCard.tsx`（1:1 复刻三档图标、文案、橙红高危样式与右对齐勾选） → 验证：界面文案与视觉样式完全匹配
- [x] **Step 5**：更新并扩充 `packages/ipc-contract/test/contract.test.ts`、`apps/desktop/test/claudeControlProtocol.test.ts` 与 `apps/desktop/test/ui.smoke.test.tsx` → 验证：全部单元测试与冒烟测试通过
- [x] **Step 6**：运行全量 `npm run build --workspace=@navis/ipc-contract`、`npm run typecheck`、`npm test`、`npm run build` → 验证：全部命令退出码 0
- [x] **Step 7**：勾选计划、记录评审验证结果并更新 `tasks/todo.md` → 验证：任务索引归档至已完成

---

## 评审与验证结果

### 核心改动
1. **三档权限模型与兼容迁移（[schemas.ts](file:///e:/project/navis/packages/ipc-contract/src/schemas.ts)）**：
   - 将 `PermissionModeSchema` 升级为 `z.enum(["ask", "auto", "bypass"])`，并导出 `normalizePermissionMode` 把历史落盘会话/本地存储里的 `"auto-edit"` / `"acceptEdits"` 平滑映射为 `"auto"`、`"plan"` / `"default"` 映射为 `"ask"`、`"bypassPermissions"` 映射为 `"bypass"`，默认值为 `"auto"`（帮我批准）。
2. **Claude / Codex 协议参数与宿主端风险门控（[claudeControlProtocol.ts](file:///e:/project/navis/apps/desktop/src/workers/protocol/claudeControlProtocol.ts)、[codexAppServerProtocol.ts](file:///e:/project/navis/apps/desktop/src/workers/protocol/codexAppServerProtocol.ts)、[coworkManager.ts](file:///e:/project/navis/apps/desktop/src/main/coworkManager.ts)、[store.go](file:///e:/project/navis/services/ops-daemon/internal/store/store.go)）**：
   - `buildClaudeCliArgs` 映射 `ask -> default`、`auto -> auto`、`bypass -> bypassPermissions`，并常驻传出 `--allow-dangerously-skip-permissions`，支持启动直达或会话中实时切换至 `bypassPermissions`。
   - 新增 `scanShellScript`、`isSafeReadOnlyBashCommand` 与 `evaluateAutoModeRisk`：在 `auto`（帮我批准）模式下，允许 `kubectl get/describe/logs/top/version/config get-contexts`、`helm list/status/get`、`git status/log/diff`、只读 POSIX 查询（支持 `2>&1` / `/dev/null` 重定向与多段管道）以及非敏感文件读写；一旦检测到写文件重定向、删除/变更命令、注入子 shell (`$(...)`/反引号) 或敏感凭证路径，一律 fail-closed 拦截弹出审批卡；在 `bypass`（完全访问权限）模式下跳过人工确认直接放行。
   - 修复开发自测期间发现的 `scanShellScript` 对 `2>&1` 解析截断 `&1` 的 bug。
3. **1:1 复刻三档下拉菜单与触发器样式（[ComposerCard.tsx](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ComposerCard.tsx)、[modelConfig.ts](file:///e:/project/navis/apps/desktop/src/renderer/src/lib/modelConfig.ts)、[globals.css](file:///e:/project/navis/apps/desktop/src/renderer/src/styles/globals.css)、[useAppStore.ts](file:///e:/project/navis/apps/desktop/src/renderer/src/store/useAppStore.ts)）**：
   - 三档菜单准确对齐：**请求批准**（`Hand`，编辑外部文件和使用互联网时始终询问）、**帮我批准**（自定义 `>_` 盾牌 SVG，仅对检测到的风险操作请求批准）、**完全访问权限**（`ShieldAlert` + `--permission-danger-fg` 暖橙红高亮，可不受限制地访问互联网和你电脑上的任何文件）。

### 全量验证命令结果
- `npm run build --workspace=@navis/ipc-contract`：退出码 `0`。
- `npm run typecheck`：退出码 `0`（`@navis/ipc-contract` 与 `@navis/desktop` node + web 0 错误）。
- `npm test`：退出码 `0`：
  - `@navis/ipc-contract`：1 个测试文件，3/3 通过；
  - `@navis/desktop`：11 个测试文件，68/68 通过（含 `claudeControlProtocol.test.ts` 5 项与 `ui.smoke.test.tsx` 17 项）。
- `npm run build`：退出码 `0`（`@navis/ipc-contract` 与 `@navis/desktop` main / preload / renderer 构建全部成功）。
- `npm run test:go`：退出码 `0`（Go 全模块测试全部通过）。

# 1:1 对齐新版 Claude Desktop `TurnStatus` 实时播报、分类总结与过渡旁白折叠

- **创建日期**：2026-12-14
- **依据分析**：本机 `AnthropicPBC.Claude`（`19.9903.1.0`）`ion-dist.asar`（`ce7768a40-DwwDtEJi.js` / `c3e2391e3-DkGlLsj1.js` / `cc728346b-DbfeTYOT.js`）
- **目标范围**：`apps/desktop/src/renderer/src/lib/modelConfig.ts`、`apps/desktop/src/renderer/src/components/TurnStatus.tsx`、`apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx`、`apps/desktop/test/`

---

## 实施步骤与验证标准

- [x] **Step 1**：创建本计划文件并在 `tasks/todo.md`「进行中」顶部登记索引 → 验证：链接完整且历史记录完好
- [x] **Step 2**：升级 `apps/desktop/src/renderer/src/lib/modelConfig.ts` 中 `formatToolAction`（实现 `LLZ` / `h1v` / `Z_H` 提取 `input.description` 排除命令前缀，补齐 `liveLabel`、`fromDescription`、`category`、`resourceKey`） → 验证：`npm run typecheck` 无兼容报错
- [x] **Step 3**：升级 `apps/desktop/src/renderer/src/components/TurnStatus.tsx`（支持折叠过渡旁白 `NoteStepRow`、顶行实时播报与多子代理计数、工具间歇期保持上一步标签不闪回 `"正在思考…"`、`YX`/`p1` 分类去重与分级总结） → 验证：TypeScript 类型检查通过
- [x] **Step 4**：升级 `apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx` 的 `buildRenderBlocks`（对齐 `collapseTransientText: true`，将工具链之间的过渡旁白折叠进 `work_group`） → 验证：多步工具中间旁白不拆散步骤组
- [x] **Step 5**：更新并扩充 `apps/desktop/test/turnStatus.test.tsx` 与 `apps/desktop/test/ui.smoke.test.tsx`（覆盖 `extractShellNoteLabel`、连续命令实时播报、分类去重总结、`NoteStepRow` 与 `collapseTransientText` E2E） → 验证：全部测试通过
- [x] **Step 6**：运行全量 `npm run typecheck`、`npm test`、`npm run build`，勾选计划并更新 `tasks/todo.md` → 验证：全部命令退出码 0

---

## 评审与验证结果

### 核心对齐内容（1:1 移植 Claude Desktop `19.9903.1.0`）
1. **Shell 描述提取与工具动作细化（`LLZ` / `h1v` / `Z_H`）**：在 `apps/desktop/src/renderer/src/lib/modelConfig.ts` 导出 `extractCleanDescription`、`isCommandPrefixDescription`、`extractShellNoteLabel` 与 `formatToolAction`（新增 `liveLabel`、`fromDescription`、`category`、`resourceKey`），`Bash` 工具优先将有意义的 `input.description` 提升为顶行与步骤行标题，文件读取/写入/编辑带出简化文件名，`WebFetch` 带出域名，`Grep` 带出搜索词。
2. **多步顶行动态播报（`TC` + `SZ`）**：在 `apps/desktop/src/renderer/src/components/TurnStatus.tsx` 实现运行中多步工具、多子代理进度（含多代理数量尾标 `trailingBadge`）的顶行形变播报；工具结束且尾部非流式思考的间歇期保持最后一步工具标题而不回弹 `"正在思考…"`；修复 `busyStepKeys` 空字符串触发 `sameLine` 绕过 `2000ms` 驻留的边界问题。
3. **分类去重与分级总结（`YX` / `p1`）**：实现按类目分级（编辑/创建 > 命令/子代理/交付 > 读取/检索/搜索 > 其他）、文件读写按路径去重、超过 3 类截断前 2 类并追加 `，等 N 个步骤` 与失败计数。
4. **过渡旁白折叠（`collapseTransientText: true` + `NoteStepRow`）**：在 `apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx` `buildRenderBlocks` 中将后续仍存在思考/工具/子代理的中间 `text` 折叠进 `work_group`，并在 `TurnStatus` 卡片中渲染 `NoteStepRow`。

### 全量验证命令结果
- `npm run typecheck`：退出码 `0`（`@navis/ipc-contract` 与 `@navis/desktop` 0 错误）。
- `npm test`：退出码 `0`：
  - `@navis/ipc-contract`：1 个测试文件，3/3 通过；
  - `@navis/desktop`：10 个测试文件，57/57 通过（含 `test/turnStatus.test.tsx` 12 项与 `test/ui.smoke.test.tsx` 16 项）。
- `npm run build`：退出码 `0`（`@navis/ipc-contract`、`@navis/desktop` main/preload/renderer 全量构建成功）。

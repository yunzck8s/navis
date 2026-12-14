# Navis Cowork × Claude Desktop 动效体系、零卡顿交互与新对话优化落地计划

- **创建日期**：2026-12-14
- **依据规范**：`claude-desktop-motion-spec.md` & `navis-claude-motion-prototype.html`（已通过用户评审）
- **目标范围**：`apps/desktop/src/renderer/` 与 `apps/desktop/test/ui.smoke.test.tsx`

---

## 执行步骤与验证标准

- [x] **Step 1**：登记本计划文件并更新 `tasks/todo.md`「进行中」索引 → 验证：链接完整且历史记录完好
- [x] **Step 2**：修复原型 `navis-claude-motion-prototype.html` 两项缺陷（去除 `#suggestions-list` 白色分隔线、修正空态下弹层方向避免裁剪、拆分具体单模型清单并清晰显示当前选中态） → 验证：Node 校验内联 JS 零语法错误
- [x] **Step 3**：在 `apps/desktop/src/renderer/src/styles/globals.css` 落地 Claude CDS 动效时长/曲线 Token、发丝边框/顶部高光/弥散阴影、手风琴、弹窗双曲线及 `prefers-reduced-motion` → 验证：`npm run build` CSS 无报错
- [x] **Step 4**：在 `apps/desktop/src/renderer/src/store/useAppStore.ts` 增加 `thinkingEnabled` / `thinkingEffort`（5 档）、`prewarmSettings()`（15s 冷却）及 `setSessionModel` / `setSessionPermissionMode` / `toggleSkill` / `updateFolderMountMode` 同步乐观更新 → 验证：`npm run typecheck` 通过
- [x] **Step 5**：改造 `Sidebar.tsx`（左上角 `Cowork / K8s / SSH` 3 图标切换器、`open-settings-btn` 悬停/聚焦预热、`cds-working-halo` 运行呼吸点、发丝边框） → 验证：单测断言兼容并通过
- [x] **Step 6**：改造 `ComposerCard.tsx`（20px 微光边框与顶部内高光、无边框幽灵工具按钮、空态向下弹出防裁剪、具体单模型分组 + 统一“扩展思考与 5 档推理强度”滑动轨道、`/` 命令面板） → 验证：单模型选中态与思考强度单测通过
- [x] **Step 7**：改造 `CoworkWorkspace.tsx`（无白线“为你推荐”编辑式列表 + `240ms` 悬停占位预览 + 换一组、单节点 `ComposerCard` 真 FLIP 滑落、流式滚动跟随、手风琴思考/工具折叠与气泡动效） → 验证：空态↔对话态切换与 jsdom 测试通过
- [x] **Step 8**：改造 `SettingsModal.tsx`（`role="dialog"`、双曲线进退场、500ms Settle Slot、切页 `scrollTop` 重置与 `cds-arrive`、`Ctrl+F` 全局设置搜索与琥珀扫光、刷新图标旋转）、`InspectorDrawer.tsx`（`side-panel-in` 与滑块）、`CommandPalette.tsx`、`TitleBar.tsx`、`App.tsx` → 验证：`SettingsModal` 全部 `data-testid` 用例通过
- [x] **Step 9**：补充 `apps/desktop/test/ui.smoke.test.tsx` 覆盖单模型选择、统一思考强度、乐观点击、左上角切换器与“为你推荐”，并运行 `npm run typecheck`、`npm test`、`npm run build` 及检查运行中的 `npm run dev` 热重载状态 → 验证：全部命令 0 报错通过

---

## 评审与结果记录

- **原型校验**：`navis-claude-motion-prototype.html` 内联 JS 语法校验通过，已移除 `#suggestions-list` 白色 `divide-y` 分隔线、修正空态向下弹出方向并拆分为单模型清单。
- **类型检查**：`npm run typecheck` 通过（`@navis/ipc-contract` 与 `@navis/desktop` 0 报错）。
- **单元测试**：`npm test` 全部通过（共 `7` 个测试文件、`25` 条用例：其中 `@navis/ipc-contract` `3/3`、`@navis/desktop` `22/22`，含 `ui.smoke.test.tsx` `5/5`）。
- **生产构建**：`npm run build`（`electron-vite build`）构建成功（`out/main/index.js` `159.27 kB`、`out/preload/index.cjs` `123.69 kB`、`out/renderer/index.html` `3.50 kB`、`out/renderer/assets/index-wpepxKZX.css` `50.72 kB`、`out/renderer/assets/index-Ckv4jQFm.js` `992.26 kB`）。

# Navis Cowork × Claude Desktop 19.9903.1 对话页交互改版落地计划

- **创建日期**：2026-12-14
- **依据规范**：`claude-desktop-conversation-spec.md` & `navis-claude-conversation-prototype.html`（已通过用户评审）
- **目标范围**：`apps/desktop/src/renderer/` 与 `apps/desktop/test/ui.smoke.test.tsx`

---

## 执行步骤与验证标准

- [x] **Step 1**：登记本计划文件并更新 `tasks/todo.md`「进行中」索引 → 验证：链接完整且历史记录完好
- [x] **Step 2**：升级 `apps/desktop/src/renderer/src/styles/globals.css`（对话区代码块头栏/Diff 色板、`cds-starburst-spin`、`cds-stream-caret`、`cds-assistant-prose` 光学对齐、`cds-msg-actions` 延迟/常驻规则及 `prefers-reduced-motion`） → 验证：`npm run build` CSS 无报错
- [x] **Step 3**：升级 `apps/desktop/src/renderer/src/components/MarkdownView.tsx`（代码块加工头栏 + `换行/不换行` 切换、安全外链渲染、`cds-assistant-prose` 光学缩进、流式输出 `streaming` 光标） → 验证：TypeScript 编译与换行单测通过
- [x] **Step 4**：重设计 `apps/desktop/src/renderer/src/components/ApprovalCard.tsx`（`ToolApproval` 与 `ElicitationCard` 沉稳加工质感、去焦虑告警边框、Diff 红绿着色、`1/Enter` / `2` / `Esc` 键盘快捷键、替代指令输入引导） → 验证：快捷键与现有审批单测通过
- [x] **Step 5**：重设计 `apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx`（`ClaudeStarburst` 工作星芒、统一 `TurnStatusGroup` 自动折叠步骤组、`UserMessageRow` 悬停复制、`AssistantMessageRow` 延迟/常驻 `MessageActions` 复制/重试/反馈/静默耗时提示、智能滚动锁定与悬浮 `↓ 回到底部` 胶囊、首包等待提示） → 验证：时间线自动折叠、重试与回到底部逻辑正确
- [x] **Step 6**：在 `apps/desktop/test/ui.smoke.test.tsx` 补充 `TurnStatusGroup`、`ApprovalCard` 快捷键、`MessageActions` 与 `CodeBlock` 单测，运行 `typecheck`、`test`、`build` 并收尾计划文档 → 验证：全部命令 0 报错通过

---

## 评审与结果记录

- **类型检查**：`npm run typecheck --workspace=@navis/desktop` 通过（`tsc -p tsconfig.node.json --noEmit && tsc -p tsconfig.web.json --noEmit` 0 报错）。
- **单元测试**：`npm run test --workspace=@navis/desktop` 通过（8 个测试文件、36 条用例全部通过，无未捕获异常）。
- **生产构建**：`npm run build --workspace=@navis/desktop`（`electron-vite build`）构建成功（`out/main/index.js` `208.70 kB`、`out/preload/index.cjs` `127.78 kB`、`out/renderer/index.html` `3.50 kB`、`out/renderer/assets/index-LYhZdB4L.css` `77.89 kB`、`out/renderer/assets/index-DnbkLt_7.js` `1,140.20 kB`）。

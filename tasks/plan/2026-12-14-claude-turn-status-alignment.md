# 1:1 逆向对齐 Claude Desktop 19.9903.1.0 `TurnStatus` 思考与步骤体系

- **创建日期**：2026-12-14
- **依据分析**：本机 `AnthropicPBC.Claude`（`19.9903.1.0`）`ion-dist.asar`（SHA-256 `1677f0f5732ab8b874d5631f8e207e721f4c9b6ccc7e194fa963851dc42fb86a`）离线静态逆向分析
- **目标范围**：`apps/desktop/src/renderer/src/styles/globals.css`、`apps/desktop/src/renderer/src/components/TurnStatus.tsx`、`apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx`、`apps/desktop/test/`

---

## 实施步骤与验证标准

- [x] **Step 1**：创建本计划文件并在 `tasks/todo.md`「进行中」顶部登记索引 → 验证：链接完整且历史记录完好
- [x] **Step 2**：升级 `apps/desktop/src/renderer/src/styles/globals.css`（修复 `.cds-chevron` / `.cds-chevron-right` 后代选择器串扰、对齐 `cds-shimmer-text-shine` 关键帧、新增 `.cds-row-line` / `.cds-step-card` / `.cds-step-divider` / `.cds-row-panel` / `.cds-morph-enter` 及 `prefers-reduced-motion` 支持） → 验证：CSS 构建 0 警告 0 报错
- [x] **Step 3**：新建 `apps/desktop/src/renderer/src/components/TurnStatus.tsx`，1:1 实现 Claude Desktop `TurnStatus` 体系（`ExpansionStore` 用户控制默认折叠、`segmentSettled` + `useTrailingHold` + `useSettledFace` 三层防抖、`StatusMark` 星芒退场、`DisclosureCaret` 独立旋转、`RowLabel` 形变、`ElapsedCounter` 5s 实时计时器、`StepCard` 单步融合与异常结果词、`useRestoreFocusOnClose`） → 验证：TypeScript 类型检查通过
- [x] **Step 4**：改造 `apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx`，接入 `TurnStatusGroup` 与 `PendingTurnStatus`，修正 `showPendingThinking` 单一归属条件（`lastBlock?.kind !== "work_group"`） → 验证：`npm run typecheck` 0 报错
- [x] **Step 5**：更新 `apps/desktop/test/ui.smoke.test.tsx` 并新增 `apps/desktop/test/turnStatus.test.tsx`（覆盖默认折叠、多步工具空窗期 0 闪烁、`useSettledFace`、`useTrailingHold`、`useElapsedSeconds`、`extractThinkingSummary`、`useRestoreFocusOnClose` 等） → 验证：全部测试通过
- [x] **Step 6**：运行全量 `npm run typecheck`、`npm test`、`npm run build`，勾选计划并更新 `tasks/todo.md` → 验证：全部命令 0 报错通过

---

## 评审与验证结果

### 1. 根因定位
1. 旧版 `TurnStatusGroup` 将 `isActive` 绑定到单条条目的 `streaming`/`running`/`awaiting_approval` 状态并自动调用 `setExpanded(isActive)`；多步工具调用之间 `tool.result` → 下一条 `tool.call`/`thinking.delta` 的瞬时状态空窗期导致卡片反复自动展开/折叠，同时底部 `showPendingThinking` 指示器与 `TurnStatusGroup` 抢占挂载。
2. `globals.css` 原先使用后代选择器 `[data-expanded="true"] .cds-chevron-right` / `.cds-chevron`，导致外层展开时内部折叠子步骤的箭头被连带旋转。

### 2. 1:1 移植自 Claude Desktop `19.9903.1.0`（`ion-dist.asar`）的核心机制
- **展开状态严格由用户控制（`ExpansionStore` / `useExpansionOpen`）**：默认折叠（`false`），外部按 `${sessionId}:${blockId}` 持久化，不随任务执行自动开合。
- **三层抗闪烁稳态引擎**：
  1. `segmentSettled`（`!isTurnRunning || !isLastBlock`）+ `useTrailingHold`（`1200ms` 尾保持）消除工具间隔期间误判为 `done`。
  2. `useSettledFace` 对 `busy -> busy` 切词施加 `2000ms`（0 步时 `650ms`）最小驻留时间，`busy <-> done/blocked/pending` 与 `"正在思考…"` → 首条工具保持 `0ms` 即时切换。
  3. 单一归属：`lastBlock?.kind !== "work_group"` 时才渲染 `PendingTurnStatus`。
- **视觉与交互原语**：`StatusMark`（完成后 400ms 收缩退场、消除零跳动间距）、`DisclosureCaret`（仅受自身 `open` 驱动）、`RowLabel`（60ms 出 / 150ms + 30ms 入单格形变）、`ElapsedCounter`（>=5s 显示实时秒表）、`StepCard`（单步思考/工具直接融合、隐藏正常步骤“完成/执行中”噪声徽章，仅保留失败/拒绝/等待审批/中止结果词）、`useRestoreFocusOnClose`、`keepMounted` + `aria-hidden` + `visibility` 过渡。

### 3. 评审期间发现并修复的细节问题
- 修复 `useSettledFace` 在 `"正在思考…" -> 首条工具`（`minMs=0`）时将 `armed` 置为 `false` 导致后续 `tool #1 -> tool #2` 丢失 `2000ms` 驻留的缺陷，并移除渲染期 ref 副作用写入，新增单元测试覆盖完整时序。
- 调整 `TurnStatusGroup` 与 `PendingTurnStatus` 中 `StatusMark` 与标签容器结构，消除 `gap-1.5` 与 `marginInlineEnd: 6px` 叠加及卸载时的 6px 横向跳动。
- 为 `keepMounted` 折叠面板补充 `aria-hidden={!open}` 与延迟 `visibility: hidden` 过渡，并删除 `globals.css` 重复的 `@keyframes cds-morph-in` 定义。

### 4. 全量验证命令结果
- `npm run typecheck`：退出码 `0`（`@navis/ipc-contract` 与 `@navis/desktop` `tsconfig.node.json` + `tsconfig.web.json` 0 错误）。
- `npm test`：退出码 `0`：
  - `@navis/ipc-contract`：1 个测试文件，3/3 通过；
  - `@navis/desktop`：10 个测试文件，52/52 通过（含 `test/turnStatus.test.tsx` 8 项与 `test/ui.smoke.test.tsx` 15 项）。
- `npm run build`：退出码 `0`（`@navis/ipc-contract`、`@navis/desktop` main/preload/renderer 全量构建成功，0 警告 0 报错）。

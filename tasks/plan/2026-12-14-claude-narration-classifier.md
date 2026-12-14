# 1:1 移植 Claude Desktop 19.9903.1.0 过渡旁白分类器（`EVF` / `q42`）与流式防闪缓冲（`pendingProseAfter`）

- **创建日期**：2026-12-14
- **依据分析**：本机 `AnthropicPBC.Claude`（`19.9903.1.0`）`ion-dist.asar`（`assets/v1/cbf222ddf-C6zpKCzm.js`、`assets/v1/ce7768a40-DwwDtEJi.js`、`assets/v1/c3e2391e3-DkGlLsj1.js`）
- **目标范围**：`apps/desktop/src/renderer/src/lib/narrationClassifier.ts`、`apps/desktop/src/renderer/src/components/TurnStatus.tsx`、`apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx`、`apps/desktop/test/`

---

## 实施步骤与验证标准

- [x] **Step 1**：创建本计划文件并在 `tasks/todo.md`「进行中」顶部登记索引 → 验证：链接完整且历史记录完好
- [x] **Step 2**：新建 `apps/desktop/src/renderer/src/lib/narrationClassifier.ts`，逐字 1:1 移植 Claude Desktop `19.9903.1.0` 旁白分类器（17 维特征 logistic 回归权重 `HK`/`$b`、CJK/泰/高棉权重统计 `I_`、中/日/英续写前缀检测 `eW5`/`ESm`/`sPE`、悲观尾部保底 `j5A`/`c5X`、号码保护 `ZV`、`fqB`/`psN`/`q42` 折叠与安全兜底） → 验证：TypeScript 类型检查通过
- [x] **Step 3**：在 `apps/desktop/src/renderer/src/components/TurnStatus.tsx` 新增 `useTimedHold`（6000ms `m_`）与 `TurnStatusGroup` `pendingProseAfter` 状态保持 → 验证：试探性吐字期间 `TurnStatus` 保持 `busy` 不闪退 `done`
- [x] **Step 4**：在 `apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx` `buildRenderBlocks` 中按轮次切片接入 `classifyTurnNarration` 与 `pendingProseAfter`/`pendingFold`，并在 `AssistantMessageRow` 挂载 `data-pending-fold` → 验证：短旁白折入步骤组、实质性阶段结论保留在外且试探段防闪
- [x] **Step 5**：新增 `apps/desktop/test/narrationClassifier.test.ts` 并更新 `apps/desktop/test/turnStatus.test.tsx` 与 `apps/desktop/test/ui.smoke.test.tsx` → 验证：全部单元测试与冒烟测试通过
- [x] **Step 6**：运行全量 `npm run typecheck`、`npm test`、`npm run build`，勾选计划并更新 `tasks/todo.md` → 验证：全部命令退出码 0

---

## 评审与验证结果

### 核心对齐内容（1:1 移植 Claude Desktop `19.9903.1.0`）
1. **逐字移植过渡旁白评分模型（[narrationClassifier.ts](file:///e:/project/navis/apps/desktop/src/renderer/src/lib/narrationClassifier.ts)）**：
   - 完整保留 `NARRATION_WEIGHTS`（17 维）与 `NARRATION_BIAS`（`-1.514097381`），精确实现 CJK/泰/高棉字符与词数加权统计（`I_`）、中/日/英续写短语前缀表 `CJK_CONTINUATION_PREFIXES`（含流式单字前缀匹配）与排除列表 `CJK_CONTINUATION_EXCLUSIONS`（如 `"现在的"`、`"我先前"`）。
   - 精确实现流式尾部悲观保底评分（`buildTailFloorShape` / `j5A`）：在文本刚吐出少量字且尚未确定是否后续调工具时，暂标为 `pendingIds`；只有当文本本身足够长、带标题/列表或包含实质内容时通过 `earlyShownTail` 提前转正显示；若包含电话号码（`hasNumberToCall`）或属于首个工具前的开场导语（`findLeadingTextIndex`），绝不折叠。
   - 安全兜底：已结束的轮次若所有文本都判为可折叠，自动保留最长一段文本不折叠。
2. **`pendingProseAfter` 与 `6000ms` 最长保持护栏（[TurnStatus.tsx](file:///e:/project/navis/apps/desktop/src/renderer/src/components/TurnStatus.tsx)）**：
   - 移植 `useTimedHold(..., 6000)`（`m_`），当 `TurnStatusGroup` 后紧跟处于 `pendingFold` 的试探性文本时保持 `data-state="busy"`，防止“闪回完成态又切回运行态”的闪烁；试探文本转正或后续工具落地后立即释放结算。
3. **按轮次切片分类与渲染联动（[CoworkWorkspace.tsx](file:///e:/project/navis/apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx)）**：
   - `buildRenderBlocks(timeline, isRunning)` 按 `user` / `turn_done` 边界切片并对每轮独立执行 `classifyTurnNarration`；被判折叠的短旁白收进相邻 `work_group` 由 `NoteStepRow` 呈现，实质性阶段汇报则留在主时间线展示并拆分前后工作组；试探文本渲染 `data-pending-fold="true"` 并隐藏 `MessageActions`。

### 全量验证命令结果
- `npm run typecheck`：退出码 `0`（`@navis/ipc-contract` 与 `@navis/desktop` node + web 0 错误）。
- `npm test`：退出码 `0`：
  - `@navis/ipc-contract`：1 个测试文件，3/3 通过；
  - `@navis/desktop`：11 个测试文件，67/67 通过（含 `test/narrationClassifier.test.ts` 7 项、`test/turnStatus.test.tsx` 14 项、`test/ui.smoke.test.tsx` 17 项）。
- `npm run build`：退出码 `0`（`@navis/ipc-contract` 与 `@navis/desktop` main/preload/renderer 全量构建成功）。

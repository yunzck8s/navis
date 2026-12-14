# Codex 思考强度切换（ModelPickerPowerSlider + 双视图形变弹层）逆向与落地计划

- **创建日期**：2026-12-14
- **逆向来源**：本机安装的官方 Codex Webview（`C:\Users\rocket\.vscode\extensions\openai.chatgpt-26.1021.22027-win32-x64\webview`，Artifact SHA-256：`b4e6a02dae9d0cb27255d4c27e558887843ed9b04dbe76ac4b3878dfbb7aea6f`）
- **REA Evidence IDs**：
  - `ev_f50c00e18c6074dd168ab5be2f6cf5c70e1339c1200fc8dd3539b244d09d4f2b`（Summary：`ev_46cc7044678ff474ac80b3770fc760382518591015882ce78280499aa8d49a3c`）
  - `ev_856406d96ccb92015a4d6eb229aafda8b383cdc16f404103929c798aea4da6f5`（Summary：`ev_550243496e05c2ab4b06c7b62e2e4a708dc692f5af8712dd839b366b3622bd1a`）
- **目标范围**：`apps/desktop/src/renderer/src/styles/globals.css`、`apps/desktop/src/renderer/src/components/CodexPowerSlider.tsx`、`apps/desktop/src/renderer/src/components/ComposerCard.tsx`、`apps/desktop/test/ui.smoke.test.tsx`

---

## 执行步骤与验证标准

- [x] **Step 1**：登记本计划文件并更新 `tasks/todo.md`「进行中」索引 → 验证：链接完整且历史记录完好
- [x] **Step 2**：在 `apps/desktop/src/renderer/src/styles/globals.css` 新增 Codex 色彩 Token、`@property`、触发器模糊渐变、双视图高度形变、Power Slider 几何与极限档三重特效样式及 `prefers-reduced-motion` 规则 → 验证：`npm run build` CSS 无报错
- [x] **Step 3**：新建 `apps/desktop/src/renderer/src/components/CodexPowerSlider.tsx`（渐进大脑 SVG、模糊渐变文本、WebGL 12 节点高斯等离子流体、14 颗轨道星尘、16 颗径向爆裂粒子、边缘补偿几何滑块与拖拽/滚轮/键盘支持） → 验证：`npm run typecheck` 通过
- [x] **Step 4**：重构 `apps/desktop/src/renderer/src/components/ComposerCard.tsx`，接入 `CodexEffortMorphLabel` 触发器与 `simple` / `advanced` 双视图形变弹层 → 验证：`npm run typecheck` 通过且触发器与列表交互完整
- [x] **Step 5**：更新 `apps/desktop/test/ui.smoke.test.tsx`，覆盖双视图切换、极限档爆裂粒子、键盘升降档、思考开关与模型切换 → 验证：`npm test` 全部通过
- [x] **Step 6**：运行 `npm run typecheck`、`npm test`、`npm run build`，整理评审记录并归档至 `tasks/todo.md`「已完成」 → 验证：全部命令 0 报错通过

---

## 评审与结果记录

- **逆向结论与适配边界**：
  - 官方 Codex Webview 使用 `access-row-56c64d268a49.js`（`It`/`Sr`/`hr`/`Ui`/`mi`）与 `effects-332c44414c50.js`（`max-fill`、`max-track-particles`、`max-burst`）实现思考强度切换，核心特征包括触发器 4px 模糊遮罩交叉变形、双视图形变弹层（`ResizeObserver` 测量 + `320ms cubic-bezier(.19,1,.22,1)` 高度过渡 + 错峰位移）、精确边缘补偿胶囊滑块（`qt(p)`/`Kt(p, max)`）以及极限档三重特效（12 节点 WebGL 高斯等离子流体 + 14 颗星尘 + 16 颗径向爆裂粒子）。
  - Navis 落地时保持了现有 `thinkingEnabled` / `thinkingEffort`（`"min" | "low" | "med" | "high" | "max"`）状态契约与无新 npm 依赖原则，左侧槽位适配为扩展思考开关，右侧槽位适配为打开模型设置，并在无 WebGL 环境自动降级为蓝紫渐变。
- **类型检查**：`npm run typecheck` 通过（`@navis/ipc-contract` 与 `@navis/desktop` 0 报错）。
- **单元测试**：`npm test` 全部通过（共 `7` 个测试文件、`25` 条用例：其中 `@navis/ipc-contract` `3/3`、`@navis/desktop` `22/22`，含 `test/ui.smoke.test.tsx` `5/5`）。
- **生产构建**：`npm run build`（`electron-vite build`）构建成功（`out/main/index.js` `159.27 kB`、`out/preload/index.cjs` `123.69 kB`、`out/renderer/index.html` `3.50 kB`、`out/renderer/assets/index-iy18Rchx.css` `67.48 kB`、`out/renderer/assets/index-DQIu5P7y.js` `1,044.12 kB`）。

---

## 后续跟进：5 档能量配色 + 粒子传输流 + 极限档闪电特效

- **确认决策**：粒子传输方向自左向右（流入滑块）；极限档驻留微电弧克制偶发（`1600–3400ms`）。
- [x] **Step 1**：登记跟进计划步骤
- [x] **Step 2**：更新 `globals.css` 落地 5 档 `--effort-*` Token、全档位着色选择器、粒子传输流动画、2D Canvas 闪电层与滑块微闪电/电晕样式 → 验证：`npm run build` CSS 无报错
- [x] **Step 3**：升级 `CodexPowerSlider.tsx` 导出 `TIER_VISUAL_CONFIG`、实现 `CodexTransmissionStream` 与 `CodexLightningOverlay`、并接入滑块闪电徽记 → 验证：`npm run typecheck` 通过
- [x] **Step 4**：同步 `ComposerCard.tsx` 触发器与弹层 5 档着色 → 验证：`npm run typecheck` 通过
- [x] **Step 5**：补充 `ui.smoke.test.tsx` 断言（各档位 `data-effort`、`codex-transmission-stream`、`codex-lightning-canvas`、`codex-thumb-bolt`） → 验证：`npm test` 全部通过
- [x] **Step 6**：运行 `npm run typecheck`、`npm test`、`npm run build` 并补写跟进评审记录 → 验证：全部 0 报错通过

### 跟进验证结果

- **类型检查**：`npm run typecheck` 通过（`@navis/ipc-contract` 与 `@navis/desktop` 均 0 报错）。
- **单元测试**：`npm test` 全部通过（共 `7` 个测试文件、`25` 条用例：其中 `@navis/ipc-contract` `3/3`、`@navis/desktop` `22/22`，含 `test/ui.smoke.test.tsx` `5/5`）。
- **生产构建**：`npm run build`（`electron-vite build`）构建成功（`out/renderer/assets/index-BMmHHpcr.css` `72.69 kB`、`out/renderer/assets/index-BF7LD4Xr.js` `1,053.33 kB`）。

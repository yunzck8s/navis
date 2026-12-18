# Navis 视觉设计系统规范（Visual Design System Specification）

> **版本**：v2.0（面向 Pi Runtime 演进与三工作区视觉重构）  
> **适用技术栈**：Electron 45 · React 19 · Tailwind CSS v4 (`@tailwindcss/vite`) · `@fontsource-variable/*` · `lucide-react@^1.91.0` · Dockview · xterm.js · Monaco Editor  
> **目标平台**：Windows 10/11（主平台，Mica / ClearType 100–150% DPI）+ macOS（次平台，Vibrancy / Retina）  
> **设计方法论锚点**：[`Leonxlnx/taste-skill`](https://github.com/Leonxlnx/taste-skill)（Anti-AI-Slop 高品味克制原则）、[`nextlevelbuilder/ui-ux-pro-max-skill`](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)（Design-First 体系化设计与开发者工具仪表盘规范）、[`fontsource/fontsource`](https://github.com/fontsource/fontsource)（100% 离线自托管可变字体）、[`lucide-icons/lucide`](https://github.com/lucide-icons/lucide)（光学一致图标工程）

---

## 目录

1. [现状诊断：当前 Navis 的品味与 Anti-AI-Slop 审计](#1-现状诊断当前-navis-的品味与-anti-ai-slop-审计)
2. [品牌美学方向：精密航海仪 × 沉静编辑室](#2-品牌美学方向精密航海仪--沉静编辑室)
3. [双主题色彩架构（Light & Dark · OKLCH + Hex Fallback + 原生窗口材质）](#3-双主题色彩架构light--dark--oklch--hex-fallback--原生窗口材质)
4. [离线字体排版系统（`@fontsource-variable/*` 与中英混排工程）](#4-离线字体排版系统fontsource-variable-与中英混排工程)
5. [图标工程体系（`lucide-react` 规范与完整语义图标字典）](#5-图标工程体系lucide-react-规范与完整语义图标字典)
6. [空间、材质、双密度与核心组件文法](#6-空间材质双密度与核心组件文法)
7. [分阶段落地路线图与视觉验收门禁](#7-分阶段落地路线图与视觉验收门禁)

---

## 1. 现状诊断：当前 Navis 的品味与 Anti-AI-Slop 审计

“现在的 Navis 看不出设计感”并非因为缺少样式代码——恰恰相反，[`globals.css`](file:///e:/project/navis/apps/desktop/src/renderer/src/styles/globals.css) 已有 **1,950 行** CSS。根因在于当前视觉是由 **四个互不协调的设计片段拼接而成**，叠加了多项典型的 AI 生成 UI 陋习（AI Slop）。以下按 `taste-skill` 与 `ui-ux-pro-max-skill` 核心准则逐条取证：

### 1.1 代码级视觉诊断清单（Evidence-Based Audit）

| # | 现状问题与精确代码证据 | 违背的核心准则 | 视觉症状与根因 | 重构目标（Before → After） |
|---|---|---|---|---|
| **1** | **AI 紫色霓虹与等离子粒子滥用**<br>`globals.css:118,128-129,205,215-216` 定义 `--codex-purple: #924ff7`、`--effort-max-grad: linear-gradient(90deg, #6D28D9, #9333EA, #A855F7)`；`globals.css:1611-1815` 含紫色电晕脉冲 `codex-corona-pulse`、WebGL 紫色等离子填充与 16 颗紫色爆裂粒子；`globals.css:1930-1938` 欢迎页罗盘带 `42px` 蓝色呼吸光晕。 | `taste-skill`：**Purple Glow / Lila Ban**（严禁 AI 紫蓝渐变与霓虹光晕）<br>`ui-ux-pro-max-skill`：开发者工具严禁消费级炫光渐变与持续干扰动画 | 一眼暴露“套壳 AI 应用 / 炫技 Demo”廉价感，与生产集群运维所需的冷静、克制气质严重割裂。 | 全面移除紫色霓虹光晕、等离子特效与欢迎页大面积呼吸 Halo；推理强度改用精密仪器刻度色谱（Slate → Sage → Petrol → Amber → Copper-Crimson）。 |
| **2** | **四重品牌人格分裂（无原创品牌色）**<br>同时存在：泛用 SaaS 皇家蓝 `--accent: #3B66F5` (`globals.css:79`)、直搬 Claude 陶土橙 `--claude: #C96442` (`globals.css:83`) + `ClaudeStarburst` 组件 (`TurnStatusPrimitives.tsx:16`) + K8s 内存条用 `--claude` (`ClusterOverview.tsx:176`)、Codex 蓝紫 (`globals.css:117-118`)、以及 `navis.svg` 的亮青电光蓝 (`#0094FA → #21D4FF`)。 | `taste-skill`：**Safe Startup Royal Blue Ban** & **Cohesive Brand Register**<br>`ui-ux-pro-max-skill`：单产品仅允许 1 个主品牌色 + 受控语义色 | 用户在不同区域分别看到“通用 SaaS 蓝”“山寨 Claude 橙”“Codex 紫”，缺乏属于 Navis 自身的品牌记忆点。 | 确立唯一品牌主色 **深海霁青 (Pelagic Teal)**；彻底删除 `--claude` / `--codex-*` 命名，用 **3 个克制的工作区矿物标识色** 与 `NavisBearingMark` 建立独立品牌识别。 |
| **3** | **零本地打包字体，Windows 下全面回退默认系统字体**<br>`apps/desktop/package.json` 无任何 `@fontsource/*` 依赖，但 `App.tsx:29-45` 与 `globals.css:249-289` 声明了 `"Inter"`、`"JetBrains Mono"`、`"Atkinson Hyperlegible"`、`"Noto Sans SC"`。 | `taste-skill`：**Banned Default Fonts**（禁用 `Inter` / `Arial` / 默认系统字体回退）<br>`ui-ux-pro-max-skill`：字体必须与产品气质匹配且确定性加载 | 绝大多数 Windows 用户未安装 Inter / JetBrains Mono / Atkinson Hyperlegible，实际渲染全部回退到老旧的 `Microsoft YaHei UI` + `Consolas`，字重断层、数字不齐、设置项“高可读性字体”名存实亡。 | 通过 `@fontsource-variable/*` 100% 离线打包 **5 件套可变字体（Geist Variable + JetBrains Mono Variable + Newsreader Variable + Atkinson Hyperlegible Next Variable + Noto Sans SC Variable）**（已锁定决策 1B），彻底消除 Windows `Microsoft YaHei` 与默认系统字体主力回退。 |
| **4** | **原生窗口 Mica / Vibrancy 材质被 100% 不透明底色完全遮死**<br>`main/index.ts:150-152` 已开启 `backgroundColor: "#00000000"` + Win `backgroundMaterial: "mica"` / Mac `vibrancy: "sidebar"`，`ipcHandlers.ts:263` 已下发 `windowMaterial`；但整个 `renderer/src` 对 `windowMaterial` 的引用数为 **0**，`App.tsx:272` 与 `Sidebar.tsx:54` 直接铺满不透明实色。 | 桌面原生工艺（Apple HIG / Fluent 2）：窗口框架材质与内容画布分离 | 应用看起来像套壳网页（Electron Web Wrapper），毫无原生 Windows 11 / macOS 桌面软件的通透层次感。 | 将 `windowMaterial` 挂载到 `<html data-window-material="mica|vibrancy|none">`，仅让 Sidebar 与 TitleBar 透出受控半透明材质；主内容画布、Dockview、终端保持 100% 实色高对比。 |
| **5** | **硬编码颜色碎片与浅色模式 WCAG 对比度灾难**<br>`SubagentTreeCard.tsx:10-15` 硬编码深色浅粉前景色 `#6DC997` / `#7BA7F7` / `#B18CFF`（浅色模式对比度仅 **2.1:1**，严重不达标！）；`ai-elements/terminal.tsx:57,250` 硬编码 `bg-zinc-950` / `text-zinc-400`；`Sidebar.tsx:340-341` 硬编码 `bg-red-500` / `bg-blue-500`；10 个高饱和彩虹 `--k8s-cat-*` (`globals.css:132-141,219-228`) 与 `opsTheme.ts` 的低饱和矿物色互相打架。 | `ui-ux-pro-max-skill`：**WCAG AA/AAA Contrast Discipline** & **Zero Random Gray/Hue Drift** | 浅色模式文字发虚难以阅读；K8s 导航侧栏呈“幼儿园彩虹色”；不同面板灰阶冷暖不一（Warm Stone 与 Cool Zinc 混杂）。 | 100% 消灭硬编码 Tailwind 颜色与冷灰 Zinc；所有前景色/徽章通过 OKLCH 数学验算，双主题全量 ≥ WCAG AA（4.5:1）；K8s 分类收敛为 **4 族矿物语义色**。 |
| **6** | **双套冲突的基础组件库 & 图标描边无治理**<br>同时存在 `components/ui/Button.tsx` (`h-6/7/8`, `cds-*`, `rounded-lg`) 与 `components/shadcn/button.tsx` (`h-9/10`, `rounded-md`, `ring-[3px]`) 两套按钮体系；`lucide-react` 全量使用默认 `strokeWidth={2}`，但自定义 SVG 混用 `1.33` / `1.6` / `1.85` / `2` (`CodexPowerSlider.tsx:110`, `SshMonitorCards.tsx:45`, `ComposerCard.tsx:69`)。 | `taste-skill`：**Strict Scale & Optical Discipline**<br>`lucide-icons/lucide`：统一光学描边比例 | 不同弹窗与工作区的按钮高度、圆角、焦环、图标粗细完全不统一，缺乏工业设计精密感。 | 统一单一组件原语与圆角嵌套公式（`R_outer = R_inner + padding`）；建立 5 档 Lucide `size / strokeWidth` 治理矩阵与 `<NavisIcon />` 包装层。 |
| **7** | **缺乏双密度文法，且局部存在卡片套卡片疲劳**<br>Cowork 对话、K8s 资源表、SSH 主机表共享相同的字体/间距直觉，缺少显式 `Editorial Airy` vs `Precision Compact` 双密度切换；`TurnStatusGroup` 展开后 `StepCard` → `ToolBody` → `Diff` 存在三层圆角/边框叠加；弹窗/输入框阴影与高光边在明暗模式下未区分光学物理。 | `taste-skill`：**No Cards-in-Cards-in-Cards Hell** & **Calibrated `VISUAL_DENSITY`**<br>`ui-ux-pro-max-skill`：开发者工具须最大化有效数据密度且消除视觉噪声 | 长对话与运维大表信息层级糊成一团；卡片套卡片挤压有效视口并制造视觉焦虑。 | 建立显式双密度 CSS 变量契约；消除冗余嵌套边框（改用 1px Hairline 分割线与表面亮度阶梯 Surface 1→3 区分层级）。 |

---

## 2. 品牌美学方向：精密航海仪 × 沉静编辑室

### 2.1 核心定位（Precision Instrument × Calm Editorial Studio）

**Navis**（拉丁语“航船 / 领航者”）的核心场景极其独特：它同时承载**人类与 AI 的长文深度协作（Cowork）**与**生产级 Kubernetes / Linux 主机运维（Ops）**。

因此，Navis 的设计语言不能照搬冰冷极客的纯黑终端，也不能照搬花哨的 AI SaaS 营销页，而应锚定在 **Linear 的结构精密 × Raycast 的操作利落 × Warp 的现代终端克制 × 建筑手稿编辑室的纸张温润** 四者交汇处：

1. **温润中性基调，而非惨白或死黑**：放弃刺眼 `#FFFFFF` / 纯黑 `#000000` / 泛蓝冷灰 `#0F172A`，全套中性色锚定在 **极低彩度暖石色相（OKLCH `H = 75°–85°`, `C = 0.002–0.009`）**。浅色如「温润宣石（Warm Alabaster）」，深色如「哑光阳极曜石（Machined Obsidian）」，长时间盯屏看 YAML/日志与长文对话都不刺眼。
2. **唯一品牌主色——深海霁青（Pelagic Teal, `H = 215° / 208°`）**：灵感源自精密航海海图与深海罗盘墨水。它彻底跳脱了 AI 产品烂大街的“皇家蓝 `#3B66F5`”与“霓虹紫 `#7C3AED`”，沉稳、理性、具有极强专业辨识度与工具信任感。
3. **60 / 30 / 10 视觉权重律**：
   - **60% 中性画布与表面阶梯**（Canvas + Surface 1–3，提供视觉呼吸感）
   - **30% 清晰墨色排版与 1px 精密发丝线**（Ink Primary–Muted + Hairline Border，构成骨架）
   - **10% 克制的品牌色、工作区点缀与运维风险信号**（仅出现在主操作、焦点状态、活跃导航与异常告警上）
4. **品牌徽标与工作态印记重塑**：
   - **`navis.svg` 色彩校准**：保留罗盘双针的几何辨识度，将原电光青蓝渐变 (`#3B66F5 → #21D4FF`) 升级为 **深海霁青 (`#0F6475 → #5ABFCE`) + 罗盘赤铜微针尖 (`#A04E28 → #E8956D`)**；在窄标题栏/托盘图标等高密度场景提供单色阳极灰/墨色变体。
   - **退役 `ClaudeStarburst`，启用 `NavisBearingMark`**：将 `TurnStatusPrimitives.tsx` 中的 `ClaudeStarburst` 替换为 Navis 专属的 **4 方位精密罗盘准星（14×14px, `strokeWidth={1.65}`）**，工作态采用平稳阻尼微旋，彻底脱离对外部竞品的视觉寄生。

### 2.2 校准控制旋钮（Adapted from `taste-skill` & `ui-ux-pro-max-skill`）

为防止后续页面与新功能重新滑向“通用 AI 模板”，所有界面设计必须受控于以下三个全局刻度：

| 校准旋钮 | 设定值 | 约束含义 |
|---|---|---|
| **`DESIGN_VARIANCE`** | `3 / 10`（Ops 运维壳层）<br>`5 / 10`（Cowork 空态/展示页） | 桌面工具优先保证可预测性与肌肉记忆；仅在 Cowork 空态、Artifact 展示与概览指标区允许轻度编辑排版呼吸感，禁止无意义的斜切/波浪/装饰性背景块。 |
| **`VISUAL_DENSITY`** | **双密度切换**<br>Cowork：`4 / 10`（Editorial Airy）<br>K8s / SSH：`8.5 / 10`（Precision Compact） | 通过工作区根容器的 `data-density="editorial" \| "compact"` 精确切换行高、内边距、字号与表行高度，既不让对话显得拥挤，也不让 K8s 资源表浪费像素。 |
| **`MOTION_INTENSITY`** | `4 / 10`（Physical & Purposeful） | 仅保留物理弹簧反馈与状态过渡（详见配套规范 [`2026-12-17-navis-motion-and-feedback-spec.md`](file:///e:/project/navis/docs/design/2026-12-17-navis-motion-and-feedback-spec.md)），严禁闲置态大光晕呼吸、粒子喷射、无信息增量的彩虹扫光。 |

---

## 3. 双主题色彩架构（Light & Dark · OKLCH + Hex Fallback + 原生窗口材质）

所有色彩 token 均在 **OKLCH 感知均匀色彩空间** 设计，且 **100% 经过数学验算处于 sRGB 色域内（零色域裁切）**，确保 macOS Display P3 与 Windows sRGB 屏幕呈现高度一致的明度与对比度。

### 3.1 中性表面、边框与墨色体系（Surface · Border · Ink）

| Token | 语义用途 | Light「温润宣石」OKLCH / Hex | Dark「哑光曜石」OKLCH / Hex | Light 对比度 (vs Canvas) | Dark 对比度 (vs Canvas) |
|---|---|---|---|---|---|
| `--bg-canvas` | 主工作画布（对话流、表体、编辑器底） | `oklch(0.980 0.005 85)` / `#FAF8F5` | `oklch(0.196 0.004 75)` / `#161513` | `1.00` (基准) | `1.00` (基准) |
| `--bg-sidebar` | 左侧主导航栏与右侧检查抽屉底（实色回退值） | `oklch(0.955 0.007 85)` / `#F2F0EB` | `oklch(0.168 0.004 75)` / `#100F0D` | — | — |
| `--bg-surface-1` | 一级凹陷/分组面（表头、折叠面板底、分区槽） | `oklch(0.966 0.006 85)` / `#F6F3EF` | `oklch(0.222 0.004 75)` / `#1C1B19` | — | — |
| `--bg-surface-2` | 二级控件面（用户气泡、分段槽、默认芯片） | `oklch(0.942 0.007 85)` / `#EEEBE7` | `oklch(0.254 0.005 75)` / `#242220` | — | — |
| `--bg-surface-3` | 三级按压/高亮面（激活态背景、强烈悬停） | `oklch(0.914 0.008 85)` / `#E5E2DD` | `oklch(0.292 0.005 75)` / `#2D2B29` | — | — |
| `--bg-elevated` | 浮层卡片面（Composer、ApprovalCard、Modal、次按钮） | `oklch(0.996 0.002 85)` / `#FEFEFC` | `oklch(0.238 0.004 75)` / `#201F1D` | — | — |
| `--bg-glass` | 浮出层毛玻璃面（Popover、命令面板、下拉菜单） | `oklch(0.992 0.003 85 / 0.86)` / `rgba(253,252,250,0.86)` | `oklch(0.228 0.004 75 / 0.84)` / `rgba(30,29,27,0.84)` | — | — |
| `--bg-code` | 代码块、YAML 预览、工具输入输出面 | `oklch(0.958 0.006 85)` / `#F3F1ED` | `oklch(0.174 0.004 75)` / `#11100E` | — | — |
| `--bg-terminal` | xterm.js SSH / Pod Exec 终端专用画布 | `oklch(0.962 0.005 85)` / `#F4F2EF` | `oklch(0.164 0.004 75)` / `#0F0E0C` | — | — |
| `--bg-hover` | 透明叠层悬停态（列表行、幽灵按钮） | `oklch(0.195 0.007 75 / 0.045)` / `rgba(23,20,17,0.045)` | `oklch(0.935 0.006 85 / 0.055)` / `rgba(235,233,229,0.055)` | — | — |
| `--bg-active` | 透明叠层选中/按下态 | `oklch(0.195 0.007 75 / 0.080)` / `rgba(23,20,17,0.080)` | `oklch(0.935 0.006 85 / 0.095)` / `rgba(235,233,229,0.095)` | — | — |
| `--bg-scrim` | 模态对话框遮罩 | `oklch(0.195 0.007 75 / 0.28)` / `rgba(23,20,17,0.28)` | `oklch(0.080 0.003 75 / 0.56)` / `rgba(6,5,4,0.56)` | — | — |
| `--border-hairline` | 区域发丝分割线（TitleBar、Sidebar、表行） | `oklch(0.195 0.007 75 / 0.065)` / `rgba(23,20,17,0.065)` | `oklch(0.935 0.006 85 / 0.065)` / `rgba(235,233,229,0.065)` | — | — |
| `--border-subtle` | 弱轮廓（卡片内部、代码块、徽章描边） | `oklch(0.195 0.007 75 / 0.095)` / `rgba(23,20,17,0.095)` | `oklch(0.935 0.006 85 / 0.095)` / `rgba(235,233,229,0.095)` | — | — |
| `--border-default` | 标准控件边框（输入框、次按钮、选择框） | `oklch(0.195 0.007 75 / 0.140)` / `rgba(23,20,17,0.140)` | `oklch(0.935 0.006 85 / 0.145)` / `rgba(235,233,229,0.145)` | — | — |
| `--border-strong` | 强化轮廓（悬停输入框、拖拽边界、高光框） | `oklch(0.195 0.007 75 / 0.220)` / `rgba(23,20,17,0.220)` | `oklch(0.935 0.006 85 / 0.230)` / `rgba(235,233,229,0.230)` | — | — |
| `--ink-primary` | 主正文、标题、关键指标 | `oklch(0.195 0.007 75)` / `#171411` | `oklch(0.935 0.006 85)` / `#EBE9E5` | **17.27:1 (AAA)** | **15.08:1 (AAA)** |
| `--ink-secondary` | 次正文、导航非激活态、辅助说明 | `oklch(0.425 0.009 75)` / `#514E49` | `oklch(0.745 0.008 80)` / `#AFACA7` | **7.83:1 (AAA)** | **8.06:1 (AAA)** |
| `--ink-tertiary` | 时间戳、表头标签、Token 统计、占位符 | `oklch(0.530 0.008 75)` / `#6F6B67` | `oklch(0.625 0.008 80)` / `#8A8782` | **4.99:1 (AA)** | **5.11:1 (AA)** |
| `--ink-muted` | 弱装饰图标、分隔符、禁用提示（仅非关键文字/图标） | `oklch(0.615 0.007 75)` / `#878480` | `oklch(0.525 0.007 80)` / `#6C6A66` | **3.51:1 (UI ≥ 3:1)** | **3.38:1 (UI ≥ 3:1)** |
| `--ink-inverse`（别名 `--ink-on-accent`） | 实心强调/告警按钮内部反白文字 | `oklch(0.988 0.002 85)` / `#FCFBFA` | `oklch(0.988 0.002 85)` / `#FCFBFA` | — | — |

> **WCAG 约束提示**：`--ink-muted` 仅用于图标、快捷键提示、禁用态或辅助符号（满足 WCAG 2.1 1.4.11 非文本 ≥ 3:1）；任何需要用户阅读的正文、元数据、错误说明、表格字段**必须至少使用 `--ink-tertiary`（≥ 4.99:1 AA）或以上**。

### 3.2 品牌主色、三工作区微标识与运维语义色（全部通过 WCAG AA/AAA 数学验证）

| 分类 | Token | Light OKLCH / Hex | Dark OKLCH / Hex | Light 对比度 (Canvas / 10% Soft) | Dark 对比度 (Canvas / 14% Soft) | 严控使用边界 |
|---|---|---|---|---|---|---|
| **主品牌文字/描边** | `--accent` | `oklch(0.465 0.078 215)` / `#0F6475` | `oklch(0.750 0.096 208)` / `#5ABFCE` | **6.39 / 6.12 (AA+)** | **8.49 / 5.92 (AAA/AA+)** | **仅限深/浅表面上的前景文字、图标、边框、链接与焦环；严禁作白字按钮背景** |
| **主品牌悬停** | `--accent-hover` | `oklch(0.415 0.068 215)` / `#0F5563` | `oklch(0.800 0.090 208)` / `#72CEDC` | **7.95 (AAA)** | **10.08 (AAA)** | **仅限文字链接与幽灵强调悬停；严禁作白字按钮悬停背景** |
| **主按钮实底** | `--accent-solid` | `oklch(0.465 0.078 215)` / `#0F6475` | `oklch(0.500 0.082 214)` / `#156F80` | **vs 反白 6.54 (AA+)**<br>*(vs `#FFF` 6.77)* | **vs 反白 5.62 (AA+)**<br>*(vs `#FFF` 5.81)* | **所有白字主 CTA 唯一实底**（`.navis-accent-btn` / `<Button variant="primary">`、发送、允许本次、保存、弹窗主按钮）配 `--ink-on-accent` / `--ink-inverse` |
| **主按钮悬停** | `--accent-solid-hover` | `oklch(0.415 0.068 215)` / `#0F5563` | `oklch(0.525 0.084 213)` / `#1C7787` | **vs 反白 8.14 (AAA)**<br>*(vs `#FFF` 8.42)* | **vs 反白 5.04 (AA+)**<br>*(vs `#FFF` 5.22)* | **所有白字主 CTA 悬停实底**（双主题默认与悬停全量 ≥ 4.8:1，稳越 AA 4.5:1 红线） |
| **工作区 · Cowork** | `--ws-cowork` | `oklch(0.520 0.120 44)` / `#A04E28` | `oklch(0.745 0.115 46)` / `#E8956D` | **5.47 / 5.25 (AA+)** | **7.76 / 5.48 (AAA/AA+)** | 仅用于模式切换激活点、AI 诊断返回胶囊、流式光标 |
| **工作区 · K8s** | `--ws-k8s` | `oklch(0.470 0.118 250)` / `#195D9A` | `oklch(0.730 0.115 248)` / `#6AAEEC` | **6.44 / 6.17 (AA+)** | **7.69 / 5.44 (AAA/AA+)** | 仅用于 K8s 模式激活态、集群上下文胶囊图标 |
| **工作区 · SSH** | `--ws-ssh` | `oklch(0.465 0.088 160)` / `#226848` | `oklch(0.750 0.108 160)` / `#6BC396` | **6.29 / 6.03 (AA+)** | **8.59 / 5.96 (AAA/AA+)** | 仅用于 SSH 模式激活态、终端会话状态标识 |
| **语义 · 健康/成功** | `--sem-success` | `oklch(0.465 0.095 156)` / `#216942` | `oklch(0.750 0.118 156)` / `#6AC48E` | **6.28 / 6.02 (AA+)** | **8.62 / 5.98 (AAA/AA+)** | Pod Running、Live Watch、Diff 新增、执行通过（实底 Dark `#247349` 5.63:1） |
| **语义 · 变更/警告** | `--sem-warning` | `oklch(0.515 0.105 68)` / `#8E5A14` | `oklch(0.790 0.122 76)` / `#E7AF59` | **5.45 / 5.23 (AA+)** | **9.30 / 6.34 (AAA/AA+)** | HITL 变更审批、Pending/Terminating、`rwd` 升级、STAGING（实底 Dark `#8F5A12` 5.58:1 / 悬停 `#9A6215` 4.92:1） |
| **语义 · 破坏/生产危险** | `--sem-danger` | `oklch(0.495 0.158 24)` / `#A93032` | `oklch(0.720 0.148 24)` / `#F37B76` | **6.28 / 6.02 (AA+)** | **6.90 / 5.00 (AA+)** | Destructive 审批、PROD 标识、CrashLoop/Error、Diff 删除（实底 Dark `#B33738` 5.78:1） |
| **语义 · 流式/信息** | `--sem-info` | `oklch(0.475 0.084 226)` / `#156580` | `oklch(0.750 0.104 222)` / `#58BDDD` | **6.16 / 5.57 (AA+)** | **8.44 / 5.89 (AAA/AA+)** | 流式执行态、SSE 进度、未读后台任务、通知提示 |
| **语义 · 深度思考/推理** | `--sem-reasoning` | `oklch(0.470 0.064 264)` / `#485A7F` | `oklch(0.750 0.060 264)` / `#9BAED5` | **6.47 / 6.20 (AA+)** | **8.19 / 5.70 (AAA/AA+)** | 思考块标题、Subagent Review 角色、推理 Token 统计（低彩度矿石灰蓝，零霓虹紫） |

> **R16 强制 Token 边界规则（前景强调色 vs 实底白字按钮，严禁混用）**：
> - **根因警示**：现有代码库中 [`globals.css:472-483`](file:///e:/project/navis/apps/desktop/src/renderer/src/styles/globals.css#L472-L483) 的 `.navis-accent-btn`（被 `<Button variant="primary">`、[`ComposerCard.tsx:804`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/composer/ComposerCard.tsx#L804) 发送按钮、[`ApprovalCard.tsx:400,625`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ApprovalCard.tsx#L400) 批准/提交按钮，以及 `SettingsModal`、`ModelsTab`、`PersonalizationTab`、`InspectorDrawer`、`FormDialog`、`ConfirmDialog` 等全部保存与弹窗主 CTA 复用）当前将 `background-color` 设为 `var(--accent)` / `var(--accent-hover)` 配 `#ffffff` 白字。一旦切入新版暗色 OKLCH Token（`--accent: #5ABFCE`、`--accent-hover: #72CEDC`），白字对比度将暴跌至 **2.15:1 / 1.81:1**（配 `--ink-on-accent` `#FCFBFA` 为 **2.08:1 / 1.75:1**），严重低于 WCAG AA 4.5:1 红线！
> - **同类暗色实底隐患**：[`globals.css:554-565`](file:///e:/project/navis/apps/desktop/src/renderer/src/styles/globals.css#L554-L565) 的 `.cds-btn-danger`（`var(--danger)` → 暗色 `#F37B76` 配白字仅 **2.66:1**）与 [`ApprovalCard.tsx:389-390`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ApprovalCard.tsx#L389-L390) 的 `upgrade_rwd` 提权按钮（`var(--warning)` → 暗色 `#E7AF59` 配白字仅 **1.97:1**），以及内联 `text-white` + `backgroundColor: "var(--accent)"` 徽章（[`CoworkWorkspace.tsx:872-873`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx#L872-L873)、[`SshWorkspaceRails.tsx:400-401`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ssh/SshWorkspaceRails.tsx#L400-L401)、[`SshNavigator.tsx:88-89`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ssh/SshNavigator.tsx#L88-L89)）均存在相同的暗色对比度崩塌问题。
> - **铁律（Phase 0 原子同步迁移，禁止延后；对应总计划 0.2）**：
>   1. `--accent` / `--accent-hover`（以及 `--sem-danger` / `--sem-warning` / `--sem-success`）**严格限定**为深/浅画布上的前景文字、图标、边框、链接与焦环颜色，**绝对禁止**作为白字（`--ink-on-accent` / `--ink-inverse` / `#ffffff`）实底按钮或徽章的背景色。
>   2. 引入新版 OKLCH Token 的**同一提交 / 同一阶段（Phase 0）**内，**所有白字主按钮**（`.navis-accent-btn` / `.btn-primary` / `<Button variant="primary">`、发送按钮、保存按钮、`ApprovalCard.tsx:400`「允许本次」与 `:625`「提交回复」、所有弹窗主 CTA）**必须同步迁移**至 `--accent-solid` / `--accent-solid-hover` 配 `--ink-on-accent`（Light `6.54 / 8.14:1`、Dark `5.62 / 5.04:1`）；危险实底按钮（`.cds-btn-danger`）同步迁移至 `--sem-danger-solid` / `--sem-danger-solid-hover`（Light `6.43 / 7.93:1`、Dark `5.78 / 4.87:1`）；`ApprovalCard.tsx:389` `upgrade_rwd` 同步迁移至 `--sem-warning-solid` / `--sem-warning-solid-hover`（Light `5.57 / 6.90:1`、Dark `5.58 / 4.92:1`）。经 OKLCH → sRGB WCAG 2.1 数学验算，全部 **12 组**默认/悬停白字按钮均严守 sRGB 色域内，最低对比度为 **4.87:1**（8-bit Hex **4.89:1**，对应 Dark `--sem-danger-solid-hover`），全量稳越 **≥ 4.8:1** 安全裕度（高于 AA `4.5:1` 底线 `+0.37` 以上）。
>   3. 明暗双主题的**默认态与悬停态实际渲染计算 RGB**（`getComputedStyle(btn).color` / `backgroundColor` 经 WCAG 2.1 相对亮度实测，强制覆盖发送 / 保存 / 批准 / 危险确认按钮）须全部实测满足 **WCAG AA ≥ 4.5:1**（设计裕度 ≥ 4.8:1，见 3.5 节同步迁移片段与第 7 节 Phase 0/1 门禁）。

### 3.3 专项色板收敛：K8s 四族矿物分类、子智能体角色与推理刻度

1. **K8s 导航分类由 10 色彩虹收敛为 4 族矿物语义色**（消除 `globals.css:132-141` 的彩虹噪点）：
   - `--k8s-infra`（石板矿灰：Overview / Nodes / Namespaces）：Light `oklch(0.460 0.032 245)` `#495A69` · Dark `oklch(0.735 0.035 245)` `#98ACBE`
   - `--k8s-workload`（深海钴蓝：Workloads / Helm / CRDs）：Light `oklch(0.470 0.118 250)` `#195D9A` · Dark `oklch(0.730 0.115 248)` `#6AAEEC`
   - `--k8s-state`（赭石琥珀：Config / Storage / Events）：Light `oklch(0.515 0.105 68)` `#8E5A14` · Dark `oklch(0.785 0.120 74)` `#E7AD5B`
   - `--k8s-boundary`（松石绿：Network / Access Control）：Light `oklch(0.465 0.088 168)` `#126950` · Dark `oklch(0.750 0.105 168)` `#63C3A1`
2. **修复 `SubagentTreeCard.tsx` 浅色对比度缺陷**：
   - `explore` → `var(--sem-success)` / `var(--sem-success-soft)`
   - `plan` → `var(--ws-k8s)` / `var(--ws-k8s-soft)`
   - `review` → `var(--sem-reasoning)` / `var(--sem-reasoning-soft)`（取代硬编码 `#B18CFF`）
   - `general` → `var(--accent)` / `var(--accent-soft)`
3. **推理强度仪器刻度（取代 `--codex-purple` 紫色霓虹与等离子效果）**：
   - `min`：石板灰 (`#626A71` / `#909AA2`)
   - `low`：青瓷绿 (`#226D5F` / `#65C0AC`)
   - `med`：深海霁青 (`#0F6475` / `#5ABFCE`)
   - `high`：琥珀铜 (`#99581C` / `#F0A764`)
   - `max`：赤铁红 (`#A4382B` / `#F07D68`)——高算力/高成本的理性热力刻度，不使用任何紫色或粒子爆炸。

### 3.4 Windows Mica / Acrylic 与 macOS Vibrancy 原生窗口材质融合协议

**根因修复**：当前 [`main/index.ts`](file:///e:/project/navis/apps/desktop/src/main/index.ts#L148-L152) 已正确配置 `backgroundColor: "#00000000"`、`backgroundMaterial: "mica"`（Win）与 `vibrancy: "sidebar"`（macOS），且 [`ipcHandlers.ts`](file:///e:/project/navis/apps/desktop/src/main/ipcHandlers.ts#L263) 返回了 `material`。但在 `App.tsx` 启动时必须完成以下闭环：

1. **DOM 属性注入与主进程同步**：在 `App.tsx` 的 `platformInfo` 加载完成后立即写入，并在首次挂载时同步当前窗口焦点与降低透明度偏好：
   ```ts
   const root = document.documentElement;
   root.dataset.windowMaterial = platformInfo?.material ?? "none";
   root.dataset.platform = platformInfo?.platform ?? "win32";
   root.dataset.windowFocused = document.hasFocus() ? "true" : "false";
   // 应用级「纯实色模式」开关（开启时置 "true"，自动跟随系统时移除该属性）
   if (reduceTransparencyPref) {
     root.dataset.reduceTransparency = "true";
   } else {
     delete root.dataset.reduceTransparency;
   }
   ```
   - 监听 `window` 的 `focus` / `blur` 事件实时更新 `data-window-focused="true" | "false"`（窗口失焦时主动退出半透明 opt-in 规则，无缝回退至 100% 实色 `var(--bg-sidebar)` / `var(--bg-canvas)`，彻底消除 Windows Mica 非活动窗口闪烁）。
   - **主进程真实窗口底壳同步（实际窗口背景验证闭环）**：当系统 `prefers-reduced-transparency: reduce` 生效或用户开启应用级 `data-reduce-transparency="true"` 时，除 CSS 强制 100% 实色覆盖外，同步经 IPC 通知 Electron Main 对 `BrowserWindow` 执行实色收敛（Windows `win.setBackgroundMaterial("none")`、macOS `win.setVibrancy(null)`，并配合 `win.setBackgroundColor(themeCanvasHex)` 设为 `#FAF8F5` / `#161513`），确保窗口缩放帧与合成器底层同样零透明穿透。
2. **严格的“框架通透、画布实色”分区原则**：
   - **允许透出原生材质的区域**：仅限 `Sidebar`（`--bg-chrome-sidebar`）与 `TitleBar`（`--bg-chrome-titlebar`），且仅当「窗口处于聚焦态 (`data-window-focused="true"`) + 系统允许透明 (`prefers-reduced-transparency: no-preference`) + 应用未启用纯实色 (`:not([data-reduce-transparency="true"])`)」三条件同时满足时启用。
   - **必须保持 100% 实色的区域**：主工作区 `--bg-canvas`（Cowork 阅读区、K8s 表格、Dockview 面板、Monaco 编辑器、xterm.js 终端）。此举同时保证文字最高对比度与 **零 GPU `backdrop-filter` 合成开销**。
3. **优雅降级矩阵（默认实色基线，按显式 Opt-In 启用半透明）**：

| 运行环境 / 状态 | 触发条件 | Sidebar 底色 (`--bg-chrome-sidebar`) | TitleBar 底色 (`--bg-chrome-titlebar`) | 浮层玻璃 (`--bg-glass` / `backdrop-filter`) | 窗口根背景 (`html`) 与说明 |
|---|---|---|---|---|---|
| **Windows 11 Mica（聚焦 + 允许透明）** | `data-window-material="mica"` 且 `data-window-focused="true"` 且双开关均允许透明 | Light: `oklch(0.955 0.007 85 / 0.72)`<br>Dark: `oklch(0.168 0.004 75 / 0.74)` | Light: `oklch(0.980 0.005 85 / 0.80)`<br>Dark: `oklch(0.196 0.004 75 / 0.82)` | 半透明 `--bg-glass` + `blur(16px/18px)` | `transparent`；桌面壁纸暖度透过 Mica 柔和渗透，不抢夺文字焦点 |
| **macOS Vibrancy（聚焦 + 允许透明）** | `data-window-material="vibrancy"` 且 `data-window-focused="true"` 且双开关均允许透明 | Light: `oklch(0.955 0.007 85 / 0.62)`<br>Dark: `oklch(0.168 0.004 75 / 0.64)` | Light: `oklch(0.980 0.005 85 / 0.78)`<br>Dark: `oklch(0.196 0.004 75 / 0.80)` | 半透明 `--bg-glass` + `blur(16px/18px)` | `transparent`；与 `vibrancy: "sidebar"` 原生毛玻璃协调 |
| **窗口失焦（任意平台与主题）** | `data-window-focused="false"` | 100% 实色 `var(--bg-sidebar)` | 100% 实色 `var(--bg-canvas)` | 维持浮层样式（若有） | `var(--bg-canvas)`；与原生 Win11 / macOS 非活动窗口无缝对齐，零闪烁 |
| **系统降低透明度** | OS `@media (prefers-reduced-transparency: reduce)`（无论明暗与聚焦态） | **无条件 100% 实色** `var(--bg-sidebar)` | **无条件 100% 实色** `var(--bg-canvas)` | **无条件 100% 实色** `var(--bg-elevated)` + `backdrop-filter: none` | `var(--bg-canvas)`；Main 同步关闭原生材质，零透明伪影 |
| **应用内纯实色开关** | `:root[data-reduce-transparency="true"]`（无论明暗、聚焦态与 OS 设置） | **无条件 100% 实色** `var(--bg-sidebar)` | **无条件 100% 实色** `var(--bg-canvas)` | **无条件 100% 实色** `var(--bg-elevated)` + `backdrop-filter: none` | `var(--bg-canvas)`；Main 同步关闭原生材质，零透明伪影 |
| **Win10 / RDP / 无材质环境** | `data-window-material="none"` | 100% 实色 `var(--bg-sidebar)` | 100% 实色 `var(--bg-canvas)` | 正常浮层 | `var(--bg-canvas)`；边缘保持 1px `--border-hairline` 清晰分界 |

4. **CSS 特异性防覆盖机制与完整验收矩阵（R15 修复说明）**：
   - **历史缺陷根因**：初版规则中 `html[data-window-material="mica"]:not([data-window-focused="false"])` 优先级为 `(0,2,1)`、暗色版 `html.dark[...]` 为 `(0,3,1)`，高于后写的 `@media (prefers-reduced-transparency: reduce) { html[data-window-material] }` `(0,1,1)` 与应用实色开关 `(0,1,1)`，导致明暗模式聚焦态下系统或应用降低透明度规则被覆盖失效。
   - **双保险重构方案（见 3.5 节完整 CSS）**：
     1. **`:where(...)` 锁定最小优先级 `(0,1,0)`**：全部半透明材质规则收敛为 `:root:where(...)`，优先级严格锁死在 `(0,1,0)`（与 `:root` 持平，凭后置源码顺序覆盖 `:root` 默认实色，且暗色规则排在浅色规则之后自然胜出）。
     2. **显式 Opt-In 门控 + 更高优先级实色覆写**：半透明规则同时包裹在 `@media (prefers-reduced-transparency: no-preference)` 内且显式要求 `[data-window-focused="true"]:not([data-reduce-transparency="true"])`；实色兜底规则采用 `:root:is(html)` `(0,1,1)` / `:root.dark` `(0,2,0)` / `:root[data-reduce-transparency="true"]` `(0,2,0)`，严格高于 `(0,1,0)`，形成“门控不命中 + 优先级绝对压制”双重保障。
   - **完整验收矩阵（Light / Dark × Focused / Unfocused × System Reduced-Transparency / App Solid Toggle，共 12 组合）**：

| # | 主题 | 窗口焦点 | 透明控制状态 | 预期 `--bg-chrome-sidebar` / Sidebar 计算背景 | 预期 `--bg-chrome-titlebar` / TitleBar 计算背景 | 预期 `--bg-glass` / `--backdrop-blur-glass` | 预期 `html` 背景（Phase 0 CSS）与实机底壳（Phase 1 实机） |
|---|---|---|---|---|---|---|---|
| 1 | Light | Focused (`true`) | Normal（OS `no-preference` + App 自动） | `oklch(0.955 0.007 85 / 0.72)`（Mica）或 `0.62`（Vibrancy），alpha < 1 | `oklch(0.980 0.005 85 / 0.80)`（Mica）或 `0.78`（Vibrancy），alpha < 1 | 半透明 `0.86` / `blur(16px)` | `html` 为 `transparent`；Phase 1 实机后置彩色壁纸柔和透出 |
| 2 | Light | Unfocused (`false`) | Normal | 实色 `#F2F0EB`（alpha = 1） | 实色 `#FAF8F5`（alpha = 1） | 半透明 `0.86` / `blur(16px)` | `html` 为实色 `#FAF8F5`；Phase 1 实机失焦无闪烁 |
| 3 | Light | Focused (`true`) | **OS `prefers-reduced-transparency: reduce`** | **实色 `#F2F0EB`（alpha = 1）** | **实色 `#FAF8F5`（alpha = 1）** | **实色 `#FEFEFC` / `none`** | **`html` 为实色 `#FAF8F5`；Phase 1 实机后置高对比色块 0% 透色** |
| 4 | Light | Unfocused (`false`) | **OS `prefers-reduced-transparency: reduce`** | **实色 `#F2F0EB`（alpha = 1）** | **实色 `#FAF8F5`（alpha = 1）** | **实色 `#FEFEFC` / `none`** | **`html` 为实色 `#FAF8F5`；Phase 1 实机 0% 透色** |
| 5 | Light | Focused (`true`) | **App `data-reduce-transparency="true"`** | **实色 `#F2F0EB`（alpha = 1）** | **实色 `#FAF8F5`（alpha = 1）** | **实色 `#FEFEFC` / `none`** | **`html` 为实色 `#FAF8F5`；Phase 1 Main 关闭原生材质，0% 透色** |
| 6 | Light | Unfocused (`false`) | **App `data-reduce-transparency="true"`** | **实色 `#F2F0EB`（alpha = 1）** | **实色 `#FAF8F5`（alpha = 1）** | **实色 `#FEFEFC` / `none`** | **`html` 为实色 `#FAF8F5`；Phase 1 实机 0% 透色** |
| 7 | Dark | Focused (`true`) | Normal（OS `no-preference` + App 自动） | `oklch(0.168 0.004 75 / 0.74)`（Mica）或 `0.64`（Vibrancy），alpha < 1 | `oklch(0.196 0.004 75 / 0.82)`（Mica）或 `0.80`（Vibrancy），alpha < 1 | 半透明 `0.84` / `blur(18px)` | `html` 为 `transparent`；Phase 1 实机后置壁纸柔和透出 |
| 8 | Dark | Unfocused (`false`) | Normal | 实色 `#100F0D`（alpha = 1） | 实色 `#161513`（alpha = 1） | 半透明 `0.84` / `blur(18px)` | `html` 为实色 `#161513`；Phase 1 实机失焦无闪烁 |
| 9 | Dark | Focused (`true`) | **OS `prefers-reduced-transparency: reduce`** | **实色 `#100F0D`（alpha = 1）** | **实色 `#161513`（alpha = 1）** | **实色 `#201F1D` / `none`** | **`html` 为实色 `#161513`；Phase 1 实机后置高对比色块 0% 透色** |
| 10 | Dark | Unfocused (`false`) | **OS `prefers-reduced-transparency: reduce`** | **实色 `#100F0D`（alpha = 1）** | **实色 `#161513`（alpha = 1）** | **实色 `#201F1D` / `none`** | **`html` 为实色 `#161513`；Phase 1 实机 0% 透色** |
| 11 | Dark | Focused (`true`) | **App `data-reduce-transparency="true"`** | **实色 `#100F0D`（alpha = 1）** | **实色 `#161513`（alpha = 1）** | **实色 `#201F1D` / `none`** | **`html` 为实色 `#161513`；Phase 1 Main 关闭原生材质，0% 透色** |
| 12 | Dark | Unfocused (`false`) | **App `data-reduce-transparency="true"`** | **实色 `#100F0D`（alpha = 1）** | **实色 `#161513`（alpha = 1）** | **实色 `#201F1D` / `none`** | **`html` 为实色 `#161513`；Phase 1 实机 0% 透色** |

   > **两阶段解耦验收规程（R15 · 对齐 Phase 0 样式隔离验证与 Phase 1 窗口底壳实机验收）**：
   > - **Phase 0（纯 CSS 特异性与计算样式验证）**：在接入 Electron Main 原生材质前，通过自动化单测 / Playwright 对上表 **12 格**（Light / Dark × Focused / Unfocused × Normal / OS `prefers-reduced-transparency: reduce` / App `data-reduce-transparency="true"`）校验 `:where(...)` 优先级未被覆盖，逐格断言 `--bg-chrome-sidebar`、`--bg-chrome-titlebar`、`--bg-glass`、`--backdrop-blur-glass`、`getComputedStyle(document.documentElement).backgroundColor` 及 Sidebar / TitleBar 计算背景色（其中 #3–#6 与 #9–#12 的 alpha 必须恒等于 `1`，且 `--backdrop-blur-glass` 恒为 `none`）。
   > - **Phase 1（实机原生窗口材质验收）**：在主进程完成 `win.setBackgroundMaterial` / `win.setVibrancy` 与 `win.setBackgroundColor` 联动接线后，在真实 **Windows 11（Mica）** 与 **macOS（Vibrancy）** 硬件上运行实机验收：在 Navis 窗口正后方放置纯亮品红（`#FF00FF`）测试窗口/壁纸，分别在正常聚焦态确认柔和透出材质、失焦平滑转实色，并在切换 OS 降低透明度开关（Win11「设置 → 辅助功能 → 视觉效果 → 透明效果」/ macOS「系统设置 → 辅助功能 → 显示 → 降低透明度」）及应用内「纯实色模式」（`data-reduce-transparency="true"`）后取色校验 Sidebar/TitleBar 像素值与实色基准误差为 0（**0% 透色穿透、零透明伪影**）。

### 3.5 可直接落地的 Tailwind CSS v4 Token 文件（`styles/tokens.css`）

以下代码可直接替换 [`globals.css`](file:///e:/project/navis/apps/desktop/src/renderer/src/styles/globals.css#L13-L230) 中的 `@theme inline`、`:root` 与 `.dark` 区块，并提供完整的旧变量兼容别名层（保证零破坏性渐进迁移）：

```css
/* ========================================================================== */
/*  Navis Visual Design System v2.0 — OKLCH + sRGB Hex Fallback               */
/*  Theme Light: 温润宣石 (Warm Alabaster)                                      */
/*  Theme Dark : 哑光曜石 (Machined Obsidian)                                   */
/* ========================================================================== */

@theme inline {
  /* Typography */
  --font-sans: var(--font-interface);
  --font-prose: var(--font-response);
  --font-mono: var(--font-code);

  /* Semantic Surface & Ink Bindings for Tailwind v4 utilities (bg-*, text-*, border-*) */
  --color-canvas: var(--bg-canvas);
  --color-sidebar: var(--bg-sidebar);
  --color-surface-1: var(--bg-surface-1);
  --color-surface-2: var(--bg-surface-2);
  --color-surface-3: var(--bg-surface-3);
  --color-elevated: var(--bg-elevated);
  --color-code: var(--bg-code);
  --color-terminal: var(--bg-terminal);

  --color-ink-primary: var(--ink-primary);
  --color-ink-secondary: var(--ink-secondary);
  --color-ink-tertiary: var(--ink-tertiary);
  --color-ink-muted: var(--ink-muted);

  /* shadcn / Radix Compatibility Mapping */
  --color-background: var(--bg-canvas);
  --color-foreground: var(--ink-primary);
  --color-card: var(--bg-elevated);
  --color-card-foreground: var(--ink-primary);
  --color-popover: var(--bg-glass);
  --color-popover-foreground: var(--ink-primary);
  --color-primary: var(--accent-solid);
  --color-primary-foreground: var(--ink-on-accent);
  --color-secondary: var(--bg-surface-2);
  --color-secondary-foreground: var(--ink-primary);
  --color-muted: var(--bg-surface-1);
  --color-muted-foreground: var(--ink-secondary);
  --color-accent: var(--bg-hover);
  --color-accent-foreground: var(--ink-primary);
  --color-destructive: var(--sem-danger-solid);
  --color-destructive-foreground: var(--ink-on-accent);
  --color-border: var(--border-default);
  --color-input: var(--border-default);
  --color-ring: var(--accent);

  /* Radius Scale (Concentric Ladder) */
  --radius-xs: 4px;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 10px;
  --radius-xl: 12px;
  --radius-2xl: 16px;
  --radius-vessel: 20px;
}

:root {
  color-scheme: light;
  background-color: var(--bg-canvas); /* 实色安全基线；仅当 3.5 节透明 Opt-In 命中时切换为 transparent */

  /* --- Default Offline Typography Stacks (5-package bundled per Decision 1B, consumed before hydration) --- */
  --font-interface:
    "Geist Variable",
    "Noto Sans SC Variable",
    "PingFang SC",
    "Hiragino Sans GB",
    "Microsoft YaHei UI",
    "Noto Sans CJK SC",
    system-ui,
    sans-serif;
  --font-response: var(--font-interface);
  --font-serif:
    "Newsreader Variable",
    "Noto Sans SC Variable",
    "Songti SC",
    "Noto Serif CJK SC",
    "SimSun",
    Georgia,
    serif;
  --font-code:
    "JetBrains Mono Variable",
    "Noto Sans SC Variable",
    "Cascadia Mono",
    "SFMono-Regular",
    Menlo,
    Consolas,
    monospace;

  /* --- Surfaces (Hex fallback first, OKLCH progressive override) --- */
  --bg-canvas: #FAF8F5;
  --bg-canvas: oklch(0.980 0.005 85);
  --bg-sidebar: #F2F0EB;
  --bg-sidebar: oklch(0.955 0.007 85);
  --bg-surface-1: #F6F3EF;
  --bg-surface-1: oklch(0.966 0.006 85);
  --bg-surface-2: #EEEBE7;
  --bg-surface-2: oklch(0.942 0.007 85);
  --bg-surface-3: #E5E2DD;
  --bg-surface-3: oklch(0.914 0.008 85);
  --bg-elevated: #FEFEFC;
  --bg-elevated: oklch(0.996 0.002 85);
  --bg-glass: rgba(253, 252, 250, 0.86);
  --bg-glass: oklch(0.992 0.003 85 / 0.86);
  --bg-code: #F3F1ED;
  --bg-code: oklch(0.958 0.006 85);
  --bg-terminal: #F4F2EF;
  --bg-terminal: oklch(0.962 0.005 85);

  /* Chrome Material Default (Opaque Fallback) */
  --bg-chrome-sidebar: var(--bg-sidebar);
  --bg-chrome-titlebar: var(--bg-canvas);
  --backdrop-blur-glass: blur(16px);

  /* Interactive Translucent States */
  --bg-hover: rgba(23, 20, 17, 0.045);
  --bg-hover: oklch(0.195 0.007 75 / 0.045);
  --bg-active: rgba(23, 20, 17, 0.080);
  --bg-active: oklch(0.195 0.007 75 / 0.080);
  --bg-scrim: rgba(23, 20, 17, 0.28);
  --bg-scrim: oklch(0.195 0.007 75 / 0.28);

  /* --- Borders & Specular Rim --- */
  --border-hairline: rgba(23, 20, 17, 0.065);
  --border-hairline: oklch(0.195 0.007 75 / 0.065);
  --border-subtle: rgba(23, 20, 17, 0.095);
  --border-subtle: oklch(0.195 0.007 75 / 0.095);
  --border-default: rgba(23, 20, 17, 0.140);
  --border-default: oklch(0.195 0.007 75 / 0.140);
  --border-strong: rgba(23, 20, 17, 0.220);
  --border-strong: oklch(0.195 0.007 75 / 0.220);
  --border-focus: rgba(15, 100, 117, 0.36);
  --border-focus: oklch(0.465 0.078 215 / 0.36);
  --specular-top: inset 0 1px 0 oklch(1 0 0 / 0.90);
  --specular-popover: inset 0 1px 0 oklch(1 0 0 / 0.95);

  /* --- Ink Hierarchy --- */
  --ink-primary: #171411;
  --ink-primary: oklch(0.195 0.007 75);
  --ink-secondary: #514E49;
  --ink-secondary: oklch(0.425 0.009 75);
  --ink-tertiary: #6F6B67;
  --ink-tertiary: oklch(0.530 0.008 75);
  --ink-muted: #878480;
  --ink-muted: oklch(0.615 0.007 75);
  --ink-inverse: #FCFBFA;
  --ink-inverse: oklch(0.988 0.002 85);
  --ink-on-accent: var(--ink-inverse);

  /* --- Signature Brand Accent: Pelagic Teal (深海霁青) --- */
  --accent: #0F6475;
  --accent: oklch(0.465 0.078 215);
  --accent-hover: #0F5563;
  --accent-hover: oklch(0.415 0.068 215);
  --accent-solid: #0F6475;
  --accent-solid: oklch(0.465 0.078 215);
  --accent-solid-hover: #0F5563;
  --accent-solid-hover: oklch(0.415 0.068 215);
  --accent-soft: rgba(15, 100, 117, 0.10);
  --accent-soft: oklch(0.465 0.078 215 / 0.10);
  --accent-border: rgba(15, 100, 117, 0.26);
  --accent-border: oklch(0.465 0.078 215 / 0.26);

  /* --- 3 Subtle Workspace Identity Indicators --- */
  --ws-cowork: #A04E28;
  --ws-cowork: oklch(0.520 0.120 44);
  --ws-cowork-soft: oklch(0.520 0.120 44 / 0.10);
  --ws-cowork-border: oklch(0.520 0.120 44 / 0.26);

  --ws-k8s: #195D9A;
  --ws-k8s: oklch(0.470 0.118 250);
  --ws-k8s-soft: oklch(0.470 0.118 250 / 0.10);
  --ws-k8s-border: oklch(0.470 0.118 250 / 0.26);

  --ws-ssh: #226848;
  --ws-ssh: oklch(0.465 0.088 160);
  --ws-ssh-soft: oklch(0.465 0.088 160 / 0.10);
  --ws-ssh-border: oklch(0.465 0.088 160 / 0.26);

  /* --- 5 Strict Ops / HITL Semantic Ramps --- */
  --sem-success: #216942;
  --sem-success: oklch(0.465 0.095 156);
  --sem-success-solid: #216942;
  --sem-success-solid: oklch(0.465 0.095 156);
  --sem-success-soft: oklch(0.465 0.095 156 / 0.10);
  --sem-success-border: oklch(0.465 0.095 156 / 0.26);

  --sem-warning: #8E5A14;
  --sem-warning: oklch(0.515 0.105 68);
  --sem-warning-solid: #8E5A14;
  --sem-warning-solid: oklch(0.515 0.105 68);
  --sem-warning-solid-hover: #7D4D09;
  --sem-warning-solid-hover: oklch(0.465 0.098 68);
  --sem-warning-soft: oklch(0.515 0.105 68 / 0.10);
  --sem-warning-border: oklch(0.515 0.105 68 / 0.28);

  --sem-danger: #A93032;
  --sem-danger: oklch(0.495 0.158 24);
  --sem-danger-solid: #A93032;
  --sem-danger-solid: oklch(0.495 0.158 24);
  --sem-danger-solid-hover: #952428;
  --sem-danger-solid-hover: oklch(0.445 0.148 24);
  --sem-danger-soft: oklch(0.495 0.158 24 / 0.10);
  --sem-danger-border: oklch(0.495 0.158 24 / 0.28);

  --sem-info: #156580;
  --sem-info: oklch(0.475 0.084 226);
  --sem-info-soft: oklch(0.475 0.084 226 / 0.10);
  --sem-info-border: oklch(0.475 0.084 226 / 0.26);

  --sem-reasoning: #485A7F;
  --sem-reasoning: oklch(0.470 0.064 264);
  --sem-reasoning-soft: oklch(0.470 0.064 264 / 0.10);
  --sem-reasoning-border: oklch(0.470 0.064 264 / 0.24);

  /* --- 4-Family Mineral K8s Categories --- */
  --k8s-infra: #495A69;
  --k8s-infra: oklch(0.460 0.032 245);
  --k8s-workload: #195D9A;
  --k8s-workload: oklch(0.470 0.118 250);
  --k8s-state: #8E5A14;
  --k8s-state: oklch(0.515 0.105 68);
  --k8s-boundary: #126950;
  --k8s-boundary: oklch(0.465 0.088 168);

  /* --- Effort Calibration Scale (Zero Purple) --- */
  --effort-min: #626A71;
  --effort-min: oklch(0.520 0.014 245);
  --effort-low: #226D5F;
  --effort-low: oklch(0.485 0.076 178);
  --effort-med: #0F6475;
  --effort-med: oklch(0.465 0.078 215);
  --effort-high: #99581C;
  --effort-high: oklch(0.525 0.112 58);
  --effort-max: #A4382B;
  --effort-max: oklch(0.495 0.145 30);

  /* --- Diff Highlights --- */
  --diff-add-bg: oklch(0.465 0.095 156 / 0.10);
  --diff-del-bg: oklch(0.495 0.158 24 / 0.10);

  /* --- Elevation Shadows (Light: crisp micro-key + soft ambient) --- */
  --shadow-xs: 0 1px 2px oklch(0.195 0.007 75 / 0.05);
  --shadow-sm: 0 1px 2px oklch(0.195 0.007 75 / 0.04), 0 4px 12px -2px oklch(0.195 0.007 75 / 0.06);
  --shadow-md: 0 2px 6px oklch(0.195 0.007 75 / 0.05), 0 12px 28px -4px oklch(0.195 0.007 75 / 0.10);
  --shadow-lg: 0 4px 12px oklch(0.195 0.007 75 / 0.07), 0 24px 56px -8px oklch(0.195 0.007 75 / 0.16);
  --shadow-composer-focus: 0 2px 6px oklch(0.195 0.007 75 / 0.05), 0 12px 28px -4px oklch(0.195 0.007 75 / 0.10), 0 0 0 1px var(--border-focus);

  /* --- Legacy Compatibility Aliases (Safe Incremental Migration) --- */
  --text-primary: var(--ink-primary);
  --text-secondary: var(--ink-secondary);
  --text-muted: var(--ink-tertiary);
  --bg-elevated-hover: var(--bg-surface-1);
  --bg-popover: var(--bg-glass);
  --bg-user-bubble: var(--bg-surface-2);
  --bg-code-header: var(--bg-surface-2);
  --border-machined: var(--border-subtle);
  --success: var(--sem-success);
  --success-soft: var(--sem-success-soft);
  --warning: var(--sem-warning);
  --warning-soft: var(--sem-warning-soft);
  --danger: var(--sem-danger);
  --danger-soft: var(--sem-danger-soft);
  --permission-danger-fg: var(--sem-danger);
  --shadow-composer: var(--shadow-sm);
  --shadow-popover: var(--shadow-md);
  --shadow-modal: var(--shadow-lg);
  --backdrop-scrim: var(--bg-scrim);
}

.dark {
  color-scheme: dark;

  /* --- Surfaces --- */
  --bg-canvas: #161513;
  --bg-canvas: oklch(0.196 0.004 75);
  --bg-sidebar: #100F0D;
  --bg-sidebar: oklch(0.168 0.004 75);
  --bg-surface-1: #1C1B19;
  --bg-surface-1: oklch(0.222 0.004 75);
  --bg-surface-2: #242220;
  --bg-surface-2: oklch(0.254 0.005 75);
  --bg-surface-3: #2D2B29;
  --bg-surface-3: oklch(0.292 0.005 75);
  --bg-elevated: #201F1D;
  --bg-elevated: oklch(0.238 0.004 75);
  --bg-glass: rgba(30, 29, 27, 0.84);
  --bg-glass: oklch(0.228 0.004 75 / 0.84);
  --backdrop-blur-glass: blur(18px);
  --bg-code: #11100E;
  --bg-code: oklch(0.174 0.004 75);
  --bg-terminal: #0F0E0C;
  --bg-terminal: oklch(0.164 0.004 75);

  /* Interactive Translucent States */
  --bg-hover: rgba(235, 233, 229, 0.055);
  --bg-hover: oklch(0.935 0.006 85 / 0.055);
  --bg-active: rgba(235, 233, 229, 0.095);
  --bg-active: oklch(0.935 0.006 85 / 0.095);
  --bg-scrim: rgba(6, 5, 4, 0.56);
  --bg-scrim: oklch(0.080 0.003 75 / 0.56);

  /* --- Borders & Specular Rim (Dark: top highlight replaces heavy shadows) --- */
  --border-hairline: rgba(235, 233, 229, 0.065);
  --border-hairline: oklch(0.935 0.006 85 / 0.065);
  --border-subtle: rgba(235, 233, 229, 0.095);
  --border-subtle: oklch(0.935 0.006 85 / 0.095);
  --border-default: rgba(235, 233, 229, 0.145);
  --border-default: oklch(0.935 0.006 85 / 0.145);
  --border-strong: rgba(235, 233, 229, 0.230);
  --border-strong: oklch(0.935 0.006 85 / 0.230);
  --border-focus: rgba(90, 191, 206, 0.38);
  --border-focus: oklch(0.750 0.096 208 / 0.38);
  --specular-top: inset 0 1px 0 oklch(1 0 0 / 0.065);
  --specular-popover: inset 0 1px 0 oklch(1 0 0 / 0.095);

  /* --- Ink Hierarchy --- */
  --ink-primary: #EBE9E5;
  --ink-primary: oklch(0.935 0.006 85);
  --ink-secondary: #AFACA7;
  --ink-secondary: oklch(0.745 0.008 80);
  --ink-tertiary: #8A8782;
  --ink-tertiary: oklch(0.625 0.008 80);
  --ink-muted: #6C6A66;
  --ink-muted: oklch(0.525 0.007 80);
  --ink-inverse: #FCFBFA;
  --ink-inverse: oklch(0.988 0.002 85);
  --ink-on-accent: var(--ink-inverse);

  /* --- Signature Brand Accent: Pelagic Teal --- */
  --accent: #5ABFCE;
  --accent: oklch(0.750 0.096 208);
  --accent-hover: #72CEDC;
  --accent-hover: oklch(0.800 0.090 208);
  --accent-solid: #156F80;
  --accent-solid: oklch(0.500 0.082 214);
  --accent-solid-hover: #1C7787;
  --accent-solid-hover: oklch(0.525 0.084 213);
  --accent-soft: rgba(90, 191, 206, 0.14);
  --accent-soft: oklch(0.750 0.096 208 / 0.14);
  --accent-border: rgba(90, 191, 206, 0.30);
  --accent-border: oklch(0.750 0.096 208 / 0.30);

  /* --- 3 Subtle Workspace Identity Indicators --- */
  --ws-cowork: #E8956D;
  --ws-cowork: oklch(0.745 0.115 46);
  --ws-cowork-soft: oklch(0.745 0.115 46 / 0.14);
  --ws-cowork-border: oklch(0.745 0.115 46 / 0.30);

  --ws-k8s: #6AAEEC;
  --ws-k8s: oklch(0.730 0.115 248);
  --ws-k8s-soft: oklch(0.730 0.115 248 / 0.14);
  --ws-k8s-border: oklch(0.730 0.115 248 / 0.30);

  --ws-ssh: #6BC396;
  --ws-ssh: oklch(0.750 0.108 160);
  --ws-ssh-soft: oklch(0.750 0.108 160 / 0.14);
  --ws-ssh-border: oklch(0.750 0.108 160 / 0.30);

  /* --- 5 Strict Ops / HITL Semantic Ramps --- */
  --sem-success: #6AC48E;
  --sem-success: oklch(0.750 0.118 156);
  --sem-success-solid: #247349;
  --sem-success-solid: oklch(0.495 0.102 156);
  --sem-success-soft: oklch(0.750 0.118 156 / 0.14);
  --sem-success-border: oklch(0.750 0.118 156 / 0.28);

  --sem-warning: #E7AF59;
  --sem-warning: oklch(0.790 0.122 76);
  --sem-warning-solid: #8F5A12;
  --sem-warning-solid: oklch(0.515 0.106 68);
  --sem-warning-solid-hover: #9A6215;
  --sem-warning-solid-hover: oklch(0.545 0.112 68);
  --sem-warning-soft: oklch(0.790 0.122 76 / 0.14);
  --sem-warning-border: oklch(0.790 0.122 76 / 0.30);

  --sem-danger: #F37B76;
  --sem-danger: oklch(0.720 0.148 24);
  --sem-danger-solid: #B33738;
  --sem-danger-solid: oklch(0.520 0.160 24);
  --sem-danger-solid-hover: #C04444;
  --sem-danger-solid-hover: oklch(0.560 0.160 24);
  --sem-danger-soft: oklch(0.720 0.148 24 / 0.14);
  --sem-danger-border: oklch(0.720 0.148 24 / 0.30);

  --sem-info: #58BDDD;
  --sem-info: oklch(0.750 0.104 222);
  --sem-info-soft: oklch(0.750 0.104 222 / 0.14);
  --sem-info-border: oklch(0.750 0.104 222 / 0.28);

  --sem-reasoning: #9BAED5;
  --sem-reasoning: oklch(0.750 0.060 264);
  --sem-reasoning-soft: oklch(0.750 0.060 264 / 0.14);
  --sem-reasoning-border: oklch(0.750 0.060 264 / 0.26);

  /* --- 4-Family Mineral K8s Categories --- */
  --k8s-infra: #98ACBE;
  --k8s-infra: oklch(0.735 0.035 245);
  --k8s-workload: #6AAEEC;
  --k8s-workload: oklch(0.730 0.115 248);
  --k8s-state: #E7AD5B;
  --k8s-state: oklch(0.785 0.120 74);
  --k8s-boundary: #63C3A1;
  --k8s-boundary: oklch(0.750 0.105 168);

  /* --- Effort Calibration Scale (Zero Purple) --- */
  --effort-min: #909AA2;
  --effort-min: oklch(0.680 0.016 245);
  --effort-low: #65C0AC;
  --effort-low: oklch(0.745 0.092 178);
  --effort-med: #5ABFCE;
  --effort-med: oklch(0.750 0.096 208);
  --effort-high: #F0A764;
  --effort-high: oklch(0.785 0.120 62);
  --effort-max: #F07D68;
  --effort-max: oklch(0.715 0.145 32);

  /* --- Diff Highlights --- */
  --diff-add-bg: oklch(0.750 0.118 156 / 0.13);
  --diff-del-bg: oklch(0.720 0.148 24 / 0.13);

  /* --- Elevation Shadows (Dark: tight anchor shadow + hairline/specular) --- */
  --shadow-xs: 0 1px 2px oklch(0 0 0 / 0.28);
  --shadow-sm: 0 1px 2px oklch(0 0 0 / 0.26), 0 6px 18px -4px oklch(0 0 0 / 0.38);
  --shadow-md: 0 2px 6px oklch(0 0 0 / 0.30), 0 14px 36px -6px oklch(0 0 0 / 0.54);
  --shadow-lg: 0 4px 14px oklch(0 0 0 / 0.36), 0 28px 68px -10px oklch(0 0 0 / 0.70);
  --shadow-composer-focus: 0 2px 6px oklch(0 0 0 / 0.28), 0 14px 36px -6px oklch(0 0 0 / 0.52), 0 0 0 1px var(--border-focus);

  /* Legacy Alias Overrides */
  --bg-elevated-hover: var(--bg-surface-2);
}

/* --- Native Electron Window Material Hooks (Mica / Vibrancy · R15 Specificity-Safe) --- */
/*
 * Cascade & Specificity Guarantee (resolves R15):
 * 1. `body` stays `background-color: transparent` so `:root` (`html`) is the single source of truth
 *    for opaque (`var(--bg-canvas)`) vs translucent (`transparent`) root backing.
 * 2. Every translucent material rule uses `:root:where(...)` -> exact specificity (0, 1, 0), matching
 *    `:root` (0, 1, 0) so source order activates Mica/Vibrancy (and Dark overrides Light), while NEVER
 *    accumulating (0, 2, 1) / (0, 3, 1) specificity that could defeat reduced-transparency overrides.
 * 3. Translucent rules are ALSO explicitly opt-in gated by BOTH `@media (prefers-reduced-transparency: no-preference)`
 *    AND `[data-window-focused="true"]:not([data-reduce-transparency="true"])`: unfocused windows,
 *    OS reduced-transparency, or app solid-mode immediately drop back to opaque `:root` defaults.
 * 4. Explicit solid overrides use strictly higher specificity `(0, 1, 1)` / `(0, 2, 0)` as defense-in-depth,
 *    and additionally convert `--bg-glass` -> `var(--bg-elevated)` & `--backdrop-blur-glass: none`.
 */
body {
  background-color: transparent;
}

@media (prefers-reduced-transparency: no-preference) {
  :root:where(
    [data-window-material="mica"][data-window-focused="true"]:not([data-reduce-transparency="true"])
  ) {
    background-color: transparent;
    --bg-chrome-sidebar: oklch(0.955 0.007 85 / 0.72);
    --bg-chrome-titlebar: oklch(0.980 0.005 85 / 0.80);
  }
  :root:where(
    .dark[data-window-material="mica"][data-window-focused="true"]:not([data-reduce-transparency="true"])
  ) {
    background-color: transparent;
    --bg-chrome-sidebar: oklch(0.168 0.004 75 / 0.74);
    --bg-chrome-titlebar: oklch(0.196 0.004 75 / 0.82);
  }
  :root:where(
    [data-window-material="vibrancy"][data-window-focused="true"]:not([data-reduce-transparency="true"])
  ) {
    background-color: transparent;
    --bg-chrome-sidebar: oklch(0.955 0.007 85 / 0.62);
    --bg-chrome-titlebar: oklch(0.980 0.005 85 / 0.78);
  }
  :root:where(
    .dark[data-window-material="vibrancy"][data-window-focused="true"]:not([data-reduce-transparency="true"])
  ) {
    background-color: transparent;
    --bg-chrome-sidebar: oklch(0.168 0.004 75 / 0.64);
    --bg-chrome-titlebar: oklch(0.196 0.004 75 / 0.80);
  }
}

/* Unconditional opaque fallback when OS or app reduces transparency (specificity (0,1,1) / (0,2,0) > (0,1,0)) */
@media (prefers-reduced-transparency: reduce) {
  :root:is(html),
  :root.dark {
    background-color: var(--bg-canvas);
    --bg-chrome-sidebar: var(--bg-sidebar);
    --bg-chrome-titlebar: var(--bg-canvas);
    --bg-glass: var(--bg-elevated);
    --backdrop-blur-glass: none;
  }
}
:root[data-reduce-transparency="true"] {
  background-color: var(--bg-canvas);
  --bg-chrome-sidebar: var(--bg-sidebar);
  --bg-chrome-titlebar: var(--bg-canvas);
  --bg-glass: var(--bg-elevated);
  --backdrop-blur-glass: none;
}
```

#### R16 同步必改：`globals.css` 现有实底白字按钮类迁移（与 `tokens.css` 同提交落地）

引入上述 OKLCH Token 时，**严禁跳过**对 [`globals.css:472-494`](file:///e:/project/navis/apps/desktop/src/renderer/src/styles/globals.css#L472-L494)（`.navis-accent-btn`）与 [`globals.css:554-576`](file:///e:/project/navis/apps/desktop/src/renderer/src/styles/globals.css#L554-L576)（`.cds-btn-danger`）以及 [`ApprovalCard.tsx:389-390`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ApprovalCard.tsx#L389-L390)（`upgrade_rwd`）的同步更新：

```css
/* globals.css:472-494 — 主按钮（供 <Button variant="primary">、Composer 发送、ApprovalCard:400/625、Settings/Dialog 保存 CTA 共用） */
.navis-accent-btn {
  background-color: var(--accent-solid);       /* Light #0F6475 (6.54:1) · Dark #156F80 (5.62:1) */
  color: var(--ink-on-accent);                 /* #FCFBFA，严禁用 --accent 浅青色作背景 */
  transition:
    background-color var(--cds-dur-fast) var(--cds-ease-snap),
    opacity var(--cds-dur-fast) var(--cds-ease-snap),
    box-shadow var(--cds-dur-fast) var(--cds-ease-snap),
    transform var(--cds-dur-fast) var(--cds-ease-snap);
}
.navis-accent-btn:hover:not(:disabled) {
  background-color: var(--accent-solid-hover); /* Light #0F5563 (8.14:1) · Dark #1C7787 (5.04:1) */
}
.navis-accent-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bg-canvas), 0 0 0 3.5px var(--accent); /* 焦环仍使用高明度前景强调色 --accent */
}

/* globals.css:554-576 — 破坏性实底按钮（供 <Button variant="danger"> 共用） */
.cds-btn-danger {
  background-color: var(--sem-danger-solid);       /* Light #A93032 (6.43:1) · Dark #B33738 (5.78:1) */
  color: var(--ink-on-accent);
  transition:
    background-color var(--cds-dur-fast) var(--cds-ease-snap),
    opacity var(--cds-dur-fast) var(--cds-ease-snap),
    box-shadow var(--cds-dur-fast) var(--cds-ease-snap),
    transform var(--cds-dur-fast) var(--cds-ease-snap);
}
.cds-btn-danger:hover:not(:disabled) {
  background-color: var(--sem-danger-solid-hover); /* Light #952428 (7.93:1) · Dark #C04444 (4.87:1) */
}
```

同步清理组件内联白字底色：
- [`ApprovalCard.tsx:389-390`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ApprovalCard.tsx#L389-L390)（`upgrade_rwd` 按钮）：`backgroundColor: "var(--warning)"` + `text-white` → 改用 `bg-[var(--sem-warning-solid)] hover:bg-[var(--sem-warning-solid-hover)] text-[var(--ink-on-accent)]`（Dark `5.58:1 / 4.92:1`，Light `5.57:1 / 6.90:1`）。
- 内联 `text-white` + `backgroundColor: "var(--accent)"` 徽章/图标块（[`CoworkWorkspace.tsx:872-873`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx#L872-L873)、[`SshWorkspaceRails.tsx:400-401`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ssh/SshWorkspaceRails.tsx#L400-L401)、[`SshNavigator.tsx:88-89`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ssh/SshNavigator.tsx#L88-L89)）：统一改用 `var(--accent-solid)` + `var(--ink-on-accent)`。
- **12 组白字实底按钮对比度余量与渲染态实测要求（R16 Round 2 加固）**：全部 12 组（`accent` / `danger` / `warning` × Light / Dark × Default / Hover）vs `--ink-on-accent`（`#FCFBFA`）均经 OKLCH → sRGB 复算严守 sRGB 色域内且全部 **≥ 4.87:1**（8-bit Hex **≥ 4.89:1**，vs `#FFFFFF` **≥ 5.04:1**）。Phase 0 / Phase 1 自动化验收必须对真实挂载的 **Send（Composer 发送）/ Save（Settings & Form 保存）/ Approve（`ApprovalCard` 允许本次、提交回复与 `upgrade_rwd`）/ Danger（`.cds-btn-danger`）** 按钮在 Light 与 Dark 双主题的 **默认态与 `:hover` 渲染态** 读取 `getComputedStyle(btn).color` 与 `backgroundColor` 计算实际渲染 RGB WCAG 2.1 对比度，断言无一低于 `4.5:1`（预期 ≥ `4.8:1`）。

### 3.6 终端（xterm.js）与主题色彩协同更新

更新 [`terminalPool.ts`](file:///e:/project/navis/apps/desktop/src/renderer/src/lib/terminalPool.ts#L28-L74)，消除旧的 `#3B66F5` / `#AD7BF9` 残余，让 SSH / Pod Exec 终端与整体温润曜石/宣石浑然一体：

- **Dark (`NAVIS_DARK_TERMINAL_THEME`)**：`background: "#0F0E0C"`、`foreground: "#EBE9E5"`、`cursor: "#5ABFCE"`、`selectionBackground: "rgba(90, 191, 206, 0.26)"`、`red: "#F37B76"`、`green: "#6AC48E"`、`yellow: "#E7AF59"`、`blue: "#6AAEEC"`、`magenta: "#C495B8"`（柔矿物梅红，替换刺眼霓虹紫）、`cyan: "#5ABFCE"`。
- **Light (`NAVIS_LIGHT_TERMINAL_THEME`)**：`background: "#F4F2EF"`、`foreground: "#171411"`、`cursor: "#0F6475"`、`selectionBackground: "rgba(15, 100, 117, 0.18)"`、`red: "#A93032"`、`green: "#216942"`、`yellow: "#8E5A14"`、`blue: "#195D9A"`、`magenta: "#884A76"`、`cyan: "#0F6475"`。

---

## 4. 离线字体排版系统（`@fontsource-variable/*` 与中英混排工程）

### 4.1 选型矩阵与已验证 NPM 包（100% 离线打包，禁用 Inter）

所有包名、版本与解包体积均经 npm registry 实测验证：

| 排版角色 | 推荐 NPM 包（已验证） | 最新版本 | 解包体积 | CSS `font-family` 名称 | 选型理由（Why This Font） |
|---|---|---|---|---|---|
| **主界面无衬线 UI (`--font-sans`)** | **`@fontsource-variable/geist`** | `^5.3.1` | **181 KB** | `'Geist Variable'` | 遵循 `taste-skill` 禁用 `Inter` 的铁律，同时契合 `ui-ux-pro-max-skill` 开发者工具首选。几何精准、字怀开阔、Windows ClearType 12–14px 清晰锐利、内置等宽数字 `tnum`；全可变字重（100–900）仅 181 KB。 |
| **代码 / 终端 / YAML (`--font-mono`)** | **`@fontsource-variable/jetbrains-mono`** | `^5.3.1` | **204 KB** | `'JetBrains Mono Variable'` | x 高度比普通等宽字体高 ~9%，在 12px SSH 终端与 K8s Pod 日志中可读性极佳；`0/O`、`1/l/I` 明确区分防止集群哈希/密钥误读；单一可变包仅 204 KB（相比 `@fontsource/ibm-plex-mono` 静态版 1.64 MB 轻 8 倍）。*（备选极简几何风：`@fontsource-variable/geist-mono@^5.3.1`，172 KB）* |
| **Cowork 编辑长文衬线 (`--font-serif`)** | **`@fontsource-variable/newsreader`** | `^5.3.1` | **1.28 MB** | `'Newsreader Variable'` | Production Type 专为屏幕长文设计的**双轴可变衬线体（`wght` + 光学尺寸 `opsz`）**，在设置“回复字体 → 衬线阅读体”中赋予 Cowork 真正的纸媒编辑室质感，彻底告别 Windows `Georgia`/`SimSun` 粗糙感。 |
| **无障碍高可读 (`--font-readable`)** | **`@fontsource-variable/atkinson-hyperlegible-next`** | `^5.3.1` | **131 KB** | `'Atkinson Hyperlegible Next Variable'` | 兑现当前 [`AppearanceTab.tsx:75`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/settings/tabs/AppearanceTab.tsx#L75) 已有但实际缺失的“高可读性 (Accessible)”选项，仅 131 KB 即可为低视力/长时间排障用户提供真正离线的字形辨识优化。 |
| **中文 CJK 无衬线（全场景主力中文）** | **`@fontsource-variable/noto-sans-sc`**（**已锁定决策 1B**） | `^5.3.2` | **4.87 MB** | `'Noto Sans SC Variable'` | 正式纳入 **5 件套必装离线可变字体**（5 包合计解包 **~6.7 MB**），彻底消除 Windows `Microsoft YaHei` 主力中文渲染与跨平台字形/字重断层；Fontsource 按字频拆分 `unicode-range` `.woff2` 按需解码，零首屏阻塞（详见 4.2）。 |

**离线字体体积预算汇总（5 件套合计 ~6.7 MB 解包，100% 离线自托管）**：
`geist`（181 KB）+ `jetbrains-mono`（204 KB）+ `newsreader`（1.28 MB；仅导入 `/opsz.css` 正体光学尺寸轴）+ `atkinson-hyperlegible-next`（131 KB）+ `noto-sans-sc`（4.87 MB）= **6.67 MB（~6.7 MB 解包）**。

**一键安装命令（`apps/desktop` 目录）**：

```bash
# 正式必装 5 件套离线可变字体（合计 ~6.7 MB 解包，100% 离线，已锁定决策 1B）
npm --workspace=@navis/desktop install \
  @fontsource-variable/geist \
  @fontsource-variable/jetbrains-mono \
  @fontsource-variable/newsreader \
  @fontsource-variable/atkinson-hyperlegible-next \
  @fontsource-variable/noto-sans-sc
```

### 4.2 CJK 离线一致策略（已锁定 1B）与中英混排工程

1. **正式采纳方案——策略 B（100% 离线打包 `@fontsource-variable/noto-sans-sc@^5.3.2`）**：
   - 拉丁字母、数字、标点 100% 由离线打包的 `Geist Variable` / `JetBrains Mono Variable` / `Newsreader Variable` / `Atkinson Hyperlegible Next Variable` 渲染；中文字符与全角标点由随包离线的 **`'Noto Sans SC Variable'`** 统一承接，**彻底摆脱 Windows 10/11 `Microsoft YaHei` 主力渲染回退**，在 Windows 与 macOS 上获得一致的可变字重（100–900）与精密混排观感。
   - Fontsource 已将 `@fontsource-variable/noto-sans-sc` 拆分为按常用字频分组的 `unicode-range` `.woff2` 分片，Chromium 仅在页面出现对应汉字区间时按需解码加载，不会阻塞首屏渲染。
   - 操作系统自带 CJK 字体（`"PingFang SC"` / `"Hiragino Sans GB"` / `"Microsoft YaHei UI"` / `"Noto Sans CJK SC"` / `"Songti SC"` / `"SimSun"`）**仅保留在 `'Noto Sans SC Variable'` 之后作为极端异常时的最后应急兜底（last-resort fallback）**，正常离线运行期绝不命中 `Microsoft YaHei`。
2. **已放弃备选（历史注记：策略 A）**：
   - 原 0 KB 备选策略 A（依赖 OS 原生 `Microsoft YaHei UI` / `PingFang SC` + `'Navis CJK Bridge'` `@font-face` `size-adjust`/`ascent-override` 度量校准）虽节省 ~4.87 MB 体积，但无法根除 Windows 10/11 下微软雅黑字形老旧与中等字重断层问题，已在决策 **1B** 中正式放弃，不进入实施范围。
3. **中英混排与标点工程规则**：
   - 在长文容器 `.navis-prose` 启用渐进增强 `text-autospace: normal;`（Chromium 140+ / Electron 45 原生支持！自动在中英文与数字间注入 ~1/8 em 光学呼吸间距，无需手动敲空格），并设置 `hanging-punctuation: allow-end;` 与 `line-break: strict;`。
   - **连字（Ligatures）铁律**：
     - Monaco 编辑器 / Markdown 只读代码块：允许 `font-variant-ligatures: contextual;`（`calt`），提升阅读流畅度；
     - **xterm.js 交互终端、审批命令框、可复制单行命令**：**强制 `font-variant-ligatures: none;`**，避免 `!=`、`>=`、`=>`、`--` 被合体显示导致运维人员误判真实字符！

### 4.3 完整字阶系统（Complete Type Scale）

| 角色（Token / Class） | 字体族 | `font-size` | `line-height` | `letter-spacing` | `font-weight` | OpenType 特性与数字规则 | 典型应用场景 |
|---|---|---|---|---|---|---|---|
| **Display / Empty Greeting** | `--font-sans` | `24px` (`1.5rem`) | `1.25` (`30px`) | `-0.025em` | `560` | `font-feature-settings: "ss01", "cv01"` | Cowork 空态问候语、引导页主标题 |
| **Window Title** | `--font-sans` | `13px` (`0.8125rem`) | `1.38` (`18px`) | `-0.01em` | `550` | `font-variant-numeric: tabular-nums` | 无边框标题栏任务标题、品牌字标 |
| **Section Heading** | `--font-sans` | `15px` (`0.9375rem`) | `1.4` (`21px`) | `-0.015em` | `600` | `font-variant-numeric: tabular-nums` | Settings 区块标题、Cluster Overview 卡片头、Modal 标题 |
| **Body UI** | `--font-sans` | `13px` (`0.8125rem`) | `1.46` (`19px`) | `0` | `400 / 500` | `font-variant-numeric: tabular-nums` | 侧边栏列表、菜单项、表单控件、按钮 |
| **Cowork Editorial Prose** | `--font-prose` (`Geist` 或 `Newsreader`) | `14.5px` (`0.90625rem`)<br>*(Serif 模式 `15.5px`)* | `1.72` (`25px`) | `0`（中文 `0.005em`） | `400`（加粗 `600`） | `text-autospace: normal`; Serif 启用 `font-optical-sizing: auto` | AI 助手长文回复、Artifact Markdown 预览 |
| **Compact Ops Table** | `--font-sans` + 数值列 `--font-mono` | `12px` (`0.75rem`) | `1.33` (`16px`) | `0` | `400`（名称 `500`） | **强制 `tabular-nums`**（CPU/Mem/Restarts/Age/Latency 垂直对齐） | K8s ResourceTable、SSH HostTable、SFTP 文件列表、审计日志 |
| **Code & Terminal** | `--font-mono` | `12.5px`（代码块）<br>`12px`（xterm 默认，可调 10–20px） | `1.6`（代码）<br>`1.35`（终端） | `0` | `400`（关键字 `550`） | `font-variant-numeric: slashed-zero tabular-nums`; 终端禁用 `ligatures` | Diff 卡片、YAML 编辑器、Bash 工具输出、SSH/Pod 终端 |
| **Micro Meta & Badge** | `--font-sans` / `--font-mono` | `11px` (`0.6875rem`) | `1.27` (`14px`) | `+0.02em`（全大写标签 `+0.04em`） | `550` | **强制 `tabular-nums`**；禁止出现 `< 10.5px` 不可读微字 | `PROD`/`STAGING` 徽章、Token 用量、快捷键 `<kbd>`、侧栏分组标题 |

### 4.4 `electron-vite` 离线打包与预加载工程指南

1. **入口导入顺序**（[`apps/desktop/src/renderer/src/main.tsx`](file:///e:/project/navis/apps/desktop/src/renderer/src/main.tsx) 最顶部，先于 `globals.css`，全量 5 件套）：
   ```ts
   import "@fontsource-variable/geist";
   import "@fontsource-variable/jetbrains-mono";
   import "@fontsource-variable/newsreader/opsz.css";
   import "@fontsource-variable/atkinson-hyperlegible-next";
   import "@fontsource-variable/noto-sans-sc";
   import "./styles/globals.css";
   ```
   > **为什么直接导入 5 件套官方包而不是手切子集？** Fontsource 可变字体包天然通过 CSS `unicode-range` 按脚本与字频分割 `.woff2`。拉丁/等宽/衬线/高可读 4 包（`geist` 181 KB + `jetbrains-mono` 204 KB + `atkinson-hyperlegible-next` 131 KB + `newsreader/opsz.css` 省去不常用斜体）合计 ~1.8 MB，加上 `@fontsource-variable/noto-sans-sc@^5.3.2`（4.87 MB）总计 **~6.7 MB 解包**；其中 `noto-sans-sc` 被切分为按字频分组的 `.woff2` 分片，Chromium 仅按页面出现的汉字按需解码，零首屏阻塞且 100% 离线确定性渲染。
2. **`electron.vite.config.ts` 关键配置校验**：
   - 在 [`electron.vite.config.ts`](file:///e:/project/navis/apps/desktop/electron.vite.config.ts#L75-L95) 的 `renderer` 配置显式设置 `base: "./"`（保障打包后 `file://` 协议相对加载 `./assets/*.woff2` 绝不出现 404），并将 `build.assetsInlineLimit: 0`（对 5 件套尤为关键：严禁把 `noto-sans-sc` 的多片 `.woff2` 内联为巨大 Base64 拖慢 CSS 解析，确保所有字体作为独立资产驻留 ASAR 按需加载）。
3. **CSP 与类型声明校验**：
   - [`index.html:8`](file:///e:/project/navis/apps/desktop/src/renderer/index.html#L8) 已配置 `font-src 'self' data:;`，天然放行打包后的本地 `.woff2`，无需任何外网白名单。
   - 在 `src/renderer/src/vite-env.d.ts` 声明 `declare module "@fontsource-variable/*";` 避免 TypeScript 报错。
4. **字体栈更新（[`App.tsx:29-45`](file:///e:/project/navis/apps/desktop/src/renderer/src/App.tsx#L29-L45)）**：
   ```ts
   // 决策 1B：'Noto Sans SC Variable' 承接全场景主力中文，OS CJK 字体仅保留作最后应急兜底
   const CJK_EMERGENCY_SANS_FALLBACK =
     '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif';
   const CJK_EMERGENCY_SERIF_FALLBACK =
     '"Songti SC", "Noto Serif CJK SC", "SimSun", Georgia, serif';

   const INTERFACE_FONT_STACK = {
     system: `"Geist Variable", "Noto Sans SC Variable", ${CJK_EMERGENCY_SANS_FALLBACK}`,
     sans: `"Geist Variable", "Noto Sans SC Variable", ${CJK_EMERGENCY_SANS_FALLBACK}`,
     readable: `"Atkinson Hyperlegible Next Variable", "Noto Sans SC Variable", ${CJK_EMERGENCY_SANS_FALLBACK}`,
     mono: `"JetBrains Mono Variable", "Noto Sans SC Variable", "Cascadia Mono", "SFMono-Regular", Menlo, Consolas, monospace`,
   };
   const RESPONSE_FONT_STACK = {
     match: "var(--font-interface)",
     sans: `"Geist Variable", "Noto Sans SC Variable", ${CJK_EMERGENCY_SANS_FALLBACK}`,
     serif: `"Newsreader Variable", "Noto Sans SC Variable", ${CJK_EMERGENCY_SERIF_FALLBACK}`,
     readable: `"Atkinson Hyperlegible Next Variable", "Noto Sans SC Variable", ${CJK_EMERGENCY_SANS_FALLBACK}`,
     mono: `"JetBrains Mono Variable", "Noto Sans SC Variable", "Cascadia Mono", "SFMono-Regular", Menlo, Consolas, monospace`,
   };
   // 注：`--font-interface`、`--font-response`、`--font-serif`、`--font-code` 默认已在 `styles/tokens.css` 的 `:root` 声明，确保首屏与 Tailwind `font-sans`/`font-prose`/`font-mono` 在 React 水合前即刻生效。
   ```
5. **离线 5 件套字体验收三段式门禁（R17 非脆弱校验协议，替代“首屏全部 5 套 `loaded`”误报条件）**：
   - **为什么禁止断言“冷启动首屏 5 套字体及全部 CJK 分片均为 `loaded`”？** 浏览器 CSS Font Loading 按元素可见字族与 `unicode-range` 懒解码：默认首屏界面仅渲染无衬线 UI 与可见汉字子集，未切至“衬线回复”或“高可读性”时 `Newsreader Variable` / `Atkinson Hyperlegible Next Variable` 与未出现的 CJK 分片天然处于 `unloaded`（这是性能优势，而非缺陷）；**严禁为迁就错误断言而在启动时 eager preload 全部 CJK 分片**。
   - **三项确定性非脆弱检查（全部 PASS 方可通过 Phase 0/1 字体门禁）**：
     1. **构建产物资产完整性与体积增量（Package Asset Integrity）**：检查打包构建目录 `out/renderer/assets/` 及 ASAR 资源清单（`npx asar list`），确认已锁定决策 **1B** 的全部 **5 个 `@fontsource-variable/*` 包**（`geist`、`jetbrains-mono`、`newsreader`、`atkinson-hyperlegible-next`、`noto-sans-sc`）对应 `.woff2` 文件完整存在且未被内联为超大 Base64（`assetsInlineLimit: 0`）；精确计量并归档**解包资产总大小（预算 ~6.7 MB）与最终安装包（NSIS / DMG）实测体积增量**。
     2. **首屏真实渲染字形校验（First-Paint Real Glyph Check）**：在完全断网环境下启动打包版 Electron，通过 DevTools `Computed → Rendered Fonts`（或 Playwright/CDP `CSS.getPlatformFontsForNode`）抽样检查默认首屏可见的 UI 拉丁/数字文本、中文界面文案与代码块/等宽片段，断言各元素实际渲染字族分别命中自托管 `Geist Variable` / `Noto Sans SC Variable` / `JetBrains Mono Variable`，**Windows 平台主力中文与 UI 零回退至 `Microsoft YaHei` / `Microsoft YaHei UI` / `Consolas`**。
     3. **断网打包环境显式样本按需加载校验（Explicit Offline Sample Load Check）**：在同一断网打包版 Electron 中，调用 `document.fonts.load(...)` 对全部 5 套字体的代表性拉丁、衬线、高可读、等宽与高频中文样本及字重/分片显式触发按需加载，断言全部返回非空 `FontFace[]` 且 `status === "loaded"`，同时全程 **零外网请求、零 `file://` 404 错误、零 CSP 报错**（无需且禁止启动预加载全部 CJK 分片）：
        ```ts
        const OFFLINE_FONT_SAMPLES = [
          { desc: '400 14px "Geist Variable"', text: "Navis Cowork Ops 0123456789" },
          { desc: '600 14px "Geist Variable"', text: "Navis Cowork Ops 0123456789" },
          { desc: '400 12.5px "JetBrains Mono Variable"', text: "kubectl get pods -A != 0O1lI" },
          { desc: '550 12.5px "JetBrains Mono Variable"', text: "kubectl get pods -A != 0O1lI" },
          { desc: '400 15.5px "Newsreader Variable"', text: "Calm Editorial Studio" },
          { desc: '600 15.5px "Newsreader Variable"', text: "Calm Editorial Studio" },
          { desc: '400 14px "Atkinson Hyperlegible Next Variable"', text: "Il10O8B Readable Diagnostics" },
          { desc: '600 14px "Atkinson Hyperlegible Next Variable"', text: "Il10O8B Readable Diagnostics" },
          { desc: '400 14px "Noto Sans SC Variable"', text: "集群命名空间审批节点运行中允许本次拒绝设置终端" },
          { desc: '600 14px "Noto Sans SC Variable"', text: "集群命名空间审批节点运行中允许本次拒绝设置终端" },
        ] as const;

        for (const sample of OFFLINE_FONT_SAMPLES) {
          const faces = await document.fonts.load(sample.desc, sample.text);
          if (faces.length === 0 || faces.some((f) => f.status !== "loaded")) {
            throw new Error(`Offline font load failed: ${sample.desc}`);
          }
        }
        ```

---

## 5. 图标工程体系（`lucide-react` 规范与完整语义图标字典）

Navis 已安装 `lucide-react@^1.91.0`。遵循 [`lucide-icons/lucide`](https://github.com/lucide-icons/lucide) 官方 24×24 网格与光学描边比例准则，建立零歧义的图标治理规范。

### 5.1 尺寸与描边宽度治理矩阵（Size × Stroke Governance）

Lucide 图标默认按 24px 画布 `strokeWidth={2}` 等比缩放，导致 `12px–14px` 图标在 1x Windows 屏幕上过细发虚，而 `24px+` 图标显得笨重。Navis 采用**反比光学补偿矩阵**：

| 档位 | 图标尺寸 | Tailwind 类 | `strokeWidth` | `absoluteStrokeWidth` | 光学视觉线宽 | 图标–文字间距 (`gap`) | 最小可点击容器 | 适用场景 |
|---|---|---|---|---|---|---|---|---|
| **XS (Micro)** | `12px` | `size-3` | **`1.75`** | `false` | ~`0.88px`（清晰不糊） | `4px` (`gap-1`) | `20×20px`（行内微按钮） | 表头排序箭头、徽章前置图标、折叠小三角、复制反馈勾、分支页码箭头 |
| **SM (Compact)** | `14px` | `size-3.5` | **`1.75`** | `false` | ~`1.02px` | `6px` (`gap-1.5`) | `28×28px` (`size-7`) | TitleBar 按钮、K8s/SSH 侧栏树、Dockview 标签、表格行操作、工具步进图标 |
| **MD (Default)** | `16px` | `size-4` | **`1.5`** | `false` | `1.00px`（黄金基线） | `8px` (`gap-2`) | `32×32px` (`size-8`) | Sidebar 主导航、Composer 底部工具栏、弹窗关闭、设置项图标 |
| **LG (Feature)** | `18px` | `size-[18px]` | **`1.5`** | `false` | ~`1.13px` | `10px` (`gap-2.5`) | `36×36px` (`size-9`) | 审批卡风险徽章图标、工作区大切换器、抽屉区块头 |
| **XL (Hero)** | `20px–24px` | `size-5` / `size-6` | **`1.5`** | **`true`** | 恒定 `1.50px` | `12px` (`gap-3`) | `44×44px` | 空态插画图标、文件拖拽遮罩图标、错误/离线引导状态 |

### 5.2 统一包装组件与状态视觉法则

在 `components/ui/NavisIcon.tsx` 建立薄包装层（禁止在业务组件中散写 `1.33`/`1.85`/`2`）：

```tsx
import type { LucideIcon, LucideProps } from "lucide-react";

const ICON_PRESETS = {
  xs: { size: 12, strokeWidth: 1.75, absoluteStrokeWidth: false },
  sm: { size: 14, strokeWidth: 1.75, absoluteStrokeWidth: false },
  md: { size: 16, strokeWidth: 1.5, absoluteStrokeWidth: false },
  lg: { size: 18, strokeWidth: 1.5, absoluteStrokeWidth: false },
  xl: { size: 22, strokeWidth: 1.5, absoluteStrokeWidth: true },
} as const;

export type NavisIconSize = keyof typeof ICON_PRESETS;

export function NavisIcon({
  icon: Icon,
  scale = "md",
  className,
  ...rest
}: { icon: LucideIcon; scale?: NavisIconSize } & Omit<LucideProps, "size" | "strokeWidth">) {
  const preset = ICON_PRESETS[scale];
  return (
    <Icon
      aria-hidden="true"
      size={preset.size}
      strokeWidth={preset.strokeWidth}
      absoluteStrokeWidth={preset.absoluteStrokeWidth}
      className={className ? `shrink-0 ${className}` : "shrink-0"}
      {...rest}
    />
  );
}
```

- **激活 vs 非激活状态铁律**：
  - **非激活态**：线条图标 + `var(--ink-tertiary)`（Hover 升至 `var(--ink-primary)`）。
  - **激活态**：线条图标保持同一几何族，升至 `var(--ink-primary)` 或对应工作区色，并配合低透明度双色微填充 `fill="color-mix(in oklch, currentColor 14%, transparent)"`（仅对闭合轮廓如 `Hexagon`、`Star`、`Pin`、`ShieldCheck` 生效），**严禁混用第三方实心图标包**导致风格撕裂。

### 5.3 Navis 完整语义图标字典（全部 100% 验证于已安装 `lucide-react@1.91.0`）

#### A. 工作区、应用壳层与全局操作

| 功能领域 | 语义项 | 唯一指定 Lucide 图标 | 推荐档位 | 颜色语义 |
|---|---|---|---|---|
| **三工作区** | Cowork AI 协作 | `Compass`（替换易显 AI 套壳的 `Sparkles`！） | `sm` / `md` | 激活 `var(--ws-cowork)` |
| | K8s 多集群工作台 | `Hexagon` | `sm` / `md` | 激活 `var(--ws-k8s)` |
| | Linux SSH / SFTP 运维 | `SquareTerminal` | `sm` / `md` | 激活 `var(--ws-ssh)` |
| **导航与视图** | 新任务 / 新建 | `Plus` | `sm` | `--ink-inverse` on `--accent-solid` |
| | 全局命令面板 / 搜索 | `Search` / `Command` | `md` / `xs` | `--ink-secondary` |
| | 技能与工具（Skills & MCP） | `Blocks` | `md` | `--ink-secondary` |
| | 定时任务（Schedules） | `CalendarClock` | `md` | `--ink-secondary` |
| | 展开/收起侧边栏 | `PanelLeftOpen` / `PanelLeftClose` | `md` | `--ink-secondary` |
| | 右侧文件/产出物抽屉 | `PanelRight` | `md` | 激活 `--accent` |
| | 底部 Dock / 向右分屏 | `PanelBottom` / `Columns2` | `sm` | `--ink-secondary` |
| | 主题切换（浅/深/跟随系统） | `Sun` / `Moon` / `Monitor` | `md` | `--ink-secondary` |
| | 设置 | `Settings` | `md` | `--ink-secondary` |
| **窗口控制 (Win)** | 最小化 / 最大化 / 关闭 | `Minus` / `Square` / `X` | `sm` | `--ink-tertiary`（关闭悬停白字红底） |

#### B. Cowork / Pi 内置工具、会话树与对话控制

| 功能领域 | 语义项 | 唯一指定 Lucide 图标 | 推荐档位 | 颜色语义 |
|---|---|---|---|---|
| **Tier 1 内置工具** | `Read` 读取文件 | `FileText` | `sm` | `--ink-secondary` |
| | `Write` 创建/写入文件 | `FilePlus2` | `sm` | `--sem-success` |
| | `Edit` 编辑文件（Diff） | `FileDiff` | `sm` | `--sem-warning` |
| | `Glob` / `find` / `ls` 查找文件 | `FolderSearch` | `sm` | `--ink-secondary` |
| | `Grep` 搜索代码内容 | `SearchCode` | `sm` | `--ink-secondary` |
| | `Bash` 执行命令 / 后台任务 | `Terminal` / `Activity` | `sm` | `--accent` |
| | `ReadPdf` / `read_pdf` PDF 解析 | `BookOpenText` | `sm` | `--ws-cowork` |
| | `WebFetch` / `WebSearch` | `Globe` / `Radar` | `sm` | `--sem-info` |
| | `Task` 委派子智能体 / `stop_task` | `GitFork` / `OctagonX` | `sm` | `--sem-reasoning` / `--sem-danger` |
| | `ask_user` 向用户追问 | `CircleHelp` | `sm` / `lg` | `--accent` |
| **Pi 对话控制** | 发送 / 停止执行 | `ArrowUp` / `Square` (`fill-current`) | `sm` | `--ink-inverse` / `--sem-danger` |
| | Mid-Turn Steering（立即补充） | `CornerDownRight` | `xs` / `sm` | `--accent` |
| | Follow-Up Queue（排队发送） | `ListPlus` | `xs` / `sm` | `--ink-secondary` |
| | JSONL 会话分支 / 会话树 | `GitBranch` / `ListTree` | `xs` / `sm` | `--ink-secondary` |
| | 编辑并重发 / 重新生成 | `Pencil` / `RotateCcw` | `xs` | `--ink-secondary` |
| | 上下文窗口压缩 (`/compact`) | `Shrink` | `sm` | `--sem-info` |
| | 推理思考（Thinking / Reasoning） | `Brain` | `sm` | `--sem-reasoning` |
| | 渐进式 Skill 激活 / `AGENTS.md` | `BookMarked` / `ScrollText` | `sm` | `--ws-cowork` / `--ink-secondary` |
| | 上传附件 / 产出物交付 | `Paperclip` / `FileOutput` | `md` / `sm` | `--ink-secondary` / `--accent` |

#### C. VM 沙箱、目录挂载权限与 HITL 风险分级

| 功能领域 | 语义项 | 唯一指定 Lucide 图标 | 推荐档位 | 颜色语义 |
|---|---|---|---|---|
| **挂载模式** | 添加工作文件夹 | `FolderPlus` | `md` | `--ink-secondary` |
| | `ro` 只读挂载 | `FolderLock` | `sm` | `--ink-secondary` |
| | `rw` 可写禁删（`fsguard` 保护） | `FolderCheck` | `sm` | `--accent` |
| | `rwd` 可写可删（已提权，支持「降回禁删 (rw)」） | `FolderOpen` | `sm` | `--sem-warning` |
| | `off` 已停用挂载 | `FolderX` | `sm` | `--ink-muted` |
| | `hideGlobs` 敏感路径隐藏盾 | `EyeOff` | `xs` | `--sem-reasoning` |
| **执行权限模式** | `ask` 逐次审批（默认安全） | `Hand` | `sm` | `--ink-secondary` |
| | `auto` 安全自动（破坏操作仍拦截） | `ShieldCheck` | `sm` | `--accent` |
| | `bypass` 跳过审批（高危） | `ShieldAlert` | `sm` | `--sem-danger` |
| **HITL 审批风险** | Safe / ReadOnly | `CircleCheck` | `sm` | `--sem-success` |
| | Mutating（中危写入） | `ShieldAlert` | `lg` / `sm` | `--sem-warning` |
| | Destructive / PROD（高危破坏） | `TriangleAlert` | `lg` / `sm` | `--sem-danger` |
| | `upgrade_rwd` 删文件提权 | `LockOpen` | `lg` / `sm` | `--sem-warning` |
| | 批准本次 / 本会话允许 / 拒绝 | `Check` / `CheckCheck` / `ShieldOff` | `sm` | `--ink-inverse` / `--ink-primary` / `--ink-secondary` |
| **微虚拟机状态** | VM 运行中 / 启动中 / 未运行 | `Box` / `Cpu` / `PowerOff` | `sm` | `--sem-success` / `--sem-warning` / `--ink-muted` |

#### D. Kubernetes 多集群与 16 个 K8s Ops MCP 工具

> 注：`services/ops-daemon/internal/mcp/` 共注册 **33 个 Ops MCP 工具** = **3 Workspace**（见下方 F 节）+ **16 K8s**（`k8s_tools.go`）+ **14 SSH**（`ssh_tools.go`, `ssh_tools_mutating.go`）。其中 `k8s_read_secret_values` 为 `k8s_get_resource(includeSecretValues: true)` 触发的内部 `RiskMutating` 审批子规则，不单独计为注册工具。

| 类别 | 资源 / 工具语义 | 唯一指定 Lucide 图标 | 类别矿物色 |
|---|---|---|---|
| **Infra** | 集群目录 / Overview / Nodes / Namespaces | `FolderCog` / `LayoutDashboard` / `Server` / `Layers3` | `--k8s-infra` |
| **Workloads** | Pods / Deployments / StatefulSets / DaemonSets / ReplicaSets / Jobs / CronJobs | `Box` / `Layers` / `Database` / `Cpu` / `Layers2` / `Workflow` / `Clock` | `--k8s-workload` |
| **Helm & CRD** | Helm Releases / Charts / Repositories / CRDs (`k8s_explain_crd`) | `Package` / `Ship` / `BookOpen` / `Blocks` | `--k8s-workload` |
| **State & Config** | ConfigMaps / Secrets（含 `k8s_read_secret_values` 内部审批子规则） / PV & PVC / StorageClasses / HPAs / PDBs / Events | `FileText` / `FileKey` / `HardDrive` / `Database` / `Gauge` / `ShieldCheck` / `Activity` | `--k8s-state` |
| **Boundary** | Services / Ingresses / NetworkPolicies / Port-Forwards / ServiceAccounts / Roles & Bindings | `Network` / `Globe` / `Shield` / `Plug` / `Users` / `KeyRound` | `--k8s-boundary` |
| **K8s 运维动作** | Scale / Rollout Restart / Cordon & Drain / YAML Apply Diff / Pod Logs / Pod Exec / Audit | `Scaling` / `RotateCw` / `Ban` / `FileDiff` / `ScrollText` / `Terminal` / `History` | 按风险等级着色 |

#### E. Linux SSH / SFTP 与 14 个 SSH Ops MCP 工具

> 风险分级严格对齐 Go 实现：只读 7、变更 3（`ssh_sftp_write_diff`, `ssh_systemd_reload_or_restart`, `ssh_sftp_chmod_chown`）、破坏性 4（**`ssh_exec_command`**, `ssh_sudo_exec`, `ssh_sftp_delete`, `ssh_signal_process`）。

| 类别 | 功能 / 工具语义 | 唯一指定 Lucide 图标 | 推荐档位 |
|---|---|---|---|
| **主机与目录** | 主机目录 / 收藏 / 最近 / 常用 / 分组目录树 | `Server` / `Star` / `Clock` / `Flame` / `FolderTree` | `sm` |
| **会话与终端** | SSH 只读终端 (`ssh_exec_readonly`) / 本机 PTY / 多主机并发广播 / 破坏性命令 (`ssh_exec_command`, `ssh_sudo_exec`) | `SquareTerminal` / `Terminal` / `LayoutGrid` / `ShieldAlert` | `sm` |
| **SFTP 文件** | 目录列表 / 文本预览 / Diff 写入 / 上传 / 下载 / 权限 `chmod/chown` / 删除 | `FolderOpen` / `FileCode2` / `FileDiff` / `HardDriveUpload` / `HardDriveDownload` / `KeySquare` / `Trash2` | `sm` |
| **网络与安全** | 端口转发隧道 / 凭证库 / 密钥指纹验证 / 2FA 校验 / 外部 MCP 网关 | `Waypoints` / `KeyRound` / `Fingerprint` / `Lock` / `PlugZap` | `sm` |
| **主机观测** | 实时监控指标 (`ssh_get_host_metrics`) / 进程管理 (`ssh_signal_process`) / Systemd / Journald 日志 / 审计 | `Activity` / `Cpu` / `ServerCog` / `ScrollText` / `History` | `sm` |

#### F. `ops-daemon /mcp` Workspace 桥接工具（3 个，补齐全部 33 个 Ops MCP 工具）

| 工具名 | 语义说明 | 唯一指定 Lucide 图标 | 推荐档位 | 颜色语义 |
|---|---|---|---|---|
| `navis_workspace_info` | 读取当前会话挂载、集群与主机上下文元信息 | `Info` | `sm` | `--ink-secondary` |
| `navis_list_outputs` | 枚举会话 `outputs/` 交付产出物清单 | `FileOutput` | `sm` | `--accent` |
| `navis_read_context` | 按需读取关联的只读上下文片段 | `BookOpen` | `sm` | `--ws-cowork` |

---

## 6. 空间、材质、双密度与核心组件文法

### 6.1 4px 空间网格与同心圆角嵌套定律

1. **严格 4px 空间标尺**（禁止出现 `7px`、`11px`、`13px` 等随意间距）：
   - `2px`（发丝微调）、`4px` (`gap-1`)、`8px` (`gap-2`)、`12px` (`gap-3`)、`16px` (`gap-4`)、`20px` (`p-5`)、`24px` (`gap-6`)、`32px` (`p-8`)、`48px` (`py-12`)。
2. **同心圆角嵌套公式（Concentric Radius Law）**：
   $$R_{\text{inner}} = \max(4\text{px},\; R_{\text{outer}} - \text{padding})$$
   - **Composer 容器**：`R_outer = 20px`（`--radius-vessel`），底部操作栏距容器外缘 `padding = 12px` → 内部按钮 `R_inner = 8px`（`--radius-md`），视觉同心完美贴合。
   - **Popover / Command Palette / 下拉菜单**：`R_outer = 12px`（`--radius-xl`），`padding = 4px` → 内部选项行 `R_inner = 8px`（`--radius-md`）。
   - **ApprovalCard / 弹窗内嵌代码块**：卡片 `R_outer = 12px`（`p-4 = 16px`），内嵌 Diff 区域采用 `R_inner = 8px`（不再额外套第三层边框）。
   - **Modal 对话框（Settings 等）**：`R_outer = 16px`（`--radius-2xl`），内部控件保持 `8px` / `6px`。
   - **微徽章 / `<kbd>` / 状态点标签**：统一 `4px`（`--radius-xs`）或全胶囊 `9999px`（仅限极简状态 pill，如“返回 K8s”上下文返回胶囊）。

### 6.2 明暗双模深度阶梯（Elevation Ladder — Light vs Dark Physics）

遵循物理光学差异，**禁止在深色模式套用浅色模式的大投影**：

| 层级 | 组件示例 | Light 模式表现 | Dark 模式表现 |
|---|---|---|---|
| **Level 0 (Recessed)** | Sidebar、Code Block、终端画布 | `--bg-sidebar` / `--bg-code` + `1px solid var(--border-hairline)`，**零阴影** | `--bg-sidebar` / `--bg-code`（亮度低于 Canvas）+ `1px solid var(--border-hairline)`，**零阴影** |
| **Level 1 (Base)** | 主画布、K8s 表体、Dockview 面板 | `--bg-canvas` (`#FAF8F5`)，通过 `1px --border-hairline` 分区 | `--bg-canvas` (`#161513`)，通过 `1px --border-hairline` 分区 |
| **Level 2 (Raised)** | 卡片、Composer、ApprovalCard、次按钮 | `--bg-elevated` (`#FEFEFC`) + `1px --border-subtle` + `--shadow-sm` | `--bg-elevated` (`#201F1D`) + `1px --border-subtle` + **`--specular-top`（顶部 1px 微亮边）** + `--shadow-xs` |
| **Level 3 (Floating)** | Popover、下拉菜单、Tooltip、Toast | `--bg-glass` + `backdrop-filter: var(--backdrop-blur-glass)` (`blur(16px)`) + `1px --border-subtle` + `--shadow-md`（降低透明度时自动退化为实色 `--bg-elevated` + `none`） | `--bg-glass` + `backdrop-filter: var(--backdrop-blur-glass)` (`blur(18px)`) + `1px --border-default` + **`--specular-popover`** + `--shadow-md`（降低透明度时自动退化为实色 `--bg-elevated` + `none`） |
| **Level 4 (Modal)** | SettingsModal、CommandPalette、ConfirmDialog | `--bg-canvas` + `1px --border-default` + `--shadow-lg` + `--bg-scrim` | `--bg-elevated` + `1px --border-strong` + `--specular-popover` + `--shadow-lg` + `--bg-scrim` |

### 6.3 无边框窗口几何与双密度契约（Window Shell & Dual Density）

1. **无边框 TitleBar 跨平台几何（高度统一收紧至 `40px` / `h-10`，比当前 `44px` 更精干）**：
   - **Windows 10/11**：右上角窗口控制按钮升级为符合 Windows Fluent 2 肌肉记忆的 **`46px × 40px`** 全贴边矩形按钮（`gap: 0`，取消当前零散 `size-7 rounded-md` 悬浮小方块），最小化/最大化悬停 `var(--bg-hover)`，关闭按钮悬停 `#C42B1C` 配 `#FFFFFF`，图标严格居中 `14px / strokeWidth={1.5}`。
   - **macOS**：主进程配置 `trafficLightPosition: { x: 14, y: 12 }`；Sidebar 展开时左侧预留 `76px` 红绿灯安全区（Sidebar 顶部自身承载拖拽区），Sidebar 收起时 TitleBar 左侧自动应用 `pl-[76px]`。
2. **三工作区外壳几何**：
   - `Sidebar`：默认宽度按工作区自适应——**Cowork `248px` / K8s `280px` / SSH `260px`**，支持 `Ctrl+B` 折叠与 **`220px–320px`** 拖拽调宽，拖拽至 **`< 140px` 触发磁吸收起**；底部固定“设置 + 主题 + 紧凑状态栏”。
   - `Cowork InspectorDrawer`：统一 **5 Tab**（工作区 / 产出物 / 变更 / 任务 / 会话与上下文），默认宽度 **`360px`**，拖拽范围 **`280px–600px`**，1px 左侧 Hairline + 隐形 4px 拖拽热区（仅悬停/拖拽时显示 2px `--accent` 导轨）。
   - `K8s / SSH Dockview`：标签栏高度 `32px`（取代当前 `34px`），零 `backdrop-filter`，分割 Sash 静止态 `1px --border-hairline`，悬停/拖拽态亮起 `2px --accent`。
3. **双密度模式 CSS 变量契约（`[data-density]`）**：

```css
/* Cowork AI：沉静编辑室（Editorial Airy） */
[data-density="editorial"] {
  --density-row-h: 34px;
  --density-control-h: 32px;
  --density-cell-px: 14px;
  --density-cell-py: 10px;
  --density-card-pad: 16px;
  --density-section-gap: 20px;
  --density-font-body: 14.5px;
}

/* K8s & SSH 运维台：精密仪器（Precision Compact） */
[data-density="compact"] {
  --density-row-h: 30px;
  --density-control-h: 28px;
  --density-cell-px: 10px;
  --density-cell-py: 5px;
  --density-card-pad: 12px;
  --density-section-gap: 12px;
  --density-font-body: 12.5px;
}
```

### 6.4 八大核心组件重设计规范（Before → After）

#### 1) Sidebar（侧边栏）
- **Before 痛点**：实色遮死 Mica；模式切换器用 `Sparkles` + `--claude`；状态圆点硬编码 `bg-red-500`/`bg-blue-500`；三工作区切换视觉识别弱。
- **After 规范**：
  - 容器采用 `background: var(--bg-chrome-sidebar)`，原生透出 Mica/Vibrancy；右侧 `1px solid var(--border-hairline)`。
  - **三工作区切换胶囊**：置于左上角（`h-8 p-0.5 rounded-[10px]`，底槽 `--bg-hover` + `inset 0 0 0 1px var(--border-hairline)`；侧栏收起时无缝上浮至 TitleBar 左侧），内置 3 枚等宽按钮（`Compass` / `Hexagon` / `SquareTerminal`），激活项浮起为 `--bg-elevated` + `--specular-top` + 对应工作区色图标（`--ws-cowork` / `--ws-k8s` / `--ws-ssh`），并与 `@motion-craft` 统一共享 **`layoutId="navis-workspace-pill"`** 滑动底板。
  - **主操作按钮（新任务 / 新建主机）**：移除图标外多余的彩色小方块，改为全宽精致次级按钮（`h-8 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-[var(--specular-top)]`），Hover 边框微亮至 `--border-default`，右侧淡显等宽快捷键 `Ctrl+N`。
  - **会话状态点统一语义化**：失败 `--sem-danger`、后台未读 `--sem-info`、运行中 `--accent`（微呼吸点）、待审批/追问 `--sem-warning`——**零硬编码 Tailwind 色**。

#### 2) Composer（对话输入框容器）
- **Before 痛点**：聚焦外圈蓝光偏 SaaS；底部按钮密度与圆角不一致；推理强度滑块含紫色霓虹与粒子。
- **After 规范**：
  - 外壳 `rounded-[20px]`、`bg-[var(--bg-elevated)]`、`border border-[var(--border-subtle)]`、`shadow-[var(--shadow-sm),var(--specular-top)]`；聚焦时边框平滑过渡至 `--border-focus` + `--shadow-composer-focus`（柔和深海霁青极细描边，无外溢霓虹光晕）。
  - **顶槽（Attachments + Follow-Up Queue）**：置于输入区上方，通过 `border-b border-[var(--border-hairline)]` 自然分隔而非嵌套卡片；排队项（Pi Follow-Up Queue）以轻量化水平行呈现，支持悬停显示“立即补充 (`CornerDownRight`)”与删除。
  - **底栏工具行**：`px-3 pb-3 pt-1.5`（满足同心公式 `20 - 12 = 8px`），所有图标按钮统一 `size-7 rounded-lg` + `NavisIcon scale="sm"`；主发送按钮（复用迁移后的 `.navis-accent-btn`）采用 `size-7 rounded-lg bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-[var(--ink-on-accent)]`，流式执行中切换为红框/微红底 `Square` 停止按钮；推理强度控件彻底去除紫色与等离子动画，改用清晰 5 段刻度条 + 等宽文字标签。

#### 3) Message Bubbles & Editorial Flow（消息流与编辑排版）
- **Before 痛点**：正文无离线字体，表格/代码块与文本层级靠生硬灰底；用户与助手消息之间缺少清晰的版面呼吸感。
- **After 规范**：
  - **用户消息**：右对齐、最大宽度 `78%`、`rounded-2xl rounded-br-[4px]`、`bg-[var(--bg-surface-2)]`、`px-4 py-2.5`、`text-[14.5px] leading-[1.68]`，无多余外边框。
  - **助手回复（无气泡编辑流）**：全宽对齐至 `--navis-chat-max-w`（`680px / 760px / 920px`），使用 `--font-prose`、`14.5px / 1.72`（衬线体 `15.5px / 1.76`）、`text-autospace: normal`；长代码与宽表格沿用 `--data-gutter` 优雅外扩，代码块采用 `rounded-[10px] bg-[var(--bg-code)] border border-[var(--border-subtle)]` 配合 `32px` 单行哑光顶栏。
  - **操作栏与分支切换**：紧贴消息下方 `mt-2`，默认隐去（最后一条常显），包含复制 / 纯文本 / 重试 / Pi 分支切换器 `< 2 / 3 >`（`tabular-nums` 等宽页码），右侧以 `--ink-tertiary` 紧凑展示耗时与 `↑in ↓out` Token 统计。

#### 4) Tool Cards（`TurnStatus` 3 层工作组 — 消灭卡片套卡片）
- **Before 痛点**：`TurnStatusGroup` 展开后 `StepCard` → `ToolBody` → `Diff` 形成三层嵌套边框；使用 `ClaudeStarburst` 标识。
- **After 规范**：
  - **L1 摘要行（默认折叠态）**：无外框透明单行（`min-h-7 px-1.5 rounded-lg hover:bg-[var(--bg-hover)]`），前置 `NavisBearingMark`（执行中旋转，完成后优雅收起），文案 `13px font-medium` + 单行截断等宽参数摘要（`--ink-tertiary`）+ 右侧经过秒数（`tabular-nums`）与 `ChevronDown`。
  - **L2 工作组容器（`StepCard`）**：仅保留**唯一一层**外框（`rounded-xl bg-[var(--bg-surface-1)] border border-[var(--border-hairline)]`），内部多个步骤之间仅以 `1px --border-hairline` 水平分隔，**严禁在内部每个步骤再套圆角白卡片**。
  - **L3 展开详情（Bash / Diff / Read / MCP）**：直接在步骤行下方以 `bg-[var(--bg-code)] rounded-lg p-2.5` 呈现单层内容槽；Bash 输出移除 `ai-elements/terminal.tsx` 硬编码 `bg-zinc-950`，全面改用 `--bg-terminal` 与主题化 ANSI 色。

#### 5) Approval Cards（HITL 审批与 `ask_user` 决策卡）
- **Before 痛点**：所有非高危审批都借用 `--claude` 橙色；边框在高危态变成 1px 纯红略显生硬；缺少对“参数已被用户内联修改”的清晰视觉标记。
- **After 规范**：
  - 采用 **3px 左侧语义色导轨 + `12px` 圆角浮层卡（`--bg-elevated`）** 的精密警示文法，而非整框刺眼高亮：
    - **Safe / Info（如 `ask_user` 追问）**：左轨 `--accent`，徽章图标 `CircleHelp`。
    - **Mutating（中危写入 / `upgrade_rwd`）**：左轨 `--sem-warning`，头部微暖晕染 `bg-[var(--sem-warning-soft)]`（仅头部 4px 渐变过渡或徽章底），徽章图标 `ShieldAlert`。
    - **Destructive / PROD（高危破坏 / 生产集群）**：左轨 `--sem-danger`，顶栏显式红色 `PROD` / `破坏性操作` 徽章，图标 `TriangleAlert`，**隐藏或禁用 `allow_always` 并附安全说明 Tooltip**。
  - **参数编辑态（`updatedInput` 边界）**：**仅 Channel B（`kind: "can_use_tool"`，内置工具 + 外部 MCP）支持内联改参**；用户按 `E` 或点击 `编辑参数` 修改 `updatedInput` 后，标题栏自动点亮 `已编辑参数` 徽章（`--accent-soft` / `--accent`），让审批责任一目了然。Channel A（`mcp_mutating`）与 Channel C（`upgrade_rwd`）不显示编辑参数按钮（避免 SSA Dry-Run Diff 预览失真；用户可拒绝并附理由或回 K8s/SSH 直接修改）。
  - **主操作按钮对比度契约（R16 硬门禁）**：`ApprovalCard.tsx:400`「允许本次」与 `:625`「提交回复」通过迁移后的 `.navis-accent-btn` 消费 `--accent-solid` / `--accent-solid-hover` 配 `--ink-on-accent`（Light `6.54 / 8.14:1`、Dark `5.62 / 5.04:1`）；`ApprovalCard.tsx:389-390` 的 `upgrade_rwd` 按钮消费 `--sem-warning-solid` / `--sem-warning-solid-hover` 配 `--ink-on-accent`（Light `5.57 / 6.90:1`、Dark `5.58 / 4.92:1`），严禁将 `--accent` / `--warning` 前景色直接用作白字按钮背景，并须经渲染态计算 RGB 实测校验。
  - **快捷键键帽（全分级废除裸 `1`/`2`/`Enter`）**：按钮内置微键帽 `<kbd>`（`rounded-[4px] px-1.5 py-0.5 font-mono text-[10px]`），全分级统一采用组合键防误触：`Mod+↵`（`Ctrl+↵` / `⌘+↵`，允许本次；破坏性操作需显式点击或先聚焦主按钮后 `Mod+↵`）、`Mod+⇧+↵`（本会话允许；破坏性或已改参时呈禁态并前置 `Lock` 锁图标 + Tooltip）、`E`（仅 Channel B 编辑参数）、`D`（展开/对比 Diff）、`Esc`（拒绝）。

#### 6) K8s Data Table（`ResourceTable` & `ResourceStatusBadge`）
- **Before 痛点**：与 Cowork 共享宽松间距、按钮与状态徽章边框略重、顶部导航与表头信息密度层次不够锐利。
- **After 规范**：
  - 根容器强制 `data-density="compact"`；表头吸顶 `h-8 bg-[var(--bg-surface-1)] border-b border-[var(--border-subtle)] text-[11px] font-semibold tracking-[0.02em] uppercase text-[var(--ink-tertiary)]`。
  - 数据行高 **`30px`**（虚拟滚动估算 `estimateSize: () => 30`），无斑马纹（避免高密度数据下水平闪烁），仅靠 `1px --border-hairline` 底分隔 + `hover:bg-[var(--bg-hover)]` + 选中行 `bg-[var(--accent-soft)]` + 左侧 `2px --accent` 竖条定位。
  - 所有数值列（`CPU`、`Memory`、`Restarts`、`Ready 3/3`、`Age`、`Port`）强制 `font-mono tabular-nums text-right`，保证千行扫描一眼对齐。
  - 状态胶囊 `ResourceStatusBadge` 去除多余外边框（Compact 模式仅保留 `6px` 圆点 + 柔和底色 + ≥5:1 高对比语义字），仅过渡态（`Pending`/`Terminating`）保留低频呼吸环。
  - **PROD 集群安全顶栏**：当活跃集群为 `PROD` 时，TitleBar 集群胶囊左侧展示实心红点 + `PROD` 徽章，Dockview 顶部边缘呈现一条 `2px` 沉稳 `--sem-danger` 安全警示发丝线。

#### 7) SSH Terminal Chrome（`BaseTerminalPane` + Dockview + SFTP）
- **Before 痛点**：Dockview 标签激活态指示线是普通灰线（`--text-secondary`），缺少工作区/主机色彩锚定；终端工具栏与 SFTP 列表存在风格落差。
- **After 规范**：
  - 终端内容区零边距铺满 `var(--bg-terminal)`，与上述 3.6 节校准后的 `NAVIS_DARK_TERMINAL_THEME` / `NAVIS_LIGHT_TERMINAL_THEME` 像素级融合，完全消除终端与外壳之间突兀的黑边或灰框。
  - Dockview 标签栏 `h-8 (32px)`，`bg-[var(--bg-surface-1)]`；激活标签底色切换为 `var(--bg-canvas)`（与下方内容无缝联通），顶部（或底部）点亮 `2px` 指示条——默认 `var(--ws-ssh)`，若主机配置了专属 `colorAccent` 或为 `PROD`，则精准呈现对应主机/红警色。
  - 终端顶部微工具栏（`h-8 px-2.5 border-b border-[var(--border-hairline)]`）统一使用 `IconButton size="xs"` + `NavisIcon scale="sm"`；出现非零退出码或异常时，右侧浮现克制的“发送至 Cowork 诊断”按钮（`--ws-cowork-soft` / `--ws-cowork` + `Compass` 图标）。

#### 8) Settings Modal（设置中心与外观页）
- **Before 痛点**：外框阴影套用 `--shadow-popover`（与浮出菜单混淆）；“界面字体/回复字体”下拉选项对应的字体未打包；缺少窗口材质透明度与列表密度开关。
- **After 规范**：
  - 模态框 `rounded-2xl (16px)`、`bg-[var(--bg-canvas)]`、`border border-[var(--border-default)]`、`shadow-[var(--shadow-lg),var(--specular-popover)]`；左侧分类栏收紧至 `212px`（`bg-[var(--bg-sidebar)]`），搜索框 `h-8 rounded-lg`。
  - 设置项采用 **无卡片套卡片的发丝线分组列表**（分组容器 `rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-hairline)]`，行间 `1px --border-hairline` 分隔，行高 ≥ `52px`，左右严格对齐）。
  - 升级 [`AppearanceTab.tsx`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/settings/tabs/AppearanceTab.tsx)：
    - 界面字体：展示真实 5 件套离线字体预览名称（`Geist + Noto Sans SC（默认）` / `Atkinson 高可读性` / `JetBrains Mono`），中文统一由离线 `Noto Sans SC Variable` 承接
    - 回复字体：支持 `与界面一致` / `Geist 无衬线` / `Newsreader 衬线阅读体` / `Atkinson 高可读性` / `JetBrains Mono`（全部搭配离线 `Noto Sans SC Variable` 消除 Windows 微软雅黑主力回退）
    - 新增 **窗口半透明材质** 开关（`自动跟随系统 Mica/Vibrancy` / `纯实色模式`，开启纯实色时在 `<html>` 置 `data-reduce-transparency="true"` 并同步通知 Main 关闭原生窗口材质，确保与系统 `prefers-reduced-transparency: reduce` 同样具备无条件实色覆盖力）。
  - **组件库收敛**：以 [`components/ui/Button.tsx`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/ui/Button.tsx) 作为唯一对外按钮原语，将 [`components/shadcn/button.tsx`](file:///e:/project/navis/apps/desktop/src/renderer/src/components/shadcn/button.tsx) 的尺寸、圆角、焦环全面对齐至 Navis Token（`h-6/7/8`, `rounded-md/lg`, `focus-visible:ring-2`），并确保两套按钮的白字实底变体全部绑定 `--accent-solid` / `--accent-solid-hover` 与 `--sem-danger-solid` / `--sem-danger-solid-hover` 配 `--ink-on-accent`（杜绝 R16 暗色对比度回归），消除两套样式冲突。

---

## 7. 分阶段落地路线图与视觉验收门禁

为确保落地安全可控、可随时回归验证，建议按 4 个原子阶段推进：

| 阶段 | 核心交付文件 | 二元验收门禁（Binary Pass/Fail Gate） |
|---|---|---|
| **Phase 0（对应总计划 0.2）：色彩、白字实底按钮同步迁移、R15 降透样式与离线字体地基** | `apps/desktop/package.json`、`electron.vite.config.ts`、`src/renderer/src/main.tsx`、`src/renderer/src/styles/tokens.css` & `globals.css`（含 R15 `:where(...)` 降透规则、L472 `.navis-accent-btn` & L554 `.cds-btn-danger` 同步迁移）、`ApprovalCard.tsx`（L389 `upgrade_rwd` / L400 / L625）、内联白字实底徽章（`CoworkWorkspace.tsx:872`、`SshWorkspaceRails.tsx:400`、`SshNavigator.tsx:88`）、`src/renderer/index.html`、`App.tsx` | 1. **离线 5 件套字体三段式门禁（R17）**：<br>① *产物完整性*：确认打包后 `out/renderer/assets/`（及 ASAR 清单）完整包含全部 5 个 `@fontsource-variable/*`（含 `noto-sans-sc`，`assetsInlineLimit: 0`）`.woff2` 资产，并记录精确解包体积（预算 ~6.7 MB）与安装包增量；<br>② *首屏真实字形*：断网启动后检查可见 UI 拉丁/中文/等宽元素真实渲染字族命中自托管字体，Windows 主力中文零回退 `Microsoft YaHei`；<br>③ *显式离线样本加载*：在断网打包版中对 Latin / Mono / Serif / Hyperlegible / 高频 CJK 多字重样本调用 `document.fonts.load(...)` 全部返回 `loaded`，零外网请求、零 404，且不强行在启动时预加载全部 CJK 分片。<br>2. **R15 Phase 0（纯 CSS 特异性与计算样式 12 格门禁，解耦于原生底壳）**：自动化单测 / Playwright 逐格覆盖 **3.4.4 节 12 格矩阵**（Light / Dark × Focused / Unfocused × Normal / OS `prefers-reduced-transparency: reduce` / App `data-reduce-transparency="true"`），校验 `:where(...)` `(0,1,0)` 优先级未被覆盖，断言 `--bg-chrome-sidebar`、`--bg-chrome-titlebar`、`--bg-glass`、`--backdrop-blur-glass`、`html` `background-color` 与 Sidebar / TitleBar 计算样式正确收敛（#3–#6 与 #9–#12 全量 `alpha === 1` 且 `--backdrop-blur-glass: none`）。<br>3. **R16 白字主按钮对比度同步与渲染态计算 RGB 门禁**：引入新版 OKLCH Token 的同一阶段内，全部白字主按钮与实底语义按钮均已同步迁移至 `--accent-solid` / `--accent-solid-hover` 及 `--sem-*-solid` / `-solid-hover` 配 `--ink-on-accent`（全部 12 组设计裕度 **≥ 4.87:1** / 8-bit Hex **≥ 4.89:1**）；**强制对真实挂载的 Send（Composer 发送）/ Save（Settings & Form 保存）/ Approve（`ApprovalCard` 允许本次、提交回复、`upgrade_rwd`）/ Danger（`.cds-btn-danger`）按钮**在 Light 与 Dark 双主题的**默认态与 `:hover` 渲染态**读取 `getComputedStyle(el).color` 与 `backgroundColor` 计算实际渲染 RGB WCAG 2.1 对比度，断言全部 **≥ 4.5:1**（预期 ≥ `4.8:1`）；`rg` 审计确认零白字按钮以 `--accent` / `--accent-hover` / `--danger` / `--warning` 作背景色。<br>4. 全局 `rg` 确认 `--claude`、`--codex-purple`、`bg-zinc-950`、`#6DC997`、`#B18CFF`、`bg-red-500`、`bg-blue-500` 清零；`npm run check` 与全量 Vitest 单测通过。 |
| **Phase 1（对应总计划 1.4）：原生窗口材质实机接线、按钮收敛与图标治理** | `App.tsx`（`data-window-material`、`data-window-focused`、`data-reduce-transparency` 监听与 Main 实色同步）、`main/index.ts` & `ipcHandlers.ts`（`win.setBackgroundMaterial` / `win.setVibrancy` + `win.setBackgroundColor` 联动 IPC）、`TitleBar.tsx`、`Sidebar.tsx`、`components/ui/Button.tsx`、`components/shadcn/button.tsx`、`ConfirmDialog.tsx`、`FormDialog.tsx`、`components/ui/NavisIcon.tsx`、`navis.svg` | 1. **R15 Phase 1（实机原生窗口材质验收门禁）**：在 Main 完成 `win.setBackgroundMaterial` / `win.setVibrancy` + `win.setBackgroundColor` 接线后，于真实 **Windows 11（Mica）** 与 **macOS（Vibrancy）** 硬件执行实机验证（后置 `#FF00FF` 测试色块/壁纸）：正常聚焦态柔和透出原生材质、失焦平滑转实色；在 OS `prefers-reduced-transparency: reduce` 或 App `data-reduce-transparency="true"` 任一纯实色开关开启时，明暗聚焦/失焦全部实现 **0% 透色穿透**（Sidebar / TitleBar 屏幕取色与实色基准误差为 0，零透明伪影）。<br>2. **R16 按钮原语收敛渲染态对比度复验**：`ui/Button`、`shadcn/button`、`FormDialog`、`ConfirmDialog` 收敛后，复测 **Send / Save / Approve / Danger** 全套白字实底按钮在 Light 与 Dark 双主题的**默认态与 `:hover` 渲染态**实际计算 RGB 对比度，断言均绑定 `--accent-solid` / `--sem-danger-solid` / `--sem-warning-solid` 家族且全部 **≥ 4.5:1**（预期 ≥ `4.8:1`）。<br>3. Windows 右上角最小化/最大化/关闭按钮尺寸精确 `46×40px`；macOS 交通灯与侧栏展开/收起零重叠；全仓图标描边统一通过 `NavisIcon` 矩阵约束。 |
| **Phase 2（对应总计划 2.x）：Cowork 编辑室与 HITL 审批重塑** | `ChatEmptyStage.tsx`、`ChatMessageItem.tsx`、`ComposerCard.tsx`、`TurnStatusGroup.tsx`、`TurnStatusPrimitives.tsx`、`ApprovalCard.tsx`、`SubagentTreeCard.tsx`、`CodexPowerSlider.tsx` | 1. 移除 `ClaudeStarburst`（换装 `NavisBearingMark`）及欢迎页大光晕 / 滑块紫色等离子粒子。<br>2. 浅色与深色模式下，所有文字、软底徽章，以及重构后的 `ComposerCard` 发送按钮、`ApprovalCard` 批准/提交/`upgrade_rwd` 按钮的**默认态与 `:hover` 渲染态**计算 RGB 实测对比度全部 ≥ WCAG AA（4.5:1，设计裕度 ≥ 4.8:1），严禁回退至 `--accent` / `--warning` 作白字底色。<br>3. `TurnStatusGroup` 展开后无三层卡片套边框。 |
| **Phase 3（对应总计划 3.x）：K8s / SSH 精密紧凑密度与终端协同** | `components/k8s/K8sWorkspace.tsx`、`components/k8s/K8sNavigator.tsx`、`components/k8s/ResourceTable.tsx`、`components/k8s/ResourceStatusBadge.tsx`、`lib/k8sTheme.ts`、`lib/terminalPool.ts`、`components/ssh/SshWorkspace.tsx`、`components/settings/SettingsModal.tsx` & `components/settings/tabs/AppearanceTab.tsx` | 1. K8s/SSH 根容器启用 `data-density="compact"`，表格行高严格 `30px`，所有数值列 `tabular-nums` 垂直对齐。<br>2. K8s 导航收敛为 4 族矿物色；xterm.js 终端明暗主题与 `--bg-terminal` 无缝衔接，禁用终端连字。<br>3. 100% / 125% / 150% DPI 缩放下无截断、无横向溢出、无文字模糊。 |

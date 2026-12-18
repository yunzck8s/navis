# Navis 动效工艺、微交互与通知反馈工程规范（Motion & Feedback Craft Spec）

> **文档状态**：工程就绪规范（Engineering-Ready Specification · v1.4，2026-12-17 按第一至四轮复审完成 R06 / R07 / R11 / R12 / R13 / R15 / R22 / R23 修订）  
> **适用版本**：Navis Desktop（Electron 45 + React 19 + Tailwind CSS v4 + `motion@^15.0.3` + `sonner@^2.0.8`）  
> **目标平台**：Windows 10/11（主）、macOS（次），兼容 60Hz / 120Hz / 144Hz 高刷屏与高并发流式运维负载  
> **核心一手参考源**：
> - `emilkowalski/skills`（`emil-design-eng` & `animate` 动效工艺法则、频次-时长决策表、非对称曲线与原点对齐）
> - Apple WWDC 2018 Session 803《Designing Fluid Interfaces》（可中断弹簧、速度继承、动量投影、橡胶阻尼）
> - `motiondivision/motion`（实装 `motion@15.0.3` / `motion-dom@15.0.3` 源码验证：`visualDuration` + `bounce`、`MotionConfig`、`AnimatePresence`、`LayoutGroup`、`useScroll`/`useTransform`、`Reorder`）
> - `emilkowalski/sonner`（`sonner@^2.0.8`：`<Toaster />`、`toast.promise()`、`toast.custom()`、`id` 去重、`testId`、Tailwind v4 与 CSS 变量集成）

---

## 目录

- [0. 现有代码库动效与通知现状诊断](#0-现有代码库动效与通知现状诊断)
- [1. Apple WWDC 与 Emil Kowalski 工艺铁律（Navis 适配版）](#1-apple-wwdc-与-emil-kowalski-工艺铁律navis-适配版)
- [2. Motion Token 与弹簧物理库（`lib/motion/presets.ts` 工程蓝图）](#2-motion-token-与弹簧物理库libmotionpresetsts-工程蓝图)
- [3. 微交互与手势工程蓝图（Detailed Component Specs）](#3-微交互与手势工程蓝图detailed-component-specs)
  - [3.1 按钮、开关与分段控制器（Buttons, Toggles & Segmented Controls）](#31-按钮开关与分段控制器buttons-toggles--segmented-controls)
  - [3.2 工作区、抽屉与浮层转场（Workspace, Drawer & Overlay Transitions）](#32-工作区抽屉与浮层转场workspace-drawer--overlay-transitions)
  - [3.3 滚动、惯性与流式自动跟底（Scroll, Inertia & Streaming Auto-Scroll）](#33-滚动惯性与流式自动跟底scroll-inertia--streaming-auto-scroll)
  - [3.4 拖拽、重排与分割线手势（Drag, Reorder & Resize Interactions）](#34-拖拽重排与分割线手势drag-reorder--resize-interactions)
  - [3.5 AI Cowork 专属编排（AI Cowork Specific Choreography）](#35-ai-cowork-专属编排ai-cowork-specific-choreography)
- [4. Sonner 通知反馈系统架构（`sonner@^2.0.8`）](#4-sonner-通知反馈系统架构sonner208)
  - [4.1 架构替换与渐进迁移策略](#41-架构替换与渐进迁移策略)
  - [4.2 `<NavisToaster />` 配置、工作区避让与双主题美学](#42-navistoaster--配置工作区避让与双主题美学)
  - [4.3 完整事件-通知映射目录（18 个核心场景）](#43-完整事件-通知映射目录18-个核心场景)
  - [4.4 去重策略、反馈通道分流、时长层级与无障碍规范](#44-去重策略反馈通道分流时长层级与无障碍规范)
- [5. 实施清单与性能验收标准（Implementation Checklist & Verification）](#5-实施清单与性能验收标准implementation-checklist--verification)

---

## 0. 现有代码库动效与通知现状诊断

基于对 `apps/desktop/src/renderer/src/` 真实代码的全面审计，Navis 已在 `package.json` 中安装了 **`motion@^15.0.3`**（底层为 `motion-dom@15.0.3` / `framer-motion@15.0.3`），但渲染层几乎未启用物理动效引擎，整体仍停留在手写 CSS `@keyframes`（`globals.css` 高达 1,950 行）与零散命令式动画阶段，存在以下 7 类结构性缺陷：

| 缺陷域 | 现有实现位置 | 具体问题与僵硬根源 | 本规范升级目标 |
| :--- | :--- | :--- | :--- |
| **Motion 引擎闲置与减动效割裂** | `App.tsx`、`ai-elements/shimmer.tsx`、`lib/useReducedMotion.ts` | 全仓仅 `shimmer.tsx` 导入了 `motion/react`（且用来循环驱动会触发重绘的 `backgroundPosition`）；`App.tsx` 缺少全局 `<MotionConfig>`，减动效依赖 `globals.css` 全站通配符 `* { transition-duration: 0.001ms !important }`，导致减动效变成生硬瞬切。 | 顶层接入 `<NavisMotionProvider>` 桥接 `MotionConfig reducedMotion`，减动效保留克制的 `opacity` 过渡、仅移除位移/缩放。 |
| **退场动效普遍缺失（瞬隐闪烁）** | `Sidebar.tsx`、`InspectorDrawer.tsx`、`SettingsModal.tsx`、`ui/Popover.tsx`、`ApprovalCard.tsx`、`ConversationScrollButton`、`CoworkWorkspace.tsx`（拖放层） | 所有面板、弹窗、弹层、审批详情与悬浮按钮均采用 `{open && <div />}` 条件渲染，入场虽有 CSS `@keyframes`，**关闭/移除瞬间立刻卸载，零退场动画**（`globals.css` 中定义的 `.cds-dialog-panel-out` / `.cds-popover-out` / `.cds-toast-out` 几乎为死代码）。 | 统一纳入 `AnimatePresence`，遵循“入场从容、退场快 30–40%”非对称原则。 |
| **浮层缺少原点对齐与按压回弹偏弱** | `ui/Popover.tsx`、`styles/globals.css`（L485/L511/L671） | `Popover` 虽已计算 `coords.resolvedSide`，但未设置动态 `transform-origin`，无论上下左右弹出均从中心缩放；按钮 `:active` 仅为 `scale(0.985)`，在 28px 紧凑按钮上几乎无手感；`ApprovalCard` 使用危险的 `transition-all`。 | 6 方位动态 `transformOrigin` + `scale(0.96 -> 1)`；按钮统一 `0.97` / 紧凑图标 `0.96` 触觉回弹；根除 `transition-all`。 |
| **缺少 `layoutId` 共享连续性** | `Sidebar.tsx`（3 工作区切换器）、`ui/SegmentedControl.tsx`、`InspectorDrawer.tsx`、`SettingsModal.tsx`、`ComposerCard.tsx` | 工作区切换器仅为静态背景切换；`SegmentedControl` 用 `useLayoutEffect` 手动量测 `offsetLeft`/`offsetWidth`（字体加载或徽标变动易错位、不可打断）；`InspectorDrawer` 硬编码 `translateX(0%/100%/200%)`。 | 统一迁移至 `<LayoutGroup>` + `motion.span layoutId` 弹簧滑动指示器，支持任意时刻打断与速度继承。 |
| **主线程与 GPU 帧预算风险** | `CodexPowerSlider.tsx`、`TurnStatusPrimitives.tsx`、`ModelThinkingPopover.tsx`、`ui/SplitHandle.tsx` | `CodexPowerSlider` 在 `max` 档同时开启 **WebGL 12-blob Shader 循环 + 2D Canvas 闪电循环 + 14 个 React 定时器驱动 `left`/`top` 布局属性 + 16 路 CSS 粒子**，且滑块拇指动画化 `left`；`StatusMark` 用 WAAPI 动画化 `width` + `scale(0)`；`ModelThinkingPopover` 动画化 `height`；`SplitHandle` 动画化 `width/height`。 | 全面回归 GPU 合成层（`transform`/`opacity`）；为 `CodexPowerSlider` 做物理磁吸重构并清除常驻 rAF/定时器开销。 |
| **流式滚动对抗与虚拟列表重算** | `CoworkWorkspace.tsx`、`ai-elements/conversation.tsx`、`k8s/PodLogsTab.tsx`、`composer/ComposerQueueBar.tsx` | `CoworkWorkspace` 在流式期给 `StickToBottom` 传 `resize="smooth"`，高吞吐输出时易与用户上滚对抗；`PodLogsTab` 每来一条新日志就调用全局 `virtualizer.measure()`（O(N) 性能炸弹）；`ComposerQueueBar` 不支持拖拽重排。 | 确立流式零对抗跟底状态机、滚动联动顶栏发丝线、虚拟列表零重测规范，以及基于 `Reorder` 的 Pi Follow-Up 队列重排。 |
| **自研 Toast 体系缺少物理叠层与 Promise 原语** | `store/useToastStore.ts`、`components/ui/ToastViewport.tsx`、`store/useAppStore.ts`（`showToast`） | 自研 `ToastViewport` 无退场动画、无滑动关闭、无堆叠折叠/悬停展开（4 条并发占据 ~320px 垂直空间）、无 `toast.promise()`（导致 `useK8sStore` / `useSshStore` / `HelmView` 出现 50+ 处繁琐的 `push(loading)` → `update(success/error)` 样板代码）；`showToast(msg)` 仅靠正则猜语调。 | 引入 `sonner@^2.0.8` 构建统一 `navisToast` 反馈层，保留 `--navis-toast-bottom` 避让契约与渐进兼容桥接。 |

---

## 1. Apple WWDC 与 Emil Kowalski 工艺铁律（Navis 适配版）

Navis 是面向云原生运维（K8s / SSH）与 AI Cowork 协作的**高密度专业桌面工作台**，不是展示型营销网站。动效的唯一使命是**确立空间因果、提供即时触觉确认、降低流式信息认知负荷**。以下 7 条铁律为全仓唯一准绳：

### 法则 1：可中断物理与速度继承（Interruptible Physics & Velocity Handoff）

> 源自 Apple WWDC18《Designing Fluid Interfaces》：用户永远不应等待上一段动画播完才能发起下一次交互；状态变更在点击第 0 毫秒立即生效，动效只是状态的物理投影。

- **随时打断、原地重定向**：若用户在抽屉滑开到 40% 时按下 `Esc`，或在分段标签切换途中快速连点 3 次，弹簧必须从**当前实时位置与瞬时速度**平滑拐向新目标，严禁跳变回起点或锁定交互。
- **Motion v15.0.3 源码级工程铁律（已实测验证）**：
  在 Navis 已安装的 `motion-dom@15.0.3`（`animation/generators/spring.mjs`）中：
  1. **严禁对可中断弹簧使用 `duration`**：使用 `{ type: "spring", duration: 0.3, bounce: 0 }` 时，引擎置 `isResolvedFromDuration = true`，`inheritVelocity` 强制返回 `0`（丢弃中断速度！）。**必须改用 `visualDuration`**（`isResolvedFromDuration = false`），它在 `retarget(keyframes, newVelocity)` 时完整继承实时速度。
  2. **`visualDuration` 必须始终显式声明 `bounce`（v15.0.3 避坑红线）**：`motion-dom@15.0.3` `getSpringOptions()` 的判断条件为 `isTimeDefined = (stiffness ?? damping ?? mass) === undefined && (duration !== undefined || bounce !== undefined)`。若只写 `{ type: "spring", visualDuration: 0.2 }` 而省略 `bounce`，引擎会静默回退到默认 `stiffness: 100, damping: 10`（拖沓乱晃的弹簧）！**因此 Navis 所有预设均强制通过 `defineSpring(visualDuration, bounce)` 工厂构造，禁止遗漏 `bounce`。**

### 法则 2：频次-时长决策表与非对称入退场（Frequency Matrix & Asymmetric Enter/Exit）

> 源自 `emilkowalski/skills`（`emil-design-eng`）：动画耗时必须与触发频次成反比；高频动作加动画只会制造滞后感与视觉疲劳。

| 每日触发频次 | 典型 Navis 场景 | 动效策略 | 时长上限 |
| :--- | :--- | :--- | :--- |
| **100+ 次 / 天** | 快捷键唤起/关闭命令面板内容筛选、键盘在 K8s 表格/列表行间上下移动、终端输入、代码补全高亮、Tooltip 同组相邻切换 | **零动画（0ms 瞬切）** | `0ms` |
| **30–100 次 / 天** | 按钮 hover/press、图标微反馈、侧边栏会话切换、Checkbox/Toggle、Popover 展开、SegmentedControl 切换 | **极速微动效**（CSS 或 `snappy`/`popover` 弹簧） | 入 `120–180ms` / 退 `80–110ms` |
| **5–30 次 / 天** | InspectorDrawer / ResourceDetailDrawer 滑入、Settings Modal、ApprovalCard 弹出、工作区切换、拖放遮罩 | **克制空间转场**（`sheet`/`drawer` 弹簧） | 入 `200–280ms` / 退 `100–140ms` |
| **1–5 次 / 天** | 新会话 Empty Stage → 对话态 Composer FLIP 滑落、首次引导、大型预览窗展开 | **流畅叙事转场**（`gentle` / `drawer` 弹簧） | 入 `280–340ms` / 退 `140–160ms` |

- **非对称法则**：退场永远比入场快 **30%–40%**（入场引导注意力建立空间定位，退场应干脆利落让出视野）。
- **曲线禁令**：入场与退场均使用强减速度的 `ease-out`（或临界阻尼弹簧），**绝对禁止对 UI 入场使用 `ease-in`**（前段发闷，让桌面应用显得卡顿）。
- **禁止从 `scale(0)` 生长**：现实世界物体不会从数学零点凭空变大；浮层/卡片最小初始缩放比例为 **`0.95`–`0.96`**（微小图标徽章最低 `0.85`）。

### 法则 3：锚点原点对齐（Transform-Origin Alignment）

> 源自 `emilkowalski/skills`：下拉菜单、Popover、上下文菜单必须从“触发器所在边缘”生长，绝不可一律从 `center` 缩放。

| `resolvedSide`（弹出方向） | `align: "start"` | `align: "center"` | `align: "end"` | 初始偏移 `y` |
| :--- | :--- | :--- | :--- | :--- |
| **`bottom`**（向下展开） | `top left` | `top center` | `top right` | `-4px → 0px` |
| **`top`**（向上展开，如底栏 Composer 菜单） | `bottom left` | `bottom center` | `bottom right` | `+4px → 0px` |
| **左侧边缘展开**（如二级菜单） | `top left` / `center left` | `center left` | `bottom left` | `x: -4px → 0px` |
| **右侧边缘展开** | `top right` / `center right` | `center right` | `bottom right` | `x: +4px → 0px` |

### 法则 4：触觉按压回弹与企业级“零多余弹跳”原则

- **触觉回弹（Tactile Press Detent）**：
  - 标准按钮（`Button` / 主操作 / 次操作）：`:active:not(:disabled)` 使用 **`transform: scale(0.97)`**（时长 `100ms`，松手 `160ms` `--ease-out-quint`）。
  - 紧凑图标按钮（`IconButton` 24–28px）：`:active:not(:disabled)` 使用 **`transform: scale(0.96)`**，确保小面积目标仍有清晰按压触感。
  - 大面积可点击卡片（产出物卡片、会话条目）：最大压缩 **`scale(0.99)`**（过大面积用 `0.97` 会显得像果冻）。
- **企业级零多余弹跳原则（Zero Gratuitous Bounce）**：
  - K8s 资源抽屉、YAML 确认弹窗、SSH 面板、`ApprovalCard`、Settings Modal 等所有运维/决策表面，**`bounce` 严格锁定为 `0`（临界阻尼）或 `-0.15`（轻度过阻尼）**——精准、果断、零晃动。
  - 仅在具有物理机械隐喻的微控件（`ToggleSwitch` 拨片、`CodexPowerSlider` 档位磁吸、`Reorder` 列表落位、完成态 `Check` 徽标）允许极微克制的过冲 **`bounce ∈ [0.05, 0.15]`**。

### 法则 5：CSS 过渡 vs Motion 弹簧决策树

```mermaid
flowchart TD
    A["需要动效的 UI 状态变化"] --> B{"是否高频触发 (>=100次/天)?"}
    B -- "是" --> C["0ms 瞬切: 禁止任何动效"]
    B -- "否" --> D{"仅涉及颜色 / 边框 / 透明度 / 简单 :active 缩放?"}
    D -- "是" --> E["使用纯 CSS transition\n(--ease-out-quint, 80-160ms)\nHover 包裹 @media (hover: hover)"]
    D -- "否" --> F{"是否涉及以下任一能力?\n1. 卸载退场 (AnimatePresence)\n2. 跨容器共享元素 (layoutId)\n3. 手势拖拽 / 重排 / 速度继承\n4. 滚动联动 (useScroll/useTransform)"}
    F -- "是" --> G["使用 motion/react\n(lib/motion/presets.ts 统一预设)"]
    F -- "否" --> H{"是否为高频折叠容器\n(如 TurnStatus 内部嵌套步进)?"}
    H -- "是" --> I["使用 CSS Grid 0fr -> 1fr\n+ 内部 opacity 错峰 (零 JS 开销)"]
    H -- "否" --> G
```

**附加硬约束**：
1. **禁用 `transition-all`**：所有 CSS 过渡必须显式列出目标属性（如 `transition-[background-color,border-color,color,transform]`），防止意外对布局属性或主题切换颜色产生粘滞过渡。
2. **Hover 隔离**：涉及位移/显隐的 `:hover` 动效必须包裹 `@media (hover: hover) and (pointer: fine)`，兼容 Windows 触控屏设备不出现粘滞 hover。

### 法则 6：仅合成层属性与双通道减动效

- **合成层白名单**：仅允许动画化 `transform`（`translate3d`, `scale`, `rotate`）、`opacity`、`clip-path`；允许在 ≤160ms 的极短状态切换中对小面积元素（如 Popover、Effort 文字）叠加 `filter: blur(<= 2px)`（严禁大面积容器模糊动画）。
- **严禁动画化布局属性**：禁止对 `width`、`height`、`top`、`left`、`right`、`bottom`、`margin`、`padding`、`border-width` 做关键帧或过渡动画（`ModelThinkingPopover`、`StatusMark`、`CodexPowerSlider`、`SplitHandle` 均须按第 3 章方案重构）。
- **双通道 `reducedMotion` 语义**：
  - 同时响应操作系统 `prefers-reduced-motion: reduce` 与 Navis 设置 `appSettings.reducedMotion === "reduced"`。
  - 在 `<MotionConfig reducedMotion={...}>` 生效时，Motion v15 会自动禁用 `transform` 和 `layout` 位移动画，**但保留 `opacity` 与 `backgroundColor` 淡入淡出**，避免视觉硬闪；同时精简 `globals.css` 中的通配符规则，将全局位移归零而非暴力把 `opacity` 也截成 `0.001ms`。

### 法则 7：120fps 高并发流式预算（120fps Streaming Budget）

Navis 桌面端在真实排障时经常面临**三流并发**：Cowork LLM 流式吐字（Streamdown Markdown + Shiki 代码高亮，30–60 chunks/s）+ SSH/Pod Terminal `xterm.js` WebGL 渲染（60–120fps）+ K8s Informer Watch 推送（数十至上百事件/秒）。在 120Hz 显示器下，**单帧时间预算仅 `8.33ms`**（60Hz 为 `16.67ms`）。

6 条性能护栏：
1. **流式文本块零弹簧重排**：正在流式增长的 `AssistantMessageItem`、Streamdown 段落和 `ToolBody` 终端输出**严禁挂载 `layout` 属性**（每次追加 token 都会触发全局 FLIP `getBoundingClientRect` 测量，直接击穿 8.33ms 预算）。
2. **充分利用 Motion v15 WAAPI 离主线程编译**：`motion-dom@15.0.3` 会自动将从静止启动的纯合成层弹簧编译为浏览器原生 WAAPI `linear(...)` 缓动在合成器线程运行；只需确保动画属性落在 `transform`/`opacity` 白名单内且不混入非合成属性。
3. **Dockview 区域持续零 `backdrop-filter`**：沿用 `globals.css` L1904 的硬约束——K8s / SSH 的 `.dv-dockview` 容器与内嵌工具栏严禁使用 `backdrop-filter`，避免 WebGL 终端 + Monaco 编辑器叠加毛玻璃导致 Windows DWM 合成掉帧。
4. **清除常驻无意义 `requestAnimationFrame` 与定时器**：彻底移除 `CodexPowerSlider` 中的常驻 WebGL 12-blob Shader、2D Canvas 闪电循环和 14 颗 `setTimeout` 粒子；空闲静止态下渲染器主线程 **0 个常驻 rAF**。
5. **虚拟列表行严禁 Motion 布局动画**：`@tanstack/react-virtual` 管理的 5 个列表容器（`ResourceTable`、`PodLogsTab`、`ClusterOverview`、`SshHostTable`、`SshProcessManagerModal`）仅允许纯 CSS 颜色过渡，行进入/移出视口零动画。
6. **`will-change` 按需生命周期**：禁止静态长期在大量节点上挂载 `will-change: transform`（会导致 GPU 显存暴涨），由 Motion 在动画起止时自动管理或仅用于正在拖拽的元素。

---

## 2. Motion Token 与弹簧物理库（`lib/motion/presets.ts` 工程蓝图）

### 2.1 模块目录结构

```text
apps/desktop/src/renderer/src/lib/motion/
├── presets.ts               # 核心弹簧、非对称缓动、CSS 变量镜像与工厂函数
├── variants.ts              # 可复用组件 Variants（Popover/Dialog/Drawer/Approval/List）
├── MotionProvider.tsx       # 全局 <MotionConfig> + <LazyMotion> 入口（接入 App.tsx）
└── useNavisReducedMotion.ts # 合并 OS prefers-reduced-motion 与 appSettings.reducedMotion
```

### 2.2 精确弹簧与缓动参数对照表（已通过 `motion-dom@15.0.3` 实测校验）

下表所有 `stiffness` / `damping` / `mass` 数值均由当前仓库已安装的 `node_modules/motion-dom@15.0.3` 内置 `getSpringOptions()` 精确计算得出，保证 `visualDuration`/`bounce` 与传统物理参数 1:1 等价：

| 预设名 | Motion v15 主定义（推荐） | 等价物理参数（`mass: 1`） | 阻尼特性 | 核心适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **`snappy`** | `visualDuration: 0.18, bounce: 0` | `stiffness: 846.2, damping: 58.2` | 临界阻尼（零过冲） | `layoutId` 分段/Tab 指示器、Jump-to-latest 胶囊、TurnStatus 面板展开 |
| **`tactile`** | `visualDuration: 0.20, bounce: 0.12` | `stiffness: 685.4, damping: 46.1` | 极微轻弹（~1% 过冲） | `ToggleSwitch` 拨片、完成态 `Check` 徽标、拖拽图标升起、徽章出现 |
| **`popover`** | `visualDuration: 0.18, bounce: 0` | `stiffness: 846.2, damping: 58.2` | 临界阻尼（极速利落） | `Popover`、`DropdownMenu`、Slash 命令菜单、拖放覆盖层 |
| **`sheet`** | `visualDuration: 0.24, bounce: 0` | `stiffness: 476.0, damping: 43.6` | 临界阻尼（稳健聚焦） | `SettingsModal`、`ConfirmDialog`、`FormDialog`、`ApprovalCard` 入场 |
| **`drawer`** | `visualDuration: 0.28, bounce: 0` | `stiffness: 349.7, damping: 37.4` | 临界阻尼（大面板沉稳） | `Sidebar` 折叠/展开、`InspectorDrawer`、K8s `ResourceDetailDrawer`、Composer FLIP |
| **`listItem`** | `visualDuration: 0.22, bounce: 0` | `stiffness: 566.4, damping: 47.6` | 临界阻尼（整洁有序） | `SubagentTreeCard` 分支涌现、队列项增删补位、消息操作栏 |
| **`gentle`** | `visualDuration: 0.34, bounce: -0.15` | `stiffness: 398.1, damping: 46.9` | **轻度过阻尼**（起步快、落位极柔） | Empty Stage 欢迎引导、工作区切换微位移、长距离视图变形 |
| **`reorder`** | `visualDuration: 0.22, bounce: 0.06` | `stiffness: 566.4, damping: 44.7` | 极微归位弹力 | Pi Follow-Up Queue `Reorder.Item` 拖拽让位与松手归位 |
| **`detent`** | `visualDuration: 0.20, bounce: 0.15` | `stiffness: 685.4, damping: 44.5` | 清晰机械档位感 | `CodexPowerSlider` 5 档磁吸卡位、拇指跨档脉冲 |
| **`exitFast`** | `type: "tween", duration: 0.11, ease: [0.23, 1, 0.32, 1]` | —（非对称快退） | 强 `ease-out-quint` | 全部 Dialog / Popover / Drawer / 浮层 / 审批卡退场（`90–120ms`） |

### 2.3 `lib/motion/presets.ts` 完整实现蓝图

```ts
// apps/desktop/src/renderer/src/lib/motion/presets.ts
import type { Transition } from "motion/react";

/**
 * 强力 CSS 缓动曲线（源自 Emil Kowalski / Apple Fluid Interfaces）。
 * 严禁在 UI 入场中使用 ease-in。
 */
export const MOTION_EASE = {
  /** 入场 / 退场主力强减速曲线 (Emil --ease-out) */
  outQuint: [0.23, 1, 0.32, 1] as const,
  /** 高阻尼精密位移曲线（视图变形、高度切换） */
  outExpo: [0.19, 1, 0.22, 1] as const,
  /** iOS / macOS 抽屉与表单滑行曲线 */
  drawer: [0.32, 0.72, 0, 1] as const,
  /** 屏幕内元素平滑变形（非入退场） */
  inOutQuart: [0.77, 0, 0.175, 1] as const,
} as const;

export const MOTION_DURATION = {
  instant: 0,
  micro: 0.09,     // 90ms: 退场 Popover / Hover 显隐
  exitFast: 0.11,  // 110ms: 标准退场
  exitPanel: 0.14, // 140ms: 大面板 / 模态框退场
  crossFade: 0.15, // 150ms: 工作区切换 / 减动效淡入淡出
  base: 0.2,       // 200ms: 标准 CSS 过渡上限
} as const;

/**
 * 供非 Motion 场景（如自定义物理模拟或测试审计）参考的等价刚度/阻尼表，
 * 由 motion-dom@15.0.3 getSpringOptions() 精确求解（mass = 1）。
 */
export const SPRING_PHYSICS_REF = {
  snappy: { stiffness: 846.2, damping: 58.2, mass: 1 },
  tactile: { stiffness: 685.4, damping: 46.1, mass: 1 },
  popover: { stiffness: 846.2, damping: 58.2, mass: 1 },
  sheet: { stiffness: 476.0, damping: 43.6, mass: 1 },
  drawer: { stiffness: 349.7, damping: 37.4, mass: 1 },
  listItem: { stiffness: 566.4, damping: 47.6, mass: 1 },
  gentle: { stiffness: 398.1, damping: 46.9, mass: 1 },
  reorder: { stiffness: 566.4, damping: 44.7, mass: 1 },
  detent: { stiffness: 685.4, damping: 44.5, mass: 1 },
} as const;

/**
 * 强制配对 visualDuration 与 bounce，规避 motion-dom@15.0.3 中
 * 省略 bounce 时 isTimeDefined=false 静默回退到 stiffness:100/damping:10 的缺陷。
 */
function defineSpring(visualDuration: number, bounce: number): Transition {
  return {
    type: "spring",
    visualDuration,
    bounce,
  };
}

export const MOTION_SPRING = {
  /** 极速无过冲：layoutId 指示器、悬浮胶囊、状态切换 */
  snappy: defineSpring(0.18, 0),
  /** 轻盈触觉：开关拨片、完成徽标、图标微弹 */
  tactile: defineSpring(0.2, 0.12),
  /** 浮层展开：Popover、DropdownMenu、Slash 菜单 */
  popover: defineSpring(0.18, 0),
  /** 模态与审批卡：Dialog、ApprovalCard、ElicitationCard */
  sheet: defineSpring(0.24, 0),
  /** 侧边抽屉与大结构：Sidebar、InspectorDrawer、ResourceDetailDrawer、Composer FLIP */
  drawer: defineSpring(0.28, 0),
  /** 列表项入场与补位：Subagent 分支、Follow-Up 队列 */
  listItem: defineSpring(0.22, 0),
  /** 过阻尼沉稳过渡：欢迎页、工作区微位移（bounce < 0 在 Motion v15 为精确过阻尼） */
  gentle: defineSpring(0.34, -0.15),
  /** 拖拽重排归位：Pi Follow-Up Queue Reorder */
  reorder: defineSpring(0.22, 0.06),
  /** 物理磁吸档位：CodexPowerSlider 5 档卡位 */
  detent: defineSpring(0.2, 0.15),
} as const satisfies Record<string, Transition>;

export const MOTION_TRANSITION = {
  ...MOTION_SPRING,
  /** 通用快速退场（比入场快 35–40%） */
  exitFast: {
    type: "tween",
    duration: MOTION_DURATION.exitFast,
    ease: MOTION_EASE.outQuint,
  } satisfies Transition,
  /** 小型浮层退场 */
  exitPopover: {
    type: "tween",
    duration: MOTION_DURATION.micro,
    ease: MOTION_EASE.outQuint,
  } satisfies Transition,
  /** 模态框 / 抽屉退场 */
  exitPanel: {
    type: "tween",
    duration: MOTION_DURATION.exitPanel,
    ease: MOTION_EASE.outQuint,
  } satisfies Transition,
  /** 工作区切换 / 减动效淡入淡出 */
  crossFade: {
    type: "tween",
    duration: MOTION_DURATION.crossFade,
    ease: MOTION_EASE.outQuint,
  } satisfies Transition,
  /** 布局投影专用配置（大面板自动按尺寸加权质量） */
  layoutAutoMass: {
    type: "spring",
    visualDuration: 0.26,
    bounce: 0,
    mass: "auto",
  } satisfies Transition,
} as const;

/**
 * Popover / Menu 锚点原点计算（严格锚定触发器边缘）
 */
export function resolveTransformOrigin(
  side: "top" | "bottom" | "left" | "right",
  align: "start" | "center" | "end" = "start",
): string {
  const alignMap = { start: "left", center: "center", end: "right" } as const;
  const vAlignMap = { start: "top", center: "center", end: "bottom" } as const;
  switch (side) {
    case "bottom":
      return `top ${alignMap[align]}`;
    case "top":
      return `bottom ${alignMap[align]}`;
    case "right":
      return `${vAlignMap[align]} left`;
    case "left":
      return `${vAlignMap[align]} right`;
  }
}
```

### 2.4 `lib/motion/variants.ts` 可复用动效变体

```ts
// apps/desktop/src/renderer/src/lib/motion/variants.ts
import type { Variants } from "motion/react";
import { MOTION_TRANSITION } from "./presets";

/** 模态框背景遮罩 */
export const backdropVariants: Variants = {
  initial: { opacity: 0 },
  animate: {
    opacity: 1,
    transition: { duration: 0.16, ease: [0.23, 1, 0.32, 1] },
  },
  exit: {
    opacity: 0,
    transition: MOTION_TRANSITION.exitFast,
  },
};

/** 居中对话框（SettingsModal / ConfirmDialog / FormDialog） */
export const dialogPanelVariants: Variants = {
  initial: { opacity: 0, scale: 0.96, y: 6 },
  animate: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: MOTION_TRANSITION.sheet,
  },
  exit: {
    opacity: 0,
    scale: 0.97,
    y: 4,
    transition: MOTION_TRANSITION.exitPanel,
  },
};

/** 原点对齐浮层（Popover / DropdownMenu / SlashCommandMenu） */
export function createPopoverVariants(side: "top" | "bottom"): Variants {
  const offsetY = side === "top" ? 4 : -4;
  return {
    initial: { opacity: 0, scale: 0.96, y: offsetY, filter: "blur(1.5px)" },
    animate: {
      opacity: 1,
      scale: 1,
      y: 0,
      filter: "blur(0px)",
      transition: {
        ...MOTION_TRANSITION.popover,
        filter: { duration: 0.12, ease: [0.23, 1, 0.32, 1] },
      },
    },
    exit: {
      opacity: 0,
      scale: 0.97,
      y: offsetY * 0.5,
      filter: "blur(0px)",
      transition: MOTION_TRANSITION.exitPopover,
    },
  };
}

/** 右侧滑出抽屉（InspectorDrawer / K8s ResourceDetailDrawer） */
export const rightDrawerVariants: Variants = {
  initial: { opacity: 0, x: 24 },
  animate: {
    opacity: 1,
    x: 0,
    transition: MOTION_TRANSITION.drawer,
  },
  exit: {
    opacity: 0,
    x: 16,
    transition: MOTION_TRANSITION.exitPanel,
  },
};

/** 审批与交互卡片（ApprovalCard / ElicitationCard） */
export const approvalCardVariants: Variants = {
  initial: { opacity: 0, y: 12, scale: 0.97 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: MOTION_TRANSITION.sheet,
  },
  exit: {
    opacity: 0,
    y: -6,
    scale: 0.98,
    transition: MOTION_TRANSITION.exitPanel,
  },
};

/** 悬浮回底胶囊（Jump-to-Latest Pill） */
export const floatingPillVariants: Variants = {
  initial: { opacity: 0, y: 10, scale: 0.94 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: MOTION_TRANSITION.snappy,
  },
  exit: {
    opacity: 0,
    y: 6,
    scale: 0.95,
    transition: MOTION_TRANSITION.exitPopover,
  },
};

/** 子智能体分支错峰涌现（最多封顶 4 项延迟，避免长列表等待） */
export const staggerBranchContainerVariants: Variants = {
  initial: {},
  animate: {
    transition: {
      staggerChildren: 0.04,
      delayChildren: 0.02,
    },
  },
};

export const staggerBranchItemVariants: Variants = {
  initial: { opacity: 0, x: -6 },
  animate: {
    opacity: 1,
    x: 0,
    transition: MOTION_TRANSITION.listItem,
  },
  exit: {
    opacity: 0,
    x: -4,
    transition: MOTION_TRANSITION.exitFast,
  },
};
```

### 2.5 全局 `MotionProvider.tsx` 与 CSS Token 镜像

在 `App.tsx` 最外层包裹 `<NavisMotionProvider>`，统一桥接系统 `prefers-reduced-motion` 与 Navis 内置 `appSettings.reducedMotion`：

```tsx
// apps/desktop/src/renderer/src/lib/motion/MotionProvider.tsx
import { LazyMotion, MotionConfig, domMax } from "motion/react";
import type { ReactNode } from "react";
import { useAppStore } from "../../store/useAppStore";
import { MOTION_SPRING } from "./presets";

export function NavisMotionProvider({ children }: { children: ReactNode }) {
  const pref = useAppStore((s) => s.appSettings.reducedMotion);

  return (
    <LazyMotion features={domMax}>
      <MotionConfig
        reducedMotion={pref === "reduced" ? "always" : "user"}
        transition={MOTION_SPRING.snappy}
      >
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
```

**`globals.css` 对应 CSS Token 升级（与 JS Token 同源）**：

```css
:root {
  /* Navis Motion CSS Tokens — 对齐 lib/motion/presets.ts */
  --motion-dur-micro: 90ms;
  --motion-dur-fast: 120ms;
  --motion-dur-base: 180ms;
  --motion-dur-panel: 260ms;

  --motion-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --motion-ease-expo: cubic-bezier(0.19, 1, 0.22, 1);
  --motion-ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
  --motion-ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
}

/* 减动效改进：剥离位移/缩放与无限循环动画，保留 120ms opacity 淡入淡出避免硬闪 */
@media (prefers-reduced-motion: reduce) {
  .cds-working-halo,
  .navis-bearing-active,
  .cds-stream-caret,
  .cds-shimmer-text {
    animation: none !important;
  }
  .cds-row-panel,
  .cds-accordion {
    transition: none !important;
  }
  button:active {
    transform: none !important;
  }
}
```

---

## 3. 微交互与手势工程蓝图（Detailed Component Specs）

### 3.1 按钮、开关与分段控制器（Buttons, Toggles & Segmented Controls）

#### A. `Button` & `IconButton` 触觉回弹与微图标反馈

1. **统一按压回弹（CSS 合成层，零 JS 开销）**：
   - 将 `globals.css` 中 `.navis-accent-btn`、`.cds-btn-secondary`、`.cds-ghost-btn`、`.cds-btn-danger`、`.cds-btn-danger-ghost`、`.cds-btn-ai` 的 `:active:not(:disabled)` 从 `scale(0.985)` 升级为 **`transform: scale(0.97)`**，过渡改为 `transform 110ms var(--motion-ease-out)`。
   - 紧凑图标按钮（`.cds-icon-press` / `IconButton` 24–28px）使用 **`transform: scale(0.96)`**。
   - **禁止 hover 位移抖动**：普通按钮 hover 仅变化背景色、边框亮度与微弱顶光（`var(--specular-top)`），绝不 hover 上浮造成点击错位；仅在带方向语义的 CTA（如「配置模型 →」）上，对右箭头图标施加 `@media (hover: hover) { .group:hover .navis-arrow-nudge { transform: translateX(2px); } }`（`140ms var(--motion-ease-out)`）。
2. **异步按钮三态无缝切换（Idle → Loading → Success）**：
   - `components/ui/Button.tsx` 已有 `loading` / `success` 属性，但目前仅瞬间替换图标。改用 `AnimatePresence mode="popLayout" initial={false}` 包装左侧 14px 固定槽位（`w-3.5 h-3.5` 防文字水平抖动），图标切换采用 `scale: 0.7 -> 1` + `opacity: 0 -> 1`（`tactile` 弹簧，完成对勾瞬间有轻微物理卡入感）。
3. **内联复制微反馈（Copy → Check）**：
   - `ToolStepView.tsx` 的 `CopyTextButton`、代码块复制按钮：点击后在 14px 固定槽位内将 `<Copy />` 交叉淡入为绿色 `<Check />`（`scale: 0.75 -> 1`, `tactile` spring），1400ms 后平滑还原；**简单代码片段复制优先由内联 Check 反馈，不重复弹 Toast 打断阅读**（长路径/命令或无内联按钮的快捷键复制除外，详见第 4.3 节）。

#### B. `ToggleSwitch` 物理拨片与按压微拉伸

改造 `components/ToggleSwitch.tsx`，还原 iOS/macOS 开关在按住瞬间的弹性微拉伸（Detent Stretch）与松手弹簧切换：

```tsx
// ToggleSwitch 关键动效结构（精简示意）
<motion.button
  type="button"
  role="switch"
  aria-checked={checked}
  disabled={disabled}
  whileTap={disabled ? undefined : "pressed"}
  onClick={(e) => {
    e.stopPropagation();
    if (!disabled) onChange(!checked);
  }}
  className={cn(
    "relative inline-flex shrink-0 cursor-pointer items-center rounded-full p-[2px]",
    "transition-[background-color] duration-150 ease-out",
    checked ? "justify-end bg-[var(--accent)]" : "justify-start bg-[var(--border-strong)]",
    isSm ? "h-[18px] w-[32px]" : "h-[20px] w-[36px]",
  )}
>
  <motion.span
    layout
    transition={MOTION_SPRING.tactile}
    variants={{
      pressed: { scaleX: 1.18, scaleY: 0.94 },
    }}
    style={{ originX: checked ? 1 : 0 }}
    className={cn(
      "pointer-events-none block rounded-full bg-white shadow-xs",
      isSm ? "size-3.5" : "size-4",
    )}
  />
</motion.button>
```

> **工艺细节**：`originX: checked ? 1 : 0` 保证按住时拨片向目标方向微拉伸，松手后通过 `layout` + `MOTION_SPRING.tactile`（`visualDuration: 0.20, bounce: 0.12`）飞渡并微弹落位；全过程 100% 运行在合成层。

#### C. `layoutId` 共享元素指示器（4 大高频导航/选择组件统一升级）

必须为每一处共享指示器包裹独立 `<LayoutGroup id="...">`，避免多个实例（例如同时打开 `InspectorDrawer` 与 `SettingsModal`）之间发生 `layoutId` 跨树误飞。

| 应用位置 | `layoutId` 规范命名 | 物理预设 | 特殊工艺细节 |
| :--- | :--- | :--- | :--- |
| **Sidebar / TitleBar Workspace Switcher**（Cowork / K8s / SSH） | `navis-workspace-pill` | `MOTION_SPRING.snappy` | 采用图标 + 紧凑标签三段式（侧栏折叠时平滑上浮至 `40px` TitleBar），内嵌 `motion.span layoutId` 浮起背景片（`bg-[var(--bg-elevated)]` + `var(--specular-top)`），图标与指示色按三工作区独立 Token 切换（Cowork `Compass` + `--ws-cowork` / K8s `--ws-k8s` / SSH `--ws-ssh`），支持快速连点零卡顿重定向。 |
| **ComposerCard Permission Mode 选择器**（`ask` / `auto` / `bypass`） | `navis-permission-pill` | `MOTION_SPRING.snappy` | 当切换至 `bypass` 时，滑片背景色平滑过渡至 `var(--sem-danger-soft)` 并附带 1px `var(--sem-danger-border)` 细环，强化危险态感知。 |
| **SettingsModal 左侧分类导航**（4 组设置项） | `settings-nav-active` | `MOTION_SPRING.snappy` | 左侧 2.5px 竖向指示条 + 选中底纹同步滑动，支持 `Ctrl+F` 跳转搜索结果时直接滑至目标分类。 |
| **共享 `ui/SegmentedControl` & K8s 资源页签 / `InspectorDrawer` 5 栏** | `seg-${useId()}` | `MOTION_SPRING.snappy` | 彻底替换 `SegmentedControl.tsx` 的 `offsetLeft`/`offsetWidth` 手动测量与 `InspectorDrawer.tsx` 旧版 3 栏 `translateX(0%/100%/200%)` 硬编码；无缝适配 `InspectorDrawer` 5 栏（工作区 / 产出物 / 变更 / 后台任务 / 会话与上下文）与不等宽数字徽标选项。 |

```tsx
// 升级后的 SegmentedControl 核心实现片段（完全兼容现有 Props 与 Vitest jsdom）
import { LayoutGroup, motion } from "motion/react";
import { useId } from "react";
import { MOTION_SPRING } from "../../lib/motion/presets";

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = "sm",
  ariaLabel,
  className,
}: SegmentedControlProps<T>) {
  const groupId = useId();

  return (
    <LayoutGroup id={`seg-group-${groupId}`}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={cn(
          "relative inline-flex items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-0.5 select-none",
          className,
        )}
      >
        {options.map((opt) => {
          const isActive = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={isActive}
              disabled={opt.disabled}
              onClick={() => !opt.disabled && opt.value !== value && onChange(opt.value)}
              className={cn(
                "relative z-10 inline-flex cursor-pointer items-center justify-center rounded-lg font-medium whitespace-nowrap",
                "transition-colors duration-120 ease-out active:scale-[0.97]",
                size === "sm" ? "h-6 gap-1 px-2 text-[11.5px]" : "h-7 gap-1.5 px-2.5 text-[12.5px]",
                opt.disabled && "cursor-not-allowed opacity-45",
              )}
              style={{ color: isActive ? "var(--ink-primary)" : "var(--ink-secondary)" }}
            >
              {isActive && (
                <motion.span
                  layoutId={`seg-thumb-${groupId}`}
                  transition={MOTION_SPRING.snappy}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 -z-10 rounded-lg bg-[var(--bg-elevated)]"
                  style={{
                    boxShadow: "0 1px 2px rgba(0, 0, 0, 0.08), inset 0 0 0 1px var(--border-subtle)",
                  }}
                />
              )}
              {opt.icon && <span className="flex shrink-0 items-center">{opt.icon}</span>}
              <span>{opt.label}</span>
              {opt.badge !== undefined && (
                <span className="rounded-md bg-[var(--bg-hover)] px-1 text-[10px] font-normal text-[var(--ink-tertiary)] tabular-nums">
                  {opt.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}
```

---

### 3.2 工作区、抽屉与浮层转场（Workspace, Drawer & Overlay Transitions）

#### A. Cowork ↔ K8s ↔ SSH 三工作区无损保活转场

**核心架构约束**：
- 当前 `App.tsx` 中 `K8sWorkspace` 切换即卸载（丢失滚动位置与 Dock 状态），而 `SshWorkspace` 通过 `className="hidden"` 保活（零过渡动画，切换突兀）。
- 绝不能用普通 `AnimatePresence` 卸载重挂载这三个工作区，否则会销毁 `xterm.js` WebGL 终端会话、重置 Dockview 分屏布局、打断流式 Cowork UI 或重连 K8s Watch。

**工程解法：Keep-Alive 叠层 + 方向感知 GPU 交叉淡入 + 快捷键归属同步**：
1. 三个主工作区按空间顺序编号：`cowork: 0` → `k8s: 1` → `ssh: 2`（懒挂载，首次访问后保持挂载）。
2. 所有已挂载工作区定位在同一个 `relative flex-1 overflow-hidden` 舞台内，各自为 `absolute inset-0`。
3. 切换工作区时，根据 `dir = Math.sign(nextOrder - prevOrder)`，目标层执行极克制的 **`opacity: 0 → 1` + `x: dir * 10px → 0px`**（`MOTION_TRANSITION.crossFade` `150ms` 或 `gentle` 淡入）；离场层执行 **`opacity: 1 → 0`**（`90ms`）并在动画结束瞬间设置 `visibility: hidden` + `inert` + `pointer-events: none`（使其脱离合成层绘制与 Tab 焦点环，同时保留完整 DOM/React 状态与滚动条位置！）。
4. **WebGL 终端生命周期衔接**：沿用现有 `sharedTerminalPool.deactivate(activeSshTabId)` 规则——切离 SSH 时立即释放 WebGL 上下文，切回 SSH 时在 `onAnimationStart` 第 1 帧重新激活并触发 `fitAddon.fit()`，避免白屏闪烁。
5. **HTML `inert` 安全边界与 `activeApprovalId` 仲裁协同（R13 必须修复）**：
   - **关键陷阱**：HTML `inert` 属性仅阻断隐藏工作区 DOM 子树内部的指针交互、Tab 焦点与无障碍树暴露，**完全无法拦截挂在全局 `window` 上的 `window.addEventListener("keydown", ...)` 监听器**。现有代码库中 `CoworkWorkspace.tsx:832`（及 `ChatEmptyStage.tsx:144`）按顺序传递 `isPrimary={idx === 0}`，而 `ApprovalCard.tsx:125` 在 `window` 注册全局键盘监听——一旦 Cowork 进入 Keep-Alive 保活隐藏态，未决审批卡仍挂载于 DOM，其 `window` 监听会在用户切去 SSH / K8s 后继续窃取 `Esc` / `Mod+Enter`！
   - **强制协同（Phase 1 原子同步移除旧监听，严禁延后至 Phase 2/3）**：(a) 在 **Phase 1 启用 `WorkspaceLayer` Keep-Alive 的同一提交/阶段内**，必须同步删除 `ApprovalCard.tsx:125–151` 的单卡 `window` keydown 监听与全部 4 处静态 `isPrimary` 传参（`CoworkWorkspace.tsx:832`、`ChatEmptyStage.tsx:144`、`TitleBar.tsx:615`、`SshTitleBarControls.tsx:377`），统一接入 **集中式可见 `activeApprovalId` 仲裁器**（完整设计见第 3.5.D 节，覆盖 Cowork 聚焦优先 `R13-1`、抽屉非卡片控件归 `null` `R13-2` 与全局 220ms `handoffLockUntil` `R13-3`）；(b) 当工作区离场（`active: true → false`）时，`WorkspaceLayer` 同步释放落在离场子树内的 `document.activeElement` 焦点，避免焦点滞留不可见节点——只要 Cowork 处于非激活隐藏态且跨工作区审批抽屉未打开，`activeApprovalId` 立即归 `null`，隐藏审批卡零快捷键响应。

```tsx
// WorkspaceStageLayer.tsx — 无损保活 + 方向感知交叉淡入 + 离场焦点清理
const VIEW_ORDER: Record<string, number> = {
  cowork: 0,
  "skills-mcp": 0,
  schedules: 0,
  k8s: 1,
  ssh: 2,
};

interface WorkspaceLayerProps {
  active: boolean;
  direction: number; // -1 | 0 | 1
  testId: string;
  children: React.ReactNode;
}

export function WorkspaceLayer({ active, direction, testId, children }: WorkspaceLayerProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState(!active);

  useEffect(() => {
    if (active) {
      setHidden(false);
      return;
    }
    // 离场瞬间释放滞留在隐藏层内的焦点；全局键盘归属由集中式 activeApprovalId 仲裁器同步收敛
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLElement && layerRef.current?.contains(activeEl)) {
      activeEl.blur();
    }
  }, [active]);

  return (
    <motion.div
      ref={layerRef}
      data-testid={testId}
      inert={!active}
      aria-hidden={!active}
      initial={false}
      animate={
        active
          ? { opacity: 1, x: 0 }
          : { opacity: 0, x: direction * -6 }
      }
      transition={
        active
          ? { opacity: { duration: 0.15, ease: [0.23, 1, 0.32, 1] }, x: MOTION_SPRING.snappy }
          : { duration: 0.09, ease: [0.23, 1, 0.32, 1] }
      }
      onAnimationComplete={() => {
        if (!active) setHidden(true);
      }}
      style={{
        visibility: hidden && !active ? "hidden" : "visible",
        pointerEvents: active ? "auto" : "none",
        zIndex: active ? 2 : 1,
      }}
      className="absolute inset-0 flex min-h-0 min-w-0 overflow-hidden"
    >
      {children}
    </motion.div>
  );
}
```

#### B. 侧边抽屉（`Sidebar` / `InspectorDrawer` / `ResourceDetailDrawer`）

- **避免大面板 `width` 逐帧重排**：在流式对话或复杂 K8s 表格旁展开右侧抽屉时，如果直接对 `width: 0 -> 360` 做弹簧动画，每一帧都会触发主内容区（Streamdown / Virtual Table）重新换行与布局重排，直接导致掉帧！
- **Navis 双模式抽屉规范**：
  - **推荐模式（零重排，适用于 `ResourceDetailDrawer` 与宽屏下 `InspectorDrawer`）**：容器宽度立即到位（或采用窄视口 Overlay 覆盖层），面板本体使用 `AnimatePresence` + `rightDrawerVariants`（`x: 24 -> 0, opacity: 0 -> 1`，`MOTION_SPRING.drawer`），视觉上极其顺滑且主区仅重排 **1 次**而非 30 次。
  - **侧边栏 `Sidebar` 折叠/展开**：`AnimatePresence initial={false}` 配合 `x: -24 -> 0, opacity: 0 -> 1`（`MOTION_SPRING.drawer` 入 / `exitPanel` `140ms` 退），确保按下 `Ctrl+B` 在 140ms 内完成流畅退场而非生硬消失。

#### C. 模态对话框与原点对齐浮层（`SettingsModal` / `ConfirmDialog` / `Popover` / `Tooltip`）

1. **Modal 双曲线入退场（`SettingsModal` / `ConfirmDialog` / `FormDialog`）**：
   - 将 `if (!open) return null;` 替换为 `<AnimatePresence>{open && (...)}</AnimatePresence>`，外层遮罩应用 `backdropVariants`（`backdrop-blur-[3px]`），内层对话框应用 `dialogPanelVariants`（`scale: 0.96 -> 1, y: 6 -> 0` 入 `sheet`；`scale: 0.97, y: 4` 退 `exitPanel` `140ms`）。
   - `SettingsModal` 内部切页继续保留 `scrollTop = 0` 重置与 500ms Settle Slot 骨架屏，内容区包裹 `motion.div key={settingsTab}` 执行极轻 `opacity: 0.35 -> 1, y: 3 -> 0`（`140ms` `--ease-out-quint`）。
2. **原点对齐 `ui/Popover.tsx` 升级**：
   - 利用 `computePopoverCoords` 返回的 `coords.resolvedSide`（`"top" | "bottom"`）与传入的 `align`（`"start" | "center" | "end"`），通过 `resolveTransformOrigin(coords.resolvedSide, align)` 注入 `style={{ transformOrigin }}`。
   - 配合 `<AnimatePresence>` 与 `createPopoverVariants(coords.resolvedSide)`，实现精确从触发按钮边缘弹出/收回的原生 Apple 手感（入 `popover` `180ms`，退 `exitPopover` `90ms`）。
3. **Tooltip 组内零延迟接管（Emil Kowalski 规则）**：
   - `App.tsx` 中 `<TooltipProvider delayDuration={320} skipDelayDuration={350}>`：首次悬停等待 `320ms` 防误触；当一个 Tooltip 已展开后，350ms 内移至相邻工具栏图标时，下一个 Tooltip **0ms 即刻切换且禁用缩放动画**，浏览工具栏如丝般顺滑。

---

### 3.3 滚动、惯性与流式自动跟底（Scroll, Inertia & Streaming Auto-Scroll）

#### A. 零对抗流式自动跟底状态机（Zero-Fight Stick-to-Bottom）

解决当前 `CoworkWorkspace.tsx` 在高并发流式输出时 `resize="smooth"` 与用户上滚对抗的问题：

```mermaid
stateDiagram-v2
    [*] --> STICKY: 进入会话 (initial="instant" 贴底)
    STICKY --> STICKY: 新 Token / ToolCard 到达 (rAF 合批 instant 贴底)
    STICKY --> USER_DETACHED: 检测到 user intent (wheel deltaY<0 / touch / PageUp / 拖动滚动条)
    USER_DETACHED --> USER_DETACHED: 新 Token 到达 (静默累计 unreadStreaming=true, 绝不抢滚动条)
    USER_DETACHED --> STICKY: 用户手动滚回距底 <= 40px
    USER_DETACHED --> PROGRAMMATIC_JUMP: 用户点击 "跳至最新" 胶囊 或 发送新消息
    PROGRAMMATIC_JUMP --> STICKY: smooth 滚底抵达底部
    PROGRAMMATIC_JUMP --> USER_DETACHED: 途中用户反向滚轮打断 (立即 cancel smooth)
```

**工程实现要点（升级 `CoworkWorkspace.tsx` + `ai-elements/conversation.tsx`）**：
1. **流式增量 `resize` 强制 `"instant"`**：将 `CoworkWorkspace.tsx` L770 的 `resize={autoScrollOnSend ? "smooth" : "instant"}` 修正为 `resize="instant"`（仅在用户主动发送消息或点击悬浮回底按钮时调用 `scrollToBottom("smooth")`）。当 LLM 以 50 tok/s 输出 Markdown 表格和代码块时，瞬时跟底配合浏览器垂直合成滚动**零抖动、零弹簧追尾感**。
2. **1 帧即刻让权（Immediate Yield）**：在滚动容器上挂载 passive `wheel` 与 `pointerdown` 监听——一旦检测到向上滚动意图（`e.deltaY < 0`），立即取消正在进行的任何平滑滚底并锁定 `detached = true`，绝不出现“往上滚两下又被弹回底部”的糟糕体验。
3. **重新吸合容差**：距离底部 `scrollHeight - scrollTop - clientHeight <= 40` px 时恢复 `STICKY` 并清空未读流式标记。

#### B. 弹簧“跳至最新”悬浮胶囊（Spring Jump-to-Latest Pill）

替代当前瞬隐瞬现的 `ConversationScrollButton`：
- 当 `!isAtBottom` 时，以 `AnimatePresence` + `floatingPillVariants`（`MOTION_SPRING.snappy`）在 Composer 上方居中/右侧轨道浮现。
- **状态感知变形**：
  - 会话静止回顾历史时：紧凑圆形图标按钮（`32×32`，仅 `<ArrowDown />`）。
  - 会话流式运行中（`isTurnActive && !isAtBottom`）：通过 `motion.button layout` 平滑伸展为胶囊（展示 Cowork 赤铜色 `--ws-cowork` 脉动圆点 + `新输出` + `<ArrowDown />`），明确告知下方仍有实时产出而无需强行拽走用户视口。
- 点击按压 `whileTap={{ scale: 0.95 }}`，触发 `scrollToBottom("smooth")`。

```tsx
// JumpToLatestPill.tsx 核心蓝图
export function JumpToLatestPill({ isTurnActive }: { isTurnActive: boolean }) {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();

  return (
    <AnimatePresence>
      {!isAtBottom && (
        <motion.button
          type="button"
          layout
          data-testid="scroll-to-bottom-btn"
          variants={floatingPillVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          whileTap={{ scale: 0.95 }}
          transition={MOTION_SPRING.snappy}
          onClick={() => void scrollToBottom("smooth")}
          aria-label="跳至最新消息"
          className={cn(
            "navis-scroll-latest absolute bottom-3 left-1/2 z-20 -translate-x-1/2",
            "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium",
            "border-[var(--border-subtle)] bg-[var(--bg-glass)] text-[var(--ink-primary)]",
            "shadow-[var(--shadow-md)]",
            "hover:bg-[var(--bg-surface-1)] cursor-pointer select-none",
          )}
          style={{
            backdropFilter: "var(--backdrop-blur-glass)",
            WebkitBackdropFilter: "var(--backdrop-blur-glass)",
          }}
        >
          {isTurnActive && (
            <span className="relative flex size-2">
              <span className="cds-working-halo absolute inset-0 rounded-full bg-[var(--ws-cowork)]" />
              <span className="relative size-2 rounded-full bg-[var(--ws-cowork)]" />
            </span>
          )}
          {isTurnActive && <span className="pr-0.5">新输出</span>}
          <ArrowDown className="size-3.5" />
        </motion.button>
      )}
    </AnimatePresence>
  );
}
```

#### C. 滚动联动顶栏发丝分隔线（`useScroll` + `useTransform` 零重渲染）

在 Cowork 对话区顶部、Settings 内容区顶部、K8s `ResourceTable` 滚动区顶部：静止在顶部（`scrollTop === 0`）时，界面浑然一体不画硬白线；当用户开始向下滚动（`0px → 24px`），一条精致的发丝分隔线与微弱顶阴影随滚动进度线性浮现，**全程由 MotionValue 直接驱动 DOM 样式，0 次 React 重新渲染**：

```tsx
export function ScrollHairlineShadow({
  containerRef,
}: {
  containerRef: React.RefObject<HTMLElement | null>;
}) {
  const { scrollY } = useScroll({ container: containerRef });
  const opacity = useTransform(scrollY, [0, 24], [0, 1]);

  return (
    <motion.div
      aria-hidden="true"
      style={{ opacity }}
      className="pointer-events-none sticky top-0 z-10 h-px w-full bg-[var(--border-hairline)] shadow-[0_1px_4px_rgba(0,0,0,0.06)]"
    />
  );
}
```

#### D. 虚拟列表（`@tanstack/react-virtual`）共存规范

针对 Navis 中已接入 `useVirtualizer` 的 `ResourceTable.tsx`、`PodLogsTab.tsx`、`ClusterOverview.tsx`、`SshHostTable.tsx`、`SshProcessManagerModal.tsx` 以及未来超长会话虚拟化：

1. **禁止在虚拟行使用 Motion `layout` / `AnimatePresence`**：虚拟行依赖 `transform: translateY(${virtualRow.start}px)` 回收复用 DOM 节点，叠加 Motion `layout` 投影会导致复用节点跨屏飞窜与严重掉帧。
2. **修复 `PodLogsTab.tsx` 流式重测瓶颈（实测发现）**：现有 L585 `useEffect(() => { virtualizer.measure(); }, [jsonPretty, wrap, displayedEntries.length, virtualizer])` 会在**每收到一行日志时全量重测所有行高**。必须移除 `displayedEntries.length` 依赖，仅在排版模式变更（`jsonPretty` / `wrap` / 字号变更）时调用 `virtualizer.measure()`；同时日志自动跟底（`follow` 模式）通过 `requestAnimationFrame` 合批执行单次 `scrollToIndex`，并在 `wheel deltaY < 0` 时即时置 `setFollow(false)`。
3. **K8s 资源变更行确认反馈**：当某行资源刚完成 `Restart` / `Scale` / `YAML Apply` 变更时，沿用 `useK8sStore.lastMutatedResource` 触发纯 CSS `.cds-anchor-washed` 单次琥珀/语义微洗色（`1.4s ease-out` 仅变化 `background-color`），与虚拟滚动 100% 兼容。

---

### 3.4 拖拽、重排与分割线手势（Drag, Reorder & Resize Interactions）

#### A. 全画布文件 / 图片 / PDF 拖放覆盖层

修复现有 `CoworkWorkspace.tsx` 两个问题：（1）直接用 `onDragOver`/`onDragLeave` 切换 `dragOver` 布尔值在跨子元素时容易抖动；（2）松手或移出时无退场动画。

- 使用 `dragDepthRef` 计数器（`onDragEnter` `+1`、`onDragLeave` `-1`、`onDrop` 归 `0`）根治跨子元素闪烁。
- 覆盖层使用 `<AnimatePresence>`：
  - 外框：`initial={{ opacity: 0, scale: 1.01 }}` → `animate={{ opacity: 1, scale: 1 }}`（`MOTION_SPRING.popover`）→ `exit={{ opacity: 0, scale: 0.99 }}`（`exitPopover` `90ms`）。
  - 虚线框流光：使用内联 SVG `<rect rx="22" strokeDasharray="8 6" />` 动画化 `stroke-dashoffset`（在 GPU 合成层极低开销，减动效时静止），配合中心图标徽章 `y: 12 -> 0, scale: 0.92 -> 1`（`MOTION_SPRING.tactile`）。
  - 区分文件类型微反馈：当 `e.dataTransfer.items` 包含 PDF / 图片时，中心文案动态显示「松开即可附加图片/PDF 到当前对话」。

#### B. Pi Follow-Up Queue 拖拽重排（`ComposerQueueBar` via `Reorder`）

升级 `components/composer/ComposerQueueBar.tsx`，配合 Pi Runtime 的原生 `followUp` 队列与单一队列协调器（`NavisQueueCoordinator`），让用户可在流式执行或暂停期间自由拖拽、编辑、删减待发送消息，同时严格遵守 R11 回合边界与暂停态不变量：

```tsx
// apps/desktop/src/renderer/src/components/composer/ComposerQueueBar.tsx 升级蓝图
//
// R11 队列状态契约（由 NavisQueueCoordinator + useAppStore 强制维持）：
// 1. 两阶段启动与不提前弹出（status: "queued" | "starting"）：
//    当前回合发射 turn.done 且下一轮 Renderer 订阅握手完成后，协调器严禁在 session.prompt() 启动前直接 pop 队首，
//    而是先将队首置为 status: "starting"（展示轻量「启动中…」徽标并锁定置顶，与可移动 queued 区分区渲染），
//    仅在收到未取消当前尝试的确认启动信号（preflightResult("started") / turn_start）后才正式提交出队并播放退出动画。
// 2. 启动前失败安全恢复与收尾状态广播（Pre-Start Recovery + Unwinding Broadcast）：
//    若在 "starting" 阶段发生租约过期、鉴权/预检抛错或握手后立即 Stop，队首从 "starting" 原位恢复为 "queued"
//    （完整保留正文与全部 attachments），队列置为 paused: true 并在托盘展示行内错误原因（pauseReason / lastStartError），
//    同时透传 queue.updated({ unwinding: true, canResume: false }) 在旧取消尝试彻底退出并回滚泄漏用户消息前禁用「继续发送下一条」；
//    旧尝试在 finally 彻底收尾并经 session.refreshContext() 回滚分支后再次广播 queue.updated({ unwinding: false, canResume: true }) 自动重新启用恢复按钮，
//    并按 turnId 发射幂等 turn.done({ turnId, status: "failed" | "cancelled", error }) 干净关闭订阅。
//    相反，启动后（committed pop 之后）的模型流失败严禁盲目自动重新入队。
// 3. 锁定区与可移动区物理隔离（Locked "starting" Guard）：
//    处于 status === "starting" 或 steering 的条目置顶渲染于独立锁定列表，不进入 Reorder.Group；
//    拖拽（Reorder.Group）与键盘（Alt+↑/↓）仅允许在可移动 queued 切片内部重排——对紧随锁定项之后的首条 queued（如 [A:starting, B:queued, C:queued] 中的 B）按 Alt+↑ 必须为无操作，绝不产生 ["B", "A", "C"]。
// 4. 暂停态保留（Pause Preservation）：当 paused === true（Stop 中断或启动前失败后），
//    删除单条（onRemoveItem）、行内编辑（onEditItem）或拖拽/键盘重排（onReorder）
//    均必须对剩余条目保持 paused === true，绝不自动恢复发送；
//    仅当旧尝试已结清且用户显式触发 onResumeQueue，或队列被清空（items.length === 0）时才清除 paused。
// 5. Steer 活动回合守卫：当 isStreaming === false（无活动回合）或条目处于 status === "starting" 时，
//    「转为立即引导」（onPromoteToSteer）按钮强制禁用，且 Store/Worker 协调器同步拒绝该请求。
import { AnimatePresence, Reorder, motion, useDragControls } from "motion/react";
import {
  AlertCircle,
  Check,
  CornerDownRight,
  GripVertical,
  ListOrdered,
  Loader2,
  Paperclip,
  Pencil,
  Play,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { MOTION_SPRING, MOTION_TRANSITION } from "../../lib/motion/presets";
import type { QueuedDraftItem } from "../../store/useAppStore";

/** R11: 扩展现有 QueuedDraftItem（useAppStore.ts:81），显式区分排队态与预检启动态 */
export interface QueuedMessageItem extends QueuedDraftItem {
  status: "queued" | "starting";
  /** 启动前失败（租约过期 / 鉴权或预检异常）时的行内错误说明 */
  lastStartError?: string;
}

interface QueueReorderRowProps {
  item: QueuedMessageItem;
  displayIndex: number;
  movableIndex: number;
  movableTotal: number;
  isStreaming: boolean;
  onMoveByKey: (movableIndex: number, delta: -1 | 1) => void;
  onEdit: (id: string, nextText: string) => void;
  onPromoteToSteer: (id: string) => void;
  onRemove: (id: string) => void;
}

/** R11: 锁定置顶行（status === "starting" 或 steering），独立于 Reorder.Group，杜绝被拖拽或 Alt+↑ 越位 */
function LockedQueueRow({
  item,
  displayIndex,
}: {
  item: QueuedMessageItem;
  displayIndex: number;
}) {
  const isStarting = item.status === "starting";
  return (
    <motion.li
      id={item.id}
      data-queue-item-status={item.status}
      data-queue-item-locked="true"
      layout="position"
      initial={{ opacity: 0, y: -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: MOTION_TRANSITION.exitFast }}
      transition={MOTION_SPRING.reorder}
      className="group relative flex items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-[12px]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          disabled
          aria-label={`第 ${displayIndex + 1} 条消息正在启动并已锁定置顶，不可调序`}
          className="flex size-5 shrink-0 cursor-not-allowed items-center justify-center rounded text-[var(--ink-tertiary)] opacity-40"
        >
          <GripVertical className="size-3.5" />
        </button>
        <span className="w-4 shrink-0 font-mono text-[10.5px] text-[var(--ink-tertiary)] tabular-nums">
          {displayIndex + 1}.
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[var(--ink-primary)]">
            {item.text}
          </span>
          {item.attachments.length > 0 && (
            <span
              data-testid="queue-item-attachments-badge"
              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)] tabular-nums"
            >
              <Paperclip className="size-2.5" />
              {item.attachments.length}
            </span>
          )}
          {isStarting && (
            <span
              data-testid="queue-item-starting-badge"
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--accent)]"
            >
              <Loader2 className="size-2.5 animate-spin" />
              <span>启动中...</span>
            </span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          title="启动中消息不可编辑"
          aria-label="编辑排队消息"
          disabled
          className="cds-ghost-btn flex size-6 cursor-not-allowed items-center justify-center rounded-md text-[var(--ink-secondary)] opacity-40"
        >
          <Pencil className="size-3.5" />
        </button>
        <button
          type="button"
          data-testid="queue-promote-steer-btn"
          title="该消息正在启动下一回合，无需转为引导"
          aria-label="转为立即引导"
          disabled
          className="cds-ghost-btn flex size-6 cursor-not-allowed items-center justify-center rounded-md text-[var(--ink-secondary)] opacity-40"
        >
          <CornerDownRight className="size-3.5" />
        </button>
        <button
          type="button"
          title="启动中消息不可移除"
          aria-label="移除排队消息"
          disabled
          className="cds-btn-danger-ghost flex size-6 cursor-not-allowed items-center justify-center rounded-md opacity-40"
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </motion.li>
  );
}

function QueueReorderRow({
  item,
  displayIndex,
  movableIndex,
  movableTotal,
  isStreaming,
  onMoveByKey,
  onEdit,
  onPromoteToSteer,
  onRemove,
}: QueueReorderRowProps) {
  const dragControls = useDragControls();
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(item.text);
  const canMoveUp = movableIndex > 0;
  const canMoveDown = movableIndex < movableTotal - 1;
  // R11: 无活动流式回合（isStreaming === false）时禁止转为立即引导
  const canPromoteToSteer = isStreaming && item.status === "queued";

  const commitEdit = () => {
    const trimmed = editDraft.trim();
    if (trimmed && trimmed !== item.text) {
      // 暂停态下编辑内容必须保留 paused: true，不得触发自动发送
      onEdit(item.id, trimmed);
    }
    setEditing(false);
  };

  return (
    <Reorder.Item
      value={item}
      id={item.id}
      data-queue-item-status={item.status}
      dragListener={false}
      dragControls={dragControls}
      dragElastic={0.08}
      layout="position"
      initial={{ opacity: 0, y: -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: MOTION_TRANSITION.exitFast }}
      transition={MOTION_SPRING.reorder}
      whileDrag={{
        scale: 1.015,
        zIndex: 20,
        boxShadow: "var(--shadow-md)",
        backgroundColor: "var(--bg-elevated)",
      }}
      className="group relative flex items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-[12px] hover:bg-[var(--bg-hover)]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          disabled={editing || movableTotal <= 1}
          aria-label={`拖拽调整第 ${displayIndex + 1} 条排队消息顺序（可用 Alt+上下箭头在可移动区内移动）`}
          onPointerDown={(e) =>
            !editing && movableTotal > 1 && dragControls.start(e)
          }
          onKeyDown={(e) => {
            if (editing) return;
            // R11: 仅在可移动 queued 切片边界内响应 Alt+↑/↓；紧随锁定 starting 项的首条 queued 按 Alt+↑ 为无操作
            if (e.altKey && e.key === "ArrowUp") {
              e.preventDefault();
              if (canMoveUp) onMoveByKey(movableIndex, -1);
            } else if (e.altKey && e.key === "ArrowDown") {
              e.preventDefault();
              if (canMoveDown) onMoveByKey(movableIndex, 1);
            }
          }}
          className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40"
        >
          <GripVertical className="size-3.5" />
        </button>
        <span className="w-4 shrink-0 font-mono text-[10.5px] text-[var(--ink-tertiary)] tabular-nums">
          {displayIndex + 1}.
        </span>

        {editing ? (
          <input
            type="text"
            autoFocus
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitEdit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setEditDraft(item.text);
                setEditing(false);
              }
            }}
            className="min-w-0 flex-1 rounded border border-[var(--border-focus)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[12px] text-[var(--ink-primary)] outline-none select-text"
          />
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span
              onDoubleClick={() => {
                setEditDraft(item.text);
                setEditing(true);
              }}
              className="min-w-0 flex-1 truncate text-[var(--ink-primary)]"
            >
              {item.text}
            </span>
            {item.attachments.length > 0 && (
              <span
                data-testid="queue-item-attachments-badge"
                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)] tabular-nums"
              >
                <Paperclip className="size-2.5" />
                {item.attachments.length}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {editing ? (
          <>
            <button
              type="button"
              title="保存修改"
              aria-label="保存排队消息修改"
              onClick={commitEdit}
              className="cds-ghost-btn cds-icon-press flex size-6 items-center justify-center rounded-md text-[var(--sem-success)]"
            >
              <Check className="size-3.5" />
            </button>
            <button
              type="button"
              title="取消编辑"
              aria-label="取消编辑排队消息"
              onClick={() => {
                setEditDraft(item.text);
                setEditing(false);
              }}
              className="cds-ghost-btn cds-icon-press flex size-6 items-center justify-center rounded-md text-[var(--ink-secondary)]"
            >
              <X className="size-3.5" />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              title="行内编辑排队消息"
              aria-label="编辑排队消息"
              onClick={() => {
                setEditDraft(item.text);
                setEditing(true);
              }}
              className="cds-ghost-btn cds-icon-press flex size-6 items-center justify-center rounded-md text-[var(--ink-secondary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Pencil className="size-3.5" />
            </button>
            <button
              type="button"
              data-testid="queue-promote-steer-btn"
              title={
                isStreaming
                  ? "转为立即引导：在下一个步骤边界注入当前回合"
                  : "当前无运行中回合，无法转为立即引导"
              }
              aria-label="转为立即引导"
              disabled={!canPromoteToSteer}
              onClick={() => {
                if (!canPromoteToSteer) return;
                onPromoteToSteer(item.id);
              }}
              className="cds-ghost-btn cds-icon-press flex size-6 items-center justify-center rounded-md text-[var(--ink-secondary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <CornerDownRight className="size-3.5" />
            </button>
            <button
              type="button"
              title="从队列移除"
              aria-label="移除排队消息"
              onClick={() => {
                // 暂停态下删除单条必须对剩余条目维持 paused: true；仅队列彻底清空时解除暂停
                onRemove(item.id);
              }}
              className="cds-btn-danger-ghost cds-icon-press flex size-6 items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Trash2 className="size-3.5" />
            </button>
          </>
        )}
      </div>
    </Reorder.Item>
  );
}

export function ComposerQueueBar({
  items,
  isStreaming,
  paused = false,
  unwinding = false,
  canResume,
  pauseReason,
  onReorder,
  onEditItem,
  onResumeQueue,
  onPromoteToSteer,
  onRemoveItem,
}: {
  items: readonly QueuedMessageItem[];
  /** 当前会话是否存在活跃运行中的回合；false 时禁用并拒绝 onPromoteToSteer */
  isStreaming: boolean;
  /** Stop 中断或启动前失败后置为 true；删除/编辑/重排剩余条目时保持 true，仅旧尝试结清后显式 onResumeQueue 或队列清空时复位 */
  paused?: boolean;
  /** R11: 旧取消尝试仍在收尾卸载（透传自 queue.updated.unwinding）；为 true 时禁用继续发送 */
  unwinding?: boolean;
  /** R11: 队列当前是否允许恢复发送（透传自 queue.updated.canResume）；显式为 false 时禁用继续发送 */
  canResume?: boolean;
  /** 启动前失败（如租约过期/预检报错）时展示的行内错误原因 */
  pauseReason?: string | null;
  onReorder: (next: QueuedMessageItem[]) => void;
  onEditItem: (id: string, nextText: string) => void;
  onResumeQueue?: () => void;
  onPromoteToSteer: (id: string) => void;
  onRemoveItem: (id: string) => void;
}) {
  const inlineError = pauseReason ?? items[0]?.lastStartError ?? null;
  const resumeDisabled = unwinding || canResume === false;
  // R11: 将锁定项（status === "starting" / steering）与可移动 queued 项物理分离，确保锁定项始终置顶不可被越位
  const lockedItems = items.filter(
    (it) => it.status === "starting" || Boolean(it.steering),
  );
  const movableItems = items.filter(
    (it) => it.status !== "starting" && !it.steering,
  );

  const handleMovableReorder = (nextMovable: QueuedMessageItem[]) => {
    const movableIds = new Set(movableItems.map((it) => it.id));
    const sanitizedMovable = nextMovable.filter((it) => movableIds.has(it.id));
    if (sanitizedMovable.length !== movableItems.length) return;
    onReorder([...lockedItems, ...sanitizedMovable]);
  };

  const handleMoveMovableByKey = (fromMovableIdx: number, delta: -1 | 1) => {
    const targetIdx = fromMovableIdx + delta;
    if (
      fromMovableIdx < 0 ||
      fromMovableIdx >= movableItems.length ||
      targetIdx < 0 ||
      targetIdx >= movableItems.length
    ) {
      return;
    }
    const nextMovable = [...movableItems];
    const [moved] = nextMovable.splice(fromMovableIdx, 1);
    nextMovable.splice(targetIdx, 0, moved);
    onReorder([...lockedItems, ...nextMovable]);
  };

  return (
    <AnimatePresence initial={false}>
      {items.length > 0 && (
        <motion.div
          key="composer-queue-bar"
          data-testid="composer-queue-bar"
          data-queue-paused={paused ? "true" : "false"}
          data-queue-unwinding={unwinding ? "true" : "false"}
          data-streaming={isStreaming ? "true" : "false"}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 4, transition: MOTION_TRANSITION.exitFast }}
          transition={MOTION_SPRING.listItem}
          className="mx-3 mt-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1.5"
        >
          <div className="mb-1 flex items-center justify-between gap-2 px-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-tertiary)]">
              <ListOrdered className="size-3.5" />
              <span className="tabular-nums">
                {paused
                  ? resumeDisabled
                    ? `${items.length} 条待发送消息（正在中止上一回合，完成后自动允许继续发送）`
                    : `${items.length} 条待发送消息（队列已暂停，消息与附件已保留，编辑/删除/调序不会自动继续）`
                  : `${items.length} 条待发送消息（本轮 turn.done 握手确认启动后出队 · 拖拽或 Alt+↑/↓ 调序）`}
              </span>
            </div>

            {paused && onResumeQueue && (
              <button
                type="button"
                data-testid="queue-resume-btn"
                disabled={resumeDisabled}
                title={
                  resumeDisabled
                    ? "正在中止上一回合，完成后自动恢复可点击"
                    : "继续发送下一条排队消息"
                }
                onClick={() => {
                  if (resumeDisabled) return;
                  onResumeQueue();
                }}
                className="cds-btn-secondary inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {resumeDisabled ? (
                  <>
                    <Loader2 className="size-3 animate-spin" />
                    <span>正在中止上一回合...</span>
                  </>
                ) : (
                  <>
                    <Play className="size-3 fill-current" />
                    <span>继续发送下一条</span>
                  </>
                )}
              </button>
            )}
          </div>

          {paused && inlineError && (
            <div
              role="alert"
              data-testid="queue-start-error-banner"
              className="mx-1.5 mb-1.5 flex items-center gap-1.5 rounded-lg border border-[var(--sem-danger-border)] bg-[var(--sem-danger-soft)] px-2 py-1 text-[11px] text-[var(--sem-danger)]"
            >
              <AlertCircle className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                上次启动失败：{inlineError}（消息与附件已保留，修复后可继续发送）
              </span>
            </div>
          )}

          {lockedItems.length > 0 && (
            <ul
              data-testid="composer-queue-locked-list"
              className="mb-0.5 space-y-0.5"
            >
              <AnimatePresence mode="popLayout" initial={false}>
                {lockedItems.map((item, idx) => (
                  <LockedQueueRow
                    key={item.id}
                    item={item}
                    displayIndex={idx}
                  />
                ))}
              </AnimatePresence>
            </ul>
          )}

          {movableItems.length > 0 && (
            <Reorder.Group
              axis="y"
              values={movableItems}
              onReorder={handleMovableReorder}
              className="space-y-0.5"
            >
              <AnimatePresence mode="popLayout" initial={false}>
                {movableItems.map((item, movableIdx) => (
                  <QueueReorderRow
                    key={item.id}
                    item={item}
                    displayIndex={lockedItems.length + movableIdx}
                    movableIndex={movableIdx}
                    movableTotal={movableItems.length}
                    isStreaming={isStreaming}
                    onMoveByKey={handleMoveMovableByKey}
                    onEdit={onEditItem}
                    onPromoteToSteer={onPromoteToSteer}
                    onRemove={onRemoveItem}
                  />
                ))}
              </AnimatePresence>
            </Reorder.Group>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
```

> **细节说明与 R11 队列一致性约束**：
> 1. **防误拖手柄与 `"starting"` 锁定置顶分区**：使用 `dragListener={false}` + `useDragControls()` 限定仅拖拽左侧 `<GripVertical />` 触发排序，并将 `status === "starting"` / `steering` 锁定项与可移动 `queued` 切片物理分离渲染（锁定项置顶于独立 `<ul>`，不进入 `Reorder.Group`）。在 `[A:starting, B:queued, C:queued]` 中对首条可移动项 `B` 按 `Alt+↑` 严格为空操作（绝不发出 `["B", "A", "C"]`），拖拽仅在可移动 `[B, C]` 内重排并始终保持 `A` 锁定于索引 `0`，Worker 端 `reorderQueue` 亦同步复核锁定项位置。
> 2. **两阶段启动出队（`queued → starting → committed pop`）、`Stop` 迟到回调防线、收尾广播与无重复消息回滚**：`turn.done` 与下一轮订阅握手完成后，队首先切入 `status: "starting"` 展示轻量 **`启动中...`** 徽标，**严禁在 `session.prompt()` 确认启动前提前移出**；仅在收到未取消当前尝试的 `preflightResult("started")`（或等价确认启动信号）后才提交出队并由 `AnimatePresence mode="popLayout"` 播放退场动画。若启动前发生租约过期、鉴权/预检报错或在鉴权等待期间点击 `Stop`，协调器按 `turnId` 记录取消态并立刻下发 `queue.updated({ unwinding: true, canResume: false })` 使 `[▶ 继续发送下一条]` 置为禁用（展示 `"正在中止上一回合..."`）：即使随后迟到触发 `preflightResult("started")`，回调亦绝不抛错、绝不移出队首并立即中止迟到运行；旧尝试在 `finally` 等待运行退出并将 Pi 泄漏的用户条目回滚至启动前叶节点 + `session.refreshContext()`（确保后续恢复发送后时间线与模型上下文仅出现 **1 份**消息，绝不重复），结清后**再次广播 `queue.updated({ unwinding: false, canResume: true })`** 自动恢复按钮可点击。队首恢复为 `status: "queued"`（**正文与 `attachments` 100% 保留**）、置 `paused: true`、在 `queue-start-error-banner` 展示行内错误原因并按 `turnId` 幂等发射 1 次 `turn.done`。若 `prompt()` 返回 `preflightResult("handled")` 或正常结束却未触发 `"started"`，协调器立即清理 `"starting"` 状态并收尾发射 1 次终态事件，**绝不卡死在 `"starting"`**；已确认启动后的模型中途失败则**绝不盲目重新入队**。
> 3. **暂停态严格保留（Pause Preservation）**：当用户点击 `Stop` 中断当前回合或启动前失败置为 `paused: true` 时，未消费队列以 `paused: true` 保留并展示 `[▶ 继续发送下一条]`，不清空也不强行回填输入框；**处于 `paused: true` 时允许用户自由删除单条、行内编辑或拖拽/键盘重排，且所有这些操作都必须对剩余条目保持 `paused: true`**，绝不自动触发下一条发送——仅当用户显式点击 `[▶ 继续发送下一条]`（`onResumeQueue`）或删空最后一条（队列长度归 `0`）时才清除暂停标记。
> 4. **「转为立即引导」（`onPromoteToSteer`）活动回合守卫**：仅当 `isStreaming === true`（当前存在活跃运行中回合）且 `item.status === "queued"` 时启用该按钮；当 `isStreaming === false`（含暂停态、回合已结束或空闲态）或 `item.status === "starting"` 时按钮强制置灰禁用，且 Store / Worker 端协调器同步拒绝 `promote_queued_to_steer`，防止向无活动回合错误注入 Steering。

#### C. 分屏与侧边栏拖拽手柄（`SplitHandle` & 边缘磁吸折叠）

升级 `components/ui/SplitHandle.tsx` 与 `InspectorDrawer.tsx` 拖拽边缘：
1. **GPU 合成层激活条**：静止态为 1px `var(--border-hairline)`，内部叠加一条 `2px` 宽的 `var(--accent)` 指示条，默认 `transform: scaleX(0); opacity: 0`（水平分割线为 `scaleY(0)`）；鼠标悬停停留 **`80ms`**（防止鼠标扫过屏幕时误亮）或进入拖拽态时，以 `120ms var(--motion-ease-out)` 展开至 `scaleX(1); opacity: 1`，彻底替代现有 `transition-all` + `width/height` 动画。
2. **拖动零延迟，吸附有弹簧**：拖拽过程中面板尺寸直接 1:1 跟随指针（`transition: none`，零粘滞感），并给 `document.body` 加 `cursor: col-resize; user-select: none` 防止拖过 `xterm.js` / Monaco / iframe 时丢焦点。
3. **边缘磁吸收起阻尼（Snap-Collapse Detent）**：
   - `Sidebar`（工作区默认宽：Cowork `248px` / K8s `280px` / SSH `260px`，拖拽范围 `220–320px`，最小 `220px`）：当用户继续向左拖至 `< 140px` 时进入“待收起预览态”（侧栏轻度淡化至 `opacity: 0.55`、分割线转为提示态），松手后立即执行平滑收起；若拖回 `>= 140px` 则取消收起。`InspectorDrawer` 默认 `360px`（拖拽范围 `280–600px`）。
   - 双击分割线复位对应工作区默认宽度时，仅该次复位激活 `240ms var(--motion-ease-drawer)` 过渡，松手恢复 0 延迟。

---

### 3.5 AI Cowork 专属编排（AI Cowork Specific Choreography）

#### A. Composer 空态 ↔ 对话态滑落升级

现有 `CoworkWorkspace.tsx`（L298-330）手写了 `getBoundingClientRect().top` + `el.animate()` 的一次性 FLIP 动画，存在两个局限：（1）无法在动画中途平滑打断；（2）宽度变化 `720px -> 760px` 无协调过渡。
- 升级为 `<motion.div layout="position" transition={MOTION_SPRING.drawer}>`（仅做位置投影 `layout="position"`，避免内部多行 `textarea` 与工具栏字体产生比例拉伸），配合空态提示列表 `ChatEmptyStage` 的 `exit={{ opacity: 0, y: -8, transition: MOTION_TRANSITION.exitFast }}`，实现零变形、可打断的顺滑落位。

#### B. `TurnStatus` 工作组展开 / 收起与状态切换

1. **展开 / 收起零布局跳变**：
   - 保留 `TurnStatusGroup.tsx` 与 `ToolStepView.tsx` 中经过实战检验的 CSS Grid 折叠原语（`.cds-row-panel` `grid-template-rows: 0fr -> 1fr`），将曲线从 `--cds-ease-out` 升级为 `200ms var(--motion-ease-out)`，并在内部容器叠加 `opacity: 0 -> 1`（展开延迟 `30ms`、收起 `0ms` 延迟 `90ms` 淡出），根除文字在窄缝中被生硬裁剪的观感。
   - 保留 `hasOpened` 懒挂载机制与 `useRestoreFocusOnClose` 焦点回收。
2. **修复 `StatusMark`（`TurnStatusPrimitives.tsx` L54-98）**：
   - 现状用 WAAPI 动画化 `width: 20px -> 0px`、`marginInlineEnd` 和 `scale(0)`，既违背“禁止动画化布局属性”又违背“禁止缩放到 `0`”。
   - 升级方案：工作组头部采用固定前导槽位（busy/blocked 时显示 Navis 专属 `<NavisBearingMark />` 航向标工作指示器，彻底退役 `<ClaudeStarburst />`；完成后原位以 `AnimatePresence mode="wait"` 交叉淡入为克制的 12px 静默完成点或随整行稳定态收起，仅使用 `opacity` + `scale(0.85 -> 1)`，零 `width` 布局抖动）。
3. **保留并精调防抖状态脸（`useSettledFace` + `RowLabel`）**：
   - 保留现有 `useSettledFace`（650ms / 2000ms 驻留防闪烁）与 `useTrailingHold`（1200ms 防微停顿抖动），将 `RowLabel` 标签切换改为 Motion `AnimatePresence mode="popLayout" initial={false}`：旧文案 `y: 0 -> -4, opacity: 1 -> 0`（`80ms`），新文案 `y: 4 -> 0, opacity: 0 -> 1`（`MOTION_SPRING.snappy`）。

#### C. Tool-Call 卡片：流式态 → 完成落位（Streaming → Completed Settle）

- **流式运行中（`running`）**：
  - 标题行采用合成层微光扫掠（用伪元素 `transform: translateX(-100% -> 100%)` 替代会触发主线程重绘的 `background-position` 动画！）；
  - 展开态下的 Bash 终端输出区使用单向递增高度（`min-height` 跟随至 `max-h-56`），新日志行追加不触发布局缩放动画。
- **完成落位（`running -> done / error / denied`）**：
  - 状态图标以 `tactile` 弹簧（`scale: 0.85 -> 1, opacity: 0 -> 1`）切为 `Check`（绿）/ `XCircle`（红）/ `Ban`（灰）；
  - 当整组 `TurnStatusGroup` 转为 `done` 且未手动展开时，头部标签平滑切换为总结摘要（如「已读取 3 个文件，执行 1 条命令」），零卡片闪烁坍塌。

#### D. `ApprovalCard` 紧急入场、编辑展开、集中式快捷键仲裁与决策退场

改造 `components/ApprovalCard.tsx`（及 `CoworkWorkspace.tsx`、`ChatEmptyStage.tsx`、`TitleBar.tsx`、`SshTitleBarControls.tsx` 的审批渲染入口）：
1. **三级风险差异化入场（左侧 `3px` 语义导轨）**：
   - 卡片整体包裹在 `<AnimatePresence mode="popLayout">` 中，使用 `approvalCardVariants`（`y: 12, scale: 0.97 -> 1`, `MOTION_SPRING.sheet`）。
   - **Safe / Standard**：左侧 `3px` `var(--accent)` 语义导轨 + `--accent` 语义 `CircleCheck` / `CircleHelp` 图标。
   - **Mutating / High（琥珀）**：左侧 `3px` `var(--sem-warning)` 语义导轨 + 单次 `350ms` 边框微光提示。
   - **Destructive / Prod（绯红）**：左侧 `3px` `var(--sem-danger)` 语义导轨 + `border-color` **仅执行 2 次克制呼吸脉冲后静默常亮**（严禁无限闪烁，避免运维高压时刻制造视觉焦虑）。
2. **内联展开平滑化**：
   - `editInputOpen`（仅限 Channel B `kind: "can_use_tool"` 开放内联结构化/JSON 参数编辑器，快捷键 `E`；Channel A `mcp_mutating` 与 Channel C `upgrade_rwd` 为只读展示不提供编辑按钮）与 `detailsOpen`（Diff / 参数预览，快捷键 `D`）从当前的硬渲染 `{detailsOpen && <pre>}` 升级为 `.cds-accordion`（CSS Grid `0fr -> 1fr`，`180ms var(--motion-ease-out)`）+ 内部 `opacity` 淡入。
   - 删去 `ApprovalCard.tsx:165` 的 `transition-all`，改为 `transition-[border-color,box-shadow] duration-150`。
3. **集中式可见 `activeApprovalId` 快捷键仲裁器（彻底根治 Keep-Alive 泄漏与 R13-1 / R13-2 / R13-3 三项边界缺陷）**：
   - **现状根因与 Phase 1 同步清理铁律**：现有 `CoworkWorkspace.tsx:832`、`ChatEmptyStage.tsx:144` 按数组顺序传 `isPrimary={idx === 0}`，`TitleBar.tsx:615` / `SshTitleBarControls.tsx:377` 在审批浮层中也各自传 `isPrimary={isApprovalsOpen && idx === 0}`，而每张卡片内部 `ApprovalCard.tsx:125` 独立调用 `window.addEventListener("keydown", ...)`。接入第 3.2.A 节 `WorkspaceLayer`（`inert` 保活）后，HTML `inert` **只阻断隐藏 DOM 子树内的焦点/指针事件，无法阻止 `window` 级 `keydown` 监听**。因此，**必须在 Phase 1 启用 Keep-Alive `WorkspaceLayer` 的同一提交中同步删除 `ApprovalCard.tsx:125–151` 的单卡 `window` keydown 监听与全部 4 处静态 `isPrimary` 传参（严禁延后至 Phase 2 或 Phase 3）**！
   - **架构改造**：
     - 每张 `ApprovalCard` 根节点标注 `data-approval-card-id={approval.id}`，仅消费只读属性 `isShortcutActive={activeApprovalId === approval.id}` 用于渲染 `<kbd>` 键位提示徽标，并向壳层集中式控制器注册命令回调（allow / allow_always / deny / toggleEdit / toggleDetails / primaryButtonRef）；
     - 跨工作区审批抽屉外层标注 `data-approval-drawer="true"`、卡片内容区标注 `data-approval-drawer-body="true"`，而抽屉关闭按钮/标题栏/遮罩背板等非卡片壳层控件均标注 **`data-drawer-chrome="close" | "header" | "backdrop"`**；
     - **壳层唯一控制器**：在 `App.tsx` 挂载唯一的 `useActiveApprovalKeydownController()`，由纯函数 `resolveActiveApprovalId(input)` 实时仲裁当前可见且具备快捷键资格的唯一 **`activeApprovalId: string | null`**。
   - **覆盖 `R13-1` / `R13-2` / `R13-3` 的全部仲裁规则**：
     1. **`R13-1`（Cowork 聚焦卡片优先）**：Cowork 可见且抽屉关闭时，若存在多张可见审批卡（如 A、B）且 DOM 焦点位于卡片 B 内（`focusedApprovalId === "B"`），**必须返回 `"B"`**；仅当焦点未落在任何可见审批卡内（且未命中受保护输入/弹层）时，才回退到首张可见审批卡（`"A"`）；
     2. **`R13-2`（SSH/K8s 抽屉区分卡片与壳层控件）**：当跨工作区审批抽屉打开（`approvalDrawerOpen === true`）时：
        - 若焦点位于非卡片壳层控件（如关闭按钮 `data-drawer-chrome="close"`、标题栏或背板，即 `focusLocation === "drawer-chrome"`）或抽屉外部（`"outside"`）→ **必须返回 `null`**，让 `Esc` 仅干净关闭抽屉而绝不误拒绝卡片 A；
        - 仅当焦点位于抽屉内具体卡片（`focusLocation === "drawer-card"`）返回该 `focusedApprovalId`，或位于抽屉内容区/已选目标容器（`focusLocation === "drawer-body"`）时返回 `drawerSelectedApprovalId` 或抽屉可见首卡；
     3. **`R13-3`（全局 `220ms` 快捷键交接冷却锁 `handoffLockUntil`）**：取代仅按旧 ID 查表（`settlingApprovalIds.has(first.id)`）的脆弱方式——**每当任意审批决策解析或移除卡片时，统一将全局交接冷却截止时间置为 `handoffLockUntil = now + 220`**（传入确定性 `now` 便于单测）。即使卡片 A 已立即从可见列表移除、卡片 B 顺位升至索引 `0`，只要 `now < handoffLockUntil`，`resolveActiveApprovalId` 仍强制返回 **`null`**，直到 220ms 冷却期满才交接给 B；
     4. **其余强制归 `null` 条件**：(a) Cowork 处于 Keep-Alive 隐藏态（`activeView !== "cowork"`）且抽屉未打开；(b) 更高优先级浮层激活（`hasHigherOverlayOpen`：Settings / CommandPalette / PreviewModal / DiffModal / `[role="dialog"]` / 展开 Popover / Slash 菜单 / 聚焦中的 `[data-sonner-toaster]`）；(c) `editingApprovalInputId !== null`（Channel B 参数编辑态）；(d) 焦点命中 `isShortcutSuppressedTarget(activeElement)`（`lib/shortcuts.ts:32`：`.xterm`、`.monaco-editor`、Composer `textarea`、表单输入等）。
   - **快捷键优先级矩阵（与 `docs/design/2026-12-17-pi-cowork-interaction-spec.md` 第 6.2.1 节及 Sonner `Esc` 完全对齐）**：

   | 优先级 | 当前持有焦点 / 激活层 | `Esc` 归属 | `Mod+Enter` 归属 | `E` / `D` 归属 | `activeApprovalId` |
   | :-: | :--- | :--- | :--- | :--- | :--- |
   | **1（最高）** | Modal / Settings / Command Palette / Diff Modal / Popover / Slash 菜单 / 聚焦的 Sonner Toast 栈 | 关闭该浮层；通知栈内焦点在 `<ol>` 列表时仅收起展开栈并归还焦点（不关闭任何卡片），焦点在单张卡片内时仅关闭该卡并归还焦点（均绝不穿透底层） | 归当前弹窗表单 | 归当前弹窗输入 | `null` |
   | **2** | 聚焦于 `xterm.js` 终端（`.xterm`）或 Monaco 编辑器（`.monaco-editor`） | 发送给终端 / 取消编辑器选区 | 归编辑器（如保存/执行） | 正常输入字符 | `null` |
   | **3** | 聚焦于 `ApprovalCard` 内联 `updatedInput` 编辑器（`editingApprovalInputId !== null`） | 退出参数编辑态（不拒绝审批） | 校验并提交 `action: "edit_and_approve"`（携带当前 `revision` + `confirmToken` + `updatedInput`）或换行 | 正常输入字符 | `null`（编辑态接管） |
   | **4** | 聚焦于 Cowork Composer 输入框（`textarea`）或抽屉非卡片壳层控件（`focusLocation === "drawer-chrome"`） | Composer 触发 Double-`Esc` 停止；抽屉关闭按钮/壳层仅关闭抽屉绝不拒绝卡 A | Composer 流式态触发 Mid-Turn Steering；抽屉壳层不放行审批 | 正常输入 / 忽略 | `null` |
   | **5** | 可见且有资格的 `ApprovalCard`（Cowork 可见聚焦卡优先，或抽屉 `drawer-card`/`drawer-body`，且已过 `220ms` 全局 `handoffLockUntil`） | 拒绝该唯一 `activeApprovalId` 卡片 | 允许本次（破坏性操作须先点击/聚焦主按钮防误触）；`Mod+Shift+Enter` 本会话允许（破坏性/改参/PROD 禁用） | 展开/收起 Channel B 编辑（`E`）或 Diff 预览（`D`） | 唯一目标 `approval.id` |

   ```ts
   // apps/desktop/src/renderer/src/lib/approvalShortcutArbiter.ts — R13 集中式仲裁蓝图（修复 R13-1 / R13-2 / R13-3）
   import { isShortcutSuppressedTarget } from "./shortcuts";

   export const APPROVAL_HANDOFF_LOCK_MS = 220;

   export type ApprovalDrawerFocusLocation =
     | "drawer-card"
     | "drawer-body"
     | "drawer-chrome"
     | "outside";

   export interface ActiveApprovalArbiterInput {
     activeView: string;
     approvalDrawerOpen: boolean;
     /**
      * 当前 DOM 焦点所在审批卡 ID（Cowork 审批栈与跨工作区抽屉共用，修复 R13-1）。
      * 若省略或为 null 且传入了真实 activeElement，将自动从 DOM `[data-approval-card-id]` 派生。
      */
     focusedApprovalId?: string | null;
     /**
      * 审批抽屉打开时的显式焦点位置（修复 R13-2）：
      * - "drawer-card"：焦点在某张抽屉卡片内 -> 返回该聚焦卡片 ID
      * - "drawer-body"：焦点在抽屉内容区或已选定卡片容器 -> 返回选中卡或抽屉首卡
      * - "drawer-chrome"：焦点在关闭按钮 [data-drawer-chrome="close"] / 标题栏 / 背板 -> 强制返回 null，让 Esc 仅关抽屉
      * - "outside"：焦点在抽屉外 -> 返回 null，防止抽屉外误触
      */
     focusLocation?: ApprovalDrawerFocusLocation;
     /** 抽屉内容区显式选中的目标卡 ID（未指定且 focusLocation === "drawer-body" 时回退抽屉首卡） */
     drawerSelectedApprovalId?: string | null;
     coworkVisibleApprovalIds: readonly string[];
     drawerVisibleApprovalIds: readonly string[];
     /**
      * 全局 220ms 快捷键交接冷却截止时间戳（毫秒，修复 R13-3）：
      * 任意审批决策解析或卡片移除时置为 `now + APPROVAL_HANDOFF_LOCK_MS`；
      * 即使上一张卡 A 已移出列表、B 顺位升至索引 0，在 `now < handoffLockUntil` 期间仍强制返回 null。
      */
     handoffLockUntil: number;
     /** 可选：仍处于 220ms 原位决策落印态中的特定审批 ID 集合（与全局 handoffLockUntil 双保险） */
     settlingApprovalIds?: ReadonlySet<string>;
     /** 可注入当前时间戳（毫秒，默认 Date.now()），用于确定性测试 */
     now?: number;
     editingApprovalInputId: string | null;
     hasHigherOverlayOpen: boolean; // settings / commandPalette / previewModal / diffModal / [role="dialog"] / focused toast
     activeElement: Element | null;
   }

   export function resolveApprovalFocusFromDom(activeElement: Element | null): {
     focusedApprovalId: string | null;
     focusLocation: ApprovalDrawerFocusLocation;
   } {
     if (!activeElement || typeof activeElement.closest !== "function") {
       return { focusedApprovalId: null, focusLocation: "outside" };
     }
     if (activeElement.closest("[data-drawer-chrome]")) {
       return { focusedApprovalId: null, focusLocation: "drawer-chrome" };
     }
     const cardEl = activeElement.closest("[data-approval-card-id]");
     const cardId = cardEl?.getAttribute("data-approval-card-id") ?? null;
     const inDrawer = Boolean(activeElement.closest("[data-approval-drawer]"));
     if (cardId) {
       return {
         focusedApprovalId: cardId,
         focusLocation: inDrawer ? "drawer-card" : "outside",
       };
     }
     if (activeElement.closest("[data-approval-drawer-body]")) {
       return { focusedApprovalId: null, focusLocation: "drawer-body" };
     }
     if (inDrawer) {
       return { focusedApprovalId: null, focusLocation: "drawer-chrome" };
     }
     return { focusedApprovalId: null, focusLocation: "outside" };
   }

   export function resolveActiveApprovalId(
     input: ActiveApprovalArbiterInput,
   ): string | null {
     if (input.hasHigherOverlayOpen) return null;
     if (input.editingApprovalInputId !== null) return null;
     // xterm.js (.xterm)、Monaco (.monaco-editor)、Composer/表单输入等受保护表面持有焦点时立即让权
     if (isShortcutSuppressedTarget(input.activeElement)) return null;

     // R13-3: 全局 220ms 交接冷却锁（不依赖上一张卡 A 仍存在于可见列表中）
     const now = input.now ?? Date.now();
     if (now < input.handoffLockUntil) return null;

     const domDerived =
       input.activeElement &&
       (input.focusedApprovalId == null || input.focusLocation === undefined)
         ? resolveApprovalFocusFromDom(input.activeElement)
         : null;
     const focusedApprovalId =
       input.focusedApprovalId ?? domDerived?.focusedApprovalId ?? null;
     const focusLocation: ApprovalDrawerFocusLocation =
       input.focusLocation ??
       domDerived?.focusLocation ??
       (focusedApprovalId && input.approvalDrawerOpen
         ? "drawer-card"
         : "drawer-body");

     // 1. 显式打开跨工作区审批抽屉（K8s / SSH）
     if (input.approvalDrawerOpen) {
       // R13-2: 焦点在抽屉关闭按钮/标题栏/背板（"drawer-chrome"）或抽屉外部时返回 null，让 Esc 仅关闭抽屉
       if (focusLocation === "drawer-chrome" || focusLocation === "outside") {
         return null;
       }

       let candidate: string | null = null;
       if (
         focusLocation === "drawer-card" &&
         focusedApprovalId &&
         input.drawerVisibleApprovalIds.includes(focusedApprovalId)
       ) {
         candidate = focusedApprovalId;
       } else if (focusLocation === "drawer-body") {
         candidate =
           input.drawerSelectedApprovalId &&
           input.drawerVisibleApprovalIds.includes(input.drawerSelectedApprovalId)
             ? input.drawerSelectedApprovalId
             : input.drawerVisibleApprovalIds[0] ?? null;
       }

       return candidate && !input.settlingApprovalIds?.has(candidate)
         ? candidate
         : null;
     }

     // 2. Cowork 处于 Keep-Alive 隐藏态（inert）且审批抽屉未打开 -> 强制为 null
     if (input.activeView !== "cowork") return null;

     // 3. R13-1: Cowork 可见时优先命中当前 DOM 聚焦的可见审批卡（如卡片 B），
     //    仅当焦点不在其他可见审批卡内时才回退至首张可见审批卡（卡片 A）
     const candidate =
       focusedApprovalId &&
       input.coworkVisibleApprovalIds.includes(focusedApprovalId)
         ? focusedApprovalId
         : input.coworkVisibleApprovalIds[0] ?? null;

     return candidate && !input.settlingApprovalIds?.has(candidate)
       ? candidate
       : null;
   }
   ```

4. **Channel B 按 `action` 区分联合体 + 单一规范授权范围字段 `decision` + 强制 `confirmToken`（R06）、非乐观移卡、四类终态（R07）与 220ms 决策落印交接**：
   - 全风险分级**彻底废除裸单键 `1` / `2` / `Enter`**，统一采用安全组合键：**`Mod+Enter`**（允许本次；破坏性操作需先点击或聚焦主按钮再按 `Mod+Enter` 防误触）、**`Mod+Shift+Enter`**（本会话允许；破坏性、PROD 或已改参时按钮置为禁态并显示锁图标 + Tooltip）、**`Esc`**（拒绝）。
   - **停止 Channel B 乐观移卡、单一规范授权范围字段 `decision` 与强制 `revision` + `confirmToken` + `action` 联合体契约（R06，修复 `apps/desktop/src/renderer/src/store/useAppStore.ts:1712`）**：Channel B（`kind: "can_use_tool"`）全链路同步携带 **`revision`** 与必填 **`confirmToken`**——覆盖 `approval.requested`（初始 `revision: 1` + `confirmToken`）、`approval.updated`、重连/恢复快照（`PendingApproval`）以及前端决策提交载荷。Renderer → Main → Worker **全链路仅保留单一规范授权范围字段 `decision`**（彻底移除 `allowAlways` 双字段并存与 Worker 逻辑或；若需兼容历史 `allowAlways`，仅允许在 Main IPC 边界做一次归一转换，矛盾输入如 `decision: "allow"` + `allowAlways: true` 或 `decision: "allow_always"` + `allowAlways: false` 一律返回 `validation_error`，零执行、零缓存、零 `approved` 终态、卡片保持可操作）。用户决策采用按 `action` 严格区分的判别联合类型：
     - `action: "approve"`（携带当前 `revision`、`confirmToken` 与单一范围字段 `decision: "allow" | "allow_always"`，禁止 `allowAlways` 混传或夹带 `updatedInput`）；
     - `action: "edit_and_approve"`（唯一允许携带 `updatedInput` 的分支，携带当前 `revision`、`confirmToken` 与 `decision: "allow"`，禁止 `allow_always`）；
     - `action: "reconfirm"`（升险后唯一放行分支，必须携带轮换后的最新 `revision` 与 `confirmToken` 及 `decision: "allow"`，禁止夹带 `updatedInput` 或 `allow_always`；用户亦可点击 `[← 返回修改]` 重新改参或 `[✕ 拒绝]`）；
     - `action: "reject"`（携带当前 `revision`、`confirmToken`、`decision: "deny"` 与可选 `reason`，系统超时/取消走独立非用户通道）。
     点击提交后 Store **严禁立即把卡片从 `pendingApprovals` 过滤删除**，而是保持在位进入 `"validating"` / `"submitting"` 锁定态。若后端返回 **`approval.updated`**：`status: "validation_error"` 时保持当前 `revision` 与 `confirmToken` 不变并在原位展开行内校验错误；`status: "reconfirm_required"` 时递增 `revision++`、轮换 `confirmToken` 且保持 `editableInput: true`，在原位切换至升级后的风险等级导轨。任何缺/错 `confirmToken`、缺 `action`、过期 `revision`、矛盾授权字段或动作与参数矛盾的请求均被硬拒（零执行、零 `allow_always` 写入、零 `approved` 终态，卡片保持可操作）。
   - **权威终态触发 220ms 决策落印 + 全局 `handoffLockUntil` 交接**：仅在收到权威 **`approval.resolved`**（统一四类终态：**`approved | rejected | cancelled | timed_out`**；并发同名工具调用由每次执行内部生成且不可外部覆写的唯一 `invocationId` 绑定 `taskScope` 隔离，Go 侧拒绝重复活跃键覆盖，取消单条绝不影响兄弟卡片）后，将全局冷却截止时间置为 **`handoffLockUntil = Date.now() + 220`**（同步记入 `settlingApprovalIds`），卡片进入 **`220ms` 决策落印态**（操作区切换为对应终态微印并锁定防连点），随后通过 `AnimatePresence mode="popLayout"` 以 `opacity: 0, y: -6, scale: 0.98`（`140ms`）优雅收起；下方队列卡片借由 `layout="position"`（`MOTION_SPRING.sheet`）平滑上浮，直到 220ms 全局冷却期满（`now >= handoffLockUntil`）才由仲裁器将 `activeApprovalId` 交接给新目标卡片。

#### E. `SubagentTreeCard` 分支错峰涌现（Staggered Branch Appearance）

改造 `components/SubagentTreeCard.tsx`：
- `ParallelSubagentGroup` 展开或并发派发多个子智能体时，容器采用 `staggerBranchContainerVariants`（单步延迟 `40ms`，**封顶 `160ms`**，即第 5 个及以上子智能体与第 4 个同步入场，避免 8 个并行 Agent 拖沓 320ms）。
- 每个 `SubagentTreeCard` 采用 `staggerBranchItemVariants`（`x: -6 -> 0, opacity: 0 -> 1`, `MOTION_SPRING.listItem`），与左侧 1.5px 树形引导线形成清晰的父子因果（`Review` 角色徽标同步对齐 `--sem-reasoning` 矿石灰蓝，零紫色）。
- 子步骤 `ChildStepRow` 展开详情由硬渲染 `{open && ...}` 改为 `.cds-accordion` 平滑展开，并按最终运行结果严格区分四类终态视觉语言（R22 & R23）：
  - **`done`（干净完成）**：仅正常完成（`stopReason` 为 `"stop"` / `"end_turn"` / `"toolUse"` 且存在本次运行最终助手消息）切为绿色 `CheckCircle2`（`var(--sem-success)`）；
  - **`truncated`（截断 / 未完成，R22）**：当最终助手消息以 `stopReason: "length"` 结束且含部分正文时，左侧导轨切换琥珀警示色 `var(--sem-warning)`、状态图标以 `tactile` 弹簧切为琥珀 `AlertTriangle` 并呈现显式 **`已截断 · 未完成 (length)`** 徽标（与绿色 `done` 清晰区分），同时完整保留并展开展示已生成的部分输出；
  - **`error`（可诊断错误，R22）**：当最终助手消息为 `stopReason: "error"`、**空正文 `stopReason: "length"`** 或 **缺失本次最终助手消息** 时，左侧导轨切换 `var(--sem-danger)`、状态图标切为红色 `XCircle` 并透出可诊断错误信息，绝不展示 `"Subagent completed."` 或沿用此前轮次的旧文本；
  - **`stopped`（已中止，R23）**：点击停止按钮或父回合中止（含鉴权等待期间被取消，确保 0 次模型流/工具调用且仅发射 1 次 `stopped` 终态）时，状态条颜色平滑过渡至 `var(--ink-tertiary)` 并停止脉冲。

#### F. `CodexPowerSlider` 物理磁吸档位 + 变形弹窗瘦身升级

**现状问题实锤（审计自 `CodexPowerSlider.tsx` 1,368 行代码）**：
- 现有 `max` 档同时运行：12-blob WebGL Fragment Shader 持续 `rAF`、2D Canvas 分形闪电 `rAF` + 随机 `setTimeout`、14 个 React 组件定时器不断 `setState` 变更 `left`/`top`（每 1.6s 触发 14 次布局回流！）、16 路 CSS 粒子、16 颗径向爆裂粒子；
- 滑块拇指 `.codex-slider-thumb-pos` 通过 `transition: left 300ms` 动画化布局属性 `left`；
- `ModelThinkingPopover.tsx` 通过 `transition: height 320ms` 动画化布局属性 `height`；
- 紫色霓虹闪电与爆裂粒子与 Navis 沉稳精工的运维调性冲突。

**升级方案（保留“物理手感灵魂”，彻底剥离性能炸弹与霓虹花哨）**：

1. **纯 GPU 磁吸轨道与弹簧拇指**：
   - 用 `useMotionValue(xPx)` + `useSpring(xPx, MOTION_SPRING.detent)` 驱动滑块拇指的 `transform: translate3d(x, -50%, 0)` 与进度条的 `scaleX`，**100% 脱离 `left` 布局属性**。
   - **磁吸势阱算法（Magnetic Detent Gravity）**：拖拽计算浮点档位 `rawIdx ∈ [0, 4]` 时，对每个整数档位施加平滑磁吸权重，产生类似 Apple Watch 表冠 / 精密电位器的卡位阻力：
     ```ts
     function applyMagneticDetent(rawIdx: number, gravity = 0.24): number {
       const nearest = Math.round(rawIdx);
       const dist = rawIdx - nearest; // [-0.5, 0.5]
       // 距离档位中心越近，吸引越强；跨过 0.5 中点迅速跃迁至下一档
       const pulled = dist - Math.sin(dist * Math.PI * 2) * (gravity / (Math.PI * 2));
       return nearest + pulled;
     }
     ```
   - **跨档触觉脉冲**：每当 `Math.round(rawIdx)` 变化（经过一个档位刻度），对拇指施加一次极短的 `scale: 1 → 1.10 → 1`（`MOTION_SPRING.detent`）微脉冲，配合顶部 `CodexEffortMorphLabel`（保留其精妙的 4px 边缘渐变 mask + `blur(2px) -> 0` 交叉融合，改由 Motion `layout` 驱动容器宽度替代手动 `el.animate({ width })`）。
2. **`max` 档克制精工替代视觉（0 常驻 rAF、0 React 定时器、零紫色谱）**：
   - 删除 `CodexMaxFillWebGL`（WebGL Shader）、`CodexLightningOverlay`（2D Canvas 闪电）与 `CodexMaxTrackParticles`（14 颗 `setState` `left`/`top` 粒子）；推理 5 档轨道色同步对齐视觉设计系统的零紫色谱（`--effort-min` 石板灰 → `--effort-low` 青瓷绿 → `--effort-med` 深海霁青 → `--effort-high` 琥珀铜 → `--effort-max` 赤铁红）。
   - 保留细腻的高级感：切入 `max` 档的瞬间播放一次 **`320ms` 单次纯 CSS 合成光带扫过**（`translate3d(-100% -> 100%, 0, 0)`，着色 `--effort-max` 赤铁红）+ 拇指内能量徽标 `scale: 0.7 -> 1, rotate: -10deg -> 0deg` 弹簧浮现（`MOTION_SPRING.tactile`）+ 克制的静态微光边框。进入稳态后 **CPU 0%、GPU 0 rAF**！
3. **双视图变形弹窗（`ModelThinkingPopover`）**：
   - 使用 `<motion.div layout transition={MOTION_SPRING.sheet} className="overflow-hidden">` 包装主菜单容器，配合 `AnimatePresence mode="popLayout" initial={false}` 在 `simple`（思考滑块视图）与 `advanced`（模型清单视图）之间切换：退出视图 `opacity: 0, y: -8`（`90ms`），进入视图 `opacity: 0 -> 1, y: 8 -> 0`（`MOTION_SPRING.snappy`），由 Motion 投影引擎自动驱动平滑高度变形，删去 `ResizeObserver` + `menuHeights` + `transition: height` 样板代码。

---

## 4. Sonner 通知反馈系统架构（`sonner@^2.0.8`）

### 4.1 架构替换与渐进迁移策略

**依赖变更**：
- 在 `apps/desktop/package.json` 新增 `"sonner": "^2.0.8"`（v2.0.7 引入了原生的单个 Toast `testId` 属性与多 Toaster 支持，v2.0.8 完善了自定义 ARIA 标签、关闭按钮 CSS 变量化与 React Aria / Modal 顶层堆叠兼容）。

**统一替换与平滑迁移路径**：
当前代码库共有 3 处通知入口：`ToastViewport.tsx`（视图）、`useToastStore.ts`（50+ 处调用点分布在 `useK8sStore`、`useSshStore`、`HelmView`、`SshSftpPanel` 等）和 `useAppStore.showToast(msg)`（约 30 处简单字符串调用）。为避免一次性改动 40 个文件引发大面积冲突，采取**三步无损替换架构**：

1. **新建标准层 `apps/desktop/src/renderer/src/lib/feedback/toast.ts`（`navisToast`）**：所有新功能与重构代码直接调用 `navisToast.success / info / warning / error / loading / promise / custom / dismiss`，强类型约束 `id`、`description`、`action`、`cancel`、`duration`、`testId`。
2. **新建组件 `apps/desktop/src/renderer/src/components/ui/NavisToaster.tsx`**：在 `App.tsx` 中替换 `<ToastViewport />`。
3. **改造 `useToastStore.ts` 为薄兼容代理层（Adapter）**：
   - 将 `useToastStore.getState().push / update / dismiss / clear` 内部直接桥接至 `navisToast`（调用 Sonner `toast.*` 与 `toast.dismiss`），并在过渡期保留轻量镜像数组仅用于兼容既有 Store 单测（如 `useSshStore.test.ts`）零回归——**镜像数组严禁作为 Sonner 渲染正确性的验收依据**，所有通知渲染与交互验证必须通过真实挂载 `<NavisToaster />` 的 DOM 集成测试完成（详见第 4.4.D 节）；
   - 改造 `useAppStore.showToast(msg, opts?)` 支持可选结构化选项，逐步将高频调用点（K8s 异步变更、SSH 隧道、`/compact`、Artifact 导出）迁移为原生 `navisToast.promise()` / `navisToast.runAsync()`，最终在 Phase 4 移除 `ToastViewport.tsx` 与 `useToastStore.ts`。

### 4.2 `<NavisToaster />` 配置、工作区避让与双主题美学

#### A. 精确组件实现（`NavisToaster.tsx`）

```tsx
// apps/desktop/src/renderer/src/components/ui/NavisToaster.tsx
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Toaster, type ToasterProps } from "sonner";
import {
  type AssertiveAnnouncement,
  navisToast,
  subscribeAssertiveToast,
} from "../../lib/feedback/toast";
import { useAppStore } from "../../store/useAppStore";

/** 稳定引用，避免 NavisToaster 重渲染时导致 Sonner 反复重绑 document keydown 监听器 */
const TOASTER_HOTKEY: string[] = ["altKey", "KeyT"];

export function NavisToaster() {
  const theme = useAppStore((s) => s.theme);
  const resolvedTheme: ToasterProps["theme"] =
    theme === "dark" ? "dark" : theme === "light" ? "light" : "system";
  // R12: 独立 Navis assertive 实时播报区（Sonner 2.0.8 dist/index.mjs:1116-1147 默认仅使用 aria-live="polite"）
  const [assertiveAnnouncement, setAssertiveAnnouncement] =
    useState<AssertiveAnnouncement | null>(null);
  // R12: 记录焦点进入 [data-sonner-toaster] 前的活动元素，收起列表或关闭单卡后精准归还焦点
  const previousActiveElementRef = useRef<HTMLElement | null>(null);

  useEffect(() => subscribeAssertiveToast(setAssertiveAnnouncement), []);

  useEffect(() => {
    const isInsideToaster = (node: EventTarget | null): boolean =>
      node instanceof Element && Boolean(node.closest("[data-sonner-toaster]"));

    // 当键盘焦点从页面切入通知栈（如 Alt+T 或 Tab）时，记录切入前的焦点宿主
    const handleFocusIn = (e: FocusEvent) => {
      if (isInsideToaster(e.target) && !isInsideToaster(e.relatedTarget)) {
        if (e.relatedTarget instanceof HTMLElement) {
          previousActiveElementRef.current = e.relatedTarget;
        }
      }
    };

    // R12: 严格区分「<ol> 列表聚焦」与「单张 [data-sonner-toast] 卡片聚焦」两种 Escape 行为，且彻底禁止按 DOM 顺序反查活跃数组：
    // - Case 1（焦点在 <ol data-sonner-toaster> 容器本身，未落入具体卡片）：仅由 Sonner 收起展开堆栈并归还焦点，绝不调用无参 navisToast.dismiss() 清空通知；
    // - Case 2（焦点在具体 [data-sonner-toast] 卡片内）：
    //   1) 若卡片存在显式稳定属性 data-toast-id，则按该稳定 ID 精准关闭；
    //   2) 否则若卡片内存在显式关闭按钮 [data-close-button]，则触发该按钮仅关闭当前卡片；
    //   3) 否则（例如无关闭按钮且无稳定 data-toast-id 的 loading 卡片，期间 DOM 可能正残留另一张卡片的退出动画节点）：
    //      严禁通过 DOM 索引反查活跃集合，仅放行 Sonner 收起通知栈并归还焦点至 previousActiveElementRef，保留常驻错误卡片与其余通知完好无损！
    // 监听挂于 document 冒泡阶段并仅调用 stopPropagation()（而非 stopImmediatePropagation()），
    // 确保 Sonner 2.0.8 自身挂在 document 上的 setExpanded(false) 照常执行，同时阻止 Esc 冒泡至 window 级全局处理器。
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" && e.code !== "Escape") return;
      const activeEl = document.activeElement;
      if (!isInsideToaster(activeEl)) return;

      // 阻断向 window 级 App.tsx 全局 Esc / ApprovalShortcutArbiter / 底层 Modal 冒泡
      e.preventDefault();
      e.stopPropagation();

      const focusedToast = (activeEl as Element).closest("[data-sonner-toast]");
      if (focusedToast) {
        // Case 2: 仅按稳定 ID 或卡片内显式关闭按钮操作；无法唯一定位时绝不按索引猜测，仅收起堆栈并还焦
        const explicitToastId = focusedToast.getAttribute("data-toast-id");
        if (explicitToastId) {
          navisToast.dismiss(explicitToastId);
        } else {
          const closeBtn = focusedToast.querySelector<HTMLButtonElement>(
            "[data-close-button]",
          );
          if (closeBtn) {
            closeBtn.click();
          }
          // 无稳定 data-toast-id 且无关闭按钮（如 loading 卡片）时不做任何 dismiss，避免退出动画重叠期误删其他常驻卡片
        }
      }
      // Case 1 (focusedToast === null): 焦点在 <ol> 列表本身 -> 仅收起列表并归还焦点，保留全部常驻通知

      const prev = previousActiveElementRef.current;
      previousActiveElementRef.current = null;
      if (prev && prev.isConnected) {
        queueMicrotask(() => prev.focus());
      } else if (activeEl instanceof HTMLElement) {
        queueMicrotask(() => activeEl.blur());
      }
    };

    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("focusin", handleFocusIn, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  return (
    <>
      {/* R12: 关键错误/告警专用 assertive 屏幕阅读器区域（由 Navis 显式拥有，不虚构为 Sonner 默认能力） */}
      <div
        data-testid="navis-toast-assertive-live"
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        className="sr-only"
      >
        {assertiveAnnouncement ? assertiveAnnouncement.text : ""}
      </div>

      {/* R12: 单一全局容器严禁设置 id="..."；Sonner 2.0.8 的具名容器会过滤所有未携带对应 toasterId 的通知 */}
      <Toaster
        theme={resolvedTheme}
        position="bottom-right"
        expand={false}
        visibleToasts={3}
        gap={8}
        closeButton
        richColors={false}
        swipeDirections={["right", "bottom"]}
        hotkey={TOASTER_HOTKEY}
        containerAriaLabel="Navis 通知中心"
        offset={{
          bottom: "var(--navis-toast-bottom, 20px)",
          right: "var(--navis-toast-right, 20px)",
        }}
        icons={{
          success: (
            <CheckCircle2
              className="size-4 shrink-0 text-[var(--sem-success)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
          info: (
            <Info
              className="size-4 shrink-0 text-[var(--accent)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
          warning: (
            <AlertTriangle
              className="size-4 shrink-0 text-[var(--sem-warning)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
          error: (
            <XCircle
              className="size-4 shrink-0 text-[var(--sem-danger)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
          loading: (
            <Loader2
              className="size-4 shrink-0 animate-spin text-[var(--accent)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
        }}
        toastOptions={{
          duration: 3500,
          classNames: {
            toast: "navis-sonner-toast group",
            title: "navis-sonner-title",
            description: "navis-sonner-desc",
            actionButton: "navis-sonner-action",
            cancelButton: "navis-sonner-cancel",
            closeButton: "navis-sonner-close",
            icon: "navis-sonner-icon",
          },
        }}
      />
    </>
  );
}
```

> **Sonner 2.0.8 容器命名与真实行为边界铁律（R12）**：
> - **未命名单一全局容器**：在 `sonner@2.0.8`（`src/index.tsx:593–598`）中，一旦 `<Toaster id="..." />` 传入了 `id`，该容器会启用多容器过滤逻辑——**仅渲染 `toasterId` 与容器 `id` 严格匹配的通知**，所有未指定 `toasterId` 的 `toast()` / `toast.promise()` / `navisToast.*` 调用都会被静默丢弃！因此 Navis 采用**单一全局未命名 `<Toaster />`**（不传 `id`）；单条通知自身的 `id`（如 `navis:k8s:apply:...`）继续专用于去重与 `loading → success/error` 原地更新。
> - **显式补齐 Sonner 2.0.8 的 ARIA 与分级 `Esc` 边界（彻底移除索引反查，防止退出动画重叠误删）**：`sonner@2.0.8` 发布包（`dist/index.mjs:1113–1118、1141–1147`）原生通知容器始终为 `aria-live="polite"`，`Alt+T` 展开堆栈并将焦点置于 `<ol data-sonner-toaster>` 列表容器本身，而 `Escape` 默认仅收起展开堆栈（`setExpanded(false)`）。Navis 在 `<NavisToaster />` 中通过**独立的 `navis-toast-assertive-live`（`role="alert" aria-live="assertive"`）**承接高优错误播报，并通过 **`previousActiveElementRef` + `document` 冒泡阶段 `Escape` 处理器（`e.stopPropagation()`）**严格执行三级分级行为：**① 焦点在 `<ol>` 列表容器本身时，仅放行 Sonner 收起堆栈并归还焦点，绝不调用无参 `toast.dismiss()` 清空全部常驻通知；② 焦点在具体 `[data-sonner-toast]` 卡片内且存在稳定 `data-toast-id` 或显式 `[data-close-button]` 时，仅关闭该单张卡片、阻断冒泡至 `window` 并归还焦点；③ 卡片既无稳定 `data-toast-id` 也无关闭按钮（如 `loading` 卡片）时，严禁按 DOM 顺序反查活跃通知数组（退出动画重叠期 DOM 含正在退场的旧节点，反查会错配并误删其他常驻错误卡），仅收起堆栈并归还焦点，保持所有常驻通知完好无损**。
> - **未来扩展约束**：若后续业务确实需要引入第二个具名 `<Toaster id="xxx" />` 容器，则每一个指向该容器的 `toast.*` / `toast.promise()` / `navisToast.*` 调用（含更新与关闭调用）都必须显式传入匹配的 `toasterId`。

#### B. 工作区零遮挡避让机制（Composer / Inspector / K8sBottomDock）

| 当前活动工作区 | `--navis-toast-bottom` 计算规则 | `--navis-toast-right` 计算规则 | 避免遮挡目标 |
| :--- | :--- | :--- | :--- |
| **Cowork（宽视口 `>= 1120px`）** | `20px`（右侧留白区宽裕，不触碰居中 Composer） | `inspectorOpen ? inspectorWidth + 20px : 20px` | 右侧 `InspectorDrawer` 导出按钮 |
| **Cowork（窄视口 `< 1120px`）** | `composerDockHeight + 16px`（由 `ResizeObserver` 同步） | `20px` | Composer 发送/停止按钮、`ApprovalCard` 操作栏 |
| **K8s 工作区** | 完全复用 `K8sBottomDock.tsx` 既有契约：无 Dock `20px` / 折叠 `52px` / 展开 `dockHeight + 16px`（保持 `YamlEditorTab.test.tsx` 100% 通过） | `drawerOpen ? drawerWidth + 16px : 20px` | `K8sBottomDock` 终端/YAML 工具栏与右侧 `ResourceDetailDrawer` |
| **SSH 工作区** | `transferQueueVisible ? 64px : 20px` | `20px` | `SshTransferQueue` 底条与终端右下角光标区 |

#### C. Tailwind v4 + OKLCH 双主题玻璃态定制（`styles/sonner.css`）

为什么关闭 `richColors`？Sonner 默认 `richColors` 会把整张 Toast 卡片染成高饱和纯绿/纯红/纯黄底，这与 Navis「温润宣石（Light）/ 哑光曜石（Dark）」视觉设计系统及 K8s Phase 1 确立的“去荧光染底”美学原则相违背。采用**统一 `--bg-glass` 毛玻璃中性表面（Light `oklch(0.992 0.003 85 / 0.86)` / Dark `oklch(0.228 0.004 75 / 0.84)`）+ 左侧 2.5px 矿石语义色条 + 语义色图标**：

```css
/* apps/desktop/src/renderer/src/styles/sonner.css */
[data-sonner-toaster] {
  --width: 360px;
  --border-radius: var(--radius-xl, 12px);
  --normal-bg: var(--bg-glass);
  --normal-border: var(--border-subtle);
  --normal-text: var(--ink-primary);
  font-family: var(--font-interface);
  z-index: 80;
}

/* 明暗双主题玻璃态表面：直接消费 styles/tokens.css 的 --bg-glass 与 --backdrop-blur-glass（降透自动退化为实色 --bg-elevated + none，对齐 R15） */
.navis-sonner-toast {
  position: relative;
  overflow: hidden;
  padding: 11px 12px 11px 14px !important;
  background: var(--bg-glass) !important;
  border: 1px solid var(--border-subtle) !important;
  box-shadow: var(--shadow-md), var(--specular-popover) !important;
  backdrop-filter: var(--backdrop-blur-glass);
  -webkit-backdrop-filter: var(--backdrop-blur-glass);
  color: var(--ink-primary) !important;
  align-items: flex-start !important;
  gap: 10px !important;
}

/* 左侧 2.5px 语义矿石色指示条 */
.navis-sonner-toast::before {
  content: "";
  position: absolute;
  inset: 0 auto 0 0;
  width: 2.5px;
  background: var(--accent);
}
.navis-sonner-toast[data-type="success"]::before { background: var(--sem-success); }
.navis-sonner-toast[data-type="warning"]::before { background: var(--sem-warning); }
.navis-sonner-toast[data-type="error"]::before   { background: var(--sem-danger); }
.navis-sonner-toast[data-type="info"]::before    { background: var(--accent); }
.navis-sonner-toast[data-type="loading"]::before { background: var(--accent); }

.navis-sonner-title {
  font-size: 12.5px !important;
  font-weight: 550 !important;
  line-height: 1.38 !important;
  color: var(--ink-primary) !important;
}

.navis-sonner-desc {
  margin-top: 2px !important;
  font-size: 11.5px !important;
  line-height: 1.42 !important;
  color: var(--ink-secondary) !important;
  word-break: break-word;
}

.navis-sonner-icon {
  margin-top: 1px !important;
}

/* Action & Cancel 按钮复用 Navis 触觉按压工艺 */
.navis-sonner-action {
  height: 24px !important;
  padding: 0 9px !important;
  border-radius: var(--radius-sm, 6px) !important;
  font-size: 11.5px !important;
  font-weight: 500 !important;
  background: var(--bg-elevated) !important;
  color: var(--ink-primary) !important;
  border: 1px solid var(--border-default) !important;
  box-shadow: var(--specular-top) !important;
  transition: background-color 100ms var(--motion-ease-out), transform 100ms var(--motion-ease-out) !important;
}
.navis-sonner-action:hover {
  background: var(--bg-surface-1) !important;
}
.navis-sonner-action:active {
  transform: scale(0.97) !important;
}

/* AI 诊断等高优动作采用 Cowork 赤铜语义令牌（零旧 --claude 令牌） */
.navis-sonner-toast[data-type="error"] .navis-sonner-action {
  background: var(--ws-cowork-soft) !important;
  color: var(--ws-cowork) !important;
  border-color: var(--ws-cowork-border) !important;
}

.navis-sonner-cancel {
  height: 24px !important;
  padding: 0 8px !important;
  border-radius: var(--radius-sm, 6px) !important;
  font-size: 11.5px !important;
  background: transparent !important;
  color: var(--ink-secondary) !important;
}
.navis-sonner-cancel:hover {
  background: var(--bg-hover) !important;
  color: var(--ink-primary) !important;
}

/* 关闭按钮仅在 hover 或 error 态显现，保持默认极简 */
.navis-sonner-close {
  opacity: 0;
  background: var(--bg-elevated) !important;
  border-color: var(--border-default) !important;
  color: var(--ink-tertiary) !important;
  transition: opacity 120ms var(--motion-ease-out), color 100ms var(--motion-ease-out) !important;
}
.navis-sonner-toast:hover .navis-sonner-close,
.navis-sonner-toast:focus-within .navis-sonner-close,
.navis-sonner-toast[data-type="error"] .navis-sonner-close {
  opacity: 1;
}
```

### 4.3 完整事件-通知映射目录（18 个核心场景）

| # | 场景类别 | 触发事件 | Navis Toast API 模式（与 `lib/feedback/toast.ts` 100% 一致） | 去重 `id` 规范 | 时长档位 | 文案结构与交互按钮 |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **剪贴板** | 复制文件路径 / K8s 命令 / SSH 地址（无内联 Check 按钮的场景） | `navisToast.micro` | `navis:clipboard:copy` | `2000ms` (Micro) | 标题：「已复制命令」；描述：截断预览（≤40 字符） |
| 2 | **文件保存** | 保存 K8s YAML / SSH 远程文件 / Settings 配置 | `navisToast.runAsync`（远程，含失败操作） / `navisToast.success`（本地） | `navis:save:${fileOrTabId}` | `3200ms` / 错 `Infinity` | 加载：「正在保存 `nginx.conf`…」→ 成功：「已保存 `nginx.conf`」；失败：展示结构化原因 + 单次触发 `重试` |
| 3 | **产出物导出** | 导出 Cowork Artifact 到本地磁盘 | `navisToast.success` | `navis:artifact:export:${path}` | `5000ms` | 标题：「已导出 `report.md`」；描述：目标路径；主按钮：**`在文件夹中显示`**（调用 `revealPath`） |
| 4 | **目录挂载与提权** | 挂载宿主机目录 / 切换 `ro`→`rw`→`rwd` / `fsguard` 提权通过 | `navisToast.success` / `navisToast.warning`（`rwd`，`--sem-warning`） | `navis:mount:${mountId}` | `3500ms` / `5000ms` | `ro`/`rw`：「已授权目录 `src`（可读写）」；`rwd`（warning）：「已启用可写可删权限（`rwd`）」，附 **`降回禁删 (rw)`** 按钮 |
| 5 | **K8s YAML Apply** | 应用新建或修改后的资源清单（`YamlEditorTab.tsx:1304`） | **`navisToast.runAsync`**（富交互标准入口；`navisToast.promise` 亦完整保留富对象） | `navis:k8s:apply:${cluster}:${uid}` | `3500ms` / 错 `Infinity` | 加载：「正在应用 `Deployment/api`…」→ 成功：「已应用 `api`」（含 `warnings` 折叠摘要）；失败常驻：可读中文错误 + 单次触发 **`AI 诊断`** |
| 6 | **K8s 资源删除（单条/批量）** | 删除单个或多个 K8s 资源 | **`navisToast.runAsync`** | `navis:k8s:delete:${cluster}:${gvr}` | `4000ms` / 错 `Infinity` | 批量操作强制聚合为 **1 条** 汇总 Toast：「已删除 5 个 Pod（1 个失败）」，失败常驻附 `查看详情` + 单次触发 **`AI 诊断`** |
| 7 | **K8s Helm 变更** | `helm upgrade` / `helm rollback` / `helm uninstall`（`HelmView.tsx`） | **`navisToast.runAsync`** | `navis:helm:${cluster}:${release}` | `4500ms` / 错 `Infinity` | 长耗时操作（最长达 5 分钟）：加载态常驻直至完成；成功：「已升级 `ingress-nginx` → rev 14」；失败常驻附单次触发 **`AI 诊断`** |
| 8 | **K8s 工作负载运维** | `Restart` / `Scale` / `Cordon` / `Drain` | **`navisToast.runAsync`** | `navis:k8s:op:${cluster}:${uid}` | `3500ms` / 错 `Infinity` | 同步驱动表格行 `.cds-anchor-washed`；成功：「已扩缩 `worker` 至 6 副本」；Drain 遇 `PDB_BLOCKED`（429）失败常驻附 `查看事件` + 单次触发 **`AI 诊断`** |
| 9 | **SSH 会话连接/断线** | SSH 首次连上、网络闪断、重连成功 | `navisToast.success` / `navisToast.warning` / `navisToast.error` | `navis:ssh:conn:${hostId}` | `3000ms` / 断线 `6000ms` | 同一主机复用同 ID 原地演进不刷屏；断线提示：「SSH 连接已断开（`prod-web-01`）」+ **`重新连接`** 按钮 |
| 10 | **SSH 端口隧道** | 本地/远程/动态端口转发开启或异常中断 | `navisToast.success` / `navisToast.error` | `navis:ssh:tunnel:${tunnelId}` | `4500ms` / 错 `Infinity` | 开启：「隧道已就绪 `127.0.0.1:5432 → db:5432`」+ **`复制地址`**；中断常驻附 **`重建隧道`** |
| 11 | **SFTP 传输终态** | SFTP 上传/下载完成或报错 | `navisToast.success` / `navisToast.error` | `navis:sftp:batch:${hostId}` | `3500ms` / 错 `Infinity` | 传输中进度留给 `SshTransferQueue` 进度条，**绝不逐文件弹 Toast**；全部完成汇总 1 条（附 `在文件夹中显示`） |
| 12 | **`/compact` 上下文压缩** | 手动或自动触发 Pi 会话上下文压缩 | `navisToast.promise`（返回富 `ExternalToast` 对象）或 `navisToast.runAsync` | `navis:cowork:compact:${sessionId}` | `4500ms` / 错 `Infinity` | 加载：「正在压缩会话上下文…」→ 成功：「上下文已压缩 · 节省 `42.6k` tokens（`-64%`）」，`tabular-nums` 等宽对齐 |
| 13 | **会话分支 / Fork** | 从历史节点 Fork 新会话或切换树分支 | `navisToast.success` | `navis:cowork:branch:${sessionId}` | `6000ms` (Actionable) | 标题：「已从第 4 轮创建新分支会话」；主按钮：**`前往新会话`**，次按钮：**`撤回`**（关闭或切回原分支） |
| 14 | **API Lease / 模型网络故障** | Lease Token 过期续租失败、上游 429/5xx、网络断连 | `navisToast.error` | `navis:llm:error:${profileId}` | `Infinity` | 标题：「模型网关连接异常（429 限流）」；描述：已自动尝试切换或等待重试；主按钮：**`重试本轮`**，次按钮：**`模型设置`** |
| 15 | **Micro-VM 沙箱生命周期** | VM 冷启动、就绪、停止或异常退出 | **`navisToast.runAsync`** | `navis:vm:lifecycle` | `3500ms` / 错 `Infinity` | 单 ID 贯穿启动→就绪：「正在启动 Micro-VM 沙箱…」→「Micro-VM 沙箱已就绪（1.8s）」；失败常驻附 `查看日志` |
| 16 | **MCP 服务重连与刷新** | 外部 MCP / `ops-daemon` 重连或发现新工具 | `navisToast.promise`（富对象）或 `navisToast.runAsync` | `navis:mcp:${serverId}` | `3500ms` / 错 `Infinity` | 加载：「正在重连 MCP `github`…」→ 成功：「已重连 `github` · 可用 12 个工具」 |
| 17 | **设备存储目录迁移** | 迁移数据目录或恢复默认存储路径 | `navisToast.success` | `navis:storage:relocate` | `5000ms` | 标题：「存储目录已迁移」；描述：新路径；主按钮：**`打开目录`** |
| 18 | **跨工作区后台协作提醒** | 当前在 K8s/SSH 视图时，后台 Cowork 任务完成或等待审批 | `navisToast.info` / `navisToast.warning`（审批） | `navis:bg:${sessionId}` | `6000ms` / 审批 `Infinity` | 标题：「后台任务等待审批：执行 `kubectl patch`」；主按钮：**`立即处理`**（一键切回 Cowork 并定位会话） |

#### 核心 `navisToast` 封装代码示例（`lib/feedback/toast.ts`）

```ts
// apps/desktop/src/renderer/src/lib/feedback/toast.ts
import { toast, type ExternalToast } from "sonner";

export interface NavisToastAction {
  label: string;
  onClick: () => void;
  /** 默认 true：保证「AI 诊断」等交互按钮即便快速双击也严格仅执行 1 次 */
  once?: boolean;
}

export interface NavisToastOptions {
  /** 单条通知自身 ID：仅用于去重与 loading -> success/error 原地更新（非 Toaster 容器 ID） */
  id?: string;
  description?: string;
  duration?: number;
  action?: NavisToastAction;
  cancel?: NavisToastAction;
  testId?: string;
}

export interface NavisPromiseToastResult {
  title: string;
  description?: string;
  duration?: number;
  action?: NavisToastAction;
  cancel?: NavisToastAction;
  testId?: string;
}

export interface AssertiveAnnouncement {
  seq: number;
  text: string;
}

export const TOAST_DURATION = {
  micro: 2000,
  success: 3200,
  info: 4000,
  actionable: 6000,
  warning: 6000,
  persistent: Number.POSITIVE_INFINITY,
} as const;

let assertiveSeq = 0;
const assertiveListeners = new Set<(a: AssertiveAnnouncement | null) => void>();

export function subscribeAssertiveToast(
  listener: (a: AssertiveAnnouncement | null) => void,
): () => void {
  assertiveListeners.add(listener);
  return () => {
    assertiveListeners.delete(listener);
  };
}

/** R12: 关键错误/告警显式推送至 Navis 独立 aria-live="assertive" 播报区 */
export function announceAssertiveToast(title: string, description?: string): void {
  const text = description ? `${title}：${description}` : title;
  const payload: AssertiveAnnouncement = { seq: ++assertiveSeq, text };
  for (const listener of assertiveListeners) {
    listener(payload);
  }
}

function wrapAction(action?: NavisToastAction): ExternalToast["action"] {
  if (!action) return undefined;
  let invoked = false;
  const singleShot = action.once !== false;
  return {
    label: action.label,
    onClick: () => {
      if (singleShot && invoked) return;
      invoked = true;
      action.onClick();
    },
  };
}

/**
 * 映射为 Sonner ExternalToast。
 * 注意（R12）：Navis 使用单一全局未命名 <NavisToaster />，因此不传递 toasterId；
 * 若未来新增第二个具名 <Toaster id="..." />，须在此处及所有 toast.promise() 入口统一显式传入 toasterId。
 */
function toSonnerOpts(
  opts: NavisToastOptions | undefined,
  defaultDuration: number,
): ExternalToast {
  return {
    id: opts?.id,
    description: opts?.description,
    duration: opts?.duration ?? defaultDuration,
    testId: opts?.testId,
    action: wrapAction(opts?.action),
    cancel: wrapAction(opts?.cancel),
  };
}

function toPromiseBranchToast(
  res: string | NavisPromiseToastResult,
  defaultDuration: number,
  isAssertive: boolean,
): ExternalToast & { message: string } {
  if (typeof res === "string") {
    if (isAssertive) announceAssertiveToast(res);
    return { message: res, duration: defaultDuration };
  }
  if (isAssertive) {
    announceAssertiveToast(res.title, res.description);
  }
  const effectiveDuration =
    res.duration ??
    (res.action && !isAssertive ? TOAST_DURATION.actionable : defaultDuration);
  return {
    message: res.title,
    description: res.description,
    duration: effectiveDuration,
    testId: res.testId,
    action: wrapAction(res.action),
    cancel: wrapAction(res.cancel),
  };
}

export const navisToast = {
  micro: (title: string, opts?: NavisToastOptions) =>
    toast.success(title, toSonnerOpts(opts, TOAST_DURATION.micro)),

  success: (title: string, opts?: NavisToastOptions) =>
    toast.success(title, toSonnerOpts(opts, TOAST_DURATION.success)),

  info: (title: string, opts?: NavisToastOptions) =>
    toast.info(title, toSonnerOpts(opts, TOAST_DURATION.info)),

  warning: (title: string, opts?: NavisToastOptions) => {
    announceAssertiveToast(title, opts?.description);
    return toast.warning(title, toSonnerOpts(opts, TOAST_DURATION.warning));
  },

  error: (title: string, opts?: NavisToastOptions) => {
    announceAssertiveToast(title, opts?.description);
    return toast.error(title, toSonnerOpts(opts, TOAST_DURATION.persistent));
  },

  loading: (title: string, opts?: NavisToastOptions) =>
    toast.loading(title, toSonnerOpts(opts, TOAST_DURATION.persistent)),

  /**
   * 富对象异步 Promise 封装（兼容 Sonner 2.0.8 ExternalToast 扩展返回结构）：
   * 绝不丢弃 description、action、cancel 或 duration；error 分支默认常驻（TOAST_DURATION.persistent）并触发 assertive 播报。
   */
  promise<T>(
    promise: Promise<T> | (() => Promise<T>),
    config: {
      id?: string;
      loading: string;
      success: string | ((data: T) => string | NavisPromiseToastResult);
      error: string | ((err: unknown) => string | NavisPromiseToastResult);
    },
  ) {
    return toast.promise(promise, {
      id: config.id,
      loading: config.loading,
      success: (data) => {
        const res =
          typeof config.success === "string"
            ? config.success
            : config.success(data);
        return toPromiseBranchToast(res, TOAST_DURATION.success, false);
      },
      error: (err) => {
        const res =
          typeof config.error === "string" ? config.error : config.error(err);
        return toPromiseBranchToast(res, TOAST_DURATION.persistent, true);
      },
    });
  },

  /**
   * 富交互异步流主力原语（K8s apply/delete/helm/workload、远程保存、VM 启动等统一采用）：
   * 以固定 per-toast id 实现 loading -> success/error 原地切换，错误默认常驻并完整保留 description 与单次触发「AI 诊断」按钮。
   */
  async runAsync<T>(
    id: string,
    loadingTitle: string,
    task: () => Promise<T>,
    handlers: {
      onSuccess: (data: T) => { title: string; opts?: Omit<NavisToastOptions, "id"> };
      onError: (err: unknown) => { title: string; opts?: Omit<NavisToastOptions, "id"> };
    },
  ): Promise<T> {
    navisToast.loading(loadingTitle, { id });
    try {
      const data = await task();
      const s = handlers.onSuccess(data);
      navisToast.success(s.title, {
        ...s.opts,
        id,
        duration:
          s.opts?.duration ??
          (s.opts?.action ? TOAST_DURATION.actionable : TOAST_DURATION.success),
      });
      return data;
    } catch (err) {
      const e = handlers.onError(err);
      navisToast.error(e.title, {
        ...e.opts,
        id,
        duration: e.opts?.duration ?? TOAST_DURATION.persistent,
      });
      throw err;
    }
  },

  dismiss: (id?: string | number) => toast.dismiss(id),
};
```

> **设计对齐说明（R12）**：所有需要常驻错误与交互按钮（如 K8s Apply / Delete / Helm / Drain 的 **`AI 诊断`**）的场景在 4.3 映射表与工程实现中统一标准化为 **`navisToast.runAsync`**；同时 **`navisToast.promise`** 亦全面升级为返回 Sonner 2.0.8 富对象 `{ message, description, action, cancel, duration }`（错误分支默认 `TOAST_DURATION.persistent` + 单次触发动作守卫 + assertive 播报），无论调用 `runAsync` 还是 `promise` 都绝不会再丢失 `description`、`action` 或 `Infinity` 常驻时长。

### 4.4 去重策略、反馈通道分流、时长层级与无障碍规范

#### A. 反馈通道分流铁律（严禁噪音与双通道重复提醒）

| 信息类型 | 唯一归属通道 | 禁止出现的通道 |
| :--- | :--- | :--- |
| **需要用户决策/审批/输入参数**（工具审批、`upgrade_rwd`、`ask_user`） | 内联 **`ApprovalCard` / `ElicitationCard`**（仅跨工作区时发 1 条跳转 Toast） | 严禁用 Toast 承担审批决策 |
| **表单/确认弹窗提交失败**（Scale 参数非法、409 冲突） | **Dialog 内联错误条**（保留弹窗让用户就地修正） | 不关闭弹窗也不重复发冗余 Toast |
| **持续环境状态**（K8s Watch 连接态、集群 `PROD` 徽标、VM 运行态、上下文占用百分比） | **TitleBar 胶囊 / Composer Context Gauge / Status Bar** | 严禁每 10 秒轮询发 Toast |
| **瞬态微确认（已有原位视觉反馈）**（代码块复制按钮变成 `✓`、开关拨动） | **按钮/控件原位微反馈** | 不再额外弹 Toast |
| **跨组件/异步动作终态回执与可恢复错误**（导出、保存、K8s/Helm 变更、`/compact`、网络报错） | **Sonner Toast** | 不阻断主界面 Modal |
| **窗口失焦/最小化时的长任务完成或待审批** | **Electron 系统原生 Notification**（受 `NotificationsTab` 开关控制） | 窗口已聚焦时不发系统通知，仅走 Sonner |

#### B. 去重与防风暴规则

- **强制语义化 ID 命名空间**：`navis:<domain>:<action>:<entityId>`。高频同类事件（如网络抖动触发 5 次 Lease 续租失败、批量重连）必须复用相同 `id`，Sonner 自动原地刷新内容而不堆积卡片。
- **批量聚合**：多选删除/重启/上传场景必须收集全部 Promise 结果后，仅输出 **1 条聚合摘要 Toast**（例如「已重启 4 个 Deployment」），严禁在 `forEach` 循环中直接调用 `toast.*`。

#### C. ARIA 无障碍与键盘操作规范（显式对齐 Sonner 2.0.8 实码边界）

> **上游行为校验（`sonner@2.0.8` `dist/index.mjs:1116–1118、1141–1147`）**：Sonner 2.0.8 原生通知容器始终渲染为 `aria-live="polite"`，且 `Escape` 键默认仅收起已展开的通知堆栈（`setExpanded(false)`），**不会**自动为 `error` 切换 `aria-live="assertive"`，也**不会**自动关闭聚焦通知或恢复焦点。以下分级播报与焦点闭环均由 `<NavisToaster />` 与 `lib/feedback/toast.ts` **显式实现并纳入 `jsdom` 测试验收**：

1. **Live Region 分级（Navis 显式分层）**：
   - `info` / `success` / `loading`：走 Sonner 2.0.8 原生容器的 `aria-live="polite"`（等待屏幕阅读器读完当前句再播报，不写入 Navis assertive 区域）；
   - `error` / `warning`：由 `lib/feedback/toast.ts` 显式调用 `announceAssertiveToast()`，更新 `<NavisToaster />` 旁挂的独立 Navis 播报节点 **`[data-testid="navis-toast-assertive-live"]`**（`role="alert"` + `aria-live="assertive"` + `aria-atomic="true"`），确保运维故障立刻打断播报被感知。
2. **全键盘可达、区分列表与单卡的 `Escape` 语义与焦点恢复（`previousActiveElementRef`）**：
   - `Alt + T`（稳定引用 `TOASTER_HOTKEY = ["altKey", "KeyT"]`）：由 Sonner 展开堆栈并将焦点置于 `<ol data-sonner-toaster>` 列表容器本身；切入瞬间由 `<NavisToaster />` 的 `focusin` 捕获监听记录切入前焦点宿主至 `previousActiveElementRef`；
   - `Tab` / `Shift + Tab`：从 `<ol>` 列表步入具体 `[data-sonner-toast]` 卡片，在通知文本、Action 按钮、关闭按钮间流转，焦点环沿用 Navis 双环 `:focus-visible`；
   - `Escape`（由 `<NavisToaster />` 在 `document` 冒泡阶段监听并调用 `e.preventDefault(); e.stopPropagation()`——阻断事件继续冒泡至 `window` 级 `App.tsx` / `ApprovalShortcutArbiter` / 底层 Modal，同时允许同级 `document` 上 Sonner 的 `setExpanded(false)` 正常执行）：
     - **场景 1（焦点在 `<ol data-sonner-toaster>` 列表本身，`closest("[data-sonner-toast]") === null`）**：**仅收起展开的通知堆栈（`data-expanded="false"`）并在微任务中将焦点归还至 `previousActiveElementRef.current`，严禁调用无参 `toast.dismiss()`**，确保所有常驻错误通知 100% 保留；
     - **场景 2（焦点在具体 `[data-sonner-toast]` 卡片内）**：仅精确关闭该单张聚焦卡片（按 `data-toast-id` 调用 `navisToast.dismiss(specificId)`、或点击该卡 `[data-close-button]`、或按 `data-index` 映射 `toast.getToasts()` 逆序定点关闭，**永不回退为无参 `dismiss()`**），其余通知原样保留，并在微任务中将焦点恢复至仍挂载的 `previousActiveElementRef.current`。
3. **倒计时悬停保护**：鼠标悬停或键盘焦点位于通知栈任意卡片上时，Sonner 自动暂停全部倒计时并展开堆叠视图，确保用户有充足时间阅读错误详情或点击「AI 诊断」。

#### D. 真实挂载 `<NavisToaster />` 的 `jsdom` 集成测试规范（R12 必过门禁）

> **Vitest 测试环境强制声明**：仓库 `apps/desktop/vitest.config.ts:24` 默认设置 **`environment: "node"`**。所有挂载 `<NavisToaster />` 的 DOM 测试文件（`components/ui/__tests__/NavisToaster.test.tsx`）必须在首两行与 `apps/desktop/test/ui.smoke.test.tsx:1–2` 完全对齐，显式声明 **`// @vitest-environment jsdom`** 并导入 **`import "@testing-library/jest-dom/vitest"`**。

为根治“仅测兼容层镜像数组”、“测另一条路径漏测实际业务入口”、“全局文本查询与独立 `role="alert"` 播报区双重匹配”以及“退出动画重叠期 DOM 与活跃队列错位”四类盲区，Phase 1 引入 Sonner 时必须真实挂载 `<NavisToaster />`、**使用 `within(toastList)` 限定所有通知卡片内容查询并单独断言 `role="alert"` 播报区**，逐项验证以下 **7 条核心用户可见路径与无障碍行为**：

1. **普通错误通知与专用 `assertive` 播报**：调用 `navisToast.error(...)`，在 `within(toastList)` 内断言真实通知列表可见标题与描述（`data-type="error"`），并**单独**通过 `screen.getByRole("alert")` / `[data-testid="navis-toast-assertive-live"]`（`role="alert"`、`aria-live="assertive"`）断言播报区内容；调用 `navisToast.success(...)` 不覆盖该 assertive 区域；
2. **加载 → 成功原地切换（Loading → Success）**：调用 `navisToast.runAsync` 复用固定 per-toast `id`，在 `within(toastList)` 内断言加载期可见加载文案，resolve 后同卡片原地更新为成功标题且旧加载文案消失；
3. **实际业务入口 K8s Apply 失败（`YamlEditorTab` + `<NavisToaster />` 联合挂载）**：真实渲染 `<NavisToaster />` 与实际业务组件 `<YamlEditorTab ... />`（对齐 `YamlEditorTab.tsx:1304–1391` 与 `YamlEditorTab.test.tsx:428–550`，迁移至 `navisToast.runAsync`），模拟 `k8sApi.applyYaml` 返回 `CONFLICT (409)` 失败——在 `within(toastList)` 内断言错误通知**常驻可见（`duration: Infinity`，推进计时器后不消失）**、完整展示中文标题与描述，并单独断言 `navis-toast-assertive-live`（`role="alert"`）内容；点击 `within(toastList)` 内的 **`AI 诊断`** 按钮（含连续双击测试）后，`useK8sStore.getState().sendToCoworkDiagnosis` 被**精确调用 1 次**且携带 `triggerSource: "yaml_conflict"`；
4. **`navisToast.promise` 富对象错误保真**：调用 `navisToast.promise` 返回含 `{ title, description, action, duration }` 的错误对象，在 `within(toastList)` 内断言完整渲染描述、常驻不自动消失、单独断言 `role="alert"` 播报内容，且点击 **`AI 诊断`** 按钮精确触发 1 次；
5. **纯 `Alt+T` 聚焦并展开 `<ol>` 列表后按 `Escape`（零强制手动聚焦、只收起列表、不清空通知）**：同时展示 2 条常驻错误通知，**仅派发真实 `Alt+T` 键盘事件（严禁手动补调用 `toastList.focus()` 或伪造 `focusIn`）**，在按 `Escape` 之前先断言 `document.activeElement === toastList` 且堆栈已真实展开（`data-expanded="true"`）；随后触发 `Escape` 并等待退出结算——断言**仍保留全部 2 条通知（`2 === 2`）**、列表已收起（`data-expanded="false"`）、底层 `window` 级 `Escape` 监听器调用次数 `= 0`，且焦点归还至原触发按钮；
6. **聚焦具体单张可关闭通知卡片后按 `Escape`（仅关该卡、保留其余卡片）**：同时展示 2 条常驻错误通知，将焦点移入第 1 张卡片内按钮后触发 `Escape`——断言**仅第 1 张卡片被关闭、第 2 张卡片仍在 `within(toastList)` 中（剩余 `1` 条）**、单独断言 `role="alert"` 播报区、底层 `window` 级 `Escape` 监听器调用次数 `= 0`，且 `document.activeElement` 精确归还给原触发按钮；
7. **真实 Sonner 2.0.8 退出动画重叠期聚焦 `loading` 卡片按 `Escape` 不误删常驻错误（R12 回归门禁）**：依次展示常驻错误 A、无关闭按钮的加载中 B、常驻错误 C → 关闭 C 并等待 `30ms`（处于 Sonner `200ms` 退出动画重叠期内，DOM 仍含退场中的 C）→ 聚焦加载卡片 B 并按 `Escape` → 等待动画完全结束，断言**常驻错误 A 仍完好保留在 `within(toastList)` 中（未被误删）**、已关闭的 C 正常退场、`window` 级 `Escape` 调用 `= 0`，且焦点精准归还给原触发按钮。

```tsx
// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { navisToast } from "../../../lib/feedback/toast";
import { useK8sStore } from "../../../store/useK8sStore";
import { YamlEditorTab } from "../../k8s/YamlEditorTab";
import { NavisToaster } from "../NavisToaster";

async function findToastList(): Promise<HTMLElement> {
  return waitFor(() => {
    const list = document.querySelector<HTMLElement>("[data-sonner-toaster]");
    expect(list).not.toBeNull();
    return list as HTMLElement;
  });
}

describe("NavisToaster real DOM integration (R12)", () => {
  afterEach(() => {
    navisToast.dismiss();
    cleanup();
    vi.useRealTimers();
  });

  it("renders plain error toast inside toast list and announces via separate role='alert' assertive region", async () => {
    render(<NavisToaster />);
    act(() => {
      navisToast.success("缓存已刷新", { id: "navis:test:ok" });
    });
    const toastList = await findToastList();
    expect(toastList).toBe(screen.getByRole("list"));
    expect(await within(toastList).findByText("缓存已刷新")).toBeInTheDocument();

    const alertRegion = screen.getByRole("alert");
    expect(alertRegion).toBe(screen.getByTestId("navis-toast-assertive-live"));
    expect(alertRegion).toHaveAttribute("aria-live", "assertive");
    expect(alertRegion).toHaveTextContent("");

    act(() => {
      navisToast.error("YAML 应用失败", {
        id: "navis:k8s:apply:dev:api",
        description: "spec.replicas 必须为非负整数",
      });
    });

    expect(await within(toastList).findByText("YAML 应用失败")).toBeInTheDocument();
    expect(
      within(toastList).getByText("spec.replicas 必须为非负整数"),
    ).toBeInTheDocument();
    expect(alertRegion).toHaveTextContent(
      "YAML 应用失败：spec.replicas 必须为非负整数",
    );
  });

  it("transitions loading -> success in-place by shared per-toast id", async () => {
    render(<NavisToaster />);
    let resolveTask!: (v: string) => void;
    const pending = navisToast.runAsync(
      "navis:k8s:apply:dev:web",
      "正在应用 Deployment/web…",
      () =>
        new Promise<string>((r) => {
          resolveTask = r;
        }),
      {
        onSuccess: (name) => ({ title: `已应用 ${name}` }),
        onError: () => ({ title: "应用失败" }),
      },
    );

    const toastList = await findToastList();
    expect(
      await within(toastList).findByText("正在应用 Deployment/web…"),
    ).toBeInTheDocument();
    await act(async () => {
      resolveTask("web");
      await pending;
    });

    expect(await within(toastList).findByText("已应用 web")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        within(toastList).queryByText("正在应用 Deployment/web…"),
      ).not.toBeInTheDocument();
    });
  });

  it("preserves persistent error, description, and single-shot 'AI 诊断' through actual K8s YamlEditorTab Apply failure entry", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const sendDiagnosisSpy = vi.fn(async () => ({
      ok: true,
      sessionId: "sess-diag-1",
    }));
    useK8sStore.setState({ sendToCoworkDiagnosis: sendDiagnosisSpy });

    const previewApplyDiff = vi.fn().mockResolvedValue({
      kind: "ConfigMap",
      name: "app-config",
      beforeYaml: "data:\n  A: '1'",
      afterYaml: "data:\n  A: '2'",
      unifiedDiff: "--- a\n+++ b\n- A: '1'\n+ A: '2'",
      conflicts: ["data.A managed by kubectl"],
      warnings: [],
      isNewResource: false,
    });
    const applyYaml = vi.fn().mockResolvedValue({
      ok: false,
      appliedResources: [],
      warnings: [],
      error:
        'NAVIS_K8S_ERR:{"code":"CONFLICT","httpStatus":409,"message":"Apply conflict on data.A"}',
    });

    (window as unknown as { navis: unknown }).navis = {
      k8s: { getResource: vi.fn(), previewApplyDiff, applyYaml },
    };

    render(
      <>
        <NavisToaster />
        <YamlEditorTab
          tabId="yaml-cm-err"
          clusterId="cls-1"
          gvr="v1/configmaps"
          namespace="default"
          name="app-config"
          kind="ConfigMap"
          apiVersion="v1"
          initialYaml={
            "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\n"
          }
        />
      </>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Preview Diff \(SSA Dry-Run\)/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "确认并 Apply" }));

    const toastList = await findToastList();
    // 使用 within(toastList) 限定通知列表查询，避免与独立 role="alert" 播报区双重匹配
    expect(
      await within(toastList).findByText(/Apply conflict on data\.A/),
    ).toBeInTheDocument();
    // 推进计时器 10s，验证错误通知保持常驻可见（duration: Infinity，不自动消失）
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(
      within(toastList).getByText(/Apply conflict on data\.A/),
    ).toBeInTheDocument();

    // 单独断言 Navis 独立 assertive 播报区
    const assertiveRegion = screen.getByTestId("navis-toast-assertive-live");
    expect(assertiveRegion).toHaveAttribute("role", "alert");
    expect(assertiveRegion).toHaveTextContent(/Apply conflict on data\.A/);

    const diagnoseBtn = await within(toastList).findByRole("button", {
      name: "AI 诊断",
    });
    // 连点两次仅触发 1 次诊断回调（single-shot 守卫）
    fireEvent.click(diagnoseBtn);
    fireEvent.click(diagnoseBtn);
    expect(sendDiagnosisSpy).toHaveBeenCalledTimes(1);
    expect(sendDiagnosisSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerSource: "yaml_conflict",
        failedOperation: expect.objectContaining({
          action: "apply_yaml",
          errorCode: "CONFLICT",
        }),
      }),
    );
  });

  it("preserves rich error description, persistent duration, and single-shot action in navisToast.promise", async () => {
    render(<NavisToaster />);
    const onDiagnose = vi.fn();
    let rejectTask!: (err: Error) => void;

    const pending = navisToast.promise(
      () =>
        new Promise<void>((_, rej) => {
          rejectTask = rej;
        }),
      {
        id: "navis:k8s:op:prod:worker",
        loading: "正在排空节点 worker-01…",
        success: "排空完成",
        error: (err) => ({
          title: "节点排空被 PDB 阻塞",
          description: err instanceof Error ? err.message : String(err),
          action: { label: "AI 诊断", onClick: () => onDiagnose("PDB_BLOCKED") },
        }),
      },
    );

    const toastList = await findToastList();
    expect(
      await within(toastList).findByText("正在排空节点 worker-01…"),
    ).toBeInTheDocument();
    await act(async () => {
      rejectTask(new Error("PDB_BLOCKED (429)"));
      await Promise.resolve(pending).catch(() => undefined);
    });

    expect(
      await within(toastList).findByText("节点排空被 PDB 阻塞"),
    ).toBeInTheDocument();
    expect(within(toastList).getByText("PDB_BLOCKED (429)")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "节点排空被 PDB 阻塞：PDB_BLOCKED (429)",
    );

    const diagnoseBtn = await within(toastList).findByRole("button", {
      name: "AI 诊断",
    });
    fireEvent.click(diagnoseBtn);
    fireEvent.click(diagnoseBtn);
    expect(onDiagnose).toHaveBeenCalledTimes(1);
    expect(onDiagnose).toHaveBeenCalledWith("PDB_BLOCKED");
  });

  it("collapses expanded <ol> list and restores focus on Escape after Alt+T while keeping both persistent error toasts intact", async () => {
    const windowEscSpy = vi.fn();
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowEscSpy();
    };
    window.addEventListener("keydown", onWinKeyDown);

    try {
      render(
        <>
          <button type="button" data-testid="origin-trigger-list">
            触发按钮
          </button>
          <NavisToaster />
        </>,
      );

      const trigger = screen.getByTestId("origin-trigger-list");
      trigger.focus();
      expect(document.activeElement).toBe(trigger);

      act(() => {
        navisToast.error("常驻错误一", {
          id: "navis:test:list-err-1",
          description: "列表聚焦测试一",
        });
        navisToast.error("常驻错误二", {
          id: "navis:test:list-err-2",
          description: "列表聚焦测试二",
        });
      });

      const toastList = await findToastList();
      expect(await within(toastList).findByText("常驻错误一")).toBeInTheDocument();
      expect(await within(toastList).findByText("常驻错误二")).toBeInTheDocument();
      expect(
        toastList.querySelectorAll("[data-sonner-toast]"),
      ).toHaveLength(2);

      // 仅派发真实 Alt+T（严禁手动补调用 toastList.focus() 或伪造 focusIn），先断言 <ol> 真实获焦且堆栈已展开
      act(() => {
        fireEvent.keyDown(document, { key: "t", code: "KeyT", altKey: true });
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(toastList);
        const expandedCards = Array.from(
          toastList.querySelectorAll("[data-sonner-toast]"),
        );
        expect(expandedCards).toHaveLength(2);
        const isExpanded =
          toastList.getAttribute("data-expanded") === "true" ||
          expandedCards.every((c) => c.getAttribute("data-expanded") === "true");
        expect(isExpanded).toBe(true);
      });

      // 在 <ol> 列表本身按 Esc：仅收起列表并还焦，绝不清空 2 条常驻错误
      act(() => {
        fireEvent.keyDown(toastList, { key: "Escape", code: "Escape" });
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 500));
      });

      const remainingCards = toastList.querySelectorAll("[data-sonner-toast]");
      expect(remainingCards).toHaveLength(2);
      expect(within(toastList).getByText("常驻错误一")).toBeInTheDocument();
      expect(within(toastList).getByText("常驻错误二")).toBeInTheDocument();
      for (const card of remainingCards) {
        expect(card).toHaveAttribute("data-expanded", "false");
      }
      expect(windowEscSpy).toHaveBeenCalledTimes(0);
      expect(document.activeElement).toBe(trigger);
    } finally {
      window.removeEventListener("keydown", onWinKeyDown);
    }
  });

  it("dismisses only the focused toast card on Escape (leaving 1 of 2), blocks window Esc, and restores previous focus", async () => {
    const windowEscSpy = vi.fn();
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowEscSpy();
    };
    window.addEventListener("keydown", onWinKeyDown);

    try {
      render(
        <>
          <button type="button" data-testid="origin-trigger">
            触发按钮
          </button>
          <NavisToaster />
        </>,
      );

      const trigger = screen.getByTestId("origin-trigger");
      trigger.focus();
      expect(document.activeElement).toBe(trigger);

      act(() => {
        navisToast.error("连接已断开（节点一）", {
          id: "navis:ssh:conn:prod-01",
          action: { label: "重新连接一", onClick: vi.fn() },
        });
        navisToast.error("连接已断开（节点二）", {
          id: "navis:ssh:conn:prod-02",
          action: { label: "重新连接二", onClick: vi.fn() },
        });
      });

      const toastList = await findToastList();
      expect(
        await within(toastList).findByText("连接已断开（节点一）"),
      ).toBeInTheDocument();
      expect(
        await within(toastList).findByText("连接已断开（节点二）"),
      ).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("连接已断开（节点二）");

      const actionBtn1 = await within(toastList).findByRole("button", {
        name: "重新连接一",
      });
      // 模拟焦点从 trigger 切入第 1 张卡片内按钮（触发 focusin 记录 previousActiveElementRef）
      fireEvent.focusIn(actionBtn1, { relatedTarget: trigger });
      actionBtn1.focus();

      fireEvent.keyDown(actionBtn1, { key: "Escape", code: "Escape" });

      expect(windowEscSpy).toHaveBeenCalledTimes(0);
      await waitFor(() => {
        expect(
          toastList.querySelectorAll("[data-sonner-toast]"),
        ).toHaveLength(1);
        expect(
          within(toastList).queryByText("连接已断开（节点一）"),
        ).not.toBeInTheDocument();
        expect(
          within(toastList).getByText("连接已断开（节点二）"),
        ).toBeInTheDocument();
        expect(document.activeElement).toBe(trigger);
      });
    } finally {
      window.removeEventListener("keydown", onWinKeyDown);
    }
  });

  it("preserves persistent error A when pressing Escape on loading toast B during error C's exit animation overlap (R12)", async () => {
    const windowEscSpy = vi.fn();
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowEscSpy();
    };
    window.addEventListener("keydown", onWinKeyDown);

    try {
      render(
        <>
          <button type="button" data-testid="origin-trigger-overlap">
            触发按钮
          </button>
          <NavisToaster />
        </>,
      );

      const trigger = screen.getByTestId("origin-trigger-overlap");
      trigger.focus();
      expect(document.activeElement).toBe(trigger);

      act(() => {
        navisToast.error("Error A: 节点不可达", { id: "navis:test:overlap-a" });
        navisToast.loading("Loading B: 正在同步配置", {
          id: "navis:test:overlap-b",
        });
        navisToast.error("Error C: 证书即将过期", {
          id: "navis:test:overlap-c",
        });
      });

      const toastList = await findToastList();
      expect(
        await within(toastList).findByText("Error A: 节点不可达"),
      ).toBeInTheDocument();
      expect(
        await within(toastList).findByText("Loading B: 正在同步配置"),
      ).toBeInTheDocument();
      expect(
        await within(toastList).findByText("Error C: 证书即将过期"),
      ).toBeInTheDocument();

      // 关闭 C 并等待 30ms（处于真实 Sonner 2.0.8 200ms 退出动画重叠期）
      act(() => {
        navisToast.dismiss("navis:test:overlap-c");
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      const midCards = Array.from(
        toastList.querySelectorAll<HTMLElement>("[data-sonner-toast]"),
      );
      const cardB = midCards.find((c) =>
        c.textContent?.includes("Loading B: 正在同步配置"),
      );
      expect(cardB).toBeDefined();
      expect(cardB?.querySelector("[data-close-button]")).toBeNull();

      // 在退出动画重叠期聚焦无关闭按钮的 Loading B 并按 Esc：绝不能按索引误删常驻 Error A
      act(() => {
        cardB?.focus();
      });
      expect(document.activeElement).toBe(cardB);

      act(() => {
        fireEvent.keyDown(cardB as HTMLElement, {
          key: "Escape",
          code: "Escape",
        });
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 400));
      });

      // 断言常驻 Error A 完好留在 DOM 中，Error C 已退场，window 零穿透，焦点归还触发按钮
      const finalCards = Array.from(
        toastList.querySelectorAll<HTMLElement>("[data-sonner-toast]"),
      );
      const cardA = finalCards.find((c) =>
        c.textContent?.includes("Error A: 节点不可达"),
      );
      expect(cardA).toBeDefined();
      expect(cardA).not.toHaveAttribute("data-removed", "true");
      expect(
        within(toastList).queryByText("Error C: 证书即将过期"),
      ).not.toBeInTheDocument();
      expect(windowEscSpy).toHaveBeenCalledTimes(0);
      expect(document.activeElement).toBe(trigger);
    } finally {
      window.removeEventListener("keydown", onWinKeyDown);
    }
  });
});
```

---

## 5. 实施清单与性能验收标准（Implementation Checklist & Verification）

### 5.1 分阶段落地清单

#### Phase 1：动效底座、Sonner 通知系统、Keep-Alive 工作区与 R13 审批快捷键原子切换
- [ ] 安装 `sonner@^2.0.8`（`apps/desktop/package.json`）。
- [ ] 新建 `lib/motion/presets.ts`、`lib/motion/variants.ts`、`lib/motion/MotionProvider.tsx`。
- [ ] 在 `App.tsx` 顶层包裹 `<NavisMotionProvider>`，接入单一全局未命名 `<NavisToaster />`（严禁传 `id="navis-main-toaster"`，内含 Navis 独立 `aria-live="assertive"` 播报区，彻底移除 DOM 顺序逆序反查活跃集合，严格区分 `<ol>` 列表聚焦 `Escape` 仅收起还焦 / 含稳定 `data-toast-id` 或 `[data-close-button]` 单卡聚焦 `Escape` 仅关该卡还焦 / 无关闭按钮卡片如 `loading` 仅收起还焦绝不误删其余常驻卡片，遵循 R12）；新建 `styles/sonner.css` 并在 `globals.css` 导入。
- [ ] 新建 `lib/feedback/toast.ts`（`navisToast.runAsync` 与富对象 `navisToast.promise` 均保留 `description`/`action`/`duration: Infinity` 与单次触发动作守卫），将 `useToastStore.ts` 重构为薄代理适配层，并新增带 `// @vitest-environment jsdom` 与 `import "@testing-library/jest-dom/vitest"` 声明的真实挂载 `<NavisToaster />` DOM 集成测试（`NavisToaster.test.tsx`，所有通知内容均通过 `within(toastList)` 限定范围并单独断言 `role="alert"` 播报区，覆盖普通错误 + assertive 播报、实际业务入口 `YamlEditorTab` Apply 失败常驻 + 单次「AI 诊断」、富对象 `navisToast.promise` 失败、纯 `Alt+T` 真实获焦展开 `<ol>` 后按 `Esc` 保留 2 条（零手动聚焦）、单卡聚焦 `Esc` 剩 1 条 + 焦点恢复、以及真实 Sonner 退出动画重叠期关闭 C + 30ms + 聚焦 Loading B 按 `Esc` 保留常驻错误 A 回归用例）。
- [ ] **R13 原子合入（与开启 Keep-Alive 同步落地，严禁推迟至 Phase 2）**：在 `App.tsx` 落地 `WorkspaceLayer` Keep-Alive 方向感知转场（保护 K8s/SSH/Cowork 活体状态、WebGL 终端池及离场焦点清理）的**同一提交内**，同步删除 `ApprovalCard.tsx:125–151` 的单卡 `window` keydown 监听与全部 4 处静态 `isPrimary` 传参（`CoworkWorkspace.tsx:832`、`ChatEmptyStage.tsx:144`、`TitleBar.tsx:615`、`SshTitleBarControls.tsx:377`），接入 `lib/approvalShortcutArbiter.ts`（`resolveActiveApprovalId`，覆盖 `R13-1` Cowork 聚焦优先、`R13-2` 抽屉 `drawer-chrome` 归 `null`、`R13-3` 全局 `220ms` `handoffLockUntil` 冷却锁）。
- [ ] 在 `globals.css` 升级 `--motion-ease-*` / `--motion-dur-*`、按钮 `:active` 回弹（`0.97` / `0.96`）、清除 `ApprovalCard` 等处的 `transition-all`、修正 `prefers-reduced-motion` 保留克制淡入淡出。

#### Phase 2：共享原语、浮层原点对齐与高阶 Cowork 编排
- [ ] 升级 `components/ui/SegmentedControl.tsx`、`Sidebar.tsx` Workspace Switcher（侧栏折叠上浮 `40px` TitleBar）、`ComposerCard.tsx` Permission Mode、`SettingsModal.tsx` 左侧导航、`InspectorDrawer.tsx` 5 栏（工作区/产出物/变更/后台任务/会话与上下文），全部采用 `<LayoutGroup>` + `layoutId` 弹簧指示器。
- [ ] 升级 `components/ToggleSwitch.tsx`（物理拨片 + 按压微拉伸）。
- [ ] 升级 `components/ui/Popover.tsx`、`SettingsModal.tsx`、`ConfirmDialog.tsx`、`FormDialog.tsx`、`InspectorDrawer.tsx`、`ResourceDetailDrawer.tsx`，全面接入 `AnimatePresence` 与 6 方位动态 `transformOrigin`。
- [ ] 升级 `components/ui/SplitHandle.tsx`（GPU `scaleX/scaleY`、80ms hover 防误触、Sidebar 边缘磁吸折叠）。
- [ ] 升级 `CoworkWorkspace.tsx` + `ai-elements/conversation.tsx`：流式 `resize="instant"` 零对抗跟底状态机 + `JumpToLatestPill` + `ScrollHairlineShadow`（`useScroll` + `useTransform`）+ `dragDepthRef` 拖放遮罩 + Composer `layout="position"`。
- [ ] 升级 `ComposerQueueBar.tsx`：接入 `Reorder.Group` / `Reorder.Item` + `useDragControls` + 键盘 `Alt+↑/↓` 重排，并落实 R11 队列契约（`status: "queued" | "starting"` 锁定项置顶于独立列表、与可移动 `queued` 切片物理分离，`Alt+↑` 不可将首条 `queued` 移至锁定 `"starting"` 之前且拖拽仅限可移动区；消费 `queue.updated` 的 `unwinding` / `canResume` 在旧取消尝试收尾期间禁用 `[▶ 继续发送下一条]` 并展示 `"正在中止上一回合..."`，结清回滚泄漏消息后再次广播自动恢复可点击；仅在未取消当前尝试的 `preflightResult("started")` 提交出队、鉴权等待期 `Stop` 遇迟到 `onStarted` 绝不移出队首并立即中止且重启/恢复仅 1 份消息、`handled` 与未启动正常返回绝不卡死在 `"starting"`、启动前失败原位恢复回 `paused: true` 保留正文及附件 + 行内错误原因 + 幂等关闭 `turnId`、暂停态删/编/调序保留 `paused: true`、无活动回合或 `"starting"` 禁用 `onPromoteToSteer`）。
- [ ] 升级 `TurnStatusPrimitives.tsx`（废除 `StatusMark` 的 `width` + `scale(0)` WAAPI）、`ApprovalCard.tsx` 视觉与状态机（3 级风险入场、平滑编辑/Diff 展开、R06 停止 `useAppStore.ts:1712` Channel B 乐观移卡 + 按 `action` 判别联合体与单一规范授权范围字段 `decision` + 强制 `revision` / `confirmToken` + `approval.updated` 原位更新 + IPC 边界一次归一且拒矛盾字段、R07 内部生成唯一 `invocationId` 并发隔离 + 四类终态 + 220ms 决策落印态，注：旧 `window` keydown 监听与 4 处 `isPrimary` 已在 Phase 1 同步清理完毕）、`SubagentTreeCard.tsx`（封顶 160ms 分支错峰，及 R22/R23 明确区分 `done` / 琥珀警告 `truncated` 保留部分输出 / 红色 `error` 含空 `length` 与缺终态助手消息 / 中性灰 `stopped` 含鉴权等待取消 0 请求）。
- [ ] 重构 `CodexPowerSlider.tsx` 与 `ModelThinkingPopover.tsx`：移除 WebGL 12-blob Shader / 2D Canvas 闪电 / 14 颗 `left`/`top` 定时器粒子，改用 `useSpring` 磁吸档位 + GPU `translate3d` + `layout` 双视图变形。

#### Phase 3：虚拟列表治理、全量 18 场景 Toast 切换与旧代码清理
- [ ] 修复 `k8s/PodLogsTab.tsx` 每行日志触发 `virtualizer.measure()` 的性能缺陷，审计全仓 5 个虚拟列表确保零 Motion 行级布局动画。
- [ ] 将 18 个核心场景（K8s Apply/Delete/Helm/Workload 统一采用 `navisToast.runAsync`，其余迁移至富对象 `navisToast.promise` / `navisToast.*` 强类型调用）全部切换到位。
- [ ] 删除退役的 `components/ui/ToastViewport.tsx`、`store/useToastStore.ts` 与 `globals.css` 中废弃的 `.cds-toast-*` / `.codex-max-burst` / `.codex-track-particle` 死 CSS（预计瘦身 `globals.css` ~400 行）。

---

### 5.2 二元化性能与质量验收标准（Binary Pass/Fail Gates）

在合并前必须全部通过以下可复现检查项：

| 验收维度 | 实测方法 / 命令 | 通过标准（Pass Gate） |
| :--- | :--- | :--- |
| **120fps / 60fps 三流并发压测** | Chrome DevTools → Performance 录制 15 秒：同时运行 Cowork 流式输出（≥40 tok/s 含代码块）+ SSH `xterm.js` 持续输出日志 + K8s Watch 列表刷新，期间展开 `TurnStatus`、切换 `InspectorDrawer` 并触发 3 条 Sonner Toast | 120Hz 屏 P95 帧时间 **`< 8.33ms`**（60Hz **`< 16.67ms`**）；`> 50ms` Long Task 数量 **`= 0`**；静止空闲态主线程常驻 rAF 数量 **`= 0`** |
| **合成层合规审计** | Chrome DevTools → Rendering 开启 *Paint Flashing* & *Layout Shift Regions*，交互测试 Popover、Drawer、SegmentedControl、`CodexPowerSlider`、`SplitHandle`、Toast 弹入/滑动关闭 | 动效执行期间 **Layout 触发 = 0**；无非必要的整区 Paint Flashing；**CLS（累积布局偏移）= 0** |
| **流式零对抗跟底校验** | Cowork 正在快速流式输出时，滚轮向上轻滚 1 格并静置 5 秒 | 视口在 1 帧内稳定停在用户阅读位置，**0 次被强行拽回底部**；`JumpToLatestPill` 携带「新输出」脉动胶囊平滑浮现；滚回距底 `<= 40px` 或点击胶囊后恢复跟底 |
| **工作区保活无损校验** | 在 SSH 终端运行 `htop` / `tail -f`，在 K8s 打开 `PodLogsTab` 与未保存 YAML，切到 Cowork 对话后再切回 K8s / SSH | 切换有 `150ms` 顺滑交叉淡入；SSH 终端进程、滚动历史、K8s Dock 未保存内容 **100% 保留无闪白**；切离 SSH 时 `sharedTerminalPool` WebGL 上下文计数正确降为 `0` |
| **Keep-Alive 多工作区审批快捷键隔离校验（R13）** | （A）`R13-1`：Cowork 显示 A、B 且焦点在 B；（B）`R13-2`：SSH/K8s 审批抽屉显示 A、B 且焦点在抽屉关闭按钮（`focusLocation === "drawer-chrome"`）并按 `Esc`；（C）`R13-3`：A 决策并立即从列表移除、B 升至索引 `0` 后在 `220ms` 冷却期内（`now < handoffLockUntil`）连按；（D）Cowork 存在待审批卡时切至 SSH / K8s（Phase 1 已同步移除 `ApprovalCard.tsx:125` 旧监听与 4 处 `isPrimary`）并在 `.xterm` / `.monaco-editor` 按 `Esc` / `Mod+Enter` | （A）返回 `"B"`，仅作用于 B；（B）返回 `null`，`Esc` 仅关抽屉、A `decideApproval` 调用 `= 0`；（C）冷却期内返回 `null`、B 不被误触，满 220ms 后交接给 B；（D）`activeApprovalId === null`，隐藏 Cowork 审批卡 **`decideApproval` 调用 = 0** |
| **`ComposerQueueBar` 启动前恢复、收尾态禁用、锁定区重排与暂停校验（R11）** | （A）`turn.done` 握手后观察队首进入 `status: "starting"`（「启动中…」徽标），注入租约过期 / 预检抛错 / 鉴权等待期 `Stop` 后迟到 `preflightResult("started")` / `preflightResult("handled")` 及未启动正常返回；（B）在 `[A:starting, B:queued, C:queued]` 中对 B 按 `Alt+↑`、尝试拖拽越过 A，并对 C 按 `Alt+↑`；（C）排队 2 条（含附件）点击 `Stop` 进入 `paused: true`，删除第 1 条、编辑/重排剩余项并等待；（D）在 `isStreaming === false` 或 `status === "starting"` 时尝试触发「转为立即引导」；（E）旧取消尝试收尾期间检查 `[▶ 继续发送下一条]`（`unwinding: true` / `canResume: false`），等待结清广播（`unwinding: false` / `canResume: true`）后再显式恢复并重启核对 | （A）启动前失败或迟到 `onStarted` 时队首恢复 `"queued"` 且**正文与附件 100% 保留**、迟到运行立即 `abort()` 并回滚泄漏用户条目、进入 `paused: true` 展示行内错误、按 `turnId` 幂等关闭订阅，且 `handled`/未启动返回绝不卡死在 `"starting"`，启动后失败不盲目重入队；（B）对 B 按 `Alt+↑` 与拖拽均**严禁越过锁定项 A**（不发出 `["B","A","C"]`），对 C 按 `Alt+↑` 正常输出 `["A","C","B"]`；（C）删/编/调序后 **`paused` 始终为 `true`、0 条自动发送**；（D）按钮禁用且请求被拒；（E）`unwinding` 期按钮禁用并提示 `"正在中止上一回合..."`，结清广播后自动恢复可点击，恢复后时间线与模型输入仅出现 **1 份**消息、首段零丢失 |
| **双通道减动效校验** | 分别测试：（A）Windows 设置开启「关闭动画效果」/ DevTools Emulate `prefers-reduced-motion: reduce`；（B）Navis 设置页开启 `reducedMotion = "reduced"` | 全部位移、缩放、滑块磁吸脉冲、星芒旋转、微光扫掠 **100% 停止**；模态/浮层/Toast 保留克制 `opacity` 淡入淡出（非白屏闪切） |
| **Sonner 真实 DOM 渲染、退出动画重叠与无障碍校验（R12）** | （A）在 `// @vitest-environment jsdom` + `jest-dom` 下运行 `NavisToaster.test.tsx`，所有通知内容查询均以 `within(toastList)` 限定范围并单独断言 `role="alert"` 播报区，覆盖普通错误 + Navis 专用 `aria-live="assertive"` 播报、**实际业务入口 `YamlEditorTab` Apply 失败常驻 + 单次「AI 诊断」**、富对象 `navisToast.promise` 错误、**纯 `Alt+T` 真实获焦并展开 `<ol>`（零手动聚焦）后按 `Esc` 收起并保留 2 条常驻错误**、**聚焦单张可关闭卡片按 `Esc` 仅关该卡（剩 1 条）+ 阻断 `window` 穿透 + 焦点恢复**、以及**退出动画重叠期（展示常驻错误 A、无关闭按钮 Loading B、常驻错误 C → 关闭 C 等 30ms → 聚焦 B 按 `Esc`）不误删常驻错误 A**；（B）在 K8s Dock 展开/折叠、Cowork 宽/窄屏+Inspector 展开状态触发 5 条并发 Toast 并按 `Alt+T` / `Esc` | （A）全部真实 DOM 断言与回调次数 `= 1` 100% 通过，单容器 `<Toaster />` 不带 `id`，`NavisToaster.tsx` 零索引反查，纯 `Alt+T` 真实获焦并展开后 `Esc` 剩 **2** 条且 `data-expanded="false"`、单卡聚焦 `Esc` 剩 **1** 条、退出动画重叠期聚焦 Loading B 按 `Esc` 后**常驻错误 A 完好保留**、`window` 零泄漏且焦点归还原触发按钮；（B）Toast **0 遮挡** Composer、`ApprovalCard` 与 `K8sBottomDock`；`--navis-toast-bottom` 单测全绿 |
| **静态代码卫生扫描** | `rg "transition-all" apps/desktop/src/renderer/src/`<br>`rg "backdrop-filter\|backdrop-blur" apps/desktop/src/renderer/src/components/k8s`<br>`rg "visualDuration" apps/desktop/src/renderer/src/`（核验全部附带 `bounce`）<br>`rg "--claude\|ClaudeStarburst" apps/desktop/src/renderer/src/`<br>`rg "id=\"navis-main-toaster\"" apps/desktop/src/renderer/src/`<br>`rg "addEventListener\\(\"keydown\"" apps/desktop/src/renderer/src/components/ApprovalCard.tsx` | `transition-all` 在重构文件内 **0 命中**；K8s/Dockview 区域 `backdrop-filter` **0 命中**；`visualDuration` 缺 `bounce` **0 命中**；旧 `--claude` / `ClaudeStarburst` **0 命中**；单容器 `id="navis-main-toaster"` **0 命中**；`ApprovalCard.tsx` 单卡 `window` keydown 监听 **0 命中** |
| **工程门禁全绿** | `npm run typecheck` && `npm run lint` && `npm run test` && `npm run build` | 全量 TypeScript、Biome、Vitest 单测（含真实挂载 `<NavisToaster />` 的 `NavisToaster.test.tsx`、R11/R13 回归用例与 `YamlEditorTab.test.tsx`）与 `electron-vite build` **0 报错退出** |

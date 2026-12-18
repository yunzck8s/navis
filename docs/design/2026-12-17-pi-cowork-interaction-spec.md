# Navis v3 × Pi 运行时：Cowork 与多工作区交互设计及 Tool-Use UX 规范

> **版本**：v1.4（2026-12-17，按第一至四轮复审完成 R02 / R03 / R05 / R06 / R07 / R10 / R11 / R13 / R22 / R23 修订）  
> **适用范围**：Navis Desktop（Electron 45 + React 19 + Tailwind CSS v4 + Pi `@earendil-works/pi-coding-agent@1.10.0` / `pi-ai` / `pi-mcp` + Go `ops-daemon` + Micro-VM `guestd`/`fsguard`）  
> **目标平台**：Windows 10/11（主力）+ macOS（次主力）  
> **配套架构与设计文档**：
> - Pi 运行时替换架构：`docs/design/2026-12-17-pi-runtime-replacement.md`
> - 视觉设计系统（色彩 / 字体 / 图标 / 布局）：`docs/design/2026-12-17-navis-visual-design-system.md`
> - 动效物理与通知反馈规范（Motion / Sonner）：`docs/design/2026-12-17-navis-motion-and-feedback-spec.md`
> - 设计评审报告（首轮 / 第二轮 / 第三轮 / 第四轮）：`docs/design/2026-12-17-pi-harness-and-design-system-review.md`、`docs/design/2026-12-17-pi-harness-and-design-system-review-round-2.md`、`docs/design/2026-12-17-pi-harness-and-design-system-review-round-3.md`、`docs/design/2026-12-17-pi-harness-and-design-system-review-round-4.md`

---

## 0. 设计北极星（Design North Star）

Navis 的独特性在于它同时承载三类高强度桌面工作流：**Cowork AI 协作**、**Kubernetes 多集群工作台** 与 **Linux SSH/SFTP 运维工作台**。随着底层 Agent 内核全面替换为 **Pi**，前端交互体验的目标不是“给 AI 对话加几个运维按钮”，而是将 Navis 从“功能完备的工程原型”打磨为具备 **Apple / Linear / Claude Desktop 级工艺水准** 的一体化桌面工作台：

1. **一套心智，两种密度（One Mental Model, Dual Density）**：Cowork 保持“冷静编辑室”的阅读呼吸感，K8s/SSH 保持“精密仪表盘”的高密度操作效率，但三者共享统一的顶壳导航、上下文同步协议、审批语言、命令面板与键盘体系。
2. **工具执行可扫读、可验证、可干预（Scannable, Verifiable, Steerable）**：默认折叠噪音、突出意图与关键变更；展开即呈现专业化 Diff / 终端流 / 结构化运维卡片，绝不向用户倾倒原始 JSON 或未格式化日志墙。
3. **安全边界可视化与零惊吓（Visible Guardrails, Zero Surprises）**：`ro`/`rw`/`rwd` 权限、`hideGlobs` 屏蔽规则、`PROD` 生产环境标签、三通道 HITL 审批、70%/82% 上下文阈值与 Pi 引导/排队行为全部具备清晰、诚实的前置提示与可逆操作路径。
4. **键盘优先与极速响应（Keyboard-First, 120fps Budget）**：高频工作流（切换工作区、搜索跳转、Steer/Queue、审批、分支切换、拆分终端）均可全键盘无鼠标完成，并与 `.xterm` / `.monaco-editor` 快捷键零冲突。

---

## 1. 现状 UX 深度诊断（基于真实 Renderer 代码审计）

本节对 `apps/desktop/src/renderer/src/` 与 `apps/desktop/src/main/` 现有实现进行逐项审计，定位 Navis 当前显得“偏工程原型、跨区割裂、缺乏工艺感”的具体代码根因。

### 1.1 痛点全景与代码根因表

| 痛点维度 | 现象与体验摩擦 | 真实代码证据 | 根本原因与改造方向 |
| :--- | :--- | :--- | :--- |
| **1. 三工作区导航断层与栏位冗余** | ① 收起侧边栏（`Ctrl+B`）后，**无法切换工作区**；② 切换器仅为三个 `28×28px` 极小纯图标按钮，无快捷键提示与状态角标；③ K8s 在 `256px` 侧栏里再嵌套 `52px` Cluster Rail，右侧资源树仅剩 `204px` 显拥挤；④ SSH 同时出现主侧栏 + `SshLeftRailSection` + `SshRightRailSection` **三道竖栏**，且 TitleBar 与 Sidebar 按钮重复（连接中心 / 并发会话） | `Sidebar.tsx:43-142`、`TitleBar.tsx:229-241`、`K8sNavigator.tsx:625`、`SshWorkspace.tsx:497-514`、`SshTitleBarControls.tsx:403-430`、`SshNavigator.tsx:97-138` | 侧边栏与顶栏职责未统一编排。**改造**：建立常驻自适应 Activity Switcher（侧栏折叠时平滑上浮锚定至 TitleBar），清理 SSH 重复入口与冗余栏位，引入 `Mod+1/2/3` 快捷键与全工作区待审批徽标。 |
| **2. 跨工作区上下文隐身 & 原始文本倾倒** | ① `k8sBridge` / `sshBridge` 虽在后台同步活跃集群/主机给 MCP，但 **Cowork 界面完全看不到当前同步了哪个集群或主机**，极易造成“误查 PROD”；② 点击「AI 诊断」后，系统把上百行原始 Markdown、`<details>`、Pod 日志和进程表直接拼进**用户消息气泡**，开篇即是一堵不可读的文字墙；③ TitleBar 的 `← 返回 K8s/SSH` 胶囊混用 `--claude` 橙色且切换会话即消失 | `k8sBridge.ts:928-990`、`sshBridge.ts:256-340`、`TitleBar.tsx:502-541`、`ChatMessageItem.tsx:230-291` | 缺少“结构化上下文附件”与“常驻同步状态槽”的一等公民抽象。**改造**：引入顶栏常驻 **Context Pill**（显式展示/切换/解除同步的 Cluster/Host）+ **结构化诊断上下文卡片**（附件与简短意图分离）+ 域语义双向返回芯片。 |
| **3. 工具反馈扁平，33 个运维 MCP 全退化为原始 JSON** | ① 所有 33 个 `ops-daemon /mcp`（K8s/SSH/Workspace）及外部 MCP 工具在 `ToolStepView` 中全部落入默认 JSON `<pre>` 倾倒，`formatToolAction` 统一显示 `"调用 Navis 工具 · k8s_xxx"`；② `Edit` 仅把 `old_string` 全红、`new_string` 全绿上下堆叠，**无真实行级 Diff/行号/高亮**；③ `Bash` 执行中无实时流式 stdout/stderr 预览，无退出码/环境徽标；④ `Read/Write/Glob/Grep` 混用同一 `<pre>`，无路径点击打开；⑤ `mcpModelOutput.ts` 截断结果无展开/翻页交互；⑥ 仓库遗留未接入的英文 `ai-elements/tool.tsx` | `ToolStepView.tsx:38-244`、`modelConfig.ts:585-613`、`mcpModelOutput.ts:54-121`、`ai-elements/tool.tsx:47-172` | 仅有基础 `TurnStatus` 防闪烁壳，缺少分 Tier 专业化渲染器。**改造**：完整落地 Tier 1（10 项内置虚拟化工具含 `ls` / `find` / `read_pdf` / 多 hunk `edit`）/ Tier 2（挂载 `hideGlobs` 护盾、Artifact 富预览、Skill 徽标）/ Tier 3（33 运维工具域徽章 + 3 级风险语法 + 截断分页器）。 |
| **4. HITL 审批误触风险、编辑笨拙、超时与跨区泄漏** | ① **高危安全隐患**：`ApprovalCard` 绑定裸单键 `Enter`/`1` 立即 `allow`，且由 `CoworkWorkspace` 静态传递 `isPrimary={idx === 0}` 并在 `ApprovalCard` 内注册全局 `window` `keydown`（Keep-Alive 隐藏工作区加 `inert` 无法拦截 `window` 监听，切换至 K8s/SSH 后按 `Esc`/`Mod+Enter` 仍可能误触发隐藏审批）；② `updatedInput` 是裸 JSON `<textarea>`，缺少参数版本 `revision`、提交前 Schema 校验与风险升级二次确认，且 `useAppStore.ts:1712` 点击即乐观移卡导致校验失败/二次确认无法原位回传，**K8s/SSH TitleBar Popover 传参也漏掉了 `updatedInput`**；③ Go `ops-daemon` 授权缓存仅按 `sessionID:toolName` 查询且缺少 `PROD` 强隔离，调用方取消也未广播完整终态，5 分钟阻塞审批无倒计时与超时态；④ `destructive`/`PROD` 禁 `allow_always` 时未提供禁态释义；⑤ `ApprovalCard` 仅大小写特判 `WebFetch` 且文案写“此网址”与按源站/域名确认的心智脱节；⑥ `upgrade_rwd` 未解释 `fsguard` 为何拦截及被拦路径 | `ApprovalCard.tsx:71-72,125-151,310-339,385-434`、`useAppStore.ts:1712`、`CoworkWorkspace.tsx:832`、`TitleBar.tsx:619-621`、`SshTitleBarControls.tsx:381-383`、`services/ops-daemon/internal/policy/gate.go:73,154,214,251` | 审批卡片缺少集中式可见快捷键仲裁、风险分层、服务端 PROD 隔离与终态幂等协议。**改造**：3 级风险视觉语言、Go 侧 `sessionID:clusterId/hostId:toolName` 隔离与 PROD 硬拒、在 Phase 1 启用 Keep-Alive 同步移除旧监听并接入统一 `activeApprovalId` 仲裁器、Channel B 带 `revision` 的结构化编辑 + `approval.updated` 原位更新（停止乐观移卡）、5 分钟倒计时与四类终态（`approved \| rejected \| cancelled \| timed_out`）幂等收敛、`fsguard` `upgrade_rwd` 透明解释流。 |
| **5. Pi 原生交互缺失 & 局部过度炫技** | ① 流式期 Composer 出现 `补充`/`排队`/`停止`，但按 `Enter` 静默排队无提示，Steering 与 Follow-Up 语义模糊；② `ComposerQueueBar` 不可编辑、不可拖拽重排；③ 分支存储 `branchStore` **纯内存且重启丢失**，仅支持 Assistant 重试，不支持 User 编辑分叉、模型覆写重试与会话树查看；④ `CodexPowerSlider` 塞入 **WebGL 12-Blob 紫色等离子 + 粒子彗星 + 2D 分形闪电**，严重偏离冷静工艺且与 xterm.js 抢 GPU；⑤ `ComposerContextGauge` 中英混杂（`Input/Output/Reasoning/Cache`）且缺 70%/82% 阈值；⑥ `SlashCommandMenu` 仅 4 条硬编码命令；⑦ `TaskActivity` 浮在 Composer 上方挤压空间，`InspectorDrawer` 缺后台任务/会话树/上下文面板 | `ComposerCard.tsx:272-286,747-797`、`ComposerQueueBar.tsx:47-79`、`sessionChatRegistry.ts:11-188`、`CodexPowerSlider.tsx:313-786`、`ComposerContextGauge.tsx:62-69`、`ai-elements/context.tsx:285-406`、`SlashCommandMenu.tsx:3-8`、`TaskActivity.tsx:118-145`、`InspectorDrawer.tsx:119-189` | 原架构围绕旧版线性 timeline 构建，未释放 Pi 树形会话、原生 Steer/FollowUp 与渐进式 Skills 优势。**改造**：全面对齐 Pi 状态机与 JSONL 树，精炼 `CodexPowerSlider`，升级 Inspector 为 5 Tab 统一工作区检查器。 |
| **6. 多模态附件与可访问性细节缺口** | ① 附件图片仅 `20×20px` 缩略图，无点击放大，无文件大小；② PDF 上传后无页数识别与 `read_pdf` 读取进度；③ `WorkspaceChanges` 使用未样式化的原生 `<select>` 与裸 `<pre>`；④ 审批卡弹出时无 ARIA 优先级策略，空态推荐不感知当前已连 K8s/SSH 上下文 | `ComposerAttachmentsBar.tsx:205-235`、`attachments.tsx:102-108`、`WorkspaceChanges.tsx:33-55`、`ChatEmptyStage.tsx:24-77` | 缺少针对 Pi PDF 预处理流水线与完整无障碍闭环的设计打磨。**改造**：富图片/PDF 芯片与灯箱、上下文感知空态、完整 WCAG 2.1 AA 焦点与 ARIA 契约。 |

### 1.2 值得保留并继续强化的既有优秀基础

本次规范并非推倒重来，而是保留 Navis 已经验证正确的底层 UX 机制并在其上升级：
- **`TurnStatus` 防闪烁状态机**（`hooks.ts` 中的 `useSettledFace`、`useTrailingHold(1200ms)`、`useTimedHold(6000ms)` 与 `ElapsedCounter(>=5s)`）。
- **17 特征旁白分类器**（`lib/narrationClassifier.ts` 自动折叠模型过程旁白进 `NoteStepRow`，保持最终答复纯粹）。
- **会话后台保活注册表**（`sessionChatRegistry.ts` 与 `SshWorkspace` keep-alive 释放 WebGL 策略，切换工作区不断流、不卡顿）。
- **Scoped 快捷键抑制框架**（`lib/shortcuts.ts` 的 `isShortcutSuppressedTarget` 与 `data-keyboard-shortcut-scope`）。

---

## 2. 统一三工作区信息架构与跨工作区衔接

### 2.1 统一桌面壳拓扑（Unified Shell Geometry）

无论处于哪一个工作区，用户面对的都是同一套“四域桌面骨架”：**左侧可折叠导航栏（Cowork `248px` / K8s `280px` / SSH `260px`，支持 `220–320px` 拖拽调节与 `< 140px` 磁吸收起）** + **40px 无边框顶栏（TitleBar，Windows 窗口控制键 `46×40px` / macOS 交通灯避让）** + **中央主舞台（Stage）** + **按需滑出的右侧检查器（Inspector `360px`，支持 `280–600px` 拖拽）**。

#### 展开态（默认）与折叠态（`Mod+B`）自适应线框

```text
【状态 A：侧边栏展开态（Cowork 视角，Sidebar 248px / TitleBar 40px / Inspector 360px）】
+---------------------------+-----------------------------------------------------------------+---------------------------+
| [🧭 Cowork | ⬡ K8s | >_ SSH]|  TitleBar (40px, 原生拖曳区)                                     |                           |
|   Navis          [|<]     |  [● prod-eks / payments] [● prod-api-01]   任务标题     [🔔2][◫] [_ □ ×] |                           |
+---------------------------+-----------------------------------------------------------------+---------------------------+
| [+ 新任务        Mod+N ]  |                                                                 | Inspector Drawer (360px)  |
|  🔍 搜索与命令    Mod+K   |                      Cowork Editorial Stage                     | [工作区|产出|变更|任务|树]  |
|  ❖ 技能与 MCP     Mod+4   |                   (max-width: 760px 居中阅读流)                  | ------------------------- |
|  ⏱ 定时任务       Mod+5   |                                                                 | 已授权文件夹 (2)          |
| ------------------------- |   [ 诊断上下文卡: ⬡ prod-eks · Pod/checkout-7d9f (可展开) ]      |  📁 navis-repo   [禁删 rw] |
| 筛选任务...         [≡]   |                                                                 |     🛡 隐藏 6 条默认规则   |
| 置顶                      |   ┌───────────────────────────────────────────────────────────┐ |  📁 k8s-manifests[只读 ro] |
|  ● 排查支付服务 OOM   [2] |   │ 用户意图：排查 checkout-7d9f CrashLoopBackOff 根因...      │ |                           |
| 今天                      |   └───────────────────────────────────────────────────────────┘ | 已上传文件 (1)            |
|  ◉ 升级 Ingress Nginx     |                                                                 |  📄 postmortem.pdf (28页) |
|  ⚠ 生产配置变更(待审批)   |   ⌖ 正在读取 Pod 日志 · checkout-7d9f · 12 秒             [▾]  |                           |
| 过去 7 天                 |   ┌───────────────────────────────────────────────────────────┐ |                           |
|  ○ 整理周报报表           |   │ ⬡ K8s · k8s_get_pod_logs   prod-eks / payments   只读  [▾] │ |                           |
|                           |   └───────────────────────────────────────────────────────────┘ |                           |
|                           |                                                                 |                           |
|                           |   [Composer Surface + 附件/队列/模型/权限/Context Gauge]          |                           |
+---------------------------+-----------------------------------------------------------------+---------------------------+
| ⚙ 设置 (Mod+,)      [☀/☾] |                                                                 |                           |
+---------------------------+-----------------------------------------------------------------+---------------------------+

【状态 B：侧边栏折叠态（任意工作区 —— Mode Switcher 自动锚定至 TitleBar 左侧）】
+-------------------------------------------------------------------------------------------------------------------------+
| [>|] [🧭 Cowork | ⬡ K8s | >_ SSH] │ [● prod-eks / payments]  任务标题 / 集群状态     [待审批(2)] [审计] [分屏] [◫] [_ □ ×] |
+-------------------------------------------------------------------------------------------------------------------------+
|                                                                                                                         |
|                                       全宽中央工作区（Cowork / K8s Dockview / SSH Dockview）                              |
|                                                                                                                         |
+-------------------------------------------------------------------------------------------------------------------------+
```

#### 顶壳模式切换器（Activity / Mode Switcher）设计细则

1. **视觉与交互升级**：
   - 保留 3 个核心主工作区入口，采用 **图标 + 紧凑标签**（侧栏展开时为等宽三段式 Segmented Switcher，单格宽度约 `62px`，内含 `14px` 图标，共享元素指示器统一 **`layoutId="navis-workspace-pill"`**；侧栏折叠时迁移到 TitleBar 左侧，采用图标 + 活跃项展开文字标签形态），彻底消除“收起侧边栏就找不到工作区切换”的断层。
   - **域语义微色标与统一图标**（仅作用于激活态指示器与状态点，严禁高饱和背景铺色；全站零 `--claude` / `--claude-soft` 遗留变量）：
     - **Cowork**：`Compass` 指南针图标 + 赤铜（`var(--ws-cowork)`，映射 `Mod+1`）
     - **K8s**：`Hexagon` 图标 + 精准钴青蓝（`var(--ws-k8s)`，映射 `Mod+2`）
     - **SSH**：`Terminal` 图标 + 终端松石绿（`var(--ws-ssh)`，映射 `Mod+3`）
   - **跨工作区状态徽标（Ambient Status Dots）**：
     - 当用户在 K8s/SSH 工作区，而后台 Cowork 有任务正在运行 → `Cowork` 分段右上角显示 `5px` 呼吸蓝点；
     - 若有待处理 HITL 审批或 `ask_user` 追问 → 右上角显示琥珀/深红数字微标，同时 TitleBar 右侧常驻全局 **`待审批 (N)`** 胶囊（详见第 4 章）。
   - **无损切换保活**：切换工作区时绝不销毁 Cowork SSE 流、K8s Watch 订阅或 SSH PTY 连接（`SshWorkspace` 隐藏时仅释放 WebGL 上下文，切回即时重建；Cowork 保持 `sessionChatRegistry` 单例运行）。

2. **三工作区侧栏秩序统一**（统一支持 `220–320px` 拖拽调宽，拖拽 `< 140px` 磁吸收起）：
   - **Cowork Sidebar（默认 `248px`）**：
     - 顶部动作区：`+ 新任务 (Mod+N)`、全局搜索入口 (`Mod+K`)、次级视图 `技能与 MCP (Mod+4)`、`定时任务 (Mod+5)`；
     - 会话列表升级：新增轻量行内搜索/筛选栏（支持按状态筛选：`全部 / 运行中 / 待审批 / 含分支`），会话按 **置顶 / 今天 / 过去 7 天 / 更早** 分组；每行右侧 Hover 展示 `置顶 / 重命名 / 删除`；左侧单圆点严格编码 5 态（蓝脉冲=运行中、琥珀脉冲=待审批/待回复、蓝实心=后台已完成未读、红实心=异常、无点=空闲）；若会话包含多分支则末尾附微弱分支数提示（如 `⑂ 3`）。
   - **K8s Sidebar (`280px`)**：
     - 略微放宽至 `280px`（`48px` Cluster Rail + `232px` Resource Tree），缓解资源名截断；
     - TitleBar 仅保留：**Cluster + Namespace 复合胶囊**、**Watch Live 指示点**、以及右侧上下文动作（`待审批`、`审计`、`分屏`、`Dock`）；原 `首页` 按钮收敛回 Cluster Rail 顶部，消除重复。
   - **SSH Sidebar (`260px`)**：
     - **消除三竖栏挤压**：将原 `SshLeftRailSection`（会话/书签树）能力整合入 `SshNavigator` 下半区；`SshNavigator` 仅保留「新建主机 / 快捷视图 / 分组树 / 活跃终端会话」，移除与 TitleBar 重复的「多主机并发会话」按钮（统一归属 TitleBar 右侧工具栏：`并发会话 / 凭据库 / 审计 / 分屏`），右侧仅保留按需展开的单一 Utility Rail（`SFTP / 监控 / 隧道 / 快捷命令`）。

---

### 2.2 常驻跨工作区 Context Pill（Active Cluster / Active Host Synced to Cowork）

为解决“后台已同步 K8s/SSH 上下文，但 Cowork 前台完全不可见”的黑盒感，在 Cowork TitleBar 左侧引入 **Context Sync Pill Bar**：

```text
TitleBar（Cowork 视角）：
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ [⬡ prod-eks · payments (PROD) ▾]  [>_ prod-api-01 · /etc/nginx ▾]  │ 排查 OOM 根因      │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

#### 交互与状态规范

| 状态 | 视觉呈现 | 点击交互（Popover 菜单） |
| :--- | :--- | :--- |
| **已同步 K8s 集群（非生产）** | `[⬡ staging-gke · default]` 轻描边胶囊 + 翠绿连通小点 | ① 快速切换同步的集群 / Namespace；② 「前往 K8s 查看此集群」；③ 开关 **「同步给 Cowork AI」**（关闭后进入幽灵灰态，不再向系统提示注入该集群）。 |
| **已同步 K8s 集群（`PROD`）** | `[⬡ prod-eks · payments · PROD]` 带淡红 `PROD` 徽标与细红点 | 同上，并在弹层顶部强调：「生产环境已启用只读优先策略，所有变更操作强制逐次确认；`本会话允许` 在 UI 显式禁用且由 Go 服务端按 `sessionID:clusterId/hostId:toolName` 强制隔离并硬拒绝 PROD 自动授权（开发集群的会话授权绝不泄漏至其他开发集群或生产集群）」。 |
| **已同步 SSH 主机** | `[>_ prod-api-01 · /var/log/nginx]` 轻描边胶囊 + 延迟 `18ms` | ① 快速切换同步的活跃 SSH 主机；② 「切回 SSH 终端」；③ 开关「同步给 Cowork AI」。 |
| **无活跃上下文（未连任何集群/主机）** | 不渲染多余空占位（保持 Cowork 极简）；用户可在 Composer `+` 菜单或输入 `/k8s`、`/ssh` 主动附加 | 选择目标集群/主机后立即出现对应 Context Pill。 |
| **诊断会话双向返回态** | 若当前会话源自 K8s/SSH 诊断交接，Context Pill 左侧显示返回箭头 `[← ⬡ prod-eks · Pod/checkout-7d9f]` | 单击主体直接跳转回原工作区精确上下文（恢复原 Tab、打开对应 `ResourceDetailDrawer` 或聚焦原 SSH 终端与 CWD）；点击右侧 `▾` 才展开上下文管理菜单。 |

---

### 2.3 结构化 "Send to Cowork Diagnosis" 交接流（告别原始 Markdown 倾倒）

当前 `k8sBridge.ts:943-990` 与 `sshBridge.ts:267-340` 会把资源详情、Warning Events、100 行日志、子 Pod 状态、SSA Diff、Top 进程全量拼接成一大段 Markdown 放进用户第一条消息气泡。在 Pi 架构下，重构为 **结构化诊断上下文附件协议（`DiagnosticContextAttachment`）**：

#### 数据契约（Renderer + Main 桥接）

```ts
export interface DiagnosticContextAttachment {
  id: string;
  domain: "k8s" | "ssh";
  envTag?: "prod" | "staging" | "dev" | string;
  title: string; // e.g. "Pod/checkout-7d9f" or "prod-api-01 · nginx.service"
  subtitle: string; // e.g. "prod-eks / payments" or "ops@10.0.2.10 · /etc/nginx"
  triggerSource:
    | "pod_status_badge"
    | "pod_logs"
    | "yaml_ssa_conflict"
    | "helm_release"
    | "ssh_failed_cmd"
    | "ssh_monitor_alert"
    | "ssh_process"
    | "ssh_remote_editor";
  badges: Array<{ label: string; tone: "neutral" | "info" | "warning" | "danger" }>;
  /** 写入会话 uploads/.context/<id>.json 供 Pi 按需读取，避免污染对话气泡 */
  snapshotFilePath: string;
  /** 仅用于 UI 卡片折叠摘要的结构化清单 */
  includedSections: Array<{
    kind: "events" | "logs" | "previous_logs" | "yaml_diff" | "processes" | "metrics" | "command_output";
    label: string; // e.g. "Warning Events (4 条)", "Crash 前日志 (100 行)"
    lineCount?: number;
  }>;
  /** 精确返回锚点 */
  returnAnchor:
    | { domain: "k8s"; clusterId: string; gvr: string; kind: string; name: string; namespace?: string; tab?: "overview" | "logs" | "events" | "yaml" }
    | { domain: "ssh"; hostId: string; tabId?: string; cwd?: string; filePath?: string };
}
```

#### 用户气泡与诊断上下文卡片线框图

```text
                                ┌────────────────────────────────────────────────────────┐
                                │ ⬡ K8s 诊断快照  [PROD]                 [← 返回 Pod 详情] │
                                │ prod-eks / payments / Pod/checkout-7d9f                │
                                │ ------------------------------------------------------ │
                                │ 🏷 CrashLoopBackOff  🏷 Restarts: 7  🏷 OOMKilled       │
                                │ 已附带：• Warning Events (4)  • 上次崩溃日志 (100 行)   │
                                │        • 容器状态与资源限额          [查看快照详情 ▾]  │
                                └────────────────────────────────────────────────────────┘
                                ┌────────────────────────────────────────────────────────┐
                                │ 排查 checkout-7d9f 反复 OOMKilled 的根因，优先只读取证  │
                                │ 并给出可验证的修复方案。                                │
                                └────────────────────────────────────────────────────────┘
                                                                          14:22  复制  编辑
```

#### 两种触发模式

1. **即时诊断（默认左键点击「AI 诊断」）**：
   - 自动采集脱敏后的结构化快照并落盘至 `uploads/.context/diag-<ts>.json`；
   - 创建新诊断会话（或当 `Shift` 未按下但用户偏好设为“追加到当前诊断会话”时追加）；
   - 自动切至 Cowork 视图，渲染上方紧凑诊断卡 + 1–2 行精准意图并立即启动 Pi 只读取证（模型系统侧接收结构化摘要 + `snapshotFilePath` 引用）。
2. **草稿编辑模式（`Shift + 点击`「AI 诊断」，或下拉菜单「附带上下文并补充说明…」）**：
   - 切至 Cowork 视图，将 `DiagnosticContextAttachment` 挂载到 Composer 上方的附件条，预填推荐提问至输入框并聚焦光标，允许用户在发送前补充业务背景（如“刚发了 v2.14.3 版本”）。

---

### 2.4 统一右侧 Workspace Inspector Drawer（5 大模块）

将现有 `InspectorDrawer.tsx`（3 Tab：`工作区 / 产出物 / 变更`）升级为覆盖 Pi 全生命周期的 **5 模块工作区检查器**（`Mod+Shift+I` 开关，默认宽 **`360px`**，可拖拽调宽 **`280px–600px`**，记忆用户上次宽度与 Tab）：

```text
+----------------------------------------------------+
| 工作区检查器                                  [×]  |
+----------------------------------------------------+
| [工作区 3] [产出 2] [变更] [任务 ●1] [会话与上下文] |  ← 5 段精密 Segmented Tabs
+----------------------------------------------------+
```

| Tab | 模块职责 | 关键交互与升级点 |
| :--- | :--- | :--- |
| **1. 工作区 (`workspace`)** | 已授权宿主机目录（Mounts）+ 已上传文件（Uploads） | ① 每个挂载目录卡顶部显示路径与 **`ro`/`rw`/`rwd` 三段切换**；② **新增 `hideGlobs` 隐私护盾行**：`🛡 已屏蔽 6 条敏感规则（.env, .env.*, *.pem, *.key, .ssh/**, .aws/**，对齐 DEFAULT_HIDE_GLOBS）`，点击可就地查看生效规则或一键跳转 Settings → Cowork 编辑；③ 上传区展示图片缩略图、PDF 页数徽标、单文件预览/移除。 |
| **2. 产出物 (`outputs`)** | 会话 `outputs/` 目录交付物与内联预览 | 保持「本轮交付（`present_files`）」与「其他产出」双分组；支持 **HTML（隔离沙箱 iframe） / Markdown / 图片 / Diff / Shiki 高亮代码** 五类内联预览与大视窗灯箱（`navis-file://` 安全加载）；操作栏提供复制路径、系统打开、导出本地（完成后触发 Sonner Toast 含「在文件夹中显示」按钮）。 |
| **3. 变更 (`changes`)** | 挂载 Git 目录文件变更审阅 | 重构 `WorkspaceChanges.tsx`：用自定义风格下拉替代原生 `<select>`；支持 `未暂存 / 已暂存 / 本轮编辑` 切换；按文件折叠展示带 `+N -M` 统计与语法高亮的 Unified Diff；点击文件路径可定位至对话流中修改该文件的 `Edit` 步骤。 |
| **4. 任务 (`tasks`)** | **后台 Bash 进程 + 活跃子智能体总控台** | 取代原漂浮在 Composer 上方展开占屏的 `TaskActivity.tsx`；集中列出当前会话与跨会话的 Background Bash（实时流式尾部输出、完整日志折叠、耗时、退出码、`Stop` 按钮、来源会话跳转链接）以及当前运行的 Subagents；当有任务运行或失败时，Tab 标签亮起脉冲微点。 |
| **5. 会话与上下文 (`context`)** | **Pi JSONL 会话分支树 + 上下文窗口仪表 + `AGENTS.md`/Skills 清单** | ① 上半区：**交互式上下文构成仪**（System/Skills/`AGENTS.md`/History/Tool Cache/Reasoning 占比条 + 70%/82% 阈值线 + 历史压缩锚点列表 + 一键 `/compact`）；② 中部：**已注入指令清单**（点击查看加载的 `AGENTS.md` 与当前激活的 `SKILL.md` 摘要）；③ 下半区：**可视化 JSONL 会话分支树**（点击节点跳转分支、Fork 新会话）。 |

> **Composer 上方极简运行条（Running Activity Strip）**：当存在后台 Bash 进程或其他会话待审批时，Composer 上方仅显示 **1 行 `28px` 极简条**（如 `>_ 1 个后台任务运行中 · npm run test (42s)   [查看详情 →]`），点击自动打开 `Inspector → 任务`，绝不在对话区上方堆叠大块面板。

---

## 3. 全三层工具调用（Tool-Use）交互设计规范

### 3.1 `TurnStatus` 三层工作组编排与防闪烁治理

延续并进化 Navis 的 3 层 `TurnStatus` 架构，彻底消除“几十条工具调用纵向瀑布墙”与“高频状态闪烁”两种典型 AI 产品病：

```text
Layer 0（工作组折叠头，默认收起，工作态指示器统一采用 NavisBearingMark，零 ClaudeStarburst）
  ⌖ 正在编辑 TurnStatusGroup.tsx · 8 秒                                    [▾]
  ─────────────────────────────────────────────────────────────────────────────
  完成后收敛为：
  已读取 6 个文件，编辑了 2 个文件，执行了 1 条命令                          [▸]

Layer 1（展开后的步骤清单 StepCard，最多显示单层紧凑行）
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ ▸ 思考过程 · 识别出 3 处审批快捷键隐患                           4 秒   │
  │ ▸ 批量读取 · 读取了 6 个文件 (src/renderer/src/components/...)    [6]   │ ← 连续 >=3 同类只读自动聚合成子组
  │ ▾ 编辑文件   ApprovalCard.tsx                              +24 -8  [▾]  │
  │   ┌───────────────────────────────────────────────────────────────────┐ │
  │   │ Layer 2（专业化 ToolBody：Unified/Split Diff / 终端流 / 运维卡）  │ │
  │   └───────────────────────────────────────────────────────────────────┘ │
  │ ▸ ⬡ K8s · k8s_get_pod_logs   prod-eks/payments/checkout-7d9f  只读 [▸]  │
  └─────────────────────────────────────────────────────────────────────────┘
```

#### 分组、聚合与展开状态铁律

| 规则编号 | 规则名称 | 具体行为规范 |
| :--- | :--- | :--- |
| **R-1** | **防闪烁驻留（Anti-Flicker）** | 沿用 `useSettledFace`：同一工作组在 `busy` 态切换标签至少驻留 `650ms`（首次）/`2000ms`（后续）；但一旦进入 `blocked`（等待审批/追问）、`failed` 或启动 `subagent`，**`minMs = 0` 零延迟立即切换**；回合结束前保持 `1200ms` 尾部平滑过渡（`useTrailingHold`），杜绝“思考中 ↔ 完成”抖动。 |
| **R-2** | **单步去嵌套（Single-Step Collapse）** | 当一个 `work_group` 仅包含 1 个 `thinking` 或 1 个 `tool` 时，展开 Layer 0 直接呈现 Layer 2 的 `ThinkingBody` / `ToolBody`，省去多余的 Layer 1 标题行。 |
| **R-3** | **同类连续只读探索聚合（Read Burst Coalescing）** | 在 Layer 1 内部，若连续出现 `≥ 3` 个无错误的只读探索工具（`read` / `ls` / `find` / `grep` / K8s 只读查询 / SSH 只读查询），自动合并为一个可二次展开的微聚合行（如 `探索代码库 · 读取 5 个文件，搜索 2 次`），将 15 步探索压缩至 1 行高度；任何写入、编辑、Bash、失败或审批步骤天然打断聚合。 |
| **R-4** | **智能自动展开与收起** | 默认折叠以守护正文阅读流；**仅 3 种情形自动展开**：① 存在 `status === "awaiting_approval"` 步骤；② 存在 `status === "error"` 失败步骤（折叠态亦展示 1 行红色错误摘要）；③ 纯并发子智能体组正在运行中（全部成功后自动收起为汇总行）。用户的手动展开/收起状态持久记入 `turnExpansionStore`，不被新流式事件冲掉。 |
| **R-5** | **高度封顶与逸出预览** | 任何 Layer 2 详情区高度严格封顶 `max-h-[280px]`（Diff 卡片 `max-h-[360px]`）内部滚动，超出时右上角提供 **「大视窗展开」** 按钮，防止单个长输出把整页对话撑爆。 |

---

### 3.2 Tier 1：内置虚拟化工具交互规范（10 项核心工具逐一解剖）

所有 Tier 1 工具均由 Pi 1.10.0 内置与 Navis 定制虚拟化后端（`VmExecutionBackend` / `LocalExecutionBackend`）驱动，遵循 Pi 真实小写工具名（并兼容历史记录中的旧驼峰别名），共享统一的 **Compact Pill（折叠行）** 与 **Expanded Card（展开卡片）** 解剖结构：

```text
Compact Pill（单行 32px，Layer 1）：
[图标 14px] [动词 12.5px Medium] [主目标 Mono 11.5px, 可点击/截断] ... [指标/状态胶囊] [耗时] [▾]

Expanded Card（Layer 2，圆角 10px，1px hairline 描边，表面色 var(--bg-surface-2) / var(--bg-code)）：
┌─────────────────────────────────────────────────────────────────────────────┐
│ [图标] [路径/命令/URL（点击直达）] [环境/范围芯片]     [视图切换][复制][打开] │ ← 32px 精简工具头
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│               专业化内容区（语法高亮 / Unified Diff / 终端流 / 页卡）        │
│                                                                             │
├─────────────────────────────────────────────────────────────────────────────┤
│ [状态摘要：exit 0 · 1.4s · 38 行]                       [展开完整 / 大视窗] │ ← 仅超长或需状态时显示
└─────────────────────────────────────────────────────────────────────────────┘
```

#### 10 项内置虚拟化工具专属交互规格

##### 1. `read`（读取文件，兼容别名 `Read`）
- **折叠态**：`[FileText] 读取文件  apps/desktop/.../ApprovalCard.tsx   [L120–L210 · 90 行]  ▸`
- **展开态**：
  - 头部：可点击文件路径（悬停下划线，单击在本地默认编辑器打开 / 右侧图标按钮「在文件夹中显示」+「复制路径」+「复制内容」）；
  - 内容区：基于 Shiki 语法高亮的代码块，左侧带**真实起始行号槽**（如从 `120` 起计，而非从 `1` 开始），行号 `tabular-nums` 且 `user-select: none`（复制代码不混入行号）；
  - 若被截断（如超 2000 行或字节上限），底部显示弱提示条 `已读取前 90 行（共 645 行）`。

##### 2. `write`（新建 / 覆写文件，兼容别名 `Write`）
- **折叠态**：`[FilePlus] 写入文件  docs/design/spec.md   [新建 · 184 行]  ▸`（覆写已存在文件则显示琥珀徽标 `[覆写]`）
- **展开态**：语法高亮预览 + 行号槽 + 顶部字节/行数统计 + 「在文件夹中显示」与「打开文件」按钮；若是写入 `outputs/` 目录，自动显示 `[✦ 产出物预览]` 按钮一键打开 Inspector 预览。

##### 3. `edit`（精准文件编辑 — 真实单块/多块 Hunk Diff 卡片，兼容别名 `Edit`）
- **折叠态**：`[FileDiff] 编辑文件  ApprovalCard.tsx   [3 处变更 · +24 -8]  ▸`（绿色 `+N` 与红色 `-M` 紧凑数字胶囊；单块编辑不显示冗余块数）
- **展开态（取代当前全红后全绿的伪 Diff，完整支持 Pi 1.10.0 `edits: [{ oldText, newText }]` 多块编辑与旧 `old_string`/`new_string`）**：
  ```text
  ┌────────────────────────────────────────────────────────────────────────────┐
  │ 📄 src/renderer/src/components/ApprovalCard.tsx [2 处变更 +24 -8] [Unified|Split] [📋][↗] │
  ├────────────────────────────────────────────────────────────────────────────┤
  │  @@ 变更 1/2 · L138-145 @@                                                 │
  │  138  138    if (isInteractiveFocusedElement(document.activeElement)) {    │
  │  139  139      return;                                                     │
  │  140  140    }                                                             │
  │  141       - if (e.key === "1" || e.key === "Enter") {                     │
  │       141  + if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {          │
  │  142  142      e.preventDefault();                                         │
  │  @@ 变更 2/2 · L402-415 @@                                                 │
  │            ··· 展开中间 8 行未变更上下文 ···                                │
  └────────────────────────────────────────────────────────────────────────────┘
  ```
  - 基于真实 Myers 行级 + 词级（intra-line highlight）Diff 算法渲染，叠加 Shiki 语法高亮；
  - **多 hunk 适配**：当 Pi 传入 `edits[]` 数组（多处局部替换）时，按顺序渲染带 `@@ 变更 k/N @@` 锚点分隔条的连续 Diff 区块，顶部提供总计 `[N 处变更 · +A -B]` 汇总与快捷 hunk 跳转；
  - 头部提供 **`Unified`（默认） / `Split`（双栏，自动在宽屏或大视窗开启）** 切换；
  - 路径支持点击在本地编辑器打开；支持「在 Inspector → 变更 中查看整文件 Git Diff」。

##### 4. `ls`（列出目录结构 — Pi 1.10.0 原生内置工具）
- **折叠态**：`[FolderTree] 列出目录  apps/desktop/src/workers/   [18 项 · 3 目录]  ▸`
- **展开态**：顶部展示规范化目录路径（可点击在系统打开）与条目统计；内容区以**目录优先、字典序排列的紧凑双列清单**呈现子目录与文件（文件夹带 `/` 尾部与文件夹图标，文件可点击复制/打开）；若存在 `hideGlobs` 命中被屏蔽的敏感条目，底部显示弱提示 `🛡 已按隐私规则隐藏敏感文件`。

##### 5. `find`（按模式查找文件，兼容别名 `Glob`）
- **折叠态**：`[FolderSearch] 查找文件  apps/desktop/**/*.test.tsx   [匹配 24 项]  ▸`
- **展开态**：顶部显示 `pattern` 与搜索根目录芯片；内容区按公共前缀折行呈现**紧凑可点击文件路径列表**（最多默认显示 30 条，底部「展开剩余 N 项」），点击任意文件可在系统打开或复制相对路径。

##### 6. `grep`（全文代码检索，兼容别名 `Grep`）
- **折叠态**：`[SearchCode] 搜索内容  "sendToCoworkDiagnosis"   [18 处 · 6 个文件]  ▸`
- **展开态**：按文件分组折叠头（显示文件名 + 命中次数），每条命中展示 `行号 : 上下文代码`，且命中关键词以琥珀/品牌浅底色高亮，支持点击文件头打开对应文件。

##### 7. `bash`（前台 Shell 命令 — 实时流式终端预览，兼容别名 `Bash`）
- **折叠态**：
  - 若模型提供有效 `description`（经 `extractShellNoteLabel` 过滤冗余前缀）：`[Terminal] 运行单元测试验证审批策略   [VM] [exit 0] 3.2s  ▸`；
  - 否则：`[Terminal] 执行命令  npm run test -- ApprovalCard   [VM] [运行中 4s]  ▸`；
- **展开态（运行中 vs 完成态）**：
  ```text
  ┌────────────────────────────────────────────────────────────────────────────┐
  │ >_ [VM 沙箱]  cwd: /sessions/s-82a/mnt/navis     [exit 0] [3.2s]  [📋命令][📋输出] │
  ├────────────────────────────────────────────────────────────────────────────┤
  │ $ npm run test -- ApprovalCard.test.tsx                                    │
  ├────────────────────────────────────────────────────────────────────────────┤
  │  ✓ ApprovalCard > blocks allow_always for destructive tools (14ms)         │
  │  ✓ ApprovalCard > requires Mod+Enter on destructive actions (9ms)          │
  │  stderr │ [warn] deprecated flag --watch ignored                           │ ← stderr 左侧细红标区分
  └────────────────────────────────────────────────────────────────────────────┘
  ```
  - **实时流式预览（Streaming Output）**：依赖 Pi `tool.delta`（映射 `tool_execution_update` / `BashOperations.onData`）实时推送 stdout/stderr 切片；执行期间自动展示最新 8 行滚动流（支持轻量 ANSI 16 色转译，杜绝原始 `\x1b[32m` 乱码），若用户向上滚动则自动暂停贴底并出现「回到底部」微按钮；
  - **执行环境徽标**：清晰标识 `VM 沙箱`（绿灰盾牌）或 `本机 Local`（琥珀警示微标），让用户时刻知晓命令执行边界；
  - 执行超过 5 秒时，工具头右侧出现 **「转入后台 / 停止」** 快捷控制（支持中断挂起命令）。

##### 8. Background `bash`（后台常驻进程）
- **折叠态**：`[Terminal] 后台运行  pnpm dev --port 5173   [● 运行中 1m12s]  [■ 停止]  ▸`
- **展开态**：展示命令、启动时间、实时最新 6 行日志流 + 快捷按钮 **`[在 Inspector → 任务 中持续监控]`** 与 **`[■ 停止进程]`**；进程退出后胶囊原地转为 `[✓ 已结束 · exit 0]` 或 `[✕ 异常退出 · exit 137]`。

##### 9. `read_pdf`（PDF 分页预处理与视觉读取 — Pi 专属，兼容别名 `ReadPdf`）
- 因 `pi-ai` 原生不含 `DocumentContent`，Navis 采用“宿主机预处理 + `read_pdf` 工具按页读取文本与渲染图”策略：
- **折叠态**：`[FileText] 读取 PDF  architecture-review.pdf   [P1–P5 / 共 28 页]  ▸`
- **展开态**：
  - 顶部芯片展示文件名、页码区间（`第 1–5 页 / 共 28 页`）、读取模式（`图文混合` / `纯文本`）；
  - 中部横向滚动条呈现本次读取的**页面缩略图卡片**（点击打开高分辨率灯箱预览）；
  - 下方折叠展示提取出的结构化文本/表格摘要，便于用户核对 AI 是否看漏图表内容。

##### 10. `webfetch`（受控网页抓取，兼容别名 `WebFetch`）
- **折叠态**：`[Globe] 读取网页  kubernetes.io/docs/concepts/...   [200 OK · 14 KB]  ▸`
- **展开态**：顶部展示完整 URL（点击经 `openExternal` 在系统浏览器打开）、HTTP 状态码、抓取字符数与安全重定向说明；内容区展示清洗后的 Markdown 摘要前 15 行，并自动向本轮回复底部的 `引用了 N 个来源 (Sources)` 列表注册条目。
- **首次外网源站确认与逐跳重定向契约（R05）**：`webfetch` 与历史别名 `WebFetch` 在 `toolRiskPolicy.ts` 与前端 `ApprovalCard` 中共用规范化工具名判定（杜绝大小写改名漏检）。保留既有 `apps/desktop/src/workers/agent/webFetch.ts:33–50` **仅限公开合法域名与默认端口（HTTP `80` / HTTPS `443`）**安全限制——保留非法域名（如 `.example` 后缀 `https://a.example` / `https://b.example`）、显式非默认端口（如 `:8443`）或含凭据 URL 在发起任何请求与弹窗前一律预拒绝。`ask` 模式下首次访问外部公开站点触发 Tier A 审批，**精确授权作用域为标准端口公开源站（`scheme://host`，即 URL `origin`）**；卡片按钮与徽标明确展示 `本会话允许访问 <origin>`，允许同源站内其余路径及同源重定向免重复确认。若服务端返回 `301/302/303/307/308` 跳转至未获授权的**跨源目标 `<originB>`**（例如测试样例 `https://a.example.com` → `https://b.example.com`），必须在向 `<originB>` 发起下一跳 HTTP 请求**之前**暂停并弹出二次确认卡（明确提示：**「跳转至新域名 `<originB>`，需确认是否继续；拒绝后不向 `<originB>` 发起请求」**）；用户拒绝则立即中止，`<originB>` 收到零次请求。

---

### 3.3 Tier 2：宿主机与工作区工具交互规范

#### 1. `cowork` 目录挂载与 `hideGlobs` 隐私护盾
- **在 Composer 附件条与 Inspector 中**：
  ```text
  [ 📁 navis-repo  [禁删 rw] [🛡 6] ▾ ]
  ```
  - 权限徽章色板严格统一（对齐视觉设计系统）：`只读 ro`（中性灰蓝）、`禁删 rw`（深海霁青 `var(--accent)`）、`可删 rwd`（警示琥珀 `var(--sem-warning)`，带 `Trash2` 微标提醒）；
  - **`🛡 6` 隐私护盾徽章**：表明 `hideGlobs` / `hidefs` 正在生效并隐藏默认 6 条（或用户自定义总条数）敏感路径模式；点击挂载胶囊展开菜单时，除权限切换与移除外，直接展示「隐私保护：`已隐藏 .env, .env.*, *.pem, *.key, .ssh/**, .aws/** 等 6 条规则 [编辑]`」条目。
- **在 `TurnStatus` 工具步骤中**：
  - `request_cowork_directory`：呈现为「申请工作目录」结果卡，显示用户批准的宿主机路径与最终授予权限；
  - `list_session_workspace`：折叠态显示 `查看工作区状态 · 2 个挂载 · 1 个上传 · 3 个产出`，展开态以紧凑 3 分组清单呈现（不再倾倒原始 JSON）。

#### 2. `present_files` 与 Artifact 产出物富预览卡片
当 AI 调用 `mcp__cowork__present_files` 交付成果时，回复底部渲染为高辨识度的 **Artifact Delivery Grid**（取代当前只有纯路径的列表）：

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│ ✦ 本轮交付产出物（2）                                      [全部在检查器打开] │
├──────────────────────────────────────┬──────────────────────────────────────┤
│ ┌──────────────┐                     │ ┌──────────────┐                     │
│ │ [图片/HTML   │ incident-report.md  │ │ [Diff/Code   │ fix-ingress.yaml    │
│ │  微型缩略图] │ Markdown · 12.4 KB  │ │  图标徽标]   │ YAML · 2.1 KB       │
│ └──────────────┘ [预览] [显示] [导出] │ └──────────────┘ [预览] [显示] [导出] │
└──────────────────────────────────────┴──────────────────────────────────────┘
```

- **按类型支持 5 种 `navis-file://` 安全预览模式**（点击卡片在 Inspector 或大视窗 Modal 打开）：
  1. **HTML**：独立沙箱 `<iframe sandbox="allow-scripts">`（严禁 `allow-same-origin`），提供「预览视图 / 源码视图」切换；
  2. **Markdown**：复用 `MarkdownView` 完整渲染（含 Mermaid 图表、KaTeX 公式、GFM 表格与代码高亮）；
  3. **Image（PNG/JPG/WebP/SVG）**：卡片内直接显示 `navis-file://` 缩略图，点击进入支持缩放与背景格切换的灯箱；
  4. **Diff / Patch（`.diff`/`.patch`）**：渲染为语法高亮 Unified/Split Diff 视图；
  5. **Code / JSON / YAML / CSV**：Shiki 高亮只读预览（CSV 额外支持表格视图切换）。

#### 3. `skills` 渐进式激活徽标（Pi Native `SKILL.md`）
Pi 不再把全部技能截断到 1,200 字符硬塞进系统提示词，而是按需渐进式读取 `SKILL.md`。前端必须将这一“隐式加载”显性化：
- 当 Pi 读取某技能的 `SKILL.md` 时，在当前 `TurnStatus` 步骤流中渲染一条专属轻徽标行（非普通 `Read` 文件）：
  ```text
  ✦ 已激活技能  k8s-incident-triage  ·  K8s 故障排查手册   [内置技能 · 只读优先]  ▸
  ```
- 点击展开可查看：技能来源（`内置` / `用户目录` / `工作区 .skills/`）、路径与触发说明，以及「在技能中心管理」入口；
- 同时在 Composer 底部技能按钮旁点亮已激活数量微点，悬停可查看本会话已激活的技能清单。

#### 4. `scheduled-tasks` 定时任务工具卡片与只读会话硬锁（R03）
- `create_scheduled_task` / `toggle_scheduled_task` / `list_scheduled_tasks`：渲染为结构化日程卡，清晰展示：
  - 任务名称 + Cron 表达式及**中文语义翻译**（如 `0 9 * * 1-5` → `工作日 09:00`）；
  - 强制只读安全徽标：**`🔒 只读巡检（Go + Worker 端到端强锁）`**；
  - 启停状态与快捷跳转按钮「前往定时任务管理」。
- **定时巡检只读会话（`readOnlySession: true`）运行时风险升级的零审批拒绝与工作区失败关闭（R03）**：
  - Main 须在签发 `/api/leases` 或 `/api/mcp-leases` 之前先向 Go `ops-daemon` 登记根会话记录（`workspaceSessionId`、`workspaceDir`、`readOnly`）；任何携带会话身份的请求一旦查不到根会话/工作区记录、目录为空或存储报错，Go 侧必须**失败关闭（Fail-Closed）直接拒绝，绝不回退至共享 `defaultWS` / `dataDir/sessions` 父目录**，杜绝跨会话目录枚举；
  - 可信的 `readOnlySession: true` 身份贯穿 Main → Worker → Go `ops-daemon`（绝不仅依赖客户端按工具静态注解过滤）；第三方外部 MCP 须命中显式可信只读白名单，不盲信工具自报的 `readOnlyHint`；
  - 当定时巡检触发**运行时参数级风险升级**调用——包括 `k8s_get_resource(includeSecretValues: true)`（升级为敏感 Secret 读取）、`ssh_sftp_read_text` 读取凭据/密钥等敏感路径、或 `ssh_exec_readonly` 传入未通过只读校验的命令——Go 侧按最终风险判定**立即硬拒绝，零执行、零弹出交互审批卡**；
  - 前端在对应 `TurnStatus` 步骤中即时渲染紧凑结构化拒绝行（中性石板/微琥珀 `🔒 只读拦截` 徽标，而非未决审批卡），完整呈现服务端返回的结构化拒绝原因（例如：`🔒 只读会话拦截 · ssh_sftp_read_text：目标路径命中敏感凭据规则，只读巡检禁止执行且不触发审批`），合法的常规只读巡检步骤不受影响继续执行；
  - **UI 权限模式不可越权**：在定时巡检详情或只读会话视图中，Composer 权限模式选择器呈锁定态并显示锁徽标 `🔒 只读会话已锁定`（Tooltip：`当前会话由服务端强锁为只读模式，切换 ask / auto / bypass 均无法解除限制`），即便在协议层强行修改权限模式也不会放行或弹出审批。

---

### 3.4 Tier 3：Ops MCP（33 个 K8s/SSH/Workspace 工具）与外部 MCP 交互规范

#### 1. 33 个内置 `ops-daemon /mcp` 工具完整 UX 映射矩阵

前端维护强类型 `OPS_MCP_UI_REGISTRY`，彻底取代 `modelConfig.ts:585-595` 的通用占位逻辑：

| 域 & 图标 | 风险等级 | 工具清单（共 33 个注册 MCP 工具 + 1 内部审批规则，与 `services/ops-daemon/internal/mcp/` 1:1 对齐） | 折叠态标题格式 | 关键结构化参数 Chips |
| :--- | :--- | :--- | :--- | :--- |
| **Workspace** `[Layers]` | 只读（3） | `navis_workspace_info`、`navis_list_outputs`、`navis_read_context` | `读取工作区上下文` / `列举产出物` | `session`、`scope` |
| **K8s** `[Hexagon]` 钴蓝域标 | 只读（7） | `k8s_list_clusters`、`k8s_list_resources`、`k8s_get_resource`、`k8s_get_pod_logs`、`k8s_get_events`、`k8s_explain_crd`、`k8s_get_metrics` | `查询 K8s 资源 · Pods` / `拉取 Pod 日志 · checkout-7d9f` | `cluster`、`ns`、`kind/name`、`container`、`tail` |
| **K8s** `[Hexagon]` 钴蓝域标 | 变更（5 + 1 内部规则） | `k8s_apply_yaml_diff`、`k8s_scale`、`k8s_rollout_restart`、`k8s_cordon`、`k8s_helm_upgrade`；外加内部 `RiskMutating` 审批规则 **`k8s_read_secret_values`**（由 `k8s_get_resource(includeSecretValues: true)` 触发） | `应用 YAML 变更` / `扩缩容 Deployment · 2 → 4` / `Helm 升级` / `读取 Secret 明文键值` | `cluster [PROD]`、`ns`、`target`、`replicas`/`chart` |
| **K8s** `[Hexagon]` 钴蓝域标 | 破坏性（4） | `k8s_delete_resource`、`k8s_drain_node`、`k8s_exec_command`、`k8s_helm_uninstall` | `删除 K8s 资源` / `驱逐节点` / `容器内执行命令` / `卸载 Helm Release` | `cluster [PROD]`、`ns`、`target`、`command` |
| **SSH** `[Terminal]` 松石绿域标 | 只读（7） | `ssh_list_hosts`、`ssh_get_host_metrics`、`ssh_systemd_status`、`ssh_journal_query`、`ssh_sftp_list`、`ssh_sftp_read_text`、`ssh_exec_readonly` | `查看主机监控` / `查询 systemd · nginx` / `查询 Journal 日志` / `只读执行命令` | `host [PROD]`、`unit`、`path`、`since`、`cmd` |
| **SSH** `[Terminal]` 松石绿域标 | 变更（3） | `ssh_sftp_write_diff`、`ssh_systemd_reload_or_restart`、`ssh_sftp_chmod_chown` | `写入远程文件 Diff` / `重启服务 · nginx` / `修改权限` | `host [PROD]`、`path`/`unit`、`action` |
| **SSH** `[Terminal]` 松石绿域标 | 破坏性（4） | **`ssh_exec_command`**、`ssh_sudo_exec`、`ssh_sftp_delete`、`ssh_signal_process`（注：`ssh_tools.go` 中 `ssh_exec_command` 归属 `RiskDestructive`，Go 侧硬拒 `allow_always`） | `远程执行命令` / `Sudo 特权执行` / `删除远程文件` / `发送进程信号 · SIGKILL` | `host [PROD]`、`cmd`/`path`/`pid+signal` |
| **外部 MCP** `[Plug]` 石板域标 | 按 MCP `annotations` | 用户自定义 Stdio/HTTP MCP（常规会话依据 `readOnlyHint` / `destructiveHint` 动态归类；`readOnlySession` 下仅认显式可信只读白名单，不盲信自报注解） | `[ServerName] · <toolTitle 或 toolName>` | 前 3 个标量参数摘要 Chips |

> **运行时参数级风险升级提示（R03）**：上表中标注为“只读”的 3 个运维工具会在 Go `ops-daemon` 侧根据真实入参执行**最终风险判定与升级**：`k8s_get_resource(includeSecretValues: true)` 升级为内部变更级 `k8s_read_secret_values`、`ssh_sftp_read_text` 命中敏感凭据路径时升级为高风险、`ssh_exec_readonly` 传入未通过只读校验的命令时升级拦截。在普通会话中按最终风险进入对应审批流；在 **只读 Cron 巡检或只读子智能体（`readOnlySession: true`）** 中，三类升级调用一律**零执行、零审批卡**并立即返回结构化只读拒绝原因。

#### 2. 域徽章 + 三级风险视觉语法

```text
【只读 K8s 工具 — 冷静克制】
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ ⬡ K8s │ 拉取 Pod 日志  checkout-7d9f  [prod-eks] [payments] [tail:100]  │ 只读  1.1s  ▸
  └─────────────────────────────────────────────────────────────────────────┘

【变更 SSH 工具 — 琥珀左竖条 + 变更徽标】
  ┌─────────────────────────────────────────────────────────────────────────┐
  │┃ >_ SSH │ 写入远程配置  /etc/nginx/conf.d/api.conf  [staging-web]       │ 变更  已批准  ▾
  │┃ ────────────────────────────────────────────────────────────────────── │
  │┃  Diff 预览 (+3 -1)                                    [在 SSH 编辑器打开] │
  │┃  - proxy_read_timeout 30s;                                             │
  │┃  + proxy_read_timeout 120s;                                            │
  └─────────────────────────────────────────────────────────────────────────┘

【破坏性 PROD 工具 — 深红左竖条 + PROD 警徽】
  ┌─────────────────────────────────────────────────────────────────────────┐
  │┃ ⬡ K8s [PROD] │ 删除 Pod  checkout-7d9f  [prod-eks / payments]          │ 高危  已拒绝  ▸
  └─────────────────────────────────────────────────────────────────────────┘
```

#### 3. 截断输出展开与分页 UX（对接 `mcpModelOutput.ts`）

`mcpModelOutput.ts` 为保护模型上下文窗口，对 K8s 列表/事件/日志按 1K–8K Token 预算执行分页截断（返回 `truncated: true`、`total`、`hint`）或头尾字符裁剪（插入 `[Truncated by Navis. Narrow the query or request fewer fields.]`）。前端对此提供专门交互：

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│ ⬡ K8s · k8s_get_pod_logs  [prod-eks] [payments/checkout-7d9f]  [container:app]│
├─────────────────────────────────────────────────────────────────────────────┤
│ ⓘ 模型上下文已按 6K Token 预算展示最新 84 / 共 412 条日志                     │
│   [🔍 过滤当前结果]   [展开全部 412 条（仅本地查看，不耗 Token）]  [在 K8s 打开实时日志 ↗] │
├─────────────────────────────────────────────────────────────────────────────┤
│ 14:19:02.114  WARN  gc pause 420ms exceeded threshold                       │
│ 14:19:04.881  ERROR fatal error: runtime: out of memory                     │
│ ...                                                                         │
└─────────────────────────────────────────────────────────────────────────────┘
```

- **列表类分页截断**（`k8s_list_resources` / `k8s_get_events` / `k8s_list_clusters`）：顶部提示 `当前页显示 35 / 共 148 项（已为模型自动裁剪）`，支持展开完整缓存数据、表格/JSON 视图切换，并允许一键跳转到 K8s 资源表实时筛选。
- **零幻觉透明原则**：明确区分「模型看到的裁剪窗口」与「人类可展开查看的完整原始响应」，同时支持点击「查看原始参数/响应 JSON」以便深度排障。

#### 4. 长时 SSE 进度与取消态（Long-Running SSE Progress & Cancel）

- 针对耗时较长的 Tier 3 MCP 调用（如 `k8s_helm_upgrade`、大规模 `k8s_drain_node`、等待远端审批或慢速外部 HTTP MCP）：
  - 工具行处于 `running` 态超过 `3s` 后，展示**细长不确定进度条** + 实测耗时（`24s`）+ SSE 心跳健康微标（`SSE 活跃`）；
  - 右侧出现独立的 **`取消`** 文本微按钮（点击触发该调用的 `AbortSignal` 经 HTTP 请求中止传播 / 协议取消，并按每次实际执行唯一分配的 **`invocationId`**（`_meta.navisInvocationId`，绑定租约可信 `taskScope`；同时保留 `_meta.navisToolCallId` 关联模型消息）精确命中对应 Go 等待器，即便两个并发兄弟任务复用了相同模型 `toolCallId` 也绝不误伤兄弟调用）；
  - 取消成功后，步骤状态平滑收敛为中性灰的 **`已取消`** 徽标（不触发红字失败报错），并向模型返回规范的取消信号，方便对话继续。

---

## 4. 三通道 HITL 审批与交互对话框 UX 规范

Navis 在 Pi 架构下存在三条独立的安全拦截链路：
1. **Pi 客户端通道**：`navisApprovalExtension` 的 `tool_call` Hook（覆盖内置工具与用户外部 MCP，支持直接修改 `event.input`）。
2. **服务端阻塞通道**：Go `ops-daemon /mcp` 独占 `policy.ApprovalGate`（覆盖 33 个运维工具中的变更与破坏操作，阻塞最长 5 分钟并通过 SSE 30s Keep-Alive 保活，客户端绝不重复弹窗）。
3. **沙箱内核通道**：Linux Micro-VM `fsguard` FUSE 拦截 `rw` 挂载目录的删除/覆盖重命名，触发 `fs_delete_blocked` → `upgrade_rwd` 提权审批，以及 `ask_user` / `request_cowork_directory` 交互对话框。

**核心交互铁律**：用户永远只面对**一套统一、优雅、风险分级明确的交互卡片体系**，绝不感知底层存在三套异构审批通道。

---

### 4.1 内联 `ApprovalCard`：三级风险视觉语言与完整解剖

#### 三级风险视觉语言对照表

| 风险级别 | 触发场景示例 | 视觉语言（边框 / 左色条 / 徽标） | 默认展开态 | `本会话允许 (Allow for Session)` | 快捷键安全策略（经 `activeApprovalId` 仲裁） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier A：Safe / Scope-Info（低风险 / 范围确认）** | `webfetch`（含历史别名 `WebFetch`，共用规范化工具名）首次访问公开外网源站（`scheme://host`，仅默认端口 `80`/`443`）或遭遇跨源重定向至新域名 `<originB>`；只读读取敏感路径；`ask` 模式下常规只读/低风险外部 MCP | 边框 `var(--border-subtle)` + **左侧 `3px` 语义导轨 `var(--accent)`**；徽标 `范围确认`（深海霁青） | 折叠参数详情（可点击展开） | **可用**（精确 Scoped：`webfetch` 按钮文案与徽标锁定为 **`本会话允许访问 <origin>`**，即标准默认端口 `scheme://host`；跨域名、跨协议或跨源重定向仍须暂停重确认，显式非默认端口一律禁止；Shell 为同命令+同 cwd） | **废除裸 `1`/`2`/`Enter`！** 仅当卡片为当前唯一可见 `activeApprovalId` 时响应：`Mod+Enter` 允许本次、`Mod+Shift+Enter` 本会话允许、`E` 编辑参数（仅 Channel B）、`Esc` 拒绝 |
| **Tier B：Mutating / Amber（变更级，非 PROD）** | `write` / `edit`；非破坏性写入 `bash`；非生产环境的 `k8s_apply_yaml_diff`、`k8s_scale`、`k8s_rollout_restart`、`k8s_cordon`、`k8s_helm_upgrade`、`k8s_read_secret_values`（`k8s_get_resource(includeSecretValues: true)`）；非生产 `ssh_sftp_write_diff`、`ssh_systemd_reload_or_restart`、`ssh_sftp_chmod_chown` | 边框 `color-mix(in oklch, var(--sem-warning) 45%, transparent)` + **左侧 `3px` 语义导轨 `var(--sem-warning)`**；徽标 `变更操作`（琥珀） | **自动展开** Diff 预览或 Shell 命令风险拆解 | **可用（仅限非编辑态且非 PROD）**：K8s/SSH 变更严格按 **`sessionID:clusterId/hostId:toolName`** 隔离（Tooltip 明确标示当前目标，如 `仅限本会话对 dev-cluster-a 的 k8s_scale，绝不跨集群或适用于 PROD`） | 仅 `activeApprovalId` 响应：`Mod+Enter` 允许本次；`Mod+Shift+Enter` 本会话允许；`E` 编辑参数（仅 Channel B `can_use_tool`）；`D` Diff；`Esc` 拒绝 |
| **Tier C：Destructive / PROD Crimson（破坏性或 PROD 生产高危）** | `rm -rf`、`drop table`、`kubectl delete`；`k8s_delete_resource`、`k8s_drain_node`、`k8s_exec_command`、`k8s_helm_uninstall`；**`ssh_exec_command`**、`ssh_sudo_exec`、`ssh_sftp_delete`、`ssh_signal_process`；或**任何命中 `PROD` 环境的变更操作** | 边框 `var(--sem-danger)` + **左侧 `3px` 语义导轨 `var(--sem-danger)`** + **顶部全宽淡红警戒条** `⚠ 破坏性操作 · PROD 生产环境` | **强制展开**完整 Diff / 命令拆解与影响对象 | **显式禁用 + 服务端强拒（保留按钮 + 锁图标 + 解释 Tooltip）**：`"安全策略：破坏性操作与 PROD 生产变更禁止自动授权（UI 禁用且 Go 服务端强制拒绝 allow_always）"` | **严禁裸单键 `1`/`2`/`Enter` 放行！** 需显式点击红色主按钮或先 Tab 聚焦按钮后按 `Mod+Enter`；`E` 仅 Channel B；`D` Diff；`Esc` 随时可安全拒绝 |

#### 跨环境与源站授权隔离铁律（R02 & R05）

1. **PROD 与跨集群/主机授权强隔离（R02）**：
   - Go `ops-daemon`（`services/ops-daemon/internal/policy/gate.go`）在查询任何自动授权缓存之前，先依据**可信集群/主机环境元数据**判定目标是否属于 PROD；
   - 自动授权缓存键严格隔离为 **`sessionID:targetScope(clusterId/hostId):toolName`**（取代旧版仅 `sessionID:toolName`）：**同一会话在 Dev 集群 A 授予的 `allow_always` 绝不会泄漏到 Dev 集群 B，更绝不会命中任何 PROD 集群**；
   - 所有 PROD 变更与破坏性操作均**禁止读取、禁止写入**自动授权缓存——UI 层将 `[🔒 本会话允许]` 置为禁态并解释原因，且 Go 审批接口对任何直调提交的 PROD `allow_always` 决策一律**服务端硬拒绝**（返回明确安全错误，防止绕过 UI）。
2. **`webfetch` 默认端口限制、源站级（Origin）确认与逐跳跨源重定向确认（R05）**：
   - `ApprovalCard.tsx` 与 `toolRiskPolicy.ts` 共用规范化工具名判定（同时识别 `webfetch` 与历史别名 `WebFetch`，修复原 `ApprovalCard.tsx:71` 仅硬匹配 `"WebFetch"` 的漏判）；
   - **保留既有公开域名与默认端口限制（`apps/desktop/src/workers/agent/webFetch.ts:33–50`）**：`webfetch` 仅允许标准默认端口（HTTP `80` / HTTPS `443`）且不含凭据的公开合法域名网址；保留非法域名（如 `.example` 域 `https://a.example` / `https://b.example`）以及显式非默认端口（如 `https://docs.example.com:8443`）在发起任何网络请求与审批弹窗前即被预拒绝；
   - 授权粒度前后端严格统一为 **默认端口公开源站 Origin（`scheme://host`）**（如 `https://kubernetes.io`、`https://a.example.com` 或 `https://b.example.com`）；
   - **逐跳跨源重定向暂停与二次确认**：在跟随 `301/302/303/307/308` 重定向发出下一跳请求**之前**，后端逐跳校验公开地址、禁止 HTTPS→HTTP 降级、禁止非默认端口，并比对目标 Origin。同源跳转自动放行；一旦跳转至未获本会话授权的新源站 `<originB>`（跨源重定向测试使用合法公开域名 `https://a.example.com` → `https://b.example.com`，保留 `a.example`/`b.example` 作为非法域名预拒用例），必须**在发出请求前暂停**并向前端弹出确认卡，明确展示源站跳转链并提示：**「跳转至新域名 `<originB>`，需确认是否继续；拒绝后不向 `<originB>` 发起请求」**。用户拒绝后立即终止，保证 `<originB>` 收到 **0 次**请求；
   - 卡片 `allow_always` 按钮文案与徽标统一显示 **`本会话允许访问 <origin>`**（取代旧文案“本会话允许此网址”/“仅限相同网址”），Tooltip 明确写明 **`仅对本会话内同源站（scheme://host，默认端口 80/443）生效；跨域名、跨协议或跨源重定向仍会暂停并弹出确认；显式非默认端口一律禁止`**，保证界面文案与 `toolRiskPolicy.ts` / `webFetch.ts` 100% 一致。

#### 审批卡完整线框图（Channel A 服务端阻塞审批 vs Channel B 客户端可改参审批）

> **参数编辑边界契约（R06）**：Go `ops-daemon`（`policy/gate.go:234`、`api/server.go:568`）与 Electron Main（`coworkManager.ts:1635`）对 Channel A（`mcp_mutating`）与 Channel C（`upgrade_rwd`）**硬拒绝携带 `updatedInput` 的决策请求**（防止绕过 SSA Dry-Run Diff 预览或篡改 FUSE 提权目标）。因此 **仅 Channel B（`kind: "can_use_tool"`，内置工具 + 外部 MCP）支持内联 `updatedInput` 编辑**；Channel A 与 Channel C 不渲染 `[✏ 编辑参数 (E)]` 按钮，且服务端/Main 侧亦兜底拒绝。

```text
【示例 1 — Channel A (`kind: "mcp_mutating"`): K8s PROD SSA Dry-Run + 5 分钟倒计时（只读预览，服务端硬拒 allow_always 与改参）】
┌────────────────────────────────────────────────────────────────────────────────────────┐
│┃ ⚠ 破坏性操作 · PROD 生产环境                          [⬡ prod-eks / payments]  ⏱ 4:38 │ ← 顶部警戒条 + 5分钟倒计时
├────────────────────────────────────────────────────────────────────────────────────────┤
│┃ [△]  应用 Kubernetes YAML 变更（SSA Dry-Run）   [PROD · 逐次确认]                      │ ← 标题 + 域/风险徽标
│┃      将修改 Deployment/checkout 的容器内存限额（512Mi → 1Gi）                         │
│┃      风险依据：目标集群 prod-eks 标记为生产环境，将触发 Pod 滚动重建。                 │
│┃                                                                                       │
│┃  ▾ 变更预览（Server-Side Apply Dry-Run）                          [⧉ Monaco 全屏对比] │ ← Channel A 不可改参（服务端亦拒绝）
│┃  ┌──────────────────────────────────────────────────────────────────────────────────┐ │
│┃  │  42  42      resources:                                                          │ │
│┃  │  43  43        limits:                                                           │ │
│┃  │  44       -      memory: "512Mi"                                                 │ │
│┃  │       44  +      memory: "1Gi"                                                   │ │
│┃  └──────────────────────────────────────────────────────────────────────────────────┘ │
│┃                                                                                       │
│┃  [ ✓ 允许本次 (Mod+↵) ]  [ 🔒 本会话允许 (PROD 禁止·服务端强拒) ]  [ ✕ 拒绝 (Esc) ]   │ ← 仅 activeApprovalId 显示 <kbd>
│┃  ┌──────────────────────────────────────────────────────────────────────────────────┐ │
│┃  │ 拒绝原因或替代建议（可选）...      快捷建议：[改用只读排查] [缩小范围] [仅预览]     │ │
│┃  └──────────────────────────────────────────────────────────────────────────────────┘ │
│┃ ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░░░░░░░░░░░░  剩余 4 分 38 秒    │ ← 服务端阻塞细进度条
└────────────────────────────────────────────────────────────────────────────────────────┘

【示例 2A — Channel B (`kind: "can_use_tool"`): 版本化参数（`revision` + 轮换 `confirmToken`）与 `approval.updated` 原位风险升级二次确认态（R06）】
┌────────────────────────────────────────────────────────────────────────────────────────┐
│┃ ⚠ 改参后风险已升级：破坏性操作（原：变更操作）           [VM 沙箱] [版本 rev #2]       │ ← approval.updated 原位递增 revision 并轮换 confirmToken
├────────────────────────────────────────────────────────────────────────────────────────┤
│┃ [△]  执行终端命令 (bash)       [破坏性操作]  [✏ 已修改参数]                            │
│┃      新增风险依据：修改后的命令命中破坏性词法规则（rm -rf），需基于 rev #2 + 新令牌确认。│
│┃  ▾ 参数变更对比（原参数 → 修改后参数）                            [← 返回修改]         │
│┃  ┌──────────────────────────────────────────────────────────────────────────────────┐ │
│┃  │ 原参数：npm run test -- --run ApprovalCard.test.tsx                              │ │
│┃  │ 修改后：rm -rf ./dist && npm run build                                           │ │
│┃  │         ^^^^^^^^^^^^^ 命中破坏性词法规则（递归强制删除）                           │ │
│┃  └──────────────────────────────────────────────────────────────────────────────────┘ │
│┃  [ ⚠ 确认以修改后参数执行 ]  [ 🔒 本会话允许 (改参禁记自动授权) ]  [ ✕ 拒绝 (Esc) ]   │ ← 提交 { revision: 2, confirmToken: latest, action: "reconfirm" }
└────────────────────────────────────────────────────────────────────────────────────────┘

【示例 2B — Channel B (`webfetch` 首次外网源站确认与跨源重定向暂停确认，R05）】
┌────────────────────────────────────────────────────────────────────────────────────────┐
│┃ [🌐] 读取公开网页 (webfetch)     [范围确认]            [源站：https://kubernetes.io]   │
│┃      目标网址：https://kubernetes.io/docs/concepts/workloads/pods/                    │
│┃      说明：仅支持默认端口 80/443 的公开 GET 请求，不携带凭据；跨源重定向将暂停重确认。  │
│┃  [ ✓ 允许本次 (Mod+↵) ]  [ ✓✓ 本会话允许访问 https://kubernetes.io (Mod+⇧+↵) ]  [ ✕ 拒绝 ] │
└────────────────────────────────────────────────────────────────────────────────────────┘
  ↳ 若上述请求返回 302 跳转至未授权域名 https://cdn.example-docs.org/pods/，发出下一跳前暂停：
┌────────────────────────────────────────────────────────────────────────────────────────┐
│┃ [🌐] 跨源重定向确认 (webfetch)   [范围确认]       [新域名：https://cdn.example-docs.org] │
│┃      重定向链：https://kubernetes.io/...  →  https://cdn.example-docs.org/pods/        │
│┃      提示：跳转至新域名 https://cdn.example-docs.org，需确认是否继续；                  │
│┃            拒绝后不向 https://cdn.example-docs.org 发起请求。                          │
│┃  [ ✓ 继续访问此跳 ]  [ ✓✓ 本会话允许访问 https://cdn.example-docs.org ]  [ ✕ 拒绝跳转 ]  │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

#### 三类高辨识度内联风险预览（按工具类型自动切换）

1. **K8s SSA Dry-Run YAML Diff / SSH SFTP Write Diff**：复用行号高亮 Unified Diff，自动聚焦变更 hunk（前后各保留 3 行上下文），提供一键 **`[⧉ Monaco 全屏对比]`** 弹出双栏 Diff。
2. **File Edit / Write Diff**：与 Tier 1 `edit` 工具一致的行/词级 Diff（含多 hunk `edits[]`），清楚标明宿主机目标路径与挂载权限模式（`rw` / `rwd`）。
3. **Shell 命令风险拆解（Shell Risk Breakdown）**：针对 `bash` / `ssh_exec_command` / `ssh_sudo_exec`，自动解析命令管线并高亮危险子句：
   ```text
   执行环境：VM 沙箱  │  工作目录：/sessions/s-82a/mnt/navis
   $ git checkout -- . && rm -rf ./dist
                          ^^^^^^^^^^^^^ 命中破坏性词法规则（递归强制删除）
   ```

#### 内联 `updatedInput` 结构化参数编辑器与二次风控状态机（仅 Channel B `can_use_tool`，R06）

- 点击 **`[✏ 编辑参数 (E)]`**（**仅对 Channel B `kind: "can_use_tool"` 启用**，即 Pi 内置工具与用户外部 MCP；Channel A `mcp_mutating` 与 Channel C `upgrade_rwd` UI 不渲染编辑按钮，且 Go 服务端 / Electron Main 同步硬拒绝任何携带 `updatedInput` 的审批决策）：
  - **结构化视图（默认）**：
    - `bash`：直接编辑等宽 `command` 文本框 + `cwd` 路径栏 + 超时秒数，实时运行 `scanShellScript` 风险预览；
    - `edit` / `write`：直接编辑目标路径（受挂载范围校验）与替换内容代码区；
    - `webfetch`：直接编辑目标 URL（实时 `isPublicWebUrl` 校验）；
    - 外部 MCP 工具：自动生成键值表单（数字用步进器、布尔用开关、字符串用输入框）；
  - **高级切换**：右上角提供 `[表单 | JSON]` 切换，保留完整 JSON 兜底编辑并实时校验对象合法性；
  - **严格顺序状态机（按 `action` 区分联合体、强制 `revision` + `confirmToken`、禁止 Channel B 乐观移卡、`approval.updated` 原位回传、最后才经权威 `approval.resolved` 移卡）**：

```mermaid
stateDiagram-v2
    [*] --> Pending : approval.requested (originalInput, revision = 1, confirmToken = tok_1)
    Pending --> Editing : 点击 [编辑参数] 或按 E (仅 Channel B)
    Editing --> Pending : 点击 [取消编辑] / [重置原参数] / 按 Esc
    Editing --> Validating : 提交 { approvalId, revision, confirmToken, action: "edit_and_approve", updatedInput } (卡片留在列表)
    Pending --> Submitting : 提交 { approvalId, revision, confirmToken, action: "approve" | "reject" } (禁止夹带 updatedInput)

    Validating --> ValidationError : approval.updated(status: "validation_error", revision 与 confirmToken 保持不变)
    ValidationError --> Editing : 原位高亮行内红字错误 (卡片不关闭, 绝不广播 approved)

    Validating --> ReconfirmRequired : approval.updated(status: "reconfirm_required", revision++, confirmToken 轮换为 tok_2, editableInput: true)
    ReconfirmRequired --> Editing : 点击 [返回修改] (重新以最新 revision + tok_2 提交 edit_and_approve)
    ReconfirmRequired --> Submitting : 提交 { approvalId, revision: latest, confirmToken: tok_2, action: "reconfirm" } (缺/错令牌或过期版本硬拒)
    ReconfirmRequired --> Terminal_Resolved : 用户 action: "reject" / 系统 Stop 取消 / 超时 -> 权威 approval.resolved

    Validating --> Terminal_Resolved : 校验通过且无风险升级 -> Worker 发射权威 approval.resolved(approved) 并执行一次
    Submitting --> Terminal_Resolved : 收到权威 approval.resolved(approved | rejected | cancelled | timed_out) -> 220ms 落印移卡
    Pending --> Terminal_Resolved : 系统 Stop 取消 / 超时 (独立非用户通道) -> 权威 approval.resolved(cancelled | timed_out)
```

```ts
// Channel B 用户审批决策判别联合体（packages/ipc-contract 与前端 Store/ApprovalCard 共享契约，R06）
// 单一规范授权范围字段：Renderer → Main → Worker 全链路仅保留 decision（彻底废除 decision + allowAlways 双字段并存与 Worker 逻辑或）；
// 任何历史遗留 allowAlways 字段仅允许在 Main IPC 边界转换一次，冲突输入直接返回 validation_error（零执行、零缓存、零批准终态、卡片保持可操作）。
export type ChannelBApprovalUserDecision =
  | {
      approvalId: string;
      revision: number;
      confirmToken: string;
      action: "approve";
      decision: "allow" | "allow_always";
      approved: true;
      allowAlways?: never;
      updatedInput?: never;
    }
  | {
      approvalId: string;
      revision: number;
      confirmToken: string;
      action: "reconfirm";
      decision: "allow";
      approved: true;
      allowAlways?: never;
      updatedInput?: never;
    }
  | {
      approvalId: string;
      revision: number;
      confirmToken: string;
      action: "edit_and_approve";
      decision: "allow";
      approved: true;
      allowAlways?: never;
      updatedInput: Record<string, unknown>;
    }
  | {
      approvalId: string;
      revision: number;
      confirmToken: string;
      action: "reject";
      decision: "deny";
      approved: false;
      reason?: string;
      allowAlways?: never;
      updatedInput?: never;
    };
```

  - **关键交互与跨进程契约不变量（R06）**：
    1. **按 `action` 区分判别联合体 + 单一规范授权范围字段 `decision` + 必填 `revision` 与 `confirmToken`（覆盖请求、更新、恢复快照与提交四路径）**：
       - **`approval.requested`**：Channel B 审批初始即下发稳定的 `approvalId`、初始 **`revision: 1`** 与随机 **`confirmToken`**；
       - **`approval.updated`（`validation_error`）**：因未变更待确认参数，**保持当前 `revision` 与 `confirmToken` 不变**；
       - **`approval.updated`（`reconfirm_required`）**：**递增 `revision++`、轮换新的 `confirmToken` 且保持 `editableInput: true`**；
       - **待决恢复快照（`PendingApproval` recovery snapshot）**：断线重连、窗口重载或跨工作区抽屉水合时返回的未决审批快照必须完整携带当前的 **`revision`**、**`confirmToken`**、是否待二次确认（`requiresReconfirmation`）及 `editableInput`，确保恢复后的卡片提交时始终带齐最新令牌与版本；
       - **单一规范授权范围字段与 IPC 边界一次归一（消除双字段逻辑或提权漏洞）**：从 Renderer 到 Main 再到 Worker，全链路**仅保留单一规范授权范围字段 `decision`**（`action: "approve"` 使用 `decision: "allow" | "allow_always"`，`action: "reconfirm"` / `"edit_and_approve"` 锁定 `decision: "allow"`，`action: "reject"` 锁定 `decision: "deny"`；类型层以 `allowAlways?: never` 禁止双字段并存）。若历史调用方仍发送旧字段 `allowAlways`，**仅在 Main IPC 边界执行一次兼容转换并剥离旧字段**；任何冲突组合（`decision: "allow"` + `allowAlways: true` 或 `decision: "allow_always"` + `allowAlways: false`）在边界及 Worker 均直接返回 **`validation_error`**——**零工具执行、零 `allow_always` 缓存写入、零 `approved` 终态广播，原审批卡保持打开且可继续操作**，Worker 严禁对 `decision` 与 `allowAlways` 取逻辑或；
       - **提交路径（`ChannelBApprovalUserDecision`）**：前端所有用户决策均须按 `action` 显式区分并强制带齐当前 `revision` 与 `confirmToken`（系统超时与 `Stop` 取消走独立非用户通道，绝不与用户决策混用）：
         - **`action: "approve"`**：普通未改参批准（仅经 `decision: "allow" | "allow_always"` 表达单次/会话授权，非破坏非 PROD 才允许 `allow_always`），**严禁携带 `allowAlways` 或 `updatedInput`**；
         - **`action: "edit_and_approve"`**：**唯一允许携带 `updatedInput` 的分支**，强制 `decision: "allow"`（禁止 `allow_always`）；
         - **`action: "reconfirm"`**：升险进入 `reconfirm_required` 后的**唯一放行分支**，必须携带轮换后的最新 `revision` 与 `confirmToken` 及 `decision: "allow"`，**严禁携带 `updatedInput` 或 `allow_always`**（用户亦可点击 **`[← 返回修改]`** 以最新 `revision` + `confirmToken` 重新进入 `edit_and_approve`，或点击 **`[✕ 拒绝]`** 发送 `action: "reject"`）；
         - **`action: "reject"`**：显式拒绝（携带当前 `revision`、`confirmToken`、`decision: "deny"` 与可选 `reason`，不携带 `updatedInput`）。
       - **非法/矛盾载荷零执行硬拒**：任何缺失 `confirmToken`、错令牌、缺失 `action`、过期 `revision`（例如视图 A 改参升至 `revision: 2` 后视图 B 迟到提交 `revision: 1`）、**矛盾授权范围字段（`decision: "allow", allowAlways: true` 或 `decision: "allow_always", allowAlways: false`）**、普通 `action: "approve"` 夹带 `updatedInput`（无论 `allow` 还是 `allow_always`）、`action: "reconfirm"` 夹带 `updatedInput` 或 `action: "edit_and_approve"` 请求 `allow_always` 的载荷，一律直接硬拒——**零工具执行、零 `allow_always` 缓存写入、零 `approved` 终态广播，卡片保持可操作**，合法确认仅执行一次。
    2. **彻底停止 Channel B 乐观移卡（修复 `apps/desktop/src/renderer/src/store/useAppStore.ts:1712` 与 `coworkManager.ts:1646`）**：现有 `useAppStore.ts:1712` 在 `decideApproval` 中立即执行 `pendingApprovals.filter((a) => a.id !== approvalId)` 乐观移除卡片（且 `coworkManager.ts:1646` 转发前即删除未决项），会导致后端校验失败或二次确认事件找不到原卡。**强制规则**：对 Channel B（`kind: "can_use_tool"`），点击提交后 Store **严禁乐观移除卡片**，而是将卡片置入 `"validating"` / `"submitting"` 锁定态（按钮展示 `⟳ 校验参数与风控…` / `⟳ 提交中…` 防重入）；卡片仅在收到 Worker 权威发布的 **`approval.resolved`** 后才执行 220ms 决策落印态并从 `pendingApprovals` 移除。
    3. **跨进程 `approval.updated` 原位更新**：Worker 将校验失败与风险升级通过显式 `CoworkEvent` **`approval.updated`**（`{ approvalId, toolCallId, revision, confirmToken, status: "validation_error" | "reconfirm_required", editableInput?, validationError?, riskLevel?, input?, diffPreview?, originalInput? }`）经 Main 原路回传至 Renderer，由 `useAppStore` 按 `approvalId` **原位更新**该审批卡并同步本地 `revision` 与 `confirmToken`：
       - `status === "validation_error"`：待确认参数未变、**`revision` 与 `confirmToken` 保持不变**；卡片保持原位不关闭，解开提交锁并在对应字段下方高亮行内红字错误（如 `缺少必填字段 path`、`目标路径超出已授权挂载目录`、`仅允许访问默认端口 80/443 的公开 HTTP(S) 网址`），绝不执行且绝不广播 `approved`；
       - `status === "reconfirm_required"`：**递增 `revision++`、轮换 `confirmToken` 并保持 `editableInput: true`**（支持点击 `[← 返回修改]` 重新编辑）；卡片立即原位切换为升级后的风险视觉等级（导轨/边框/警戒条、新版 `revision`、原参 vs 改后参数 Diff 及新增风险依据），必须经用户针对最新 `revision` 与 `confirmToken` 显式点击 **`[⚠ 确认以修改后参数执行]`**（`action: "reconfirm"`）后才广播权威 `approval.resolved(approved)` 并执行一次；
    4. **改参永不写入 `allow_always`**：一旦输入偏离原始 `originalInput`，立即点亮 `[✏ 已修改参数]` 徽标，**强制禁用 `[🔒 本会话允许]`**（Tooltip：`"安全策略：修改参数后的审批禁止记入自动授权，仅对本次执行生效"`），Worker 侧亦硬禁止将改参决策写入 `alwaysAllowedTools`；
    5. **双参审计溯源**：有效改参执行一次完成后，`TurnStatus` 步骤行保留 `[✏ 已修改参数]` 徽标；展开步骤详情及审计面板均**同时展示 `原始模型参数 (originalInput)` 与 `最终执行参数 (editedInput)`**（支持 Diff 对比），确保审计完整可追溯。

#### 统一可见审批快捷键仲裁器（`activeApprovalId`）与跨工作区承载（R13）

> **Keep-Alive 隐藏工作区防泄漏根因**：三工作区保活采用 HTML `inert` 属性隐藏非活跃工作区（如用户从 Cowork 切往 K8s/SSH）。**HTML `inert` 仅拦截隐藏子树内的 DOM 焦点与指针事件，无法拦截组件挂在全局 `window` 上的 `keydown` 监听器！** 现有 `CoworkWorkspace.tsx:832` 静态传入 `isPrimary={idx === 0}` 且 `ApprovalCard.tsx:125` 直接注册 `window.addEventListener("keydown", ...)`，导致隐藏在后台的 Cowork 审批卡仍会被 K8s/SSH 中的 `Esc`/`Mod+Enter` 误触发。

1. **在 Phase 1 启用 Keep-Alive 同步废除分散 `isPrimary` 与每卡 `window` 监听（严禁延后至 Phase 2）**：
   - **原子合入门禁**：必须在 **Phase 1 启用 Keep-Alive `WorkspaceLayer` 的同一提交/阶段内**，同步删除 `ApprovalCard.tsx:125–151` 内部的 `window.addEventListener("keydown")` 并移除全部 4 处静态 `isPrimary` 传参（`CoworkWorkspace.tsx:832`、`ChatEmptyStage.tsx:144`、`TitleBar.tsx:615`、`SshTitleBarControls.tsx:377`），**绝不允许推迟到 Phase 2/3 清理**（否则 Phase 1 开启保活即立即产生跨工作区快捷键泄漏窗口）；
   - 在前端集中式 Store（`useAppStore`）维护单一仲裁态 **`activeApprovalId: string | null`** 及全局交接冷却截止时间戳 **`handoffLockUntil: number`**（由 `lib/approvalShortcutArbiter.ts` 的纯函数 `resolveActiveApprovalId` 统一计算），并由壳层全局唯一的 **`ApprovalShortcutArbiter`** 监听并分派审批快捷键（见第 6.2.1 节完整优先级矩阵与动效规范第 3.5.D 节完整实现蓝图）。
2. **`activeApprovalId` 精确派生与归零规则（覆盖 R13-1 / R13-2 / R13-3 全部边界）**：
   - **规则 A · Cowork 聚焦优先（修复 `R13-1`）**：当 `activeWorkspace === "cowork"`（且抽屉关闭、无阻断上下文、已过全局冷却期）时，若 DOM 焦点正位于某张可见审批卡内（如卡片 A、B 均可见且 `focusedApprovalId === "B"`），`activeApprovalId` **必须返回当前聚焦的可见卡片 `"B"`**；**仅当焦点不在任何可见审批卡内**（如处于 Cowork 中性画布且未命中受保护输入/弹层）时，才回退至首张可见审批卡（`"A"`）；
   - **规则 B · K8s/SSH 抽屉区分卡片与非卡片壳层控件（修复 `R13-2`）**：当 `approvalDrawerOpen === true` 时：
     - 若焦点位于抽屉内具体卡片（`focusLocation === "drawer-card"` 且 `focusedApprovalId` 在可见列表内）→ 返回该 **`focusedApprovalId`**；
     - 若焦点位于抽屉内容区或已显式选中的目标卡容器（`focusLocation === "drawer-body"`）→ 返回 `drawerSelectedApprovalId` 或抽屉可见首卡；
     - **若焦点位于抽屉非卡片壳层控件**（如抽屉关闭按钮 `data-drawer-chrome="close"`、标题栏或遮罩背板，即 `focusLocation === "drawer-chrome"`）或抽屉外部（`"outside"`）→ **`activeApprovalId` 强制返回 `null`**，让 `Esc` 仅干净关闭抽屉而**绝不误拒绝卡片 A**；
   - **规则 C · 全局 `220ms` 快捷键交接冷却锁（修复 `R13-3`）**：任意审批决策解析完成或卡片从可见列表移除的瞬间，统一设置全局冷却截止时间 **`handoffLockUntil = now + 220`**（不依赖上一张卡 A 仍留在列表中！）。在 `now < handoffLockUntil` 期间，即便卡片 A 已立刻移出列表、卡片 B 顺位升至索引 `0`，`resolveActiveApprovalId` 仍强制返回 **`null`**，直至 `220ms` 交接冷却期满后才将快捷键交接给卡片 B；
   - **其余强制归零条件（`activeApprovalId === null`，快捷键完全静默）**：
     - Cowork 处于 Keep-Alive 隐藏/非激活态 **且** 跨工作区审批抽屉处于关闭态；
     - 任意顶层模态框开启（`CommandPalette`、`SettingsModal`、`MonacoDiffModal`、大视窗预览或任意 `[role="dialog"]`）或焦点位于 `[data-sonner-toaster]`；
     - 审批卡处于 **Channel B 内联 `updatedInput` 参数编辑态**，或焦点位于拒绝原因 `<input>` / `.xterm` 终端 / `.monaco-editor` 编辑器 / Cowork Composer `<textarea>` 时。
   - **视觉与按键严格同步**：仅 `approval.id === activeApprovalId` 的单张卡片渲染按钮上的 `<kbd>` 快捷键微标（`Mod+↵`、`Mod+⇧+↵`、`E`、`D`、`Esc`）；当 `activeApprovalId === null` 或非目标卡片时，一律不渲染 `<kbd>`，兑现「**看得到 `<kbd>` 才响应，看不到 `<kbd>` 绝不误触发**」。
3. **三工作区一致承载（修复 K8s / SSH 丢失 `updatedInput` 的缺陷）**：
   - **在 Cowork 中**：作为粘性卡片栈悬浮在 Composer 上方（最大高度 `44vh` 内部滚动），点击对应 `TurnStatus` `等待审批` 步骤可平滑滚动聚焦并锁定该卡片为 `activeApprovalId`；
   - **在 K8s / SSH 工作区中**：TitleBar 右侧显示全局 **`待审批 (N)`** 琥珀/深红脉冲胶囊；点击打开宽度升级至 **`520px`** 的侧滑审批抽屉（不再挤在 `440px` 小弹窗里），完整透传 Channel B 判别联合体载荷（`approvalId`、`revision`、`confirmToken`、`action`、`decision`、`reason?`、`updatedInput?`，确保跨区处理 **Channel B `can_use_tool`** 审批可正常编辑与走 R06 二次风控，而 **Channel A `mcp_mutating`** 保持只读预览），并在每张卡片顶部提供 **`[↗ 查看发起会话]`** 链接。

---

### 4.2 服务端阻塞式 `ops-daemon /mcp` 审批融合与四类终态幂等收敛（R07）

Go `ops-daemon` 的 `ApprovalGate` 默认阻塞超时为 **5 分钟（`5 * time.Minute`）**。前端、Main 与 Go 服务端必须在同一契约下完成全生命周期闭环，同时保持与客户端 `ApprovalCard` 100% 一致的视觉外观：

1. **实时倒计时（基于 `createdAt` + `timeoutMs` / `expiresAt`）**：
   - 卡片右上角显示单调递减 `tabular-nums` 计时器（`4:59` → `0:00`），卡片底部呈现 `2px` 细消耗进度条；
   - **三阶段紧迫感演进**：
     - `> 60s`：中性次级文字 + 品牌/琥珀细条；
     - `16s – 60s`：切换琥珀色 + 轻微脉动 + 文案 `即将超时（剩余 48 秒）`；
     - `≤ 15s`：切换深红 Crimson + 辅助 Toast 轻提示（若用户当前不在 Cowork 视图或窗口失焦时触发系统桌面通知，遵循 `NotificationsTab` 开关）。
2. **基于唯一 `invocationId`（绑定 `taskScope`）与 `approvalId` ↔ `toolCallId` 的四类终态幂等收敛与并发同名调用隔离（R07）**：
   - 统一全链路终态枚举为 **4 类终态**：**`approved` | `rejected` | `cancelled` | `timed_out`**（即 1 类批准终态 + 3 类非批准终态）；
   - Go `policy/gate.go` 在**用户决策、5 分钟超时、以及调用方取消（Stop / HTTP 取消传播或按 `invocationId` 显式取消）**全部出口经 CAS 唯一胜出者广播终态事件，经 Main `opsDaemonClient.ts` 订阅映射为结构化 `approval.resolved` 事件（强制携带关联键 **`approvalId` ↔ `invocationId` / `toolCallId`** 与上述四类终态枚举；`toolCallId` 保留用于模型消息关联，`invocationId` 用于每次执行的唯一隔离）；
   - **幂等收敛与在途锁态**：Renderer Store 按 `approvalId` 幂等消费（每张审批卡至多接受首个权威终态，后续重复或迟到事件静默丢弃）；用户点击提交瞬间，卡片按钮进入 `submitting` / `validating` 禁用态防重复提交（Channel B 绝不乐观移卡，见第 4.1 节 R06）；
   - **四类终态的清晰 UX 区分**：
     - **`approved`（用户批准）**：审批卡播放 220ms 确认落印后收起（同时激活 220ms 全局 `handoffLockUntil`），对应 `TurnStatus` 步骤转入执行态；
     - **`rejected`（用户显式拒绝）**：审批卡收敛移除，对应 `TurnStatus` 步骤标为微红 **`已拒绝`**（附可选拒绝理由），K8s/SSH 顶栏徽标计数精确 `-1`；
     - **`cancelled`（用户点击 `Stop` 中断回合或单次工具取消）**：对应 Go 等待器及时退出并广播唯一终态 `cancelled`，审批卡平滑淡出，对话流底部显示中性提示 `已中止回合，待处理审批已自动取消`，对应 `TurnStatus` 步骤标为中性灰 **`已取消`**；
     - **`timed_out`（5 分钟 `ApprovalGate` 超时）**：审批卡不突兀闪烁消失，而是原地转为 4 秒可关闭的弱警告条（`⏱ 审批已超时（5:00），ops-daemon 已安全拒绝执行 <toolName>`），对应 `TurnStatus` 步骤标为琥珀 **`已超时`**，并允许模型在后续对话中平滑获知；
   - **并发同名调用与同 `toolCallId` 精确取消隔离（内部生成唯一 `invocationId` + `taskScope` + 媒体载荷非空校验，R07）**：每次工具实际执行均在 Worker 内部生成全局唯一的 **`invocationId`**（**严禁接受任何外部参数覆写**），通过 MCP `_meta.navisInvocationId`、Go `ApprovalGate` 等待器索引 `claims.TaskScope + ":" + invocationId`（Go 侧对重复活跃键直接拒绝覆盖 `ErrDuplicateInvocationID`）、审批事件与兜底取消 RPC 全链路透传，并校验租约内可信 `taskScope`；原 `_meta.navisToolCallId` 仅用于关联模型消息。同时，MCP 工具返回结果（`validateCallToolResult`）强制校验 `image` / `audio` 媒体块的 `data` 与 `mimeType` 均非空，杜绝空媒体载荷进入前端预览与模型上下文。当同一根会话下有两个并发兄弟任务（如两个并发 `General` 子智能体）执行同名工具甚至复用相同供应商模型 ID（`toolCallId = "call_1"`）并同时等待审批时，停止 A 仅精准取消 A 对应的 `invocationId` 等待器（A 产生唯一 `cancelled` 终态且零执行），**兄弟任务 B 的审批卡片原封不动继续等待并可正常批准且仅执行一次**；迟到的 A 取消请求亦绝不影响后续复用 `call_1` 的新调用；
   - **全视图强一致与 Stop + Approve 并发竞态收敛**：Cowork 内联审批栈、K8s/SSH 顶栏 `待审批 (N)` 徽标计数、以及 `520px` 跨工作区审批抽屉全部以同一 Store 的未决表为单一事实源（SSOT）。即使发生 **用户点击 `Stop` 与跨区/同区点击 `允许` 同时触发** 的竞态，后端原子仲裁出唯一权威终态并广播 `approval.resolved`，全部视图同步收敛清理——保证**每个审批有且仅有一个有效终态、零僵尸卡片、零角标计数漂移**。

---

### 4.3 `ask_user` 结构化决策卡（`ElicitationCard` 升级）

当 Pi 调用 `ask_user` 向用户征询设计决策或方案选择时，渲染为清晰的决策卡片，并在回答后优雅折回对话流：

```text
【待回答态】
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ [?]  请选择优先排查与修复策略                                         [多选 / 单选]     │
│      检测到 checkout-7d9f 存在内存泄漏迹象，是否先扩容缓解或直接抓 Heap Profile？        │
│                                                                                        │
│  ┌──────────────────────────────────────────┐  ┌─────────────────────────────────────┐ │
│  │ (●) [1] 先扩容副本并调高 Limit  ★ 推荐    │  │ ( ) [2] 仅采集只读 Heap Profile      │ │
│  │     快速恢复线上可用性，随后再定位泄漏    │  │     不改动任何生产配置，风险最低     │ │
│  └──────────────────────────────────────────┘  └─────────────────────────────────────┘ │
│  ┌───────────────────────────────────────────────────────────────────────────────────┐ │
│  │ 或输入自定义说明 / 补充约束...                                                      │ │
│  └───────────────────────────────────────────────────────────────────────────────────┘ │
│  [ 提交决策 (Mod+↵) ]   [ 跳过 / 取消 (Esc) ]                                          │
└────────────────────────────────────────────────────────────────────────────────────────┘

【已回答态（提交后原地收敛为紧凑历史确认条，不占屏）】
  ✓ 已确认决策 · 请选择优先排查与修复策略：先扩容副本并调高 Limit
```

- **键盘效率**：当卡片为焦点主态且光标不在自由文本输入框时，按数字键 **`1`–`9`** 切换对应选项；`Mod+Enter` 提交决策；`Esc` 取消追问并返回给模型。
- **推荐优先**：首项可带 `★ 推荐` 微标，清晰锚定默认决策路径。

---

### 4.4 `fsguard` `upgrade_rwd` 提权审批流（删除拦截专属 UX）

当 Linux Micro-VM 中的工具尝试在 `rw`（可写禁删）挂载目录执行 `unlink` / `rmdir` / 覆盖 `rename` 时，`navis-fsguard` FUSE 内核层返回 `EACCES` 并上报 `fs_delete_blocked`。前端绝不能只弹出一个干巴巴的“升级为可写可删”按钮，而应清晰解释**安全机制、被拦目标与可逆路径**：

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│┃ 🛡 文件删除已被沙箱守卫 (fsguard) 拦截                                   [目录权限边界] │
├────────────────────────────────────────────────────────────────────────────────────────┤
│┃  目标目录：navis-repo  (E:\project\navis)                       当前权限：[禁删 rw]    │
│┃  拦截操作：删除文件 (unlink) → apps/desktop/src/legacy/oldAdapter.ts                   │
│┃                                                                                       │
│┃  说明：该目录当前以「可写（禁删）」模式挂载，Micro-VM 内核层已阻止删除以防误删代码。    │
│┃                                                                                       │
│┃  [ ⚠ 升级 navis-repo 为「可写可删 (rwd)」并继续 ]   [ ✕ 拒绝删除，改用非破坏方案 (Esc) ] │
│┃  ⓘ 提权仅在当前会话生效，任务完成后可点击输入框上方目录芯片随时一键降回「禁删」。        │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

- **交互闭环**：
  1. 若用户点击「升级为可写可删并继续」→ 调用 `decideApproval(id, "upgrade_rwd")`，`cowork-svc`/`navis-vm-darwin` 热更新该挂载为 `rwd` 并恢复工具执行；
  2. 提权后，Composer 附件条与 Inspector 中 `navis-repo` 的权限芯片立即切换为带琥珀警示标（`var(--sem-warning)`）的 **`[可删 rwd]`**，且在 Hover Tooltip、点击菜单顶部及对应 Sonner Toast 动作按钮上提供醒目的 **`[🛡 降回禁删 (rw)]`** 一键回收操作；
  3. 若用户选择「拒绝删除」→ 向模型明确返回拒绝原因（可附带自定义建议，如“改为归档到 `outputs/` 而非直接删除”），保持目录持续处于 `rw` 保护状态。

---

## 5. Pi 原生对话体验与 Composer 工艺设计

### 5.1 流式期 Mid-Turn Steering vs Follow-Up Queue 状态机（R11）

Pi 原生区分两种流式期用户输入模式：
- **Mid-Turn Steering（实时引导，`session.steer()`）**：**不中止**当前回合，而是在下一个工具执行完毕或模型步骤边界立即将指令注入上下文，实时纠偏方向（例如：“别改测试文件，先只看 `k8sBridge.ts`”）。**仅在存在活动流式回合（`isStreaming === true`）时有效**。
- **Follow-Up Queue（后续队列，`NavisQueueCoordinator`）**：暂存至队列托盘，每条队列项（`QueuedMessageItem`）携带显式状态 **`status: "queued" | "starting"`**（及可选 `lastStartError?: string`），`queue.updated` 同步广播 **`unwinding: boolean`** 与 **`canResume: boolean`**。严格等待当前回合通过外层完整流程发出 **`turn.done`（携带当前 `turnId`）** 且下一轮 Renderer 订阅就绪握手完成后，队首**先转为 `status: "starting"`（锁定置顶于独立列表、与可移动 `queued` 切片物理分离，不提前弹出移除）** 并记录启动前叶节点 `preStartLeafId` 与取消态再触发 `session.prompt()`；**仅当该未取消的当前尝试收到确认启动信号（`preflightResult("started")` / `turn_start`）后才正式提交出队**。若在启动前鉴权/预检等待期间发生租约过期、抛错或点击 `Stop`：协调器立刻广播 `queue.updated({ unwinding: true, canResume: false })` 使恢复按钮禁用（提示 `"正在中止上一回合..."`）；即使随后迟到回调 `preflightResult("started")`，回调也**绝不抛错、绝不移出队首、立即独立统计并执行迟到中止（`lateAbort`）并隔离取消尝试事件**；待旧运行完全退出后，协调器将 Pi 可能泄漏追加的用户消息回滚至 `preStartLeafId` 并调用 **`session.refreshContext()`** 刷新投影（保证后续恢复及跨重启后时间线与模型上下文中正文与附件**仅出现 1 次**，绝不重复成 `[probe, probe]`），随后在 `finally` **再次广播 `queue.updated({ unwinding: false, canResume: true })`** 自动恢复按钮可点击；队首完整恢复回 `status: "queued"`（保留正文与全部 `attachments`）、队列置为 `paused: true`、展示行内错误原因，并按 `turnId` 幂等发射唯一 `turn.done`。若 `prompt()` 走 **`preflightResult("handled")`** 或正常返回却未触发 `"started"`，协调器立即清理 `"starting"` 并收尾发射 1 次终态事件，**绝不将队首卡死在 `"starting"`**。手动重新生成（Regenerate）与自动重试共享同一外层回合终止语义，确保每轮有且仅有一个 `turn.done`。

#### Composer 精确状态机

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Streaming_Empty : 发送消息 / 诊断交接 (分配新 turnId)
    Idle --> Editing_Slash : 输入 "/" 触发命令面板
    Editing_Slash --> Idle : Esc / 执行命令

    Streaming_Empty --> Streaming_Drafting : 用户在流式期键入草稿
    Streaming_Drafting --> Streaming_Empty : 清空草稿
    Streaming_Drafting --> Steering_InFlight : Mod+Enter 或点击 [引导 Steer]
    Steering_InFlight --> Streaming_Empty : Pi 确认注入 (user.steered)

    Streaming_Drafting --> Streaming_WithQueue : Enter 或点击 [排队 Queue]
    Streaming_Empty --> Streaming_WithQueue : 已有队列项
    Streaming_WithQueue --> Steering_InFlight : 点击队列项 [转为立即引导] (仅流式态可用)

    Streaming_Empty --> Blocked_HITL : 收到 Approval / Dialog
    Streaming_WithQueue --> Blocked_HITL : 收到 Approval / Dialog
    Blocked_HITL --> Streaming_Empty : 审批/追问已决策
    Blocked_HITL --> Streaming_WithQueue : 审批/追问已决策 (队列非空)

    Streaming_Empty --> Interrupting : 点击 [停止] / Mod+. / Double-Esc
    Streaming_Drafting --> Interrupting : 点击 [停止] / Mod+.
    Streaming_WithQueue --> Interrupting : 点击 [停止] / Mod+.
    Interrupting --> Idle : turn.done (队列为空)
    Interrupting --> Queue_Paused : turn.done (队列非空 -> 自动置 paused = true)

    Queue_Paused --> Queue_Paused : 删除非末条 / 行内编辑 / 仅可移动区拖拽或 Alt+↑↓ 重排 (保持 paused = true, 绝不自动恢复)
    Queue_Paused --> Idle : 删除最后一条 / 点击 [清空] (队列归零)
    Queue_Paused --> Queue_Starting : 收到结清广播 queue.updated(unwinding=false, canResume=true) 后显式点击 [▶ 继续发送下一条] (订阅握手后队首置 status="starting")

    Streaming_Empty --> Idle : turn.done (队列为空)
    Streaming_WithQueue --> Queue_Starting : turn.done + 下一轮订阅握手 -> 队首置 status="starting" (锁定置顶, 暂不出队)
    Queue_Starting --> Streaming_Empty : 未取消当前尝试收到 preflightResult("started") -> 确认提交出队 (剩余队列空)
    Queue_Starting --> Streaming_WithQueue : 未取消当前尝试收到 preflightResult("started") -> 确认提交出队 (仍有后续项)
    Queue_Starting --> Idle : preflightResult("handled") / 正常返回未启动 -> 清理 "starting" 并收尾 1 次 turn.done (剩余队列空)
    Queue_Starting --> Queue_Paused : 启动前失败 / 鉴权等待期 Stop -> 广播 unwinding=true 禁重发, 迟到中止+回滚泄漏消息+refreshContext(), 结清后再广播 unwinding=false, 恢复 "queued"(保留附件), 唯一 turn.done
```

#### 流式期 Composer 与 Follow-Up 队列托盘线框图

```text
【流式运行态 — 队列自动等待当前 turn.done + 下一轮订阅握手后置 "starting" 再确认出队】
  ┌───────────────────────────────────────────────────────────────────────────────────┐
  │ ☰ 后续队列 · 2 条（本轮结束后自动发送）                              [清空]  [▾]   │ ← Follow-Up 托盘
  │ ├─────────────────────────────────────────────────────────────────────────────────┤
  │ │ ⋮⋮  1. 修复完成后顺便跑一遍 npm run check   [⟳ 启动中…]                  (锁定)  │ ← 交接期 status="starting"，锁定置顶于独立区，不可被越位
  │ │ ⋮⋮  2. 生成一份本次改动的 PR 说明写入 outputs/pr.md        [↳ 立即引导] [✏] [×] │ ← 可移动 queued 区，仅区内部拖拽/Alt+↑↓重排、行内编辑、转 Steer
  └─┴─────────────────────────────────────────────────────────────────────────────────┴─┘
  ┌───────────────────────────────────────────────────────────────────────────────────┐
  │ [📁 navis-repo 禁删 🛡6 ▾]   [🖼 error-shot.png 420KB ×]  [📄 spec.pdf 28页 ×]    │ ← 挂载与多模态附件条
  ├───────────────────────────────────────────────────────────────────────────────────┤
  │ 先别修改 K8sYaml，优先检查一下 ApprovalCard 的快捷键逻辑...                        │ ← 动态 Placeholder 提示键位
  │                                                                                   │
  │ [+] [📁] [✦ 4 技能]        [◔ 64%]  [🧠 claude-sonnet-4 · 高思考 ▾] [🛡 帮我批准 ▾] │
  │                            [↳ 引导 Mod+↵] [＋排队 ↵] │ [■ 停止]                    │ ← 明确区分引导/排队/停止
  └───────────────────────────────────────────────────────────────────────────────────┘

【Stop 中断或启动前失败后的队列暂停态（paused: true）— unwinding 期间按钮禁用，结清广播后自动恢复】
  ┌───────────────────────────────────────────────────────────────────────────────────┐
  │ ⏸ 队列已暂停 · 2 条（可自由编辑、重排或删减，不会自动发送）  [▶ 继续发送下一条] [清空] │ ← unwinding=true 时禁用并显示「正在中止上一回合...」
  │ ⚠ 上次启动失败：API 租约已过期（消息与 2 个附件已保留，修复后可继续发送）            │ ← 启动前失败行内原因（R11）
  │ ├─────────────────────────────────────────────────────────────────────────────────┤
  │ │ ⋮⋮  1. 修复完成后顺便跑一遍 npm run check [📎2]  [↳ 立即引导 (已禁用)] [✏] [×]  │ ← 恢复 status="queued"，附件完整保留，禁用转 Steer
  │ │ ⋮⋮  2. 生成一份本次改动的 PR 说明写入 outputs/pr.md [↳ 立即引导 (已禁用)] [✏] [×] │
  └─┴─────────────────────────────────────────────────────────────────────────────────┴─┘
```

#### 交互细节与防误触契约

1. **流式期键盘直觉明确化**：
   - 流式期内，输入框下方或右侧按钮直接标明微键位提示：`Mod+↵ 立即引导`、`↵ 加入后续队列`（当 `sendKey === "mod+enter"` 时自动对称调整，始终保持“主发送键=排队、修饰键+发送=立即引导”或允许在设置中切换默认流式键位偏好）；
   - 成功注入的 Steering 消息在对话流中以**紧凑右侧引导芯片**呈现（带 `↳ 实时引导` 徽标与时间戳），与完整新回合的用户气泡形成视觉区分，清晰传达“这是在回合中途插入的指令”。
2. **Follow-Up 队列托盘核心操作、`"starting"` 预检出队、`Stop` 迟到回调防线与 `handled` 收尾契约（R11）**：
   - **两阶段确认出队（`queued → starting → committed pop`）**：`NavisQueueCoordinator` 独占出队权，必须等待当前 `turnId` 发射 `turn.done` 且下一轮 Renderer Transport 订阅握手就绪后，先将队首由 `status: "queued"` 切换为 **`status: "starting"`**（行内渲染轻量 **`启动中…`** 徽标并锁定该行编辑/拖拽/删除，**绝不在 `session.prompt()` 确认启动前就将其从队列移除**）；**仅当该未取消的当前 `turnId` 尝试收到确认启动信号（`preflightResult("started")` / `turn_start`）后**，才正式提交出队并播放退出动画；
   - **启动前失败安全恢复、迟到 `onStarted` 阻断、收尾广播 (`unwinding`/`canResume`)、无重复消息回滚与 `handled` 收尾**：
     - **鉴权等待期 `Stop`、迟到 `onStarted` 阻断与无重复消息回滚**：协调器在启动前保存 `preStartLeafId` 并按 `turnId` 追踪取消状态。若在 `status === "starting"` 阶段发生租约过期、鉴权/预检抛错或在 `prompt()` 鉴权等待期间点击 `Stop`，即使随后迟到触发 `preflightResult("started")`，回调也**绝不抛错、绝不移出队首，并立即执行迟到 `session.abort()`**（与首次 Stop 中止分开统计，保证取消尝试 0 真实网络请求、0 工具执行）。同时隔离该已取消尝试的事件流，待旧运行退出后把 Pi 可能追加至会话树的泄漏用户条目回滚回 `preStartLeafId` 并调用 `session.refreshContext()` 刷新模型投影——确保无论 Stop 后直接重启，还是恢复继续发送后再重启，活跃分支、Renderer 时间线与模型输入中该条消息的正文与附件**严格仅出现 1 次（单份 `[probe]`，绝不重复成 `[probe, probe]`）**；
     - **收尾态透传与自动解除禁用（`queue.updated.unwinding` / `canResume`）**：旧取消尝试收尾期间，协调器通过 `queue.updated({ unwinding: true, canResume: false })` 透传收尾状态，`ComposerQueueBar` 将 `[▶ 继续发送下一条]` 置为 `disabled={unwinding || canResume === false}` 并展示 **`正在中止上一回合...`** 状态提示；旧尝试在 `finally` 彻底结清并完成分支回滚后，协调器**必须再次广播 `queue.updated({ unwinding: false, canResume: true })`**，前端按钮随之自动恢复可点击，确保恢复后严格仅执行一次；
     - **无损恢复与 `handled`/未启动防卡死**：启动前失败或取消时，协调器将队首从 `"starting"` 原位恢复为 `"queued"`（**完整保留文本内容与全部 `attachments`**）、置 **`paused: true`** 并在托盘顶部展示行内错误原因、按 `turnId` 发射唯一幂等 `turn.done({ turnId, status: "failed" | "cancelled", error })`。当 `prompt()` 走 **`preflightResult("handled")`** 或正常返回却未触发 `"started"` 时，同样立即退出 `"starting"` 状态并收尾发射 1 次终态事件（**绝不将队首卡死在 `"starting"` 且 `0` 次 `turn.done`**）。相反，一旦确认启动进入回合后发生**启动后失败**（模型中途流错误），该消息已作为正式回合提交，**严禁盲目自动重新入队或重发**，应由用户在对话错误卡上决定是否重试；
   - **拖拽与键盘重排（锁定 `"starting"` 项与可移动 `queued` 切片分离）**：左侧 `⋮⋮` 手柄支持拖拽调序（Motion `Reorder.Group` 弹性落位），聚焦可移动条目时支持 `Alt+↑/↓` 无鼠标重排。**`ComposerQueueBar` 将 `status === "starting"` / `steering` 锁定项置于独立置顶列表，与可移动 `queued` 切片物理分离**：在 `[A:starting, B:queued, C:queued]` 中对首条可移动项 `B` 按 `Alt+↑` 必须为空操作（绝不发出 `["B", "A", "C"]`），拖拽亦仅允许在可移动 `[B, C]` 内调序并保持 `A` 始终锁定于首位；Worker 端 `reorderQueue` 同步校验锁定项位置，严禁将任何 `"starting"` 项移出其锁定索引；
   - **行内编辑**：点击 `[✏]` 或双击条目文字原地切换为单行/多行编辑器，`Enter` 保存、`Esc` 取消；
   - **转为立即引导（Promote to Steer）的流式态门禁**：仅当 `isStreaming === true`（存在活动流式回合）且条目 `status === "queued"` 时启用 `[↳ 立即引导]`，注入中按钮呈微脉冲防重入，成功后移出队列；**当无活动流式回合（如 `Queue_Paused` / `Idle`）时，`[↳ 立即引导]` 必须处于禁用态并展示提示**（Tooltip：`"当前无正在运行的流式回合，无法转为引导；请点击「继续发送下一条」作为新回合发出"`），同时后端亦硬拒绝无活动回合的 `promote_queued_to_steer` 请求；
   - **队列暂停保护（`paused: true` 不可因单条编辑/删除而误恢复）**：用户点击 **`[■ 停止]`** 中断当前回合或发生启动前失败时，若队列非空则立即置为 `paused: true` 并保留全部待发消息及附件。**处于暂停态期间，用户删除单个非末条、行内编辑或重排队列项后，剩余条目必须继续保持 `paused: true`，绝不自动恢复发送！** 仅以下两种方式结束暂停：① 用户显式点击 **`[▶ 继续发送下一条]`** 恢复出队；② 用户删除最后一条或点击 `[清空]` 使队列归零回到 `Idle`。
3. **干净的 `Stop` / `Esc` 中断层级（Clean Interrupt Hierarchy，与 R13 优先级矩阵严格一致）**：
   - **层级 1（弹层与内联编辑）**：若当前打开任意 Modal / Command Palette / Popover / Slash 菜单，或审批卡正处于 Channel B `updatedInput` 内联编辑态 → 单次 `Esc` **仅关闭顶层弹层或退出参数编辑态**（绝不拒绝审批或停止生成）；
   - **层级 2（审批快捷键仲裁）**：若无上述弹层/编辑态且 `activeApprovalId !== null`（且焦点不在 Composer / `.xterm` / `.monaco-editor` 内） → 单次 `Esc` 拒绝该唯一 `activeApprovalId` 目标审批卡；
   - **层级 3（流式中止）**：若会话正在流式执行且焦点在 Composer（无 Slash 菜单）或画布空闲态 →
     - 单次 `Esc` 在 Composer 底部显示 `800ms` 轻量提示：`再按一次 Esc 停止当前生成`；
     - `800ms` 内第二次 `Esc`（**Double-Esc**）或随时按下 **`Mod+.`** 或点击红色 **`[■ 停止]`** → 立即触发安全中止，保留已输出文本与已完成工具步骤，若队列非空则切入 `Queue_Paused`，同步触发待决审批的 `cancelled` 终态收敛，并收尾发射完整 `turn.done`。

---

### 5.2 Pi JSONL Tree 会话分支与持久化 UX（R10）

Pi 原生 `SessionManager` 以持久化 JSONL 树（每条记录含 `id` 与 `parentId`）存储对话历史，彻底替代当前重启即丢的内存态 `branchStore`（`sessionChatRegistry.ts:11`）。由于 Pi 1.10.0 `agent-session.ts:385` 的 `navigateTree(targetEntryId)` 对 `user` / `custom_message` 节点会返回其**父节点**并提取 `editorText`（首条用户消息的父节点甚至为 `null`），前后端必须严格分离 **「查看 / 切换分支」** 与 **「编辑历史消息」** 两条路径，并共同遵守四项持久化契约：
- **固定路径绑定**：每个 Cowork 会话显式打开并绑定固定 `<workspaceDir>/pi-session.jsonl`（不采用 `SessionManager.create()` 自动生成的带时间戳文件名），统一新建、旧会话迁移与重启重开路径；
- **「查看 / 切换分支」解析实际展示叶节点（严禁持久化 `null`）**：通过消息下方 `◀ m / n ▶` 或 `/tree` 单击节点切换分支时，不直接将用户消息 ID 裸传给 `navigateTree()` 回退父节点，而是经 **`resolveBranchDisplayLeaf(sessionManager, targetEntryId)`** 解析该分支实际要展示的叶节点（如沿该分支定位最新助手/工具叶节点；若点击的是首条用户消息且父节点为 `null`，显式保留有效分支展示叶节点，**绝不将 `null` 持久化为 `activeLeafId`**），随后将解析后的有效 `activeLeafId` 即时写入 `session.json`；**即使用户切回旧分支后未发送任何新消息就直接重启 Electron**，重开时仍从 `session.json` 校验并恢复 `activeLeafId` 再重建对话视图与模型上下文，绝不回弹到 JSONL 末尾；
- **「编辑历史消息」与「重新生成」共用启动前回滚契约（`regenerateTurn` / `editAndResend` Pre-Start Rollback）**：
  - 仅当用户显式点击历史用户气泡底部的 **`[编辑]`**（或在 `/tree` 节点菜单显式选择「编辑并重发」）时，才走编辑历史消息流——提取该消息的 `editorText` 与原附件预填至 Composer，**在用户真正确认重发之前绝不改写当前活跃叶节点与 `activeLeafId`**；若用户点击「取消编辑」或按 `Esc` 放弃，当前对话视图与活跃叶节点保持原封不动；
  - 无论是 **`regenerateTurn`（助手重试 / 换模型重试）** 还是 **`editAndResend`（编辑重发）**，执行前均须先快照原 **`previousLeafId`**，切往目标父节点（含首条消息 `parentId: null`）后**直接调用 Pi 1.10.0 原生 `session.refreshContext()`** 同步刷新 `agent.state.messages`（确保进入 `prompt()` 前压缩水位判断与上下文投影已是目标分支，严禁依赖不存在的虚构刷新方法）。**若在真正写入新消息前的预检/鉴权阶段失败**，后端必须立即回滚至 `previousLeafId` 并再次直接调用 **`session.refreshContext()`** 恢复原模型上下文，**严禁将祖先节点或 `null` 持久化进 `session.json`，亦严禁广播虚假的 `session.tree.updated` 分支切换事件**——前端原时间线、活跃分支与重启后上下文保持 100% 不变，仅呈现清晰的失败恢复提示；
- **独立会话 Fork（零源会话污染）**：Fork 操作由独立的 `SessionManager` 与目标新会话工作区承接，**绝不修改源会话的内存状态、会话 ID、活跃叶节点或写入文件路径**，确保 Fork 后源会话与新会话各自继续对话时记录文件、会话 ID 与检索归属完全隔离。

#### 1. 双向内联分支导航器（User + Assistant 均支持）

```text
                                ┌───────────────────────────────────────────────┐
                                │ 改用只读方式先统计所有命名空间的异常 Pod 数量   │
                                └───────────────────────────────────────────────┘
                                  ◀ 2 / 2 ▶   14:25   复制   编辑   ⑂ 从此分叉   ← User 分支切换器（Edit-and-Resend 生成）

  已查询 1 个集群，共发现 3 个异常 Pod                                       [▸]

  根据只读检查结果，当前 `payments` 命名空间共有 3 个处于 `CrashLoopBackOff` 的 Pod...

  复制  纯文本  ↻ 重试 [▾]  ⑂ 分叉  ◀ 2 / 3 ▶     4.2 秒 · ↑14.2K ↓680 · claude-sonnet-4 · 14:25
```

- **User 分支切换 vs 历史消息编辑（严格分离）**：
  - 点击用户消息底部的 `◀ m / n ▶` 属于 **「查看 / 切换分支」**，调用 `resolveBranchDisplayLeaf` 直接定位对应兄弟分支的展示叶节点并落盘有效 `activeLeafId`，不拉起编辑框；
  - 点击 **`[编辑]`** 属于 **「编辑历史消息」**，将原消息 `editorText` 与附件预填进 Composer（上方显示可取消的「正在编辑历史消息 · 取消」微条），支持增删附件；点击取消则活跃叶节点完好无损；确认重发后在原父节点下创建新 JSONL 子分支并更新 `activeLeafId`。
- **Assistant 分支（`Regenerate` + 模型/强度临时覆写 + 启动前失败回滚）**：
  - 点击 **`↻ 重试`** 走 `AgentSession` 完整外层回合流（共享 `turn.done` 终态语义）使用当前会话模型与思考强度重新生成并产生新兄弟节点（`◀ 3 / 3 ▶`）；若在鉴权/启动前即失败，立即回滚原 `previousLeafId` 与模型上下文，不持久化祖先/`null` 也不触发虚假分支切换；
  - 点击旁侧下拉箭头 **`[▾]`** 弹出紧凑菜单：**「切换模型或思考强度重试」**（无需改动会话全局模型，可直接用例如 `Opus · 极限思考` 或 `DeepSeek-R1` 重答同一问题，生成并排分支横向对比质量！）；每条分支在底部元数据栏清晰记录实际生成的 `model`、`effort`、耗时与费用。
- **Fork to New Session（从此处分叉独立会话）**：点击 **`⑂ 分叉`** 以独立新会话 ID 与独立工作区目录复制根节点至当前节点的 JSONL 路径（标题默认 `原会话标题 (分支)`），**源会话的消息树、活跃分支指针与写入文件原封不动**；自动跳转至新会话并在顶栏显示只读可点击溯源微标 `分叉自：排查支付服务 OOM`。

#### 2. 可视化 Session Tree 弹层 / Inspector 面板

通过点击分支计数胶囊、命令 `/tree` 或打开 `Inspector → 会话与上下文` 唤出：

```text
┌──────────────────────────────────────────────────────────────────────┐
│ ⑂ 会话分支树 · 共 3 条路径 · 当前：分支 #2                       [×] │
├──────────────────────────────────────────────────────────────────────┤
│  ● [根] 用户：排查 checkout-7d9f OOM 根因                             │
│  ├── ○ 助手 (sonnet-4 · 中) · 建议先扩容副本...                        │
│  │    └── ○ 用户：直接帮我生成 patch                                  │
│  ├── ◉ 助手 (opus-4 · 高) · 定位到连接池未释放...         [当前路径]   │
│  │    ├── ✂ [上下文压缩锚点 · 142K → 28K]                             │
│  │    └── ◉ 用户：改用只读方式先统计所有异常 Pod                       │
│  │         └── ◉ 助手 (sonnet-4) · 共发现 3 个异常 Pod    [活跃叶节点] │
│  └── ○ 助手 (deepseek-r1) · 分析 GC 日志...        [切换] [编辑] [⑂]  │
└──────────────────────────────────────────────────────────────────────┘
```

- 单击任意历史节点（含首条用户消息、编辑重发兄弟分支或助手回复）均执行 **「查看 / 切换分支」** 语义：经 `resolveBranchDisplayLeaf` 解析有效分支展示叶节点（对父节点为 `null` 的首条用户消息安全落到该分支有效叶节点，绝不把 `null` 写入 `activeLeafId`）并立即持久化至 `session.json`，无须发送新消息即可跨重启保真；
- 悬停用户节点明确提供 **`[切换至此分支]`**、**`[✏ 编辑重发]`**（独立编辑流，填充 `editorText` 且取消不改活跃叶节点）与 **`[⑂ 分叉为新会话]`** 三项独立操作；
- 压缩锚点（`✂ Compacted`）清晰标示在树上，让用户直观理解上下文摘要的生效位置。

---

### 5.3 Subagent Tree Card（跨供应商多智能体层级卡，R03 & R22 & R23）

针对 Pi 子会话编排器（每角色独立 Provider/Model/Effort/Lease Token、并发上限 4、`Explore`/`Plan`/`Review` 端到端 `readOnlySession: true` 只读收敛与非破坏性根会话身份登记、最终助手结果统一判别 `done`/`truncated`/`stopped`/`error` 四类终态、以及主子共享的鉴权等待期取消防线），设计层次清晰的树状卡片：

```text
┌───────────────────────────────────────────────────────────────────────────────────────┐
│ ⫘ 并发子智能体（5 个：1 运行中 · 1 已完成 · 1 已截断 · 1 失败 · 1 已停止） 44.2K tok [▾] │ ← ParallelSubagentGroup 头
├───────────────────────────────────────────────────────────────────────────────────────┤
│ ┃ [Explore 🔒] 检索审批快捷键与风险策略       [DeepSeek · deepseek-chat · low · 跨商]  │
│ ┃              ● 运行中 · 正在搜索 "allow_always" (6 次工具 · 8.2K tok · 14s) [■ 停止] │ ← 单子智能体实时步 + 独立停止
│ ┃ ─────────────────────────────────────────────────────────────────────────────────── │
│ ┃  │ ✓ Grep   "allow_always" in apps/desktop/src/renderer/                            │
│ ┃  │ ✓ Read   ApprovalCard.tsx (L1-L180)                                              │
│ ┃  │ ⊘ 只读拒绝 · k8s_get_resource(includeSecretValues:true) 触发敏感升级，已直接拦截  │ ← R03 零审批卡即时拒绝
│ ┃  │ ● Read   toolRiskPolicy.ts (L1-L250)                                             │
│ ├─────────────────────────────────────────────────────────────────────────────────────┤
│ ┃ [Plan 🔒]   梳理 K8s/SSH 诊断交接方案        [Google · gemini-2.5-pro · med · 跨商]  │
│ ┃              ✓ 已完成 (5 次工具 · 8.6K tok · $0.009 · 11.2s)                   [▸]  │ ← R22 stopReason:"stop" 干净绿标完成
│ ├─────────────────────────────────────────────────────────────────────────────────────┤
│ ┃ [Explore 🔒] 汇总全仓历史迁移日志            [Anthropic · claude-sonnet-4 · med]     │
│ ┃              ⚠ 已截断 · 未完成 (stopReason: length) · 已保留部分输出 (12.1K tok) [▸] │ ← R22 琥珀警告徽标，区别于绿标 done
│ ├─────────────────────────────────────────────────────────────────────────────────────┤
│ ┃ [Review 🔒] 审计 fsguard 提权审批边界        [Anthropic · claude-opus-4 · high]      │
│ ┃              ✕ 失败 · 400 Bad Request: invalid_request_error (11.6K tok · 6.4s) [▸] │ ← R22 error / 空 length / 缺终态消息
│ ├─────────────────────────────────────────────────────────────────────────────────────┤
│ ┃ [General]   核对命名空间配额变更影响         [OpenAI · gpt-5.1 · med · 跨商]         │
│ ┃              ■ 已停止 · 用户已手动中止该子任务 (3.7K tok · 9.1s)                [▸]  │ ← R23 鉴权等待期取消 0 请求，唯一 stopped
└───────────────────────────────────────────────────────────────────────────────────────┘
```

- **角色语义规范**（对齐零紫设计系统色板）：
  - `Explore`（松石绿 / `--sem-success` + `🔒` 只读锁）
  - `Plan`（钴蓝 / `--ws-k8s` + `🔒` 只读锁）
  - `Review`（**矿石灰蓝 `--sem-reasoning`** + `🔒` 只读锁，零紫色）
  - `General`（中性石板，完整权限；若触发 HITL 审批，卡片左条自动切换琥珀色 `var(--sem-warning)` 并显示 `[⚠ 等待审批 · 去处理 →]` 锚定按钮）
- **子任务四类终态（`done` / `truncated` / `stopped` / `error`）与输出截断 / 缺终态显式呈现（R22）**：
  - 每个子智能体在重试结束后，按本次运行的**最终助手消息**统一裁定唯一终态（同步驱动父任务工具结果与唯一 `subagent.done`，每个子任务有且仅有 1 个终态事件）：
    - **`done` 终态（绿色 `✓ 已完成`）**：**仅允许**最终助手消息具备本次运行的合法完成终止原因（`stopReason` 为 `"stop"` / `"end_turn"` / `"toolUse"`，含“先遇临时失败、经自动重试后成功恢复”场景）时呈现绿色 `✓ 已完成` 与最终结论；
    - **`truncated` 终态（琥珀警示 `⚠ 已截断 · 未完成 (stopReason: "length")`）**：当最终助手消息因达到输出上限以 `stopReason: "length"` 截断且存在部分输出时，父工具结果与 `subagent.done` 均透传 **`status: "truncated"`（附 `truncated: true`、`incomplete: true`、`stopReason: "length"`）**；`SubagentTreeCard` 左侧色条切换琥珀警告色 `var(--sem-warning)`、展示显式琥珀 **`已截断 · 未完成`** 徽标（与干净绿标 `✓ 已完成` 明确区分），并完整保留渲染已生成的部分正文，绝不静默伪装成干净 `done`；
    - **`error` 终态（红色 `✕ 失败`）**：以下三类场景均必须明确进入**红色错误终态**（左侧色条切为 `var(--sem-danger)`、状态徽标显示 `✕ 失败` 并直接透出可诊断错误信息），**严禁显示 `"Subagent completed."` 占位语，亦严禁复用先前轮次的旧助手文本误报为成功**：
      1. 最终助手消息以 `stopReason: "error"` 结束（如不可重试 `400` 或重试耗尽 `503`），即使 `prompt()` 未抛异常；
      2. 最终助手消息以 **`stopReason: "length"` 结束但正文为空**；
      3. **`prompt()` 返回却缺失本次运行的最终助手消息**（0 条本次助手 `message_end`）；
    - **`stopped` 终态（中性灰 `■ 已停止`）**：用户点击独立停止（`stop_task`）或父回合中止时收敛为中性灰 `■ 已停止`。
- **鉴权等待期取消防线（R23）**：
  - 主会话与子任务编排器共享按尝试粒度的取消守卫：无论在子任务鉴权等待期间触发**父回合中止（parent abort）**还是调用 **`stop_task`**，均在迟到启动、模型流入口与工具执行入口三处检查本次尝试的中止状态，并在清理前等待实际运行退出——严格保证**零真实模型出网请求、零工具调用、唯一 1 次 `subagent.done(status: "stopped")`、以及租约 / MCP 客户端 / 并发名额 100% 释放**。
- **只读子智能体非破坏性身份登记、外部 MCP 稳定来源映射与工作区失败关闭（R03）**：
  - 创建/恢复会话及派发子任务前，Main 通过**仅更新身份列的非破坏性登记操作（`RegisterSessionIdentity`）**向 Go `ops-daemon` 登记根会话，冲突时完整保留已有会话的 `title`、`model`、`profile`、`permissionMode`、`status`、`mounts` 元数据（根只读状态由 Main 根记录独占决定），且 Go 侧统一桥接 `SessionIDFromContext` 使 `ssh_tools_mutating.go` 等所有工具稳定读取可信根会话 ID（永不为空）；
  - `Explore` / `Plan` / `Review` 三类只读子智能体将可信的 `readOnlySession: true` 透传至 Worker 与 Go `ops-daemon`，且对第三方外部 MCP 仅按注册阶段保存的稳定 **`(serverId, rawToolName)`** 映射（`${serverId}:${rawToolName}`）核验只读白名单（不受服务显示改名或两个服务暴露同名工具的影响）；任何携带会话身份的请求一旦缺失根会话/工作区记录、目录为空或存储报错即失败关闭，绝不回退或列举共享 `sessions` 父目录；
  - 当任一只读子智能体尝试参数级风险升级调用（`k8s_get_resource(includeSecretValues: true)`、`ssh_sftp_read_text` 敏感路径、`ssh_exec_readonly` 非只读命令）时，**绝不弹出任何审批卡片**，而是在该子智能体步骤行内即时呈现 **`⊘ 只读拒绝`** 紧凑徽标与结构化拒绝原因，子智能体可据此改用合规只读手段继续执行；
  - 无论主会话用户在 UI 将权限模式切换为 `ask`、`auto` 还是 `bypass`，**均无法解除只读子智能体的 `readOnlySession` 硬锁**。
- **真实供应商透明化**：直接展示 `Provider · ModelId · Effort`，当子智能体使用了与主会话不同的供应商时展示精微的 `跨商`（跨供应商直连）芯片，兑现 Navis 的跨模型路由价值。
- **独立精确止损**：每张运行中的卡片右侧都有独立的 **`[■ 停止]`** 按钮，调用 `cowork.stopSubagent` 精准 `abort()` 该子会话，卡片状态收敛为中性灰 `已停止`，绝不打断主 Agent 与其他并发子智能体。

---

### 5.4 渐进式 Skills (`SKILL.md`)、`AGENTS.md`、Context Gauge 与 `/compact`

#### 1. 升级版 Slash Command Palette（`/`）

输入 `/` 即弹出分组式、支持模糊匹配（命令名、中文名、描述）与 `↑/↓/Enter/Tab/Esc` 全键盘操控的指令面板：

| 分组 | 命令 | 行为与交互反馈 |
| :--- | :--- | :--- |
| **上下文与分支** | `/compact [可选焦点]` | 手动触发 Pi 上下文摘要压缩；支持附带焦点说明（如 `/compact 保留 K8s YAML 与排查结论`），执行中展示压缩状态与 Token 节省结果（`148K → 34K, -77%`） |
| | `/context` | 立即展开 `Inspector → 会话与上下文`，查看精确 Token 构成、`AGENTS.md` 与已加载技能 |
| | `/tree` | 打开可视化 JSONL 会话分支树弹窗 |
| | `/fork` | 从当前节点分叉出独立新会话 |
| **渐进式技能 (`SKILL.md`)** | `/skill:<id>`（动态列出所有已启用技能） | 向当前草稿插入技能激活芯片（如 `[✦ k8s-incident-triage]`），发送时显式指示 Pi 优先读取该 `SKILL.md` 并执行其工作流 |
| **工作区与运维上下文** | `/mount` | 直接调起原生目录选择器挂载新工作文件夹 |
| | `/k8s` / `/ssh` | 快速选择并附带当前活跃 K8s 集群/资源或 SSH 主机上下文胶囊 |
| **模型与会话** | `/models` | 打开统一模型与思考强度面板 |
| | `/effort <off\|min\|low\|med\|high\|max>` | 零弹窗直接切换本会话思考强度 |
| | `/settings` / `/clear` | 打开设置弹窗 / 清空草稿与待发附件 |

#### 2. 交互式 Context Window 仪表（Context Gauge）

全面中文化并重设计 `ComposerContextGauge.tsx`（取代混杂英文的 `HoverCard`）：

```text
【Composer 触发按钮 — 3 级水位变色】
  < 70% :  [◔ 42%]   (中性/品牌环)
  70–81%:  [◑ 74%]   (琥珀环 · 提示即将触发自动工具输出裁剪)
  >= 82%:  [◕ 86%]   (深红环 · 提示即将触发自动 LLM 摘要压缩)

【点击或悬停展开的精密仪表弹层 (300px)】
┌──────────────────────────────────────────────────────────┐
│ 上下文窗口占用                         131.2K / 200K (66%)│
│ ┌──────────────────────────────────────────────────────┐ │
│ │████▓▓▓▓▓▓▓▓▓▓▓▓▓▒▒▒▒▒▒▒░░░│        │                 │ │ ← 分段占比条 + 70%/82% 虚线刻度
│ └──────────────────────────────────────────────────────┘ │
│                             ↑70%裁剪 ↑82%压缩             │
│  ■ 系统 / AGENTS.md / 技能     14.8K   (7.4%)  [查看 ▸]  │
│  ■ 对话历史消息                68.4K  (34.2%)            │
│  ■ 工具调用与输出缓存          39.6K  (19.8%)            │
│  ■ 思考推理                    8.4K   (4.2%)             │
├──────────────────────────────────────────────────────────┤
│ 最近一轮用量   输入 128K (缓存命中 82%) · 输出 3.2K       │
│ 累计估算费用   $0.0842 · claude-sonnet-4                 │
├──────────────────────────────────────────────────────────┤
│ [ ⊟ 立即压缩上下文 (/compact) ]           [查看分支树 ↗]  │
└──────────────────────────────────────────────────────────┘
```

- **`AGENTS.md` 与 Active Skill 透明化**：点击 `系统 / AGENTS.md / 技能 [查看 ▸]` 可直接预览当前工作区生效的 `AGENTS.md` 文件路径/摘要及已渐进激活的 `SKILL.md` 列表，消除“AI 到底读了哪些隐藏规则”的黑盒疑虑。

#### 3. `CodexPowerSlider` 思考强度控件工艺精炼

基于真实代码审计（`CodexPowerSlider.tsx:313-786`），**明确移除过度的 WebGL 12-Blob 紫色等离子着色器、14 颗随机尘埃粒子、16 束脉冲爆发、16 道彗星尾迹与 2D Canvas 分形闪电**，原因有三：
1. 强烈违背 Linear / Apple 级冷静精密仪器美学，沦为廉价紫色 AI 炫技；
2. 在弹窗打开时独占额外 WebGL 上下文，与 K8s/SSH xterm.js WebGL 终端抢占 GPU 资源；
3. 增加大量维护复杂度与高刷屏功耗。

**重构后的精密思考强度面板（`ModelThinkingPopover` + `PrecisionEffortSlider`）**：
- 保留**双视图平滑形变弹窗**（简洁思考强度调节 ↔ 模型供应商列表）与顶部三键布局（左侧大脑开关 / 中央模型切换 / 右侧设置入口）；
- 滑块改造成 **精密刻度磁吸滑轨**：
  - 严格依据当前模型的 `spec.supportedEfforts` 渲染有效档位（不支持思考的模型直接展示清晰提示「当前模型不支持可调思考强度」，避免虚假开关）；
  - 5 档零紫色温克制递进（对齐视觉设计系统：`极简 min` 石板灰 → `低 low` 青瓷绿 → `中 med` 深海霁青 → `高 high` 琥珀铜 → `极限 max` 赤铁红），刻度点磁吸吸附（弹簧物理参数对齐动效规范）；
  - `极限 (Max)` 档仅以克制的 `1px` 细光边 + 明确文字提示 `最大推理预算 · 消耗更多额度与响应时间` 表达，优雅且毫不喧宾夺主。

---

### 5.5 多模态 Composer（图片 & PDF 拖拽、粘贴与 `read_pdf` 闭环）

1. **智能拖拽识别（Smart Drop Overlay）**：
   - 拖入普通文件/图片/PDF → 全屏虚线落点提示 **`松开以上传 N 个文件到当前任务`**；
   - 拖入本地文件夹 → 自动识别并提示 **`松开以挂载文件夹到工作区（默认「可写禁删 rw」）`**，一步完成目录挂载。
2. **图片附件体验**：
   - 支持拖拽、文件选择与输入框直接 `Ctrl/Cmd+V` 粘贴剪贴板截图；
   - 在 Composer 附件条中渲染为 **`40×40px` 高清圆角缩略图卡片**（显示文件名 + 像素尺寸/大小，如 `screenshot.png · 420 KB`），单击弹出大图灯箱预览，右上角悬停 `×` 移除。
3. **PDF 附件与 `read_pdf` 进度闭环（Pi 专属）**：
   - 拖入或粘贴 PDF 后，宿主机后台立即执行轻量预处理（页数探测 + 文本索引 + 首页缩略图生成），附件芯片呈现完整生命周期状态：
     - `预处理中`：`[📄 architecture.pdf · 解析中… ⟳]`（禁用发送前仅阻塞 <300ms，大 PDF 允许先发送由 `read_pdf` 按需等待）；
     - `就绪`：`[📄 architecture.pdf · 28 页 · 4.2 MB ×]`（点击可在侧边快速浏览目录/页缩略图）；
     - `模型读取中`：当 Pi 调用 `read_pdf(file, pages="1-5")` 时，对应气泡附件芯片与 `TurnStatus` 联动显示微脉冲进度 **`正在阅读第 1–5 页 / 28`**；
     - `异常（如加密/损坏）`：红色微标 `[📄 locked.pdf · 已加密无法解析 ×]`，Tooltip 明确指引解锁后重新上传。

---

## 6. 键盘优先命令面板、快捷键矩阵、可访问性与全状态兜底

### 6.1 键盘优先命令面板（`CommandPalette` · `Mod+K`）

统一升级现有 `CommandPalette.tsx`，打造真正跨 Cowork / K8s / SSH 三工作区的中枢调度器：

| 触发前缀 | 过滤域 | 排序优先级与核心结果 |
| :--- | :--- | :--- |
| **无前缀（默认）** | 全域智能融合 | ① 当前工作区高频快捷动作 → ② 历史 Cowork 会话（标题 + 离线 `transcriptSearchWorker` 全文高亮片段） → ③ K8s 集群与最近访问资源 → ④ SSH 活跃终端与主机（输入 `user@host[:port]` 直接呈现「极速 SSH 连接」项） |
| **`>`** | 全局应用命令 | 切换工作区、新建任务、压缩上下文、打开分支树、分叉会话、开关侧栏/Inspector、切换主题、打开设置各子页 |
| **`@k8s`** | Kubernetes 专属 | 切换集群、过滤 Namespace、跳转 30+ 核心资源与动态 CRD、打开 Pod Exec / Port-Forwards / Helm / Audit |
| **`@ssh`** | Linux SSH 专属 | 活跃终端 Tab、全部主机、端口转发隧道、快捷命令库、连接中心、凭据库、并发会话、极速直连表达式 |
| **`/`** | Cowork 技能与会话树 | 所有已启用 `SKILL.md`（选中直接切回 Cowork 并插入草稿）、当前会话分支节点快速跳转 |

- **交互打磨**：底部新增常驻 `28px` 键位提示条（`↑↓ 选择 · ↵ 执行 · Tab 补全前缀 · Esc 关闭`）；列表项展示精确域色标图标与右侧快捷键 `<kbd>` 徽章；面板挂载仅在打开期间，关闭即彻底卸载并恢复原焦点元素。

---

### 6.2 完整跨平台快捷键矩阵（Windows vs macOS）

遵循 `lib/shortcuts.ts` 的作用域抑制铁律：当焦点位于 `.xterm`、`monaco-editor`、`input`、`textarea` 或 `[data-shortcut-recorder='true']` 时，仅放行明确豁免的组合键（如 `Mod+K`、`Esc` 关闭顶层 Modal，且绝不劫持终端内 `Ctrl+C` / `Ctrl+W` / `Ctrl+L`）。

| 功能域 | 动作 | Windows / Linux | macOS | 作用域与冲突说明 |
| :--- | :--- | :--- | :--- | :--- |
| **全局导航** | 打开命令面板 | `Ctrl + K` | `⌘ + K` | 全局（支持自定义覆盖） |
| | 切换至 Cowork 工作区 | `Ctrl + 1` | `⌘ + 1` | 全局（非 K8s Tab 聚焦态；K8s 内使用 `Alt+1..9` 切 Tab，彻底解决与工作区切换冲突！） |
| | 切换至 K8s 工作区 | `Ctrl + 2` | `⌘ + 2` | 全局 |
| | 切换至 SSH 工作区 | `Ctrl + 3` | `⌘ + 3` | 全局 |
| | 切换至技能与 MCP / 定时任务 | `Ctrl + 4` / `Ctrl + 5` | `⌘ + 4` / `⌘ + 5` | 全局 |
| | 收起 / 展开左侧导航栏 | `Ctrl + B` | `⌘ + B` | 全局 |
| | 收起 / 展开右侧 Inspector | `Ctrl + Shift + I` | `⌘ + ⇧ + I` | Cowork 视图 |
| | 打开 / 关闭设置 | `Ctrl + ,` | `⌘ + ,` | 全局 |
| | 聚焦 / 展开 Sonner 通知栈 | `Alt + T` | `⌥ + T` | 全局（对齐动效与通知规范） |
| | 设置页内搜索 | `Ctrl + F` | `⌘ + F` | Settings Modal 内 |
| **Cowork & Composer** | 新建任务会话 | `Ctrl + N` | `⌘ + N` | Cowork / 次级视图 |
| | 聚焦对话输入框 | `Ctrl + L` | `⌘ + L` | Cowork 视图 |
| | 发送消息（空闲态） | `Enter`（或 `Ctrl+Enter`） | `Enter`（或 `⌘+Enter`） | 遵循 `appSettings.sendKey`；IME 组合输入态严格忽略 |
| | 换行 | `Shift + Enter` | `⇧ + Enter` | Composer 内 |
| | **流式期：立即引导 (Steer)** | `Ctrl + Enter` | `⌘ + Enter` | 流式期且草稿非空，即时注入 Pi 下一步 |
| | **流式期：加入后续队列 (Follow-Up)** | `Enter` | `Enter` | 流式期且草稿非空，回合结束自动发送 |
| | **键盘重排 Follow-Up 队列** | `Alt + ↑ / ↓` | `⌥ + ↑ / ↓` | Follow-Up 队列条目聚焦态（无鼠标替代拖拽重排） |
| | **停止当前生成 / 中断回合** | `Ctrl + .` 或 `Esc × 2` | `⌘ + .` 或 `Esc × 2` | `Esc × 2` 限 `800ms` 内双击，防单按误停 |
| | 打开模型与思考强度面板 | `Ctrl + M` | `⌘ + M` | Cowork 视图 |
| | 循环切换权限模式 (`ask/auto`) | `Shift + Tab` | `⇧ + Tab` | Composer 聚焦且无 Slash 菜单（`bypass` 不可经循环误切，需手动选择） |
| | 打开会话分支树 (`/tree`) | `Ctrl + Shift + T` | `⌘ + ⇧ + T` | Cowork 视图 |
| **HITL 审批与决策**（仅限集中仲裁态 `activeApprovalId !== null`） | 批准本次（非破坏性） | `Ctrl + Enter` | `⌘ + Enter` | 唯一可见且激活的 `activeApprovalId` 审批卡（全分级废除裸 `1`/`2`/`Enter`；破坏性/PROD 须显式点击或先 Tab 聚焦按钮再按；Composer / 终端 / 编辑器聚焦或 Cowork 隐藏且抽屉关闭时绝不响应） |
| | 本会话允许（非破坏性/非 PROD/未改参） | `Ctrl + Shift + Enter` | `⌘ + ⇧ + Enter` | 唯一 `activeApprovalId` 审批卡（PROD、破坏性及改参后强制禁用） |
| | 切换参数编辑态（仅 Channel B） | `E` | `E` | 仅 Channel B `can_use_tool` 的 `activeApprovalId` 且未聚焦输入框/编辑器（Channel A/C 禁用） |
| | 展开 / 收起 Diff 预览 | `D` | `D` | 唯一 `activeApprovalId` 且未聚焦输入框/编辑器 |
| | 拒绝审批 / 取消追问 | `Esc` | `Esc` | 唯一 `activeApprovalId`（非内联编辑态、非模态/终端/编辑器/Composer 聚焦态）或可见决策卡 |
| | `ask_user` 快捷勾选选项 | `1` – `9` | `1` – `9` | 可见决策卡激活且未聚焦文本输入框 |
| **K8s & SSH 工作台** | K8s 快速切换集群 | `Ctrl + P` | `⌘ + P` | K8s 视图 |
| | 向右拆分面板 / 终端 | `Ctrl + \` | `⌘ + \` | K8s / SSH 视图 |
| | 关闭当前 Dockview 标签 | `Ctrl + W` | `⌘ + W` | K8s / SSH 非 `.xterm` 聚焦态 |
| | 切换组内第 1–9 个标签 | `Alt + 1` – `9` | `⌥ + 1` – `9` | K8s / SSH 视图（释放 `Mod+1/2/3` 给全局三工作区切换） |
| | 切换 K8s 底部 Dock | `Ctrl + J` | `⌘ + J` | K8s 视图 |

> **关键快捷键冲突修复**：现有 `K8sWorkspace.tsx:663` 占用了 `Ctrl+1..9` 切换 K8s 标签，导致无法在全局提供统一的三工作区快捷键。本规范将其迁移至 `Alt+1..9`（与常见多工作区工具一致），释放 **`Mod+1/2/3`** 给 **Cowork / K8s / SSH**，形成肌肉记忆级全局切换效率。

#### 6.2.1 快捷键冲突优先级仲裁矩阵（Shortcut Precedence Matrix — R13）

针对 Keep-Alive 三工作区（`inert` 隐藏保活）+ K8s/SSH `520px` 审批抽屉 + Channel B 内联参数编辑 + Composer + xterm.js + Monaco 编辑器 + Command Palette，前端通过单一全局 `ApprovalShortcutArbiter` 与 `lib/shortcuts.ts` 按以下**严格从高到低优先级**仲裁按键归属（高优先级命中后立即终止传递，**绝不穿透至低层或隐藏工作区**）：

| 优先级 | 当前焦点 / 表面上下文 | `activeApprovalId` 状态 | `Esc` 归属 | `Mod+Enter` 归属 | `Mod+Shift+Enter` 归属 | `E` / `D` 归属 | `Mod+K` / `Mod+.` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P0（最高）** | 顶层 Modal / `CommandPalette` / `SettingsModal` / `MonacoDiffModal` / 任意 `[role="dialog"]` / IME 组合态 | **挂起（`null`）** | 仅关闭当前顶层弹层并归还焦点（绝不触达审批卡或 Composer） | 弹层内部确认动作（IME 态忽略） | 忽略 | 弹层内部文本输入 | `Mod+K` 开关命令面板 |
| **P1** | `.xterm`（SSH / K8s Pod Exec 终端）或 `.monaco-editor`（YAML / 远程文件 / Diff 编辑器）聚焦 | **挂起（`null`）** | 原生透传给终端/编辑器（退出 Vim / 关闭补全提示，绝不触达审批卡） | 原生透传给终端/编辑器 | 原生透传 | 原生字符输入 | 仅放行显式豁免的 `Mod+K`；终端内 `Ctrl+C/W/L` 永不劫持 |
| **P2** | `ApprovalCard` Channel B **内联 `updatedInput` 参数编辑态** 或 拒绝原因 `<input>` 聚焦 | **卡级快捷键挂起（`null`）** | **退出参数编辑态**（或失焦拒绝原因框），**绝不直接拒绝审批** | 编辑态下触发「校验并提交改参」（走 R06 校验/风险复审）；拒绝原因框内提交带理由拒绝 | **禁用**（改参禁止 `allow_always`） | 原生字符输入 | `Mod+K` 豁免 |
| **P3** | Cowork `Composer` `<textarea>` 聚焦（Cowork 可见） | **挂起（避免输入碰撞；按 `F6` 跳入审批卡）** | 先关 Slash/Popover → 无弹层且流式态时触发 `Double-Esc (≤800ms)` 停止生成，**绝不静默拒绝上方未聚焦审批卡** | 流式且草稿非空：**立即引导 (Steer)**（严格优先于审批卡）；空闲态遵循 `sendKey` | 忽略 | 原生字符输入 | `Mod+K` 豁免；`Mod+.` 停止生成 |
| **P4** | **可见且激活的唯一 `ApprovalCard`**（Cowork 可见审批栈 或 K8s/SSH 打开的 `520px` 审批抽屉；焦点不在 P0–P3 且已过 `220ms` 全局交接冷却期 `now >= handoffLockUntil`） | **锁定至单一可见目标 ID**（仅该卡显示 `<kbd>`）：<br>• **Cowork（R13-1）**：优先返回当前 DOM 聚焦的可见卡片 `focusedApprovalId`（如 B），焦点不在卡片内才回退首卡 A；<br>• **抽屉（R13-2）**：仅 `focusLocation` 为 `"drawer-card"` / `"drawer-body"` 时返回抽屉卡片 ID；**焦点在关闭按钮/标题栏/背板（`"drawer-chrome"`）或抽屉外部时必返回 `null`** | 当 `activeApprovalId !== null` 拒绝该唯一目标卡；**在 K8s/SSH 抽屉焦点位于 `"drawer-chrome"`（如关闭按钮）时 `activeApprovalId === null`，`Esc` 仅干净关闭抽屉绝不拒绝卡片**；**`now < handoffLockUntil`（220ms 交接冷却期）时静默拦截防连按误伤顺位上浮卡（R13-3）** | 批准该唯一目标卡（Tier A/B 直接放行；Tier C 破坏性/PROD 须先聚焦红色主按钮再按） | `allow_always`（仅 Tier A/B 且非 PROD、未改参） | `E` 进入编辑（仅 Channel B）；`D` 切换 Diff 预览 | `Mod+K` 豁免；`Mod+.` 停止流式回合 |
| **P5** | Cowork 处于 Keep-Alive **隐藏/非激活态（`inert`）** 且 跨工作区审批抽屉处于**关闭态** | **严格为 `null`** | 由当前可见工作区（K8s/SSH）消费，**隐藏 Cowork 审批零响应** | 由当前可见工作区消费，**隐藏 Cowork 审批零响应** | 无审批响应 | 无审批响应 | 全局导航热键正常 |
| **P6（兜底）** | Cowork 主画布可见且空闲/流式（无 P0–P4 拦截） | `null`（无未决审批） | 流式态 `Double-Esc (≤800ms)` 停止生成 | 无审批响应 | 无 | 无 | `Mod+K` / `Mod+.` 生效 |

> **关键设计不变量**：全应用不存在任何分散在各 `ApprovalCard` 实例内的 `window.addEventListener("keydown")`（**必须在 Phase 1 启用 Keep-Alive 时同步移除 `ApprovalCard.tsx:125` 旧监听与 4 处 `isPrimary`，绝不推迟至 Phase 2**）；当 `Cowork` 存在未决审批、用户切换至 K8s/SSH 后，若未打开审批抽屉，`activeApprovalId` 必为 `null`，任何按键都绝对无法影响隐藏的 Cowork 审批；打开抽屉后，焦点位于关闭按钮/壳层控件（`drawer-chrome`）时 `activeApprovalId` 亦为 `null`，`Esc` 仅关抽屉；任意审批决策移除卡片后，全局 `220ms` 交接冷却锁 `handoffLockUntil` 阻断后续卡片的立即误触。

---

### 6.3 焦点管理与屏幕阅读器可访问性（A11y）

1. **语义化地标结构（Landmarks）**：
   - `<aside aria-label="主导航">`（Sidebar，内部按工作区切换 `<nav aria-label="工作区切换">` 与会话/资源列表）；
   - `<header role="banner">`（TitleBar，原生拖曳区外全部交互控件具备 `app-no-drag` 与清晰 `aria-label`）；
   - `<main aria-label="当前工作区主舞台">`（Cowork 内含 `<div role="log" aria-live="polite" aria-relevant="additions">`）；
   - `<aside aria-label="工作区检查器">`（InspectorDrawer，Tab 切换遵循 WAI-ARIA `tablist` / `tab` / `tabpanel` 与左右方向键切换）；
   - `ApprovalCard` 标记 `role="alertdialog"` + `aria-labelledby` + `aria-describedby`；高危审批出现时通过独立 `aria-live="assertive"` 区域播报摘要（如“生产环境删除操作等待审批”），但**不强行抢夺用户正在 Composer 键入中的焦点**，而是允许通过 `F6` 区域循环键一键跳入审批卡。
2. **焦点闭环（Focus Return & Trap）**：
   - 所有模态框（`CommandPalette`、`SettingsModal`、`MonacoDiffModal`、大视窗 Artifact 预览）实现严格焦点陷阱（Focus Trap），按 `Esc` 关闭后精准归还焦点至触发按钮；
   - `TurnStatusGroup`、`ToolStepRow`、`SubagentTreeCard` 沿用并统一 `useRestoreFocusOnClose`，折叠时若焦点位于面板内则自动回退到展开触发按钮；
   - 全站统一 `:focus-visible` `2px` 清晰轮廓环（严禁无替代样式的 `outline-none`）。
3. **减弱动态效果与对比度**：
   - 严格响应系统 `prefers-reduced-motion: reduce` 与应用内 `appSettings.reducedMotion === "reduced"`，关闭流式 Shimmer、`NavisBearingMark` 方位标旋转、滑块弹性与抽屉位移，保留瞬间透明度过渡；
   - 所有正文、标签、Diff 文字、PROD 警徽均满足 WCAG 2.1 AA（正文 `≥ 4.5:1`，大字/图标与状态边线 `≥ 3:1`），关键状态绝不仅靠颜色表达（必定伴随图标或明确文字标签）。

---

### 6.4 空态、首次引导（Onboarding）与异常恢复态设计

#### 1. 上下文感知的 Cowork 空态（Context-Aware Empty Stage）
- 升级 `ChatEmptyStage.tsx`：移除一成不变的静态建议列表，改为 **上下文动态感知推荐**：
  - 若当前已同步活跃 **K8s 集群**：前 2 项自动替换为「只读巡检 `<clusterName>` 异常 Pod 与 Warning Events」、「查看 `<clusterName>` 节点资源水位与驱逐风险」；
  - 若当前已同步活跃 **SSH 主机**：自动前置「只读诊断 `<hostAlias>` CPU/内存/磁盘与关键 systemd 服务」；
  - 若已挂载本地项目目录：前置「只读梳理 `<mountName>` 架构与潜在风险」、「审校近期 Git 改动」；
  - 保留「换一组」按钮并支持按住点击直接填充草稿聚焦输入。

#### 2. 首次启动 / 零模型配置引导（Zero-Config Onboarding）
- 当 `configuredProfiles.length === 0` 时：
  - Composer 保持可见不锁死，但原本的模型切换位置高亮呈现 **`[配置首个模型供应商 →]`** CTA，且输入框下方展示克制的 3 卡片快捷引导条：
    1. **云端 API 直连**（Anthropic / OpenAI / Gemini / DeepSeek / Kimi / GLM / Qwen / MiniMax — 4 原生协议零翻译）；
    2. **自建聚合网关**（LiteLLM / New API / One API / OpenRouter）；
    3. **本地离线模型**（Ollama / vLLM 一键探测零费用）。
  - 整个引导在 2 次点击内即可完成首条消息发送，绝不弹出多步强阻塞全屏向导。

#### 3. Micro-VM 启动态与无虚拟化降级态
- **VM 冷启动中**：Composer 左下角展示轻巧胶囊 `[⟳ 沙箱启动中… 3s]`，允许用户提前输入并发送消息（Worker 侧排队等待 VM 就绪，无需人工重试）；
- **硬件虚拟化不可用 / `cowork-svc` 未安装**：当工具需要沙箱而 VM 不可用时，弹出清晰、无恐吓文案的 **`LocalExecConsent` 安全确认卡**，明确说明本机沙箱仍受 Rust `@navis/native` `safe_fs` 路径硬隔离 + Windows Job Object + `hideGlobs` 保护，一键签署切换 `LocalExecutionBackend`，并在工具卡清晰标注 `[本机 Local]`。

#### 4. 网络 / API Lease / `ops-daemon` 异常恢复态
升级 `ChatMessageItem.tsx:632-680` 的单一红框错误卡，按错误根因提供精准可执行恢复按钮：

| 错误类型 | 卡片标题与清晰中文说明 | 快捷恢复操作组 |
| :--- | :--- | :--- |
| **凭据 / 余额 / 权限（401 / 402 / 403）** | `模型认证失败 [HTTP 401]` · API Key 无效或额度不足 | `[前往配置模型供应商 →]` `[切换其他模型重试]` |
| **限流 / 上游过载（429 / 503）** | `上游接口限流 [HTTP 429]` · 已尝试同协议重试仍受限 | `[立即重试]` `[切换备用模型重试]`（附带冷却倒计时） |
| **上下文超限（Context Overflow）** | `对话上下文超出当前模型窗口限制` | **`[⊟ 一键压缩上下文并重试]`**（一步自愈！） |
| **API Lease 过期 / `ops-daemon` 断连** | `本地网关连接中断` · 正在自动重连 `ops-daemon` | `[立即重连并重试]` `[打开开发者诊断]` |
| **工具沙箱异常（VM 崩溃 / 超时）** | `沙箱执行意外中断` · 已保留本轮此前全部输出 | `[重启沙箱并重试]` `[查看诊断日志]` |

---

## 7. 组件改造清单与前端验收矩阵

### 7.1 核心文件改造地图（面向工程实施）

| 动作 | 目标文件路径（`apps/desktop/src/renderer/src/` 及关联契约） | 核心改造内容 |
| :--- | :--- | :--- |
| **扩展契约** | `packages/ipc-contract/src/events.ts`, `schemas.ts` | 新增 `tool.delta`（Bash 实时 stdout/stderr）、`skill.activated`、`approval.requested` / `approval.updated`（Channel B 携带 `revision` + 必填 `confirmToken` + `validation_error`/`reconfirm_required`）、`approval.resolved`（携带 `approvalId` ↔ 每次执行内部生成不可覆写的唯一 `invocationId` 绑定 `taskScope` 及模型 `toolCallId`，以及四类终态 `approved`/`rejected`/`cancelled`/`timed_out`）、按 `action`（`approve`/`reconfirm`/`edit_and_approve`/`reject`）区分的 Channel B 用户决策联合体（强制带齐 `revision` + `confirmToken` 与单一规范授权范围字段 `decision`，禁止 `allowAlways` 双字段并存）、`PendingApproval.expiresAt` / `revision` / `confirmToken` 恢复快照字段、显式 `turnId` 回合边界与 `queue.updated.{unwinding, canResume}` / `QueuedMessageItem.status("queued" \| "starting")` / `lastStartError`、`readOnlySession` 可信身份透传（非破坏性 `RegisterSessionIdentity`）与外部 MCP `(serverId, rawToolName)` 映射、`subagent.done` 四类终态（`done`/`truncated` 含 `truncated: true`/`stopped`/`error` + `errorMessage`）、`session.json` 的 `activeLeafId` 与 `session.tree` / `branch` 接口、改参双参审计字段（`originalInput` / `editedInput`）、`DiagnosticContextAttachment` 结构化诊断字段 |
| **改造** | `components/Sidebar.tsx`, `components/TitleBar.tsx` | 实现折叠态自动上浮的常驻 Activity Switcher（`Compass`/`Hexagon`/`Terminal` + `layoutId="navis-workspace-pill"`，TitleBar `40px`，Sidebar `248/280/260px`）；新增 Cowork Context Pill（Active Cluster/Host Sync + PROD 隔离提示 + 开关 + 域语义返回芯片）；会话列表分组/置顶/筛选/分支微标；K8s/SSH TitleBar 审批抽屉扩宽至 `520px`、同步 `activeApprovalId` 归属并透传 `updatedInput`（仅 Channel B `can_use_tool` 启用编辑），徽标计数与 Cowork 共享单一 Store 终态源 |
| **改造** | `components/ssh/SshNavigator.tsx`, `SshWorkspace.tsx`, `SshTitleBarControls.tsx` | 合并 `SshLeftRailSection` 职责消除三竖栏拥挤；清理侧栏与顶栏重复入口；K8s/SSH 抽屉接入统一 `activeApprovalId` 仲裁 |
| **重构** | `components/turnStatus/ToolStepView.tsx`, `TurnStatusGroup.tsx`, `lib/modelConfig.ts` | 落地全三层工具渲染器与 `NavisBearingMark`（零 `ClaudeStarburst`）：Tier 1 全 10 项（Shiki 行号 `read`/`write`、Myers 多 hunk `edit`、`ls`、`find`、`grep`、流式/后台 `bash`、`read_pdf`、`webfetch` 规范化名与源站提示）、Tier 2（`hideGlobs` 护盾、Artifact 富预览、Skill 激活行、Cron `readOnlySession` 零审批拒绝步骤）、Tier 3（33 个 `ops-daemon /mcp` 工具 + `k8s_read_secret_values` 注册表、域徽标、3 级风险语法、`mcpModelOutput` 截断展开/分页、SSE 取消态与双参审计展示）+ 连续只读探索自动聚合 |
| **清理** | `components/ai-elements/tool.tsx` | 废弃移除未接入的英文默认模板组件，统一收口到 `turnStatus/` 体系 |
| **重构** | `components/ApprovalCard.tsx`, `components/CoworkWorkspace.tsx`, `components/chat/ChatEmptyStage.tsx`, `store/useAppStore.ts` | **Phase 1 启用 Keep-Alive 同步**移除全部 4 处静态 `isPrimary` 传参（`CoworkWorkspace`/`ChatEmptyStage`/`TitleBar`/`SshTitleBarControls`）与 `ApprovalCard.tsx:125` 分散 `window` keydown 监听，接入集中式 `activeApprovalId` / `resolveActiveApprovalId` 仲裁器（含 Cowork 聚焦优先 `R13-1`、抽屉 `drawer-chrome` 归 `null` `R13-2`、全局 220ms `handoffLockUntil` 交接冷却锁 `R13-3`）；3 级风险视觉语言（左侧 `3px` 语义导轨 `--accent`/`--sem-warning`/`--sem-danger`）；R02 PROD 与跨集群/主机 `sessionID:clusterId/hostId:toolName` 禁态/Tooltip 对齐；R05 `webfetch`/`WebFetch` 规范化判定、默认端口 `80`/`443` 与公开域名限制（`webFetch.ts:33–50`）、逐跳跨源重定向暂停确认与 `本会话允许访问 <origin>`（`scheme://host`）文案对齐；R06 停止 `useAppStore.ts:1712` Channel B 乐观移卡（保持 `validating`/`submitting` 态直到权威 `approval.resolved`），仅 Channel B 结构化 `updatedInput` 编辑 + 按 `action` 判别联合体与单一规范授权范围字段 `decision`（IPC 边界一次归一且拒矛盾字段、Worker 零逻辑或）+ 强制 `revision`/`confirmToken`（请求/更新/恢复快照/提交四路径齐备）+ `approval.updated` 原位更新 + 非法/矛盾载荷与过期版本硬拒 + 禁记 `allow_always` + 双参审计（Channel A/C 只读且服务端+Main 拒绝）；R07 内部生成不可覆写唯一 `invocationId`（绑定 `taskScope`、Go 拒重复活跃键覆盖、非空媒体 `data`/`mimeType` 校验）并发同名/同 `toolCallId` 取消隔离、`approval.resolved` 四类终态（`approved/rejected/cancelled/timed_out`）幂等收敛与 5 分钟倒计时；`fsguard` `upgrade_rwd` 透明解释卡与 `ElicitationCard` 升级 |
| **重构** | `components/composer/ComposerCard.tsx`, `ComposerQueueBar.tsx`, `ComposerAttachmentsBar.tsx`, `ComposerContextGauge.tsx`, `SlashCommandMenu.tsx` | 流式期 Steering (`Mod+Enter`) vs Follow-Up (`Enter`) 清晰分离；R11 为 `QueuedMessageItem` 增加 `status: "queued" \| "starting"` 与 `lastStartError`，消费 `queue.updated` 的 `unwinding` / `canResume`（旧取消尝试收尾期间禁用 `[▶ 继续发送下一条]` 提示 `"正在中止上一回合..."`，结清回滚泄漏用户条目后再次广播自动恢复可点击，确保恢复及重启仅 1 份消息）；严格 `turn.done` + 订阅握手后先置 `"starting"` 锁定置顶于独立列表、与可移动 `queued` 切片物理分离（拖拽与 `Alt+↑/↓` 严禁越过 `"starting"` 项，Worker `reorderQueue` 复核）、仅在未取消当前尝试收到 `preflightResult("started")` 确认提交出队，鉴权等待期 `Stop` 遇迟到 `onStarted` 绝不移出队首并立即迟到中止，`preflightResult("handled")` 或未启动正常返回绝不卡死在 `"starting"`，启动前失败恢复回 `paused: true` 保留正文及附件并展示行内错误 + 幂等关闭 `turnId`（启动后失败禁盲重发），Stop 暂停后删/改/重排保持 `paused: true`、无活动回合（`isStreaming === false`）禁用 `[↳ 立即引导]`；R03 `readOnlySession` 下权限模式选择器显式锁定不可越权；队列支持可移动区拖拽/`Alt+↑↓` 重排与行内编辑；`40px` 图片缩略图灯箱 + PDF 页数预处理与 `read_pdf` 进度联动；中文交互式 Context Gauge（四段占比 + 70%/82% 阈值线 + `AGENTS.md`/Skills 预览）；动态 `/skill:` 与 `/tree` `/fork` `/k8s` `/ssh` 命令面板 |
| **精炼** | `components/CodexPowerSlider.tsx`, `components/composer/ModelThinkingPopover.tsx` | **删除 WebGL 12-Blob 等离子 / 粒子 / 闪电特效**，重构为冷静精密 5 档磁吸滑块并按 `supportedEfforts` 动态收敛 |
| **升级** | `components/chat/ChatMessageItem.tsx`, `components/SubagentTreeCard.tsx`, `lib/chat/sessionChatRegistry.ts` | 接入 Pi JSONL 持久化树（R10）：固定 `pi-session.jsonl`、明确分离「查看/切换分支」（经 `resolveBranchDisplayLeaf` 解析展示叶节点，处理父节点为 `null` 的首条用户消息且绝不落盘 `null`）与「编辑历史消息」（填充 `editorText`，取消不改活跃叶节点）、`regenerateTurn` 与 `editAndResend` 切分支前与启动前失败回滚均直接调用 Pi 1.10.0 `session.refreshContext()`（鉴权失败时恢复原 `previousLeafId` 与 `agent.state.messages`，绝不落盘祖先/`null` 或广播虚假分支切换）、切换分支即时落盘 `activeLeafId` 至 `session.json` 跨重启保真、独立工作区 Fork 零源会话污染；User + Assistant 双向 `< m / n >` 分支导航、带模型/强度覆写且共享外层 `turn.done` 终态语义的 Regenerate、结构化诊断上下文附件卡、Artifact Delivery Grid、细分错误恢复卡；R22/R23 升级 `SubagentTreeCard` 显式区分四类终态：`done`（绿标正常完成）/ `truncated`（琥珀警告 `stopReason: "length"` 保留部分输出）/ `error`（红色错误，涵盖 `stopReason: "error"`、空 `length` 及缺最终助手消息，绝不显示 `"Subagent completed."` 或旧文本）/ `stopped`（含鉴权等待期取消 0 请求、唯一终态） |
| **升级** | `components/InspectorDrawer.tsx`, `components/WorkspaceChanges.tsx`, `components/TaskActivity.tsx` | 升级为 5 Tab Inspector（`工作区 / 产出物 / 变更 / 任务 / 会话与上下文`）；收编 `TaskActivity` 为单行 Running Strip + Inspector Tasks Tab；重构 `WorkspaceChanges` 样式与语法高亮 Diff；内置可视化 Session Tree |
| **新增** | `components/SessionTreePopover.tsx`, `components/chat/DiagnosticContextCard.tsx`, `components/turnStatus/OpsMcpToolView.tsx`, `components/turnStatus/UnifiedDiffView.tsx`, `lib/approvalShortcutArbiter.ts` | 独立高内聚视图与快捷键仲裁模块，保持单文件职责清晰可测试 |
| **升级** | `components/CommandPalette.tsx`, `lib/shortcuts.ts`, `components/k8s/K8sWorkspace.tsx` | 将全局三工作区切换绑定为 `Mod+1/2/3`，K8s/SSH 组内切 Tab 迁移为 `Alt+1..9`；落地 6.2.1 快捷键优先级仲裁矩阵（P0–P6）；补充 Pi 原生命令与 `/` 技能前缀 |
| **重构** | `apps/desktop/src/main/k8sBridge.ts`, `sshBridge.ts` | 将「Send to Cowork Diagnosis」由原始长文本拼接升级为结构化 `DiagnosticContextAttachment` + 简短用户意图 |

---

### 7.2 交互验收标准（Binary Pass/Fail Gates）

在后续分阶段实施中，以下 12 项作为前端交互与前后端协同契约交付的刚性二元验收门槛：

1. **折叠态工作区可达性**：按下 `Mod+B` 收起侧边栏后，TitleBar 左侧仍可见三工作区切换器且 `Mod+1/2/3` 可在 Cowork / K8s / SSH 间无损切换，活动流与终端不断连。
2. **跨区上下文零黑盒**：在 K8s 选中集群/命名空间或 SSH 连接主机后，切至 Cowork 顶栏可见实时 Context Pill，且可一键关闭同步；点击「AI 诊断」后用户气泡渲染紧凑结构化诊断卡而非百行原始日志墙。
3. **三层工具零原始 JSON 墙**：全部 10 项 Tier 1 工具（含 `ls`、`find`、`read_pdf`、多 hunk `edit`）、Tier 2 挂载/Skill/产出物与 33 个 Tier 3 `ops-daemon /mcp` 工具（含 `k8s_read_secret_values`）均命中专属渲染器；`edit` 展示真实行/词级 Unified & Split Diff；`bash` 运行中实时流式输出且正确转译 ANSI；`mcpModelOutput` 截断结果展示可展开/本地查看条。
4. **PROD 与跨集群隔离 + `webfetch` 默认端口限制与逐跳跨源重定向确认（R02 & R05）**：
   - 同一会话依次对 Dev 集群 A、Dev 集群 B 与 PROD 集群发起同类变更（如 `k8s_scale`）：在 Dev A 选择 `allow_always` 后，Dev B 仍须重新审批（绝不复用 A 的授权），PROD 连续两次均弹出完整审批卡且 `[🔒 本会话允许]` 为禁态并带原因 Tooltip；直接向审批接口提交 PROD `allow_always` 必须被 Go 服务端拒绝。
   - `webfetch` 与历史别名 `WebFetch` 首次访问公开外网均触发 Tier A 确认，卡片与 `allow_always` 文案明确标示 **`本会话允许访问 <origin>`**（标准默认端口 `scheme://host`）；保留非法域名（如 `https://a.example` / `https://b.example`）与显式非默认端口（如 `:8443`，对齐 `webFetch.ts:33–50`）在发请求和审批前直接预拒绝；允许合法公开源站 `https://a.example.com` 后，同源路径与同源重定向免弹窗，**跨源重定向至未授权合法公开源站 `https://b.example.com` 时在发出下一跳前暂停并弹出确认（「跳转至新域名 `https://b.example.com`，需确认是否继续；拒绝后不向 `https://b.example.com` 发起请求」），拒绝后 `b.example.com` 收到 0 次 HTTP 请求，批准后收到 1 次并正常完成**。
5. **只读 Cron、非破坏性根会话身份登记、外部 MCP 稳定来源白名单与工作区失败关闭（R03）**：在只读 Cron 巡检与只读子智能体（`Explore` / `Plan` / `Review`）下分别触发 `k8s_get_resource(includeSecretValues: true)`、`ssh_sftp_read_text` 敏感路径与 `ssh_exec_readonly` 非只读命令，验证**零执行、零审批卡**、立即在步骤行呈现结构化只读拒绝原因；合法只读巡检正常完成；在 UI 切换 `ask`/`auto`/`bypass` 权限模式无法解除 `readOnlySession`；验证对已有自定义元数据的会话连续执行 `RegisterSessionIdentity` 不覆盖标题/模型/挂载/权限且 Go 审批与审计经 `SessionIDFromContext` 读到同一可信根 ID；验证两个外部 MCP 暴露同名工具及服务改名时仅允许注册映射 `${serverId}:${rawToolName}` 命中的指定来源；同时验证携带会话身份的请求在缺失根会话/工作区记录、空目录或存储报错时**失败关闭直接拒绝，绝不回退或列举共享 `sessions` 父目录**。
6. **Channel B 按 `action` 判别联合体 + 单一规范范围字段 `decision` + 强制 `confirmToken`/`revision`、非乐观移卡与四类终态幂等收敛（R06 & R07）**：
   - Channel A（`mcp_mutating`）与 Channel C（`upgrade_rwd`）不渲染改参入口，且 Go 服务端 / Electron Main 拒绝携带 `updatedInput` 的决策；
   - Channel B（`can_use_tool`）在 `approval.requested`、`approval.updated`、`PendingApproval` 恢复快照与决策提交路径全链路携带 `revision` 与必填 `confirmToken`，**Renderer → Main → Worker 仅保留单一规范授权范围字段 `decision`**（历史 `allowAlways` 仅在 Main IPC 边界转换一次，冲突输入直接返回校验错误并拒收，零执行、零缓存、卡片保持可操作）；
   - Channel B 提交决策后 Store **禁止乐观移卡**（修复 `useAppStore.ts:1712`），卡片保持 `"validating"` / `"submitting"` 态直到权威 `approval.resolved`；消费 `approval.updated` 原位展示非法 Schema/越界路径行内错误（保持原 `revision` 与 `confirmToken`，不关闭、不广播批准）或风险升级二次确认（递增 `revision++`、轮换 `confirmToken` 并保持 `editableInput: true`）；**逐项验证矛盾范围字段（`decision: "allow", allowAlways: true` 与 `decision: "allow_always", allowAlways: false`）、缺/错 `confirmToken`、缺 `action`、普通 `action: "approve"` 夹带 `updatedInput`（含 `allow_always`）、`action: "reconfirm"` 夹带 `updatedInput`、`action: "edit_and_approve"` 请求 `allow_always` 及视图 B 迟到过期 `revision: 1` 批准均被硬拒（零执行、零缓存写入、零 `approved` 终态，卡片保持可操作）**；合法显式 `action: "reconfirm"`（携带最新 `revision` + `confirmToken`）仅执行一次，且步骤详情与审计面板同时展示原始参数与修改后参数。
   - 分别测试四类终态（`approved` / `rejected` / `cancelled` / `timed_out`）、跨工作区决策、**`Stop` 与点击 `允许` 同时发生**、内部生成不可覆写 `invocationId`（Go 拒重复活跃键覆盖）及非空媒体 `data`/`mimeType` 校验、以及 **2 个并发兄弟任务执行同名工具且故意使用相同模型 `toolCallId`（如 `call_1`）仅取消其中 1 个**：验证每次执行由唯一 `invocationId`（绑定 `taskScope`）精确隔离，A 对应 Go 等待器及时退出、零误执行、产生唯一 `cancelled` 终态且迟到取消不影响后续调用，兄弟 B 审批卡不受影响可正常批准并仅执行一次；Cowork 内联卡片、K8s/SSH 顶栏抽屉与徽标计数 100% 一致、零僵尸卡。
7. **`fsguard` 提权透明闭环**：触发 `fs_delete_blocked` 后清晰展示被拦截目录、路径与 `rw` 原因，批准 `upgrade_rwd` 后挂载芯片即时变为琥珀警示标（`--sem-warning`）的 `可删 rwd` 并支持一键「降回禁删 (rw)」。
8. **Steering / Follow-Up / `"starting"` 锁定区重排 / 收尾广播 / 无重复消息回滚 / Stop 状态机闭环（R11）**：
   - 连续排队 2 条 Follow-Up（含附件）并测试自动重试与手动重新生成，验证出队严格等待 `turn.done` + 订阅握手后先置 **`status: "starting"`**（置顶锁定于独立列表，不提前移出），在 `[A:starting, B:queued, C:queued]` 中对 `B` 按 `Alt+↑` 或拖拽均严禁越过 `A`（绝不发出 `["B", "A", "C"]`；Worker `reorderQueue` 同步校验），仅在未取消当前尝试收到 `preflightResult("started")` 确认提交出队，每轮仅一个 `turn.done`、零丢首段、零混轮；
   - 注入启动前失败（租约过期、鉴权/预检抛错、**鉴权等待期点击 `Stop` 后迟到回调 `preflightResult("started")`**、`preflightResult("handled")` 与正常返回未启动、重复握手）：验证 `Stop` 期间 `queue.updated` 广播 `unwinding: true / canResume: false` 禁用 `[▶ 继续发送下一条]`（展示 `"正在中止上一回合..."`），迟到 `onStarted` 绝不抛错、绝不移出队首并独立执行迟到中止，旧尝试退出后回滚泄漏用户条目并调用 `session.refreshContext()`、于 `finally` 再次广播 `queue.updated(unwinding: false, canResume: true)` 自动恢复按钮可点击；队首从 `"starting"` 恢复回 `"queued"` 且**正文与附件 100% 保留**、队列切入 `paused: true` 并展示行内错误原因、对应 `turnId` 发射唯一 `turn.done`；`handled` 与未启动正常返回绝不留项卡死在 `"starting"`；显式点击 `[▶ 继续发送下一条]` 并覆盖直接重启与恢复后再重启，核对活跃分支、时间线与模型输入中该消息正文与附件**仅出现 1 次（绝不重复 `[probe, probe]`）**；验证启动后流错误不会盲目重新入队；
   - 点击 `Stop` 中断后队列切入 `paused: true`：暂停态下删除第 1 条、行内编辑或重排剩余条目后静置等待，确认**绝不自动恢复发送**，且无活动流式回合时 `[↳ 立即引导]` 处于禁用不可用态（后端亦拒）；仅显式点击 `[▶ 继续发送下一条]` 才恢复出队，或删光最后一条时队列清空回 `Idle`。
9. **Pi JSONL 树分支查看/编辑分离、真实 `session.refreshContext()`、启动前失败回滚、跨重启保真与独立 Fork（R10）**：分别点击 **首条用户消息（父节点为 `null`）**、**编辑重发生成的兄弟分支** 与 **助手回复节点** 执行「查看/切换分支」（经 `resolveBranchDisplayLeaf` 解析有效叶节点，绝不持久化 `null`），**不发送任何新消息立即重启 Electron**，比对界面展示、持久化的 `activeLeafId` 与下一次模型上下文 100% 一致；点击 `[编辑]` 填充 `editorText` 后取消编辑，确认活跃叶节点与 `activeLeafId` 完好无损；分别对**首条消息（`parent: null`）与中间消息**在 `regenerateTurn` / `editAndResend` 鉴权阶段注入失败并立即重启，验证切分支进入 `prompt()` 前与回滚后均直接经 Pi 1.10.0 `session.refreshContext()` 刷新 `agent.state.messages`，原 `previousLeafId`、时间线与下次模型上下文均已回滚一致且零虚假 `session.tree.updated` 事件；执行 Fork 后分别在源会话和新会话继续发消息，核验两个会话的 `pi-session.jsonl` 新增记录、会话 ID 与检索归属完全独立、零相互污染。
10. **冷静工艺验证**：`CodexPowerSlider` 彻底零 WebGL 等离子/闪电代码且推理 5 档采用零紫色谱；Context Gauge 清晰展示四段占比与 70%/82% 阈值线且全中文无杂词；拖入 PDF 展示页数并在 `read_pdf` 调用时同步高亮页码进度。
11. **单子智能体精准控制、输出截断 / 缺终态保真与鉴权等待期取消零启动（R22 & R23）**：并发运行 2+ 跨供应商 Subagent 时，卡片显示真实 `Provider · Model · Effort` 与 Token/Cost，停止单个子智能体不影响主回合及其他子任务；覆盖**不可重试 `400`、重试耗尽、先失败后重试成功、已有旧助手正文后最终轮次 `stopReason: "error"`、含部分正文的 `stopReason: "length"`、空正文 `stopReason: "length"`、缺失最终助手消息、以及鉴权等待期间父回合中止与 `stop_task` 取消**全部场景——验证每个子任务仅发射 1 个终态：含部分输出截断时呈现琥珀 `已截断 · 未完成` 徽标并保留部分正文（与绿标 `done` 区分）；`error`、空 `length` 与缺终态消息呈现红色可诊断错误（绝不显示 `"Subagent completed."` 或复用旧文本）；鉴权等待期取消后 0 模型流请求、0 工具调用、唯一 `stopped` 终态且租约/MCP/并发名额全部释放。
12. **多工作区审批快捷键仲裁与 A11y 闭环（R13）**：
    - 验证 **Phase 1 启用 Keep-Alive 同步**移除 `ApprovalCard.tsx:125` `window` keydown 监听与全部 4 处 `isPrimary` 传参；
    - 覆盖 3 项核心仲裁断言与连按/切区/抽屉关闭回归：① **R13-1**：Cowork 显示卡片 A、B 且 DOM 焦点在 B 时，`resolveActiveApprovalId` 返回 `"B"`，按 `Mod+Enter`/`Esc` 仅作用于 B；② **R13-2**：SSH/K8s 打开 `520px` 审批抽屉显示 A、B 且焦点在抽屉关闭按钮（`focusLocation === "drawer-chrome"`）时，返回 `null`，按 `Esc` 仅关闭抽屉、卡片 A `decideApproval` 调用 `= 0`；③ **R13-3**：卡片 A 触发决策并立即移除、卡片 B 升至索引 `0` 后在 `220ms` 交接冷却期内（`now < handoffLockUntil`），返回 `null`、连按不误触 B，满 220ms 后再交接给 B；
    - 在 Cowork 存在未决审批卡时切换至 SSH 或 K8s（Cowork 挂 `inert` 保活隐藏），关闭弹层或在 `.xterm` / `.monaco-editor` 中按下 `Esc` / `Mod+Enter` / `E` / `D`，验证 `activeApprovalId === null` 且隐藏审批 `decideApproval` 调用 `= 0`；Channel B 内联编辑态按 `Esc` 仅退出编辑不拒绝审批；Cowork Composer 聚焦且草稿非空时按 `Mod+Enter` 执行 Steer 而非放行审批；全站弹窗与折叠区满足焦点闭环与 `prefers-reduced-motion` 降级。

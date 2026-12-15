# Plan: Navis K8s 多集群管理全栈架构与分阶段实施计划

- 日期：2026-12-15
- 状态：已完成 M1–M4 全栈开发与验证（用户拍板全部采用第 7 节推荐选项 A）
- 离线逆向索引：[lens-k8s-architecture-map.md](../../docs/references/lens-k8s-architecture-map.md)
- 目标：
  1. 吸收 Mirantis Lens Desktop `2026.11` 与 Freelens `v2.2.0-0` 经验证的多集群 UI/UX 范式，在 Navis 单渲染器 Electron 壳中落地高密度 K8s 多集群管理工作台（Navigator/Cluster Rail + Catalog + Overview + 虚拟滚动资源表 + Tab 级详情抽屉 + 可拆出 Bottom Dock + `xterm.js` 单活跃 WebGL 池化 + Monaco SSA Dry-Run Diff）。
  2. 以 Go 1.26 `services/ops-daemon/internal/k8s/` + `client-go` + Helm Go SDK 重构数据引擎，彻底消除 Lens 多 `<iframe>` 内存膨胀、`node-http-proxy` + `lens-k8s-proxy` 双跳代理与 `lens/fake` 伪凭据及 `kubectl`/`helm` 高频子进程瓶颈。
  3. 严守 Navis 6 条架构硬约束（零凭据进 Micro-VM、控制面 EIPC 与本地鉴权 WS 数据面分离、主工作区禁用重度 CSS `backdrop-filter`），并打通 Cowork AI 上下文同步、K8s MCP 分级工具集、HITL Diff 审批与一键「AI 诊断」闭环。

---

## 1. Lens 逆向核心发现与 Navis 演进策略

基于对 `.cache/lens-desktop-2026.11.261430-latest/` 与 `.cache/freelens-src/`（`v2.2.0-0`）的离线逆向分析，结合 Navis 既有 `Electron + React 19 + Go ops-daemon` 架构，制定以下三层演进策略。

### 1.1 1:1 吸收的 UX 与交互范式

| 领域 | 上游来源（已验证） | Navis 1:1 吸收方案 |
| :--- | :--- | :--- |
| **单渲染器多集群标签与分屏** | Lens `2026.11` `@lensapp/main-view`（`MainViewRight`、`ephemeralTabIdInjectionToken`）替代 Freelens 多 `<iframe id="cluster-frame-*">` | 单 React 19 渲染进程内通过多分组分屏（Dockview）与 Tab 上下文 `{ clusterId, resource }` 切换集群，零 `<iframe>` 重复堆开销 |
| **统一 Navigator / Cluster Rail + Catalog** | Lens `@lensapp/navigator`（`@lensapp/tree`、`NavigatorMenuLine` 集群色条、`SelectCluster`）+ Freelens `Catalog` | 复用 Navis `Sidebar.tsx` 顶栏 `nav-mode-k8s` 模式切换：收起为精简集群导轨或展开钻入式资源树，配合 Catalog 统一管理多源上下文与状态指示点 |
| **Namespace 智能多选过滤器** | Lens `@lensapp/namespace-select`（`ToolbarMultiSelect`） | 顶部固顶 `"All namespaces"`；处于 All 时单击某 Namespace 立即单选切入，`Ctrl/Cmd + Click` 进入多选聚合过滤 |
| **虚拟滚动资源表与自适应列** | Lens `@lensapp/table`（`@tanstack/react-table` + `@tanstack/react-virtual`，`estimateSize: 36`、`overscan: 5`）+ `@lensapp/item-object-lists` | 列拖拽重排、显隐控制（锁定 `Name` 列）、分隔线双击自适应列宽、批量选择与批量删除（展示前 5 个名称）、Warning 气泡与快捷修复动作 |
| **Tab 级 Slide-over 详情抽屉** | Lens `@lensapp/details-panel`（`detailsPanelOfTabInjectionToken`、`addToHistoryInjectionToken`、`defaultDrawerWidth = 725`） | 详情抽屉绑定到各自 Split Tab，内置历史返回栈与关联资源跳转（Pod -> Node / PVC / Owner），分屏互不覆盖 |
| **可折叠/可拆出多标签 Bottom Dock** | Lens `@lensapp/dock-view` + `@lensapp/cluster-scoped-dock-view`（`DockBelowGroups` <-> `dockTabInMainViewTabTypeInjectable`） | 底部驻留 Terminal / Pod Logs / YAML Edit & Create / Helm Install & Upgrade 标签页，支持拖拽拆出至主工作区分屏并反向拖回 |
| **RBAC 动态门控与 CRD 动态发现** | Lens `discoverAllowedResourcesInjectable`（`LENS_SKIP_RULES_REVIEWS` 与全通短路）+ `clustersInUse` 门控 CRD 监听 + Freelens `additionalPrinterColumns` | 侧栏与操作菜单按 `SelfSubjectRulesReview` / `SelfSubjectAccessReview` 探测结果动态显隐；CRD 仅在集群活跃时拉取并按 JSONPath 渲染动态列 |

### 1.2 用 Go `ops-daemon` + `client-go` 重构超越 Lens 的架构优势

1. **彻底消除多 `<iframe>` 与双跳本地代理开销**：
   - Lens/Freelens 为兼容前端直接发起 K8s REST 请求，需经过 `Renderer -> Node HTTPS/HTTP2 Proxy -> Go lens-k8s-proxy / freelens-k8s-proxy -> API Server` 的双跳代理，且在临时 Kubeconfig 中出现静态 `username: "lens", password: "fake"`（Lens）或依赖本地 `kubectl`/`helm` 子进程频发 fork。
   - Navis 由宿主机 Go `ops-daemon` 直接持有 `client-go` `rest.Config`、连接池与 `SharedInformer`，通过**本地鉴权 WebSocket 增量推送**与**少量 EIPC 控制指令**直接驱动 React 19 UI，端到端链路缩短为 `UI <-> ops-daemon (client-go) <-> K8s API Server`。
2. **原生 Watch 多路复用与精确背压**：
   - 替代前端 MobX 全量镜像数组与 6 连接 HTTP/1.1 瓶颈；Go 侧对活跃集群按 `(clusterId, gvr, namespaceScope)` 引用计数维护 `DynamicSharedInformer`，启用 `allowWatchBookmarks=true`、`resourceVersion` 断点续传与 `410 Gone` 自动全量 Relist，按 `50–100ms` 窗口合并增量 Delta 推送，并对慢前端连接做有界环形缓冲与 `relist_required` 降级通知。
3. **原生 PTY / Exec / Port-Forward / Helm SDK，告别重子进程**：
   - 使用 `client-go/tools/remotecommand`（SPDY/WebSocket Exec）、`client-go/tools/portforward` 与 `helm.sh/helm/v3/pkg/action` 内嵌 Go SDK，替代高频创建 `kubectl` / `helm` 子进程与 stdout 正则解析；宿主机本地 Shell（可选）则复用受限本地执行池。
4. **天然满足 Navis「零凭据进 Micro-VM」安全红线**：
   - 真实 `~/.kube/config`、客户端证书、Cloud Exec Token 仅留宿主机 `ops-daemon` 内存中，Cowork Agent（即使运行在 Micro-VM 内）仅通过 `192.168.127.254` `/mcp` 携带一次性 256-bit Lease Token 经 `ApprovalGate` 间接操作集群。

### 1.3 明确不做的范围（Non-Goals）

- **不做商业插件市场与第三方任意 JS 扩展宿主**：不实现 `@lensapp/public-extensions` 或在渲染层注入非沙箱 Electron 扩展代码（保持 Navis `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false` 安全基线）；AI 扩展统一走 Navis 既有 MCP / Skill 体系。
- **不做账号登录、云端配置同步与商业遥测**：不复刻 Lens Cloud、Cluster Connect 账号体系及 License/Telemetry 上报。
- **不内置 Prometheus 时序数据库**：不替代集群内 Prometheus/Grafana，只做 `metrics-server` 与集群已有 Prometheus Service 的无侵入探测与查询聚合。
- **不做集群装机部署器**：不提供集群初始化/安装部署器（如 kubeadm/k3s 装机），专注已有 K8s 集群的日常运维、排障与 AI 协同。
- **不引入每集群独立 `<iframe id="cluster-frame-*">`** 与跨窗口 Electron 子窗体多实例渲染。

---

## 2. 信息架构与 UI/UX 交互方案

### 2.1 与 Navis 现有桌面外壳的无缝融合

- **Sidebar 模式切换（`apps/desktop/src/renderer/src/components/Sidebar.tsx` & `store/useAppStore.ts`）**：
  - 当前 `Sidebar.tsx` 顶部的 `workspace-mode-switcher` 已预置 `nav-mode-cowork`（`Sparkles`）、`nav-mode-k8s`（`Hexagon`，当前弹出占位 Toast）与 `nav-mode-ssh`（`Terminal`）。
  - 将 `NavView` 从 `"cowork" | "skills-mcp" | "schedules"` 扩展为 `"cowork" | "k8s" | "skills-mcp" | "schedules"`；点击 `nav-mode-k8s` 切换至 K8s 工作台，`Sidebar` 左侧主体区域无缝切换为 **K8s Cluster Rail + 当前集群资源 Navigator 树**（保留顶部切换器、底部设置与主题按钮，保持 `256px` 默认宽度及可收起状态）。
- **TitleBar 动态上下文（`apps/desktop/src/renderer/src/components/TitleBar.tsx`）**：
  - `activeView === "k8s"` 时，TitleBar 左侧显示当前活跃分屏 Tab 对应的 **Cluster 状态点 + 集群别名 + Namespace 速览徽章**（点击可触发 `SelectCluster` 快速切换），右侧展示 **Catalog 入口按钮**、**分屏布局控制** 与 **Bottom Dock 显隐开关**（仅在 `cowork` 模式显示现有 `toggle-inspector-btn`）。
- **Win11 Mica / macOS Vibrancy 与无模糊性能红线**：
  - 严格遵守 `docs/architecture.md` §1 第 6 条约束：TitleBar（`h-11`）与左侧 `Sidebar` / Cluster Navigator 保留原生材质边界与 `--bg-sidebar` 层次；中央 **K8s 主工作区（Overview、虚拟资源表、Dockview 分屏、Tab 级详情抽屉、Bottom Dock、xterm.js、Monaco）全部使用高对比度实底变量（`--bg-canvas`、`--bg-elevated`、`--bg-code`），禁止在主工作区容器或表格行使用 CSS `backdrop-filter: blur()`**。
- **命令面板与分层快捷键（`CommandPalette.tsx` + `lib/shortcuts.ts`）**：
  - 保留 Navis 现有全局 `Ctrl/Cmd+K` 唤醒 `CommandPalette.tsx`：当处于 `k8s` 模式或检索前缀为 `>` / `@k8s` 时，联合搜索 **已发现集群、资源类型（Pods/Deployments/CRDs...）、最近打开对象、上下文快捷动作（切换集群、打开 Terminal、SSH/Node Shell、Port-Forward）**。
  - 引入轻量级 `[data-keyboard-shortcut-scope]` 作用域分发（集成到 `lib/shortcuts.ts`），隔离 `k8s-main-view`（`Mod+W` 关 Tab、`Mod+\` 向右分屏、`Mod+1..9` 切 Tab）、`k8s-table`（`ArrowUp/ArrowDown` 选中行、`Enter` 开详情、`Mod+F` 聚焦表内过滤）与 `k8s-dock`（`Shift+Escape` 折叠 Dock、`Ctrl+.`/`Ctrl+,` 切 Dock Tab），且在 `[data-shortcut-recorder='true']` 与终端/Monaco 获焦时准确让渡键盘事件。

### 2.2 全局信息架构与布局拓扑

```mermaid
flowchart LR
  subgraph Shell["Navis Electron 单窗口壳 (Fuses 全锁 + 仅 TitleBar/Sidebar 透出原生材质)"]
    direction TB
    TB["TitleBar (44px): 模式标题 | 活跃 Cluster/Namespace 徽章 | Catalog 入口 | Bottom Dock 切换"]
    subgraph Body["主体工作区 (Flex / CSS Grid, 实底无 backdrop-filter)"]
      direction LR
      subgraph Left["Sidebar (256px / 可折叠)"]
        Mode["Mode Switcher: Cowork | K8s | SSH(占位)"]
        Rail["Cluster Rail (Pinned 集群头像/状态 LED/色条)"]
        Nav["Navigator 资源树 (Overview / Workloads / Config / Network / Storage / Helm / Access / CRDs)"]
      end
      subgraph Center["K8s 主工作台 (Dockview + Bottom Dock)"]
        direction TB
        MainSplit["MainView Split Panes (Cluster Catalog / Overview / 虚拟资源表 / 拆出的 Dock Tab)"]
        Drawer["Tab-Scoped Slide-over Detail Drawer (历史栈 + 元数据/容器/事件/关联跳转 + 操作工具条)"]
        Dock["可折叠/可拆出 Bottom Dock (Pod Logs | Exec/Node Shell | Monaco YAML & SSA Diff | Helm Install)"]
        MainSplit --- Drawer
        MainSplit --- Dock
      end
    end
  end
```

### 2.3 核心视图与组件交互规格

1. **Cluster Catalog & SelectCluster (`ClusterCatalog.tsx`, `ClusterSelector.tsx`)**：
   - Catalog 展示所有由 `ops-daemon` 发现的集群（来源标签：`kubeconfig` 默认、自定义目录、环境变量合并）、API Endpoint、K8s 版本、发行版标签、Pinned 状态、连接状态徽章（`access_granted` / `connecting` / `access_denied` / `offline` / `error`）、重连按钮与集群级设置入口（别名、色条、默认 Namespace、Node Shell 镜像、Prometheus 服务覆盖）。
   - `SelectCluster` 支持 `Ctrl/Cmd+P` 或点击 TitleBar 集群胶囊弹出，分为「最近使用」与「全部集群」分组，支持键盘上下选择直达当前或新 Tab。
2. **Cluster Overview (`ClusterOverview.tsx`)**：
   - 顶部紧凑信息条：K8s 版本、Node 就绪比、节点角色分布、Kubelet 版本偏差告警。
   - 中部指标概览：CPU / Memory / Pods 容量对比环与时间趋势条形图（数据源来自 `metrics-server` 或 Prometheus，无指标源时降级展示 Allocatable / Requests / Limits 静态分配柱图与引导提示，不显示空白报错）。
   - 下部 Cluster Issues：虚拟滚动的实时 `Warning` 事件流（按 `lastTimestamp` 倒序），每行支持一键跳转关联资源详情或点击 **「AI 诊断」**。
3. **虚拟滚动资源列表 (`ResourceTable.tsx`, `NamespaceFilter.tsx`)**：
   - 采用 `@tanstack/react-table` + `@tanstack/react-virtual`（固定行高 `36px`，`overscan: 5`），支持 2,000+ Pods 下 60fps 平滑滚动。
   - 工具栏包含：实时本地过滤框（支持名称/标签/分离符忽略匹配）、`NamespaceFilter`（固顶 `All namespaces`，支持单选与 `Ctrl/Cmd` 多选）、表列显隐下拉菜单（锁定 `Name` 列）、CSV/JSON 导出及批量删除操作条（确认弹窗最多列举前 5 个资源名 + 剩余数量）。
   - 交互细节：拖拽调整列宽与列序并持久化至 `localStorage` / Settings；双击列分隔线在「标题宽度」与「可见单元格最大宽度」间切换；异常状态图标悬停弹出 `WarningPopover`（附带事件摘要与一键 AI 诊断）。
4. **Tab 级 Slide-over Detail Drawer (`ResourceDetailDrawer.tsx`)**：
   - 绑定到当前活跃 `MainView` Tab ID（而非全局单例），内置导航历史栈（支持点击 Pod 的 `Node`、`ServiceAccount`、`OwnerReference`、`PVC` 链接在抽屉内下钻并一键回退）。
   - 顶部工具条集成 RBAC 门控后的动作按钮：View Logs、Shell/Attach、Port-Forward、Scale（带滑块 `0..max(100, current*2)`，超过 90 显示警告）、Rollout Restart、Edit YAML、Delete / Force Delete（基于 `deletionTimestamp` 与 `finalizers` 动态提示）、**「AI 诊断」**。
   - 抽屉正文按分组折叠/标签化呈现（Metadata & Labels/Annotations、Conditions、Containers/Probes/Env、Volumes、Events、Controlled By/Related Resources），避免冗长单页滚动。
5. **可折叠/可拆出 Bottom Dock 与 Split-Pane 策略 (`K8sBottomDock.tsx`, `K8sWorkspace.tsx`)**：
   - **主区 Split-Pane**：集成 `dockview` 承载主区多 Tab 与左右/上下分屏（例如左侧 `Cluster A: Pods`、右侧 `Cluster B: Pods` 跨集群对比，或左侧列表、右侧拆出的 Live Logs/YAML）。
   - **Bottom Dock**：位于主分屏下方，支持拖拽顶部边框调节高度（拖至阈值 `< 80px` 自动折叠收起），也可将任意 Dock Tab 拖入主区作为普通 Split Tab（`dock-tab`），或从主区拖回 Dock。
   - **Dock Tab 四大核心面板**：
     - **Pod Logs (`PodLogsTab.tsx`)**：支持单容器 / 多容器合并流（按 `epochMilliseconds` 归并排序并带容器色标）、`Previous` 崩溃容器切换、Timestamps 开关、Wrap 切换、Regex/大小写关键字跳转与本地日志导出（有界环形缓冲如 `20,000` 行，防长尾日志 OOM）。
     - **Pod Exec & Node Shell (`TerminalPool` 集成)**：复用 Phase 0 已验证的 **单活跃 `WebglAddon` `TerminalPool` 模式**（每个标签保留独立 `Terminal` + `FitAddon` + DOM 宿主，`scrollback: 10_000`；激活时卸载上一标签 `WebglAddon` 并为当前标签挂载新 `WebglAddon` + `onContextLoss` 降级保护），内置正则/大小写终端搜索条，保证 20+ 终端标签零黑屏与低显存占用。
     - **YAML Edit / Create & SSA Dry-Run Diff (`YamlEditorTab.tsx`)**：**懒加载** `monaco-editor`（避免影响冷启动包体）；提供 `Sort Keys`、`Show Managed Fields` 开关、API 版本选择器与 **「Preview Diff (SSA Dry-Run)」** 按钮（调用服务端 Server-Side Apply `DryRun` 获取结构化变更前后对比并在 `MonacoDiffEditor` 中高亮展示，确认后真实提交）。
     - **Helm Install / Upgrade (`HelmTab.tsx`)**：Chart 版本选择、目标 Namespace、`values.yaml` 编辑器与 Release Notes 查看。

---

## 3. Go 多集群引擎设计（`services/ops-daemon/internal/k8s/`）

### 3.1 目录与模块职责划分

```text
services/ops-daemon/internal/k8s/
├── kubeconfig/
│   ├── watcher.go        # 多源目录/文件监听（fsnotify + WSL polling 兼容 + 2MiB/32MiB 上限）
│   ├── loader.go         # 严格 UTF-8 解码、KUBECONFIG 合并、单 context 切片校验与稳定 clusterId 哈希
│   └── sync.go           # 增量 Diff（新增/更新/软删除）与集群元数据持久化同步
├── cluster/
│   ├── manager.go        # ClusterManager 状态机、await-lock 串行启停、懒连接池、健康探测与退避重连
│   ├── transport.go      # TLS/CA、System Proxy/PAC 解析、每集群并发上限与连接超时控制
│   ├── auth.go           # client-go Exec 凭据隔离、v1/v1beta1 兼容与临时缓存目录隔离
│   └── rbac.go           # SelfSubjectRulesReview / SelfSubjectAccessReview 探测、缓存与全通短路
├── watch/
│   ├── multiplexer.go    # 按前端活跃订阅引用计数的 DynamicSharedInformer 多路复用器
│   ├── crd.go            # clustersInUse 门控的 CRD 发现、GVR 映射与 printerColumns 提取
│   └── delta_batcher.go  # 50-100ms 批量 Delta 合并、慢消费者有界缓冲与 relist_required 降级
├── stream/
│   ├── ws_hub.go         # 鉴权本地 WS (/ws/k8s) 帧路由、Subscription 生命周期与 Lease 校验
│   ├── logs.go           # 多容器 Pod Logs 并发流式拉取与时间戳归并
│   ├── exec.go           # client-go SPDY/WS Pod Exec & 临时 Node Shell Pod 创建/PTY/退出清理
│   └── portforward.go    # client-go SPDY Port-Forward 托管、本地端口绑定、状态广播与自动重连
├── actions/
│   ├── mutator.go        # Scale、Rollout Restart、Cordon/Uncordon、Drain/Evict、Delete/Force-Finalize
│   └── ssa_diff.go       # Server-Side Apply DryRun (fieldManager="navis") 与 Unified/Monaco Diff 生成
├── helm/
│   └── client.go         # Helm v3 Go SDK (action.Configuration): List/Values/History/Rollback/Upgrade/Uninstall
└── metrics/
    ├── provider.go       # metrics-server (metrics.k8s.io/v1beta1) + Prometheus Service 自动探测路由
    └── prom_client.go    # Prometheus HTTP API QueryRange（50s 缓存 TTL、并发限制=1、失败退避）
```

### 3.2 多源 Kubeconfig 发现、合并与热监听

- **来源优先级与合并策略**：
  1. **默认用户配置**：`~/.kube/config` 及用户配置目录 `~/.kube/` 下的有效 Kubeconfig 文件。
  2. **自定义同步目录/文件**：用户在 Navis Settings 中追加的本地目录或指定文件（如云厂商 CLI 导出目录）。
  3. **环境变量 `KUBECONFIG`（可选开关，默认开启合并预览）**：解析 `os.Getenv("KUBECONFIG")` 路径列表并去重监听（注意：对前端显示来源标签 `env:KUBECONFIG`；向外部进程/Shell 注入时遵循 Freelens `clearKubeconfigEnvVars` 原则，剥离宿主干扰环境变量）。
- **文件监听与安全边界**：
  - 复用已验证的稳定参数：防抖合并窗口 `100ms` 轮询 / `1000ms` 写入稳定（`awaitWriteFinish` 等价 Go 防抖器），目录仅扫描 `depth=1`，单文件上限 `32 MiB`、目录扫描上限 `2 MiB`、忽略 `*.lock` / `*.swp` / `.DS_Store` / `kubecache-*`。
  - **Windows WSL 路径兼容**：检测 `\\wsl.localhost\` 与 `\\wsl$\` UNC 路径，自动切换为 `2s` 周期性 `Stat + Hash` Polling（避免 `ReadDirectoryChangesW` 在 9P 文件系统下漏事件）。
  - **稳定 Cluster ID 与隔离存储**：使用 `sha256` / `md5` 对 `"${sourcePath}:${contextName}"` 生成稳定 `clusterId`；集群非敏感元数据（`id`, `name`, `sourcePath`, `contextName`, `serverUrl`, `pinned`, `colorAccent`, `defaultNamespace`, `customLabels`, `nodeShellImage`, `metricsConfig`）存入 `ops-daemon` SQLite WAL 新表 `k8s_clusters`；**真实密钥、Client Key、Token、Exec 凭据永不写入渲染层或 Micro-VM**。

### 3.3 `ClusterManager` 状态机与懒连接池

```mermaid
stateDiagram-v2
  [*] --> disconnected: Kubeconfig 发现 (懒加载，默认不主动建连)
  disconnected --> connecting: 用户打开集群视图 / AI 工具访问 / 手动 Connect
  connecting --> access_granted: /version + 核心 Discovery + RBAC 探测成功
  connecting --> access_denied: HTTP 401/403 或 Exec 凭据拒绝 (记录诊断)
  connecting --> offline: 网络超时 / DNS / TLS 握手失败
  connecting --> error: 非法 Kubeconfig 或协议异常
  access_granted --> offline: 30s 健康探测连续失败 / OS 网络断开
  access_granted --> access_denied: 凭据过期 (401) 且自动重试耗尽
  offline --> connecting: 指数退避重试 (1s..300s + jitter) 或 OS powerResume/networkOnline 合并唤醒 (5s 防抖)
  access_denied --> connecting: 用户点击 Reconnect 或 Kubeconfig 热更新
  error --> connecting: Kubeconfig 热更新或用户修正配置后重连
  access_granted --> disconnected: 集群空闲超时释放 / 用户显式 Disconnect / 来源移除
```

- **串行启停与防抖**：每个集群拥有独立的连接锁（等价 `await-lock`）与 `context.CancelFunc`，确保 `Connect`、`Disconnect` 与 Kubeconfig 热更新触发的 `Reload` 串行执行，杜绝并发建连竞态。
- **TLS / 系统代理 / Exec 鉴权**：
  - 集成 `@navis/native` 提供的系统根 CA 与自定义 CA 注入；支持按集群配置 `InsecureSkipVerify`（需显式警告确认）与系统代理 / HTTP(S) / SOCKS5 代理。
  - Exec Credential Plugin 独立进程执行带超时控制（默认 `30s`）与并发保护，错误摘要直接透传至 UI `ClusterStatus` 诊断卡，不静默吞错。
- **每集群并发上限**：通过带权信号量限制单集群并发 REST/Discovery 请求数（默认 `maxConcurrent = 5`，Logs 并发 `4`，Metrics 并发 `1`），防止切入大型集群瞬间打满 API Server 限流或本地句柄。

### 3.4 动态 Informer / Watch 多路复用、RBAC 与 CRD 发现

- **按需引用计数（Ref-Counting）**：
  - 只有当某个 `(clusterId, gvr, namespaceScope)` 被至少一个活跃 UI 视图、概览卡片或活跃 MCP 查询订阅时，才启动对应的 `DynamicSharedInformer`（配合 `Limit: 500` 分页 List 初始加载与 `allowWatchBookmarks=true`）。
  - 所有订阅者取消（切换集群、关闭 Tab、切走资源类型）后，启动短宽限期（如 `30s`）后自动 `Stop()` 该 Informer 并释放服务端对象缓存，避免后台空闲集群无限消耗内存。
- **`410 Gone` 与半开连接自愈**：
  - 维持 `120s` Watch 空闲看门狗（依赖 `allowWatchBookmarks=true` 定期刷新心跳），超时未收到任何事件或 Bookmark 则主动重建 Watch；遇到 `410 Expired` 自动触发后台全量 `Relist` 并向前端下发 `relist` 帧替换列表。
  - 监听来自 Electron 主进程 `powerMonitor`（`resume`）与网络恢复事件，经 `5s` 防抖窗口合并后调用 `ReestablishAll()`。
- **增量 Delta 批推与背压**：
  - Watch 回调（`ADDED` / `MODIFIED` / `DELETED`）写入每连接的 `deltaBatcher`（`50ms`–`100ms` 聚合窗口，上限 500 条/帧），通过本地鉴权 WS 推送轻量投影字段（或精简 JSON），前端按 `metadata.uid` 进行 O(1) Map 更新。
  - 当慢连接发送队列满（例如 `cap = 256` 帧）时，丢弃中间冗余 Delta 并标记 `relist_required`，待恢复可写时下发快照同步指令，避免 Go 内存无限增长。
- **RBAC 与 CRD 动态探测**：
  - 连接成功后异步执行 `SelfSubjectRulesReview`（按默认/常用 Namespace）与 `SelfSubjectAccessReview` 缓存；若全局通配允许则短路跳过逐 Namespace 探测，并支持配置开关跳过规则审查（等价 `LENS_SKIP_RULES_REVIEWS`）以适配受限托管集群。
  - CRD 列表（`apiextensions.k8s.io/v1` `CustomResourceDefinition`）仅在集群进入活跃使用集（`clustersInUse`）时 Watch，提取 Group/Version/Plural/Namespaced 与 `additionalPrinterColumns` 下发前端动态生成左侧导航树与表格列。

### 3.5 流式数据面（Logs / Exec / Node Shell / Port-Forward）

- **Pod Logs**：`client-go` `Pods(ns).GetLogs(pod, &PodLogOptions{Follow: true, Timestamps: true, ...})`；多容器模式并发拉取至同一聚合器，按 RFC3339Nano 时间戳排序加 `container` 标签流式写入 WS 通道；支持单次导出最近/全部日志至本地文件。
- **Pod Exec & Node Shell**：
  - Pod Exec：使用 `remotecommand.NewSPDYExecutor` / WebSocket Executor 桥接双向 `stdin`/`stdout`/`stderr` 与 `TerminalSizeQueue`（窗口 resize 事件实时透传）。
  - Node Shell：在 `kube-system` 创建带唯一 UUID 后缀的临时特权调试 Pod（Linux 默认使用 `nsenter` 挂载宿主机 PID/Network/Mount 命名空间，Windows 节点使用 `hostProcess`），支持自定义镜像与 Pull Secret；前端 Tab 关闭、WS 断开或 `ops-daemon` 退出时 `defer` 强制删除临时 Pod，防止残留孤儿 Pod。
- **Port-Forward**：使用 `client-go/tools/portforward` 在 `127.0.0.1` 绑定本地端口并转发至目标 Pod/Service Port，持久化活跃转发列表与状态，支持断线后 `3s` 自动重建连接及一键停止/批量清理。

### 3.6 Resource Actions、Helm SDK 与 Metrics Provider

- **Resource Actions**：
  - `Scale`（Deployment / StatefulSet / ReplicaSet via `scale` subresource）、`Rollout Restart`（Patch `kubectl.kubernetes.io/restartedAt` annotation）、`Cordon / Uncordon`（Patch `node.spec.unschedulable`）、`Drain`（Cordon + 逐个创建 `policy/v1` `Eviction` 并遵循 `PDB` 与宽限期，支持取消信号）、`Delete` / `Force Delete`（`gracePeriodSeconds=0`）/ `Force Finalize`（清空 `metadata.finalizers`）。
  - **Server-Side Apply Dry-Run Diff**：接收目标 YAML，调用 `DynamicClient` `Patch(..., types.ApplyPatchType, data, PatchOptions{FieldManager: "navis", DryRun: []string{metav1.DryRunAll}, Force: ...})`，同时取当前线上 Live 对象做标准化（可选剔除 `managedFields`），返回 `beforeYaml` 与 `afterYaml` 给前端 Monaco Diff 与 HITL 审批卡展示。
- **Helm SDK**：直接链接 `helm.sh/helm/v3/pkg/action` 与 `chart/loader`、`repo`、`registry`（OCI）：列表查询 Releases、读取 `Values`/`Manifest`/`Notes`/历史 Revisions、执行 Rollback / Upgrade / Install / Uninstall，并支持自定义 `HELM_DRIVER`（默认 `secret`）。
- **Metrics Provider**：
  - **Priority 1**：若集群配置或自动探测到 Prometheus Service（支持常见 Helm/Operator 命名及端口），经 K8s API Service Proxy 发起 `query_range`（`withConcurrencyLimit(1)` + `backoff` 最多 2 次重试）。
  - **Priority 2（默认开箱即用）**：自动查询 `/apis/metrics.k8s.io/v1beta1/{nodes,pods}`，Go 侧保留 `50s` 缓存 TTL 与最近 `120` 个采样点内存环形历史，渲染层无需配置 Prometheus 即可展示 Node/Pod CPU/内存实时与短时趋势。

---

## 4. 跨进程协议与数据面契约（`packages/ipc-contract` + `apps/desktop/src/main`）

### 4.1 控制面 vs 数据面分离设计

严守 `docs/architecture.md` §1 第 2 条红线：Electron 主进程永不直接转发海量 K8s Watch/Logs/PTY 字节流；低频指令与校验走 Typed EIPC，高频流直连 `ops-daemon` 鉴权 `127.0.0.1` WS。

```mermaid
sequenceDiagram
  autonumber
  participant UI as Renderer (React 19)
  participant Main as Electron Main (EIPC + Zod)
  participant OpsD as Go ops-daemon (127.0.0.1)
  participant K8s as K8s API Server

  Note over UI,Main: 控制面: Typed EIPC ($eipc_message$_navis.k8s_$_*)
  UI->>Main: k8s.listClusters()
  Main->>OpsD: GET /api/k8s/clusters (Bearer MasterToken)
  OpsD-->>Main: ClusterSummary[]
  Main-->>UI: ClusterSummary[] (无敏感凭据)

  UI->>Main: k8s.issueStreamLease({ clusterId })
  Main->>OpsD: POST /api/k8s/stream-leases (Bearer MasterToken)
  OpsD-->>Main: { wsUrl: "ws://127.0.0.1:<port>/ws/k8s", leaseToken: "<short-lived>", expiresAt }
  Main-->>UI: K8sStreamLease (主 MasterToken 永不暴露给 Renderer)

  Note over UI,OpsD: 数据面: 本地鉴权 WebSocket (直连 127.0.0.1)
  UI->>OpsD: WS Connect ?token=<leaseToken>
  UI->>OpsD: { op: "sub.watch", clusterId, gvr, namespaces }
  OpsD->>K8s: DynamicSharedInformer (List + Watch w/ Bookmarks)
  K8s-->>OpsD: Watch Events
  OpsD-->>UI: { op: "watch.delta", seq, added/modified/deleted }

  Note over UI,Main: 变更操作 (SSA Dry-Run Diff -> 确认提交)
  UI->>Main: k8s.previewApplyDiff({ clusterId, yaml })
  Main->>OpsD: POST /api/k8s/clusters/{id}/ssa-diff
  OpsD->>K8s: Patch(Apply, DryRun=All)
  OpsD-->>Main: { beforeYaml, afterYaml, warnings }
  Main-->>UI: SsaDiffResult (MonacoDiffEditor 预览)
```

### 4.2 新增 `navis.k8s` 控制面 EIPC 通道列表（`packages/ipc-contract/src/channels.ts`）

在 `EIPC_CHANNELS` 中新增 `k8s` 域（命名格式 `$eipc_message$_navis.k8s_$_<method>` 与 `$eipc_event$_navis.k8s_$_<event>`），并在 `Main` 端统一通过 `registerHandler()` 执行 `assertTrustedSender(event)` 与 Zod `.parse(raw)`：

| 通道名 (`EIPC_CHANNELS.k8s.*`) | 类型 | 请求 / 返回核心 Schema 摘要 |
| :--- | :--- | :--- |
| `listClusters` / `connectCluster` / `disconnectCluster` | Message | 返回 `ClusterSummary[]`（`id`, `name`, `source`, `status`, `k8sVersion`, `nodeCount`, `colorAccent`, `pinned`） |
| `updateClusterPrefs` | Message | 更新 `alias`, `colorAccent`, `pinned`, `defaultNamespace`, `accessibleNamespaces`, `nodeShellImage`, `metricsOverride` |
| `listKubeconfigSources` / `addKubeconfigSource` / `removeKubeconfigSource` | Message | 管理 `~/.kube`、自定义目录/文件与 `KUBECONFIG` 同步源 |
| `issueStreamLease` | Message | 申请受限短期 `K8sStreamLease`（`wsUrl`, `streamToken`, `expiresAt`），主进程仅转发受限作用域令牌，绝不泄漏 `ops-daemon` Master Token |
| `getClusterOverview` | Message | 返回节点统计、版本偏差、资源总量与 `metrics-server`/Prometheus 摘要 |
| `getCapabilities` | Message | 返回集群缓存的 API Resources、CRDs（含 `printerColumns`）及当前用户 RBAC `allowedActions` |
| `getResource` / `listNamespaces` | Message | 单资源详情抓取（用于按需下钻未订阅类型）与命名空间列表 |
| `previewApplyDiff` / `applyYaml` | Message | SSA Dry-Run Diff 预览（`beforeYaml`, `afterYaml`, `conflicts`）与真实 Apply 提交 |
| `executeAction` | Message | 统一资源变更动作：`scale`、`restart`、`cordon`、`uncordon`、`drain`、`delete`、`force_delete`、`force_finalize` |
| `listPortForwards` / `startPortForward` / `stopPortForward` | Message | 端口转发生命周期管理与状态查询 |
| `listHelmReleases` / `getHelmReleaseDetail` / `upgradeHelmRelease` / `rollbackHelmRelease` / `uninstallHelmRelease` / `listHelmCharts` | Message | Helm v3 Go SDK 封装的 Release 与 Chart 管理通道 |
| `queryMetrics` | Message | 按 Pod / Node / Cluster 查询 CPU/Memory 采样点与历史序列 |
| `sendToCoworkDiagnosis` | Message | 将选定资源/异常事件/截断日志打包为上下文发起或附加至 Cowork 诊断会话 |
| `onClusterStateChanged` | Event | 低频推送集群连接状态变更、Kubeconfig 源增删与 Port-Forward 状态变化 |

> 注：需同步在 `apps/desktop/src/renderer/src/lib/navisClient.ts` 的 `noopFallback` 补充 `k8s` 域兜底，确保纯浏览器预览/单元测试环境不崩溃。

### 4.3 本地鉴权 WS 数据面帧协议（`ws://127.0.0.1:<port>/ws/k8s`）

- **握手鉴权**：Renderer 携带主进程签发的短期 `streamToken` 连接；Go `Server` 校验令牌并绑定心跳（`30s` Ping/Pong）。
- **多路复用帧信封**：

```typescript
// Client -> ops-daemon
type K8sWsClientFrame =
  | { op: "sub.watch"; reqId: string; clusterId: string; gvr: string; namespaces?: string[] }
  | { op: "unsub.watch"; reqId: string }
  | { op: "sub.logs"; reqId: string; clusterId: string; namespace: string; pod: string; containers: string[]; follow: boolean; previous?: boolean; tailLines?: number; sinceSeconds?: number }
  | { op: "unsub.logs"; reqId: string }
  | { op: "pty.open"; reqId: string; kind: "pod_exec" | "node_shell"; clusterId: string; namespace?: string; pod?: string; container?: string; nodeName?: string; shell?: string; cols: number; rows: number }
  | { op: "pty.in"; reqId: string; dataBase64: string }
  | { op: "pty.resize"; reqId: string; cols: number; rows: number }
  | { op: "pty.close"; reqId: string };

// ops-daemon -> Client
type K8sWsServerFrame =
  | { op: "watch.snapshot"; reqId: string; resourceVersion: string; items: K8sCompactItem[] }
  | { op: "watch.delta"; reqId: string; seq: number; added: K8sCompactItem[]; modified: K8sCompactItem[]; deletedUids: string[] }
  | { op: "watch.relist_required"; reqId: string; reason: string }
  | { op: "watch.error"; reqId: string; code: string; message: string }
  | { op: "log.chunk"; reqId: string; entries: Array<{ tsMs: number; container: string; line: string }> }
  | { op: "pty.out"; reqId: string; dataBase64: string }
  | { op: "pty.exit"; reqId: string; exitCode: number; reason?: string }
  | { op: "backpressure"; reqId: string; droppedCount: number };
```

---

## 5. 安全护栏与 Cowork AI 深度融合

### 5.1 零凭据进 Micro-VM 边界

- **宿主机独占凭据**：`~/.kube/config`、用户导入的 Kubeconfig、客户端私钥、Cloud CLI Token 缓存目录（`KUBECACHEDIR`）均由宿主机 `ops-daemon` 访问，**严禁作为 Plan9/VirtioFS Mount 传入 Linux Micro-VM**。
- **VM 内 AI 工具代理路径**：Micro-VM 内的 `claude` / `codex` 仅能通过虚拟网关 `192.168.127.254` 访问 `ops-daemon` `GatewayHandler()` 暴露的 `/mcp` 端点（该端口严禁暴露 `/api/*` 与 `/ws`），并携带有效期绑定会话的 256-bit `mcpToken` 与 `X-Navis-Session-Id`。
- **修复现状 MCP 接线缺口**：当前 `apps/desktop/src/main/coworkManager.ts`（第 778–783 行 VM 模式与第 918–937 行本地模式）仅在 `session.harness === "codex"` 时为会话挂载 `opsDaemon` `/mcp`。须在 M4 前补齐 **`claude` 会话同样挂载 `opsDaemon` `navis` `/mcp` 端点**（`RESERVED_INTERNAL_MCP_NAMES` 已保留 `"navis"`），使双 Harness 均可原生调用宿主机 K8s MCP 工具。

### 5.2 K8s MCP 工具集与分级 HITL Diff 审批

在 `services/ops-daemon/internal/mcp/server.go` 中扩展 K8s 工具集，全部经 `policy.ApprovalGate.Execute(...)` 守卫（注：当前 `internal/policy/gate.go` 仅定义 `RiskReadOnly`、`RiskMutating`、`RiskDestructive` 三级，`Classify` 默认 Fail-safe 为 `RiskMutating`）：

| 工具名 | 风险等级 | 放行与审批策略 | 说明 |
| :--- | :--- | :--- | :--- |
| `k8s_list_clusters` / `k8s_list_resources` / `k8s_get_resource` / `k8s_get_pod_logs` / `k8s_get_events` / `k8s_explain_crd` / `k8s_get_metrics` | `RiskReadOnly` | 自动放行（`auto_allow`），写入 `audit_logs` | 返回脱敏字段（如 Secret 默认掩码 `value` 键内容，需显式配置才允许查看） |
| `k8s_apply_yaml_diff` / `k8s_scale` / `k8s_rollout_restart` / `k8s_cordon` / `k8s_helm_upgrade` | `RiskMutating` | 阻塞等待人类审批（支持同会话 `allow_always`） | **先执行 SSA Dry-Run / 变更预览**生成 Diff，再入队审批 |
| `k8s_delete_resource` / `k8s_drain_node` / `k8s_exec_command` / `k8s_helm_uninstall` | `RiskDestructive` | **强制每次人类审批**（`gate.go` 禁止 `allow_always` 绕过） | 执行前展示目标集群/命名空间/资源清单及破坏影响警告 |

- **审批 Diff 预览与存储缺口修复**：
  - 现状审查发现：Go `store.Approval`（`services/ops-daemon/internal/store/store.go` 第 95–106 行）目前缺少 `title` 与 `diffPreview` 字段，且 `OpsDaemonClient.connectWebSocket()`（`apps/desktop/src/main/opsDaemonClient.ts`）虽支持映射 `raw.diffPreview`，但 Go 侧未持久化与下发。
  - 须在 Go `store.Approval` 及 SQLite `approvals` 表迁移中补充 `title TEXT`、`diff_preview TEXT`、`cluster_id TEXT`，使 `k8s_apply_yaml_diff` 等写工具在入队审批时附带真实 SSA Dry-Run Diff；`ApprovalCard.tsx`（已有 `diffPreview` 渲染能力，并可扩展「在 Monaco Diff 查看完整变更」按钮）直接呈现逐行红绿对比，每次决策（`allow`/`allow_always`/`deny`/`timeout`）完整记入 `audit_logs`。

### 5.3 K8s 上下文同步 Cowork 与一键「AI 诊断」闭环

1. **实时上下文感知**：前端 `useK8sStore` 将当前活跃 `{ clusterId, clusterName, activeNamespaces, selectedResource }` 同步给当前 Cowork 会话元数据（或在系统上下文提示片段注入只读摘要），用户在 Cowork 中直接提问“为什么当前 Pod 一直 CrashLoopBackOff？”时无需手动贴名称。
2. **一键「AI 诊断」闭环**：
   - 触发点：Pod 列表异常行气泡、Cluster Overview `Warning` 事件行、Detail Drawer 顶部按钮、Pod Logs 错误行选区。
   - 动作：通过 `k8s.sendToCoworkDiagnosis` 抓取目标资源 YAML（剔除 `managedFields` 与冗余 Secret）、关联 Warning Events、以及最近 200 行容器/Previous 日志片段，自动切换至或新建绑定上下文的 Cowork 会话并发送结构化诊断 Prompt；AI 诊断完成后若给出修复 YAML，可直接触发 `k8s_apply_yaml_diff` 走 HITL 审批落地闭环。

---

## 6. 分阶段落地路线图（M1–M4）与验收门禁

### 里程碑 M1：多集群发现、Go `client-go` 引擎骨架与只读资源视图 MVP

- **文件落点**：
  - Go 引擎：`services/ops-daemon/go.mod`（引入 `k8s.io/client-go`, `k8s.io/apimachinery`, `k8s.io/api`, `github.com/fsnotify/fsnotify`）、`internal/store/store.go`（`k8s_clusters` / `k8s_sources` 表迁移）、`internal/k8s/{kubeconfig,cluster,watch,stream/ws_hub.go}`、`internal/api/server.go`（`/api/k8s/*` 与 `/ws/k8s`）。
  - 契约与主进程：`packages/ipc-contract/src/{channels,schemas,api}.ts`、`apps/desktop/src/preload/index.ts`、`apps/desktop/src/main/{ipcHandlers,opsDaemonClient,k8sBridge}.ts`。
  - 渲染层：`apps/desktop/package.json`（引入 `@tanstack/react-table`, `@tanstack/react-virtual`）、`store/useAppStore.ts`、`store/useK8sStore.ts`、`components/{Sidebar,TitleBar,App}.tsx`、`components/k8s/{K8sWorkspace,ClusterCatalog,ClusterOverview,K8sNavigator,ResourceTable,NamespaceFilter,ResourceDetailDrawer}.tsx`。
- **任务清单**：
  - [x] M1.1 扩展 `store.go` 新增 `k8s_clusters` 与 `k8s_sources` 表及 CRUD；实现 `internal/k8s/kubeconfig`（`~/.kube/config`、`KUBECONFIG`、自定义目录、WSL polling、`32MiB` 限制）。
  - [x] M1.2 实现 `ClusterManager` 状态机、TLS/系统代理、Exec 鉴权、30s 健康探测与指数退避重连，接入 `powerResume` / `networkOnline` 5s 防抖恢复。
  - [x] M1.3 实现 `InformerPool` 引用计数多路复用、`allowWatchBookmarks=true`、`120s` 空闲看门狗、`410 Gone` 重同步与 `/ws/k8s` 增量 Delta 批推，以及 `SelfSubjectRulesReview` 探测与短路。
  - [x] M1.4 打通 `packages/ipc-contract` `navis.k8s` 只读通道、`k8s.issueStreamLease` 短期 WS 令牌、Preload 与 `navisClient.ts` 兜底。
  - [x] M1.5 激活 `Sidebar.tsx` `nav-mode-k8s`，落地 Catalog、Cluster Rail + Navigator、Cluster Overview、基于 `@tanstack/react-table` + `@tanstack/react-virtual` 的核心 12 类内建资源表（Nodes, Namespaces, Events, Pods, Deployments, StatefulSets, DaemonSets, Jobs, Services, Ingresses, ConfigMaps, Secrets/PVCs）、Namespace 多选与 Tab 级 Detail Drawer。
- **验证命令与验收门禁**：
  - 命令：`cd services; go test ./ops-daemon/internal/k8s/... ./ops-daemon/internal/store/...`、`npm run build:go`、`npm run check:go-fresh`、`npm run typecheck`、`npm test`、`npm run build`。
  - 量化门禁：
    1. 连接 5+ 集群（或 Kind/KWOK 模拟 5 集群、单集群 2,000+ Pods）时，虚拟列表滚动帧率稳定 `>= 55 fps`，渲染进程堆内存增量 `< 250 MB`（无 per-cluster iframe）。
    2. 断网恢复或 API Server 触发 `410 Gone` 后，`ops-daemon` 在 `5s` 内完成自动 Relist 并向前端补齐快照，零崩溃、零主进程 IPC 阻塞。

### 里程碑 M2：Bottom Dock 全栈交互（Logs / Exec & Node Shell / Monaco YAML Diff / Port-Forward）

- **文件落点**：
  - Go 引擎：`services/ops-daemon/internal/k8s/stream/{logs,exec,portforward}.go`、`internal/k8s/actions/{mutator,ssa_diff}.go`。
  - 契约与渲染层：`apps/desktop/package.json`（引入 `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-webgl`, `monaco-editor`, `dockview`）、`lib/terminalPool.ts`、`components/k8s/{K8sBottomDock,PodLogsTab,TerminalTab,YamlEditorTab,PortForwardsView,ResourceActionMenu}.tsx`。
- **任务清单**：
  - [x] M2.1 实现 Go 侧多容器 `Pod Logs` 流式拉取与 `epochMilliseconds` 归并排序、`client-go` SPDY/WS `Pod Exec` 与 `Node Shell`（含退出自动清理临时 Pod）。
  - [x] M2.2 实现 Go 侧 `Port-Forward` 托管与 `3s` 断线重连，以及 `Scale`、`Rollout Restart`、`Cordon/Uncordon`、`Drain/Evict`、`Delete/Force-Finalize` 与 `SSA Dry-Run Diff`。
  - [x] M2.3 落地可折叠 `K8sBottomDock`，集成单活跃 `WebglAddon` `TerminalPool`（`scrollback: 10_000` + 正则/大小写搜索）、多容器 `PodLogsTab`（限流 20k 行环形缓冲 + 导出）、懒加载 `MonacoEditor` / `MonacoDiffEditor`（SSA Dry-Run 对比预览）与 `PortForwardsView`。
- **验证命令与验收门禁**：
  - 命令：`cd services; go test ./ops-daemon/internal/k8s/stream/... ./ops-daemon/internal/k8s/actions/...`、`npm run build:go`、`npm run check`、`npm run build`。
  - 量化门禁：
    1. 连续打开 20 个 `Pod Exec` / `Node Shell` 终端标签并注入高频输出后切换标签，WebGL 上下文始终 `<= 1` 个且 **0 次黑屏/context loss**。
    2. `monaco-editor` 验证为独立异步 chunk 懒加载，不影响 Navis 首屏冷启动时间。

### 里程碑 M3：动态 CRD、Helm Go SDK、Metrics Provider 与 Dockview 分屏拆出

- **文件落点**：
  - Go 引擎：`services/ops-daemon/internal/k8s/watch/crd.go`、`internal/k8s/helm/client.go`、`internal/k8s/metrics/{provider,prom_client}.go`。
  - 渲染层：`components/k8s/{K8sWorkspace,CustomResourcesView,HelmView,ResourceMetricsChart}.tsx`、`lib/shortcuts.ts`、`components/CommandPalette.tsx`、`components/settings/`（K8s 同步目录与终端默认配置）。
- **任务清单**：
  - [x] M3.1 实现 `clustersInUse` 门控的 CRD Watch 与 `additionalPrinterColumns` JSONPath 提取，并在前端动态生成 Custom Resources 导航组与列表视图。
  - [x] M3.2 集成 `helm.sh/helm/v3/pkg/action` Go SDK，打通 Releases 列表、Revision 历史、Values/Manifest 查看、Install/Upgrade/Rollback/Uninstall 与 `HelmView`。
  - [x] M3.3 实现 `metrics-server`（50s TTL + 120 采样滚动历史）优先与 Prometheus Service 自动探测降级链，完善 `ClusterOverview` 与 Pod/Node 详情图表面板。
  - [x] M3.4 启用 `dockview` 主工作区分屏与 **Bottom Dock Tab 拖拽拆出至主区 / 拖回**，接入分层 `[data-keyboard-shortcut-scope]` 快捷键与 `CommandPalette.tsx` K8s 联合检索。
- **验证命令与验收门禁**：
  - 命令：`cd services; go test ./ops-daemon/internal/k8s/helm/... ./ops-daemon/internal/k8s/metrics/...`、`npm run build:go`、`npm run check`、`npm run build`。
  - 量化门禁：
    1. 在未安装 Prometheus 的标准集群中，`ClusterOverview` 与 Pod 详情可自动经 `metrics-server` 展示 CPU/Memory 实时图；存在 Prometheus Service 时自动切换并支持 `1h..24h` 区间查询。
    2. 将 Bottom Dock 的 Terminal / Logs Tab 拖拽拆出至主工作区左右分屏后，Terminal `FitAddon` 自适应尺寸无错位。

### 里程碑 M4：K8s MCP 工具集、HITL Diff 审批强化与 Cowork AI 诊断闭环

- **文件落点**：
  - Go 引擎：`services/ops-daemon/internal/store/store.go`（`approvals` 补充 `title`, `diff_preview`, `cluster_id`）、`internal/policy/gate.go`、`internal/mcp/{server.go,k8s_tools.go}`。
  - 主进程与渲染层：`apps/desktop/src/main/{coworkManager,opsDaemonClient}.ts`（修复 Claude 会话挂载 `opsDaemon` `/mcp` 端点及 WS `diffPreview` 传递）、`apps/desktop/src/renderer/src/components/{ApprovalCard.tsx,k8s/*}`。
- **任务清单**：
  - [x] M4.1 修复 `coworkManager.ts` 中 `claude` 会话未注入 `opsDaemon` `navis` `/mcp` 端点的缺口；验证 Micro-VM 与本地模式下 Claude/Codex 均能经 Lease Token 调用 `/mcp` 且宿主机 `~/.kube/config` 零泄漏进 VM。
  - [x] M4.2 扩展 `store.Approval` 与 `ApprovalGate` 支持 `title` + `diffPreview`，注册全部 K8s MCP 只读（`RiskReadOnly`）/ 变更（`RiskMutating`）/ 破坏性（`RiskDestructive`）工具并落盘 `audit_logs`。
  - [x] M4.3 接通活跃 K8s 上下文同步至 Cowork、`ApprovalCard.tsx` 内联 SSA Dry-Run Diff（含一键打开 Monaco Diff）及 Pod/Event/Log 一键「AI 诊断」闭环。
  - [x] M4.4 补充端到端安全测试（验证 Micro-VM 无权访问 `/api/*` 与宿主机 `~/.kube/config`）、性能压测回归与用户文档更新。
- **验证命令与验收门禁**：
  - 命令：`cd services; go test -race ./ops-daemon/...`、`npm run check`、`npm run vet:go`、`npm run build`、`npm run check:fuses`。
  - 量化门禁：
    1. Micro-VM 内执行只读 K8s MCP 工具直接成功；调用 `k8s_apply_yaml_diff` 或 `k8s_delete_resource` 时必定阻塞并在 Cowork `ApprovalCard` 弹出真实 Diff，`allow_always` 对 `RiskDestructive` 严格失效。
    2. 审计表 `audit_logs` 100% 记录所有只读/变更/拒绝/超时 K8s MCP 调用及耗时。

---

## 7. 待用户拍板的关键设计决策清单

在正式启动 M1 编码前，请确认以下 5 项架构取舍：

1. **多集群视图容器模式**：
   - **选项 A（推荐）**：**单窗口多集群 Tab + Dockview 分屏**（对齐 Lens `2026.11` `MainView`，不同集群的 Pods/Logs 可在同一窗口左右分屏对比，零多窗口进程内存倍增）。
   - **选项 B**：支持拖出独立 Electron 子窗口（增加跨窗口 Zustand 状态同步与多窗口 `WebContentsView` 管理复杂度）。
   - *建议*：M1–M3 坚持选项 A，把跨窗口独立化列为远期按需增强项。

2. **多集群后台连接与 Watch 激活策略**：
   - **选项 A（推荐）**：**按需懒连接 + 活跃视图引用计数**（Catalog 仅列举元数据；用户切入集群后才建连与拉取可见资源 Informer，切走空闲 `30s` 自动释放 Watch）。
   - **选项 B**：启动时自动连接全部 Pinned 集群并常驻核心资源 Watch（多集群场景下 API Server 压力与内存显著升高）。
   - *建议*：采用选项 A；可为 Pinned 集群提供一个可选「后台保活（Keep-Alive）」开关（默认关闭）。

3. **M1 首批覆盖资源与操作范围**：
   - **选项 A（推荐）**：覆盖 12 类高频核心内建资源（Nodes、Namespaces、Events、Pods、Deployments、StatefulSets、DaemonSets、Jobs、Services、Ingresses、ConfigMaps、Secrets/PVCs）+ 只读详情与基础状态，其余在 M2–M3 补齐。
   - **选项 B**：M1 仅做 Pods + Deployments 最小验证，M2 再扩充其余资源。
   - *建议*：采用选项 A（Go 侧基于统一 `DynamicSharedInformer` 实现，新增内建资源成本极低，能让 M1 即具备日常排障可用性）。

4. **Helm 与 Metrics 实现优先级**：
   - **选项 A（推荐）**：Go 侧直接内嵌 **Helm v3 Go SDK**（零外部 `helm` 二进制打包体积与版本漂移风险），Metrics 采用 **`metrics-server` 开箱即用 + Prometheus Service 自动探测降级**。
   - **选项 B**：跟随 Lens 捆绑跨平台 `kubectl` + `helm` 二进制子进程调用。
   - *建议*：采用选项 A，保持 `ops-daemon` 单一静态/原生 Go Sidecar 的交付优雅性。

5. **K8s MCP 写操作审批交互模式**：
   - **选项 A（推荐）**：复用 Cowork 现有底部 `ApprovalCard`（扩展 SSA Dry-Run Diff 展示 + 「在 Monaco 查看完整 Diff」弹窗），保持所有 AI 动作统一审批入口与快捷键（`1`/`Enter`/`2`/`Escape`）。
   - **选项 B**：在 K8s 视图顶部另起一套独立 K8s 专用审批弹窗。
   - *建议*：采用选项 A，避免用户在 Cowork 与 K8s 视图间切换时漏掉阻塞中的高危审批。

---

## 8. 交付与验证记录（2026-12-15）

- **用户决策**：5 项关键决策均按推荐选项 A 执行。
- **全量校验结果**：
  - `npm run check`（`EXIT=0`）：`lint`（Biome 检查 128 文件 0 错误）、`typecheck`（`@navis/ipc-contract` + `@navis/desktop` node/web 0 错误）、`test`（`@navis/ipc-contract` 1 文件 / 6 用例；`@navis/desktop` 18 文件 / 85 用例，含 `NamespaceFilter`、`ResourceTable` 2,500 Pods 虚拟滚动、`TerminalPool` 20 标签单活跃 WebGL 与 `ApprovalCard` Monaco Diff 单测）、`check:skills`、`check:fuses`、`vet:go`、`test:go`、`check:go-fresh`（`services/bin/navis-ops-daemon.exe` 新鲜）全绿。
  - `npm run build`（`EXIT=0`）：`apps/desktop/out/renderer/assets/vs-B4GbC_8s.js`（`7,568.74 kB`）+ `vs-BP4rz_Ag.css`（`255.16 kB`）确认为独立异步懒加载 chunk，未打入主入口 `index-DtjVlqMF.js`。
  - `cd services; go test -race -count=1 ./ops-daemon/...`（`EXIT=0`）：`ops-daemon` 全部 13 个含测试包（`api`, `gateway`, `k8s/{actions,cluster,helm,kubeconfig,metrics,stream,watch}`, `mcp`, `policy`, `scheduler`, `store`）竞态检测全绿。
- **安全与架构红线审计**：
  - `GatewayHandler()`（`gatewayMux`）仅暴露 `/healthz`、`/proxy/`、`/mcp`，对 `/api/k8s/*`、`/ws/k8s`、`/api/leases`、`/api/mcp-leases` 严格返回 404；
  - `POST /api/mcp-leases` + `OpsDaemonClient.createProxyLease` / `createMcpLease` 为 `claude` 与 `codex` 会话统一颁发短期 256-bit MCP Lease Token（严禁暴露主控 `daemonToken` 进 Micro-VM），宿主机 `~/.kube/config` 零挂载进 Micro-VM；
  - K8s 主工作区、虚拟列表、抽屉与 Bottom Dock 零 `backdrop-filter: blur(...)` 与零 `<iframe>`/`<webview>`。
- **双轴 Code Review 修复后复验（2026-12-15）**：
  - 修复全部 Standards（3 项硬违规 + 4 项内聚/代码异味）与 Spec（5 项部分实现 + 8 项运行期/接线缺陷）问题，并抽取 `k8sSchemas.ts`、`k8sDaemonClient.ts`、`k8s_store.go` 提升模块内聚性。
  - `npm run check`（`EXIT=0`）：`lint`（Biome 检查 135 文件 0 错误）、`typecheck`、`test`（`@navis/ipc-contract` 1 文件 / 6 用例；`@navis/desktop` 22 文件 / 98 用例，新增 `k8sWsClient`、`ResourceActionMenu`、`YamlEditorTab`、`ShellIntegration` 等回归单测）、`check:skills`、`check:fuses`、`vet:go`、`test:go`、`check:go-fresh`（`services/bin/navis-ops-daemon.exe` 新鲜）全绿。
  - `npm run build`（`EXIT=0`）：`vs-BLVuJYl_.js`（`7,568,746` 字节）仍为独立异步懒加载 Monaco chunk。
  - `cd services; go test -race -count=1 ./ops-daemon/...`（`EXIT=0`）：13 个含测试包全绿。

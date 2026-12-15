# Plan: Navis Linux SSH / SFTP 运维工作台全栈架构与 Cowork 视觉对齐设计（对标 terminal.icu）

- 日期：2026-12-15
- 状态：已完成 M1–M4 全栈开发、独立双轴评审修复与全量验收（用户拍板全部采用第 7 节推荐选项 A）
- 离线逆向索引：[terminal-icu-ssh-map.md](../../docs/references/terminal-icu-ssh-map.md)
- 关联基线：[docs/architecture.md](../../docs/architecture.md)、[2026-12-15-k8s-multi-cluster-architecture.md](2026-12-15-k8s-multi-cluster-architecture.md)、[2026-12-15-k8s-cowork-unification.md](2026-12-15-k8s-cowork-unification.md)
- 目标：
  1. 1:1 吸收 `terminal.icu`（XTerminal v5.12.18）经实战检验的 SSH/SFTP/无 Agent 监控/隧道/参数化快捷指令/并发多机广播交互范式，并以 **100% Cowork 全局主题**（象牙纸韵 / 暖炭曜石 + 低饱和矿石色板 + 零霓虹色 + 主工作区零 `backdrop-filter`）融入 Navis 单渲染器桌面壳。
  2. 以 **Go 1.26 纯 Go 零 CGo 引擎**（`services/ops-daemon/internal/ssh/` + `golang.org/x/crypto/ssh` + `github.com/pkg/sftp`）+ **Rust 原生密钥层**（`packages/navis-native` DPAPI/Keychain）+ **React 19 共享基础设施**（`sharedTerminalPool` / `Dockview` / 懒加载 `Monaco` / `components/ui`）重构底层架构，系统性超越 XTerminal 在 `~/.ssh/config`、`ssh-agent`、Swap/LoadAvg、主机级凭据加密与多终端显存控制上的短板。
  3. 严守 Navis 6 条架构硬约束（零凭据进 Micro-VM、控制面 EIPC 与 `/ws/ssh` 本地鉴权数据面分离、零 CGo、Go Sidecar 保鲜），并打通 `ssh_*` MCP 工具集、HITL `ApprovalGate` Diff 审批、升级 `skills/linux-host-forensics` 与一键「AI 诊断」+ `← 返回 SSH` 闭环。

---

## 1. terminal.icu (XTerminal v5.12.18) 逆向核心发现与 Navis 三层演进策略

基于对 `https://www.terminal.icu/`、`https://docs.xterminal.cn/`（59 篇文档 + 22 张界面截图，覆盖 v4.0–v5.8.6）及 `XTerminal-5.12.18-linux-amd64.deb`（`app.asar` 主进程 268 模块 / 274 Socket.IO RPC / 22 组中英 i18n / 733 份 `@withfig/autocomplete` 规范 / `shell-integration` 脚本）的离线逆向取证，结合 Navis 既有技术栈制定以下三层演进策略。

### 1.1 1:1 吸收的 UX 与工程范式

| 领域 | XTerminal v5.12.18 逆向依据（已验证） | Navis 1:1 吸收落地方案（Cowork 主题对齐） |
| :--- | :--- | :--- |
| **连接中心双栏 + 统一速连检索** | `connection.json` / `docs_overview_main.png`：左侧 Quick Views（全部/收藏/最近/10 日常用）+ 多级嵌套彩色文件夹；右侧统一 `ssh root@** / 搜索` 输入框、可自定义列虚拟主机表（OS 图标、ICMP/TCP 延迟、名称、一键复制地址、硬件信息开关、备注、多选批量栏） | 复用 Navis `ResourceTable` 虚拟表范式 + `Accordion` 文件夹树 + 矿石色点；新增统一 Quick Connect/Search 栏（解析 `ssh [-p port] user@host` 直接建连或按名/地址/备注过滤）与多选批量条（复制配置、复制副本、删除、发起并发会话） |
| **Dockview 三栏工作区与双侧极简 Icon Rail** | `layout.json` / `docs_ssh_terminal_rich.png`：左右极简图标活动轨（32–36px）按需开关停靠面板（SFTP/快捷命令/历史/监控/传输/隧道/书签），中央终端可拖拽四向分屏、双击标题栏最大化、支持全局与单机布局保存 | 直接复用 Navis 既有 `dockview-react` v8 与 `SplitHandle`，构建无 `backdrop-filter` 的实底三栏可拆出工作区，保留全局/单机布局持久化与底部可选轻量输入框 |
| **SFTP 文件工作区与工业级传输引擎** | `NodeSSH` / `ArchiveTransferService` / `CrossServerSftpTransferTask`：Tree/List/Dual-Pane 响应式切换、OSC 633 `定位` CWD 双向同步、拖拽与剪贴板上传、内嵌 Monaco 远程编辑（10MB 上限、`LF`/`CRLF`、GBK/UTF-8、脏页签拦截）、断点续传 + `stat` 校验 + `posix-rename@openssh.com` 原子替换、`sudo sftp-server` UID=0 实证提权、`tar` 文件夹压缩流与跨机直传 | Go `ops-daemon` 原生实现池化 SFTP、断点续传与原子重命名、`sudo sftp-server` UID=0 校验、压缩流与跨机直传；前端复用懒加载 `Monaco`（`YamlEditorTab.tsx` 模式）实现远程文件编辑与 Diff 对比 |
| **无 Agent `XTMON/1` 分级监控与进程弹窗** | `AgentlessCollector` / `MonitorPushService`（纠正旧文档 `~/.xterminal` 落地脚本）：通过 SSH exec stdin 管道执行只读 POSIX `/bin/sh` 探针，零远端落盘；按展开卡片动态裁剪探针区块；首采 200ms 补采 CPU；`bounded()` 3s 看门狗防挂起；BusyBox `/proc` 降级；≤10% 占空比、CPU≥85% 连续 3 次 2x..8x 退避、1500ms 打字静默、堡垒机暂停；独立可缩放进程管理弹窗（锁定 PID 1） | 1:1 吸收 `XTMON/1` 无 Agent 架构与全套服务端自保护机制，并在 Go 侧补全 **Swap** 与 **Load Average** 指标；前端采用可开关/拖拽排序的暖中性矿石风格卡片与虚拟滚动进程弹窗 |
| **参数化快捷指令与并发多机广播** | `commands.json` / `layout.json`（`connectedWindows`）：树形命令库、拼音首字母搜索、`${{param}}` 自定义参数（跨命令历史）+ `${{date}}`/`${{uuid}}`/`${{clipboard}}` 动态变量 + 实时预览；并发会话页支持多机平铺、多终端广播/单终端独立切换、独立 `^C`/`ESC` 广播按钮与多机批量上传 | 完整落地参数化快捷指令弹窗（高危主机默认「粘贴到输入框」而非回车直执行）与 `并发会话` 工作区，加入 `PROD` 红色确认护栏 |
| **SSH 隧道多路复用与快捷模板** | `W3` / `SSHService` / `TunnelAutostartRuntime`：连接中心与会话内双入口；支持 Local（`-L`）、Remote（`-R`）、Dynamic SOCKS5（`-D`）及 4 套常用模板（SOCKS5 1080 / MySQL / Web / Remote）；独立于终端页签的 SSH 连接复用与 `1s..30s` 指数重连 | 在 Go `ops-daemon` 复用主机 SSH 隧道管理器（对齐 `k8s/stream/portforward.go`），支持开机/唤醒自动重连与可点击本地端点 |
| **Shell Integration 命令块与历史** | `resources/shell-integration/*`：基于 VS Code 方案注入带 Nonce 校验的 `OSC 633`（`A/B/C/D/E` + `P;Cwd`），呈现命令块状态标、耗时、退出码、复制命令/输出、在 SFTP 打开 CWD 及结构化命令历史 | 经用户显式授权后按主机/全局开关启用 `OSC 633`（未开启时自动降级纯 PTY + `OSC 7` 被动识别），前端提供命令块导航与一键发起「AI 诊断」 |
| **`known_hosts` 握手暂停与保留 Scrollback 重连** | `verifyHostKey` 默认开启，首次信任或指纹变更时暂停 SSH 握手超时（最长 10m 等待 `accept_save`/`accept_once`/`reject`）；断线重连保留历史 scrollback，右上角克制状态胶囊提示并支持恢复 CWD | 完整采用握手暂停式 `ConfirmDialog` 验证流，重连保留 `sharedTerminalPool` 既有 `Terminal` 缓冲区与 `10,000` 行回滚 |

### 1.2 用 Go 1.26 `ops-daemon` + Rust `navis-native` + React 19 超越 XTerminal 的核心架构优势

1. **纯 Go 零 CGo 后端替代 NestJS + Socket.IO 274 RPC 单体**：
   - XTerminal 在 Electron 主进程内嵌 NestJS 9 + Socket.IO（274 条 `@SubscribeMessage` RPC）并依赖 `ssh2`（JS 密码学）与多项原生 C++ 插件（`better-sqlite3`、`raw-socket`、`rdp_proxy_native.node`），既增大主进程故障耦合面，也带来 Electron ABI 升级风险。
   - Navis 将全部 SSH/SFTP/监控/隧道引擎沉淀在独立 Go 1.26 Sidecar `services/ops-daemon/internal/ssh/`，直接利用已在 `services/ops-daemon/go.mod` 中的纯 Go `golang.org/x/crypto`（`v0.59.0`）升级为直接依赖 `golang.org/x/crypto/ssh` 并引入纯 Go `github.com/pkg/sftp` + 既有 `modernc.org/sqlite` WAL，**零 CGo、零 Electron 主进程字节搬运、天然高并发 Goroutine 复用**。
2. **正面补齐 XTerminal 逆向确认的 4 项核心功能缺口**：
   - **`~/.ssh/config` 一等公民双向发现与导入导出**：XTerminal 仅支持文本/JSON 导入导出，缺失 OpenSSH `~/.ssh/config`（含 `Include`、`ProxyJump`、`IdentityFile`、`ForwardAgent`）自动发现；Navis 复用 K8s `kubeconfig/watcher.go` 成熟范式实现只读实时发现、导入与合规导出。
   - **原生 `ssh-agent` 与 `ForwardAgent` 支持**：逆向确认 XTerminal 主进程显式传入 `agent: void 0`，完全未实现 `SSH_AUTH_SOCK` / OpenSSH Agent / Pageant 转发（其 `agent` 字段实际是网络代理 URL）。Navis Go 引擎原生对接 Windows OpenSSH Agent Named Pipe（`\\.\pipe\openssh-ssh-agent`）、Pageant 与 Unix `SSH_AUTH_SOCK`，并提供按主机显式开关的 `ForwardAgent`（受安全警告提示保护）。
   - **监控补全 `Swap` 与 `Load Average` + 权限弹窗补全 `chown`**：在 `XTMON/1` 探针中补充 `/proc/meminfo` `SwapTotal`/`SwapFree` 与 `/proc/loadavg` 1/5/15m 负载（与 vCPU 核数比对告警）；SFTP 权限对话框支持可视化 `chmod` + `chown user:group` 及递归 `-R` L3 确认。
   - **环境标签 + 矿石色身份系统**：在嵌套文件夹之外增加 `PROD` / `STAGING` / `DEV` 环境语义标记（复用抽象自 `k8sTheme.ts` 的 `opsTheme.ts`），自动触发生产红标与 L3 `confirmPhrase` 护栏。
3. **主机级 OS 密钥库加密信封 + 零凭据进 Micro-VM**：
   - 逆向确认 XTerminal 未在主进程调用 `Electron.safeStorage`，本机 `local-store.db` 依赖前端加密/明文 JSON；同时本仓审计发现 Navis `model_profiles.api_key` 仍以明文存于 Go SQLite 且 `credentials.rs` 尚未实现 macOS Keychain。
   - Navis SSH 模块率先落地 **OS DPAPI / macOS Keychain 密封每机 DEK + AES-256-GCM 凭据信封**，确保 SSH 密码、私钥、口令**绝不明文落 SQLite**、**绝不暴露给渲染层 JSON 响应**、**绝不注入 Micro-VM**。
4. **全局单活跃 WebGL `sharedTerminalPool` + 共享 `BaseTerminalPane`**：
   - XTerminal 允许最多 15 个并发 WebGL 上下文并在超过 7 个时被迫降级；Navis 复用已通过 Phase 0 压测验证的 `sharedTerminalPool`（全应用 K8s + SSH 共享至多 **1 个活跃 `WebglAddon`**，20 标签 50k 行 56–62 fps、0 context loss），将 `TerminalTab.tsx` 提炼为传输无关的 `BaseTerminalPane`，彻底杜绝多终端显存膨胀与黑屏。
5. **原生 Cowork AI + `ApprovalGate` + `skills/linux-host-forensics` 深度闭环**：
   - 摒弃 XTerminal 割裂的 `小易` 独立聊天窗与独立 `127.0.0.1:12335/mcp` 端口；Navis 将 `ssh_*` MCP 工具直接注册进既有 `ops-daemon` `/mcp` Server，全部经过 `policy.ApprovalGate` 阻塞审批与 `audit_logs` 统一审计，并打通终端/监控/SFTP 一键「AI 诊断」直达 Cowork + `← 返回 SSH · <host>` 暖陶土胶囊。

### 1.3 明确不做的范围（Non-Goals）

- **不做商业账号与云同步**：严禁引入云账号登录、微信 QR 绑定、VIP 等级与付费墙（`黄金VIP`/`钻石VIP`）、云端仓库同步/`仓库密码`、跨机付费备份及 Umami 遥测上报。
- **不做霓虹/花哨视觉与玻璃拟态**：严禁使用 `#3DBE71` 霓虹绿、20 套彩虹预设、窗口背景图、`backdrop-filter` 覆盖主工作区、全局窗口透明及 DOM 斑马纹（`zebraStripe`）。
- **不做范围蔓延的非 SSH 协议栈**：不引入 IronRDP WASM、VNC 客户端、独立 Markdown 笔记软件及独立 `小易` AI 聊天面板（本地终端仅作为第 7 节可选轻量扩展，不阻塞 SSH 核心）。
- **不做不安全的默认快捷行为**：绝不将 `${{password}}` 自动明文展开进远端 shell 历史；绝不在未显式开启时用 `Enter` 误采纳自动补全建议；绝不在 `PROD` 主机免确认执行破坏性命令（`SIGKILL`、`chmod -R`、并发广播、删除文件）。

---

## 2. Cowork 全局主题视觉契约与 UI/UX 信息架构（与 Cowork 100% 一致）

### 2.1 全局视觉、动效与安全交互硬约束

SSH 工作台作为 Navis 一等公民模块，必须与 `apps/desktop/src/renderer/src/styles/globals.css` 及 `components/ui/` 保持 **100% 视觉、动效与交互原语一致性**：

1. **双主题表面与语义色板（严格消费 CSS 变量，零硬编码霓虹色）**：
   - 浅色（`:root` 象牙纸韵）与深色（`.dark` 暖炭曜石，默认）全面使用 `--bg-canvas`、`--bg-sidebar`、`--bg-elevated`、`--bg-elevated-hover`、`--bg-code`、`--bg-code-header`、`--bg-hover`、`--bg-active`、`--border-hairline/subtle/machined/default/strong/focus`、`--specular-top` 与 `--text-primary/secondary/muted`。
   - 语义状态严格限定为 `--accent`（主交互）、`--claude` / `--claude-soft`（暖陶土，专用于 AI 诊断、待审批提示、`← 返回 SSH` 胶囊）、`--success`、`--warning`、`--danger` 及对应 `*-soft` 背景。
   - **合规硬门禁**：禁止在 `components/ssh/`、`TitleBar.tsx`、`Sidebar.tsx` 中出现 `#3DBE71`、`#22C58B`、`#06B6D4`、`#F43F5E`、`#4F8BFF`、`#10B981`、`#0EA5E9` 等霓虹色；禁止对主工作区、Dockview、表格行、终端、SFTP 树/列表、监控卡片或 Monaco 编辑器使用 `backdrop-filter`（仅保留 `.cds-popover-panel` 与 `.cds-dialog-backdrop` 瞬时浮层）。
2. **共享矿石色板与生产主机护栏（抽象 `lib/opsTheme.ts`）**：
   - 将 `lib/k8sTheme.ts` 中的 8 色低饱和矿石色板（`#5B82C4` Slate Blue、`#4B9B7E` Sage、`#C68F3C` Ochre、`#8B7BB8` Amethyst、`#4A98A0` Verdigris、`#C96E54` Terracotta、`#6D7DBB` Cobalt、`#6D9362` Moss）、`PROD_ACCENT_HEX = "#C85C56"` 及 `PROD`/`STAGING`/`DEV` 识别器提取为共享 `apps/desktop/src/renderer/src/lib/opsTheme.ts`（`k8sTheme.ts` 再导出兼容）。
   - SSH 文件夹色点与主机身份徽标复用矿石色板；标记为 `PROD`（通过 `envTag` 或主机名/别名命中 `prod`）的主机在 TitleBar、终端页签与监控头显示克制红系 `PROD` 徽标，并在高危删除、`SIGKILL`、`chmod -R`、并发广播时自动升级为 L3 `ConfirmDialog`（强制输入主机名 `confirmPhrase`）。
3. **按钮族、动效与共享原语**：
   - 全量复用 `components/ui/` 的 `Button`（`primary`/`secondary`/`ghost`/`danger`/`danger-ghost`/`ai`）、`IconButton`、`ConfirmDialog`（L1–L3，`submittingRef` 防重入 + 失败留窗内联报错）、`FormDialog`（L2 表单弹窗）、Portal `Popover` / `DropdownMenu`（防 `overflow-hidden` 裁切）、`SegmentedControl`（`.cds-seg-thumb`）、`Accordion`（CSS Grid `0fr -> 1fr`）、`SplitHandle`（6px 命中 / 1px 细线 / 2px `--accent`）、`Tooltip`、`FeedbackStates`（`EmptyState`、`ErrorState` 含 AI 诊断入口、`TableSkeleton` / `DetailSkeleton` 500ms Settle Slot）与 `ToastViewport` / `useToastStore`（含 `--navis-toast-bottom` 避让）。
   - 严格沿用 CDS 动效标尺（`--cds-dur-fast: 60ms`、`--cds-dur-snap: 120ms`、`--cds-dur-base: 200ms`、`--cds-dur-sheet: 300ms`）、双环 `:focus-visible`、`:active { scale(0.985) }` 及双通道 `reduced-motion`（`@media` + `html[data-reduced-motion="true"]`）；仅过渡态（`connecting`/`reconnecting`/传输中）启用 `.cds-working-halo`。

### 2.2 与 Navis 桌面壳融合方案

- **`Sidebar.tsx`（`apps/desktop/src/renderer/src/components/Sidebar.tsx`）**：
  - 激活已预置的 `data-testid="nav-mode-ssh"` 按钮（`Terminal` 图标），点击调用 `setActiveView("ssh")`（替换当前占位 Toast 并移除底部 `"SSH（即将推出）"` 文案）。
  - 当 `activeView === "ssh"` 时，侧边栏主体无缝切换为 `<SshNavigator />`：顶部为 `连接中心 (Home)` 入口 + 快速新建主机/并发会话按钮，中部为 Quick Views（全部/收藏/最近/常用）+ 折叠式嵌套彩色文件夹树（`ui/Accordion`）+ 已连接活跃会话列表（带矿石状态灯与快捷断开），保留底部统一设置与主题切换。
- **`TitleBar.tsx`（`apps/desktop/src/renderer/src/components/TitleBar.tsx`）**：
  - `activeView === "ssh"` 且处于活跃主机工作区时：
    - 左侧渲染暖中性双段精工胶囊（对齐 K8s 集群胶囊）：左段为矿石状态点 + 主机别名/`user@host` + `PROD` 环境徽标（点击呼出快速切机选择器 `Ctrl+P`）；右段为实时延迟 `ms` 与 `/ws/ssh` 连接微标（`Live` / `重连中` / `离线`）。
    - 右侧依次为：`待审批 (N)` 暖陶土胶囊（有 pending MCP 审批时弹出 `ApprovalCard` Popover）、`审计`（打开 `SshAuditPanel`）、`连接中心`（返回 Home 目录）、`并发会话`、`分屏 (Ctrl+\)`、`Dock`（切换底部传输/日志/快捷命令栏）。
  - `activeView === "cowork"` 时：泛化原有 `k8sReturnRefBySessionId` 为统一返回目标（或并行读取 `sshReturnRefBySessionId`），在由 SSH 发起的诊断会话顶栏渲染 `data-testid="cowork-return-ssh-btn"`（`← 返回 SSH · <hostAlias>` 暖陶土胶囊），点击调用 `returnToSshFromSession(sessionId)` 精准恢复至原主机分屏与面板。
- **`App.tsx` 与 `useAppStore.ts`（视图切换保活策略）**：
  - 扩展 `NavView = "cowork" | "k8s" | "ssh" | "skills-mcp" | "schedules"`，扩展 `SettingsTab` 在 Group 2 新增 `"ssh"`。
  - **关键保活约束**：与无状态视图不同，活跃 SSH 终端、SFTP 传输与监控会话在用户切去 Cowork 对话或查看 K8s 集群时**绝不能销毁断链**。`App.tsx` 在首次进入 `"ssh"`（或存在活跃 SSH 会话）后挂载 `<SshWorkspace />`，切离 `"ssh"` 时通过 `className="hidden"` 保持挂载（同步通知 `sharedTerminalPool.deactivate(...)` 释放 WebGL 上下文并暂停监控高频轮询，切回后即时恢复 WebGL 与 `FitAddon`），确保零断链且零后台显存占用。
- **`CommandPalette.tsx`（`Ctrl/Cmd+K`）**：
  - 新增 `@ssh` 前缀模式（与 `>`、`@k8s` 并列）：支持联合检索已保存主机（按别名/IP/备注/分组/拼音首字母）、快速连接表达式（直接敲 `ssh user@host` 回车建连）、活跃 SSH 会话、常用快捷指令、SSH 隧道、SFTP 与设置入口。
- **`lib/shortcuts.ts`（分层快捷键与终端安全让渡）**：
  - 扩展 `KeyboardShortcutScope` 增加 `"ssh-main-view" | "ssh-sftp" | "ssh-dock"`。
  - 现有 `isShortcutSuppressedTarget` 已拦截 `.xterm` 与 `.monaco-editor` 焦点，避免应用级 `Ctrl+W`/`Ctrl+N`/`Ctrl+K` 误拦截 Vim/`tmux`/远端 Shell 快捷键（仅 `Escape` 仍可关闭顶层弹窗，并在 `SshTab` 明确提示终端快捷键冲突边界）。
  - `App.tsx` 中 `newSession`（`Ctrl+N`）补充 `activeView !== "ssh"` 门控，避免在 SSH 工作台误建 Cowork 会话。
- **`SettingsModal`（`components/settings/`）**：
  - 在 `searchCatalog.ts` `SETTINGS_NAV` Group 2（`cowork` / `customize` / `k8s` 后）新增 `{ id: "ssh", label: "SSH 与终端", icon: Terminal, group: 2 }`，对应 `tabs/SshTab.tsx`（含 `~/.ssh/config` 同步源、默认终端字号/字体/回滚行数/光标样式/右键策略、保活与重连、Shell Integration 与监控策略、SFTP 冲突策略与传输并发、凭据库与外部 Vault 开关），并在 `SETTINGS_SEARCH_CATALOG` 注册全部可搜索锚点。

### 2.3 全局信息架构与布局拓扑

```mermaid
flowchart LR
  subgraph Shell["Navis Electron 单窗口壳 (Fuses 全锁 + 仅 TitleBar/Sidebar 透出原生材质)"]
    direction TB
    TB["TitleBar (44px): 主机胶囊/PROD 徽标/延迟 | 待审批 Popover | 审计 | 连接中心 | 并发会话 | 分屏"]
    subgraph Body["SSH 主体工作区 (实底无 backdrop-filter, 切视图 hidden 保活)"]
      direction LR
      subgraph Side["Sidebar (256px / 可折叠)"]
        Sw["Mode Switcher: Cowork | K8s | SSH"]
        Nav["SshNavigator: 连接中心 / Quick Views / 彩色文件夹树 / 活跃会话"]
      end
      subgraph Stage["SshWorkspace (Home 目录与 Dockview 会话态切换)"]
        direction LR
        LRail["左侧 Icon Rail (34px): SFTP / 快捷指令 / 历史 / 书签"]
        LPane["左停靠区 (SplitHandle 可调/折叠): SFTP Tree+List+Dual / 快捷指令 / 历史"]
        subgraph Center["中央 Dockview 多分屏主区 (实底无 blur)"]
          direction TB
          Tabs["多标签分屏: SshTerminalPane (单活跃 WebGL) | SshRemoteEditorTab (Monaco) | 并发会话"]
          QuickBar["可选底部轻量输入框 / 并发多机广播条 / 传输 Dock"]
          Tabs --- QuickBar
        end
        RPane["右停靠区 (SplitHandle 可调/折叠): 无 Agent 监控卡片 / 传输队列 / 会话隧道"]
        RRail["右侧 Icon Rail (34px): 监控 / 传输 / 隧道"]
        LRail --- LPane --- Center --- RPane --- RRail
      end
    end
  end
```

### 2.4 8 大核心视图与组件交互规格

1. **连接中心与主机编辑 (`SshConnectionCenter.tsx`, `SshHostTable.tsx`, `SshHostEditModal.tsx`)**：
   - 顶栏集成双用途 **Quick Connect / 搜索框**（`ssh user@host[:port] / 搜索主机…`）+ 当前分组/全局范围切换 + 环境过滤（全部 / `PROD` / `STAGING` / `DEV`）+ `新建主机`、`导入 ~/.ssh/config / JSON`、`凭据库`、`隧道`。
   - 虚拟滚动主机表（复用 `@tanstack/react-table` + `@tanstack/react-virtual`，行高 `36px`）：多选复选框、收藏星标、OS 发行版图标、ICMP/TCP 延迟胶囊、名称 + `PROD` 徽标、地址（悬停一键复制）、硬件摘要开关（CPU/内存/磁盘芯片）、来源标签（手动 / `~/.ssh/config`）、操作列（`连接` / `编辑` / `更多 ⋮` Portal `DropdownMenu`）。多选后浮出批量栏（`并发会话` / `复制副本` / `批量删除`）。
   - 分标签 `FormDialog` 主机编辑弹窗（`基本信息`、`连接与认证`、`跳板机与代理`、`初始化与环境`、`高级选项` + `测试连接` 实时探测反馈）。
2. **Dockview SSH 会话工作区 (`SshWorkspace.tsx`, `SshSessionView.tsx`)**：
   - 复用 `K8sWorkspace.tsx` 成熟的 `DockviewReact` + `globals.css` 实底变量覆盖，支持水平/垂直切分（`Ctrl+\`）、拖拽重排、双击标签栏最大化/还原、同主机多终端副本、以及左右 34px 极简活动轨按需开关停靠面板（支持全局默认布局与单主机独立布局记忆）。
3. **共享终端内核 `BaseTerminalPane` + `SshTerminalPane.tsx`**：
   - 从 `components/k8s/TerminalTab.tsx` 抽取 `apps/desktop/src/renderer/src/components/shared/BaseTerminalPane.tsx`：封装 `sharedTerminalPool` 单活跃 `WebglAddon` 挂载/激活/释放、`ResizeObserver` + `FitAddon`、内联 `Ctrl/Cmd+F` 正则/大小写搜索条、字号 `10–20px` 步进、清屏、重连状态条、可定制右键菜单（粘贴安全确认）及选取最后 50 行发起「AI 诊断」。
   - `SshTerminalPane.tsx` 在其上叠加 SSH 专属能力：通过 `sshWsClient` 挂载 `/ws/ssh` PTY 流、保留 scrollback 无缝重连 + 可选 CWD 恢复、Shell Integration `OSC 633` 命令块装饰（退出码/耗时/复制命令与输出/在 SFTP 打开 CWD/对失败命令块一键 AI 诊断）、懒加载命令补全弹层（密码提示期间自动抑制，默认 `Tab` 采纳不拦截 `Enter`）及可选 ZMODEM `rz`/`sz` 传输提示。
4. **SFTP 文件工作区、传输队列与远程 Monaco 编辑 (`SshSftpPanel.tsx`, `SshTransferQueue.tsx`, `SshRemoteEditorTab.tsx`, `SshChmodChownDialog.tsx`)**：
   - 支持 **目录树**、**详情列表**、**双栏（本地/远端或双远端，窄屏自动上下堆叠）** 一键切换，顶部含面包屑、过滤框、`定位`（同步终端 CWD）与反向 `在终端 cd 到此目录`、隐藏文件开关、目录书签、以及带明显警示徽标的 **`sudo` Root 提权开关**。
   - 支持 OS 拖拽上传（悬停目录 1s 自动展开）、剪贴板粘贴上传、多选批量下载/删除/权限修改、压缩包双击解压、文件夹 `tar` 流式压缩上传/下载与跨机 SFTP 拖放直传。
   - 点击文本/配置文件在中央 Dockview 打开 `SshRemoteEditorTab`（复用 `YamlEditorTab.tsx` 懒加载 `loadMonaco()`）：支持 `10 MB` 保护阈值、`LF`/`CRLF` 与 UTF-8/GBK 切换、图片预览、保存前可选 Diff 预览、脏页签关闭 L1 `ConfirmDialog` 拦截；`SshChmodChownDialog` 提供 3×3 权限矩阵 + `owner:group` + `sudo` + `-R` 递归选项与实时 `chmod`/`chown` 命令预览。
   - `SshTransferQueue` 展示全部/上传/下载/进行中/已完成筛选、速率/进度条、暂停/断点续传/取消、冲突策略（每次询问/覆盖/跳过/重命名），并通过 `--navis-toast-bottom` 与 Toast 互不遮挡。
5. **无 Agent 实时监控卡片与进程管理弹窗 (`SshMonitorPanel.tsx`, `SshProcessManagerModal.tsx`)**：
   - 右侧停靠 7 张可开关/拖拽排序的暖中性实底卡片（隐藏即停采对应指标）：① **系统**（IP 复制、OS、内核、时区、Uptime、**1/5/15m Load Average**）；② **CPU**（总使用率折线 + 每核柱条 + Top CPU 进程）；③ **内存与 Swap**（已用/缓存/空闲环形条 + **Swap 使用率** + Top 内存进程）；④ **网络**（已过滤容器/虚拟网卡的实时上下行速率与累计流量）；⑤ **磁盘**（按挂载点展示容量与读写 I/O，自动隐藏 EFI/tmpfs/overlay）；⑥ **GPU**（`nvidia-smi` 利用率/显存/温度/功耗，无卡自动隐藏）；⑦ **进程 Top 预览** + `查看全部` 按钮。
   - `SshProcessManagerModal` 虚拟滚动展示全量进程（PID/PPID/USER/STAT/CPU%/MEM/START/CMD），支持搜索、排序、自动刷新、`SIGTERM`（L1 确认）与 `SIGKILL`（L2 确认；`PROD` 主机升级 L3 `confirmPhrase`；**强制锁定 `PID <= 1`**）。
6. **SSH 隧道管理视图 (`SshTunnelsView.tsx`)**：
   - 连接中心与会话右侧双入口；支持 Local（`-L`）、Remote（`-R`）、Dynamic SOCKS5（`-D`）规则 CRUD、4 套一键填充模板（SOCKS5 `1080`、MySQL `3306->3307`、Web `80->8080`、Remote `9000->3000`）、批量启停、自动重连开关、状态灯与一键复制/打开本地端点。
7. **参数化快捷指令与并发多机广播 (`SshQuickCommandsPanel.tsx`, `SshConcurrentWorkspace.tsx`)**：
   - 树形分组快捷命令（支持拼音/关键字过滤），解析 `${{param}}`（带历史值自动补全）与 `${{date:fmt}}`/`${{time}}`/`${{timestamp}}`/`${{uuid}}`/`${{random:len}}`/`${{clipboard}}` 动态变量，弹窗实时预览最终命令（敏感字段可遮蔽），默认双击行为支持配置（`PROD` 推荐默认「填充至输入框」）。
   - `SshConcurrentWorkspace`：从连接中心多选主机一键进入，左侧主机列表可随时增删/重连，中央平铺多机终端，底部统一输入栏支持 `广播至已选主机` / `单终端独立` 切换、独立 `^C` / `ESC` 急停广播按钮与多机批量文件上传；若目标包含 `PROD` 主机，底部显示醒目红系提醒条且首次广播需确认。
8. **凭据库、外部 Vault 与 `known_hosts` 验证弹窗 (`SshCredentialsDialog.tsx`, `SshHostKeyVerifyDialog.tsx`)**：
   - 统一管理可复用登录身份（密码 / 私钥 / 交互认证）、SSH 密钥对生成器（Ed25519 / RSA-4096）、外部 Vault 引用（OS Keychain / KeePassXC / 1Password）与 `known_hosts` 信任列表（查看 SHA256/MD5 指纹、删除旧指纹）。
   - `SshHostKeyVerifyDialog` 基于 `ConfirmDialog`：首次连接呈 `info` 态（展示算法、SHA256 与 MD5 指纹，提供「信任并保存」「仅本次信任」「拒绝」）；指纹变更呈 `danger` 态（醒目 MITM 警告，要求明确勾选风险复选框方可覆盖）。

---

## 3. Go 1.26 纯 Go SSH/SFTP/监控/隧道引擎设计（`services/ops-daemon/internal/ssh/`）

### 3.1 目录与模块职责划分

```text
services/ops-daemon/internal/ssh/
├── types/
│   └── types.go           # Host/Group/Identity/Tunnel/QuickCommand/KnownHost/Monitor/SFTP/WS 帧结构
├── vault/
│   ├── envelope.go        # 每机 256-bit DEK + AES-256-GCM 密文信封 (enc-v1) 与内存零化
│   └── external.go        # OS Keychain / KeePassXC / 1Password 零 shell 外部凭据适配器 + 短 TTL 缓存
├── config/
│   ├── parser.go          # OpenSSH ~/.ssh/config 解析 (Include/Host/ProxyJump/IdentityFile/ForwardAgent)
│   └── watcher.go         # fsnotify + Windows WSL polling 监听与增量发现同步
├── knownhosts/
│   └── store.go           # SHA256/MD5 指纹校验、握手期阻塞等待用户决策 (10m timeout) 与 SQLite 持久化
├── dialer/
│   ├── manager.go         # HostConnectionManager 连接池、状态机、串行锁、ProxyJump (≤20跳) 与退避重连
│   ├── proxy.go           # SOCKS4/5、HTTP(S) CONNECT 与系统代理拨号器
│   ├── agent_unix.go      # Unix SSH_AUTH_SOCK 客户端与 ForwardAgent 转发
│   ├── agent_windows.go   # Windows OpenSSH Named Pipe (\\.\pipe\openssh-ssh-agent) / Pageant 接入
│   └── auth.go            # 认证优先级、keyboard-interactive 2FA (≥120s/10m) 与 OTP 正则保护
├── pty/
│   ├── session.go         # SSH PTY Shell、WindowChange、保留状态重连与非阻塞写队列
│   ├── shell_int.go       # 可选 OSC 633 Shell Integration 脚本原子部署与 Nonce 校验
│   └── zmodem.go          # 可选 ZMODEM 帧侦测与安全流转接 (sz/rz)
├── sftp/
│   ├── pool.go            # 每主机池化 SFTP Client、空闲回收、单操作超时与限流驱逐
│   ├── elevate.go         # sudo sftp-server 9 路径探测 + UID=0 实证校验 + 代次切换与密码零化
│   ├── transfer.go        # 上传暂存/偏移断点续传/stat 校验/chmod 保留/posix-rename@openssh.com 原子替换与下载流
│   ├── archive.go         # tar 文件夹压缩流传输 (自动跳过已压缩后缀/拒收 symlink) + 远程解压
│   └── cross_transfer.go  # 跨机 SFTP 双端直接流式拷贝 + 冲突回调
├── monitor/
│   ├── script.go          # XTMON/1 纯 POSIX /bin/sh 无 Agent 探针模板 (含 Swap/LoadAvg/bounded 看门狗/BusyBox 降级)
│   ├── parser.go          # 探针输出解析、容器/虚拟网卡 22 项过滤、EFI/tmpfs 过滤、delta CPU/网卡速率计算
│   └── scheduler.go       # 分级轮询、≤10% 占空比 EWMA、高 CPU 退避、1500ms 打字静默与堡垒机门控
├── tunnel/
│   └── manager.go         # Local (-L) / Remote (-R) / Dynamic SOCKS5 (-D) 隧道托管、连接复用与指数重连
└── stream/
    └── ws_hub.go          # /ws/ssh 本地鉴权多路复用中心 (单次 streamToken + auth.refresh + 背压保护)
```

> **依赖增量（严格零 CGo）**：`services/ops-daemon/go.mod` 将已有间接依赖 `golang.org/x/crypto v0.59.0` 升级为直接依赖（`golang.org/x/crypto/ssh`、`ssh/agent`、`ssh/knownhosts`），并新增纯 Go 零 CGo 依赖 `github.com/pkg/sftp`（支持 `PosixRename` 扩展）、`golang.org/x/net/proxy`（SOCKS5 拨号，已有 `golang.org/x/net`）与 `github.com/Microsoft/go-winio`（Windows OpenSSH Agent Named Pipe，已在 `services/cowork-svc/go.mod` 使用）。

### 3.2 连接状态机、多跳 ProxyJump、网络代理与 `ssh-agent`

```mermaid
stateDiagram-v2
  [*] --> disconnected: 主机配置加载 / ~/.ssh/config 发现 (懒连接)
  disconnected --> dialing: 打开终端 / SFTP / 隧道 / AI MCP 调用
  dialing --> hostkey_verify: 首次连接或指纹变更 (暂停握手超时, 最长 10m)
  hostkey_verify --> authenticating: 用户 accept_save 或 accept_once
  hostkey_verify --> disconnected: 用户 reject 或超时
  dialing --> authenticating: known_hosts 校验通过
  authenticating --> awaiting_2fa: keyboard-interactive 挑战 (超时扩至 >=120s/10m)
  awaiting_2fa --> authenticating: 用户提交 OTP/响应
  authenticating --> connected: SSH 会话建立 + Keepalive 启动
  authenticating --> auth_failed: 密钥/密码/2FA 拒绝 (失效外部 Vault 缓存)
  dialing --> unreachable: DNS/TCP/Proxy/跳板机超时或拒绝
  connected --> reconnecting: Keepalive 连续丢包 / 网络切换 / OS 休眠唤醒
  reconnecting --> connected: 指数退避重建 (1s..30s) + 5s powerMonitor 防抖唤醒
  reconnecting --> unreachable: 退避耗尽 (保留前端终端 scrollback, 提供一键重连)
  auth_failed --> dialing: 用户更新凭据后重试
  unreachable --> dialing: 用户手动重连或网络恢复
  connected --> disconnected: 所有 PTY/SFTP/隧道引用归零空闲回收或手动断开
```

- **多跳 ProxyJump 链（≤20 跳）**：支持引用已保存主机组成有序跳板链，建连前执行 DFS 环路检测，逐跳通过上一跳 `ssh.Client.Dial("tcp", nextAddr)` 建立隧道，并对**每一跳独立执行 `hostVerifier` 与 2FA 交互**；任一跳失败或取消时反向释放整条链路。
- **网络代理 precedence**：严格按 `Local -> Network Proxy (SOCKS4/5 / HTTP(S) CONNECT / 系统代理) -> Bastion Chain -> Target` 拨号，提供非破坏性 `disableProxy` 开关；复用 `packages/navis-native` `getSystemProxy()`，统一覆盖 Terminal、SFTP 与 Tunnel。
- **原生 `ssh-agent` 与 `ForwardAgent`**：
  - Windows 通过 `github.com/Microsoft/go-winio`（已在 `services/go.work` 生态内）连接 `\\.\pipe\openssh-ssh-agent`，可选兼容 Pageant 命名管道；macOS/Linux 连接 `SSH_AUTH_SOCK`。
  - 默认关闭 `ForwardAgent`；主机显式开启时仅向该会话转发认证代理请求，并在主机卡片/TitleBar 提示「Agent 转发已开启」。
- **认证策略与 2FA 护栏**：支持按主机自定义 `authOrder`（默认有密钥优先 `publickey -> agent -> keyboard-interactive -> password`），遇到 `keyboard-interactive` 时将握手超时扩展至 `>=120s`（最大 10m），并用正则 `/验证码|动态口令|otp|totp|passcode|verification code|authenticator/i` 阻止自动填充密码到 OTP 挑战框。

### 3.3 `~/.ssh/config` 一等公民解析与热监听

- 复用 `internal/k8s/kubeconfig/watcher.go` 经验证的模式（`fsnotify` + Windows `\\wsl.localhost\`/`\\wsl$\` 2s 轮询 + 100ms 防抖 + 单文件 `2 MiB` 上限）。
- 解析 `~/.ssh/config` 与 `Include` 指令（展开通配符，防递归环路），提取非通配 `Host` 条目及继承的 `HostName`、`User`、`Port`、`IdentityFile`、`ProxyJump`、`ProxyCommand`、`ForwardAgent`、`ServerAliveInterval`、`ServerAliveCountMax`。
- 发现条目以 `source: "ssh_config"` 标识呈现在连接中心（只读同步元数据，用户修改覆盖值存 Navis 本地偏好，**绝不擅自改写用户 `~/.ssh/config`**）；同时支持「导入为 Navis 托管主机」与「导出选中主机为标准 OpenSSH Config 片段（自动脱敏密码与私钥原文）」。

### 3.4 无 Agent `XTMON/1` 分级监控引擎

- **零远端落盘协议**：通过复用 SSH 连接开启独立只读 exec 会话，将按当前可见卡片动态裁剪后的 POSIX `/bin/sh` 探针脚本（标记 `# @xtmon <sections>`）经 `stdin` 喂给 `/bin/sh -s -- '<sections>'`，远端**不创建、不修改任何文件**。
- **探针采集与增强字段**：
  - `time` / `os`：`/etc/os-release`、`/proc/uptime`、时区及 **`/proc/loadavg`（1/5/15m 负载 + `nproc` 核数）**。
  - `cpu`：读取 `/proc/stat`（限制前 2MB），首次无基线时等待 **200ms** 触发一次轻量 `cpu` 补采以实现首屏瞬时出数。
  - `mem`：纯 Shell 解析 `/proc/meminfo`，提取 `MemTotal`/`MemFree`/`Buffers`/`Cached`/`SReclaimable` **及 `SwapTotal`/`SwapFree`**。
  - `net` / `diskio` / `df`：`/proc/net/dev` + `/sys/class/net/<iface>` 分类（Go 侧过滤 `docker*`/`veth*`/`br-*`/`cali*`/`flannel*`/`cni*`/`kube-ipvs*`/`tunl*` 等 22 类虚拟网卡）、`/proc/diskstats`（解析 `dm-*` mapper 名）、`bounded df -kP`（降级 BusyBox `df -k`，过滤 `nfs`/`fuse`/`tmpfs`/`overlay`/`/boot/efi`/`/snap`/`/var/lib/docker`/`/var/lib/kubelet`）。
  - `psum` / `top` / `ps`：优先单趟 `ps -e -o ... | awk` 仅回传 Top 5 CPU + Top 5 RSS（≤10 行）；无 `awk` 或 BusyBox 环境自动降级为纯 Shell 遍历 `/proc/[0-9]*/stat` 回传 ticks 由 Go 侧计算差值；进程管理弹窗过滤 `pid <= 1`。
  - `gpu`：`bounded nvidia-smi --query-gpu=...`（无 GPU 时标记 `unsupported` 停止重复探测）。
- **防干扰与服务端自保护机制**：
  - **`bounded()` 看门狗**：优先 `timeout -k 1 3`，缺失时用 POSIX 子 Shell `sleep 3 -> TERM -> sleep 1 -> KILL`，确保挂死的 NFS 挂载或驱动永不拖死监控通道。
  - **分级轮询**：默认基础间隔 `5s`（最小 `3s`、最大 `60s`）；`fast`（CPU/Net）=`1×`，`medium`（Mem/Swap/DiskIO）=`max(3×, 9s)`，`slow`（OS/Disk 空间）=`max(10×, 30s)`，`process`=`max(1×, 5s)`。
  - **四重退避与静默**：① **≤10% 占空比上限**（EWMA 耗时 `nextSampleAt = now + min(5m, ceil(sampleMs * 9))`）；② **高 CPU 自适应退避**（CPU ≥85% 连续 3 次采样后间隔倍增 `2x -> 4x -> 8x`）；③ **失败指数退避**（`2^(n-1)` 至 `8x`，连续超限自动暂停并给 UI 展示重启按钮）；④ **1500ms 打字静默延迟**（终端有输入期间延后轮询）+ **堡垒机/JumpServer 资产菜单检测**（`SessionChannelGate` 自动暂停附加 exec 通道，若远端拒绝 exec 则永久标记只读终端模式）。

### 3.5 SFTP 池化、断点续传、`sudo` 提权、`tar` 归档与跨机直传

- **连接池与单操作超时**：每主机维护最多 4 个复用的 `*sftp.Client` 通道（闲置 60s 自动回收），所有列表/Stat 操作绑定独立超时上下文；触发 SSH 通道限流错误时主动驱逐空闲 SFTP 通道避免挤占主终端。
- **原子上传与断点续传**：
  1. 解析目标 `RealPath` 并确保父目录存在，上传至同目录隐藏暂存文件 `.navis-part-<id>`。
  2. 断点续传校验远端暂存大小 `Z`（若 `Z > localSize` 拒绝续传防损坏），从偏移 `Z` 追加写入，完成后校对 `stat.Size() == localSize`。
  3. 若目标已存在则保留其原 `chmod` 权限位（`mode & 0o7777`），通过 SFTP 扩展 **`posix-rename@openssh.com`** 原子覆盖目标文件（不支持时降级常规 `Rename`），防止编辑关键配置中途断网导致半截文件。
- **`sudo sftp-server` Root 提权**：按顺序探测 9 处标准路径（`/usr/lib/openssh/sftp-server`、`/usr/libexec/openssh/sftp-server`、`/usr/lib/sftp-server` 等），执行 `sudo` 启动提权通道后通过读取 `/proc/self/status` `Uid` 或探针文件属主**实证验证 `UID == 0`** 后才切换提权代次（`sftpTransportGeneration++`），退出提权时立即零化内存中的临时 sudo 密码缓冲。
- **文件夹 `tar` 压缩流与跨机直传**：
  - 大目录上传/下载提供流式 `tar` 打包传输（自动跳过 `.zip`/`.gz`/`.zst`/`.xz`/`.7z`/`.jpg`/`.mp4` 等已压缩文件以节省 CPU），默认 `symlinkPolicy: "reject"` 防止符号链接逃逸，作业元数据持久化到 SQLite `ssh_transfer_jobs`（重启恢复为 `paused`）。
  - 跨机传输在 Go 侧直接对接 `srcSftp.Open` -> `io.CopyBuffer` -> `dstSftp.Create`（无需落地宿主机临时文件），冲突时向前端推送 `sftp.transfer.conflict` 决策帧。

### 3.6 SQLite WAL 数据模型与主机级凭据加密信封

在 `services/ops-daemon/internal/store/ssh_store.go`（与既有 `k8s_store.go` 对称）扩展以下 WAL 表（`PRAGMA journal_mode=WAL; foreign_keys=ON;`）：

| 表名 | 核心字段与职责 |
| :--- | :--- |
| `ssh_groups` | `id`, `name`, `parent_id`, `color`, `sort_order`, `created_at`, `updated_at`（嵌套彩色文件夹树） |
| `ssh_hosts` | `id`, `group_id`, `source`（`manual`\|`ssh_config`）, `title`, `host`, `port`, `username`, `auth_type`, `identity_id`, `external_cred_json`, `secret_ciphertext`（仅密文）, `proxy_jump_chain_json`, `proxy_url`, `disable_proxy`, `forward_agent`, `verify_host_key`, `env_tag`（`prod`\|`staging`\|`dev`\|`""`）, `color_accent`, `favorite`, `last_connected_at`, `connect_count`, `options_json`, `note`, `deleted_at` |
| `ssh_identities` | `id`, `name`, `kind`（`password`\|`private_key`\|`interactive`）, `username`, `public_key_fingerprint`, `secret_ciphertext`（仅密文）, `created_at`, `updated_at` |
| `ssh_known_hosts` | `host_port`（PK）, `key_type`, `sha256_fingerprint`, `md5_fingerprint`, `public_key_base64`, `first_trusted_at`, `last_trusted_at` |
| `ssh_tunnels` | `id`, `host_id`, `name`, `direction`（`local`\|`remote`\|`dynamic`）, `local_addr`, `local_port`, `remote_addr`, `remote_port`, `auto_start`, `auto_reconnect`, `created_at`, `updated_at` |
| `ssh_quick_commands` | `id`, `group_id`, `name`, `content`, `exec_mode`（`fill`\|`paste`\|`exec`）, `note`, `param_history_json`, `sort_order` |
| `ssh_bookmarks` | `id`, `host_id`（可空=全局）, `label`, `remote_path`, `created_at` |
| `ssh_transfer_jobs` | `id`, `host_id`, `target_host_id`, `direction`, `mode`（`file`\|`archive`\|`cross`）, `local_path`, `remote_path`, `status`, `bytes_done`, `bytes_total`, `conflict_policy`, `error_text`, `updated_at` |
| `ssh_command_history` | `id`, `host_id`, `session_id`, `command_text`, `cwd`, `exit_code`, `duration_ms`, `executed_at` |

- **主机级凭据加密信封设计（补齐审计发现的 2 处底层缺口）**：
  1. **补齐 `packages/navis-native/src/credentials.rs` 跨平台加密**：Windows 继续使用 Win32 DPAPI（`CryptProtectData` / `CryptUnprotectData` + `CRYPTPROTECT_UI_FORBIDDEN` + `DpapiBlobGuard` 零化）；**M1 同步补齐 macOS Security Framework Keychain 支持**（替换当前 `#[cfg(not(windows))]` 报错存根），并明确禁止生产环境 SSH 凭据库降级为 `nativeBridge.ts` 的 `plain-v1:` Base64。
  2. **每机 DEK + AES-256-GCM 密文落盘**：首次启动由 Electron Main 生成 32 字节随机 DEK，经 `@navis/native` `encryptSecret` 密封落盘至 `<dataDir>/vault-dek.sealed`（`0600`）；拉起 `navis-ops-daemon` 后，Electron Main 解封 DEK 并通过 **单次鉴权 loopback `POST /api/ssh/vault/unlock`**（或启动 stdin 管道，**严禁经 CLI 参数或环境变量暴露**）注入 Go 内存；`ops-daemon` 使用 `AES-256-GCM` 配合 `AAD = "ssh:<tableName>:<recordId>"` 加解密 `secret_ciphertext` 列（格式 `enc-v1:<base64Nonce>:<base64CipherAndTag>`），确保 SQLite 文件本身不含任何明文凭据，且结构体密码字段一律标注 `json:"-"`，审计日志与错误消息做严格脱敏。
  3. **外部凭据库零 Shell 适配器**：对 OS Keychain / KeePassXC（`keepassxc-cli`）/ 1Password（`op`）调用严格使用 `exec.Command` 参数数组（无 Shell 解释）、拒绝控制字符与前导 `-` 注入、短 TTL 内存缓存并在 SSH 认证失败时自动清除。

---

## 4. 跨进程协议与数据面契约（`packages/ipc-contract` + Main + `/ws/ssh`）

### 4.1 控制面 vs 数据面分离序列图

```mermaid
sequenceDiagram
  autonumber
  participant UI as Renderer (React 19)
  participant Main as Electron Main (EIPC + Zod)
  participant Native as Rust navis-native (DPAPI/Keychain)
  participant OpsD as Go ops-daemon (controlMux 127.0.0.1)
  participant Host as Remote Linux Host (SSH/SFTP)

  Note over Main,OpsD: 启动期安全解封 (仅宿主机内存, 零明文落 SQLite)
  Main->>Native: decryptSecret(vault-dek.sealed)
  Native-->>Main: 32B DEK
  Main->>OpsD: POST /api/ssh/vault/unlock (Bearer MasterToken)
  OpsD-->>Main: { unlocked: true }

  Note over UI,Main: 控制面: Typed EIPC ($eipc_message$_navis.ssh_$_*)
  UI->>Main: ssh.listHosts() / ssh.issueStreamLease({ hostId? })
  Main->>OpsD: POST /api/ssh/stream-leases (Bearer MasterToken)
  OpsD-->>Main: { wsUrl: "ws://127.0.0.1:{port}/ws/ssh", streamToken, expiresAt }
  Main-->>UI: SshStreamLease (MasterToken 永不暴露给 Renderer)

  Note over UI,OpsD: 数据面: 本地鉴权 /ws/ssh (单次 streamToken + 14m 无感 auth.refresh)
  UI->>OpsD: WS Connect /ws/ssh?token={streamToken}
  UI->>OpsD: { op: "pty.open", reqId, hostId, cols, rows }
  OpsD->>Host: SSH Dial (Proxy -> Bastion -> Target)
  Host-->>OpsD: Server Host Key (首次或变更)
  OpsD-->>UI: { op: "hostkey.prompt", promptId, hostPort, sha256, md5, reason }
  UI-->>OpsD: { op: "hostkey.decide", promptId, decision: "accept_save" }
  OpsD->>Host: Open Shell PTY + XTMON/1 Monitor + SFTP Pool
  Host-->>OpsD: PTY stdout / Monitor JSON / SFTP Progress
  OpsD-->>UI: { op: "pty.out" | "monitor.data" | "sftp.transfer.progress" }

  Note over UI,OpsD: 到期前 60s 无感续租 (终端零断流)
  UI->>Main: ssh.issueStreamLease()
  Main-->>UI: nextLease (新单次 streamToken)
  UI->>OpsD: { op: "auth.refresh", reqId, streamToken: nextLease.streamToken }
  OpsD-->>UI: { op: "auth.refreshed", reqId, expiresAt }
```

### 4.2 新增 `EIPC_CHANNELS.ssh.*` 控制面通道契约

在 `packages/ipc-contract/src/` 新增 `sshSchemas.ts`，并在 `channels.ts`、`api.ts`、`preload/index.ts`、`main/ipcHandlers.ts`（统一经 `assertTrustedSender` + Zod `.parse()`）、`main/sshDaemonClient.ts`、`main/sshBridge.ts` 及 **`renderer/src/lib/navisClient.ts`（`noopFallback` 100% 同步补齐，遵守 `CODING_STANDARDS.md` HMR 韧性规范）** 落地以下通道：

| 通道域 (`EIPC_CHANNELS.ssh.*`) | 类型 | 核心职责与返回约束 |
| :--- | :--- | :--- |
| `listHosts` / `saveHost` / `deleteHost` / `duplicateHost` / `testConnection` / `pingHosts` | Message | 主机 CRUD、连通性探测与延迟批量探测（**绝不回传明文密码/私钥**，仅返回 `hasSecret` 与指纹） |
| `listGroups` / `saveGroup` / `deleteGroup` / `reorderGroups` | Message | 嵌套彩色文件夹管理 |
| `listIdentities` / `saveIdentity` / `deleteIdentity` / `generateKeyPair` | Message | 托管凭据库 CRUD 与 Ed25519/RSA 密钥生成（私钥直接加密入库，仅返回公钥与指纹） |
| `listKnownHosts` / `removeKnownHost` | Message | 查看与移除已信任主机指纹 |
| `listSshConfigSources` / `rescanSshConfig` / `importHosts` / `exportHosts` | Message | `~/.ssh/config` 监听重扫、OpenSSH Config / JSON 导入与脱敏导出 |
| `issueStreamLease` | Message | 颁发 15 分钟单次 `SshStreamLease`（`wsUrl`、`streamToken`、`expiresAt`） |
| `disconnectHost` / `reestablishAll` | Message | 显式断连与网络/休眠恢复重建 |
| `sftpList` / `sftpStat` / `sftpMkdir` / `sftpRename` / `sftpDelete` / `sftpChmodChown` / `sftpReadFile` / `sftpWriteFile` / `sftpExtract` | Message | SFTP 元数据控制操作、内联编辑读写（10MB 上限 + 原子写）与远程解压 |
| `sftpSetPrivilege` | Message | 开启/关闭 `sudo sftp-server` Root 提权（含 UID=0 校验状态） |
| `sftpStartUpload` / `sftpStartDownload` / `sftpStartCrossTransfer` / `sftpControlTransfer` / `sftpListTransfers` | Message | 启动/暂停/续传/取消文件或 `tar` 目录传输任务（高频进度走 `/ws/ssh`） |
| `listProcesses` / `signalProcess` | Message | 获取进程弹窗全量快照与 `SIGTERM`/`SIGKILL`（后端强制拒收 `pid <= 1`） |
| `listTunnels` / `saveTunnel` / `deleteTunnel` / `startTunnel` / `stopTunnel` | Message | `-L`/`-R`/`-D` 隧道配置与启停管理 |
| `listQuickCommands` / `saveQuickCommand` / `deleteQuickCommand` / `listBookmarks` / `saveBookmark` / `deleteBookmark` / `listCommandHistory` | Message | 参数化快捷命令、SFTP 书签与历史记录查询 |
| `listAuditLogs` / `syncCoworkContext` / `sendToCoworkDiagnosis` | Message | 统一 UI/MCP 审计日志查询、活跃 SSH 上下文同步与一键 AI 诊断 |
| `onHostStateChanged` | Event | 低频推送主机连接状态、隧道状态与 `~/.ssh/config` 变更事件 |

### 4.3 本地鉴权 `/ws/ssh` 数据面完整帧契约

复用 `internal/k8s/stream/ws_hub.go` 经审计加固的安全实现：`isAllowedWSOrigin` 校验（仅放行 `""`/`file:`/`app:`/`http://127.0.0.1|localhost`）、单次消费 `ValidateStreamTokenWithExpiry`、`auth.refresh` 续租、`30s/10s` Ping/Pong、`1 MiB` 读帧上限与 `256` 槽位出站背压保护。

```typescript
// Client -> ops-daemon (/ws/ssh)
export type SshWsClientFrame =
  | { op: "auth.refresh"; reqId: string; streamToken: string }
  | { op: "pty.open"; reqId: string; hostId: string; cols: number; rows: number; termType?: string; initialCwd?: string; shellIntegration?: "inherit" | "enabled" | "off"; enableZmodem?: boolean }
  | { op: "pty.in"; reqId: string; dataBase64: string }
  | { op: "pty.resize"; reqId: string; cols: number; rows: number }
  | { op: "pty.close"; reqId: string }
  | { op: "monitor.sub"; reqId: string; hostId: string; sections: string[]; intervalMs?: number }
  | { op: "monitor.unsub"; reqId: string }
  | { op: "monitor.reset_backoff"; reqId: string; hostId: string }
  | { op: "sftp.transfer.sub"; reqId: string; hostId?: string }
  | { op: "sftp.transfer.unsub"; reqId: string }
  | { op: "sftp.conflict.decide"; conflictId: string; decision: "overwrite" | "skip" | "rename" | "cancel"; applyAll?: boolean }
  | { op: "hostkey.decide"; promptId: string; decision: "accept_save" | "accept_once" | "reject" }
  | { op: "auth2fa.reply"; promptId: string; answers: string[]; cancelled?: boolean }
  | { op: "zmodem.decide"; offerId: string; action: "accept" | "skip" | "cancel"; targetDir?: string };

// ops-daemon -> Client (/ws/ssh)
export type SshWsServerFrame =
  | { op: "auth.refreshed"; reqId: string; expiresAt: string }
  | { op: "pty.opened"; reqId: string; sessionId: string; hostId: string; agentForwarded: boolean; shellIntegrationActive: boolean }
  | { op: "pty.out"; reqId: string; dataBase64: string }
  | { op: "pty.osc"; reqId: string; kind: "cwd" | "cmd_start" | "cmd_exec" | "cmd_end"; cwd?: string; command?: string; exitCode?: number; durationMs?: number }
  | { op: "pty.exit"; reqId: string; exitCode: number; reason?: string }
  | { op: "monitor.data"; reqId: string; hostId: string; payload: SshMonitorSnapshot }
  | { op: "monitor.status"; reqId: string; hostId: string; state: "active" | "paused_bastion" | "paused_backoff" | "unavailable"; throttleMultiplier?: number; reason?: string }
  | { op: "sftp.transfer.progress"; jobId: string; status: string; bytesDone: number; bytesTotal: number; speedBps: number; currentFile?: string }
  | { op: "sftp.transfer.conflict"; conflictId: string; jobId: string; path: string; existingSize: number; incomingSize: number }
  | { op: "hostkey.prompt"; promptId: string; hostId: string; hostPort: string; keyType: string; sha256: string; md5: string; reason: "first_seen" | "changed"; previousSha256?: string }
  | { op: "auth2fa.prompt"; promptId: string; hostId: string; name: string; instruction: string; prompts: Array<{ prompt: string; echo: boolean }> }
  | { op: "zmodem.offer"; offerId: string; reqId: string; fileName: string; sizeBytes: number }
  | { op: "ssh.error"; reqId: string; code: SshErrorCode; message: string }
  | { op: "backpressure"; reqId: string; droppedCount: number };
```

### 4.4 结构化错误信封 `NAVIS_SSH_ERR:` 与 `lib/sshError.ts`

对齐 `lib/k8sError.ts` 与 `api/k8s_handlers.go:writeK8sErr`，Go 侧统一返回 `{ error, code, httpStatus, sshReason?, details?, retryable }`，Electron Main 以 `NAVIS_SSH_ERR:{json}` 透传，渲染层 `apps/desktop/src/renderer/src/lib/sshError.ts` 解析剥离 EIPC 前缀并映射为本地化中文 `title`、`message` 及动作建议（`actionHint`）：

| `SshErrorCode` | HTTP 状态 | 中文摘要与 `actionHint` |
| :--- | :--- | :--- |
| `AUTH_FAILED` / `KEY_PASSPHRASE_REQUIRED` | `401` | 认证失败或私钥需要口令 -> `actionHint: "auth"` |
| `HOST_KEY_MISMATCH` / `HOST_KEY_UNTRUSTED` | `409` | 远端主机指纹变更或未信任 -> `actionHint: "verify_host_key"` |
| `PERMISSION_DENIED` / `SUDO_DENIED` | `403` | 远端文件权限不足或 `sudo` 拒绝 -> `actionHint: "diagnose"` |
| `NOT_FOUND` / `FILE_TOO_LARGE` / `INVALID` | `404` / `413` / `400` | 路径不存在、超出 10MB 编辑器阈值或参数无效 -> 无自动重试 |
| `SFTP_UNAVAILABLE` / `EXEC_REJECTED` | `501` | 目标主机未开启 SFTP 子系统或禁用 SSH exec -> 提示纯终端降级 |
| `UNREACHABLE` / `PROXY_ERROR` / `TIMEOUT` | `503` / `502` / `504` | 主机不可达、代理/跳板机失败或超时（`retryable: true`）-> `actionHint: "reconnect"` / `"diagnose"` |
| `VAULT_LOCKED` / `DAEMON_DISCONNECTED` | `423` / `503` | 密钥库未解封或本地守护进程断连 -> `actionHint: "reconnect"` |

---

## 5. 安全护栏、SSH MCP 工具集与 Cowork AI 深度闭环

### 5.1 零凭据进 Micro-VM 与监听边界隔离

- **宿主机独占控制面与凭据**：`/api/ssh/*` 与 `/ws/ssh` **只注册在 `s.controlMux`**（回环 `127.0.0.1:0`），**严禁注册在 `s.gatewayMux`**（Micro-VM 虚拟网关仅暴露 `/healthz`、`/proxy/*`、`/mcp`）。
- **零 SSH 凭据挂载**：宿主机 `~/.ssh/*`、加密密钥库、`vault-dek.sealed` 及 `ssh-agent` Socket **永不通过 Plan9/VirtioFS 挂载进 Micro-VM**，也不暴露在任何 MCP 工具返回体中。
- **VM 内 Agent 间接操作路径**：Micro-VM 内运行的 `claude` / `codex` 仅能凭借会话级 256-bit MCP Lease Token 访问 `192.168.127.254` `/mcp`，经 `ApprovalGate` 审批后由宿主机 `ops-daemon` 代为在目标 Linux 主机执行命令或文件修改。

### 5.2 `ssh_*` MCP 工具集与 `ApprovalGate` 分级表

在 `services/ops-daemon/internal/mcp/` 新增 `ssh_tools.go` 并通过 `mcp.WithSSH(SSHServices)` 挂载至 `/mcp`（全部强制经 `policy.ApprovalGate.ExecuteWithMeta(...)` 守卫并落盘 `audit_logs`；零 Mock 工具）：

| 工具名 | 风险等级 (`internal/policy`) | 审批与放行策略 | 说明与安全护栏 |
| :--- | :--- | :--- | :--- |
| `ssh_list_hosts` | `RiskReadOnly` | 自动放行（`auto_allow`） | 列出已配置主机摘要、分组、环境标（`PROD`/`DEV`）与连接状态；**零凭据字段** |
| `ssh_get_host_metrics` | `RiskReadOnly` | 自动放行（`auto_allow`） | 复用 `XTMON/1` 无 Agent 探针返回 OS、LoadAvg、CPU、Memory/Swap、Disk、Top 进程 |
| `ssh_systemd_status` / `ssh_journal_query` | `RiskReadOnly` | 自动放行（`auto_allow`） | 参数化调用只读 `systemctl status/cat/--failed` 与 `journalctl`（禁止注入任意 shell 片段，输出上限与敏感字段脱敏） |
| `ssh_sftp_list` / `ssh_sftp_read_text` | `RiskReadOnly` | 自动放行（`auto_allow`） | 列举远端目录或读取只读文本/日志（单次 ≤256KB；读取 `/etc/shadow`、`*.pem`、`id_rsa`、`.env` 等敏感文件自动升级为 `RiskMutating` 审批并提示脱敏） |
| `ssh_exec_readonly` | `RiskReadOnly`（白名单通过时） | 白名单静态只读命令自动放行；含管道写/重定向/未知命令自动升级 `RiskMutating` | 内置严格只读命令 AST/词法校验器（对齐 `validateReadonlyShellCommand`，允许 `df`/`free`/`ps`/`ss`/`uname`/`nginx -t`/`lsof +L1` 等） |
| `ssh_sftp_write_diff` | `RiskMutating` | 阻塞等待人类审批（支持同会话 `allow_always`；`PROD` 主机强制每次审批） | **先读取远端原文并生成 Unified Diff 写入 `ApprovalMeta.DiffPreview`**，在 `ApprovalCard` 内联渲染红绿 Diff 并支持一键打开 `MonacoDiffModal`；批准后走暂存+`posix-rename` 原子写回 |
| `ssh_systemd_reload_or_restart` / `ssh_sftp_chmod_chown` | `RiskMutating` | 阻塞等待人类审批（`PROD` 主机禁止 `allow_always`） | 展示精确命令、目标服务/路径、影响说明与回滚建议 |
| `ssh_exec_command` / `ssh_sudo_exec` / `ssh_sftp_delete` / `ssh_signal_process` | `RiskDestructive` | **强制每次人类审批**（`gate.go` 硬禁止 `allow_always`） | 展示目标主机（突出 `PROD` 红标）、完整待执行命令/删除路径/目标 PID（硬拒绝 `pid <= 1`）与破坏影响警告；`sudo` 绝不持久化缓存特权给后续无关调用 |

### 5.3 升级 `skills/linux-host-forensics/` 绑定真实 `ssh_*` MCP 工具

- `skills/linux-host-forensics/SKILL.md` 与 `references/readonly-diagnostic-commands.md` 已在 `skills/manifest.json` 与 `skillLoader.ts` 注册（`defaultEnabled: true`）。
- 在 M4 阶段升级该技能包：保留既有 5 阶段只读优先取证 SOP（Systemd -> Journald/OOM -> 磁盘/Inode/`lsof +L1` -> 内存/Swap -> Nginx/Sockets）与脱敏红线，明确指导 Agent 优先调用真实宿主机 MCP 工具（`ssh_list_hosts`、`ssh_get_host_metrics`、`ssh_systemd_status`、`ssh_journal_query`、`ssh_exec_readonly`、`ssh_sftp_read_text`），所有配置修改与服务重启必须经 `ssh_sftp_write_diff` / `ssh_systemd_reload_or_restart` / `ssh_exec_command` 走 `ApprovalGate` 审批闭环，并通过 `npm run check:skills` 校验。

### 5.4 一键「AI 诊断」闭环、返回胶囊与统一审计

1. **实时上下文同步**：`useSshStore` 将当前活跃 `{ hostId, hostAlias, hostAddr, envTag, currentCwd, selectedFilePath }` 通过 `ssh.syncCoworkContext` 同步至 `SshBridge`，`coworkManager.ts` 在构造会话提示时注入只读上下文摘要（与 `getActiveK8sContext()` 并列）。
2. **一键「AI 诊断」触发点**：终端异常退出/报错栏、Shell Integration 失败命令块菜单、终端右键选区「AI 诊断」、监控卡片高负载/磁盘满告警、进程弹窗异常高占行、以及所有 `useToastStore` SSH 失败 Toast 的行内 `AI 诊断` 按钮。
3. **诊断编排与返回闭环**：
   - `SshBridge.sendToCoworkDiagnosis` 自动并发拉取目标主机 `XTMON/1` 快照 + 传入的终端选区/最后 50 行输出/命令块详情（自动脱敏私钥、密码与 Authorization 头），新建独立 Cowork 诊断会话（默认 `mode: "new_session"`）并下发结构化 Markdown 诊断 Prompt。
   - `useSshStore` 持久化 `sshReturnRefBySessionId[sessionId]`，切入 `activeView: "cowork"`；`TitleBar` 显示暖陶土胶囊 `← 返回 SSH · <hostAlias>`，一键切回原 SSH 主机与对应分屏面板。
4. **统一 UI / AI MCP 审计抽屉**：从 `K8sAuditPanel.tsx` 提炼通用 `OpsAuditPanel`（或落地对称的 `SshAuditPanel.tsx`），通过 `GET /api/ssh/audit` 统一展示 SSH UI 关键操作（连接/断开、主机与凭据修改、SFTP 写删、`sudo` 提权、杀进程、批量广播）与 AI `ssh_*` MCP 调用记录（含来源筛选 `全部`/`UI`/`AI MCP`、风险等级、耗时与复制 JSON）。

---

## 6. 分阶段落地路线图（M1–M4）与量化验收门禁

### 里程碑 M1：安全凭据底座 + Go SSH 核心 + 共享 `BaseTerminalPane` + 连接中心与终端 MVP

- **文件落点**：
  - 原生与契约：`packages/navis-native/src/credentials.rs`（补齐 macOS Keychain）、`apps/desktop/src/main/nativeBridge.ts`、`packages/ipc-contract/src/{sshSchemas,channels,api}.ts`、`apps/desktop/src/preload/index.ts`、`apps/desktop/src/renderer/src/lib/navisClient.ts`。
  - Go 引擎：`services/ops-daemon/go.mod`、`internal/store/ssh_store.go`、`internal/ssh/{types,vault,config,knownhosts,dialer,pty/session.go,stream/ws_hub.go}`、`internal/api/{server.go,ssh_handlers.go}`、`cmd/navis-ops-daemon/main.go`。
  - 主进程与渲染层：`apps/desktop/src/main/{sshDaemonClient,sshBridge,opsDaemonClient,ipcHandlers,index}.ts`、`renderer/src/lib/{opsTheme,sshError,sshWsClient}.ts`、`renderer/src/store/useSshStore.ts`、`renderer/src/components/shared/BaseTerminalPane.tsx`、`renderer/src/components/{Sidebar,TitleBar,App}.tsx`、`renderer/src/components/ssh/{SshNavigator,SshWorkspace,SshConnectionCenter,SshHostTable,SshHostEditModal,SshTerminalPane,SshCredentialsDialog,SshHostKeyVerifyDialog}.tsx`。
- **任务清单**：
  - [x] M1.1 补齐 `packages/navis-native/src/credentials.rs` macOS Keychain 加密实现；实现 Go `internal/ssh/vault` 每机 DEK + AES-256-GCM 凭据信封与启动期安全解封，禁止生产 SSH 凭据降级明文落盘。
  - [x] M1.2 扩展 `store/ssh_store.go` 迁移 SSH 相关 SQLite WAL 表；实现 `~/.ssh/config` 解析监听、多跳 ProxyJump（≤20 跳）、SOCKS5/HTTP 代理、原生 `ssh-agent`（Windows Named Pipe / Unix Socket）+ `ForwardAgent`、2FA `keyboard-interactive` 与握手暂停式 `known_hosts` 验证。
  - [x] M1.3 实现 `/api/ssh/*`（仅 `controlMux`）与 `/ws/ssh` 单次 `streamToken` + `auth.refresh` 无感续租 PTY 数据面；补全 `NAVIS_SSH_ERR:` 结构化错误信封与 `lib/sshError.ts`。
  - [x] M1.4 抽象 `lib/opsTheme.ts` 矿石色板与 `components/shared/BaseTerminalPane.tsx`（K8s `TerminalTab` 与 SSH 共用 `sharedTerminalPool` 单活跃 WebGL），激活 `Sidebar` `nav-mode-ssh` 与 `App.tsx` 切视图保活机制。
  - [x] M1.5 落地连接中心（Quick Views + 嵌套彩色文件夹 + Quick Connect/Search + 虚拟主机表 + 延迟探测）、主机/凭据编辑弹窗、`known_hosts` 验证弹窗与 Dockview 多标签分屏 SSH 终端（保留 scrollback 重连 + `powerMonitor` 5s 唤醒）。
- **验证命令与量化门禁**：
  - 命令：`npm run build:native`、`npm run test:native`、`cd services; go test -race ./ops-daemon/internal/ssh/... ./ops-daemon/internal/store/... ./ops-daemon/internal/api/...`、`npm run build:go`、`npm run check`。
  - 量化门禁：
    1. 20 个并发 SSH + K8s 终端标签切换，`sharedTerminalPool.activeWebglCount <= 1` 且 `contextLosses === 0`；持续运行 >20 分钟经 `auth.refresh` 续租零断链。
    2. 核查 `navis-ops-daemon.db`：`ssh_hosts`/`ssh_identities` 零明文密码/私钥；`GatewayHandler()` 对 `/api/ssh/*` 与 `/ws/ssh` 严格返回 `404`。
    3. 视觉合规扫描：`rg "#3DBE71|#22C58B|#06B6D4|#F43F5E|#4F8BFF|#10B981|#0EA5E9" apps/desktop/src/renderer/src/components/ssh` 与 `rg "backdrop-filter|backdrop-blur" apps/desktop/src/renderer/src/components/ssh` 均 **0 匹配**。

### 里程碑 M2：SFTP 全功能工作区、远程 Monaco 编辑与无 Agent `XTMON/1` 实时监控

- **文件落点**：
  - Go 引擎：`services/ops-daemon/internal/ssh/sftp/{pool,elevate,transfer,archive,cross_transfer}.go`、`internal/ssh/monitor/{script,parser,scheduler}.go`。
  - 渲染层：`components/ssh/{SshSftpPanel,SshTransferQueue,SshRemoteEditorTab,SshChmodChownDialog,SshMonitorPanel,SshProcessManagerModal}.tsx`。
- **任务清单**：
  - [x] M2.1 实现 Go 池化 SFTP、上传暂存+偏移断点续传+`posix-rename@openssh.com` 原子替换、并发下载、`sudo sftp-server` 9 路径探测与 UID=0 实证校验、`tar` 文件夹压缩流传输与跨机直传。
  - [x] M2.2 落地 `SshSftpPanel`（Tree/List/Dual-Pane、拖拽/剪贴板上传、CWD 同步、书签、隐藏文件、压缩包解压）、`SshChmodChownDialog`（`chmod` + `chown` + `sudo` + `-R` L3 护栏）、`SshTransferQueue`（冲突策略与 `--navis-toast-bottom` 避让）与懒加载 Monaco `SshRemoteEditorTab`（10MB 阈值、`LF`/`CRLF`、编码切换、脏页签拦截）。
  - [x] M2.3 实现 Go 无 Agent `XTMON/1` 监控引擎（含 Swap/LoadAvg、首采 200ms CPU、`bounded()` 看门狗、BusyBox `/proc` 降级、22 类虚拟网卡与 EFI/tmpfs 过滤、10% 占空比/高 CPU 退避/1500ms 打字静默/堡垒机暂停）与进程管理接口（锁定 `pid <= 1`）。
  - [x] M2.4 落地 `SshMonitorPanel` 7 张可开关/拖拽排序卡片与虚拟滚动 `SshProcessManagerModal`（`SIGTERM` L1 / `SIGKILL` L2-L3）。
- **验证命令与量化门禁**：
  - 命令：`cd services; go test -race ./ops-daemon/internal/ssh/sftp/... ./ops-daemon/internal/ssh/monitor/...`、`npm run build:go`、`npm run check`、`npm run build`。
  - 量化门禁：
    1. 模拟 SFTP 上传中断后断点续传校验 SHA-256 一致且远端零残留 `.navis-part-*`；远程文件编辑仍复用独立异步 Monaco chunk，不增大主入口包体。
    2. 在模拟高 CPU（≥85%）与慢探针主机上，监控自动触发 2x–8x 退避且远端 `~` 目录 **0 新增文件**；`signalProcess(pid=1)` 后端硬拒绝。

### 里程碑 M3：快捷命令、并发广播、SSH 隧道、Shell Integration、补全、ZMODEM 与全壳联动

- **文件落点**：
  - Go 引擎：`services/ops-daemon/internal/ssh/tunnel/manager.go`、`internal/ssh/pty/{shell_int,zmodem}.go`、`internal/ssh/vault/external.go`（OS Keychain / KeePassXC / 1Password）。
  - 渲染层：`components/ssh/{SshTunnelsView,SshQuickCommandsPanel,SshConcurrentWorkspace}.tsx`、`components/CommandPalette.tsx`（`@ssh`）、`lib/shortcuts.ts`（`ssh-*` 作用域）、`components/settings/{searchCatalog.ts,SettingsModal.tsx,tabs/SshTab.tsx}`。
- **任务清单**：
  - [x] M3.1 实现 Go SSH 隧道管理器（`-L`/`-R`/`-D` 连接复用 + `1s..30s` 指数重连 + `powerMonitor` 恢复）与 `SshTunnelsView`（连接中心与会话双入口 + 4 套模板）。
  - [x] M3.2 落地参数化快捷指令（`${{param}}` 历史 + 动态变量 + 实时预览 + 双击策略）与 `SshConcurrentWorkspace` 并发多机广播（平铺终端、广播开关、`^C`/`ESC` 广播、多机批量上传、`PROD` 护栏）。
  - [x] M3.3 实现可选 Shell Integration `OSC 633`（用户授权、原子暂存 ≤3 版本/≤2MB、Nonce 校验、命令块装饰与结构化命令历史）及按需懒加载命令补全 + 可选 ZMODEM `rz`/`sz` 传输。
  - [x] M3.4 实现外部凭据库零 Shell 适配器（OS Keychain / KeePassXC / 1Password），并打通 `CommandPalette`（`@ssh`）、分层快捷键作用域与 `SettingsModal` Group 2 `SshTab`。
- **验证命令与量化门禁**：
  - 命令：`cd services; go test -race ./ops-daemon/internal/ssh/...`、`npm run build:go`、`npm run check`。
  - 量化门禁：
    1. 关闭终端标签后，同一主机活跃 `-L`/`-D` 隧道保持畅通无中断；断网重连后在 30s 内自动恢复监听。
    2. 在 `.xterm` 与 `.monaco-editor` 获焦时，应用级快捷键 100% 准确让渡，零拦截 Vim / `Ctrl+C` / `Ctrl+R`。

### 里程碑 M4：`ssh_*` MCP 工具集、HITL Diff 审批、`linux-host-forensics` 升级与 Cowork 闭环终验

- **文件落点**：
  - Go 引擎：`services/ops-daemon/internal/mcp/{server.go,ssh_tools.go}`、`internal/api/ssh_handlers.go`（`GET /api/ssh/audit`）。
  - 技能与前端：`skills/linux-host-forensics/{SKILL.md,references/readonly-diagnostic-commands.md}`、`apps/desktop/src/main/{coworkManager,sshBridge}.ts`、`components/TitleBar.tsx`、`components/ssh/SshAuditPanel.tsx`（或共享 `OpsAuditPanel.tsx`）。
- **任务清单**：
  - [x] M4.1 注册全部 `ssh_*` MCP 工具至 `/mcp`（`RiskReadOnly`/`RiskMutating`/`RiskDestructive`），验证 `ssh_sftp_write_diff` 真实生成 Unified Diff 驱动 `ApprovalCard` + `MonacoDiffModal`，`RiskDestructive` 与 `PROD` 变更严格禁止 `allow_always`。
  - [x] M4.2 升级 `skills/linux-host-forensics/` 绑定真实 `ssh_*` MCP 工具与审批修复路径，通过 `npm run check:skills`。
  - [x] M4.3 打通全量「AI 诊断」触发点、活跃上下文同步、`TitleBar` `← 返回 SSH · <host>` 暖陶土胶囊与 `SshAuditPanel` 统一 UI/MCP 审计视图。
  - [x] M4.4 执行端到端安全隔离与回归终验（Micro-VM 无权访问 `/api/ssh/*` 与宿主机密钥、全量 Go race test、`npm run check`、色彩/零模糊合规检查、单文件内聚性复核）。
- **验证命令与量化门禁**：
  - 命令：`cd services; go test -race -count=1 ./ops-daemon/...`、`npm run build:go`、`npm run check`、`npm run check:skills`、`npm run check:fuses`、`npm run build`。
  - 量化门禁：
    1. Micro-VM 内仅能经 256-bit MCP Lease Token 调用 `ssh_*` 工具，调用 `ssh_sftp_write_diff` / `ssh_exec_command` 100% 阻塞并弹出带真实 Diff 的 `ApprovalCard`，所有调用（含拒绝/超时）100% 记入 `audit_logs` 且零凭据明文泄露。
    2. `npm run check`、`npm run build`、`go test -race` 及色彩/零模糊 `rg` 检查全部 `EXIT=0`。

---

## 7. 待用户拍板的关键设计决策清单

在正式启动 M1 编码前，请确认以下 **6 项** 架构与产品取舍：

1. **凭据加密与解锁策略**：
   - **选项 A（推荐）**：采用 **OS DPAPI（Windows）/ Keychain（macOS）无感密封每机 DEK + SQLite AES-256-GCM 密文信封**，日常打开 Navis 免输主密码，同时在设置中提供可选的「空闲锁屏密码」作为二次防护。
   - **选项 B**：每次启动 Navis 强制用户输入独立主密码（PBKDF2/Argon2 派生密钥）后才允许使用 SSH 连接库。
   - *建议*：采用选项 A，兼顾桌面端零摩擦启动体验与「零明文落 SQLite / 零凭据进 Micro-VM」安全底线。

2. **在 Cowork / K8s / SSH 视图间切换时的终端会话保活方式**：
   - **选项 A（推荐）**：首次打开 SSH 后保持 `<SshWorkspace />` 挂载，切离 `"ssh"` 时通过 `hidden` 隐藏 DOM，并调用 `sharedTerminalPool.deactivate(...)` 释放 WebGL 上下文 + 暂停监控轮询，后台 `/ws/ssh` PTY 与 SFTP 传输保持零中断，切回瞬时恢复。
   - **选项 B**：切离 `"ssh"` 时直接卸载组件，仅在 Go `ops-daemon` 侧缓存回放缓冲区，切回时重建前端 `xterm` 并拉取快照。
   - *建议*：采用选项 A，交互瞬时无缝且与 `sharedTerminalPool` 单活跃 WebGL 约束天然契合（隐态几乎零 GPU 占用）。

3. **Shell Integration（OSC 633 命令块与精准 CWD 同步）的远端写入策略**：
   - **选项 A（推荐）**：**显式授权优先（Ask-First / 按主机可关闭）**——首次对目标主机开启时弹窗说明将在远端临时缓存目录原子写入轻量 POSIX 集成脚本（≤2MB、自动清理）；拒绝或受限主机无缝降级为纯 PTY + 被动 `OSC 7` 路径识别，远端零落盘。
   - **选项 B**：默认静默向所有连接主机自动注入并写入 Shell Integration 脚本。
   - *建议*：采用选项 A，尊重生产/审计严格服务器的零侵入要求，同时保留完整命令块体验。

4. **是否在 SSH 工作台顺带提供轻量本地终端（PowerShell / WSL / Zsh）入口**：
   - **选项 A（推荐）**：**M1–M2 聚焦远端 SSH/SFTP/监控打透，M3 按需以轻量插件形式在连接中心增加「本机终端（PowerShell / WSL / Zsh）」入口**，复用 `BaseTerminalPane` 与 `docs/architecture.md` 规划的 `ptyHostWorker`。
   - **选项 B**：Navis SSH 模块严格只做远端 Linux/SSH 运维，完全不提供本机终端标签。
   - *建议*：采用选项 A（分期解耦），既不拖慢 M1–M2 SSH 核心交付，又满足运维同时在本机与远端对照排障的高频刚需。

5. **智能命令补全（Fig Specs）与 ZMODEM（`rz`/`sz`）的排期与包体控制**：
   - **选项 A（推荐）**：**置于 M3 并采用按需懒加载**——精选高频 Linux/DevOps/K8s/Docker/Git/Systemd 补全规范（独立异步 chunk，控制体积）+ 快捷指令/命令历史融合，默认 `Tab` 采纳；ZMODEM 默认关闭、在主机高级设置或工具栏按需开启。
   - **选项 B**：M1 同步全量打包 700+ Fig Specs 并默认全局开启 ZMODEM 帧拦截。
   - *建议*：采用选项 A，守住 Navis 冷启动与安装包体积红线，避免 ZMODEM 拦截影响正常二进制/二进制日志输出。

6. **并发多机广播与 `PROD` 主机高危操作确认级别**：
   - **选项 A（推荐）**：**分级安全确认（L1–L3 自适应）**——普通主机删除/强杀走 L2 确认，标记为 `PROD` 的主机执行 `SIGKILL`、`chmod/chown -R`、删除远端文件、或首次开启包含 `PROD` 主机的并发广播时，强制触发 L3 `ConfirmDialog`（要求输入主机名或 `PROD` 确认短语 `confirmPhrase`），且快捷命令双击默认「填充到输入框」。
   - **选项 B**：所有主机统一使用轻量 L1 确认弹窗，不做 `PROD` 差异化拦截。
   - *建议*：采用选项 A，与 K8s 工作台已验证的 `PROD` 矿石红标 + L3 `confirmPhrase` 体系 100% 统一，杜绝误操作波及生产环境。

---

## 8. 交付与验证记录（2026-12-15）

### 8.1 第 7 节全部 6 项决策（选项 A）落地摘要

1. **决策 #1（OS DPAPI / Keychain + AES-256-GCM 凭据信封）**：补齐 `packages/navis-native/src/credentials.rs` macOS Keychain AEAD（`NVKC` v1）并与 Win32 DPAPI 共存；`apps/desktop/src/main/nativeBridge.ts` 严格拒收生产环境 `plain-v1:` 降级；Go `internal/ssh/vault` 落盘每机 DEK + AES-256-GCM 密文，零明文进 SQLite。
2. **决策 #2（切视图保活 + 单活跃 WebGL + 隐态停轮询）**：`App.tsx` 保持 `<SshWorkspace />` 挂载并在切离 `"ssh"` 时通过 `hidden` 隐藏、`sharedTerminalPool.deactivate(...)` 释放 WebGL 上下文，同时向 `SshRightRailSection` / `SshMonitorPanel` 传递 `visible={visible && workspaceMode === "workspace"}` 自动暂停后台 `monitor.sub` 与 `subscribeTransfers`。
3. **决策 #3（Shell Integration `OSC 633` 显式授权优先）**：`SshShellIntBanner.tsx` 首次连接询问授权（持久化至 `navis.ssh.shellInt.<hostId>`），未授权时强制 `shellIntegration: "off"` 保持远端零落盘；授权后原子写入轻量 POSIX 集成脚本（≤3 版本 / ≤2 MiB）并校验 128-bit Nonce。
4. **决策 #4（轻量本机终端）**：落地零 C++ `node-pty` 依赖的独立 Electron Utility Process（`apps/desktop/src/workers/ptyHostWorker.ts`，含白名单 Shell 校验与 Win32 `KILL_ON_JOB_CLOSE` Job Object）+ `apps/desktop/src/main/localPtyManager.ts` + 5 条类型安全 `EIPC_CHANNELS.ssh.*LocalShell*` 通道 + 复用 `BaseTerminalPane` 的 `SshLocalTerminalPane.tsx` / `SshLocalShellPicker.tsx`。
5. **决策 #5（懒加载命令补全 + 默认关闭 ZMODEM）**：精选 30 组高频 Linux/DevOps 规范（`lib/sshCommandSpecs.json`）仅经动态 `import()` 独立异步 chunk 加载；`SshQuickInputBar.tsx` 严守 Tab-only 采纳、密码提示自动静默与高危命令过滤；ZMODEM 默认关闭并按需经 `SshZmodemDialog.tsx` 确认。
6. **决策 #6（L1–L3 `PROD` 分级安全护栏）**：主机删除、SFTP 删除、`chmod/chown -R`、`SIGKILL` 及并发多机广播全面接入 `PROD` 矿石红标与 L3 `confirmPhrase` 强确认；`SshQuickCommandsPanel.tsx` 在 `PROD` 主机上双击默认仅填入终端；Go MCP 侧对 `RiskDestructive` 与 `PROD` 变更硬禁止 `allow_always`。

### 8.2 全量自动化验收与打包产物门禁（全部 `EXIT=0`）

- **`npm run test:native`**：Rust 单元测试 **11/11 通过**（Win32 DPAPI、macOS Keychain AEAD、Win32 Job Object、safe_fs），产出 `navis-native.win32-x64-gnu.node`（`1202.0 KiB`），Node 冒烟测试通过（加载 284 份系统根证书）。
- **`npm run build:go` + `npm run check:go-fresh`**：构建 `navis-ops-daemon.exe`（`96.12 MiB`）、`navis-cowork-svc.exe`（`16.73 MiB`）、`navis-guestd`（`6.95 MiB`）、`navis-fsguard`（`5.11 MiB`），保鲜检查通过。
- **`cd services; go test -race -count=1 -timeout 120s ./ops-daemon/...`**：**21/21 Go 测试包全部通过（0 data race）**（覆盖全部 9 个 `internal/ssh/*` 子包、`api`、`mcp`、`policy`、`store`、`gateway`、`scheduler` 及 6 个 `k8s/*` 包）。
- **`npm run check`**：全仓绿灯：
  - `biome lint`：`Checked 254 files in 90ms. No fixes applied.`
  - `typecheck`：`@navis/ipc-contract` + `@navis/desktop`（`tsconfig.node.json` 与 `tsconfig.web.json`）均 **0 errors**
  - `vitest`：**60 个测试文件 / 268 条用例全部通过**（`@navis/ipc-contract` 2 文件 / 12 用例；`@navis/desktop` 58 文件 / 256 用例）
  - `check:skills`：4 套内置技能全部校验通过（含升级版 `linux-host-forensics` v2.0.0）
  - `check:fuses`、`vet:go`、`test:go`（跨 5 个模块共 28 个 Go 测试包）、`check:go-fresh` 均 **PASS**
- **`npm run build`（`electron-vite build`，1.38s）**：
  - 主进程与工作进程：`out/main/index.js`（`470.88 kB`）、`out/main/workers/ptyHostWorker.js`（`7,198 bytes`，独立产出确认）
  - Preload：`out/preload/index.cjs`（`208.43 kB`）
  - 渲染进程异步分包确认：主包 `index-DeYl_TLe.js`（`5,174,851 bytes`）外，Monaco（`vs-Di9iFtbV.js` `7,568,746 bytes` + `vs-BP4rz_Ag.css` `255,161 bytes`）与补全规范（`sshCommandSpecs-DjkXl86q.js` `8,869 bytes`）均成功拆分为独立懒加载 chunk。
- **视觉、安全与代码规范门禁**：
  - 禁用霓虹色扫描：**0 匹配**；`backdrop-filter` / `backdrop-blur` 扫描：**0 匹配**；`components/ssh/` 全部 54 个文件单文件行数均 `< 600 LOC`（最大 `595 LOC`）。
  - 跨进程契约 1:1 对齐：58 条 HTTP 路由、14+14 类 `/ws/ssh` 帧、61 条 `EIPC_CHANNELS.ssh`（59 invoke + 2 event）全链路一致；`GatewayHandler()` 对所有 `/api/ssh/*` 与 `/ws/ssh` 严格返回 `404`。

### 8.3 独立双轴代码评审与闭环修复记录（13 项 High/Medium 缺陷全部清零）

在终验阶段由独立只读评审定位并完成 13 项跨层缺陷修复与回归补测：
- **Go 后端（6 项）**：`ErrorResponse` 补齐 `message` 字段与 TS 信封对齐；`ssh_sftp_delete` 审批前增加 `path.Clean` 守卫阻断 `///`、`/tmp/..`；`lookupSSHHostMeta` 补齐 `IsProdSSHHost` 主机名/标题识别与 UI `opsTheme.isProdEnv` 对齐；`vault/unlock` 成功后触发 `StartAutoTunnels` 并在 unlock/lock 广播 `ssh.vault.state`；补齐 `importHosts` `overwriteExisting` 语义与 `IdentityFilePath`/`KeepaliveIntervalSec` 选项归一化；`testConnection`/`pingHosts` 接入有界 `timeoutMs`，传输作业默认状态统一为 `queued`。
- **契约 / 主进程 / Preload（3 项）**：修复 `normalizeSshHostStateEvent` 与 `dispatchNormalizedSshBusEvent` 正确水合 Go `{hostId, status, statusMessage}` 与 `ssh_config_rescan`（同步推送 `sources.updated`，并在拉取失败时绝不下发空 `hosts: []`）；`testConnection` 兼容 `.error` / `errorMessage` 回退；新增 Electron 45 `window.getPathForFile`（基于 `webUtils.getPathForFile`）支撑 SFTP 拖拽上传。
- **渲染层 UI（4 项）**：`SshTerminalPane` 将 `tab.cwd` 移入 `cwdRef` 避免 `cd` 触发 `transport` 重建与 WebGL 失活；向 `SshRightRailSection` / `SshMonitorPanel` 传递 `visible` 门控并按 `hostId` 重建 SFTP/Monitor 状态；SFTP 拖拽与粘贴切换为 `extractDroppedLocalPaths`（经 `window.getPathForFile` 解析，禁止回落裸文件名）；`sshError.ts` 补齐直传对象 `.error` 字段回退。

# Navis 系统架构、目录结构与模块边界设计

> **目标技术栈**：`Wails v3 (v3.0+ GA)` + `Go` + `React 19 / TypeScript / Vite / Tailwind CSS v4 / shadcn/ui`  
> **目标平台**：Windows 10/11（主力）+ macOS（Apple Silicon / Intel）

---

## 1. 架构设计原则（5 条硬约束）

1. **桌面壳与核心引擎彻底解耦（Anti-Lock-in）**
   - `internal/core`、`internal/k8s`、`internal/ssh`、`internal/mcp`、`internal/harness` **严禁导入任何 `github.com/wailsapp/wails/v3` 包**。
   - 所有业务能力通过独立的 `internal/transport`（RPC + 本地鉴权 WebSocket）暴露；`internal/desktop` 仅做窗口、毛玻璃材质、托盘、菜单和系统集成薄壳。
   - **收益**：同一套 Go 核心既支持 Wails v3 的 `-tags server` Web 模式，也能在极端情况下（如 macOS `WKWebView` 遇到无法绕过的渲染瓶颈）一周内无痛换壳至 Electron 或 Tauri v2，核心代码零重写。
2. **控制面与数据面分离（IPC 性能红线）**
   - **控制面**（集群增删改查、配置读取、审批确认、文件目录列举）：走 Wails v3 静态生成的强类型 TypeScript Bindings（开发体验极佳）。
   - **数据面**（SSH PTY 终端流、K8s `exec` / `logs -f`、SFTP 大文件传输、Claude/Codex 高频 Token 事件流）：全部走 Go 内嵌的 **本地 WebSocket 二进制帧（`arraybuffer`）**，彻底绕开 Wails 默认 JSON/Base64 序列化瓶颈。
3. **AI Harness 直插 + 多模型网关路由 + 本地 MCP 反向赋权**
   - 不自造 LLM Agent 循环。通过 **ACP（Agent Client Protocol）** 及原生协议（`codex app-server` / `claude stream-json`）托管 Claude Code 与 OpenAI Codex 进程。
   - **Harness 与模型供应商解耦**：通过内置轻量本地网关 `internal/llmproxy` 管理 **Model Profile**，一键将 Claude Code / Codex 路由至 **Claude 官方、OpenAI 官方、DeepSeek、Kimi、智谱 GLM 或企业私有 vLLM/Ollama**，无需自造第二套 Agent 框架，且绝不污染用户本机 `~/.claude` / `~/.codex` 全局配置。
   - Navis 后端运行内置 **本地 MCP Server**（`modelcontextprotocol/go-sdk`），拉起会话时自动注入本地 MCP 配置与当前激活的集群/命名空间/主机上下文。
4. **安全护栏下沉至后端协议层（HITL）**
   - 所有 MCP 工具在后端硬编码分级为 `ReadOnly`（自动放行）与 `Mutating`（必须阻塞等待前端审批信号），绝不依赖前端隐藏按钮或 Prompt 软约束。
5. **原生毛玻璃材质优先，严禁重度 CSS Blur 覆盖主工作区**
   - Windows 11 使用 DWM 原生 **Mica / Acrylic**；macOS 使用原生 **Vibrancy (`NSVisualEffectView`) / Liquid Glass (`NSGlassEffectView`)**。
   - 仅侧边栏、标题栏与悬浮命令面板透出底层系统毛玻璃；主工作区（`xterm.js`、`monaco-editor`）使用高可读性半不透明/纯色卡片底，杜绝在 macOS `WKWebView` 上叠加多层 CSS `backdrop-filter: blur()` 引发合成器卡死。

---

## 2. 完整项目目录结构

```text
navis/
├── README.md                          # 项目概览与文档入口
├── Taskfile.yml                       # Wails v3 官方任务编排（dev / build / bindings / test）
├── go.mod / go.sum                    # Go 模块依赖（建议 module github.com/<you>/navis）
│
├── main.go                            # 桌面端主入口（仅 go:embed frontend/dist 并调用 internal/desktop；embed 无法跨父目录，故置于根目录）
│
├── cmd/
│   └── nsh/                           # [Phase 3] 远端 Linux 伴生探针 CLI（静态编译 linux/amd64,arm64）
│       └── main.go
│
├── internal/
│   ├── desktop/                       # 【薄壳层】唯一允许 import wails/v3 的目录
│   │   ├── app.go                     # Wails Application 生命周期与依赖注入
│   │   ├── window_windows.go          # Windows 11 Mica/Acrylic、无边框窗口与 DPI 配置
│   │   ├── window_darwin.go           # macOS Vibrancy/Liquid Glass、红绿灯位置与菜单栏
│   │   ├── tray.go                    # 系统托盘与全局唤起快捷键
│   │   └── bindings/                  # 暴露给前端的 Wails Service（仅做参数校验与转发）
│   │       ├── cluster_service.go
│   │       ├── host_service.go
│   │       ├── harness_service.go
│   │       ├── model_service.go       # Model Profile CRUD、连通性测试与 Token 用量查询
│   │       └── workspace_service.go
│   │
│   ├── transport/                     # 【通信层】数据面高速本地 WebSocket + 鉴权
│   │   ├── server.go                  # 仅监听 127.0.0.1:0（随机端口）+ 一次性 Session Nonce 鉴权
│   │   ├── ws_terminal.go             # SSH PTY / K8s Exec 二进制帧多路复用（resize + data）
│   │   ├── ws_k8s_stream.go           # K8s Pod Logs / Informer 增量推送流
│   │   └── ws_ai_stream.go            # Claude / Codex 流式事件与 HITL 审批双向信道
│   │
│   ├── k8s/                           # 【K8s 多集群引擎】纯 Go，零 UI 依赖
│   │   ├── discovery.go               # 自动扫描 ~/.kube/config 与 KUBECONFIG 多文件合并
│   │   ├── manager.go                 # 多集群客户端池、懒连接、健康探测与断线重连
│   │   ├── informer.go                # SharedInformerFactory + DynamicInformer 缓存与前端过滤分页
│   │   ├── stream.go                  # RFC 6455 WebSocket Exec / Attach / Logs / Port-Forward
│   │   ├── helm.go                    # 原生 helm.sh/helm/v4 SDK（List / Diff / Upgrade / Rollback / SSA）
│   │   └── kustomize.go               # 原生 sigs.k8s.io/kustomize/api 渲染与 Dry-Run Diff
│   │
│   ├── ssh/                           # 【Linux 主机运维引擎】纯 Go，零 UI 依赖
│   │   ├── config_parser.go           # 解析 ~/.ssh/config（Host/ProxyJump/IdentityFile/Include）
│   │   ├── agent_windows.go           # 基于 go-winio 接入 \\.\pipe\openssh-ssh-agent
│   │   ├── agent_unix.go              # macOS/Unix 接入 SSH_AUTH_SOCK
│   │   ├── pool.go                    # SSH 连接池、KeepAlive 与多层 ProxyJump 链式隧道
│   │   ├── pty.go                     # 远程交互式 Shell 会话管理与窗口大小同步
│   │   ├── sftp.go                    # 基于 pkg/sftp v2 的文件树、上传下载与进度流
│   │   └── exec.go                    # 非交互式安全命令执行与主机基础指标采集
│   │
│   ├── mcp/                           # 【内置本地 MCP Server】AI 操作基础设施的唯一入口
│   │   ├── server.go                  # 基于 modelcontextprotocol/go-sdk（Streamable HTTP + Stdio Bridge）
│   │   ├── tools_k8s.go               # 只读与变更类 K8s/Helm MCP Tools 注册
│   │   ├── tools_ssh.go               # 只读与变更类 Linux SSH/SFTP MCP Tools 注册
│   │   └── resources.go               # 动态上下文 Resource（当前选中集群/Pod/终端最近 200 行输出）
│   │
│   ├── policy/                        # 【HITL 安全护栏与审计引擎】
│   │   ├── classifier.go              # 工具风险分级（ReadOnly / LowRisk / Mutating / Destructive）
│   │   ├── approval_gate.go           # 挂起高危 Tool Call，生成 Diff 预览并等待 UI 明确批准/拒绝
│   │   └── audit.go                   # 不可篡改的本地操作审计日志（谁/哪个 AI/何时/执行了什么）
│   │
│   ├── harness/                       # 【AI Harness 宿主层】直接植入 Claude Code 与 Codex
│   │   ├── interface.go               # 统一 Harness 抽象（StartSession / Send / Cancel / Approve）
│   │   ├── acp_client.go              # 通用 ACP (Agent Client Protocol) JSON-RPC 客户端
│   │   ├── claude_adapter.go          # Claude Code 适配（ACP / 原生 claude stream-json，会话级 env 隔离）
│   │   ├── codex_adapter.go           # OpenAI Codex 适配（codex app-server / codex-acp，独立临时 CODEX_HOME）
│   │   ├── detector.go                # 自动探测本机已安装的 claude / codex 二进制与登录状态
│   │   └── context_injector.go        # 启动会话时自动注入 Navis 本地 MCP、模型网关地址与工作区上下文
│   │
│   ├── llmproxy/                      # 【本地模型网关与协议适配层】安全接入国产与私有模型
│   │   ├── gateway.go                 # 仅监听 127.0.0.1，凭一次性 Session Token 鉴权并动态注入真实 API Key
│   │   ├── presets.go                 # 内置厂商预设（DeepSeek / Kimi / 智谱 GLM / Claude / OpenAI / 自定义）
│   │   ├── passthrough.go             # 原生协议直通（Anthropic /v1/messages & OpenAI /v1/responses，零损耗）
│   │   ├── shim_chat.go               # 轻量协议转换垫片（仅针对纯 /v1/chat/completions 私有或第三方端点）
│   │   └── usage.go                   # 统一拦截流式 Usage 块，记录 Token 消耗、延迟与 CNY/USD 费用估算
│   │
│   └── store/                         # 【本地状态与安全密钥层】
│       ├── db.go                      # SQLite (WAL 模式，纯 Go modernc.org/sqlite 避免 CGo 痛点)
│       ├── migrations/                # SQL Schema 迁移（主机分组、工作区布局、历史会话、审计表）
│       ├── secret_windows.go          # Windows DPAPI / Credential Manager 凭据加密
│       └── secret_darwin.go           # macOS Keychain 凭据加密
│
├── frontend/                          # 【现代化前端工作台】React 19 + TypeScript + Vite
│   ├── index.html
│   ├── package.json
│   ├── vite.config.ts
│   ├── bindings/                      # Wails v3 自动生成的强类型 TS API（提交前自动同步，禁止手改）
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── styles/
│       │   ├── globals.css            # Tailwind CSS v4 入口 + 语义化 Design Tokens
│       │   └── vibrancy.css           # Win (Mica/Acrylic) 与 Mac (Vibrancy/Liquid Glass) 分层材质样式
│       ├── lib/
│       │   ├── ws-client.ts           # 本地鉴权 WebSocket 客户端（二进制帧编解码与自动重连）
│       │   ├── terminal-pool.ts       # xterm.js WebGL 可见态池化管理器（严控 <16 上下文 + Mac 回落）
│       │   └── shortcuts.ts           # 全局快捷键仲裁（解决 xterm / Monaco / 面板焦点冲突）
│       ├── stores/                    # Zustand 轻量状态管理（工作区聚焦上下文、主题、审批队列）
│       │   ├── workspace.store.ts
│       │   ├── context.store.ts       # 实时同步当前激活集群/Namespace/Pod/Host 给 AI 上下文
│       │   └── approval.store.ts      # 待审批高危 AI 操作队列
│       ├── components/
│       │   ├── ui/                    # shadcn/ui 基础原语（Button, Dialog, Command, Tabs, Sheet...）
│       │   ├── chrome/                # 无边框标题栏、透底毛玻璃侧边栏、状态栏、全局 Ctrl/Cmd+K
│       │   ├── dock/                  # Dockview 可拖拽分屏容器与面板注册表
│       │   ├── terminal/              # XTermPane（WebGL 池化 + 搜索 + 选中报错一键"问 AI"浮标）
│       │   ├── editor/                # MonacoYamlEditor（懒加载 + SSA Diff 模式 + Worker 限流）
│       │   └── ai/                    # Harness 聊天流、Harness×模型切换器、Diff 审批卡片、工具调用折叠
│       └── features/
│           ├── k8s/                   # 多集群总览、虚拟滚动资源表（Pod/Deploy/Node/Event）、Helm 视图
│           ├── hosts/                 # Linux 主机资产分组、SSH 终端、双栏图形 SFTP 浏览器
│           ├── ai-work/               # AI 副驾面板、排障快捷指令、操作审计与 Token 费用时间线
│           └── settings/              # 材质切换、Harness 探测、国产/自定义模型 Profile 管理与 MCP 开关
│
├── build/                             # Wails v3 平台打包资源（图标、NSIS 脚本、macOS plist/entitlements）
│   ├── windows/
│   └── darwin/
│
├── docs/                              # 架构设计与路线图文档
│   ├── architecture.md
│   └── mvp-roadmap.md
│
└── tasks/                             # 项目任务索引与分阶段实施计划
    ├── todo.md
    └── plan/
```

---

## 3. 核心模块通信与安全边界

### 3.1 本地通信安全（防跨站劫持本地 WebSocket）
Go 的 `internal/transport` 启动随机本地端口 `127.0.0.1:<ephemeral-port>`，并采取三道防护：
1. 仅绑定 loopback（`127.0.0.1`），绝不监听 `0.0.0.0`；
2. 应用启动时在内存中生成 256-bit 随机 `sessionToken`，通过 Wails 私有绑定仅下发给受信任的前端 WebView；
3. WebSocket 握手严格校验 `Origin` + `X-Navis-Token`（或首帧鉴权），本地 MCP Server 的 Streamable HTTP 端点同样要求携带内部生成的 Bearer Token。

### 3.2 AI Harness（Claude Code / Codex）与 MCP 联动链路

```text
用户在前端选中异常 Pod / 终端报错行 -> 点击「AI 诊断」或输入指令
        │
        ▼ (本地 WS: AI Stream)
internal/harness（自动按用户选择路由至 Claude 适配器 或 Codex 适配器）
        │  启动/复用会话，并注入：
        │  1. 本地 MCP Server 端点 + 一次性鉴权 Token
        │  2. 当前聚焦上下文（clusterId / namespace / pod / hostId / 终端最后 N 行）
        ▼ (ACP JSON-RPC / codex app-server / claude stream-json)
Claude Code 或 OpenAI Codex 本地进程
        │  自主规划并调用 MCP Tool（例如 k8s_get_events / k8s_tail_logs / ssh_read_journal）
        ▼ (MCP Protocol)
internal/mcp ──► internal/policy（安全分级闸门）
        ├─ ReadOnly 工具 ──► 直接调用 internal/k8s 或 internal/ssh 返回结果
        └─ Mutating 工具 ──► 先执行 Dry-Run 生成 Diff ──► 挂起等待前端弹窗审批
                                                            │
                                    用户点击「批准」后 ◄─────┘
                                    执行实际变更 + 写入 SQLite 审计表
```

### 3.3 多模型路由与国产模型接入架构（DeepSeek / Kimi / 智谱 GLM / 私有化模型）

为了在不自造 Agent 框架的前提下，让国产模型同样享有 Claude Code / Codex 的顶级工程能力（工具调用、上下文压缩、多步规划与 MCP 生态），采用 **「Harness 引擎 × Model Profile」二维解耦 + 本地模型网关（`internal/llmproxy`）** 设计。

#### 1) 为什么需要内置轻量本地网关 `internal/llmproxy`？
1. **协议差异无感抹平**：
   - **Claude Code** 只说 **Anthropic Messages API**（`/v1/messages`，通过 `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_MODEL` 覆盖）；
   - **OpenAI Codex** 已淘汰旧版 `wire_api = "chat"`，强制要求 **OpenAI Responses API**（`/v1/responses`，`wire_api = "responses"`）。
   - `internal/llmproxy` 采用 **双模路由**：上游原生支持对应协议时走 **原生直通（Passthrough）**（零损耗、完整保留思考块与 Prompt Caching）；遇到仅暴露标准 `/v1/chat/completions` 的国产或企业内网模型（如私有 vLLM / Ollama）时，自动启用 **轻量协议转换垫片（`shim_chat.go`）**。
2. **凭据零泄漏 & 零全局配置污染**：
   - 用户填入的 DeepSeek / Kimi / 智谱 API Key 全部加密存在 Windows DPAPI / macOS Keychain；
   - 启动子进程时，**绝不修改用户原有的 `~/.claude/settings.json` 或 `~/.codex/config.toml`**，而是为每个会话注入指向 `http://127.0.0.1:<port>/proxy/<profileId>` 的临时环境变量/隔离配置与一次性短效 Token；网关收到请求后在内存中动态替换真实上游 API Key 发出。
3. **统一可观测与网络治理**：
   - 在网关层统一统计每个国产/海外模型的 Token 消耗、延迟、按币种估算费用（CNY/USD），并集中处理企业 HTTP/SOCKS5 代理、自定义 CA 证书与限流重试。

#### 2) 内置 Model Profile 预设矩阵（2026 协议实测现状）

| 厂商预设 | 推荐默认 Harness | 原生 Anthropic 端点（直通 Claude Code） | OpenAI / Responses 端点（对接 Codex） | 路由模式 |
| :--- | :--- | :--- | :--- | :--- |
| **DeepSeek** | Claude Code 或 Codex（双原生） | `https://api.deepseek.com/anthropic` | `https://api.deepseek.com/v1`（官方支持 `wire_api = "responses"` + `model_catalog_json`） | 双端**原生直通** |
| **Kimi (Moonshot)** | Claude Code（默认） | `https://api.moonshot.cn/anthropic` | `https://api.moonshot.cn/v1`（接 Codex 时按端点能力自动走直通或 Responses↔Chat 垫片） | Claude **原生直通** / Codex 垫片兼容 |
| **智谱 GLM (BigModel)** | Claude Code（默认） | `https://open.bigmodel.cn/api/anthropic` | `https://open.bigmodel.cn/api/paas/v4`（接 Codex 时按需走垫片） | Claude **原生直通** / Codex 垫片兼容 |
| **Claude 官方** | Claude Code | `https://api.anthropic.com`（或直连用户官方登录态） | — | 官方原生直通 |
| **OpenAI 官方** | OpenAI Codex | — | `https://api.openai.com/v1`（或直连用户 ChatGPT/Codex 登录态） | 官方原生直通 |
| **扩展 / 私有化（Qwen / MiniMax / Ollama / vLLM / 企业网关）** | 用户自选 | 自定义 Base URL（支持 Anthropic 或 OpenAI 格式） | 自定义 Base URL（自动检测 `/responses` 失败回退 Chat 垫片） | 直通或协议垫片 |

> **关键实现细节**：配置 `ANTHROPIC_BASE_URL` 时端点不要手动拼接 `/v1/messages`（Claude Code 会自动追加 `/v1/messages`）；各厂商的默认模型名（如 `deepseek-flash` / `deepseek-v4-pro` / `kimi-k3.1-pro` / `glm-4.5` 等）与别名映射统一放在 `presets.go` 中作为可编辑默认项，并支持用户随时在 UI 自定义新模型 ID，避免厂商发新模型后需要升级客户端。

### 3.4 双端毛玻璃与渲染性能契约

| 界面区域 | Windows 11 视觉层 | macOS 视觉层 | 前端 CSS 规则 |
| :--- | :--- | :--- | :--- |
| **窗口底壳** | DWM `Mica` / `Mica Tabbed`（可选 `Acrylic`） | `NSVisualEffectView` (Sidebar) 或 `NSGlassEffectView` (Liquid Glass) | `html, body { background: transparent; }` |
| **标题栏 & 左侧导航栏** | 透出原生 Mica/Acrylic | 透出原生 Vibrancy/Glass | 低透明度背景 `rgba(..., 0.25–0.40)` + 1px 细腻内描边，**不加 `backdrop-filter`** |
| **命令面板 (`Ctrl/Cmd+K`)** | 轻量圆角浮层 | 轻量圆角浮层 | 仅浮层打开期间允许单层轻量磨砂，关闭即卸载 |
| **主工作区（终端 / Monaco / 表格）** | 高对比度微透深色卡片 | 高对比度微透深色卡片 | `rgba(18, 18, 22, 0.88–0.95)`，**严禁 `backdrop-filter`**，确保 120Hz 滚动丝滑且杜绝 WKWebView 合成器假死 |

### 3.5 核心第三方依赖选型清单

- **Go 侧（零 CGo 为第一原则，极大降低 Win/Mac 交叉编译与签名难度）**：
  - 桌面壳：`github.com/wailsapp/wails/v3` (`v3.0.0+`)
  - K8s：`k8s.io/client-go`、`helm.sh/helm/v4`、`sigs.k8s.io/kustomize/api`
  - SSH/SFTP：`golang.org/x/crypto/ssh`、`github.com/pkg/sftp/v2`、`github.com/Microsoft/go-winio`
  - MCP：`github.com/modelcontextprotocol/go-sdk`
  - WebSocket：`github.com/coder/websocket`
  - 本地数据库：`modernc.org/sqlite`（纯 Go，免 CGo）
- **前端侧**：
  - 框架：`React 19` + `TypeScript 5` + `Vite`
  - 样式与组件：`Tailwind CSS v4` + `shadcn/ui` + `lucide-react` + `motion`
  - 工作区与重组件：`dockview` + `cmdk` + `@xterm/xterm`（含 `fit`/`search`/`webgl`）+ `monaco-editor` + `@tanstack/react-virtual` + `zustand` + `@tanstack/react-query`

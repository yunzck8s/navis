# Navis 系统架构、目录结构与模块边界设计（v2）

> **目标技术栈**：`Electron（硬核安全 Fuses + WebContentsView + Typed EIPC + Utility Process 池）` + `Vercel AI SDK v6（自控多模型内核）` + `Vite / Rolldown + React 19 / TypeScript / Tailwind CSS v4 / shadcn/ui` + `Rust (napi-rs)` + `Go 1.26 系统服务群（四协议原生直通网关 + HCS Micro-VM + MCP + Policy/SQLite + K8s/SSH）` + `Swift (macOS Virtualization.framework)`  
> **目标平台**：Windows 10/11（主力）+ macOS（Apple Silicon / Intel）  
> **核心架构决策**：
> - [ADR-0001：全面转向 Electron + Cowork 多语言沙箱架构](adr/0001-electron-cowork-stack.md)（基础桌面壳、Rust/Go/Swift 多语言沙箱、4 盘 Micro-VM、原生毛玻璃）
> - [ADR-0002：去除外部黑盒 CLI，全面迁移至 Electron Utility Process 内自控 Vercel AI SDK v6 多模型内核](adr/0002-vercel-ai-sdk-v6-core.md)（局部替代 ADR-0001 第 4 项决策）

---

## 1. 架构设计原则（6 条硬约束）

1. **硬核桌面壳安全隔离与前后端彻底解耦**
   - Electron 构建期通过 `@electron/fuses` 全锁生产安全熔丝（`RunAsNode=false`、`EnableCookieEncryption=true`、`EnableNodeOptionsEnvironmentVariable=false`、`EnableNodeCliInspectArguments=false`、`EnableEmbeddedAsarIntegrityValidation=true`、`OnlyLoadAppFromAsar=true`）。
   - 渲染层禁用 `<webview>`，全部基于现代安全视图（`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webviewTag: false`、`disableDialogs: true`）；Preload 暴露前严格校验 `location.origin` 与顶层帧上下文，严禁泄漏裸 `ipcRenderer`；**`apps/desktop/src/renderer/` 严禁 `import` `ai` 或 `@ai-sdk/*`**。
   - AI 执行内核、外部 MCP 插件、全文检索、本地终端与系统级能力全部外移至 **Utility Process 池**、**Rust 进程内原生层** 或 **独立 Go/Swift 服务**，确保渲染层、主进程与外部工具故障隔离。
2. **控制面与数据面分离（IPC 性能红线）**
   - **控制面**：通过共享契约包 `packages/ipc-contract`（TypeScript + `zod@^3.25.76`）定义强类型命名空间 EIPC（`$eipc_message$_navis.<domain>_$_<method>`），覆盖 12 个业务域（`window` / `cowork` / `approval` / `models` / `vm` / `skills` / `mcp` / `schedules` / `settings` / `storage` / `k8s` / `ssh`）。
   - **数据面**：高频流式数据（SSH PTY 终端流、K8s `exec`/`logs -f`、实时事件总线）走 `ops-daemon` 本地鉴权 WebSocket（`127.0.0.1` + 一次性 Stream Lease）；LLM 流式输出与工具编排在独立 `agentRuntimeWorker` 内完成，按语义聚合为 15 种强类型 `CoworkEvent` 推送前端。
3. **零真实凭据进 Agent Worker 或 Micro-VM + 多层次文件系统护栏**
   - 宿主机真实 API Key（加密存于 Windows DPAPI / macOS Keychain）、`~/.kube/config`、SSH 私钥与 Agent Socket **永远只留在宿主机 `ops-daemon` 与系统密钥库中，绝不注入 `agentRuntimeWorker` 或 Linux Micro-VM**。
   - Main 为每个 `(sessionId, profileId)` 向 `ops-daemon` 签发一次性 256-bit Lease Token（支持跨供应商子 Agent 按需追加独立租约，并在会话结束时统一吊销）；`agentRuntimeWorker` 仅持 Lease Token（或无密本地端点的 `navis-local-no-key`）访问 `ops-daemon` `/proxy/<profileId>/*` 与 `/mcp`。
   - 文件系统实施三道刚性防线：Local 模式经 `SessionPathTranslator` + Rust `@navis/native` `safe_fs` 句柄级 containment（防 `..` 与符号链接/重解析点逃逸）+ `hideGlobs` + Windows Job Object（`KILL_ON_JOB_CLOSE`）；VM 模式全部文件读写与 Shell 命令经 Main `VmClient` → `vmproto` → `cowork-svc`（`GetClientTokenFromConn` + `ValidateWritePathAsUser` + `systemDriveGate`）/ `navis-vm-darwin` → `navis-guestd`（硬锁 `/sessions/`，拒绝 `/run/navis/9p` 与 `/mnt/host`）→ `navis-fsguard` FUSE 强制执行 `ro` / `rw`（可写禁删，返 `EACCES` 触发 `upgrade_rwd` 提权审批）/ `rwd` / `hidefs`，绝不绕过 `fsguard` 直写宿主机盘。
4. **自控 Vercel AI SDK v6 多模型内核 + 双轨四原生协议网关**
   - 彻底去除外部黑盒 CLI（Claude Code / Codex）与消费级官方 OAuth 订阅轨道，模型配置收敛为 **双轨（`api-key` / `external-gateway`）× 四原生协议（`anthropic` / `openai-responses` / `openai-chat` / `google`）**。
   - AI 核心运行在宿主机 Utility Process `agentRuntimeWorker.ts` 内，锁定 **AI SDK v6（`ai@^6` / `@ai-sdk/provider@3.x` / `LanguageModelV3`）**，完整掌控流式思考、三层工具、三通道无重复 HITL 审批、真正跨供应商主/子 Agent 调度、两级自动与手动上下文压缩以及自管 `agent-messages.jsonl` 断点续聊。
5. **开源可复现 VM 镜像边界与无虚拟化降级兜底**
   - 采用开源可复现 **4 盘 Linux Micro-VM 拓扑**，全部 Linux 镜像、内核与 Go/Swift 守护进程通过 `build/vm-image/` 流水线构建；Micro-VM 仅承担隔离文件/Shell 工具沙箱职责，无需在镜像内维护外部 LLM CLI 或 API Key。
   - 在硬件虚拟化不可用的机器上，经用户显式签署 **`LocalExecConsent`** 后降级至本机 `LocalExecutionBackend`（`safe_fs` + Job Object + 剥离环境 LLM 凭据）。
6. **原生毛玻璃材质优先，严禁重度 CSS Blur 覆盖主工作区**
   - Windows 11 启用原生 DWM `Mica` / `Acrylic`，macOS 启用原生 `Vibrancy (sidebar)` / Liquid Glass；仅标题栏与左侧导航栏透出原生材质，中央 Cowork 对话区、K8s/SSH 终端与 Monaco 编辑器保持高对比度实底卡片，杜绝多层 `backdrop-filter: blur()` 拖垮合成器帧率。

---

## 2. 全栈技术选型总览与总体进程拓扑

### 2.1 全栈技术选型

| 架构层 | Navis v2 选型 | 核心职责 |
| :--- | :--- | :--- |
| **Monorepo 与构建** | **npm workspaces** + **`electron-vite` (Vite / Rolldown)** + `electron-builder` / MSIX 打包 | 统一管理 Electron 壳、IPC 契约、React 前端、Rust 插件、Swift 桥接与 Go 服务 |
| **外层桌面壳** | **Electron** + `@electron/fuses` 全锁 + `WebContentsView` + `@navis/ipc-contract` + Utility Process 池 | 跨平台一致渲染、强进程隔离与 `navis-file://` 安全预览 |
| **自控 AI 内核** | **Vercel AI SDK v6**（`ai@^6.0.348` + 4 原生 Provider SDK + `@ai-sdk/mcp@^1.0.110`）运行于 `agentRuntimeWorker` | `streamText` 多步回合、5 档思考/推理流、三层工具与风险门控、真正跨供应商子 Agent、上下文自动/手动压缩、自管 `agent-messages.jsonl` 续聊 |
| **前端 UI** | **React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui + Zustand + Monaco + Dockview + xterm.js** | Cowork 会话/审批/目录授权/产出物/跨供应商模型与路由配置、K8s 多集群工作台与 Linux SSH/SFTP 工作台（零 `ai`/`@ai-sdk/*` 导入） |
| **进程内原生层（Rust）** | `packages/navis-native`（**Rust + `napi-rs`**） | `safe_fs` 防符号链接逃逸、`process_job`（Windows Job Object）、DPAPI/Keychain、WinINet/系统根 CA |
| **Windows VM 服务（Go）** | `services/cowork-svc`（**Go 1.26 LocalSystem 服务 + `--console` 开发模式**） | Named Pipe 鉴权、HCS v2 Micro-VM 生命周期、Plan9 动态挂载、`systemDriveGate`、`gvisor-tap-vsock` 虚拟网关、`vmproto` 远端工具 RPC 转发与零丢控制帧 |
| **macOS VM 层（Swift）** | `packages/navis-swift`（**Swift Package `navis-vm-darwin`**） | `VZVirtualMachine` + VirtioFS + vsock + 并发 RPC 派发，复用同一套 4 盘 Linux 镜像与 `vmproto` 协议，无需 root 提权 |
| **Guest 守护与 FUSE（Go）** | `services/guestd` + `services/fsguard`（Go Linux 静态二进制，打入 `navis-bin` 盘） | vsock Port 5000 RPC（`exec`/`fsRead`/`fsWrite`/`spawn`/`kill`）、`/sessions/` 路径硬锁、进程组查杀与回收、FUSE 强制执行 `ro / rw 禁删 / rwd / hidefs` |
| **AI 网关 & 运维 Sidecar（Go）** | `services/ops-daemon`（Electron 托管零 CGo 纯 Go Sidecar） | **四协议原生直通 LLM 网关** + 256-bit Lease Token + SQLite WAL 用量/审计账本、**`/mcp` Streamable HTTP Server（30s SSE Keep-Alive + 33 个 Workspace/K8s/SSH 工具 + `ApprovalGate`）**、Cron 调度器、K8s (`client-go`/Helm) 与 SSH/SFTP 数据面 |

### 2.2 总体进程与通信拓扑

```mermaid
flowchart TB
  subgraph Electron["Electron 应用进程群 (6 项 Fuses 全锁 + sandbox=true + Typed EIPC)"]
    UI["Renderer (React 19, 严禁 import ai/*)\nCowork / TurnStatus / ApprovalCard / SubagentTreeCard / K8s & SSH 工作台"]
    Preload["preload/index.ts (origin + top-frame 强校验, 零裸 ipcRenderer)"]
    Main["Main Process\nCoworkManager / OpsDaemonClient / VmClient(单例) / CoworkHostTools(internalMcp) / SettingsStore"]
    Rust["@navis/native (Rust napi-rs .node)\nsafe_fs / JobObject / DPAPI / Keychain / WinINet / RootCA"]

    subgraph Workers["Utility Process 隔离池"]
      AgentW["agentRuntimeWorker (Vercel AI SDK v6)\nstreamText / ProviderFactory / toolRiskPolicy / BuiltinTools\nLocal & VmExecutionBackend / @ai-sdk/mcp / SubagentOrchestrator / ContextCompactor / transcriptStore"]
      McpW["mcpRuntimeWorker (第三方外部 Stdio/HTTP MCP 隔离宿主)"]
      SearchW["transcriptSearchWorker (transcript.jsonl 离线全文检索)"]
      StallW["stallSamplerWorker (主进程事件循环卡顿看门狗)"]
      PtyW["ptyHostWorker (本地终端进程隔离)"]
    end
  end

  subgraph GoSwift["宿主机系统服务层 (Go 1.26 / Swift)"]
    OpsD["navis-ops-daemon (Electron 托管纯 Go Sidecar)\n四协议原生直通网关 + 256-bit Lease Token + SQLite 账本\n/mcp Streamable HTTP (SSE 30s Keep-Alive, 33 工具 + ApprovalGate)\nK8s(client-go/Helm) + SSH/SFTP + Cron 调度"]
    VmHost["navis-cowork-svc (Windows HCS+Plan9) / navis-vm-darwin (macOS VZ+VirtioFS)\nvmproto 帧协议 + 并发派发 + 控制事件永不丢帧"]
  end

  subgraph MicroVM["Linux Micro-VM (4 盘开源工具沙箱，零 LLM API Key)"]
    GuestD["/usr/local/bin/navis-guestd (Go 静态, vsock:5000)\nexec / fsRead / fsWrite / spawn / kill (-pgid)\n硬锁 /sessions/，拒 /run/navis/9p 与 /mnt/host"]
    FsGuard["/usr/local/bin/navis-fsguard (Go FUSE: ro / rw禁删 / rwd / hidefs)"]
    Toolchain["Debian bookworm-slim 开源工具链\nBash / Python3 / Node 22 / Git / jq / rg / fuse3"]
  end

  UI <-->|"Typed EIPC (12 域 + 15 CoworkEvent)"| Main
  UI <-->|"127.0.0.1 鉴权 WS (K8s/SSH/Events)"| OpsD
  Preload --- UI
  Main --> Rust
  Main <-->|"AgentWorker 消息协议 + host_rpc"| AgentW
  Main <-->|"mcp_rpc"| McpW
  Main <--> SearchW
  Main <--> StallW
  Main <--> PtyW
  Main <-->|"127.0.0.1 控制面 + /ws"| OpsD
  Main <-->|"Named Pipe / UDS (vmproto)"| VmHost
  AgentW -->|"仅 256-bit Lease Token\n/proxy/<profileId>/* & /mcp"| OpsD
  AgentW -->|"Local 模式: safe_fs + JobObject"| Rust
  VmHost <-->|"HvSocket / vsock (vmproto)"| GuestD
  GuestD -->|"内核 VFS 强制经过"| FsGuard
  GuestD --> Toolchain
  OpsD -->|"真实 API Key (宿主机注入)"| Cloud["Anthropic / OpenAI / Google / 国产与自建网关"]
```

---

## 3. 完整 Monorepo 目录结构

```text
navis/
├── package.json                         # npm workspaces 根配置（packages/ipc-contract, packages/navis-native, apps/desktop）
├── AGENTS.md                            # 仓库级工程规范与上下文索引
├── CODING_STANDARDS.md                  # 评审级编码规范与安全/AI SDK v6 边界
├── .github/workflows/
│   └── build-vm-image.yml               # Linux 4 盘 VM 镜像 x64/arm64 开源 CI 流水线
│
├── apps/desktop/                        # 【Electron 桌面壳、AI SDK v6 内核与 React 19 工作台】
│   ├── package.json                     # 锁定 ai@^6.0.348 + 5 个 @ai-sdk/* + zod@^3.25.76
│   ├── electron.vite.config.ts          # Vite / Rolldown 多入口构建（Main / Preload / 5 Workers / Renderer）
│   ├── electron-builder.yml             # Windows NSIS/MSIX + macOS DMG 打包（unpack *.node + Go extraResources）
│   ├── scripts/flip-fuses.mjs           # @electron/fuses 6 项生产安全熔丝锁定与校验脚本
│   └── src/
│       ├── main/                        # 主进程：index / coworkManager / opsDaemonClient / vmClient / ipcHandlers
│       │                                #        modelPresets / modelCatalog / settingsStore / storageManager
│       │                                #        k8sBridge / sshBridge / localPtyManager / internalMcp/
│       ├── preload/index.ts             # origin & top-frame 强校验 + 冻结 Typed EIPC 桥接（零裸 ipcRenderer）
│       ├── workers/
│       │   ├── workerMessages.ts        # AgentWorker* / McpWorker* / SearchWorker* / StallWorker* 强类型协议
│       │   ├── agentRuntimeWorker.ts    # Vercel AI SDK v6 Utility Process 入口 (navis-agent-runtime)
│       │   ├── agent/                   # 自控多模型内核模块集：
│       │   │   ├── types.ts             #   ExecutionBackend / AgentHostBridge / TranscriptRecord 等内部契约
│       │   │   ├── providerFactory.ts   #   四协议模型工厂、思考档位、Prompt Caching、<think> 中间件
│       │   │   ├── toolRiskPolicy.ts    #   引擎无关风险评估与只读 Shell 词法分析器 + MCP annotations 门控
│       │   │   ├── executionBackend.ts  #   LocalExecutionBackend (@navis/native) 与 VmExecutionBackend (vmproto)
│       │   │   ├── builtinTools.ts      #   Read / Write / Edit / Glob / Grep / Bash / ask_user / Task / stop_task
│       │   │   ├── hostToolBridge.ts    #   Worker ↔ Main 异步 RPC 桥（acquire_model_lease / mcp_rpc / vm_*）
│       │   │   ├── mcpToolAggregator.ts #   @ai-sdk/mcp 直连 /mcp + RPC 聚合内部宿主与外部 mcpRuntimeWorker 工具
│       │   │   ├── approvalGate.ts      #   AI SDK v6 needsApproval 暂停/恢复、updatedInput 覆写与 denied 保护
│       │   │   ├── subagentOrchestrator.ts # 真正跨供应商子 Agent 调度（动态 Lease、只读收敛、并发上限 4、stop_task）
│       │   │   ├── contextCompactor.ts  #   70% pruneMessages + 82% LLM 摘要自动压缩与手动 /compact
│       │   │   ├── transcriptStore.ts   #   agent-messages.jsonl 追加存储、compaction 锚点与老会话回填
│       │   │   └── sessionRunner.ts     #   streamText 回合循环与 15 种 CoworkEvent 映射
│       │   ├── mcpRuntimeWorker.ts      # 第三方外部 Stdio/HTTP MCP Server 隔离宿主
│       │   ├── transcriptSearchWorker.ts# transcript.jsonl 离线全文检索
│       │   ├── stallSamplerWorker.ts    # 主进程事件循环卡顿看门狗
│       │   └── ptyHostWorker.ts         # 本地终端进程隔离
│       └── renderer/                    # React 19 + Tailwind v4 + Zustand 工作台（Cowork / K8s / SSH / Settings）
│
├── packages/
│   ├── ipc-contract/                    # 【共享强类型 EIPC 契约】@navis/ipc-contract (TypeScript + zod@^3.25.76)
│   ├── navis-native/                    # 【Rust napi-rs 原生插件】@navis/native (safe_fs / process_job / credentials / system_net)
│   └── navis-swift/                     # 【macOS Swift 虚拟化桥接】navis-vm-darwin (Virtualization.framework + VirtioFS + vsock)
│
├── services/                            # 【Go 独立服务群】共享 services/go.work
│   ├── go.work
│   ├── pkg/vmproto/                     # Host ↔ Guest 共享 4-byte Big-Endian Length + JSON-RPC 2.0 帧协议
│   ├── ops-daemon/                      # Electron 托管纯 Go AI 网关 & 运维 Sidecar
│   │   ├── cmd/navis-ops-daemon/        # 入口（--addr / --gateway-addr / --data-dir / --token，stdout JSON 握手）
│   │   └── internal/
│   │       ├── gateway/                 # 四协议原生直通网关 (gateway / usage / compat_anthropic / presets / models_fetch)
│   │       ├── mcp/                     # modelcontextprotocol/go-sdk Streamable HTTP (/mcp, SSE 30s Keep-Alive, 33 工具)
│   │       ├── policy/                  # 工具风险分级 + 阻塞式 ApprovalGate（含 K8s SSA Diff 与 PROD 护栏）
│   │       ├── store/                   # 纯 Go SQLite WAL (modernc.org/sqlite)
│   │       ├── scheduler/               # Cron 只读定时巡检调度器
│   │       ├── k8s/                     # K8s 多集群 client-go / Helm / Watch / Stream / Metrics
│   │       ├── ssh/                     # Linux SSH / SFTP / PTY / Monitor / Tunnel / KnownHosts / Vault
│   │       └── api/                     # 鉴权 REST (/api/*) + 实时事件与数据面 WebSocket (/ws)
│   ├── cowork-svc/                      # Windows LocalSystem VM 守护服务（--console 开发模式 + HCS + Plan9 + gvisor-tap-vsock）
│   ├── guestd/                          # Linux VM Guest 守护进程（GOOS=linux CGO_ENABLED=0 静态编译）
│   ├── fsguard/                         # Linux VM FUSE 权限守卫（hanwen/go-fuse/v2：ro / rw禁删 / rwd / hidefs）
│   └── bin/                             # npm run build:go 产出的宿主机与 Linux 静态二进制
│
├── build/vm-image/                      # 开源可复现 4 盘 Linux Micro-VM 镜像构建流水线
├── skills/                              # 内置 Cowork & 云原生运维 .skill 包与校验器
├── scripts/                             # build-go / run-check / run-workspaces / inspect-latest-session 等工程脚本
├── docs/                                # architecture.md / mvp-roadmap.md / adr/0001..0002 / agents/ / references/
└── tasks/                               # todo.md + plan/
```

---

## 4. 核心子系统详细设计

### 4.1 Electron 桌面壳、硬核安全 Fuses、Typed EIPC 与 Worker 池

1. **生产级安全 Fuses（`apps/desktop/scripts/flip-fuses.mjs`）**
   打包钩子中调用 `@electron/fuses` 对最终二进制强制锁定以下 6 项不可绕过约束（由 `npm run check:fuses` 持续验证）：
   - `FuseV1Options.RunAsNode = false`（阻断 `ELECTRON_RUN_AS_NODE` 提权劫持）
   - `FuseV1Options.EnableCookieEncryption = true`
   - `FuseV1Options.EnableNodeOptionsEnvironmentVariable = false`
   - `FuseV1Options.EnableNodeCliInspectArguments = false`
   - `FuseV1Options.EnableEmbeddedAsarIntegrityValidation = true`
   - `FuseV1Options.OnlyLoadAppFromAsar = true`
2. **视图与自定义协议安全**
   - 渲染窗口强制 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webviewTag: false`、`disableDialogs: true`；Preload 仅在受信任 Origin 与顶层帧下冻结导出 `window.navisApi`。
   - 自定义 `navis-file://` 协议仅允许读取合法会话 `outputs/` 目录内文件，每次请求均经路径规范化与 Rust `@navis/native` `validate_path_within_root` containment 校验。
3. **强类型命名空间 EIPC（`packages/ipc-contract`）**
   - 所有控制面 IPC 通道统一遵循 `$eipc_message$_navis.<domain>_$_<method>` 命名与 Zod 运行时校验，划分为 12 个业务域：
     - `navis.window`：窗口控制、平台能力查询、原生目录/文件选择器、系统打开路径；
     - `navis.cowork`：会话 CRUD、消息发送/中断、模型/权限/思考配置热切换、目录挂载与 `ro/rw/rwd/off` 模式切换、文件上传、产出物预览与导出、离线检索、**`compactSession` 手动上下文压缩**与实时流事件订阅；
     - `navis.approval`：待审批列表、HITL 审批决策（`allow` / `allow_always` / `deny` / `upgrade_rwd`）以及交互追问回复；
     - `navis.models`：双轨四协议 Model Profile CRUD、连通性测速、远端/目录模型拉取、主/子 Agent 路由配置、**`getGatewayStatus`（`ops-daemon` 网关连通态）**与 Token 用量/费用汇总；
     - `navis.vm`：Hyper-V / `navis-cowork-svc` / VM 镜像诊断、启停 Micro-VM、配置调优、代理刷新与执行模式切换（`vm` ↔ `local` 强制 `LocalExecConsent` 二次确认）；
     - `navis.skills` / `navis.mcp` / `navis.schedules`：内置 `.skill` 启停、外部 MCP Server 托管与定时只读巡检任务；
     - `navis.settings` / `navis.storage`：应用设置、诊断导出与跨盘统一数据迁移；
     - `navis.k8s` / `navis.ssh`：K8s 多集群/Helm/SSA Diff/Port-Forward/Audit 与 Linux SSH/SFTP/XTMON/Tunnel/Local PTY 控制面。
   - 实时流事件采用 15 种判别联合类型：`session.init`（含 `engine: "ai-sdk"`、`provider`、`model`、`mcpStatus`）、`text.delta`、`thinking.delta`、`tool.call`、`tool.result`、`approval.requested`、`dialog.requested`、`subagent.started`、`subagent.progress`、`subagent.done`、`output.updated`、`mounts.updated`、`mcp.status`、`turn.done`、`error`。
4. **专用 Utility Process 隔离池（`apps/desktop/src/workers/`）**
   - `agentRuntimeWorker`（`serviceName: "navis-agent-runtime"`）：承载 Vercel AI SDK v6 自控多模型内核、内置工具、风险策略、Local/VM 双执行后端、跨供应商子 Agent 编排、`@ai-sdk/mcp` 客户端、两级上下文压缩与 `agent-messages.jsonl` 持久化；
   - `mcpRuntimeWorker`：独立托管用户自定义第三方 Stdio/HTTP MCP Server（含 Windows Job Object 与代理环境继承），经 Main `mcp_rpc` 桥接至 `agentRuntimeWorker`；
   - `transcriptSearchWorker`：对 `<workspaceDir>/transcript.jsonl` 执行离线全文检索；
   - `stallSamplerWorker`：主进程心跳与事件循环卡顿看门狗；
   - `ptyHostWorker`：本地终端进程隔离。

---

### 4.2 Rust 进程内原生插件层（`packages/navis-native`）

采用 Rust + `napi-rs` 编译为平台 `.node` 动态库（打包时置于 `app.asar.unpacked`），供 Electron Main 与 `agentRuntimeWorker`（Local 模式）进程内零 IPC 开销调用：

| 模块 | 导出能力 | 平台实现与安全红线 |
| :--- | :--- | :--- |
| **`src/safe_fs.rs`** | `validate_path_within_root`、`read_safe_file`、`write_safe_file`、`safe_delete_path` | Windows 句柄级校验（`FILE_FLAG_OPEN_REPARSE_POINT` 检测 + `GetFinalPathNameByHandleW` 验证真实路径严格位于 `root` 内），Unix 使用 `O_NOFOLLOW`；拒绝 `..` 路径穿越、符号链接/重解析点逃逸与删除根目录自身，删除前安全剥离 Windows 只读属性 |
| **`src/process_job.rs`** | `create_process_job`、`terminate_process_job`、`close_process_job`、`is_process_alive` | Windows `CreateJobObjectW` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `AssignProcessToJobObject`，返回不透明 `jobId`，确保工具或 Worker 退出时操作系统内核自动清理整棵子进程树 |
| **`src/credentials.rs`** | `encrypt_secret`、`decrypt_secret` | Windows DPAPI `CryptProtectData` / `CryptUnprotectData`（`CRYPTPROTECT_UI_FORBIDDEN`）；macOS 对接 Keychain |
| **`src/system_net.rs`** | `get_system_proxy`、`get_trusted_root_cas` | Windows 读取 `HKCU\...\Internet Settings` 并通过 CryptoAPI `CertOpenSystemStoreW("ROOT")` 导出受信任根 CA PEM 供同步至 Micro-VM |
| **`src/lib.rs`** | `native_info` + 全部导出 | 返回版本、平台、架构与原生能力探测位 |

---

### 4.3 Go 系统服务群（`services/go.work`）

#### 1) `services/pkg/vmproto`（Host ↔ Guest 共享传输协议）
- **帧格式**：`4-byte Big-Endian uint32 length + UTF-8 JSON-RPC 2.0 payload`（严格校验最大帧长与 JSON-RPC 2.0 结构）。
- **统一方法集**：`configure`、`startVM`、`stopVM`、`isRunning`、`isGuestConnected`、`getHostMemory`、`mountPath`（`mode: "ro"|"rw"|"rwd"|"off"` + `hideGlobs`）、**`exec`、`fsRead`、`fsWrite`**、`spawn`、`writeStdin`、`kill`、`isProcessRunning`、`forwardPort`、`refreshProxy`、`installCACerts`、`syncTime`、`subscribeEvents`、`diagnostics`/`status`。
- **域错误码与异步事件流**：新增 `ErrCodeReadOnly (-32022)` 与 `ErrCodePathBlocked (-32023)`（配合既有 `ErrCodeDeleteBlocked (-32021)`）精确回传 `fsguard` 权限边界；异步推送 `stdout`、`stderr`、`exit`、`fs_delete_blocked`、`vm_state_changed`。

#### 2) `services/cowork-svc`（Windows Hyper-V Micro-VM 守护服务）
- **服务形态与通道安全**：支持 Windows LocalSystem 服务（`NavisCoworkService`）及 `--console` 开发模式；监听 `\\.\pipe\navis-cowork-svc`，校验调用方 PID/镜像路径/User Token，并配备 `idleSessionChecker` 空闲回收。
- **HCS v2、Plan9 与工具沙箱转发**：封装 `vmcompute.dll` 装配 4 盘结构与 Plan9 目录挂载（前置 `ValidateWritePathAsUser` 与 `systemDriveGate`）；转发 `exec`（自动注入代理环境变量）、`fsRead`、`fsWrite` 并完整透传 `vmproto.RPCError`；`internal/pipe/server.go` 对每连接事件队列实施分层背压——高吞吐 `stdout`/`stderr` 在 256 槽上限内有界丢弃，而 `exit`、`fs_delete_blocked`、`vm_state_changed` 等控制事件**永不丢帧**。
- **用户态网络栈**：通过 `HVSocketListener` 嵌入 `gvisor-tap-vsock`（`192.168.127.0/24`），兼容企业 VPN/代理与 `installCACerts`。

#### 3) `services/guestd` 与 `services/fsguard`（Linux VM 内部守护与 FUSE 权限层）
- 两者以 `CGO_ENABLED=0 GOOS=linux GOARCH=amd64/arm64` 编译为静态二进制，打入随应用更新的 `navis-bin` 盘。
- **`navis-guestd`**：监听 `AF_VSOCK` Port `5000`，处理挂载、时间/CA 同步以及宿主机 `VmExecutionBackend` 下发的 `exec`、`fsRead`、`fsWrite`、`spawn`、`kill`：
  - **路径硬隔离**：`fsRead`/`fsWrite`/`exec`/`spawn` 路径严格规范化并逐层解析符号链接，**强制锁定 `/sessions/` 之内，硬拒 `/run/navis/9p` 与 `/mnt/host` 等原始后端路径**（返回 `ErrCodePathBlocked`）；后端目录 `/run/navis/9p` 权限锁定 `0o700`，并自动识别 macOS VirtioFS `/mnt/host/<shareName>` 直接交由 `fsguard` 接管。
  - **进程树治理**：`exec` 与 `spawn` 在 Linux 启用 `Setpgid: true`，超时或 `kill` 时查杀整个进程组 `-pid`，`d.procs` 在进程退出 60s 后自动回收避免长期泄漏。
- **`navis-fsguard`**：基于 `github.com/hanwen/go-fuse/v2`（启用 `AllowOther: true`）将 Plan9/VirtioFS 原始挂载点封装至 `/sessions/<id>/mnt/<alias>`，在内核 VFS 路径硬执行 `ro`（`EROFS`）、`rw`（可写禁删，拦截 `Unlink`/`Rmdir`/覆盖 `Rename` 返回 `EACCES` 并上报 `fs_delete_blocked` 触发 `upgrade_rwd`）、`rwd` 与 `hidefs`。

#### 4) `services/ops-daemon`（Electron 托管零 CGo 纯 Go AI 网关 & 运维 Sidecar）
- **生命周期与鉴权**：由 Electron Main 拉起（`--addr=127.0.0.1:0`、`--data-dir=`、`--token=`），stdout 输出单行 JSON 握手；`/api/*`、`/ws`、`/mcp` 强制校验 Bearer Token 与 Origin。
- **四协议原生直通 LLM 网关（`internal/gateway`）**：
  - 彻底移除 ~1100 行 Anthropic ↔ OpenAI 双向翻译垫片（`translate.go`），由宿主机 AI SDK v6 客户端直接按目标供应商原生协议发起请求；仅保留 ~105 行 `compat_anthropic.go` 针对国产 Anthropic 兼容端点的工具 Schema 最小防御性补齐。
  - **四协议原生路由与零凭据代理**：支持 `anthropic`（`x-api-key` / `Authorization: Bearer`）、`openai-responses`、`openai-chat` 与 **`google`（`x-goog-api-key` 与 `?key=` 提取/剥离/真实密钥注入）**；泛化 `joinUpstreamPath` 支持 `/v1`、`/v1beta`、`/v1alpha` 及智谱 `/v4` 等任意 `/vN` 版本段去重与补齐。
  - **长流式传输与容错**：上游 `http.Client` 设为 `Timeout: 0` + `ResponseHeaderTimeout: 2 * time.Minute`，长思考流不被客户端总超时截断；429/5xx Fallback 链执行 `fb.Protocol == primary.Protocol` 同协议过滤；跨协议 Fallback 交由上层 AI SDK v6 编排。
  - **四协议精准用量与缓存记账（`usage.go`）**：统一提取 Anthropic（`cache_read`/`cache_creation`）、OpenAI Responses（`input_tokens_details.cached_tokens`）、OpenAI Chat（`prompt_tokens_details.cached_tokens`/`prompt_cache_hit_tokens`）与 Google Gemini（`usageMetadata.{promptTokenCount,candidatesTokenCount+thoughtsTokenCount,cachedContentTokenCount}`）并落盘 SQLite `token_usage`。
- **内置本地 MCP Server（`internal/mcp`）**：
  - 基于 `github.com/modelcontextprotocol/go-sdk` 暴露 Streamable HTTP 端点 `/mcp`，启用 `JSONResponse: false` 自动开启 **30 秒 SSE Keep-Alive 心跳**（彻底消除 5 分钟 HITL 审批挂起时的 `UND_ERR_HEADERS_TIMEOUT`）。
  - 暴露 33 个真实 Workspace / K8s / SSH 工具，变更与破坏类操作统一交由 Go `policy.ApprovalGate` 独占阻塞审批（含 K8s SSA Diff 与 PROD 升级护栏），客户端免重复弹窗。
- **持久化与运维工作台后端**：纯 Go `modernc.org/sqlite`（WAL 模式）存储 `model_profiles`（启动自动静默停用遗留订阅预设行并保留历史 `token_usage`）、`sessions`（默认 `harness="ai-sdk"`）、`approvals`、`audit_logs`、`schedules`；内置 K8s（`client-go`/Helm/Metrics）与 SSH/SFTP/XTMON/Tunnel 全套后端能力。

---

### 4.4 macOS Swift 虚拟化桥接（`packages/navis-swift`）

- 以独立 Swift Package 编译伴生进程 `navis-vm-darwin`（携带 `com.apple.security.virtualization` entitlement，无需 root 提权），基于 Apple 原生 `Virtualization.framework`（`VZVirtualMachine` + `VZLinuxBootLoader` + VirtioBlock + VirtioFS + vsock）引导与 Windows 共享的 4 盘 Linux 镜像。
- 默认监听 `~/.navis/run/navis-vm-darwin.sock`（与 `vmClient.ts` 对齐），使用 `DispatchQueue.global(qos: .userInitiated).async` 并发派发每个请求以防长时 `exec` 阻塞 `kill`/`fsRead`；白名单覆盖 `exec`（按 `timeoutMs / 1000 + 10` 动态算超时）、`fsRead`、`fsWrite`、`subscribeEvents`、`diagnostics`/`status`，并完整对齐 `MountPathParams`（`shareName`/`hideGlobs`/`sessionId`）与 `syncTime` 纳秒 `unixNano`。

---

### 4.5 4 盘 Linux Micro-VM 拓扑与开源镜像流水线

| 逻辑卷 / 引导件 | Windows 形态 (HCS SCSI) | macOS 形态 (VirtioBlock) | 读写属性与职责 |
| :--- | :--- | :--- | :--- |
| **引导内核** | `vmlinux` + `initrd-micro` | 同右（arm64/x64） | Direct Kernel Boot，实现快速冷启动 |
| **LUN 0：基础根文件系统** | `rootfs.vhdx` | `rootfs.img` | **只读**；基于 Debian bookworm-slim 开源构建（Bash、Git、Python3、Node 22、jq、rg、fd、fuse3、e2fsprogs）；SHA-256 校验与增量更新 |
| **LUN 1：Navis Guest 工具盘** | `navis-bin.x64.vhdx` | `navis-bin.arm64.img` | **只读**；随 Navis 应用分发，含静态编译 `/usr/local/bin/navis-guestd` 与 `/usr/local/bin/navis-fsguard`，随版本即时更新 |
| **LUN 2：会话持久化数据盘** | `sessiondata.vhdx` | `sessiondata.img` | **可写 ext4**（卷标 `navis-session`），挂载于 `/sessions` 与 `/var/lib/navis` |

- **沙箱边界**：Micro-VM 仅作为文件与 Shell 工具的隔离执行沙箱；所有 LLM 推理请求、MCP 聚合、子 Agent 编排与 API Key 均留在宿主机（`agentRuntimeWorker` + `ops-daemon`），VM 内零外部黑盒 CLI 与零真实 API Key。
- **无虚拟化兜底**：当 Hyper-V / `Virtualization.framework` 不可用时，前端引导用户签署 **`LocalExecConsent`** 后透明切换至 `LocalExecutionBackend`（`@navis/native` `safe_fs` + Job Object）。

---

### 4.6 双轨四原生协议模型架构

在前端统一抽象为 **Model Profile**，底层经 `ops-daemon` 256-bit Lease Token 代理，原生直连四大协议族：

| 轨道 | 适用场景 | 底层机制 | 安全与账本保障 |
| :--- | :--- | :--- | :--- |
| **轨道一：内置直连网关 (`api-key`)** | Anthropic API、OpenAI API、**Google Gemini API**、**DeepSeek、Kimi (Moonshot)、智谱 GLM / Z.ai、Qwen、MiniMax、OpenRouter、Ollama / vLLM** | `agentRuntimeWorker` 按 Profile 的 `protocol` 实例化对应 AI SDK v6 原生 Provider，指向 `http://127.0.0.1:<port>/proxy/<profileId>`（或无密本地 Ollama） | 真实 API Key 仅经 Rust DPAPI/Keychain 加密留宿主机；Worker 仅获一次性 256-bit Lease Token；统一 SQLite Token/缓存/费用账本与同协议 429/5xx Fallback |
| **轨道二：外部兼容网关 (`external-gateway`)** | 自建或团队部署的 **LiteLLM、New API、One API、OpenRouter 网关、企业内部网关** | Profile 配置 `Base URL + Virtual Key + Protocol (anthropic / openai-responses / openai-chat / google)`，经同一 Lease Token 代理机制接入 | 与轨道一共享统一零凭据隔离与费用记账 |

#### 四原生协议与 AI SDK v6 Provider 映射

| 协议 (`ModelProtocol`) | AI SDK v6 包 | 鉴权头模式 | 思考/推理与缓存特性 |
| :--- | :--- | :--- | :--- |
| **`anthropic`** | `@ai-sdk/anthropic@^3.0.148` | `x-api-key` / `bearer`（代理仅传 `apiKey: leaseToken`，严禁双传 `authToken`） | Claude 4.6+ 自适应思考 (`adaptive`)、国产 Anthropic 兼容预算思考 (`budgetTokens`)、原生 System `ephemeral` Prompt Caching |
| **`openai-responses`** | `@ai-sdk/openai@^3.0.149` | `bearer` | 默认 Responses API，`store: false` + `include: ["reasoning.encrypted_content"]` + `promptCacheKey: sessionId` + 6 档 `reasoningEffort` |
| **`openai-chat`** | `@ai-sdk/openai-compatible@^2.0.96` | `bearer` / `none` | 强制 `includeUsage: true`，按 `name` 注入 `providerOptions`（Qwen/DeepSeek/GLM/MiniMax 思考开关），原生往返 `reasoning_content`，本地 Ollama/vLLM 额外包裹 `extractReasoningMiddleware({ tagName: "think" })` |
| **`google`** | `@ai-sdk/google@^3.0.155` | `x-goog-api-key` | 直连 `/v1beta` `streamGenerateContent`；Gemini 2.5 `thinkingBudget` / Gemini 3+ `thinkingLevel`、`includeThoughts: true` 与 `thoughtSignature` 往返 |

---

### 4.7 Vercel AI SDK v6 自控内核、三层工具、三通道 HITL 与跨供应商子 Agent

1. **回合引擎与事件映射（`sessionRunner.ts`）**
   - 以 `streamText` + `stopWhen: stepCountIs(50)` + `prepareStep` 驱动多步回合，实时将 `fullStream`（`text-delta`、`reasoning-delta`、`tool-call`、`tool-approval-request`、`tool-result`、`tool-output-denied`、`finish`）映射为 15 种 `CoworkEvent`，保证前端 `TurnStatus`、旁白分类器、`ApprovalCard`、`SubagentTreeCard` 零破坏复用，且每轮（含中断/异常）均必发 `turn.done`。
   - 中断与取消统一调用无参 `AbortController.abort()`（或 `DOMException(..., "AbortError")`），严禁传普通字符串。
2. **三层统一工具体系**
   - **层一（内置工具 `builtinTools.ts`）**：`Read`、`Write`、`Edit`、`Glob`、`Grep`、`Bash`、`ask_user`、`Task`、`stop_task`；根据会话模式透明绑定 `LocalExecutionBackend`（`@navis/native`）或 `VmExecutionBackend`（`vmproto` → `guestd` → `fsguard`）。
   - **层二（进程内 Cowork 宿主工具 `internalMcp/`）**：`cowork`（`present_files` / `list_session_workspace` / `request_cowork_directory` / `allow_cowork_file_delete`）、`scheduled-tasks`、`skills`，经 Worker ↔ Main `mcp_rpc` 桥接并保留 `mcp__<server>__*` 命名。
   - **层三（MCP 生态工具 `mcpToolAggregator.ts`）**：
     - `ops-daemon /mcp`（33 个 Workspace / K8s / SSH 工具）：由 `@ai-sdk/mcp` 通过 Streamable HTTP（携带 Lease Token 与 `X-Navis-Session-Id`）直连；
     - 用户外部 MCP（Stdio / HTTP）：由 `mcpRuntimeWorker` 隔离托管，经 Main `mcp_rpc` 暴露并规范化空 `properties: {}`，受 MCP `annotations`（`readOnlyHint` / `destructiveHint`）风险门控。
3. **三通道无重复 HITL 审批（`toolRiskPolicy.ts` + `approvalGate.ts`）**
   ```text
   AI SDK v6 工具调用
     ├─ 内置高危工具 / 外部用户 MCP ──► AI SDK v6 needsApproval 暂停流 + tool-approval-response 恢复 ──┐
     ├─ rw 目录删文件被 fsguard 拦截 ──► fs_delete_blocked (先升 rwd 再恢复执行)                      ├──► 前端统一 HITL 审批卡
     ├─ ops-daemon /mcp 变更类工具   ──► Go policy.ApprovalGate 独占阻塞 (客户端免重复弹窗 + SSA Diff) ──┤        │
     └─ ask_user / 目录挂载          ──► 交互式追问卡 / 宿主目录选择弹窗 (响应 AbortSignal)           ──┘   批准 / 覆写 / 拒绝
   ```
   - 完整保留只读 Shell 词法分析器（`scanShellScript` / `isSafeReadOnlyBashCommand`）与 `ask` / `auto` / `bypass` 三档权限策略；`destructive` 等级硬禁 `allow_always`；支持审批恢复前覆写 `updatedInput`；遇 `tool-output-denied` 时保护前端 `denied` 工具态不被错误结果覆写。
4. **真正跨供应商主/子 Agent 调度（`subagentOrchestrator.ts`）**
   - `Task` 工具根据 `AgentModelConfig`（全局默认 + `Explore` / `Plan` / `Review` / `General` 角色覆写）按需通过 `acquire_model_lease` 申请目标供应商的独立 256-bit Lease Token 并实例化原生 `LanguageModel`（例如主 Agent 用 Claude/GPT，子 Agent `Explore` 用 DeepSeek/Gemini）。
   - `Explore`/`Plan`/`Review` 自动收敛为只读工具集；最大嵌套深度 1、单会话并发上限 4、最大步数 25；`stop_task` 精确取消指定子任务；实时发射 `subagent.started` / `subagent.progress` / `subagent.done` 驱动 `SubagentTreeCard`。
5. **标准化 Session Workspace、两级上下文压缩与双文件断点续聊**
   - 每个会话拥有隔离目录 `<workspaceDir>`（VM 内映射 `/sessions/<sessionId>/`）：`uploads/`（只读输入）、`outputs/`（产出物，支持 `navis-file://` 安全预览）、`mnt/<alias>/`（宿主机挂载目录，受 `ro`/`rw`/`rwd`/`hidefs` 保护）、`scratchpad/`。
   - **双文件持久化**：保留 `transcript.jsonl`（`TimelineEntry` 行格式供 `transcriptSearchWorker` 全文检索），新增 `agent-messages.jsonl`（`AgentTranscriptStore` 追加保存 `ModelMessage[]`、`compaction` 锚点与 `approval_checkpoint`），支持跨重启与热切模型无损续聊，并自动从老会话 `session.timeline` 合成 `legacyTimelineSeed` 平滑迁移。
   - **两级上下文压缩（`contextCompactor.ts`）**：`prepareStep` 在 `>= 70%` 上下文水位执行 `pruneMessages` + 超大旧工具输出截断（> 8 KiB），`>= 82%` 执行 LLM 结构化摘要压缩并写 `compaction` 锚点（绝不拆散 `tool-call`/`tool-result` 配对）；同时提供 `cowork.compactSession` EIPC 与对话输入框 `/compact` 手动触发。

---

## 5. 双端毛玻璃视觉契约与核心依赖选型

### 5.1 双端毛玻璃与渲染性能契约

| 界面区域 | Windows 11 视觉层 | macOS 视觉层 | 前端 CSS 规则 |
| :--- | :--- | :--- | :--- |
| **窗口底壳** | `backgroundMaterial: 'mica'`（可选 `acrylic`） | `vibrancy: 'sidebar'` / Liquid Glass | `html, body { background: transparent; }` |
| **标题栏 & 左侧导航栏** | 透出原生 Mica/Acrylic | 透出原生 Vibrancy | 低透明度背景 + 1px 细腻分隔线，**不叠加重度 `backdrop-filter`** |
| **命令面板 / 浮层** | 轻量圆角浮层 | 轻量圆角浮层 | 仅打开期间挂载，关闭即卸载 |
| **主工作区（Cowork 流 / 产出物 / 终端 / Monaco）** | 高对比度微透/实色卡片底 | 高对比度微透/实色卡片底 | **严禁 `backdrop-filter`**，确保高刷新率流畅滚动与清晰排版可读性 |

### 5.2 核心多语言依赖选型清单

- **Electron & AI 内核 / 前端侧**：`Electron` + `@electron/fuses` + `electron-vite` (Vite/Rolldown) + `electron-builder`；**Vercel AI SDK v6**（锁定 `ai@^6.0.348`、`@ai-sdk/anthropic@^3.0.148`、`@ai-sdk/openai@^3.0.149`、`@ai-sdk/openai-compatible@^2.0.96`、`@ai-sdk/google@^3.0.155`、`@ai-sdk/mcp@^1.0.110`，共享 `@ai-sdk/provider@3.x` 与 `zod@^3.25.76`）；`React 19` + `TypeScript 5` + `Tailwind CSS v4` + `lucide-react` + `Zustand` + `Vitest` + `dockview` + `@xterm/xterm` + `monaco-editor` + `@tanstack/react-virtual`。
- **Rust 侧（`packages/navis-native`）**：`napi` + `napi-derive`、`windows` crate（File/JobObject/DPAPI/WinINet/CryptoAPI）。
- **Go 侧（`services/`，以零 CGo 为第一原则）**：零 CGo 纯 Go 四协议原生直通 LLM 网关、`github.com/modelcontextprotocol/go-sdk`（MCP Server + 30s SSE Keep-Alive）、`modernc.org/sqlite`（纯 Go SQLite WAL）、`github.com/coder/websocket`、`github.com/Microsoft/go-winio`（Windows Named Pipe）、`github.com/containers/gvisor-tap-vsock`（用户态网络栈）、`github.com/hanwen/go-fuse/v2`（Linux FUSE）、`k8s.io/client-go`、`helm.sh/helm/v4`、`sigs.k8s.io/kustomize/api`、`golang.org/x/crypto/ssh`、`github.com/pkg/sftp/v2`。
- **Swift 侧（`packages/navis-swift`）**：Apple `Virtualization.framework`（Swift Package Manager，macOS 13+）。

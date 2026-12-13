# Navis 系统架构、目录结构与模块边界设计（v2）

> **目标技术栈**：`Electron（硬核安全 Fuses + WebContentsView + Typed EIPC + Utility Process 池）` + `Vite / Rolldown + React 19 / TypeScript / Tailwind CSS v4 / shadcn/ui` + `Rust (napi-rs)` + `Go 1.26 系统服务群（内嵌 Bifrost 网关 + HCS Micro-VM + MCP + Policy/SQLite）` + `Swift (macOS Virtualization.framework)`  
> **目标平台**：Windows 10/11（主力）+ macOS（Apple Silicon / Intel）  
> **核心架构决策**：见 [ADR-0001：全面转向 Electron + Claude Cowork 多语言沙箱架构与三轨模型认证](adr/0001-electron-cowork-stack.md)  
> **实施策略**：AI-First——优先落地完整 Cowork AI 引擎与 Micro-VM 沙箱供用户实测体验，随后合入 K8s & Linux SSH Core Ops 运维工作台（见 [MVP 路线图](mvp-roadmap.md)）。

---

## 1. 架构设计原则（6 条硬约束）

1. **硬核桌面壳安全隔离与前后端彻底解耦**
   - Electron 构建期通过 `@electron/fuses` 全锁生产安全熔丝（`RunAsNode=false`、`EnableCookieEncryption=true`、`EnableNodeOptionsEnvironmentVariable=false`、`EnableNodeCliInspectArguments=false`、`EnableEmbeddedAsarIntegrityValidation=true`、`OnlyLoadAppFromAsar=true`）。
   - 渲染层禁用 `<webview>`，全部基于现代 `WebContentsView` / 硬隔离视图（`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webviewTag: false`、`disableDialogs: true`）；Preload 暴露前严格校验 `location.origin` 与顶层帧上下文，严禁泄漏裸 `ipcRenderer`。
   - 重 IO 与高风险能力全部外移至 **Utility Process 池**、**Rust 进程内原生层** 或 **独立 Go 服务（`ops-daemon` / `cowork-svc`）**，确保渲染层、主进程、外部 MCP 插件与 Agent 进程故障隔离。
2. **控制面与数据面分离（IPC 性能红线）**
   - **控制面**：通过共享契约包 `packages/ipc-contract`（TypeScript + Zod）定义强类型命名空间 EIPC（`$eipc_message$_navis.<domain>_$_<method>`），负责窗体管理、Cowork 会话控制、审批决策、目录授权、模型/订阅配置与 VM 状态管理。
   - **数据面**：高频流式数据（SSH PTY 终端流、K8s `exec`/`logs -f`、实时事件总线、高吞吐 Agent 输出）走 `ops-daemon` 本地鉴权 WebSocket（`127.0.0.1` + 一次性 Session Token）或 `cli-spawn-host` `MessageChannelMain` + `stdout-ack` 背压通道，避免 Electron 主进程成为字节搬运瓶颈。
3. **零凭据进 Micro-VM 与多层次文件系统护栏**
   - 宿主机真实 API Key（加密存于 Windows DPAPI / macOS Keychain）、`~/.kube/config`、SSH 私钥与 Agent Socket **永远只留在宿主机 `ops-daemon` 与系统密钥库中，绝不注入 Micro-VM**。
   - VM 内 Agent 仅能通过 `gvisor-tap-vsock` 暴露的虚拟宿主机网关 `192.168.127.254`（`host.navis.internal`）携带一次性 256-bit Lease Token 访问 `ops-daemon` 的模型网关与 MCP Server，且会话结束立即吊销。
   - 文件系统实施三道刚性防线：宿主机 Rust `safe_fs` 句柄级路径 containment（防 `..` 与符号链接/重解析点逃逸）→ `cowork-svc` `GetClientTokenFromConn` + `ValidateWritePathAsUser` + `systemDriveGate`（拦截系统盘根目录与 `Windows` 目录）→ VM 内 `navis-fsguard` FUSE 强制执行 `ro` / `rw（可写禁删，返回 EACCES 并上抛删文件提权事件）` / `rwd` / `hidefs`。
4. **三轨合规模型与订阅路由（绝不违反厂商 OAuth ToS）**
   - 不自研底层 LLM Agent 循环，直接驱动官方未修改的 `claude`（双向 `stream-json` Control Protocol）与 `codex app-server`。
   - 订阅模式严守合规红线：官方 Claude 订阅仅走官方 `claude` CLI 原生 `/login`（**绝不抓取、劫持或反代 `claude.ai` 消费级 OAuth Token**）；OpenAI 订阅走官方 `codex app-server` 的 Sign in with ChatGPT OAuth；API Key 与国产 Coding Plan 走内置纯 Go `Bifrost` 网关；外部自建网关走独立兼容插槽。
5. **开源可复现 VM 镜像边界与无虚拟化降级兜底**
   - 1:1 复刻 Claude Cowork 的 **4 盘 Linux Micro-VM 拓扑**，但 **严禁拷贝或再分发** Anthropic 私有编译的 `rootfs.img`、`smol-bin.x64.vhdx` 或劫持 `CoworkVMServiceStore`；全部 Linux 镜像、内核与 Go/Swift 守护进程均通过 `build/vm-image/` 开源 CI 流水线可复现构建，`claude` 运行时则按需从 Anthropic 官方源下载并校验 `.verified`。
   - 在硬件虚拟化不可用的机器上（如无嵌套虚拟化的云桌面、Windows 家庭版未开 Hyper-V），必须经用户显式确认 **`LocalExecConsent`** 安全提示后降级至本机 `cli-spawn-host`（配合 Rust `safe_fs` 与 Windows Job Object `KILL_ON_JOB_CLOSE` 防泄漏）。
6. **原生毛玻璃材质优先，严禁重度 CSS Blur 覆盖主工作区**
   - Windows 11 启用原生 DWM `Mica` / `Acrylic`，macOS 启用原生 `Vibrancy (sidebar)` / Liquid Glass；仅标题栏与左侧导航栏透出原生材质，中央 Cowork 对话区、终端与 Monaco 编辑器保持高对比度实底卡片，杜绝多层 `backdrop-filter: blur()` 拖垮合成器帧率。

---

## 2. 全栈技术选型总览与总体进程拓扑

### 2.1 全栈技术选型（1:1 对标 Claude Desktop + Cowork）

| 架构层 | Claude Desktop / Cowork 原版栈 | Navis v2 对应选型 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **Monorepo 与构建** | Bun workspaces + Vite + Rolldown + V8 `.jsc` Compile Cache | **npm workspaces**（兼容 Bun/pnpm）+ **`electron-vite` (Vite / Rolldown)** + `electron-builder` / MSIX 打包 | 统一管理 Electron 壳、IPC 契约、React 前端、Rust 插件、Swift 桥接与 Go 服务 |
| **外层桌面壳** | **Electron**（硬核安全 Fuses + `WebContentsView` + Typed EIPC + Utility Process 池） | **Electron** + `@electron/fuses` 全锁 + `WebContentsView` + `@navis/ipc-contract` + 专用 Worker 池 | 跨平台一致渲染、零 WebView 兼容隐患、强进程隔离与 `navis-file://` 安全预览 |
| **前端 UI** | React + Tailwind + Monaco + 自研设计系统 | **React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui + Zustand + Monaco + Dockview + xterm.js** | Cowork 会话/审批/目录授权/产出物预览/三轨模型中心，以及 Phase 1-Ops 的 K8s & SSH 工作台 |
| **进程内原生层（Rust）** | `@ant/claude-native`（Rust + `@napi-rs/cli`） | `packages/navis-native`（**Rust + `napi-rs`**） | `safe_fs` 防符号链接逃逸、`process_job`（Windows Job Object）、DPAPI/Keychain、WinINet/系统根 CA、远期 `app_scoped` WGC/UIA |
| **Windows VM 服务（Go）** | `cowork-svc.exe`（Go LocalSystem 服务 + `go-winio` + HCS + Plan9 + `gvisor-tap-vsock`） | `services/cowork-svc`（**Go 1.26 LocalSystem 服务 + `--console` 开发模式**） | Named Pipe 鉴权、HCS v2 Linux Micro-VM 生命周期、Plan9 动态挂载、`systemDriveGate`、`gvisor-tap-vsock` 虚拟网关与代理/CA 穿透 |
| **macOS VM 层（Swift）** | `@ant/claude-swift`（Swift + `Virtualization.framework` + VirtioFS） | `packages/navis-swift`（**Swift Package `navis-vm-darwin`**） | `VZVirtualMachine` + VirtioFS + vsock，复用同一套 4 盘 Linux 镜像与 `vmproto` 协议，无需 root 提权 |
| **Guest 守护与 FUSE（Go）** | `smol-bin.x64.vhdx` 内 `sdk-daemon` + `sandbox-helper` | `services/guestd` + `services/fsguard`（Go Linux 静态二进制，打包进 `navis-bin.vhdx`） | HvSocket/vsock Port 5000 RPC、VM 内进程托管、FUSE 强制执行 `ro / rw 禁删 / rwd` 与 `hidefs` |
| **AI & 运维 Sidecar（Go）** | `github-mcp-server.exe` + `claude-ssh-*` + `claude-make-data-folder.exe` | `services/ops-daemon`（Electron 托管 Go Sidecar）+ 规划中的 `services/ssh-helpers` / `services/make-data-folder` | 内嵌 **Bifrost Go LLM 网关**、内置 **MCP Server**、**HITL Policy + SQLite 审计/用量账本**、**Cron 调度器**、REST/WS 数据面，以及 Phase 1-Ops 的 K8s/Helm/SSH/SFTP |
| **模型认证与路由** | Claude 官方 OAuth + 3P 企业端点 | **三轨统一模型与订阅层**：① 官方订阅直连（Claude `/login` + Codex ChatGPT OAuth）② 内嵌 Bifrost 网关（API Key + Coding Plan + 协议互转）③ 外部兼容网关插槽 | 零封号合规风险，同时无缝覆盖官方订阅、国产 Coding Plan、API Key、私有化模型与第三方聚合网关 |

### 2.2 总体进程与通信拓扑

```mermaid
flowchart TB
  subgraph Electron["Electron 应用进程群 (Fuses 全锁: RunAsNode=off / AsarIntegrity=on)"]
    Main["Main Process (launcher + V8 .jsc 缓存)\n窗口管理 / EIPC 路由 / 安全策略 / Sidecar 托管"]
    Rust["@navis/native (Rust napi-rs .node)\nsafe_fs / JobObject / DPAPI / WinINet / RootCA"]
    Swift["packages/navis-swift (macOS navis-vm-darwin)\nVirtualization.framework + VirtioFS + vsock"]

    subgraph Views["WebContentsView 渲染层 (sandbox=true, webviewTag=false)"]
      Boot["index.html (瞬时骨架屏)"]
      UI["Navis React 19 工作台 (Cowork / 审批 / 目录授权 / 产出物 / 三轨模型 / 后续 K8s&SSH)"]
      Preload["preload/index.ts (Typed EIPC + origin/top-frame 强校验)"]
    end

    subgraph Workers["Utility Process 隔离池"]
      CliW["cliSpawnHostWorker (双向 stream-json + Codex app-server + stdout-ack 背压)"]
      McpW["mcpRuntimeWorker (第三方外部 MCP Server 隔离宿主)"]
      SearchW["transcriptSearchWorker (JSONL 会话全文检索)"]
      StallW["stallSamplerWorker (主进程事件循环卡顿看门狗)"]
      PtyW["ptyHostWorker (Phase 1-Ops 本地终端隔离)"]
    end
  end

  subgraph GoServices["Go 独立服务群 (services/go.work)"]
    OpsD["navis-ops-daemon (Electron 托管 Sidecar)\n内嵌 Bifrost Go LLM 网关 / 内置 MCP Server\nHITL Policy / SQLite 审计与用量 / Cron 调度\nPhase 1-Ops: K8s(client-go/Helm) & SSH/SFTP"]
    CoworkSvc["navis-cowork-svc (Windows LocalSystem / --console)\nNamed Pipe (go-winio) + HCS v2 + Plan9\ngvisor-tap-vsock 虚拟网关 (192.168.127.254)"]
    SshHelp["navis-ssh-broker / proxy / askpass (Phase 2 远端执行面)"]
  end

  subgraph MicroVM["Linux Micro-VM (4 盘拓扑: vmlinux + initrd-micro + rootfs + navis-bin + sessiondata)"]
    GuestD["/usr/local/bin/navis-guestd (Go 静态编译, vsock Port 5000)"]
    FsGuard["/usr/local/bin/navis-fsguard (Go FUSE: ro / rw禁删 / rwd / hidefs)"]
    AgentVM["Claude Code CLI (双向 stream-json) / Codex app-server"]
    Toolchain["Debian bookworm-slim 开源工具链\nBash / Python3 / Node 22 / Git / jq / rg / Office(可选) / fuse3"]
  end

  UI <-->|"Typed EIPC"| Main
  UI <-->|"127.0.0.1 鉴权 WS"| OpsD
  Main --> Rust
  Main <-->|"Unix Socket (vmproto)"| Swift
  Main <--> Workers
  Main <-->|"Named Pipe (vmproto)"| CoworkSvc
  Main <-->|"127.0.0.1 HTTP + WS"| OpsD
  CoworkSvc <-->|"HvSocket / vsock (vmproto)"| GuestD
  Swift <-->|"vsock (vmproto)"| GuestD
  GuestD --> AgentVM
  GuestD --> FsGuard
  AgentVM --> Toolchain
  AgentVM -.->|"192.168.127.254:18080 (一次性 Lease Token)"| OpsD
  AgentVM -.->|"轨道一官方订阅直连 (仅经 gvisor-tap-vsock 出口)"| Cloud["Anthropic / OpenAI 官方 API"]
```

---

## 3. 完整 Monorepo 目录结构

```text
navis/
├── package.json                         # npm workspaces 根配置（packages/ipc-contract, apps/desktop）与构建脚本
├── AGENTS.md                            # 仓库级工程规范与领域文档索引
├── .github/
│   └── workflows/
│       └── build-vm-image.yml           # Linux 4 盘 VM 镜像 x64/arm64 开源 CI 流水线
│
├── apps/
│   └── desktop/                         # 【Electron 桌面壳与 React 19 Cowork 工作台】
│       ├── package.json
│       ├── electron.vite.config.ts      # Vite / Rolldown 多入口构建（Main / Preload / Workers / Renderer）
│       ├── electron-builder.yml         # Windows MSIX/NSIS + macOS DMG 打包（unpack *.node + Go extraResources）
│       ├── AppxManifest.template.xml    # Windows MSIX 清单模板（注册 NavisCoworkService 与虚拟化排除）
│       ├── scripts/
│       │   └── flip-fuses.mjs           # @electron/fuses 生产安全熔丝锁定脚本
│       └── src/
│           ├── main/                    # 窗口与安全策略 / EIPC 注册 / navis-file:// 协议 / opsDaemonClient / vmClient / coworkManager
│           ├── preload/                 # index.ts（origin & top-frame 校验 + Typed EIPC 桥接，零裸 ipcRenderer）
│           ├── workers/                 # cliSpawnHostWorker / mcpRuntimeWorker / transcriptSearchWorker / stallSamplerWorker
│           └── renderer/                # React 19 + Tailwind v4 + Zustand Cowork 工作台 UI（及后续 K8s/SSH 视图）
│
├── packages/
│   ├── ipc-contract/                    # 【共享强类型 EIPC 契约】@navis/ipc-contract（TypeScript + Zod + 事件联合类型）
│   ├── navis-native/                    # 【Rust napi-rs 原生插件】@navis/native（对标 @ant/claude-native）
│   │   ├── Cargo.toml
│   │   ├── package.json / index.js / index.d.ts
│   │   ├── scripts/build.mjs
│   │   ├── test/smoke.mjs
│   │   └── src/
│   │       ├── lib.rs                   # N-API 导出入口 + native_info()
│   │       ├── safe_fs.rs               # 句柄级安全路径校验/读写删（防符号链接与 TOCTOU 逃逸）
│   │       ├── process_job.rs           # Windows Job Object (KILL_ON_JOB_CLOSE) 进程树防泄漏
│   │       ├── credentials.rs           # Windows DPAPI / macOS Keychain 密钥加密
│   │       └── system_net.rs            # Windows WinINet/PAC 代理读取 + ROOT 证书库 PEM 导出
│   └── navis-swift/                     # 【macOS Swift 虚拟化桥接】（对标 @ant/claude-swift）
│       ├── Package.swift
│       └── Sources/NavisVMDarwin/
│           ├── main.swift               # Unix Domain Socket vmproto RPC 服务
│           ├── VMController.swift       # VZVirtualMachine + VZLinuxBootLoader + VirtioBlock + VirtioFS + vsock
│           └── Entitlements.plist       # com.apple.security.virtualization
│
├── services/                            # 【Go 独立服务群】共享 services/go.work
│   ├── go.work
│   ├── pkg/
│   │   └── vmproto/                     # Host ↔ Guest 共享 4-byte Big-Endian Length + JSON-RPC 2.0 帧协议
│   ├── ops-daemon/                      # Electron 托管 Go AI & 运维 Sidecar
│   │   ├── cmd/navis-ops-daemon/        # 入口（--addr / --gateway-addr / --data-dir / --token，stdout JSON 握手）
│   │   └── internal/
│   │       ├── gateway/                 # 三轨模型路由 + 内嵌 Bifrost Go LLM 网关 + 256-bit Lease Token + 用量归因
│   │       ├── mcp/                     # modelcontextprotocol/go-sdk 本地 Streamable HTTP MCP Server (/mcp)
│   │       ├── policy/                  # 工具风险分级（ReadOnly/LowRisk/Mutating/Destructive）+ 阻塞式 ApprovalGate
│   │       ├── store/                   # 纯 Go SQLite WAL（modernc.org/sqlite：profiles/sessions/approvals/audit/usage/schedules）
│   │       ├── scheduler/               # Cron 只读定时巡检调度器
│   │       └── api/                     # 鉴权 REST (/api/*) + 实时事件 WebSocket (/ws)
│   ├── cowork-svc/                      # Windows LocalSystem VM 守护服务（支持 --console 开发模式）
│   │   ├── cmd/navis-cowork-svc/
│   │   └── internal/
│   │       ├── pipe/                    # go-winio Named Pipe + 客户端 PID/镜像/Token 校验 + idleSessionChecker
│   │       ├── vm/                      # HCS v2 vmcompute.dll 封装、4 盘装配、AddPlan9Share、ValidateWritePathAsUser、systemDriveGate
│   │       └── netstack/                # HVSocketListener + gvisor-tap-vsock 虚拟网关 (192.168.127.254) + 代理/CA 同步
│   ├── guestd/                          # Linux VM Guest 守护进程（GOOS=linux CGO_ENABLED=0 静态编译）
│   ├── fsguard/                         # Linux VM FUSE 权限守卫（hanwen/go-fuse/v2：ro / rw禁删 / rwd / hidefs）
│   ├── ssh-helpers/                     # [Phase 2] navis-ssh-broker / navis-ssh-proxy / navis-ssh-askpass (Go)
│   └── make-data-folder/                # [Phase 2] Windows MSIX 非虚拟化数据目录助手 (Go)
│
├── build/
│   └── vm-image/                        # 开源可复现 4 盘 Linux Micro-VM 镜像构建流水线
│       ├── Dockerfile.rootfs            # Debian bookworm-slim + /sbin/navis-init + Cowork 工具链
│       ├── scripts/                     # build-rootfs.sh / build-navis-bin.sh / create-session-disk.sh / build-manifest.mjs
│       └── README.md
│
├── skills/                              # 内置 Cowork & 云原生运维 .skill 包
│   ├── manifest.json                    # 技能清单（name / description / tier / category / entry）
│   ├── validate-skills.mjs              # 清单与 frontmatter 校验脚本
│   ├── cowork-workspace/                # 会话工作区（uploads / outputs / mnt ro-rw-rwd）操作规范
│   ├── ops-report-docx-xlsx/            # 故障复盘 Word / 巡检 Excel / PDF 产物生成技能
│   ├── k8s-incident-triage/             # K8s CrashLoopBackOff / OOMKilled / Pending / 网络排障 SOP
│   └── linux-host-forensics/            # Linux systemd / 磁盘 / 内存 / Nginx / journald 诊断与审批变更 SOP
│
├── docs/                                # architecture.md / mvp-roadmap.md / adr/ / agents/ / perf/
├── tasks/                               # todo.md + plan/
│
└── [Phase 0 Wails PoC 历史资产 — 归档待迁移清理]
    ├── main.go / Taskfile.yml / go.mod  # Phase 0 (#1-#7) 验证骨架，Phase 1-Ops 合入完成后清理
    ├── internal/{desktop,harness,llmproxy,mcp,transport}/
    └── frontend/                        # Phase 0 xterm WebGL 池化与 Monaco 压测参考实现
```

---

## 4. 核心子系统详细设计

### 4.1 Electron 桌面壳、硬核安全 Fuses、Typed EIPC 与 Worker 池

1. **生产级安全 Fuses（`apps/desktop/scripts/flip-fuses.mjs`）**
   打包钩子中调用 `@electron/fuses` 对最终二进制强制锁定以下 6 项不可绕过约束：
   - `FuseV1Options.RunAsNode = false`（阻断 `ELECTRON_RUN_AS_NODE` 提权劫持）
   - `FuseV1Options.EnableCookieEncryption = true`
   - `FuseV1Options.EnableNodeOptionsEnvironmentVariable = false`
   - `FuseV1Options.EnableNodeCliInspectArguments = false`
   - `FuseV1Options.EnableEmbeddedAsarIntegrityValidation = true`
   - `FuseV1Options.OnlyLoadAppFromAsar = true`
2. **视图与自定义协议安全**
   - 渲染窗口使用 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webviewTag: false`、`disableDialogs: true`；在 `index.html` 内置零延迟骨架屏，消除冷启动白屏，配合主进程 V8 `.jsc` 字节码缓存优化首屏时间。
   - 自定义 `navis-file://` 协议仅允许读取当前合法会话 `outputs/` 目录内的文件用于内置预览，每次请求必须通过路径规范化与 containment 校验（优先调用 Rust `@navis/native` `validate_path_within_root`）。
3. **强类型命名空间 EIPC（`packages/ipc-contract`）**
   - 所有控制面 IPC 通道统一遵循 `$eipc_message$_navis.<domain>_$_<method>` 命名与 Zod 运行时入参/出参校验，划分为 8 个业务域：
     - `navis.window`：窗口控制、平台能力查询、原生目录/文件选择器、系统打开路径；
     - `navis.cowork`：会话 CRUD、消息发送/中断、模型与权限模式热切换、目录挂载与 `ro/rw/rwd/off` 模式切换、文件上传、产出物预览与导出、实时流事件订阅；
     - `navis.approval`：待审批列表、HITL 审批决策（`allow` / `allow_always` / `deny` / `upgrade_rwd`）以及交互追问回复（`request_user_dialog` / `elicitation`）；
     - `navis.models`：三轨 Model Profile CRUD、连通性测速、官方 `claude`/`codex` 登录态探测、触发官方登录引导、Token 用量与费用汇总；
     - `navis.vm`：Hyper-V / `navis-cowork-svc` / VM 镜像诊断状态、启停 Micro-VM、执行模式查询与切换（`vm` ↔ `local` 强制 `LocalExecConsent` 二次确认）；
     - `navis.skills`：内置/自定义 `.skill` 列表与启停；
     - `navis.mcp`：外部 MCP Server 增删改查与运行态；
     - `navis.schedules`：定时只读巡检任务管理与立即触发。
   - 实时流事件采用判别联合类型：`session.init`、`text.delta`、`thinking.delta`、`tool.call`、`tool.result`、`approval.requested`、`dialog.requested`、`subagent.started`、`subagent.progress`、`subagent.done`、`output.updated`、`turn.done`、`error`。
4. **专用 Utility Process 隔离池（`apps/desktop/src/workers/`）**
   - `cliSpawnHostWorker`：承载本机降级模式（及协议解析）下的 `claude` 双向 `stream-json` 与 `codex app-server` 进程管理，实现 `stdout-ack` 背压并调用 `@navis/native` `create_process_job` 绑定 Windows Job Object；
   - `mcpRuntimeWorker`：独立托管用户外部添加的第三方 stdio/HTTP MCP Server，防止外部插件异常拖垮主进程；
   - `transcriptSearchWorker`：对本地保存的 JSONL 会话记录执行离线全文检索；
   - `stallSamplerWorker`：主进程心跳与事件循环卡顿看门狗；
   - `ptyHostWorker`（Phase 1-Ops）：本地终端进程隔离。

---

### 4.2 Rust 进程内原生插件层（`packages/navis-native`）

采用 Rust + `napi-rs` 编译为平台 `.node` 动态库（打包时置于 `app.asar.unpacked`），供 Electron Main 与 `cliSpawnHostWorker` 进程内零 IPC 开销调用（开发/缺省构建时提供类型对齐的纯 Node 降级加载器，合并后自动无缝切入原生 `.node`）：

| 模块 | 导出能力 | 平台实现与安全红线 |
| :--- | :--- | :--- |
| **`src/safe_fs.rs`** | `validate_path_within_root`、`read_safe_file`、`write_safe_file`、`safe_delete_path` | Windows 句柄级校验（`FILE_FLAG_OPEN_REPARSE_POINT` 检测 + `GetFinalPathNameByHandleW` 验证真实路径严格位于 `root` 内），Unix 使用 `O_NOFOLLOW`；拒绝 `..` 路径穿越、符号链接/重解析点逃逸与删除根目录自身，删除前安全剥离 Windows 只读属性 |
| **`src/process_job.rs`** | `create_process_job`、`terminate_process_job`、`close_process_job`、`is_process_alive` | Windows `CreateJobObjectW` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `AssignProcessToJobObject`，安全句柄注册表返回不透明 `jobId`，主进程崩溃时操作系统内核保证清理全部子进程树无僵尸 CLI |
| **`src/credentials.rs`** | `encrypt_secret`、`decrypt_secret` | Windows DPAPI `CryptProtectData` / `CryptUnprotectData`（`CRYPTPROTECT_UI_FORBIDDEN`）输出 Base64 密文；macOS 对接 Keychain |
| **`src/system_net.rs`** | `get_system_proxy`、`get_trusted_root_cas` | Windows 读取 `HKCU\...\Internet Settings`（`ProxyEnable`/`ProxyServer`/`ProxyOverride`/`AutoConfigURL`）并通过 CryptoAPI `CertOpenSystemStoreW("ROOT")` 导出受信任根 CA PEM 列表供同步至 Micro-VM |
| **`src/lib.rs`** | `native_info` + 全部导出 | 返回版本、平台、架构与原生能力探测位；远期 Phase 3 按需增加 `app_scoped`（WGC + D3D11 + UIA） |

---

### 4.3 Go 系统服务群（`services/go.work`）

#### 1) `services/pkg/vmproto`（Host ↔ Guest 共享传输协议）
- **帧格式**：`4-byte Big-Endian uint32 length + UTF-8 JSON-RPC 2.0 payload`（严格校验最大帧长与格式，杜绝半包/粘包与畸形帧注入）。
- **统一方法集**：`configure`、`startVM`、`stopVM`、`isRunning`、`isGuestConnected`、`getHostMemory`、`mountPath`（`mode: "ro"|"rw"|"rwd"|"off"`）、`spawn`、`writeStdin`、`kill`、`isProcessRunning`、`forwardPort`、`refreshProxy`、`installCACerts`、`syncTime`。
- **异步事件流**：`stdout`、`stderr`、`exit`、`fs_delete_blocked`、`vm_state_changed`。
- Windows Named Pipe 客户端（Electron `vmClient`）、`cowork-svc`、macOS `navis-vm-darwin` 与 Linux `guestd` 全链路共享同一协议契约。

#### 2) `services/cowork-svc`（Windows Hyper-V Micro-VM 守护服务）
- **服务形态与通道安全**：
  - 支持 Windows LocalSystem 服务（`NavisCoworkService`，由 MSIX `packagedServices` 或 NSIS 安装注册，日常使用免 UAC）及 `--console` 本地开发模式；
  - 通过 `github.com/Microsoft/go-winio` 监听 `\\.\pipe\navis-cowork-svc`，每次接入执行对端进程认证（`GetClientTokenFromConn` 获取调用方 PID、镜像路径与 User Token），结合 `idleSessionChecker` 在客户端断开空闲后自动优雅停机回收宿主机内存。
- **Windows HCS v2 虚拟化与 Plan9 目录安全**：
  - 直接封装 `vmcompute.dll` HCS v2 系统调用（`HcsCreateComputeSystem` / `HcsStartComputeSystem` / `HcsShutdownComputeSystem` / `HcsTerminateComputeSystem` / `HcsModifyComputeSystem` / `HcsCloseComputeSystem`），构造 Direct Kernel Boot JSON 文档装配 4 盘结构与动态内存/CPU；
  - 动态 `AddPlan9Share` 前强制执行 **`ValidateWritePathAsUser`**（防止低权限调用方借 LocalSystem 越权挂载他人目录）与 **`systemDriveGate`**（硬拦截 `C:\` 根目录、`C:\Windows`、`Program Files` 等高危系统路径）。
- **用户态网络栈与零配置企业代理穿透**：
  - 通过 `HVSocketListener`（`VsockPortToServiceGUID`）嵌入 **`github.com/containers/gvisor-tap-vsock`** 用户态 TCP/IP、DNS/DHCP 协议栈，建立 `192.168.127.0/24` 虚拟子网（VM IP `192.168.127.2`，**虚拟宿主机网关 `192.168.127.254` / `host.navis.internal`**）；
  - 无需配置 Hyper-V 外部虚拟交换机、兼容企业 VPN 与 HTTP/PAC 代理，并支持向 VM 下发 `installCACerts` 同步企业根证书；提供 `ForwardToVM` 与可选 `allowedDomains` 出网域名白名单；
  - `diagnostics` / `status` RPC 实时回报 Hyper-V (`vmcompute`) 就绪度、镜像包完整性与可操作错误码。

#### 3) `services/guestd` 与 `services/fsguard`（Linux VM 内部守护与 FUSE 权限层）
- 两者均以 `CGO_ENABLED=0 GOOS=linux GOARCH=amd64/arm64` 编译为静态二进制，打入随应用更新的 `navis-bin` 盘。
- **`navis-guestd`**：监听 `AF_VSOCK` Port `5000`（支持 `--listen-tcp` 跨平台单元测试），执行 `vmproto` 控制命令（挂载目录、同步时间/CA 证书、拉起与管理 VM 内 `claude`/`codex` 进程）并实时回传 `stdout`/`stderr`/`exit` 事件。
- **`navis-fsguard`**：基于 `github.com/hanwen/go-fuse/v2` 将 Plan9/VirtioFS 原始挂载点（`/run/navis/raw-mnt/<id>`）透明封装至 `/sessions/<id>/mnt/<alias>`，在内核 VFS 路径上硬编码执行权限策略：
  - `ro`：拒绝一切写/创建/改名/删除（返回 `EROFS`）；
  - `rw`（**Cowork 默认模式**）：允许读/创建/追加与写新文件，**硬拦截 `Unlink` / `Rmdir` / 覆盖删除类 `Rename` 并返回 `EACCES`**，同时通过 `navis-guestd` 上报 `fs_delete_blocked` 事件唤醒前端删文件提权审批卡；
  - `rwd`：用户批准后热切换模式放行删除，无需重启 VM 或会话；
  - `hidefs`：基于 glob 规则隐藏敏感文件（`.env`、`*.pem`、`id_rsa`、`.git` 等），防止 Agent 意外读取宿主机工作目录内的私密凭据。

#### 4) `services/ops-daemon`（Electron 托管 Go AI & 运维 Sidecar）
- **生命周期与鉴权**：由 Electron Main 拉起（`--addr=127.0.0.1:0`、`--gateway-addr=` 可选虚拟网关监听、`--data-dir=`、`--token=`），启动后向 stdout 输出单行 JSON 握手 `{"addr":"...","token":"..."}`；所有 `/api/*`、`/ws`、`/mcp` 端点强制校验 Bearer Token 与 Origin。
- **内嵌多协议 LLM 网关（`internal/gateway`）**：
  - 评估了 `github.com/maximhq/bifrost/core`（`v1.15.2`–`v1.20.0` 在 `go.mod` 中声明了 `go 1.27.3`/`go 1.27.4`，高于本工作区 Go `1.26.0` 工具链，且引入 `bytedance/sonic` 与多云 SDK 依赖树）；因此 `services/ops-daemon/internal/gateway` 当前提供完全同接口、零 CGo 的纯 Go 生产级多协议网关实现（原生 Anthropic `/v1/messages` 零损耗直通 + OpenAI `/v1/responses` 与 `/v1/chat/completions` 双向 JSON/SSE 协议垫片含 `tool_use`/`tool_calls` + 自动 Fallback 链 + 用量与费用归因），后续工具链升级至 Go 1.27+ 后可平滑对接或替换；
  - 为每个会话签发独立 256-bit 短效 Lease Token（`/proxy/<profileId>/...`），收到请求后仅在宿主机内存中替换真实上游 API Key 转发，会话结束立即吊销。
- **内置本地 MCP Server（`internal/mcp`）**：
  - 基于 `github.com/modelcontextprotocol/go-sdk` 暴露 Streamable HTTP 端点 `/mcp`（校验 Bearer Token + `X-Navis-Session-Id`）；
  - Phase 0-AI 注册 Cowork 工作区工具（`navis_workspace_info`、`navis_list_outputs`、`navis_read_context`）及示例运维工具（`ops_cluster_health` ReadOnly、`ops_apply_manifest` Mutating）以端到端验证 HITL 审批闭环；Phase 1-Ops 合入真实 K8s/Helm/SSH/SFTP 全套工具。
- **HITL 安全护栏、SQLite 审计与 Cron 调度（`internal/policy` / `internal/store` / `internal/scheduler`）**：
  - 工具风险硬分级为 `ReadOnly` / `LowRisk` / `Mutating` / `Destructive`；所有 `Mutating`/`Destructive` 调用在 `ApprovalGate` 阻塞挂起，经 `/ws` 推送 `approval.requested` 事件，等待前端调用 `POST /api/approvals/:id/decide`（`allow`/`deny`）或超时拒绝；
  - 纯 Go `modernc.org/sqlite`（WAL 模式，免 CGo）持久化 `model_profiles`、`sessions`、`messages`、`approvals`、`audit_logs`、`token_usage`、`schedules`；
  - 内置轻量 Cron 调度器持久化定时只读巡检任务，到期推送 `schedule.fired` 事件交由 Electron 启动只读 Cowork 会话（后端硬拒绝任何变更类工具调用）。

---

### 4.4 macOS Swift 虚拟化桥接（`packages/navis-swift`）

- 对标 `@ant/claude-swift`，以独立 Swift Package 编译轻量伴生进程 `navis-vm-darwin`（随 `.app` 签名携带 `com.apple.security.virtualization` entitlement，**无需 root 守护服务或 UAC 提权**）。
- 使用 Apple 原生 **`Virtualization.framework`**：
  - `VZVirtualMachine` + `VZLinuxBootLoader`（引导同一份 `vmlinux` + `initrd-micro`）；
  - 3 块 `VZVirtioBlockDeviceConfiguration`（`rootfs.img`、`navis-bin.arm64.img`、`sessiondata.img`）；
  - `VZVirtioFileSystemDeviceConfiguration`（VirtioFS 替代 Windows Plan9）；
  - `VZVirtioSocketDeviceConfiguration`（vsock 连接 `navis-guestd` 与 `gvisor-tap-vsock`）。
- 宿主机 Electron Main 通过 Unix Domain Socket 调用 `navis-vm-darwin`，复用完全一致的 `vmproto` JSON-RPC 帧协议，规避 Go/Node 侧 CGo 混编 Swift 的维护成本。

---

### 4.5 4 盘 Linux Micro-VM 拓扑与开源镜像流水线

#### 1) 4 盘解耦拓扑（双端共享）

| 逻辑卷 / 引导件 | Windows 形态 (HCS SCSI) | macOS 形态 (VirtioBlock) | 读写属性与更新策略 |
| :--- | :--- | :--- | :--- |
| **引导内核** | `vmlinux` + `initrd-micro` | 同右（arm64/x64） | Direct Kernel Boot，实现冷启动 < 5 秒 |
| **LUN 0：基础根文件系统** | `rootfs.vhdx` | `rootfs.img` | **只读**；基于 Debian bookworm-slim 开源构建（Bash、Git、Python3+文档库、Node 22、jq、rg、fd、fuse3、e2fsprogs、可选 LibreOffice/Poppler）；按需下载 + SHA-256 校验 + bsdiff/zstd 增量更新 |
| **LUN 1：Navis Guest 工具盘** | `navis-bin.x64.vhdx` | `navis-bin.arm64.img` | **只读**；随 Navis 应用打包分发，含 `/usr/local/bin/navis-guestd`、`/usr/local/bin/navis-fsguard`、`/opt/navis/cli-wrapper`，随应用发版即刻热更新，无需重下大 `rootfs` |
| **LUN 2：会话持久化数据盘** | `sessiondata.vhdx` | `sessiondata.img` | **可写 ext4**（卷标 `navis-session`），挂载于 `/sessions` 与 `/var/lib/navis`，支持启动 `e2fsck`、动态扩容与空闲回收 |

#### 2) 开源构建与合规边界（`build/vm-image/`）
- `.github/workflows/build-vm-image.yml` 驱动 `Dockerfile.rootfs`、`scripts/build-rootfs.sh`、`scripts/build-navis-bin.sh`、`scripts/create-session-disk.sh` 与 `scripts/build-manifest.mjs` 自动产出 `x64` / `arm64` 镜像及 `vm-bundle-manifest.json`（含版本号、架构、原始/压缩体积、SHA-256 与增量补丁清单）。
- **严格版权红线**：绝不拷贝、逆向提取或再分发 Anthropic 的 `rootfs.img` / `smol-bin.x64.vhdx`；`claude` Linux 运行时在首次启用 VM 时由宿主机从 Anthropic 官方渠道独立下载并校验 `.verified`，以只读方式挂载进 VM。
- **无虚拟化兜底**：当 `navis-cowork-svc` / Hyper-V 或 `Virtualization.framework` 不可用时，前端引导用户阅读风险提示并显式签署 **`LocalExecConsent`** 后降级至本机 `cliSpawnHostWorker` + Rust `safe_fs` + Job Object 执行。

---

### 4.6 三轨统一模型与订阅架构

在前端统一抽象为 **Model Account / Profile**，底层透明分流，兼顾官方订阅权益、国产 Coding Plan、企业私有模型与零封号合规底线：

| 轨道 | 适用场景 | 底层机制 | 合规与安全保障 |
| :--- | :--- | :--- | :--- |
| **轨道一：官方原生订阅直连** (`subscription`) | **Claude Pro / Max / Ultra** 订阅；**ChatGPT Plus / Pro / Team / Enterprise** 订阅 | 1. Claude 订阅：拉起官方未修改 `claude` CLI 并走原生 `/login` OAuth（仅探测登录态与元数据，不拦截篡改头）<br>2. OpenAI 订阅：拉起官方 `codex app-server` 并走官方 Sign in with ChatGPT OAuth | **100% 遵循厂商 ToS，零封号风险**；**严禁抓取或反代 `claude.ai` 消费级 OAuth Token** |
| **轨道二：内置 Go `Bifrost` 网关** (`api-key` / `coding-plan`) | Anthropic API（含 Max 月度 API Credits）、OpenAI API、**DeepSeek、Kimi (Moonshot)、智谱 GLM / Z.ai Coding Plan、Qwen、MiniMax、OpenRouter、Bedrock/Vertex、Ollama / vLLM** | 嵌入 `services/ops-daemon`，同时监听 `127.0.0.1` 与 VM 虚拟宿主机网关 `192.168.127.254:18080`；原生支持 Anthropic `/v1/messages` 与 OpenAI `/v1/responses` 直通，并对纯 `/v1/chat/completions` 上游自动启用双向 SSE 垫片 | 真实 API Key 仅经 Rust DPAPI/Keychain 加密落盘；每次会话签发一次性 256-bit Lease Token，**零真实密钥进子进程或 VM**；不修改本机 `~/.claude` / `~/.codex` 全局配置；统一 SQLite Token 与 CNY/USD 费用账本与 429 自动 Fallback |
| **轨道三：外部兼容网关插槽** (`external-gateway`) | 用户自建或团队已部署的 **CLIProxyAPI、LiteLLM、New API、One API、CC Switch** | Profile 配置 `Base URL + Virtual Key + Protocol (Anthropic / OpenAI)`，通过同一 Lease 隔离机制接入 | 满足高级用户扩展需求，同时将任何第三方聚合/反代工具的运维与合规责任清晰隔离在 Navis 发行版主干之外 |

#### 内置模型厂商预设矩阵（轨道二 Bifrost 预设）

| 厂商预设 | 推荐默认 Harness | 原生 Anthropic 端点（直通 Claude Code） | OpenAI / Responses 端点（对接 Codex） | 路由模式 |
| :--- | :--- | :--- | :--- | :--- |
| **Anthropic API（含 Max Credits）** | Claude Code | `https://api.anthropic.com` | — | 原生直通 |
| **OpenAI API** | OpenAI Codex | — | `https://api.openai.com/v1` | 原生直通 |
| **DeepSeek** | Claude Code / Codex | `https://api.deepseek.com/anthropic` | `https://api.deepseek.com/v1`（Responses 原生） | 双端原生直通 |
| **Kimi (Moonshot)** | Claude Code | `https://api.moonshot.cn/anthropic` | `https://api.moonshot.cn/v1` | Claude 直通 / Codex 按需垫片 |
| **智谱 GLM / Z.ai Coding Plan** | Claude Code | `https://open.bigmodel.cn/api/anthropic` | `https://open.bigmodel.cn/api/paas/v4` | Claude 直通 / Codex 按需垫片 |
| **Qwen / MiniMax / OpenRouter / Ollama / vLLM** | 用户自选 | 自定义 Base URL | 自定义 Base URL（自动探测或启用 Chat 垫片） | 直通或双向 SSE 垫片 |

---

### 4.7 Cowork 双向 Control Protocol、会话工作区、HITL 审批与 Skills

1. **Claude Code 双向 Control Protocol（主协议）**
   - 在 VM 内（经 `navis-guestd`）或本机降级（经 `cliSpawnHostWorker`）以常驻多轮进程启动 `claude`：
     ```text
     --input-format stream-json --output-format stream-json --verbose
     --await-initialize --include-partial-messages --include-hook-events
     --replay-user-messages --permission-prompt-tool=stdio
     ```
   - 全双工控制帧闭环：
     - **Host → CLI**：`initialize`（注入 MCP Server、`.skill` 上下文与 Hooks）、`interrupt`、`set_model`、`set_permission_mode`（`ask` / `auto-edit` / `plan`）、`stop_task`，以及 `--session-id` / `--resume` 断点续聊；
     - **CLI → Host**：`can_use_tool`（汇入统一前端 HITL 审批卡）、`request_user_dialog` / `elicitation`（渲染交互式多选追问卡）、子代理后台任务事件（`task_started` / `task_progress` / `task_notification`）。
   - **Codex 协同**：复用 `codex app-server` JSON-RPC 协议并映射到同一套前端事件模型、审批队列与会话工作区。
2. **标准化 Session Workspace 与路径双向翻译**
   - 每个 Cowork 会话拥有隔离目录 `/sessions/<sessionId>/`：
     - `uploads/`：用户拖入对话的日志、YAML、抓包、表格等只读输入素材；
     - `outputs/`：Agent 产出的报告（`.docx`/`.xlsx`/`.pdf`/`.md`）、修复脚本与 Diff，实时映射到前端右侧产出物抽屉并通过 `navis-file://` 安全预览或一键导出宿主机；
     - `mnt/<folder-alias>/`：用户授权挂载的宿主机目录（受 `ro` / `rw 禁删` / `rwd` 与 `hidefs` 约束）；
     - `scratchpad/`：Agent 临时演算区。
   - `coworkManager` 维护双向路径映射表（`mapVMPathToHostPath` / `mapHostPathToVMPath`），将 VM 路径与宿主机真实路径无损互转。
3. **内置 `.skill` 生态（`skills/`）**
   - 通过 `skills/manifest.json`（与 `skills/validate-skills.mjs` 校验器）管理 4 套开箱即用技能包：`cowork-workspace`、`ops-report-docx-xlsx`、`k8s-incident-triage`、`linux-host-forensics`，会话初始化时按用户勾选注入提示与引用资料。
4. **双层统一 HITL 审批流**
   ```text
   VM/Local Agent 请求操作
     ├─ 内置高危工具 (Bash/Write/Delete) ──► control_request(can_use_tool) ──┐
     ├─ rw 目录删文件被 fsguard 拦截    ──► fs_delete_blocked (rw→rwd 提权) ──┼──► 前端统一 HITL 审批卡
     └─ MCP 变更工具 (K8s/SSH/Helm)     ──► ops-daemon ApprovalGate (Diff)   ──┘        │
                                                                                用户批准/拒绝
                                                                                        ▼
                                                                           执行或硬拦截 + SQLite 审计日志
   ```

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

- **Electron & 前端侧**：`Electron` + `@electron/fuses` + `electron-vite` (Vite/Rolldown) + `electron-builder`、`React 19` + `TypeScript 5` + `Tailwind CSS v4` + `lucide-react` + `Zustand` + `Zod` + `Vitest`（Phase 1-Ops 合入 `dockview`、`@xterm/xterm` WebGL 池、`monaco-editor`、`@tanstack/react-virtual`）。
- **Rust 侧（`packages/navis-native`）**：`napi` + `napi-derive`、`windows` crate（File/JobObject/DPAPI/WinINet/CryptoAPI）。
- **Go 侧（`services/`，以零 CGo 为第一原则）**：零 CGo 纯 Go 多协议 LLM 网关（Bifrost 同接口实现；因 `github.com/maximhq/bifrost/core@v1.15+` 声明 `go 1.27`，当前以零外部依赖纯 Go 实现覆盖原生直通、双向 SSE 转换、Fallback 与 Lease Token）、`github.com/modelcontextprotocol/go-sdk`（MCP Server）、`modernc.org/sqlite`（纯 Go SQLite WAL）、`github.com/coder/websocket`、`github.com/Microsoft/go-winio`（Windows Named Pipe）、`github.com/containers/gvisor-tap-vsock`（用户态网络栈）、`github.com/hanwen/go-fuse/v2`（Linux FUSE）；Phase 1-Ops 合入 `k8s.io/client-go`、`helm.sh/helm/v4`、`sigs.k8s.io/kustomize/api`、`golang.org/x/crypto/ssh`、`github.com/pkg/sftp/v2`。
- **Swift 侧（`packages/navis-swift`）**：Apple `Virtualization.framework`（Swift Package Manager，macOS 13+）。

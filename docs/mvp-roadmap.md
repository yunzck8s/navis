# Navis MVP 分阶段路线图（v2 · AI-First）

> **执行策略（AI-First）**：在 Phase 0 Wails PoC（#1–#7）完成基础能力验证并拍板升级为 **Electron + Claude Cowork 全栈架构**（详见 [ADR-0001](adr/0001-electron-cowork-stack.md)）后，优先交付 **Phase 0-AI：完整的 Navis Cowork AI 引擎与 Micro-VM 沙箱**，让用户第一时间上手实测 AI 工作流、三轨模型/订阅切换、双向审批与目录护栏；待 AI 核心体验验收稳定后，再推进 **Phase 1-Ops（K8s 多集群 & Linux SSH/SFTP 运维工作台）** 与 **Phase 2（macOS 真机闭环与企业分发）**。

---

## 0. 明确不做项（Non-Goals 与合规红线）

为守住合规底线并防止首版范围蔓延，明确不做以下内容：

- ❌ **绝不抓取、劫持或反代 Anthropic 消费级 OAuth 凭据**：官方订阅模式仅运行未修改的官方 `claude` CLI（原生 `/login`）与官方 `codex app-server`（Sign in with ChatGPT），杜绝违反厂商 ToS 与封号风险。
- ❌ **绝不拷贝或再分发 Anthropic 私有 VM 镜像与二进制**：所有 Linux 4 盘镜像必须由 `build/vm-image/` 开源 CI 流水线从上游可复现构建，`claude` 运行时由宿主机按需从 Anthropic 官方发布源下载并做 `.verified` 校验。
- ❌ **不自研底层 LLM Agent 编排循环**：直接托管官方 Claude Code 双向 `stream-json` Control Protocol 与 OpenAI Codex `app-server`，聚焦沙箱、安全护栏、多模型路由与云原生运维工作流。
- ❌ **不在 Phase 0-AI 阶段过早堆砌 K8s/SSH 运维 UI**：侧边栏保留 `K8s & SSH · Coming Next` 入口与后端 `ops-daemon` 示例 MCP 工具验证 HITL 闭环，完整运维视图推迟至 Phase 1-Ops。
- ❌ **不做多端云同步账号体系、重型独立监控系统（Prometheus/Grafana 替代品）或集群装机部署器**（本地优先 + SQLite + DPAPI/Keychain）。
- ❌ **暂不提供 Linux 桌面端发行包**：聚焦 Windows 10/11（主力）与 macOS（Apple Silicon / Intel）做到极致体验。

---

## 1. Phase 0-PoC：早期技术风险验证基线（已完成归档）

> **历史结论**：#1–#7 在 Wails v3 骨架上完成了 Windows 11 原生 Mica 毛玻璃、本地鉴权 WebSocket 数据面、20 标签 `xterm.js` WebGL 池化 + Monaco 同屏压测（5 万行推送 97–161 ms @ 56–62 fps，0 context loss）、以及最小 MCP Server + Claude Code / Codex / `llmproxy` 闭环验证。  
> 在 #8 评审节点，为彻底消除 macOS `WKWebView` 合成器/IME 不确定性、直接复用 Claude Desktop + Cowork 经大规模生产验证的多语言沙箱与安全模型，正式拍板切换至 **v2 全栈架构** 并调整交付顺序为 **AI-First**（见 [ADR-0001](adr/0001-electron-cowork-stack.md)）。Phase 0 已验证的前端 WebGL 池化策略、WebSocket 帧设计与 MCP/Harness 经验直接沉淀进 v2 服务与后续 Phase 1-Ops。

---

## 2. Phase 0-AI：Navis Cowork AI 引擎全栈闭环（当前首要里程碑）

> **目标**：打造开箱即可上手试用的 **Navis Cowork AI 桌面引擎**——涵盖硬核安全 Electron 壳、Rust 原生护栏、Go 三轨模型/MCP/审计服务、双向 Cowork Control Protocol、高质感 Cowork 桌面 UI、Windows Hyper-V Micro-VM 沙箱、开源 4 盘 VM 镜像构建流水线与内置 `.skill` 技能包。

### 核心交付范围

1. **Electron + Vite/Rolldown + React 19 Cowork 桌面壳（`apps/desktop` + `packages/ipc-contract`）**
   - 硬核安全 Fuses（`@electron/fuses` 全锁 6 项生产安全熔丝）+ 零延迟首屏骨架屏 + Win11 Mica / macOS Vibrancy 无边框窗体；
   - 渲染视图强制 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webviewTag: false`、`disableDialogs: true`，Preload 严格校验 origin/top-frame，暴露基于 Zod 的 8 大强类型 EIPC 命名空间（`navis.window` / `navis.cowork` / `navis.approval` / `navis.models` / `navis.vm` / `navis.skills` / `navis.mcp` / `navis.schedules`）；
   - 自定义 `navis-file://` 安全预览协议（严格限制在会话 `outputs/` 路径内）；
   - 专用 Utility Process 隔离池：`cliSpawnHostWorker`（双向 `stream-json` + `codex app-server` + `stdout-ack` 背压 + Job Object）、`mcpRuntimeWorker`、`transcriptSearchWorker`、`stallSamplerWorker`；
   - `electron-builder.yml` + `AppxManifest.template.xml`（MSIX/NSIS + macOS DMG 打包配置，解包 `*.node` 并随包附带 Go 服务二进制）。
2. **Rust `napi-rs` 进程内原生插件层（`packages/navis-native`）**
   - `safe_fs`：Windows 句柄级（`FILE_FLAG_OPEN_REPARSE_POINT` + `GetFinalPathNameByHandleW`）与 Unix `O_NOFOLLOW` 路径 containment，阻断 `..` 穿越与符号链接逃逸；
   - `process_job`：Windows `CreateJobObjectW` (`KILL_ON_JOB_CLOSE`) 进程树托管，主进程异常退出零僵尸 CLI；
   - `credentials`：Windows DPAPI (`CryptProtectData`/`CryptUnprotectData`) 与 macOS Keychain 密钥加密；
   - `system_net`：Windows WinINet/PAC 代理读取与 `ROOT` 系统根证书 PEM 导出。
3. **Go AI 核心 Sidecar 与三轨模型/订阅层（`services/ops-daemon`）**
   - **三轨统一模型路由（`internal/gateway`）**：
     - 轨道一（官方订阅）：检测并直连官方 `claude` CLI `/login` 与官方 `codex app-server` ChatGPT OAuth（零凭据抓取）；
     - 轨道二（内置 Go **Bifrost** 网关，或纯 Go 同接口兼容多协议网关）：覆盖 Anthropic API（含 Max 月度 API Credits）、OpenAI API、DeepSeek、Kimi、智谱 GLM / Z.ai Coding Plan、Qwen、MiniMax、OpenRouter、Ollama/vLLM；支持原生直通与 Responses/Messages/Chat 双向 SSE 转换、429 Fallback、一次性 256-bit Lease Token 与 SQLite Token/费用账本；
     - 轨道三（外部兼容网关插槽）：支持自定义 URL + Virtual Key 对接用户自建 CLIProxyAPI / LiteLLM / New API / CC Switch。
   - **内置本地 MCP Server + HITL Policy + SQLite 审计 + Cron 调度**：
     - 基于 `modelcontextprotocol/go-sdk` 暴露 Bearer 鉴权 `/mcp` 端点，注册 Cowork 工作区工具与示例只读/变更运维工具（`ops_cluster_health` / `ops_apply_manifest`）验证审批闭环；
     - 阻塞式 `ApprovalGate` 将所有 `Mutating`/`Destructive` 工具调用挂起并推送至前端审批，全部操作写入纯 Go SQLite WAL 审计表；
     - Cron 调度器持久化只读定时任务并推送 `schedule.fired` 事件。
4. **Windows Hyper-V Micro-VM 沙箱与 Guest 控制面（`services/pkg/vmproto`、`services/cowork-svc`、`services/guestd`、`services/fsguard`）**
   - Host ↔ Guest 共享 4-byte Big-Endian Length + JSON-RPC 2.0 帧协议（`vmproto`）；
   - `navis-cowork-svc`：Windows LocalSystem 服务 + `--console` 开发模式，`go-winio` Named Pipe 客户端 PID/镜像/Token 校验、`idleSessionChecker`、HCS v2 `vmcompute.dll` 4 盘装配、`AddPlan9Share` + `ValidateWritePathAsUser` + `systemDriveGate`（拦截系统盘根与 `Windows` 目录）、`HVSocketListener` + `gvisor-tap-vsock` 虚拟网关 `192.168.127.254` + 代理/CA 证书同步 + 实时诊断接口；
   - `navis-guestd`（Linux 静态编译）监听 `AF_VSOCK` Port 5000 托管 VM 内进程并流式回传 `stdout`/`stderr`/`exit`；
   - `navis-fsguard`（Linux FUSE `hanwen/go-fuse/v2`）强制执行 `ro`、`rw（可写禁删，返回 EACCES 并上报 fs_delete_blocked）`、`rwd` 热切换与 `hidefs` 敏感文件过滤；
   - 无硬件虚拟化或服务未就绪时，经显式 **`LocalExecConsent`** 确认安全降级至本机隔离工作区。
5. **开源 4 盘 Linux VM 镜像 CI 流水线、内置 Skills 与 macOS Swift 桥接（`build/vm-image/`、`skills/`、`packages/navis-swift/`）**
   - `Dockerfile.rootfs` + `build-rootfs.sh` + `build-navis-bin.sh` + `create-session-disk.sh` + `build-manifest.mjs` + `.github/workflows/build-vm-image.yml` 完整自动化生成 `x64`/`arm64` 镜像与校验清单；
   - 内置 4 套开箱即用 `.skill` 包（`cowork-workspace`、`ops-report-docx-xlsx`、`k8s-incident-triage`、`linux-host-forensics`）及 `skills/manifest.json` + 校验器；
   - `packages/navis-swift` 实现 macOS `Virtualization.framework` (`navis-vm-darwin`) 桥接包，对齐同一 `vmproto` 协议。
6. **高质感 Cowork 桌面交互界面（`apps/desktop/src/renderer`）**
   - 左侧栏（新建会话、全文检索、会话运行/待审批状态徽章、三轨模型快选、VM/Local 沙箱模式指示、`Cowork / Models & Auth / VM Sandbox / Skills & MCP / Schedules` 导航与 `K8s & SSH · Coming Next` 占位）；
   - 中央工作区（快速起步卡片、流式思维链折叠、Markdown/代码块复制、可展开工具调用卡、子代理任务树、内联 **HITL 审批卡** 含 `Approve Once / Allow Session / Deny / Upgrade RWD`、内联 **交互追问卡** `request_user_dialog`、文件拖拽上传 `uploads/` 与 `Ask / Auto-Edit / Plan` 权限切换）；
   - 右侧抽屉（宿主机授权目录及 `RO / RW(No Delete) / RWD` 切换、`outputs/` 产出物实时预览与导出、活跃 Skills & MCP 开关）；
   - 独立管理视图：三轨模型与订阅中心（含实测连接与用量账本）、VM 沙箱诊断台、Skills & MCP 管理、定时巡检任务页。

### Phase 0-AI 验收门禁（用户上手试跑标准）

- [ ] **Rust 原生层通过**：`packages/navis-native` `cargo test` 与 `node test/smoke.mjs` 在 Node 24 下全绿，验证符号链接逃逸被拒绝、真实子进程绑定 Windows Job Object 可干净强杀、DPAPI 加解密往返一致、WinINet 代理读取与根 CA 导出正常。
- [ ] **Go 服务群全绿**：`services/` 全部模块 `go test ./...` 通过，`ops-daemon` 与 `cowork-svc` 在 Windows 编译通过，`guestd` 与 `fsguard` 通过 `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build` 交叉编译。
- [ ] **镜像与技能校验通过**：`node skills/validate-skills.mjs` 与 `node build/vm-image/scripts/build-manifest.mjs --self-test` 全绿，`.github/workflows/build-vm-image.yml` 语法有效。
- [ ] **Electron 应用构建与测试通过**：`npm run typecheck`、`npm test`、`npm run build` 全部通过；硬核安全 Fuses 配置、`sandbox: true`、`webviewTag: false` 与 `navis-file://` 路径 containment 校验无缺口。
- [ ] **安全红线验证**：零真实 API Key / 宿主机凭据进入子进程环境或 VM；`systemDriveGate` 拦截 `C:\` 与 `C:\Windows`；`fsguard` 在 `rw` 模式下硬拦截删除返回 `EACCES`；绝无 Anthropic 消费级 OAuth 抓取/反代代码。
- [ ] **真实用户体验闭环**：用户在 Windows 本地启动 Navis Desktop，实测三轨任一模型/订阅配置发起多轮 Cowork 对话，触发 `can_use_tool` / MCP `Mutating` 审批卡与 `request_user_dialog` 追问卡，上传文件到 `uploads/` 并在 `outputs/` 预览导出生成产物（Hyper-V 就绪时走 Micro-VM，未装镜像时走 `LocalExecConsent` 本机模式）。

---

## 3. Phase 1-Ops：Core Ops 工作台（K8s 多集群 + Linux SSH/SFTP）

> **启动前置**：Phase 0-AI 交付并完成用户首轮体验与反馈收敛后启动。  
> **目标**：将 Navis 升级为日常可彻底替代 Lens + Xshell/FinalShell 且深度融合 Cowork AI 的云原生运维工作台。

### 核心功能范围

1. **现代化运维工作台底座**
   - 解锁侧边栏 `K8s & SSH` 模块，引入 **Dockview 自由分屏** 与 **全局 `Ctrl/Cmd+K` 命令面板**，支持毫秒级模糊搜索直达任意集群 Pod、Linux 主机或 Cowork 会话。
   - 引入 Phase 0-PoC 已验证的 **`xterm.js` WebGL 可见态池化**（严控上下文上限防黑屏）与 **Monaco Editor**（YAML 编辑 + SSA Dry-Run Diff）。
2. **Kubernetes 多集群引擎（`services/ops-daemon/internal/k8s`）**
   - 零配置自动发现 `~/.kube/config` 与 `KUBECONFIG` 多文件合并（支持分组收藏、生产集群红标、EKS/GKE/AKS/OIDC exec 鉴权）；
   - `SharedInformerFactory` + 虚拟滚动资源表（Namespaces、Pods、Deployments、StatefulSets、Services、Ingresses、ConfigMaps/Secrets、Nodes、Events）；
   - 高频动作：实时 `Logs`（多容器切换与追踪）、交互式 `Pod Exec` 终端、`Port-Forward`、Monaco YAML 编辑（Server-Side Apply Dry-Run Diff）、`Helm v4` Releases/Values/Revision 视图。
3. **Linux 主机与 SFTP 运维引擎（`services/ops-daemon/internal/ssh`）**
   - 自动解析 `~/.ssh/config`（支持 `ProxyJump` 多级跳板与 `Include`），接入 Windows `openssh-ssh-agent`（`go-winio`）与 macOS `SSH_AUTH_SOCK`，手动主机凭据加密存入系统密钥库；
   - 高性能分屏 SSH 终端（经 `ops-daemon` 本地鉴权二进制 WebSocket 帧传输）；
   - 双栏图形 SFTP 面板（目录树、拖拽上传下载进度、远程配置文件用 Monaco 直接编辑回传）。
4. **K8s / SSH 真实 MCP 工具集与「一键 AI 诊断」**
   - 将全量只读/变更 K8s、Helm、SSH、SFTP 工具注册进 `ops-daemon` 内置 MCP Server，接入既有 `ApprovalGate`（变更类自动出 Monaco YAML Diff 或待执行 Shell 审批卡）与 SQLite 审计日志；
   - 自动同步当前激活的 Cluster / Namespace / Pod / Host 至 Cowork 会话上下文；支持在异常 Pod 行或终端选中报错处一键点「AI 诊断」。
5. **仓库收敛清理**
   - 完成所有参考代码迁移后，移除 Phase 0 Wails PoC 历史目录（根目录旧 `main.go`、`Taskfile.yml`、`internal/`、`frontend/`）。

### Phase 1-Ops 验收标准

- [ ] 首次启动 3 秒内自动加载本地 kubeconfig 与 SSH config，同时挂载 5+ 集群（2,000+ Pods）与 10+ 活跃 SSH 会话流畅不卡顿，20 终端标签切回无黑屏。
- [ ] 端到端 K8s 故障闭环：制造 `CrashLoopBackOff` Pod，点「AI 诊断」，Cowork Agent 自动调只读 MCP 查 Events/Logs 定位根因，发起修复 YAML 变更触发 Monaco Diff 审批卡，批准后自动恢复 `Running` 并留痕 SQLite 审计表。
- [ ] 端到端 Linux 闭环：经 SSH Agent + ProxyJump 连入目标主机，Agent 只读排查服务异常自动放行，修改配置/重启服务必须审批，拒绝后后端严格拦截。

---

## 4. Phase 2-Mac & Ecosystem：macOS 真机闭环、企业分发与远端执行面

- **macOS `Virtualization.framework` 真机端到端闭环**：在 Apple Silicon / Intel 真机上完整验证 `packages/navis-swift`（冷启动 < 3 秒、VirtioFS + `fsguard` `ro/rw/rwd` 生效、vsock 网络与三轨模型闭环）与 `.app`/`.dmg` 公证签名。
- **Windows MSIX 生产封装与镜像增量更新**：落地签名 MSIX（`AppxManifest.xml` 注册 `NavisCoworkService` 与虚拟化排除白名单）、`services/make-data-folder`，以及 `bundle-manager` 的 SHA-256 校验与 `bsdiff`/`zstd` 增量更新。
- **远端 SSH 执行面与扩展生态**：落地 `services/ssh-helpers`（`navis-ssh-broker` / `proxy` / `askpass`，HMAC-SHA256 管道）实现「VM 沙箱 / 本机 / 远端 SSH」三级执行面统一调度；完善 `.mcpb` 扩展在 `mcpRuntimeWorker` 的隔离托管。
- **定时只读巡检生产化**：验证 Cron 调度器无人值守巡检 K8s 证书/节点/异常 Pod 并自动产出 `.docx`/`.xlsx` 报告到 `outputs/`，且后端强制 `ReadOnly` 拒绝一切变更调用。

---

## 5. Phase 3-Advanced：进阶扩展（按需演进）

- **Rust `app_scoped` 后台桌面操控**：在 `packages/navis-native` 按需开启 WGC + D3D11 / UIA 特性，支持面向运维控制台的受控 GUI 自动化。
- **K8s 实时链路拓扑画布**：引入 `@xyflow/react` 展示 Ingress → Service → Deployment → Pod 实时拓扑与健康热力状态。
- **远端轻量伴生探针（`nsh`）**：按需投放 ~2 MB 静态 Go 二进制到 Linux 主机，提供免配置实时指标与远端命令行反向联动本地 GUI（如 `journalctl -n 50 | nsh ai "排查报错"`）。
- **受控开放本地 MCP 网关**：允许用户一键授权外部 AI 工具（Claude Desktop、Cursor、Antigravity 等）复用 Navis 的多集群/SSH 凭据与 HITL 审批护栏。

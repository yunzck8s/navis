# Navis Cowork AI 引擎全栈落地执行计划（Phase 0-AI · AI-First）

- **创建日期**：2026-12-13
- **核心选型**：`Electron（硬核安全 Fuses + WebContentsView + Typed EIPC + Utility Process 池）` + `Vite / Rolldown + React 19 / TypeScript / Tailwind CSS v4` + `Rust (napi-rs)` + `Go 1.26 服务群（纯 Go 多协议 LLM 网关 + MCP + Policy/SQLite + HCS/Plan9/gvisor-tap-vsock + guestd/fsguard）` + `Swift (macOS Virtualization.framework)`
- **关键约束**：AI-First（先交付完整可试用的 Cowork AI 引擎，K8s & SSH Core Ops UI 顺延至 Phase 1-Ops）；零真实凭据进 Micro-VM；绝不抓取/反代 Anthropic 消费级 OAuth；开源可复现 4 盘 VM 镜像边界（绝不拷贝 Anthropic 私有镜像/二进制）
- **关联文档**：[系统架构 v2](../../docs/architecture.md) | [MVP 路线图 v2](../../docs/mvp-roadmap.md) | [ADR-0001](../../docs/adr/0001-electron-cowork-stack.md)

---

## 阶段一：架构文档、ADR 与任务基线（`docs/`、`tasks/`）
- [x] 更新 `docs/architecture.md` 至 v2 全栈架构（Electron 硬核 Fuses / WebContentsView / Typed EIPC / Worker 池、Rust `napi-rs`、Go 服务群与三轨模型层、macOS Swift VZ、4 盘 Micro-VM 拓扑、Cowork 双向协议与 Skills） → 验证：文档覆盖全部子系统、模块目录、通信拓扑与安全边界，无遗留 Wails 冲突陈述
- [x] 更新 `docs/mvp-roadmap.md` 为 AI-First 分阶段路线图（Phase 0-AI 优先、Phase 1-Ops 顺延、Phase 2-Mac/企业分发、Phase 3-Advanced） → 验证：明确 Non-Goals、合规红线与各阶段可验证验收门禁
- [x] 新增 `docs/adr/0001-electron-cowork-stack.md` 记录技术栈转型、Anthropic OAuth ToS 合规与开源 VM 镜像版权边界 → 验证：覆盖核心决策理由、备选对比与长期安全不变量
- [x] 建立 `tasks/plan/2026-12-13-navis-cowork-ai.md` 并在 `tasks/todo.md`「进行中」顶部登记（保留全部 Phase 0 已完成条目） → 验证：链接可跳转且索引历史条目完好无损

## 阶段二：Rust `napi-rs` 进程内原生安全层（`packages/navis-native/`）
- [x] 实现 `src/safe_fs.rs`（`validate_path_within_root`、`read_safe_file`、`write_safe_file`、`safe_delete_path`），Windows 侧校验重解析点与 `GetFinalPathNameByHandleW`，Unix 侧使用 `O_NOFOLLOW` → 验证：`cargo test` 证明 `..` 路径穿越、符号链接/Junction 逃逸与删除根目录均被拒绝
- [x] 实现 `src/process_job.rs`（Windows `CreateJobObjectW` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `AssignProcessToJobObject` / `terminate_process_job` / `close_process_job` / `is_process_alive`） → 验证：`cargo test` 拉起真实子进程并验证终止 Job 后子进程退出
- [x] 实现 `src/credentials.rs`（Windows DPAPI `CryptProtectData` / `CryptUnprotectData` Base64 加解密）与 `src/system_net.rs`（WinINet 注册表代理读取 + CryptoAPI `ROOT` 证书库 PEM 导出） → 验证：`cargo test` DPAPI 加解密往返一致、系统根 CA 导出 284 份 PEM
- [x] 完成 `src/lib.rs`、`package.json`（`@navis/native`）、`index.js`、`index.d.ts` 与 `scripts/build.mjs` 可复现构建脚本 → 验证：`cargo test`（10/10）全绿且 `node test/smoke.mjs` 在 Node 24 下加载真实 `.node` 验证全部 13 个 N-API 导出

## 阶段三：Go AI 核心服务与 Windows Micro-VM 守护层（`services/`）
- [x] 建立 `services/go.work` 与共享协议包 `services/pkg/vmproto`（4-byte Big-Endian Length + JSON-RPC 2.0 全部方法与事件） → 验证：`go test ./...` 覆盖编解码往返、并发写入与畸形帧拒绝
- [x] 实现 `services/ops-daemon`（Electron Sidecar，stdout JSON 启动握手）：
  - [x] 实现零 CGo 纯 Go 多协议 LLM 网关（因 `github.com/maximhq/bifrost/core@v1.15+` 声明 `go 1.27` 高于本机 `go 1.26.0`，提供同接口生产级纯 Go 实现），支持三轨模型/订阅配置（Track 1 Claude/Codex 官方登录元数据直连零抓取、Track 2 API Key & 国产 Coding Plan 256-bit Lease Token 与双向 SSE 协议互转/Fallback、Track 3 外部兼容网关插槽）
  - [x] 基于 `modelcontextprotocol/go-sdk` 暴露 `/mcp` Streamable HTTP，注册 Cowork 工作区工具与只读/变更示例运维工具
  - [x] 实现 `internal/policy` 阻塞式 `ApprovalGate`、`modernc.org/sqlite` WAL 持久化（配置/会话/审批/审计/用量/定时任务）、Cron 调度器与 `/api/*` + `/ws` 鉴权控制面
  → 验证：`go test ./...` 与实机 `navis-ops-daemon.exe` 联调覆盖模拟 LLM 代理换钥、Lease 吊销、MCP HITL 批准/拒绝、SQLite 用量账本与定时任务同步
- [x] 实现 `services/cowork-svc`（Windows LocalSystem 服务 + `--console` 开发模式）：`go-winio` Named Pipe 客户端 PID/镜像/Token 鉴权、`idleSessionChecker`、HCS v2 `vmcompute.dll` 封装与 4 盘装配、`AddPlan9Share` + `ValidateWritePathAsUser` + `systemDriveGate`、`HVSocketListener` + `gvisor-tap-vsock` 虚拟网关（`192.168.127.254`）与诊断 RPC → 验证：`go test ./...` 与实机 `navis-cowork-svc.exe --console` Named Pipe 联调通过（实时回报 `vmcompute: Running`、`vmms: Running`，拦截 `C:\Windows`）
- [x] 实现 Linux Guest 静态组件 `services/guestd`（`AF_VSOCK` + `--listen-tcp` 测试模式）与 `services/fsguard`（`hanwen/go-fuse/v2` 实现 `ro` / `rw 禁删返回 EACCES 并上报 fs_delete_blocked` / `rwd` / `hidefs`） → 验证：`go test ./...` 策略引擎全绿，且 `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build` 在 Windows 上交叉编译产出静态二进制

## 阶段四：开源 4 盘 Linux VM 镜像流水线、内置 Skills 与 macOS Swift 桥接
- [x] 完成 `build/vm-image/`（`Dockerfile.rootfs` + `/sbin/navis-init` 只读 `/` 兼容、`scripts/build-rootfs.sh`、`scripts/build-navis-bin.sh`、`scripts/create-session-disk.sh`、`scripts/build-manifest.mjs` 含 `--self-test`、`README.md`）与 `.github/workflows/build-vm-image.yml` → 验证：`node build/vm-image/scripts/build-manifest.mjs --self-test` 通过，GitHub Actions YAML 语法合法且零私有二进制依赖
- [x] 完成 `skills/manifest.json`、4 套内置 `.skill` 技能包（`cowork-workspace`、`ops-report-docx-xlsx`、`k8s-incident-triage`、`linux-host-forensics`）与校验脚本 `skills/validate-skills.mjs` → 验证：`node skills/validate-skills.mjs`（4/4）全绿通过
- [x] 完成 `packages/navis-swift/`（`Package.swift`、`main.swift`、`VMController.swift`、`Entitlements.plist`）实现 macOS `Virtualization.framework` + VirtioFS + vsock 桥接并对齐 `vmproto` 协议 → 验证：目录结构、Swift 源码、entitlement 配置与 `vmproto` 方法/帧定义一致（真机编译与端到端留待 Phase 2 macOS 机器）

## 阶段五：Electron + Vite/Rolldown + React 19 Cowork 桌面应用（`package.json`、`packages/ipc-contract/`、`apps/desktop/`）
- [x] 配置根 `package.json` npm workspaces（含 `@navis/ipc-contract`、`@navis/native`、`@navis/desktop`）与 `packages/ipc-contract/`（8 大命名空间 Zod EIPC Schema 与流式事件判别联合类型） → 验证：`npm run typecheck` 与契约单元测试通过
- [x] 落地 `apps/desktop/` 安全桌面壳：`scripts/flip-fuses.mjs`（6 项生产安全熔丝）、`electron-builder.yml`、`AppxManifest.template.xml`、`sandbox: true` / `webviewTag: false` / Mica-Vibrancy 无边框窗体、`navis-file://` 安全预览协议与零裸 `ipcRenderer` Preload → 验证：`fuses:check`、代码审查与实机 Electron 启动确认全部安全不变量达标
- [x] 落地 Utility Process 隔离池（`cliSpawnHostWorker` 完整双向 `stream-json` Control Protocol + `codex app-server` + Job Object、`mcpRuntimeWorker`、`transcriptSearchWorker`、`stallSamplerWorker`）与 Main 服务（`opsDaemonClient`、`vmClient`、`coworkManager` 路径双向翻译、三轨认证环境变量构建与全链路跨层协议对齐） → 验证：Vitest（18/18）覆盖双向控制协议状态机、路径翻译、三轨认证构建与 Electron ↔ Go 跨层线协议对齐
- [x] 落地高质感 React 19 Cowork UI（左侧会话与搜索、中央流式思维链/工具折叠/子代理树/内联 HITL 审批卡与追问卡/拖拽上传与权限模式切换、右侧目录权限与产出物预览抽屉，以及 Models & Auth / VM Sandbox / Skills & MCP / Schedules 独立视图与 `K8s & SSH · Coming Next` 入口） → 验证：`npm run typecheck`、`npm test`、`npm run build`（`electron-vite build`）与实机 Electron 窗口启动截屏全部通过

## 阶段六：全栈集成验收与用户试跑（Phase 0-AI Go/No-Go）
- [x] 合并全部 5 条工作流分支并验证文件边界无冲突、跨层线协议对齐、构建链路一键贯通（Rust `.node` + Go `ops-daemon`/`cowork-svc`/`guestd`/`fsguard` + Electron 应用） → 验证：全仓库 Rust `10/10` + Node smoke 13 导出、Go `11/11` 模块测试 + 4 个二进制、Skills `4/4`、VM manifest self-test、`npm run typecheck`、`npm test`（21/21）、`npm run build`、`fuses:check` 及 4 项实机跨层 E2E 冒烟（含真实 Electron 窗口启动与 UI 截屏）全部通过
- [ ] 复核全部安全不变量（6 项 Electron Fuses、`sandbox: true`、`webviewTag: false`、`safe_fs` 拒绝符号链接逃逸、`cowork-svc` 拦截系统盘与校验管道对端、零真实密钥泄漏进子进程/VM、零 Anthropic 消费级 OAuth 抓取） → 验证：独立 verifier 在 `main` 出具最终通过结论
- [ ] Windows 本地实机上手试跑 Cowork 端到端闭环（三轨模型/订阅切换、多轮对话、审批卡与追问卡、`uploads/`/`outputs/` 预览导出、VM 诊断与 `LocalExecConsent` 降级） → 验证：用户实测体验确认后再启动 Phase 1-Ops（K8s & SSH）

---

## 评审与结果记录

### 2026-12-13 — 阶段一（文档、ADR 与任务基线）
- 已完成 `docs/architecture.md`（v2 全栈架构）、`docs/mvp-roadmap.md`（AI-First 路线图）、`docs/adr/0001-electron-cowork-stack.md` 与本计划文件，并在 `tasks/todo.md`「进行中」顶部完成索引登记。

### 2026-12-13 — 阶段二至阶段六（全栈合并、跨层对齐与实机 E2E 集成验证）
- **零冲突合并 5 条已验证工作流分支至 `main`**：`ad41ba0`（docs-plan）、`6a21469`（rust-native）、`e5eecfe`（vm-image-pipeline）、`637d276`（go-ai-core）、`c17a58a`（electron-cowork-app）。
- **根工程与跨层协议对齐修复**：
  - 更新根 `.gitignore`、`package.json`（纳入 `packages/navis-native` workspace，通过 `scripts/build-go.mjs` 与 `scripts/run-workspaces.mjs` 彻底去除脚本中的 `&&`，兼容 Windows PowerShell 5.1）。
  - 对齐 `opsDaemonClient.ts` ↔ `services/ops-daemon`：`GET /api/profiles` 解包 `{"profiles":[...]}` 并归一化 `coding-plan`/`native-cli`；`GET /api/usage` 映射 `totalCostUsd`/`requestCount` 且 Go 侧空切片统一输出 `[]`；`POST /api/profiles/:id/test` 映射 `status`→`statusCode`；`POST /api/leases` 对齐 `token`/`proxyPath` 与 MCP URL；`POST /api/approvals/:id/decide` 透传 `allow_always` 并兼容 `note`/`reason`；同步 Schedules 至 `ops-daemon` 并自动发现 `services/bin/navis-ops-daemon.exe`。
  - 对齐 `vmClient.ts` ↔ `services/cowork-svc`：管道连接后自动调用 `subscribeEvents`；`mountPath` 同时传递 `shareName` 与 `name`；`getStatus`/`getDiagnostics` 读取 `diagnostics`（实时 `vmComputeRunning`/`vmmsRunning`/`hyperVAvailable`）；`startVM` 先调用 `configure` 传入 `bundleDir`。
  - 修复 `electron-vite` 打包后与 CJS shim 的顶层 `__filename`/`__dirname` 命名冲突（`index.ts`、`nativeBridge.ts`、`opsDaemonClient.ts`、`skillLoader.ts`），确保编译后的 Electron 主进程与 Worker 零报错冷启动并直接加载真实 Rust `.node` 插件。
- **全栈构建与实机 E2E 冒烟结果（Windows x64）**：
  - Rust `@navis/native`：`cargo test` 10/10 PASS，`navis-native.win32-x64-gnu.node`（1202.0 KiB），`node test/smoke.mjs` 全部 13 个 N-API 导出 PASS（DPAPI、safe_fs、JobObject、284 份系统 ROOT CA）。
  - Go 服务群：`go test -count=1` 11/11 测试包 PASS；构建产出 `services/bin/navis-ops-daemon.exe`、`services/bin/navis-cowork-svc.exe`、`services/bin/linux-amd64/navis-guestd`、`services/bin/linux-amd64/navis-fsguard`。
  - Skills & VM 流水线：`node skills/validate-skills.mjs` 4/4 PASS；`build-manifest.mjs --self-test` PASS。
  - Electron 应用：`npm run typecheck` PASS，`npm test` 21/21 PASS（含新增 `wireAlignment.test.ts`），`npm run build` PASS，`fuses:check` 6/6 Fuses PASS。
  - 实机跨层冒烟：真实 `navis-ops-daemon.exe`（健康检查、12 预设配置、代理 Lease 换钥、用量账本、Lease 吊销 401、MCP `/mcp` 只读 + HITL Allow/Deny + Schedule CRUD）、真实 `navis-cowork-svc.exe --console`（Named Pipe 连通、自动 `subscribeEvents`、实机 Hyper-V `vmcompute: Running` & `vmms: Running`、安全挂载 + `systemDriveGate` 拦截 `C:\Windows`）、真实 Electron `45.7.0` 窗口启动（`nativeAddonLoaded: true`、`opsDaemonConnected: true`、4 Skills + Built-in MCP 已连接、0 报错、已截屏并干净退出无残留进程）。

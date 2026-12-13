# Navis Cowork AI 引擎全栈落地执行计划（Phase 0-AI · AI-First）

- **创建日期**：2026-12-13
- **核心选型**：`Electron（硬核安全 Fuses + WebContentsView + Typed EIPC + Utility Process 池）` + `Vite / Rolldown + React 19 / TypeScript / Tailwind CSS v4` + `Rust (napi-rs)` + `Go 1.26 服务群（Bifrost + MCP + Policy/SQLite + HCS/Plan9/gvisor-tap-vsock + guestd/fsguard）` + `Swift (macOS Virtualization.framework)`
- **关键约束**：AI-First（先交付完整可试用的 Cowork AI 引擎，K8s & SSH Core Ops UI 顺延至 Phase 1-Ops）；零真实凭据进 Micro-VM；绝不抓取/反代 Anthropic 消费级 OAuth；开源可复现 4 盘 VM 镜像边界（绝不拷贝 Anthropic 私有镜像/二进制）
- **关联文档**：[系统架构 v2](../../docs/architecture.md) | [MVP 路线图 v2](../../docs/mvp-roadmap.md) | [ADR-0001](../../docs/adr/0001-electron-cowork-stack.md)

---

## 阶段一：架构文档、ADR 与任务基线（`docs/`、`tasks/`）
- [x] 更新 `docs/architecture.md` 至 v2 全栈架构（Electron 硬核 Fuses / WebContentsView / Typed EIPC / Worker 池、Rust `napi-rs`、Go 服务群与 Bifrost 三轨模型层、macOS Swift VZ、4 盘 Micro-VM 拓扑、Cowork 双向协议与 Skills） → 验证：文档覆盖全部子系统、模块目录、通信拓扑与安全边界，无遗留 Wails 冲突陈述
- [x] 更新 `docs/mvp-roadmap.md` 为 AI-First 分阶段路线图（Phase 0-AI 优先、Phase 1-Ops 顺延、Phase 2-Mac/企业分发、Phase 3-Advanced） → 验证：明确 Non-Goals、合规红线与各阶段可验证验收门禁
- [x] 新增 `docs/adr/0001-electron-cowork-stack.md` 记录技术栈转型、Anthropic OAuth ToS 合规与开源 VM 镜像版权边界 → 验证：覆盖核心决策理由、备选对比与长期安全不变量
- [x] 建立 `tasks/plan/2026-12-13-navis-cowork-ai.md` 并在 `tasks/todo.md`「进行中」顶部登记（保留全部 Phase 0 已完成条目） → 验证：链接可跳转且索引历史条目完好无损

## 阶段二：Rust `napi-rs` 进程内原生安全层（`packages/navis-native/`）
- [ ] 实现 `src/safe_fs.rs`（`validate_path_within_root`、`read_safe_file`、`write_safe_file`、`safe_delete_path`），Windows 侧校验重解析点与 `GetFinalPathNameByHandleW`，Unix 侧使用 `O_NOFOLLOW` → 验证：`cargo test` 证明 `..` 路径穿越、符号链接逃逸与删除根目录均被拒绝
- [ ] 实现 `src/process_job.rs`（Windows `CreateJobObjectW` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `AssignProcessToJobObject` / `terminate_process_job` / `close_process_job` / `is_process_alive`） → 验证：`cargo test` 拉起真实子进程并验证终止 Job 后子进程退出
- [ ] 实现 `src/credentials.rs`（Windows DPAPI `CryptProtectData` / `CryptUnprotectData` Base64 加解密）与 `src/system_net.rs`（WinINet 注册表代理读取 + CryptoAPI `ROOT` 证书库 PEM 导出） → 验证：`cargo test` DPAPI 加解密往返一致、系统根 CA 导出数量 > 0
- [ ] 完成 `src/lib.rs`、`package.json`（`@navis/native`）、`index.js`、`index.d.ts` 与 `scripts/build.mjs` 可复现构建脚本 → 验证：`cargo test` 全绿且 `node test/smoke.mjs` 在 Node 24 下加载真实 `.node` 验证全部 N-API 导出

## 阶段三：Go AI 核心服务与 Windows Micro-VM 守护层（`services/`）
- [ ] 建立 `services/go.work` 与共享协议包 `services/pkg/vmproto`（4-byte Big-Endian Length + JSON-RPC 2.0 全部方法与事件） → 验证：`go test ./...` 覆盖编解码往返、并发写入与畸形帧拒绝
- [ ] 实现 `services/ops-daemon`（Electron Sidecar，stdout JSON 启动握手）：
  - [ ] 内嵌 Bifrost Go LLM 网关（或同接口纯 Go 多协议网关），支持三轨模型/订阅配置（Track 1 Claude/Codex 官方登录元数据直连零抓取、Track 2 API Key & 国产 Coding Plan 256-bit Lease Token 与 SSE 协议互转/Fallback、Track 3 外部兼容网关插槽）
  - [ ] 基于 `modelcontextprotocol/go-sdk` 暴露 `/mcp` Streamable HTTP，注册 Cowork 工作区工具与只读/变更示例运维工具
  - [ ] 实现 `internal/policy` 阻塞式 `ApprovalGate`、`modernc.org/sqlite` WAL 持久化（配置/会话/审批/审计/用量/定时任务）、Cron 调度器与 `/api/*` + `/ws` 鉴权控制面
  → 验证：`go test ./...` 覆盖模拟 LLM E2E（Anthropic 直通 + Chat Completions 垫片 + Lease 吊销 + MCP HITL 批准/拒绝 + SQLite 落盘）且 `go build ./cmd/navis-ops-daemon` 成功
- [ ] 实现 `services/cowork-svc`（Windows LocalSystem 服务 + `--console` 开发模式）：`go-winio` Named Pipe 客户端 PID/镜像/Token 鉴权、`idleSessionChecker`、HCS v2 `vmcompute.dll` 封装与 4 盘装配、`AddPlan9Share` + `ValidateWritePathAsUser` + `systemDriveGate`、`HVSocketListener` + `gvisor-tap-vsock` 虚拟网关（`192.168.127.254`）与诊断 RPC → 验证：`go test ./...` 覆盖管道鉴权、HCS JSON 生成、`systemDriveGate` 拦截系统盘、Plan9 状态机与模拟 HvSocket RPC，`go build ./cmd/navis-cowork-svc` 成功
- [ ] 实现 Linux Guest 静态组件 `services/guestd`（`AF_VSOCK` + `--listen-tcp` 测试模式）与 `services/fsguard`（`hanwen/go-fuse/v2` 实现 `ro` / `rw 禁删返回 EACCES 并上报 fs_delete_blocked` / `rwd` / `hidefs`） → 验证：`go test ./...` 策略引擎全绿，且 `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build` 在 Windows 上交叉编译通过

## 阶段四：开源 4 盘 Linux VM 镜像流水线、内置 Skills 与 macOS Swift 桥接
- [ ] 完成 `build/vm-image/`（`Dockerfile.rootfs` + `/sbin/navis-init`、`scripts/build-rootfs.sh`、`scripts/build-navis-bin.sh`、`scripts/create-session-disk.sh`、`scripts/build-manifest.mjs` 含 `--self-test`、`README.md`）与 `.github/workflows/build-vm-image.yml` → 验证：`node build/vm-image/scripts/build-manifest.mjs --self-test` 通过，GitHub Actions YAML 语法合法且零私有二进制依赖
- [ ] 完成 `skills/manifest.json`、4 套内置 `.skill` 技能包（`cowork-workspace`、`ops-report-docx-xlsx`、`k8s-incident-triage`、`linux-host-forensics`）与校验脚本 `skills/validate-skills.mjs` → 验证：`node skills/validate-skills.mjs` 全绿通过
- [ ] 完成 `packages/navis-swift/`（`Package.swift`、`main.swift`、`VMController.swift`、`Entitlements.plist`）实现 macOS `Virtualization.framework` + VirtioFS + vsock 桥接并对齐 `vmproto` 协议 → 验证：目录结构、Swift 源码、entitlement 配置与 `vmproto` 方法/帧定义一致（真机编译与端到端留待 Phase 2 macOS 机器）

## 阶段五：Electron + Vite/Rolldown + React 19 Cowork 桌面应用（`package.json`、`packages/ipc-contract/`、`apps/desktop/`）
- [ ] 配置根 `package.json` npm workspaces 与 `packages/ipc-contract/`（8 大命名空间 Zod EIPC Schema 与流式事件判别联合类型） → 验证：`npm run typecheck` 与契约单元测试通过
- [ ] 落地 `apps/desktop/` 安全桌面壳：`scripts/flip-fuses.mjs`（6 项生产安全熔丝）、`electron-builder.yml`、`AppxManifest.template.xml`、`sandbox: true` / `webviewTag: false` / Mica-Vibrancy 无边框窗体、`navis-file://` 安全预览协议与零裸 `ipcRenderer` Preload → 验证：代码审查与测试确认所有安全不变量达标
- [ ] 落地 Utility Process 隔离池（`cliSpawnHostWorker` 完整双向 `stream-json` Control Protocol + `codex app-server` + Job Object、`mcpRuntimeWorker`、`transcriptSearchWorker`、`stallSamplerWorker`）与 Main 服务（`opsDaemonClient`、`vmClient`、`coworkManager` 路径双向翻译与三轨认证环境变量构建） → 验证：Vitest 覆盖双向控制协议状态机（`initialize` / `can_use_tool` / `request_user_dialog` / `interrupt`）、路径翻译与 `ro/rw/rwd` 守卫、三轨认证构建
- [ ] 落地高质感 React 19 Cowork UI（左侧会话与搜索、中央流式思维链/工具折叠/子代理树/内联 HITL 审批卡与追问卡/拖拽上传与权限模式切换、右侧目录权限与产出物预览抽屉，以及 Models & Auth / VM Sandbox / Skills & MCP / Schedules 独立视图与 `K8s & SSH · Coming Next` 入口） → 验证：`npm run typecheck`、`npm test`、`npm run build`（`electron-vite build`）全部通过

## 阶段六：全栈集成验收与用户试跑（Phase 0-AI Go/No-Go）
- [ ] 合并全部 5 条工作流分支并验证文件边界无冲突、构建链路一键贯通（Rust `.node` + Go `ops-daemon`/`cowork-svc`/`guestd`/`fsguard` + Electron 应用） → 验证：全仓库 `cargo test`、`node test/smoke.mjs`、`go test ./...`、`node skills/validate-skills.mjs`、`node build/vm-image/scripts/build-manifest.mjs --self-test`、`npm run typecheck`、`npm test`、`npm run build` 全部通过
- [ ] 复核全部安全不变量（6 项 Electron Fuses、`sandbox: true`、`webviewTag: false`、`safe_fs` 拒绝符号链接逃逸、`cowork-svc` 拦截系统盘与校验管道对端、零真实密钥泄漏进子进程/VM、零 Anthropic 消费级 OAuth 抓取） → 验证：独立 verifier 出具通过结论
- [ ] Windows 本地实机上手试跑 Cowork 端到端闭环（三轨模型/订阅切换、多轮对话、审批卡与追问卡、`uploads/`/`outputs/` 预览导出、VM 诊断与 `LocalExecConsent` 降级） → 验证：用户实测体验确认后再启动 Phase 1-Ops（K8s & SSH）

---

## 评审与结果记录

### 2026-12-13 — 阶段一（文档、ADR 与任务基线）
- 已完成 `docs/architecture.md`（v2 全栈架构）、`docs/mvp-roadmap.md`（AI-First 路线图）、`docs/adr/0001-electron-cowork-stack.md` 与本计划文件，并在 `tasks/todo.md`「进行中」顶部完成索引登记。
- 后续阶段评审结果将在各工作流验收与集成完成后追加记录于此。

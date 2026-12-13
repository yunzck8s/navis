---
status: accepted
date: 2026-12-13
---

# ADR-0001: 全面采用 Electron + Rust napi-rs + Go 服务 + Swift VZ 的 Cowork 全栈架构与三轨模型认证

在完成 Phase 0 Wails v3 PoC（#1–#7）后，我们决定放弃原计划的「Wails v3 + 纯 Go 单体壳」路线，将 Navis 整体升级为对标 Claude Desktop + Cowork 的多语言桌面沙箱架构：**Electron（硬核安全 Fuses + `WebContentsView` + Typed EIPC + Utility Process 池）+ Vite/Rolldown + React 19** 作为桌面壳，**Rust `napi-rs`（`packages/navis-native`）** 作为进程内原生安全层，**Go 独立服务群（`services/cowork-svc`、`guestd`、`fsguard`、`ops-daemon` 内嵌 Bifrost 网关）** 作为 Windows Micro-VM 与 AI/运维引擎，**macOS Swift（`packages/navis-swift`）** 桥接 Apple `Virtualization.framework`，并采用 **三轨合规模型/订阅认证** 与 **AI-First** 交付顺序（先交付可试用的 Cowork AI 引擎，再补齐 K8s & SSH 运维工作台）。

## 关键决策与理由

1. **桌面壳：选择 Electron（全锁安全 Fuses）而非继续使用 Wails v3**
   - Wails v3 在 Windows 依赖 WebView2、在 macOS 依赖 `WKWebView`，在高频流式渲染、CJK 输入法、多视图隔离及原生外部 MCP/Worker 进程隔离上存在难以彻底兜底的双端差异；同时 Phase 0-PoC 的内存与压测经验表明，真正可控的多进程沙箱、细粒度 Utility Process 池与 `WebContentsView` 是 Claude Desktop 已大规模生产验证的工程底座。
   - Electron 通过构建期 `@electron/fuses` 全锁（`RunAsNode=false`、`EnableCookieEncryption=true`、`EnableNodeOptionsEnvironmentVariable=false`、`EnableNodeCliInspectArguments=false`、`EnableEmbeddedAsarIntegrityValidation=true`、`OnlyLoadAppFromAsar=true`）与 `sandbox: true` / `webviewTag: false` / Typed EIPC，提供了可审计、可自动检验的安全边界，同时支持零成本复用现有 React 19 前端经验与 `ops-daemon` 高速本地 WebSocket 数据面。
2. **进程内原生安全层：引入 Rust `napi-rs`（`packages/navis-native`）**
   - Electron Main 进程与 `cliSpawnHostWorker` 需要零 IPC 跳数的宿主机底层安全原语：Windows 句柄级防符号链接/重解析点逃逸文件操作（`safe_fs`）、Windows Job Object `KILL_ON_JOB_CLOSE` 防僵尸 CLI 进程树（`process_job`）、Windows DPAPI / macOS Keychain 密钥加密（`credentials`）、WinINet/PAC 系统代理与 CryptoAPI `ROOT` 证书库导出（`system_net`），以及远期零拷贝 WGC/D3D11/UIA 桌面自动化（`app_scoped`）。
   - 使用 Rust + `napi-rs` 编译 `.node` 插件不仅与 Claude Desktop `@ant/claude-native` 保持同款能力，也彻底规避了在 Go 服务里引入 CGo 交叉编译、或把每个文件安全检查都拆成跨进程 RPC 的延迟与维护痛点。
3. **系统服务与虚拟化层：Go 服务群 + macOS Swift `Virtualization.framework`**
   - Windows 侧 Micro-VM 所需的 HCS v2（`vmcompute.dll`）、Plan9 动态共享、`go-winio` Named Pipe 对端认证与 `gvisor-tap-vsock` 用户态网络栈本身就是成熟 Go 生态（与 Claude Cowork 原版 `cowork-svc.exe` 100% 同栈），Guest 侧 `navis-guestd` 与 `navis-fsguard`（`hanwen/go-fuse/v2`）用 `CGO_ENABLED=0 GOOS=linux` 静态编译后可与 Host 共享同一份 `services/pkg/vmproto` 协议契约，编译期消除帧格式漂移。
   - 宿主侧 `services/ops-daemon` 继续坚持纯 Go 零 CGo（`modernc.org/sqlite`、`modelcontextprotocol/go-sdk`、`Bifrost`、以及 Phase 1-Ops 的 `client-go`/Helm v4/SSH），天然复用 Phase 0 沉淀的核心能力。
   - macOS 侧 Apple `Virtualization.framework` 为 Swift/Objective-C 原生框架；以独立 Swift Package `packages/navis-swift`（`navis-vm-darwin`）通过 Unix Domain Socket 复用同一套 `vmproto` 协议，既不需要 root 系统服务（仅需 `com.apple.security.virtualization` entitlement），又完全避免 Go/Node 与 Swift CGo 混编的维护地狱。
4. **三轨模型与订阅认证：严守 Anthropic OAuth ToS 合规红线**
   - **合规硬红线**：Anthropic 明确禁止第三方应用抓取、截获或反向代理 `claude.ai` 消费级订阅（Pro/Max/Ultra）的 OAuth Token，强行反代存在跨边界检测、限流与封号风险。因此 Navis 发行版主干**严禁包含任何消费级 OAuth 抓取或反代逻辑**。
   - **三轨分流方案**：
     - **轨道一（官方订阅直连）**：Claude Pro/Max/Ultra 订阅仅通过拉起官方未修改的 `claude` CLI 走其原生 `/login` OAuth（Navis 仅做登录态探测与元数据读取，不篡改鉴权头、不抽离 Token）；ChatGPT Plus/Pro/Team 订阅走官方 `codex app-server` 的 Sign in with ChatGPT OAuth。
     - **轨道二（内置 Go `Bifrost` 网关）**：在 `ops-daemon` 内嵌纯 Go 网关 `github.com/maximhq/bifrost/core`（Apache-2.0，零 Python 运行时依赖；若特定工具链版本存在构建不兼容，则保持完全一致的纯 Go 多协议网关接口实现），覆盖 Anthropic API（含 Claude Max 月度 API Credits）、OpenAI API 及国产模型与 Coding Plan（DeepSeek、Kimi、智谱 GLM / Z.ai、Qwen、MiniMax、OpenRouter、Ollama/vLLM）。所有会话仅下发一次性 256-bit Lease Token，**零真实 API Key 进入子进程或 Micro-VM**。
     - **轨道三（外部兼容网关插槽）**：提供标准的 `Custom Compatible Gateway` 配置槽位（`Base URL + Virtual Key + Protocol`），允许高级用户自行对接本机或团队已部署的 CLIProxyAPI、LiteLLM、New API、One API 或 CC Switch，同时将第三方反代工具的运维与合规责任完全隔离在 Navis 主干之外。
5. **开源 VM 镜像构建边界与版权合规**
   - 我们完整复刻 Claude Cowork 经过验证的 **4 盘 Linux Micro-VM 架构**（`vmlinux`/`initrd-micro` + 只读 `rootfs` + 随应用热更 `navis-bin` + 持久化 `sessiondata`），但设定严格法律与工程红线：**绝不拷贝、逆向提取或再分发** Anthropic 私有编译的 `rootfs.img`、`smol-bin.x64.vhdx`，也**绝不劫持或复用** `CoworkVMServiceStore`。
   - 全部 Linux 镜像由仓库内 `build/vm-image/` + `.github/workflows/build-vm-image.yml` 从开源上游（Debian bookworm-slim、官方内核、Python/Node/Go 工具链）公开可复现构建，并输出带 SHA-256 校验与可选增量补丁的 `vm-bundle-manifest.json`；官方 `claude` Linux 二进制在运行时按需从 Anthropic 官方源独立下载并做 `.verified` 校验。
   - 对未开启硬件虚拟化或不支持嵌套虚拟化的环境，提供显式 **`LocalExecConsent`** 确认弹窗后降级至本机隔离执行。
6. **AI-First 交付顺序**
   - 将原路线图中「先做 3–4 周 K8s/SSH 运维面板、再做 AI」调整为 **先交付完整可试用的 Phase 0-AI（Cowork AI 引擎 + 三轨模型 + Micro-VM 沙箱 + 技能体系）**，待用户实际体验验证核心差异化价值后，再集中推进 Phase 1-Ops（K8s & SSH 工作台）。

## 考虑过的备选方案

- **备选 A：保留 Wails v3 薄壳 + 纯 Go（用 `os.Root` 与 `x/sys/windows` 替代 Rust）**
  - *优点*：安装包体积更小（~25 MB），语言栈更少，可直接延续 Phase 0-PoC 骨架。
  - *拒绝原因*：macOS `WKWebView` 长期存在合成器与 CJK IME 风险且缺乏 Electron Utility Process 隔离池和 `WebContentsView` 生态；难以 1:1 承接 Claude Desktop 经生产检验的 Fuses/Preload/Worker 安全架构及远期 WGC/UIA 桌面操控能力。
- **备选 B：打包 Python `LiteLLM Proxy` 或内嵌消费级 OAuth 反代（CLIProxyAPI）**
  - *拒绝原因*：随桌面端打包 Python 运行时会带来 ~300 MB 体积与显著冷启动/内存膨胀；将消费级 OAuth 反代硬编码进官方发行版直接违反 Anthropic ToS 并威胁用户账号安全。三轨架构用纯 Go `Bifrost` 解决协议转换与多模型路由，同时保留外部网关插槽给高级用户自选，兼顾合规、轻量与扩展性。
- **备选 C：仅支持 Hyper-V / Virtualization.framework，不提供本机降级**
  - *拒绝原因*：会直接阻断 Windows 家庭版、未开虚拟化或无嵌套虚拟化云桌面用户体验。保留带显式 `LocalExecConsent`、Rust `safe_fs` 与 Windows Job Object 约束的本机模式是必要的可用性兜底。

## 影响与后续约束

- **多语言构建与 CI 复杂度上升**：仓库同时包含 Node/TypeScript（Electron/React）、Rust（`napi-rs`）、Go（多模块 `services/go.work` + Linux 交叉编译）与 Swift（macOS），需要严格的分目录归属、独立测试入口以及 `electron-vite` + `cargo` + `go` 的自动化构建编排；开发期 `apps/desktop` 对 `@navis/native` 与 `ops-daemon` 保留优雅降级以便各子系统独立测试。
- **安装包体积增加**：引入 Electron 与随包 Go/Rust 产物后桌面端体积高于 Wails 方案，需通过 Rolldown Tree-shaking、按需下载 `rootfs`（与 `navis-bin` 解耦热更）以及 V8 `.jsc` 字节码缓存控制体积与冷启动速度。
- **既有 Phase 0 资产过渡期**：根目录旧 Wails PoC 文件（`main.go`、`Taskfile.yml`、`internal/`、`frontend/`）在 Phase 0-AI 期间仅作为参考资产保留不破坏，待 Phase 1-Ops 完成能力迁移后统一清理。
- **安全不变量作为硬门禁**：后续所有合入都必须持续验证 6 项 Electron Fuses、`sandbox: true`/`webviewTag: false`、`safe_fs` 拒绝符号链接逃逸、`cowork-svc` 客户端认证与 `systemDriveGate`、`fsguard` `rw` 禁删、零真实密钥进 VM 以及零消费级 OAuth 抓取。

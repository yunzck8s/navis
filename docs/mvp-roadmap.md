# Navis MVP 分阶段路线图

> **执行策略**：先用 **2–3 天 Phase 0 PoC** 彻底排除最大技术风险（macOS `WKWebView` 渲染、双端毛玻璃、WebSocket 终端吞吐与 Claude/Codex 协议闭环），再按「核心运维可用 → AI Harness 闭环 → 进阶生产力」三阶段推进，每个阶段都产出可独立日常使用的可用版本。

---

## 0. 明确不做项（MVP 阶段严格裁剪 Non-Goals）

为防止范围蔓延、保证首版“小而美、快且稳”，**Phase 1–2 明确不做以下内容**：
- ❌ 不自研 LLM Agent 编排引擎、不自建模型计费/代理中台（直接复用用户本机的 Claude Code / OpenAI Codex 订阅或 API Key）。
- ❌ 不做多端云同步账号体系（先本地优先 + SQLite + 系统密钥库；后续再考虑加密 Git/WebDAV 同步）。
- ❌ 不做重型独立监控系统（Prometheus/Grafana 替代品）或复杂集群安装部署器（如 kubeadm 装机）。
- ❌ 不做多弹窗分离式老派 UI（MVP 专注**单主窗口 + Dockview 自由分屏**，确保内存最小化与毛玻璃一致性）。
- ❌ 不支持 Linux 桌面端发行包（聚焦 Windows + macOS 做到极致体验，避免被 Linux WebKitGTK 拖垮工期）。

---

## 1. Phase 0：高风险点技术验证 PoC（2–3 天）

> **目标**：在投入任何业务界面之前，实测验证 Wails v3 在 Windows + macOS 上的关键上限；如触发红线则当场决策切壳，避免返工。

### 核心任务
1. **双端原生毛玻璃壳**：跑通 Wails v3 无边框自定义标题栏，Windows 11 开启 Mica/Acrylic、macOS 开启 Vibrancy/Liquid Glass，验证侧边栏透底与拖拽区域。
2. **终端与编辑器压力测试**：Go 内嵌本地 WebSocket（二进制帧）驱动 `xterm.js` + 同屏挂载 `Monaco Editor`，实测：
   - 连续高速输出 50,000 行日志（模拟 `kubectl logs -f`）的帧率与内存；
   - 打开 20 个终端标签验证 WebGL 可见态池化不黑屏、关闭标签无明显内存泄漏；
   - **重点在 macOS `WKWebView` 上压测**：快速切 Tab + 中文输入法（CJK IME）输入 + 动画叠加是否出现画面假死或光标漂移。
3. **Claude / Codex + 国产模型 + 本地 MCP 最小闭环**：Go 起一个暴露 `mock_list_pods` 工具的本地 MCP Server 与极简 `internal/llmproxy` 透传代理，分别验证：
   - 拉起 `codex app-server`（或 `codex-acp`）与 `claude`（ACP 或 `stream-json`）并调用本地 MCP；
   - 通过会话级隔离环境变量将 `claude` 经本地代理指向 DeepSeek / Kimi / 智谱任一官方 Anthropic 端点，确认在不改动 `~/.claude/settings.json` 的前提下正常流式输出并触发 MCP 工具调用。

### Go / No-Go 验收门禁
- [ ] Windows 11 与 macOS 均正常呈现原生毛玻璃且窗口拖动无明显卡顿。
- [ ] 开 20 个终端标签页后切回首个终端无黑屏/WebGL 丢失，单主窗口常态内存 < 220 MB。
- [ ] macOS `WKWebView` 下切 Tab 50 次无合成器假死，中文输入法在终端与 Monaco 中位置正常。
- [ ] Claude 与 Codex 至少各跑通一次通过 Navis 本地 MCP 工具拿到结果并流式渲染到前端，且至少 1 个国产模型（DeepSeek / Kimi / 智谱）经 `internal/llmproxy` 隔离配置成功驱动 Harness 并触发 MCP 工具。
- **降级预案**：若 macOS `WKWebView` 压测出现不可接受的画面假死或输入法缺陷，保留全部 Go 核心与 React 前端代码，切换外层桌面壳为 Electron（保留 Go Sidecar 架构）。

---

## 2. Phase 1：Core Ops MVP（3–4 周）

> **目标**：做出一个日常就能彻底替代 Lens + Xshell/FinalShell 的现代化、极速 K8s & Linux 工作台。

### 核心功能范围
1. **现代工作台底座**
   - 原生毛玻璃侧边栏 + 无边框标题栏 + 深色/浅色主题切换。
   - **Dockview 自由分屏**：任意组合 K8s 面板、SSH 终端、SFTP 面板、YAML 编辑器。
   - **全局 `Ctrl/Cmd+K` 命令面板**：毫秒级模糊搜索并直达任意集群的 Pod、任意 Linux 主机或常用动作。
2. **Kubernetes 多集群管理**
   - **零配置自动发现**：自动读取 `~/.kube/config`（支持多 context 并行展示与分组/收藏、生产集群红标警示），原生支持 EKS/GKE/AKS/OIDC exec 鉴权。
   - **核心资源管理（虚拟滚动）**：Namespaces、Pods、Deployments、StatefulSets、Services、Ingresses、ConfigMaps/Secrets、Nodes、Events；支持实时 Watch 增量更新与 Label/文本秒级过滤。
   - **高频运维动作**：实时 `Logs`（多容器切换、搜索、追踪滚动）、交互式 `Pod Exec` 终端、`Port-Forward` 面板、Monaco YAML 查看/编辑（支持 Server-Side Apply Dry-Run Diff）。
   - **Helm v4 只读与基础管理**：列出集群内 Helm Releases、查看 Values 与历史 Revision。
3. **Linux 主机管理**
   - **零配置资产发现 + 分组管理**：自动导入 `~/.ssh/config`，支持手动新增主机（凭据存入 Windows DPAPI / macOS Keychain），支持跳板机（`ProxyJump`）与系统 SSH Agent（Windows `openssh-ssh-agent` / macOS `SSH_AUTH_SOCK`）。
   - **高性能 SSH 终端**：支持分屏、搜索、快捷键复制粘贴、断线一键重连。
   - **现代图形 SFTP 面板**：与当前 SSH 会话联动，支持目录树、拖拽上传/下载进度条、以及点击远程配置文件直接用内置 Monaco 编辑并保存回传。

### Phase 1 验收标准
- [ ] 首次启动 3 秒内自动加载本地 kubeconfig 与 SSH config，无需手工繁琐初始化。
- [ ] 同时挂载 5+ 个 K8s 集群（含 2,000+ Pods）与 10+ 个活跃 SSH 会话，列表滚动与终端输入流畅无卡顿。
- [ ] 能够通过 Windows OpenSSH Agent / macOS SSH Agent + ProxyJump 跳板机直连内网 Linux 主机并完成 SFTP 编辑回写。
- [ ] 双端打包成功：Windows 生成已签名（或待签名规范就绪的）NSIS 安装包，macOS 生成 `.app`/`.dmg`。

---

## 3. Phase 2：AI Work MVP（2–3 周）

> **目标**：完成 Claude Code 与 OpenAI Codex 的原生级深度植入，实现“带安全审批护栏的 AI 运维闭环”，形成相对传统工具的代际差体验。

### 核心功能范围
1. **双 Harness + 全模型 Profile 统一工作台（Claude / Codex × DeepSeek / Kimi / 智谱 / 自定义）**
   - 自动探测本机已安装的 `claude` / `codex` 状态并给出清晰引导。
   - 内置 **Model Profile 管理中心**（预置 **DeepSeek、Kimi、智谱 GLM、Claude 官方、OpenAI 官方** 及自定义 OpenAI/Anthropic 兼容端点），API Key 加密存入 Windows DPAPI / macOS Keychain，支持一键连通性测速。
   - **本地轻量网关 `internal/llmproxy`**：原生直通 DeepSeek/Kimi/智谱官方 Anthropic 端点（及 DeepSeek Responses 端点），对仅支持 `/v1/chat/completions` 的私有/第三方模型提供协议转换垫片；统一记录每次会话的 Token 用量与费用估算，且完全隔离用户全局 `~/.claude` / `~/.codex` 配置。
   - 右侧/独立 Dock 面板提供现代 AI 聊天与任务流视图，支持**按会话一键切换「Harness × 模型 Profile」**（如“DeepSeek + Claude Code”、“Kimi + Claude Code”、“智谱 GLM + Claude Code”、“DeepSeek + Codex”等），展示流式思考/正文、工具调用折叠详情、Plan 进度条与一键中断（Cancel）。
2. **本地 MCP Server 完整接入与上下文自动感知**
   - 自动向 Claude/Codex 注入 Navis 内置 MCP Server，提供 K8s（资源查询、Events、Logs、Describe、Helm 状态、SSA Dry-Run/Apply、Rollout 重启）与 Linux（主机信息、只读文件/日志查看、命令执行、SFTP 写入）工具集。
   - **上下文免复制**：自动将当前激活的集群/Namespace/Pod 或 SSH 主机标识注入上下文；支持在 **Pod 异常行** 或 **SSH 终端选中报错文本** 旁一键点「AI 诊断」。
3. **HITL 安全护栏与操作审计**
   - **强制分级审批**：所有变更类工具调用在后端挂起，前端弹出醒目的审批卡片（标明目标生产环境标签、待执行 Shell 命令或 Monaco YAML Diff 对比），用户点击「批准 / 拒绝」后才真正下发执行。
   - **完整审计日志**：所有由 AI 触发的只读查询与批准执行记录全部写入本地 SQLite，可按时间/集群/主机回溯。

### Phase 2 验收标准
- [ ] 端到端故障排查场景：人为制造一个 `CrashLoopBackOff` 或配置错误 Pod，点击「AI 诊断」，Claude/Codex 自动调用本地 MCP 查 Events + Logs 定位根因，生成修复 YAML Diff 审批卡，批准后自动修复并验证 Pod 变为 `Running`。
- [ ] 端到端 Linux 运维场景：在 SSH 终端中要求 Claude/Codex 排查 Nginx/Docker 服务异常，只读命令自动执行，修改配置或重启服务强制触发审批弹窗；拒绝审批时后端绝不执行该命令。
- [ ] 同一工作台内无缝切换「Claude 官方 / Codex 官方 / DeepSeek / Kimi / 智谱 GLM」不同 Profile，界面交互、MCP 工具集、高危审批体验与 Token 统计完全一致，且不会覆盖或污染本机原有的 `~/.claude/settings.json` 与 `~/.codex/config.toml`。

---

## 4. Phase 3：进阶体验与生态扩展（持续迭代）

- **K8s ↔ Linux 主机深度打通**：在集群 Node 详情页一键直连该节点的 Linux SSH 终端。
- **可视化拓扑与工作流画布**：引入 `@xyflow/react` 展示 K8s Ingress → Service → Deployment → Pod 实时链路拓扑与健康热力状态。
- **远端轻量伴生探针（`nsh`）**：仿 Wave Terminal `wsh`，按需投放 ~2 MB Go 静态二进制到 Linux 主机，实现免配置 CPU/内存/磁盘/网络实时图表、以及远端命令行反向联动本地 GUI（如 `nsh edit /etc/nginx/nginx.conf`、`journalctl -n 50 | nsh ai "排查报错"`）。
- **开放本地 MCP 网关**：允许用户一键开启授权端口，让电脑上的外部 AI 编程工具（Cursor、Claude Desktop、Antigravity 等）复用 Navis 已经配置好的多集群/SSH 凭据与 HITL 审批护栏。
- **内网 Web 服务端模式**：基于 Wails v3 `-tags server` 与完全解耦的 Go 核心，按需构建团队共享内网 Web 版。

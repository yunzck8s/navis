# Navis 架构落地与 MVP 执行计划

- **创建日期**：2026-12-12
- **核心选型**：`Wails v3 (GA)` + `Go` + `React 19 / TypeScript / Tailwind CSS v4 / shadcn/ui`
- **关键约束**：Windows + macOS 双端、原生毛玻璃（Mica/Acrylic + Vibrancy/Liquid Glass）、直插 Claude Code / OpenAI Codex（ACP + 本地 MCP + HITL 审批）、经 `internal/llmproxy` 原生接入 DeepSeek / Kimi / 智谱 GLM 及私有模型
- **关联文档**：[系统架构与目录结构](../../docs/architecture.md) | [MVP 路线图](../../docs/mvp-roadmap.md)

---

## 阶段一：架构蓝图与项目初始化（当前阶段）
- [x] 输出完整目录结构、模块解耦边界与技术契约（`docs/architecture.md`） → 验证：文档覆盖 Go 核心、前端工作台、MCP/Harness 联动与 Win/Mac 毛玻璃红线
- [x] 输出 Phase 0–3 分阶段 MVP 路线图与验收门禁（`docs/mvp-roadmap.md`） → 验证：明确 Non-Goals、PoC 门禁与降级预案
- [x] 初始化 Git 仓库与 Wails v3 + Go + React 19/Tailwind v4/shadcn 最小骨架 → 验证：`wails3 dev` 在 Windows 本地正常冷启动并渲染无边框窗口

## 阶段二：Phase 0 风险验证 PoC（2–3 天）
- [x] 配置 Windows 11 Mica/Acrylic 与 macOS Vibrancy/Liquid Glass 透底侧边栏（#2 / PR #27） → 验证：Win11 26H2 实测 Mica 透底、拖拽/缩放/最大化均正常；macOS 路径经 CI 编译通过，真机视觉待 #8 确认
- [x] 实现本地鉴权 WebSocket（`coder/websocket`）+ `xterm.js` WebGL 可见态池化 + `Monaco Editor` 同屏压测（#3 PR #29, #4 PR #30） → 验证：Windows 实测 20 标签切回无黑屏、0 context loss、5 万行推送 97–161 ms @ 56–62 fps；整棵 WebView2 进程树空闲私有内存 315–355 MB（应用+renderer 143 MB），macOS WKWebView 与 CJK IME 待真机在 #8 评审确认
- [x] 搭建最小内置 MCP Server（`modelcontextprotocol/go-sdk`）+ `internal/llmproxy` 透传原型，验证拉起 Claude Code 与 OpenAI Codex（#5 PR #31, #6 PR #32, #7 PR #33） → 验证：真实 `claude` 与 `codex app-server` CLI 经本地脚本化模型端点 + `llmproxy` 跑通完整 `mock_list_pods` 工具调用闭环且不污染全局配置；真实线上模型密钥实测待 #8 注入 Key 后确认
- [ ] Phase 0 Go/No-Go 评审与桌面壳 ADR（#8，`ready-for-human`） → 阻塞解除，待人工拍板后进入阶段三

## 阶段三：Phase 1 Core Ops MVP
- [ ] 实现 K8s 多集群自动发现、Informer 缓存池、核心资源虚拟滚动表、Logs/Exec/Port-Forward 与 Helm v4 基础视图 → 验证：挂载多集群流畅 Watch 与 Exec，SSA Dry-Run Diff 正常
- [ ] 实现 Linux `~/.ssh/config` 解析、Windows/macOS SSH Agent 接入、ProxyJump 隧道、分屏 SSH 终端与图形 SFTP 编辑回传 → 验证：经跳板机连入内网主机并完成 SFTP 编辑保存
- [ ] 完成 Dockview 自由分屏工作区与全局 `Ctrl/Cmd+K` 命令面板 → 验证：全键盘 3 秒内切换任意集群 Pod 或 SSH 主机

## 阶段四：Phase 2 AI Work MVP
- [ ] 实现统一 AI Harness 侧边栏与 `internal/llmproxy` 多模型网关（预置 DeepSeek / Kimi / 智谱 GLM / Claude / OpenAI 及自定义模型，含原生直通 + Chat Completions 垫片 + Token 统计） → 验证：按会话热切换国产/海外模型与双 Harness 均流畅可用，API Key 仅存于 DPAPI/Keychain 不暴露给子进程，选中异常 Pod 或终端报错一键触发诊断
- [ ] 实现后端 `internal/policy` 高危工具 HITL 审批闸门与 SQLite 审计日志 → 验证：只读自动放行、变更弹出 Diff/命令审批卡，拒绝后后端严格拦截不执行

---

## 评审与结果记录
*(随阶段完成追加实测结果与架构复盘)*

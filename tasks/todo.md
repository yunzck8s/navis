# Navis 任务索引

## 进行中
- Navis Cowork AI 引擎全栈落地（Electron + Rust + Go + Micro-VM，AI-First）
  - 计划详情：[2026-12-13-navis-cowork-ai.md](plan/2026-12-13-navis-cowork-ai.md)
- Navis 项目架构蓝图落地与 Phase 0–2 MVP 推进
  - 计划详情：[2026-12-12-navis-mvp-roadmap.md](plan/2026-12-12-navis-mvp-roadmap.md)

## 已完成

### 2026-12
- [x] Claude Code 风格自动沉淀 + 人工可编辑 Markdown 记忆系统重构（彻底替换旧版 `agent-memory` 人工审核记忆，含一次性迁移、`before_agent_start` 动态注入与 `AGENTS.md`/`globalInstructions` 热更新、`memory_read`/`write`/`delete` 工具与压缩前/轮次后静默沉淀、完整管理页与 `/memory` 抽屉；`npm run check` 全绿，桌面端 103 文件 / 704 用例通过）
  - 计划详情：[2026-12-21-claude-markdown-memory.md](plan/2026-12-21-claude-markdown-memory.md)
- [x] `webfetch` 兼容代理 Fake-IP（`198.18.0.0/15`）方案 A 落地与验证（按 Astra 裁决修订 `override-destination` 边界、统一 DoH 失败切换规则、全量校验后截断、目标 HTTPS 沿用现有证书策略、支持已校验公网 IP 的 HTTP；`npm run check` 与本机 ImmortalWrt 实测全绿）
  - 计划详情：[2026-12-20-webfetch-fake-ip-compat.md](plan/2026-12-20-webfetch-fake-ip-compat.md)
- [x] Navis v3：Pi 1.10.0 AI 运行时全面替换与旗舰视觉 / 交互 / 动效 / Sonner 设计系统升级（Phase 0–4 落地、静态守卫收口、ADR-0004 终验归档与 Windows 6-Fuse 实机冒烟；macOS 硬件 Vibrancy/DMG 留待对应平台复核）
  - 计划详情：[2026-12-17-pi-harness-and-design-system.md](plan/2026-12-17-pi-harness-and-design-system.md)
- [x] 升级至 Vercel AI SDK v7.1.7 + Renderer `@ai-sdk/react` + `shadcn/ui` & `ai-elements` + Streamdown 2.x 全栈聊天架构与交互优化
  - 计划详情：[2026-12-16-ai-sdk-v7-and-chat-ui.md](plan/2026-12-16-ai-sdk-v7-and-chat-ui.md)
- [x] 彻底去除外部黑盒 CLI，全面迁移至 Vercel AI SDK v6 自控多模型内核（Electron Utility Process + 四协议原生网关 + 零退化安全护栏）
  - 计划详情：[2026-12-16-vercel-ai-sdk-v6-core.md](plan/2026-12-16-vercel-ai-sdk-v6-core.md)
- [x] Navis Linux SSH / SFTP 运维工作台全栈架构与 M1–M4 落地（对标 terminal.icu × Cowork 视觉统一 + Go SSH/SFTP/XTMON/Tunnel/MCP + Rust DPAPI/Keychain + 轻量本机终端）
  - 计划详情：[2026-12-15-ssh-terminal-icu-architecture.md](plan/2026-12-15-ssh-terminal-icu-architecture.md)
- [x] Navis K8s × Cowork 统一设计标准、安全确认/消息通知系统与完整功能升级（Phase 1–3）
  - 计划详情：[2026-12-15-k8s-cowork-unification.md](plan/2026-12-15-k8s-cowork-unification.md)
- [x] K8s 多集群管理全栈架构与 M1–M4 落地（Go `ops-daemon` + `client-go`/Helm SDK + React 19 单渲染器工作台 + Cowork MCP/HITL Diff）
  - 计划详情：[2026-12-15-k8s-multi-cluster-architecture.md](plan/2026-12-15-k8s-multi-cluster-architecture.md)
- [x] 1:1 复刻 Claude Desktop 设置菜单与统一跨盘存储迁移
  - 计划详情：[2026-12-15-settings-claude-parity-and-storage-relocation.md](plan/2026-12-15-settings-claude-parity-and-storage-relocation.md)
- [x] Navis 工程环境加固与复盘改进落地（CI、Biome/Husky、Go 保鲜守卫、Dev 日志、离线逆向索引与 Agent 文档）
  - 计划详情：[2026-12-14-retro-env-hardening.md](plan/2026-12-14-retro-env-hardening.md)
- [x] 对齐 Claude 权限三档体系（`请求批准` / `帮我批准 auto` / `完全访问权限 bypassPermissions`）
  - 计划详情：[2026-12-14-permission-modes-alignment.md](plan/2026-12-14-permission-modes-alignment.md)
- [x] 1:1 移植 Claude Desktop 19.9903.1.0 过渡旁白分类器与流式防闪缓冲
  - 计划详情：[2026-12-14-claude-narration-classifier.md](plan/2026-12-14-claude-narration-classifier.md)
- [x] 1:1 对齐新版 Claude Desktop `TurnStatus` 实时播报、分类总结与过渡旁白折叠
  - 计划详情：[2026-12-14-claude-turn-status-live-labels.md](plan/2026-12-14-claude-turn-status-live-labels.md)
- [x] 1:1 逆向对齐 Claude Desktop 19.9903.1.0 `TurnStatus` 思考与步骤体系（根治闪烁并完整移植）
  - 计划详情：[2026-12-14-claude-turn-status-alignment.md](plan/2026-12-14-claude-turn-status-alignment.md)
- [x] 打通 Navis 思考过程全链路并 1:1 对齐 Claude Desktop 19.9903.1
  - 计划详情：[2026-12-14-claude-thinking-alignment.md](plan/2026-12-14-claude-thinking-alignment.md)
- [x] 彻底移除生产路径中的 Mock MCP 工具与误导性技能引导
  - 计划详情：[2026-12-14-remove-mock-mcp-tools.md](plan/2026-12-14-remove-mock-mcp-tools.md)
- [x] 移植 Claude Cowork 进程内 SDK MCP 架构并净化 MCP 工具服务界面
  - 计划详情：[2026-12-14-cowork-sdk-mcp.md](plan/2026-12-14-cowork-sdk-mcp.md)
- [x] Navis Cowork × Claude Desktop 19.9903.1 对话页交互改版落地
  - 计划详情：[2026-12-14-claude-conversation-ui.md](plan/2026-12-14-claude-conversation-ui.md)
- [x] 模型动态拉取与能力表、主/子 Agent 两层路由配置与 Claude 风格子 Agent 对话树落地
  - 计划详情：[2026-12-14-model-discovery-subagent-ui.md](plan/2026-12-14-model-discovery-subagent-ui.md)
- [x] 逆向还原 Codex 思考强度切换（ModelPickerPowerSlider + 双视图形变弹层）并落地到 Navis
  - 计划详情：[2026-12-14-codex-power-slider.md](plan/2026-12-14-codex-power-slider.md)
- [x] Navis Cowork × Claude Desktop 动效体系、零卡顿交互与新对话优化落地
  - 计划详情：[2026-12-14-claude-desktop-ux-motion.md](plan/2026-12-14-claude-desktop-ux-motion.md)
- [x] #7 llmproxy 透传原型：国产模型驱动 Claude Code
  - 计划详情：[2026-12-12-issue-7-llmproxy.md](plan/2026-12-12-issue-7-llmproxy.md)
- [x] #6 OpenAI Codex 闭环（codex app-server）
  - 计划详情：[2026-12-12-issue-6-codex-app-server.md](plan/2026-12-12-issue-6-codex-app-server.md)
- [x] #5 最小本地 MCP Server + Claude Code 闭环
  - 计划详情：[2026-12-12-issue-5-mcp-claude.md](plan/2026-12-12-issue-5-mcp-claude.md)
- [x] #4 终端池化 + Monaco 同屏压测（macOS / 中文输入法手测并入 #8 评审）
  - 计划详情：[2026-12-12-issue-4-terminal-stress.md](plan/2026-12-12-issue-4-terminal-stress.md)
- [x] #3 本地鉴权 WebSocket 数据面 + xterm.js 终端流
  - 计划详情：[2026-12-12-issue-3-data-plane.md](plan/2026-12-12-issue-3-data-plane.md)
- [x] #2 双端原生毛玻璃与自定义标题栏
  - 计划详情：[2026-12-12-issue-2-native-materials.md](plan/2026-12-12-issue-2-native-materials.md)
- [x] #1 最小骨架：Wails v3 + Go + React 19 无边框窗口冷启动
  - 计划详情：[2026-12-12-issue-1-skeleton.md](plan/2026-12-12-issue-1-skeleton.md)

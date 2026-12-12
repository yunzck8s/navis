# Navis

> **现代化、高性能的跨平台（Windows + macOS）云原生与 AI 运维工作台**  
> 集 **Kubernetes 多集群管理**、**Linux 主机 SSH/SFTP 运维** 与 **AI Harness（Claude Code / OpenAI Codex 直插）** 于一体。

---

## 核心定位

- **高性能与轻量化**：采用 **Wails v3 (GA) + Go + React 19 / TypeScript**，摒弃 Electron 沉重内核，双端安装包控制在 ~20 MB 级，秒级冷启动，Go 原生高并发处理多集群 Watch 与百级 SSH 会话。
- **现代化原生质感**：Windows 11 原生 **Mica / Acrylic** 与 macOS 原生 **Vibrancy / Liquid Glass** 毛玻璃窗体，单主窗口可拖拽分屏（Dockview）+ 全局 `Ctrl/Cmd+K` 命令面板。
- **AI-Native 而非自造轮子（全模型覆盖）**：不从零造 Agent 框架，直接植入 **Claude Code** 与 **OpenAI Codex**（通过 ACP / `codex app-server` / `claude stream-json`），并通过内置轻量本地模型网关（`internal/llmproxy`）无缝接入 **Claude、OpenAI、DeepSeek、Kimi（Moonshot）、智谱 GLM 及私有化 OpenAI 兼容模型**；由 Navis 内置 **本地 MCP Server** 反向赋予其安全的 K8s 与 Linux 操作能力，所有高危变更强制走可视化人工审批（HITL）。

## 命名与 CLI 约定

| 组件 | 推荐名称 | 说明 |
| :--- | :--- | :--- |
| 桌面端应用 | **Navis** | 窗口标题与安装包名称（`Navis.exe` / `Navis.app`） |
| 本地伴生 CLI（可选） | `navis` | 从系统终端唤起工作台或复用同一套配置/MCP 网关 |
| 远端 Linux 探针（Phase 3） | `nsh` | Go 交叉编译的 ~2 MB 静态单文件，按需投递至 Linux 宿主机辅助监控与文件联动 |

## 本地开发

**前置依赖**：Go 1.26+、Node.js 24+、Wails v3 CLI（`go install github.com/wailsapp/wails/v3/cmd/wails3@latest`）。

```bash
wails3 dev        # 热重载开发模式（自动生成 bindings、启动 Vite 与桌面窗口）
wails3 build      # 生产构建，产物位于 bin/
go test ./...     # 运行 Go 测试（含“核心包禁止导入 Wails”的架构守卫；需先构建 frontend/dist）
```

Go 侧改动服务签名后运行 `wails3 generate bindings -clean=true -ts -i` 重新生成 `frontend/bindings/`（自动生成，禁止手改）。

## 核心文档索引

- 📐 **[系统架构、目录结构与模块边界](docs/architecture.md)**：完整项目目录树、壳层解耦边界、K8s/SSH/MCP/Harness 协议设计与 Win/Mac 毛玻璃性能红线。
- 🗺️ **[MVP 分阶段路线图](docs/mvp-roadmap.md)**：Phase 0 风险验证 PoC、Phase 1–3 功能切片、明确不做项（Non-Goals）与量化验收标准。
- ✅ **[开发任务跟踪](tasks/todo.md)**：当前活跃计划与可勾选进度追踪。

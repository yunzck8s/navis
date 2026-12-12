# #5 最小本地 MCP Server + Claude Code 闭环

- **Issue**：https://github.com/yunzck8s/navis/issues/5
- **分支**：`feat/5-mcp-claude`

## 步骤

- [x] `internal/mcp`：基于 `modelcontextprotocol/go-sdk` 起无状态 Streamable HTTP 服务，256-bit Bearer Token 鉴权，暴露 `mock_list_pods` 工具 → 验证：`TestRejectsMissingToken`（401）、`TestMockListPodsOverStreamableHTTP` 通过
- [x] `internal/harness`：统一事件模型 `Event` + `Claude` 适配器（`claude -p --output-format stream-json --verbose --include-partial-messages --strict-mcp-config --mcp-config <temp>` 会话级隔离，绝不改 `~/.claude/settings.json`）+ `mergeEnv` + `ErrClaudeNotFound` 提示 → 验证：`TestClaudeEventsToolLoop`、`TestClaudeEventsTextWithoutDeltas`、`TestClaudeMCPConfig`、`TestClaudeNotFound`、`TestMergeEnv` 与 `TestClaudeCLIToolLoop`（真实 `claude` CLI + 本地 `fakellm.Anthropic`）通过
- [x] `internal/transport`：挂载 `/mcp` 与 `/ws/ai`（关闭 WebSocket 即 cancel 子进程树 `taskkill /T /F` / `-pgid`） → 验证：`TestAIStreamForwardsEventsAndCancelsOnClose` 通过
- [x] 前端 `AiPanel` + `ai-client.ts`：流式渲染会话状态、工具调用折叠卡、文本与耗时费用，支持中断 → 验证：真实应用窗口内完成脚本模拟模型工具闭环截图（`ai-claude.png`）及无凭据 403 错误呈现验证（`ai-claude-real.png`）
- [x] 架构守卫：`internal/mcp`、`internal/harness`、`internal/transport` 不导入 Wails → 验证：`go test ./internal/arch` 通过

## 评审与结果记录

- 踩坑 1：Windows 下直接内联 `--mcp-config` JSON 字符串会被 `.cmd` 包装脚本破坏引号，改为 0600 临时 JSON 文件并在退出后删除。
- 踩坑 2：Claude Code 默认开启内置工具及 `ToolSearch` 延迟加载，导致 MCP 工具未直接出现在首轮 `tools` 列表；增加 `--tools ""`（仅允许通过 Navis MCP 暴露能力，为 HITL 闸门兜底）与 `ENABLE_TOOL_SEARCH=false` 后首轮即注入 `mcp__navis__mock_list_pods`。
- 开发者本机无可用 Claude 订阅/API 凭据（真实模型返回 403）；使用确定性本地脚本模型 `internal/testutil/fakellm.Anthropic` 驱动真实 `claude` CLI 跑通完整 MCP 工具闭环，真模型测试保留在 `NAVIS_E2E_CLAUDE=1`（`TestClaudeRealModel`）。

# #6 OpenAI Codex 闭环（codex app-server）

- **Issue**：https://github.com/yunzck8s/navis/issues/6
- **分支**：`feat/6-codex-app-server`

## 步骤

- [x] `internal/harness/codex.go`：实现 `FindCodex()`（`NAVIS_CODEX_BIN` → `PATH` → Codex Desktop 内置二进制回落，缺失返回 `ErrCodexNotFound`）与 `Codex.Run()`（`codex app-server --stdio` JSON-RPC 2.0 握手、`thread/start`、`mcpServerStatus/list`、`turn/start`、`turn/completed`） → 验证：`TestCodexNotFound`、`TestCodexNotificationsToolLoop`、`TestCodexNotificationsTextWithoutDeltasAndError` 通过
- [x] 会话级隔离注入：通过 `-c mcp_servers.navis.url=...` 与 `-c mcp_servers.navis.bearer_token_env_var="NAVIS_MCP_TOKEN"` + 子进程环境注入，绝不修改 `~/.codex/config.toml` → 验证：`TestCodexCLIToolLoop` 校验 `~/.codex/config.toml` 未被改动
- [x] `internal/mcp/tools_mock.go`：`mock_list_pods` 标注 `ToolAnnotations{ReadOnlyHint: true}` 以便 Codex 在 `approvalPolicy="never"` 下自动放行只读工具
- [x] `internal/harness/runner.go` + `frontend/src/components/ai/AiPanel.tsx`：接入 `"codex"`（OpenAI Codex），与 Claude Code 共用统一 `Event` 模型及前端渲染（含连续 `thinking` 增量拼接） → 验证：`npm run build`（tsc + vite）通过
- [x] 确定性真实 CLI 闭环测试：`internal/testutil/fakellm/openai_responses.go`（OpenAI Responses SSE + `namespace: mcp__navis` 工具协议）驱动真实 `codex.exe app-server` 调通 `internal/mcp` → 验证：`TestCodexCLIToolLoop` 在本机 1.46s 通过

## 评审与结果记录

- 发现 1：Codex Desktop 自带的 `codex-cli 0.167.0-alpha.4.1` 不在系统 `PATH` 下，位于 `~/.codex/plugins/.plugin-appserver/codex.exe`，已由 `FindCodex` 自动探测。
- 发现 2：Codex 0.167+ 使用 OpenAI Responses 的 `type: "namespace"` 工具分组（`namespace: "mcp__navis"`），且仅对 `ReadOnlyHint: true` 的 MCP 工具在 `approvalPolicy="never"` 时直接放行。
- 真实模型端到端（`TestCodexRealModel`）以 `NAVIS_E2E_CODEX=1` 保留。

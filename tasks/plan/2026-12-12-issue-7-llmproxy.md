# #7 llmproxy 透传原型：国产模型驱动 Claude Code

- **Issue**：https://github.com/yunzck8s/navis/issues/7
- **分支**：`feat/7-llmproxy`

## 步骤

- [x] `internal/llmproxy`：预置 DeepSeek / Kimi (Moonshot) / 智谱 GLM / Claude 官方预设；基于 256-bit 会话租约（Lease）的本机反向代理 `/proxy/<profileID>/...`，常量时间校验租约令牌并在内存中替换为真实上游 API Key（`Authorization: Bearer` 或 `x-api-key`），SSE 流 `FlushInterval: -1` 零缓冲直通 → 验证：`TestRejectsUnauthorizedAndRevokedLeases`、`TestProxiesSSEAndSwapsSecrets`、`TestClaudeEnvNeverContainsRealKey` 通过
- [x] `internal/harness` + `internal/transport` + `internal/desktop`：打通 `profileId` 参数、会话结束立即 `Revoke()` 租约，通过 `ModelService` 暴露不含明文 Key 的 `ProfileSummary` → 验证：`TestClaudeViaLLMProxyToolLoop`（真实 `claude` CLI 经 `llmproxy` 调 `internal/mcp` 的 `mock_list_pods` 并验证上游只收到真实密钥、子进程与事件及 `~/.claude/settings.json` 零泄漏零改动）通过
- [x] 前端 `AiPanel` + `ai-client.ts`：新增模型 Profile 下拉切换与未配置 Key 的内联内存配置 → 验证：`npm run build`（tsc + vite）通过
- [x] 架构守卫：`internal/llmproxy` 零 Wails 依赖 → 验证：`go test ./internal/arch` 通过

## 评审与结果记录

- 真实国产模型（DeepSeek / Kimi / 智谱）线上调用以 `NAVIS_E2E_LLMPROXY=1` 保留在 `TestClaudeViaLLMProxyLive`，待开发者注入对应 API Key 实测。
- 凭据目前存内存（Phase 0 范围），系统密钥库加密持久化与 Chat Completions 协议垫片在 Phase 2（#20、#25）实现。

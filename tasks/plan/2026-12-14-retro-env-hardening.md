# Navis 工程环境加固与复盘改进落地计划

- **日期**：2026-12-14
- **来源**：`/retro` 会话复盘（覆盖 CI、护栏脚本、Go 二进制保鲜、运行态日志、Claude 离线参考索引与 Agent 文档分层）
- **范围约束**：不重构现有正常工作的巨石文件（`SettingsModal.tsx`、`coworkManager.ts`、`ui.smoke.test.tsx`），仅在抽取协议校验辅助函数时做最小导入替换。

## 执行清单

- [x] **Step 1**：新建本计划文件并在 `tasks/todo.md`「进行中」注册 → 验证：索引链接完整
- [x] **Step 2**：更新 `.gitignore`（加入 `.cache/`），为 `services/ops-daemon/internal/gateway/gateway.go` 增加脱敏非 2xx 日志，升级 `scripts/build-go.mjs`（支持 `--vet-only` / `--check-fresh` / `--ensure-fresh`）并重建 `services/bin/` → 验证：`node scripts/build-go.mjs --vet-only`、`--test-only`、`--check-fresh --require-binary` 全部退出码 0
- [x] **Step 3**：新增 `apps/desktop/src/main/devLogger.ts` 并接入 `opsDaemonClient.ts` 与 `index.ts`，新增 `scripts/inspect-latest-session.mjs` → 验证：`node scripts/inspect-latest-session.mjs --limit 5` 正常输出且退出码 0
- [x] **Step 4**：新增 `scripts/sync-claude-ref.mjs` 与 `docs/references/claude-desktop-map.md` → 验证：首次解包至 `.cache/claude-desktop-19.9903.1.0/` 成功，二次运行命中缓存，且 `git status` 不追踪 `.cache/`
- [x] **Step 5**：新增确定性护栏测试（`services/ops-daemon/internal/mcp/server_test.go`、`apps/desktop/test/navisClient.test.tsx`、`apps/desktop/test/modelConfigProtocol.test.ts` 及 `modelConfig.ts` 协议校验函数） → 验证：`npm run test:go`、`npm run typecheck`、`npm test` 全部通过
- [x] **Step 6**：安装 `@biomejs/biome`、`husky`、`lint-staged`，配置 `biome.json`、`.lintstagedrc.json`、`.husky/pre-commit`、`scripts/run-check.mjs`、根 `package.json` 脚本及重写 `.github/workflows/ci.yml` → 验证：`npm run check` 与 `npm run build` 均退出码 0
- [x] **Step 7**：重写 `AGENTS.md`、新建 `CODING_STANDARDS.md`，并按 `writing-for-agents` 原则精简用户全局 `C:\Users\rocket\.gemini\config\AGENTS.md` → 验证：文件结构清晰无冗余与空话
- [x] **Step 8**：收尾 `tasks/todo.md` 与本计划文件，运行最终 `npm run check` 与 `npm run build`，经由真实 `pre-commit` 提交并推送到 `origin/main` → 验证：提交与推送成功

## 评审与验证结果

- **全量护栏校验（`npm run check`）**：退出码 `0`：
  - `npm run lint`（Biome 2.6.11）：77 文件通过，0 错误。
  - `npm run typecheck`：`@navis/ipc-contract` 与 `@navis/desktop`（`tsconfig.node.json` + `tsconfig.web.json`）0 错误。
  - `npm test`：`@navis/ipc-contract` 1 文件 3 测试通过；`@navis/desktop` 13 文件 75 测试通过（含新增 `navisClient.test.tsx` 与 `modelConfigProtocol.test.ts`）。
  - `npm run check:skills`：4 个内置技能通过校验。
  - `npm run check:fuses`：Electron 安全熔断配置校验通过。
  - `npm run vet:go` 与 `npm run test:go`：全部 Go 模块通过（含新增 `services/ops-daemon/internal/mcp/server_test.go` 生产 MCP 工具白名单测试）。
  - `npm run check:go-fresh`：`services/bin/navis-ops-daemon.exe` 新于 Go 源码（已重新编译刷新）。
- **全量生产构建（`npm run build`）**：退出码 `0`（`out/main`、`out/preload`、`out/renderer` 构建成功）。
- **外部脚本与环境**：
  - `node scripts/sync-claude-ref.mjs` 成功解包 `19.9903.1.0`（`app`: 1,565 文件，`ion-dist`: 6,622 文件）并命中缓存。
  - `node scripts/inspect-latest-session.mjs --limit 5` 正常输出会话时间线摘要。
  - 仓库外更新 `C:\Users\rocket\.gemini\config\AGENTS.md`。
  - 既有大文件（`SettingsModal.tsx`、`coworkManager.ts`、`ui.smoke.test.tsx`）按范围约定保留不拆，留待后续专项重构。

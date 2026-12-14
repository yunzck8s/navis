# 彻底移除 Navis 生产路径中的 Mock MCP 工具与误导性技能引导

- **目标**：彻底从 `navis-ops-daemon` 内置 MCP Server 与 `k8s-incident-triage` 技能中移除硬编码假数据工具（`ops_cluster_health`、`ops_apply_manifest`）以及对 `mock_list_pods` 的引用，保留真实的 Cowork 工作区工具与完整的 HITL 审批 E2E 测试覆盖，并重新编译 `services/bin/navis-ops-daemon.exe`。

## 实施步骤与验证标准

- [x] **Step 1**：创建本计划文件并在 `tasks/todo.md` 登记索引 → 验证：计划文件路径与索引链接完整。
- [x] **Step 2**：从 `services/ops-daemon/internal/mcp/server.go` 移除 `ops_cluster_health` 与 `ops_apply_manifest`，新增 `SDKServer()` 供测试扩展 → 验证：源码中不再注册任何 mock/示例工具。
- [x] **Step 3**：更新 `services/ops-daemon/internal/api/e2e_test.go`，通过 `tools/list` 断言不含 mock 工具、直接调用 mock 工具报错，并注册测试专用 `test_mutating_op` 保留 HITL 审批闭环测试 → 验证：`npm run test:go` 通过。
- [x] **Step 4**：更新 `skills/k8s-incident-triage/SKILL.md`、`skills/k8s-incident-triage/references/k8s-exit-codes-and-events.md`、`skills/manifest.json` 与 `docs/architecture.md`，移除 mock 工具引导并改为引导真实 `kubeconfig` / `kubectl` → 验证：`node skills/validate-skills.mjs` 通过。
- [x] **Step 5**：单独重编 `services/bin/navis-ops-daemon.exe` → 验证：二进制时间戳更新且不包含 `ops_cluster_health` / `ops_apply_manifest` 字符串。
- [x] **Step 6**：运行 `npm run test:go`、`node skills/validate-skills.mjs`、`npm test` 及 `git grep` 检查 → 验证：全量测试通过、生产 MCP 与技能中零 mock 工具残留。
- [x] **Step 7**：勾选计划项、补充评审结果并更新 `tasks/todo.md`。

## 评审与验证结果

- **Go 模块全量测试（`npm run test:go`）**：`pkg/vmproto`、`ops-daemon`、`cowork-svc`、`fsguard`、`guestd` 全部通过；`TestE2EMCPHITLApprovalAllowAndDenyWithWSAndAudit` 已验证 `/mcp` 的 `tools/list` 仅返回 `navis_workspace_info`、`navis_list_outputs`、`navis_read_context`，调用 `ops_cluster_health` / `ops_apply_manifest` 均报错拒绝，同时 `test_mutating_op` 完整覆盖 HITL 审批 allow/deny 与审计日志闭环。
- **技能规范校验（`node skills/validate-skills.mjs`）**：4 个内置 Cowork 技能校验全部通过。
- **JS/TS 测试（`npm test`）**：`@navis/ipc-contract`（3 项）与 `@navis/desktop`（9 个测试文件、37 项用例，含 `ui.smoke.test.tsx` 12 项）全部通过。
- **产物与残留检查**：
  - `services/bin/navis-ops-daemon.exe` 已重编完成（`20,327,936` 字节），二进制中已不包含 `ops_cluster_health` 或 `ops_apply_manifest`。
  - `git grep -n "ops_cluster_health\|ops_apply_manifest\|mock_list_pods" services/ops-daemon/internal/mcp/ skills/` 零匹配。
  - 注：遗留未启用的 Wails 原型代码 `internal/mcp/tools_mock.go` 不在 Electron 桌面端使用范围内，按最小影响原则保留未删。

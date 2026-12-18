# Navis Phase 0 首批代码审查

2026-12-17 · [第五轮开工意见](2026-12-17-pi-harness-and-design-system-review-round-5.md) · [实施计划与本批交付说明](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L320)

**继续隔离开发，暂不接受本批代码合入主路径或进入 0.3。** 建议重新打开[计划 P0-S1 与 P0-A3](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L105)。两项合入阻断均已在本地复现。新建 Cowork 会话缺少身份登记，需密钥的模型无法取得租约。Go 审批在数据库已拒绝或写入失败时仍可能保留授权。只做打包冒烟无法覆盖这两条路径。

### 第五轮四项复核

| 项目 | 结论 | 已有证据与剩余工作 |
| --- | --- | --- |
| R03 SQLite 迁移与身份登记 | **迁移通过，桌面接入阻断** | 新旧库、读回和重复登记测试通过。当前 Main 在首发租约前未登记根会话，真实 daemon 返回 404。 |
| R23 Pi 流入口与取消 | **隔离实现通过** | 使用真实 Pi 1.10.0 接口。两种取消均未进入底层模型流，压缩鉴权身份测试通过。仍需保留切换时的整机验收。 |
| R11 取消回滚与续发 | **部分解决** | 普通文本和同期合法消息通过。图片缩放后重复输入、模型失败报成功均可复现。旧 Store 自动续发仍在，计划已列为后续接线工作。 |
| R06 审批严格校验 | **校验器和 Pi Worker 通过，Main 尚未接入** | 缺失、未知及冲突字段的原反例已拦截。当前 IPC 和 Main 仍走旧契约，尚不能记为端到端通过。 |

### 验证范围

以 `8081fdf`（审查时 HEAD）为基点，核对工作区内已跟踪改动及相关新增文件。当前 Phase 0 尚无独立提交，范围按第五轮四项和共享 Go 审批路径限定。未修改业务代码、计划或原有测试。

| 检查 | 实测结果 |
| --- | --- |
| `npm run typecheck`、`npm run check:go-fresh` | 均通过，当前 Go 二进制通过仓库新鲜度检查。 |
| Phase 0 相关 9 个 Vitest 文件 | 85/85 通过，含真实 Pi MCP ↔ Go daemon、模拟 K8s 服务、审批校验、Pi 核心、VM/PDF、环境和 UI。计划 L333 记载 84 项，本次按实跑计数。 |
| `npm run test` | 沙箱内 9 项失败，沙箱外同命令复跑通过。IPC 13/13，桌面端 473/473，共 81 文件、486 项。 |
| `go test -count=1 ./internal/store ./internal/policy ./internal/api ./internal/mcp ./internal/gateway` | 在 `services/ops-daemon` 执行，5 个包均通过。 |
| 本次额外探针 | 临时数据库和真实 daemon、Go 测试覆盖层、真实 Pi 配合本地模拟模型。下文分别说明注入方式和结果，未向真实模型或集群发送请求。 |

本轮未复验完整 `npm run check`、安装器、Electron 打包后交互或 Micro-VM 实机行为。全量测试通过与下文反例并存，建议把反例固化为仓库回归测试。

## Standards

1. **明确规范偏差，低优先级。** [取消守卫 L141](../../apps/desktop/src/workers/pi/attemptCancellationGuard.ts#L141) 传入普通 `Error`。按[编码标准 L32](../../CODING_STANDARDS.md#L32) 的 Worker 中止约定，应使用无参中止或 `DOMException(reason, "AbortError")`，让上层可以一致识别取消原因。
2. **维护性判断，低优先级。** [守卫 L145–154](../../apps/desktop/src/workers/pi/attemptCancellationGuard.ts#L145) 和[编排器 L593](../../apps/desktop/src/workers/pi/piSubagentOrchestrator.ts#L593) 重复订阅父信号。正常结束时 [L1000](../../apps/desktop/src/workers/pi/piSubagentOrchestrator.ts#L1000) 只解除后者。父信号长期存活且一直未中止时可能累积回调。建议合并监听或提供清理句柄，增加同一父信号连续完成多次子任务后的监听器计数检查。

## Spec

### 1. P0 · R03 新建会话未登记，当前桌面主路径取不到模型租约

[计划 L91](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L91) 要求 Main 在签发任意租约前登记根会话。[Store L408、438](../../services/ops-daemon/internal/store/store.go#L408) 已处理迁移，[L737–812](../../services/ops-daemon/internal/store/store.go#L737) 已实现非破坏登记与回读，[新旧库测试](../../services/ops-daemon/internal/store/store_test.go#L548) 通过。该部分可保留。

**断点在桌面调用方。** [Go L425–440](../../services/ops-daemon/internal/api/server.go#L425) 对未登记会话返回 404，两种租约入口都检查。[OpsDaemonClient L1450](../../apps/desktop/src/main/opsDaemonClient.ts#L1450) 已定义登记方法，桌面生产源码未找到调用。[CoworkManager L2616–2630](../../apps/desktop/src/main/coworkManager.ts#L2616) 仍先申请租约。[客户端 L1532](../../apps/desktop/src/main/opsDaemonClient.ts#L1532) 捕获错误返回空值，[modelPresets L469–487](../../apps/desktop/src/main/modelPresets.ts#L469) 对需密钥模型抛错。无密模型可以直连，但补申请 MCP 租约同样需要登记。Go 已被旧运行时共用，这个问题在切换到 Pi 之前就会发生。

**实测对照。** 从工作区提取 `startOrUpdateAgentSession`、租约方法和模型端点解析代码，连接真实 `navis-ops-daemon.exe` 和全新临时库。使用假配置，HTTP 经本机环回，Worker 只计收消息次数，不启动 Electron 窗口。

| 同一会话、同一模型 | 身份登记 | `POST /api/leases` | 启动结果 |
| --- | --- | --- | --- |
| 按当前调用顺序 | 无 | 404 | `ok=false`，Worker 收到 0 次启动消息 |
| 仅补一次 `POST /api/sessions/identity` | 200 | 200 | `ok=true`，Worker 收到 1 次启动消息 |

[现有联调测试 L557–575](../../apps/desktop/test/piGoMcpIntegration.test.ts#L557) 正确断言未登记应拒绝，随后在 [L623–658](../../apps/desktop/test/piGoMcpIntegration.test.ts#L623) 由测试自行登记，因此没有覆盖上述桌面调用顺序。

**修复验收。** 在 Main 统一入口等待可信根身份登记成功，再签发模型和 MCP 租约。登记失败要明确返回原因，保留服务端拒绝规则。让测试从 CoworkManager 发起新建、恢复、只读 Cron、普通父会话派发只读子任务，覆盖需密钥与无密模型。测试不得代替 Main 预登记，需断言父权限不变、工作区正确、Worker 只启动一次。

### 2. P0 · R07 未确认数据库更新成功便缓存授权，可能按相反决定执行

[计划 L92](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L92) 要求批准、拒绝、Stop 与超时只能有一个终态。[gate.go L573–588](../../services/ops-daemon/internal/policy/gate.go#L573) 先移除等待器并写入 `allowAlways`，再解锁更新 SQLite，丢弃了条件更新返回的 `won`。如果另一条路径已抢先落库，当前分支仍按本地决定唤醒工具。[取消和超时 L518–527](../../services/ops-daemon/internal/policy/gate.go#L518) 同样忽略更新结果和错误。[持久化兜底 L652–677](../../services/ops-daemon/internal/policy/gate.go#L652) 则会检查 `won`，各路径不一致。

**确定性故障注入。** 用 `go test -overlay` 加载临时测试，调用原始 `ApprovalGate`、真实临时 SQLite 和仅计数的工具回调。两项“不得执行或缓存”的断言均失败。未修改原仓库测试，未执行实际变更工具。

| 在审批请求产生后注入的状态 | 再提交 `allow_always` 的实际结果 |
| --- | --- |
| 先让同一记录的 `pending → deny` 条件更新成功，模拟另一决定赢得写入 | 返回记录仍是 `deny`，`Decide` 无错误，工具回调执行一次，授权缓存新增 1 条。 |
| 关闭测试数据库，模拟持久化失败 | 返回数据库错误，工具回调未执行，授权缓存仍新增 1 条。 |

第一项直接构造竞争结果，未测量自然并发下的发生概率。第二项说明即使没有并发，只要落库失败也可能遗留会话授权。

**修复验收。** 决策、取消和超时共用一套持久化决胜逻辑。在数据库确认本次更新成功前，不得发布批准、写缓存或允许工具执行。若已由其他路径决定，应收敛至已存终态。若存储失败，应安全中止并明确反馈，清理等待器。保留现有并发测试，并加入上述两条确定性反例，断言败方零执行、零缓存、无重复或矛盾的终态事件。

### 3. P1 · R11 图片缩放后取消再恢复，模型收到两份正文与图片

[第五轮 R11](2026-12-17-pi-harness-and-design-system-review-round-5.md#L13) 要求正文与附件只出现一次。普通文本、同期合法 `custom` 节点保留以及恢复后重开用例已通过。剩余缺陷来自 [queueCoordinator.ts L83–105](../../apps/desktop/src/workers/pi/queueCoordinator.ts#L83) 对用户消息正文做精确相等比较。[L374–381](../../apps/desktop/src/workers/pi/queueCoordinator.ts#L374) 找不到相等的节点就直接结束回滚。

**隔离复现。** 使用真实 Pi 1.10.0、内存 SessionManager 和本地模拟模型，排入 `[probe]` 与一张有效 3200×800 PNG。阻塞鉴权，按 Stop，再释放鉴权。Pi 把图片缩至 2000×500，并在正文追加坐标换算提示。取消阶段模型调用为 0，但活跃分支残留用户节点。显式恢复后只调用一次模型，该次输入却含两份正文和两份图片。[现有测试 L1014–1046](../../apps/desktop/test/piPhase0Core.test.ts#L1014) 以原文相等计数，无法覆盖这个场景。

**修复验收。** 按本次尝试实际追加的 `entryId` 归属回滚，保留同期合法节点。使用真实图片解析器覆盖无需缩放、触发缩放、图片被省略三条路径。分别在取消后和恢复后重开，核对活跃叶、模型实际输入和时间线，按节点与图片数量断言，避免再用原文本精确匹配作为唯一依据。

[旧 Store L2126–2132](../../apps/desktop/src/renderer/src/store/useAppStore.ts#L2126) 仍会在 `turn.done` 后自动续发。[计划 L327](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L327) 明确推迟至 Phase 2 接入新队列时移除。可以随接线处理，但两套调度不能同时生效，届时还应验证 Stop 后跑完定时器不续发。

### 4. P1 · R11 队列把模型失败报告成完成

[运行时规范 L3596](2026-12-17-pi-runtime-replacement.md#L3596) 要求启动后失败暂停剩余队列。[queueCoordinator.ts L544–590](../../apps/desktop/src/workers/pi/queueCoordinator.ts#L544) 只在抛出异常时处理启动后失败。Pi 允许模型以错误消息结束，同时 `prompt()` 正常返回。

**隔离复现。** 使用真实 Pi 配合本地模拟模型返回 `stopReason="error"` 和 `400 Bad Request`。助手消息已记为错误，协调器仍发出 `turn.done(completed)` 并返回 `ok=true`，剩余队列未暂停。

**修复验收。** 等本次尝试的重试、压缩和最终助手消息收束后再判断结果。不可重试错误或重试耗尽应仅发一次 `failed`，暂停剩余队列，不自动重放已启动项。重试后成功应只发一次 `completed`。至少使用两条排队消息断言第二条没有提前发出。

### 已通过或按计划待接入的两项

**R23，原问题通过。** [取消守卫 L238–383](../../apps/desktop/src/workers/pi/attemptCancellationGuard.ts#L238) 优先包装模型运行时的流方法，保留 Pi 原函数身份，备用路径也使用实际的 `agent.streamFunction`。[子任务编排器 L707–710](../../apps/desktop/src/workers/pi/piSubagentOrchestrator.ts#L707) 安装守卫，[L829–831](../../apps/desktop/src/workers/pi/piSubagentOrchestrator.ts#L829) 处理迟到启动。[实测 L1591–1949](../../apps/desktop/test/piPhase0Core.test.ts#L1591) 覆盖真实 `session.compact()`、两种延迟鉴权取消、扩展错误处理顺序。底层模型流和工具调用均为 0，只有一次停止终态。第五轮的 SDK 属性错配已解决。

**R06，原校验问题通过，Main 待接入。** [共享校验器 L408–485](../../apps/desktop/src/shared/channelBApprovalValidation.ts#L408) 要求二次确认与编辑批准显式提交 `decision="allow"`。[Pi 扩展 L726–745](../../apps/desktop/src/workers/pi/navisApprovalExtension.ts#L726) 调用同一校验器。[原反例测试 L2060 起](../../apps/desktop/test/piPhase0Core.test.ts#L2060) 及独立校验测试通过。当前 [IPC Schema L548–555](../../packages/ipc-contract/src/schemas.ts#L548) 和 [Main L1599–1655](../../apps/desktop/src/main/coworkManager.ts#L1599) 仍使用旧载荷。[计划 L328](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L328) 明示接线延后。冻结契约前需用真实 IPC 验证字段完整到达、错误输入不移除卡片、合法确认只执行一次。

**汇总。** Standards 共 2 项，主要是中止原因不符合约定。Spec 共 4 项缺陷，R03 新会话取租约失败和 R07 授权与持久化不一致阻断合入，R11 两条反例阻断队列验收。

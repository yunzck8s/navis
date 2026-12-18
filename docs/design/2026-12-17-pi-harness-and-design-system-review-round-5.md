# Navis v3 第五轮复审与开工意见

2026-12-17 · [总实施计划](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L84) · [第四轮报告](2026-12-17-pi-harness-and-design-system-review-round-4.md) · [验证脚本](../../scripts/verify-design-specs.mjs)

**同意立即启动 Phase 0 开发。** 本轮未发现需要推翻架构或暂停开工的问题。按现有计划实施 0.0 安全前置、0.1 Pi 隔离验证与 0.2 视觉和交互底座。下列事项直接纳入开发和测试，无需先交第六版设计稿。保持现有运行时可用，等 [0.3 前置条件](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L100) 达成后再冻结 IPC 契约、推进 Phase 1 切换。

## 首批开发任务

| 归属 | 开发时处理 | 验收结果 |
| --- | --- | --- |
| P0-S1 · R03 | 同步实现 SQLite 新库建表、旧库幂等迁移、`Session.ReadOnly` 与 Get/List 回读，再接通身份登记和两类租约。 | 新旧库均能重复登记、关闭并重开。根只读状态正确，标题、模型、权限和挂载不变，临时只读子任务不修改父权限。 |
| P0-A3 · R23 | 按 Pi 1.10.0 的实际模型流入口接入取消守卫，并修正测试替身。 | 父级取消和 `stop_task` 两条路径都在鉴权等待时触发。迟到的运行不得发出模型请求或执行工具，仅一个 `stopped` 终态，全部资源释放。 |
| P0-A3 · R11 | 只回滚取消尝试写入的节点，保留同期合法消息。接入新队列时同步移除旧 Store 的自动续发。 | Stop 后清空定时器仍不续发，收尾结束才允许恢复。恢复前后分别重启，合法消息保留，用户正文与附件只出现一次。 |
| P0-A3 · R06 | Main 和 Worker 复用同一份按 `action` 区分的运行时校验，编辑批准和二次确认只接受 `decision="allow"`。 | 缺值、未知值、冲突字段均零执行、零缓存、无批准终态。合法操作仍能完成。 |

## 需要开发人员注意的证据

**R23 的示例有一处实际类型错误。** [运行时 L2861–2865](2026-12-17-pi-runtime-replacement.md#L2861) 和[脚本 L4999、5066](../../scripts/verify-design-specs.mjs#L4999) 使用 `agent.streamFn`。本地 Pi 1.10.0 的 `pi-agent-core/dist/agent.d.ts` L11、48 将构造入参命名为 `streamFn`，实例属性为 `streamFunction`。用实际声明对这段示例单独检查，得到 3 处 TS2339。改为真实实例形状后，两个取消场景各触达一次已中止信号的模拟底层流入口，有效信号请求数与工具执行数仍为零。现有测试无法单独证明模型流守卫已安装。

建议在实际请求适配层安装守卫，并独立断言已取消时不会进入被包装的底层函数。若替换 `streamFunction`，验证摘要和压缩仍能正确鉴权，Pi 的 `pi-coding-agent/dist/core/sdk.js` L289–290 会标记原函数。另需按真实顺序模拟 `before_agent_start` 早于 `started`，扩展异常由 Pi 记录，不能依赖抛错来停止运行。

**R03 需要数据库迁移。** [当前 sessions 表](../../services/ops-daemon/internal/store/store.go#L258) 尚无 `read_only` 列。用现有 DDL 建内存库执行[身份登记 SQL](2026-12-17-pi-runtime-replacement.md#L1972)，得到 `table sessions has no column named read_only`。补列后连续登记两次，原有元数据保留。开发时将升级与[读取映射](../../services/ops-daemon/internal/store/store.go#L672) 一并提交。

**R11 已解决原重复输入场景，仍要区分节点归属。** [运行时 L3649–3672](2026-12-17-pi-runtime-replacement.md#L3649) 只按祖先关系判断能否回滚。隔离补测在鉴权等待时追加合法 `custom` 消息，再 Stop 并放行鉴权，该消息也退出了活跃分支。未观察到物理删除。建议记录本次迟到用户节点及其直接父节点，或串行化同会话写入。另外，[现有 Store L2126–2132](../../apps/desktop/src/renderer/src/store/useAppStore.ts#L2126) 收到 `turn.done` 后仍会定时调用 [sendNextQueued](../../apps/desktop/src/renderer/src/store/useAppStore.ts#L1122)，与新队列并存会产生重复调度风险。

**R06 已拦住第四轮两种矛盾授权。** [类型定义 L1203–1219](2026-12-17-pi-runtime-replacement.md#L1203) 要求编辑批准显式携带 `allow`。隔离调用 [Worker 示例 L1769–1778](2026-12-17-pi-runtime-replacement.md#L1769) 时，版本、令牌和动作有效但 `decision` 缺失或为未知值仍收到成功确认。未观察到扩大缓存授权。将两条反例补进共享校验测试即可。

## 验证记录与交付边界

- 本次核对[总计划](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md) 315 行、[运行时](2026-12-17-pi-runtime-replacement.md) 4,039 行、[交互](2026-12-17-pi-cowork-interaction-spec.md) 1,290 行、[视觉](2026-12-17-navis-visual-design-system.md) 1,187 行和[动效与通知](2026-12-17-navis-motion-and-feedback-spec.md) 2,828 行。R01–R23 矩阵完整，23 项集成状态均保留待实测。
- 仓库脚本 SHA-256 为 `e69d4dc38ae072fbb2744cb259e5b84b321a131c9c899932ac56797a808c807c`，与交付值一致。Node v24.13.1、TypeScript 5.9.3 执行 `node scripts/verify-design-specs.mjs`，**131/131 通过，退出码 0**。第四轮 8 组反例 18/18 通过，含真实 Sonner 2.0.8 退出动画和焦点回归。
- 131 项包括 10 项真实运行依赖检查、36 项单块语法转译、60 项模拟依赖检查、25 项静态检查。[计划 L276](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L276) 记录了修订前 113/131 的结果。仓库中未找到对应旧版规范快照，本轮仅独立复跑了当前版本。
- 本次未执行完整 Pi ↔ Go 联调、实际模型请求、Electron 打包或 VM 实机验收。下一次评审请提交首批代码、类型检查、迁移测试和真实联调结果。

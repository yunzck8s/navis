# Navis v3 设计评审报告

**评审日期**　2026-12-17　　**评审对象**　Pi 运行时替换与设计系统升级方案

**评审意见：保留技术方向，退回实施方案修订。** 建议继续进行隔离的 Phase 0 技术验证，暂缓冻结 IPC 契约和全面切换运行时。当前最紧迫的两项风险是 VM 编辑可能丢失文件尾部，以及开发集群的授权可能被生产集群复用。

共 18 项发现，其中 P0 两项、P1 十一项、P2 五项。建议更新[总计划第 190–191 行](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L190)的评审状态，保留历史记录，追加本轮发现及处理结论。

| 级别 | 编号 | 建议处理时间 |
| --- | --- | --- |
| P0 | R01–R02 | 优先修订安全边界。相关路径启用前通过数据完整性和跨环境授权测试 |
| P1 | R03–R13 | 冻结受影响的接口前明确行为，相关功能合入前通过回归测试 |
| P2 | R14–R18 | 纳入对应阶段的迁移、可访问性和发布检查 |

## 审查范围与证据

- [任务索引](../../tasks/todo.md#L4)与[总实施计划](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md)
- [Pi 运行时替换架构](2026-12-17-pi-runtime-replacement.md)与[Cowork × Pi 交互规范](2026-12-17-pi-cowork-interaction-spec.md)
- [视觉设计系统](2026-12-17-navis-visual-design-system.md)与[动效及通知规范](2026-12-17-navis-motion-and-feedback-spec.md)

本报告依据评审时的工作区源码、四份规范中的示例、Pi 1.10.0 与 Sonner 2.0.8 发布包源码。行号对应评审时版本，仓库链接相对于本文件。每项的“依据”列出已核对的行为，“验收”列出建议补做的测试。新运行时尚未完整集成，未执行安装包构建、真实集群变更、端到端迁移或实机帧率测试。

## 一、数据与审批安全

### R01 · P0 · VM 大文件编辑可能截断原文件

**依据。** [运行时 `3.3，L302–307](2026-12-17-pi-runtime-replacement.md#L302) 让 `edit` 复用一次最多请求 10 MiB 的 `readFile`。guestd 将请求[限制在 8 MiB](../../services/guestd/internal/daemon/fs_ops.go#L305)，并[返回 `truncated`](../../services/guestd/internal/daemon/fs_ops.go#L363)。Pi 发布包 `dist/core/tools/edit.js:114–127` 用读到的内容计算新全文。guestd 在允许覆写时使用 [`O_TRUNC`](../../services/guestd/internal/daemon/fs_ops.go#L449)。

**影响。** 在可覆写目录中修改一个 9 MiB 文本文件的第一行，若忽略 `truncated`，写回时可能丢失最后 1 MiB。前端仍可能显示编辑成功。

**建议修订。** 编辑前必须确认读取完整。最简单的方案是遇到截断就拒绝写回并给出明确原因。若需支持大文件，按字节偏移分块读取，校验总长度与文件版本后再写入。

**验收。** 在 8 MiB 以下、恰好 8 MiB 和 9 MiB 的文件末尾放入唯一标记，仅修改首行。成功时除预期改动外其余字节完全一致，拒绝时原文件哈希不变。

### R02 · P0 · K8s 生产集群可能复用开发集群的授权

**依据。** [交互 L134](2026-12-17-pi-cowork-interaction-spec.md#L134) 与 [L514](2026-12-17-pi-cowork-interaction-spec.md#L514) 要求 PROD 变更逐次确认。现有 [Go 授权缓存](../../services/ops-daemon/internal/policy/gate.go#L154) 仅按 `sessionID + ":" + toolName` 查询。[`k8s_scale`](../../services/ops-daemon/internal/mcp/k8s_tools.go#L554) 传入了 `ClusterID`，未对生产目标设置风险升级。

**影响。** 同一会话在开发集群对扩缩容选择“本会话允许”后，转向生产集群调用同一工具，可能在 Go 层直接命中缓存，界面没有机会要求用户确认。这是现有策略的缺口，建议独立于 Pi 迁移处理。

**建议修订。** 在 Go 查询授权缓存前，基于实际操作目标和可信环境信息判定生产风险。按会话、集群和工具隔离授权。生产变更不得读取或写入自动授权，服务端应拒绝相应的 `allow_always` 决策。

**验收。** 用测试环境模拟同一会话依次访问开发集群 A、开发集群 B 和生产集群。A 的授权不得适用于 B，生产集群连续两次调用均要求确认。直接向审批接口提交生产变更的 `allow_always` 也必须失败。

### R03 · P1 · 只读 Cron 仍可能触发交互审批

**依据。** [运行时 L650–670](2026-12-17-pi-runtime-replacement.md#L650) 和 [L825–830](2026-12-17-pi-runtime-replacement.md#L825) 按工具注解筛选，随后让 Navis MCP 直达 Go。部分工具在收到具体参数后才决定最终风险。

| 标记为只读的工具 | 会升级风险的请求 |
| --- | --- |
| [`k8s_get_resource`](../../services/ops-daemon/internal/mcp/k8s_tools.go#L222) | 请求查看 Secret 明文 |
| [`ssh_sftp_read_text`](../../services/ops-daemon/internal/mcp/ssh_tools.go#L393) | 读取凭据等敏感路径 |
| [`ssh_exec_readonly`](../../services/ops-daemon/internal/mcp/ssh_tools.go#L437) | 命令未通过只读校验 |

**建议修订。** 将可信的只读会话身份传至 Go，按最终风险判定，任何需要交互审批的调用均直接拒绝。对第三方 MCP 设置明确的可信范围，避免仅依靠工具自报的 `readOnlyHint`。同样覆盖只读子 Agent。

**验收。** 对上表三类请求分别验证零执行、零审批卡、立即返回拒绝原因。合法巡检仍可完成，切换权限模式不能解除只读限制。

### R04 · P1 · Worker 可能继承宿主机真实凭据

**依据。** [运行时 L461](2026-12-17-pi-runtime-replacement.md#L461) 依靠 Provider 命名空间避免凭据回退。[Main 创建进程](../../apps/desktop/src/main/index.ts#L84) 时没有指定 `env`。[Electron 文档](https://www.electronjs.org/docs/latest/api/utility-process#utilityprocessforkmodulepath-args-options) 说明该参数默认继承 `process.env`。清洗后续 Bash 子进程环境无法清除 Worker 启动时已继承的变量。

**建议修订。** 在 Main 创建 Agent Worker 时显式构建最小环境变量集合，保留运行及环回代理必需配置。将这项改动列入 Phase 0 的进程启动验证。

**验收。** 在宿主环境设置无效的测试凭据标记，验证 Worker 和其子进程均无法读取这些标记。仅记录断言结果，确保模型请求仍通过预期租约完成。

### R05 · P1 · WebFetch 改名后跳过首次外网访问确认

**依据。** [运行时 L151](2026-12-17-pi-runtime-replacement.md#L151) 计划复用风控策略，[L337](2026-12-17-pi-runtime-replacement.md#L337) 将工具改名为 `webfetch`。[交互 L512](2026-12-17-pi-cowork-interaction-spec.md#L512) 要求首次访问外网域名时确认。现有 [`evaluateToolRisk`](../../apps/desktop/src/workers/agent/toolRiskPolicy.ts#L789) 和 [`approvalScope`](../../apps/desktop/src/workers/agent/toolRiskPolicy.ts#L605) 对旧名有大小写特判。

实际调用现有风控函数，在 `ask` 模式、未记忆授权、相同公开 URL 下，`WebFetch` 返回 `needsApproval=true`，`webfetch` 返回 `false`。

**建议修订。** 风险判断和授权键生成共用工具名规范化逻辑。明确按域名或完整 URL 授权，并让界面文案与实际授权范围一致。

**验收。** 新旧名称首次访问均需确认。允许一个目标后，访问授权范围以外的目标仍需确认。

### R06 · P1 · 审批改参后缺少完整校验，成功事件发出过早

**依据。** [运行时时序图 L551](2026-12-17-pi-runtime-replacement.md#L551) 要求二次风控。[实现示例 L716–758](2026-12-17-pi-runtime-replacement.md#L716) 先发送 `approval.resolved`，随后只检查 `bash.command` 是否为字符串，再原地覆盖参数。其他工具的参数结构、目标路径和风险变化缺少统一验证。

**建议修订。** 将 Channel B 流程改为校验完整工具 Schema、重新计算风险与权限、必要时重新确认、发布准确审批终态、执行。修改后的参数禁止记入自动授权。Channel A/C 在服务端或 Main 拒绝改参。

**验收。** 覆盖非法字段、受限路径、风险升级和有效改参。无效改参不得执行或广播已批准。有效改参仅执行一次，审计信息能够关联原参数和最终参数。

### R07 · P1 · Go 审批取消缺少完整终态通知

**依据。** [运行时 L568](2026-12-17-pi-runtime-replacement.md#L568) 要求拒绝、超时、Stop 都能即时清卡。[Go 审批逻辑](../../services/ops-daemon/internal/policy/gate.go#L214) 对超时发布事件，调用方取消时仅写入拒绝并返回。[Main 事件处理](../../apps/desktop/src/main/opsDaemonClient.ts#L1902) 当前消费审批申请。[总计划 L102–105](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L102) 只安排了上层透传。

**建议修订。** 将 Go 终态广播、Main 订阅与映射纳入同一任务。明确定义 `approvalId` 与 `toolCallId` 的关联，区分拒绝、取消和超时，按审批 ID 幂等收敛。修改 Go 后按仓库要求执行 `npm run build:go`。

**验收。** 分别测试正常决策、超时、Stop、跨工作区决策和 Stop 与批准同时发生。每个审批只有一个有效终态，所有视图的卡片与计数一致。

## 二、Pi 集成与交互契约

### R08 · P1 · 决策 3A 的安装要求与 Pi 依赖冲突

**依据。** [总计划 L183](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L183) 要求 Phase 0–3 不安装 Codemode 和 QuickJS。[运行时 L795](2026-12-17-pi-runtime-replacement.md#L795) 写的是“不直接安装”。本机发布包与 [Pi 1.10.0 的生产依赖清单](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/package.json) 均包含 `@earendil-works/pi-codemode@1.10.0` 和 `quickjs-wasi@3.6.2`。禁用内置扩展无法阻止 npm 解析这两项依赖。

**建议修订。** 保留推迟启用的决策，将 Phase 0–3 的目标统一为 Navis 不直接声明、不启用、不向模型暴露 Codemode。单独记录传递依赖与打包增量。若必须从交付物中完全排除，需重新评估依赖方案与打包方式。

**验收。** 干净安装后分别检查依赖树、打包文件清单、实际启用扩展和模型可调用工具。确认应用在目标 Fuses 配置下可正常启动。

### R09 · P1 · 子 Agent 的受控工具会被空允许列表过滤

**依据。** [运行时 L913–924](2026-12-17-pi-runtime-replacement.md#L913) 同时传入 `noTools: "all"` 和 `customTools: roleTools`。在未指定 `tools` 时，[Pi SDK](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/sdk.ts) 将前者转换为空允许列表。发布包 `dist/core/agent-session.js:3036–3045` 也对自定义工具应用该过滤器。

**建议修订。** 评估使用 `noTools: "builtin"` 配合受控自定义工具，或显式传入角色允许列表。核对最终注册与激活的工具及其实现来源，避免同名工具意外回退到默认宿主机实现。

**验收。** Explore、Plan、Review 均能实际调用受控读取工具，无法写入或递归派生。General 可以走受控审批写入。逐角色断言工具清单，并分别在 Local 和 VM 模式执行一次真实读取。

### R10 · P1 · 固定文件名、活跃分支与 Fork 的持久化假设有误

**依据。** [运行时 L1058–1095](2026-12-17-pi-runtime-replacement.md#L1058) 与 [Pi SessionManager](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/session-manager.ts) 存在以下差异。

| 操作 | Pi 1.10.0 实际行为 | 需要补充的设计 |
| --- | --- | --- |
| `SessionManager.create(rootDir, workspaceDir)` | 生成带时间戳和会话 ID 的文件名 | 显式绑定 `pi-session.jsonl` 路径，统一新建、迁移和重开流程 |
| `branch(entryId)` | 仅修改内存指针，重建索引时默认指向最后一条记录 | 从 `session.json` 校验并恢复 `activeLeafId`，再构建会话上下文 |
| `createBranchedSession(entryId)` | 更新当前管理器的会话 ID、文件路径和条目集合 | 用独立管理器和工作区承接 Fork，保持源会话的写入目标不变 |

**验收。** 创建两个分支，切回旧分支后不再发送消息，立即重启并验证所选分支与模型上下文。Fork 后分别在源会话和新会话发消息，核验两个文件的新增记录、会话 ID 和检索归属。

### R11 · P1 · 重新生成、Follow-Up 和 Stop 的回合边界不一致

**依据。** [运行时 L503](2026-12-17-pi-runtime-replacement.md#L503) 在 `agent_settled` 时发送 `turn.done`，[L1140](2026-12-17-pi-runtime-replacement.md#L1140) 允许在 `agent_end` 时出队，[交互 L661、691](2026-12-17-pi-cowork-interaction-spec.md#L661) 要求等 `turn.done`。现有 [Renderer Transport](../../apps/desktop/src/renderer/src/lib/chat/electronIpcChatTransport.ts#L447) 收到完成事件即解除订阅。下一轮可能混入前一轮或丢失开头。

另有两处边界需要同时修订。

- [重新生成 L1073](2026-12-17-pi-runtime-replacement.md#L1073) 直接调用 `session.agent.continue()`，绕过 [AgentSession](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/agent-session.ts) 负责触发 `agent_settled` 的外层流程，存在漏发完成事件的风险。
- [Stop 与删除 L1144–1145](2026-12-17-pi-runtime-replacement.md#L1144) 一处要求显式恢复，另一处删除单条就清除暂停标记。暂停时剩余条目可能被意外发送。

**建议修订。** 由单一协调器负责出队。明确每轮标识、完成事件和下一轮订阅就绪的先后顺序，重试与正常发送共享终止语义。暂停期间允许删除、编辑和重排，保留剩余条目的暂停状态。无活动回合时拒绝转为 Steer。

**验收。** 连续排队两条、触发自动重试和手动重新生成，验证每轮仅有一个终态，首段不丢失，消息不重复。另测 Stop 后删除第一条、重排、等待，直到显式恢复才发送下一条。

### R12 · P1 · Sonner 具名容器会过滤未指定目标的通知

**依据。** [动效 L1269](2026-12-17-navis-motion-and-feedback-spec.md#L1269) 唯一容器指定 `id="navis-main-toaster"`。[普通通知与 Promise 封装 L1518–1584](2026-12-17-navis-motion-and-feedback-spec.md#L1518) 只设置通知自身的 `id`。[Sonner 2.0.8](https://github.com/emilkowalski/sonner/blob/v2.0.8/src/index.tsx#L593-L598) 的具名容器仅呈现 `toasterId` 与容器 ID 匹配的通知。

**建议修订。** 单容器直接移除容器 `id`。若保留具名容器，所有发送和更新入口统一指定 `toasterId`。通知自身的 `id` 继续用于去重与状态更新。

**验收。** 真实挂载 `NavisToaster`，检查普通错误、加载转成功、加载转失败及“AI 诊断”按钮。断言用户可见内容与操作结果，不能只检查[测试镜像数组](2026-12-17-navis-motion-and-feedback-spec.md#L1243)。

### R13 · P1 · 工作区保活后隐藏审批卡仍可能响应快捷键

**依据。** [动效 L654–707](2026-12-17-navis-motion-and-feedback-spec.md#L654) 使用 `inert` 隐藏保活工作区。[交互 L580–581](2026-12-17-pi-cowork-interaction-spec.md#L580) 要求首卡响应快捷键。现有 [CoworkWorkspace](../../apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx#L832) 按卡片顺序设置 `isPrimary`，[ApprovalCard](../../apps/desktop/src/renderer/src/components/ApprovalCard.tsx#L125) 在 `window` 监听按键。隐藏 DOM 时，这类监听仍可触发。

**建议修订。** 统一确定当前可见且激活的审批 ID。切换工作区、打开抽屉或进入参数编辑时同步变更按键归属，明确审批与 Composer、终端、编辑器共用快捷键的优先级。

**验收。** Cowork 有未决审批时切到 SSH 或 K8s，关闭其他弹层或在编辑器按快捷键，不得处理隐藏审批。打开审批抽屉后，一次按键最多影响当前目标卡片。

## 三、迁移、视觉与发布验收

### R14 · P2 · 历史审批已决但缺少工具结果的记录可能丢失语义

**依据。** [运行时 L1090](2026-12-17-pi-runtime-replacement.md#L1090) 拟忽略已完成的审批响应。旧版 [transcriptStore.ts L43–78](../../apps/desktop/src/workers/agent/transcriptStore.ts#L43) 已专门修复有审批决定、无工具结果的历史记录。

**建议与验收。** 迁移时按 `approvalId` 和 `toolCallId` 对账。拒绝的保留拒绝原因，已批准却缺结果的标记为“执行结果未知，禁止自动重试”。覆盖拒绝、同意但无结果、已有结果三类历史样本，重复启动不得补写重复结果或重新执行工具。

### R15 · P2 · 降低透明度的样式可能被聚焦态覆盖

**依据。** [视觉 L586–613](2026-12-17-navis-visual-design-system.md#L586) 的聚焦材质选择器优先级为 `(0,2,1)`，暗色为 `(0,3,1)`。系统降低透明度和应用纯色规则只有 `(0,1,1)`，同一层叠上下文中后写也无法覆盖。

**建议与验收。** 使用 `:where()` 降低材质规则优先级，或仅在用户及系统均允许时启用透明。覆盖明暗色、聚焦与失焦、系统与应用两种开关。任一开关要求实色时检查计算样式与实际窗口背景。

### R16 · P2 · 旧主按钮直接套用新暗色变量会导致对比度不足

**依据。** [视觉 L487–494](2026-12-17-navis-visual-design-system.md#L487) 对文字强调色与按钮实底色做了区分。[现有按钮样式](../../apps/desktop/src/renderer/src/styles/globals.css#L472) 仍用 `--accent` 和 `--accent-hover` 配白字，[审批按钮](../../apps/desktop/src/renderer/src/components/ApprovalCard.tsx#L400) 正在使用该类。按规范 OKLCH 值换算，白字对比度约为 **2.15:1** 和 **1.81:1**，低于普通文字 4.5:1 的验收要求。

**建议与验收。** 引入新变量时同步将白字主按钮迁至 `--accent-solid` 和 `--accent-solid-hover`。按实际渲染颜色检测发送、保存和批准按钮的默认与悬停状态，两种主题均应通过。

### R17 · P2 · 启动时五套字体全部加载的验收容易误报

**依据。** [总计划 L86](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L86) 要求离线启动后五套字体均为 `loaded`，而[字体决策 L178](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L178) 使用按需加载。没有出现在首屏的字族和中文分片可能尚未请求。

**建议与验收。** 分开检查安装包资源完整性、首屏实际字形与五套字体可加载性。在断网打包环境中用代表性中英文样本显式加载对应字体、字重和分片，检查真实渲染字体、资源错误和包体增量。无需为通过验收预加载全部分片。

### R18 · P2 · ADR 的决策时点晚于运行时切换

**依据。** [总计划 L5](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L5) 将 ADR-0004 安排在 Phase 4，而 Phase 1 已开始引入替代内核。[仓库编码标准 L31–32](../../CODING_STANDARDS.md#L31) 仍约束 AI SDK 版本和 Worker 行为。

**建议与验收。** 在正式切换 Worker 前完成 ADR 决策，写清保留的 Renderer 边界、旧引擎回退条件、迁移与撤回策略。Phase 4 再归档验证结果。核对 ADR、编码标准、依赖清单和静态检查规则一致。

## 四、建议的修订顺序

| 阶段 | 方案方建议交付物 | 对应发现 |
| --- | --- | --- |
| 安全修订优先 | VM 完整读写策略、生产授权隔离规则、Go 与 Main 改动清单 | R01–R07 |
| Phase 0 双轨验证 | A 轨验证依赖、角色工具、持久化与回合结束。B 轨验证通知、审批快捷键、材质与离线字体 | R08–R13、R15–R17 |
| IPC 冻结前 | 补齐只读身份、审批终态、分支恢复与队列暂停的事件顺序、错误路径及契约测试 | R03、R06–R07、R10–R11、R13 |
| 正式切换前 | 迁移样本与回退演练、ADR 决策、剩余问题的验证记录 | R14、R18 |

**既有决策建议。** 保留 1B 离线中文字体和 2A 双轨并行。3A 保留延后启用意图，统一安装与运行时表述。总计划各阶段合计约 15–20 个工作日，建议在 Phase 0 验证后，结合 Go 策略改动、迁移测试和双平台打包结果重新估算。

**复审时请按编号反馈。** 每项注明采纳、替代方案或暂缓理由，并附修订位置与验证结果。尚未实施的项目可先提供验收用例和计划阶段，保留“待验证”状态。请同步更新总计划与对应专项规范，尤其是与正文不一致的示例代码和验收条件。

# Navis v3 设计复审报告（第二轮）

2026-12-17 · 对照[首轮报告](2026-12-17-pi-harness-and-design-system-review.md)与[总计划第五节](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L209)逐项复审

**结论：可以启动隔离的 Phase 0 验证，暂缓执行 0.3 契约冻结和正式切换。** 两项已确定的工程决策均已落实。R01 在 VM 读取截断时拒绝编辑，不改 guestd。R08 保留上游传递依赖，逻辑禁用 Codemode，不 Fork Pi。

首轮 18 项均有回应。其中 **8 项原问题在设计层可通过，10 项仍需补充**。另有三项新增风险，最紧急的是审批扩展加载失败后，Worker 仍可能在没有 Channel B 审批的情况下启动。建议将[总计划 L6](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L6)的“已逐项闭环修订”更新为“已逐项回应，第二轮待修订”，保留原有历史记录。

## 复审范围与判定方式

| 本轮基线 | 行数 |
| --- | ---: |
| [总实施计划](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md) | 234 |
| [Pi 运行时替换架构](2026-12-17-pi-runtime-replacement.md) | 2,016 |
| [Cowork × Pi 交互规范](2026-12-17-pi-cowork-interaction-spec.md) | 1,177 |
| [视觉设计系统](2026-12-17-navis-visual-design-system.md) | 1,184 |
| [动效与通知规范](2026-12-17-navis-motion-and-feedback-spec.md) | 1,930 |

复核了工作区源码、Pi 1.10.0 与 Sonner 2.0.8 的 npm 发布包、Go MCP SDK v1.9.1。另从规范提取 R09 和 R13 的 TypeScript 函数，使用受控输入在 Node 中独立运行，结果见下文。行号均以本轮基线为准。

“设计通过”表示首轮指出的核心问题已有可行修订。功能仍需实施验证。本轮未运行新引擎端到端联调、真实集群操作、安装包构建或实机 UI 测试。P0 表示必须在启用受影响路径前解决，P1 表示需在相关接口冻结或功能合入前处理，P2 表示需补齐实现或验收细节。

## 一、首轮问题处置表

| 编号 | 复审结论 | 依据与剩余工作 |
| --- | --- | --- |
| R01 | 设计通过 | [运行时 L381–402](2026-12-17-pi-runtime-replacement.md#L381) 已分离普通读取与编辑读取，截断硬拒并断言零写回。落地时补齐 [HostToolBridge 返回类型](../../apps/desktop/src/workers/agent/hostToolBridge.ts#L164)的 `isDir`、`mtimeMs`，[Main 已有值](../../apps/desktop/src/main/vmClient.ts#L669)。 |
| R02 | 设计通过 | [运行时 L1208–1218](2026-12-17-pi-runtime-replacement.md#L1208) 已覆盖查缓存前识别 PROD、跨目标隔离、服务端拒绝记忆授权。建议增加环境信息查询失败时禁用自动授权的测试。 |
| R03 | 待修订 · P1 | 只读身份未覆盖独立 MCP 租约和父子作用域，见第二节。 |
| R04 | 待修订 · P1 | 白名单仍直接复制可能含凭据的代理 URL。 |
| R05 | 待修订 · P1 | 工具别名已修，跨源重定向未纳入授权。 |
| R06 | 待修订 · P1 | 已有二次风控，缺少审批参数版本与校验失败的跨进程回传。 |
| R07 | 待修订 · P1 | Go 终态竞争已纳入设计，Stop 传输机制和调用 ID 注入仍未对齐 SDK。 |
| R08 | 设计通过 | [总计划 L54](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L54)与[运行时 L1948](2026-12-17-pi-runtime-replacement.md#L1948) 已分开检查直接声明、传递依赖、解包和实际启用情况。包体增量以打包实测为准。 |
| R09 | 待修订 · P1 | `noTools` 选项已修，工具来源断言检查的仍是输入清单。 |
| R10 | 待修订 · P1 | 固定文件名、重启恢复和独立 Fork 已改善。点击用户节点时 SDK 会选中父节点。 |
| R11 | 待修订 · P1 | 正常回合与暂停规则已改善。启动失败仍可能丢队首和完成信号。 |
| R12 | 待修订 · P2 | 已移除具名容器，异步错误操作、无障碍和测试仍有缺口。 |
| R13 | 待修订 · P1 | 已集中处理快捷键，但示例仍可能选错审批卡，旧监听移除过晚。 |
| R14 | 设计通过 | [运行时 L1770–1780](2026-12-17-pi-runtime-replacement.md#L1770) 已明确四类历史结果对账与重复启动幂等。 |
| R15 | 设计通过 | [视觉 L641 起](2026-12-17-navis-visual-design-system.md#L641) 已降低材质规则优先级。建议把 [Phase 0](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L103) 的样式验证与 [Phase 1 接入原生材质](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L125)后的实机验证分开。 |
| R16 | 设计通过 | [视觉 L710 起](2026-12-17-navis-visual-design-system.md#L710) 已将实底白字按钮与 Token 同步迁移。复算的 12 组中最低约 4.52:1，接近 4.5:1，仍需检查渲染态。 |
| R17 | 设计通过 | [视觉 L857 起](2026-12-17-navis-visual-design-system.md#L857) 已改为资源、首屏、显式加载样本三段验证。 |
| R18 | 设计通过 | [总计划 L94–104](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L94) 已前移 ADR-0004 与编码标准更新，正式切换前需实际批准并验证。 |

## 二、Standards · 安全与跨进程契约

### R19 · 新增 P0 · 审批扩展加载失败时必须停止会话启动

**依据。** [运行时 L1453–1504](2026-12-17-pi-runtime-replacement.md#L1453) 加载内联审批扩展后直接创建子会话，只取出 `session` 并校验工具清单。Pi 的 [ResourceLoader](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/resource-loader.ts#L1103) 会捕获内联扩展工厂异常并记录到 `errors`。发布包 `dist/core/sdk.js:322–327` 将 `extensionsResult` 随会话返回。`dist/core/agent-session.js:398–402` 在没有 `tool_call` 处理器时直接返回，不阻止工具执行。

**影响。** 若审批扩展初始化抛错，但工具注册成功，General 子 Agent 可能继续执行需要人工确认的 Channel B 调用。即使所有工具名和实现都正确，R09 的断言也无法证明审批处理器已安装。这是按当前蓝图推导的失效路径，尚未在集成版本复现。

**修订与验收。** 主会话和子会话都要确认必需的审批扩展已成功注册，启动和重新加载均检查加载错误及处理器就绪状态。无法确认时中止该会话并释放资源。注入审批扩展工厂异常以及“其他扩展正常、审批处理器缺失”两种故障，断言不会进入模型回合，受控写入与 Shell 执行次数均为零。

### R03 · 只读身份必须覆盖所有 MCP 入口

[运行时 L1264–1266](2026-12-17-pi-runtime-replacement.md#L1264) 只说明 `/api/leases`，而 [Main](../../apps/desktop/src/main/coworkManager.ts#L2627) 还会申请独立的 [`/api/mcp-leases`](../../services/ops-daemon/internal/api/server.go#L418)。[现有校验器](../../services/ops-daemon/internal/api/server.go#L114) 只返回会话 ID。[无密本地模型](2026-12-17-pi-runtime-replacement.md#L447)允许使用哨兵值，[子 Agent 蓝图](2026-12-17-pi-runtime-replacement.md#L1444)却直接拿模型令牌连接 MCP，且在申请租约后才构造子任务作用域。

**修订与验收。** 先分配任务身份。两个租约入口都绑定可信的工作区归属、任务作用域和只读标志。无密模型也要取得有效的 MCP 租约，禁止把模型哨兵传给 MCP。临时只读任务不能永久改写父会话权限。明确处理[请求头与租约身份不一致、子任务查不到工作区](../../services/ops-daemon/internal/mcp/server.go#L137)的情况。以同一父会话并发运行 Explore 和 General，再以无密本地模型跑 Cron。验证两者读取正确工作区，Explore 与 Cron 风险升级时立即拒绝，General 仍可经正常审批执行。

### R04 · 环境变量白名单仍可能传递代理凭据

[运行时 L562–578](2026-12-17-pi-runtime-replacement.md#L562) 原样复制大小写两套 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`。这些值可能包含用户名和密码，[子进程环境清洗](../../apps/desktop/src/workers/agent/executionBackend.ts#L175)也不会按 URL 内容过滤。

**修订与验收。** 带认证信息的代理由可信宿主层处理，Worker 仅接收确有必要且不含凭据的配置。加入带测试身份标记的代理 URL、大小写变体与无认证代理用例，验证 Worker、子 Shell 和日志均无凭据标记，环回连接仍正常。

### R05 · 源站授权应覆盖重定向的每一跳

[交互 L373](2026-12-17-pi-cowork-interaction-spec.md#L373) 要求跨源重新确认。[运行时 L792–816](2026-12-17-pi-runtime-replacement.md#L792) 只检查初始 URL。[现有抓取实现](../../apps/desktop/src/workers/agent/webFetch.ts#L92) 默认跟随跳转，验证公开地址和协议降级后就请求下一跳。已批准 A 并不代表用户已批准 B。

**修订与验收。** 在发出下一跳请求前比对 Origin，跨源未获授权时停下并要求确认。测试同源跳转、跨源跳转拒绝与批准，拒绝时第二个源站收到零请求。另需统一[交互 L533](2026-12-17-pi-cowork-interaction-spec.md#L533)的 `:8443` 示例与[当前禁止非默认端口的规则](../../apps/desktop/src/workers/agent/webFetch.ts#L36)，建议保留既有端口限制。

### R06 · 二次确认必须对应用户看到的参数版本

[运行时 L1012–1018](2026-12-17-pi-runtime-replacement.md#L1012) 全程复用审批 ID。[L1090–1114](2026-12-17-pi-runtime-replacement.md#L1090) 把没有新参数的同 ID 批准视为当前确认。若 A 视图把参数改为高风险版本，B 视图基于旧参数提交的允许请求随后到达，Worker 无法区分旧批准和显式二次确认。

此外，[Main](../../apps/desktop/src/main/coworkManager.ts#L1646) 转发前即删除未决项，[Renderer](../../apps/desktop/src/renderer/src/store/useAppStore.ts#L1712) 乐观移卡。[蓝图 L1133–1145](2026-12-17-pi-runtime-replacement.md#L1133) 使用可选回调报告验证失败，[冻结清单](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L95)未定义如何把失败传回原卡。

**修订与验收。** 保留稳定的 `approvalId`，为每版待确认参数增加 `revision` 或一次性确认标识。决策回传版本和明确动作，拒绝过期决策。Channel B 只在 Worker 发布权威终态后移卡，校验错误和重确认状态原位更新。测试旧视图迟到批准、非法参数后再次提交、重复确认和 Stop 并发，确保旧批准不能执行新参数。

### R07 · Stop 必须真正取消 Go 正在等待的调用

[运行时 L1296](2026-12-17-pi-runtime-replacement.md#L1296) 假设停止时同时发出 `notifications/cancelled` 并中断 HTTP。实际行为取决于协议版本。

- [Pi Streamable HTTP](https://github.com/earendil-works/pi/blob/v1.10.0/packages/mcp/src/transports/streamable-http.ts#L299) 在 `2026-07-28` 无状态协议下直接跳过该通知，通过中止 HTTP 请求取消。旧协议的发送路径不会以相同方式把单次取消信号绑到 POST。
- [Go SDK v1.9.1](https://github.com/modelcontextprotocol/go-sdk/blob/v1.9.1/mcp/streamable.go#L210) 的请求取消传播需要相应协议和配置。[现有服务](../../services/ops-daemon/internal/mcp/server.go#L98) 仅设 `Stateless: true` 和 `JSONResponse: false`，每次 POST 的临时会话彼此独立。单独发通知不能证明原等待器已退出。
- Pi 发布包 `dist/client.d.ts:38–43,114,149` 的 `callTool` 选项没有任意请求级 `_meta` 或自定义 Header。需指定可靠的调用 ID 传递方式，例如通过 `request("tools/call", params, options)` 在协议参数层携带 `_meta` 并校验结果，或由受控传输适配器逐请求注入。

**修订与验收。** 明确两端协议配置与取消路径。采用新版时验证 Go 的 `PropagateRequestCancellation`，兼容旧版时明确如何定位并取消原调用。把“必发某条通知”改成可观察结果。两个同名调用同时等待审批，只停止其中一个，验证对应 Go 等待器及时退出、无误执行、只有一个终态，另一项不受影响。统一[总计划 L149](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L149)的“三态”与契约中的四种终态。

## 三、Spec · 工具、会话和交互行为

### R09 与 R13 · 直接运行规范示例的结果

从[运行时 L1388–1425](2026-12-17-pi-runtime-replacement.md#L1388)和[动效 L1268–1307](2026-12-17-navis-motion-and-feedback-spec.md#L1268)提取函数，去除 TypeScript 类型后在独立 Node 上下文运行。会话对象只提供工具查询接口。快捷键测试使用非输入控件，未开启其他弹层，`isShortcutSuppressedTarget` 返回 `false`。这些结果针对示例函数，不代表已在桌面端触发实际操作。

| 用例 | 输入 | 期望 | 实际 |
| --- | --- | --- | --- |
| R09-1 | 期望工具和实际工具均为空 | 拒绝启动 | 通过 |
| R09-2 | 期望 VM 的 `read`，实际为同名 Local 实现 | 拒绝启动 | 通过 |
| R13-1 | Cowork 显示 A、B，焦点在 B | B | A |
| R13-2 | SSH 审批抽屉显示 A、B，焦点在关闭按钮 | 无审批目标，Esc 仅关抽屉 | A |
| R13-3 | A 已移除但仍在 220 ms 锁定期，B 成为首卡 | 暂无目标 | B |

**R09 修订。** `noTools: "builtin"` 已处理原先自定义工具全部被过滤的问题。来源断言却遍历 `expectedTools`，只能证明传入的定义带标签。应根据角色独立指定必需工具，拒绝空集合。通过 `childSession.getToolDefinition(name)` 核验实际注册的定义、来源和执行实现。再分别用 Local 与 VM 后端完成一次受控读取，确认请求确实抵达目标后端。

**R13 修订。** 按[交互 L645–655](2026-12-17-pi-cowork-interaction-spec.md#L645)与[焦点矩阵 L1070](2026-12-17-pi-cowork-interaction-spec.md#L1070)区分 Cowork 当前聚焦卡、抽屉卡片和非卡片区域。220 ms 锁定应覆盖整次快捷键交接，不能依赖上一张卡仍在列表中。[Phase 1 开启保活](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L127)时同步移除[原定 Phase 2 才删除的旧监听](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L149)。补测连按、切区和抽屉关闭，检查最终审批 ID 和调用次数。

### R10 · 点击历史用户节点可能回到父节点

[运行时 L1762](2026-12-17-pi-runtime-replacement.md#L1762) 直接调用 `navigateTree(targetEntryId)`，[交互 L849–874](2026-12-17-pi-cowork-interaction-spec.md#L849) 承诺点击节点无损切换。[Pi 的目标解析函数](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/agent-session.ts#L385) 对用户消息和 `custom_message` 返回父节点及 `editorText`。首条用户消息的父节点还可能为空。立即持久化会把这个结果带到下次重启。

**修订与验收。** 将“编辑历史消息”和“查看分支”分开。查看用户分支时先解析该分支要展示的实际叶节点，处理导航取消与编辑文本。分别点击首条用户消息、编辑重发的兄弟分支和助手回复，不发新消息直接重启，比对界面、持久化叶节点和下一次模型上下文。

### R11 · 已握手的下一轮仍可能启动失败

[运行时 L1828–1837](2026-12-17-pi-runtime-replacement.md#L1828) 在 Renderer 确认订阅后先弹出队首，再调用 `session.prompt()`。Pi 发布包 `dist/core/agent-session.js:1761–1785、1534–1543` 显示，模型认证和启动准备可能在进入 `agent_settled` 所在的清理流程之前失败。此时订阅已建立，内容已移除，却没有正常回合终态。

**修订与验收。** 先把队首标为“启动中”，在 `preflightResult("started")` 或等价启动确认后提交出队。启动前失败时保留消息及附件、暂停队列、按 `turnId` 幂等结束订阅并显示原因。启动后失败不得盲目重发。覆盖租约过期、准备阶段抛错、重复握手、握手后立即 Stop 和恢复重发。

### R12 · 异步错误通知丢失操作按钮，测试未覆盖该入口

[动效 L1601–1604](2026-12-17-navis-motion-and-feedback-spec.md#L1601) 要求 K8s 失败通知常驻并提供“AI 诊断”。[`navisToast.promise` L1704–1717](2026-12-17-navis-motion-and-feedback-spec.md#L1704) 只返回标题，丢弃描述和操作，也没有设置错误常驻。[DOM 用例](2026-12-17-navis-motion-and-feedback-spec.md#L1818)覆盖的是另一条 `runAsync` 路径。

**修订与验收。** 富交互场景统一改用 `runAsync`，或让 `promise` 返回含 `message`、`description`、`action`、`duration` 的对象。使用实际业务入口验证错误持续可见、按钮可点击且只执行一次。按[现有测试](../../apps/desktop/test/ui.smoke.test.tsx#L1)启用 jsdom 和 jest-dom，[项目默认环境](../../apps/desktop/vitest.config.ts#L24)为 Node。

另需明确[动效 L1775–1781](2026-12-17-navis-motion-and-feedback-spec.md#L1775)的无障碍职责。Sonner 2.0.8 发布包 `dist/index.mjs:1116–1118、1141–1147` 默认按 Esc 收起堆栈，容器为 `aria-live="polite"`。应显式实现并测试错误分级播报、关闭聚焦通知及恢复焦点，或调整验收描述。

### R20 · 新增 P1 · 同一 Profile 的并发子任务可能覆盖租约

[运行时 L496–530](2026-12-17-pi-runtime-replacement.md#L496) 用 `navis:<profileId>` 注册模型、请求头和运行时密钥。[子任务 L1444–1446](2026-12-17-pi-runtime-replacement.md#L1444) 与 [L1492](2026-12-17-pi-runtime-replacement.md#L1492) 共享管理器和 `ModelRuntime`。Pi 发布包 `dist/core/model-runtime.js:428–432、467–475、680–695` 会按 Provider 更新认证及注册信息。后注册的同 Profile 任务可能影响前一个任务的后续请求。[Go 网关](../../services/ops-daemon/internal/gateway/gateway.go#L264)按实际令牌关联会话并记账。

**修订与验收。** 让模型认证按租约作用域隔离，优先采用独立的运行时及凭据存储，或设计不会冲突且可恢复的 Provider 身份。两个同 Profile 任务交错发起多轮请求，在其中一方轮换或撤销租约后核验另一方仍正常，模型、请求头与账本归属正确。此项针对模型代理链路，MCP 身份另见 R03。

### R21 · 新增 P1 · 子任务初始化失败会占住并发名额

[运行时 L1431](2026-12-17-pi-runtime-replacement.md#L1431) 先获取并发名额，经租约、客户端、扩展、会话和工具断言等多步操作后，到 [L1584–1614](2026-12-17-pi-runtime-replacement.md#L1584) 才进入释放名额的 `try/finally`。初始化异常可跳过释放。并发上限为四时，连续四次失败就可能使后续任务一直排队。父级取消监听也在初始化后才注册，期间已发生的取消可能被漏掉。

**修订与验收。** 获取名额成功后立即进入清理保护，按已创建的资源逐项清理。每个关键异步阶段检查中止状态，确保初始化失败和取消都不启动模型。分别注入租约失败、加载异常、工具断言失败和初始化期间取消，随后第五个任务应正常启动，无残留客户端或重复终态。

## 四、建议的下一轮交付

1. **安全前置。** 先补 R19 的审批扩展故障测试，同步落实 R02 的跨环境回归、R03 的独立 MCP 租约和 R04 的代理凭据过滤。
2. **冻结 IPC 前。** 用实际 Pi 与 Go 连接验证 R07，完成 R06 的版本化审批与校验失败回传、R10 的节点选择语义、R11 的启动失败恢复。将这些用例列入 0.3 的前置条件。
3. **并行验证。** A 轨完成 R05、R09、R20、R21。B 轨完成 R12、R13，将原生材质实机验收放到接入窗口底壳后。
4. **复审反馈。** 沿用 R01–R21 编号，逐项区分“规范已更新”“示例已验证”和“集成测试通过”。尚未执行的用例保留待验证状态。

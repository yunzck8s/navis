# Navis Phase 0–4 交付代码复审

## 原生 Hyper-V 最终复验 · 2026-12-18

**本机 Windows x64 按次 UAC 模式通过。** 已用原生 Windows HCS 创建独立 Hyper-V 虚拟机，并由新安装的 Navis Cowork 0.2.0、Pi 和 MiniMax-M4 完成一次真实工具调用。下方早期报告中的镜像缺失和 HCS 权限阻断已在本机解决。内测请使用本节列出的新包。

| 场景 | 实测结果 |
| --- | --- |
| 原生冷启动 | [原生集成测试](../../services/cowork-svc/internal/vm/native_windows_test.go) 在默认配置下连续通过 3 次。每次均使用不同的 HCS VM ID，整轮用时 2.36、2.35、2.34 秒，包含握手、文件与挂载检查和停机。已去掉排查用的串口和固定启动延迟。 |
| 磁盘和客户机 | 三块 VHDX 均通过文件系统与镜像检查。Linux 下 `/dev/sdb` 只读挂载到 `/mnt/navis-bin`，`/dev/sdc` 可写挂载到 `/sessions`。通过真实 HvSocket 连接 guestd，执行命令和 UTF-8 文件写入、读取、交叉核对均成功。 |
| 超限文件 | 客户机创建 8 MiB 加 1 字节文件，读回正好 8 MiB，`truncated=true`，原文件末尾标记仍为 `Z`。编辑层拒绝写回另由 [R01 回归测试](../../apps/desktop/test/piPhase0VmAndPdf.test.ts) 覆盖。 |
| Plan9 和 FUSE | 对临时宿主目录依次执行 `ro → rw → off`。客户机能读宿主文件，只读时写入被拒，可写时创建文件并由宿主核对内容，卸载后原路径不可再读。 |
| 安装版与模型 | 新包 NSIS 安装及 4 组自检通过。普通用户启动桌面端，单独提权服务。默认目录的 `bundleReady`、`vmRunning`、`guestConnected` 全部为真。MiniMax-M4 发起一次 `bash` 请求，按 `ask` 模式仅批准 `uname -s`。收到审批完成、工具增量、工具结果和正常终态，工具和模型均返回 `Linux`，会话 `executionMode=vm`。停机后运行与连接状态均为假。 |
| 回归和清理 | `npm run build:go` 和 `npm run check` 九步通过，含 548 项 Vitest、Go 测试、vet 和二进制新鲜度检查。隔离安装已卸载，临时配置和构建发行版已删除。服务进程、NavisCoworkSvc 注册项均为 0。 |

### 本轮修复

- [HCS 调用](../../services/cowork-svc/internal/vm/hcs_windows.go) 旧代码将仍在进行的创建操作 `0xc0370103` 当成失败。现通过 ComputeCore 等待最终结果并查询 RuntimeId。[连接管理](../../services/cowork-svc/internal/vm/manager.go) 使用实际 RuntimeId，早期连接阻塞时允许有限数量的重试并回收迟到连接。默认无串口启动时不再指定不存在的 `hvc0`。
- [引导脚本](../../build/vm-image/init/navis-init) 在只读根下准备可写的挂载点，按 PATH 定位 tini。[Debian 构建流程](../../.github/workflows/build-vm-image.yml) 补入 x64 所需驱动、按标签等盘并保留 dev、proc、sys 挂载。工作流仅做了 YAML 和脚本语法检查。
- [Plan9 客户机](../../services/guestd/internal/daemon/mount_linux.go) 通过服务端下发的端口拨入主机，使用 9p FD 传输。只读属性或宿主路径变化时重新挂载，重放时保留端口。
- [会话启动](../../apps/desktop/src/main/coworkManager.ts) 在首条工具命令前创建 VM 会话目录及 uploads、outputs。修复前全新会话通过审批后报 `fork/exec /bin/sh: no such file or directory`，相同命令在重装后通过。

### 本机使用与交付范围

镜像保留在 `%LOCALAPPDATA%\Navis\vm-bundle`。使用本机 Microsoft Linux 6.6.87.2 内核和 Alpine 用户空间，运行时不依赖临时 WSL 发行版。默认目录曾返回 `0x80070005`，现只给 Hyper-V 虚拟机主体 `S-1-5-83-0` 授予四个引导文件的读取权限和 8 GiB 动态会话盘的读写权限。未改变账户组、未注册系统服务。镜像不随安装包分发。

1. 从 `apps/desktop/release/0.2.0/hyperv-acceptance/` 安装本次 NSIS，选择当前用户安装。若安装结束后已打开 Navis，先退出。
2. 在该目录的普通 PowerShell 中执行 `.\Start-NavisHyperV.ps1`。脚本校验此版本的程序哈希后，仅为服务程序发起 UAC。使用期间保留服务控制台，退出前先在 Navis 停机，再在服务控制台按 Ctrl+C。启动脚本的 `-CheckOnly` 预检已通过，联测由自动化工具使用相同的服务和客户端分权方式完成。
3. **发布边界**。本机验收使用 Alpine 镜像。未构建验证完整 Debian 发行镜像，未验证 VM 外网或办公组件。用户选择不注册常驻服务，LocalSystem 路径未验收。NSIS 和 AppX 均未签名，AppX 仅通过清单路径及 120 个文件、16,457 个数据块核验，未部署。

| 新包文件 | SHA-256 |
| --- | --- |
| `Navis Cowork Setup 0.2.0.exe` | `C0AFC355C2FA2DDF336D382CBE44B53DFFCF18A8105F43C0E9263B3A9309A99F` |
| `Navis Cowork 0.2.0.appx` | `A11E6B80C09B2EAEF2207E99ADAF99623D507D6B30058A6331A57B953FA8B3C3` |

本机证据位于 `.cache/acceptance-1797557337613/native/` 内的 `native12.log`、`hyperv-results.json` 和 `verified-smoke/phase0-smoke-report.json`。验收包、启动脚本和缓存均为本地交付物，不随 Git 分发。

## 上轮 Windows 本地模式验收 · 2026-12-18

**Windows x64 本地模式通过，可进入内部试用。原生 Hyper-V 隔离和签名发布仍待验收。** 本轮使用 Navis Cowork 0.2.0、Electron 45.7.0 和当前工作区构建。以下结论仅覆盖实测路径。

| 项目 | 结论 | 实测证据 |
| --- | --- | --- |
| NSIS 安装、启动、卸载 | 通过 | 在独立目录按当前用户静默安装，安装和卸载退出码均为 0。主程序、ASAR、daemon、服务程序与构建产物 SHA-256 一致。卸载后测试目录及注册项均已移除。 |
| 安装版启动自检 | 4/4 通过 | `isPackaged=true`，Pi 从 ASAR 运行，单页 PDF 文本提取、图片缩放、离线字体、Chromium 交互检查通过。生产 Agent Worker 就绪，Go daemon 健康，未记录未捕获异常或渲染进程退出。 |
| MiniMax-M4 真机对话 | 通过 | 通过安装版 Renderer 的 preload 接口发起只读会话，使用真实 Pi 和本机配置的模型。首轮正确返回指定码。退出整个客户端，重启后只要求复述上一轮的码，结果一致。两轮均 `completed`，均保存叶节点，重启后有两条用户消息。 |
| MiniMax-M4 真实工具调用 | 通过 | 独立只读会话中只告诉模型文件名，模型调用一次 `read`，收到成功的 `tool.result`，准确返回临时文件中的校验码。三轮均为 `local`。测试用的临时模型配置及会话数据已清理。 |
| 原生 Hyper-V VM | **受阻** | 在安装版通过服务程序的 `--console` 模式连接，`serviceConnected=true`、`hypervisorAvailable=true`。实际调用 `vm.startVM()` 返回 `-32011 VM_BUNDLE_MISSING`。前后均为 `vmRunning=false`、`guestConnected=false`。未验证系统服务注册、HCS 启动、HvSocket 和挂载。 |
| WSL2 客户机补测 | **5/5 通过，单独计入** | 临时 Alpine 客户机，内核 `6.6.87.2-microsoft-standard-WSL2`。新编译的 Linux `guestd` 使用独立网络命名空间内的 TCP 回环和真实 vmproto。执行命令、15 字节 UTF-8 往返、8,388,608 字节完整读取、8,388,609 字节截断并置标、会话外路径拒绝 `-32023` 均符合预期。临时发行版已注销，虚拟磁盘已移除。 |
| AppX | 包内校验通过，未安装 | 主程序和服务的清单路径都能在包内定位。逐块核验 AppxBlockMap 的 120 个文件、16,457 个数据块全部通过。未配置签名证书，未执行 AppX 部署。 |

### 实机暴露的问题和修复

1. **启动自检曾误报成功。** 老包的四组自检全绿，实际发送消息无事件。生产 Worker 在加载 PDF.js 时因 `DOMMatrix is not defined` 退出。[PDF 加载器](../../apps/desktop/src/workers/pi/readPdfPipeline.ts) 改为按需加载，并补齐 Electron utility 进程需要的图形对象和 worker 路径。[安装版自检](../../apps/desktop/src/main/phase0Smoke.ts) 现校验生产 Worker 就绪，并在 ASAR 探针中实际提取 PDF 文本。新增检查修复前失败、修复后通过。
2. **进程退出后会话可能持续等待，VM 回退后模式可能显示错误。** [会话管理](../../apps/desktop/src/main/coworkManager.ts) 现在会结束受影响回合、拒绝向已退出进程继续发送，并保存实际执行模式。[回归用例](../../apps/desktop/test/coworkManager.test.ts) 和安装版的本地回退结果均已核对。
3. **MiniMax-M4 曾返回 HTTP 400 / 2013。** [模型桥接](../../apps/desktop/src/workers/pi/piModelBridge.ts) 对 Anthropic 协议下的 M4 系列省略显式关闭参数，启用思考时使用 adaptive。旧配置选择关闭时，服务端仍可能返回思考内容。[请求体测试](../../apps/desktop/test/piPhase1Backend.test.ts) 覆盖 M4、M4-highspeed 及 M2.5。真实服务仅实测 M4。
4. **AppX 服务路径错误。** 实查旧包缺少清单所指的 `resources\bin\navis-cowork-svc.exe`。[清单](../../apps/desktop/build/AppxManifest.template.xml) 已指向 `app\resources\bin\navis-cowork-svc.exe`，并新增仓库检查。

`npm run check` 九步通过，86 个 Vitest 文件共 548 项测试（IPC 15 项、桌面端 533 项），Go vet、Go 测试及 daemon 新鲜度检查通过。超过 8 MiB 的编辑拒绝写回由 [VM 操作层回归](../../apps/desktop/test/piPhase0VmAndPdf.test.ts) 验证。WSL2 实测覆盖的是 guestd 的截断信号。

### 原生 VM 复验条件与产物

本机缺少 `vmlinux`、`initrd-micro`、`rootfs.vhdx` 和 `navis-bin.vhdx`，状态检查另显示 `sessiondata.vhdx` 尚未生成。当前账号查询 HCS 返回 `0x8037011B`，本机未安装有相应权限的 NavisCoworkSvc。需在具备完整镜像及服务权限的机器上验证启动、客户机握手、挂载读写、超限拒写和停机，再判定原生隔离通过。本轮未调整系统权限。

本地验收包位于 `apps/desktop/release/0.2.0/acceptance/`，均未签名。以下 SHA-256 已在复制后复核。

| 文件 | SHA-256 |
| --- | --- |
| `Navis Cowork Setup 0.2.0.exe` | `F4D0897691EB165C10F914179D017054FB7B6C4025AEF8F41175EB2AF39FFBB9` |
| `Navis Cowork 0.2.0.appx` | `343E7CF4CB5373C29AB3B6FAA4E687064BE4FC24846785DAF3CDE876F7D21A1D` |

本机证据保存在 `.cache/acceptance-1797557337613/` 下的 `acceptance-results.json`、`smoke-final/phase0-smoke-report.json` 和 `wsl-qa-1797557337613/test-results.log`。构建包和缓存不随 Git 分发。

## 上一轮修复与复验结果

**本次审查的 2 项 P0 和 5 项 P1 均已修复，仓库检查通过。** `npm run check` 九步全部通过，包含 86 个 Vitest 文件共 547 项测试（IPC 15 项、桌面端 532 项）、Go vet、Go 测试和 daemon 新鲜度检查。以下链接指向修复后的回归用例。

| 编号 | 修复及复验 |
| --- | --- |
| D1 | [会话恢复](../../apps/desktop/test/piPhase1Backend.test.ts#L997) 在完成事件前同步最终叶节点，区分缺省值和显式重置。普通、排队、分支、迁移会话均覆盖。另用临时工作区复跑重启探针，缺省指针和已保存指针均恢复 `system, user, assistant`。 |
| D2、D3 | [子任务集成](../../apps/desktop/test/piGoMcpIntegration.test.ts#L1083) 验证跟随主模型的子任务独立申请租约、注册按角色过滤的 MCP 工具、并发审批独立取消。[Main 回收测试](../../apps/desktop/test/phase1MainIntegration.test.ts#L573) 覆盖父子及兄弟租约隔离、迟到签发和重试。 |
| S1、S2 | [界面回归](../../apps/desktop/test/ui.smoke.test.tsx#L2742) 覆盖入队失败保留输入和附件、连续两条消息及重复就绪通知。[Worker 回归](../../apps/desktop/test/piPhase1Backend.test.ts#L1276) 检查受理确认、附件、回合 ID 和唯一终态。另将模拟响应延迟 16.2 秒，第 15 秒前已收到确认，文本和完成事件均为 `turn-2`。 |
| S3、S4 | [Host 审批](../../apps/desktop/test/internalSdkMcp.test.ts#L121) 覆盖目录挂载、文件删除及终态通知。[并发匹配](../../apps/desktop/test/phase2ToolsHitl.test.tsx#L569) 覆盖同一工具调用 ID 下的逆序、重复及歧义事件，Main 和 Renderer 共用匹配规则。 |

本次复验使用真实 Pi、模拟模型、真实 Go daemon、本地模拟 K8s 服务和组件测试。未复验安装包、实机 VM 或真实外部模型。以下保留修复前的审查原文及当时的行号，供回溯。

## 修复前的审查记录

2026-12-17 · [实施计划](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md) · [第五轮意见](2026-12-17-pi-harness-and-design-system-review-round-5.md) · [Phase 0 首批代码审查](2026-12-17-pi-phase-0-code-review.md)

**建议暂缓合入和发布。** 上轮两个 P0 的原反例已有修复和回归测试。本轮在正式 Pi 路径发现两个新的阻断问题。普通会话重启后，模型可能拿不到历史消息。默认配置下，子任务结束会请求吊销父会话的模型租约。另有五项 P1，涉及排队消息、审批卡和子任务工具。建议修复后按下述场景复验，再更新计划中的完成标记。

### 审查范围和证据

- 以 `8081fdf2be8ff485a06bbca7acaafd2e56055939` 为基点，检查当前工作区的已跟踪差异及相关新增文件。`git diff --shortstat HEAD` 显示 178 个已跟踪文件有变化，未跟踪的 Pi 源码、测试和设计文件另计。重点追踪 Renderer、Main、Worker 与 Go daemon 之间的实际调用，未逐项验收所有视觉效果。
- **仓库检查通过。** `npm run check` 九步全部通过。Vitest 共 86 个文件、542 项测试，含 IPC 15 项和桌面端 527 项。Go vet、Go 测试及 daemon 二进制新鲜度检查通过。
- **补充验证。** 参照 [Pi 后端测试](../../apps/desktop/test/piPhase1Backend.test.ts#L1050)，使用临时工作区、实际 `createAgentRuntimeWorkerController` 和 Pi 1.10.0，注入 `fauxProvider` 和本地 RPC 记录器。分别检查重启、子任务清理、排队事件与响应时序。审批匹配另外提取 Store 原分支执行。未连接真实模型或生产集群，未在 Electron 窗口、安装包、macOS、实机 VM 或 120 Hz 设备上复验。
- 本次只新增这份报告。下文的复现步骤可转成回归测试，尚未写入业务代码或测试套件。

### 第五轮与 Phase 0 遗留项

| 原问题 | 本轮判定 | 证据和边界 |
| --- | --- | --- |
| R03 根会话登记 | 原 P0 通过 | [Main](../../apps/desktop/src/main/coworkManager.ts#L4054) 在会话启动和两类租约申请前登记根会话，见 L4095、4138、4227。[回归测试](../../apps/desktop/test/coworkManager.test.ts#L1421) 覆盖登记顺序、父只读属性及登记失败。子任务回收另见 D2。 |
| R23 流入口与取消 | 原问题通过 | [真实 Pi 取消与压缩测试](../../apps/desktop/test/piPhase0Core.test.ts#L2218) 通过。[AbortError 与连续六次子任务监听清理](../../apps/desktop/test/piPhase0Core.test.ts#L2572) 也通过。 |
| R11 回滚与续发 | 原两个反例通过，端到端未通过 | [图片缩放后取消回滚](../../apps/desktop/test/piPhase0Core.test.ts#L1280)、[模型返回 error 及重试终态](../../apps/desktop/test/piPhase0Core.test.ts#L1514) 已覆盖。实际界面入队和派发另见 S1、S2。 |
| R06 授权决策校验 | Main 已接入，审批生命周期仍有缺口 | [Main](../../apps/desktop/src/main/coworkManager.ts#L2724) 已调用共享 Channel B 校验器。Host 终态和多卡匹配另见 S3、S4。 |
| R07 数据库裁决优先 | 原 P0 通过 | [Go 审批回归](../../services/ops-daemon/internal/policy/gate_test.go#L667) L667、785、859 覆盖数据库已拒绝、写入失败、取消及超时竞态。前端并发卡片仍需独立验证。 |

## Standards

以下四项均涉及 [CODING_STANDARDS.md 的跨层一致性要求](../../CODING_STANDARDS.md#L19)。建议在真实调用边界加测试，避免单层测试绕过消息生产者或消费者。

### S1 · P1 · R11 从界面排队的消息没有进入 Worker

**静态调用链。** [CoworkWorkspace](../../apps/desktop/src/renderer/src/components/CoworkWorkspace.tsx#L675) 调用 `enqueueFollowUp` 后立即清空草稿和附件选择。[Store](../../apps/desktop/src/renderer/src/store/useAppStore.ts#L1392) 只生成本地 ID 并修改数组。在 `apps/desktop/src` 和 `packages/ipc-contract/src` 搜索 `queue_followup`，只找到 [消息类型](../../apps/desktop/src/workers/workerMessages.ts#L181) 和 [Worker 接收端](../../apps/desktop/src/workers/pi/piSessionHost.ts#L2139)。[IPC](../../packages/ipc-contract/src/channels.ts#L60) 已有派发接口，缺少入队接口。旧自动派发已移除，当前 Store 在手动恢复时才主动调用派发，见 L1611、3224。

**影响。** 用户看到消息已排队，Worker 却没有匹配的队首。后续 [queue.updated](../../apps/desktop/src/renderer/src/store/useAppStore.ts#L2832) 用 Worker 快照覆盖本地数组，排队正文和附件引用可能一起消失。[现有后端测试](../../apps/desktop/test/piPhase1Backend.test.ts#L1168) 直接向 Worker 发消息，跳过了这段路径。

**修复与验收。** 从界面经 preload、Main 接到协调器，用同一个队列项 ID，在入队确认后清空草稿。正常结束时由下轮订阅就绪触发一次派发。通过实际输入框连续排两条含附件消息，核对编辑、重排、顺序发送、Stop 后暂停和手动恢复。入队失败须保留原输入。

### S2 · P1 · R11 派发确认等到整轮结束，流式事件沿用上一轮 ID

**实测。** 绕过 S1，先发普通消息，再直接给 Worker 发 `queue_followup`，取快照队首 ID，以 `turn-2` 派发。第一轮文本和完成事件均为 `turn-540ce49e`。第二轮两段文本仍为 `turn-540ce49e`，完成事件才是 `turn-2`。另一次将第二轮模拟模型响应延迟 16.2 秒，第 15 秒没有派发回复，第 16,217 毫秒才收到 `dispatch_next_queued_result`。

**原因与影响。** [普通发送](../../apps/desktop/src/workers/pi/piSessionHost.ts#L1355) 调用 `eventBridge.beginTurn`，[队列派发](../../apps/desktop/src/workers/pi/piSessionHost.ts#L2166) 没有同步更新 [事件桥](../../apps/desktop/src/workers/pi/piEventBridge.ts#L137)，并等待 [协调器](../../apps/desktop/src/workers/pi/queueCoordinator.ts#L595) 完成 prompt 后才回包。[Main](../../apps/desktop/src/main/coworkManager.ts#L1540) 在 15 秒返回 `WORKER_TIMEOUT`，[Transport](../../apps/desktop/src/renderer/src/lib/chat/electronIpcChatTransport.ts#L496) 收到失败会结束流并退订。慢模型或等待审批时，前端因此可能先报失败，后台仍在执行。

**修复与验收。** 在派发通过检查且首个事件发出前绑定新回合 ID，分开处理受理确认和执行终态。覆盖超 15 秒的响应、等待审批及预启动失败。要求首段至唯一终态使用同一新 ID，无误超时、重复派发或首段遗漏。

### S3 · P1 · R06 Host 审批完成后没有通知前端移除卡片

**静态调用链。** [目录授权与删除审批](../../apps/desktop/src/main/internalMcp/coworkSdkServer.ts#L353) 通过 [requestHostApproval](../../apps/desktop/src/main/coworkManager.ts#L4947) 广播 `approval.requested`。Main [处理 Host 决策](../../apps/desktop/src/main/coworkManager.ts#L2660) 时删除等待项并执行回调，L2845 的兼容分支同样处理。L2878 的同步逻辑只更新会话并保存，没有对应的 `approval.resolved`。

[Store 提交成功](../../apps/desktop/src/renderer/src/store/useAppStore.ts#L2535) 只解除提交状态，`refreshSessions` 在 L1290 只刷新会话列表。卡片依赖 L3044 的完成事件移除。因此操作已经继续，原卡仍可能显示并允许重复提交。

**修复与验收。** 由持有 Host 等待项的 Main 在决策确定后发一次终态。分别允许和拒绝目录授权、删除请求，断言回调和完成事件各一次，前端待办数与 Main 一致，其他审批卡不受影响。

### S4 · P1 · R07 两次调用共用 toolCallId 时，处理第二张卡会误删第一张

**实测。** 提取 [Store 的 approval.resolved 分支](../../apps/desktop/src/renderer/src/store/useAppStore.ts#L3046) L3046–3082，仅移除类型注解。输入同一会话按 A、B 顺序排列的两张卡，`toolCallId` 同为 `shared`，`invocationId` 分别为 `invA`、`invB`。传入 B 的拒绝事件后，实际待办为 `[]`，结果写在 `resolvedApprovalsById.A` 下，记录中的调用却是 `invB`。预期 A 仍待审批，仅 B 被拒绝。

**原因与影响。** 单次 `find` 把三个标识用 OR 连接，A 先因弱标识命中，随后过滤器同时移除 A 和 B。A 对应的后端等待项可能仍然存在。该反例证明前端状态错配，未观察到后端越权执行。

**修复与验收。** 与 [Main 的匹配顺序](../../apps/desktop/src/main/coworkManager.ts#L2526) 对齐。先精确匹配审批 ID，再匹配调用 ID，只有强标识兼容且候选唯一时才用同会话工具调用 ID。覆盖反序完成、迟到重复事件及两兄弟任务分别取消和批准。

## Spec

### D1 · P0 · R10 普通对话重启后，模型丢失已保存的上下文

[计划 L127](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L127) 要求固定 JSONL 文件及“`activeLeafId` 恢复”。用户正常发送一轮、关闭应用再回来，可能仍看到历史时间线，但模型接收到的消息为空。

**实测和对照。** 新建工作区，以 `activeLeafId: null` 启动，发送一条普通消息并等待完成，不做分支操作。Worker 仅发出 `session.init → text.delta → turn.done`，没有带新叶节点的事件。记录 `SessionManager.getLeafId()`，关闭控制器，用同一工作区重新创建。

| 重启输入 | 实测结果 |
| --- | --- |
| 采用 Main 缺省值 `null` | JSONL 读回 8 条记录，`agent.state.messages` 为 `[]` |
| 显式传回关闭前的叶节点 ID | 同一文件恢复出 `[system, user, assistant]` |

**定位。** [普通回合收尾](../../apps/desktop/src/workers/pi/piSessionHost.ts#L803) 和 [追加时间线锚点后](../../apps/desktop/src/workers/pi/piSessionHost.ts#L1396) 仅修改 Worker 状态并调用可选回调。[生产入口](../../apps/desktop/src/workers/agentRuntimeWorker.ts#L72) 未提供该回调。[Main](../../apps/desktop/src/main/coworkManager.ts#L3711) 靠 `session.tree.updated` 更新叶节点，在 [重启时](../../apps/desktop/src/main/coworkManager.ts#L4304) 将未记录的值转成 `null`。[持久化层](../../apps/desktop/src/workers/pi/piSessionPersistence.ts#L60) 对 `null` 执行 `resetLeaf()`。文件仍在，丢失的是活动分支上下文。已有旧指针时也可能回到旧节点。

**修复与验收。** 普通及排队回合写完最后一个锚点后，把最终叶节点送达 Main 并落盘。区分“尚未记录”和“用户明确重置”，为已存在的会话提供恢复规则。用 Main 实际保存的值重启，测试普通发送、排队、历史迁移、切分支后续发，验证下一次模型请求中历史完整、无重复且不串分支。测试不得手工补传正确 ID。

### D2 · P0 · R20 / R21 默认子任务把父会话模型租约列入回收清单

[计划 L126](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L126) 要求“分别获取独立模型租约与真实 `/api/mcp-leases` 租约”并按 `taskScope` 吊销。[默认配置](../../apps/desktop/src/main/opsDaemonClient.ts#L174) 是 `followMain: true`，使用要鉴权的模型即可触发。无密本地模型的占位符被过滤。

**实测。** 为父会话放入可识别的测试令牌，按默认配置启动一个 Explore 子任务，模拟模型正常回答。记录到的租约 RPC 只有 `revoke_task_scope_leases`，参数包含父令牌，未出现 `acquire_model_lease`。本次截获的是 Worker 发给 Main 的请求，没有吊销真实用户令牌。

**定位和影响。** [角色解析](../../apps/desktop/src/workers/pi/piSessionHost.ts#L641) 在跟随主模型时直接沿用父 endpoint，只有指定独立 profile 才申请新租约。[子任务编排器](../../apps/desktop/src/workers/pi/piSubagentOrchestrator.ts#L604) 无条件记录 endpoint 令牌，[退出清理](../../apps/desktop/src/workers/pi/piSubagentOrchestrator.ts#L1040) 将其随子任务提交回收。[Main 接收参数](../../apps/desktop/src/main/coworkManager.ts#L4395) 后把额外令牌并入集合，[逐个调用 daemon](../../apps/desktop/src/main/coworkManager.ts#L4730)，没有核对这些令牌是否归当前任务所有。回收成功后，父会话下一次沿用该令牌的请求会被网关拒绝，同配置的并发任务也可能受影响。

**修复与验收。** 跟随主模型只继承 profile 和模型选择，按子任务范围独立签发。Main 根据签发记录核对令牌所有权。让父会话和两个子任务同用一个 profile，分别覆盖完成、初始化失败、Stop、轮换、回收失败重试。断言只吊销对应子任务的令牌，父会话及另一个子任务仍能发起模型请求。

### D3 · P1 · R03 / R07 / R09 子任务拿到专用 MCP 客户端后没有注册工具

[计划 L138](../../tasks/plan/2026-12-17-pi-harness-and-design-system.md#L138) 要求“2 并发 General 兄弟共用同一模型 `toolCallId`”时独立审批与取消，并验证 Explore 和 General 的只读边界。

**静态调用链。** [编排器创建专用客户端](../../apps/desktop/src/workers/pi/piSubagentOrchestrator.ts#L619)，再 [传给工具构造函数](../../apps/desktop/src/workers/pi/piSubagentOrchestrator.ts#L679)。但 [实际实现](../../apps/desktop/src/workers/pi/piSessionHost.ts#L718) 只解构 `role` 和 `readOnly`，只返回 `createNavisTier1Tools`。[父会话](../../apps/desktop/src/workers/pi/piSessionHost.ts#L552) 有合并 MCP 工具的步骤，子任务未接入。另在 L668–684，MCP 租约失败会被捕获并静默降级。

**影响。** 即使租约签发成功，General 仍拿不到这一客户端提供的 Navis MCP 工具。仅在 Go 层通过并发审批测试，无法证明从真实子任务能发起这些调用。

**修复与验收。** 从子任务专用客户端构造符合角色和只读策略的工具，保留父子隔离，明确租约获取失败时的返回行为。使用实际 Host 创建子任务，先检查 `getToolDefinition`，再让两个 General 调用同一受控 MCP 工具，取消其一并批准另一个。同步验证 Explore 不会获得写权限。

---

**复审汇总**　Standards 共 4 项 P1，最高风险为排队消息丢失与审批错配。Spec 共 3 项，含 2 项 P0 和 1 项 P1，阻断项为重启后上下文丢失及子任务回收父租约。

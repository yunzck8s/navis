# 受管公开搜索与单文件诊断

2026-12-18，Windows x64。对应[编排方案的 14、41 项](2026-12-18-navis-subagent-orchestration-and-pi-integrations.md#implemented)。

## 使用与范围

在本地普通 Cowork 会话中进入「只读调查 → 公开搜索与单文件诊断」。不需要启动外部 Node，不需要另配 MCP 服务器。两项工具都是手动调用。已有只读会话、VM、定时任务及模型工具列表没有获得该权限。

| 能力 | 可使用的功能 | 不开放的路径 |
|---|---|---|
| [pi-web-access 0.49.0](https://github.com/nicobailon/pi-web-access) | 公开搜索。手动填写关键词，在系统窗口确认唯一一次 Exa 搜索，返回最多五条标题、链接和摘要。 | 自动搜索聊天内容、读取网页或视频、跨供应商回退、携带 Cookie 或本地令牌 |
| [pi-lens 4.6.2](https://github.com/apmantza/pi-lens) | 在系统文件选择框明确选取一个本地文件。执行适用的文本规则，JS/TS 另有内存语言服务。 | 读取相邻文件、安装依赖、启动项目 LSP、执行项目代码、自动格式化或修改文件 |

返回内容默认留在面板，五分钟后过期。关闭面板、离开对应会话或切换分支会清除组件结果。用户可以把结果放入聊天草稿，发送后才会进入主会话。已发出的搜索词无法从供应商撤回。不要输入内部标识、账号或敏感信息，自动识别只能覆盖部分格式。

## 为何调整实现

前期检查发现常规 stdio worker 会继承宿主权限。清空环境变量和回收进程树仍不能限制宿主文件和网络访问。团队没有给普通 MCP 服务器增加受信标记，也没有开放通用插件加载器。此次将两份上游 MIT 包中经过审查、与本次用途直接相关的模块编译为受管版本。构建时保留版权与来源，运行时不加载 npm 包中的启动器、配置文件、工具注册逻辑或命令。

- [搜索提取脚本](../../apps/desktop/managed/web/build.mjs)核验原版 `exa.ts` 和许可证，提取 Exa 结果、JSON 结果和 highlights 的解析实现。[诊断提取脚本](../../apps/desktop/managed/lens/build.mjs)核验原版 dist 分块和许可，提取 CORS 通配、注释凭据、占位注释、导入耦合、TodoScanner、令牌与私钥检测。输入文件事实来自单文件快照。注释、静态 import 识别有误报、漏报的可能。
- [锁定的模块](../../apps/desktop/src/shared/managedGuests.ts)以文本形式内置在 ASAR，Main 与一次性 Worker 均校验 LF 规范化后的 SHA-256。改动提取结果须独立复核并更新摘要。安装包安全熔丝保持启用。文件摘要用于验证模块内容，不能替代发布签名。
- [隔离运行时](../../apps/desktop/src/workers/managedIsolation.ts)使用 [QuickJS-Emscripten](https://github.com/justjake/quickjs-emscripten) 0.32.0 单文件 WASM。只执行固定代码。输入通过字符串句柄传递，输出按 JSON 校验。没有宿主回调、模块加载器、进程、文件、DOM 或网络对象。每次独立创建运行时，32 MiB 内存、512 KiB 栈、约 1.8 秒执行中断。未打开 Pi Codemode、动态扩展或 jiti。
- [进程生命周期](../../apps/desktop/src/main/managedRuntime.ts)使用独立 [Electron utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)，有临时工作目录，七个目录变量，12 秒执行超时。结果需匹配命令 ID 及摘要，进程退出后交付。插件代码的权限边界是内部 WASM 虚拟机。Electron、QuickJS 宿主、Navis 与内置 TypeScript 属于受信软件，未获得通用 OS 级沙箱。此机制不覆盖用户自行配置的第三方 stdio 服务。

## 主进程权限边界

1. [IPC](../../apps/desktop/src/main/ipcHandlers.ts)仅接收主窗口主框架发起的严格类型请求。参数中没有文件路径、目标网址、插件代码或启动选项。[任务登记](../../apps/desktop/src/main/managedCommands.ts)按会话和 UUID 限制单会话一个、全局两个在途任务，90 秒授权期限，最近 512 个命令拒绝重放。关闭会话、页面导航及应用退出时撤权，授权变化后丢弃晚到结果。文件选择框本身可能仍需关闭。
2. [公开搜索](../../apps/desktop/src/main/managedSearch.ts)限定 `mcp.exa.ai` 的固定 HTTPS POST 和 `web_search_exa`。不发送命令 ID、会话、代码、路径、密钥和聊天内容。关键词最多 256 UTF-8 字节。DNS 解析后固定单个 IPv4 连接，拒绝内网、回环、链路本地或混合的不安全解析。允许系统 TUN 唯一返回 `198.18.0.0/15` 的虚拟映射，仍须通过内置公共根 CA、SNI 与固定 Exa 域名校验。禁代理继承、自动跳转和重试。仅接收 200 JSON 或 SSE，响应最多 512 KiB，显示结果最大 16 KiB。协议限制见[Exa MCP 文档](https://docs.exa.ai/reference/exa-mcp)。
3. 文件由系统对话框选择。拒绝不支持的后缀、隐藏和常见凭据文件名、链接、硬链接、二进制、无效 UTF-8 和超过 256 KiB 的文件。打开前后核对文件身份，读取时复验大小与时间。最多 16,384 行，每行最多 16,384 字符。仅传文件名和内容，支持 JS、TS 及 JSX、TSX、MJS、CJS、MTS、CTS、Python、Go、Ruby、YAML 和 JSON。
4. [本地语言服务](../../apps/desktop/src/workers/managedDiagnostics.ts)对 JS/TS 另行运行 TypeScript 5.9.3，使用受限内存文件表和随包内嵌的声明。禁用项目依赖解析、类型发现、输出和插件，返回位置、错误码和固定描述。项目类型和外部导入可能无法解析。诊断结果不包含原始代码行。

## 复测

正常构建直接使用仓库中的两个受管模块。只有更新上游时才需要准备解包后的固定版本原包并复核差异。以下命令不发送真实搜索。

```powershell
node --test apps/desktop/managed/web/exa.test.mjs apps/desktop/managed/lens/lens.test.mjs
npm run test --workspace @navis/desktop -- test/managedCommands.test.ts test/managedMcp.test.ts test/managedSearch.test.ts test/managedTools.test.tsx
npm run check
```

如需比对提取结果，分别运行 `node apps/desktop/managed/web/build.mjs <上游包目录>` 和 `node apps/desktop/managed/lens/build.mjs <上游包目录>`。前者校验源码和许可，后者校验版本、分块及许可。生产包使用 `--navis-phase0-smoke` 离线验收，可在 JSON 报告中检查 `managedTools.search` 与 `managedTools.diagnostics`。

## 本次实测

- 逐次取得授权后只向 Exa 发出一次固定查询 `TypeScript handbook`。TLS 1.3，响应 13,852 字节，受管解析返回 5 条，来源为 TypeScript 官网和 GitHub。未发送项目内容，未另行下载结果页面。
- 离线覆盖模拟 SSE/JSON、错误 ID、限流、恶意文本、跳转、DNS 与取消。单文件检查覆盖链接与超限、篡改模块、凭据与注释、类型错误、只读和无项目执行。两组上游模块测试共 11 项通过。380 和 900 像素宽的离屏界面用模拟 IPC 验证。
- 第一次安装包烟测发现 electron-builder 默认排除 `.d.ts`，已改为构建期内嵌声明。重新生成 NSIS 和 AppX 后，使用独立临时数据目录和 Windows `win-unpacked` 程序执行离线烟测。进程退出码 0，`isPackaged`、`passed`、`managedTools.search`、`managedTools.diagnostics` 全部为 true，错误列表为空。诊断检查同时命中 pi-lens 的 TODO 和 TypeScript TS2322，搜索检查使用固定模拟响应。
- `npm run check` 通过。桌面端 98 个文件、639 项测试，含本地真实 Web 指南包，IPC 15 项，另有 Go 测试、静态检查、安全规则和 sidecar 新鲜度检查。Windows 本地验证包未签名，未安装升级或发布。未做 macOS、真实项目级 LSP 或完整上游 CLI 验收。

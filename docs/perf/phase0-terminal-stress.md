# Phase 0 压测报告：终端池化 + Monaco 同屏（#4）

- **日期**：2026-12-12
- **环境**：Windows 11 专业版 26H2（build 26300），WebView2 158.0.4370.61，生产构建 `go build` + `vite build`，窗口 1280×800，Mica 开启
- **工具**：应用内「运行压测（20 标签）」脚本（`frontend/src/features/stress/run-stress.ts`）+ 外部 PowerShell 统计进程树（`navis.exe` 及其全部 WebView2 子进程）私有内存

## 压测脚本

1. 建满 20 个终端标签，逐个推送 2,000 行（填充 scrollback）
2. 切回标签 1，推送 50,000 行（`kubectl logs -f` 模拟），期间采样 rAF 帧率、最大帧间隔、Long Task
3. 每 40 ms 切换一次标签，共 50 次
4. 切回标签 1，检查 WebGL 是否重新挂载、缓冲区是否完整、WebGL context loss 次数
5. 关闭标签 2–20，等待 5 s，再看内存

## 结果（Windows 11）

![压测结束截图](img/phase0-stress-windows.png)

| 指标 | 结果 | 门禁 | 结论 |
| :-- | :-- | :-- | :-- |
| 50,000 行推送耗时 | 97–161 ms | — | ✅ |
| 推送期间帧率 / 最大帧间隔 | 56–62 fps / 17 ms | 无掉帧 | ✅ |
| Long Task 最长 | 0 ms | — | ✅ |
| 20 标签切回首个终端 | WebGL 已挂载、缓冲 10,049 行完整、截图正常渲染 | 无黑屏 / WebGL 丢失 | ✅ |
| WebGL context loss | 0 | 0 | ✅ |
| 关闭 19 个标签后 | 进程树私有内存 ~580 MB → 396 MB（空闲 353 MB + 标签 1 缓冲） | 无明显泄漏 | ✅ |
| 单主窗口常态内存 | **空闲 315–355 MB**（进程树私有内存合计） | < 220 MB | ❌ 见下 |
| macOS WKWebView 切 Tab 50 次 / 中文输入法 | 未测（无设备） | 无假死 / 光标正确 | ⏳ 待真机 |
| Windows 中文输入法（终端 + Monaco） | 未自动化 | 光标正确 | ⏳ 待手测 |

### 内存拆解（空闲，单位 MB 私有内存）

| 进程 | #3 基线（1 个 xterm，无 Monaco） | #4（xterm 池 + Monaco） |
| :-- | --: | --: |
| navis（Go + Wails） | 63 | 71 |
| WebView2 browser | 40 | 42 |
| GPU process | 101 | 104 |
| renderer | 46 | 72 |
| utility ×2 + crashpad + conhost | 27 | 27 |
| **合计** | **277** | **315** |

**结论**：WebView2 运行时本身（browser + GPU + utility + crashpad）就占约 210 MB，**只要把整棵进程树都算进去，220 MB 的门禁在 Wails/WebView2 上做不到**，和业务代码无关（Monaco + 终端池只加了约 40 MB）。Electron 同样是多进程 Chromium，基线不会更低。建议在 #8 评审中把门禁改成二选一：

- 只统计应用自身（Go 进程 + renderer）：当前 143 MB ✅
- 或者整棵进程树 < 400 MB：当前 315–355 MB ✅

### 本次做的优化

- 终端 scrollback 从 100k 降到 10k（VS Code 默认 1k）：压测后 JS 堆 270 → 129–161 MB，进程树私有内存 725 → 580 MB。大日志改由专门的有界日志查看器承担，不放在 xterm scrollback 里。
- WebGL 可见态池化：同一时刻只有可见终端持有 WebGL 上下文，20 个标签也只有 1 个，远低于 Chromium 约 16 个的上限。

### 遗留与后续

- Monaco 目前是立即加载的（主包 3.5 MB）；接入真实 YAML 编辑功能时（#13）改为懒加载。
- macOS WKWebView 与中文输入法需要在真机上手测，结果补充到本报告。

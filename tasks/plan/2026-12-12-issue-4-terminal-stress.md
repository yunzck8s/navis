# #4 终端池化 + Monaco 同屏压测与 macOS WKWebView 验证

- **Issue**：https://github.com/yunzck8s/navis/issues/4
- **分支**：`feat/4-terminal-stress`

## 步骤

- [x] `lib/terminal-pool.ts`：xterm 实例常驻，仅可见终端持有 WebGL 上下文 → 验证：20 标签切换后 context loss = 0
- [x] 多标签终端工作台 + Monaco YAML 同屏 → 验证：截图同屏渲染
- [x] 应用内压测脚本（填充、5 万行推送采样帧率/Long Task、50 次切换、切回检查、关闭后内存） → 验证：报告 JSON 渲染在界面
- [x] 外部进程树内存统计 + 基线对比 → 验证：`docs/perf/phase0-terminal-stress.md`
- [ ] macOS WKWebView / 中文输入法手测（需真机，留给 #8 评审前补）

## 评审与结果记录

- 除内存门禁外 Windows 侧全部通过；内存门禁（<220 MB）在整棵 WebView2 进程树口径下不可达（运行时自身约 210 MB），已在报告中给出建议口径，交 #8 决策。
- 中途修复：PowerShell 5 以 GBK 读写导致 App.tsx 中文乱码 → 统一用 `[IO.File]` + UTF-8 无 BOM 读写；FPS 采样窗口大于推送时长导致读数为 0 → 改为整段计帧 + 最大帧间隔。
- monaco-editor 0.58 依赖的 dompurify 3.4.17 有高危通告 → `overrides` 升到 3.5.1，`npm audit` 0 漏洞。

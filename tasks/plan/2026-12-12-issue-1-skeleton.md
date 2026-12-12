# #1 最小骨架：Wails v3 + Go + React 19 无边框窗口冷启动

- **Issue**：https://github.com/yunzck8s/navis/issues/1
- **分支**：`feat/1-skeleton`

## 步骤

- [x] 用 `wails3 init -t react` 生成模板，Wails 代码收敛到 `internal/desktop`；根目录 `main.go` 仅做 embed + 调用（go:embed 无法跨父目录，偏离原 `cmd/navis` 约定，已同步更新架构文档） → 验证：`go build ./...` 通过
- [x] 前端升级 React 19 + Tailwind CSS v4 + shadcn/ui（Button 原语） → 验证：`npm run build`（含 `tsc`）通过
- [x] 无边框主窗口 + `AppService.Info()` Binding（`internal/core` 纯 Go 提供数据） → 验证：`wails3 dev` 与生产二进制均冷启动，截图确认界面渲染 Go 返回值
- [x] 核心包禁止导入 Wails 的守卫测试（`internal/arch`，`go list -deps` 扫描） → 验证：人为加入违规 import 时测试失败，移除后通过
- [x] GitHub Actions：Windows + macOS 矩阵，前端类型检查/构建 + Go vet/test/build → 验证：PR 上 CI 绿
- [x] README 补充本地开发启动说明

## 评审与结果记录

- 移除模板中的 iOS / Android 构建脚手架（非目标平台）；保留 linux 目录以支持后续 `-tags server` 模式。
- 生产二进制约 17 MB（未压缩、未签名）。

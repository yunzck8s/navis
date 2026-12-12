# #2 双端原生毛玻璃与自定义标题栏

- **Issue**：https://github.com/yunzck8s/navis/issues/2
- **分支**：`feat/2-native-materials`

## 步骤

- [x] 窗口材质：Windows 11（22621+）`BackgroundTypeTranslucent` + Mica；Windows 10 回落 `BackgroundTypeSolid`（不用 Wails 默认的旧版 blur-behind）；macOS 使用 `MacBackdropLiquidGlass`（Wails 内置回落 Translucent） → 验证：Windows 11 截图可见侧边栏透出桌面材质
- [x] 标题栏：Windows 无边框 + 自绘标题栏（保留 Aero 阴影与圆角）；macOS 保留原生红绿灯（`MacTitleBarHiddenInset`）并为其留出左侧空间，不渲染自绘按钮 → 验证：拖拽、双击最大化、边缘缩放可用
- [x] 前端布局：透明标题栏 + 透明侧边栏 + 不透明主工作区（遵守“主工作区禁止大面积 backdrop-filter”红线） → 验证：`npm run build` 通过，截图确认层次
- [x] macOS 仅能经 CI 编译验证，视觉效果待真机确认（记录在评审中）

## 评审与结果记录

- Windows 11 26H2（build 26300）实测：Mica 透底正常；模拟鼠标输入验证拖拽 (+135,+72)、右下角缩放 1280×800→1370×854、双击标题栏最大化、最大化按钮还原均正常。
- Windows 10 回落路径与 macOS 视觉效果无本地环境，仅代码与 CI 编译覆盖，需真机确认。
- 侧边栏目前是静态占位导航，真正的导航与主题切换在 #9。

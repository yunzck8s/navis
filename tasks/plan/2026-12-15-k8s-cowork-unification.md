# Navis K8s × Cowork 统一设计标准、安全确认/消息通知系统与完整功能升级（Phase 1–3）

## 已确认的设计决策

1. **生产集群辨识度**：所有集群默认使用 Cowork 暖中性 Chrome（仅保留 6px 低饱和矿石色点 / 2px 左侧细条，彻底取消荧光染底）。标记为 `prod` 的集群额外在 TitleBar 展示克制的红系环境徽标，并在高危删除操作时强制启用资源名输入确认（`confirmPhrase`）。
2. **`AI 诊断` 打开方式（方案 A）**：点击 `AI 诊断` 默认新建独立 Cowork 诊断会话并平滑切入，Cowork 顶栏显示 `← 返回 K8s 资源` 快捷胶囊一键回到原分屏位置（Phase 1 先统一暖陶土视觉与错误 Toast 入口，Phase 3 完整打通富上下文与返回胶囊）。

---

## Phase 1：统一设计系统 + 安全确认与消息通知中心 + 核心体验缺陷根治

### P1-A 后端结构化错误信封与 IPC 契约对齐
- [x] Go `ops-daemon` (`services/ops-daemon/internal/api/k8s_handlers.go`)：`writeK8sErr` 映射 K8s `apierrors` 为精确 HTTP 状态码与结构化信封 `{ error, code, httpStatus, k8sReason, details, retryable }`（覆盖 401/403/404/409/422/429/503/504/500），并补充 Go 单测。
- [x] IPC 契约 (`packages/ipc-contract/src/k8sSchemas.ts`)：`K8sActionResultSchema` 补齐 `warnings?: string[]`，`K8sCompactItemSchema` 补齐 `resourceVersion?: string`，新增 `K8sErrorCodeSchema` 与 `K8sErrorEnvelopeSchema`。
- [x] Electron Main (`opsDaemonClient.ts` / `k8sDaemonClient.ts` / `ipcHandlers.ts`)：`drain` 与 Helm `wait: true` 超时提升至 `310_000ms`；保留结构化 `NAVIS_K8S_ERR:` 错误负载。
- [x] 渲染层错误解析 (`apps/desktop/src/renderer/src/lib/k8sError.ts`)：剥离 Electron EIPC 模板前缀，输出可读中文 `title` / `message` 与动作提示，并配单测。

### P1-B Cowork 共享 UI 原语、动效与消息通知中心
- [x] `globals.css`：为 `.cds-ghost-btn` / `.navis-accent-btn` 补齐 `:active` (`scale(0.985)`) 与双环 `:focus-visible`；新增 `.cds-btn-secondary` / `.cds-btn-danger` / `.cds-btn-danger-ghost` / `.cds-btn-ai`（暖陶土 `--claude-soft`/`--claude`）；新增弹窗/弹层/Toast 退场动画并覆盖双通道 `reduced-motion`；保持 `.dv-dockview` 零 `backdrop-filter`。
- [x] `k8sTheme.ts`：替换为低饱和矿石色板，新增 `isProdCluster` 与 `getClusterEnvTag`。
- [x] `useToastStore.ts` + `ToastViewport.tsx` + `useAppStore.ts` + `App.tsx`：支持最多 4 条堆叠、五种语义态（`loading`/`success`/`info`/`warning`/`error`）、按 ID 原地升级、悬停暂停倒计时、Bottom Dock 高度避让（`--navis-toast-bottom`）、带行内操作按钮（`查看事件`/`重试`/`AI 诊断`）。
- [x] `components/ui/` 零依赖共享原语：`Button`、`IconButton`、`ConfirmDialog`（支持 `confirmPhrase` 与异步失败保留弹窗展示内联错误）、`FormDialog`、`Popover`/`DropdownMenu`（Portal 防裁切）、`Tooltip`、`SegmentedControl`（滑动 `.cds-seg-thumb`）、`Accordion`（CSS Grid `0fr -> 1fr`）、`SplitHandle`、`FeedbackStates`（500ms Settle Slot 骨架屏/空态/错误态），并补充单测。

### P1-C K8s Chrome 与视觉统一
- [x] `TitleBar.tsx`：移除荧光绿/蓝染底，改为双段式暖中性精工胶囊（左侧集群点+名+`PROD` 徽标；右侧可点击 Namespace 筛选弹层）及 Live Watch 状态微标。
- [x] `K8sNavigator.tsx`：移除 `HOME_ACCENT`、暗绿集群盒与 10 色彩虹图标，对齐 `Sidebar.tsx`；用 `ui/Accordion` 展开树；修复 `cluster.pinned` 置顶展示；断开集群接入 L1 确认。
- [x] `K8sWorkspace.tsx`：页签移除霓虹绿点/顶条；修复 Watermark 打开 Catalog 空面板 Bug；Home 视图保持 `K8sBottomDock` 挂载不丢失日志/编辑态；窗口级快捷键兼容 Sidebar/TitleBar 焦点。
- [x] `ResourceStatusBadge.tsx`、`ClusterCatalog.tsx`、`ClusterOverview.tsx`、`ClusterSettingsModal.tsx`：清除全部硬编码霓虹色，统一暖中性卡片与语义色；Warning 浮层改为 Portal；仅过渡态脉冲；修复设置弹窗 `Escape` 关闭、保存失败留窗与移除源 L3 确认。

### P1-D K8s 操作安全确认、工具栏/布局修复与反馈闭环
- [x] `useK8sStore.ts`：全量动作接入 `useToastStore` 与 `parseK8sError`（不再静默吞错）；新增 `lastMutatedResource` 驱动 `.cds-anchor-washed` 行高亮。
- [x] `ResourceActionMenu.tsx`：四级操作分组 + 暖陶土 `AI 诊断`；`Restart` 与 `Cordon/Uncordon` 接入 L1 `ConfirmDialog`；`Scale`/`Port-Forward`/`Drain` 接入 L2 `FormDialog`（失败留窗、修正 `pfRemotePort` 串状态、修正 Drain 对比度）；`Delete`/`Force Delete`/`Force Finalize` 接入 L3 `ConfirmDialog`（高危 Kind 与 Prod 集群强制输名确认）；表格行菜单改为 Portal `DropdownMenu`。
- [x] `ResourceTable.tsx` & `NamespaceFilter.tsx`：单行永不折行工具栏（合并 `导出 ▾`）；`NamespaceFilter` 改为 Portal `Popover` + 旋转箭头；批量删除聚合为 1 条汇总 Toast；500ms Settle Slot 骨架屏与空态/错误态。
- [x] `ResourceDetailDrawer.tsx`、`K8sBottomDock.tsx`、`YamlEditorTab.tsx`、`HelmView.tsx`、`PortForwardsView.tsx`、`PodLogsTab.tsx`：抽屉改用 `Accordion`/`SegmentedControl`/`SplitHandle` 与智能宽限，Events 异步到达自动展开；修复 Dock 折叠卸载 Bug 并通知 `HelmView` 刷新；YAML Apply/Revert、Helm Rollback/Uninstall、Port-Forward Stop All、PodLogs Clear 全量接入确认弹窗与语义 Toast。

### Phase 1 验收标准
1. 亮/暗双主题视觉与 Cowork 一致，无荧光染底、无对比度违规（`#22C58B` 等霓虹色在 K8s/TitleBar 零残留）。
2. `Restart` / `Cordon` / `Delete` / `YAML Apply` / `Helm Rollback` 等变更均走 L1–L3 确认流，带按钮 Loading、语义 Toast 与失败留窗。
3. 分屏与开抽屉时表格工具栏单行不折行，行菜单不被 `overflow-hidden` 裁切，Dock 折叠不丢失日志与未保存 YAML。
4. `npm run build:go`、`npm run vet:go`、`npm run test:go`、`npm run typecheck`、`npm run lint`、`npm run test`、`npm run check` 全部通过。

---

## Phase 2：K8s 核心功能完整化
- [x] `ResourceDetailDrawer` 全 Kind 结构化详情（读取 `spec.template.spec` 与 `volumeClaimTemplates`，补齐 StatefulSet/Deployment/DaemonSet/ReplicaSet 副本条、策略、Rollout 历史回滚与关联 Pods 列表；Pod 运行时状态、端口一键转发、Metrics 对比；Job/CronJob；Service Endpoints；Ingress 规则与 TLS；Node 系统信息与 Taints；Secret 真实 Base64 解码与后台默认脱敏开关）。
- [x] 完整 K8s 导航资源树与 `CommandPalette`（CronJobs、ReplicaSets、HPA、PDB、ResourceQuotas、LimitRanges、Endpoints、NetworkPolicies、IngressClasses、PV、StorageClasses、RBAC 全家桶）+ 树搜索 + 展开态持久化 + RBAC `Capabilities` 置灰提示。
- [x] `ResourceTable` 真实数值/容量/时长排序、UID 绑定选中行、整行右键菜单、行悬停快捷动作、状态快捷筛选、批量操作栏（批量 Restart/Cordon/导出/删除）、Live Watch 状态胶囊（`wsConnectionState`/`backpressureCount`）。
- [x] `PodLogsTab`（ANSI/JSON 高亮、仅显示匹配行过滤、Tail/时间范围、选中行复制）、`TerminalTab`（接入 `K8sTab` 设置、多容器切换、切 Shell 自动重连、清屏/字号/AI 诊断）与 `YamlEditorTab` / `K8sBottomDock`（新建 YAML 模板、Secret 明文编辑安全、脏页签指示与关闭确认）。
- [x] 后端 P0：WS `auth.refresh` 无感续租（修复 14 分钟强杀终端 Bug）、`watch.status` 帧、Discovery 感知 `inferNamespacedGVR`、`Mutator` 补齐 `evict`/`cronjob_trigger`/`cronjob_suspend`/`rollout_pause/resume/undo`、`rollout-history`、`listResources` 服务端 `fieldSelector/labelSelector`、18 种扩展投影器。

---

## Phase 3：进阶运维与 Cowork 深度闭环
- [x] `GET /api/k8s/clusters/{id}/metrics/snapshot` 驱动 `ClusterOverview` Top CPU/Memory Nodes & Pods、工作负载健康概览与 `ResourceTable` Nodes/Pods 实时 CPU/Memory 列；`ClusterCatalog` 支持列排序与环境筛选。
- [x] 暴露已有 `PreviewUpgradeDiff` 做 Helm 升级前 Diff 预览、历史 Revision-to-Revision Diff 与 Helm Repositories CRUD UI（列表/添加/更新索引/移除）。
- [x] `PortForwardsView` 支持 Pod/Service 目标与端口智能联想、HTTP/HTTPS 协议切换、异常重连及资源详情下钻。
- [x] 富上下文 `AI 诊断`（默认独立诊断会话 + `← 返回 K8s 资源` 胶囊、`metadata + 完整 status` 优先序列化、自动附带异常子 Pod 与 `previous: true` 崩溃日志、错误 Toast 一键携带故障上下文诊断）+ K8s 顶栏全局 MCP 审批入口（`待审批` Popover + `ApprovalCard`）+ 统一 UI/MCP 操作审计抽屉（`K8sAuditPanel`）。

---

## Phase 1 验收与验证记录（2026-12-15）
- `npm run build:go` -> exit 0（`services\bin\navis-ops-daemon.exe` 92.42 MiB、`navis-cowork-svc.exe` 16.73 MiB、`linux-amd64\navis-guestd` 6.95 MiB、`linux-amd64\navis-fsguard` 5.11 MiB 均新鲜构建）
- `npm run vet:go` -> exit 0；`npm run test:go` -> exit 0（含 `internal/api` 新增 `TestWriteK8sErrMappingsAndEnvelope` 18/18 子用例与 `TestWriteK8sErrNilNoOp`）
- `npm run typecheck` -> exit 0（`@navis/ipc-contract` + `@navis/desktop` node/web 全部通过）
- `npm run lint` -> exit 0（Biome 检查 152 个文件通过，0 报错）
- `npm run test` -> exit 0（全仓 26 个测试文件、134 个用例全部通过：`@navis/ipc-contract` 1 文件 / 6 通过；`@navis/desktop` 25 文件 / 128 通过）
- `npm run check` -> exit 0（含 lint、typecheck、test、`check:skills`、`check:fuses`、`vet:go`、`test:go`、`check:go-fresh` 全部通过）
- 色彩与模糊合规检索：
  - `rg "#22C58B|#06B6D4|#F43F5E|#4F8BFF|#10B981|#0EA5E9" apps/desktop/src/renderer/src/components/k8s apps/desktop/src/renderer/src/components/TitleBar.tsx` -> 0 匹配
  - `rg "backdrop-filter|backdrop-blur" apps/desktop/src/renderer/src/components/k8s` -> 0 样式/类名匹配（仅 1 条注释声明零 `backdrop-filter`）

---

## Phase 2 验收与验证记录（2026-12-15）
- `npm run build:go` -> exit 0（`services\bin\navis-ops-daemon.exe` 92.58 MiB、`navis-cowork-svc.exe`、`linux-amd64\navis-guestd`、`linux-amd64\navis-fsguard` 已刷新）
- `npm run vet:go` & `npm run test:go` -> exit 0（含 `TestMutatorEvictCronJobAndRolloutLifecycle`、`TestWSHubAuthRefreshAndDiscoveryInferGVR`、`TestProjectCompactItemExtendedResourceTypes`、`TestListResourcesWithOptionsPassesSelectors`、`TestSecretRedactionSelectorsAndRolloutHistoryRoute`）
- `npm run typecheck` -> exit 0（`@navis/ipc-contract` + `@navis/desktop` node & web）
- `npm run lint` -> exit 0（Biome 检查 162 个文件通过，0 报错）
- `npm run test` -> exit 0（全仓 **28 个测试文件、151 个测试用例全部通过**：`@navis/ipc-contract` 1 文件 / 6 通过；`@navis/desktop` 27 文件 / 145 通过）
- `npm run check` -> exit 0（lint、typecheck、test、`check:skills`、`check:fuses`、`vet:go`、`test:go`、`check:go-fresh` 全部通过）
- 色彩与模糊合规检索：`rg "#22C58B|#06B6D4|#F43F5E|#4F8BFF|#10B981|#0EA5E9"` 0 匹配；`components/k8s` 内 `backdrop-filter`/`backdrop-blur` 样式/类名 0 匹配。

---

## Phase 3 验收与验证记录（2026-12-15）
- `npm run build:go` -> exit 0（`services\bin\navis-ops-daemon.exe` 92.68 MiB、`navis-cowork-svc.exe` 16.73 MiB、`linux-amd64\navis-guestd` 6.95 MiB、`linux-amd64\navis-fsguard` 5.11 MiB 已刷新）
- `npm run vet:go` & `npm run test:go` -> exit 0（全部 20 个有测试的 Go 包通过，含 `internal/k8s/metrics`、`internal/k8s/helm`、`internal/api`、`internal/store`）
- `npm run typecheck` -> exit 0（`@navis/ipc-contract` + `@navis/desktop` node & web）
- `npm run lint` -> exit 0（Biome 检查 168 个文件，0 报错）
- `npm run test` -> exit 0（全仓 **33 个测试文件、171 个测试用例全部通过**：`@navis/ipc-contract` 1 文件 / 6 通过；`@navis/desktop` 32 文件 / 165 通过）
- `npm run check` -> exit 0（lint、typecheck、test、`check:skills` 4/4、`check:fuses`、`vet:go`、`test:go`、`check:go-fresh` 全部通过）
- 色彩与模糊合规检索：`rg "#22C58B|#06B6D4|#F43F5E|#4F8BFF|#10B981|#0EA5E9"` 0 匹配；`components/k8s` 内 `backdrop-filter`/`backdrop-blur` 样式/类名 0 匹配。

---

## Code Review 修复与终验记录（2026-12-15）
- **Critical (C1–C3)**：全链路剥离 Secret `last-applied-configuration` 等敏感注解；`SsaDiff`/`PreviewUpgradeDiff` 脱敏且 SQLite 审批/审计日志不落明文 Secret；`ApplyYAML`/`SsaDiff` 拒收 `<REDACTED>` 占位符；Helm Repo 名称正则防路径穿越且 MCP `k8s_helm_upgrade` 审批前阻断本地路径与内网/环回 SSRF。
- **High (H1–H12)**：`隐藏明文` 调用 `redactSecretDetail` 清除全局 `detailItemsCache` 并覆盖关闭抽屉/断连清理；Helm `repositories.yaml` 原子 `0o600` 写入 + `RWMutex` + 剥离 URL 凭证；`RolloutUndo` 改用 `JSONPatchType` 完整替换 `/spec/template`；服务端强制执行单次 WS Token 与 `auth.refresh` 租约到期；前端 WS 隔离旧 `onclose` 竞态并通知 PTY 退出；修复 Go 同 `reqId` 取消句柄误删与冷启动 `Subscribe` 并发屏障；修复 `TitleBar` 审批 Popover 内点击 `MonacoDiffModal` 误关；补齐 `ResourceTable` 右键删除 `confirmPhrase`、修复 `FLEX_WEIGHTS` 键名与手动拖拽列宽、Pod 指标防命名空间覆盖、`TerminalTab` 重连状态监听、`returnToK8sFromSession` 异步冷启动连接。
- **Medium (M1–M5) / Spec / Standards**：`ConfirmDialog`/`FormDialog` 同步 `submittingRef` 防重入与 `e.repeat` 保护；右键菜单防滚动错位；`TriggerCronJob` 去尾部 `.` 与随机后缀；`Drain` 前置校验 + `PDB_BLOCKED` 429 分类；Home 视图退出释放 Dock Toast 偏移与终端激活态；移除 `TitleBar`/`NamespaceFilter` Popover 全宽分隔线与 `CoworkWorkspace` 重复返回条；补齐分离 YAML 脏页签关闭拦截、`nodeShellImage` 透传、`summary` 字段直读与全部错误 Toast `AI 诊断` 入口。
- **终验命令**：`npm run build:go` / `npm run vet:go` / `npm run test:go`（20 个 Go 包全绿）/ `npm run typecheck` / `npm run lint`（168 文件 0 错误）/ `npm run test`（**33 个测试文件、185 个测试用例全绿**：`@navis/ipc-contract` 1 文件 / 6 通过；`@navis/desktop` 32 文件 / 179 通过）/ `npm run check` 全绿，色彩与模糊合规检索 0 违规。

# Lens & Freelens K8s Architecture Reference Map

Offline lookup index for aligning Navis K8s multi-cluster UX and engine behavior against Mirantis Lens Desktop and open-source Freelens builds.

> **Compliance Boundary**: This map records architectural patterns, module responsibilities, and verified file/symbol locations only. Licensing, activation, DRM, and telemetry packages are excluded, and no upstream source code is copied into Navis.

## Extraction & Search

```powershell
# Search commercial Lens Desktop 2026.11 extracted packages and bundles
rg --no-ignore "<symbol>" .cache/lens-desktop-2026.11.261430-latest/

# Search Freelens v2.2.0-0 open-source tree
rg --no-ignore "<symbol>" .cache/freelens-src/
```

- **Mirantis Lens Desktop (`2026.11.261430-latest`)**: `.cache/lens-desktop-2026.11.261430-latest/`
  - Extracted from official `Lens-2026.11.261430-latest-arm64-mac.zip` (273,533,244 bytes; archive cleaned up after extraction).
  - Entrypoints: `app/package.json` (`main: "static/start-main.js"`), `app/static/start-main.js`, `app/static/run-with-code-cache.js` -> `app/static/build/main.js` (18.3 MB); `app/static/start-window.js`, `app/static/build/{index,sub-window}.html` -> `app/static/build/lens.js` (32.5 MB).
  - Modular packages: 359 K8s/UI/infra packages (`1,178` `dist/index.js` + `package.json` files) under `app/node_modules/@k8slens/*` and `@lensapp/*` (20 auth/licensing/platform/telemetry packages excluded).
  - Bundled native binaries: `arm64/lens-k8s-proxy` (`k8sProxyVersion: 0.4.0`), `arm64/kubectl` (`1.27.16`), `arm64/helm` (`3.20.2`), `cli/bin/lens-cli-darwin-arm64`.
- **Freelens Open-Source Reference (`v2.2.0-0`)**: `.cache/freelens-src/` (shallow clone, `freelens/package.json` v`2.2.0-0`).

---

## Commercial Lens Desktop 2026.11 vs Freelens 2.2.0-0 Architectural & UX Delta

| Dimension | Freelens `2.2.0-0` (OpenLens Lineage) | Commercial Lens Desktop `2026.11` | Navis Adoption / Evolution Strategy |
| :--- | :--- | :--- | :--- |
| **Renderer Cluster Isolation** | Dedicated `<iframe id="cluster-frame-${id}">` per open cluster (`ClusterView` / `ClusterFrameHandler`), duplicating V8 heaps and MobX/DOM trees | Single-renderer multi-tab `MainView` (`KubeResourceTabContent` + `ClusterPage`) with split panes and `clustersInUseInjectionToken` | **Adopt & surpass**: Single React 19 renderer + Dockview/tabbed split workspace; zero per-cluster `<iframe>` heaps |
| **Global Navigation** | Separate `HotbarMenu` (`75px` rail + `@dnd-kit/core`) + `Catalog` + per-cluster resizable `Sidebar` (`150..400px`) | Unified drill-down `NavigatorMenu` (`@lensapp/tree`, `rowHeight: 24`) + `SelectCluster` (`Cmd/Ctrl+P`) + cluster color accent lines | **Adopt UX**: Merge Navis `Sidebar.tsx` (`nav-mode-k8s`) with collapsible Cluster Rail / Navigator tree + `Ctrl+K` quick switcher |
| **Kubeconfig Discovery & WSL** | `KubeconfigSyncManager` (`chokidar`, `usePolling: isWslPath()`, 2 MiB dir / 32 MiB file caps, `md5("${filePath}:${contextName}")`) | Same `chokidar` bounds + `@lensapp/entity-aggregator-main` hierarchical entities (`LocalKubeConfigs` <- `auto-discovery`) | **Reimplement in Go**: `ops-daemon/internal/k8s/kubeconfig` with `fsnotify` + WSL polling fallback + `KUBECONFIG` merge |
| **Proxy & Auth Transport** | Node `http2.createSecureServer({ allowHTTP1: true })` + Undici multiplexing + Go `freelens-k8s-proxy` (`FREELENS_PROXY_TOKEN`, isolated `KUBECACHEDIR`, `getExecCredentialApiVersionInjectable`) | Node `https.createServer` (HTTP/1.1) + `lens-k8s-proxy` (`lens`/`fake` dummy creds) + `bypassLensKubeApiProxyInjectable` (`@lensapp/user-preferences`) + `@lensapp/pac-proxy-agent` (OS PAC/SOCKS/CA) | **Surpass in Go**: Eliminate Node proxy + local `kubectl` proxy hop; Go `ops-daemon` runs `client-go` directly on host; zero creds in Micro-VM |
| **Watch Multiplexing & Recovery** | `KubeApi` (`limit: 500`, `timeoutSeconds=600`, fixed 5s reconnect, `observable.array` + `lookups`) | `@lensapp/kube-cluster-resources` (`uid`-keyed `observable.map`, `onBecomeObserved` ref-counting, `withConcurrencyLimit(5)`), `allowWatchBookmarks: 1`, 120s idle watchdog, jittered backoff (`1s -> 300s`), OS power/network coalesce (`COALESCE_WINDOW_MS = 5e3`) | **Adopt protocol in Go**: SharedInformer / DynamicClient watch multiplexer in `ops-daemon` with bookmark + `410` relist + ref-counted delta push over authenticated loopback WS |
| **Resource Lists & Tables** | `VirtualList` + `SortableTable` + `react-select` multi-namespace filter | `@lensapp/table` (`@tanstack/react-table` + `@tanstack/react-virtual`, `estimateSize: 36`, `overscan: 5`) + drag-reorder + double-click auto-fit + `@lensapp/namespace-select` (`ToolbarMultiSelect`) | **Adopt 1:1**: `@tanstack/react-table` + `@tanstack/react-virtual` in Navis React 19 UI with solid high-contrast surfaces |
| **Details Inspector** | Global `Drawer` (`minExtent=300..90vw`, `kubeDetailsStack`) | Tab-scoped `detailsPanelOfTabInjectionToken` (`defaultDrawerWidth = 725`, `maxShareOfContainer = 0.7`, CSS Anchor Positioning, `DrawerTabGroup`, `ScaleDialog`) | **Adopt 1:1**: Tab-scoped Slide-over Detail Drawer so split panes preserve independent inspector stacks |
| **Bottom Dock & Editors** | Per-iframe `Dock` (Terminal, Logs polling `/log`, Monaco Edit/Create, Helm Install/Upgrade) | `DockBelowGroups` / `dockTabInMainViewTabTypeInjectable` (`app/static/build/lens.js`) + `@lensapp/dock-view` / `@lensapp/cluster-scoped-dock-view`, Terminal regex/case search, `MonacoDiffEditor` (`@lensapp/monaco-editor`, `editResourceDiffModeInjectable` in `lens.js`), clickable `LogsInfo` links | **Adopt & upgrade**: Detachable Bottom Dock + Phase 0 single-active `WebglAddon` `TerminalPool` (`scrollback: 10_000`) + lazy-loaded Monaco SSA Dry-Run Diff |
| **RBAC & CRD Discovery** | `SelfSubjectAccessReview` + `SelfSubjectRulesReview`; `ApiManager` auto-creates CRD stores globally | `requestAllowedNamespacesInjectable` + `discoverAllowedResourcesInjectable` (`LENS_SKIP_RULES_REVIEWS` + short-circuit); `clustersInUse`-gated `crdApis` | **Adopt**: Go-side RBAC probe caching + active-cluster-gated CRD discovery |
| **Shortcuts** | `CommandDialog` (`Shift+Cmd/Ctrl+P`) + window event listeners | `@lensapp/command-palette-renderer` + hierarchical `[data-keyboard-shortcut-scope]` (`main-view`, `dock-view`, `item-list-layout`, `navigator`) | **Adopt**: Scoped shortcuts integrated into Navis `lib/shortcuts.ts` + `CommandPalette.tsx` (`Ctrl+K`) |

---

## Subsystem-by-Subsystem Upstream Index

### 1. Kubeconfig Discovery, Sync & Entity Aggregation

| Subsystem | Freelens (`v2.2.0-0`) | Lens Desktop (`2026.11`) | Navis Target |
| :--- | :--- | :--- | :--- |
| Kubeconfig Sync Manager | `packages/core/src/main/catalog-sources/kubeconfig-sync/manager.ts`, `manager.injectable.ts` | `app/static/build/main.js` (`kubeConfigSyncManagerFeature`, `entitySourceLocalKubernetesClusterContextsFeature`) | `services/ops-daemon/internal/k8s/kubeconfig/sync.go` |
| File Watcher & Limits | `packages/core/src/main/catalog-sources/kubeconfig-sync/watch-file-changes.injectable.ts` (`usePolling: isWslPath`) | `app/static/build/main.js` (`chokidar` 2 MiB dir / 32 MiB file, `awaitWriteFinish` 100ms/1s) | `services/ops-daemon/internal/k8s/kubeconfig/watcher.go` |
| Parse, Split & Diff | `packages/core/src/main/catalog-sources/kubeconfig-sync/compute-diff.injectable.ts`, `config-to-models.injectable.ts` | `@lensapp/kube-utilities` (`loadConfigFromStringWithDiagnostics`, `splitConfig`), `@lensapp/local-kubernetes-cluster-contexts` | `services/ops-daemon/internal/k8s/kubeconfig/loader.go` |
| Entity Aggregation & Cleanup | `packages/core/src/main/catalog/entity-registry.ts`, `packages/core/src/common/catalog-entities/kubernetes-cluster.ts` | `@lensapp/entity-aggregator`, `@lensapp/entity-aggregator-main` (`entityIndexSyncerInjectable`), `@lensapp/cluster-removal-cleanup` | `services/ops-daemon/internal/k8s/cluster/catalog.go` |
| Cluster Persistent Metadata | `clustersPersistentStorageInjectable` (`lens-cluster-store`) | `lens-cluster-store`, `@lensapp/cluster-manager` | `services/ops-daemon/internal/store/store.go` (SQLite WAL `k8s_clusters`) |

### 2. Cluster Lifecycle, Auth, TLS & Proxy Transport

| Subsystem | Freelens (`v2.2.0-0`) | Lens Desktop (`2026.11`) | Navis Target |
| :--- | :--- | :--- | :--- |
| Cluster Manager & Connection | `packages/core/src/main/cluster/manager.ts`, `cluster-connection.injectable.ts`, `initialize-manager.injectable.ts`, `visibility-handler.injectable.ts` | `@lensapp/cluster-manager-main` (`clusterConnectionInjectable`, `await-lock`, `refreshClusterConnectionStatusInjectable`, `emitClusterConnectedInjectionToken`), `@lensapp/cluster-manager-renderer` | `services/ops-daemon/internal/k8s/cluster/manager.go` |
| Kubeconfig & Exec Creds | `packages/core/src/main/kubeconfig-manager/kubeconfig-manager.ts`, `get-exec-credential-api-version.injectable.ts` (`KUBECACHEDIR`, `FREELENS_PROXY_TOKEN`) | `@lensapp/cluster-manager-main` (`createProxyKubeconfigInjectable`), `@lensapp/user-preferences` (`bypassLensKubeApiProxyInjectable`), `@lensapp/cluster-kubeconfig`, `@lensapp/cluster-kubeconfig-main` (`createClusterKubeconfigInjectable`, `ensureClusterKubeconfigInjectionToken`) | `services/ops-daemon/internal/k8s/cluster/auth.go` (`client-go` native exec auth) |
| TLS, CA & System Proxy | `packages/core/src/main/fetch/https-agent.injectable.ts`, `https-proxy-agent.ts` (Undici `Agent`/`ProxyAgent`) | `@lensapp/pac-proxy-agent` (`cachedCAsInjectable`, `rejectUnauthorizedInjectable`), `@lensapp/system-proxy`, `@lensapp/https-proxy-user-preferences`, `@lensapp/certificates` | `services/ops-daemon/internal/k8s/cluster/transport.go` + `@navis/native` RootCA |
| Local K8s Proxy (Replaced) | `packages/core/src/main/freelens-proxy/freelens-proxy.ts` (HTTP/2), `packages/core/src/main/freelens-k8s-proxy/create-freelens-k8s-proxy.injectable.ts` | `@lensapp/internal-proxy-main`, `@lensapp/internal-proxy`, `arm64/lens-k8s-proxy` (`0.4.0`), `execFileSecureInjectionToken` | **Replaced**: direct Go `client-go` in `ops-daemon` + authenticated loopback WS |

### 3. Watch Multiplexing, Stores, RBAC & CRD Discovery

| Subsystem | Freelens (`v2.2.0-0`) | Lens Desktop (`2026.11`) | Navis Target |
| :--- | :--- | :--- | :--- |
| Kube API & Watch Relist | `packages/utility-features/kube-api/src/kube-api.ts`, `packages/core/src/common/k8s-api/watch-reconnect.ts` | `@lensapp/kube-api` (`chunkedList` 500, `allowWatchBookmarks: 1`, `WATCH_IDLE_TIMEOUT_MS = 120_000`, jittered backoff `1s -> 300s`), `@lensapp/kube-api-specifics` | `services/ops-daemon/internal/k8s/watch/multiplexer.go` |
| Resource Stores & Ref-Counting | `packages/core/src/common/k8s-api/kube-object.store.ts`, `packages/core/src/renderer/kube-watch-api/kube-watch-api.ts`, `subscribe-stores.injectable.ts` | `@lensapp/kube-cluster-resources` (`watchKubernetesResourcesForClusterInjectionToken`, `uid` map, `onBecomeObserved`, `withConcurrencyLimit(5)`), `@lensapp/kube-object-store`, `@lensapp/kube-object-store-subscriber` | `services/ops-daemon/internal/k8s/watch/informer_pool.go` + `apps/desktop/src/renderer/src/store/useK8sStore.ts` |
| Power / Network Recovery | `WatchReconnect` (`5s` interval) | `@lensapp/reestablish-watches-renderer` (`powerResumeChannel` + `networkOnlineChannel`, `COALESCE_WINDOW_MS = 5e3`, `reestablishWatchesSignal`) | `apps/desktop/src/main/k8sBridge.ts` + `ops-daemon` `ReestablishAll()` |
| RBAC Permission Discovery | `createCanIInjectable`, `createRequestNamespaceListPermissionsInjectable` | `@lensapp/cluster-manager-main` (`requestAllowedNamespacesInjectable`, `discoverKnownResourcesInjectable`, `discoverAllowedResourcesInjectable`, `LENS_SKIP_RULES_REVIEWS`) | `services/ops-daemon/internal/k8s/cluster/rbac.go` |
| CRD Discovery & Columns | `packages/core/src/renderer/components/custom-resource-definitions/{definitions.injectable.ts,groups-sidebar-items-computed.injectable.ts}`, `custom-resources/printer-columns.ts` | `@lensapp/legacy-api-manager` (`clustersInUse`-gated `crdApis`), `@lensapp/kubernetes-resource` (`kubernetesGenericCrdResourceDescriptorKind`) | `services/ops-daemon/internal/k8s/watch/crd.go` + `apps/desktop/src/renderer/src/components/k8s/CustomResourcesView.tsx` |

### 4. Global Shell, Navigator, Catalog & Overview

| Subsystem | Freelens (`v2.2.0-0`) | Lens Desktop (`2026.11`) | Navis Target |
| :--- | :--- | :--- | :--- |
| Root Shell & Split Panes | `packages/core/src/renderer/components/cluster-manager/{cluster-manager.tsx,cluster-view.tsx,cluster-frame-handler.ts}`, `layout/main-layout.tsx` | `@lensapp/root-layout`, `@lensapp/top-bar`, `@lensapp/main-view` (`MainViewRight`, `MainViewGroupDivider`, `tabDropTargetAtInjectable`, `ephemeralTabIdInjectionToken`, `tabDraggedOutOfWindowInjectable`) | `apps/desktop/src/renderer/src/App.tsx`, `Sidebar.tsx`, `TitleBar.tsx`, `components/k8s/K8sWorkspace.tsx` |
| Navigator / Cluster Rail | `packages/core/src/renderer/components/hotbar/{hotbar-menu.tsx,hotbar-entity-icon.tsx}`, `layout/{sidebar.tsx,sidebar-cluster.tsx}`, `packages/cluster-sidebar/src/tokens.ts` | `@lensapp/navigator` (`NavigatorMenu`, `NavigatorMenuLine`), `@k8slens/navigator-components` (`@lensapp/tree`), `@lensapp/kubernetes-cluster-context-renderer` (`SelectCluster`), `app/static/build/lens.js` (`sortKubernetesClusterContextChildrenInjectable`) | `apps/desktop/src/renderer/src/components/k8s/K8sNavigator.tsx`, `ClusterSelector.tsx` |
| Catalog & Status Views | `packages/core/src/renderer/components/catalog/{catalog.tsx,catalog-entity-store.injectable.ts}`, `cluster-manager/cluster-status.tsx` | `@lensapp/cluster-page`, `@lensapp/kubernetes-resources`, `ConnectedStatusRightIcon`, `ConnectionUpdatesModal` | `apps/desktop/src/renderer/src/components/k8s/ClusterCatalog.tsx` |
| Cluster Overview | `packages/core/src/renderer/components/cluster/{cluster-overview.tsx,cluster-info-strip.tsx,cluster-issues.tsx}` | `app/static/build/lens.js` (`clusterOverviewDashboardKind`, `ClusterMetricsSection`, `CapacityCard`), `@lensapp/dashboard-table` | `apps/desktop/src/renderer/src/components/k8s/ClusterOverview.tsx` |

### 5. Virtualized Resource Tables, Namespace Filter & Detail Drawer

| Subsystem | Freelens (`v2.2.0-0`) | Lens Desktop (`2026.11`) | Navis Target |
| :--- | :--- | :--- | :--- |
| Virtual Resource Tables | `packages/core/src/renderer/components/item-object-list/{list-layout.tsx,filters.tsx,search-matcher.ts}`, `kube-object-list-layout/kube-object-list-layout.tsx`, `table/sortable-table.tsx` | `@lensapp/table` (`@tanstack/react-table` + `@tanstack/react-virtual`, `estimateSize: 36`, `overscan: 5`, `onColumnSeparatorDoubleClickInjectable`, `useAutoColumnSizing`), `@lensapp/list-layout`, `@lensapp/item-object-lists`, `@lensapp/kube-resource-view`, `@lensapp/item-list-export` | `apps/desktop/src/renderer/src/components/k8s/ResourceTable.tsx` |
| Namespace Multi-Select | `packages/core/src/renderer/components/namespaces/namespace-select-filter.tsx` | `@lensapp/namespace-select` (`ToolbarMultiSelect`: single click vs `Meta`/`Control` multi-select) | `apps/desktop/src/renderer/src/components/k8s/NamespaceFilter.tsx` |
| Status & Warning Popovers | `kube-object-list-layout.tsx` (`load-error`, `cluster-unreachable`) | `@lensapp/kube-object-status-icon` (`KubeObjectStatusIcon`, `KubeWarningPopover`) | `apps/desktop/src/renderer/src/components/k8s/ResourceStatusBadge.tsx` |
| Tab-Scoped Details Drawer | `packages/core/src/renderer/components/drawer/{drawer.tsx,drawer-item.tsx}`, `kube-object-details/{kube-object-details.tsx,current-kube-object-in-details.injectable.ts}` | `@lensapp/details-panel` (`detailsPanelOfTabInjectionToken`, `DetailsPanelArea`, `addToHistoryInjectionToken`), `@lensapp/drawer` (`defaultDrawerWidth = 725`, `maxShareOfContainer = 0.7`, `DrawerTabGroup`), `@lensapp/kube-object-details-panel{,-specifics}` | `apps/desktop/src/renderer/src/components/k8s/ResourceDetailDrawer.tsx` |
| Resource Action Menus | `KubeObjectMenu`, `DeploymentMenu`, `NodeMenu` (`delete`/`force_delete`/`force_finalize`, Scale, Restart, Cordon/Drain) | `KubeObjectToolbarMenu` (`kubeObjectMenuItemInjectionToken`), `@lensapp/kube-object-scale-menu-item` (`ScaleDialog`) | `services/ops-daemon/internal/k8s/actions/` + `ResourceActionMenu.tsx` |

### 6. Bottom Dock, Terminal, Logs, Monaco Editor, Port-Forward, Helm & Metrics

| Subsystem | Freelens (`v2.2.0-0`) | Lens Desktop (`2026.11`) | Navis Target |
| :--- | :--- | :--- | :--- |
| Bottom Dock Container | `packages/core/src/renderer/components/dock/{dock.tsx,dock-tabs.tsx,dock/store.ts}` | `@lensapp/dock-view`, `@lensapp/cluster-scoped-dock-view` (`dockTabPresentationInjectable`, `clusterScopedDockIdInjectionToken`), `app/static/build/lens.js` (`DockBelowGroups`, `dockTabInMainViewTabTypeInjectable`, `dockAsDropPlaceBunch`) | `apps/desktop/src/renderer/src/components/k8s/K8sBottomDock.tsx` |
| Pod Exec & Node Shell | `packages/core/src/main/shell-session/{shell-session.ts,local-shell-session/,node-shell-session/}`, `renderer/components/dock/terminal/{terminal.ts,view.tsx,terminal-spawning-pool.injectable.ts}` | `@lensapp/terminal-in-general-renderer`, `@lensapp/host-shell-spawn-renderer`, `@lensapp/exec`, `app/static/build/main.js` (`terminalInGeneralMainFeature`, `clearAgentSessionEnvVars`), `app/static/build/lens.js` (`SearchInputContainer`) | `services/ops-daemon/internal/k8s/stream/exec.go` + `lib/terminalPool.ts` (`WebglAddon` single-active) |
| Pod Logs Streaming | `packages/core/src/renderer/components/dock/logs/{logs-view-model.ts,view.tsx,list.tsx,controls.tsx,call-for-logs.injectable.ts,merge-pod-logs.ts}` | `@lensapp/kube-object-pod` (`requestPodLogsInjectionToken`), `app/static/build/lens.js` (`epochMilliseconds` sort, `logsToolbarItemsInjectable`, `LogsInfo`), `@lensapp/logs-export` | `services/ops-daemon/internal/k8s/stream/logs.go` + `PodLogsTab.tsx` |
| Monaco YAML & Diff | `packages/core/src/renderer/components/dock/{edit-resource/,create-resource/}`, `monaco-editor/`, `main/resource-applier/` | `@lensapp/monaco-editor` (`MonacoDiffEditor`), `app/static/build/lens.js` (`editResourceDiffModeInjectable`, revert, API version selector) | `apps/desktop/src/renderer/src/components/k8s/YamlEditorTab.tsx` (lazy Monaco + SSA Dry-Run Diff) |
| Port-Forward | `packages/core/src/main/routes/port-forward/`, `renderer/port-forward/`, `network-port-forwards/port-forwards.tsx` | `app/static/build/lens.js` (`port-forwards-component`, `ItemListLayoutV2`, 3s auto-reconnect) | `services/ops-daemon/internal/k8s/stream/portforward.go` + `PortForwardsView.tsx` |
| Helm Management | `packages/core/src/main/helm/{helm-chart-manager.ts,install-helm-chart.injectable.ts,delete-helm-release.injectable.ts}`, `renderer/components/helm-{releases,charts}/` | `app/static/build/lens.js` (`HelmReleases`, `HelmCharts`, `upgrade-helm-chart-dock-tab-content`), `arm64/helm` (`3.20.2`) | `services/ops-daemon/internal/k8s/helm/` (Helm v3 Go SDK) + `HelmView.tsx` |
| Metrics & Prometheus | `packages/metrics/src/tokens.ts`, `packages/technical-features/prometheus/`, `main/prometheus/`, `renderer/components/resource-metrics/` | `@lensapp/metrics-provider-main` (`metricsSourceInjectionToken`), `@lensapp/prometheus-main` (`withConcurrencyLimit(1)`, `prometheusQueryRangeChannel`), `metricsServerMainFeature` (50s TTL, 120-sample rolling history) | `services/ops-daemon/internal/k8s/metrics/` + `ResourceMetricsChart.tsx` |
| Command Palette & Scoped Shortcuts | `CommandContainer` (`Shift+Cmd/Ctrl+P`), `CommandDialog` | `@lensapp/command-palette-renderer`, `@lensapp/keyboard-shortcuts` (`[data-keyboard-shortcut-scope]`: `main-view`, `dock-view`, `item-list-layout`, `navigator`) | `apps/desktop/src/renderer/src/lib/shortcuts.ts` + `CommandPalette.tsx` |

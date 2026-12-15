import {
  DEFAULT_APP_SETTINGS,
  type NavisPreloadApi,
} from "@navis/ipc-contract";

const noopFallback: NavisPreloadApi = {
  window: {
    minimize: async () => undefined,
    maximize: async () => false,
    close: async () => undefined,
    isMaximized: async () => false,
    getPlatformInfo: async () => ({
      platform: "win32",
      arch: "x64",
      osRelease: "browser-preview",
      appVersion: "0.2.0",
      electronVersion: "preview",
      nodeVersion: "24",
      nativeAddonLoaded: false,
      material: "none",
    }),
    openPath: async () => ({ ok: false, error: "当前为预览模式，无法打开本地路径" }),
    selectFolder: async () => null,
    selectFiles: async () => [],
  },
  cowork: {
    listSessions: async () => [],
    createSession: async () => {
      throw new Error("未检测到桌面端通信通道");
    },
    getSession: async () => null,
    deleteSession: async () => ({ ok: true }),
    sendMessage: async () => ({ ok: false }),
    interruptSession: async () => ({ ok: true }),
    setModel: async () => {
      throw new Error("未检测到桌面端通信通道");
    },
    setPermissionMode: async () => {
      throw new Error("未检测到桌面端通信通道");
    },
    setThinkingConfig: async () => {
      throw new Error("未检测到桌面端通信通道");
    },
    addFolderMount: async () => {
      throw new Error("未检测到桌面端通信通道");
    },
    updateFolderMountMode: async () => {
      throw new Error("未检测到桌面端通信通道");
    },
    uploadFiles: async () => [],
    listOutputs: async () => [],
    readOutputPreview: async () => {
      throw new Error("未检测到桌面端通信通道");
    },
    exportOutput: async () => ({ ok: false, cancelled: true }),
    searchTranscripts: async () => [],
    onEvent: () => () => undefined,
  },
  approval: {
    listPending: async () => ({ approvals: [], dialogs: [] }),
    decide: async () => ({ ok: true }),
    answerDialog: async () => ({ ok: true }),
  },
  models: {
    listProfiles: async () => [],
    saveProfile: async () => {
      throw new Error("未检测到桌面端通信通道");
    },
    deleteProfile: async () => ({ ok: true }),
    testProfile: async () => ({ ok: false, latencyMs: 0, message: "当前为预览模式" }),
    fetchModels: async () => ({
      ok: false,
      source: "error",
      models: [],
      probeSteps: [],
      latencyMs: 0,
      message: "请重启 Navis 桌面端窗口以加载最新模型拉取通道（旧预加载桥未包含该接口）。",
    }),
    getAgentConfig: async () => ({
      subagentDefault: { followMain: true },
      enableRoleOverrides: false,
      roleOverrides: {},
    }),
    saveAgentConfig: async (cfg) => cfg,
    getAuthStatus: async () => ({
      claude: {
        installed: false,
        authenticated: false,
        loginCommand: "claude /login",
        note: "当前为预览模式",
      },
      codex: {
        installed: false,
        authenticated: false,
        loginCommand: "codex login",
        note: "当前为预览模式",
      },
      opsDaemonConnected: false,
    }),
    triggerOfficialLogin: async () => ({
      started: false,
      command: "claude /login",
      instructions: "请在终端运行登录命令完成授权",
    }),
    getUsageSummary: async () => ({
      totalRequests: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalEstimatedCostUsd: 0,
      byProfile: [],
    }),
  },
  vm: {
    getStatus: async () => ({
      platform: "win32",
      executionMode: "vm",
      localExecConsented: true,
      hypervisorAvailable: false,
      hypervisorDetail: "当前为预览模式",
      servicePipePath: "\\\\.\\pipe\\navis-cowork-svc",
      serviceConnected: false,
      serviceDetail: "未连接",
      bundleReady: false,
      bundleDir: "",
      bundleDisks: [],
      vmRunning: false,
      guestConnected: false,
      actionableHint: "运行环境由 Navis 自动托管",
    }),
    startVM: async () => noopFallback.vm.getStatus(),
    stopVM: async () => noopFallback.vm.getStatus(),
    getExecutionMode: async () => ({ mode: "vm", localExecConsented: true }),
    setExecutionMode: async () => noopFallback.vm.getStatus(),
    configure: async () => noopFallback.vm.getStatus(),
    refreshProxy: async () => ({ ok: false, error: "当前为预览模式" }),
  },
  skills: {
    listSkills: async () => [],
    toggleSkill: async () => {
      throw new Error("当前为预览模式");
    },
  },
  mcp: {
    listServers: async () => [],
    addServer: async () => {
      throw new Error("当前为预览模式");
    },
    removeServer: async () => ({ ok: true }),
    toggleServer: async () => {
      throw new Error("当前为预览模式");
    },
    reloadServer: async () => {
      throw new Error("当前为预览模式");
    },
  },
  schedules: {
    listSchedules: async () => [],
    createSchedule: async () => {
      throw new Error("当前为预览模式");
    },
    toggleSchedule: async () => {
      throw new Error("当前为预览模式");
    },
    deleteSchedule: async () => ({ ok: true }),
    runNow: async () => ({ ok: false }),
  },
  settings: {
    get: async () => ({ ...DEFAULT_APP_SETTINGS }),
    update: async (patch) => ({ ...DEFAULT_APP_SETTINGS, ...patch }),
    resetShortcuts: async () => ({ ...DEFAULT_APP_SETTINGS, shortcuts: {} }),
    openConfigFile: async () => ({ ok: false, error: "当前为预览模式" }),
    openDevTools: async () => ({ ok: false }),
    restartOpsDaemon: async () => ({ ok: false, error: "当前为预览模式" }),
    exportDiagnostics: async () => ({ ok: false, cancelled: true }),
    clearCacheAndRestart: async () => ({ ok: false }),
    exportAllSessions: async () => ({ ok: false, cancelled: true }),
    pruneInactiveSessions: async () => ({
      ok: true,
      matchedCount: 0,
      freedBytes: 0,
      deletedIds: [],
    }),
    testNotification: async () => ({ ok: false }),
  },
  storage: {
    getInfo: async () => ({
      isCustomRoot: false,
      rootDir: "",
      dataDir: "",
      vmBundleDir: "",
      defaultDataDir: "",
      defaultVmBundleDir: "",
      canRelocate: false,
      blockedReason: "当前为预览模式",
      diskFreeBytes: 0,
      diskTotalBytes: 0,
    }),
    getBreakdown: async () => ({
      scannedAt: new Date().toISOString(),
      totalBytes: 0,
      dataDir: "",
      vmBundleDir: "",
      coworkTasks: {
        totalBytes: 0,
        sessionCount: 0,
        inactive30dBytes: 0,
        inactive30dCount: 0,
        transcriptsBytes: 0,
        uploadsBytes: 0,
        outputsBytes: 0,
        metadataAndDbBytes: 0,
      },
      runtime: {
        totalBytes: 0,
        items: [],
      },
      cachesAndLogs: {
        totalBytes: 0,
        logsBytes: 0,
        webCacheBytes: 0,
        otherBytes: 0,
      },
    }),
    pickTargetFolder: async () => ({ cancelled: true }),
    relocate: async () => ({ ok: false, error: "当前为预览模式" }),
    resetToDefault: async () => ({ ok: false, error: "当前为预览模式" }),
    onProgress: () => () => undefined,
  },
  k8s: {
    listClusters: async () => [],
    connectCluster: async () => {
      throw new Error("当前为预览模式");
    },
    disconnectCluster: async () => {
      throw new Error("当前为预览模式");
    },
    updateClusterPrefs: async () => {
      throw new Error("当前为预览模式");
    },
    listKubeconfigSources: async () => [],
    addKubeconfigSource: async () => {
      throw new Error("当前为预览模式");
    },
    importKubeconfigYaml: async () => {
      throw new Error("当前为预览模式");
    },
    removeKubeconfigSource: async () => ({ ok: true }),
    rescanKubeconfigSources: async () => [],
    issueStreamLease: async () => {
      throw new Error("当前为预览模式");
    },
    getClusterOverview: async (req) => ({
      clusterId: req.clusterId,
      k8sVersion: "",
      nodesReady: 0,
      nodesTotal: 0,
      nodeRoles: {},
      kubeletVersions: [],
      versionSkewDetected: false,
      podCount: 0,
      podsRunning: 0,
      podsPending: 0,
      podsFailed: 0,
      namespaceCount: 0,
      metricsSource: "none",
      recentWarnings: [],
      updatedAt: new Date().toISOString(),
    }),
    getCapabilities: async (req) => ({
      clusterId: req.clusterId,
      apiResources: [],
      crds: [],
      allowedActions: {},
      rulesReviewSkipped: false,
      discoveredAt: new Date().toISOString(),
    }),
    listNamespaces: async () => [],
    getResource: async () => null,
    listResources: async () => [],
    previewApplyDiff: async () => ({
      beforeYaml: "",
      afterYaml: "",
      conflicts: [],
      warnings: ["当前为预览模式"],
      isNewResource: false,
    }),
    applyYaml: async () => ({
      ok: false,
      appliedResources: [],
      warnings: [],
      error: "当前为预览模式",
    }),
    executeAction: async () => ({
      ok: false,
      message: "当前为预览模式",
    }),
    getRolloutHistory: async () => ({
      revisions: [],
    }),
    listPortForwards: async () => [],
    startPortForward: async () => {
      throw new Error("当前为预览模式");
    },
    stopPortForward: async () => ({ ok: true }),
    listHelmReleases: async () => [],
    getHelmReleaseDetail: async () => {
      throw new Error("当前为预览模式");
    },
    installHelmChart: async () => {
      throw new Error("当前为预览模式");
    },
    upgradeHelmRelease: async () => {
      throw new Error("当前为预览模式");
    },
    rollbackHelmRelease: async () => {
      throw new Error("当前为预览模式");
    },
    uninstallHelmRelease: async () => ({ ok: true }),
    listHelmCharts: async () => [],
    previewHelmUpgradeDiff: async () => ({
      beforeManifest: "",
      afterManifest: "",
      unifiedDiff: "",
    }),
    getHelmRevisionDetail: async () => {
      throw new Error("当前为预览模式");
    },
    listHelmRepos: async () => [],
    addHelmRepo: async () => {
      throw new Error("当前为预览模式");
    },
    removeHelmRepo: async () => ({ ok: true }),
    updateHelmRepos: async () => ({ ok: true, updated: [] }),
    queryMetrics: async () => ({
      source: "none",
      series: [],
      sampledAt: new Date().toISOString(),
    }),
    getMetricsSnapshot: async () => ({
      source: "none",
      sampledAt: new Date().toISOString(),
      items: {},
    }),
    listAuditLogs: async () => [],
    syncCoworkContext: async () => ({ ok: true }),
    sendToCoworkDiagnosis: async () => ({
      ok: false,
      sessionId: "",
      error: "当前为预览模式",
    }),
    onClusterStateChanged: () => () => undefined,
  },
};

export function getNavisApi(): NavisPreloadApi {
  const bridge = window.navis;
  if (!bridge) {
    return noopFallback;
  }
  return {
    window: { ...noopFallback.window, ...(bridge.window ?? {}) },
    cowork: { ...noopFallback.cowork, ...(bridge.cowork ?? {}) },
    approval: { ...noopFallback.approval, ...(bridge.approval ?? {}) },
    models: { ...noopFallback.models, ...(bridge.models ?? {}) },
    vm: { ...noopFallback.vm, ...(bridge.vm ?? {}) },
    skills: { ...noopFallback.skills, ...(bridge.skills ?? {}) },
    mcp: { ...noopFallback.mcp, ...(bridge.mcp ?? {}) },
    schedules: { ...noopFallback.schedules, ...(bridge.schedules ?? {}) },
    settings: { ...noopFallback.settings, ...(bridge.settings ?? {}) },
    storage: { ...noopFallback.storage, ...(bridge.storage ?? {}) },
    k8s: { ...noopFallback.k8s, ...(bridge.k8s ?? {}) },
  };
}

import {
  type CoworkEvent,
  EIPC_CHANNELS,
  type K8sClusterStateEvent,
  type NavisPreloadApi,
  type StorageMigrationProgress,
} from "@navis/ipc-contract";
import { contextBridge, ipcRenderer } from "electron";

/**
 * Security boundary: validate top-frame + trusted origin before exposing any
 * EIPC bridge. Never expose raw `ipcRenderer` or arbitrary channel callers.
 */
function isTrustedRendererOrigin(): boolean {
  try {
    if (window !== window.top) {
      return false;
    }
    const { protocol, hostname } = window.location;
    if (protocol === "file:") {
      return true;
    }
    if (
      (protocol === "http:" || protocol === "https:") &&
      (hostname === "127.0.0.1" || hostname === "localhost")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function invokeTyped<TResult>(channel: string, payload?: unknown): Promise<TResult> {
  return ipcRenderer.invoke(channel, payload) as Promise<TResult>;
}

const navisApi: NavisPreloadApi = {
  window: {
    minimize: () => invokeTyped(EIPC_CHANNELS.window.minimize),
    maximize: () => invokeTyped(EIPC_CHANNELS.window.maximize),
    close: () => invokeTyped(EIPC_CHANNELS.window.close),
    isMaximized: () => invokeTyped(EIPC_CHANNELS.window.isMaximized),
    getPlatformInfo: () => invokeTyped(EIPC_CHANNELS.window.getPlatformInfo),
    openPath: (req) => invokeTyped(EIPC_CHANNELS.window.openPath, req),
    selectFolder: (req) => invokeTyped(EIPC_CHANNELS.window.selectFolder, req),
    selectFiles: (req) => invokeTyped(EIPC_CHANNELS.window.selectFiles, req),
  },
  cowork: {
    listSessions: () => invokeTyped(EIPC_CHANNELS.cowork.listSessions),
    createSession: (req) => invokeTyped(EIPC_CHANNELS.cowork.createSession, req),
    getSession: (req) => invokeTyped(EIPC_CHANNELS.cowork.getSession, req),
    deleteSession: (req) => invokeTyped(EIPC_CHANNELS.cowork.deleteSession, req),
    sendMessage: (req) => invokeTyped(EIPC_CHANNELS.cowork.sendMessage, req),
    interruptSession: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.interruptSession, req),
    setModel: (req) => invokeTyped(EIPC_CHANNELS.cowork.setModel, req),
    setPermissionMode: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.setPermissionMode, req),
    setThinkingConfig: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.setThinkingConfig, req),
    addFolderMount: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.addFolderMount, req),
    updateFolderMountMode: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.updateFolderMountMode, req),
    uploadFiles: (req) => invokeTyped(EIPC_CHANNELS.cowork.uploadFiles, req),
    listOutputs: (req) => invokeTyped(EIPC_CHANNELS.cowork.listOutputs, req),
    readOutputPreview: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.readOutputPreview, req),
    exportOutput: (req) => invokeTyped(EIPC_CHANNELS.cowork.exportOutput, req),
    searchTranscripts: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.searchTranscripts, req),
    onEvent: (listener: (event: CoworkEvent) => void) => {
      const handler = (_evt: Electron.IpcRendererEvent, payload: CoworkEvent) => {
        listener(payload);
      };
      ipcRenderer.on(EIPC_CHANNELS.cowork.onEvent, handler);
      return () => {
        ipcRenderer.removeListener(EIPC_CHANNELS.cowork.onEvent, handler);
      };
    },
  },
  approval: {
    listPending: () => invokeTyped(EIPC_CHANNELS.approval.listPending),
    decide: (req) => invokeTyped(EIPC_CHANNELS.approval.decide, req),
    answerDialog: (req) => invokeTyped(EIPC_CHANNELS.approval.answerDialog, req),
  },
  models: {
    listProfiles: () => invokeTyped(EIPC_CHANNELS.models.listProfiles),
    saveProfile: (req) => invokeTyped(EIPC_CHANNELS.models.saveProfile, req),
    deleteProfile: (req) => invokeTyped(EIPC_CHANNELS.models.deleteProfile, req),
    testProfile: (req) => invokeTyped(EIPC_CHANNELS.models.testProfile, req),
    fetchModels: (req) => invokeTyped(EIPC_CHANNELS.models.fetchModels, req),
    getAgentConfig: () => invokeTyped(EIPC_CHANNELS.models.getAgentConfig),
    saveAgentConfig: (config) =>
      invokeTyped(EIPC_CHANNELS.models.saveAgentConfig, config),
    getAuthStatus: () => invokeTyped(EIPC_CHANNELS.models.getAuthStatus),
    triggerOfficialLogin: (req) =>
      invokeTyped(EIPC_CHANNELS.models.triggerOfficialLogin, req),
    getUsageSummary: () => invokeTyped(EIPC_CHANNELS.models.getUsageSummary),
  },
  vm: {
    getStatus: () => invokeTyped(EIPC_CHANNELS.vm.getStatus),
    startVM: () => invokeTyped(EIPC_CHANNELS.vm.startVM),
    stopVM: () => invokeTyped(EIPC_CHANNELS.vm.stopVM),
    getExecutionMode: () => invokeTyped(EIPC_CHANNELS.vm.getExecutionMode),
    setExecutionMode: (req) =>
      invokeTyped(EIPC_CHANNELS.vm.setExecutionMode, req),
    configure: (req) => invokeTyped(EIPC_CHANNELS.vm.configure, req),
    refreshProxy: (req) => invokeTyped(EIPC_CHANNELS.vm.refreshProxy, req),
  },
  skills: {
    listSkills: () => invokeTyped(EIPC_CHANNELS.skills.listSkills),
    toggleSkill: (req) => invokeTyped(EIPC_CHANNELS.skills.toggleSkill, req),
  },
  mcp: {
    listServers: () => invokeTyped(EIPC_CHANNELS.mcp.listServers),
    addServer: (req) => invokeTyped(EIPC_CHANNELS.mcp.addServer, req),
    removeServer: (req) => invokeTyped(EIPC_CHANNELS.mcp.removeServer, req),
    toggleServer: (req) => invokeTyped(EIPC_CHANNELS.mcp.toggleServer, req),
    reloadServer: (req) => invokeTyped(EIPC_CHANNELS.mcp.reloadServer, req),
  },
  schedules: {
    listSchedules: () => invokeTyped(EIPC_CHANNELS.schedules.listSchedules),
    createSchedule: (req) =>
      invokeTyped(EIPC_CHANNELS.schedules.createSchedule, req),
    toggleSchedule: (req) =>
      invokeTyped(EIPC_CHANNELS.schedules.toggleSchedule, req),
    deleteSchedule: (req) =>
      invokeTyped(EIPC_CHANNELS.schedules.deleteSchedule, req),
    runNow: (req) => invokeTyped(EIPC_CHANNELS.schedules.runNow, req),
  },
  settings: {
    get: () => invokeTyped(EIPC_CHANNELS.settings.get),
    update: (patch) => invokeTyped(EIPC_CHANNELS.settings.update, patch),
    resetShortcuts: () => invokeTyped(EIPC_CHANNELS.settings.resetShortcuts),
    openConfigFile: (req) =>
      invokeTyped(EIPC_CHANNELS.settings.openConfigFile, req),
    openDevTools: () => invokeTyped(EIPC_CHANNELS.settings.openDevTools),
    restartOpsDaemon: () =>
      invokeTyped(EIPC_CHANNELS.settings.restartOpsDaemon),
    exportDiagnostics: () =>
      invokeTyped(EIPC_CHANNELS.settings.exportDiagnostics),
    clearCacheAndRestart: () =>
      invokeTyped(EIPC_CHANNELS.settings.clearCacheAndRestart),
    exportAllSessions: () =>
      invokeTyped(EIPC_CHANNELS.settings.exportAllSessions),
    pruneInactiveSessions: (req) =>
      invokeTyped(EIPC_CHANNELS.settings.pruneInactiveSessions, req),
    testNotification: () =>
      invokeTyped(EIPC_CHANNELS.settings.testNotification),
  },
  storage: {
    getInfo: () => invokeTyped(EIPC_CHANNELS.storage.getInfo),
    getBreakdown: () => invokeTyped(EIPC_CHANNELS.storage.getBreakdown),
    pickTargetFolder: () => invokeTyped(EIPC_CHANNELS.storage.pickTargetFolder),
    relocate: (req) => invokeTyped(EIPC_CHANNELS.storage.relocate, req),
    resetToDefault: (req) =>
      invokeTyped(EIPC_CHANNELS.storage.resetToDefault, req),
    onProgress: (listener: (progress: StorageMigrationProgress) => void) => {
      const handler = (
        _evt: Electron.IpcRendererEvent,
        payload: StorageMigrationProgress,
      ) => {
        listener(payload);
      };
      ipcRenderer.on(EIPC_CHANNELS.storage.onProgress, handler);
      return () => {
        ipcRenderer.removeListener(EIPC_CHANNELS.storage.onProgress, handler);
      };
    },
  },
  k8s: {
    listClusters: () => invokeTyped(EIPC_CHANNELS.k8s.listClusters),
    connectCluster: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.connectCluster, req),
    disconnectCluster: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.disconnectCluster, req),
    updateClusterPrefs: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.updateClusterPrefs, req),
    listKubeconfigSources: () =>
      invokeTyped(EIPC_CHANNELS.k8s.listKubeconfigSources),
    addKubeconfigSource: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.addKubeconfigSource, req),
    importKubeconfigYaml: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.importKubeconfigYaml, req),
    removeKubeconfigSource: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.removeKubeconfigSource, req),
    rescanKubeconfigSources: () =>
      invokeTyped(EIPC_CHANNELS.k8s.rescanKubeconfigSources),
    issueStreamLease: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.issueStreamLease, req),
    getClusterOverview: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.getClusterOverview, req),
    getCapabilities: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.getCapabilities, req),
    listNamespaces: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.listNamespaces, req),
    getResource: (req) => invokeTyped(EIPC_CHANNELS.k8s.getResource, req),
    listResources: (req) => invokeTyped(EIPC_CHANNELS.k8s.listResources, req),
    previewApplyDiff: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.previewApplyDiff, req),
    applyYaml: (req) => invokeTyped(EIPC_CHANNELS.k8s.applyYaml, req),
    executeAction: (req) => invokeTyped(EIPC_CHANNELS.k8s.executeAction, req),
    getRolloutHistory: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.getRolloutHistory, req),
    listPortForwards: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.listPortForwards, req),
    startPortForward: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.startPortForward, req),
    stopPortForward: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.stopPortForward, req),
    listHelmReleases: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.listHelmReleases, req),
    getHelmReleaseDetail: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.getHelmReleaseDetail, req),
    installHelmChart: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.installHelmChart, req),
    upgradeHelmRelease: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.upgradeHelmRelease, req),
    rollbackHelmRelease: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.rollbackHelmRelease, req),
    uninstallHelmRelease: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.uninstallHelmRelease, req),
    listHelmCharts: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.listHelmCharts, req),
    previewHelmUpgradeDiff: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.previewHelmUpgradeDiff, req),
    getHelmRevisionDetail: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.getHelmRevisionDetail, req),
    listHelmRepos: () => invokeTyped(EIPC_CHANNELS.k8s.listHelmRepos),
    addHelmRepo: (req) => invokeTyped(EIPC_CHANNELS.k8s.addHelmRepo, req),
    removeHelmRepo: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.removeHelmRepo, req),
    updateHelmRepos: () => invokeTyped(EIPC_CHANNELS.k8s.updateHelmRepos),
    queryMetrics: (req) => invokeTyped(EIPC_CHANNELS.k8s.queryMetrics, req),
    getMetricsSnapshot: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.getMetricsSnapshot, req),
    listAuditLogs: (req) => invokeTyped(EIPC_CHANNELS.k8s.listAuditLogs, req),
    syncCoworkContext: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.syncCoworkContext, req),
    sendToCoworkDiagnosis: (req) =>
      invokeTyped(EIPC_CHANNELS.k8s.sendToCoworkDiagnosis, req),
    onClusterStateChanged: (listener: (event: K8sClusterStateEvent) => void) => {
      const handler = (
        _evt: Electron.IpcRendererEvent,
        payload: K8sClusterStateEvent,
      ) => {
        listener(payload);
      };
      ipcRenderer.on(EIPC_CHANNELS.k8s.onClusterStateChanged, handler);
      return () => {
        ipcRenderer.removeListener(
          EIPC_CHANNELS.k8s.onClusterStateChanged,
          handler,
        );
      };
    },
  },
};

if (isTrustedRendererOrigin()) {
  contextBridge.exposeInMainWorld("navis", Object.freeze(navisApi));
} else {
  console.error(
    "[navis:preload] Refused to expose EIPC bridge on untrusted origin or subframe:",
    window.location.href,
  );
}

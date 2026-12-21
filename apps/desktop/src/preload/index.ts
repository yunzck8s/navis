import {
  type AppUpdateState,
  type CoworkEvent,
  EIPC_CHANNELS,
  type K8sClusterStateEvent,
  type NavisPreloadApi,
  type SshHostStateEvent,
  type SshLocalShellEvent,
  type StorageMigrationProgress,
} from "@navis/ipc-contract";
import { contextBridge, ipcRenderer, webUtils } from "electron";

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
  updates: {
    getState: () => invokeTyped(EIPC_CHANNELS.updates.getState),
    check: () => invokeTyped(EIPC_CHANNELS.updates.check),
    download: () => invokeTyped(EIPC_CHANNELS.updates.download),
    install: () => invokeTyped(EIPC_CHANNELS.updates.install),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => listener(state);
      ipcRenderer.on(EIPC_CHANNELS.updates.onChanged, handler);
      return () => { ipcRenderer.removeListener(EIPC_CHANNELS.updates.onChanged, handler); };
    },
  },
  window: {
    minimize: () => invokeTyped(EIPC_CHANNELS.window.minimize),
    maximize: () => invokeTyped(EIPC_CHANNELS.window.maximize),
    close: () => invokeTyped(EIPC_CHANNELS.window.close),
    isMaximized: () => invokeTyped(EIPC_CHANNELS.window.isMaximized),
    getPlatformInfo: () => invokeTyped(EIPC_CHANNELS.window.getPlatformInfo),
    openPath: (req) => invokeTyped(EIPC_CHANNELS.window.openPath, req),
    openExternal: (req) => invokeTyped(EIPC_CHANNELS.window.openExternal, req),
    selectFolder: (req) => invokeTyped(EIPC_CHANNELS.window.selectFolder, req),
    selectFiles: (req) => invokeTyped(EIPC_CHANNELS.window.selectFiles, req),
    getPathForFile: (file) => {
      try {
        const resolved = webUtils.getPathForFile(file as File);
        if (resolved) return resolved;
      } catch {
        // fallback for synthetic or non-Electron File instances
      }
      return file.path ?? "";
    },
  },
  cowork: {
    onAgentRunsChanged: (listener) => {
      const handler=(_event:unknown,id:string)=>listener(id);
      ipcRenderer.on(EIPC_CHANNELS.cowork.onAgentRunsChanged,handler);
      return ()=>{ipcRenderer.removeListener(EIPC_CHANNELS.cowork.onAgentRunsChanged,handler);};
    },
    managedTool: (request) => invokeTyped(EIPC_CHANNELS.cowork.managedTool, request),
    agentRuns: (cmd) => invokeTyped(EIPC_CHANNELS.cowork.agentRuns, cmd),
    listSessions: () => invokeTyped(EIPC_CHANNELS.cowork.listSessions),
    createSession: (req) => invokeTyped(EIPC_CHANNELS.cowork.createSession, req),
    getSession: (req) => invokeTyped(EIPC_CHANNELS.cowork.getSession, req),
    renameSession: (req) => invokeTyped(EIPC_CHANNELS.cowork.renameSession, req),
    deleteSession: (req) => invokeTyped(EIPC_CHANNELS.cowork.deleteSession, req),
    sendMessage: (req) => invokeTyped(EIPC_CHANNELS.cowork.sendMessage, req),
    interruptSession: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.interruptSession, req),
    setModel: (req) => invokeTyped(EIPC_CHANNELS.cowork.setModel, req),
    setPermissionMode: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.setPermissionMode, req),
    setThinkingConfig: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.setThinkingConfig, req),
    setMemoryEnabled: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.setMemoryEnabled, req),
    addFolderMount: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.addFolderMount, req),
    updateFolderMountMode: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.updateFolderMountMode, req),
    uploadFiles: (req) => invokeTyped(EIPC_CHANNELS.cowork.uploadFiles, req),
    removeUploadedFile: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.removeUploadedFile, req),
    uploadPastedFile: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.uploadPastedFile, req),
    regenerateTurn: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.regenerateTurn, req),
    editAndResend: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.editAndResend, req),
    steerMessage: (req) => invokeTyped(EIPC_CHANNELS.cowork.steerMessage, req),
    listBackgroundTasks: (req) => invokeTyped(EIPC_CHANNELS.cowork.listBackgroundTasks, req),
    stopBackgroundTask: (req) => invokeTyped(EIPC_CHANNELS.cowork.stopBackgroundTask, req),
    stopSubagent: (req) => invokeTyped(EIPC_CHANNELS.cowork.stopSubagent, req),
    workspaceDiff: (req) => invokeTyped(EIPC_CHANNELS.cowork.workspaceDiff, req),
    listOutputs: (req) => invokeTyped(EIPC_CHANNELS.cowork.listOutputs, req),
    readOutputPreview: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.readOutputPreview, req),
    exportOutput: (req) => invokeTyped(EIPC_CHANNELS.cowork.exportOutput, req),
    searchTranscripts: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.searchTranscripts, req),
    compactSession: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.compactSession, req),
    enqueueFollowUp: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.enqueueFollowUp, req),
    dispatchNextQueued: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.dispatchNextQueued, req),
    reorderQueue: (req) => invokeTyped(EIPC_CHANNELS.cowork.reorderQueue, req),
    updateQueued: (req) => invokeTyped(EIPC_CHANNELS.cowork.updateQueued, req),
    promoteQueuedToSteer: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.promoteQueuedToSteer, req),
    resumeQueue: (req) => invokeTyped(EIPC_CHANNELS.cowork.resumeQueue, req),
    removeQueued: (req) => invokeTyped(EIPC_CHANNELS.cowork.removeQueued, req),
    getContextSnapshot: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.getContextSnapshot, req),
    getSessionTree: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.getSessionTree, req),
    navigateBranch: (req) =>
      invokeTyped(EIPC_CHANNELS.cowork.navigateBranch, req),
    forkSession: (req) => invokeTyped(EIPC_CHANNELS.cowork.forkSession, req),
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
    getGatewayStatus: () => invokeTyped(EIPC_CHANNELS.models.getGatewayStatus),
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
  library: {
    listSkills: () => invokeTyped(EIPC_CHANNELS.library.listSkills),
    previewSkill: (source) => invokeTyped(EIPC_CHANNELS.library.previewSkill, source),
    changeSkill: (req) => invokeTyped(EIPC_CHANNELS.library.changeSkill, req),
  },
  memory: {
    listScopes: (req) => invokeTyped(EIPC_CHANNELS.memory.listScopes, req),
    listFiles: (req) => invokeTyped(EIPC_CHANNELS.memory.listFiles, req),
    readFile: (req) => invokeTyped(EIPC_CHANNELS.memory.readFile, req),
    writeFile: (req) => invokeTyped(EIPC_CHANNELS.memory.writeFile, req),
    deleteFile: (req) => invokeTyped(EIPC_CHANNELS.memory.deleteFile, req),
    consolidate: (req) => invokeTyped(EIPC_CHANNELS.memory.consolidate, req),
    reset: (req) => invokeTyped(EIPC_CHANNELS.memory.reset, req),
    openFolder: (req) => invokeTyped(EIPC_CHANNELS.memory.openFolder, req),
    onChanged: (listener) => {
      const handler = (_evt: Electron.IpcRendererEvent, payload: Parameters<typeof listener>[0]) => {
        listener(payload);
      };
      ipcRenderer.on(EIPC_CHANNELS.memory.onChanged, handler);
      return () => {
        ipcRenderer.removeListener(EIPC_CHANNELS.memory.onChanged, handler);
      };
    },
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
  ssh: {
    listHosts: () => invokeTyped(EIPC_CHANNELS.ssh.listHosts),
    saveHost: (req) => invokeTyped(EIPC_CHANNELS.ssh.saveHost, req),
    deleteHost: (req) => invokeTyped(EIPC_CHANNELS.ssh.deleteHost, req),
    duplicateHost: (req) => invokeTyped(EIPC_CHANNELS.ssh.duplicateHost, req),
    testConnection: (req) => invokeTyped(EIPC_CHANNELS.ssh.testConnection, req),
    pingHosts: (req) => invokeTyped(EIPC_CHANNELS.ssh.pingHosts, req),
    listGroups: () => invokeTyped(EIPC_CHANNELS.ssh.listGroups),
    saveGroup: (req) => invokeTyped(EIPC_CHANNELS.ssh.saveGroup, req),
    deleteGroup: (req) => invokeTyped(EIPC_CHANNELS.ssh.deleteGroup, req),
    reorderGroups: (req) => invokeTyped(EIPC_CHANNELS.ssh.reorderGroups, req),
    listIdentities: () => invokeTyped(EIPC_CHANNELS.ssh.listIdentities),
    saveIdentity: (req) => invokeTyped(EIPC_CHANNELS.ssh.saveIdentity, req),
    deleteIdentity: (req) => invokeTyped(EIPC_CHANNELS.ssh.deleteIdentity, req),
    generateKeyPair: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.generateKeyPair, req),
    listKnownHosts: () => invokeTyped(EIPC_CHANNELS.ssh.listKnownHosts),
    removeKnownHost: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.removeKnownHost, req),
    listSshConfigSources: () =>
      invokeTyped(EIPC_CHANNELS.ssh.listSshConfigSources),
    rescanSshConfig: () => invokeTyped(EIPC_CHANNELS.ssh.rescanSshConfig),
    importHosts: (req) => invokeTyped(EIPC_CHANNELS.ssh.importHosts, req),
    exportHosts: (req) => invokeTyped(EIPC_CHANNELS.ssh.exportHosts, req),
    issueStreamLease: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.issueStreamLease, req),
    disconnectHost: (req) => invokeTyped(EIPC_CHANNELS.ssh.disconnectHost, req),
    reestablishAll: () => invokeTyped(EIPC_CHANNELS.ssh.reestablishAll),
    sftpList: (req) => invokeTyped(EIPC_CHANNELS.ssh.sftpList, req),
    sftpStat: (req) => invokeTyped(EIPC_CHANNELS.ssh.sftpStat, req),
    sftpMkdir: (req) => invokeTyped(EIPC_CHANNELS.ssh.sftpMkdir, req),
    sftpRename: (req) => invokeTyped(EIPC_CHANNELS.ssh.sftpRename, req),
    sftpDelete: (req) => invokeTyped(EIPC_CHANNELS.ssh.sftpDelete, req),
    sftpChmodChown: (req) => invokeTyped(EIPC_CHANNELS.ssh.sftpChmodChown, req),
    sftpReadFile: (req) => invokeTyped(EIPC_CHANNELS.ssh.sftpReadFile, req),
    sftpWriteFile: (req) => invokeTyped(EIPC_CHANNELS.ssh.sftpWriteFile, req),
    sftpExtract: (req) => invokeTyped(EIPC_CHANNELS.ssh.sftpExtract, req),
    sftpSetPrivilege: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.sftpSetPrivilege, req),
    sftpStartUpload: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.sftpStartUpload, req),
    sftpStartDownload: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.sftpStartDownload, req),
    sftpStartCrossTransfer: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.sftpStartCrossTransfer, req),
    sftpControlTransfer: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.sftpControlTransfer, req),
    sftpListTransfers: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.sftpListTransfers, req),
    listProcesses: (req) => invokeTyped(EIPC_CHANNELS.ssh.listProcesses, req),
    signalProcess: (req) => invokeTyped(EIPC_CHANNELS.ssh.signalProcess, req),
    listTunnels: (req) => invokeTyped(EIPC_CHANNELS.ssh.listTunnels, req),
    saveTunnel: (req) => invokeTyped(EIPC_CHANNELS.ssh.saveTunnel, req),
    deleteTunnel: (req) => invokeTyped(EIPC_CHANNELS.ssh.deleteTunnel, req),
    startTunnel: (req) => invokeTyped(EIPC_CHANNELS.ssh.startTunnel, req),
    stopTunnel: (req) => invokeTyped(EIPC_CHANNELS.ssh.stopTunnel, req),
    listQuickCommands: () => invokeTyped(EIPC_CHANNELS.ssh.listQuickCommands),
    saveQuickCommand: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.saveQuickCommand, req),
    deleteQuickCommand: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.deleteQuickCommand, req),
    listBookmarks: (req) => invokeTyped(EIPC_CHANNELS.ssh.listBookmarks, req),
    saveBookmark: (req) => invokeTyped(EIPC_CHANNELS.ssh.saveBookmark, req),
    deleteBookmark: (req) => invokeTyped(EIPC_CHANNELS.ssh.deleteBookmark, req),
    listCommandHistory: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.listCommandHistory, req),
    listAuditLogs: (req) => invokeTyped(EIPC_CHANNELS.ssh.listAuditLogs, req),
    syncCoworkContext: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.syncCoworkContext, req),
    sendToCoworkDiagnosis: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.sendToCoworkDiagnosis, req),
    onHostStateChanged: (listener: (event: SshHostStateEvent) => void) => {
      const handler = (
        _evt: Electron.IpcRendererEvent,
        payload: SshHostStateEvent,
      ) => {
        listener(payload);
      };
      ipcRenderer.on(EIPC_CHANNELS.ssh.onHostStateChanged, handler);
      return () => {
        ipcRenderer.removeListener(
          EIPC_CHANNELS.ssh.onHostStateChanged,
          handler,
        );
      };
    },
    listLocalShells: () => invokeTyped(EIPC_CHANNELS.ssh.listLocalShells),
    openLocalShell: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.openLocalShell, req),
    writeLocalShell: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.writeLocalShell, req),
    closeLocalShell: (req) =>
      invokeTyped(EIPC_CHANNELS.ssh.closeLocalShell, req),
    onLocalShellEvent: (listener: (event: SshLocalShellEvent) => void) => {
      const handler = (
        _evt: Electron.IpcRendererEvent,
        payload: SshLocalShellEvent,
      ) => {
        listener(payload);
      };
      ipcRenderer.on(EIPC_CHANNELS.ssh.onLocalShellEvent, handler);
      return () => {
        ipcRenderer.removeListener(
          EIPC_CHANNELS.ssh.onLocalShellEvent,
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

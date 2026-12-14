import { contextBridge, ipcRenderer } from "electron";
import {
  EIPC_CHANNELS,
  type CoworkEvent,
  type NavisPreloadApi,
} from "@navis/ipc-contract";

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
};

if (isTrustedRendererOrigin()) {
  contextBridge.exposeInMainWorld("navis", Object.freeze(navisApi));
} else {
  console.error(
    "[navis:preload] Refused to expose EIPC bridge on untrusted origin or subframe:",
    window.location.href,
  );
}

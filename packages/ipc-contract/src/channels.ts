/**
 * Namespaced EIPC channel naming mirroring Claude Desktop's
 * `$eipc_message$_<namespace>_$_<method>` convention.
 */

export function eipcMessageChannel<
  TDomain extends string,
  TMethod extends string,
>(domain: TDomain, method: TMethod): `$eipc_message$_navis.${TDomain}_$_${TMethod}` {
  return `$eipc_message$_navis.${domain}_$_${method}`;
}

export function eipcEventChannel<
  TDomain extends string,
  TEvent extends string,
>(domain: TDomain, event: TEvent): `$eipc_event$_navis.${TDomain}_$_${TEvent}` {
  return `$eipc_event$_navis.${domain}_$_${event}`;
}

export const EIPC_CHANNELS = {
  window: {
    minimize: eipcMessageChannel("window", "minimize"),
    maximize: eipcMessageChannel("window", "maximize"),
    close: eipcMessageChannel("window", "close"),
    isMaximized: eipcMessageChannel("window", "isMaximized"),
    getPlatformInfo: eipcMessageChannel("window", "getPlatformInfo"),
    openPath: eipcMessageChannel("window", "openPath"),
    selectFolder: eipcMessageChannel("window", "selectFolder"),
    selectFiles: eipcMessageChannel("window", "selectFiles"),
  },
  cowork: {
    listSessions: eipcMessageChannel("cowork", "listSessions"),
    createSession: eipcMessageChannel("cowork", "createSession"),
    getSession: eipcMessageChannel("cowork", "getSession"),
    deleteSession: eipcMessageChannel("cowork", "deleteSession"),
    sendMessage: eipcMessageChannel("cowork", "sendMessage"),
    interruptSession: eipcMessageChannel("cowork", "interruptSession"),
    setModel: eipcMessageChannel("cowork", "setModel"),
    setPermissionMode: eipcMessageChannel("cowork", "setPermissionMode"),
    setThinkingConfig: eipcMessageChannel("cowork", "setThinkingConfig"),
    addFolderMount: eipcMessageChannel("cowork", "addFolderMount"),
    updateFolderMountMode: eipcMessageChannel("cowork", "updateFolderMountMode"),
    uploadFiles: eipcMessageChannel("cowork", "uploadFiles"),
    listOutputs: eipcMessageChannel("cowork", "listOutputs"),
    readOutputPreview: eipcMessageChannel("cowork", "readOutputPreview"),
    exportOutput: eipcMessageChannel("cowork", "exportOutput"),
    searchTranscripts: eipcMessageChannel("cowork", "searchTranscripts"),
    onEvent: eipcEventChannel("cowork", "onEvent"),
  },
  approval: {
    listPending: eipcMessageChannel("approval", "listPending"),
    decide: eipcMessageChannel("approval", "decide"),
    answerDialog: eipcMessageChannel("approval", "answerDialog"),
  },
  models: {
    listProfiles: eipcMessageChannel("models", "listProfiles"),
    saveProfile: eipcMessageChannel("models", "saveProfile"),
    deleteProfile: eipcMessageChannel("models", "deleteProfile"),
    testProfile: eipcMessageChannel("models", "testProfile"),
    fetchModels: eipcMessageChannel("models", "fetchModels"),
    getAgentConfig: eipcMessageChannel("models", "getAgentConfig"),
    saveAgentConfig: eipcMessageChannel("models", "saveAgentConfig"),
    getAuthStatus: eipcMessageChannel("models", "getAuthStatus"),
    triggerOfficialLogin: eipcMessageChannel("models", "triggerOfficialLogin"),
    getUsageSummary: eipcMessageChannel("models", "getUsageSummary"),
  },
  vm: {
    getStatus: eipcMessageChannel("vm", "getStatus"),
    startVM: eipcMessageChannel("vm", "startVM"),
    stopVM: eipcMessageChannel("vm", "stopVM"),
    getExecutionMode: eipcMessageChannel("vm", "getExecutionMode"),
    setExecutionMode: eipcMessageChannel("vm", "setExecutionMode"),
    configure: eipcMessageChannel("vm", "configure"),
    refreshProxy: eipcMessageChannel("vm", "refreshProxy"),
  },
  skills: {
    listSkills: eipcMessageChannel("skills", "listSkills"),
    toggleSkill: eipcMessageChannel("skills", "toggleSkill"),
  },
  mcp: {
    listServers: eipcMessageChannel("mcp", "listServers"),
    addServer: eipcMessageChannel("mcp", "addServer"),
    removeServer: eipcMessageChannel("mcp", "removeServer"),
    toggleServer: eipcMessageChannel("mcp", "toggleServer"),
    reloadServer: eipcMessageChannel("mcp", "reloadServer"),
  },
  schedules: {
    listSchedules: eipcMessageChannel("schedules", "listSchedules"),
    createSchedule: eipcMessageChannel("schedules", "createSchedule"),
    toggleSchedule: eipcMessageChannel("schedules", "toggleSchedule"),
    deleteSchedule: eipcMessageChannel("schedules", "deleteSchedule"),
    runNow: eipcMessageChannel("schedules", "runNow"),
  },
  settings: {
    get: eipcMessageChannel("settings", "get"),
    update: eipcMessageChannel("settings", "update"),
    resetShortcuts: eipcMessageChannel("settings", "resetShortcuts"),
    openConfigFile: eipcMessageChannel("settings", "openConfigFile"),
    openDevTools: eipcMessageChannel("settings", "openDevTools"),
    restartOpsDaemon: eipcMessageChannel("settings", "restartOpsDaemon"),
    exportDiagnostics: eipcMessageChannel("settings", "exportDiagnostics"),
    clearCacheAndRestart: eipcMessageChannel("settings", "clearCacheAndRestart"),
    exportAllSessions: eipcMessageChannel("settings", "exportAllSessions"),
    pruneInactiveSessions: eipcMessageChannel("settings", "pruneInactiveSessions"),
    testNotification: eipcMessageChannel("settings", "testNotification"),
  },
  storage: {
    getInfo: eipcMessageChannel("storage", "getInfo"),
    getBreakdown: eipcMessageChannel("storage", "getBreakdown"),
    pickTargetFolder: eipcMessageChannel("storage", "pickTargetFolder"),
    relocate: eipcMessageChannel("storage", "relocate"),
    resetToDefault: eipcMessageChannel("storage", "resetToDefault"),
    onProgress: eipcEventChannel("storage", "onProgress"),
  },
} as const;

export type EipcChannelTree = typeof EIPC_CHANNELS;

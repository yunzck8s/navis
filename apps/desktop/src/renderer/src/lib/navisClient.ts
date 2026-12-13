import type { NavisPreloadApi } from "@navis/ipc-contract";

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
    openPath: async () => ({ ok: false, error: "Preview mode" }),
    selectFolder: async () => null,
    selectFiles: async () => [],
  },
  cowork: {
    listSessions: async () => [],
    createSession: async () => {
      throw new Error("Electron preload bridge unavailable");
    },
    getSession: async () => null,
    deleteSession: async () => ({ ok: true }),
    sendMessage: async () => ({ ok: false }),
    interruptSession: async () => ({ ok: true }),
    setModel: async () => {
      throw new Error("Electron preload bridge unavailable");
    },
    setPermissionMode: async () => {
      throw new Error("Electron preload bridge unavailable");
    },
    addFolderMount: async () => {
      throw new Error("Electron preload bridge unavailable");
    },
    updateFolderMountMode: async () => {
      throw new Error("Electron preload bridge unavailable");
    },
    uploadFiles: async () => [],
    listOutputs: async () => [],
    readOutputPreview: async () => {
      throw new Error("Electron preload bridge unavailable");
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
      throw new Error("Electron preload bridge unavailable");
    },
    deleteProfile: async () => ({ ok: true }),
    testProfile: async () => ({ ok: false, latencyMs: 0, message: "Preview mode" }),
    getAuthStatus: async () => ({
      claude: {
        installed: false,
        authenticated: false,
        loginCommand: "claude /login",
        note: "Preview mode",
      },
      codex: {
        installed: false,
        authenticated: false,
        loginCommand: "codex login",
        note: "Preview mode",
      },
      opsDaemonConnected: false,
    }),
    triggerOfficialLogin: async () => ({
      started: false,
      command: "claude /login",
      instructions: "Run in terminal",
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
      localExecConsented: false,
      hypervisorAvailable: false,
      hypervisorDetail: "Preview mode",
      servicePipePath: "\\\\.\\pipe\\navis-cowork-svc",
      serviceConnected: false,
      serviceDetail: "Preview mode",
      bundleReady: false,
      bundleDir: "",
      bundleDisks: [],
      vmRunning: false,
      guestConnected: false,
      actionableHint: "Preview mode",
    }),
    startVM: async () => noopFallback.vm.getStatus(),
    stopVM: async () => noopFallback.vm.getStatus(),
    getExecutionMode: async () => ({ mode: "vm", localExecConsented: false }),
    setExecutionMode: async () => noopFallback.vm.getStatus(),
  },
  skills: {
    listSkills: async () => [],
    toggleSkill: async () => {
      throw new Error("Preview mode");
    },
  },
  mcp: {
    listServers: async () => [],
    addServer: async () => {
      throw new Error("Preview mode");
    },
    removeServer: async () => ({ ok: true }),
    toggleServer: async () => {
      throw new Error("Preview mode");
    },
  },
  schedules: {
    listSchedules: async () => [],
    createSchedule: async () => {
      throw new Error("Preview mode");
    },
    toggleSchedule: async () => {
      throw new Error("Preview mode");
    },
    deleteSchedule: async () => ({ ok: true }),
    runNow: async () => ({ ok: false }),
  },
};

export function getNavisApi(): NavisPreloadApi {
  return window.navis ?? noopFallback;
}

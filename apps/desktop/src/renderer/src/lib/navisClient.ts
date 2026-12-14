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
  };
}

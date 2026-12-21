// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  type CoworkEvent,
  type CoworkSession,
  DEFAULT_APP_SETTINGS,
  type ModelProfile,
  type NavisPreloadApi,
} from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "../src/renderer/src/App";
import { turnExpansionStore } from "../src/renderer/src/components/TurnStatus";
import { getConfiguredProfiles } from "../src/renderer/src/lib/modelConfig";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

function createDefaultTestProfiles(): ModelProfile[] {
  return [
    {
      id: "anthropic-api",
      name: "Anthropic API",
      track: "api-key",
      provider: "anthropic",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-5",
      availableModels: ["claude-sonnet-4-5", "claude-opus-4-6"],
      authHeader: "x-api-key",
      hasApiKey: false,
      isPreset: true,
    },
    {
      id: "openai-api",
      name: "OpenAI API",
      track: "api-key",
      provider: "openai",
      protocol: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.4",
      availableModels: ["gpt-5.4", "gpt-5.4-mini"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
    },
    {
      id: "google-gemini",
      name: "Google Gemini",
      track: "api-key",
      provider: "google",
      protocol: "google",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-pro",
      availableModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
      authHeader: "x-goog-api-key",
      hasApiKey: false,
      isPreset: true,
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      availableModels: ["deepseek-chat", "deepseek-reasoner"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
    },
    {
      id: "minimax",
      name: "MiniMax",
      track: "api-key",
      provider: "minimax",
      protocol: "anthropic",
      baseUrl: "https://api.minimaxi.com/anthropic",
      model: "MiniMax-M2.5",
      availableModels: ["MiniMax-M2.5", "MiniMax-M2.7"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
    },
    {
      id: "openrouter",
      name: "OpenRouter",
      track: "api-key",
      provider: "openrouter",
      protocol: "openai-chat",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "anthropic/claude-sonnet-4",
      availableModels: ["anthropic/claude-sonnet-4"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
    },
    {
      id: "ollama-local",
      name: "Ollama / vLLM Local",
      track: "api-key",
      provider: "ollama",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-coder:32b",
      availableModels: ["qwen2.5-coder:32b"],
      authHeader: "none",
      hasApiKey: false,
      isPreset: true,
    },
    {
      id: "external-gateway",
      name: "External Gateway",
      track: "external-gateway",
      provider: "custom",
      protocol: "anthropic",
      baseUrl: "http://127.0.0.1:8317",
      model: "claude-sonnet-4-5",
      availableModels: ["claude-sonnet-4-5"],
      authHeader: "bearer",
      hasApiKey: false,
      isPreset: true,
    },
  ];
}

function createMockNavisApi(opts?: {
  hasConfiguredModel?: boolean;
  opsDaemonConnected?: boolean;
  profiles?: ModelProfile[];
}) {
  let eventListener: ((ev: CoworkEvent) => void) | null = null;
  const decideSpy = vi.fn(async () => ({ ok: true }));
  const answerDialogSpy = vi.fn(async () => ({ ok: true }));
  const compactSpy = vi.fn(async () => ({
    ok: true,
    compacted: true,
    beforeTokens: 18500,
    afterTokens: 3200,
  }));
  const defaultProfiles = createDefaultTestProfiles();
  const saveProfileSpy = vi.fn(async (req) => ({
    ...defaultProfiles[0],
    ...req,
    id: req.id ?? "custom-1",
    availableModels: req.availableModels ?? [req.model],
    hasApiKey: true,
    isPreset: false,
  }));

  const hasConfiguredModel = opts?.hasConfiguredModel ?? true;
  const opsDaemonConnected = opts?.opsDaemonConnected ?? true;
  const initialProfiles =
    opts?.profiles ??
    defaultProfiles.map((p) =>
      hasConfiguredModel && p.id === "anthropic-api"
        ? { ...p, hasApiKey: true, isPreset: false }
        : p,
    );

  const firstConfigured = getConfiguredProfiles(initialProfiles)[0];
  const mockSession: CoworkSession = {
    id: "cw-demo-1",
    title: "Q4 运维审计",
    profileId: firstConfigured?.id ?? "",
    model: firstConfigured?.model ?? "claude-sonnet-4-5",
    permissionMode: "ask",
    executionMode: "vm",
    status: "idle",
    pendingApprovals: 0,
    mountCount: 1,
    outputCount: 1,
    workspaceDir: "C:\\Users\\demo\\AppData\\Local\\Navis\\sessions\\cw-demo-1",
    uploads: [],
    mounts: [
      {
        id: "mnt-1",
        name: "infra-config",
        hostPath: "C:\\projects\\infra-config",
        vmPath: "/sessions/cw-demo-1/mnt/infra-config",
        mode: "rw",
        addedAt: "2026-12-13T10:00:00.000Z",
      },
    ],
    outputs: [
      {
        relativePath: "audit-report.md",
        name: "audit-report.md",
        sizeBytes: 2048,
        mimeType: "text/markdown",
        modifiedAt: "2026-12-13T10:05:00.000Z",
        previewUrl: "navis-file://cw-demo-1/outputs/audit-report.md",
        isPreviewableText: true,
        isPreviewableImage: false,
      },
    ],
    timeline: [],
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:05:00.000Z",
  };

  const getUpdate = async () => ({
    status: "idle" as const, platform: "win32" as const, currentVersion: "0.0.1",
  });
  const api: NavisPreloadApi = {
    updates: {
      getState: getUpdate, check: getUpdate, download: getUpdate, install: getUpdate,
      onChanged: () => () => undefined,
    },
    window: {
      minimize: vi.fn(async () => undefined),
      maximize: vi.fn(async () => false),
      close: vi.fn(async () => undefined),
      isMaximized: vi.fn(async () => false),
      getPlatformInfo: vi.fn(async () => ({
        platform: "win32" as const,
        arch: "x64",
        osRelease: "10.0.26100",
        appVersion: "0.2.0",
        electronVersion: "45.7.0",
        nodeVersion: "24.13.1",
        nativeAddonLoaded: false,
        material: "mica" as const,
      })),
      openPath: vi.fn(async () => ({ ok: true })),
      openExternal: vi.fn(async () => ({ ok: true })),
      selectFolder: vi.fn(async () => null),
      selectFiles: vi.fn(async () => []),
    },
    cowork: {
      managedTool: vi.fn(async () => ({})),
      agentRuns: vi.fn(async () => ({})),
      listSessions: vi.fn(async () => [
        {
          id: mockSession.id,
          title: mockSession.title,
          profileId: mockSession.profileId,
          model: mockSession.model,
          permissionMode: mockSession.permissionMode,
          executionMode: mockSession.executionMode,
          status: mockSession.status,
          pendingApprovals: 0,
          mountCount: 1,
          outputCount: 1,
          createdAt: mockSession.createdAt,
          updatedAt: mockSession.updatedAt,
        },
      ]),
      createSession: vi.fn(async () => mockSession),
      getSession: vi.fn(async () => mockSession),
      renameSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => ({ ok: true })),
      sendMessage: vi.fn(async () => ({ ok: true })),
      interruptSession: vi.fn(async () => ({ ok: true })),
      setModel: vi.fn(async () => mockSession),
      setPermissionMode: vi.fn(async () => mockSession),
      setThinkingConfig: vi.fn(async (req) => ({
        ...mockSession,
        thinkingEnabled: req.thinkingEnabled,
        thinkingEffort: req.thinkingEffort,
      })),
      setMemoryEnabled: vi.fn(async (req) => ({
        ...mockSession,
        memoryEnabled: req.enabled,
      })),
      addFolderMount: vi.fn(async () => mockSession.mounts[0]),
      updateFolderMountMode: vi.fn(async () => mockSession.mounts[0]),
      uploadFiles: vi.fn(async () => []),
      removeUploadedFile: vi.fn(async () => ({ ok: true })),
      uploadPastedFile: vi.fn(async () => ({
        id: "up-paste",
        name: "paste.png",
        relativePath: "paste.png",
        sizeBytes: 128,
        mimeType: "image/png",
        uploadedAt: "2026-12-16T00:00:00.000Z",
      })),
      regenerateTurn: vi.fn(async () => ({ ok: true })),
      editAndResend: vi.fn(async () => ({ ok: true })),
      steerMessage: vi.fn(async () => ({ ok: true, delivered: true })),
      listBackgroundTasks: vi.fn(async () => []),
      stopBackgroundTask: vi.fn(async () => ({ ok: true })),
      stopSubagent: vi.fn(async () => ({ ok: true })),
      workspaceDiff: vi.fn(async () => ""),
      listOutputs: vi.fn(async () => mockSession.outputs),
      readOutputPreview: vi.fn(async () => ({
        relativePath: "audit-report.md",
        name: "audit-report.md",
        mimeType: "text/markdown",
        sizeBytes: 2048,
        encoding: "utf8" as const,
        content: "# 审计报告\n\n一切正常。",
        truncated: false,
        previewUrl: "navis-file://cw-demo-1/outputs/audit-report.md",
      })),
      exportOutput: vi.fn(async () => ({
        ok: true,
        exportedPath: "C:\\out\\audit-report.md",
      })),
      searchTranscripts: vi.fn(async () => []),
      compactSession: compactSpy,
      enqueueFollowUp: vi.fn(async ({ sessionId, itemId, text, attachments }) => {
        const timestamp = new Date().toISOString();
        const followUp = [
          ...(useAppStore.getState().queueBySession[sessionId]?.followUp ?? []),
          { id: itemId, text, attachments, status: "queued" as const, createdAt: timestamp },
        ];
        eventListener?.({
          type: "queue.updated", sessionId, timestamp, steering: [], followUp,
          paused: false, unwinding: false, canResume: true, readyForDispatch: false,
        });
        return { ok: true, items: followUp };
      }),
      dispatchNextQueued: vi.fn(async () => ({ ok: false, reason: "LEGACY_RUNTIME_UNSUPPORTED" })),
      reorderQueue: vi.fn(async () => ({ ok: false, code: "LEGACY_RUNTIME_UNSUPPORTED" })),
      updateQueued: vi.fn(async () => ({ ok: false, code: "LEGACY_RUNTIME_UNSUPPORTED" })),
      promoteQueuedToSteer: vi.fn(async () => ({ ok: false, code: "LEGACY_RUNTIME_UNSUPPORTED" })),
      resumeQueue: vi.fn(async () => ({ ok: false, code: "LEGACY_RUNTIME_UNSUPPORTED" })),
      removeQueued: vi.fn(async () => ({ ok: false, code: "LEGACY_RUNTIME_UNSUPPORTED" })),
      getContextSnapshot: vi.fn(async () => ({
        contextWindow: 0,
        totalTokens: 0,
        percent: 0,
        breakdown: { systemAndRules: 0, history: 0, toolCache: 0, reasoning: 0 },
        loadedAgentsFiles: [],
        activeSkills: [],
        compactionAnchors: [],
      })),
      getSessionTree: vi.fn(async (req) => ({
        sessionId: req.sessionId,
        activeLeafId: null,
        branchCount: 0,
        nodes: [],
      })),
      navigateBranch: vi.fn(async () => ({ ok: false, activeLeafId: null })),
      forkSession: vi.fn(async () => ({ ok: false })),
      onEvent: (cb) => {
        eventListener = cb;
        return () => {
          eventListener = null;
        };
      },
    },
    approval: {
      listPending: vi.fn(async () => ({ approvals: [], dialogs: [] })),
      decide: decideSpy,
      answerDialog: answerDialogSpy,
    },
    models: {
      listProfiles: vi.fn(async () => initialProfiles),
      saveProfile: saveProfileSpy,
      deleteProfile: vi.fn(async () => ({ ok: true })),
      testProfile: vi.fn(async () => ({
        ok: true,
        latencyMs: 42,
        statusCode: 200,
        message: "OK",
      })),
      fetchModels: vi.fn(async () => ({
        ok: true,
        source: "curated-catalog" as const,
        models: [],
        probeSteps: [],
        latencyMs: 18,
        message: "已同步模型列表",
      })),
      getAgentConfig: vi.fn(async () => ({
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      })),
      saveAgentConfig: vi.fn(async (cfg) => cfg),
      getGatewayStatus: vi.fn(async () => ({
        opsDaemonConnected,
        opsDaemonAddr: opsDaemonConnected ? "http://127.0.0.1:41999" : undefined,
      })),
      getUsageSummary: vi.fn(async () => ({
        totalRequests: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalEstimatedCostUsd: 0,
        byProfile: [],
      })),
    },
    vm: {
      getStatus: vi.fn(async () => ({
        platform: "win32" as const,
        executionMode: "vm" as const,
        localExecConsented: true,
        hypervisorAvailable: true,
        hypervisorDetail: "Hyper-V 虚拟化服务运行中",
        servicePipePath: "\\\\.\\pipe\\navis-cowork-svc",
        serviceConnected: false,
        serviceDetail: "未连接",
        bundleReady: false,
        bundleDir: "C:\\Users\\demo\\AppData\\Local\\Navis\\vm-bundle",
        bundleDisks: [
          { name: "vmlinux", path: "vmlinux", exists: false, sizeBytes: 0 },
          {
            name: "rootfs.vhdx",
            path: "rootfs.vhdx",
            exists: false,
            sizeBytes: 0,
          },
        ],
        vmRunning: false,
        guestConnected: false,
        actionableHint: "运行环境已就绪（自动沙箱托管）",
      })),
      startVM: vi.fn(async () => api.vm.getStatus()),
      stopVM: vi.fn(async () => api.vm.getStatus()),
      getExecutionMode: vi.fn(async () => ({
        mode: "vm" as const,
        localExecConsented: true,
      })),
      setExecutionMode: vi.fn(async () => api.vm.getStatus()),
      configure: vi.fn(async () => api.vm.getStatus()),
      refreshProxy: vi.fn(async () => ({ ok: true })),
    },
    library: {
      listSkills: vi.fn(async () => []),
      previewSkill: vi.fn(async () => null),
      changeSkill: vi.fn(async () => []),
    },
    memory: {
      listScopes: vi.fn(async () => []),
      listFiles: vi.fn(async () => []),
      readFile: vi.fn(async () => {
        throw new Error("not found");
      }),
      writeFile: vi.fn(async () => {
        throw new Error("not found");
      }),
      deleteFile: vi.fn(async () => ({ ok: true, indexUpdated: false })),
      consolidate: vi.fn(async () => ({
        ok: true,
        scopeId: "global",
        summary: "ok",
        changedFiles: [],
        usedModel: false,
      })),
      reset: vi.fn(async () => ({ ok: true, deletedFiles: 0 })),
      openFolder: vi.fn(async () => ({ ok: true })),
      onChanged: vi.fn(() => () => undefined),
    },
    skills: {
      listSkills: vi.fn(async () => [
        {
          id: "cowork-workspace",
          name: "Cowork Workspace",
          description: "Workspace guidelines",
          tier: "core",
          category: "workspace",
          entry: "cowork-workspace/SKILL.md",
          enabled: true,
          source: "bundled" as const,
        },
      ]),
      toggleSkill: vi.fn(async () => ({
        id: "cowork-workspace",
        name: "Cowork Workspace",
        description: "Workspace guidelines",
        tier: "core",
        category: "workspace",
        entry: "cowork-workspace/SKILL.md",
        enabled: false,
        source: "bundled" as const,
      })),
    },
    mcp: {
      listServers: vi.fn(async () => []),
      addServer: vi.fn(async (req) => ({
        id: "mcp-ext-1",
        name: req.name,
        transport: req.transport,
        command: req.command,
        args: req.args,
        url: req.url,
        envKeys: Object.keys(req.env ?? {}),
        enabled: true,
        builtIn: false,
        status: "connected" as const,
        toolCount: 1,
        tools: [{ name: "ping", description: "Ping remote endpoint" }],
      })),
      removeServer: vi.fn(async () => ({ ok: true })),
      toggleServer: vi.fn(async () => {
        throw new Error("not called");
      }),
      reloadServer: vi.fn(async () => {
        throw new Error("not called");
      }),
    },
    schedules: {
      listSchedules: vi.fn(async () => []),
      createSchedule: vi.fn(async () => {
        throw new Error("not called");
      }),
      toggleSchedule: vi.fn(async () => {
        throw new Error("not called");
      }),
      deleteSchedule: vi.fn(async () => ({ ok: true })),
      runNow: vi.fn(async () => ({ ok: true })),
    },
    settings: {
      get: vi.fn(async () => ({ ...DEFAULT_APP_SETTINGS })),
      update: vi.fn(async (patch) => ({ ...DEFAULT_APP_SETTINGS, ...patch })),
      resetShortcuts: vi.fn(async () => ({
        ...DEFAULT_APP_SETTINGS,
        shortcuts: {},
      })),
      openConfigFile: vi.fn(async () => ({ ok: true })),
      openDevTools: vi.fn(async () => ({ ok: true })),
      restartOpsDaemon: vi.fn(async () => ({ ok: true })),
      exportDiagnostics: vi.fn(async () => ({ ok: false, cancelled: true })),
      clearCacheAndRestart: vi.fn(async () => ({ ok: true })),
      exportAllSessions: vi.fn(async () => ({ ok: false, cancelled: true })),
      pruneInactiveSessions: vi.fn(async () => ({
        ok: true,
        matchedCount: 0,
        freedBytes: 0,
        deletedIds: [],
      })),
      testNotification: vi.fn(async () => ({ ok: true })),
    },
    storage: {
      getInfo: vi.fn(async () => ({
        isCustomRoot: false,
        rootDir: "C:\\Users\\demo\\AppData\\Roaming\\@navis\\desktop\\navis-data",
        dataDir: "C:\\Users\\demo\\AppData\\Roaming\\@navis\\desktop\\navis-data",
        vmBundleDir: "C:\\Users\\demo\\AppData\\Local\\Navis\\vm-bundle",
        defaultDataDir:
          "C:\\Users\\demo\\AppData\\Roaming\\@navis\\desktop\\navis-data",
        defaultVmBundleDir: "C:\\Users\\demo\\AppData\\Local\\Navis\\vm-bundle",
        canRelocate: true,
        diskFreeBytes: 100 * 1024 * 1024 * 1024,
        diskTotalBytes: 500 * 1024 * 1024 * 1024,
      })),
      getBreakdown: vi.fn(async () => ({
        scannedAt: "2026-12-15T00:00:00.000Z",
        totalBytes: 2048,
        dataDir: "C:\\Users\\demo\\AppData\\Roaming\\@navis\\desktop\\navis-data",
        vmBundleDir: "C:\\Users\\demo\\AppData\\Local\\Navis\\vm-bundle",
        coworkTasks: {
          totalBytes: 1024,
          sessionCount: 1,
          inactive30dBytes: 0,
          inactive30dCount: 0,
          transcriptsBytes: 512,
          uploadsBytes: 256,
          outputsBytes: 128,
          metadataAndDbBytes: 128,
        },
        runtime: {
          totalBytes: 1024,
          items: [
            {
              name: "rootfs.vhdx",
              label: "工作区系统镜像 (rootfs.vhdx)",
              category: "workspace_image" as const,
              exists: false,
              sizeBytes: 0,
            },
          ],
        },
        cachesAndLogs: {
          totalBytes: 0,
          logsBytes: 0,
          webCacheBytes: 0,
          otherBytes: 0,
        },
      })),
      pickTargetFolder: vi.fn(async () => ({ cancelled: true })),
      relocate: vi.fn(async () => ({ ok: true })),
      resetToDefault: vi.fn(async () => ({ ok: true })),
      onProgress: vi.fn(() => () => undefined),
    },
    k8s: {
      listClusters: vi.fn(async () => []),
      connectCluster: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      disconnectCluster: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      updateClusterPrefs: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      listKubeconfigSources: vi.fn(async () => []),
      addKubeconfigSource: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      importKubeconfigYaml: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      removeKubeconfigSource: vi.fn(async () => ({ ok: true })),
      rescanKubeconfigSources: vi.fn(async () => []),
      issueStreamLease: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      getClusterOverview: vi.fn(async (req) => ({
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
        metricsSource: "none" as const,
        recentWarnings: [],
        updatedAt: new Date().toISOString(),
      })),
      getCapabilities: vi.fn(async (req) => ({
        clusterId: req.clusterId,
        apiResources: [],
        crds: [],
        allowedActions: {},
        rulesReviewSkipped: false,
        discoveredAt: new Date().toISOString(),
      })),
      listNamespaces: vi.fn(async () => []),
      getResource: vi.fn(async () => null),
      listResources: vi.fn(async () => []),
      previewApplyDiff: vi.fn(async () => ({
        beforeYaml: "",
        afterYaml: "",
        conflicts: [],
        warnings: [],
        isNewResource: false,
      })),
      applyYaml: vi.fn(async () => ({
        ok: false,
        appliedResources: [],
        warnings: [],
        error: "not implemented",
      })),
      executeAction: vi.fn(async () => ({
        ok: false,
        message: "not implemented",
      })),
      getRolloutHistory: vi.fn(async () => ({ revisions: [] })),
      listPortForwards: vi.fn(async () => []),
      startPortForward: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      stopPortForward: vi.fn(async () => ({ ok: true })),
      listHelmReleases: vi.fn(async () => []),
      getHelmReleaseDetail: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      installHelmChart: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      upgradeHelmRelease: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      rollbackHelmRelease: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      uninstallHelmRelease: vi.fn(async () => ({ ok: true })),
      listHelmCharts: vi.fn(async () => []),
      previewHelmUpgradeDiff: vi.fn(async () => ({
        beforeManifest: "",
        afterManifest: "",
        unifiedDiff: "",
      })),
      getHelmRevisionDetail: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      listHelmRepos: vi.fn(async () => []),
      addHelmRepo: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      removeHelmRepo: vi.fn(async () => ({ ok: true })),
      updateHelmRepos: vi.fn(async () => ({ ok: true, updated: [] })),
      queryMetrics: vi.fn(async () => ({
        source: "none" as const,
        series: [],
        sampledAt: new Date().toISOString(),
      })),
      getMetricsSnapshot: vi.fn(async () => ({
        source: "none" as const,
        sampledAt: new Date().toISOString(),
        items: {},
      })),
      listAuditLogs: vi.fn(async () => []),
      syncCoworkContext: vi.fn(async () => ({ ok: true })),
      sendToCoworkDiagnosis: vi.fn(async () => ({
        ok: false,
        sessionId: "",
        error: "not implemented",
      })),
      onClusterStateChanged: vi.fn(() => () => undefined),
    },
    ssh: {
      listHosts: vi.fn(async () => []),
      saveHost: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      deleteHost: vi.fn(async () => ({ ok: true })),
      duplicateHost: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      testConnection: vi.fn(async () => ({ ok: false })),
      pingHosts: vi.fn(async () => ({ results: [] })),
      listGroups: vi.fn(async () => []),
      saveGroup: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      deleteGroup: vi.fn(async () => ({ ok: true })),
      reorderGroups: vi.fn(async () => []),
      listIdentities: vi.fn(async () => []),
      saveIdentity: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      deleteIdentity: vi.fn(async () => ({ ok: true })),
      generateKeyPair: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      listKnownHosts: vi.fn(async () => []),
      removeKnownHost: vi.fn(async () => ({ ok: true })),
      listSshConfigSources: vi.fn(async () => []),
      rescanSshConfig: vi.fn(async () => []),
      importHosts: vi.fn(async () => ({ imported: [], skipped: 0, warnings: [] })),
      exportHosts: vi.fn(async () => ({
        format: "ssh_config" as const,
        content: "",
        hostCount: 0,
        redactedSecrets: true,
      })),
      issueStreamLease: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      disconnectHost: vi.fn(async () => ({ ok: true })),
      reestablishAll: vi.fn(async () => ({
        ok: true,
        reconnectedHostIds: [],
        failed: {},
      })),
      sftpList: vi.fn(async (req) => ({
        path: req.path ?? ".",
        realPath: req.path ?? ".",
        entries: [],
        elevated: false,
      })),
      sftpStat: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      sftpMkdir: vi.fn(async (req) => ({ ok: true, path: req.path })),
      sftpRename: vi.fn(async () => ({ ok: true })),
      sftpDelete: vi.fn(async () => ({ ok: true, deletedCount: 0 })),
      sftpChmodChown: vi.fn(async () => ({ ok: true })),
      sftpReadFile: vi.fn(async (req) => ({
        path: req.path,
        content: "",
        encoding: req.encoding ?? ("utf-8" as const),
        lineEnding: "lf" as const,
        sizeBytes: 0,
        isBinary: false,
      })),
      sftpWriteFile: vi.fn(async (req) => ({
        ok: true,
        path: req.path,
        sizeBytes: 0,
      })),
      sftpExtract: vi.fn(async (req) => ({
        ok: true,
        targetDir: req.targetDir ?? "",
      })),
      sftpSetPrivilege: vi.fn(async (req) => ({
        hostId: req.hostId,
        elevated: false,
        generation: 0,
      })),
      sftpStartUpload: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      sftpStartDownload: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      sftpStartCrossTransfer: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      sftpControlTransfer: vi.fn(async () => ({ ok: true })),
      sftpListTransfers: vi.fn(async () => []),
      listProcesses: vi.fn(async () => []),
      signalProcess: vi.fn(async () => ({ ok: true })),
      listTunnels: vi.fn(async () => []),
      saveTunnel: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      deleteTunnel: vi.fn(async () => ({ ok: true })),
      startTunnel: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      stopTunnel: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      listQuickCommands: vi.fn(async () => []),
      saveQuickCommand: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      deleteQuickCommand: vi.fn(async () => ({ ok: true })),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      deleteBookmark: vi.fn(async () => ({ ok: true })),
      listCommandHistory: vi.fn(async () => []),
      listAuditLogs: vi.fn(async () => []),
      syncCoworkContext: vi.fn(async () => ({ ok: true })),
      sendToCoworkDiagnosis: vi.fn(async () => ({
        ok: false,
        sessionId: "",
        error: "not implemented",
      })),
      onHostStateChanged: vi.fn(() => () => undefined),
      listLocalShells: vi.fn(async () => []),
      openLocalShell: vi.fn(async () => {
        throw new Error("not implemented");
      }),
      writeLocalShell: vi.fn(async () => ({ ok: true })),
      closeLocalShell: vi.fn(async () => ({ ok: true })),
      onLocalShellEvent: vi.fn(() => () => undefined),
    },
  };

  return {
    api,
    emit: (ev: CoworkEvent) => eventListener?.(ev),
    decideSpy,
    answerDialogSpy,
    saveProfileSpy,
    compactSpy,
  };
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
});

afterEach(() => {
  cleanup();
  delete window.navis;
  document.documentElement.classList.add("dark");
  useAppStore.setState({
    initialized: false,
    activeView: "cowork",
    theme: "dark",
    appSettings: { ...DEFAULT_APP_SETTINGS },
    storageInfo: null,
    storageBreakdown: null,
    storageLoading: false,
    storageMigrationProgress: null,
    sidebarOpen: true,
    inspectorOpen: false,
    inspectorTab: "workspace",
    commandPaletteOpen: false,
    settingsOpen: false,
    settingsTab: "models",
    settingsPrewarmedAt: 0,
    thinkingEnabled: true,
    thinkingEffort: "high",
    sessions: [],
    activeSessionId: null,
    activeSession: null,
    pendingApprovals: [],
    pendingDialogs: [],
    profiles: [],
    gatewayStatus: null,
    previewArtifact: null,
    previewModalOpen: false,
    toastMessage: null,
  });
  turnExpansionStore.reset();
});

describe("getConfiguredProfiles pure filter", () => {
  it("excludes all untouched presets when no API keys or gateways are configured", () => {
    const defaults = createDefaultTestProfiles();
    expect(getConfiguredProfiles(defaults)).toEqual([]);
  });

  it("includes configured API key, Google Gemini, saved keyless local, and external gateway profiles", () => {
    const defaults = createDefaultTestProfiles().map((p) => {
      if (p.id === "google-gemini" || p.id === "deepseek") {
        return { ...p, hasApiKey: true };
      }
      if (p.id === "ollama-local" || p.id === "external-gateway") {
        return { ...p, isPreset: false };
      }
      return p;
    });

    const configured = getConfiguredProfiles(defaults);
    expect(configured.map((p) => p.id)).toEqual([
      "google-gemini",
      "deepseek",
      "ollama-local",
      "external-gateway",
    ]);
  });
});

async function openDemoSession() {
  fireEvent.click(await screen.findByTitle("Q4 运维审计"));
  await waitFor(() => expect(useAppStore.getState().activeSessionId).toBe("cw-demo-1"));
}

describe("Navis Cowork Chinese Claude-style UI smoke tests", () => {
  it("starts without selecting history and stages new tasks locally until the first send", async () => {
    const { api } = createMockNavisApi({ hasConfiguredModel: true });
    window.navis = api;
    render(<App />);
    await screen.findByTitle("Q4 运维审计");
    expect(api.cowork.getSession).not.toHaveBeenCalled();
    expect(useAppStore.getState().activeSessionId).toBeNull();
    for (let i = 0; i < 20; i++) fireEvent.click(screen.getByTestId("new-session-btn"));
    await act(async () => {
      const store = useAppStore.getState();
      await store.setSessionModel("anthropic", "custom");
      await store.addFolderMount("/repo", "ro");
      await store.uploadFiles(["/repo/example.txt"]);
    });
    expect(api.cowork.createSession).not.toHaveBeenCalled();
    expect(api.cowork.uploadFiles).not.toHaveBeenCalled();
    expect(useAppStore.getState().draftSession.uploads[0].name).toBe("example.txt");
    expect(useAppStore.getState().draftSession.mounts[0].mode).toBe("ro");
    expect(useAppStore.getState().draftSession.model).toBe("custom");
    await act(async () => {
      await useAppStore.getState().removeUploadedFile("", "example.txt");
      await useAppStore.getState().prepareSessionForSend("分析日志");
    });
    expect(api.cowork.createSession).toHaveBeenCalledTimes(1);
    expect(api.cowork.addFolderMount).toHaveBeenCalledWith(expect.objectContaining({ hostPath: "/repo", mode: "ro" }));
    expect(useAppStore.getState().activeSession?.timeline.at(-1)?.kind).toBe("user");
  });

  it("keeps the draft after attachment failure and never routes stale approvals to the homepage", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    window.navis = api;
    render(<App />);
    await screen.findByTitle("Q4 运维审计");
    await act(async () => {
      const store = useAppStore.getState();
      await store.uploadFiles(["/repo/missing.log"]);
      await store.sendMessage("查看日志", ["missing.log"]);
      emit({
        type: "dialog.requested", sessionId: "cw-demo-1", timestamp: new Date().toISOString(),
        dialog: {
          sessionId: "cw-demo-1", id: "other-dialog", requestId: "request",
          title: "历史任务问题", prompt: "选择历史任务格式", options: [],
          allowCustomText: true, multiSelect: false, createdAt: new Date().toISOString(),
        },
      });
    });
    expect(api.cowork.sendMessage).not.toHaveBeenCalled();
    expect(api.cowork.deleteSession).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().activeSession).toBeNull();
    expect(useAppStore.getState().draftSession.uploads[0].name).toBe("missing.log");
    expect(screen.queryByText("选择历史任务格式")).not.toBeInTheDocument();
  });

  it("renders Chinese Claude-style shell, default-collapsed inspector, configured-only model picker, HITL cards, Ctrl+K, Settings, and views", async () => {
    const { api, emit, decideSpy, answerDialogSpy } = createMockNavisApi({
      hasConfiguredModel: true,
      opsDaemonConnected: true,
    });
    window.navis = api;

    render(<App />);
    await openDemoSession();

    // 1. Greeting, centered composer, subtle roadmap line, zero VM Sandbox chrome
    await waitFor(() => {
      expect(screen.getByTestId("empty-greeting")).toHaveTextContent(
        "今天一起处理什么？",
      );
    });
    expect(screen.queryByText("SSH（即将推出）")).not.toBeInTheDocument();
    expect(screen.getByTestId("nav-mode-ssh")).toBeInTheDocument();
    expect(screen.queryByText(/VM Sandbox/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId("nav-vm")).not.toBeInTheDocument();

    // 2. Inspector drawer is strictly collapsed by default; opening it shows mounts & outputs
    expect(screen.queryByTestId("inspector-drawer")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("toggle-inspector-btn"));
    expect(await screen.findByTestId("inspector-drawer")).toBeInTheDocument();
    expect(screen.getAllByText("infra-config").length).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getByTestId("inspector-tab-outputs"));
    expect(await screen.findByText("audit-report.md")).toBeInTheDocument();

    // 3. Chat model picker shows ONLY configured models (never unconfigured presets)
    fireEvent.click(screen.getByTestId("model-picker-trigger"));
    const menu = await screen.findByTestId("model-picker-menu");
    expect(menu).toHaveTextContent("Anthropic API");
    expect(menu).not.toHaveTextContent("DeepSeek");
    expect(menu).not.toHaveTextContent("OpenRouter");
    expect(menu).not.toHaveTextContent("Ollama");

    // 4. Live HITL approval & interactive elicitation cards work in Chinese
    act(() => {
      emit({
        type: "approval.requested",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-13T10:10:00.000Z",
        approval: {
          id: "apr-live-1",
          sessionId: "cw-demo-1",
          requestId: "req-1",
          kind: "can_use_tool",
          toolName: "Bash",
          title: "确认执行命令",
          summary: "命令：kubectl get pods",
          input: { command: "kubectl get pods" },
          riskLevel: "medium",
          createdAt: "2026-12-13T10:10:00.000Z",
        },
      });
      emit({
        type: "dialog.requested",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-13T10:10:01.000Z",
        dialog: {
          id: "dlg-live-1",
          sessionId: "cw-demo-1",
          requestId: "req-2",
          title: "选择导出格式",
          prompt: "请选择交付报告的文件格式",
          options: [{ label: "DOCX 文档", value: "docx" }],
          allowCustomText: true,
          multiSelect: false,
          createdAt: "2026-12-13T10:10:01.000Z",
        },
      });
    });

    expect(await screen.findByText("确认执行命令")).toBeInTheDocument();
    fireEvent.click(screen.getByText("允许本次"));
    await waitFor(() => {
      expect(decideSpy).toHaveBeenCalledWith({
        approvalId: "apr-live-1",
        decision: "allow",
        reason: undefined,
      });
    });

    expect(screen.getByText("选择导出格式")).toBeInTheDocument();
    fireEvent.click(screen.getByText("DOCX 文档"));
    fireEvent.click(screen.getByText("提交回复"));
    await waitFor(() => {
      expect(answerDialogSpy).toHaveBeenCalledWith({
        dialogId: "dlg-live-1",
        selectedValues: ["docx"],
        customText: undefined,
      });
    });

    // 5. Command Palette via Ctrl+K and Sidebar collapse via Ctrl+B
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(await screen.findByTestId("command-palette")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(screen.queryByTestId("app-sidebar")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("expand-sidebar-btn"));
    expect(screen.getByTestId("app-sidebar")).toBeInTheDocument();

    // 6. Settings Modal: shows ONLY configured providers by default; top-right "+ 添加供应商" reveals templates
    fireEvent.click(screen.getByTestId("open-settings-btn"));
    expect(await screen.findByTestId("settings-modal")).toBeInTheDocument();
    expect(screen.getByTestId("enabled-models-section")).toHaveTextContent(
      "Anthropic API",
    );
    expect(screen.queryByTestId("template-deepseek")).not.toBeInTheDocument();

    // Open "添加供应商" view from top-right button: no official subscriptions, keeps gateway shield, shows Google & DeepSeek templates
    fireEvent.click(screen.getByTestId("add-provider-btn"));
    expect(screen.getByTestId("add-provider-view")).toBeInTheDocument();
    expect(screen.getByTestId("gateway-isolation-badge")).toHaveTextContent(
      "密钥受本地代理隔离保护",
    );
    expect(screen.queryByText(/官方订阅/)).not.toBeInTheDocument();
    expect(screen.getByTestId("template-google-gemini")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("template-deepseek"));
    expect(screen.getByTestId("template-config-form")).toBeInTheDocument();

    // Switch to Appearance tab and toggle light theme
    fireEvent.click(screen.getByTestId("settings-tab-appearance"));
    fireEvent.click(screen.getByTestId("theme-option-light"));
    await waitFor(() => {
      expect(document.documentElement.classList.contains("dark")).toBe(false);
    });

    // Verify Advanced tab is removed and 4-group Claude Desktop tabs exist
    expect(screen.queryByTestId("settings-tab-advanced")).not.toBeInTheDocument();

    // Desktop App tab: Storage section opens DeviceStorageDialog & StorageRelocateDialog
    fireEvent.click(screen.getByTestId("settings-tab-desktop"));
    expect(await screen.findByTestId("open-relocate-dialog-btn")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("open-device-storage-btn"));
    expect(await screen.findByTestId("device-storage-dialog")).toBeInTheDocument();
    expect(screen.getByText("运行环境与镜像 (Runtime)")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("关闭存储弹窗"));

    // Developer tab: Micro-VM diagnostics live inside collapsible accordion
    fireEvent.click(screen.getByTestId("settings-tab-developer"));
    expect(screen.queryByTestId("vm-diagnostics-panel")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("toggle-vm-diagnostics-btn"));
    expect(await screen.findByTestId("vm-diagnostics-panel")).toBeInTheDocument();
    expect(screen.queryByText(/LocalExecConsent/i)).not.toBeInTheDocument();

    // Settings search finds cross-tab items and jumps directly
    const searchInput = screen.getByTestId("settings-search-input");
    fireEvent.change(searchInput, { target: { value: "换盘" } });
    const searchResults = await screen.findByTestId("settings-search-results");
    expect(searchResults).toHaveTextContent("存储文件夹（换盘迁移）与存储空间管理");

    fireEvent.click(screen.getByTestId("close-settings-btn"));

    // 7. Navigate to Skills & MCP and Schedules views
    fireEvent.click(screen.getByTestId("nav-skills-mcp"));
    expect(await screen.findByText("协作技能包")).toBeInTheDocument();
    expect(screen.getByText("协作工作区规范")).toBeInTheDocument();
    // Cowork-style UI: built-in SDK MCPs are completely hidden from user MCP list
    expect(screen.queryByText("Navis 内置 MCP")).not.toBeInTheDocument();
    expect(screen.queryByText(/127\.0\.0\.1/)).not.toBeInTheDocument();
    expect(screen.getByTestId("mcp-empty-state")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("nav-schedules"));
    expect(
      await screen.findByRole("heading", { name: "定时任务" }),
    ).toBeInTheDocument();
  });

  it("manages external MCP servers without built-in noise and auto-opens Outputs on present_files", async () => {
    const { api, emit } = createMockNavisApi();
    const addedServers: Array<{
      id: string;
      name: string;
      transport: "stdio" | "http";
      url?: string;
      envKeys: string[];
      enabled: boolean;
      builtIn: boolean;
      status: "connected";
      toolCount: number;
      tools: Array<{ name: string; description?: string }>;
    }> = [];
    api.mcp.listServers = vi.fn(async () => [...addedServers]);
    api.mcp.addServer = vi.fn(async (req) => {
      const created = {
        id: "mcp-gh-1",
        name: req.name,
        transport: req.transport,
        url: req.url,
        envKeys: Object.keys(req.env ?? {}),
        enabled: true,
        builtIn: false,
        status: "connected" as const,
        toolCount: 1,
        tools: [{ name: "search_issues", description: "Search issues" }],
      };
      addedServers.push(created);
      return created;
    });

    const settings = await api.settings.get();
    api.settings.get = vi.fn(async () => ({ ...settings, autoOpenOutputs: true }));
    window.navis = api;
    render(<App />);
    await openDemoSession();

    fireEvent.click(await screen.findByTestId("nav-skills-mcp"));
    expect(await screen.findByTestId("mcp-empty-state")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("add-external-mcp-btn"));
    fireEvent.click(screen.getByRole("button", { name: "Grafana" }));
    expect(screen.getByDisplayValue("mcp-grafana")).toBeInTheDocument();
    expect(screen.getByDisplayValue(/-t stdio --disable-write --enabled-tools search,datasource,prometheus,loki/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    expect(screen.getByDisplayValue("github-mcp-server")).toBeInTheDocument();
    expect(screen.getByDisplayValue("stdio --read-only --toolsets repos,issues,pull_requests")).toBeInTheDocument();
    expect(api.mcp.addServer).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText("服务名称（如 github）"), {
      target: { value: "github" },
    });
    fireEvent.change(screen.getByDisplayValue("本地子进程（stdio）"), {
      target: { value: "http" },
    });
    fireEvent.change(screen.getByPlaceholderText("https://mcp.example.com/mcp"), {
      target: { value: "https://mcp.github.example/mcp" },
    });
    fireEvent.click(screen.getByText("确认添加"));

    expect(await screen.findByTestId("mcp-server-card-github")).toBeInTheDocument();
    fireEvent.click(screen.getByText("已连接 · 1 个工具"));
    expect(await screen.findByText("search_issues")).toBeInTheDocument();

    // Return to Cowork and simulate present_files output.updated -> opens Outputs tab automatically
    fireEvent.click(screen.getByTestId("nav-mode-cowork"));
    act(() => {
      emit({
        type: "output.updated",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T14:00:00.000Z",
        presentedPaths: ["summary.md"],
        outputs: [
          {
            relativePath: "summary.md",
            name: "summary.md",
            sizeBytes: 128,
            mimeType: "text/markdown",
            modifiedAt: "2026-12-14T14:00:00.000Z",
            previewUrl: "navis-file://cw-demo-1/outputs/summary.md",
            isPreviewableText: true,
            isPreviewableImage: false,
          },
        ],
      });
    });

    expect(await screen.findByTestId("inspector-drawer")).toBeInTheDocument();
    expect(screen.getByText("summary.md")).toBeInTheDocument();
  });

  it("shows '配置模型 →' CTA when zero models are configured and opens Settings modal on click", async () => {
    const { api } = createMockNavisApi({
      hasConfiguredModel: false,
    });
    window.navis = api;

    render(<App />);

    const cta = await screen.findByTestId("configure-models-cta");
    expect(cta).toHaveTextContent("配置模型");
    expect(screen.queryByTestId("model-picker-trigger")).not.toBeInTheDocument();

    fireEvent.click(cta);
    expect(await screen.findByTestId("settings-modal")).toBeInTheDocument();
    expect(screen.getByTestId("enabled-models-section")).toHaveTextContent(
      "尚未启用任何模型",
    );
  });

  it("supports top-left Cowork/K8s/SSH switcher, borderless suggestions, unified concrete model + effort, and optimistic permission clicks", async () => {
    const { api } = createMockNavisApi({
      hasConfiguredModel: true,
    });

    // Make IPC calls resolve asynchronously to prove UI updates optimistically with zero lag
    let resolvePerm!: () => void;
    api.cowork.setPermissionMode = vi.fn(
      () =>
        new Promise<CoworkSession>((res) => {
          resolvePerm = () => res(useAppStore.getState().activeSession!);
        }),
    );

    window.navis = api;
    render(<App />);
    await openDemoSession();

    // 1. Top-left Cowork / K8s / SSH workspace icon switcher
    expect(await screen.findByTestId("workspace-mode-switcher")).toBeInTheDocument();
    expect(screen.getByTestId("nav-mode-cowork")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("nav-mode-k8s"));
    expect(await screen.findByTestId("k8s-navigator")).toBeInTheDocument();
    expect(screen.getByTestId("k8s-titlebar-catalog-btn")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("nav-mode-cowork"));
    fireEvent.click(screen.getByTestId("nav-mode-ssh"));
    expect(await screen.findByTestId("ssh-navigator")).toBeInTheDocument();
    expect(screen.getByTestId("ssh-connection-center")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("nav-mode-cowork"));

    // 2. Context-aware editorial suggestions list + shuffle
    const sugBox = screen.getByTestId("cowork-suggestions");
    expect(sugBox).toHaveTextContent("基于当前工作区上下文推荐");
    expect(sugBox).toHaveTextContent("梳理 infra-config 架构风险");
    expect(sugBox).toHaveTextContent("只读检查项目风险");
    fireEvent.click(screen.getByTestId("shuffle-suggestions-btn"));
    fireEvent.click(screen.getByTestId("shuffle-suggestions-btn"));
    expect(sugBox).toHaveTextContent("设计每日巡检");

    // 3. Slimmed zero-canvas Codex Power Slider + Two-View Morph Model Picker
    const modelTrigger = screen.getByTestId("model-picker-trigger");
    expect(modelTrigger).toHaveTextContent("claude-sonnet-4-5");
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent("高思考");

    fireEvent.click(modelTrigger);
    const menu = await screen.findByTestId("model-picker-menu");
    expect(menu).toHaveAttribute("data-model-picker-view", "simple");
    const sliderRail = screen.getByTestId("effort-slider-rail");
    expect(sliderRail).toBeInTheDocument();
    expect(sliderRail).toHaveAttribute("data-effort", "high");
    expect(sliderRail.querySelectorAll("canvas")).toHaveLength(0);
    expect(
      screen.queryByTestId("codex-lightning-canvas"),
    ).not.toBeInTheDocument();

    // Clicking max stop activates Max/Ultra state without legacy WebGL/canvas/particles
    fireEvent.click(screen.getByTestId("effort-stop-max"));
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent(
      "极限思考",
    );
    expect(sliderRail).toHaveAttribute("data-effort", "max");
    expect(sliderRail).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByTestId("effort-slider-thumb")).toBeInTheDocument();
    expect(sliderRail.querySelectorAll("canvas")).toHaveLength(0);

    // Keyboard ArrowLeft steps down from max -> high
    fireEvent.keyDown(sliderRail, { key: "ArrowLeft" });
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent(
      "高思考",
    );
    expect(sliderRail).toHaveAttribute("data-effort", "high");
    expect(sliderRail).toHaveAttribute("data-highlighted", "false");

    // Toggle thinking off -> badge becomes "常规"; clicking low stop re-enables
    fireEvent.click(screen.getByTestId("thinking-enabled-toggle"));
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent("常规");
    expect(sliderRail).toHaveAttribute("data-effort", "off");
    expect(sliderRail).toHaveAttribute("data-disabled", "true");

    fireEvent.click(screen.getByTestId("effort-stop-low"));
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent(
      "低思考",
    );
    expect(sliderRail).toHaveAttribute("data-effort", "low");
    expect(sliderRail).toHaveAttribute("data-disabled", "false");

    // Click header toggle to morph to advanced model list, select model, and morph back
    fireEvent.click(screen.getByTestId("model-picker-view-toggle"));
    expect(menu).toHaveAttribute("data-model-picker-view", "advanced");

    const claudeProfile = createDefaultTestProfiles().find(
      (p) => p.id === "anthropic-api",
    )!;
    const altModel =
      claudeProfile.availableModels.find((m) => m !== "claude-sonnet-4-5") ??
      claudeProfile.model;
    fireEvent.click(
      screen.getByTestId(`model-option-anthropic-api-${altModel}`),
    );
    expect(screen.getByTestId("model-picker-trigger")).toHaveTextContent(altModel);
    expect(menu).toHaveAttribute("data-model-picker-view", "simple");

    // 4. Optimistic permission mode click updates immediately before IPC resolves (3 Claude modes)
    fireEvent.click(screen.getByTestId("permission-mode-trigger"));
    const permMenu = screen.getByTestId("permission-mode-menu");
    expect(screen.getByTestId("permission-option-ask")).toHaveAttribute(
      "data-selected",
      "true",
    );
    expect(permMenu).toHaveTextContent("请求批准");
    expect(permMenu).toHaveTextContent("编辑外部文件和使用互联网时始终询问");
    expect(permMenu).toHaveTextContent("帮我批准");
    expect(permMenu).toHaveTextContent("仅对检测到的风险操作请求批准");
    expect(permMenu).toHaveTextContent("完全访问权限");
    expect(permMenu).toHaveTextContent("可不受限制地访问互联网和你电脑上的任何文件");

    // Clicking inside the composer textarea (outside the popover root) dismisses the popover
    fireEvent.mouseDown(screen.getByTestId("cowork-composer"));
    expect(
      screen.queryByTestId("permission-mode-menu"),
    ).not.toBeInTheDocument();

    // Reopen, verify clicking the trigger again toggles closed without mouseDown+click reopen race, then reopen
    fireEvent.click(screen.getByTestId("permission-mode-trigger"));
    expect(screen.getByTestId("permission-mode-menu")).toBeInTheDocument();
    const trigger = screen.getByTestId("permission-mode-trigger");
    fireEvent.mouseDown(trigger);
    fireEvent.click(trigger);
    expect(
      screen.queryByTestId("permission-mode-menu"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("permission-mode-trigger"));
    fireEvent.click(screen.getByTestId("permission-option-auto"));
    expect(screen.getByTestId("permission-mode-trigger")).toHaveTextContent(
      "帮我批准",
    );
    expect(api.cowork.setPermissionMode).toHaveBeenCalledWith({
      sessionId: "cw-demo-1",
      mode: "auto",
    });

    fireEvent.click(screen.getByTestId("permission-mode-trigger"));
    expect(screen.getByTestId("permission-option-auto")).toHaveAttribute(
      "data-selected",
      "true",
    );
    fireEvent.click(screen.getByTestId("permission-option-bypass"));
    expect(screen.getByTestId("permission-mode-trigger")).toHaveTextContent(
      "完全访问权限",
    );
    expect(api.cowork.setPermissionMode).toHaveBeenCalledWith({
      sessionId: "cw-demo-1",
      mode: "bypass",
    });
    resolvePerm?.();
  });

  it("supports dynamic model fetching with K/M context display and unrestricted cross-provider Two-Layer Agent Routing", async () => {
    const baseDefaults = createDefaultTestProfiles();
    const anthropicProfile: ModelProfile = {
      ...baseDefaults.find((p) => p.id === "anthropic-api")!,
      hasApiKey: true,
      isPreset: false,
    };
    const minimaxProfile: ModelProfile = {
      ...baseDefaults.find((p) => p.id === "minimax")!,
      hasApiKey: true,
      isPreset: false,
      model: "MiniMax-M1",
      modelSpecs: [
        {
          id: "MiniMax-M1",
          displayName: "MiniMax M1",
          maxContextSize: 1_000_000,
          supportedEfforts: ["off", "low", "med", "high"],
          defaultEffort: "med",
          capabilities: ["thinking", "tools"],
          enabled: true,
        },
        {
          id: "MiniMax-M2.5",
          displayName: "MiniMax M2.5",
          maxContextSize: 200_000,
          supportedEfforts: ["off", "low", "med", "high"],
          defaultEffort: "med",
          capabilities: ["thinking", "tools", "coding"],
          enabled: true,
        },
      ],
    };

    const { api } = createMockNavisApi({
      profiles: [
        anthropicProfile,
        ...baseDefaults.filter((p) => p.id !== "anthropic-api" && p.id !== "minimax"),
        minimaxProfile,
      ],
    });
    (api.models.fetchModels as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      source: "remote-api",
      models: [
        {
          id: "MiniMax-M2.7",
          displayName: "MiniMax M2.7",
          maxContextSize: 200_000,
          supportedEfforts: ["off", "low", "med", "high"],
          defaultEffort: "med",
          capabilities: ["thinking", "tools", "coding"],
          enabled: true,
        },
      ],
      probeSteps: [{ url: "https://api.minimaxi.com/v1/models", status: 200, ok: true }],
      latencyMs: 35,
      message: "已从接口动态拉取 1 个模型",
      syncedAt: "2026-12-14T11:30:00.000Z",
    });

    (window as unknown as { navis: NavisPreloadApi }).navis = api;
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("open-settings-btn")).toBeInTheDocument());

    // Open Settings -> Models & Subscriptions -> Fetch models on MiniMax
    fireEvent.click(screen.getByTestId("open-settings-btn"));
    await waitFor(() => expect(screen.getByTestId("fetch-models-minimax")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("fetch-models-minimax"));
    await waitFor(() => expect(api.models.fetchModels).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("model-specs-table")).toBeInTheDocument());

    // Context inputs must show K/M notation (e.g. 1M, 200K), NEVER raw 1000000 / 200000
    const ctxInputs = screen.getAllByLabelText("上下文窗口大小") as HTMLInputElement[];
    expect(ctxInputs.some((el) => el.value === "1M")).toBe(true);
    expect(ctxInputs.some((el) => el.value === "200K")).toBe(true);
    expect(ctxInputs.some((el) => el.value === "1000000" || el.value === "200000")).toBe(false);

    // Switch to Agent Routing Tab (Layer 1 + Layer 2) — cross-provider unlocked, zero CLI binary paths or env var preview
    fireEvent.click(screen.getByTestId("settings-tab-agents"));
    await waitFor(() => expect(screen.getByTestId("agent-routing-tab")).toBeInTheDocument());
    expect(screen.queryByText(/CLI 可执行文件路径/)).not.toBeInTheDocument();
    expect(screen.queryByText(/查看运行时 CLI 环境变量映射预览/)).not.toBeInTheDocument();

    const selectEl = screen.getByTestId("subagent-default-model-select") as HTMLSelectElement;
    fireEvent.change(selectEl, { target: { value: "minimax::MiniMax-M2.5" } });
    await waitFor(() =>
      expect(api.models.saveAgentConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          subagentDefault: expect.objectContaining({
            followMain: false,
            profileId: "minimax",
            modelId: "MiniMax-M2.5",
          }),
        }),
      ),
    );

    // Cross-provider warning is removed; live routing resolution preview shows cross-provider direct link
    expect(screen.queryByText(/无法跨密钥直连/)).not.toBeInTheDocument();
    const preview = screen.getByTestId("agent-routing-preview");
    expect(preview).toHaveTextContent("MiniMax-M2.5");
    expect(preview).toHaveTextContent("跨供应商直连");

    // Toggle Layer 2 Role Overrides on
    const layer2Switch = screen.getByLabelText("启用按角色覆写子智能体 模型");
    fireEvent.click(layer2Switch);
    await waitFor(() => expect(screen.getByTestId("role-overrides-grid")).toBeInTheDocument());
  });

  it("renders Claude-style inline collapsible tree & parallel group for subagent events", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    // Trigger conversation start and emit two adjacent subagents (Parallel Group)
    const composer = screen.getByTestId("cowork-composer");
    fireEvent.change(composer, { target: { value: "并发分析代码库" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));

    await waitFor(() => expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument());

    act(() => {
      emit({
        type: "subagent.started",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T11:40:00.000Z",
        taskId: "task-explore",
        title: "扫描网关与契约源码",
        role: "Explore",
        model: "MiniMax-M2.5-highspeed",
        effort: "low",
      });
      emit({
        type: "subagent.progress",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T11:40:01.000Z",
        taskId: "task-explore",
        tool: "Grep",
        arg: "BuildModelsProbeCandidates",
        message: "定位到 3 处匹配定义",
        toolCount: 2,
        tokens: 8400,
      });
      emit({
        type: "subagent.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T11:40:03.200Z",
        taskId: "task-explore",
        status: "done",
        summary: "已梳理 `models_fetch.go` 与 `modelCatalog.ts`。",
        durationMs: 3200,
        toolCount: 3,
        tokens: 12400,
      });

      emit({
        type: "subagent.started",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T11:40:00.500Z",
        taskId: "task-review",
        title: "检查 OAuth 与密钥安全边界",
        role: "Review",
        model: "MiniMax-M2.7",
        effort: "high",
      });
    });

    const group = await screen.findByTestId("turn-status-group");
    const toggle = screen.getByTestId("turn-status-toggle");
    expect(group).toHaveAttribute("data-state", "busy");
    expect(toggle).toHaveAttribute("data-expanded", "false");
    expect(toggle).toHaveTextContent("正在调度子智能体 · Review");

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.getByTestId("parallel-subagent-group")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("subagent-card-task-explore")).toHaveTextContent(
      "Explore",
    );
    expect(screen.getByTestId("subagent-card-task-explore")).toHaveTextContent(
      "12.4K tokens",
    );
    expect(screen.getByTestId("subagent-card-task-review")).toHaveTextContent(
      "Review",
    );
  });

  it("recovers gracefully when preload bridge lacks newly added methods (HMR stale preload)", async () => {
    const { api } = createMockNavisApi({ hasConfiguredModel: true });
    // Simulate an older Electron preload process missing newly added `models` methods
    const legacyModels = {
      listProfiles: api.models.listProfiles,
      saveProfile: api.models.saveProfile,
      deleteProfile: api.models.deleteProfile,
      testProfile: api.models.testProfile,
      getGatewayStatus: api.models.getGatewayStatus,
      getUsageSummary: api.models.getUsageSummary,
    };
    (window as unknown as { navis: unknown }).navis = {
      ...api,
      models: legacyModels,
    };

    render(<App />);
    await waitFor(() =>
      expect(screen.getByTestId("open-settings-btn")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("open-settings-btn"));
    // Must show actual Models content (not stuck on skeleton!)
    await waitFor(() =>
      expect(screen.getByTestId("enabled-models-section")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("fetch-models-anthropic-api")).toBeInTheDocument();
  });

  it("hides session_init metadata row (MCP status, engine, model) in cowork timeline", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    const composer = screen.getByTestId("cowork-composer");
    fireEvent.change(composer, { target: { value: "你是谁" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));

    await waitFor(() => expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument());

    act(() => {
      emit({
        type: "session.init",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:07:00.000Z",
        engine: "ai-sdk",
        provider: "anthropic",
        model: "MiniMax-M4",
        mcpStatus: "connected",
      });
    });

    const timeline = screen.getByTestId("cowork-timeline");
    expect(screen.queryByTestId("session-init-row")).not.toBeInTheDocument();
    expect(timeline).not.toHaveTextContent("MCP 已连接");
    expect(timeline).not.toHaveTextContent("MiniMax-M4");
  });

  it("keeps approval card mounted while pending and flips timeline tool status on approval.resolved (R06)", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    let resolveDecide!: (v: { ok: boolean }) => void;
    api.approval.decide = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((res) => {
          resolveDecide = res;
        }),
    );
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    const composer = screen.getByTestId("cowork-composer");
    fireEvent.change(composer, { target: { value: "查一下什么是kubernetes" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));

    await waitFor(() => expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument());

    act(() => {
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:13:00.000Z",
        toolId: "tl-ws-1",
        toolName: "WebSearch",
        input: { query: "kubernetes" },
      });
      emit({
        type: "approval.requested",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:13:01.000Z",
        approval: {
          id: "apr-ws-1",
          sessionId: "cw-demo-1",
          requestId: "req-ws-1",
          toolCallId: "tl-ws-1",
          kind: "can_use_tool",
          toolName: "WebSearch",
          title: "确认检索网页",
          summary: "检索 Kubernetes 官方文档",
          input: { query: "kubernetes" },
          riskLevel: "low",
          createdAt: "2026-12-14T13:13:01.000Z",
        },
      });
    });

    const timeline = screen.getByTestId("cowork-timeline");
    expect(await screen.findByTestId("approval-card-apr-ws-1")).toBeInTheDocument();
    expect(timeline).toHaveTextContent("等待审批");

    fireEvent.click(screen.getByTestId("approval-allow-btn-apr-ws-1"));

    // R06: No optimistic dismissal — card stays mounted while awaiting backend approval.resolved
    expect(screen.getByTestId("approval-card-apr-ws-1")).toBeInTheDocument();
    expect(screen.getByTestId("approval-allow-btn-apr-ws-1")).toBeDisabled();

    await act(async () => {
      resolveDecide({ ok: true });
    });
    expect(api.approval.decide).toHaveBeenCalledWith({
      approvalId: "apr-ws-1",
      decision: "allow",
      reason: undefined,
    });
    expect(screen.getByTestId("approval-card-apr-ws-1")).toBeInTheDocument();

    // Authoritative approval.resolved dismisses card and flips tool awaiting_approval -> running
    act(() => {
      emit({
        type: "approval.resolved",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:13:02.000Z",
        approvalId: "apr-ws-1",
        toolCallId: "tl-ws-1",
        outcome: "approved",
      });
    });

    expect(screen.queryByTestId("approval-card-apr-ws-1")).not.toBeInTheDocument();
    expect(screen.getByTestId("turn-status-group")).toHaveAttribute("data-state", "busy");
    expect(timeline).toHaveTextContent("正在检索网页");
    expect(timeline).not.toHaveTextContent("等待审批");
  });

  it("renders TurnStatusGroup auto-collapse, ApprovalCard keyboard shortcuts, MessageActions visibility, and CodeBlock wrap toggle", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    const composer = screen.getByTestId("cowork-composer");
    fireEvent.change(composer, { target: { value: "解释 Kubernetes" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() => expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument());

    // 1. TurnStatusGroup: defaults collapsed (user-controlled) while running & done -> click toggles open
    act(() => {
      emit({
        type: "thinking.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:00.000Z",
        delta: "先确认官方文档要点",
      });
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:01.000Z",
        toolId: "tl-wf-1",
        toolName: "WebFetch",
        input: { url: "https://kubernetes.io" },
      });
    });

    const toggle = await screen.findByTestId("turn-status-toggle");
    const group = screen.getByTestId("turn-status-group");
    expect(toggle).toHaveAttribute("data-expanded", "false");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(group).toHaveAttribute("data-state", "busy");
    expect(toggle).toHaveTextContent("正在读取网页");

    // 2. ApprovalCard centralized shortcuts (R13): bare `1` is abolished; `Mod+Enter` allows, `Escape` denies after 220ms handoff lock
    act(() => {
      emit({
        type: "approval.requested",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:02.000Z",
        approval: {
          id: "apr-kb-1",
          sessionId: "cw-demo-1",
          requestId: "req-kb-1",
          kind: "can_use_tool",
          toolName: "WebFetch",
          title: "确认读取网页",
          summary: "读取 kubernetes.io",
          input: { url: "https://kubernetes.io" },
          riskLevel: "low",
          createdAt: "2026-12-14T13:30:02.000Z",
        },
      });
    });
    expect(await screen.findByTestId("approval-card-apr-kb-1")).toBeInTheDocument();
    // Bare `1` must NOT trigger approval decision anymore (R13)
    fireEvent.keyDown(window, { key: "1" });
    expect(api.approval.decide).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
    await waitFor(() =>
      expect(api.approval.decide).toHaveBeenCalledWith({
        approvalId: "apr-kb-1",
        decision: "allow",
        reason: undefined,
      }),
    );

    act(() => {
      emit({
        type: "approval.resolved",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:02.500Z",
        approvalId: "apr-kb-1",
        outcome: "approved",
      });
      emit({
        type: "approval.requested",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:03.000Z",
        approval: {
          id: "apr-kb-2",
          sessionId: "cw-demo-1",
          requestId: "req-kb-2",
          kind: "can_use_tool",
          toolName: "Bash",
          title: "确认执行命令",
          summary: "kubectl get pods",
          input: { command: "kubectl get pods" },
          riskLevel: "medium",
          createdAt: "2026-12-14T13:30:03.000Z",
        },
      });
    });
    expect(await screen.findByTestId("approval-card-apr-kb-2")).toBeInTheDocument();
    // Wait for global 220ms handoffLockUntil to unlock before denying next card
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 240));
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(api.approval.decide).toHaveBeenCalledWith({
        approvalId: "apr-kb-2",
        decision: "deny",
        reason: undefined,
      }),
    );

    // Complete tool and stream an assistant message with a code block
    act(() => {
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:04.000Z",
        toolId: "tl-wf-1",
        output: "ok",
        isError: false,
      });
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:05.000Z",
        delta: "示例配置：\n```yaml\nkind: Pod\n```",
      });
      emit({
        type: "turn.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:06.000Z",
        durationMs: 2400,
        isError: false,
      });
    });

    await waitFor(() =>
      expect(screen.getByTestId("turn-status-toggle")).toHaveAttribute(
        "data-expanded",
        "false",
      ),
    );
    expect(screen.getByTestId("turn-status-toggle")).toHaveTextContent(
      "读取了 1 个网页",
    );
    fireEvent.click(screen.getByTestId("turn-status-toggle"));
    expect(screen.getByTestId("turn-status-toggle")).toHaveAttribute(
      "data-expanded",
      "true",
    );

    // 3. CodeBlock wrap toggle
    const wrapBtn = await screen.findByTestId("code-wrap-toggle");
    expect(wrapBtn).toHaveTextContent("换行");
    fireEvent.click(wrapBtn);
    expect(wrapBtn).toHaveTextContent("不换行");

    // 4. MessageActions visibility: first assistant message stays visible, then becomes deferred when a 2nd turn arrives
    const firstActions = screen.getAllByTestId("message-actions");
    expect(firstActions[0]).toHaveAttribute("data-always-visible", "true");

    fireEvent.change(composer, { target: { value: "第二轮问题" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    act(() => {
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:10.000Z",
        delta: "第二轮回答",
      });
      emit({
        type: "turn.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T13:30:11.000Z",
        durationMs: 1100,
        isError: false,
      });
    });

    await waitFor(() => {
      const actionBars = screen.getAllByTestId("message-actions");
      expect(actionBars).toHaveLength(2);
      expect(actionBars[0]).toHaveAttribute("data-always-visible", "false");
      expect(actionBars[1]).toHaveAttribute("data-always-visible", "true");
    });
  });

  it("keeps pending thinking indicator visible across session.init, renders pure thinking duration, and pushes live thinking config", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    const composer = screen.getByTestId("cowork-composer");
    fireEvent.change(composer, { target: { value: "检查 k6 集群状态" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));

    await waitFor(() => expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument());
    expect(api.cowork.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "cw-demo-1",
        text: "检查 k6 集群状态",
        thinkingEnabled: true,
      }),
    );

    // session.init arrives before any thinking/text delta -> pending indicator MUST remain visible
    act(() => {
      emit({
        type: "session.init",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T14:50:01.000Z",
        engine: "ai-sdk",
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        mcpStatus: "connected",
      });
    });
    expect(screen.getByTestId("pending-thinking-indicator")).toHaveTextContent("正在思考…");

    // thinking.delta -> user clicks to inspect merged single thought -> collapses -> text.delta + turn.done shows duration
    act(() => {
      emit({
        type: "thinking.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T14:50:02.000Z",
        delta: "先确认本地 kubeconfig 里的 k6 上下文。",
      });
    });
    expect(screen.queryByTestId("pending-thinking-indicator")).not.toBeInTheDocument();
    const thinkingToggle = screen.getByTestId("turn-status-toggle");
    expect(thinkingToggle).toHaveAttribute("data-expanded", "false");
    expect(thinkingToggle).toHaveTextContent("正在思考…");

    // Click to open merged single thinking block
    fireEvent.click(thinkingToggle);
    expect(thinkingToggle).toHaveAttribute("data-expanded", "true");
    expect(screen.getByTestId("thinking-block")).toHaveTextContent(
      "先确认本地 kubeconfig 里的 k6 上下文。",
    );
    fireEvent.click(thinkingToggle);
    expect(thinkingToggle).toHaveAttribute("data-expanded", "false");

    act(() => {
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T14:50:05.000Z",
        delta: "已完成检查。",
      });
      emit({
        type: "turn.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T14:50:06.000Z",
        durationMs: 5000,
        isError: false,
      });
    });

    await waitFor(() =>
      expect(screen.getByTestId("turn-status-toggle")).toHaveTextContent("已思考 3 秒"),
    );
    expect(screen.getByTestId("turn-status-toggle")).toHaveAttribute(
      "data-expanded",
      "false",
    );
    expect(screen.getByTestId("turn-status-group")).toHaveAttribute(
      "data-state",
      "done",
    );

    // Toggling thinking off in active session pushes setThinkingConfig IPC
    useAppStore.getState().setThinkingEnabled(false);
    await waitFor(() =>
      expect(api.cowork.setThinkingConfig).toHaveBeenCalledWith({
        sessionId: "cw-demo-1",
        thinkingEnabled: false,
        thinkingEffort: useAppStore.getState().thinkingEffort,
      }),
    );
  });

  it("allows editing provider protocol (including google) and infers protocol from /anthropic, /v1beta, or /v1 baseUrl", async () => {
    const minimaxProfiles = createDefaultTestProfiles().map((p) =>
      p.id === "minimax"
        ? {
            ...p,
            protocol: "openai-chat" as const,
            baseUrl: "https://api.minimax.chat/v1",
            model: "MiniMax-M4",
            hasApiKey: true,
          }
        : p,
    );
    const { api } = createMockNavisApi({
      hasConfiguredModel: false,
      profiles: minimaxProfiles,
    });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await waitFor(() =>
      expect(screen.getByTestId("open-settings-btn")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("open-settings-btn"));
    expect(await screen.findByTestId("settings-modal")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const protocolSelect = (await screen.findByTestId(
      "edit-protocol-select-minimax",
    )) as HTMLSelectElement;
    expect(protocolSelect.value).toBe("openai-chat");

    const baseUrlInput = screen.getByTestId(
      "edit-baseurl-input-minimax",
    ) as HTMLInputElement;
    fireEvent.change(baseUrlInput, {
      target: { value: "https://generativelanguage.googleapis.com/v1beta" },
    });
    expect(protocolSelect.value).toBe("google");

    fireEvent.change(baseUrlInput, {
      target: { value: "https://api.minimaxi.com/anthropic" },
    });
    expect(protocolSelect.value).toBe("anthropic");

    fireEvent.change(protocolSelect, { target: { value: "openai-responses" } });
    expect(protocolSelect.value).toBe("openai-responses");

    fireEvent.change(protocolSelect, { target: { value: "anthropic" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    await waitFor(() =>
      expect(api.models.saveProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "minimax",
          protocol: "anthropic",
          baseUrl: "https://api.minimaxi.com/anthropic",
        }),
      ),
    );
  });

  it("never oscillates open/closed or flashes pending indicator during multi-step tool gaps", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    fireEvent.change(screen.getByTestId("cowork-composer"), {
      target: { value: "看下ms kubernetes集群的信息" },
    });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument(),
    );

    // Thinking #1 -> Tool #1 -> Tool #1 result (gap before Tool #2)
    act(() => {
      emit({
        type: "thinking.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:24.000Z",
        delta: "Check workspace and kubectl context.",
      });
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:25.000Z",
        toolId: "tl-1",
        toolName: "mcp__cowork__list_session_workspace",
        input: {},
      });
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:25.500Z",
        toolId: "tl-1",
        output: "{}",
        isError: false,
      });
    });

    const toggle = screen.getByTestId("turn-status-toggle");
    const group = screen.getByTestId("turn-status-group");
    // Gap after tool.result #1: MUST remain collapsed, MUST stay busy, MUST NOT show duplicate pending indicator
    expect(toggle).toHaveAttribute("data-expanded", "false");
    expect(group).toHaveAttribute("data-state", "busy");
    expect(screen.queryByTestId("pending-thinking-indicator")).not.toBeInTheDocument();

    // User clicks to expand mid-turn; subsequent tool.call / tool.result / thinking / text.delta / turn.done MUST preserve open state!
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("data-expanded", "true");

    act(() => {
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:25.700Z",
        toolId: "tl-2",
        toolName: "Bash",
        input: { command: "kubectl get nodes" },
      });
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:26.000Z",
        toolId: "tl-2",
        output: "node-1 Ready",
        isError: false,
      });
    });

    expect(toggle).toHaveAttribute("data-expanded", "true");
    expect(group).toHaveAttribute("data-state", "busy");
    expect(screen.queryByTestId("pending-thinking-indicator")).not.toBeInTheDocument();

    // Verify nested TurnStatusStep rows remain collapsed with independent DisclosureCarets
    const stepToggles = group.querySelectorAll('[data-cds="TurnStatusStep"] [data-cds-row-toggle]');
    expect(stepToggles.length).toBeGreaterThanOrEqual(2);
    for (const st of Array.from(stepToggles)) {
      expect(st).toHaveAttribute("aria-expanded", "false");
      const caret = st.querySelector("svg");
      expect(caret).not.toHaveAttribute("data-open");
    }

    // Thinking #2 -> Tool #3 -> Tool #3 result -> final text + turn.done
    act(() => {
      emit({
        type: "thinking.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:28.000Z",
        delta: "Summarize cluster nodes.",
      });
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:29.000Z",
        toolId: "tl-3",
        toolName: "Bash",
        input: { command: "kubectl get pods -A" },
      });
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:30.000Z",
        toolId: "tl-3",
        output: "ok",
        isError: false,
      });
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:31.000Z",
        delta: "集群节点状态正常。",
      });
      emit({
        type: "turn.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:15:32.000Z",
        durationMs: 8000,
        isError: false,
      });
    });

    // User-opened group remains open after turn completes, and settles to "done"
    expect(toggle).toHaveAttribute("data-expanded", "true");
    expect(group).toHaveAttribute("data-state", "done");
    expect(toggle).toHaveTextContent("执行了 2 条命令，完成了 1 项操作");
  });

  it("folds intermediate narration text between tool steps into single TurnStatusGroup (collapseTransientText + turnStatusShellNoteLabels)", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    fireEvent.change(screen.getByTestId("cowork-composer"), {
      target: { value: "看下监控组件体系" },
    });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument(),
    );

    act(() => {
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:50:00.000Z",
        toolId: "tl-vmks-1",
        toolName: "Bash",
        input: {
          command: "kubectl -n vmks get deploy",
          description: "Inspect vmks workloads",
        },
      });
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:50:01.000Z",
        toolId: "tl-vmks-1",
        output: "vmks-grafana 1/1",
        isError: false,
      });
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:50:02.000Z",
        delta: "接下来我继续检查 Grafana 配置。",
      });
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:50:03.000Z",
        toolId: "tl-vmks-2",
        toolName: "Bash",
        input: {
          command: "kubectl -n vmks get cm",
          description: "Show Grafana datasources",
        },
      });
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:50:04.000Z",
        toolId: "tl-vmks-2",
        output: "datasource=vm",
        isError: false,
      });
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:50:05.000Z",
        delta: "## 最终监控体系报告",
      });
      emit({
        type: "turn.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T15:50:06.000Z",
        durationMs: 6000,
        isError: false,
      });
    });

    const groups = screen.getAllByTestId("turn-status-group");
    expect(groups).toHaveLength(1);
    const toggle = screen.getByTestId("turn-status-toggle");
    expect(toggle).toHaveTextContent("执行了 2 条命令");

    // Only the final answer renders as an AssistantMessage outside TurnStatusGroup
    const messages = screen
      .getByTestId("cowork-timeline")
      .querySelectorAll('[data-cds="AssistantMessage"]');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toHaveTextContent("最终监控体系报告");
    expect(messages[0]).not.toHaveTextContent("接下来我继续检查");

    // Expanding reveals Bash descriptions and folded intermediate narration
    fireEvent.click(toggle);
    expect(groups[0]).toHaveTextContent("Inspect vmks workloads");
    expect(groups[0]).toHaveTextContent("接下来我继续检查 Grafana 配置。");
    expect(groups[0]).toHaveTextContent("Show Grafana datasources");
  });

  it("keeps progress prose stable across tool calls and shows actions only after turn completion", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;
    render(<App />);
    await openDemoSession();
    const composer = await screen.findByTestId("cowork-composer");
    fireEvent.change(composer, { target: { value: "检查集群" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    const timeline = await screen.findByTestId("cowork-timeline");
    const sessionId = "cw-demo-1";
    const delta = "ConfigMap 的返回存在 schema 校验问题，但数据已可见。接下来继续核对 Cilium CRD、网络策略，以及 agent 的运行日志。";
    const progress = () => timeline.querySelector(".navis-streamdown");
    act(() => {
      emit({ type: "text.delta", sessionId, timestamp: "2026-12-14T16:10:00Z", delta });
    });
    expect(progress()).toHaveTextContent("ConfigMap");
    const initialNode = progress();
    expect(initialNode).toHaveClass("navis-progress-note");
    act(() => {
      emit({ type: "tool.call", sessionId, timestamp: "2026-12-14T16:10:01Z",
        toolId: "inspect", toolName: "Bash", input: { command: "kubectl get pods" } });
    });
    expect(screen.queryByTestId("message-actions")).toBeNull();
    expect(progress()).toBe(initialNode);
    expect(progress()).toHaveClass("navis-progress-note");
    act(() => {
      emit({ type: "tool.result", sessionId, timestamp: "2026-12-14T16:10:02Z",
        toolId: "inspect", output: "Running", isError: false });
    });
    expect(screen.queryByTestId("message-actions")).toBeNull();
    act(() => {
      emit({ type: "text.delta", sessionId, timestamp: "2026-12-14T16:10:03Z", delta: "检查完成。" });
    });
    expect(progress()).toHaveTextContent("ConfigMap");
    expect(progress()).toBe(initialNode);
    expect(progress()).toHaveClass("navis-progress-note");
    act(() => {
      emit({ type: "turn.done", sessionId, timestamp: "2026-12-14T16:10:04Z",
        durationMs: 4000, isError: false });
    });
    expect(screen.getByTestId("message-actions").parentElement).toHaveTextContent("检查完成");
    expect(timeline.querySelectorAll(".navis-streamdown")[1]).not.toHaveClass("navis-progress-note");
    expect(progress()).toHaveClass("navis-progress-note");
  });

  it("keeps substantive intermediate report outside TurnStatusGroup while holding busy during tentative streaming tail", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    fireEvent.change(screen.getByTestId("cowork-composer"), {
      target: { value: "排查监控体系" },
    });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument(),
    );

    // 1. First tool runs and finishes, then a short tentative continuation prefix streams in
    act(() => {
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T16:10:00.000Z",
        toolId: "tl-s1",
        toolName: "Bash",
        input: {
          command: "kubectl -n vmks get deploy",
          description: "Inspect vmks workloads",
        },
      });
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T16:10:01.000Z",
        toolId: "tl-s1",
        output: "vmks-grafana 1/1",
        isError: false,
      });
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T16:10:02.000Z",
        delta: "接下来",
      });
    });

    // pendingProseAfter keeps TurnStatusGroup busy (no premature done flicker) and marks AssistantMessage pendingFold
    const busyGroup = screen.getByTestId("turn-status-group");
    expect(busyGroup).toHaveAttribute("data-state", "busy");
    const pendingMsg = screen
      .getByTestId("cowork-timeline")
      .querySelector('[data-cds="AssistantMessage"]');
    expect(pendingMsg).toHaveAttribute("data-pending-fold", "true");

    // 2. Same text expands into a substantive structured phase report, followed by a second tool and final report
    act(() => {
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T16:10:03.000Z",
        delta:
          "\n## 第一阶段排查结果\n- vmks 命名空间共 12 个工作负载正常\n- Grafana 数据源指向 VictoriaMetrics\n\n下面继续核对告警规则配置与保留策略。",
      });
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T16:10:04.000Z",
        toolId: "tl-s2",
        toolName: "Bash",
        input: {
          command: "kubectl -n vmks get cm",
          description: "Show Grafana datasources",
        },
      });
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T16:10:05.000Z",
        toolId: "tl-s2",
        output: "datasource=vm",
        isError: false,
      });
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T16:10:06.000Z",
        delta: "## 最终监控体系报告",
      });
      emit({
        type: "turn.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-14T16:10:07.000Z",
        durationMs: 7000,
        isError: false,
      });
    });

    // Two TurnStatusGroups wrap the substantive intermediate report, so both messages remain visible
    const groups = screen.getAllByTestId("turn-status-group");
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveAttribute("data-state", "done");
    expect(groups[1]).toHaveAttribute("data-state", "done");

    const messages = screen
      .getByTestId("cowork-timeline")
      .querySelectorAll('[data-cds="AssistantMessage"]');
    expect(messages).toHaveLength(2);
    expect(messages[0]).toHaveTextContent("第一阶段排查结果");
    expect(messages[1]).toHaveTextContent("最终监控体系报告");
  });

  it("supports /compact local slash command to trigger manual context compaction with toast feedback", async () => {
    const { api, compactSpy } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    const composer = screen.getByTestId("cowork-composer") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "/" } });
    const slashMenu = await screen.findByTestId("slash-command-menu");
    expect(slashMenu).toHaveTextContent("/compact");

    fireEvent.click(screen.getByTestId("slash-cmd-compact"));

    await waitFor(() =>
      expect(compactSpy).toHaveBeenCalledWith({ sessionId: "cw-demo-1" }),
    );
    expect(api.cowork.sendMessage).not.toHaveBeenCalled();
    expect(composer.value).toBe("");
    await waitFor(() =>
      expect(useAppStore.getState().toastMessage).toContain("18.5K → 3.2K tokens"),
    );
    expect(useAppStore.getState().activeSession?.contextTokens).toBe(3200);

    // Also works when user types /compact directly and presses Enter
    fireEvent.change(composer, { target: { value: "/compact" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    await waitFor(() => expect(compactSpy).toHaveBeenCalledTimes(2));
    expect(api.cowork.sendMessage).not.toHaveBeenCalled();
  });

  it("preserves denied tool status when a subsequent tool.result(isError: true) arrives", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    fireEvent.change(screen.getByTestId("cowork-composer"), {
      target: { value: "清理临时文件" },
    });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument(),
    );

    act(() => {
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T10:00:00.000Z",
        toolId: "tl-read-1",
        toolName: "Read",
        input: { file_path: "README.md" },
      });
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T10:00:00.500Z",
        toolId: "tl-read-1",
        output: "# Navis",
        isError: false,
      });
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T10:00:01.000Z",
        toolId: "tl-deny-1",
        toolName: "Bash",
        input: { command: "rm -rf ./tmp" },
      });
      emit({
        type: "approval.requested",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T10:00:01.200Z",
        approval: {
          id: "apr-deny-1",
          sessionId: "cw-demo-1",
          requestId: "req-deny-1",
          toolCallId: "tl-deny-1",
          kind: "can_use_tool",
          toolName: "Bash",
          title: "确认执行删除命令",
          summary: "rm -rf ./tmp",
          input: { command: "rm -rf ./tmp" },
          riskLevel: "destructive",
          createdAt: "2026-12-16T10:00:01.200Z",
        },
      });
    });

    expect(await screen.findByTestId("approval-card-apr-deny-1")).toBeInTheDocument();
    fireEvent.click(screen.getByText("拒绝"));

    // R06: Authoritative approval.resolved(rejected) marks tool as denied, and
    // subsequent error tool.result MUST NOT overwrite "denied" back to "error"
    act(() => {
      emit({
        type: "approval.resolved",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T10:00:01.800Z",
        approvalId: "apr-deny-1",
        toolCallId: "tl-deny-1",
        outcome: "rejected",
      });
      emit({
        type: "tool.result",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T10:00:02.000Z",
        toolId: "tl-deny-1",
        output: "Tool execution denied by user",
        isError: true,
      });
      emit({
        type: "turn.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T10:00:03.000Z",
        durationMs: 3000,
        isError: false,
      });
    });

    const toolEntry = useAppStore
      .getState()
      .activeSession?.timeline.find(
        (e) => e.kind === "tool" && e.toolId === "tl-deny-1",
      );
    expect(toolEntry && toolEntry.kind === "tool" ? toolEntry.status : null).toBe(
      "denied",
    );

    fireEvent.click(screen.getByTestId("turn-status-toggle"));
    const steps = screen
      .getByTestId("turn-status-group")
      .querySelectorAll('[data-cds="TurnStatusStep"]');
    expect(steps).toHaveLength(2);
    expect(steps[0]).toHaveAttribute("data-state", "done");
    expect(steps[1]).toHaveAttribute("data-state", "denied");
    expect(steps[1]).toHaveTextContent("已拒绝");
    expect(steps[1]).not.toHaveTextContent("失败");
  });

  it("configures Google Gemini template with google protocol and x-goog-api-key header", async () => {
    const { api } = createMockNavisApi({ hasConfiguredModel: false });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    fireEvent.click(await screen.findByTestId("configure-models-cta"));
    await screen.findByTestId("settings-modal");
    fireEvent.click(screen.getByTestId("add-provider-btn"));
    fireEvent.click(screen.getByTestId("template-google-gemini"));

    const protoSelect = (await screen.findByTestId(
      "template-protocol-select",
    )) as HTMLSelectElement;
    expect(protoSelect.value).toBe("google");

    fireEvent.change(screen.getByTestId("template-api-key-input"), {
      target: { value: "AIzaSy-test-key" },
    });
    fireEvent.click(screen.getByTestId("template-save-btn"));

    await waitFor(() =>
      expect(api.models.saveProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "google-gemini",
          protocol: "google",
          authHeader: "x-goog-api-key",
          apiKey: "AIzaSy-test-key",
        }),
      ),
    );
  });

  it("guards ApprovalCard hotkeys behind open dialogs, forwards edited tool input JSON, and supports wide composer layout", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    fireEvent.change(screen.getByTestId("cowork-composer"), {
      target: { value: "执行脚本检查" },
    });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument(),
    );

    // Wide-mode composer container uses responsive CSS variable class
    const composerRoot = screen
      .getByTestId("cowork-composer")
      .closest(".cds-composer-surface");
    expect(composerRoot).toHaveClass("max-w-[var(--navis-chat-max-w,760px)]");

    act(() => {
      emit({
        type: "tool.call",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T12:00:00.000Z",
        toolId: "tl-guard-1",
        toolName: "Bash",
        input: { command: "echo hi" },
      });
      emit({
        type: "approval.requested",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T12:00:01.000Z",
        approval: {
          id: "apr-guard-1",
          sessionId: "cw-demo-1",
          requestId: "req-guard-1",
          toolCallId: "tl-guard-1",
          kind: "can_use_tool",
          toolName: "Bash",
          title: "确认执行 Bash 命令",
          summary: "echo hi",
          riskReason: "询问模式下执行命令前需要确认",
          input: { command: "echo hi" },
          riskLevel: "low",
          createdAt: "2026-12-16T12:00:01.000Z",
        },
      });
    });

    expect(
      await screen.findByTestId("approval-card-apr-guard-1"),
    ).toBeInTheDocument();

    // Open Settings modal -> global hotkeys (`Mod+Enter` / `1` / `Escape`) MUST NOT fire approval.decide!
    fireEvent.click(screen.getByTestId("open-settings-btn"));
    expect(await screen.findByTestId("settings-modal")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(window, { key: "1" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.approval.decide).not.toHaveBeenCalled();

    // Pressing Escape closed Settings modal cleanly without deciding approval
    await waitFor(() =>
      expect(screen.queryByTestId("settings-modal")).not.toBeInTheDocument(),
    );

    // Inline JSON parameter editor -> forwards updatedInput on Allow
    expect(screen.getByText("本会话允许此命令")).toBeInTheDocument();
    expect(screen.getByText("询问模式下执行命令前需要确认")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("approval-edit-input-toggle"));
    expect(screen.queryByText("本会话允许此命令")).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId("approval-edit-input-textarea"), {
      target: { value: '{"command":"echo safe"}' },
    });
    const allowBtn = screen.getByTestId("approval-allow-btn-apr-guard-1");
    expect(allowBtn).toHaveTextContent("以修改参数允许本次");
    fireEvent.click(allowBtn);

    await waitFor(() =>
      expect(api.approval.decide).toHaveBeenCalledWith({
        approvalId: "apr-guard-1",
        decision: "allow",
        reason: undefined,
        updatedInput: { command: "echo safe" },
      }),
    );
  });

  it("keeps the draft and attachment on an unacknowledged enqueue and advances only on the Worker offer", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    vi.mocked(api.cowork.enqueueFollowUp).mockResolvedValueOnce({ ok: false, error: "queue unavailable" });
    const dispatch = vi.mocked(api.cowork.dispatchNextQueued).mockResolvedValue({ ok: true });
    window.navis = api;
    render(<App />);
    await openDemoSession();
    const sessionId = "cw-demo-1";
    const timestamp = new Date().toISOString();
    const send = (value: string) => fireEvent.change(screen.getByTestId("cowork-composer"), { target: { value } });
    const enqueue = () => fireEvent.click(screen.getByTestId("cowork-queue-btn"));
    send("first");
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() => expect(api.cowork.sendMessage).toHaveBeenCalledTimes(1));
    send("next");
    const composer = screen.getByTestId("cowork-composer");
    fireEvent.paste(composer, {
      clipboardData: { files: [new File(["x"], "paste.png", { type: "image/png" })] },
    });
    await waitFor(() => expect(api.cowork.uploadPastedFile).toHaveBeenCalled());
    await act(async () => { enqueue(); });
    expect(composer).toHaveValue("next");
    expect(useAppStore.getState().queueBySession[sessionId]).toBeUndefined();
    await act(async () => { enqueue(); });
    expect(composer).toHaveValue("");
    send("last");
    await act(async () => { enqueue(); });
    const [next, last] = useAppStore.getState().queueBySession[sessionId]!.followUp;
    expect(next).toMatchObject({ text: "next", attachments: ["paste.png"] });
    expect(last).toMatchObject({ text: "last", attachments: [] });
    expect(api.cowork.enqueueFollowUp).toHaveBeenNthCalledWith(2, {
      sessionId, itemId: next!.id, text: "next", attachments: ["paste.png"],
    });
    expect(dispatch).not.toHaveBeenCalled();
    const offer = (followUp: NonNullable<typeof next>[]) => emit({
      type: "queue.updated", sessionId, timestamp, steering: [], followUp,
      paused: false, unwinding: false, canResume: true, readyForDispatch: true,
    });
    act(() => {
      emit({ type: "turn.done", sessionId, timestamp, status: "completed" });
      // Both offers arrive before the SDK drains the last turn.
      offer([next!, last!]);
      offer([next!, last!]);
    });
    await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    expect(dispatch.mock.calls[0]![0].expectedItemId).toBe(next!.id);
    const turnId = dispatch.mock.calls[0]![0].turnId;
    act(() => {
      emit({ type: "queue.started", sessionId, timestamp, turnId, entryId: next!.id, text: next!.text });
      emit({ type: "text.delta", sessionId, timestamp, turnId, delta: "second answer" });
      emit({ type: "turn.done", sessionId, timestamp, turnId, status: "completed" });
      offer([last!]);
    });
    await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    expect(dispatch.mock.calls[1]![0].expectedItemId).toBe(last!.id);
    expect(dispatch.mock.calls[1]![0].turnId).not.toBe(turnId);
    expect(api.cowork.sendMessage).toHaveBeenCalledTimes(1);
    await act(async () => {
      emit({ type: "turn.done", sessionId, timestamp, status: "completed" });
    });
  });

  it("snapshots queued payload separately from later draft/uploads and dispatches via coordinator handshake (R11)", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    vi.mocked(api.cowork.dispatchNextQueued).mockResolvedValue({ ok: true });
    window.navis = api;
    render(<App />);
    await openDemoSession();
    const input = await screen.findByTestId("cowork-composer");
    await waitFor(() => expect(useAppStore.getState().initialized).toBe(true));
    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    const composer = screen.getByTestId("cowork-composer");
    fireEvent.change(composer, { target: { value: "queued" } });
    fireEvent.click(screen.getByTestId("cowork-queue-btn"));
    fireEvent.change(composer, { target: { value: "draft" } });
    fireEvent.paste(composer, {
      clipboardData: { files: [new File(["x"], "paste.png", { type: "image/png" })] },
    });
    await waitFor(() => expect(api.cowork.uploadPastedFile).toHaveBeenCalledTimes(1));

    const queuedItem = useAppStore.getState().queueBySession["cw-demo-1"]?.followUp[0];
    expect(queuedItem?.text).toBe("queued");
    expect(queuedItem?.attachments).toEqual([]);

    const finish = () => emit({
      type: "turn.done",
      sessionId: "cw-demo-1",
      timestamp: new Date().toISOString(),
      durationMs: 10,
      isError: false,
    });
    act(finish);

    // R11: No legacy renderer setTimeout auto-dispatches sendMessage on turn.done
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(api.cowork.sendMessage).toHaveBeenCalledTimes(1);

    // Coordinator-driven dispatchNextQueued sends only the queued item snapshot
    await act(async () => {
      await useAppStore.getState().dispatchNextQueued("cw-demo-1", queuedItem!.id);
    });
    await waitFor(() =>
      expect(api.cowork.dispatchNextQueued).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "cw-demo-1",
          expectedItemId: queuedItem!.id,
        }),
      ),
    );
    expect(screen.getByTestId("cowork-composer")).toHaveValue("draft");
    act(finish);

    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() => expect(api.cowork.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "draft", attachments: ["paste.png"] }),
    ));
    act(finish);
  });

  it("promotes queued item to steer via coordinator RPC without legacy auto-dispatch on turn.done (R11)", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    let acknowledge!: (result: { ok: boolean; items?: [] }) => void;
    vi.mocked(api.cowork.promoteQueuedToSteer).mockImplementationOnce(
      () => new Promise((resolve) => { acknowledge = resolve; }),
    );
    window.navis = api;
    render(<App />);
    await openDemoSession();
    await waitFor(() => expect(useAppStore.getState().initialized).toBe(true));
    fireEvent.change(screen.getByTestId("cowork-composer"), { target: { value: "first" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    fireEvent.change(screen.getByTestId("cowork-composer"), { target: { value: "queued" } });
    fireEvent.click(screen.getByTestId("cowork-queue-btn"));
    const queuedItem = useAppStore.getState().queueBySession["cw-demo-1"]?.followUp[0];
    expect(queuedItem).toBeDefined();

    const steer = screen.getByTestId("queue-promote-steer-btn");
    fireEvent.click(steer);
    expect(api.cowork.promoteQueuedToSteer).toHaveBeenCalledWith({
      sessionId: "cw-demo-1",
      itemId: queuedItem!.id,
    });
    act(() => emit({
      type: "turn.done",
      sessionId: "cw-demo-1",
      timestamp: new Date().toISOString(),
      durationMs: 10,
      isError: false,
    }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      acknowledge({ ok: true, items: [] });
    });
    await waitFor(() =>
      expect(screen.queryByTestId("composer-queue-bar")).toBeNull(),
    );
    expect(api.cowork.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("keeps originating session queue intact after leaving Cowork and dispatches via coordinator handshake (R11)", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    vi.mocked(api.cowork.dispatchNextQueued).mockResolvedValue({ ok: true });
    window.navis = api;
    render(<App />);
    await openDemoSession();
    await waitFor(() => expect(useAppStore.getState().initialized).toBe(true));
    fireEvent.change(screen.getByTestId("cowork-composer"), { target: { value: "first" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    fireEvent.change(screen.getByTestId("cowork-composer"), { target: { value: "queued" } });
    fireEvent.click(screen.getByTestId("cowork-queue-btn"));
    const queuedItem = useAppStore.getState().queueBySession["cw-demo-1"]?.followUp[0];
    expect(queuedItem).toBeDefined();

    act(() => useAppStore.getState().setActiveView("skills-mcp"));
    expect(screen.getByTestId("cowork-workspace-keepalive")).toHaveAttribute(
      "data-workspace-active",
      "false",
    );
    expect(screen.getByTestId("cowork-workspace-keepalive")).toHaveAttribute(
      "inert",
    );
    const finish = () => emit({
      type: "turn.done",
      sessionId: "cw-demo-1",
      timestamp: new Date().toISOString(),
      durationMs: 10,
      isError: false,
    });
    act(finish);

    // R11: Leaving Cowork + turn.done does not trigger legacy auto-send
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(api.cowork.sendMessage).toHaveBeenCalledTimes(1);

    // Coordinator handshake dispatches queued item for originating session even while Cowork is inactive
    await act(async () => {
      await useAppStore.getState().dispatchNextQueued("cw-demo-1", queuedItem!.id);
    });
    await waitFor(() =>
      expect(api.cowork.dispatchNextQueued).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "cw-demo-1",
          expectedItemId: queuedItem!.id,
        }),
      ),
    );
    act(finish);
  });

  it("supports attachment removal, active-turn steer/queue buttons, Context gauge, and MessageBranch after regenerate", async () => {
    const { api, emit } = createMockNavisApi({ hasConfiguredModel: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await openDemoSession();
    await waitFor(() =>
      expect(useAppStore.getState().initialized).toBe(true),
    );

    // Seed an uploaded attachment into session & trigger scoped removal
    act(() => {
      useAppStore.setState((s) => ({
        activeSession: s.activeSession
          ? {
              ...s.activeSession,
              uploads: [
                {
                  id: "up-1",
                  name: "debug.log",
                  relativePath: "debug.log",
                  mimeType: "text/plain",
                  sizeBytes: 512,
                  uploadedAt: "2026-12-16T12:00:00.000Z",
                },
              ],
            }
          : null,
      }));
    });

    vi.mocked(api.cowork.removeUploadedFile).mockResolvedValueOnce({ ok: false });
    await act(async () => {
      expect(
        await useAppStore.getState().removeUploadedFile("cw-demo-1", "debug.log"),
      ).toBe(false);
    });
    expect(useAppStore.getState().toastMessage).toBe("移除附件失败");
    expect(useAppStore.getState().activeSession?.uploads[0]?.name).toBe("debug.log");

    // Send first prompt -> while running, typing shows Steer & Queue buttons
    fireEvent.change(screen.getByTestId("cowork-composer"), {
      target: { value: "分析集群问题" },
    });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument(),
    );

    fireEvent.change(screen.getByTestId("cowork-composer"), {
      target: { value: "请优先排查 ingress" },
    });
    const steerBtn = screen.getByTestId("cowork-steer-btn");
    expect(screen.getByTestId("cowork-queue-btn")).toBeInTheDocument();
    fireEvent.click(steerBtn);
    await waitFor(() =>
      expect(api.cowork.steerMessage).toHaveBeenCalledWith({
        sessionId: "cw-demo-1",
        text: "请优先排查 ingress",
        attachments: undefined,
        interrupt: false,
      }),
    );

    // Complete first turn with token metadata -> Context gauge becomes visible
    act(() => {
      emit({
        type: "user.steered",
        sessionId: "cw-demo-1",
        entryId: "msg-steer-1",
        timestamp: "2026-12-16T12:00:59.000Z",
        text: "请优先排查 ingress",
      });
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T12:01:00.000Z",
        delta: "初步结论：Ingress 正常。",
      });
      emit({
        type: "turn.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T12:01:02.000Z",
        durationMs: 2000,
        inputTokens: 335553,
        outputTokens: 3763,
        cacheReadTokens: 231296,
        reasoningTokens: 1474,
        contextWindow: 1000000,
        contextTokens: 119807,
        model: "claude-sonnet-4-5",
        isError: false,
      });
    });

    expect(
      await screen.findByTestId("composer-context-gauge"),
    ).toHaveTextContent("12%");

    // Regenerate first response -> invokes cowork.regenerateTurn & displays MessageBranch (2 of 2)
    const actionsBar = screen.getByTestId("message-actions");
    const retryBtn = Array.from(actionsBar.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("重试"),
    )!;
    fireEvent.click(retryBtn);

    await waitFor(() =>
      expect(api.cowork.regenerateTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "cw-demo-1",
          fromTimelineEntryId: "msg-steer-1",
        }),
      ),
    );

    act(() => {
      emit({
        type: "text.delta",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T12:02:00.000Z",
        delta: "重新生成结论：Ingress 与 CoreDNS 均正常。",
      });
      emit({
        type: "session.tree.updated",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T12:02:01.000Z",
        activeLeafId: "asst-branch-2",
        branchCount: 2,
        nodes: [
          {
            id: "msg-steer-1",
            parentId: null,
            type: "message",
            role: "user",
            preview: "请优先排查 ingress",
            timestamp: "2026-12-16T12:00:59.000Z",
            children: ["asst-branch-1", "asst-branch-2"],
            isActiveBranch: true,
          },
          {
            id: "asst-branch-1",
            parentId: "msg-steer-1",
            type: "message",
            role: "assistant",
            preview: "初步结论：Ingress 正常。",
            timestamp: "2026-12-16T12:01:02.000Z",
            children: [],
            isActiveBranch: false,
          },
          {
            id: "asst-branch-2",
            parentId: "msg-steer-1",
            type: "message",
            role: "assistant",
            preview: "重新生成结论：Ingress 与 CoreDNS 均正常。",
            timestamp: "2026-12-16T12:02:02.000Z",
            children: [],
            isActiveBranch: true,
          },
        ],
      });
      emit({
        type: "turn.done",
        sessionId: "cw-demo-1",
        timestamp: "2026-12-16T12:02:02.000Z",
        durationMs: 2000,
        inputTokens: 335553,
        outputTokens: 3763,
        contextWindow: 1000000,
        isError: false,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("assistant-branch-nav")).toHaveTextContent("2 / 2");
    });
    // Legacy turns have aggregate usage but no last-request footprint.
    expect(screen.getByTestId("composer-context-gauge")).toHaveTextContent("用量");

    // Trigger uploaded file removal store action directly to verify IPC dispatch
    await act(async () => {
      await useAppStore.getState().removeUploadedFile("cw-demo-1", "debug.log");
    });
    expect(api.cowork.removeUploadedFile).toHaveBeenCalledWith({
      sessionId: "cw-demo-1",
      filename: "debug.log",
    });
  });
});

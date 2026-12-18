// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type CoworkEvent,
  type CoworkSession,
  DEFAULT_APP_SETTINGS,
  type NavisPreloadApi,
  type PendingApproval,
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
import { resolveNativeWindowMaterial } from "../src/main/desktopIntegration";
import { App } from "../src/renderer/src/App";
import { navisToast } from "../src/renderer/src/lib/feedback/toast";
import {
  APP_SHORTCUT_ACTIONS,
  matchesAltTabIndex,
  resolveShortcut,
} from "../src/renderer/src/lib/shortcuts";
import { useAppStore } from "../src/renderer/src/store/useAppStore";
import { useK8sStore } from "../src/renderer/src/store/useK8sStore";
import { useSshStore } from "../src/renderer/src/store/useSshStore";

const RENDERER_SRC = resolve(import.meta.dirname, "../src/renderer/src");

function createApproval(
  id: string,
  overrides: Partial<PendingApproval> = {},
): PendingApproval {
  return {
    id,
    sessionId: "cw-r13-1",
    requestId: `req-${id}`,
    kind: "can_use_tool",
    toolName: "Bash",
    title: `审批任务 ${id}`,
    summary: `command for ${id}`,
    input: { command: `echo ${id}` },
    riskLevel: "medium",
    createdAt: "2026-12-17T12:00:00.000Z",
    ...overrides,
  };
}

function createShellTestApi(opts?: {
  material?: "mica" | "vibrancy" | "none";
  platform?: "win32" | "darwin" | "linux";
}) {
  let eventListener: ((ev: CoworkEvent) => void) | null = null;
  const decideSpy = vi.fn(async () => ({ ok: true }));
  const syncK8sSpy = vi.fn(async () => ({ ok: true }));
  const syncSshSpy = vi.fn(async () => ({ ok: true }));

  const session: CoworkSession = {
    id: "cw-r13-1",
    title: "R13 保活与仲裁会话",
    profileId: "anthropic-api",
    model: "claude-sonnet-4-5",
    permissionMode: "ask",
    executionMode: "local",
    status: "idle",
    pendingApprovals: 0,
    mountCount: 0,
    outputCount: 0,
    workspaceDir: "C:\\demo\\cw-r13-1",
    uploads: [],
    mounts: [],
    outputs: [],
    timeline: [
      {
        id: "u-1",
        kind: "user",
        text: "执行只读诊断检查",
        timestamp: "2026-12-17T12:00:00.000Z",
      },
    ],
    createdAt: "2026-12-17T12:00:00.000Z",
    updatedAt: "2026-12-17T12:00:00.000Z",
  };

  const api = {
    window: {
      minimize: vi.fn(async () => undefined),
      maximize: vi.fn(async () => false),
      close: vi.fn(async () => undefined),
      isMaximized: vi.fn(async () => false),
      getPlatformInfo: vi.fn(async () => ({
        platform: opts?.platform ?? "win32",
        arch: "x64",
        osRelease: "10.0.26100",
        appVersion: "0.2.0",
        electronVersion: "45.7.0",
        nodeVersion: "24.13.1",
        nativeAddonLoaded: false,
        material: opts?.material ?? "mica",
      })),
      openPath: vi.fn(async () => ({ ok: true })),
      openExternal: vi.fn(async () => ({ ok: true })),
      selectFolder: vi.fn(async () => null),
      selectFiles: vi.fn(async () => []),
    },
    cowork: {
      listSessions: vi.fn(async () => [
        {
          id: session.id,
          title: session.title,
          profileId: session.profileId,
          model: session.model,
          permissionMode: session.permissionMode,
          executionMode: session.executionMode,
          status: session.status,
          pendingApprovals: 0,
          mountCount: 0,
          outputCount: 0,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
        },
      ]),
      createSession: vi.fn(async () => session),
      getSession: vi.fn(async () => session),
      renameSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => ({ ok: true })),
      sendMessage: vi.fn(async () => ({ ok: true })),
      interruptSession: vi.fn(async () => ({ ok: true })),
      setModel: vi.fn(async () => session),
      setPermissionMode: vi.fn(async () => session),
      setThinkingConfig: vi.fn(async () => session),
      addFolderMount: vi.fn(async () => {
        throw new Error("not used");
      }),
      updateFolderMountMode: vi.fn(async () => {
        throw new Error("not used");
      }),
      uploadFiles: vi.fn(async () => []),
      removeUploadedFile: vi.fn(async () => ({ ok: true })),
      uploadPastedFile: vi.fn(async () => {
        throw new Error("not used");
      }),
      regenerateTurn: vi.fn(async () => ({ ok: true })),
      editAndResend: vi.fn(async () => ({ ok: true })),
      steerMessage: vi.fn(async () => ({ ok: true, delivered: true })),
      listBackgroundTasks: vi.fn(async () => []),
      stopBackgroundTask: vi.fn(async () => ({ ok: true })),
      stopSubagent: vi.fn(async () => ({ ok: true })),
      workspaceDiff: vi.fn(async () => ""),
      listOutputs: vi.fn(async () => []),
      readOutputPreview: vi.fn(async () => {
        throw new Error("not used");
      }),
      exportOutput: vi.fn(async () => ({ ok: true })),
      searchTranscripts: vi.fn(async () => []),
      compactSession: vi.fn(async () => ({ ok: true, compacted: false })),
      enqueueFollowUp: vi.fn(async () => ({ ok: true })),
      dispatchNextQueued: vi.fn(async () => ({ ok: false })),
      reorderQueue: vi.fn(async () => ({ ok: false })),
      updateQueued: vi.fn(async () => ({ ok: false })),
      promoteQueuedToSteer: vi.fn(async () => ({ ok: false })),
      resumeQueue: vi.fn(async () => ({ ok: false })),
      removeQueued: vi.fn(async () => ({ ok: false })),
      getContextSnapshot: vi.fn(async () => ({
        contextWindow: 0,
        totalTokens: 0,
        percent: 0,
        breakdown: { systemAndRules: 0, history: 0, toolCache: 0, reasoning: 0 },
        loadedAgentsFiles: [],
        activeSkills: [],
        compactionAnchors: [],
      })),
      getSessionTree: vi.fn(async (req: { sessionId: string }) => ({
        sessionId: req.sessionId,
        activeLeafId: null,
        branchCount: 0,
        nodes: [],
      })),
      navigateBranch: vi.fn(async () => ({ ok: false, activeLeafId: null })),
      forkSession: vi.fn(async () => ({ ok: false })),
      onEvent: (cb: (ev: CoworkEvent) => void) => {
        eventListener = cb;
        return () => {
          eventListener = null;
        };
      },
    },
    approval: {
      listPending: vi.fn(async () => ({ approvals: [], dialogs: [] })),
      decide: decideSpy,
      answerDialog: vi.fn(async () => ({ ok: true })),
    },
    models: {
      listProfiles: vi.fn(async () => [
        {
          id: "anthropic-api",
          name: "Anthropic API",
          track: "api-key",
          provider: "anthropic",
          protocol: "anthropic",
          baseUrl: "https://api.anthropic.com",
          model: "claude-sonnet-4-5",
          availableModels: ["claude-sonnet-4-5"],
          authHeader: "x-api-key",
          hasApiKey: true,
          isPreset: false,
        },
      ]),
      saveProfile: vi.fn(),
      deleteProfile: vi.fn(),
      testProfile: vi.fn(),
      fetchModels: vi.fn(),
      getAgentConfig: vi.fn(async () => ({
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      })),
      saveAgentConfig: vi.fn(),
      getGatewayStatus: vi.fn(async () => ({ opsDaemonConnected: true })),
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
        platform: "win32",
        executionMode: "local",
        localExecConsented: true,
        hypervisorAvailable: false,
        hypervisorDetail: "",
        servicePipePath: "",
        serviceConnected: false,
        serviceDetail: "",
        bundleReady: false,
        bundleDir: "",
        bundleDisks: [],
        vmRunning: false,
        guestConnected: false,
        actionableHint: "",
      })),
      startVM: vi.fn(),
      stopVM: vi.fn(),
      getExecutionMode: vi.fn(async () => ({
        mode: "local",
        localExecConsented: true,
      })),
      setExecutionMode: vi.fn(),
      configure: vi.fn(),
      refreshProxy: vi.fn(),
    },
    skills: { listSkills: vi.fn(async () => []), toggleSkill: vi.fn() },
    mcp: {
      listServers: vi.fn(async () => []),
      addServer: vi.fn(),
      removeServer: vi.fn(),
      toggleServer: vi.fn(),
      reloadServer: vi.fn(),
    },
    schedules: {
      listSchedules: vi.fn(async () => []),
      createSchedule: vi.fn(),
      toggleSchedule: vi.fn(),
      deleteSchedule: vi.fn(),
      runNow: vi.fn(),
    },
    settings: {
      get: vi.fn(async () => ({ ...DEFAULT_APP_SETTINGS })),
      update: vi.fn(async (p: Record<string, unknown>) => ({
        ...DEFAULT_APP_SETTINGS,
        ...p,
      })),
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
        rootDir: "C:\\demo",
        dataDir: "C:\\demo",
        vmBundleDir: "C:\\demo",
        defaultDataDir: "C:\\demo",
        defaultVmBundleDir: "C:\\demo",
        canRelocate: true,
        diskFreeBytes: 1024,
        diskTotalBytes: 2048,
      })),
      getBreakdown: vi.fn(async () => null),
      pickTargetFolder: vi.fn(async () => ({ cancelled: true })),
      relocate: vi.fn(async () => ({ ok: true })),
      resetToDefault: vi.fn(async () => ({ ok: true })),
      onProgress: vi.fn(() => () => undefined),
    },
    k8s: {
      listClusters: vi.fn(async () => []),
      listKubeconfigSources: vi.fn(async () => []),
      listNamespaces: vi.fn(async () => []),
      listResources: vi.fn(async () => []),
      listPortForwards: vi.fn(async () => []),
      listHelmReleases: vi.fn(async () => []),
      listHelmCharts: vi.fn(async () => []),
      listHelmRepos: vi.fn(async () => []),
      listAuditLogs: vi.fn(async () => []),
      syncCoworkContext: syncK8sSpy,
      onClusterStateChanged: vi.fn(() => () => undefined),
    },
    ssh: {
      listHosts: vi.fn(async () => []),
      listGroups: vi.fn(async () => []),
      listIdentities: vi.fn(async () => []),
      listKnownHosts: vi.fn(async () => []),
      listSshConfigSources: vi.fn(async () => []),
      listTunnels: vi.fn(async () => []),
      listQuickCommands: vi.fn(async () => []),
      listBookmarks: vi.fn(async () => []),
      listCommandHistory: vi.fn(async () => []),
      listAuditLogs: vi.fn(async () => []),
      listLocalShells: vi.fn(async () => []),
      syncCoworkContext: syncSshSpy,
      onHostStateChanged: vi.fn(() => () => undefined),
      onLocalShellEvent: vi.fn(() => () => undefined),
    },
  } as unknown as NavisPreloadApi;

  return {
    api,
    session,
    decideSpy,
    syncK8sSpy,
    syncSshSpy,
    emit: (ev: CoworkEvent) => eventListener?.(ev),
  };
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!window.matchMedia) {
    window.matchMedia = vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })) as unknown as typeof window.matchMedia;
  }
});

afterEach(() => {
  act(() => {
    navisToast.dismiss();
  });
  cleanup();
  window.localStorage.clear();
  const root = document.documentElement;
  root.className = "";
  delete root.dataset.windowMaterial;
  delete root.dataset.windowFocused;
  delete root.dataset.reduceTransparency;
  delete root.dataset.platform;
  useAppStore.setState({
    initialized: false,
    activeView: "cowork",
    sidebarOpen: true,
    inspectorOpen: false,
    commandPaletteOpen: false,
    settingsOpen: false,
    previewModalOpen: false,
    activeSessionId: null,
    activeSession: null,
    pendingApprovals: [],
    pendingDialogs: [],
    platformInfo: null,
    toastMessage: null,
  });
  useK8sStore.setState({
    clusters: [],
    activeClusterId: null,
    mainTabs: [],
    activeMainTabId: null,
    selectedNamespacesByCluster: {},
  });
  useSshStore.setState({
    hosts: [],
    openTabs: [],
    activeTabId: null,
    workspaceMode: "home",
  });
});

describe("Phase 1 Track B: Shell Geometry, R15 Material Sync, Keep-Alive & R13 Approval Arbiter", () => {
  describe("Static guardrails: zero per-card window listeners, zero isPrimary, zero legacy --claude, R16 buttons", () => {
    it("verifies ApprovalCard.tsx has 0 window keydown listeners, 0 isPrimary props, and R16 solid warning button", () => {
      const approvalSrc = readFileSync(
        resolve(RENDERER_SRC, "components/ApprovalCard.tsx"),
        "utf8",
      );
      expect(approvalSrc).not.toMatch(
        /window\.addEventListener\s*\(\s*["']keydown["']/,
      );
      expect(approvalSrc).not.toContain("isPrimary");
      expect(approvalSrc).not.toContain("--claude");
      expect(approvalSrc).not.toContain("transition-all");
      expect(approvalSrc).toContain("--sem-warning-solid");
      expect(approvalSrc).toContain("--ink-on-accent");
      expect(approvalSrc).not.toMatch(/backgroundColor:\s*["']var\(--warning\)["']/);

      for (const rel of [
        "components/CoworkWorkspace.tsx",
        "components/chat/ChatEmptyStage.tsx",
        "components/TitleBar.tsx",
        "components/ssh/SshTitleBarControls.tsx",
      ]) {
        const src = readFileSync(resolve(RENDERER_SRC, rel), "utf8");
        expect(src, `${rel} must have 0 isPrimary props`).not.toContain(
          "isPrimary",
        );
      }

      const sidebarSrc = readFileSync(
        resolve(RENDERER_SRC, "components/Sidebar.tsx"),
        "utf8",
      );
      const titlebarSrc = readFileSync(
        resolve(RENDERER_SRC, "components/TitleBar.tsx"),
        "utf8",
      );
      expect(sidebarSrc).not.toContain("--claude");
      expect(sidebarSrc).not.toContain("--codex-purple");
      expect(titlebarSrc).not.toContain("--claude");
      expect(titlebarSrc).not.toContain("--codex-purple");

      const shadcnBtnSrc = readFileSync(
        resolve(RENDERER_SRC, "components/shadcn/button.tsx"),
        "utf8",
      );
      expect(shadcnBtnSrc).not.toContain("transition-all");
      expect(shadcnBtnSrc).toContain("--accent-solid");
      expect(shadcnBtnSrc).toContain("--sem-danger-solid");
      expect(shadcnBtnSrc).toContain("--ink-on-accent");
    });
  });

  describe("R15 Phase 1: Native Window Material resolution (Main) & DOM attribute bidirectional sync (Renderer)", () => {
    it("resolves Win32 Mica and macOS Vibrancy across focused, blurred, light/dark, and reduced-transparency states", () => {
      expect(
        resolveNativeWindowMaterial({
          platform: "win32",
          material: "mica",
          focused: true,
          theme: "dark",
          systemPrefersDark: true,
          reduceTransparency: false,
        }),
      ).toEqual({
        isDark: true,
        opaque: false,
        backgroundColor: "#00000000",
        backgroundMaterial: "mica",
        vibrancy: null,
      });

      expect(
        resolveNativeWindowMaterial({
          platform: "win32",
          material: "mica",
          focused: false,
          theme: "dark",
          systemPrefersDark: true,
          reduceTransparency: false,
        }),
      ).toEqual({
        isDark: true,
        opaque: true,
        backgroundColor: "#161513",
        backgroundMaterial: "none",
        vibrancy: null,
      });

      expect(
        resolveNativeWindowMaterial({
          platform: "win32",
          material: "mica",
          focused: true,
          theme: "light",
          systemPrefersDark: false,
          reduceTransparency: true,
        }),
      ).toEqual({
        isDark: false,
        opaque: true,
        backgroundColor: "#FAF8F5",
        backgroundMaterial: "none",
        vibrancy: null,
      });

      expect(
        resolveNativeWindowMaterial({
          platform: "darwin",
          material: "vibrancy",
          focused: true,
          theme: "light",
          systemPrefersDark: false,
          reduceTransparency: false,
        }),
      ).toEqual({
        isDark: false,
        opaque: false,
        backgroundColor: "#00000000",
        backgroundMaterial: "none",
        vibrancy: "sidebar",
      });

      expect(
        resolveNativeWindowMaterial({
          platform: "darwin",
          material: "vibrancy",
          focused: true,
          theme: "dark",
          systemPrefersDark: true,
          reduceTransparency: true,
        }),
      ).toEqual({
        isDark: true,
        opaque: true,
        backgroundColor: "#161513",
        backgroundMaterial: "none",
        vibrancy: null,
      });
    });

    it("syncs data-window-material, data-window-focused, data-reduce-transparency and unnamed NavisToaster in App", async () => {
      const { api } = createShellTestApi({
        material: "mica",
        platform: "win32",
      });
      window.navis = api;

      render(<App />);

      await waitFor(() => {
        expect(document.documentElement.dataset.windowMaterial).toBe("mica");
      });
      expect(document.documentElement.dataset.platform).toBe("win32");
      expect(document.documentElement.dataset.windowFocused).toBe("true");
      expect(document.documentElement.dataset.reduceTransparency).toBeUndefined();

      // Blur -> data-window-focused="false", Focus -> "true"
      act(() => {
        window.dispatchEvent(new Event("blur"));
      });
      expect(document.documentElement.dataset.windowFocused).toBe("false");

      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(document.documentElement.dataset.windowFocused).toBe("true");

      // Toggle solid mode -> data-reduce-transparency="true"
      act(() => {
        window.dispatchEvent(
          new CustomEvent("navis:reduce-transparency-change", {
            detail: { reduceTransparency: true },
          }),
        );
      });
      expect(document.documentElement.dataset.reduceTransparency).toBe("true");

      act(() => {
        window.dispatchEvent(
          new CustomEvent("navis:reduce-transparency-change", {
            detail: { reduceTransparency: false },
          }),
        );
      });
      expect(document.documentElement.dataset.reduceTransparency).toBeUndefined();

      // Single unnamed <NavisToaster /> mounted with zero id="navis-main-toaster"
      act(() => {
        navisToast.info("Phase 1 R12 Toaster 挂载验证", {
          id: "navis:test:phase1:mount",
        });
      });
      const toasterList = await waitFor(() => {
        const el = document.querySelector("[data-sonner-toaster]");
        expect(el).not.toBeNull();
        return el as HTMLElement;
      });
      expect(toasterList).not.toHaveAttribute("id");
      expect(
        screen.getByTestId("navis-toast-assertive-live"),
      ).toBeInTheDocument();
    });
  });

  describe("Unified Shell Geometry, Adaptive Activity Switcher, Context Pill & Shortcuts", () => {
    it("enforces 40px TitleBar, 248/280/260px Sidebar widths, Mod+B collapse -> TitleBar switcher, and Mod+1/2/3 Keep-Alive without unmounting siblings", async () => {
      const { api } = createShellTestApi();
      window.navis = api;

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId("app-titlebar")).toBeInTheDocument(),
      );

      // 40px TitleBar (h-10) & 46x40 Windows caption buttons
      const titlebar = screen.getByTestId("app-titlebar");
      expect(titlebar).toHaveClass("h-10");
      const captionControls = screen.getByTestId("win-caption-controls");
      const captionBtns = captionControls.querySelectorAll("button");
      expect(captionBtns).toHaveLength(3);
      for (const btn of captionBtns) {
        expect(btn).toHaveClass("h-10", "w-[46px]");
      }

      // Default Sidebar widths: 248px Cowork / 280px K8s / 260px SSH
      expect(screen.getByTestId("app-sidebar")).toHaveAttribute(
        "data-sidebar-width",
        "248",
      );
      expect(screen.getByTestId("workspace-mode-switcher")).toHaveAttribute(
        "data-switcher-host",
        "sidebar",
      );

      // Mod+2 switches to K8s (280px) while keeping Cowork mounted & inert
      const coworkLayerBefore = screen.getByTestId("cowork-workspace-keepalive");
      fireEvent.keyDown(window, { key: "2", ctrlKey: true });
      await waitFor(() =>
        expect(useAppStore.getState().activeView).toBe("k8s"),
      );
      expect(screen.getByTestId("app-sidebar")).toHaveAttribute(
        "data-sidebar-width",
        "280",
      );
      expect(screen.getByTestId("cowork-workspace-keepalive")).toBe(
        coworkLayerBefore,
      );
      expect(coworkLayerBefore).toHaveAttribute("inert");
      expect(screen.getByTestId("k8s-workspace-keepalive")).toHaveAttribute(
        "data-workspace-active",
        "true",
      );

      // Mod+3 switches to SSH (260px) while keeping BOTH Cowork and K8s mounted
      const k8sLayerBefore = screen.getByTestId("k8s-workspace-keepalive");
      fireEvent.keyDown(window, { key: "3", ctrlKey: true });
      await waitFor(() =>
        expect(useAppStore.getState().activeView).toBe("ssh"),
      );
      expect(screen.getByTestId("app-sidebar")).toHaveAttribute(
        "data-sidebar-width",
        "260",
      );
      expect(screen.getByTestId("cowork-workspace-keepalive")).toBe(
        coworkLayerBefore,
      );
      expect(screen.getByTestId("k8s-workspace-keepalive")).toBe(k8sLayerBefore);
      expect(k8sLayerBefore).toHaveAttribute("inert");
      expect(screen.getByTestId("ssh-workspace-keepalive")).toHaveAttribute(
        "data-workspace-active",
        "true",
      );

      // Mod+B collapses Sidebar -> TitleBar hosts Activity Switcher cleanly
      fireEvent.keyDown(window, { key: "b", ctrlKey: true });
      expect(screen.queryByTestId("app-sidebar")).not.toBeInTheDocument();
      const titlebarSwitcher = screen.getByTestId("workspace-mode-switcher");
      expect(titlebarSwitcher).toHaveAttribute("data-switcher-host", "titlebar");

      // Click Cowork directly from TitleBar Activity Switcher (without unmounting SSH!)
      const sshLayerBefore = screen.getByTestId("ssh-workspace-keepalive");
      fireEvent.click(screen.getByTestId("nav-mode-cowork"));
      await waitFor(() =>
        expect(useAppStore.getState().activeView).toBe("cowork"),
      );
      expect(screen.getByTestId("ssh-workspace-keepalive")).toBe(sshLayerBefore);
      expect(sshLayerBefore).toHaveAttribute("inert");
      expect(coworkLayerBefore).not.toHaveAttribute("inert");

      // Mod+1 / Alt+T shortcut catalog entries present
      expect(resolveShortcut("workspaceCowork")).toBe("Mod+1");
      expect(resolveShortcut("workspaceK8s")).toBe("Mod+2");
      expect(resolveShortcut("workspaceSsh")).toBe("Mod+3");
      expect(resolveShortcut("focusNotifications")).toBe("Alt+T");
      expect(
        APP_SHORTCUT_ACTIONS.some((a) => a.id === "focusNotifications"),
      ).toBe(true);
      expect(
        matchesAltTabIndex(
          new KeyboardEvent("keydown", { key: "2", altKey: true }),
        ),
      ).toBe(1);
    });

    it("renders Cowork Context Pills for active PROD K8s cluster & SSH host with sync toggle and quick jump", async () => {
      const { api, syncK8sSpy, syncSshSpy } = createShellTestApi();
      window.navis = api;

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId("app-titlebar")).toBeInTheDocument(),
      );

      act(() => {
        useK8sStore.setState({
          clusters: [
            {
              id: "cls-prod",
              name: "prod-eks",
              alias: "prod-eks",
              contextName: "prod-eks",
              serverUrl: "https://prod.example.com",
              sourceType: "kubeconfig",
              status: "connected",
            } as never,
          ],
          activeClusterId: "cls-prod",
          selectedNamespacesByCluster: { "cls-prod": ["payments"] },
        });
        useSshStore.setState({
          hosts: [
            {
              id: "host-1",
              title: "prod-api-01",
              host: "10.0.2.10",
              port: 22,
              username: "ops",
              envTag: "prod",
              favorite: false,
              connectCount: 1,
            } as never,
          ],
          openTabs: [
            {
              tabId: "tab-1",
              hostId: "host-1",
              title: "prod-api-01",
              cwd: "/etc/nginx",
              agentForwarded: false,
              status: "connected",
              createdAt: 1,
            },
          ],
          activeTabId: "tab-1",
        });
      });

      const k8sPill = await screen.findByTestId("cowork-context-pill-k8s");
      expect(k8sPill).toHaveTextContent("prod-eks");
      expect(k8sPill).toHaveTextContent("payments");
      expect(
        screen.getByTestId("cowork-context-k8s-env-badge"),
      ).toHaveTextContent("PROD");

      // Toggle K8s sync OFF
      fireEvent.click(k8sPill);
      const k8sToggle = await screen.findByTestId(
        "cowork-context-k8s-sync-toggle",
      );
      fireEvent.click(k8sToggle);
      expect(k8sPill).toHaveAttribute("data-synced", "false");
      await waitFor(() => expect(syncK8sSpy).toHaveBeenCalled());

      // Quick jump to K8s
      fireEvent.click(screen.getByTestId("cowork-context-k8s-jump-btn"));
      expect(useAppStore.getState().activeView).toBe("k8s");

      // Switch back to Cowork & test SSH Context Pill
      fireEvent.keyDown(window, { key: "1", ctrlKey: true });
      const sshPill = await screen.findByTestId("cowork-context-pill-ssh");
      expect(sshPill).toHaveTextContent("prod-api-01");
      fireEvent.click(sshPill);
      fireEvent.click(
        await screen.findByTestId("cowork-context-ssh-sync-toggle"),
      );
      expect(sshPill).toHaveAttribute("data-synced", "false");
      await waitFor(() => expect(syncSshSpy).toHaveBeenCalled());

      fireEvent.click(screen.getByTestId("cowork-context-ssh-jump-btn"));
      expect(useAppStore.getState().activeView).toBe("ssh");
    });

    it("switches K8s and SSH internal tabs via Alt+1..9 without conflicting with Mod+1/2/3", async () => {
      const { api } = createShellTestApi();
      window.navis = api;
      render(<App />);
      await waitFor(() => expect(useAppStore.getState().initialized).toBe(true));

      act(() => {
        useK8sStore.setState({
          mainTabs: [
            { id: "k8s-t1", type: "resources", clusterId: "c1", title: "Pods", gvr: "v1/pods" } as never,
            { id: "k8s-t2", type: "resources", clusterId: "c1", title: "Services", gvr: "v1/services" } as never,
          ],
          activeMainTabId: "k8s-t1",
        });
        useAppStore.getState().setActiveView("k8s");
      });

      fireEvent.keyDown(document.body, { key: "2", altKey: true });
      expect(useK8sStore.getState().activeMainTabId).toBe("k8s-t2");
      expect(useAppStore.getState().activeView).toBe("k8s");

      act(() => {
        useSshStore.setState({
          workspaceMode: "workspace",
          openTabs: [
            { tabId: "ssh-t1", hostId: "h1", title: "Host 1", agentForwarded: false, status: "connected", createdAt: 1 },
            { tabId: "ssh-t2", hostId: "h2", title: "Host 2", agentForwarded: false, status: "connected", createdAt: 2 },
          ],
          activeTabId: "ssh-t1",
        });
        useAppStore.getState().setActiveView("ssh");
      });

      await waitFor(() =>
        expect(screen.getByTestId("ssh-workspace")).toBeInTheDocument(),
      );
      fireEvent.keyDown(document.body, { key: "2", altKey: true });
      expect(useSshStore.getState().activeTabId).toBe("ssh-t2");
      expect(useAppStore.getState().activeView).toBe("ssh");
    });
  });

  describe("CRITICAL R13: Keep-Alive inert isolation + R13-1 + R13-2 + R13-3 live DOM tests", () => {
    it("Keep-Alive isolation: pending approval in Cowork receives 0 decisions when hidden behind SSH/K8s (inert)", async () => {
      const { api, session, decideSpy } = createShellTestApi();
      window.navis = api;

      render(<App />);
      await waitFor(() => expect(useAppStore.getState().initialized).toBe(true));
      act(() => {
        useAppStore.setState({
          activeView: "cowork",
          activeSessionId: session.id,
          activeSession: session,
          pendingApprovals: [createApproval("apr-hidden-1")],
        });
      });

      const card = await screen.findByTestId("approval-card-apr-hidden-1");
      const allowBtn = screen.getByTestId("approval-allow-btn-apr-hidden-1");
      allowBtn.focus();
      expect(document.activeElement).toBe(allowBtn);

      // Switch to SSH -> Cowork remains mounted, becomes inert, and leaving focus is blurred
      fireEvent.keyDown(document.body, { key: "3", ctrlKey: true });
      await waitFor(() =>
        expect(useAppStore.getState().activeView).toBe("ssh"),
      );
      const coworkLayer = screen.getByTestId("cowork-workspace-keepalive");
      expect(coworkLayer).toHaveAttribute("inert");
      expect(coworkLayer).toContainElement(card);
      expect(coworkLayer.contains(document.activeElement)).toBe(false);

      // Press every approval shortcut while in SSH (drawer closed) -> 0 decisions!
      fireEvent.keyDown(document.body, { key: "Escape" });
      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(document.body, { key: "1" });
      fireEvent.keyDown(document.body, { key: "2" });
      fireEvent.keyDown(document.body, { key: "Enter" });
      fireEvent.keyDown(document.body, { key: "e" });
      fireEvent.keyDown(document.body, { key: "d" });
      expect(decideSpy).not.toHaveBeenCalled();

      // Same in K8s (drawer closed) -> 0 decisions!
      fireEvent.keyDown(document.body, { key: "2", ctrlKey: true });
      await waitFor(() =>
        expect(useAppStore.getState().activeView).toBe("k8s"),
      );
      fireEvent.keyDown(document.body, { key: "Escape" });
      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
      expect(decideSpy).not.toHaveBeenCalled();
    });

    it("R13-1: Cowork focused card B wins over card A for Mod+Enter and Esc", async () => {
      const { api, session, decideSpy, emit } = createShellTestApi();
      window.navis = api;

      render(<App />);
      await waitFor(() => expect(useAppStore.getState().initialized).toBe(true));
      act(() => {
        useAppStore.setState({
          activeView: "cowork",
          activeSessionId: session.id,
          activeSession: session,
          pendingApprovals: [
            createApproval("apr-a"),
            createApproval("apr-b"),
          ],
        });
      });

      const cardA = await screen.findByTestId("approval-card-apr-a");
      const cardB = await screen.findByTestId("approval-card-apr-b");
      expect(cardA).toHaveAttribute("data-active-shortcut-target", "true");
      expect(cardB).toHaveAttribute("data-active-shortcut-target", "false");

      // Focus inside card B -> card B immediately becomes active shortcut target
      const btnB = screen.getByTestId("approval-allow-btn-apr-b");
      act(() => {
        btnB.focus();
      });
      await waitFor(() => {
        expect(cardB).toHaveAttribute("data-active-shortcut-target", "true");
        expect(cardA).toHaveAttribute("data-active-shortcut-target", "false");
      });

      // Mod+Enter decides ONLY card B, leaving card A untouched
      fireEvent.keyDown(btnB, { key: "Enter", ctrlKey: true });
      await waitFor(() => {
        expect(decideSpy).toHaveBeenCalledTimes(1);
        expect(decideSpy).toHaveBeenCalledWith({
          approvalId: "apr-b",
          decision: "allow",
          reason: undefined,
        });
      });
      // R06: card B stays mounted until authoritative approval.resolved arrives
      expect(
        useAppStore.getState().pendingApprovals.map((a) => a.id),
      ).toEqual(["apr-a", "apr-b"]);
      act(() => {
        emit({
          type: "approval.resolved",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approvalId: "apr-b",
          outcome: "approved",
        });
      });
      expect(
        useAppStore.getState().pendingApprovals.map((a) => a.id),
      ).toEqual(["apr-a"]);
    });

    it("R13-2: SSH/K8s approval drawer close button focus makes Esc close drawer with 0 approval decisions", async () => {
      const { api, session, decideSpy } = createShellTestApi();
      window.navis = api;

      render(<App />);
      await waitFor(() => expect(useAppStore.getState().initialized).toBe(true));
      act(() => {
        useAppStore.setState({
          activeView: "ssh",
          activeSessionId: session.id,
          activeSession: session,
          pendingApprovals: [
            createApproval("apr-dr-a"),
            createApproval("apr-dr-b"),
          ],
        });
      });

      // Open SSH TitleBar approvals drawer
      const approvalsBtn = await screen.findByTestId("ssh-titlebar-approvals-btn");
      fireEvent.click(approvalsBtn);
      const closeBtn = await screen.findByTestId("ssh-approval-drawer-close-btn");
      expect(closeBtn).toHaveAttribute("data-drawer-chrome", "close");

      // Focus drawer close button -> Esc MUST close drawer and fire 0 decideApproval calls!
      act(() => {
        closeBtn.focus();
      });
      fireEvent.keyDown(closeBtn, { key: "Escape" });

      await waitFor(() => {
        expect(
          screen.queryByTestId("ssh-approval-drawer-close-btn"),
        ).not.toBeInTheDocument();
      });
      expect(decideSpy).not.toHaveBeenCalled();

      // Re-open drawer, focus inside card B -> Esc denies ONLY card B
      fireEvent.click(approvalsBtn);
      await screen.findByTestId("ssh-approval-drawer-close-btn");
      const drawerCardB = document.querySelector<HTMLElement>(
        '[data-approval-drawer="true"] [data-approval-card-id="apr-dr-b"]',
      );
      expect(drawerCardB).not.toBeNull();
      act(() => {
        drawerCardB?.focus();
      });
      fireEvent.keyDown(drawerCardB as HTMLElement, { key: "Escape" });

      await waitFor(() => {
        expect(decideSpy).toHaveBeenCalledTimes(1);
        expect(decideSpy).toHaveBeenCalledWith({
          approvalId: "apr-dr-b",
          decision: "deny",
          reason: undefined,
        });
      });
    });

    it("R13-3: 220ms global handoffLockUntil blocks rapid double-press after A is resolved, then unlocks B after 220ms", async () => {
      const { api, session, decideSpy, emit } = createShellTestApi();
      window.navis = api;

      render(<App />);
      await waitFor(() => expect(useAppStore.getState().initialized).toBe(true));
      act(() => {
        useAppStore.setState({
          activeView: "cowork",
          activeSessionId: session.id,
          activeSession: session,
          pendingApprovals: [
            createApproval("apr-fast-a"),
            createApproval("apr-fast-b"),
          ],
        });
      });

      await screen.findByTestId("approval-card-apr-fast-a");
      await screen.findByTestId("approval-card-apr-fast-b");

      // First Mod+Enter approves card A; R06 keeps A mounted until approval.resolved
      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
      await waitFor(() => expect(decideSpy).toHaveBeenCalledTimes(1));
      expect(decideSpy).toHaveBeenLastCalledWith({
        approvalId: "apr-fast-a",
        decision: "allow",
        reason: undefined,
      });
      expect(
        screen.getByTestId("approval-card-apr-fast-a"),
      ).toBeInTheDocument();

      // Authoritative approval.resolved removes A and promotes B to index 0 while 220ms handoff lock is active
      act(() => {
        emit({
          type: "approval.resolved",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approvalId: "apr-fast-a",
          outcome: "approved",
        });
      });
      expect(
        screen.queryByTestId("approval-card-apr-fast-a"),
      ).not.toBeInTheDocument();

      // Rapid double-press within 220ms cooldown MUST NOT trigger card B!
      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(decideSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId("approval-card-apr-fast-b"),
      ).toHaveAttribute("data-active-shortcut-target", "false");

      // Wait past 220ms handoffLockUntil -> card B unlocks and Esc denies B
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
      await waitFor(() =>
        expect(
          screen.getByTestId("approval-card-apr-fast-b"),
        ).toHaveAttribute("data-active-shortcut-target", "true"),
      );

      fireEvent.keyDown(document.body, { key: "Escape" });
      await waitFor(() => expect(decideSpy).toHaveBeenCalledTimes(2));
      expect(decideSpy).toHaveBeenLastCalledWith({
        approvalId: "apr-fast-b",
        decision: "deny",
        reason: undefined,
      });
    });

    it("supports D (details toggle), E (Channel B edit toggle) + Esc exiting edit without denying, and destructive focus guard", async () => {
      const { api, session, decideSpy } = createShellTestApi();
      window.navis = api;

      render(<App />);
      await waitFor(() => expect(useAppStore.getState().initialized).toBe(true));
      act(() => {
        useAppStore.setState({
          activeView: "cowork",
          activeSessionId: session.id,
          activeSession: session,
          pendingApprovals: [
            createApproval("apr-dest", { riskLevel: "destructive" }),
          ],
        });
      });

      await screen.findByTestId("approval-card-apr-dest");

      // D toggles details panel
      expect(screen.queryByTestId("approval-details-panel")).not.toBeInTheDocument();
      fireEvent.keyDown(document.body, { key: "d" });
      expect(screen.getByTestId("approval-details-panel")).toBeInTheDocument();

      // E opens Channel B JSON editor; Esc inside textarea closes editor with 0 deny calls
      fireEvent.keyDown(document.body, { key: "e" });
      const editor = await screen.findByTestId("approval-edit-input-textarea");
      act(() => {
        editor.focus();
      });
      fireEvent.keyDown(editor, { key: "Escape" });
      expect(
        screen.queryByTestId("approval-edit-input-textarea"),
      ).not.toBeInTheDocument();
      expect(decideSpy).not.toHaveBeenCalled();

      // Destructive card: Mod+Enter without focusing primary button is blocked
      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
      expect(decideSpy).not.toHaveBeenCalled();

      // Focusing primary button on destructive card allows Mod+Enter
      const primaryBtn = screen.getByTestId("approval-allow-btn-apr-dest");
      act(() => {
        primaryBtn.focus();
      });
      fireEvent.keyDown(primaryBtn, { key: "Enter", ctrlKey: true });
      await waitFor(() =>
        expect(decideSpy).toHaveBeenCalledWith({
          approvalId: "apr-dest",
          decision: "allow",
          reason: undefined,
        }),
      );
    });
  });
});

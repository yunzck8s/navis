// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AuthStatus,
  CoworkEvent,
  ModelProfile,
  NavisPreloadApi,
} from "@navis/ipc-contract";
import { getDefaultModelProfiles } from "../src/main/authEnvBuilder";
import { App } from "../src/renderer/src/App";
import { getConfiguredProfiles } from "../src/renderer/src/lib/modelConfig";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

function createMockNavisApi(opts?: {
  claudeAuthenticated?: boolean;
  codexAuthenticated?: boolean;
  profiles?: ModelProfile[];
}) {
  let eventListener: ((ev: CoworkEvent) => void) | null = null;
  const decideSpy = vi.fn(async () => ({ ok: true }));
  const answerDialogSpy = vi.fn(async () => ({ ok: true }));
  const saveProfileSpy = vi.fn(async (req) => ({
    ...getDefaultModelProfiles()[0],
    ...req,
    id: req.id ?? "custom-1",
    availableModels: req.availableModels ?? [req.model],
    hasApiKey: true,
    isPreset: false,
  }));

  const claudeAuthenticated = opts?.claudeAuthenticated ?? true;
  const codexAuthenticated = opts?.codexAuthenticated ?? false;
  const initialProfiles = opts?.profiles ?? getDefaultModelProfiles();

  const mockSession = {
    id: "cw-demo-1",
    title: "Q4 运维审计",
    harness: "claude" as const,
    profileId: claudeAuthenticated ? "claude-subscription" : "",
    model: "claude-sonnet-4-5",
    permissionMode: "ask" as const,
    executionMode: "vm" as const,
    status: "idle" as const,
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
        mode: "rw" as const,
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

  const api: NavisPreloadApi = {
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
      selectFolder: vi.fn(async () => null),
      selectFiles: vi.fn(async () => []),
    },
    cowork: {
      listSessions: vi.fn(async () => [
        {
          id: mockSession.id,
          title: mockSession.title,
          harness: mockSession.harness,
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
      deleteSession: vi.fn(async () => ({ ok: true })),
      sendMessage: vi.fn(async () => ({ ok: true })),
      interruptSession: vi.fn(async () => ({ ok: true })),
      setModel: vi.fn(async () => mockSession),
      setPermissionMode: vi.fn(async () => mockSession),
      addFolderMount: vi.fn(async () => mockSession.mounts[0]),
      updateFolderMountMode: vi.fn(async () => mockSession.mounts[0]),
      uploadFiles: vi.fn(async () => []),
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
      getAuthStatus: vi.fn(async () => ({
        claude: {
          installed: claudeAuthenticated,
          version: claudeAuthenticated ? "2.1.337 (Claude Code)" : undefined,
          authenticated: claudeAuthenticated,
          accountLabel: claudeAuthenticated ? "dev@navis.local" : undefined,
          loginCommand: "claude /login",
          note: claudeAuthenticated
            ? "已检测到 Claude Code CLI 官方登录会话。"
            : "请先运行 claude /login 登录。",
        },
        codex: {
          installed: codexAuthenticated,
          authenticated: codexAuthenticated,
          loginCommand: "codex login",
          note: "尚未安装 Codex CLI。",
        },
        opsDaemonConnected: false,
      })),
      triggerOfficialLogin: vi.fn(async () => ({
        started: true,
        command: "claude /login",
        instructions: "请在终端中完成官方登录。",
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
      listServers: vi.fn(async () => [
        {
          id: "navis-builtin",
          name: "Navis Built-in MCP",
          transport: "http" as const,
          url: "http://127.0.0.1:8080/mcp",
          envKeys: [],
          enabled: true,
          builtIn: true,
          status: "connected" as const,
          toolCount: 5,
        },
      ]),
      addServer: vi.fn(async () => {
        throw new Error("not called");
      }),
      removeServer: vi.fn(async () => ({ ok: true })),
      toggleServer: vi.fn(async () => {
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
  };

  return {
    api,
    emit: (ev: CoworkEvent) => eventListener?.(ev),
    decideSpy,
    answerDialogSpy,
    saveProfileSpy,
  };
}

afterEach(() => {
  cleanup();
  delete window.navis;
  document.documentElement.classList.add("dark");
  useAppStore.setState({
    initialized: false,
    activeView: "cowork",
    theme: "dark",
    sidebarOpen: true,
    inspectorOpen: false,
    inspectorTab: "workspace",
    commandPaletteOpen: false,
    settingsOpen: false,
    settingsTab: "models",
    sessions: [],
    activeSessionId: null,
    activeSession: null,
    pendingApprovals: [],
    pendingDialogs: [],
    profiles: [],
    authStatus: null,
    previewArtifact: null,
    previewModalOpen: false,
    toastMessage: null,
  });
});

describe("getConfiguredProfiles pure filter", () => {
  const baseAuth: AuthStatus = {
    claude: {
      installed: true,
      authenticated: false,
      loginCommand: "claude /login",
      note: "",
    },
    codex: {
      installed: false,
      authenticated: false,
      loginCommand: "codex login",
      note: "",
    },
    opsDaemonConnected: false,
  };

  it("excludes all untouched presets when no CLI is authenticated and no API keys exist", () => {
    const defaults = getDefaultModelProfiles();
    expect(getConfiguredProfiles(defaults, baseAuth)).toEqual([]);
  });

  it("includes only authenticated subscriptions (respecting disabled hasApiKey=false) and configured API/gateway profiles", () => {
    const defaults = getDefaultModelProfiles().map((p) => {
      if (p.id === "deepseek") {
        return { ...p, hasApiKey: true };
      }
      if (p.id === "ollama-local") {
        return { ...p, isPreset: false };
      }
      return p;
    });

    const authed: AuthStatus = {
      ...baseAuth,
      claude: { ...baseAuth.claude, authenticated: true },
      codex: { ...baseAuth.codex, authenticated: true },
    };

    const configured = getConfiguredProfiles(defaults, authed);
    expect(configured.map((p) => p.id)).toEqual([
      "claude-subscription",
      "chatgpt-codex-subscription",
      "deepseek",
      "ollama-local",
    ]);

    // Disabling claude-subscription (backend marks hasApiKey: false) removes it immediately
    const withDisabledSub = defaults.map((p) =>
      p.id === "claude-subscription" ? { ...p, hasApiKey: false } : p,
    );
    expect(getConfiguredProfiles(withDisabledSub, authed).map((p) => p.id)).toEqual([
      "chatgpt-codex-subscription",
      "deepseek",
      "ollama-local",
    ]);
  });
});

describe("Navis Cowork Chinese Claude-style UI smoke tests", () => {
  it("renders Chinese Claude-style shell, default-collapsed inspector, configured-only model picker, HITL cards, Ctrl+K, Settings, and views", async () => {
    const { api, emit, decideSpy, answerDialogSpy } = createMockNavisApi({
      claudeAuthenticated: true,
      codexAuthenticated: false,
    });
    window.navis = api;

    render(<App />);

    // 1. Greeting, centered composer, subtle roadmap line, zero VM Sandbox chrome
    await waitFor(() => {
      expect(screen.getByTestId("empty-greeting")).toHaveTextContent(
        "今天一起处理什么？",
      );
    });
    expect(screen.getByText("K8s · SSH（即将推出）")).toBeInTheDocument();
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
    expect(menu).toHaveTextContent("Claude 订阅");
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

    // 6. Settings Modal: Models -> Appearance (Theme Switch) -> Advanced (quiet VM diagnostics, zero LocalExecConsent)
    fireEvent.click(screen.getByTestId("open-settings-btn"));
    expect(await screen.findByTestId("settings-modal")).toBeInTheDocument();
    expect(screen.getByTestId("enabled-models-section")).toHaveTextContent(
      "Claude Pro / Max 官方订阅",
    );

    // Click DeepSeek template to reveal focused config form
    fireEvent.click(screen.getByTestId("template-deepseek"));
    expect(screen.getByTestId("template-config-form")).toBeInTheDocument();

    // Switch to Appearance tab and toggle light theme
    fireEvent.click(screen.getByTestId("settings-tab-general"));
    fireEvent.click(screen.getByTestId("theme-option-light"));
    await waitFor(() => {
      expect(document.documentElement.classList.contains("dark")).toBe(false);
    });

    // Switch to Advanced tab — quiet diagnostics without LocalExecConsent wall
    fireEvent.click(screen.getByTestId("settings-tab-advanced"));
    expect(screen.getByText("运行环境与沙箱诊断")).toBeInTheDocument();
    expect(screen.queryByText(/LocalExecConsent/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("close-settings-btn"));

    // 7. Navigate to Skills & MCP and Schedules views
    fireEvent.click(screen.getByTestId("nav-skills-mcp"));
    expect(await screen.findByText("协作技能包")).toBeInTheDocument();
    expect(screen.getByText("协作工作区规范")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("nav-schedules"));
    expect(
      await screen.findByRole("heading", { name: "定时任务" }),
    ).toBeInTheDocument();
  });

  it("shows '配置模型 →' CTA when zero models are configured and opens Settings modal on click", async () => {
    const { api } = createMockNavisApi({
      claudeAuthenticated: false,
      codexAuthenticated: false,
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
});

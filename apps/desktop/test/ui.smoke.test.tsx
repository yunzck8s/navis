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
  CoworkSession,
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
    settingsPrewarmedAt: 0,
    thinkingEnabled: true,
    thinkingEffort: "high",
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

    // 6. Settings Modal: shows ONLY configured providers by default; top-right "+ 添加供应商" reveals templates
    fireEvent.click(screen.getByTestId("open-settings-btn"));
    expect(await screen.findByTestId("settings-modal")).toBeInTheDocument();
    expect(screen.getByTestId("enabled-models-section")).toHaveTextContent(
      "Claude Pro / Max 官方订阅",
    );
    expect(screen.queryByTestId("template-deepseek")).not.toBeInTheDocument();

    // Open "添加供应商" view from top-right button, then click DeepSeek template to reveal focused config form
    fireEvent.click(screen.getByTestId("add-provider-btn"));
    expect(screen.getByTestId("add-provider-view")).toBeInTheDocument();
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

  it("supports top-left Cowork/K8s/SSH switcher, borderless suggestions, unified concrete model + effort, and optimistic permission clicks", async () => {
    const { api } = createMockNavisApi({
      claudeAuthenticated: true,
      codexAuthenticated: false,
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

    // 1. Top-left Cowork / K8s / SSH workspace icon switcher
    expect(await screen.findByTestId("workspace-mode-switcher")).toBeInTheDocument();
    expect(screen.getByTestId("nav-mode-cowork")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("nav-mode-k8s"));
    expect(await screen.findByRole("status")).toHaveTextContent("K8s 多集群管理");
    fireEvent.click(screen.getByTestId("nav-mode-ssh"));
    expect(await screen.findByRole("status")).toHaveTextContent("Linux SSH / SFTP");

    // 2. Borderless editorial suggestions list + shuffle
    const sugBox = screen.getByTestId("cowork-suggestions");
    expect(sugBox).toHaveTextContent("为你推荐");
    expect(sugBox).toHaveTextContent("以只读模式审计当前工作区的安全边界与依赖风险");
    fireEvent.click(screen.getByTestId("shuffle-suggestions-btn"));
    expect(sugBox).toHaveTextContent("创建一个每日早间系统健康巡检定时任务");

    // 3. Codex Power Slider + Two-View Morph Model Picker + 5-Tier Colors + Stream + Lightning
    const modelTrigger = screen.getByTestId("model-picker-trigger");
    expect(modelTrigger).toHaveTextContent("claude-sonnet-4-5");
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent("高思考");

    fireEvent.click(modelTrigger);
    const menu = await screen.findByTestId("model-picker-menu");
    expect(menu).toHaveAttribute("data-model-picker-view", "simple");
    const sliderRail = screen.getByTestId("effort-slider-rail");
    expect(sliderRail).toBeInTheDocument();
    expect(sliderRail).toHaveAttribute("data-effort", "high");
    expect(screen.getByTestId("codex-transmission-stream")).toHaveAttribute(
      "data-tier",
      "high",
    );
    expect(
      screen.queryByTestId("codex-lightning-canvas"),
    ).not.toBeInTheDocument();

    // Clicking max stop activates Max/Ultra state + lightning canvas + thumb bolt + radial particle burst
    fireEvent.click(screen.getByTestId("effort-stop-max"));
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent(
      "极限思考",
    );
    expect(sliderRail).toHaveAttribute("data-effort", "max");
    expect(sliderRail).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByTestId("codex-transmission-stream")).toHaveAttribute(
      "data-tier",
      "max",
    );
    expect(screen.getByTestId("codex-lightning-canvas")).toBeInTheDocument();
    expect(screen.getByTestId("codex-thumb-bolt")).toBeInTheDocument();
    expect(screen.getByTestId("codex-max-burst")).toBeInTheDocument();

    // Keyboard ArrowLeft steps down from max -> high (unmounts lightning, switches stream tier)
    fireEvent.keyDown(sliderRail, { key: "ArrowLeft" });
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent(
      "高思考",
    );
    expect(sliderRail).toHaveAttribute("data-effort", "high");
    expect(
      screen.queryByTestId("codex-lightning-canvas"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("codex-transmission-stream")).toHaveAttribute(
      "data-tier",
      "high",
    );

    // Toggle thinking off -> badge becomes "常规" & stream unmounts; clicking low stop re-enables
    fireEvent.click(screen.getByTestId("thinking-enabled-toggle"));
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent("常规");
    expect(sliderRail).toHaveAttribute("data-effort", "off");
    expect(
      screen.queryByTestId("codex-transmission-stream"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("effort-stop-low"));
    expect(screen.getByTestId("active-effort-badge")).toHaveTextContent(
      "低思考",
    );
    expect(sliderRail).toHaveAttribute("data-effort", "low");
    expect(screen.getByTestId("codex-transmission-stream")).toHaveAttribute(
      "data-tier",
      "low",
    );

    // Click header toggle to morph to advanced model list, select model, and morph back
    fireEvent.click(screen.getByTestId("model-picker-view-toggle"));
    expect(menu).toHaveAttribute("data-model-picker-view", "advanced");

    const claudeProfile = getDefaultModelProfiles().find(
      (p) => p.id === "claude-subscription",
    )!;
    const altModel =
      claudeProfile.availableModels.find((m) => m !== "claude-sonnet-4-5") ??
      claudeProfile.model;
    fireEvent.click(
      screen.getByTestId(`model-option-claude-subscription-${altModel}`),
    );
    expect(screen.getByTestId("model-picker-trigger")).toHaveTextContent(altModel);
    expect(menu).toHaveAttribute("data-model-picker-view", "simple");

    // 4. Optimistic permission mode click updates immediately before IPC resolves
    fireEvent.click(screen.getByTestId("permission-mode-trigger"));
    fireEvent.click(screen.getByTestId("permission-option-auto-edit"));
    expect(screen.getByTestId("permission-mode-trigger")).toHaveTextContent(
      "自动编辑",
    );
    expect(api.cowork.setPermissionMode).toHaveBeenCalledWith({
      sessionId: "cw-demo-1",
      mode: "auto-edit",
    });
    resolvePerm?.();
  });

  it("supports dynamic model fetching with K/M context display and Two-Layer Agent Routing settings", async () => {
    const minimaxProfile: ModelProfile = {
      ...getDefaultModelProfiles().find((p) => p.id === "minimax")!,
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
      claudeAuthenticated: true,
      profiles: [
        ...getDefaultModelProfiles().filter((p) => p.id !== "minimax"),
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

    // Switch to Agent Routing Tab (Layer 1 + Layer 2)
    fireEvent.click(screen.getByTestId("settings-tab-agents"));
    await waitFor(() => expect(screen.getByTestId("agent-routing-tab")).toBeInTheDocument());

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

    // Toggle Layer 2 Role Overrides on
    const layer2Switch = screen.getByLabelText("启用按角色覆写子 Agent 模型");
    fireEvent.click(layer2Switch);
    await waitFor(() => expect(screen.getByTestId("role-overrides-grid")).toBeInTheDocument());
  });

  it("renders Claude-style inline collapsible tree & parallel group for subagent events", async () => {
    const { api, emit } = createMockNavisApi({ claudeAuthenticated: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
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
    const { api } = createMockNavisApi({ claudeAuthenticated: true });
    // Simulate an older Electron preload process missing newly added `models` methods
    const legacyModels = {
      listProfiles: api.models.listProfiles,
      saveProfile: api.models.saveProfile,
      deleteProfile: api.models.deleteProfile,
      testProfile: api.models.testProfile,
      getAuthStatus: api.models.getAuthStatus,
      triggerOfficialLogin: api.models.triggerOfficialLogin,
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
    // Must show actual Models & Subscriptions content (not stuck on skeleton!)
    await waitFor(() =>
      expect(screen.getByTestId("enabled-models-section")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("fetch-models-claude-subscription")).toBeInTheDocument();
  });

  it("hides session_init metadata row (MCP status, harness, model) in cowork timeline", async () => {
    const { api, emit } = createMockNavisApi({ claudeAuthenticated: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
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
        harness: "claude",
        model: "MiniMax-M4",
        mcpStatus: "connected",
      });
    });

    const timeline = screen.getByTestId("cowork-timeline");
    expect(screen.queryByTestId("session-init-row")).not.toBeInTheDocument();
    expect(timeline).not.toHaveTextContent("MCP 已连接");
    expect(timeline).not.toHaveTextContent("Claude");
    expect(timeline).not.toHaveTextContent("MiniMax-M4");
  });

  it("optimistically dismisses approval card and flips timeline tool status awaiting_approval -> running", async () => {
    const { api, emit } = createMockNavisApi({ claudeAuthenticated: true });
    let resolveDecide!: (v: { ok: boolean }) => void;
    api.approval.decide = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((res) => {
          resolveDecide = res;
        }),
    );
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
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

    fireEvent.click(screen.getByText("允许本次"));

    // Optimistic update: card disappears and tool status becomes 执行中 before IPC resolves
    expect(screen.queryByTestId("approval-card-apr-ws-1")).not.toBeInTheDocument();
    expect(timeline).toHaveTextContent("执行中");
    expect(timeline).not.toHaveTextContent("等待审批");

    await act(async () => {
      resolveDecide({ ok: true });
    });
    expect(api.approval.decide).toHaveBeenCalledWith({
      approvalId: "apr-ws-1",
      decision: "allow",
      reason: undefined,
    });
  });

  it("renders TurnStatusGroup auto-collapse, ApprovalCard keyboard shortcuts, MessageActions visibility, and CodeBlock wrap toggle", async () => {
    const { api, emit } = createMockNavisApi({ claudeAuthenticated: true });
    (window as unknown as { navis: NavisPreloadApi }).navis = api;

    render(<App />);
    await waitFor(() =>
      expect(screen.getByTestId("cowork-empty-stage")).toBeInTheDocument(),
    );

    const composer = screen.getByTestId("cowork-composer");
    fireEvent.change(composer, { target: { value: "解释 Kubernetes" } });
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
    await waitFor(() => expect(screen.getByTestId("cowork-timeline")).toBeInTheDocument());

    // 1. TurnStatusGroup: active while thinking/running -> auto-collapses when done -> click toggles open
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
    expect(toggle).toHaveAttribute("data-expanded", "true");
    expect(toggle).toHaveTextContent("正在读取网页");

    // 2. ApprovalCard keyboard shortcuts: `1` allows, `Escape` denies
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
    fireEvent.keyDown(window, { key: "1" });
    await waitFor(() =>
      expect(api.approval.decide).toHaveBeenCalledWith({
        approvalId: "apr-kb-1",
        decision: "allow",
        reason: undefined,
      }),
    );

    act(() => {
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
      "已思考 · 执行了 1 个步骤",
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
});

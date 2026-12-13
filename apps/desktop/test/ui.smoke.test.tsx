// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoworkEvent, NavisPreloadApi } from "@navis/ipc-contract";
import { getDefaultModelProfiles } from "../src/main/authEnvBuilder";
import { App } from "../src/renderer/src/App";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

function createMockNavisApi() {
  let eventListener: ((ev: CoworkEvent) => void) | null = null;
  const decideSpy = vi.fn(async () => ({ ok: true }));
  const answerDialogSpy = vi.fn(async () => ({ ok: true }));

  const mockSession = {
    id: "cw-demo-1",
    title: "Q4 Ops Audit",
    harness: "claude" as const,
    profileId: "claude-subscription",
    model: "claude-sonnet-4-5",
    permissionMode: "ask" as const,
    executionMode: "vm" as const,
    status: "idle" as const,
    pendingApprovals: 0,
    mountCount: 1,
    outputCount: 1,
    workspaceDir: "/tmp/cw-demo-1",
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
        content: "# Audit Report",
        truncated: false,
        previewUrl: "navis-file://cw-demo-1/outputs/audit-report.md",
      })),
      exportOutput: vi.fn(async () => ({ ok: true, exportedPath: "C:\\out\\audit-report.md" })),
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
      listProfiles: vi.fn(async () => getDefaultModelProfiles()),
      saveProfile: vi.fn(async (req) => ({
        ...getDefaultModelProfiles()[0],
        ...req,
        id: req.id ?? "custom-1",
        availableModels: [req.model],
        hasApiKey: true,
        isPreset: false,
      })),
      deleteProfile: vi.fn(async () => ({ ok: true })),
      testProfile: vi.fn(async () => ({
        ok: true,
        latencyMs: 42,
        statusCode: 200,
        message: "OK",
      })),
      getAuthStatus: vi.fn(async () => ({
        claude: {
          installed: true,
          version: "2.1.337 (Claude Code)",
          authenticated: true,
          accountLabel: "dev@navis.local",
          loginCommand: "claude /login",
          note: "Official Claude Code CLI session detected.",
        },
        codex: {
          installed: false,
          authenticated: false,
          loginCommand: "codex login",
          note: "Install OpenAI Codex CLI.",
        },
        opsDaemonConnected: false,
      })),
      triggerOfficialLogin: vi.fn(async () => ({
        started: true,
        command: "claude /login",
        instructions: "Complete login in terminal.",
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
        localExecConsented: false,
        hypervisorAvailable: true,
        hypervisorDetail: "Hyper-V vmcompute RUNNING",
        servicePipePath: "\\\\.\\pipe\\navis-cowork-svc",
        serviceConnected: false,
        serviceDetail: "Standby",
        bundleReady: false,
        bundleDir: "C:\\Users\\demo\\AppData\\Local\\Navis\\vm-bundle",
        bundleDisks: [
          { name: "vmlinux", path: "vmlinux", exists: false, sizeBytes: 0 },
          { name: "rootfs.vhdx", path: "rootfs.vhdx", exists: false, sizeBytes: 0 },
        ],
        vmRunning: false,
        guestConnected: false,
        actionableHint: "Start navis-cowork-svc or confirm Local Execution Mode.",
      })),
      startVM: vi.fn(async () => api.vm.getStatus()),
      stopVM: vi.fn(async () => api.vm.getStatus()),
      getExecutionMode: vi.fn(async () => ({
        mode: "vm" as const,
        localExecConsented: false,
      })),
      setExecutionMode: vi.fn(async () => ({
        ...(await api.vm.getStatus()),
        executionMode: "local" as const,
        localExecConsented: true,
      })),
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
  };
}

afterEach(() => {
  cleanup();
  delete window.navis;
  useAppStore.setState({
    initialized: false,
    activeView: "cowork",
    sessions: [],
    activeSessionId: null,
    activeSession: null,
    pendingApprovals: [],
    pendingDialogs: [],
  });
});

describe("Navis Cowork Desktop UI smoke tests", () => {
  it("renders shell, receives live HITL approval + elicitation events, and navigates across dedicated views", async () => {
    const { api, emit, decideSpy, answerDialogSpy } = createMockNavisApi();
    window.navis = api;

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("What shall we work on together?")).toBeInTheDocument();
    });
    expect(screen.getByText("infra-config")).toBeInTheDocument();
    expect(screen.getByText("audit-report.md")).toBeInTheDocument();
    expect(screen.getByText("Coming Next")).toBeInTheDocument();

    // Emit live HITL approval + elicitation dialog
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
          title: "Approve tool: Bash",
          summary: "Command: kubectl get pods",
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
          title: "Select Export Format",
          prompt: "Choose the deliverable format",
          options: [{ label: "DOCX", value: "docx" }],
          allowCustomText: true,
          multiSelect: false,
          createdAt: "2026-12-13T10:10:01.000Z",
        },
      });
    });

    expect(await screen.findByText("Approve tool: Bash")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Approve Once"));
    await waitFor(() => {
      expect(decideSpy).toHaveBeenCalledWith({
        approvalId: "apr-live-1",
        decision: "allow",
        reason: undefined,
      });
    });

    expect(screen.getByText("Select Export Format")).toBeInTheDocument();
    fireEvent.click(screen.getByText("DOCX"));
    fireEvent.click(screen.getByText("Submit Answer"));
    await waitFor(() => {
      expect(answerDialogSpy).toHaveBeenCalledWith({
        dialogId: "dlg-live-1",
        selectedValues: ["docx"],
        customText: undefined,
      });
    });

    // Navigate to Models & Auth view and confirm 3 tracks render
    fireEvent.click(screen.getByTestId("nav-models"));
    expect(
      await screen.findByText(/Track 1 · Official Subscriptions/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Track 2 · API Keys/)).toBeInTheDocument();
    expect(screen.getByText(/Track 3 · External Proxy Gateways/)).toBeInTheDocument();

    // Navigate to VM Sandbox view and verify LocalExecConsent modal gate
    fireEvent.click(screen.getByTestId("nav-vm"));
    expect(
      await screen.findByText("VM Sandbox & Execution Isolation"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("enable-local-mode-btn"));
    expect(
      await screen.findByText(/Local Execution Safety Confirmation/),
    ).toBeInTheDocument();
    expect(screen.getByTestId("confirm-local-consent-btn")).toBeDisabled();

    // Navigate to Skills & MCP and Schedules
    fireEvent.click(screen.getByTestId("nav-skills-mcp"));
    expect(await screen.findByText("Cowork Skill Packs")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("nav-schedules"));
    expect(
      await screen.findByRole("heading", { name: "Scheduled Cowork Tasks" }),
    ).toBeInTheDocument();
  });
});

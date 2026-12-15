// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { SshHostSummary } from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SshPtyHandlers,
  SshPtyOpenOptions,
  SshZmodemOfferEvent,
} from "../../lib/sshWsClient";
import { useAppStore } from "../../store/useAppStore";
import { resetSshStoreForTests, useSshStore } from "../../store/useSshStore";

const mocks = vi.hoisted(() => {
  class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    buffer = {
      active: {
        length: 1,
        getLine: () => ({ translateToString: () => "exit 1 error" }),
      },
    };
    loadAddon = vi.fn();
    open = vi.fn();
    write = vi.fn();
    writeln = vi.fn();
    clear = vi.fn();
    focus = vi.fn();
    dispose = vi.fn();
    onData = vi.fn(() => ({ dispose: vi.fn() }));
    onResize = vi.fn(() => ({ dispose: vi.fn() }));
  }

  class MockFitAddon {
    fit = vi.fn();
    proposeDimensions = vi.fn(() => ({ cols: 80, rows: 24 }));
  }

  class MockSearchAddon {
    findNext = vi.fn(() => false);
    findPrevious = vi.fn(() => false);
    clearDecorations = vi.fn();
    onDidChangeResults = vi.fn(() => ({ dispose: vi.fn() }));
  }

  class MockWebglAddon {
    onContextLoss = vi.fn(() => ({ dispose: vi.fn() }));
    dispose = vi.fn();
  }

  const openPtyCalls: Array<{
    opts: SshPtyOpenOptions;
    handlers: SshPtyHandlers;
  }> = [];
  let zmodemListener: ((ev: SshZmodemOfferEvent) => void) | null = null;
  const decideZmodem = vi.fn();
  const selectFolder = vi.fn();
  const listTunnels = vi.fn(async () => []);
  const listAuditLogs = vi.fn(async () => []);
  const listQuickCommands = vi.fn(async () => []);
  const listCommandHistory = vi.fn(async () => []);
  const listBookmarks = vi.fn(async () => []);
  const sftpListTransfers = vi.fn(async () => []);

  return {
    MockTerminal,
    MockFitAddon,
    MockSearchAddon,
    MockWebglAddon,
    openPtyCalls,
    decideZmodem,
    selectFolder,
    listTunnels,
    listAuditLogs,
    listQuickCommands,
    listCommandHistory,
    listBookmarks,
    sftpListTransfers,
    setZmodemListener: (fn: ((ev: SshZmodemOfferEvent) => void) | null) => {
      zmodemListener = fn;
    },
    emitZmodemOffer: (ev: SshZmodemOfferEvent) => {
      zmodemListener?.(ev);
    },
  };
});

vi.mock("@xterm/xterm", () => ({ Terminal: mocks.MockTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: mocks.MockFitAddon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: mocks.MockSearchAddon }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: mocks.MockWebglAddon }));

vi.mock("dockview-react", () => ({
  DockviewReact: () => <div data-testid="mock-dockview" />,
  themeDark: {},
  themeLight: {},
}));

vi.mock("../../lib/navisClient", () => ({
  getNavisApi: () => ({
    ssh: {
      listTunnels: mocks.listTunnels,
      listAuditLogs: mocks.listAuditLogs,
      listQuickCommands: mocks.listQuickCommands,
      listCommandHistory: mocks.listCommandHistory,
      listBookmarks: mocks.listBookmarks,
      sftpListTransfers: mocks.sftpListTransfers,
      listHosts: vi.fn(async () => []),
      listGroups: vi.fn(async () => []),
      listConfigSources: vi.fn(async () => []),
      syncActiveContext: vi.fn(async () => ({ ok: true })),
    },
    window: {
      selectFolder: mocks.selectFolder,
      selectFiles: vi.fn(async () => []),
    },
  }),
}));

vi.mock("../../lib/sshWsClient", () => ({
  sshWsClient: {
    openPty: vi.fn((opts: SshPtyOpenOptions, handlers: SshPtyHandlers) => {
      mocks.openPtyCalls.push({ opts, handlers });
      return {
        reqId: `pty-${mocks.openPtyCalls.length}`,
        sendInput: vi.fn(),
        resize: vi.fn(),
        close: vi.fn(),
      };
    }),
    subscribeConnectionState: vi.fn((cb: (s: string) => void) => {
      cb("connected");
      return () => undefined;
    }),
    subscribeBackpressure: vi.fn(() => () => undefined),
    subscribeTransfers: vi.fn(() => ({ unsubscribe: vi.fn() })),
    onHostKeyPrompt: vi.fn(() => () => undefined),
    onAuth2faPrompt: vi.fn(() => () => undefined),
    onZmodemOffer: vi.fn((cb: (ev: SshZmodemOfferEvent) => void) => {
      mocks.setZmodemListener(cb);
      return () => mocks.setZmodemListener(null);
    }),
    decideZmodem: mocks.decideZmodem,
  },
}));

import { TerminalPool } from "../../lib/terminalPool";
import { SshQuickInputBar } from "./SshQuickInputBar";
import { SshTerminalPane, disposeSshTerminalSession } from "./SshTerminalPane";
import { SshTitleBarRight } from "./SshTitleBarControls";
import { SshWorkspace } from "./SshWorkspace";
import { SshZmodemDialog } from "./SshZmodemDialog";

function makeHost(overrides: Partial<SshHostSummary> = {}): SshHostSummary {
  return {
    id: "h-1",
    groupId: null,
    source: "manual",
    title: "api-prod-01",
    host: "10.10.0.5",
    port: 22,
    username: "ops",
    authType: "agent",
    identityId: null,
    externalCred: null,
    hasSecret: false,
    hasPassphrase: false,
    proxyJumpChain: [],
    disableProxy: false,
    forwardAgent: false,
    verifyHostKey: true,
    envTag: "prod",
    favorite: false,
    options: {},
    note: "",
    status: "connected",
    connectCount: 1,
    ...overrides,
  };
}

describe("M3/M4 SSH Workspace Integration", () => {
  beforeEach(() => {
    resetSshStoreForTests();
    vi.clearAllMocks();
    mocks.openPtyCalls.length = 0;
    window.localStorage?.clear();
    useAppStore.setState({ pendingApprovals: [] });
  });

  afterEach(() => {
    disposeSshTerminalSession("tab-ask-1");
    cleanup();
  });

  it("enforces Tab-only autocomplete acceptance and password prompt suppression in SshQuickInputBar", async () => {
    const onExecute = vi.fn();
    const { rerender } = render(
      <SshQuickInputBar
        hostId="h-1"
        open
        onClose={vi.fn()}
        onExecute={onExecute}
      />,
    );

    const input = screen.getByTestId("ssh-quick-input-field");
    fireEvent.change(input, { target: { value: "dock" } });

    expect(
      await screen.findByTestId("ssh-quick-input-suggestions"),
    ).toBeInTheDocument();

    // Pressing Enter MUST submit raw typed text ("dock"), NOT accept suggestion
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onExecute).toHaveBeenCalledWith("dock");

    // Re-type and press Tab -> accepts suggestion into input without executing
    fireEvent.change(input, { target: { value: "dock" } });
    await screen.findByTestId("ssh-quick-input-suggestions");
    fireEvent.keyDown(input, { key: "Tab" });
    expect((input as HTMLInputElement).value).toBe("docker ");
    expect(onExecute).toHaveBeenCalledTimes(1);

    // Password prompt suppresses suggestions immediately
    rerender(
      <SshQuickInputBar
        hostId="h-1"
        open
        passwordPromptActive
        onClose={vi.fn()}
        onExecute={onExecute}
      />,
    );
    expect(screen.getByTestId("ssh-quick-input-pwd-guard")).toBeInTheDocument();
    expect(screen.queryByTestId("ssh-quick-input-suggestions")).toBeNull();
  });

  it("applies Ask-First Shell Integration (zero write until approved) and shows OSC 633 failed command AI 诊断 pill", async () => {
    const pool = new TerminalPool();
    const diagnoseSpy = vi.fn(async () => ({ ok: true, sessionId: "cw-9" }));
    useSshStore.setState({
      initialized: true,
      hosts: [makeHost()],
      sendToCoworkDiagnosis: diagnoseSpy,
    });

    render(
      <SshTerminalPane
        tab={{
          tabId: "tab-ask-1",
          hostId: "h-1",
          title: "api-prod-01",
          agentForwarded: false,
          status: "connecting",
          createdAt: Date.now(),
        }}
        active
        pool={pool}
      />,
    );

    // Initial PTY must open with shellIntegration: "off" (Option A Ask-First zero remote write)
    await waitFor(() => {
      expect(mocks.openPtyCalls).toHaveLength(1);
    });
    expect(mocks.openPtyCalls[0].opts.shellIntegration).toBe("off");
    expect(screen.getByTestId("ssh-shell-int-ask-banner")).toBeInTheDocument();

    // Approving OSC 633 persists preference & reconnects with shellIntegration: "enabled"
    fireEvent.click(screen.getByTestId("ssh-shell-int-enable-btn"));
    await waitFor(() => {
      expect(mocks.openPtyCalls).toHaveLength(2);
    });
    expect(mocks.openPtyCalls[1].opts.shellIntegration).toBe("enabled");
    expect(window.localStorage.getItem("navis.ssh.shellInt.h-1")).toBe("enabled");

    // Emit OSC 633 non-zero command end -> renders AI 诊断 pill
    act(() => {
      mocks.openPtyCalls[1].handlers.onOsc?.({
        kind: "cmd_exec",
        command: "systemctl restart nginx",
      });
      mocks.openPtyCalls[1].handlers.onOsc?.({
        kind: "cmd_end",
        command: "systemctl restart nginx",
        exitCode: 1,
        durationMs: 320,
      });
    });

    expect(screen.getByTestId("ssh-last-cmd-pill")).toHaveTextContent("[1]");
    fireEvent.click(screen.getByTestId("ssh-last-cmd-diagnose-btn"));
    expect(diagnoseSpy).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "h-1" }),
    );
  });

  it("handles ZMODEM offer dialog accept and skip decisions via sshWsClient", async () => {
    mocks.selectFolder.mockResolvedValue("C:\\Downloads");
    render(<SshZmodemDialog />);

    act(() => {
      mocks.emitZmodemOffer({
        offerId: "zm-1",
        reqId: "pty-1",
        fileName: "dump.sql.gz",
        sizeBytes: 4096,
      });
    });

    const acceptBtn = await screen.findByRole("button", { name: "接收文件" });
    expect(screen.getAllByText(/dump\.sql\.gz/).length).toBeGreaterThan(0);
    fireEvent.click(acceptBtn);

    await waitFor(() => {
      expect(mocks.decideZmodem).toHaveBeenCalledWith(
        "zm-1",
        "accept",
        "C:\\Downloads",
      );
    });

    act(() => {
      mocks.emitZmodemOffer({
        offerId: "zm-2",
        reqId: "pty-1",
        fileName: "other.bin",
        sizeBytes: 128,
      });
    });
    fireEvent.click(await screen.findByTestId("ssh-zmodem-skip-btn"));
    expect(mocks.decideZmodem).toHaveBeenCalledWith("zm-2", "skip");
  });

  it("wires Connection Center Tunnels tab, Concurrent Workspace launch, TitleBar approvals popover & Audit panel", async () => {
    const h1 = makeHost({ id: "h-1", title: "api-prod-01" });
    const h2 = makeHost({ id: "h-2", title: "worker-dev-01", envTag: "dev" });
    useSshStore.setState({
      initialized: true,
      workspaceMode: "home",
      hosts: [h1, h2],
      openTabs: [],
    });
    useAppStore.setState({
      pendingApprovals: [
        {
          id: "apr-ssh-1",
          requestId: "req-ssh-1",
          sessionId: "cw-1",
          kind: "mcp_mutating",
          toolName: "ssh_sftp_write_diff",
          title: "Write remote config file",
          summary: "Write /etc/nginx/nginx.conf on api-prod-01",
          riskLevel: "medium",
          createdAt: "2026-12-15T12:00:00Z",
        },
      ],
    });

    render(
      <>
        <SshTitleBarRight />
        <SshWorkspace visible />
      </>,
    );

    // TitleBar shows 待审批 (1) warm-terracotta button & Popover
    const approvalsBtn = screen.getByTestId("ssh-titlebar-approvals-btn");
    expect(approvalsBtn).toHaveTextContent("待审批 (1)");
    fireEvent.click(approvalsBtn);
    expect(await screen.findByText("待审批操作 (1)")).toBeInTheDocument();

    // Clicking 审计 opens SshAuditPanel
    fireEvent.click(screen.getByTestId("ssh-titlebar-audit-btn"));
    expect(await screen.findByTestId("ssh-audit-panel")).toBeInTheDocument();

    // Switch Connection Center to SSH 隧道 tab
    fireEvent.click(screen.getByRole("tab", { name: "SSH 隧道" }));
    expect(await screen.findByTestId("ssh-tunnels-view")).toBeInTheDocument();

    // Switch back to 主机列表, select hosts, and launch Concurrent Workspace
    fireEvent.click(screen.getByRole("tab", { name: "主机列表" }));
    fireEvent.click(screen.getByLabelText("选择主机 api-prod-01"));
    fireEvent.click(screen.getByTestId("ssh-bulk-concurrent-btn"));

    expect(
      await screen.findByTestId("ssh-concurrent-workspace"),
    ).toBeInTheDocument();
  });
});

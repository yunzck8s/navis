// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { SshHostSummary, SshProcessItem } from "@navis/ipc-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSshStoreForTests, useSshStore } from "../../store/useSshStore";

const apiMocks = vi.hoisted(() => ({
  listProcesses: vi.fn(),
  signalProcess: vi.fn(),
}));

vi.mock("../../lib/navisClient", () => ({
  getNavisApi: () => ({
    ssh: {
      listProcesses: apiMocks.listProcesses,
      signalProcess: apiMocks.signalProcess,
    },
  }),
}));

import { SshProcessManagerModal } from "./SshProcessManagerModal";

function makeHost(overrides: Partial<SshHostSummary> = {}): SshHostSummary {
  return {
    id: "h-prod",
    groupId: null,
    source: "manual",
    title: "orders-prod-01",
    host: "10.88.0.12",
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

const PROCESSES: SshProcessItem[] = [
  {
    pid: 1,
    ppid: 0,
    user: "root",
    stat: "Ss",
    cpuPercent: 0.1,
    memPercent: 0.2,
    rssBytes: 12 * 1024 ** 2,
    startTime: "Nov01",
    command: "/sbin/init",
  },
  {
    pid: 4210,
    ppid: 1,
    user: "www-data",
    stat: "R",
    cpuPercent: 86.5,
    memPercent: 18.2,
    rssBytes: 512 * 1024 ** 2,
    startTime: "10:15",
    command: "node /srv/api/server.js",
  },
  {
    pid: 5100,
    ppid: 1,
    user: "redis",
    stat: "Ssl",
    cpuPercent: 4.2,
    memPercent: 6.1,
    rssBytes: 128 * 1024 ** 2,
    startTime: "08:00",
    command: "redis-server *:6379",
  },
];

describe("SshProcessManagerModal", () => {
  beforeEach(() => {
    resetSshStoreForTests();
    vi.clearAllMocks();
    apiMocks.listProcesses.mockResolvedValue(PROCESSES);
    apiMocks.signalProcess.mockResolvedValue({
      hostId: "h-prod",
      pid: 4210,
      signal: "SIGKILL",
      ok: true,
    });
    useSshStore.setState({
      initialized: true,
      hosts: [makeHost()],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("locks PID <= 1 actions permanently and filters processes by query", async () => {
    render(
      <SshProcessManagerModal open hostId="h-prod" onClose={vi.fn()} />,
    );

    expect(await screen.findByTestId("process-row-1")).toBeInTheDocument();
    expect(screen.getByTestId("process-row-4210")).toBeInTheDocument();

    // PID <= 1 TERM and KILL buttons must be strictly disabled
    const termPid1 = screen.getByTestId("process-term-1");
    const killPid1 = screen.getByTestId("process-kill-1");
    expect(termPid1).toBeDisabled();
    expect(killPid1).toBeDisabled();

    fireEvent.click(termPid1);
    fireEvent.click(killPid1);
    expect(apiMocks.signalProcess).not.toHaveBeenCalled();

    // Search filters rows
    fireEvent.change(screen.getByLabelText("搜索进程"), {
      target: { value: "redis" },
    });
    expect(screen.getByTestId("process-row-5100")).toBeInTheDocument();
    expect(screen.queryByTestId("process-row-4210")).toBeNull();
  });

  it("sends SIGTERM via L1 confirm and requires L3 confirmPhrase for SIGKILL on PROD", async () => {
    render(
      <SshProcessManagerModal open hostId="h-prod" onClose={vi.fn()} />,
    );

    await screen.findByTestId("process-row-4210");

    // L1 SIGTERM (no confirmPhrase needed)
    fireEvent.click(screen.getByTestId("process-term-5100"));
    const termConfirmBtn = await screen.findByRole("button", {
      name: "确认发送 SIGTERM",
    });
    expect(termConfirmBtn).toBeEnabled();
    fireEvent.click(termConfirmBtn);

    await waitFor(() => {
      expect(apiMocks.signalProcess).toHaveBeenCalledWith({
        hostId: "h-prod",
        pid: 5100,
        signal: "SIGTERM",
        useSudo: false,
      });
    });

    // L3 SIGKILL on PROD requires typing exact PID as confirmPhrase
    fireEvent.click(screen.getByTestId("process-kill-4210"));
    const killConfirmBtn = await screen.findByRole("button", {
      name: "确认发送 SIGKILL",
    });
    expect(killConfirmBtn).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText("4210"), {
      target: { value: "9999" },
    });
    expect(killConfirmBtn).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText("4210"), {
      target: { value: "4210" },
    });
    expect(killConfirmBtn).toBeEnabled();

    fireEvent.click(screen.getByLabelText("使用 sudo 提权发送信号"));
    fireEvent.click(killConfirmBtn);

    await waitFor(() => {
      expect(apiMocks.signalProcess).toHaveBeenCalledWith({
        hostId: "h-prod",
        pid: 4210,
        signal: "SIGKILL",
        useSudo: true,
      });
    });
  });
});

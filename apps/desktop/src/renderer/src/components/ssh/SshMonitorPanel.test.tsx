// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type {
  SshHostSummary,
  SshMonitorSection,
  SshMonitorSnapshot,
} from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SshMonitorStatusEvent } from "../../lib/sshWsClient";
import { resetSshStoreForTests, useSshStore } from "../../store/useSshStore";

const wsMocks = vi.hoisted(() => {
  const calls: Array<{
    hostId: string;
    sections: SshMonitorSection[];
    unsubscribe: ReturnType<typeof vi.fn>;
    onData?: (snap: SshMonitorSnapshot) => void;
    onStatus?: (ev: SshMonitorStatusEvent) => void;
  }> = [];

  const subscribeMonitor = vi.fn(
    (
      opts: { hostId: string; sections?: SshMonitorSection[] },
      handlers: {
        onData?: (snap: SshMonitorSnapshot) => void;
        onStatus?: (ev: SshMonitorStatusEvent) => void;
      },
    ) => {
      const unsubscribe = vi.fn();
      calls.push({
        hostId: opts.hostId,
        sections: [...(opts.sections ?? [])],
        unsubscribe,
        onData: handlers.onData,
        onStatus: handlers.onStatus,
      });
      return { unsubscribe };
    },
  );
  const resetMonitorBackoff = vi.fn();

  return {
    calls,
    subscribeMonitor,
    resetMonitorBackoff,
    reset: () => {
      calls.length = 0;
      subscribeMonitor.mockClear();
      resetMonitorBackoff.mockClear();
    },
  };
});

vi.mock("../../lib/sshWsClient", () => ({
  sshWsClient: {
    subscribeMonitor: wsMocks.subscribeMonitor,
    resetMonitorBackoff: wsMocks.resetMonitorBackoff,
  },
}));

import { SshMonitorPanel } from "./SshMonitorPanel";

function makeHost(): SshHostSummary {
  return {
    id: "h-mon",
    groupId: null,
    source: "manual",
    title: "db-prod-01",
    host: "10.0.5.5",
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
    connectCount: 2,
  };
}

function makeSnapshot(
  overrides: Partial<SshMonitorSnapshot> = {},
): SshMonitorSnapshot {
  return {
    hostId: "h-mon",
    sampledAt: new Date().toISOString(),
    sampleDurationMs: 42,
    system: {
      hostname: "db-prod-01",
      ipAddresses: ["10.0.5.5"],
      osName: "Ubuntu",
      osVersion: "24.04",
      kernel: "6.8.0",
      uptimeSec: 90000,
      timezone: "UTC",
      loadAvg1: 1.25,
      loadAvg5: 1.1,
      loadAvg15: 0.95,
      cpuCores: 8,
    },
    cpu: {
      usagePercent: 42.5,
      userPercent: 30,
      systemPercent: 12.5,
      perCorePercent: [40, 45, 38, 47],
      topProcesses: [
        {
          pid: 102,
          ppid: 1,
          user: "postgres",
          stat: "S",
          cpuPercent: 28.4,
          memPercent: 25,
          rssBytes: 4 * 1024 ** 3,
          command: "postgres",
        },
      ],
    },
    memory: {
      totalBytes: 16 * 1024 ** 3,
      usedBytes: 8 * 1024 ** 3,
      cachedBytes: 3 * 1024 ** 3,
      freeBytes: 5 * 1024 ** 3,
      availableBytes: 8 * 1024 ** 3,
      usagePercent: 50,
      swapTotalBytes: 4 * 1024 ** 3,
      swapUsedBytes: 1 * 1024 ** 3,
      swapFreeBytes: 3 * 1024 ** 3,
      swapUsagePercent: 25,
      topProcesses: [
        {
          pid: 102,
          ppid: 1,
          user: "postgres",
          stat: "S",
          cpuPercent: 28.4,
          memPercent: 25,
          rssBytes: 4 * 1024 ** 3,
          command: "postgres",
        },
      ],
    },
    network: {
      rxBps: 10240,
      txBps: 5120,
      rxTotalBytes: 1024 ** 3,
      txTotalBytes: 512 * 1024 ** 2,
      interfaces: [
        {
          name: "eth0",
          rxBps: 10240,
          txBps: 5120,
          rxTotalBytes: 1024 ** 3,
          txTotalBytes: 512 * 1024 ** 2,
        },
      ],
    },
    disk: {
      readBps: 4096,
      writeBps: 8192,
      mounts: [
        {
          device: "/dev/nvme0n1p1",
          mountPoint: "/",
          fsType: "ext4",
          totalBytes: 100 * 1024 ** 3,
          usedBytes: 55 * 1024 ** 3,
          availBytes: 45 * 1024 ** 3,
          usagePercent: 55,
        },
      ],
    },
    gpu: {
      supported: false,
      devices: [],
    },
    processes: {
      total: 148,
      running: 2,
      top: [
        {
          pid: 102,
          ppid: 1,
          user: "postgres",
          stat: "S",
          cpuPercent: 28.4,
          memPercent: 25,
          rssBytes: 4 * 1024 ** 3,
          command: "postgres",
        },
      ],
    },
    ...overrides,
  };
}

describe("SshMonitorPanel", () => {
  beforeEach(() => {
    resetSshStoreForTests();
    wsMocks.reset();
    window.localStorage?.clear();
    useSshStore.setState({
      initialized: true,
      hosts: [makeHost()],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders Load Avg and Swap bar, auto-hides empty GPU card, and stops probing hidden sections", async () => {
    render(<SshMonitorPanel hostId="h-mon" />);

    expect(wsMocks.calls).toHaveLength(1);
    expect(wsMocks.calls[0].sections).toEqual([
      "system",
      "cpu",
      "memory",
      "network",
      "disk",
      "gpu",
      "processes",
    ]);

    act(() => {
      wsMocks.calls[0].onData?.(makeSnapshot());
    });

    expect(screen.getByTestId("monitor-load-average")).toHaveTextContent(
      "Load Avg (8 vCPU)",
    );
    expect(screen.getByTestId("monitor-load-average")).toHaveTextContent(
      "1.25 / 1.10 / 0.95",
    );
    expect(screen.getByTestId("monitor-swap-section")).toHaveTextContent("Swap");
    expect(screen.getByTestId("monitor-swap-section")).toHaveTextContent("25%");
    // GPU card hidden automatically when gpu.devices is empty
    expect(screen.queryByTestId("monitor-card-gpu")).toBeNull();

    // Hide "network" card via card picker -> must unsubscribe & resubscribe without "network"
    fireEvent.click(screen.getByTestId("monitor-card-picker-btn"));
    fireEvent.click(await screen.findByLabelText("显示 网络"));

    await waitFor(() => {
      expect(wsMocks.calls).toHaveLength(2);
    });
    expect(wsMocks.calls[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(wsMocks.calls[1].sections).not.toContain("network");
    expect(screen.queryByTestId("monitor-card-network")).toBeNull();
  });

  it("displays paused_backoff banner with reset CTA and surfaces AI 诊断 on high CPU alert", () => {
    const diagnoseSpy = vi.fn(async () => ({ ok: true, sessionId: "cw-1" }));
    useSshStore.setState({ sendToCoworkDiagnosis: diagnoseSpy });

    render(<SshMonitorPanel hostId="h-mon" />);

    act(() => {
      wsMocks.calls[0].onStatus?.({
        hostId: "h-mon",
        state: "paused_backoff",
        throttleMultiplier: 8,
        reason: "连续 5 次采样超时",
      });
      wsMocks.calls[0].onData?.(
        makeSnapshot({
          cpu: {
            usagePercent: 94.2,
            perCorePercent: [95, 93],
            topProcesses: [],
          },
        }),
      );
    });

    expect(screen.getByTestId("monitor-status-backoff")).toHaveTextContent(
      "连续 5 次采样超时",
    );
    fireEvent.click(screen.getByTestId("monitor-reset-backoff-btn"));
    expect(wsMocks.resetMonitorBackoff).toHaveBeenCalledWith("h-mon");

    expect(screen.getByTestId("monitor-alert-bar")).toHaveTextContent(
      "CPU 94.2%",
    );
    fireEvent.click(screen.getByRole("button", { name: "AI 诊断" }));
    expect(diagnoseSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "h-mon",
        triggerSource: "monitor_alert",
      }),
    );
  });

  it("gates subscribeMonitor on visible prop and unsubscribes immediately when hidden", () => {
    const { rerender } = render(<SshMonitorPanel hostId="h-mon" visible={false} />);
    expect(wsMocks.calls).toHaveLength(0);

    rerender(<SshMonitorPanel hostId="h-mon" visible />);
    expect(wsMocks.calls).toHaveLength(1);
    expect(wsMocks.calls[0].unsubscribe).not.toHaveBeenCalled();

    rerender(<SshMonitorPanel hostId="h-mon" visible={false} />);
    expect(wsMocks.calls[0].unsubscribe).toHaveBeenCalledTimes(1);
  });
});

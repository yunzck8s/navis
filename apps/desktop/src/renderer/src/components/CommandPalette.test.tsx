// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../store/useAppStore";
import { useSshStore } from "../store/useSshStore";
import { CommandPalette } from "./CommandPalette";

describe("CommandPalette — @ssh mode & quick connect", () => {
  const listQuickCommandsMock = vi.fn();

  beforeEach(() => {
    listQuickCommandsMock.mockReset().mockResolvedValue([
      {
        id: "qc-1",
        name: "检查 Nginx 配置",
        content: "nginx -t",
        execMode: "fill",
        note: "Nginx 只读语法检查",
        paramHistory: {},
        sortOrder: 0,
      },
    ]);

    (window as unknown as { navis?: unknown }).navis = {
      ssh: {
        listQuickCommands: listQuickCommandsMock,
      },
    };

    useAppStore.setState({
      activeView: "cowork",
      commandPaletteOpen: true,
      searchQuery: "@ssh",
      searchHits: [],
      sessions: [
        {
          id: "sess-1",
          title: "Unrelated Cowork Task",
          harness: "claude",
          profileId: "prof-1",
          model: "claude-sonnet-4-5",
          createdAt: "2026-12-15T00:00:00Z",
          updatedAt: "2026-12-15T00:00:00Z",
          status: "idle",
          permissionMode: "auto",
          executionMode: "local",
          pendingApprovals: 0,
          mountCount: 0,
          outputCount: 0,
        },
      ],
    });

    useSshStore.setState({
      groups: [
        {
          id: "grp-1",
          name: "核心支付集群",
          sortOrder: 0,
        },
      ],
      hosts: [
        {
          id: "host-prod-1",
          title: "payments-gateway-01",
          host: "10.20.1.15",
          port: 2222,
          username: "deploy",
          authType: "private_key",
          hasSecret: true,
          hasPassphrase: false,
          connectCount: 1,
          groupId: "grp-1",
          envTag: "prod",
          source: "manual",
          favorite: true,
          proxyJumpChain: [],
          disableProxy: false,
          forwardAgent: false,
          verifyHostKey: true,
          options: {},
          note: "Nginx ingress edge",
          status: "connected",
        },
      ],
      openTabs: [
        {
          tabId: "tab-1",
          hostId: "host-prod-1",
          title: "payments-gateway-01",
          cwd: "/etc/nginx",
          agentForwarded: false,
          status: "connected",
          createdAt: 1,
        },
      ],
      tunnels: [
        {
          id: "tun-1",
          hostId: "host-prod-1",
          name: "Redis Admin Tunnel",
          direction: "local",
          localAddr: "127.0.0.1",
          localPort: 16379,
          remoteAddr: "127.0.0.1",
          remotePort: 6379,
          autoStart: false,
          autoReconnect: true,
          status: "stopped",
          activeConnections: 0,
        },
      ],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as unknown as { navis?: unknown }).navis;
  });

  it("renders @ssh mode badge, filters hosts/tabs/tunnels/quick commands/actions, and hides Cowork sessions", async () => {
    render(<CommandPalette />);

    expect(screen.getByTestId("command-palette-mode-badge")).toHaveTextContent(
      "@ssh",
    );
    expect(screen.queryByText("Unrelated Cowork Task")).not.toBeInTheDocument();
    expect(screen.getByText("SSH 主机")).toBeInTheDocument();
    expect(screen.getByText("核心支付集群")).toBeInTheDocument();
    expect(screen.getByText("PROD")).toBeInTheDocument();
    expect(screen.getByText("deploy@10.20.1.15:2222")).toBeInTheDocument();
    expect(screen.getByText("Redis Admin Tunnel")).toBeInTheDocument();
    expect(screen.getByText("SSH: 打开连接中心")).toBeInTheDocument();
    expect(screen.getByText("SSH: 刷新 ~/.ssh/config")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("检查 Nginx 配置")).toBeInTheDocument();
    });

    // Filtering by group name / note matches host cleanly
    fireEvent.change(screen.getByLabelText("全局搜索"), {
      target: { value: "@ssh 核心支付" },
    });
    expect(screen.getByText("deploy@10.20.1.15:2222")).toBeInTheDocument();
    expect(screen.queryByText("Redis Admin Tunnel")).not.toBeInTheDocument();
  });

  it("offers one-Enter quick connect when a valid quick-connect expression is typed", () => {
    const quickConnectSpy = vi.fn().mockResolvedValue({ ok: true });
    useSshStore.setState({ quickConnect: quickConnectSpy });
    useAppStore.setState({ searchQuery: "@ssh ssh -p 2222 ops@10.0.8.4" });

    render(<CommandPalette />);

    const quickConnectBtn = screen.getByTestId(
      "command-palette-ssh-quick-connect",
    );
    expect(quickConnectBtn).toHaveTextContent("ops@10.0.8.4:2222");

    const dialog = screen.getByRole("dialog", { name: "命令面板" });
    fireEvent.keyDown(dialog, { key: "Enter" });

    expect(quickConnectSpy).toHaveBeenCalledWith("ssh -p 2222 ops@10.0.8.4");
    expect(useAppStore.getState().activeView).toBe("ssh");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });
});

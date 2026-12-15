// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSshStore } from "../../store/useSshStore";
import { SshTunnelsView } from "./SshTunnelsView";

describe("SshTunnelsView", () => {
  const listTunnels = vi.fn();
  const saveTunnel = vi.fn();
  const deleteTunnel = vi.fn();
  const startTunnel = vi.fn();
  const stopTunnel = vi.fn();

  beforeEach(() => {
    listTunnels.mockReset().mockResolvedValue([
      {
        id: "tun-1",
        hostId: "host-1",
        name: "MySQL Forward",
        direction: "local",
        localAddr: "127.0.0.1",
        localPort: 3307,
        remoteAddr: "127.0.0.1",
        remotePort: 3306,
        autoStart: false,
        autoReconnect: true,
        status: "stopped",
        activeConnections: 0,
      },
    ]);
    saveTunnel.mockReset().mockImplementation(async (input) => ({
      id: input.id ?? "tun-new",
      ...input,
      status: "stopped",
      activeConnections: 0,
    }));
    deleteTunnel.mockReset().mockResolvedValue({ ok: true });
    startTunnel.mockReset().mockImplementation(async ({ tunnelId }) => ({
      id: tunnelId,
      hostId: "host-1",
      name: "MySQL Forward",
      direction: "local",
      localAddr: "127.0.0.1",
      localPort: 3307,
      remoteAddr: "127.0.0.1",
      remotePort: 3306,
      autoStart: false,
      autoReconnect: true,
      status: "active",
      activeConnections: 1,
    }));
    stopTunnel.mockReset().mockImplementation(async ({ tunnelId }) => ({
      id: tunnelId,
      hostId: "host-1",
      name: "MySQL Forward",
      direction: "local",
      localAddr: "127.0.0.1",
      localPort: 3307,
      remoteAddr: "127.0.0.1",
      remotePort: 3306,
      autoStart: false,
      autoReconnect: true,
      status: "stopped",
      activeConnections: 0,
    }));

    (window as unknown as { navis?: unknown }).navis = {
      ssh: { listTunnels, saveTunnel, deleteTunnel, startTunnel, stopTunnel },
    };

    useSshStore.setState({
      hosts: [
        {
          id: "host-1",
          title: "db-bastion",
          host: "10.0.1.5",
          port: 22,
          username: "ops",
          authType: "agent",
          hasSecret: false,
          hasPassphrase: false,
          envTag: "staging",
          source: "manual",
          favorite: false,
          connectCount: 1,
          proxyJumpChain: [],
          disableProxy: false,
          forwardAgent: false,
          verifyHostKey: true,
          options: {},
          note: "",
          status: "connected",
        },
      ],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as unknown as { navis?: unknown }).navis;
  });

  it("loads tunnels, prefills quick templates (SOCKS5 1080), saves, and starts tunnels", async () => {
    render(<SshTunnelsView hostId="host-1" />);

    await waitFor(() => {
      expect(screen.getByTestId("ssh-tunnel-row-tun-1")).toBeInTheDocument();
    });

    // Click SOCKS5 1080 template and save
    fireEvent.click(screen.getByTestId("ssh-tunnel-tpl-socks5"));
    expect(screen.getByTestId("ssh-tunnel-name-input")).toHaveValue(
      "SOCKS5 Proxy (1080)",
    );
    expect(screen.getByTestId("ssh-tunnel-local-port-input")).toHaveValue(1080);

    fireEvent.click(screen.getByRole("button", { name: "保存隧道" }));
    await waitFor(() => {
      expect(saveTunnel).toHaveBeenCalledWith(
        expect.objectContaining({
          hostId: "host-1",
          direction: "dynamic",
          localPort: 1080,
        }),
      );
    });

    // Start existing tunnel
    fireEvent.click(screen.getByTestId("ssh-tunnel-start-tun-1"));
    await waitFor(() => {
      expect(startTunnel).toHaveBeenCalledWith({ tunnelId: "tun-1" });
    });
  });
});

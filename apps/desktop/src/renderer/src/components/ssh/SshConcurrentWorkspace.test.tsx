// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSshStore } from "../../store/useSshStore";
import { SshConcurrentWorkspace } from "./SshConcurrentWorkspace";

describe("SshConcurrentWorkspace — Decision #6 Option A PROD broadcast guardrail", () => {
  const selectFiles = vi.fn();
  const sftpStartUpload = vi.fn();

  beforeEach(() => {
    selectFiles.mockReset().mockResolvedValue(["C:\\temp\\deploy.tar.gz"]);
    sftpStartUpload.mockReset().mockResolvedValue({ id: "job-1" });

    (window as unknown as { navis?: unknown }).navis = {
      window: { selectFiles },
      ssh: { sftpStartUpload },
    };

    useSshStore.setState({
      hosts: [
        {
          id: "host-dev",
          title: "dev-app-01",
          host: "10.0.2.10",
          port: 22,
          username: "dev",
          authType: "agent",
          hasSecret: false,
          hasPassphrase: false,
          envTag: "dev",
          source: "manual",
          favorite: false,
          connectCount: 2,
          proxyJumpChain: [],
          disableProxy: false,
          forwardAgent: false,
          verifyHostKey: true,
          options: {},
          note: "",
          status: "connected",
        },
        {
          id: "host-prod",
          title: "prod-edge-01",
          host: "10.0.1.99",
          port: 22,
          username: "ops",
          authType: "agent",
          hasSecret: false,
          hasPassphrase: false,
          envTag: "prod",
          source: "manual",
          favorite: true,
          connectCount: 10,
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

  it("shows persistent PROD warning banner, requires L3 confirmPhrase before broadcasting, and broadcasts ^C once unlocked", async () => {
    const receivedByHost: Record<string, string[]> = {
      "host-dev": [],
      "host-prod": [],
    };

    render(
      <SshConcurrentWorkspace
        initialHostIds={["host-dev", "host-prod"]}
        renderTerminal={(hostId, { onRegisterSender }) => {
          onRegisterSender((data) => {
            receivedByHost[hostId].push(data);
          });
          return <div data-testid={`mock-term-${hostId}`}>{hostId}</div>;
        }}
      />,
    );

    // Persistent warm-red warning banner is visible when a PROD host is checked
    expect(screen.getByTestId("ssh-concurrent-prod-banner")).toHaveTextContent(
      "prod-edge-01",
    );

    // Single mode sends only to focused pane (host-dev)
    fireEvent.change(screen.getByTestId("ssh-concurrent-composer-input"), {
      target: { value: "uptime" },
    });
    fireEvent.click(screen.getByTestId("ssh-concurrent-send-btn"));
    expect(receivedByHost["host-dev"]).toEqual(["uptime\r"]);
    expect(receivedByHost["host-prod"]).toEqual([]);

    // Switching to broadcast mode opens L3 ConfirmDialog requiring confirmPhrase ("prod-edge-01")
    fireEvent.click(screen.getByRole("tab", { name: "多终端广播" }));
    expect(
      screen.getByText("开启包含 PROD 生产主机的多终端广播"),
    ).toBeInTheDocument();

    const confirmBtn = screen.getByRole("button", { name: "确认开启广播" });
    expect(confirmBtn).toBeDisabled();

    const phraseInput = screen.getByPlaceholderText("prod-edge-01");
    fireEvent.change(phraseInput, { target: { value: "prod-edge-01" } });
    expect(confirmBtn).not.toBeDisabled();
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(screen.getByTestId("ssh-concurrent-prod-banner")).toHaveTextContent(
        "广播中",
      );
    });

    // Now sending command & ^C broadcasts to BOTH panes
    fireEvent.change(screen.getByTestId("ssh-concurrent-composer-input"), {
      target: { value: "df -h" },
    });
    fireEvent.click(screen.getByTestId("ssh-concurrent-send-btn"));
    fireEvent.click(screen.getByTestId("ssh-concurrent-ctrl-c-btn"));

    expect(receivedByHost["host-dev"]).toEqual(["uptime\r", "df -h\r", "\x03"]);
    expect(receivedByHost["host-prod"]).toEqual(["df -h\r", "\x03"]);

    // Batch upload calls sftpStartUpload for every checked host
    fireEvent.click(screen.getByTestId("ssh-concurrent-batch-upload-btn"));
    await waitFor(() => {
      expect(sftpStartUpload).toHaveBeenCalledTimes(2);
    });
  });
});

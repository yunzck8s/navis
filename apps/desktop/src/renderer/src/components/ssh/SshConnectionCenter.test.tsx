// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { SshHostSummary } from "@navis/ipc-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSshStoreForTests, useSshStore } from "../../store/useSshStore";
import { SshConnectionCenter } from "./SshConnectionCenter";

function makeHost(overrides: Partial<SshHostSummary>): SshHostSummary {
  return {
    id: "h-1",
    groupId: null,
    source: "manual",
    title: "dev-app-01",
    host: "10.0.1.10",
    port: 22,
    username: "ubuntu",
    authType: "agent",
    identityId: null,
    externalCred: null,
    hasSecret: false,
    hasPassphrase: false,
    proxyJumpChain: [],
    disableProxy: false,
    forwardAgent: false,
    verifyHostKey: true,
    envTag: "dev",
    favorite: false,
    options: {},
    note: "",
    latencyMs: 18,
    status: "disconnected",
    connectCount: 1,
    ...overrides,
  };
}

describe("SshConnectionCenter & SshHostTable", () => {
  beforeEach(() => {
    resetSshStoreForTests();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders Cowork host table rows, filters by env/search, and invokes quickConnect on Enter", async () => {
    const prodHost = makeHost({
      id: "h-prod",
      title: "billing-prod-01",
      host: "10.20.1.5",
      username: "deploy",
      envTag: "prod",
      source: "ssh_config",
      latencyMs: 32,
      note: "核心账务节点",
    });
    const stagingHost = makeHost({
      id: "h-stg",
      title: "api-staging-02",
      host: "10.30.2.8",
      username: "ops",
      envTag: "staging",
      source: "manual",
      latencyMs: 120,
      note: "预发接口服务",
    });

    const quickConnectSpy = vi.fn(async () => ({
      ok: true as const,
      data: {
        host: prodHost,
        tab: {
          tabId: "t-1",
          hostId: prodHost.id,
          title: prodHost.title,
          agentForwarded: false,
          status: "connecting" as const,
          createdAt: Date.now(),
        },
      },
    }));

    useSshStore.setState({
      initialized: true,
      hosts: [prodHost, stagingHost],
      quickConnect: quickConnectSpy,
    });

    render(<SshConnectionCenter />);

    expect(screen.getByTestId("ssh-host-table")).toBeInTheDocument();
    expect(screen.getByTestId("ssh-host-row-h-prod")).toHaveTextContent(
      "billing-prod-01",
    );
    expect(screen.getByTestId("ssh-host-row-h-prod")).toHaveTextContent("PROD");
    expect(screen.getByTestId("ssh-host-row-h-prod")).toHaveTextContent("32ms");
    expect(screen.getByTestId("ssh-host-row-h-prod")).toHaveTextContent(
      "~/.ssh/config",
    );
    expect(screen.getByTestId("ssh-host-row-h-stg")).toHaveTextContent(
      "api-staging-02",
    );

    // Filter to PROD only
    fireEvent.click(screen.getByRole("button", { name: "PROD" }));
    expect(screen.getByTestId("ssh-host-row-h-prod")).toBeInTheDocument();
    expect(screen.queryByTestId("ssh-host-row-h-stg")).toBeNull();

    // Quick Connect expression -> Enter submits quickConnect
    const input = screen.getByTestId("ssh-quick-connect-input");
    fireEvent.change(input, {
      target: { value: "ssh -p 2222 deploy@10.99.0.1" },
    });
    expect(screen.getByTestId("ssh-quick-connect-submit")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(quickConnectSpy).toHaveBeenCalledWith(
        "ssh -p 2222 deploy@10.99.0.1",
      );
    });
  });

  it("enforces L3 confirmPhrase guard when bulk-deleting a selection containing a PROD host", async () => {
    const prodHost = makeHost({
      id: "h-prod",
      title: "payment-prod-01",
      envTag: "prod",
    });
    const devHost = makeHost({
      id: "h-dev",
      title: "sandbox-dev-01",
      envTag: "dev",
    });

    const deleteBatchSpy = vi.fn(async () => ({
      ok: true,
      data: { deletedCount: 2, failedIds: [] },
    }));

    useSshStore.setState({
      initialized: true,
      hosts: [prodHost, devHost],
      deleteHostsBatch: deleteBatchSpy,
    });

    render(<SshConnectionCenter />);

    // Select both hosts via checkboxes
    fireEvent.click(screen.getByLabelText("选择主机 payment-prod-01"));
    fireEvent.click(screen.getByLabelText("选择主机 sandbox-dev-01"));

    expect(screen.getByTestId("ssh-bulk-action-bar")).toHaveTextContent(
      "含 1 台 PROD 生产主机",
    );

    fireEvent.click(screen.getByTestId("ssh-bulk-delete-btn"));

    const confirmBtn = await screen.findByRole("button", {
      name: "确认删除 (2)",
    });
    expect(confirmBtn).toBeDisabled();

    // Typing wrong phrase keeps confirm disabled
    const phraseInput = screen.getByPlaceholderText("PROD");
    fireEvent.change(phraseInput, { target: { value: "prod" } });
    expect(confirmBtn).toBeDisabled();

    // Typing exact PROD unlocks confirmation and triggers batch delete
    fireEvent.change(phraseInput, { target: { value: "PROD" } });
    expect(confirmBtn).toBeEnabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(deleteBatchSpy).toHaveBeenCalledWith(["h-prod", "h-dev"]);
    });
  });
});

// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSshStore } from "../../store/useSshStore";
import { SshAuditPanel } from "./SshAuditPanel";

describe("SshAuditPanel", () => {
  const listAuditLogs = vi.fn();

  beforeEach(() => {
    listAuditLogs.mockReset().mockResolvedValue([
      {
        id: 1,
        actor: "ui",
        hostId: "host-1",
        hostTitle: "prod-nginx-01",
        toolName: "ssh.sftpWriteFile",
        riskTier: "mutating",
        decision: "allow",
        argsSummary: "path=/etc/nginx/nginx.conf",
        resultSummary: "wrote 4096 bytes",
        durationMs: 42,
        createdAt: "2026-12-15T12:00:00Z",
      },
      {
        id: 2,
        actor: "mcp",
        hostId: "host-1",
        hostTitle: "prod-nginx-01",
        toolName: "ssh_systemd_reload_or_restart",
        riskTier: "destructive",
        decision: "denied",
        argsSummary: "unit=nginx action=restart",
        resultSummary: "",
        errorText: "user rejected HITL approval",
        durationMs: 120,
        createdAt: "2026-12-15T12:01:00Z",
      },
    ]);

    (window as unknown as { navis?: unknown }).navis = {
      ssh: { listAuditLogs },
    };
    useSshStore.setState({ hosts: [] });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as unknown as { navis?: unknown }).navis;
  });

  it("renders portal slide-over, filters by UI / AI MCP actor and search query", async () => {
    const onClose = vi.fn();
    render(<SshAuditPanel open onClose={onClose} hostId="host-1" />);

    await waitFor(() => {
      expect(screen.getByTestId("ssh-audit-entry-1")).toBeInTheDocument();
      expect(screen.getByTestId("ssh-audit-entry-2")).toBeInTheDocument();
    });

    // Filter to AI MCP only
    fireEvent.click(screen.getByRole("tab", { name: "AI MCP" }));
    expect(screen.queryByTestId("ssh-audit-entry-1")).not.toBeInTheDocument();
    expect(screen.getByTestId("ssh-audit-entry-2")).toBeInTheDocument();

    // Switch back to all and search by path
    fireEvent.click(screen.getByRole("tab", { name: "全部" }));
    fireEvent.change(screen.getByTestId("ssh-audit-search-input"), {
      target: { value: "nginx.conf" },
    });
    expect(screen.getByTestId("ssh-audit-entry-1")).toBeInTheDocument();
    expect(screen.queryByTestId("ssh-audit-entry-2")).not.toBeInTheDocument();
  });
});

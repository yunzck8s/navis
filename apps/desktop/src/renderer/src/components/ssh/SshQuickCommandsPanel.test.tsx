// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSshStore } from "../../store/useSshStore";
import { SshQuickCommandsPanel } from "./SshQuickCommandsPanel";

describe("SshQuickCommandsPanel", () => {
  const listQuickCommands = vi.fn();
  const saveQuickCommand = vi.fn();
  const deleteQuickCommand = vi.fn();

  beforeEach(() => {
    listQuickCommands.mockReset().mockResolvedValue([
      {
        id: "qc-1",
        name: "Restart Service",
        content: "systemctl restart ${{service:nginx}} --auth=${{password}}",
        execMode: "exec",
        note: "Parameterized restart",
        paramHistory: { service: ["nginx", "redis"] },
        sortOrder: 0,
      },
      {
        id: "qc-2",
        name: "Nginx Syntax Check",
        content: "nginx -t",
        execMode: "exec",
        note: "Read-only syntax test",
        paramHistory: {},
        sortOrder: 1,
      },
    ]);
    saveQuickCommand.mockReset().mockImplementation(async (input) => ({
      id: input.id ?? "qc-new",
      groupId: input.groupId ?? null,
      name: input.name,
      content: input.content,
      execMode: input.execMode,
      note: input.note ?? "",
      paramHistory: input.paramHistory ?? {},
      sortOrder: input.sortOrder ?? 0,
    }));
    deleteQuickCommand.mockReset().mockResolvedValue({ ok: true });

    (window as unknown as { navis?: unknown }).navis = {
      ssh: { listQuickCommands, saveQuickCommand, deleteQuickCommand },
    };

    useSshStore.setState({ groups: [] });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as unknown as { navis?: unknown }).navis;
  });

  it("masks password in param preview, excludes password from saved paramHistory, and defaults double-click to fill on PROD", async () => {
    const onSend = vi.fn();
    render(<SshQuickCommandsPanel isProdHost onSendCommand={onSend} />);

    await waitFor(() => {
      expect(screen.getByTestId("ssh-qc-item-qc-1")).toBeInTheDocument();
    });

    // Double-click on PROD command without params sends mode="fill" (never silent exec)
    fireEvent.doubleClick(screen.getByTestId("ssh-qc-item-qc-2"));
    expect(onSend).toHaveBeenCalledWith("nginx -t", "fill");

    // Parameterized command opens modal, masks password, and never persists password to paramHistory
    fireEvent.click(screen.getByTestId("ssh-qc-fill-qc-1"));
    await waitFor(() => {
      expect(screen.getByTestId("ssh-qc-param-service")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByTestId("ssh-qc-param-service"), {
      target: { value: "payments-api" },
    });
    fireEvent.change(screen.getByTestId("ssh-qc-param-password"), {
      target: { value: "top-secret-pw" },
    });

    const preview = screen.getByTestId("ssh-qc-param-preview");
    expect(preview).toHaveTextContent("payments-api");
    expect(preview).toHaveTextContent("••••••••");
    expect(preview).not.toHaveTextContent("top-secret-pw");

    fireEvent.click(screen.getByRole("button", { name: "填入终端" }));
    await waitFor(() => {
      expect(saveQuickCommand).toHaveBeenCalledTimes(1);
    });
    const savedArg = saveQuickCommand.mock.calls[0][0];
    expect(savedArg.paramHistory.service[0]).toBe("payments-api");
    expect(savedArg.paramHistory.password).toBeUndefined();
    expect(onSend).toHaveBeenCalledWith(
      "systemctl restart payments-api --auth=top-secret-pw",
      "fill",
    );
  });
});

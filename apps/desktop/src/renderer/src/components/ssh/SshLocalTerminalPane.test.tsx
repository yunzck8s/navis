// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { SshLocalShellEvent, SshLocalShellInfo } from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalPool } from "../../lib/terminalPool";

const mocks = vi.hoisted(() => {
  const termWrites: string[] = [];
  let onDataCb: ((data: string) => void) | null = null;

  class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    buffer = {
      active: {
        length: 1,
        getLine: () => ({ translateToString: () => "PS C:\\> error line" }),
      },
    };
    loadAddon = vi.fn();
    open = vi.fn();
    write = vi.fn((data: string) => termWrites.push(data));
    writeln = vi.fn();
    clear = vi.fn();
    focus = vi.fn();
    dispose = vi.fn();
    onData = vi.fn((cb: (data: string) => void) => {
      onDataCb = cb;
      return { dispose: vi.fn() };
    });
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

  const listLocalShells = vi.fn<() => Promise<SshLocalShellInfo[]>>();
  const openLocalShell = vi.fn();
  const writeLocalShell = vi.fn(async () => ({ ok: true }));
  const closeLocalShell = vi.fn(async () => ({ ok: true }));
  let localEventListener: ((ev: SshLocalShellEvent) => void) | null = null;
  const onLocalShellEvent = vi.fn(
    (cb: (ev: SshLocalShellEvent) => void) => {
      localEventListener = cb;
      return () => {
        localEventListener = null;
      };
    },
  );

  return {
    MockTerminal,
    MockFitAddon,
    MockSearchAddon,
    MockWebglAddon,
    termWrites,
    listLocalShells,
    openLocalShell,
    writeLocalShell,
    closeLocalShell,
    onLocalShellEvent,
    emitTerminalInput: (data: string) => onDataCb?.(data),
    emitLocalEvent: (ev: SshLocalShellEvent) => localEventListener?.(ev),
    reset: () => {
      termWrites.length = 0;
      onDataCb = null;
      localEventListener = null;
    },
  };
});

vi.mock("@xterm/xterm", () => ({ Terminal: mocks.MockTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: mocks.MockFitAddon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: mocks.MockSearchAddon }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: mocks.MockWebglAddon }));

vi.mock("../../lib/navisClient", () => ({
  getNavisApi: () => ({
    ssh: {
      listLocalShells: mocks.listLocalShells,
      openLocalShell: mocks.openLocalShell,
      writeLocalShell: mocks.writeLocalShell,
      closeLocalShell: mocks.closeLocalShell,
      onLocalShellEvent: mocks.onLocalShellEvent,
    },
  }),
}));

import { SshLocalShellPicker } from "./SshLocalShellPicker";
import {
  disposeLocalTerminalSession,
  SshLocalTerminalPane,
} from "./SshLocalTerminalPane";
import { subscribeSshUiEvents } from "./sshUiEvents";

describe("SshLocalTerminalPane & SshLocalShellPicker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reset();
    mocks.listLocalShells.mockResolvedValue([
      {
        id: "powershell",
        label: "PowerShell",
        executable: "powershell.exe",
        kind: "powershell",
        isDefault: true,
      },
      {
        id: "wsl",
        label: "WSL",
        executable: "wsl.exe",
        kind: "wsl",
        isDefault: false,
      },
    ]);
    mocks.openLocalShell.mockResolvedValue({
      sessionId: "loc-sess-1",
      shell: {
        id: "powershell",
        label: "PowerShell",
        executable: "powershell.exe",
        kind: "powershell",
        isDefault: true,
      },
      cwd: "E:\\project\\navis",
    });
  });

  afterEach(() => {
    disposeLocalTerminalSession("local-tab-1");
    cleanup();
  });

  it("opens local shell, streams output/input via base64 EIPC, and closes on dispose", async () => {
    const pool = new TerminalPool();
    render(
      <SshLocalTerminalPane
        tabId="local-tab-1"
        shellId="powershell"
        label="PowerShell"
        active
        pool={pool}
      />,
    );

    await waitFor(() => {
      expect(mocks.openLocalShell).toHaveBeenCalledWith(
        expect.objectContaining({ shellId: "powershell" }),
      );
    });

    expect(
      await screen.findByTestId("local-terminal-cwd-pill"),
    ).toHaveTextContent("E:\\project\\navis");
    expect(pool.activeWebglCount).toBeLessThanOrEqual(1);

    // Incoming base64 stdout -> decoded & written to xterm
    act(() => {
      mocks.emitLocalEvent({
        sessionId: "loc-sess-1",
        kind: "data",
        dataBase64: btoa("hello-local\n"),
      });
    });
    expect(mocks.termWrites).toContain("hello-local\r\n");

    // User terminal input -> normalized & sent via writeLocalShell
    act(() => {
      mocks.emitTerminalInput("whoami\r");
    });
    expect(mocks.writeLocalShell).toHaveBeenCalledWith({
      sessionId: "loc-sess-1",
      dataBase64: btoa("whoami\n"),
    });

    disposeLocalTerminalSession("local-tab-1", pool);
    expect(mocks.closeLocalShell).toHaveBeenCalledWith({
      sessionId: "loc-sess-1",
    });
  });

  it("loads detected shells in SshLocalShellPicker DropdownMenu and emits open_local_terminal", async () => {
    const opened: Array<{ shellId?: string; label?: string }> = [];
    const unsub = subscribeSshUiEvents((ev) => {
      if (ev.type === "open_local_terminal") {
        opened.push({ shellId: ev.shellId, label: ev.label });
      }
    });

    render(<SshLocalShellPicker variant="toolbar" />);
    fireEvent.click(screen.getByTestId("ssh-local-terminal-btn"));

    const wslItem = await screen.findByRole("menuitem", { name: "WSL" });
    fireEvent.click(wslItem);

    expect(opened).toEqual([{ shellId: "wsl", label: "WSL" }]);
    unsub();
  });
});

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

const { MockTerminal, MockFitAddon, MockSearchAddon, MockWebglAddon } =
  vi.hoisted(() => {
    class HoistedMockTerminal {
      options: Record<string, unknown>;
      cols = 80;
      rows = 24;
      lines: string[] = [];
      buffer = {
        active: {
          get length(): number {
            return this._owner.lines.length;
          },
          getLine: (idx: number) => {
            const text = this.lines[idx];
            if (text === undefined) return undefined;
            return { translateToString: () => text };
          },
          _owner: this,
        },
      };
      constructor(opts: Record<string, unknown> = {}) {
        this.options = { ...opts };
      }
      loadAddon() {}
      open() {}
      focus() {}
      dispose() {}
      write(data: Uint8Array | string) {
        const text =
          typeof data === "string" ? data : new TextDecoder().decode(data);
        for (const part of text.split(/\r?\n/)) {
          if (part.length > 0) this.lines.push(part);
        }
      }
      writeln(line: string) {
        this.lines.push(line);
      }
      clear() {
        this.lines = [];
      }
      reset() {
        this.lines = [];
      }
      onData() {
        return { dispose: vi.fn() };
      }
      onResize() {
        return { dispose: vi.fn() };
      }
    }
    class HoistedMockFitAddon {
      fit() {}
      dispose() {}
    }
    class HoistedMockSearchAddon {
      onDidChangeResults() {
        return { dispose: vi.fn() };
      }
      findNext() {
        return false;
      }
      findPrevious() {
        return false;
      }
      clearDecorations() {}
      dispose() {}
    }
    class HoistedMockWebglAddon {
      onContextLoss() {}
      dispose() {}
    }
    return {
      MockTerminal: HoistedMockTerminal,
      MockFitAddon: HoistedMockFitAddon,
      MockSearchAddon: HoistedMockSearchAddon,
      MockWebglAddon: HoistedMockWebglAddon,
    };
  });

vi.mock("@xterm/xterm", () => ({ Terminal: MockTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: MockFitAddon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: MockSearchAddon }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: MockWebglAddon }));

import {
  type SshPtyHandlers,
  type SshPtyOpenOptions,
  sshWsClient,
} from "../../lib/sshWsClient";
import { TerminalPool } from "../../lib/terminalPool";
import {
  resetSshStoreForTests,
  type SshTerminalTab,
  useSshStore,
} from "../../store/useSshStore";
import {
  disposeSshTerminalSession,
  SshTerminalPane,
} from "./SshTerminalPane";

const PROD_HOST: SshHostSummary = {
  id: "h-prod-1",
  groupId: null,
  source: "manual",
  title: "prod-web-01",
  host: "10.10.0.5",
  port: 22,
  username: "deploy",
  authType: "agent",
  identityId: null,
  externalCred: null,
  hasSecret: false,
  hasPassphrase: false,
  proxyJumpChain: [],
  disableProxy: false,
  forwardAgent: true,
  verifyHostKey: true,
  envTag: "prod",
  favorite: false,
  options: { termType: "xterm-256color" },
  note: "",
  status: "connected",
  connectCount: 3,
};

describe("SshTerminalPane", () => {
  let pool: TerminalPool;

  beforeEach(() => {
    resetSshStoreForTests();
    pool = new TerminalPool({
      createWebglAddon: () => ({
        onContextLoss: () => undefined,
        dispose: () => undefined,
      }),
    });
  });

  afterEach(() => {
    cleanup();
    pool.dispose();
    vi.restoreAllMocks();
  });

  it("wires sshWsClient PTY lifecycle, PROD/CWD/Agent badges, scrollback preservation on reconnect, and AI 诊断", async () => {
    const ptyCalls: Array<{
      opts: SshPtyOpenOptions;
      handlers: SshPtyHandlers;
      close: ReturnType<typeof vi.fn>;
    }> = [];

    vi.spyOn(sshWsClient, "subscribeConnectionState").mockImplementation(
      () => () => undefined,
    );
    vi.spyOn(sshWsClient, "openPty").mockImplementation((opts, handlers) => {
      const close = vi.fn();
      ptyCalls.push({ opts, handlers, close });
      return {
        reqId: `req-${ptyCalls.length}`,
        sendInput: vi.fn(),
        resize: vi.fn(),
        close,
      };
    });

    const diagSpy = vi.fn(async () => ({ ok: true, sessionId: "cw-diag-1" }));

    const initialTab: SshTerminalTab = {
      tabId: "ssh-tab-1",
      hostId: PROD_HOST.id,
      title: PROD_HOST.title,
      agentForwarded: false,
      status: "connecting",
      createdAt: Date.now(),
    };

    useSshStore.setState({
      initialized: true,
      hosts: [PROD_HOST],
      openTabs: [initialTab],
      activeTabId: initialTab.tabId,
      sendToCoworkDiagnosis: diagSpy,
    });

    function Harness({ active }: { active: boolean }) {
      const tab = useSshStore(
        (s) => s.openTabs.find((t) => t.tabId === "ssh-tab-1")!,
      );
      return <SshTerminalPane tab={tab} active={active} pool={pool} />;
    }

    const { rerender } = render(<Harness active />);

    expect(ptyCalls).toHaveLength(1);
    expect(ptyCalls[0].opts.hostId).toBe("h-prod-1");
    expect(screen.getByTestId("ssh-terminal-env-badge")).toHaveTextContent(
      "PROD",
    );
    expect(screen.getByTestId("terminal-status-pill")).toHaveTextContent(
      "连接中",
    );
    expect(pool.activeWebglCount).toBe(1);

    // Emit pty.opened with agentForwarded=true, output bytes, and OSC CWD
    act(() => {
      ptyCalls[0].handlers.onOpened?.({
        sessionId: "sess-1",
        hostId: PROD_HOST.id,
        agentForwarded: true,
        shellIntegrationActive: true,
      });
      ptyCalls[0].handlers.onOut(btoa("nginx: [emerg] bind() to 0.0.0.0:80 failed\n"));
      ptyCalls[0].handlers.onOsc?.({ kind: "cwd", cwd: "/var/log/nginx" });
    });

    expect(screen.getByTestId("terminal-status-pill")).toHaveTextContent(
      "已连接",
    );
    expect(screen.getByTestId("ssh-terminal-agent-pill")).toHaveTextContent(
      "Agent 转发",
    );
    expect(screen.getByTestId("ssh-terminal-cwd-pill")).toHaveTextContent(
      "/var/log/nginx",
    );

    // Regression: OSC CWD update MUST NOT tear down PTY or kill WebGL context!
    expect(ptyCalls).toHaveLength(1);
    expect(ptyCalls[0].close).not.toHaveBeenCalled();
    expect(pool.activeWebglCount).toBe(1);

    // Click 重连 -> preserves existing scrollback buffer and opens new PTY
    fireEvent.click(screen.getByRole("button", { name: "重连" }));
    expect(ptyCalls).toHaveLength(2);
    expect(ptyCalls[0].close).toHaveBeenCalledTimes(1);

    // Click AI 诊断 -> captures terminal buffer snippet including pre-reconnect scrollback
    fireEvent.click(screen.getByRole("button", { name: "AI 诊断" }));
    await waitFor(() => {
      expect(diagSpy).toHaveBeenCalledTimes(1);
    });
    expect(diagSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "h-prod-1",
        currentCwd: "/var/log/nginx",
        terminalSnippet: expect.stringContaining(
          "nginx: [emerg] bind() to 0.0.0.0:80 failed",
        ),
      }),
    );

    // Hiding pane immediately deactivates WebGL while keeping terminal pooled
    rerender(<Harness active={false} />);
    expect(pool.activeWebglCount).toBe(0);
    expect(pool.size).toBe(1);

    disposeSshTerminalSession("ssh-tab-1", pool);
    expect(pool.size).toBe(0);
  });
});

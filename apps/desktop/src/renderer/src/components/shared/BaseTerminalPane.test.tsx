// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

interface MockSearchResultEvent {
  resultIndex: number;
  resultCount: number;
}

const { MockTerminal, MockFitAddon, MockSearchAddon, MockWebglAddon } =
  vi.hoisted(() => {
    class HoistedMockTerminal {
      options: Record<string, unknown>;
      addons: unknown[] = [];
      cols = 80;
      rows = 24;
      lines: string[] = [];
      private dataListeners = new Set<(data: string) => void>();
      private resizeListeners = new Set<
        (ev: { cols: number; rows: number }) => void
      >();
      focused = false;
      clearCount = 0;
      resetCount = 0;
      modes = { bracketedPasteMode: false };

      buffer = {
        active: {
          get length(): number {
            return this._owner.lines.length;
          },
          getLine: (idx: number) => {
            const text = this.lines[idx];
            if (text === undefined) return undefined;
            return {
              translateToString: (_trimRight?: boolean) => text,
            };
          },
          _owner: this,
        },
      };

      constructor(opts: Record<string, unknown> = {}) {
        this.options = { ...opts };
      }

      loadAddon(addon: unknown) {
        this.addons.push(addon);
      }

      open(_host: HTMLElement) {}

      focus() {
        this.focused = true;
      }

      dispose() {
        this.dataListeners.clear();
        this.resizeListeners.clear();
      }

      write(data: Uint8Array | string) {
        const str =
          typeof data === "string" ? data : new TextDecoder().decode(data);
        const parts = str.split(/\r?\n/);
        for (const part of parts) {
          if (part.length > 0 || parts.length === 1) {
            this.lines.push(part);
          }
        }
      }

      writeln(line: string) {
        this.lines.push(line);
      }

      clear() {
        this.clearCount += 1;
        this.lines = [];
      }

      reset() {
        this.resetCount += 1;
        this.lines = [];
      }

      onData(cb: (data: string) => void) {
        this.dataListeners.add(cb);
        return { dispose: () => this.dataListeners.delete(cb) };
      }

      onResize(cb: (ev: { cols: number; rows: number }) => void) {
        this.resizeListeners.add(cb);
        return { dispose: () => this.resizeListeners.delete(cb) };
      }
    }

    class HoistedMockFitAddon {
      fit() {}
      dispose() {}
    }

    class HoistedMockSearchAddon {
      private listeners = new Set<(ev: MockSearchResultEvent) => void>();
      lastFindNext: { term: string; opts?: Record<string, unknown> } | null =
        null;
      lastFindPrev: { term: string; opts?: Record<string, unknown> } | null =
        null;
      clearedCount = 0;

      onDidChangeResults(cb: (ev: MockSearchResultEvent) => void) {
        this.listeners.add(cb);
        return { dispose: () => this.listeners.delete(cb) };
      }

      emitResults(ev: MockSearchResultEvent) {
        for (const cb of this.listeners) cb(ev);
      }

      findNext(term: string, opts?: Record<string, unknown>) {
        this.lastFindNext = { term, opts };
        return true;
      }

      findPrevious(term: string, opts?: Record<string, unknown>) {
        this.lastFindPrev = { term, opts };
        return true;
      }

      clearDecorations() {
        this.clearedCount += 1;
      }

      dispose() {
        this.listeners.clear();
      }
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

type MockTerminalInstance = InstanceType<typeof MockTerminal>;
type MockSearchAddonInstance = InstanceType<typeof MockSearchAddon>;

vi.mock("@xterm/xterm", () => ({ Terminal: MockTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: MockFitAddon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: MockSearchAddon }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: MockWebglAddon }));

import {
  CLUSTER_ACCENT_PALETTE,
  clusterTintBg,
  clusterTintBorder,
  getClusterEnvTag,
  isProdCluster,
  resolveClusterAccent,
} from "../../lib/k8sTheme";
import {
  getEnvTag,
  isProdEnv,
  OPS_ACCENT_PALETTE,
  OPS_ENV_OPTIONS,
  opsTintBg,
  opsTintBorder,
  PROD_ACCENT_HEX,
  resolveOpsAccent,
} from "../../lib/opsTheme";
import { TerminalPool, type WebglAddonLike } from "../../lib/terminalPool";
import {
  BaseTerminalPane,
  type TerminalTransport,
  type TerminalTransportCallbacks,
} from "./BaseTerminalPane";

interface TrackedWebglAddon extends WebglAddonLike {
  disposed: boolean;
  triggerContextLoss: () => void;
}

interface MockConnectionRecord {
  cols: number;
  rows: number;
  forceReconnect: boolean;
  callbacks: TerminalTransportCallbacks;
  sendInput: ReturnType<typeof vi.fn<(data: string) => void>>;
  resize: ReturnType<typeof vi.fn<(cols: number, rows: number) => void>>;
  detach: ReturnType<typeof vi.fn<() => void>>;
  close: ReturnType<typeof vi.fn<() => void>>;
}

function createMockTransport() {
  const connections: MockConnectionRecord[] = [];
  const transport: TerminalTransport = {
    connect: ({ cols, rows, forceReconnect, callbacks }) => {
      const record: MockConnectionRecord = {
        cols,
        rows,
        forceReconnect,
        callbacks,
        sendInput: vi.fn<(data: string) => void>(),
        resize: vi.fn<(cols: number, rows: number) => void>(),
        detach: vi.fn<() => void>(),
        close: vi.fn<() => void>(),
      };
      connections.push(record);
      return {
        sendInput: record.sendInput,
        resize: record.resize,
        detach: record.detach,
        close: record.close,
      };
    },
  };
  return { transport, connections };
}

function createTrackedPool() {
  const createdAddons: TrackedWebglAddon[] = [];
  const pool = new TerminalPool({
    createWebglAddon: () => {
      let contextLossCb: (() => void) | null = null;
      const addon: TrackedWebglAddon = {
        disposed: false,
        onContextLoss: (cb) => {
          contextLossCb = cb;
        },
        dispose: () => {
          addon.disposed = true;
        },
        triggerContextLoss: () => {
          contextLossCb?.();
        },
      };
      createdAddons.push(addon);
      return addon;
    },
  });
  return { pool, createdAddons };
}

describe("BaseTerminalPane", () => {
  const pools: TerminalPool[] = [];

  afterEach(() => {
    cleanup();
    for (const p of pools) {
      p.dispose();
    }
    pools.length = 0;
  });

  it("maintains strict <= 1 active WebGL context across 20 mixed K8s + SSH tabs and falls back safely on context loss", () => {
    const { pool, createdAddons } = createTrackedPool();
    pools.push(pool);

    const tabs = Array.from({ length: 20 }, (_, i) => ({
      id: i % 2 === 0 ? `k8s-tab-${i}` : `ssh-tab-${i}`,
      title: i % 2 === 0 ? `Exec · prod/api-${i}` : `root@prod-host-${i}`,
      transport: createMockTransport().transport,
    }));

    function MixedWorkbench({ activeId }: { activeId: string | null }) {
      return (
        <div>
          {tabs.map((tab) => (
            <BaseTerminalPane
              key={tab.id}
              terminalId={tab.id}
              title={tab.title}
              active={activeId === tab.id}
              pool={pool}
              transport={tab.transport}
            />
          ))}
        </div>
      );
    }

    const { rerender } = render(<MixedWorkbench activeId={tabs[0].id} />);
    expect(pool.size).toBe(20);
    expect(pool.activeWebglCount).toBe(1);
    expect(createdAddons.filter((a) => !a.disposed)).toHaveLength(1);

    // Cycle through all 20 mixed tabs
    for (const tab of tabs) {
      rerender(<MixedWorkbench activeId={tab.id} />);
      expect(pool.activeId).toBe(tab.id);
      expect(pool.activeWebglCount).toBeLessThanOrEqual(1);
      expect(pool.activeWebglCount).toBe(1);
      expect(createdAddons.filter((a) => !a.disposed)).toHaveLength(1);
    }

    // Trigger WebGL context loss -> safe fallback without losing pooled sessions
    const liveAddon = createdAddons.find((a) => !a.disposed);
    expect(liveAddon).toBeDefined();
    act(() => {
      liveAddon?.triggerContextLoss();
    });
    expect(pool.contextLosses).toBe(1);
    expect(pool.activeWebglCount).toBe(0);
    expect(pool.size).toBe(20);

    // Hiding all tabs deactivates WebGL completely
    rerender(<MixedWorkbench activeId={null} />);
    expect(pool.activeWebglCount).toBe(0);
    expect(pool.activeId).toBeNull();
  });

  it("preserves scrollback buffer on reconnect by default and clears when preserveBufferOnReconnect is false", () => {
    const { pool } = createTrackedPool();
    pools.push(pool);
    const { transport, connections } = createMockTransport();

    const { unmount } = render(
      <BaseTerminalPane
        terminalId="ssh-scrollback-1"
        title="ops@web-01"
        active
        pool={pool}
        transport={transport}
        preserveBufferOnReconnect
      />,
    );

    act(() => {
      connections[0].callbacks.onData("first-line\nsecond-line");
    });

    const term = pool.get("ssh-scrollback-1")
      ?.term as unknown as MockTerminalInstance;
    expect(term.lines).toContain("first-line");
    expect(term.lines).toContain("second-line");

    fireEvent.click(screen.getByRole("button", { name: "重连" }));
    expect(connections).toHaveLength(2);
    expect(connections[1].forceReconnect).toBe(true);
    expect(term.clearCount).toBe(0);
    expect(term.resetCount).toBe(0);
    expect(term.lines).toContain("first-line");
    expect(term.lines).toContain("second-line");
    expect(
      term.lines.some((line) => line.includes("正在重新连接终端会话")),
    ).toBe(true);

    unmount();

    // Now verify preserveBufferOnReconnect={false} clears buffer on reconnect
    const { transport: t2, connections: c2 } = createMockTransport();
    render(
      <BaseTerminalPane
        terminalId="ssh-reset-1"
        title="ops@web-02"
        active
        pool={pool}
        transport={t2}
        preserveBufferOnReconnect={false}
      />,
    );

    act(() => {
      c2[0].callbacks.onData("ephemeral-line");
    });
    const term2 = pool.get("ssh-reset-1")
      ?.term as unknown as MockTerminalInstance;
    expect(term2.lines).toContain("ephemeral-line");

    fireEvent.click(screen.getByRole("button", { name: "重连" }));
    expect(term2.resetCount).toBe(1);
    expect(term2.lines).not.toContain("ephemeral-line");
  });

  it("toggles inline Ctrl/Cmd+F search bar with regex/case toggles, match count, and Escape dismissal", () => {
    const { pool } = createTrackedPool();
    pools.push(pool);
    const { transport } = createMockTransport();

    render(
      <BaseTerminalPane
        terminalId="term-search-1"
        title="ops@db-01"
        active
        pool={pool}
        transport={transport}
        testId="pane-search"
      />,
    );

    expect(screen.queryByTestId("terminal-search-bar")).toBeNull();

    // Open via Ctrl+F
    fireEvent.keyDown(screen.getByTestId("pane-search"), {
      key: "f",
      ctrlKey: true,
    });
    expect(screen.getByTestId("terminal-search-bar")).toBeInTheDocument();

    const searchAddon = pool.get("term-search-1")
      ?.search as unknown as MockSearchAddonInstance;

    const input = screen.getByLabelText("搜索终端输出");
    fireEvent.change(input, { target: { value: "ERROR" } });
    expect(searchAddon.lastFindNext).toEqual({
      term: "ERROR",
      opts: { regex: false, caseSensitive: false, incremental: true },
    });

    // Toggle regex & case-sensitive
    fireEvent.click(screen.getByLabelText("正则表达式"));
    fireEvent.click(screen.getByLabelText("区分大小写"));
    expect(searchAddon.lastFindNext).toEqual({
      term: "ERROR",
      opts: { regex: true, caseSensitive: true, incremental: true },
    });

    // Emit match results and verify counter
    act(() => {
      searchAddon.emitResults({ resultIndex: 1, resultCount: 5 });
    });
    expect(screen.getByTestId("terminal-search-count")).toHaveTextContent("2/5");

    // Navigate prev / next
    fireEvent.click(screen.getByLabelText("上一个匹配"));
    expect(searchAddon.lastFindPrev?.term).toBe("ERROR");
    fireEvent.click(screen.getByLabelText("下一个匹配"));
    expect(searchAddon.lastFindNext?.term).toBe("ERROR");

    // Close via Escape
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("terminal-search-bar")).toBeNull();
    expect(searchAddon.clearedCount).toBeGreaterThan(0);
  });

  it("captures the last 50 non-empty active buffer lines when clicking AI 诊断", async () => {
    const { pool } = createTrackedPool();
    pools.push(pool);
    const { transport, connections } = createMockTransport();
    const onDiagnose = vi.fn();

    render(
      <BaseTerminalPane
        terminalId="ssh-diag-1"
        title="root@prod-api-01"
        active
        pool={pool}
        transport={transport}
        onDiagnose={onDiagnose}
        showDiagnoseButton="auto"
      />,
    );

    const term = pool.get("ssh-diag-1")
      ?.term as unknown as MockTerminalInstance;
    for (let i = 1; i <= 65; i += 1) {
      term.writeln(`output-line-${i}`);
    }
    // Add trailing empty viewport lines to verify they are skipped
    term.writeln("   ");
    term.writeln("");

    expect(screen.queryByRole("button", { name: "AI 诊断" })).toBeNull();

    // Non-zero exit surfaces AI 诊断 button
    act(() => {
      connections[0].callbacks.onExit?.(1, "command failed", { silent: true });
    });
    const diagBtn = screen.getByRole("button", { name: "AI 诊断" });
    fireEvent.click(diagBtn);

    await waitFor(() => {
      expect(onDiagnose).toHaveBeenCalledTimes(1);
    });

    const payload = onDiagnose.mock.calls[0][0];
    const capturedLines = payload.snippet.split("\n");
    expect(capturedLines).toHaveLength(50);
    expect(capturedLines[0]).toBe("output-line-16");
    expect(capturedLines[49]).toBe("output-line-65");
    expect(payload.exitCode).toBe(1);
    expect(payload.status).toBe("disconnected");
  });

  it("supports all 5 status pill states, toolbar slots, font size 10-20px stepper, and multi-line paste safety guard", async () => {
    const { pool } = createTrackedPool();
    pools.push(pool);
    const { transport, connections } = createMockTransport();
    const onConfirmMultiLinePaste = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    render(
      <BaseTerminalPane
        terminalId="ssh-guard-1"
        title="ops@prod-01"
        active
        pool={pool}
        transport={transport}
        accentColor={resolveOpsAccent({ title: "ops@prod-01", envTag: "prod" })}
        toolbarLeft={<span data-testid="left-slot">PROD</span>}
        toolbarRight={<span data-testid="right-slot">/var/log</span>}
        onConfirmMultiLinePaste={onConfirmMultiLinePaste}
      />,
    );

    expect(screen.getByTestId("left-slot")).toHaveTextContent("PROD");
    expect(screen.getByTestId("right-slot")).toHaveTextContent("/var/log");

    // Status pill transitions across all 5 states
    const pill = screen.getByTestId("terminal-status-pill");
    expect(pill).toHaveTextContent("连接中");

    act(() => connections[0].callbacks.onStatus?.("connected"));
    expect(pill).toHaveTextContent("已连接");

    act(() => connections[0].callbacks.onStatus?.("reconnecting"));
    expect(pill).toHaveTextContent("重连中");

    act(() => connections[0].callbacks.onError?.("handshake failed", "AUTH_FAILED"));
    expect(pill).toHaveTextContent("连接异常");

    act(() => connections[0].callbacks.onStatus?.("disconnected"));
    expect(pill).toHaveTextContent("已断开");

    // Font size stepper (10-20px)
    const decBtn = screen.getByLabelText("减小字号");
    const incBtn = screen.getByLabelText("增大字号");
    fireEvent.click(decBtn);
    fireEvent.click(decBtn);
    expect(screen.getByText("10px")).toBeInTheDocument();
    expect(decBtn).toBeDisabled();
    for (let i = 0; i < 12; i += 1) {
      fireEvent.click(incBtn);
    }
    expect(screen.getByText("20px")).toBeInTheDocument();
    expect(incBtn).toBeDisabled();

    // Re-connect so session is active for paste guard check
    fireEvent.click(screen.getByRole("button", { name: "重连" }));
    act(() => connections[1].callbacks.onStatus?.("connected"));

    const hostMount = screen.getByTestId("terminal-host-mount");

    // Single-line paste is NOT intercepted
    const singlePaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(singlePaste, "clipboardData", {
      value: { getData: () => "ls -la" },
    });
    hostMount.dispatchEvent(singlePaste);
    expect(onConfirmMultiLinePaste).not.toHaveBeenCalled();
    expect(singlePaste.defaultPrevented).toBe(false);

    // Multi-line paste #1 -> rejected
    const multiPasteReject = new Event("paste", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(multiPasteReject, "clipboardData", {
      value: { getData: () => "echo one\necho two\n" },
    });
    hostMount.dispatchEvent(multiPasteReject);
    expect(multiPasteReject.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(onConfirmMultiLinePaste).toHaveBeenCalledWith(
        "echo one\necho two\n",
        { lineCount: 3 },
      );
    });
    expect(connections[1].sendInput).not.toHaveBeenCalled();

    // Multi-line paste #2 -> approved
    const multiPasteApprove = new Event("paste", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(multiPasteApprove, "clipboardData", {
      value: { getData: () => "cd /tmp\nls" },
    });
    hostMount.dispatchEvent(multiPasteApprove);
    await waitFor(() => {
      expect(connections[1].sendInput).toHaveBeenCalledWith("cd /tmp\nls");
    });
  });

  it("opens built-in Cowork ConfirmDialog when pasteSafetyGuard is enabled without a custom callback", async () => {
    const { pool } = createTrackedPool();
    pools.push(pool);
    const { transport, connections } = createMockTransport();

    render(
      <BaseTerminalPane
        terminalId="ssh-paste-dialog-1"
        title="ops@prod-02"
        active
        pool={pool}
        transport={transport}
        pasteSafetyGuard
      />,
    );

    act(() => connections[0].callbacks.onStatus?.("connected"));
    const hostMount = screen.getByTestId("terminal-host-mount");

    const multiPaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(multiPaste, "clipboardData", {
      value: { getData: () => "systemctl stop nginx\nrm -rf /tmp/cache" },
    });
    act(() => {
      hostMount.dispatchEvent(multiPaste);
    });

    expect(multiPaste.defaultPrevented).toBe(true);
    expect(await screen.findByText("确认粘贴多行文本")).toBeInTheDocument();
    expect(connections[0].sendInput).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "确认粘贴" }));
    await waitFor(() => {
      expect(connections[0].sendInput).toHaveBeenCalledWith(
        "systemctl stop nginx\nrm -rf /tmp/cache",
      );
    });
  });
});

describe("opsTheme & k8sTheme compatibility", () => {
  it("exports the 8 desaturated mineral accents, PROD_ACCENT_HEX, env helpers, and preserves K8s aliases", () => {
    expect(OPS_ACCENT_PALETTE).toHaveLength(8);
    expect(CLUSTER_ACCENT_PALETTE).toBe(OPS_ACCENT_PALETTE);
    expect(PROD_ACCENT_HEX).toBe("#C85C56");
    expect(OPS_ENV_OPTIONS.map((o) => o.value)).toEqual([
      "",
      "prod",
      "staging",
      "dev",
    ]);

    expect(isProdEnv({ title: "web-01", envTag: "prod" })).toBe(true);
    expect(isProdEnv({ host: "db-prod-01.internal" })).toBe(true);
    expect(isProdCluster({ name: "eks-prod-us" })).toBe(true);

    expect(getEnvTag({ title: "api", envTag: "staging" })).toEqual({
      label: "STAGING",
      tone: "warning",
    });
    expect(getClusterEnvTag({ name: "local-dev" })).toEqual({
      label: "DEV",
      tone: "neutral",
    });

    expect(resolveOpsAccent({ title: "billing-prod" })).toBe(PROD_ACCENT_HEX);
    expect(
      resolveClusterAccent({ id: "c1", name: "cluster-a", colorAccent: "#4B9B7E" }),
    ).toBe("#4B9B7E");
    expect(opsTintBg("#5B82C4", 12)).toBe(clusterTintBg("#5B82C4", 12));
    expect(opsTintBorder("#5B82C4", 32)).toBe(clusterTintBorder("#5B82C4", 32));
  });
});

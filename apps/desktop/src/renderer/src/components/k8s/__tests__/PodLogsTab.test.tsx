// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type K8sLogsHandlers, type K8sLogsSubscribeOptions, k8sWsClient } from "../../../lib/k8sWsClient";
import { useToastStore } from "../../../store/useToastStore";
import { PodLogsTab, parseAnsiSegments } from "../PodLogsTab";

describe("PodLogsTab", () => {
  let origNavis: unknown;
  let origGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect;
  let origResizeObserver: typeof globalThis.ResizeObserver;
  let capturedSubs: Array<{
    options: K8sLogsSubscribeOptions;
    handlers: K8sLogsHandlers;
    unsubscribe: ReturnType<typeof vi.fn>;
  }>;

  beforeEach(() => {
    capturedSubs = [];
    useToastStore.getState().clear();
    origNavis = (window as unknown as { navis?: unknown }).navis;
    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource: vi.fn().mockResolvedValue(null),
      },
    };

    origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    origResizeObserver = globalThis.ResizeObserver;

    HTMLElement.prototype.getBoundingClientRect = function () {
      return {
        width: 1000,
        height: 400,
        top: 0,
        left: 0,
        bottom: 400,
        right: 1000,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    };

    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      value: 400,
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      value: 400,
    });

    globalThis.ResizeObserver = class MockResizeObserver {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        this.cb(
          [
            {
              target,
              contentRect: {
                width: 1000,
                height: 400,
                top: 0,
                left: 0,
                bottom: 400,
                right: 1000,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              } as DOMRectReadOnly,
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ],
          this,
        );
      }
      unobserve() {}
      disconnect() {}
    };

    vi.spyOn(k8sWsClient, "subscribeLogs").mockImplementation((options, handlers) => {
      const unsubscribe = vi.fn();
      capturedSubs.push({ options, handlers, unsubscribe });
      return { reqId: `logs-${capturedSubs.length}`, unsubscribe };
    });
  });

  afterEach(() => {
    cleanup();
    useToastStore.getState().clear();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect;
    globalThis.ResizeObserver = origResizeObserver;
    vi.restoreAllMocks();
  });

  describe("parseAnsiSegments", () => {
    it("parses SGR foreground colors, bold, dim, and resets into theme-safe segments", () => {
      const segments = parseAnsiSegments(
        "\x1b[1;31mFATAL\x1b[0m \x1b[2;90mdebug\x1b[22m \x1b[32mok\x1b[39m plain",
      );

      expect(segments).toEqual([
        { text: "FATAL", color: "var(--danger)", bold: true },
        { text: " " },
        { text: "debug", color: "var(--text-muted)", dim: true },
        { text: " ", color: "var(--text-muted)" },
        { text: "ok", color: "var(--success)" },
        { text: " plain" },
      ]);
    });

    it("strips unknown CSI and OSC escape sequences without leaking raw escape characters", () => {
      const segments = parseAnsiSegments(
        "\x1b]0;pod-shell\x07\x1b[2K\x1b[?25l\x1b[34mStarting\x1b[m \x1b]8;;https://example.com\x1b\\docs\x1b]8;;\x1b\\\r",
      );

      expect(segments).toEqual([
        { text: "Starting", color: "var(--accent)" },
        { text: " docs" },
      ]);
      expect(segments.map((s) => s.text).join("")).not.toContain("\x1b");
    });
  });

  it("detects JSON log levels and formats JSON lines when JSON toggle is active", async () => {
    render(
      <PodLogsTab
        tabId="logs-1"
        clusterId="cls-1"
        namespace="default"
        pod="api-0"
        containers={["app"]}
      />,
    );

    expect(capturedSubs).toHaveLength(1);

    act(() => {
      capturedSubs[0].handlers.onChunk([
        {
          tsMs: Date.now(),
          container: "app",
          line: '{"level":"error","msg":"db timeout","attempt":3}',
        },
        {
          tsMs: Date.now(),
          container: "app",
          line: '{"severity":"WARN","msg":"high latency"}',
        },
      ]);
    });

    expect(await screen.findByText("ERROR")).toBeInTheDocument();
    expect(screen.getByText("WARN")).toBeInTheDocument();

    const jsonBtn = screen.getByRole("button", { name: "JSON" });
    expect(jsonBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(jsonBtn);
    expect(jsonBtn).toHaveAttribute("aria-pressed", "true");

    await waitFor(() => {
      const preBlocks = document.querySelectorAll("pre");
      expect(preBlocks.length).toBeGreaterThanOrEqual(2);
      expect(preBlocks[0].textContent).toContain('  "msg": "db timeout"');
    });
  });

  it("filters displayed lines strictly when 仅看匹配 is enabled and supports Tail re-subscription", async () => {
    render(
      <PodLogsTab
        tabId="logs-2"
        clusterId="cls-1"
        namespace="prod"
        pod="checkout-0"
        containers={["web"]}
      />,
    );

    act(() => {
      capturedSubs[0].handlers.onChunk([
        { tsMs: Date.now(), container: "web", line: "healthcheck ok" },
        { tsMs: Date.now(), container: "web", line: "checkout order #42 failed" },
        { tsMs: Date.now(), container: "web", line: "metrics flushed" },
      ]);
    });

    expect(await screen.findByText("healthcheck ok")).toBeInTheDocument();
    expect(screen.getByText("checkout order #42 failed")).toBeInTheDocument();
    expect(screen.getByText("metrics flushed")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("搜索日志…"), {
      target: { value: "checkout" },
    });

    // Without 仅看匹配, all lines remain visible
    expect(screen.getByText("healthcheck ok")).toBeInTheDocument();
    expect(screen.getByText("metrics flushed")).toBeInTheDocument();

    // Enable 仅看匹配 -> non-matching lines are filtered out
    const filterBtn = screen.getByRole("button", { name: "仅看匹配" });
    fireEvent.click(filterBtn);
    expect(filterBtn).toHaveAttribute("aria-pressed", "true");

    await waitFor(() => {
      expect(screen.queryByText("healthcheck ok")).not.toBeInTheDocument();
      expect(screen.queryByText("metrics flushed")).not.toBeInTheDocument();
      expect(screen.getByText("checkout order #42 failed")).toBeInTheDocument();
    });

    // Changing Tail re-subscribes with new tailLines
    fireEvent.change(screen.getByLabelText("Tail 行数"), {
      target: { value: "200" },
    });
    await waitFor(() => {
      expect(capturedSubs).toHaveLength(2);
      expect(capturedSubs[1].options.tailLines).toBe(200);
    });
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@xterm/xterm", () => {
  class MockTerminal {
    options: Record<string, unknown>;
    addons: unknown[] = [];
    cols = 80;
    rows = 24;
    constructor(opts: Record<string, unknown> = {}) {
      this.options = opts;
    }
    loadAddon(addon: unknown) {
      this.addons.push(addon);
    }
    open(_host: HTMLElement) {}
    focus() {}
    dispose() {}
    write() {}
  }
  return { Terminal: MockTerminal };
});

vi.mock("@xterm/addon-fit", () => {
  class MockFitAddon {
    fit() {}
    dispose() {}
  }
  return { FitAddon: MockFitAddon };
});

vi.mock("@xterm/addon-search", () => {
  class MockSearchAddon {
    findNext() {
      return false;
    }
    findPrevious() {
      return false;
    }
    dispose() {}
  }
  return { SearchAddon: MockSearchAddon };
});

vi.mock("@xterm/addon-webgl", () => {
  class MockWebglAddon {
    onContextLoss() {}
    dispose() {}
  }
  return { WebglAddon: MockWebglAddon };
});

import { TerminalPool, type WebglAddonLike } from "../../../lib/terminalPool";

interface TrackedWebglAddon extends WebglAddonLike {
  disposed: boolean;
  triggerContextLoss: () => void;
}

describe("TerminalPool", () => {
  const pools: TerminalPool[] = [];

  afterEach(() => {
    for (const p of pools) {
      p.dispose();
    }
    pools.length = 0;
  });

  it("keeps <= 1 active WebglAddon across 20 created & switched tabs and falls back on onContextLoss", () => {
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
    pools.push(pool);

    const container = document.createElement("div");
    const ids: string[] = [];

    for (let i = 0; i < 20; i++) {
      const id = `term-${i}`;
      ids.push(id);
      const entry = pool.create(id);
      pool.mount(entry, container);
    }

    expect(pool.size).toBe(20);
    expect(pool.activeWebglCount).toBe(0);

    // Switch through all 20 tabs twice and verify <= 1 live WebglAddon at every step
    for (let round = 0; round < 2; round++) {
      for (const id of ids) {
        pool.activate(id);
        expect(pool.activeId).toBe(id);
        expect(pool.activeWebglCount).toBe(1);
        const liveAddons = createdAddons.filter((a) => !a.disposed);
        expect(liveAddons).toHaveLength(1);
      }
    }

    // Trigger WebGL context loss on the currently active addon
    const activeAddon = createdAddons.find((a) => !a.disposed);
    expect(activeAddon).toBeDefined();
    activeAddon!.triggerContextLoss();

    expect(pool.contextLosses).toBe(1);
    expect(pool.activeWebglCount).toBe(0);
    expect(pool.hasWebgl).toBe(false);
    expect(activeAddon!.disposed).toBe(true);
    // All 20 terminal sessions remain intact in the pool
    expect(pool.size).toBe(20);
  });
});

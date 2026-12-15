import { Terminal, type ITerminalOptions, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";

export interface PooledTerminal {
  id: string;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  host: HTMLDivElement;
  opened: boolean;
}

export interface WebglAddonLike {
  onContextLoss: (cb: () => void) => unknown;
  dispose: () => void;
}

export interface TerminalPoolOptions {
  scrollback?: number;
  fontSize?: number;
  fontFamily?: string;
  theme?: ITheme;
  createWebglAddon?: () => WebglAddonLike;
}

export const NAVIS_DARK_TERMINAL_THEME: ITheme = {
  background: "#161615",
  foreground: "#ECEBE6",
  cursor: "#5B8DEF",
  cursorAccent: "#161615",
  selectionBackground: "rgba(91, 141, 239, 0.28)",
  black: "#1B1B1A",
  red: "#E06C65",
  green: "#3FB984",
  yellow: "#E5A93B",
  blue: "#5B8DEF",
  magenta: "#AD7BF9",
  cyan: "#2DD4BF",
  white: "#ECEBE6",
  brightBlack: "#6E6D66",
  brightRed: "#F0857F",
  brightGreen: "#5CD49E",
  brightYellow: "#F3BE59",
  brightBlue: "#7BA5F7",
  brightMagenta: "#C49EFA",
  brightCyan: "#5EEAD4",
  brightWhite: "#FFFFFF",
};

export const NAVIS_LIGHT_TERMINAL_THEME: ITheme = {
  background: "#F4F2EB",
  foreground: "#1D1C1A",
  cursor: "#3B66F5",
  cursorAccent: "#F4F2EB",
  selectionBackground: "rgba(59, 102, 245, 0.20)",
  black: "#1D1C1A",
  red: "#D14E47",
  green: "#2A9D6F",
  yellow: "#C98A1C",
  blue: "#3B66F5",
  magenta: "#7C3AED",
  cyan: "#0D9488",
  white: "#E5E2D9",
  brightBlack: "#66645E",
  brightRed: "#E06C65",
  brightGreen: "#3FB984",
  brightYellow: "#D99B26",
  brightBlue: "#5B8DEF",
  brightMagenta: "#9333EA",
  brightCyan: "#14B8A6",
  brightWhite: "#FFFFFF",
};

/**
 * Single-active WebGL terminal pool modeled after Lens / Phase 0 spike.
 * Every terminal tab retains its own Terminal (10,000-line scrollback),
 * FitAddon, SearchAddon, and host HTMLDivElement, while at most ONE
 * WebglAddon instance is active at any time across the entire pool.
 */
export class TerminalPool {
  private readonly terms = new Map<string, PooledTerminal>();
  private webgl: WebglAddonLike | null = null;
  private currentActiveId: string | null = null;
  private nextSeq = 1;
  private options: Required<Omit<TerminalPoolOptions, "createWebglAddon">> & {
    createWebglAddon: () => WebglAddonLike;
  };

  /** WebGL context losses observed across the lifetime of this pool. */
  contextLosses = 0;

  constructor(options: TerminalPoolOptions = {}) {
    this.options = {
      scrollback: options.scrollback ?? 10_000,
      fontSize: options.fontSize ?? 12,
      fontFamily:
        options.fontFamily ??
        '"JetBrains Mono", "Cascadia Code", "Cascadia Mono", Menlo, Consolas, monospace',
      theme: options.theme ?? NAVIS_DARK_TERMINAL_THEME,
      createWebglAddon:
        options.createWebglAddon ?? (() => new WebglAddon()),
    };
  }

  create(id?: string): PooledTerminal {
    const resolvedId = id ?? `term-${this.nextSeq++}`;
    const existing = this.terms.get(resolvedId);
    if (existing) return existing;

    const host = document.createElement("div");
    host.className = "h-full w-full";
    host.style.visibility = "hidden";

    const termOpts: ITerminalOptions = {
      fontFamily: this.options.fontFamily,
      fontSize: this.options.fontSize,
      scrollback: this.options.scrollback,
      theme: this.options.theme,
      cursorBlink: true,
      allowProposedApi: true,
    };

    const term = new Terminal(termOpts);
    const fit = new FitAddon();
    const search = new SearchAddon({ highlightLimit: 1000 });
    term.loadAddon(fit);
    term.loadAddon(search);

    const entry: PooledTerminal = {
      id: resolvedId,
      term,
      fit,
      search,
      host,
      opened: false,
    };
    this.terms.set(resolvedId, entry);
    return entry;
  }

  getOrCreate(id: string): PooledTerminal {
    return this.terms.get(id) ?? this.create(id);
  }

  /**
   * Opens the terminal into its host element (idempotent) and attaches the host
   * into an optional parent container element.
   */
  mount(t: PooledTerminal, container?: HTMLElement | null): void {
    if (container && t.host.parentElement !== container) {
      container.appendChild(t.host);
    }
    this.open(t);
  }

  /** Must be called once the host is in the DOM (idempotent). */
  open(t: PooledTerminal): void {
    if (t.opened) return;
    t.opened = true;
    try {
      t.term.open(t.host);
    } catch {
      t.opened = false;
    }
  }

  get(id: string): PooledTerminal | undefined {
    return this.terms.get(id);
  }

  get size(): number {
    return this.terms.size;
  }

  get activeId(): string | null {
    return this.currentActiveId;
  }

  get active(): PooledTerminal | undefined {
    return this.currentActiveId === null
      ? undefined
      : this.terms.get(this.currentActiveId);
  }

  get hasWebgl(): boolean {
    return this.webgl !== null;
  }

  get activeWebglCount(): number {
    return this.webgl !== null ? 1 : 0;
  }

  activate(id: string): void {
    const next = this.terms.get(id);
    if (!next) return;

    if (this.currentActiveId === id) {
      next.host.style.visibility = "visible";
      this.safeFit(next);
      return;
    }

    const prev = this.active;
    if (prev) {
      prev.host.style.visibility = "hidden";
    }

    this.releaseWebgl();

    this.currentActiveId = id;
    next.host.style.visibility = "visible";
    this.safeFit(next);

    let addon: WebglAddonLike | null = null;
    try {
      addon = this.options.createWebglAddon();
      addon.onContextLoss(() => {
        this.contextLosses += 1;
        try {
          addon?.dispose();
        } catch {
          // ignore
        }
        if (this.webgl === addon) {
          this.webgl = null;
        }
      });
      next.term.loadAddon(addon as unknown as WebglAddon);
      this.webgl = addon;
    } catch {
      if (addon) {
        try {
          addon.dispose();
        } catch {
          // ignore
        }
      }
      this.webgl = null;
    }
  }

  deactivate(id?: string): void {
    if (id !== undefined && this.currentActiveId !== id) return;
    const prev = this.active;
    if (prev) {
      prev.host.style.visibility = "hidden";
    }
    this.releaseWebgl();
    this.currentActiveId = null;
  }

  close(id: string): void {
    const t = this.terms.get(id);
    if (!t) return;
    if (this.currentActiveId === id) {
      this.releaseWebgl();
      this.currentActiveId = null;
    }
    try {
      t.search.dispose();
    } catch {
      // ignore
    }
    try {
      t.fit.dispose();
    } catch {
      // ignore
    }
    try {
      t.term.dispose();
    } catch {
      // ignore
    }
    t.host.remove();
    this.terms.delete(id);
  }

  fitActive(): void {
    if (this.active) {
      this.safeFit(this.active);
    }
  }

  fit(id: string): { cols: number; rows: number } | undefined {
    const t = this.terms.get(id);
    if (!t) return undefined;
    this.safeFit(t);
    return { cols: t.term.cols, rows: t.term.rows };
  }

  setTheme(theme: ITheme): void {
    this.options.theme = theme;
    for (const entry of this.terms.values()) {
      entry.term.options.theme = theme;
    }
  }

  dispose(): void {
    for (const id of [...this.terms.keys()]) {
      this.close(id);
    }
    this.releaseWebgl();
    this.currentActiveId = null;
  }

  private releaseWebgl(): void {
    if (!this.webgl) return;
    try {
      this.webgl.dispose();
    } catch {
      // ignore
    }
    this.webgl = null;
  }

  private safeFit(entry: PooledTerminal): void {
    try {
      entry.fit.fit();
    } catch {
      // Ignore fit errors when host is detached or running in headless tests
    }
  }
}

export const sharedTerminalPool = new TerminalPool();

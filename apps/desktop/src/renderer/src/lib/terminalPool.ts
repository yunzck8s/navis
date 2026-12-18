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

export const NAVIS_TERMINAL_FONT_FAMILY =
  '"JetBrains Mono Variable", "Noto Sans SC Variable", "Cascadia Mono", "SFMono-Regular", Menlo, Consolas, monospace';

/**
 * Calibrated dark xterm.js mineral palette aligned with Machined Obsidian `--bg-terminal` (#0F0E0C).
 */
export const NAVIS_DARK_TERMINAL_THEME: ITheme = {
  background: "#0F0E0C",
  foreground: "#EBE9E5",
  cursor: "#5ABFCE",
  cursorAccent: "#0F0E0C",
  selectionBackground: "rgba(90, 191, 206, 0.26)",
  black: "#161513",
  red: "#F37B76",
  green: "#6AC48E",
  yellow: "#E7AF59",
  blue: "#6AAEEC",
  magenta: "#C495B8",
  cyan: "#5ABFCE",
  white: "#EBE9E5",
  brightBlack: "#6C6A66",
  brightRed: "#F69894",
  brightGreen: "#86D4A4",
  brightYellow: "#EFC27B",
  brightBlue: "#88C0F2",
  brightMagenta: "#D4AFCB",
  brightCyan: "#7AD0DD",
  brightWhite: "#FCFBFA",
};

/**
 * Calibrated light xterm.js mineral palette aligned with Warm Alabaster `--bg-terminal` (#F4F2EF).
 */
export const NAVIS_LIGHT_TERMINAL_THEME: ITheme = {
  background: "#F4F2EF",
  foreground: "#171411",
  cursor: "#0F6475",
  cursorAccent: "#F4F2EF",
  selectionBackground: "rgba(15, 100, 117, 0.18)",
  black: "#171411",
  red: "#A93032",
  green: "#216942",
  yellow: "#8E5A14",
  blue: "#195D9A",
  magenta: "#884A76",
  cyan: "#0F6475",
  white: "#E5E2DD",
  brightBlack: "#6F6B67",
  brightRed: "#C24143",
  brightGreen: "#2B8053",
  brightYellow: "#A56B1E",
  brightBlue: "#2671B3",
  brightMagenta: "#9E5E8B",
  brightCyan: "#157B8F",
  brightWhite: "#FEFEFC",
};

export function getNavisTerminalTheme(isDark: boolean): ITheme {
  return isDark ? NAVIS_DARK_TERMINAL_THEME : NAVIS_LIGHT_TERMINAL_THEME;
}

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
      fontFamily: options.fontFamily ?? NAVIS_TERMINAL_FONT_FAMILY,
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
    host.style.fontFamily = "var(--font-mono)";
    host.style.fontVariantLigatures = "none";
    host.style.fontFeatureSettings = '"liga" 0, "calt" 0';
    host.style.backgroundColor =
      this.options.theme.background ?? "var(--bg-terminal)";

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
    const nextBg = theme.background ?? "var(--bg-terminal)";
    for (const entry of this.terms.values()) {
      entry.term.options.theme = theme;
      entry.host.style.backgroundColor = nextBg;
      const viewport =
        entry.host.querySelector<HTMLElement>(".xterm-viewport");
      if (viewport) {
        viewport.style.backgroundColor = nextBg;
      }
      if (entry.opened && typeof entry.term.refresh === "function") {
        try {
          entry.term.refresh(0, Math.max(0, entry.term.rows - 1));
        } catch {
          // ignore refresh errors in headless/unmounted states
        }
      }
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

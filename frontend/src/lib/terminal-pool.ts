import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";

export interface PooledTerminal {
  id: number;
  term: Terminal;
  fit: FitAddon;
  host: HTMLDivElement;
}

/**
 * Visible-state WebGL pooling: every terminal keeps its xterm instance (and
 * scrollback), but only the visible one holds a WebGL context. Hidden
 * terminals drop theirs, keeping us far below Chromium's ~16 context cap.
 */
export class TerminalPool {
  private terms = new Map<number, PooledTerminal>();
  private webgl: WebglAddon | null = null;
  private activeId: number | null = null;
  private nextId = 1;
  /** WebGL context losses observed (should stay 0). */
  contextLosses = 0;

  create(): PooledTerminal {
    const host = document.createElement("div");
    host.className = "absolute inset-0 p-2";
    host.style.visibility = "hidden";
    const term = new Terminal({
      fontFamily: "Cascadia Mono, Menlo, Consolas, monospace",
      fontSize: 12,
      // Interactive terminals: 10k rows (VS Code defaults to 1k). Large log
      // views will get a dedicated, bounded viewer rather than xterm scrollback.
      scrollback: 10_000,
      theme: { background: "#0f1117" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const t = { id: this.nextId++, term, fit, host };
    this.terms.set(t.id, t);
    return t;
  }

  /** Must be called once the host is in the DOM. */
  open(t: PooledTerminal) {
    t.term.open(t.host);
  }

  get(id: number) {
    return this.terms.get(id);
  }

  get active() {
    return this.activeId === null ? undefined : this.terms.get(this.activeId);
  }

  get hasWebgl() {
    return this.webgl !== null;
  }

  activate(id: number) {
    if (this.activeId === id) return;
    const prev = this.active;
    if (prev) prev.host.style.visibility = "hidden";
    this.webgl?.dispose(); // release the hidden terminal's GL context
    this.webgl = null;

    const next = this.terms.get(id)!;
    this.activeId = id;
    next.host.style.visibility = "visible";
    next.fit.fit();
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        this.contextLosses++;
        addon.dispose();
        if (this.webgl === addon) this.webgl = null;
      });
      next.term.loadAddon(addon);
      this.webgl = addon;
    } catch {
      // WebGL unavailable: xterm keeps using the DOM renderer.
    }
  }

  close(id: number) {
    const t = this.terms.get(id);
    if (!t) return;
    if (this.activeId === id) {
      this.webgl?.dispose();
      this.webgl = null;
      this.activeId = null;
    }
    t.term.dispose();
    t.host.remove();
    this.terms.delete(id);
  }

  fitActive() {
    this.active?.fit.fit();
  }

  dispose() {
    for (const id of [...this.terms.keys()]) this.close(id);
  }
}

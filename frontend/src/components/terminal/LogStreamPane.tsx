import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openStream } from "@/lib/ws-client";

type Stats = { lines: number; bytes: number; ms: number; done: boolean; error?: string };

const LINES = 50_000;

/** Phase 0 data-plane check: stream synthetic logs over binary WebSocket into xterm.js (WebGL). */
export function LogStreamPane() {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);

  useEffect(() => {
    const t = new Terminal({
      fontFamily: "Cascadia Mono, Menlo, Consolas, monospace",
      fontSize: 12,
      scrollback: 100_000,
      theme: { background: "#0f1117" },
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.open(host.current!);
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      t.loadAddon(webgl);
    } catch {
      // WebGL unavailable: xterm falls back to the DOM renderer.
    }
    fit.fit();
    const ro = new ResizeObserver(() => fit.fit());
    ro.observe(host.current!);
    term.current = t;
    return () => {
      ro.disconnect();
      t.dispose();
    };
  }, []);

  const run = async () => {
    const t = term.current!;
    t.reset();
    const start = performance.now();
    let lines = 0;
    let bytes = 0;
    setStats({ lines, bytes, ms: 0, done: false });
    const ws = await openStream("/ws/demo/logs", { lines: String(LINES) });
    ws.onmessage = (e) => {
      const chunk = new Uint8Array(e.data as ArrayBuffer);
      bytes += chunk.length;
      for (const b of chunk) if (b === 10) lines++;
      t.write(chunk);
    };
    ws.onclose = (e) => {
      // Wait for xterm to finish parsing/rendering what was queued.
      t.write("", () => setStats({ lines, bytes, ms: performance.now() - start, done: true, error: e.code === 1000 ? undefined : `close ${e.code} ${e.reason}` }));
    };
  };

  const running = stats !== null && !stats.done;

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-3 border-b px-3 text-xs">
        <Button size="sm" variant="secondary" onClick={run} disabled={running}>
          <Play /> 推送 {LINES.toLocaleString()} 行日志
        </Button>
        {stats && (
          <span className="text-muted-foreground tabular-nums" data-testid="stream-stats">
            {stats.lines.toLocaleString()} 行 · {(stats.bytes / 1048576).toFixed(1)} MB
            {stats.done && ` · ${(stats.ms / 1000).toFixed(2)} s`}
            {stats.error && <span className="text-destructive"> · {stats.error}</span>}
          </span>
        )}
      </div>
      <div ref={host} className="min-h-0 flex-1 p-2" />
    </div>
  );
}

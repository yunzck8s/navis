import { useCallback, useEffect, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import { Gauge, Play, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TerminalPool } from "@/lib/terminal-pool";
import { streamDemoLogs, type StreamResult } from "@/lib/demo-stream";
import { runStress, type StressReport } from "@/features/stress/run-stress";
import { cn } from "@/lib/utils";

const BURST = 50_000;

/** Multi-tab terminals backed by the WebGL visible-state pool, plus Phase 0 stress tooling. */
export function TerminalWorkbench() {
  const container = useRef<HTMLDivElement>(null);
  const pool = useRef<TerminalPool | null>(null);
  const [tabs, setTabs] = useState<number[]>([]);
  const tabsRef = useRef<number[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [stream, setStream] = useState<StreamResult | null>(null);
  const [report, setReport] = useState<StressReport | null>(null);

  const activate = useCallback((id: number) => {
    pool.current!.activate(id);
    setActive(id);
  }, []);

  const addTab = useCallback(() => {
    const t = pool.current!.create();
    container.current!.appendChild(t.host);
    pool.current!.open(t);
    tabsRef.current = [...tabsRef.current, t.id];
    setTabs(tabsRef.current);
    activate(t.id);
    return t.id;
  }, [activate]);

  const closeTab = useCallback(
    (id: number) => {
      const p = pool.current!;
      const wasActive = p.active?.id === id;
      p.close(id);
      const rest = tabsRef.current.filter((x) => x !== id);
      tabsRef.current = rest;
      setTabs(rest);
      if (wasActive) {
        if (rest.length) activate(rest[rest.length - 1]);
        else setActive(null);
      }
    },
    [activate],
  );

  useEffect(() => {
    pool.current = new TerminalPool();
    addTab();
    const ro = new ResizeObserver(() => pool.current?.fitActive());
    ro.observe(container.current!);
    return () => {
      ro.disconnect();
      pool.current?.dispose();
    };
  }, [addTab]);

  const burst = async () => {
    const t = pool.current!.active;
    if (!t) return;
    setBusy(true);
    t.term.reset();
    setStream(await streamDemoLogs(t.term, BURST, setStream));
    setBusy(false);
  };

  const stress = async () => {
    setBusy(true);
    setReport(null);
    const ensureTabs = async (n: number) => {
      const ids = [...tabsRef.current];
      while (ids.length < n) ids.push(addTab());
      await new Promise((r) => requestAnimationFrame(r));
      return ids.slice(0, n);
    };
    setReport(await runStress(pool.current!, ensureTabs, activate, closeTab));
    setBusy(false);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-2 text-xs">
        <Button size="sm" variant="secondary" onClick={burst} disabled={busy || active === null}>
          <Play /> 推送 {BURST.toLocaleString()} 行
        </Button>
        <Button size="sm" variant="secondary" onClick={stress} disabled={busy} data-testid="run-stress">
          <Gauge /> 运行压测（20 标签）
        </Button>
        {stream && (
          <span className="text-muted-foreground tabular-nums">
            {stream.lines.toLocaleString()} 行 · {(stream.bytes / 1048576).toFixed(1)} MB · {(stream.ms / 1000).toFixed(2)} s
            {stream.error && <span className="text-destructive"> · {stream.error}</span>}
          </span>
        )}
      </div>
      <div className="flex h-8 shrink-0 items-end gap-px overflow-x-auto border-b px-1 [scrollbar-width:none]">
        {tabs.map((id) => (
          <div
            key={id}
            onClick={() => activate(id)}
            className={cn(
              "flex h-7 shrink-0 cursor-default items-center gap-1 rounded-t px-2 text-xs",
              id === active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50",
            )}
          >
            终端 {id}
            <X className="size-3 opacity-60 hover:opacity-100" onClick={(e) => (e.stopPropagation(), closeTab(id))} />
          </div>
        ))}
        <button aria-label="新标签" className="grid size-7 place-items-center text-muted-foreground hover:text-foreground" onClick={addTab}>
          <Plus className="size-3.5" />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={container} className="absolute inset-0" />
        {report && (
          <pre
            data-testid="stress-report"
            className="absolute right-3 bottom-3 z-10 max-w-sm rounded-md border bg-background/95 p-3 text-[11px] leading-snug select-text"
          >
            {JSON.stringify(report, null, 2)}
          </pre>
        )}
      </div>
    </div>
  );
}

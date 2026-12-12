import type { TerminalPool } from "@/lib/terminal-pool";
import { streamDemoLogs } from "@/lib/demo-stream";

export interface StressReport {
  tabs: number;
  fill: { linesPerTab: number; ms: number };
  burst: { lines: number; ms: number; avgFps: number; maxFrameGapMs: number; longestTaskMs: number };
  switches: { count: number; ms: number };
  firstTabRestored: { webgl: boolean; bufferLines: number };
  contextLosses: number;
  jsHeapMB?: number;
  afterClose?: { tabs: number; jsHeapMB?: number };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Counts rAF frames and the worst inter-frame gap until stopped. */
function fpsProbe() {
  let frames = 0;
  let maxGap = 0;
  const start = performance.now();
  let last = start;
  let running = true;
  const tick = (now: number) => {
    frames++;
    maxGap = Math.max(maxGap, now - last);
    last = now;
    if (running) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => {
    running = false;
    const ms = performance.now() - start;
    return { avgFps: (frames * 1000) / ms, maxFrameGapMs: Math.max(maxGap, performance.now() - last) };
  };
}

function longTaskProbe() {
  let longest = 0;
  const po = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) longest = Math.max(longest, e.duration);
  });
  try {
    po.observe({ type: "longtask", buffered: false });
  } catch {
    // longtask unsupported (e.g. WKWebView): report 0.
  }
  return () => {
    po.disconnect();
    return longest;
  };
}

/**
 * Phase 0 scripted stress run (#4): N tabs, fill each, 50k-line burst into
 * tab 1 with fps/long-task sampling, rapid tab switching, then return to tab 1.
 */
export async function runStress(
  pool: TerminalPool,
  ensureTabs: (n: number) => Promise<number[]>,
  activate: (id: number) => void,
  closeTab: (id: number) => void,
  opts = { tabs: 20, fillLines: 2_000, burstLines: 50_000, switches: 50, switchDelayMs: 40 },
): Promise<StressReport> {
  const ids = await ensureTabs(opts.tabs);

  const fillStart = performance.now();
  for (const id of ids) {
    activate(id);
    await streamDemoLogs(pool.get(id)!.term, opts.fillLines);
  }
  const fillMs = performance.now() - fillStart;

  activate(ids[0]);
  await sleep(200);
  const stopFps = fpsProbe();
  const stopLong = longTaskProbe();
  const burst = await streamDemoLogs(pool.get(ids[0])!.term, opts.burstLines);
  const fps = stopFps();
  const longest = stopLong();

  const swStart = performance.now();
  for (let i = 0; i < opts.switches; i++) {
    activate(ids[(i + 1) % ids.length]);
    await sleep(opts.switchDelayMs);
  }
  const swMs = performance.now() - swStart;

  activate(ids[0]);
  await sleep(300);
  const first = pool.get(ids[0])!.term;

  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  const heapMB = () => (mem ? Math.round(mem.usedJSHeapSize / 1048576) : undefined);
  const report: StressReport = {
    tabs: ids.length,
    fill: { linesPerTab: opts.fillLines, ms: Math.round(fillMs) },
    burst: {
      lines: burst.lines,
      ms: Math.round(burst.ms),
      avgFps: Math.round(fps.avgFps),
      maxFrameGapMs: Math.round(fps.maxFrameGapMs),
      longestTaskMs: Math.round(longest),
    },
    switches: { count: opts.switches, ms: Math.round(swMs) },
    firstTabRestored: { webgl: pool.hasWebgl, bufferLines: first.buffer.active.length },
    contextLosses: pool.contextLosses,
    jsHeapMB: heapMB(),
  };

  // Leak check: close every tab but the first, then let GC run.
  for (const id of ids.slice(1)) closeTab(id);
  await sleep(5_000);
  report.afterClose = { tabs: 1, jsHeapMB: heapMB() };
  return report;
}

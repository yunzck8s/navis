import { openStream } from "@/lib/ws-client";
import type { Terminal } from "@xterm/xterm";

export interface StreamResult {
  lines: number;
  bytes: number;
  ms: number;
  error?: string;
}

/** Streams `lines` synthetic log lines into `term`; resolves once xterm has parsed everything. */
export async function streamDemoLogs(term: Terminal, lines: number, onProgress?: (r: StreamResult) => void): Promise<StreamResult> {
  const start = performance.now();
  const ws = await openStream("/ws/demo/logs", { lines: String(lines) });
  let count = 0;
  let bytes = 0;
  return new Promise((resolve) => {
    ws.onmessage = (e) => {
      const chunk = new Uint8Array(e.data as ArrayBuffer);
      bytes += chunk.length;
      for (const b of chunk) if (b === 10) count++;
      term.write(chunk);
      onProgress?.({ lines: count, bytes, ms: performance.now() - start });
    };
    ws.onclose = (e) => {
      term.write("", () =>
        resolve({ lines: count, bytes, ms: performance.now() - start, error: e.code === 1000 ? undefined : `close ${e.code} ${e.reason}` }),
      );
    };
  });
}

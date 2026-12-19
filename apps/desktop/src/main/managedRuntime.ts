import { utilityProcess, type UtilityProcess } from "electron";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type GuestJob, verifiedGuest } from "../shared/managedGuests.js";
import { isolatedStdioOptions } from "./managedMcp.js";

// Utility process isolates CPU and process lifetime. The security boundary
// for plugin JS is the inner no-import, no-callback WebAssembly runtime.
export function executeManaged(job: GuestJob, commandId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { digest } = verifiedGuest(job.action);
  const worker = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "workers",
    "managedToolWorker.js",
  );
  const cwd = mkdtempSync(path.join(tmpdir(), "navis-tool-"));
  const cleanup = () => {
    try {
      rmdirSync(cwd);
    } catch {
      console.warn("受管工具临时目录非空或占用中");
    }
  };
  let proc: UtilityProcess;
  try {
    const options = isolatedStdioOptions(cwd);
    proc = utilityProcess.fork(worker, [], {
      cwd: options.cwd,
      env: options.env,
      serviceName: "navis-managed-" + job.action,
      stdio: "ignore",
      execArgv: [],
    });
  } catch {
    cleanup();
    throw new Error("无法启动隔离进程");
  }
  return new Promise<string>((resolve, reject) => {
    let stopping = false;
    let result: string | undefined;
    let hardStop: NodeJS.Timeout | undefined;
    const finish = (text?: string) => {
      if (stopping) return;
      stopping = true;
      result = text;
      clearTimeout(timer);
      try {
        proc.kill();
      } catch {
        /* Exit handler or watchdog settles the call. */
      }
      hardStop = setTimeout(() => reject(new Error("隔离进程退出未确认")), 2500);
    };
    const cancel = () => finish();
    const timer = setTimeout(cancel, 12000);
    signal.addEventListener("abort", cancel, { once: true });
    proc.once("exit", () => {
      clearTimeout(timer);
      clearTimeout(hardStop);
      signal.removeEventListener("abort", cancel);
      cleanup();
      if (!result || signal.aborted) reject(new Error("隔离执行失败、已停止或超时"));
      else resolve(result);
    });
    proc.once("error", cancel);
    proc.once("spawn", () => {
      if (signal.aborted || stopping) {
        proc.kill();
        return;
      }
      try {
        proc.postMessage({ job, commandId, digest });
      } catch {
        cancel();
      }
    });
    proc.once("message", (msg) => {
      if (
        msg?.commandId !== commandId ||
        msg?.digest !== digest ||
        typeof msg.text !== "string" ||
        Buffer.byteLength(msg.text) > 16384
      ) {
        cancel();
        return;
      }
      finish(msg.text);
    });
  });
}

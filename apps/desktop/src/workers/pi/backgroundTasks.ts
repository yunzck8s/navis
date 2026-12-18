import { randomUUID } from "node:crypto";
import type { BackgroundTask } from "@navis/ipc-contract";
import type {
  BackgroundBashOptions,
  NavisOperationsBundle,
} from "./executionCore.js";

const LOG_LIMIT = 32_768;
export const MAX_CONCURRENT_BACKGROUND_TASKS = 4;

/**
 * Per-session background Bash task manager (up to 4 concurrent tasks per session,
 * independent of a single turn's AbortSignal, 32 KiB rolling log, 250ms publish throttle).
 */
export class BackgroundTasks {
  private readonly active = new Map<string, AbortController>();

  constructor(private readonly publish: (task: BackgroundTask) => void) {}

  getActiveCount(): number {
    return this.active.size;
  }

  has(taskId: string): boolean {
    return this.active.has(taskId);
  }

  start(
    sessionId: string,
    operations: Pick<NavisOperationsBundle, "execBackgroundBash">,
    options: Pick<BackgroundBashOptions, "command" | "cwd" | "timeoutMs">,
  ): string {
    if (this.active.size >= MAX_CONCURRENT_BACKGROUND_TASKS) {
      throw new Error(`最多同时运行 ${MAX_CONCURRENT_BACKGROUND_TASKS} 个后台任务`);
    }
    const task: BackgroundTask = {
      taskId: randomUUID(),
      sessionId,
      command: options.command,
      startedAt: new Date().toISOString(),
      status: "running",
      output: "",
    };
    const controller = new AbortController();
    this.active.set(task.taskId, controller);
    this.publish({ ...task });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const append = (chunk: string) => {
      task.output = (task.output + chunk).slice(-LOG_LIMIT);
      timer ??= setTimeout(() => {
        timer = undefined;
        this.publish({ ...task });
      }, 250);
    };

    const run = async () => {
      try {
        const result = await operations.execBackgroundBash({
          command: options.command,
          cwd: options.cwd,
          timeoutMs: options.timeoutMs ?? 300_000,
          signal: controller.signal,
          onOutputChunk: (_, chunk) => append(chunk),
        });
        task.status =
          result.exitCode === 0 && !result.timedOut ? "done" : "error";
        if (result.timedOut) {
          append("\n命令执行超时");
        } else if (result.exitCode !== 0) {
          append(`\n退出码 ${result.exitCode}`);
        }
      } catch (error) {
        if (
          controller.signal.aborted &&
          error instanceof Error &&
          error.name === "AbortError"
        ) {
          task.status = "stopped";
        } else {
          task.status = "error";
          append(`\n${error instanceof Error ? error.message : String(error)}`);
        }
      } finally {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        this.active.delete(task.taskId);
        task.endedAt = new Date().toISOString();
        this.publish({ ...task });
      }
    };

    void run();
    return task.taskId;
  }

  stop(taskId: string): boolean {
    const controller = this.active.get(taskId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  stopAll(): void {
    for (const controller of this.active.values()) {
      controller.abort();
    }
  }
}

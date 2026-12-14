import fs from "node:fs";
import path from "node:path";

const MAX_DEV_LOG_BYTES = 5 * 1024 * 1024;

export interface DevLogger {
  logPath: string;
  log(source: string, message: string): void;
}

export interface ResolveDevLogPathOptions {
  startDir?: string;
  isPackaged?: boolean;
  envLogFile?: string;
}

/**
 * Resolves the dev diagnostic log file path. In unpackaged workspace runs,
 * walks upward for the monorepo root (containing `package.json` and `services/`)
 * and writes to `.cache/logs/dev.log` so agents can inspect runtime errors directly.
 */
export function resolveDevLogPath(
  dataDir: string,
  options: ResolveDevLogPathOptions = {},
): string {
  const envLog = (options.envLogFile ?? process.env.NAVIS_DEV_LOG_FILE)?.trim();
  if (envLog) {
    return envLog;
  }
  if (!options.isPackaged) {
    let dir = path.resolve(options.startDir ?? process.cwd());
    for (let i = 0; i < 6; i++) {
      if (
        fs.existsSync(path.join(dir, "package.json")) &&
        fs.existsSync(path.join(dir, "services"))
      ) {
        return path.join(dir, ".cache", "logs", "dev.log");
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return path.join(dataDir, "logs", "dev.log");
}

/**
 * Creates an append-only diagnostic logger that rotates oversized logs on startup
 * and swallows I/O errors so logging never crashes the main process.
 */
export function createDevLogger(
  dataDir: string,
  options: ResolveDevLogPathOptions = {},
): DevLogger {
  const logPath = resolveDevLogPath(dataDir, options);
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_DEV_LOG_BYTES) {
      fs.writeFileSync(
        logPath,
        `${new Date().toISOString()} [dev-logger] rotated log (exceeded 5 MiB)\n`,
        "utf8",
      );
    }
  } catch {
    // Ignore filesystem errors during logger setup
  }

  return {
    logPath,
    log(source: string, message: string): void {
      const text = String(message ?? "").trimEnd();
      if (!text) return;
      const ts = new Date().toISOString();
      const lines = text
        .split(/\r?\n/)
        .filter((line) => line.length > 0)
        .map((line) => `${ts} [${source}] ${line}\n`)
        .join("");
      if (!lines) return;
      try {
        fs.appendFileSync(logPath, lines, "utf8");
      } catch {
        // Never throw from diagnostic logging
      }
    },
  };
}

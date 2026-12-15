import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import {
  EIPC_CHANNELS,
  type SshCloseLocalShellRequest,
  type SshLocalShellEvent,
  type SshLocalShellInfo,
  type SshOpenLocalShellRequest,
  type SshOpenLocalShellResult,
  type SshWriteLocalShellRequest,
} from "@navis/ipc-contract";
import type { BrowserWindow } from "electron";
import {
  createLocalPtyRuntime,
  detectLocalShells,
  type LocalPtyRuntime,
  type PtyWorkerInboundMessage,
  type PtyWorkerOutboundMessage,
} from "../workers/ptyHostWorker.js";
import type { WorkerPortLike } from "./coworkManager.js";

const DEFAULT_MAX_CONCURRENT_SHELLS = 16;

export interface LocalPtyManagerDeps {
  getMainWindow: () => BrowserWindow | null;
  worker?: WorkerPortLike<PtyWorkerInboundMessage, PtyWorkerOutboundMessage>;
  maxConcurrentShells?: number;
  onEvent?: (event: SshLocalShellEvent) => void;
}

interface LocalPtySessionMeta {
  sessionId: string;
  shell: SshLocalShellInfo;
  cwd: string;
}

/**
 * Main-process supervisor for lightweight local terminal sessions (PowerShell,
 * cmd, WSL, Zsh, Bash) running inside an isolated Electron Utility Process
 * (`workers/ptyHostWorker.ts`) with automatic in-process fallback for tests.
 */
export class LocalPtyManager {
  private readonly deps: LocalPtyManagerDeps;
  private readonly maxConcurrentShells: number;
  private readonly sessions = new Map<string, LocalPtySessionMeta>();
  private fallbackRuntime: LocalPtyRuntime | null = null;
  private disposed = false;

  constructor(deps: LocalPtyManagerDeps) {
    this.deps = deps;
    this.maxConcurrentShells =
      deps.maxConcurrentShells ?? DEFAULT_MAX_CONCURRENT_SHELLS;

    if (deps.worker) {
      deps.worker.onMessage((msg) => {
        if (msg.type === "event") {
          this.handleWorkerEvent(msg.event);
        }
      });
    }
  }

  private handleWorkerEvent(event: SshLocalShellEvent): void {
    if (event.kind === "exit") {
      this.sessions.delete(event.sessionId);
    }
    this.deps.onEvent?.(event);
    const win = this.deps.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(EIPC_CHANNELS.ssh.onLocalShellEvent, event);
    }
  }

  private dispatch(msg: PtyWorkerInboundMessage): void {
    if (this.deps.worker) {
      this.deps.worker.postMessage(msg);
      return;
    }
    if (!this.fallbackRuntime) {
      this.fallbackRuntime = createLocalPtyRuntime((ev) =>
        this.handleWorkerEvent(ev),
      );
    }
    this.fallbackRuntime.handleMessage(msg);
  }

  listLocalShells(): SshLocalShellInfo[] {
    return detectLocalShells();
  }

  openLocalShell(req?: SshOpenLocalShellRequest): SshOpenLocalShellResult {
    if (this.disposed) {
      throw new Error("LocalPtyManager has been disposed");
    }
    if (this.sessions.size >= this.maxConcurrentShells) {
      throw new Error(
        `已达到本地终端并发上限 (${this.maxConcurrentShells})，请关闭部分闲置终端后重试`,
      );
    }

    const available = this.listLocalShells();
    if (available.length === 0) {
      throw new Error("未在当前系统中检测到可用的本地 Shell");
    }

    let chosen: SshLocalShellInfo | undefined;
    if (req?.shellId) {
      chosen = available.find((s) => s.id === req.shellId);
      if (!chosen) {
        throw new Error(
          `非法或未安装的本地 Shell: "${req.shellId}"（仅允许白名单内的本机 Shell）`,
        );
      }
    } else {
      chosen = available.find((s) => s.isDefault) ?? available[0];
    }

    let cwd = os.homedir();
    const requestedCwd = req?.cwd?.trim();
    if (requestedCwd) {
      try {
        if (
          fs.existsSync(requestedCwd) &&
          fs.statSync(requestedCwd).isDirectory()
        ) {
          cwd = requestedCwd;
        }
      } catch {
        // fallback to homedir
      }
    }

    const sessionId = `local-pty-${randomUUID()}`;
    this.sessions.set(sessionId, { sessionId, shell: chosen, cwd });
    this.dispatch({
      type: "open",
      sessionId,
      shellId: chosen.id,
      cwd,
    });

    return { sessionId, shell: chosen, cwd };
  }

  writeLocalShell(req: SshWriteLocalShellRequest): { ok: boolean } {
    if (!this.sessions.has(req.sessionId)) {
      throw new Error(`本地终端会话不存在或已退出: ${req.sessionId}`);
    }
    this.dispatch({
      type: "write",
      sessionId: req.sessionId,
      dataBase64: req.dataBase64,
    });
    return { ok: true };
  }

  closeLocalShell(req: SshCloseLocalShellRequest): { ok: boolean } {
    const existed = this.sessions.delete(req.sessionId);
    if (existed) {
      this.dispatch({ type: "close", sessionId: req.sessionId });
    }
    return { ok: true };
  }

  getActiveSessionCount(): number {
    return this.sessions.size;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sessions.clear();
    if (this.deps.worker) {
      try {
        this.deps.worker.postMessage({ type: "dispose" });
      } catch {
        // ignore worker shutdown errors
      }
    }
    if (this.fallbackRuntime) {
      this.fallbackRuntime.dispose();
      this.fallbackRuntime = null;
    }
  }
}

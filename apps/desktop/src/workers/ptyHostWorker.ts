import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  SshLocalShellEvent,
  SshLocalShellInfo,
  SshLocalShellKind,
} from "@navis/ipc-contract";
import { getNativeBridge } from "../main/nativeBridge.js";

export type PtyWorkerInboundMessage =
  | { type: "open"; sessionId: string; shellId: string; cwd?: string }
  | { type: "write"; sessionId: string; dataBase64: string }
  | { type: "close"; sessionId: string }
  | { type: "dispose" };

export type PtyWorkerOutboundMessage =
  | { type: "ready" }
  | { type: "event"; event: SshLocalShellEvent };

const POSIX_ALLOWLIST_KINDS: Readonly<Record<string, SshLocalShellKind>> = {
  zsh: "zsh",
  bash: "bash",
  sh: "sh",
};

function findExecutableOnPath(exeName: string, env: NodeJS.ProcessEnv): string | null {
  const pathEnv = env.PATH || env.Path || "";
  for (const rawDir of pathEnv.split(path.delimiter)) {
    const dir = rawDir.trim();
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // skip inaccessible PATH directory
    }
  }
  return null;
}

/**
 * Pure filesystem/PATH allowlist detection for local host shells without
 * spawning any probe subshells.
 */
export function detectLocalShells(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): SshLocalShellInfo[] {
  const shells: SshLocalShellInfo[] = [];

  if (platform === "win32") {
    const sysRoot = env.SystemRoot || env.WINDIR || "C:\\Windows";
    const system32 = path.join(sysRoot, "System32");

    const pwshPath =
      findExecutableOnPath("pwsh.exe", env) ??
      [path.join(env.ProgramFiles || "C:\\Program Files", "PowerShell", "7", "pwsh.exe")].find(
        (p) => fs.existsSync(p),
      ) ??
      null;
    if (pwshPath) {
      shells.push({ id: "pwsh", label: "PowerShell 7 (pwsh)", executable: pwshPath, kind: "pwsh", isDefault: true });
    }

    const winPsPath = [
      path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
      findExecutableOnPath("powershell.exe", env),
    ].find((p): p is string => typeof p === "string" && p.length > 0 && fs.existsSync(p));
    if (winPsPath) {
      shells.push({
        id: "powershell",
        label: "Windows PowerShell",
        executable: winPsPath,
        kind: "powershell",
        isDefault: shells.length === 0,
      });
    }

    const cmdPath = [env.ComSpec, path.join(system32, "cmd.exe")].find(
      (p): p is string => typeof p === "string" && p.length > 0 && fs.existsSync(p),
    );
    if (cmdPath) {
      shells.push({
        id: "cmd",
        label: "Command Prompt (cmd)",
        executable: cmdPath,
        kind: "cmd",
        isDefault: shells.length === 0,
      });
    }

    const wslPath = path.join(system32, "wsl.exe");
    if (fs.existsSync(wslPath)) {
      shells.push({ id: "wsl", label: "WSL (Linux)", executable: wslPath, kind: "wsl", isDefault: false });
    }
    return shells;
  }

  const seenPaths = new Set<string>();
  const addPosix = (id: string, label: string, executable: string, kind: SshLocalShellKind, isDefault: boolean) => {
    if (seenPaths.has(executable) || !fs.existsSync(executable)) return;
    seenPaths.add(executable);
    shells.push({ id, label, executable, kind, isDefault });
  };

  const envShell = env.SHELL?.trim();
  if (envShell && path.isAbsolute(envShell) && fs.existsSync(envShell)) {
    const base = path.basename(envShell).toLowerCase();
    const kind = POSIX_ALLOWLIST_KINDS[base];
    if (kind) addPosix(kind, `${base} (默认)`, envShell, kind, true);
  }

  addPosix("zsh", "Zsh (/bin/zsh)", "/bin/zsh", "zsh", shells.length === 0);
  addPosix("bash", "Bash (/bin/bash)", "/bin/bash", "bash", shells.length === 0);
  addPosix("sh", "POSIX sh (/bin/sh)", "/bin/sh", "sh", shells.length === 0);
  return shells;
}

function buildShellArgs(kind: SshLocalShellKind): string[] {
  if (kind === "pwsh" || kind === "powershell") return ["-NoLogo", "-NoExit", "-Command", "-"];
  if (kind === "cmd") return ["/Q"];
  if (kind === "wsl") return [];
  return ["-i"];
}

function resolveSafeCwd(requested?: string): string {
  const trimmed = requested?.trim();
  if (trimmed) {
    try {
      if (fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory()) return trimmed;
    } catch {
      // fallback to homedir
    }
  }
  return os.homedir();
}

interface ActiveLocalShell {
  sessionId: string;
  child: ChildProcessWithoutNullStreams;
  jobId?: string;
  exited: boolean;
}

export interface LocalPtyRuntime {
  handleMessage(msg: PtyWorkerInboundMessage): void;
  dispose(): void;
}

/**
 * Isolated local shell runtime shared between Electron Utility Process mode
 * (`process.parentPort`) and in-process fallback mode for unit tests.
 */
export function createLocalPtyRuntime(
  emitEvent: (event: SshLocalShellEvent) => void,
): LocalPtyRuntime {
  const sessions = new Map<string, ActiveLocalShell>();
  const native = getNativeBridge();

  const cleanup = (sessionId: string) => {
    const active = sessions.get(sessionId);
    if (!active) return;
    sessions.delete(sessionId);
    if (active.jobId) {
      native.closeProcessJob(active.jobId);
      active.jobId = undefined;
    }
  };

  const closeSession = (sessionId: string) => {
    const active = sessions.get(sessionId);
    if (!active) return;
    try {
      if (!active.child.stdin.destroyed) active.child.stdin.end();
    } catch {
      // ignore stdin close errors
    }
    if (active.jobId) {
      native.closeProcessJob(active.jobId);
      active.jobId = undefined;
    }
    try {
      if (!active.exited) active.child.kill();
    } catch {
      // ignore kill errors
    }
    sessions.delete(sessionId);
  };

  const openSession = (sessionId: string, shellId: string, cwd?: string) => {
    closeSession(sessionId);

    const spec = detectLocalShells().find((s) => s.id === shellId);
    if (!spec) {
      emitEvent({ sessionId, kind: "error", message: `Blocked or unknown local shellId: ${shellId}` });
      return;
    }

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(spec.executable, buildShellArgs(spec.kind), {
        cwd: resolveSafeCwd(cwd),
        env: { ...process.env, TERM: process.env.TERM || "xterm-256color", PYTHONIOENCODING: "utf-8" },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      emitEvent({ sessionId, kind: "error", message: err instanceof Error ? err.message : String(err) });
      return;
    }

    // Bind Windows child into KILL_ON_JOB_CLOSE Win32 Job Object to prevent orphan processes.
    const jobId =
      process.platform === "win32" && typeof child.pid === "number"
        ? native.createProcessJob(child.pid, true)
        : undefined;

    const record: ActiveLocalShell = { sessionId, child, jobId, exited: false };
    sessions.set(sessionId, record);

    const forwardChunk = (chunk: Buffer) => {
      if (chunk.length === 0) return;
      emitEvent({ sessionId, kind: "data", dataBase64: chunk.toString("base64") });
    };
    child.stdout.on("data", forwardChunk);
    child.stderr.on("data", forwardChunk);

    child.on("error", (err) => emitEvent({ sessionId, kind: "error", message: err.message }));
    child.on("close", (code) => {
      if (record.exited) return;
      record.exited = true;
      cleanup(sessionId);
      emitEvent({ sessionId, kind: "exit", exitCode: typeof code === "number" ? code : null });
    });
  };

  const writeSession = (sessionId: string, dataBase64: string) => {
    const active = sessions.get(sessionId);
    if (!active || active.exited || active.child.stdin.destroyed) return;
    try {
      active.child.stdin.write(Buffer.from(dataBase64, "base64"));
    } catch (err) {
      emitEvent({ sessionId, kind: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  const dispose = () => {
    for (const id of [...sessions.keys()]) closeSession(id);
  };

  return {
    handleMessage(msg: PtyWorkerInboundMessage) {
      if (msg.type === "open") openSession(msg.sessionId, msg.shellId, msg.cwd);
      else if (msg.type === "write") writeSession(msg.sessionId, msg.dataBase64);
      else if (msg.type === "close") closeSession(msg.sessionId);
      else if (msg.type === "dispose") dispose();
    },
    dispose,
  };
}

if (process.parentPort) {
  const post = (msg: PtyWorkerOutboundMessage) => process.parentPort?.postMessage(msg);
  const runtime = createLocalPtyRuntime((event) => post({ type: "event", event }));
  process.parentPort.on("message", (evt) => runtime.handleMessage(evt.data as PtyWorkerInboundMessage));
  process.on("SIGTERM", () => runtime.dispose());
  process.on("SIGINT", () => runtime.dispose());
  post({ type: "ready" });
}

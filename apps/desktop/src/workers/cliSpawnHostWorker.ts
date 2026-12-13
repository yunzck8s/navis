import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { getNativeBridge } from "../main/nativeBridge.js";
import { resolveClaudeBinary, resolveCodexBinary } from "./cliBinaryResolver.js";
import {
  buildClaudeCliArgs,
  ClaudeControlProtocol,
} from "./protocol/claudeControlProtocol.js";
import {
  buildCodexAppServerArgs,
  CodexAppServerProtocol,
} from "./protocol/codexAppServerProtocol.js";
import type {
  CliWorkerInboundMessage,
  CliWorkerOutboundMessage,
} from "./workerMessages.js";

interface ManagedProcess {
  sessionId: string;
  harness: "claude" | "codex";
  child: ChildProcessWithoutNullStreams;
  jobId?: string;
  tempMcpFile?: string;
  stderr: string;
  claude?: ClaudeControlProtocol;
  codex?: CodexAppServerProtocol;
  initReady: Promise<void>;
}

const activeSessions = new Map<string, ManagedProcess>();
const native = getNativeBridge();

function post(msg: CliWorkerOutboundMessage): void {
  if (process.parentPort) {
    process.parentPort.postMessage(msg);
  }
}

function cleanupSession(sessionId: string): void {
  const proc = activeSessions.get(sessionId);
  if (!proc) return;
  activeSessions.delete(sessionId);
  if (proc.jobId) {
    native.closeProcessJob(proc.jobId);
  }
  if (proc.tempMcpFile) {
    try {
      fs.unlinkSync(proc.tempMcpFile);
    } catch {
      // ignore temp file cleanup errors
    }
  }
}

function startSession(
  msg: Extract<CliWorkerInboundMessage, { type: "start_session" }>,
): void {
  // Replace any stale worker handle for this session
  stopSession(msg.sessionId);

  const emitEvent = (event: Extract<CliWorkerOutboundMessage, { type: "event" }>["event"]) => {
    post({ type: "event", event });
  };

  if (msg.harness === "claude") {
    const launch = resolveClaudeBinary();
    if (!launch) {
      emitEvent({
        type: "error",
        sessionId: msg.sessionId,
        timestamp: new Date().toISOString(),
        code: "CLI_NOT_FOUND",
        message:
          "Claude Code CLI (`claude`) was not found on PATH. Install it with `npm install -g @anthropic-ai/claude-code`.",
      });
      return;
    }

    let tempMcpFile: string | undefined;
    if (msg.mcpServers && Object.keys(msg.mcpServers).length > 0) {
      tempMcpFile = path.join(
        os.tmpdir(),
        `navis-mcp-${msg.sessionId}-${Date.now()}.json`,
      );
      fs.writeFileSync(
        tempMcpFile,
        JSON.stringify({ mcpServers: msg.mcpServers }, null, 2),
        { mode: 0o600 },
      );
    }

    const cliArgs = buildClaudeCliArgs({
      model: msg.model,
      permissionMode: msg.permissionMode,
      resumeSessionId: msg.resumeSessionId,
      mcpConfigPath: tempMcpFile,
      appendSystemPrompt: [msg.appendSystemPrompt, msg.skillsPrompt]
        .filter(Boolean)
        .join("\n\n"),
    });

    const child = spawn(launch.command, [...launch.prefixArgs, ...cliArgs], {
      cwd: msg.cwd,
      env: { ...process.env, ENABLE_TOOL_SEARCH: "false", ...msg.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const jobId =
      typeof child.pid === "number"
        ? native.createProcessJob(child.pid, true)
        : undefined;

    const protocol = new ClaudeControlProtocol(msg.sessionId, {
      writeLine: (line) => {
        if (!child.stdin.destroyed) {
          child.stdin.write(`${line}\n`);
        }
      },
      emitEvent,
    });

    const initReady = protocol
      .sendInitialize({
        mcpServers: msg.mcpServers,
        appendSystemPrompt: msg.appendSystemPrompt,
        skillsPrompt: msg.skillsPrompt,
        permissionMode: msg.permissionMode,
      })
      .then(() => undefined)
      .catch((err) => {
        // Older CLI builds may not respond to control_request initialize immediately
        emitEvent({
          type: "error",
          sessionId: msg.sessionId,
          timestamp: new Date().toISOString(),
          code: "INIT_WARN",
          message: `Initialize handshake warning: ${err instanceof Error ? err.message : String(err)}`,
        });
      });

    const managed: ManagedProcess = {
      sessionId: msg.sessionId,
      harness: "claude",
      child,
      jobId,
      tempMcpFile,
      stderr: "",
      claude: protocol,
      initReady,
    };
    activeSessions.set(msg.sessionId, managed);

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => protocol.handleLine(line));

    child.stderr.on("data", (chunk: Buffer) => {
      managed.stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      emitEvent({
        type: "error",
        sessionId: msg.sessionId,
        timestamp: new Date().toISOString(),
        code: "SPAWN_ERROR",
        message: err.message,
      });
    });

    child.on("close", (code) => {
      protocol.failAllPending(`Claude CLI exited with code ${code ?? "null"}`);
      const stderr = managed.stderr.trim();
      cleanupSession(msg.sessionId);
      post({ type: "session_exited", sessionId: msg.sessionId, code, stderr });
    });
    return;
  }

  // Codex app-server harness
  const launch = resolveCodexBinary();
  if (!launch) {
    emitEvent({
      type: "error",
      sessionId: msg.sessionId,
      timestamp: new Date().toISOString(),
      code: "CLI_NOT_FOUND",
      message:
        "OpenAI Codex CLI (`codex`) was not found on PATH. Install it with `npm install -g @openai/codex`.",
    });
    return;
  }

  const cliArgs = buildCodexAppServerArgs({
    mcpUrl: msg.mcpUrl,
    mcpBearerEnvVar: msg.mcpBearerEnvVar,
  });

  const child = spawn(launch.command, [...launch.prefixArgs, ...cliArgs], {
    cwd: msg.cwd,
    env: { ...process.env, ...msg.env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const jobId =
    typeof child.pid === "number"
      ? native.createProcessJob(child.pid, true)
      : undefined;

  const protocol = new CodexAppServerProtocol(msg.sessionId, {
    writeLine: (line) => {
      if (!child.stdin.destroyed) {
        child.stdin.write(`${line}\n`);
      }
    },
    emitEvent,
  });

  const initReady = protocol
    .initialize({
      model: msg.model,
      permissionMode: msg.permissionMode,
      cwd: msg.cwd,
    })
    .then(() => undefined)
    .catch((err) => {
      emitEvent({
        type: "error",
        sessionId: msg.sessionId,
        timestamp: new Date().toISOString(),
        code: "CODEX_INIT_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    });

  const managed: ManagedProcess = {
    sessionId: msg.sessionId,
    harness: "codex",
    child,
    jobId,
    stderr: "",
    codex: protocol,
    initReady,
  };
  activeSessions.set(msg.sessionId, managed);

  const rl = readline.createInterface({ input: child.stdout });
  rl.on("line", (line) => protocol.handleLine(line));

  child.stderr.on("data", (chunk: Buffer) => {
    managed.stderr += chunk.toString("utf8");
  });

  child.on("close", (code) => {
    protocol.failAllPending(`Codex app-server exited with code ${code ?? "null"}`);
    const stderr = managed.stderr.trim();
    cleanupSession(msg.sessionId);
    post({ type: "session_exited", sessionId: msg.sessionId, code, stderr });
  });
}

function stopSession(sessionId: string): void {
  const proc = activeSessions.get(sessionId);
  if (!proc) return;
  try {
    if (proc.claude) {
      void proc.claude.sendEndSession().catch(() => undefined);
    }
    proc.child.stdin.end();
  } catch {
    // ignore
  }
  if (proc.jobId) {
    native.terminateProcessJob(proc.jobId, 0);
  } else {
    proc.child.kill();
  }
  cleanupSession(sessionId);
}

async function handleMessage(msg: CliWorkerInboundMessage): Promise<void> {
  switch (msg.type) {
    case "start_session":
      startSession(msg);
      return;
    case "send_message": {
      const proc = activeSessions.get(msg.sessionId);
      if (!proc) return;
      await proc.initReady;
      if (proc.claude) {
        proc.claude.sendUserMessage(msg.text, msg.attachments);
      } else if (proc.codex) {
        await proc.codex.sendTurn(msg.text);
      }
      return;
    }
    case "interrupt": {
      const proc = activeSessions.get(msg.sessionId);
      if (!proc) return;
      if (proc.claude) {
        await proc.claude.sendInterrupt().catch(() => undefined);
      } else if (proc.codex) {
        await proc.codex.interrupt();
      }
      return;
    }
    case "set_model": {
      const proc = activeSessions.get(msg.sessionId);
      if (proc?.claude) {
        await proc.claude.sendSetModel(msg.model).catch(() => undefined);
      }
      return;
    }
    case "set_permission_mode": {
      const proc = activeSessions.get(msg.sessionId);
      if (proc?.claude) {
        await proc.claude.sendSetPermissionMode(msg.mode).catch(() => undefined);
      }
      return;
    }
    case "approval_decision": {
      const proc = activeSessions.get(msg.sessionId);
      if (!proc) return;
      if (proc.claude) {
        proc.claude.respondToToolApproval(msg.approvalId, msg.decision, {
          updatedInput: msg.updatedInput,
          reason: msg.reason,
        });
      } else if (proc.codex) {
        proc.codex.respondToApproval(msg.approvalId, msg.decision);
      }
      return;
    }
    case "dialog_answer": {
      const proc = activeSessions.get(msg.sessionId);
      if (proc?.claude) {
        proc.claude.respondToUserDialog(msg.dialogId, {
          selectedValues: msg.selectedValues,
          customText: msg.customText,
          cancelled: msg.cancelled,
        });
      }
      return;
    }
    case "stop_session":
      stopSession(msg.sessionId);
      return;
  }
}

if (process.parentPort) {
  process.parentPort.on("message", (evt) => {
    void handleMessage(evt.data as CliWorkerInboundMessage);
  });
  post({ type: "ready" });
}

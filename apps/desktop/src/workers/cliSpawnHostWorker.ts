import { randomUUID } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { INTERNAL_AUTO_ALLOW_MCP_TOOLS } from "../main/internalMcp/sdkMcpHost.js";
import { getNativeBridge } from "../main/nativeBridge.js";
import { resolveClaudeBinary, resolveCodexBinary } from "./cliBinaryResolver.js";
import {
  buildClaudeCliArgs,
  ClaudeControlProtocol,
} from "./protocol/claudeControlProtocol.js";
import {
  buildCodexAppServerArgs,
  CodexAppServerProtocol,
  mapEffortToCodex,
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
const pendingMcpRequests = new Map<
  string,
  {
    sessionId: string;
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
  }
>();
const native = getNativeBridge();

/**
 * Clones `baseEnv`, deletes every key listed in `unsetKeys` (case-insensitively
 * on Windows), and then applies explicit `overrides`. Prevents host ambient
 * credentials (e.g. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) from leaking into
 * Track 1/2/3 child CLIs.
 */
export function buildChildSpawnEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides: Record<string, string>,
  unsetKeys: string[] = [],
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...baseEnv };
  if (unsetKeys.length > 0) {
    if (platform === "win32") {
      const dropLower = new Set(unsetKeys.map((k) => k.toLowerCase()));
      for (const existingKey of Object.keys(result)) {
        if (dropLower.has(existingKey.toLowerCase())) {
          delete result[existingKey];
        }
      }
    } else {
      for (const key of unsetKeys) {
        delete result[key];
      }
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    result[k] = v;
  }
  return result;
}

function post(msg: CliWorkerOutboundMessage): void {
  if (process.parentPort) {
    process.parentPort.postMessage(msg);
  }
}

function cleanupSession(sessionId: string): void {
  const proc = activeSessions.get(sessionId);
  if (!proc) return;
  activeSessions.delete(sessionId);
  for (const [reqId, pending] of pendingMcpRequests.entries()) {
    if (pending.sessionId === sessionId) {
      pendingMcpRequests.delete(reqId);
      pending.reject(new Error(`Session ${sessionId} exited during MCP call`));
    }
  }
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

function forwardMcpToMain(
  sessionId: string,
  serverName: string,
  message: unknown,
): Promise<unknown> {
  const requestId = `mcp-${randomUUID()}`;
  return new Promise((resolve, reject) => {
    pendingMcpRequests.set(requestId, { sessionId, resolve, reject });
    post({
      type: "mcp_request",
      requestId,
      sessionId,
      serverName,
      message,
    });
  });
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
    const launch = resolveClaudeBinary(msg.claudeBinPath);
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
      thinkingEnabled: msg.thinkingEnabled,
      thinkingEffort: msg.thinkingEffort,
      appendSystemPrompt: [msg.appendSystemPrompt, msg.skillsPrompt]
        .filter(Boolean)
        .join("\n\n"),
    });

    const child = spawn(launch.command, [...launch.prefixArgs, ...cliArgs], {
      cwd: msg.cwd,
      env: buildChildSpawnEnv(
        process.env,
        { ENABLE_TOOL_SEARCH: "false", ...msg.env },
        msg.unsetKeys,
      ),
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
      initialPermissionMode: msg.permissionMode,
      autoAllowTools: INTERNAL_AUTO_ALLOW_MCP_TOOLS,
      handleMcpMessage: (serverName, message) =>
        forwardMcpToMain(msg.sessionId, serverName, message),
    });

    const initReady = protocol
      .sendInitialize({
        mcpServers: msg.mcpServers,
        sdkMcpServers: msg.sdkMcpServers,
        sdkMcpServerManifests: msg.sdkMcpServerManifests,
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
  const launch = resolveCodexBinary(msg.codexBinPath);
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
    env: buildChildSpawnEnv(process.env, msg.env, msg.unsetKeys),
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
        await proc.codex.sendTurn(msg.text, {
          effort: mapEffortToCodex(msg.thinkingEnabled, msg.thinkingEffort),
        });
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
    case "set_thinking_config": {
      const proc = activeSessions.get(msg.sessionId);
      if (proc?.claude) {
        await proc.initReady;
        await proc.claude
          .sendThinkingConfig(msg.thinkingEnabled, msg.thinkingEffort)
          .catch(() => undefined);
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
    case "mcp_response": {
      const pending = pendingMcpRequests.get(msg.requestId);
      if (!pending) return;
      pendingMcpRequests.delete(msg.requestId);
      if (msg.error) {
        pending.reject(new Error(msg.error));
      } else {
        pending.resolve(msg.response);
      }
      return;
    }
    case "mcp_set_servers": {
      const proc = activeSessions.get(msg.sessionId);
      if (proc?.claude) {
        await proc.claude.sendMcpSetServers(msg.servers).catch(() => undefined);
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

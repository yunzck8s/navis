import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import { getNativeBridge } from "../main/nativeBridge.js";
import type {
  McpWorkerInboundMessage,
  McpWorkerOutboundMessage,
} from "./workerMessages.js";

interface SupervisedMcp {
  serverId: string;
  transport: "stdio" | "http";
  child?: ChildProcessWithoutNullStreams;
  jobId?: string;
  url?: string;
  toolCount: number;
}

const servers = new Map<string, SupervisedMcp>();
const native = getNativeBridge();

function post(msg: McpWorkerOutboundMessage): void {
  if (process.parentPort) {
    process.parentPort.postMessage(msg);
  }
}

async function probeHttpMcp(serverId: string, url: string): Promise<void> {
  post({ type: "server_status", serverId, status: "starting", toolCount: 0 });
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "navis-mcp-supervisor", version: "0.2.0" },
        },
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      post({
        type: "server_status",
        serverId,
        status: "error",
        toolCount: 0,
        lastError: `HTTP ${res.status}`,
      });
      return;
    }
    post({ type: "server_status", serverId, status: "connected", toolCount: 0 });
  } catch (err) {
    post({
      type: "server_status",
      serverId,
      status: "error",
      toolCount: 0,
      lastError: err instanceof Error ? err.message : String(err),
    });
  }
}

function startStdioMcp(
  msg: Extract<McpWorkerInboundMessage, { type: "start_server" }>,
): void {
  stopServer(msg.serverId);
  if (!msg.command) {
    post({
      type: "server_status",
      serverId: msg.serverId,
      status: "error",
      toolCount: 0,
      lastError: "Missing stdio command",
    });
    return;
  }

  post({
    type: "server_status",
    serverId: msg.serverId,
    status: "starting",
    toolCount: 0,
  });

  const child = spawn(msg.command, msg.args ?? [], {
    env: { ...process.env, ...(msg.env ?? {}) },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const jobId =
    typeof child.pid === "number"
      ? native.createProcessJob(child.pid, true)
      : undefined;

  const entry: SupervisedMcp = {
    serverId: msg.serverId,
    transport: "stdio",
    child,
    jobId,
    toolCount: 0,
  };
  servers.set(msg.serverId, entry);

  const rl = readline.createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    try {
      const parsed = JSON.parse(line) as {
        id?: number;
        result?: { tools?: unknown[] };
      };
      if (parsed.id === 1) {
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
        );
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
        );
      } else if (parsed.id === 2) {
        entry.toolCount = Array.isArray(parsed.result?.tools)
          ? parsed.result.tools.length
          : 0;
        post({
          type: "server_status",
          serverId: msg.serverId,
          status: "connected",
          toolCount: entry.toolCount,
        });
      }
    } catch {
      // ignore non-JSON log lines on stdout
    }
  });

  child.on("error", (err) => {
    post({
      type: "server_status",
      serverId: msg.serverId,
      status: "error",
      toolCount: 0,
      lastError: err.message,
    });
  });

  child.on("close", (code) => {
    if (servers.get(msg.serverId)?.child === child) {
      servers.delete(msg.serverId);
      post({
        type: "server_status",
        serverId: msg.serverId,
        status: code === 0 ? "stopped" : "error",
        toolCount: 0,
        lastError: code && code !== 0 ? `Exited with code ${code}` : undefined,
      });
    }
  });

  // Send MCP JSON-RPC initialize handshake
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "navis-mcp-supervisor", version: "0.2.0" },
      },
    })}\n`,
  );
}

function stopServer(serverId: string): void {
  const entry = servers.get(serverId);
  if (!entry) return;
  servers.delete(serverId);
  if (entry.jobId) {
    native.terminateProcessJob(entry.jobId, 0);
  } else {
    entry.child?.kill();
  }
  post({ type: "server_status", serverId, status: "stopped", toolCount: 0 });
}

async function handleMessage(msg: McpWorkerInboundMessage): Promise<void> {
  switch (msg.type) {
    case "start_server":
      if (msg.transport === "http" && msg.url) {
        servers.set(msg.serverId, {
          serverId: msg.serverId,
          transport: "http",
          url: msg.url,
          toolCount: 0,
        });
        await probeHttpMcp(msg.serverId, msg.url);
      } else {
        startStdioMcp(msg);
      }
      return;
    case "stop_server":
      stopServer(msg.serverId);
      return;
    case "health_check": {
      const entry = servers.get(msg.serverId);
      if (entry?.transport === "http" && entry.url) {
        await probeHttpMcp(msg.serverId, entry.url);
      }
      return;
    }
  }
}

if (process.parentPort) {
  process.parentPort.on("message", (evt) => {
    void handleMessage(evt.data as McpWorkerInboundMessage);
  });
  post({ type: "ready" });
}

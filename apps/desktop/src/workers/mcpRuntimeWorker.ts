import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type { McpToolInfo } from "@navis/ipc-contract";
import { getNativeBridge } from "../main/nativeBridge.js";
import type {
  McpWorkerInboundMessage,
  McpWorkerOutboundMessage,
} from "./workerMessages.js";

interface PendingStdioRpc {
  origId: unknown;
  resolve: (response: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface SupervisedMcp {
  serverId: string;
  name: string;
  transport: "stdio" | "http";
  child?: ChildProcessWithoutNullStreams;
  jobId?: string;
  url?: string;
  env?: Record<string, string>;
  httpSessionId?: string;
  initializeResult?: Record<string, unknown>;
  toolCount: number;
  tools: McpToolInfo[];
  nextRpcId: number;
  pendingRpcs: Map<number, PendingStdioRpc>;
}

const servers = new Map<string, SupervisedMcp>();
const native = getNativeBridge();
const MCP_RPC_TIMEOUT_MS = 30_000;

function post(msg: McpWorkerOutboundMessage): void {
  if (process.parentPort) {
    process.parentPort.postMessage(msg);
  }
}

function normalizeToolList(rawTools: unknown): McpToolInfo[] {
  if (!Array.isArray(rawTools)) return [];
  const out: McpToolInfo[] = [];
  for (const item of rawTools) {
    if (item && typeof item === "object" && "name" in item) {
      const name = String((item as { name?: unknown }).name ?? "").trim();
      if (!name) continue;
      const desc =
        typeof (item as { description?: unknown }).description === "string"
          ? (item as { description: string }).description
          : undefined;
      out.push({ name, ...(desc ? { description: desc } : {}) });
    }
  }
  return out;
}

export function parseStreamableHttpBody(
  contentType: string,
  bodyText: string,
): Record<string, unknown> | null {
  const trimmed = bodyText.trim();
  if (!trimmed) return null;

  if (contentType.includes("text/event-stream") || trimmed.startsWith("data:") || trimmed.startsWith("event:")) {
    const blocks = trimmed.split(/\r?\n\r?\n/);
    let lastJson: Record<string, unknown> | null = null;
    for (const block of blocks) {
      const dataLines = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim());
      if (dataLines.length === 0) continue;
      const joined = dataLines.join("\n").trim();
      if (!joined || joined === "[DONE]") continue;
      try {
        const parsed = JSON.parse(joined) as Record<string, unknown>;
        if (parsed && typeof parsed === "object") {
          lastJson = parsed;
        }
      } catch {
        // Ignore partial or non-JSON SSE event
      }
    }
    return lastJson;
  }

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function buildHttpHeaders(entry: SupervisedMcp): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (entry.httpSessionId) {
    headers["Mcp-Session-Id"] = entry.httpSessionId;
  }
  if (entry.env) {
    for (const [k, v] of Object.entries(entry.env)) {
      const lower = k.toLowerCase();
      if (lower === "authorization") {
        headers.Authorization = v;
      } else if (lower === "x-api-key") {
        headers["X-API-Key"] = v;
      } else if (lower.startsWith("header_")) {
        const headerName = k.slice("header_".length).replace(/_/g, "-");
        if (headerName) headers[headerName] = v;
      }
    }
  }
  return headers;
}

async function postHttpJsonRpc(
  entry: SupervisedMcp,
  payload: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  if (!entry.url) {
    throw new Error("Missing HTTP MCP URL");
  }
  const res = await fetch(entry.url, {
    method: "POST",
    headers: buildHttpHeaders(entry),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const sessHeader = res.headers.get("mcp-session-id");
  if (sessHeader) {
    entry.httpSessionId = sessHeader;
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`.trim());
  }

  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  const text = await res.text();
  if (!text.trim()) {
    return {
      jsonrpc: "2.0",
      id: "id" in payload ? payload.id : 0,
      result: {},
    };
  }
  const parsed = parseStreamableHttpBody(contentType, text);
  if (!parsed) {
    throw new Error("Invalid JSON-RPC response from HTTP MCP server");
  }
  return parsed;
}

async function probeHttpMcp(entry: SupervisedMcp): Promise<void> {
  post({
    type: "server_status",
    serverId: entry.serverId,
    status: "starting",
    toolCount: 0,
    tools: [],
  });
  try {
    const initResp = await postHttpJsonRpc(
      entry,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "navis-mcp-supervisor", version: "0.2.0" },
        },
      },
      8_000,
    );
    if (initResp.result && typeof initResp.result === "object") {
      entry.initializeResult = initResp.result as Record<string, unknown>;
    }

    // Best-effort initialized notification
    await postHttpJsonRpc(
      entry,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      5_000,
    ).catch(() => undefined);

    const listResp = await postHttpJsonRpc(
      entry,
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      8_000,
    ).catch(() => null);

    const resultObj =
      listResp?.result && typeof listResp.result === "object"
        ? (listResp.result as { tools?: unknown })
        : undefined;
    const tools = normalizeToolList(resultObj?.tools);
    entry.tools = tools;
    entry.toolCount = tools.length;

    post({
      type: "server_status",
      serverId: entry.serverId,
      status: "connected",
      toolCount: tools.length,
      tools,
    });
  } catch (err) {
    post({
      type: "server_status",
      serverId: entry.serverId,
      status: "error",
      toolCount: 0,
      tools: [],
      lastError: err instanceof Error ? err.message : String(err),
    });
  }
}

function sendStdioRpc(
  entry: SupervisedMcp,
  message: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const child = entry.child;
  if (!child || child.stdin.destroyed) {
    return Promise.reject(new Error(`Stdio MCP "${entry.name}" is not running`));
  }

  const isNotification =
    !("id" in message) || message.id === undefined || message.id === null;
  if (isNotification) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
    return Promise.resolve({ jsonrpc: "2.0", result: {}, id: 0 });
  }

  const origId = message.id;
  const internalId = ++entry.nextRpcId;
  const outgoing = { ...message, id: internalId };

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      entry.pendingRpcs.delete(internalId);
      reject(
        new Error(
          `MCP tool/RPC timeout (${MCP_RPC_TIMEOUT_MS}ms) on server "${entry.name}"`,
        ),
      );
    }, MCP_RPC_TIMEOUT_MS);

    entry.pendingRpcs.set(internalId, { origId, resolve, reject, timer });
    child.stdin.write(`${JSON.stringify(outgoing)}\n`);
  });
}

function startStdioMcp(
  msg: Extract<McpWorkerInboundMessage, { type: "start_server" | "reload_server" }>,
): void {
  stopServer(msg.serverId);
  if (!msg.command) {
    post({
      type: "server_status",
      serverId: msg.serverId,
      status: "error",
      toolCount: 0,
      tools: [],
      lastError: "Missing stdio command",
    });
    return;
  }

  post({
    type: "server_status",
    serverId: msg.serverId,
    status: "starting",
    toolCount: 0,
    tools: [],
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
    name: msg.name,
    transport: "stdio",
    child,
    jobId,
    env: msg.env,
    toolCount: 0,
    tools: [],
    nextRpcId: 10,
    pendingRpcs: new Map(),
  };
  servers.set(msg.serverId, entry);

  const rl = readline.createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      const id = parsed.id;
      if (typeof id === "number" && entry.pendingRpcs.has(id)) {
        const pending = entry.pendingRpcs.get(id)!;
        entry.pendingRpcs.delete(id);
        clearTimeout(pending.timer);
        pending.resolve({ ...parsed, id: pending.origId });
        return;
      }

      if (id === 1) {
        if (parsed.result && typeof parsed.result === "object") {
          entry.initializeResult = parsed.result as Record<string, unknown>;
        }
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
        );
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
        );
      } else if (id === 2) {
        const resObj =
          parsed.result && typeof parsed.result === "object"
            ? (parsed.result as { tools?: unknown })
            : undefined;
        const tools = normalizeToolList(resObj?.tools);
        entry.tools = tools;
        entry.toolCount = tools.length;
        post({
          type: "server_status",
          serverId: msg.serverId,
          status: "connected",
          toolCount: tools.length,
          tools,
        });
      }
    } catch {
      // ignore non-JSON log lines on stdout
    }
  });

  child.on("error", (err) => {
    for (const [id, pending] of entry.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      pending.reject(err);
      entry.pendingRpcs.delete(id);
    }
    post({
      type: "server_status",
      serverId: msg.serverId,
      status: "error",
      toolCount: 0,
      tools: [],
      lastError: err.message,
    });
  });

  child.on("close", (code) => {
    for (const [id, pending] of entry.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`Stdio MCP "${entry.name}" exited (code ${code ?? "null"})`));
      entry.pendingRpcs.delete(id);
    }
    if (servers.get(msg.serverId)?.child === child) {
      servers.delete(msg.serverId);
      post({
        type: "server_status",
        serverId: msg.serverId,
        status: code === 0 ? "stopped" : "error",
        toolCount: 0,
        tools: [],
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
  for (const [id, pending] of entry.pendingRpcs.entries()) {
    clearTimeout(pending.timer);
    pending.reject(new Error(`MCP server "${entry.name}" was stopped`));
    entry.pendingRpcs.delete(id);
  }
  if (entry.jobId) {
    native.terminateProcessJob(entry.jobId, 0);
  } else {
    entry.child?.kill();
  }
  post({
    type: "server_status",
    serverId,
    status: "stopped",
    toolCount: 0,
    tools: [],
  });
}

async function handleMcpRpc(
  msg: Extract<McpWorkerInboundMessage, { type: "mcp_rpc" }>,
): Promise<void> {
  const entry = servers.get(msg.serverId);
  const rpcMsg = msg.message;
  const reqId = "id" in rpcMsg ? rpcMsg.id : null;
  const method = typeof rpcMsg.method === "string" ? rpcMsg.method : "";

  if (!entry) {
    post({
      type: "mcp_rpc_response",
      rpcId: msg.rpcId,
      response: {
        jsonrpc: "2.0",
        id: reqId,
        error: {
          code: -32000,
          message: `External MCP server "${msg.serverId}" is not running`,
        },
      },
    });
    return;
  }

  if (method === "notifications/initialized" || reqId === undefined || reqId === null) {
    post({
      type: "mcp_rpc_response",
      rpcId: msg.rpcId,
      response: { jsonrpc: "2.0", result: {}, id: 0 },
    });
    return;
  }

  if (method === "initialize" && entry.initializeResult) {
    post({
      type: "mcp_rpc_response",
      rpcId: msg.rpcId,
      response: {
        jsonrpc: "2.0",
        id: reqId,
        result: entry.initializeResult,
      },
    });
    return;
  }

  try {
    const response =
      entry.transport === "http"
        ? await postHttpJsonRpc(entry, rpcMsg, MCP_RPC_TIMEOUT_MS)
        : await sendStdioRpc(entry, rpcMsg);
    post({
      type: "mcp_rpc_response",
      rpcId: msg.rpcId,
      response,
    });
  } catch (err) {
    post({
      type: "mcp_rpc_response",
      rpcId: msg.rpcId,
      response: {
        jsonrpc: "2.0",
        id: reqId,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      },
    });
  }
}

async function handleMessage(msg: McpWorkerInboundMessage): Promise<void> {
  switch (msg.type) {
    case "start_server":
    case "reload_server":
      if (msg.transport === "http" && msg.url) {
        stopServer(msg.serverId);
        const entry: SupervisedMcp = {
          serverId: msg.serverId,
          name: msg.name,
          transport: "http",
          url: msg.url,
          env: msg.env,
          toolCount: 0,
          tools: [],
          nextRpcId: 10,
          pendingRpcs: new Map(),
        };
        servers.set(msg.serverId, entry);
        await probeHttpMcp(entry);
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
        await probeHttpMcp(entry);
      }
      return;
    }
    case "mcp_rpc":
      await handleMcpRpc(msg);
      return;
  }
}

if (process.parentPort) {
  process.parentPort.on("message", (evt) => {
    void handleMessage(evt.data as McpWorkerInboundMessage);
  });
  post({ type: "ready" });
}

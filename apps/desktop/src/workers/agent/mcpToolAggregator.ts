import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import { jsonSchema, type ToolSet, tool } from "ai";
import type { SessionMcpRuntimeConfig } from "../workerMessages.js";
import {
  evaluateToolRisk,
  type McpToolAnnotations,
  type ToolPolicyContext,
} from "./toolRiskPolicy.js";
import type { AgentHostBridge } from "./types.js";

interface RpcToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: McpToolAnnotations;
}

interface AggregatedToolRecord {
  qualifiedName: string;
  serverName: string;
  source: "navis" | "internal" | "external";
  annotations?: McpToolAnnotations;
  toolDef: ToolSet[string];
}

export interface McpToolAggregatorOptions {
  sessionId: string;
  bridge: AgentHostBridge;
  getPolicyContext: (annotations?: McpToolAnnotations) => ToolPolicyContext;
  /** Injectable factory for unit testing `@ai-sdk/mcp` HTTP connections. */
  createHttpClient?: typeof createMCPClient;
}

/**
 * Normalizes MCP JSON Schema so Anthropic, Google Gemini, and domestic
 * Anthropic-compatible upstreams never reject empty `{ type: "object" }`
 * definitions lacking `properties`.
 */
export function normalizeMcpInputSchema(
  raw: unknown,
): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      type: "object",
      properties: {},
    };
  }

  const obj = { ...(raw as Record<string, unknown>) };
  if (obj.type !== "object") {
    obj.type = "object";
  }
  if (
    !obj.properties ||
    typeof obj.properties !== "object" ||
    Array.isArray(obj.properties)
  ) {
    obj.properties = {};
  }
  return obj;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function parseAnnotations(raw: unknown): McpToolAnnotations | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const out: McpToolAnnotations = {};
  if (typeof obj.title === "string") out.title = obj.title;
  if (typeof obj.readOnlyHint === "boolean") out.readOnlyHint = obj.readOnlyHint;
  if (typeof obj.destructiveHint === "boolean") {
    out.destructiveHint = obj.destructiveHint;
  }
  if (typeof obj.idempotentHint === "boolean") {
    out.idempotentHint = obj.idempotentHint;
  }
  if (typeof obj.openWorldHint === "boolean") {
    out.openWorldHint = obj.openWorldHint;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function formatMcpContent(raw: unknown): { text: string; isError: boolean } {
  if (typeof raw === "string") {
    return { text: raw, isError: false };
  }
  if (!raw || typeof raw !== "object") {
    return { text: raw == null ? "" : String(raw), isError: false };
  }
  const obj = raw as Record<string, unknown>;
  const isError = Boolean(obj.isError);
  if (Array.isArray(obj.content)) {
    const parts = obj.content.map((item) => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object" && "text" in item) {
        return String((item as { text?: unknown }).text ?? "");
      }
      return JSON.stringify(item);
    });
    return { text: parts.join("\n"), isError };
  }
  return { text: JSON.stringify(obj), isError };
}

/**
 * Extracts `outputText` and `isError` from any tool output, including
 * `@ai-sdk/mcp` `CallToolResult` objects whose `isError: true` does not throw.
 */
export function extractToolOutputSummary(output: unknown): {
  outputText: string;
  isError: boolean;
} {
  if (typeof output === "string") {
    return { outputText: output, isError: false };
  }
  if (output && typeof output === "object") {
    const obj = output as Record<string, unknown>;
    if ("content" in obj || "isError" in obj) {
      const formatted = formatMcpContent(obj);
      return { outputText: formatted.text, isError: formatted.isError };
    }
    return { outputText: JSON.stringify(output), isError: false };
  }
  return {
    outputText: output == null ? "" : String(output),
    isError: false,
  };
}

/**
 * Aggregates Layer 2 (in-process Cowork host tools) and Layer 3 (`ops-daemon
 * /mcp` via `@ai-sdk/mcp` Streamable HTTP + external user MCPs via
 * `mcpRuntimeWorker` JSON-RPC) into a unified AI SDK v6 `ToolSet`.
 */
export class McpToolAggregator {
  private readonly sessionId: string;
  private readonly bridge: AgentHostBridge;
  private readonly getPolicyContext: (
    annotations?: McpToolAnnotations,
  ) => ToolPolicyContext;
  private readonly createHttpClient: typeof createMCPClient;

  private navisClient: MCPClient | null = null;
  private navisClientUrl: string | null = null;
  private navisClientToken: string | null = null;
  private rpcSeq = 1;
  private config: SessionMcpRuntimeConfig = {
    internalHostServers: [],
    externalMcpServers: [],
  };
  private readonly toolsByName = new Map<string, AggregatedToolRecord>();
  private readonly serverStatuses = new Map<
    string,
    { status: "connected" | "error"; toolCount: number; error?: string }
  >();

  constructor(options: McpToolAggregatorOptions) {
    this.sessionId = options.sessionId;
    this.bridge = options.bridge;
    this.getPolicyContext = options.getPolicyContext;
    this.createHttpClient = options.createHttpClient ?? createMCPClient;
  }

  getToolAnnotations(qualifiedName: string): McpToolAnnotations | undefined {
    return this.toolsByName.get(qualifiedName)?.annotations;
  }

  getMcpStatusSummary(): string {
    if (this.serverStatuses.size === 0) {
      return "none";
    }
    const entries = Array.from(this.serverStatuses.entries());
    const connected = entries.filter(([, s]) => s.status === "connected");
    if (connected.length === entries.length) {
      return "connected";
    }
    if (connected.length > 0) {
      return "partial";
    }
    return "error";
  }

  getTools(opts?: { readOnlyOnly?: boolean }): ToolSet {
    const out: ToolSet = {};
    for (const [name, rec] of this.toolsByName.entries()) {
      if (opts?.readOnlyOnly) {
        const isReadOnly =
          rec.annotations?.readOnlyHint === true &&
          rec.annotations?.destructiveHint !== true;
        if (!isReadOnly) {
          continue;
        }
      }
      out[name] = rec.toolDef;
    }
    return out;
  }

  async refresh(config: SessionMcpRuntimeConfig): Promise<void> {
    this.config = {
      navisMcp: config.navisMcp ? { ...config.navisMcp } : undefined,
      internalHostServers: [...config.internalHostServers],
      externalMcpServers: [...config.externalMcpServers],
    };

    this.toolsByName.clear();
    this.serverStatuses.clear();

    const tasks: Array<Promise<void>> = [];

    if (this.config.navisMcp?.url && this.config.navisMcp?.token) {
      tasks.push(this.loadNavisMcpTools(this.config.navisMcp));
    } else {
      tasks.push(this.closeNavisClient());
    }

    for (const serverName of this.config.internalHostServers) {
      tasks.push(this.loadRpcServerTools(serverName, "internal"));
    }

    for (const serverName of this.config.externalMcpServers) {
      tasks.push(this.loadRpcServerTools(serverName, "external"));
    }

    await Promise.all(tasks);
  }

  private async closeNavisClient(): Promise<void> {
    const existing = this.navisClient;
    this.navisClient = null;
    this.navisClientUrl = null;
    this.navisClientToken = null;
    if (existing) {
      await existing.close().catch(() => undefined);
    }
  }

  private async loadNavisMcpTools(navisMcp: {
    url: string;
    token: string;
  }): Promise<void> {
    try {
      const needsReconnect =
        !this.navisClient ||
        this.navisClientUrl !== navisMcp.url ||
        this.navisClientToken !== navisMcp.token;

      if (needsReconnect) {
        await this.closeNavisClient();
        this.navisClient = await this.createHttpClient({
          clientName: "navis-agent",
          transport: {
            type: "http",
            url: navisMcp.url,
            headers: {
              Authorization: `Bearer ${navisMcp.token}`,
              "X-Navis-Session-Id": this.sessionId,
            },
          },
          initializationOptions: {
            timeout: 10_000,
          },
          maxRetries: 0,
          onUncaughtError: () => {
            // Streamable HTTP background errors are surfaced on individual calls
          },
        });
        this.navisClientUrl = navisMcp.url;
        this.navisClientToken = navisMcp.token;
      }

      const client = this.navisClient!;
      const listed = await client.listTools();
      const sdkTools = client.toolsFromDefinitions(listed, {
        schemas: "automatic",
      });

      let count = 0;
      for (const rawDef of listed.tools) {
        const sdkTool = sdkTools[rawDef.name];
        if (!sdkTool || typeof sdkTool.execute !== "function") {
          continue;
        }
        const qualifiedName = `mcp__navis__${rawDef.name}`;
        const annotations = parseAnnotations(rawDef.annotations);
        const executeRaw = sdkTool.execute;

        const wrappedTool = tool({
          description: rawDef.description ?? `Navis MCP tool ${rawDef.name}`,
          inputSchema: jsonSchema(normalizeMcpInputSchema(rawDef.inputSchema)),
          // Channel 2: ops-daemon /mcp tools are exclusively gated by Go ApprovalGate
          needsApproval: false,
          execute: async (args, callOpts) => {
            return executeRaw(asRecord(args), callOpts);
          },
        });

        this.toolsByName.set(qualifiedName, {
          qualifiedName,
          serverName: "navis",
          source: "navis",
          annotations,
          toolDef: wrappedTool,
        });
        count += 1;
      }

      this.serverStatuses.set("navis", {
        status: "connected",
        toolCount: count,
      });
    } catch (err) {
      this.serverStatuses.set("navis", {
        status: "error",
        toolCount: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async loadRpcServerTools(
    serverName: string,
    source: "internal" | "external",
  ): Promise<void> {
    try {
      const resp = (await this.bridge.callMcpRpc(this.sessionId, serverName, {
        jsonrpc: "2.0",
        id: ++this.rpcSeq,
        method: "tools/list",
        params: {},
      })) as Record<string, unknown> | null | undefined;

      if (resp && typeof resp === "object" && "error" in resp && resp.error) {
        const errObj = asRecord(resp.error);
        throw new Error(
          typeof errObj.message === "string"
            ? errObj.message
            : `MCP tools/list failed on "${serverName}"`,
        );
      }

      const resultObj =
        resp && typeof resp === "object" ? asRecord(resp.result) : {};
      const rawTools = Array.isArray(resultObj.tools)
        ? (resultObj.tools as RpcToolDescriptor[])
        : [];

      let count = 0;
      for (const item of rawTools) {
        if (!item || typeof item.name !== "string" || !item.name.trim()) {
          continue;
        }
        const toolName = item.name.trim();
        const qualifiedName = `mcp__${serverName}__${toolName}`;
        const annotations = parseAnnotations(item.annotations);

        const wrappedTool = tool({
          description: item.description ?? `MCP tool ${qualifiedName}`,
          inputSchema: jsonSchema(normalizeMcpInputSchema(item.inputSchema)),
          needsApproval: (input, callOpts) => {
            const ctx = this.getPolicyContext(annotations);
            if (ctx.resumingApprovedToolCallIds?.has(callOpts.toolCallId)) {
              return true;
            }
            return evaluateToolRisk(qualifiedName, asRecord(input), ctx)
              .needsApproval;
          },
          execute: async (input) => {
            const callResp = (await this.bridge.callMcpRpc(
              this.sessionId,
              serverName,
              {
                jsonrpc: "2.0",
                id: ++this.rpcSeq,
                method: "tools/call",
                params: {
                  name: toolName,
                  arguments: asRecord(input),
                },
              },
            )) as Record<string, unknown> | null | undefined;

            if (
              callResp &&
              typeof callResp === "object" &&
              "error" in callResp &&
              callResp.error
            ) {
              const errObj = asRecord(callResp.error);
              throw new Error(
                typeof errObj.message === "string"
                  ? errObj.message
                  : `MCP tool "${qualifiedName}" returned JSON-RPC error`,
              );
            }

            const callResult =
              callResp && typeof callResp === "object"
                ? callResp.result
                : undefined;
            if (callResult && typeof callResult === "object") {
              return callResult;
            }
            return {
              content: [{ type: "text", text: String(callResult ?? "") }],
            };
          },
        });

        this.toolsByName.set(qualifiedName, {
          qualifiedName,
          serverName,
          source,
          annotations,
          toolDef: wrappedTool,
        });
        count += 1;
      }

      this.serverStatuses.set(serverName, {
        status: "connected",
        toolCount: count,
      });
    } catch (err) {
      this.serverStatuses.set(serverName, {
        status: "error",
        toolCount: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async close(): Promise<void> {
    this.toolsByName.clear();
    this.serverStatuses.clear();
    await this.closeNavisClient();
  }
}

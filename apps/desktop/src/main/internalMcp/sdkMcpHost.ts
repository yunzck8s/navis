/**
 * In-process MCP host for Cowork's built-in host tools (`cowork`,
 * `scheduled-tasks`, `skills`), speaking JSON-RPC 2.0 over the Main ↔
 * `agentRuntimeWorker` `mcp_rpc` bridge (zero TCP ports, zero temp config files).
 */

export interface SdkMcpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface SdkMcpToolCallContext {
  sessionId: string;
}

export interface SdkMcpTextContent {
  type: "text";
  text: string;
}

export interface SdkMcpToolResult {
  content: SdkMcpTextContent[];
  isError?: boolean;
}

export interface SdkMcpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: SdkMcpToolAnnotations;
  handler: (
    args: Record<string, unknown>,
    ctx: SdkMcpToolCallContext,
  ) => Promise<SdkMcpToolResult> | SdkMcpToolResult;
}

export interface SdkMcpServerConfig {
  name: string;
  version: string;
  tools: SdkMcpToolDefinition[];
}

export interface SdkMcpManifest {
  initializeResult: {
    protocolVersion: string;
    capabilities: { tools: Record<string, unknown> };
    serverInfo: { name: string; version: string };
  };
  toolsListResult: {
    tools: Array<{
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
      annotations?: SdkMcpToolAnnotations;
    }>;
  };
}

/**
 * Reserved internal server identifiers that cannot be shadowed by user-added
 * external MCP configs.
 */
export const RESERVED_INTERNAL_MCP_NAMES = new Set([
  "cowork",
  "scheduled-tasks",
  "skills",
  "navis",
]);

/**
 * Internal MCP tool calls that are either read-only or run their own explicit
 * UI / folder-picker / upgrade_rwd approval gate inside the tool handler.
 * Passing these to the tool risk policy prevents double-prompting in `ask` mode.
 */
export const INTERNAL_AUTO_ALLOW_MCP_TOOLS: readonly string[] = [
  "mcp__cowork__present_files",
  "mcp__cowork__list_session_workspace",
  "mcp__cowork__request_cowork_directory",
  "mcp__cowork__allow_cowork_file_delete",
  "mcp__scheduled-tasks__list_scheduled_tasks",
  "mcp__skills__list_skills",
];

function isJsonRpcNotification(msg: Record<string, unknown>): boolean {
  return !("id" in msg) || msg.id === undefined || msg.id === null;
}

/**
 * In-process MCP Server speaking JSON-RPC 2.0 over the Main ↔ Worker `mcp_rpc`
 * bridge (zero TCP ports, zero temp config files).
 */
export class SdkMcpServer {
  readonly name: string;
  readonly version: string;
  private readonly toolsByName = new Map<string, SdkMcpToolDefinition>();
  private readonly toolList: SdkMcpToolDefinition[];

  constructor(config: SdkMcpServerConfig) {
    this.name = config.name;
    this.version = config.version;
    this.toolList = [...config.tools];
    for (const tool of this.toolList) {
      this.toolsByName.set(tool.name, tool);
    }
  }

  captureManifest(protocolVersion = "2025-03-26"): SdkMcpManifest {
    return {
      initializeResult: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: this.name, version: this.version },
      },
      toolsListResult: {
        tools: this.toolList.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
        })),
      },
    };
  }

  async handleMessage(
    ctx: SdkMcpToolCallContext,
    rawMessage: unknown,
  ): Promise<Record<string, unknown>> {
    if (!rawMessage || typeof rawMessage !== "object") {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC request" },
      };
    }

    const msg = rawMessage as Record<string, unknown>;
    if (isJsonRpcNotification(msg)) {
      return { jsonrpc: "2.0", result: {}, id: 0 };
    }

    const id = msg.id as string | number;
    const method = typeof msg.method === "string" ? msg.method : "";
    const params =
      msg.params && typeof msg.params === "object"
        ? (msg.params as Record<string, unknown>)
        : {};

    switch (method) {
      case "initialize": {
        const clientVersion =
          typeof params.protocolVersion === "string"
            ? params.protocolVersion
            : "2025-03-26";
        return {
          jsonrpc: "2.0",
          id,
          result: this.captureManifest(clientVersion).initializeResult,
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return {
          jsonrpc: "2.0",
          id,
          result: this.captureManifest().toolsListResult,
        };
      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name : "";
        const tool = this.toolsByName.get(toolName);
        if (!tool) {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32601,
              message: `Unknown tool "${toolName}" on internal MCP server "${this.name}"`,
            },
          };
        }
        const args =
          params.arguments && typeof params.arguments === "object"
            ? (params.arguments as Record<string, unknown>)
            : {};
        try {
          const result = await tool.handler(args, ctx);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: result.content,
              ...(result.isError ? { isError: true } : {}),
            },
          };
        } catch (err) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: err instanceof Error ? err.message : String(err),
                },
              ],
              isError: true,
            },
          };
        }
      }
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Method not found: ${method}`,
          },
        };
    }
  }
}

export function createSdkMcpServer(config: SdkMcpServerConfig): SdkMcpServer {
  return new SdkMcpServer(config);
}

/**
 * Registry of in-process host MCP servers exposed to Cowork Agent sessions.
 */
export class SdkMcpRegistry {
  private readonly servers = new Map<string, SdkMcpServer>();

  constructor(servers: SdkMcpServer[] = []) {
    for (const srv of servers) {
      this.servers.set(srv.name, srv);
    }
  }

  register(server: SdkMcpServer): void {
    this.servers.set(server.name, server);
  }

  has(name: string): boolean {
    return this.servers.has(name);
  }

  get(name: string): SdkMcpServer | undefined {
    return this.servers.get(name);
  }

  listServerNames(): string[] {
    return Array.from(this.servers.keys());
  }

  captureManifests(): Record<string, SdkMcpManifest> {
    const out: Record<string, SdkMcpManifest> = {};
    for (const [name, srv] of this.servers.entries()) {
      out[name] = srv.captureManifest();
    }
    return out;
  }

  async dispatch(
    ctx: SdkMcpToolCallContext,
    serverName: string,
    message: unknown,
  ): Promise<Record<string, unknown>> {
    const srv = this.servers.get(serverName);
    if (!srv) {
      const id =
        message && typeof message === "object" && "id" in message
          ? (message as { id?: unknown }).id ?? null
          : null;
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: `Unknown internal MCP server "${serverName}"`,
        },
      };
    }
    return srv.handleMessage(ctx, message);
  }
}

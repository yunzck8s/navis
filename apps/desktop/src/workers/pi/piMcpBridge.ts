import { randomUUID } from "node:crypto";
import {
  defineTool,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  McpClient,
  STATELESS_PROTOCOL_VERSION,
  StreamableHttpTransport,
  type CallToolResult,
  type McpFetch,
} from "@earendil-works/pi-mcp";
import type { TSchema } from "typebox";
import type { SessionMcpRuntimeConfig } from "../workerMessages.js";
import { formatMcpToolResultForPi } from "./mcpModelOutput.js";
import { authorizedEvidence, type EvidenceAccess } from "./evidenceStore.js";
import { KEYLESS_LOCAL_MODEL_SENTINEL } from "./piModelBridge.js";
import { tagControlledTool } from "./piSubagentOrchestrator.js";
import { INTERNAL_AUTO_ALLOW_MCP_TOOLS } from "./toolRiskPolicy.js";
import type {
  ExternalMcpToolIdentity,
  McpToolAnnotations,
  NavisControlledToolDefinition,
} from "./types.js";

export const NAVIS_MCP_DEFAULT_REQUEST_TIMEOUT_MS = 360_000;
export const NAVIS_MCP_DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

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

/**
 * R07: Strict per-content-block validator for raw `tools/call` results.
 * Rejects missing `content[]`, missing/wrong-type `text`, empty `data` or `mimeType`
 * on `image`/`audio`, invalid `resource` blocks, non-boolean `isError`, and unsupported block types.
 */
export function validateCallToolResult(
  raw: unknown,
  toolName: string,
): CallToolResult {
  if (!raw || typeof raw !== "object") {
    throw new Error(
      `Invalid MCP tools/call result for ${toolName}: expected object`,
    );
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.content)) {
    throw new Error(
      `Invalid MCP tools/call result for ${toolName}: missing content array`,
    );
  }

  for (let i = 0; i < obj.content.length; i++) {
    const rawBlock = obj.content[i];
    if (!rawBlock || typeof rawBlock !== "object") {
      throw new Error(
        `Invalid MCP content block[${i}] in ${toolName} result: expected object`,
      );
    }
    const block = rawBlock as Record<string, unknown>;
    const blockType = block.type;
    if (blockType === "text") {
      if (typeof block.text !== "string") {
        throw new Error(
          `Invalid MCP text content block[${i}] in ${toolName}: missing or non-string text`,
        );
      }
    } else if (blockType === "image" || blockType === "audio") {
      if (
        typeof block.data !== "string" ||
        block.data.trim().length === 0 ||
        typeof block.mimeType !== "string" ||
        block.mimeType.trim().length === 0
      ) {
        throw new Error(
          `Invalid MCP ${blockType} content block[${i}] in ${toolName}: requires non-empty string data and non-empty mimeType`,
        );
      }
    } else if (blockType === "resource") {
      const resource = block.resource as Record<string, unknown> | undefined;
      if (
        !resource ||
        typeof resource !== "object" ||
        typeof resource.uri !== "string" ||
        resource.uri.length === 0
      ) {
        throw new Error(
          `Invalid MCP resource content block[${i}] in ${toolName}: requires resource with non-empty string uri`,
        );
      }
      const hasValidText = typeof resource.text === "string";
      const hasValidBlob = typeof resource.blob === "string";
      if (!hasValidText && !hasValidBlob) {
        throw new Error(
          `Invalid MCP resource content block[${i}] in ${toolName}: resource requires string text or blob`,
        );
      }
      if (resource.text !== undefined && typeof resource.text !== "string") {
        throw new Error(
          `Invalid MCP resource content block[${i}] in ${toolName}: resource.text must be string`,
        );
      }
      if (resource.blob !== undefined && typeof resource.blob !== "string") {
        throw new Error(
          `Invalid MCP resource content block[${i}] in ${toolName}: resource.blob must be string`,
        );
      }
    } else {
      throw new Error(
        `Invalid MCP content block[${i}] in ${toolName}: unsupported content block type "${String(blockType)}"`,
      );
    }
  }

  if (obj.isError !== undefined && typeof obj.isError !== "boolean") {
    throw new Error(
      `Invalid MCP tools/call result for ${toolName}: isError must be boolean`,
    );
  }
  return raw as CallToolResult;
}

export interface CreateNavisOpsMcpClientOptions {
  mcpUrl: string;
  /** Must be a real ops-daemon lease token from `/api/leases` or `/api/mcp-leases` (NEVER `"navis-local-no-key"`). */
  mcpLeaseToken: string;
  taskScope: string;
  /** Root workspace session ID (sent in `X-Navis-Session-Id` so Go verifies `claims.WorkspaceSessionID` match). */
  workspaceSessionId?: string;
  loopbackFetch?: McpFetch;
  requestTimeoutMs?: number;
  connectTimeoutMs?: number;
}

/**
 * R03 + R07: Connects to `ops-daemon /mcp` using `@earendil-works/pi-mcp@1.10.0`
 * locked to stateless protocol `"2026-07-28"`, `openGetStream: false`, and `360_000ms` timeout.
 * Hard-rejects keyless model sentinel tokens (`"navis-local-no-key"`) BEFORE touching `/mcp`.
 */
export async function createNavisOpsMcpClient(
  opts: CreateNavisOpsMcpClientOptions,
): Promise<McpClient> {
  const token = opts.mcpLeaseToken?.trim() ?? "";
  if (!token || token === KEYLESS_LOCAL_MODEL_SENTINEL) {
    throw new Error(
      `Refusing to connect /mcp without a real ops-daemon lease token (R03): received "${token || "<empty>"}"`,
    );
  }

  const client = new McpClient({
    name: "navis-agent-worker",
    version: "3.0.0",
    protocol: STATELESS_PROTOCOL_VERSION,
    requestTimeoutMs:
      opts.requestTimeoutMs ?? NAVIS_MCP_DEFAULT_REQUEST_TIMEOUT_MS,
    connectTimeoutMs:
      opts.connectTimeoutMs ?? NAVIS_MCP_DEFAULT_CONNECT_TIMEOUT_MS,
  });

  const sessionHeader = opts.workspaceSessionId?.trim() || opts.taskScope;
  const transport = new StreamableHttpTransport({
    url: opts.mcpUrl,
    openGetStream: false,
    ...(opts.loopbackFetch ? { fetch: opts.loopbackFetch } : {}),
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Navis-Session-Id": sessionHeader,
    },
  });

  await client.connect(transport);
  return client;
}

export interface AbortFallbackCancelTarget {
  invocationId: string;
  toolCallId: string;
  taskScope: string;
}

export interface CallNavisOpsMcpToolParams {
  client: McpClient;
  toolName: string;
  args?: Record<string, unknown>;
  toolCallId: string;
  taskScope: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Optional observer hook (read-only) to inspect the freshly generated internal invocationId. */
  onInvocationStarted?: (invocationId: string) => void;
  /** Fallback cancellation callback invoked on AbortSignal abort (calls Go `POST /api/approvals/cancel-by-invocation`). */
  onAbortFallbackCancel?: (target: AbortFallbackCancelTarget) => void;
}

/**
 * R07: Executes an `ops-daemon /mcp` tool call with a freshly generated internal UUID
 * `invocationId` (NO external override parameter!), passing `_meta: { navisInvocationId, navisToolCallId }`,
 * strictly validating the returned `CallToolResult`, and triggering `onAbortFallbackCancel` on abort.
 */
export async function callNavisOpsMcpTool(
  params: CallNavisOpsMcpToolParams,
): Promise<CallToolResult> {
  // R07 invariant: ALWAYS generate a fresh internal UUID per execution — never allow external override!
  const invocationId = randomUUID();
  params.onInvocationStarted?.(invocationId);

  let fallbackTriggered = false;
  const triggerAbortFallback = () => {
    if (fallbackTriggered) return;
    fallbackTriggered = true;
    params.onAbortFallbackCancel?.({
      invocationId,
      toolCallId: params.toolCallId,
      taskScope: params.taskScope,
    });
  };

  if (params.signal?.aborted) {
    triggerAbortFallback();
  } else {
    params.signal?.addEventListener("abort", triggerAbortFallback, {
      once: true,
    });
  }

  try {
    const raw = await params.client.request<unknown>(
      "tools/call",
      {
        name: params.toolName,
        ...(params.args === undefined ? {} : { arguments: params.args }),
        _meta: {
          navisInvocationId: invocationId,
          navisToolCallId: params.toolCallId,
        },
      },
      {
        signal: params.signal,
        timeoutMs: params.timeoutMs ?? NAVIS_MCP_DEFAULT_REQUEST_TIMEOUT_MS,
      },
    );
    return validateCallToolResult(raw, params.toolName);
  } finally {
    params.signal?.removeEventListener("abort", triggerAbortFallback);
  }
}

/* -------------------------------------------------------------------------- */
/*  PiMcpToolAggregator (Layer 2 Internal + Layer 3A ops-daemon + Layer 3B)   */
/* -------------------------------------------------------------------------- */

interface RpcToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: McpToolAnnotations;
  serverId?: string;
}

interface AggregatedPiToolRecord {
  qualifiedName: string;
  serverName: string;
  rawToolName: string;
  source: "navis" | "internal" | "external";
  annotations?: McpToolAnnotations;
  externalIdentity?: ExternalMcpToolIdentity;
  toolDef: NavisControlledToolDefinition;
}

export interface PiMcpRpcBridge {
  callMcpRpc(
    sessionId: string,
    serverName: string,
    rpcMessage: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
  cancelMcpApprovalByInvocation?(
    sessionId: string,
    params: {
      taskScope: string;
      invocationId: string;
      token?: string;
      reason?: string;
    },
  ): Promise<unknown>;
}

export interface PiMcpToolAggregatorOptions {
  sessionId: string;
  taskScope?: string;
  bridge: PiMcpRpcBridge;
  createOpsClient?: typeof createNavisOpsMcpClient;
  loopbackFetch?: McpFetch;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseAnnotations(raw: unknown): McpToolAnnotations | undefined {
  if (!raw || typeof raw !== "object") return undefined;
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

const READ_ONLY_INTERNAL_HOST_TOOLS = new Set<string>([
  "mcp__cowork__list_session_workspace",
  "mcp__cowork__present_files",
  "mcp__scheduled-tasks__list_scheduled_tasks",
  "mcp__skills__list_skills",
]);

/**
 * Pi 1.10.0 MCP Tool Aggregator combining:
 * - Layer 3A: `ops-daemon /mcp` via `@earendil-works/pi-mcp` (`2026-07-28`, fresh `invocationId`, `cancel-by-invocation`)
 * - Layer 2: Main in-process host tools (`cowork`, `scheduled-tasks`, `skills`) via `mcp_rpc`
 * - Layer 3B: External third-party MCP servers via `mcpRuntimeWorker` (`mcp_rpc`), storing stable
 *   `{ serverId, rawToolName }` identities for R03 read-only allowlist matching.
 */
export class PiMcpToolAggregator {
  private readonly sessionId: string;
  private evidenceForCall?: (name: string, input: Record<string, unknown>, callId: string) => EvidenceAccess | undefined;
  private readonly taskScope: string;
  private readonly bridge: PiMcpRpcBridge;
  private readonly createOpsClient: typeof createNavisOpsMcpClient;
  private readonly loopbackFetch?: McpFetch;

  private navisClient: McpClient | null = null;
  private navisClientUrl: string | null = null;
  private navisClientToken: string | null = null;
  private rpcSeq = 1;
  private readonly toolsByName = new Map<string, AggregatedPiToolRecord>();
  private readonly serverStatuses = new Map<
    string,
    { status: "connected" | "error"; toolCount: number; error?: string }
  >();

  constructor(opts: PiMcpToolAggregatorOptions) {
    this.sessionId = opts.sessionId;
    this.taskScope = opts.taskScope ?? opts.sessionId;
    this.bridge = opts.bridge;
    this.createOpsClient = opts.createOpsClient ?? createNavisOpsMcpClient;
    this.loopbackFetch = opts.loopbackFetch;
  }

  setEvidenceResolver(resolve: NonNullable<PiMcpToolAggregator["evidenceForCall"]>): void {
    this.evidenceForCall = resolve;
  }

  getToolAnnotations(qualifiedName: string): McpToolAnnotations | undefined {
    return this.toolsByName.get(qualifiedName)?.annotations;
  }

  getExternalMcpToolIdentity(
    qualifiedName: string,
  ): ExternalMcpToolIdentity | undefined {
    return this.toolsByName.get(qualifiedName)?.externalIdentity;
  }

  getMcpStatusSummary(): string {
    if (this.serverStatuses.size === 0) return "none";
    const entries = Array.from(this.serverStatuses.entries());
    const connected = entries.filter(([, s]) => s.status === "connected");
    if (connected.length === entries.length) return "connected";
    if (connected.length > 0) return "partial";
    return "error";
  }

  /**
   * Returns Pi `NavisControlledToolDefinition[]` filtered according to R03:
   * - Writable sessions: returns all aggregated MCP tools.
   * - Read-only sessions: keeps Navis read-only subset, internal read-only subset, and
   *   ONLY external tools whose `${serverId}:${rawToolName}` is in `trustedReadOnlyExternalMcpTools`
   *   (NEVER trusting external `readOnlyHint`!).
   */
  getToolDefinitions(opts?: {
    readOnlySession?: boolean;
    trustedReadOnlyExternalMcpTools?: ReadonlySet<string>;
  }): NavisControlledToolDefinition[] {
    const readOnly = Boolean(opts?.readOnlySession);
    const trustedExternal = opts?.trustedReadOnlyExternalMcpTools;
    const out: NavisControlledToolDefinition[] = [];

    for (const rec of this.toolsByName.values()) {
      if (readOnly) {
        if (rec.source === "navis") {
          const isRo =
            rec.annotations?.readOnlyHint === true &&
            rec.annotations?.destructiveHint !== true;
          if (!isRo) continue;
        } else if (rec.source === "internal") {
          if (!READ_ONLY_INTERNAL_HOST_TOOLS.has(rec.qualifiedName)) continue;
        } else {
          // R03: External MCP MUST match `${serverId}:${rawToolName}` allowlist; NEVER trust readOnlyHint!
          const id = rec.externalIdentity;
          const allowKey =
            id && id.serverId && id.rawToolName
              ? `${id.serverId}:${id.rawToolName}`
              : null;
          if (!allowKey || !trustedExternal?.has(allowKey)) {
            continue;
          }
        }
      }
      out.push(rec.toolDef);
    }

    return out;
  }

  async refresh(config: SessionMcpRuntimeConfig): Promise<void> {
    this.toolsByName.clear();
    this.serverStatuses.clear();

    const tasks: Array<Promise<void>> = [];

    if (config.navisMcp?.url && config.navisMcp?.token) {
      tasks.push(this.loadNavisMcpTools(config.navisMcp));
    } else {
      tasks.push(this.closeNavisClient());
    }

    for (const serverName of config.internalHostServers) {
      tasks.push(this.loadRpcServerTools(serverName, "internal"));
    }

    for (const serverName of config.externalMcpServers) {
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
        this.navisClient = await this.createOpsClient({
          mcpUrl: navisMcp.url,
          mcpLeaseToken: navisMcp.token,
          taskScope: this.taskScope,
          workspaceSessionId: this.sessionId,
          loopbackFetch: this.loopbackFetch,
        });
        this.navisClientUrl = navisMcp.url;
        this.navisClientToken = navisMcp.token;
      }

      const client = this.navisClient!;
      const listedTools = await client.listTools();
      let count = 0;

      for (const rawDef of listedTools) {
        if (!rawDef?.name?.trim()) continue;
        const rawToolName = rawDef.name.trim();
        const qualifiedName = `mcp__navis__${rawToolName}`;
        const annotations = parseAnnotations(rawDef.annotations);
        const schema = normalizeMcpInputSchema(rawDef.inputSchema) as unknown as TSchema;

        const toolDef = defineTool({
          name: qualifiedName,
          label: rawToolName,
          description: rawDef.description ?? `Navis MCP tool ${rawToolName}`,
          parameters: schema,
          ...(annotations ? { annotations } : {}),
          execute: async (toolCallId, params, signal) => {
            if (rawToolName === "k8s_get_pod_logs" && client !== this.navisClient) {
              throw new Error("Pod log authorization changed. Reload the session.");
            }
            const evidence = this.evidenceForCall?.(rawToolName, asRecord(params), toolCallId);
            checkEvidenceAccess(evidence, this.sessionId, this.taskScope, signal);
            const rawResult = await callNavisOpsMcpTool({
              client,
              toolName: rawToolName,
              args: asRecord(params),
              toolCallId,
              taskScope: this.taskScope,
              signal,
              onAbortFallbackCancel: (target) => {
                void this.bridge
                  .cancelMcpApprovalByInvocation?.(this.sessionId, {
                    taskScope: target.taskScope,
                    invocationId: target.invocationId,
                    token: this.navisClientToken ?? undefined,
                    reason: "Cancelled by agent runtime abort",
                  })
                  .catch(() => undefined);
              },
            }).catch((error: unknown) => {
              if (evidence) throw new Error("Pod log request failed.");
              throw error;
            });
            checkEvidenceAccess(evidence, this.sessionId, this.taskScope, signal);
            const formatted = formatMcpToolResultForPi(
              qualifiedName,
              params,
              rawResult,
              evidence && { ...evidence, toolCallId },
            );
            if (rawResult.isError) {
              const errText = formatted.content
                .map((b) => (b.type === "text" ? b.text : ""))
                .join("\n")
                .trim();
              throw new Error(errText || `MCP tool ${qualifiedName} failed`);
            }
            return formatted;
          },
        });

        this.toolsByName.set(qualifiedName, {
          qualifiedName,
          serverName: "navis",
          rawToolName,
          source: "navis",
          annotations,
          toolDef: tagControlledTool(toolDef as ToolDefinition, "mcp-navis"),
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
      const resolvedServerId =
        typeof resultObj.serverId === "string" && resultObj.serverId.trim()
          ? resultObj.serverId.trim()
          : serverName;
      const rawTools = Array.isArray(resultObj.tools)
        ? (resultObj.tools as RpcToolDescriptor[])
        : [];

      let count = 0;
      for (const item of rawTools) {
        if (!item || typeof item.name !== "string" || !item.name.trim()) {
          continue;
        }
        const rawToolName = item.name.trim();
        const qualifiedName = `mcp__${serverName}__${rawToolName}`;
        const annotations = parseAnnotations(item.annotations);
        const schema = normalizeMcpInputSchema(item.inputSchema) as unknown as TSchema;
        const itemServerId =
          typeof item.serverId === "string" && item.serverId.trim()
            ? item.serverId.trim()
            : resolvedServerId;

        const toolDef = defineTool({
          name: qualifiedName,
          label: rawToolName,
          description: item.description ?? `MCP tool ${qualifiedName}`,
          parameters: schema,
          ...(annotations ? { annotations } : {}),
          execute: async (_toolCallId, params, signal) => {
            const callResp = (await this.bridge.callMcpRpc(
              this.sessionId,
              serverName,
              {
                jsonrpc: "2.0",
                id: ++this.rpcSeq,
                method: "tools/call",
                params: {
                  name: rawToolName,
                  arguments: asRecord(params),
                },
              },
              signal,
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
            const envelope =
              callResult && typeof callResult === "object"
                ? callResult
                : { content: [{ type: "text", text: String(callResult ?? "") }] };
            const formatted = formatMcpToolResultForPi(
              qualifiedName,
              params,
              envelope,
            );
            if (asRecord(envelope).isError === true) {
              const errText = formatted.content
                .map((b) => (b.type === "text" ? b.text : ""))
                .join("\n")
                .trim();
              throw new Error(errText || `MCP tool ${qualifiedName} failed`);
            }
            return formatted;
          },
        });

        this.toolsByName.set(qualifiedName, {
          qualifiedName,
          serverName,
          rawToolName,
          source,
          annotations,
          ...(source === "external"
            ? {
                externalIdentity: {
                  serverId: itemServerId,
                  rawToolName,
                },
              }
            : {}),
          toolDef: tagControlledTool(
            toolDef as ToolDefinition,
            source === "internal" ? "mcp-internal" : "mcp-external",
          ),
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

function checkEvidenceAccess(
  access: EvidenceAccess | undefined, sessionId: string, taskScope: string, signal?: AbortSignal,
): void {
  if (access && (access.store.sessionId !== sessionId || access.scope.taskScope !== taskScope ||
      signal?.aborted || !authorizedEvidence(access.scope))) {
    throw new Error("Evidence access denied.");
  }
}

/** Build tools from a scoped ops-daemon client. */
export async function listScopedNavisMcpTools(opts: {
  client: McpClient;
  sessionId: string;
  taskScope: string;
  readOnly: boolean;
  evidence?: EvidenceAccess;
  onAbortFallbackCancel?: (target: AbortFallbackCancelTarget) => void;
}): Promise<NavisControlledToolDefinition[]> {
  const listedTools = await opts.client.listTools();
  const out: NavisControlledToolDefinition[] = [];
  for (const rawDef of listedTools) {
    if (!rawDef?.name?.trim()) continue;
    const rawToolName = rawDef.name.trim();
    const annotations = parseAnnotations(rawDef.annotations);
    if (opts.evidence &&
        !["k8s_get_pod_logs", "k8s_get_events", "k8s_list_resources"].includes(rawToolName)) continue;
    if (opts.readOnly || opts.evidence) {
      if (
        annotations?.readOnlyHint !== true ||
        annotations?.destructiveHint === true
      ) {
        continue;
      }
    }
    const qualifiedName = `mcp__navis__${rawToolName}`;
    const schema = normalizeMcpInputSchema(rawDef.inputSchema) as unknown as TSchema;
    const def = defineTool({
      name: qualifiedName,
      label: rawToolName,
      description: rawDef.description ?? `Navis MCP tool ${rawToolName}`,
      parameters: schema,
      ...(annotations ? { annotations } : {}),
      execute: async (toolCallId, params, signal) => {
        checkEvidenceAccess(opts.evidence, opts.sessionId, opts.taskScope, signal);
        const clusterId = opts.evidence?.scope.clusterId;
        const supplied = asRecord(params);
        if (clusterId && supplied.clusterId !== "authorized-cluster") {
          throw new Error("Only the authorized-cluster alias is allowed.");
        }
        const namespace = opts.evidence?.scope.namespace;
        if (namespace && (rawToolName === "k8s_list_resources"
          ? !Array.isArray(supplied.namespaces) || supplied.namespaces.length !== 1 ||
            supplied.namespaces[0] !== namespace
          : supplied.namespace !== namespace)) {
          throw new Error("Outside the authorized namespace.");
        }
        const args = clusterId ? { ...supplied, clusterId } : supplied;
        const rawResult = await callNavisOpsMcpTool({
          client: opts.client,
          toolName: rawToolName,
          args,
          toolCallId,
          taskScope: opts.taskScope,
          signal,
          onAbortFallbackCancel: opts.onAbortFallbackCancel,
        }).catch((error: unknown) => {
          if (opts.evidence) throw new Error("Investigation tool failed.");
          throw error;
        });
        checkEvidenceAccess(opts.evidence, opts.sessionId, opts.taskScope, signal);
        const formatted = formatMcpToolResultForPi(
          qualifiedName,
          args,
          rawResult,
          opts.evidence && { ...opts.evidence, toolCallId },
        );
        if (rawResult.isError) {
          const errText = formatted.content
            .map((b) => (b.type === "text" ? b.text : ""))
            .join("\n")
            .trim();
          throw new Error(errText || `MCP tool ${qualifiedName} failed`);
        }
        return formatted;
      },
    });
    out.push(tagControlledTool(def as ToolDefinition, "mcp-navis"));
  }
  return out;
}

export { INTERNAL_AUTO_ALLOW_MCP_TOOLS };

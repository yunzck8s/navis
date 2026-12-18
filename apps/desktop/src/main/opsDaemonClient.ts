import { enabledModelIds, resolveDefaultModel, resolveProfileModel } from "../shared/modelSelection.js";
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import type {
  AgentModelConfig,
  ApprovalDecision,
  AuthHeaderMode,
  ExecutionMode,
  FetchProfileModelsRequest,
  FetchProfileModelsResult,
  GatewayStatus,
  K8sActionRequest,
  K8sActionResult,
  K8sAddHelmRepoRequest,
  K8sAddKubeconfigSourceRequest,
  K8sApplyYamlRequest,
  K8sApplyYamlResult,
  K8sAuditEntry,
  K8sCapabilities,
  K8sCapabilitiesRequest,
  K8sClusterOverview,
  K8sClusterPrefsUpdate,
  K8sClusterStateEvent,
  K8sClusterSummary,
  K8sCompactItem,
  K8sGetResourceRequest,
  K8sHelmChart,
  K8sHelmDiffResult,
  K8sHelmInstallRequest,
  K8sHelmRelease,
  K8sHelmReleaseDetail,
  K8sHelmReleaseRefRequest,
  K8sHelmRepo,
  K8sHelmRevisionDetail,
  K8sHelmRevisionDetailRequest,
  K8sHelmRollbackRequest,
  K8sHelmUpgradeRequest,
  K8sImportKubeconfigYamlRequest,
  K8sImportKubeconfigYamlResult,
  K8sIssueStreamLeaseRequest,
  K8sKubeconfigSource,
  K8sListAuditLogsRequest,
  K8sListHelmChartsRequest,
  K8sListHelmReleasesRequest,
  K8sListPortForwardsRequest,
  K8sListResourcesRequest,
  K8sMetricsQuery,
  K8sMetricsQueryResult,
  K8sMetricsSnapshotRequest,
  K8sMetricsSnapshotResult,
  K8sPodLogsRequest,
  K8sPodLogsResponse,
  K8sPortForward,
  K8sRemoveHelmRepoRequest,
  K8sRolloutHistoryRequest,
  K8sRolloutHistoryResponse,
  K8sSsaDiffRequest,
  K8sSsaDiffResult,
  K8sStartPortForwardRequest,
  K8sStreamLease,
  K8sUpdateHelmReposResult,
  ModelCapabilitySpec,
  ModelProbeStep,
  ModelProfile,
  ModelProtocol,
  ModelTrack,
  PendingApproval,
  SaveModelProfileRequest,
  ScheduleItem,
  SshHostStateEvent,
  TestModelProfileResult,
  UsageLedgerEntry,
  UsageSummary,
} from "@navis/ipc-contract";
import WebSocket from "ws";
import {
  getDefaultModelProfiles,
  isLegacySubscriptionProfile,
  isModelProfileConfigured,
} from "./modelPresets.js";
import {
  K8sDaemonClient,
  normalizeK8sClusterStateEvent,
  normalizeK8sPortForwardStateEvent,
} from "./k8sDaemonClient.js";
import {
  buildModelsUrlCandidates,
  enrichModelSpec,
  fetchRemoteModelsDirect,
  getCuratedModelsForProvider,
  mergeModelSpecs,
} from "./modelCatalog.js";
import { ensureSshVaultDek, getNativeBridge } from "./nativeBridge.js";
import {
  dispatchNormalizedSshBusEvent,
  formatSshDaemonError,
  SshDaemonClient,
} from "./sshDaemonClient.js";

const opsDaemonClientDir = path.dirname(fileURLToPath(import.meta.url));

export type McpApprovalTerminalOutcome =
  | "approved"
  | "rejected"
  | "cancelled"
  | "timed_out";

export interface McpApprovalDecidedEvent {
  approvalId: string;
  sessionId: string;
  outcome: McpApprovalTerminalOutcome;
  invocationId?: string;
  toolCallId?: string;
  taskScope?: string;
  reason?: string;
  timestamp: string;
}

export interface RegisterSessionIdentityRequest {
  id: string;
  workspaceDir: string;
  readOnly?: boolean;
}

export interface RegisterSessionIdentityResult {
  id: string;
  workspaceDir: string;
  readOnly: boolean;
}

export interface LeaseScopeOptions {
  taskScope?: string;
  readOnly?: boolean;
  ttlSeconds?: number;
  investigation?: {
    clusterId: string;
    namespace: string;
    tools: readonly string[];
  };
}

interface DaemonLeaseResponse {
  token?: string;
  leaseToken?: string;
  proxyPath?: string;
  proxyUrl?: string;
  profileId?: string;
  readOnly?: boolean;
  workspaceSessionId?: string;
  taskScope?: string;
  investigationVersion?: number;
  expiresAt?: string;
}

export interface CancelApprovalByInvocationRequest {
  taskScope: string;
  invocationId: string;
  token?: string;
  reason?: string;
}

export interface CancelApprovalByInvocationResult {
  cancelled: boolean;
  approvalId?: string;
  status?: string;
  error?: string;
}

export interface OpsDaemonCallbacks {
  onMcpApprovalRequested?: (approval: PendingApproval) => void;
  onMcpApprovalDecided?: (event: McpApprovalDecidedEvent) => void;
  onScheduleFired?: (scheduleId: string) => void;
  onK8sStateEvent?: (event: K8sClusterStateEvent) => void;
  onSshStateEvent?: (event: SshHostStateEvent) => void;
  onLog?: (source: string, line: string) => void;
}

interface StoredProfileRecord {
  profile: ModelProfile;
  encryptedApiKey?: string;
}

interface FallbackStoreData {
  profiles: StoredProfileRecord[];
  usage: Record<string, UsageLedgerEntry>;
  agentModelConfig?: AgentModelConfig;
}

const DEFAULT_AGENT_MODEL_CONFIG: AgentModelConfig = {
  subagentDefault: { followMain: true },
  enableRoleOverrides: false,
  roleOverrides: {},
};

export interface ProxyLease {
  leaseToken: string;
  proxyBaseUrl: string;
  mcpUrl?: string;
  mcpToken?: string;
}

interface RawRemoteProfile {
  enabled?: boolean;
  id: string;
  name?: string;
  track?: string;
  provider?: string;
  protocol?: string;
  baseUrl?: string;
  model?: string;
  availableModels?: string[];
  authHeader?: string;
  hasApiKey?: boolean;
  isPreset?: boolean;
  description?: string;
  codingPlanTag?: string;
  metadata?: Record<string, string>;
}

interface RawRemoteUsageRow {
  profileId?: string;
  profileName?: string;
  provider?: string;
  model?: string;
  requests?: number;
  requestCount?: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number;
}

interface RawRemoteUsageSummary {
  totalRequests?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalEstimatedCostUsd?: number;
  totalCostUsd?: number;
  byProfile?: RawRemoteUsageRow[] | null;
}

export interface DaemonScheduleRecord {
  id: string;
  name: string;
  cronExpr: string;
  prompt: string;
  profileId: string;
  workspaceDir?: string;
  readOnly: boolean;
  enabled: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

const BUILTIN_GO_PRESET_IDS = new Set([
  "anthropic-api",
  "openai-api",
  "google-gemini",
  "deepseek",
  "kimi",
  "zhipu-glm",
  "qwen",
  "minimax",
  "openrouter",
  "ollama-local",
  "external-gateway",
  "external-gateway-default",
]);

const GO_DEFAULT_ENGLISH_NAMES = new Set([
  "Anthropic API (incl. Max Monthly Credits)",
  "Kimi (Moonshot)",
  "Zhipu GLM / Z.ai Coding Plan",
  "Qwen (DashScope Coding Plan)",
  "Ollama / vLLM Local",
  "External Gateway (CLIProxyAPI / LiteLLM / New API / CC Switch)",
]);

function normalizeProtocolToClient(raw?: string): ModelProtocol {
  switch (raw) {
    case "openai-chat":
      return "openai-chat";
    case "openai-responses":
      return "openai-responses";
    case "google":
      return "google";
    default:
      return "anthropic";
  }
}

function normalizeAuthHeader(raw?: string): AuthHeaderMode {
  if (
    raw === "x-api-key" ||
    raw === "x-goog-api-key" ||
    raw === "none" ||
    raw === "bearer"
  ) {
    return raw;
  }
  return "bearer";
}

function parseAvailableModelsMeta(
  rawList: string[] | undefined,
  metaValue: string | undefined,
  presetModels: string[] | undefined,
  model: string,
): string[] {
  if (Array.isArray(rawList) && rawList.length > 0) {
    return rawList;
  }
  if (metaValue) {
    try {
      const parsed = JSON.parse(metaValue) as unknown;
      if (Array.isArray(parsed)) {
        const strs = parsed.filter((v): v is string => typeof v === "string" && v.length > 0);
        if (strs.length > 0) return strs;
      }
    } catch {
      // ignore invalid JSON metadata
    }
  }
  if (presetModels && presetModels.length > 0) {
    return presetModels;
  }
  return model ? [model] : [];
}

function parseModelSpecsMeta(
  metaValue: string | undefined,
  fallbackSpecs: ModelCapabilitySpec[] | undefined,
  availableModels: string[],
): ModelCapabilitySpec[] | undefined {
  if (metaValue) {
    try {
      const parsed = JSON.parse(metaValue) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed
          .filter((v): v is ModelCapabilitySpec => Boolean(v && typeof v === "object" && "id" in v))
          .map((v) => enrichModelSpec(String(v.id), v));
      }
    } catch {
      // ignore invalid JSON metadata
    }
  }
  if (fallbackSpecs && fallbackSpecs.length > 0) {
    return fallbackSpecs;
  }
  if (availableModels.length > 0) {
    return availableModels.map((id) => enrichModelSpec(id));
  }
  return undefined;
}

function mapRiskLevel(raw: unknown): PendingApproval["riskLevel"] {
  const s = String(raw ?? "").toLowerCase();
  if (s === "low" || s === "read_only") return "low";
  if (s === "medium") return "medium";
  if (s === "destructive") return "destructive";
  return "high";
}

function normalizeMcpApprovalOutcome(
  raw: unknown,
): McpApprovalTerminalOutcome | null {
  if (typeof raw !== "string") {
    return null;
  }
  switch (raw.trim().toLowerCase()) {
    case "approved":
    case "allow":
    case "allow_always":
      return "approved";
    case "rejected":
    case "deny":
    case "denied":
    case "denied_readonly":
      return "rejected";
    case "cancelled":
    case "canceled":
      return "cancelled";
    case "timed_out":
    case "timeout":
      return "timed_out";
    default:
      return null;
  }
}

function readOptionalString(
  obj: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

export function normalizeMcpApprovalDecidedEvent(
  rawEnvelope: {
    sessionId?: string;
    approval?: unknown;
    payload?: unknown;
  },
  eventTimestamp: string,
): McpApprovalDecidedEvent | null {
  const candidate =
    rawEnvelope.payload &&
    typeof rawEnvelope.payload === "object" &&
    !Array.isArray(rawEnvelope.payload)
      ? (rawEnvelope.payload as Record<string, unknown>)
      : rawEnvelope.approval &&
          typeof rawEnvelope.approval === "object" &&
          !Array.isArray(rawEnvelope.approval)
        ? (rawEnvelope.approval as Record<string, unknown>)
        : null;
  if (!candidate) {
    return null;
  }

  const approvalId = readOptionalString(
    candidate,
    "approvalId",
    "approval_id",
    "id",
  );
  if (!approvalId) {
    return null;
  }

  const outcome =
    normalizeMcpApprovalOutcome(candidate.outcome) ??
    normalizeMcpApprovalOutcome(candidate.decision) ??
    normalizeMcpApprovalOutcome(candidate.status);
  if (!outcome) {
    return null;
  }

  const sessionId =
    readOptionalString(candidate, "sessionId", "session_id") ??
    (typeof rawEnvelope.sessionId === "string"
      ? rawEnvelope.sessionId.trim()
      : "");
  const invocationId = readOptionalString(
    candidate,
    "invocationId",
    "invocation_id",
  );
  const toolCallId = readOptionalString(
    candidate,
    "toolCallId",
    "tool_call_id",
  );
  const taskScope = readOptionalString(candidate, "taskScope", "task_scope");
  const reason = readOptionalString(
    candidate,
    "reason",
    "decisionNote",
    "decision_note",
    "note",
  );

  return {
    approvalId,
    sessionId,
    outcome,
    ...(invocationId ? { invocationId } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(taskScope ? { taskScope } : {}),
    ...(reason ? { reason } : {}),
    timestamp: eventTimestamp,
  };
}

function localizeRemoteTestMessage(
  ok: boolean,
  statusCode: number | undefined,
  latencyMs: number,
  rawMessage?: string,
): string {
  const msg = rawMessage?.trim() ?? "";

  if (/Legacy CLI subscription|Native CLI subscription/i.test(msg)) {
    return "旧版 CLI 订阅配置已下线，请使用 API 密钥、本地模型或外部网关配置。";
  }
  if (/^API key is not configured$/i.test(msg)) {
    return "尚未配置 API 密钥，请先填写并保存密钥后再测试。";
  }
  if (statusCode === 401 || statusCode === 403) {
    return `接口可达，但鉴权失败（HTTP ${statusCode}），请检查 API 密钥是否正确。`;
  }

  const reach404 = msg.match(
    /^Endpoint reachable \((.+?) returned 404 on \/models probe\)$/i,
  );
  if (reach404) {
    return `接口连通成功（${reach404[1]} 可达，${latencyMs}ms）。`;
  }

  const httpFrom = msg.match(/^HTTP\s+(\d+)\s+from\s+(.+)$/i);
  if (httpFrom) {
    const code = Number.parseInt(httpFrom[1], 10);
    const host = httpFrom[2];
    if (code === 401 || code === 403) {
      return `接口可达，但鉴权失败（HTTP ${code}），请检查 API 密钥是否正确。`;
    }
    if (ok) {
      return `连通成功（${host}，HTTP ${code}，${latencyMs}ms）。`;
    }
    return `接口返回异常状态（${host}，HTTP ${code}，${latencyMs}ms）。`;
  }

  if (/invalid baseUrl|missing scheme|baseUrl is empty/i.test(msg)) {
    return `接口地址（Base URL）格式无效：${msg}`;
  }
  if (/context deadline exceeded|timeout/i.test(msg)) {
    return `连接超时（${latencyMs}ms），请检查网络或代理设置。`;
  }
  if (/connection refused|actively refused/i.test(msg)) {
    return "连接被拒绝，请确认目标服务或本地网关已启动。";
  }
  if (/no such host/i.test(msg)) {
    return "无法解析接口域名，请检查 Base URL 或网络连接。";
  }

  if (!msg) {
    return ok ? `连通性测试成功（${latencyMs}ms）。` : "连通性探测失败。";
  }
  if (/[\u4e00-\u9fff]/.test(msg)) {
    return msg;
  }
  return ok ? `连通成功（${latencyMs}ms）：${msg}` : `连通性测试失败：${msg}`;
}

/**
 * Connects to the Go `navis-ops-daemon` sidecar (multi-protocol LLM gateway +
 * built-in MCP server + SQLite audit + Cron scheduler) when its binary is
 * present, and falls back cleanly to a persistent encrypted local store
 * otherwise so dev & unit tests always work seamlessly.
 */
export class OpsDaemonClient {
  private dataDir: string;
  private storePath: string;
  private readonly callbacks: OpsDaemonCallbacks;
  private readonly native = getNativeBridge();
  private readonly presetById = new Map<string, ModelProfile>();

  private child: ChildProcess | null = null;
  private stderrRl: readline.Interface | null = null;
  private jobId?: string;
  private ws: WebSocket | null = null;
  private addr: string | null = null;
  private gatewayAddr: string | null = null;
  private mcpUrl: string | null = null;
  private token: string = randomBytes(24).toString("hex");
  private connected = false;
  private readonly k8sStateListeners = new Set<
    (event: K8sClusterStateEvent) => void
  >();
  private readonly sshStateListeners = new Set<
    (event: SshHostStateEvent) => void
  >();
  private readonly approvalDecidedListeners = new Set<
    (event: McpApprovalDecidedEvent) => void
  >();
  private readonly k8sClient = new K8sDaemonClient({
    isConnected: () => Boolean(this.connected && this.addr),
    requestJson: (method, endpoint, body, timeoutMs) =>
      this.requestJson(method, endpoint, body, timeoutMs),
  });
  private readonly sshClient = new SshDaemonClient({
    isConnected: () => Boolean(this.connected && this.addr),
    requestJson: (method, endpoint, body, timeoutMs) =>
      this.requestJson(method, endpoint, body, timeoutMs),
  });

  private localProfiles = new Map<string, StoredProfileRecord>();
  private localUsage = new Map<string, UsageLedgerEntry>();
  private agentModelConfig: AgentModelConfig = {
    ...DEFAULT_AGENT_MODEL_CONFIG,
    subagentDefault: { ...DEFAULT_AGENT_MODEL_CONFIG.subagentDefault },
    roleOverrides: {},
  };

  constructor(dataDir: string, callbacks: OpsDaemonCallbacks = {}) {
    this.dataDir = dataDir;
    this.storePath = path.join(dataDir, "ops-fallback-store.json");
    this.callbacks = callbacks;
    for (const preset of getDefaultModelProfiles()) {
      this.presetById.set(preset.id, preset);
    }
    this.loadLocalStore();
  }

  async getGatewayStatus(): Promise<GatewayStatus> {
    return {
      opsDaemonConnected: this.connected,
      opsDaemonAddr: this.addr ?? undefined,
    };
  }

  getFirstConfiguredProfile(): ModelProfile | null {
    for (const rec of this.localProfiles.values()) {
      if (isModelProfileConfigured(rec.profile)) {
        return { ...rec.profile };
      }
    }
    return null;
  }

  getAgentModelConfig(): AgentModelConfig {
    return {
      subagentDefault: { ...this.agentModelConfig.subagentDefault },
      enableRoleOverrides: Boolean(this.agentModelConfig.enableRoleOverrides),
      roleOverrides: { ...this.agentModelConfig.roleOverrides },
    };
  }

  saveAgentModelConfig(config: AgentModelConfig): AgentModelConfig {
    this.agentModelConfig = {
      subagentDefault: {
        followMain: config.subagentDefault?.followMain ?? true,
        profileId: config.subagentDefault?.profileId,
        modelId: config.subagentDefault?.modelId,
        effort: config.subagentDefault?.effort,
      },
      enableRoleOverrides: Boolean(config.enableRoleOverrides),
      roleOverrides: { ...(config.roleOverrides ?? {}) },
    };
    this.saveLocalStore();
    return this.getAgentModelConfig();
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get daemonAddr(): string | undefined {
    return this.addr ?? undefined;
  }

  get daemonToken(): string {
    return this.token;
  }

  get ssh(): SshDaemonClient {
    return this.sshClient;
  }

  getBuiltInMcpEndpoint(
    executionMode: ExecutionMode = "local",
  ): { url: string; token: string } | null {
    if (!this.connected || !this.addr) {
      return null;
    }
    // Never expose the master control-plane token to the Micro-VM.
    // VM callers must obtain an ephemeral lease via createProxyLease or createMcpLease.
    if (executionMode === "vm") {
      return null;
    }
    return {
      url: this.mcpUrl || `http://${this.addr}/mcp`,
      token: this.token,
    };
  }

  private buildMcpEndpointUrl(executionMode: ExecutionMode): string {
    const targetAddr =
      executionMode === "vm" && this.gatewayAddr
        ? this.gatewayAddr
        : this.addr!;
    const port = targetAddr.split(":").pop() || "8080";
    const host = executionMode === "vm" ? "192.168.127.254" : "127.0.0.1";
    return executionMode === "vm"
      ? `http://${host}:${port}/mcp`
      : this.mcpUrl || `http://${host}:${port}/mcp`;
  }

  onK8sStateEvent(listener: (event: K8sClusterStateEvent) => void): () => void {
    this.k8sStateListeners.add(listener);
    return () => {
      this.k8sStateListeners.delete(listener);
    };
  }

  onSshStateEvent(listener: (event: SshHostStateEvent) => void): () => void {
    this.sshStateListeners.add(listener);
    return () => {
      this.sshStateListeners.delete(listener);
    };
  }

  onMcpApprovalDecided(
    listener: (event: McpApprovalDecidedEvent) => void,
  ): () => void {
    this.approvalDecidedListeners.add(listener);
    return () => {
      this.approvalDecidedListeners.delete(listener);
    };
  }

  /**
   * Unseals the per-machine 32-byte SSH vault DEK using OS credential
   * protection (Windows DPAPI / macOS Keychain) and injects it into
   * `navis-ops-daemon` memory over authenticated loopback HTTP (never via
   * CLI args or env vars), zeroizing the intermediate DEK buffer immediately.
   */
  async unlockSshVault(): Promise<boolean> {
    if (!this.connected || !this.addr) {
      return false;
    }
    let dek: Buffer | null = null;
    try {
      dek = ensureSshVaultDek(this.dataDir, this.native);
      const dekBase64 = dek.toString("base64");
      dek.fill(0);
      dek = null;

      const res = await this.sshClient.unlockVault(dekBase64);
      const unlocked = Boolean(res?.unlocked);
      this.emitSshStateEvent({
        type: "vault.status",
        unlocked,
        timestamp: new Date().toISOString(),
      });
      this.callbacks.onLog?.(
        "ops-daemon",
        `ssh vault unlock status=${String(unlocked)}`,
      );
      return unlocked;
    } catch (err) {
      if (dek) {
        dek.fill(0);
        dek = null;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.callbacks.onLog?.("ops-daemon", `ssh vault unlock failed: ${msg}`);
      this.emitSshStateEvent({
        type: "vault.status",
        unlocked: false,
        timestamp: new Date().toISOString(),
      });
      return false;
    }
  }

  async healthz(): Promise<{ status: string; service?: string } | null> {
    if (!this.connected || !this.addr) {
      return null;
    }
    try {
      const res = await fetch(`http://${this.addr}/healthz`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      return (await res.json()) as { status: string; service?: string };
    } catch {
      return null;
    }
  }

  async start(): Promise<boolean> {
    const bin = this.discoverDaemonBinary();
    if (!bin) {
      return false;
    }

    fs.mkdirSync(this.dataDir, { recursive: true });
    const daemonDataDir = path.join(this.dataDir, "ops-daemon");
    const sessionsDir = path.join(this.dataDir, "sessions");
    fs.mkdirSync(daemonDataDir, { recursive: true });
    fs.mkdirSync(sessionsDir, { recursive: true });
    const caBundlePath = this.exportTrustedRootCaBundle();

    try {
      const child = spawn(
        bin,
        [
          "--addr=127.0.0.1:0",
          `--data-dir=${daemonDataDir}`,
          `--workspace-dir=${sessionsDir}`,
          `--token=${this.token}`,
          ...(caBundlePath ? [`--ca-bundle-pem=${caBundlePath}`] : []),
        ],
        {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );
      this.child = child;
      if (child.stderr) {
        const stderrRl = readline.createInterface({ input: child.stderr });
        this.stderrRl = stderrRl;
        stderrRl.on("line", (line) => {
          if (line.trim()) {
            this.callbacks.onLog?.("ops-daemon", line);
          }
        });
      }
      child.once("exit", (code, signal) => {
        if (this.stderrRl) {
          this.stderrRl.close();
          this.stderrRl = null;
        }
        if ((code !== null && code !== 0) || signal) {
          this.callbacks.onLog?.(
            "ops-daemon",
            `process exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
          );
        }
      });
      if (process.platform === "win32" && typeof child.pid === "number") {
        this.jobId = this.native.createProcessJob(child.pid, true);
      }

      const started = await new Promise<{
        addr: string;
        token: string;
        gatewayAddr?: string;
        mcpUrl?: string;
      } | null>((resolve) => {
        let settled = false;
        const finish = (
          val: {
            addr: string;
            token: string;
            gatewayAddr?: string;
            mcpUrl?: string;
          } | null,
        ) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rl.close();
          resolve(val);
        };

        const timer = setTimeout(() => finish(null), 5000);
        const rl = readline.createInterface({ input: child.stdout });
        rl.once("line", (line) => {
          try {
            const parsed = JSON.parse(line) as {
              addr?: string;
              token?: string;
              gatewayAddr?: string;
              mcpUrl?: string;
            };
            if (parsed.addr) {
              finish({
                addr: parsed.addr,
                token: parsed.token || this.token,
                gatewayAddr: parsed.gatewayAddr || undefined,
                mcpUrl: parsed.mcpUrl || undefined,
              });
              return;
            }
          } catch {
            // ignore non-json line
          }
          finish(null);
        });
        child.once("exit", () => finish(null));
      });

      if (!started) {
        this.stop();
        return false;
      }

      this.addr = started.addr;
      this.token = started.token;
      this.gatewayAddr = started.gatewayAddr ?? null;
      this.mcpUrl = started.mcpUrl ?? `http://${started.addr}/mcp`;
      this.connected = true;
      this.callbacks.onLog?.(
        "ops-daemon",
        `started addr=${started.addr}${started.gatewayAddr ? ` gatewayAddr=${started.gatewayAddr}` : ""}`,
      );
      this.connectWebSocket();
      await this.unlockSshVault();
      await this.restoreOfflineProfiles();
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  stop(): void {
    this.connected = false;
    if (this.stderrRl) {
      try {
        this.stderrRl.close();
      } catch {
        // ignore
      }
      this.stderrRl = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.jobId) {
      this.native.terminateProcessJob(this.jobId, 0);
      this.jobId = undefined;
    } else if (this.child) {
      this.child.kill();
    }
    this.child = null;
    this.addr = null;
    this.gatewayAddr = null;
    this.mcpUrl = null;
  }

  async rebindDataDir(newDataDir: string): Promise<boolean> {
    this.stop();
    this.dataDir = newDataDir;
    this.storePath = path.join(newDataDir, "ops-fallback-store.json");
    this.loadLocalStore();
    return await this.start().catch(() => false);
  }

  async listProfiles(): Promise<ModelProfile[]> {
    if (this.connected && this.addr) {
      try {
        const remote = await this.requestJson<
          RawRemoteProfile[] | { profiles?: RawRemoteProfile[] }
        >("GET", "/api/profiles");
        const rawList = Array.isArray(remote)
          ? remote
          : Array.isArray(remote?.profiles)
            ? remote.profiles
            : null;
        if (rawList && rawList.length > 0) {
          const normalized = rawList
            .filter((raw) => !isLegacySubscriptionProfile(raw))
            .map((raw) => this.normalizeRemoteProfile(raw));
          if (normalized.length > 0) {
            for (const profile of normalized) {
              const existing = this.localProfiles.get(profile.id);
              this.localProfiles.set(profile.id, {
                profile,
                encryptedApiKey: existing?.encryptedApiKey,
              });
            }
            return normalized;
          }
        }
      } catch {
        // fall through to local store
      }
    }
    return Array.from(this.localProfiles.values())
      .filter((r) => !isLegacySubscriptionProfile(r.profile))
      .map((r) => ({ ...r.profile }));
  }

  // Older clients could save a key locally while the daemon was offline.
  // Restore before listProfiles replaces the local model with a seed profile.
  private async restoreOfflineProfiles(): Promise<void> {
    const candidates = Array.from(this.localProfiles.values()).filter(
      ({ profile, encryptedApiKey }) =>
        encryptedApiKey && !profile.isPreset && profile.authHeader !== "none",
    );
    if (!candidates.length) return;

    const remote = await this.requestJson<{ profiles: RawRemoteProfile[] }>(
      "GET", "/api/profiles",
    ).catch(() => null);
    if (!Array.isArray(remote?.profiles)) {
      this.callbacks.onLog?.("ops-daemon", "offline profile check unavailable");
      return;
    }
    for (const { profile, encryptedApiKey } of candidates) {
      const seed = remote.profiles.find((p) => p.id === profile.id);
      const preset = this.presetById.get(profile.id);
      // Never overwrite an existing key, an explicit reset, or a different target.
      if (!preset || !encryptedApiKey || seed?.hasApiKey !== false ||
          !seed.enabled || seed.metadata?.isPreset !== undefined ||
          seed.provider !== preset.provider || profile.provider !== preset.provider ||
          seed.baseUrl !== preset.baseUrl || profile.baseUrl !== preset.baseUrl ||
          seed.authHeader !== preset.authHeader || profile.authHeader !== preset.authHeader ||
          seed.protocol !== preset.protocol || profile.protocol !== preset.protocol) continue;
      try {
        const key = this.native.decryptSecret(encryptedApiKey);
        if (!key || !(await this.writeRemoteProfile(profile, key)).hasApiKey) {
          throw new Error("missing key");
        }
      } catch {
        this.callbacks.onLog?.("ops-daemon", "offline profile restore failed; re-enter the model key");
      }
    }
  }

  private writeRemoteProfile(profile: ModelProfile, trimmedKey?: string): Promise<RawRemoteProfile> {
    const metadata: Record<string, string> = {
      availableModels: JSON.stringify(profile.availableModels),
      isPreset: String(profile.isPreset),
    };
    if (profile.modelSpecs && profile.modelSpecs.length > 0) {
      metadata.modelSpecs = JSON.stringify(profile.modelSpecs);
    }
    if (profile.region) {
      metadata.region = profile.region;
    }
    if (profile.syncedAt) {
      metadata.syncedAt = profile.syncedAt;
    }
    if (profile.description) metadata.description = profile.description;
    if (profile.codingPlanTag) metadata.codingPlanTag = profile.codingPlanTag;

    return this.requestJson<RawRemoteProfile>(
      "POST",
      "/api/profiles",
      {
        id: profile.id,
        name: profile.name,
        track: profile.track,
        provider: profile.provider,
        protocol: profile.protocol,
        baseUrl: profile.baseUrl,
        model: profile.model,
        authHeader: profile.authHeader,
        enabled: true,
        metadata,
        ...(trimmedKey ? { apiKey: trimmedKey } : {}),
      },
    );
  }

  async saveProfile(req: SaveModelProfileRequest): Promise<ModelProfile> {
    const id = req.id || `custom-${randomUUID().slice(0, 8)}`;
    const existing = this.localProfiles.get(id);
    const preset = this.presetById.get(id);
    const trimmedKey = req.apiKey?.trim();

    const encryptedApiKey =
      trimmedKey && trimmedKey.length > 0
        ? this.native.encryptSecret(trimmedKey)
        : existing?.encryptedApiKey;

    const hasApiKey = Boolean(encryptedApiKey);
    // Explicitly saving any preset (e.g. Ollama, DeepSeek, custom gateway)
    // flips `isPreset: false` so it cleanly counts as configured and persists across restarts.
    const isPreset = false;

    const previousSpecs = existing?.profile.modelSpecs ?? preset?.modelSpecs;
    const nextSpecs = req.modelSpecs?.map((s) => enrichModelSpec(s.id, s))
      ?? req.availableModels?.map((id) =>
        previousSpecs?.find((s) => s.id === id) ?? enrichModelSpec(id))
      ?? [...(previousSpecs ?? [])];

    // Keep explicitly typed custom IDs, but never re-add a removed default.
    const requested = req.model.trim();
    const customId = (!req.modelSpecs && !req.availableModels) ||
      (existing && requested !== existing.profile.model &&
        !previousSpecs?.some((s) => s.id === requested));
    if (requested && customId && !nextSpecs.some((s) => s.id === requested)) {
      nextSpecs.push(enrichModelSpec(requested));
    }
    const resolvedAvailableModels = enabledModelIds(nextSpecs);
    if (!resolvedAvailableModels.length) throw new Error("至少保留一个启用的模型");

    const profile: ModelProfile = {
      id,
      name: req.name,
      track: req.track,
      provider: req.provider,
      protocol: req.protocol,
      baseUrl: req.baseUrl,
      model: resolveDefaultModel(resolvedAvailableModels, requested),
      availableModels: resolvedAvailableModels,
      modelSpecs: nextSpecs,
      region: req.region ?? existing?.profile.region ?? preset?.region,
      syncedAt: req.syncedAt ?? existing?.profile.syncedAt,
      authHeader: req.authHeader,
      hasApiKey,
      isPreset,
      description:
        req.description ?? existing?.profile.description ?? preset?.description,
      codingPlanTag:
        req.codingPlanTag ??
        existing?.profile.codingPlanTag ??
        preset?.codingPlanTag,
    };

    this.localProfiles.set(id, { profile, encryptedApiKey });
    this.saveLocalStore();

    if (this.connected && this.addr) {
      const remoteSaved = await this.writeRemoteProfile(profile, trimmedKey).catch(() => null);

      if (remoteSaved && remoteSaved.id) {
        const normalized = this.normalizeRemoteProfile(remoteSaved);
        const merged: ModelProfile = {
          ...normalized,
          isPreset: profile.isPreset,
          hasApiKey: normalized.hasApiKey || Boolean(encryptedApiKey),
        };
        this.localProfiles.set(id, { profile: merged, encryptedApiKey });
        this.saveLocalStore();
        return merged;
      }
    }

    return profile;
  }

  async deleteProfile(id: string): Promise<{ ok: boolean }> {
    const existing = this.localProfiles.get(id);
    const preset = this.presetById.get(id);
    const isBuiltinPreset = Boolean(preset || BUILTIN_GO_PRESET_IDS.has(id));

    if (isBuiltinPreset && (existing || preset)) {
      // Clear saved API key and reset preset flags so it disappears from configured chat models
      // while remaining available as a template in Settings -> "添加模型".
      const base = existing?.profile ?? preset!;
      const cleared: ModelProfile = {
        ...base,
        hasApiKey: false,
        isPreset: true,
      };
      this.localProfiles.set(id, {
        profile: cleared,
        encryptedApiKey: undefined,
      });
      this.saveLocalStore();

      if (this.connected && this.addr) {
        await this.requestJson(
          "DELETE",
          `/api/profiles/${encodeURIComponent(id)}`,
        ).catch(() => undefined);
        await this.requestJson("POST", "/api/profiles", {
          id: cleared.id,
          name: cleared.name,
          track: cleared.track,
          provider: cleared.provider,
          protocol: cleared.protocol,
          baseUrl: cleared.baseUrl,
          model: cleared.model,
          authHeader: cleared.authHeader,
          enabled: true,
          metadata: {
            availableModels: JSON.stringify(cleared.availableModels),
            isPreset: "true",
            ...(cleared.description ? { description: cleared.description } : {}),
            ...(cleared.codingPlanTag
              ? { codingPlanTag: cleared.codingPlanTag }
              : {}),
          },
        }).catch(() => undefined);
      }
      return { ok: true };
    }

    this.localProfiles.delete(id);
    this.saveLocalStore();

    if (this.connected && this.addr) {
      await this.requestJson(
        "DELETE",
        `/api/profiles/${encodeURIComponent(id)}`,
      ).catch(() => undefined);
    }
    return { ok: true };
  }

  async testProfile(id: string): Promise<TestModelProfileResult> {
    const start = Date.now();

    if (this.connected && this.addr) {
      try {
        const res = await this.requestJson<{
          ok?: boolean;
          latencyMs?: number;
          statusCode?: number;
          status?: number;
          message?: string;
        }>("POST", `/api/profiles/${encodeURIComponent(id)}/test`);
        if (res && typeof res.ok === "boolean") {
          const latencyMs =
            typeof res.latencyMs === "number"
              ? res.latencyMs
              : Date.now() - start;
          const statusCode = res.statusCode ?? res.status;
          return {
            ok: res.ok,
            latencyMs,
            statusCode,
            message: localizeRemoteTestMessage(
              res.ok,
              statusCode,
              latencyMs,
              res.message,
            ),
          };
        }
      } catch {
        // fallback to direct lightweight probe
      }
    }

    const record = this.localProfiles.get(id);
    if (!record) {
      return {
        ok: false,
        latencyMs: 0,
        message: `未找到模型配置「${id}」。`,
      };
    }

    if (!record.profile.baseUrl) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: "请先填写接口地址（Base URL）后再测试连通性。",
      };
    }

    try {
      const url = record.profile.baseUrl.replace(/\/+$/, "");
      const headers: Record<string, string> = {};
      const key = record.encryptedApiKey
        ? this.native.decryptSecret(record.encryptedApiKey)
        : undefined;
      if (key) {
        if (record.profile.authHeader === "x-api-key") {
          headers["x-api-key"] = key;
          headers["anthropic-version"] = "2023-06-01";
        } else if (record.profile.authHeader === "x-goog-api-key") {
          headers["x-goog-api-key"] = key;
        } else if (record.profile.authHeader === "bearer") {
          headers["Authorization"] = `Bearer ${key}`;
        }
      }

      const probeUrl =
        buildModelsUrlCandidates(url, record.profile.protocol)[0] ??
        (url.endsWith("/models")
          ? url
          : record.profile.protocol === "google"
            ? `${url}/v1beta/models`
            : `${url}/v1/models`);
      const response = await fetch(probeUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(5000),
      });
      const latencyMs = Date.now() - start;
      if (response.ok) {
        return {
          ok: true,
          latencyMs,
          statusCode: response.status,
          message: `连通成功（HTTP ${response.status}，${latencyMs}ms）。`,
        };
      }
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          latencyMs,
          statusCode: response.status,
          message: `接口可达，但鉴权失败（HTTP ${response.status}），请检查 API 密钥是否正确。`,
        };
      }
      return {
        ok: true,
        latencyMs,
        statusCode: response.status,
        message: `网关已响应（HTTP ${response.status}，${latencyMs}ms）。`,
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const rawMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        latencyMs,
        message: localizeRemoteTestMessage(false, undefined, latencyMs, rawMsg),
      };
    }
  }

  /**
   * Fetches up-to-date model list + capabilities via Go `ops-daemon`
   * multi-candidate probe (supporting Anthropic, OpenAI, Google `/v1beta/models`,
   * and Coding Plan endpoints) or direct fallback.
   */
  async fetchProfileModels(
    req: FetchProfileModelsRequest,
  ): Promise<FetchProfileModelsResult> {
    const start = Date.now();
    const record = req.id ? this.localProfiles.get(req.id) : undefined;
    const target = record?.profile;
    const provider = req.provider ?? target?.provider ?? req.id ?? "";

    const baseUrl = (req.baseUrl ?? target?.baseUrl ?? "").trim();
    const protocol = req.protocol ?? target?.protocol ?? "anthropic";
    const authHeader =
      req.authHeader ??
      target?.authHeader ??
      (protocol === "google" ? "x-goog-api-key" : "bearer");
    const rawKey =
      req.apiKey?.trim() ||
      (record?.encryptedApiKey
        ? this.native.decryptSecret(record.encryptedApiKey)
        : undefined);

    let result: FetchProfileModelsResult | null = null;

    if (this.connected && this.addr) {
      try {
        const useSavedEndpoint =
          Boolean(req.id) &&
          !req.baseUrl &&
          !req.apiKey &&
          !req.protocol &&
          !req.authHeader;
        const remote = useSavedEndpoint
          ? await this.requestJson<{
              ok?: boolean;
              status?: number;
              latencyMs?: number;
              models?: Array<{
                id: string;
                displayName?: string;
                maxContextSize?: number;
              }>;
              probeSteps?: ModelProbeStep[];
              message?: string;
            }>("POST", `/api/profiles/${encodeURIComponent(req.id!)}/fetch-models`)
          : await this.requestJson<{
              ok?: boolean;
              status?: number;
              latencyMs?: number;
              models?: Array<{
                id: string;
                displayName?: string;
                maxContextSize?: number;
              }>;
              probeSteps?: ModelProbeStep[];
              message?: string;
            }>("POST", "/api/models/fetch", {
              id: req.id,
              baseUrl,
              protocol,
              authHeader,
              apiKey: rawKey,
              provider,
            });

        if (remote && typeof remote.ok === "boolean") {
          const latencyMs =
            typeof remote.latencyMs === "number"
              ? remote.latencyMs
              : Date.now() - start;
          const syncedAt = new Date().toISOString();
          const enriched = (remote.models ?? []).map((m) =>
            enrichModelSpec(m.id, {
              displayName: m.displayName,
              maxContextSize:
                m.maxContextSize && m.maxContextSize > 0
                  ? m.maxContextSize
                  : undefined,
            }),
          );

          if (remote.ok && enriched.length > 0) {
            result = {
              ok: true,
              source: "remote-api",
              models: enriched,
              probeSteps: remote.probeSteps ?? [],
              latencyMs,
              message: `已从接口动态拉取 ${enriched.length} 个模型（HTTP ${remote.status ?? 200}，${latencyMs}ms）。`,
              syncedAt,
            };
          } else if (
            !remote.ok &&
            remote.status !== 401 &&
            remote.status !== 403 &&
            (remote.status === 404 || remote.status === 405) &&
            provider
          ) {
            const curated = getCuratedModelsForProvider(provider);
            if (curated.length > 0) {
              result = {
                ok: true,
                source: "curated-catalog",
                models: curated,
                probeSteps: remote.probeSteps ?? [],
                latencyMs,
                message: `该套餐接口未开放 /models 查询，已合并最新推荐目录（${curated.length} 个模型）。`,
                syncedAt,
              };
            }
          }

          if (!result) {
            result = {
              ok: Boolean(remote.ok),
              source: remote.ok ? "remote-api" : "error",
              models: enriched,
              probeSteps: remote.probeSteps ?? [],
              latencyMs,
              message: localizeRemoteTestMessage(
                Boolean(remote.ok),
                remote.status,
                latencyMs,
                remote.message,
              ),
              syncedAt: remote.ok ? syncedAt : undefined,
            };
          }
        }
      } catch {
        // Fallback to direct Electron HTTP probe
      }
    }

    if (!result) {
      const direct = await fetchRemoteModelsDirect({
        baseUrl,
        protocol,
        authHeader,
        apiKey: rawKey,
        provider: provider || req.id,
      });
      result = {
        ...direct,
        syncedAt: direct.ok ? new Date().toISOString() : undefined,
      };
    }

    if (
      result.ok &&
      result.models.length > 0 &&
      req.persist !== false &&
      target
    ) {
      await this.persistDiscoveredModels(target, result.models, result.syncedAt);
    }

    return result;
  }

  private async persistDiscoveredModels(
    target: ModelProfile,
    discovered: ModelCapabilitySpec[],
    syncedAt?: string,
  ): Promise<ModelProfile> {
    const mergedSpecs = mergeModelSpecs(target.modelSpecs, discovered);
    const enabledIds = enabledModelIds(mergedSpecs);
    const nextDefaultModel = resolveDefaultModel(enabledIds, target.model);

    return await this.saveProfile({
      id: target.id,
      name: target.name,
      track: target.track,
      provider: target.provider,
      protocol: target.protocol,
      baseUrl: target.baseUrl,
      model: nextDefaultModel,
      availableModels: enabledIds.length > 0 ? enabledIds : target.availableModels,
      modelSpecs: mergedSpecs,
      region: target.region,
      syncedAt: syncedAt ?? new Date().toISOString(),
      authHeader: target.authHeader,
      description: target.description,
      codingPlanTag: target.codingPlanTag,
    });
  }

  /**
   * R03: Non-destructively registers root session identity (`id`, `workspaceDir`,
   * `readOnly`) with `ops-daemon` via `POST /api/sessions/identity` before issuing
   * model or MCP leases, preserving existing session metadata columns.
   */
  async registerSessionIdentity(
    req: RegisterSessionIdentityRequest,
  ): Promise<RegisterSessionIdentityResult | null> {
    const id = req.id.trim();
    const workspaceDir = req.workspaceDir.trim();
    if (!id || !workspaceDir) {
      throw new Error(
        "registerSessionIdentity requires non-empty id and workspaceDir",
      );
    }
    if (!this.connected || !this.addr) {
      return null;
    }
    try {
      const res = await this.requestJson<{
        id?: string;
        workspaceDir?: string;
        readOnly?: boolean;
      }>("POST", "/api/sessions/identity", {
        id,
        workspaceDir,
        readOnly: Boolean(req.readOnly),
      });
      return {
        id: typeof res?.id === "string" && res.id.trim() ? res.id.trim() : id,
        workspaceDir:
          typeof res?.workspaceDir === "string" && res.workspaceDir.trim()
            ? res.workspaceDir.trim()
            : workspaceDir,
        readOnly:
          typeof res?.readOnly === "boolean"
            ? res.readOnly
            : Boolean(req.readOnly),
      };
    } catch (err) {
      const causeMsg =
        err instanceof Error &&
        err.cause &&
        typeof err.cause === "object" &&
        "message" in err.cause
          ? String((err.cause as { message?: unknown }).message ?? "")
          : "";
      const baseMsg = err instanceof Error ? err.message : String(err);
      const detail =
        causeMsg && !baseMsg.includes(causeMsg)
          ? `${baseMsg} (${causeMsg})`
          : baseMsg;
      throw new Error(`根会话身份登记失败（${id}）：${detail}`, { cause: err });
    }
  }

  private async requestScopedLease(
    sessionId: string,
    profileId: string | undefined,
    options?: LeaseScopeOptions,
  ): Promise<(DaemonLeaseResponse & { token: string }) | null> {
    const taskScope = options?.taskScope?.trim() || undefined;
    const { investigation, ttlSeconds } = options ?? {};
    if (investigation !== undefined &&
        (!investigation || !taskScope || !sessionId.trim() || !ttlSeconds ||
         !Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 900)) {
      return null;
    }
    const res = await this.requestJson<DaemonLeaseResponse>(
      "POST",
      profileId === undefined ? "/api/mcp-leases" : "/api/leases",
      {
        sessionId,
        profileId,
        taskScope,
        readOnly: investigation ? true : options?.readOnly,
        ttlSeconds,
        investigation,
      },
    );
    const token = (res.leaseToken || res.token)?.trim();
    if (!token) return null;
    if (investigation) {
      // Older daemons ignore unknown request fields. Never return their
      // unscoped credential to a Worker, even briefly.
      const remainingMs = Date.parse(res.expiresAt ?? "") - Date.now();
      if (res.investigationVersion !== 1 || res.readOnly !== true ||
          res.workspaceSessionId !== sessionId || res.taskScope !== taskScope ||
          res.profileId !== profileId || !(remainingMs > 0 && remainingMs <= (ttlSeconds ?? 0) * 1000)) {
        await this.revokeLease(token);
        return null;
      }
    }
    return { ...res, token };
  }

  /**
   * Issues an ephemeral 256-bit proxy lease from `ops-daemon` so real API keys
   * never touch child CLI processes or the VM.
   */
  async createProxyLease(
    sessionId: string,
    profileId: string,
    executionMode: ExecutionMode,
    options?: LeaseScopeOptions,
  ): Promise<ProxyLease | null> {
    if (!this.connected || !this.addr) {
      return null;
    }
    try {
      const res = await this.requestScopedLease(sessionId, profileId, options);
      if (!res) return null;
      const leaseToken = res.token;

      const targetAddr =
        executionMode === "vm" && this.gatewayAddr
          ? this.gatewayAddr
          : this.addr;
      const port = targetAddr.split(":").pop() || "8080";
      const host = executionMode === "vm" ? "192.168.127.254" : "127.0.0.1";
      const proxyPath =
        !options?.investigation && res.proxyPath && res.proxyPath.startsWith("/")
          ? res.proxyPath
          : `/proxy/${encodeURIComponent(profileId)}`;

      return {
        leaseToken,
        proxyBaseUrl: (!options?.investigation && res.proxyUrl) || `http://${host}:${port}${proxyPath}`,
        mcpUrl: this.buildMcpEndpointUrl(executionMode),
        mcpToken: leaseToken,
      };
    } catch {
      return null;
    }
  }

  /**
   * Phase 0 alias for `createProxyLease` with explicit optional R03 `taskScope`
   * & `readOnly` claims.
   */
  async issueLease(
    sessionId: string,
    profileId: string,
    executionMode: ExecutionMode = "local",
    options?: LeaseScopeOptions,
  ): Promise<ProxyLease | null> {
    return await this.createProxyLease(
      sessionId,
      profileId,
      executionMode,
      options,
    );
  }

  /**
   * Issues an ephemeral 256-bit MCP-only lease from `ops-daemon` so sessions
   * running keyless local endpoints (e.g. Ollama) can mount `/mcp` without ever
   * receiving the master daemon token.
   */
  async createMcpLease(
    sessionId: string,
    executionMode: ExecutionMode = "local",
    options?: LeaseScopeOptions,
  ): Promise<{ url: string; token: string } | null> {
    if (!this.connected || !this.addr) {
      return null;
    }
    try {
      const res = await this.requestScopedLease(sessionId, undefined, options);
      if (!res) return null;
      return {
        url: this.buildMcpEndpointUrl(executionMode),
        token: res.token,
      };
    } catch {
      return null;
    }
  }

  /**
   * Phase 0 alias for `createMcpLease` with explicit optional R03 `taskScope`
   * & `readOnly` claims.
   */
  async issueMcpLease(
    sessionId: string,
    executionMode: ExecutionMode = "local",
    options?: LeaseScopeOptions,
  ): Promise<{ url: string; token: string } | null> {
    return await this.createMcpLease(sessionId, executionMode, options);
  }

  /**
   * R07: Explicitly cancels a pending Channel A MCP approval waiter scoped to
   * `(taskScope, invocationId)` via `POST /api/approvals/cancel-by-invocation`.
   */
  async cancelApprovalByInvocation(
    req: CancelApprovalByInvocationRequest,
  ): Promise<CancelApprovalByInvocationResult> {
    const taskScope = req.taskScope.trim();
    const invocationId = req.invocationId.trim();
    if (!this.connected || !this.addr || !taskScope || !invocationId) {
      return { cancelled: false };
    }
    const body: Record<string, unknown> = {
      taskScope,
      invocationId,
    };
    if (req.token && req.token.trim().length > 0) {
      body.token = req.token.trim();
    }
    if (req.reason && req.reason.trim().length > 0) {
      body.reason = req.reason.trim();
    }
    try {
      const res = await this.requestJson<{
        cancelled?: boolean;
        ok?: boolean;
        approvalId?: string;
        id?: string;
        status?: string;
      }>("POST", "/api/approvals/cancel-by-invocation", body);
      return {
        cancelled: Boolean(res?.cancelled ?? res?.ok),
        ...(typeof (res?.approvalId ?? res?.id) === "string"
          ? { approvalId: String(res?.approvalId ?? res?.id) }
          : {}),
        ...(typeof res?.status === "string" ? { status: res.status } : {}),
      };
    } catch (err) {
      return {
        cancelled: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async revokeLease(leaseToken: string): Promise<boolean> {
    if (!this.connected || !this.addr || !leaseToken) {
      return false;
    }
    try {
      const res = await this.requestJson<{ revoked?: boolean }>(
        "DELETE",
        `/api/leases/${encodeURIComponent(leaseToken)}`,
      );
      return Boolean(res?.revoked);
    } catch {
      return false;
    }
  }

  async decideMcpApproval(
    approvalId: string,
    decision: ApprovalDecision,
    reason?: string,
  ): Promise<boolean> {
    if (!this.connected || !this.addr) {
      return false;
    }
    const wireDecision =
      decision === "deny"
        ? "deny"
        : decision === "allow_always"
          ? "allow_always"
          : "allow";
    try {
      await this.requestJson(
        "POST",
        `/api/approvals/${encodeURIComponent(approvalId)}/decide`,
        {
          decision: wireDecision,
          note: reason ?? "",
          reason,
        },
      );
      return true;
    } catch {
      return false;
    }
  }

  async listDaemonSchedules(): Promise<DaemonScheduleRecord[]> {
    if (!this.connected || !this.addr) {
      return [];
    }
    try {
      const res = await this.requestJson<{ schedules?: DaemonScheduleRecord[] }>(
        "GET",
        "/api/schedules",
      );
      return Array.isArray(res?.schedules) ? res.schedules : [];
    } catch {
      return [];
    }
  }

  async syncSchedule(item: ScheduleItem): Promise<DaemonScheduleRecord | null> {
    if (!this.connected || !this.addr) {
      return null;
    }
    try {
      return await this.requestJson<DaemonScheduleRecord>(
        "POST",
        "/api/schedules",
        {
          id: item.id,
          name: item.name,
          cronExpr: item.cron,
          prompt: item.prompt,
          profileId: item.profileId,
          readOnly: true,
          enabled: item.enabled,
        },
      );
    } catch {
      return null;
    }
  }

  async deleteDaemonSchedule(scheduleId: string): Promise<boolean> {
    if (!this.connected || !this.addr) {
      return false;
    }
    try {
      await this.requestJson(
        "DELETE",
        `/api/schedules/${encodeURIComponent(scheduleId)}`,
      );
      return true;
    } catch {
      return false;
    }
  }

  async runDaemonSchedule(
    scheduleId: string,
  ): Promise<DaemonScheduleRecord | null> {
    if (!this.connected || !this.addr) {
      return null;
    }
    try {
      return await this.requestJson<DaemonScheduleRecord>(
        "POST",
        `/api/schedules/${encodeURIComponent(scheduleId)}/run`,
      );
    } catch {
      return null;
    }
  }

  recordUsage(
    profileId: string,
    inputTokens: number,
    outputTokens: number,
    estimatedCostUsd: number,
  ): void {
    const rec = this.localProfiles.get(profileId);
    const prev = this.localUsage.get(profileId) ?? {
      profileId,
      profileName: rec?.profile.name ?? profileId,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    };
    prev.requests += 1;
    prev.inputTokens += Math.max(0, Math.round(inputTokens));
    prev.outputTokens += Math.max(0, Math.round(outputTokens));
    prev.estimatedCostUsd += Math.max(0, estimatedCostUsd);
    this.localUsage.set(profileId, prev);
    this.saveLocalStore();
  }

  async getUsageSummary(): Promise<UsageSummary> {
    if (this.connected && this.addr) {
      try {
        const remote = await this.requestJson<RawRemoteUsageSummary>(
          "GET",
          "/api/usage",
        );
        if (remote && typeof remote === "object") {
          const rows = Array.isArray(remote.byProfile) ? remote.byProfile : [];
          const byProfile: UsageLedgerEntry[] = rows.map((row) => {
            const profileId = String(row.profileId ?? "unknown");
            const localRec = this.localProfiles.get(profileId);
            const fallbackName =
              localRec?.profile.name ??
              this.presetById.get(profileId)?.name ??
              profileId;
            return {
              profileId,
              profileName: row.profileName || fallbackName,
              requests: Number(row.requests ?? row.requestCount ?? 0),
              inputTokens: Number(row.inputTokens ?? 0),
              outputTokens: Number(row.outputTokens ?? 0),
              estimatedCostUsd: Number(row.estimatedCostUsd ?? 0),
            };
          });
          return {
            totalRequests: Number(
              remote.totalRequests ??
                byProfile.reduce((s, e) => s + e.requests, 0),
            ),
            totalInputTokens: Number(
              remote.totalInputTokens ??
                byProfile.reduce((s, e) => s + e.inputTokens, 0),
            ),
            totalOutputTokens: Number(
              remote.totalOutputTokens ??
                byProfile.reduce((s, e) => s + e.outputTokens, 0),
            ),
            totalEstimatedCostUsd: Number(
              remote.totalEstimatedCostUsd ??
                remote.totalCostUsd ??
                byProfile.reduce((s, e) => s + e.estimatedCostUsd, 0),
            ),
            byProfile,
          };
        }
      } catch {
        // fall through
      }
    }

    const byProfile = Array.from(this.localUsage.values());
    return {
      totalRequests: byProfile.reduce((s, e) => s + e.requests, 0),
      totalInputTokens: byProfile.reduce((s, e) => s + e.inputTokens, 0),
      totalOutputTokens: byProfile.reduce((s, e) => s + e.outputTokens, 0),
      totalEstimatedCostUsd: byProfile.reduce(
        (s, e) => s + e.estimatedCostUsd,
        0,
      ),
      byProfile,
    };
  }

  /* ------------------------------------------------------------------------ */
  /*  Kubernetes Multi-Cluster Control & Metadata (delegated)                 */
  /* ------------------------------------------------------------------------ */

  async listK8sClusters(): Promise<K8sClusterSummary[]> {
    return await this.k8sClient.listClusters();
  }

  async connectK8sCluster(clusterId: string): Promise<K8sClusterSummary> {
    return await this.k8sClient.connectCluster(clusterId);
  }

  async disconnectK8sCluster(clusterId: string): Promise<K8sClusterSummary> {
    return await this.k8sClient.disconnectCluster(clusterId);
  }

  async updateK8sClusterPrefs(
    req: K8sClusterPrefsUpdate,
  ): Promise<K8sClusterSummary> {
    return await this.k8sClient.updateClusterPrefs(req);
  }

  async listK8sSources(): Promise<K8sKubeconfigSource[]> {
    return await this.k8sClient.listSources();
  }

  async addK8sSource(
    req: K8sAddKubeconfigSourceRequest,
  ): Promise<K8sKubeconfigSource> {
    return await this.k8sClient.addSource(req);
  }

  async importK8sKubeconfigYaml(
    req: K8sImportKubeconfigYamlRequest,
  ): Promise<K8sImportKubeconfigYamlResult> {
    return await this.k8sClient.importKubeconfigYaml(req);
  }

  async removeK8sSource(sourceId: string): Promise<{ ok: boolean }> {
    return await this.k8sClient.removeSource(sourceId);
  }

  async rescanK8sSources(): Promise<K8sClusterSummary[]> {
    return await this.k8sClient.rescanSources();
  }

  async issueK8sStreamLease(
    req?: K8sIssueStreamLeaseRequest,
  ): Promise<K8sStreamLease> {
    return await this.k8sClient.issueStreamLease(req);
  }

  async reestablishK8s(): Promise<{ ok: boolean }> {
    return await this.k8sClient.reestablish();
  }

  async getK8sClusterOverview(clusterId: string): Promise<K8sClusterOverview> {
    return await this.k8sClient.getClusterOverview(clusterId);
  }

  async getK8sCapabilities(
    req: K8sCapabilitiesRequest,
  ): Promise<K8sCapabilities> {
    return await this.k8sClient.getCapabilities(req);
  }

  async listK8sNamespaces(clusterId: string): Promise<string[]> {
    return await this.k8sClient.listNamespaces(clusterId);
  }

  async listK8sResources(
    req: K8sListResourcesRequest,
  ): Promise<K8sCompactItem[]> {
    return await this.k8sClient.listResources(req);
  }

  async getK8sResource(
    req: K8sGetResourceRequest,
  ): Promise<K8sCompactItem | null> {
    return await this.k8sClient.getResource(req);
  }

  async getK8sPodLogs(
    clusterId: string,
    namespace: string,
    pod: string,
    opts?: K8sPodLogsRequest,
  ): Promise<K8sPodLogsResponse> {
    return await this.k8sClient.getPodLogs(clusterId, namespace, pod, opts);
  }

  async previewK8sApplyDiff(
    req: K8sSsaDiffRequest,
  ): Promise<K8sSsaDiffResult> {
    return await this.k8sClient.previewApplyDiff(req);
  }

  async applyK8sYaml(req: K8sApplyYamlRequest): Promise<K8sApplyYamlResult> {
    return await this.k8sClient.applyYaml(req);
  }

  async executeK8sAction(req: K8sActionRequest): Promise<K8sActionResult> {
    return await this.k8sClient.executeAction(req);
  }

  async getK8sRolloutHistory(
    req: K8sRolloutHistoryRequest,
  ): Promise<K8sRolloutHistoryResponse> {
    return await this.k8sClient.getRolloutHistory(req);
  }

  async listK8sPortForwards(
    req?: K8sListPortForwardsRequest,
  ): Promise<K8sPortForward[]> {
    return await this.k8sClient.listPortForwards(req);
  }

  async startK8sPortForward(
    req: K8sStartPortForwardRequest,
  ): Promise<K8sPortForward> {
    return await this.k8sClient.startPortForward(req);
  }

  async stopK8sPortForward(forwardId: string): Promise<{ ok: boolean }> {
    return await this.k8sClient.stopPortForward(forwardId);
  }

  async listK8sHelmReleases(
    req: K8sListHelmReleasesRequest,
  ): Promise<K8sHelmRelease[]> {
    return await this.k8sClient.listHelmReleases(req);
  }

  async getK8sHelmReleaseDetail(
    req: K8sHelmReleaseRefRequest,
  ): Promise<K8sHelmReleaseDetail> {
    return await this.k8sClient.getHelmReleaseDetail(req);
  }

  async installK8sHelmChart(
    req: K8sHelmInstallRequest,
  ): Promise<K8sHelmRelease> {
    return await this.k8sClient.installHelmChart(req);
  }

  async upgradeK8sHelmRelease(
    req: K8sHelmUpgradeRequest,
  ): Promise<K8sHelmRelease> {
    return await this.k8sClient.upgradeHelmRelease(req);
  }

  async rollbackK8sHelmRelease(
    req: K8sHelmRollbackRequest,
  ): Promise<K8sHelmRelease> {
    return await this.k8sClient.rollbackHelmRelease(req);
  }

  async uninstallK8sHelmRelease(
    req: K8sHelmReleaseRefRequest,
  ): Promise<{ ok: boolean }> {
    return await this.k8sClient.uninstallHelmRelease(req);
  }

  async listK8sHelmCharts(
    req?: K8sListHelmChartsRequest,
  ): Promise<K8sHelmChart[]> {
    return await this.k8sClient.listHelmCharts(req);
  }

  async previewK8sHelmUpgradeDiff(
    req: K8sHelmUpgradeRequest,
  ): Promise<K8sHelmDiffResult> {
    return await this.k8sClient.previewHelmUpgradeDiff(req);
  }

  async getK8sHelmRevisionDetail(
    req: K8sHelmRevisionDetailRequest,
  ): Promise<K8sHelmRevisionDetail> {
    return await this.k8sClient.getHelmRevisionDetail(req);
  }

  async listK8sHelmRepos(): Promise<K8sHelmRepo[]> {
    return await this.k8sClient.listHelmRepos();
  }

  async addK8sHelmRepo(req: K8sAddHelmRepoRequest): Promise<K8sHelmRepo> {
    return await this.k8sClient.addHelmRepo(req);
  }

  async removeK8sHelmRepo(
    req: K8sRemoveHelmRepoRequest,
  ): Promise<{ ok: boolean }> {
    return await this.k8sClient.removeHelmRepo(req);
  }

  async updateK8sHelmRepos(): Promise<K8sUpdateHelmReposResult> {
    return await this.k8sClient.updateHelmRepos();
  }

  async queryK8sMetrics(req: K8sMetricsQuery): Promise<K8sMetricsQueryResult> {
    return await this.k8sClient.queryMetrics(req);
  }

  async getK8sMetricsSnapshot(
    req: K8sMetricsSnapshotRequest,
  ): Promise<K8sMetricsSnapshotResult> {
    return await this.k8sClient.getMetricsSnapshot(req);
  }

  async listK8sAuditLogs(
    req?: K8sListAuditLogsRequest,
  ): Promise<K8sAuditEntry[]> {
    return await this.k8sClient.listAuditLogs(req);
  }

  private normalizeRemoteProfile(raw: RawRemoteProfile): ModelProfile {
    const id = String(raw.id);
    const meta = raw.metadata ?? {};
    const preset = this.presetById.get(id);
    const localRec = this.localProfiles.get(id)?.profile;

    let track: ModelTrack = "api-key";
    let inferredCodingPlanTag: string | undefined;
    if (raw.track === "external-gateway") {
      track = "external-gateway";
    } else if (raw.track === "coding-plan") {
      track = "api-key";
      inferredCodingPlanTag = "Coding Plan";
    } else {
      track = "api-key";
    }

    const protocol = normalizeProtocolToClient(raw.protocol ?? preset?.protocol);
    const authHeader = normalizeAuthHeader(raw.authHeader ?? preset?.authHeader);

    const model = raw.model ?? preset?.model ?? "";
    const availableModels = parseAvailableModelsMeta(
      raw.availableModels,
      meta.availableModels,
      preset?.availableModels ?? localRec?.availableModels,
      model,
    );
    const modelSpecs = parseModelSpecsMeta(
      meta.modelSpecs,
      raw.availableModels?.length || meta.availableModels ? undefined : localRec?.modelSpecs ?? preset?.modelSpecs,
      availableModels,
    );

    const hasApiKey = Boolean(raw.hasApiKey);

    const isPreset =
      typeof raw.isPreset === "boolean"
        ? raw.isPreset
        : meta.isPreset !== undefined
          ? meta.isPreset === "true"
          : localRec?.isPreset !== undefined
            ? localRec.isPreset
            : Boolean(preset?.isPreset || BUILTIN_GO_PRESET_IDS.has(id));

    const fallbackPreset =
      preset ??
      (id === "external-gateway"
        ? this.presetById.get("external-gateway-default")
        : undefined);
    const localizedName =
      raw.name && !GO_DEFAULT_ENGLISH_NAMES.has(raw.name)
        ? raw.name
        : fallbackPreset?.name || raw.name || id;
    const rawDesc = raw.description ?? meta.description;
    const localizedDescription =
      rawDesc ?? fallbackPreset?.description ?? localRec?.description ?? meta.note;

    const profile: ModelProfile = {
      id,
      name: localizedName,
      track,
      provider: raw.provider || fallbackPreset?.provider || "custom",
      protocol,
      baseUrl: raw.baseUrl ?? fallbackPreset?.baseUrl ?? "",
      model,
      availableModels,
      modelSpecs,
      region: meta.region ?? localRec?.region ?? fallbackPreset?.region,
      syncedAt: meta.syncedAt ?? localRec?.syncedAt,
      authHeader,
      hasApiKey,
      isPreset,
      description: localizedDescription,
      codingPlanTag:
        raw.codingPlanTag ??
        meta.codingPlanTag ??
        fallbackPreset?.codingPlanTag ??
        inferredCodingPlanTag,
    };
    profile.model = resolveProfileModel(profile);
    return profile;
  }

  private exportTrustedRootCaBundle(): string | null {
    try {
      const cas = this.native.getTrustedRootCas();
      if (!Array.isArray(cas) || cas.length === 0) {
        return null;
      }
      const pemBlocks = cas
        .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
        .filter((entry) => entry.length > 0);
      if (pemBlocks.length === 0) {
        return null;
      }
      const caBundlePath = path.join(this.dataDir, "trusted-root-cas.pem");
      fs.writeFileSync(caBundlePath, `${pemBlocks.join("\n")}\n`, "utf8");
      return caBundlePath;
    } catch {
      return null;
    }
  }

  private discoverDaemonBinary(): string | null {
    const binName =
      process.platform === "win32" ? "navis-ops-daemon.exe" : "navis-ops-daemon";
    const candidates = [
      process.env.NAVIS_OPS_DAEMON_BIN,
      path.resolve(process.cwd(), "services/bin", binName),
      path.resolve(process.cwd(), "../../services/bin", binName),
      path.resolve(opsDaemonClientDir, "../../../../services/bin", binName),
      path.resolve(opsDaemonClientDir, "../../../services/bin", binName),
      path.resolve(process.cwd(), "../../services/ops-daemon", binName),
      ...(process.resourcesPath
        ? [path.join(process.resourcesPath, "bin", binName)]
        : []),
    ].filter((v): v is string => Boolean(v));

    for (const c of candidates) {
      if (fs.existsSync(c)) {
        return c;
      }
    }
    return null;
  }

  private connectWebSocket(): void {
    if (!this.addr) return;
    try {
      const ws = new WebSocket(
        `ws://${this.addr}/ws?token=${encodeURIComponent(this.token)}`,
      );
      this.ws = ws;
      ws.on("message", (data) => {
        try {
          const parsed = JSON.parse(data.toString("utf8")) as {
            type?: string;
            event?: string;
            sessionId?: string;
            timestamp?: number | string;
            approval?: PendingApproval;
            payload?: Record<string, unknown> | unknown[];
          };
          const eventType = parsed.type || parsed.event;
          const eventTimestamp =
            typeof parsed.timestamp === "number"
              ? new Date(parsed.timestamp).toISOString()
              : typeof parsed.timestamp === "string" && parsed.timestamp
                ? parsed.timestamp
                : new Date().toISOString();

          if (eventType === "approval.requested") {
            const raw = (parsed.approval ||
              (parsed.payload && !Array.isArray(parsed.payload)
                ? parsed.payload
                : undefined)) as Record<string, unknown> | undefined;
            if (raw && this.callbacks.onMcpApprovalRequested) {
              const toolName = String(raw.toolName ?? raw.tool ?? "mcp_tool");
              const rawTitle =
                typeof raw.title === "string" ? raw.title.trim() : "";
              const rawDiff =
                typeof raw.diffPreview === "string"
                  ? raw.diffPreview
                  : typeof raw.diff_preview === "string"
                    ? raw.diff_preview
                    : undefined;
              const rawClusterId =
                typeof raw.clusterId === "string"
                  ? raw.clusterId
                  : typeof raw.cluster_id === "string"
                    ? raw.cluster_id
                    : undefined;

              this.callbacks.onMcpApprovalRequested({
                id: String(raw.id ?? randomUUID()),
                sessionId: String(raw.sessionId ?? parsed.sessionId ?? ""),
                requestId: String(raw.requestId ?? raw.id ?? ""),
                kind: "mcp_mutating",
                toolName,
                title:
                  rawTitle || `审批变更类 MCP 工具（${toolName}）`,
                summary: String(raw.summary ?? raw.description ?? ""),
                input: raw.input ?? {},
                diffPreview: rawDiff,
                clusterId: rawClusterId || undefined,
                riskLevel: mapRiskLevel(raw.riskLevel),
                createdAt:
                  typeof raw.createdAt === "string"
                    ? raw.createdAt
                    : new Date().toISOString(),
              });
            }
          } else if (eventType === "approval.decided") {
            const decided = normalizeMcpApprovalDecidedEvent(
              parsed,
              eventTimestamp,
            );
            if (decided) {
              this.emitMcpApprovalDecided(decided);
            }
          } else if (eventType === "schedule.fired") {
            const payloadObj =
              parsed.payload && !Array.isArray(parsed.payload)
                ? parsed.payload
                : undefined;
            const scheduleId = String(payloadObj?.scheduleId ?? "");
            if (scheduleId && this.callbacks.onScheduleFired) {
              this.callbacks.onScheduleFired(scheduleId);
            }
          } else if (eventType === "k8s.cluster.state") {
            const ev = normalizeK8sClusterStateEvent(
              parsed.payload,
              eventTimestamp,
            );
            if (ev) {
              const payloadObj =
                parsed.payload &&
                typeof parsed.payload === "object" &&
                !Array.isArray(parsed.payload)
                  ? (parsed.payload as Record<string, unknown>)
                  : null;
              if (
                ev.type === "clusters.reloaded" &&
                !Array.isArray(payloadObj?.clusters) &&
                this.connected &&
                this.addr
              ) {
                void this.listK8sClusters()
                  .then((clusters) => {
                    this.emitK8sStateEvent({ ...ev, clusters });
                  })
                  .catch(() => {
                    this.emitK8sStateEvent(ev);
                  });
              } else {
                this.emitK8sStateEvent(ev);
              }
            }
          } else if (eventType === "k8s.portforward.state") {
            const ev = normalizeK8sPortForwardStateEvent(
              parsed.payload,
              eventTimestamp,
            );
            if (ev) {
              this.emitK8sStateEvent(ev);
            }
          } else if (
            eventType === "ssh.host.state" ||
            eventType === "ssh.tunnel.state" ||
            eventType === "ssh.vault.state"
          ) {
            void dispatchNormalizedSshBusEvent(parsed.payload, eventTimestamp, {
              connected: Boolean(this.connected && this.addr),
              listHosts: () => this.sshClient.listHosts(),
              listConfigSources: () => this.sshClient.listSshConfigSources(),
              emit: (ev) => this.emitSshStateEvent(ev),
            });
          }
        } catch {
          // ignore invalid ws payload
        }
      });
      ws.on("close", () => {
        if (this.ws === ws) {
          this.ws = null;
        }
      });
      ws.on("error", () => {
        // handled by close
      });
    } catch {
      // ignore ws init failure
    }
  }

  private emitK8sStateEvent(event: K8sClusterStateEvent): void {
    this.callbacks.onK8sStateEvent?.(event);
    for (const listener of this.k8sStateListeners) {
      try {
        listener(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  private emitSshStateEvent(event: SshHostStateEvent): void {
    this.callbacks.onSshStateEvent?.(event);
    for (const listener of this.sshStateListeners) {
      try {
        listener(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  private emitMcpApprovalDecided(event: McpApprovalDecidedEvent): void {
    this.callbacks.onMcpApprovalDecided?.(event);
    for (const listener of this.approvalDecidedListeners) {
      try {
        listener(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  private async requestJson<T = unknown>(
    method: string,
    endpoint: string,
    body?: unknown,
    timeoutMs = 8000,
  ): Promise<T> {
    if (!this.addr) {
      if (endpoint.startsWith("/api/ssh")) {
        throw formatSshDaemonError(
          method,
          endpoint,
          503,
          JSON.stringify({
            code: "DAEMON_DISCONNECTED",
            httpStatus: 503,
            error: "ops-daemon is not connected",
            retryable: true,
          }),
        );
      }
      throw new Error("ops-daemon is not connected");
    }
    const res = await fetch(`http://${this.addr}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      if (endpoint.startsWith("/api/ssh")) {
        throw formatSshDaemonError(method, endpoint, res.status, text);
      }
      let detail = "";
      let k8sErrorPayload: string | null = null;
      if (text) {
        try {
          const parsed = JSON.parse(text) as {
            error?: unknown;
            code?: unknown;
            httpStatus?: unknown;
            k8sReason?: unknown;
            details?: unknown;
            retryable?: unknown;
          };
          if (typeof parsed?.error === "string" && parsed.error) {
            detail = parsed.error;
          }
          if (
            parsed &&
            typeof parsed === "object" &&
            (typeof parsed.code === "string" ||
              typeof parsed.httpStatus === "number" ||
              typeof parsed.k8sReason === "string" ||
              Array.isArray(parsed.details) ||
              typeof parsed.retryable === "boolean")
          ) {
            const payload = {
              code:
                typeof parsed.code === "string" && parsed.code
                  ? parsed.code
                  : "INTERNAL",
              httpStatus:
                typeof parsed.httpStatus === "number"
                  ? parsed.httpStatus
                  : res.status,
              ...(typeof parsed.k8sReason === "string" && parsed.k8sReason
                ? { k8sReason: parsed.k8sReason }
                : {}),
              message: detail || `HTTP ${res.status}`,
              ...(Array.isArray(parsed.details) && parsed.details.length > 0
                ? {
                    details: parsed.details.filter(
                      (item): item is string => typeof item === "string",
                    ),
                  }
                : {}),
              retryable:
                typeof parsed.retryable === "boolean"
                  ? parsed.retryable
                  : res.status >= 500 ||
                    res.status === 429 ||
                    res.status === 409,
            };
            k8sErrorPayload = `NAVIS_K8S_ERR:${JSON.stringify(payload)}`;
          }
        } catch {
          detail = text.slice(0, 200);
        }
      }
      throw new Error(
        `ops-daemon ${method} ${endpoint} failed: HTTP ${res.status}${detail ? ` - ${detail}` : ""}${k8sErrorPayload ? ` ${k8sErrorPayload}` : ""}`,
      );
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  private loadLocalStore(): void {
    this.localProfiles.clear();
    this.localUsage.clear();
    for (const preset of getDefaultModelProfiles()) {
      this.localProfiles.set(preset.id, { profile: preset });
    }

    if (!fs.existsSync(this.storePath)) {
      return;
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.storePath, "utf8"),
      ) as Partial<FallbackStoreData>;
      for (const rec of parsed.profiles ?? []) {
        if (!rec?.profile?.id) continue;
        const rawProfile = rec.profile as unknown as Record<string, unknown>;
        if (
          isLegacySubscriptionProfile({
            id: typeof rawProfile.id === "string" ? rawProfile.id : undefined,
            track:
              typeof rawProfile.track === "string"
                ? rawProfile.track
                : undefined,
            protocol:
              typeof rawProfile.protocol === "string"
                ? rawProfile.protocol
                : undefined,
          })
        ) {
          continue;
        }
        const track: ModelTrack =
          rawProfile.track === "external-gateway"
            ? "external-gateway"
            : "api-key";
        const profile: ModelProfile = {
          id: String(rawProfile.id),
          name: String(rawProfile.name ?? rawProfile.id),
          track,
          provider: String(rawProfile.provider ?? "custom"),
          protocol: normalizeProtocolToClient(
            typeof rawProfile.protocol === "string"
              ? rawProfile.protocol
              : undefined,
          ),
          baseUrl: String(rawProfile.baseUrl ?? ""),
          model: String(rawProfile.model ?? ""),
          availableModels: Array.isArray(rawProfile.availableModels)
            ? rawProfile.availableModels.filter(
                (v): v is string => typeof v === "string" && v.length > 0,
              )
            : [],
          modelSpecs: Array.isArray(rawProfile.modelSpecs)
            ? (rawProfile.modelSpecs as ModelCapabilitySpec[])
            : undefined,
          region:
            typeof rawProfile.region === "string"
              ? rawProfile.region
              : undefined,
          syncedAt:
            typeof rawProfile.syncedAt === "string"
              ? rawProfile.syncedAt
              : undefined,
          authHeader: normalizeAuthHeader(
            typeof rawProfile.authHeader === "string"
              ? rawProfile.authHeader
              : undefined,
          ),
          hasApiKey: Boolean(rawProfile.hasApiKey),
          isPreset: Boolean(rawProfile.isPreset),
          description:
            typeof rawProfile.description === "string"
              ? rawProfile.description
              : undefined,
          codingPlanTag:
            typeof rawProfile.codingPlanTag === "string"
              ? rawProfile.codingPlanTag
              : undefined,
        };
        profile.model = resolveProfileModel(profile);
        // Migrate legacy untouched ollama-local preset from `hasApiKey: true` to `false`
        if (
          profile.id === "ollama-local" &&
          profile.isPreset &&
          !rec.encryptedApiKey
        ) {
          profile.hasApiKey = false;
        }
        this.localProfiles.set(profile.id, {
          profile,
          encryptedApiKey: rec.encryptedApiKey,
        });
      }
      if (parsed.usage) {
        for (const [k, v] of Object.entries(parsed.usage)) {
          this.localUsage.set(k, v);
        }
      }
      if (parsed.agentModelConfig) {
        const sanitizeSelection = (
          sel?: AgentModelConfig["subagentDefault"],
        ): AgentModelConfig["subagentDefault"] => {
          if (
            !sel ||
            (sel.profileId && isLegacySubscriptionProfile({ id: sel.profileId }))
          ) {
            return { followMain: true };
          }
          return {
            followMain: sel.followMain ?? true,
            profileId: sel.profileId,
            modelId: sel.modelId,
            effort: sel.effort,
          };
        };
        const rawOverrides = parsed.agentModelConfig.roleOverrides ?? {};
        const roleOverrides: AgentModelConfig["roleOverrides"] = {};
        for (const role of ["Explore", "Plan", "Review", "General"] as const) {
          if (rawOverrides[role]) {
            roleOverrides[role] = sanitizeSelection(rawOverrides[role]);
          }
        }
        this.agentModelConfig = {
          subagentDefault: sanitizeSelection(
            parsed.agentModelConfig.subagentDefault,
          ),
          enableRoleOverrides: Boolean(
            parsed.agentModelConfig.enableRoleOverrides,
          ),
          roleOverrides,
        };
      }
    } catch {
      // ignore corrupted local store
    }
  }

  private saveLocalStore(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const data: FallbackStoreData = {
        profiles: Array.from(this.localProfiles.values()),
        usage: Object.fromEntries(this.localUsage.entries()),
        agentModelConfig: this.agentModelConfig,
      };
      fs.writeFileSync(this.storePath, JSON.stringify(data, null, 2), "utf8");
    } catch {
      // ignore write errors
    }
  }
}

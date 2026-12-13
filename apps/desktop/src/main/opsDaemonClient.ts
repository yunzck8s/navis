import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import WebSocket from "ws";
import type {
  ApprovalDecision,
  ExecutionMode,
  ModelProfile,
  PendingApproval,
  SaveModelProfileRequest,
  TestModelProfileResult,
  UsageLedgerEntry,
  UsageSummary,
} from "@navis/ipc-contract";
import { getDefaultModelProfiles } from "./authEnvBuilder.js";
import { getNativeBridge } from "./nativeBridge.js";

export interface OpsDaemonCallbacks {
  onMcpApprovalRequested?: (approval: PendingApproval) => void;
  onScheduleFired?: (scheduleId: string) => void;
}

interface StoredProfileRecord {
  profile: ModelProfile;
  encryptedApiKey?: string;
}

interface FallbackStoreData {
  profiles: StoredProfileRecord[];
  usage: Record<string, UsageLedgerEntry>;
}

export interface ProxyLease {
  leaseToken: string;
  proxyBaseUrl: string;
  mcpUrl?: string;
  mcpToken?: string;
}

/**
 * Connects to the Go `navis-ops-daemon` sidecar (Bifrost LLM gateway + built-in
 * MCP server + SQLite audit + Cron scheduler) when its binary is present, and
 * falls back cleanly to a persistent encrypted local store otherwise so dev &
 * unit tests always work seamlessly.
 */
export class OpsDaemonClient {
  private readonly dataDir: string;
  private readonly storePath: string;
  private readonly callbacks: OpsDaemonCallbacks;
  private readonly native = getNativeBridge();

  private child: ChildProcess | null = null;
  private jobId?: string;
  private ws: WebSocket | null = null;
  private addr: string | null = null;
  private token: string = randomBytes(24).toString("hex");
  private connected = false;

  private localProfiles = new Map<string, StoredProfileRecord>();
  private localUsage = new Map<string, UsageLedgerEntry>();

  constructor(dataDir: string, callbacks: OpsDaemonCallbacks = {}) {
    this.dataDir = dataDir;
    this.storePath = path.join(dataDir, "ops-fallback-store.json");
    this.callbacks = callbacks;
    this.loadLocalStore();
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get daemonAddr(): string | undefined {
    return this.addr ?? undefined;
  }

  getBuiltInMcpEndpoint(): { url: string; token: string } | null {
    if (!this.connected || !this.addr) {
      return null;
    }
    return {
      url: `http://${this.addr}/mcp`,
      token: this.token,
    };
  }

  async start(): Promise<boolean> {
    const bin = this.discoverDaemonBinary();
    if (!bin) {
      return false;
    }

    fs.mkdirSync(this.dataDir, { recursive: true });
    const daemonDataDir = path.join(this.dataDir, "ops-daemon");
    fs.mkdirSync(daemonDataDir, { recursive: true });

    try {
      const child = spawn(
        bin,
        [
          "--addr=127.0.0.1:0",
          `--data-dir=${daemonDataDir}`,
          `--token=${this.token}`,
        ],
        {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );
      this.child = child;
      if (typeof child.pid === "number") {
        this.jobId = this.native.createProcessJob(child.pid, true);
      }

      const started = await new Promise<{ addr: string; token: string } | null>(
        (resolve) => {
          const timer = setTimeout(() => resolve(null), 5000);
          const rl = readline.createInterface({ input: child.stdout });
          rl.once("line", (line) => {
            clearTimeout(timer);
            try {
              const parsed = JSON.parse(line) as {
                addr?: string;
                token?: string;
              };
              if (parsed.addr) {
                resolve({
                  addr: parsed.addr,
                  token: parsed.token || this.token,
                });
                return;
              }
            } catch {
              // ignore non-json line
            }
            resolve(null);
          });
          child.once("exit", () => {
            clearTimeout(timer);
            resolve(null);
          });
        },
      );

      if (!started) {
        this.stop();
        return false;
      }

      this.addr = started.addr;
      this.token = started.token;
      this.connected = true;
      this.connectWebSocket();
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  stop(): void {
    this.connected = false;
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
  }

  async listProfiles(): Promise<ModelProfile[]> {
    if (this.connected && this.addr) {
      try {
        const remote = await this.requestJson<ModelProfile[]>(
          "GET",
          "/api/profiles",
        );
        if (Array.isArray(remote) && remote.length > 0) {
          return remote;
        }
      } catch {
        // fall through to local store
      }
    }
    return Array.from(this.localProfiles.values()).map((r) => ({
      ...r.profile,
    }));
  }

  async saveProfile(req: SaveModelProfileRequest): Promise<ModelProfile> {
    const id = req.id || `custom-${randomUUID().slice(0, 8)}`;
    const existing = this.localProfiles.get(id);

    const encryptedApiKey =
      req.apiKey && req.apiKey.trim().length > 0
        ? this.native.encryptSecret(req.apiKey.trim())
        : existing?.encryptedApiKey;

    const hasApiKey =
      req.track === "subscription" ||
      req.authHeader === "none" ||
      Boolean(encryptedApiKey);

    const profile: ModelProfile = {
      id,
      name: req.name,
      track: req.track,
      provider: req.provider,
      harness: req.harness,
      protocol: req.protocol,
      baseUrl: req.baseUrl,
      model: req.model,
      availableModels:
        req.availableModels && req.availableModels.length > 0
          ? req.availableModels
          : existing?.profile.availableModels?.length
            ? existing.profile.availableModels
            : req.model
              ? [req.model]
              : [],
      authHeader: req.authHeader,
      hasApiKey,
      isPreset: existing?.profile.isPreset ?? false,
      description: req.description ?? existing?.profile.description,
      codingPlanTag: req.codingPlanTag ?? existing?.profile.codingPlanTag,
    };

    this.localProfiles.set(id, { profile, encryptedApiKey });
    this.saveLocalStore();

    if (this.connected && this.addr) {
      await this.requestJson("POST", "/api/profiles", {
        ...profile,
        ...(req.apiKey ? { apiKey: req.apiKey } : {}),
      }).catch(() => undefined);
    }

    return profile;
  }

  async deleteProfile(id: string): Promise<{ ok: boolean }> {
    const existing = this.localProfiles.get(id);
    if (existing?.profile.isPreset) {
      // Clear stored key rather than removing built-in preset
      this.localProfiles.set(id, {
        profile: {
          ...existing.profile,
          hasApiKey:
            existing.profile.track === "subscription" ||
            existing.profile.authHeader === "none",
        },
        encryptedApiKey: undefined,
      });
    } else {
      this.localProfiles.delete(id);
    }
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
    const record = this.localProfiles.get(id);
    if (!record) {
      return {
        ok: false,
        latencyMs: 0,
        message: `Profile "${id}" not found.`,
      };
    }

    if (record.profile.track === "subscription") {
      return {
        ok: true,
        latencyMs: Date.now() - start,
        message: "Official CLI subscription profile uses local CLI authentication.",
      };
    }

    if (this.connected && this.addr) {
      try {
        const res = await this.requestJson<TestModelProfileResult>(
          "POST",
          `/api/profiles/${encodeURIComponent(id)}/test`,
        );
        if (res && typeof res.ok === "boolean") {
          return res;
        }
      } catch {
        // fallback to direct lightweight probe
      }
    }

    if (!record.profile.baseUrl) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: "Base URL is required to test connectivity.",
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
        } else if (record.profile.authHeader === "bearer") {
          headers["Authorization"] = `Bearer ${key}`;
        }
      }

      const probeUrl = url.endsWith("/models") ? url : `${url}/v1/models`;
      const response = await fetch(probeUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(5000),
      });
      const latencyMs = Date.now() - start;
      // 200, 401/403/404/405 still tell us whether endpoint is reachable vs auth failed
      if (response.ok) {
        return {
          ok: true,
          latencyMs,
          statusCode: response.status,
          message: `Connected successfully (HTTP ${response.status}).`,
        };
      }
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          latencyMs,
          statusCode: response.status,
          message: `Endpoint reachable, but authentication failed (HTTP ${response.status}). Check your API key.`,
        };
      }
      return {
        ok: true,
        latencyMs,
        statusCode: response.status,
        message: `Gateway responded with HTTP ${response.status} (${latencyMs}ms).`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Issues an ephemeral 256-bit proxy lease from `ops-daemon` so real API keys
   * never touch child CLI processes or the VM.
   */
  async createProxyLease(
    sessionId: string,
    profileId: string,
    executionMode: ExecutionMode,
  ): Promise<ProxyLease | null> {
    if (!this.connected || !this.addr) {
      return null;
    }
    try {
      const res = await this.requestJson<{
        token?: string;
        leaseToken?: string;
        proxyUrl?: string;
      }>("POST", "/api/leases", { sessionId, profileId });
      const leaseToken = res.leaseToken || res.token;
      if (!leaseToken) return null;

      const port = this.addr.split(":").pop() || "8080";
      const host = executionMode === "vm" ? "192.168.127.254" : "127.0.0.1";
      return {
        leaseToken,
        proxyBaseUrl:
          res.proxyUrl ||
          `http://${host}:${port}/proxy/${encodeURIComponent(profileId)}`,
        mcpUrl: `http://${host}:${port}/mcp`,
        mcpToken: this.token,
      };
    } catch {
      return null;
    }
  }

  getCustomGatewayVirtualKey(profileId: string): string | undefined {
    const rec = this.localProfiles.get(profileId);
    if (!rec || rec.profile.track !== "external-gateway" || !rec.encryptedApiKey) {
      return undefined;
    }
    try {
      return this.native.decryptSecret(rec.encryptedApiKey);
    } catch {
      return undefined;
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
    try {
      await this.requestJson(
        "POST",
        `/api/approvals/${encodeURIComponent(approvalId)}/decide`,
        {
          decision: decision === "deny" ? "deny" : "allow",
          reason,
        },
      );
      return true;
    } catch {
      return false;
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
        const remote = await this.requestJson<UsageSummary>("GET", "/api/usage");
        if (remote && Array.isArray(remote.byProfile)) {
          return remote;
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

  private discoverDaemonBinary(): string | null {
    const binName =
      process.platform === "win32" ? "navis-ops-daemon.exe" : "navis-ops-daemon";
    const candidates = [
      process.env.NAVIS_OPS_DAEMON_BIN,
      path.resolve(process.cwd(), "services/bin", binName),
      path.resolve(process.cwd(), "../../services/bin", binName),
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
            approval?: PendingApproval;
            payload?: Record<string, unknown>;
          };
          const eventType = parsed.type || parsed.event;
          if (eventType === "approval.requested") {
            const raw = (parsed.approval || parsed.payload) as
              | Record<string, unknown>
              | undefined;
            if (raw && this.callbacks.onMcpApprovalRequested) {
              this.callbacks.onMcpApprovalRequested({
                id: String(raw.id ?? randomUUID()),
                sessionId: String(raw.sessionId ?? ""),
                requestId: String(raw.requestId ?? raw.id ?? ""),
                kind: "mcp_mutating",
                toolName: String(raw.toolName ?? raw.tool ?? "mcp_tool"),
                title: String(raw.title ?? "Approve Mutating MCP Operation"),
                summary: String(raw.summary ?? raw.description ?? ""),
                input: raw.input ?? {},
                diffPreview:
                  typeof raw.diffPreview === "string"
                    ? raw.diffPreview
                    : undefined,
                riskLevel: "high",
                createdAt:
                  typeof raw.createdAt === "string"
                    ? raw.createdAt
                    : new Date().toISOString(),
              });
            }
          } else if (eventType === "schedule.fired") {
            const scheduleId = String(parsed.payload?.scheduleId ?? "");
            if (scheduleId && this.callbacks.onScheduleFired) {
              this.callbacks.onScheduleFired(scheduleId);
            }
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

  private async requestJson<T = unknown>(
    method: string,
    endpoint: string,
    body?: unknown,
  ): Promise<T> {
    if (!this.addr) {
      throw new Error("ops-daemon is not connected");
    }
    const res = await fetch(`http://${this.addr}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`ops-daemon ${method} ${endpoint} failed: HTTP ${res.status}`);
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  private loadLocalStore(): void {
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
        if (rec?.profile?.id) {
          this.localProfiles.set(rec.profile.id, rec);
        }
      }
      if (parsed.usage) {
        for (const [k, v] of Object.entries(parsed.usage)) {
          this.localUsage.set(k, v);
        }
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
      };
      fs.writeFileSync(this.storePath, JSON.stringify(data, null, 2), "utf8");
    } catch {
      // ignore write errors
    }
  }
}

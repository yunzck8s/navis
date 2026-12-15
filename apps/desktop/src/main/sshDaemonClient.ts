import type {
  SshAuditEntry,
  SshBookmark,
  SshBookmarkSaveInput,
  SshCommandHistoryItem,
  SshConfigSource,
  SshDuplicateHostRequest,
  SshExportHostsRequest,
  SshExportHostsResult,
  SshGenerateKeyPairRequest,
  SshGroup,
  SshGroupReorderRequest,
  SshGroupSaveInput,
  SshHostSaveInput,
  SshHostStateEvent,
  SshHostStatus,
  SshHostSummary,
  SshIdentitySaveInput,
  SshIdentitySummary,
  SshImportHostsRequest,
  SshImportHostsResult,
  SshIssueStreamLeaseRequest,
  SshKeyPairResult,
  SshKnownHost,
  SshListAuditLogsRequest,
  SshListBookmarksRequest,
  SshListCommandHistoryRequest,
  SshListProcessesRequest,
  SshListTunnelsRequest,
  SshPingHostsRequest,
  SshPingHostsResult,
  SshProcessItem,
  SshQuickCommand,
  SshQuickCommandSaveInput,
  SshReestablishAllResult,
  SshSftpChmodChownRequest,
  SshSftpControlTransferRequest,
  SshSftpControlTransferResult,
  SshSftpDeleteRequest,
  SshSftpEntry,
  SshSftpExtractRequest,
  SshSftpListRequest,
  SshSftpListResult,
  SshSftpListTransfersRequest,
  SshSftpMkdirRequest,
  SshSftpPrivilegeStatus,
  SshSftpReadFileRequest,
  SshSftpReadFileResult,
  SshSftpRenameRequest,
  SshSftpSetPrivilegeRequest,
  SshSftpStartCrossTransferRequest,
  SshSftpStartDownloadRequest,
  SshSftpStartUploadRequest,
  SshSftpStatRequest,
  SshSftpWriteFileRequest,
  SshSftpWriteFileResult,
  SshSignalProcessRequest,
  SshStreamLease,
  SshTestConnectionRequest,
  SshTestConnectionResult,
  SshTransferJob,
  SshTunnel,
  SshTunnelSaveInput,
} from "@navis/ipc-contract";

export interface SshDaemonTransport {
  isConnected(): boolean;
  requestJson<T = unknown>(
    method: string,
    endpoint: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<T>;
}

/**
 * Formats an `ops-daemon` HTTP error response from `/api/ssh/*` into an Error
 * containing a structured `NAVIS_SSH_ERR:{json}` suffix parsed by `lib/sshError.ts`.
 */
export function formatSshDaemonError(
  method: string,
  endpoint: string,
  status: number,
  rawText: string,
): Error {
  let detail = "";
  let sshErrorPayload: string | null = null;
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as {
        error?: unknown;
        message?: unknown;
        code?: unknown;
        httpStatus?: unknown;
        sshReason?: unknown;
        details?: unknown;
        retryable?: unknown;
      };
      if (typeof parsed?.error === "string" && parsed.error) {
        detail = parsed.error;
      } else if (typeof parsed?.message === "string" && parsed.message) {
        detail = parsed.message;
      }
      if (
        parsed &&
        typeof parsed === "object" &&
        (typeof parsed.code === "string" ||
          typeof parsed.httpStatus === "number" ||
          typeof parsed.sshReason === "string" ||
          Array.isArray(parsed.details) ||
          typeof parsed.retryable === "boolean")
      ) {
        const payload = {
          code:
            typeof parsed.code === "string" && parsed.code
              ? parsed.code
              : "INTERNAL",
          httpStatus:
            typeof parsed.httpStatus === "number" ? parsed.httpStatus : status,
          ...(typeof parsed.sshReason === "string" && parsed.sshReason
            ? { sshReason: parsed.sshReason }
            : {}),
          message: detail || `HTTP ${status}`,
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
              : status === 502 || status === 503 || status === 504,
        };
        sshErrorPayload = `NAVIS_SSH_ERR:${JSON.stringify(payload)}`;
      }
    } catch {
      detail = rawText.slice(0, 200);
    }
  }
  return new Error(
    `ops-daemon ${method} ${endpoint} failed: HTTP ${status}${detail ? ` - ${detail}` : ""}${sshErrorPayload ? ` ${sshErrorPayload}` : ""}`,
  );
}

/**
 * Normalizes `ssh.host.state`, `ssh.tunnel.state`, and `ssh.vault.state`
 * EventBus WebSocket payloads into discriminated `SshHostStateEvent` objects.
 */
export function normalizeSshHostStateEvent(
  rawPayload: unknown,
  fallbackTimestamp: string,
): SshHostStateEvent | null {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }
  const p = rawPayload as Record<string, unknown>;
  const ts =
    typeof p.timestamp === "string" && p.timestamp
      ? p.timestamp
      : fallbackTimestamp;

  if (p.type === "host.status" && p.host && typeof p.host === "object") {
    return {
      type: "host.status",
      host: p.host as SshHostSummary,
      timestamp: ts,
    };
  }
  if (p.type === "sources.updated" && Array.isArray(p.sources)) {
    return {
      type: "sources.updated",
      sources: p.sources as SshConfigSource[],
      timestamp: ts,
    };
  }
  if (p.type === "tunnel.updated" && Array.isArray(p.tunnels)) {
    return {
      type: "tunnel.updated",
      tunnels: p.tunnels as SshTunnel[],
      timestamp: ts,
    };
  }
  if (p.type === "vault.status" && typeof p.unlocked === "boolean") {
    return {
      type: "vault.status",
      unlocked: p.unlocked,
      timestamp: ts,
    };
  }
  if (
    p.type === "hosts.reloaded" ||
    p.reason === "ssh_config_sync" ||
    p.reason === "ssh_config_rescan" ||
    Array.isArray(p.hosts)
  ) {
    return {
      type: "hosts.reloaded",
      hosts: Array.isArray(p.hosts) ? (p.hosts as SshHostSummary[]) : [],
      timestamp: ts,
    };
  }
  if (typeof p.hostId === "string" && p.hostId && typeof p.status === "string") {
    return {
      type: "hosts.reloaded",
      hosts: [],
      timestamp: ts,
    };
  }
  if (Array.isArray(p.sources)) {
    return {
      type: "sources.updated",
      sources: p.sources as SshConfigSource[],
      timestamp: ts,
    };
  }
  if (Array.isArray(p.tunnels)) {
    return {
      type: "tunnel.updated",
      tunnels: p.tunnels as SshTunnel[],
      timestamp: ts,
    };
  }
  if (p.host && typeof p.host === "object") {
    return {
      type: "host.status",
      host: p.host as SshHostSummary,
      timestamp: ts,
    };
  }
  if (typeof p.id === "string" && typeof p.host === "string") {
    return {
      type: "host.status",
      host: rawPayload as SshHostSummary,
      timestamp: ts,
    };
  }
  if (typeof p.unlocked === "boolean") {
    return {
      type: "vault.status",
      unlocked: p.unlocked,
      timestamp: ts,
    };
  }
  return null;
}

export interface SshBusDispatchDeps {
  connected: boolean;
  listHosts: () => Promise<SshHostSummary[]>;
  listConfigSources: () => Promise<SshConfigSource[]>;
  emit: (event: SshHostStateEvent) => void;
}

/**
 * Resolves Go EventBus `ssh.host.state` / `ssh.tunnel.state` / `ssh.vault.state`
 * payloads into hydrated `SshHostStateEvent` broadcasts without ever wiping
 * renderer host state if a background fetch fails.
 */
export async function dispatchNormalizedSshBusEvent(
  rawPayload: unknown,
  fallbackTimestamp: string,
  deps: SshBusDispatchDeps,
): Promise<void> {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return;
  }
  const p = rawPayload as Record<string, unknown>;
  const ts =
    typeof p.timestamp === "string" && p.timestamp
      ? p.timestamp
      : fallbackTimestamp;

  // Go dialer/manager.go emits `{ hostId, status, statusMessage }`.
  if (
    typeof p.hostId === "string" &&
    p.hostId &&
    typeof p.status === "string" &&
    !(p.host && typeof p.host === "object")
  ) {
    if (!deps.connected) return;
    try {
      const hosts = await deps.listHosts();
      const matched = hosts.find((h) => h.id === p.hostId);
      if (matched) {
        deps.emit({
          type: "host.status",
          host: {
            ...matched,
            status: p.status as SshHostStatus,
            ...(typeof p.statusMessage === "string"
              ? { statusMessage: p.statusMessage }
              : {}),
          },
          timestamp: ts,
        });
      } else {
        deps.emit({
          type: "hosts.reloaded",
          hosts,
          timestamp: ts,
        });
      }
    } catch {
      // Never emit an empty hosts.reloaded that would wipe renderer state.
    }
    return;
  }

  const isConfigRescan =
    p.reason === "ssh_config_rescan" || p.reason === "ssh_config_sync";
  const ev = normalizeSshHostStateEvent(rawPayload, fallbackTimestamp);
  if (!ev) return;

  if (ev.type === "hosts.reloaded" && !Array.isArray(p.hosts)) {
    if (!deps.connected) return;
    try {
      const hosts = await deps.listHosts();
      deps.emit({ ...ev, hosts });
    } catch {
      // Never emit empty hosts: [] on transient daemon error.
    }
    if (isConfigRescan) {
      try {
        const sources = await deps.listConfigSources();
        deps.emit({ type: "sources.updated", sources, timestamp: ts });
      } catch {
        // Ignore transient source refresh error.
      }
    }
    return;
  }

  deps.emit(ev);
  if (isConfigRescan && deps.connected) {
    try {
      const sources = await deps.listConfigSources();
      deps.emit({ type: "sources.updated", sources, timestamp: ts });
    } catch {
      // Ignore transient source refresh error.
    }
  }
}

/**
 * SSH / SFTP / Monitor / Tunnel Control-Plane REST client backed by
 * `navis-ops-daemon`'s host-only `controlMux` (`/api/ssh/*`).
 */
export class SshDaemonClient {
  private readonly transport: SshDaemonTransport;

  constructor(transport: SshDaemonTransport) {
    this.transport = transport;
  }

  /* ------------------------------------------------------------------------ */
  /*  Vault Lifecycle (Host Memory Only — Never Exposed to Renderer or VM)    */
  /* ------------------------------------------------------------------------ */

  async unlockVault(dekBase64: string): Promise<{ unlocked: boolean }> {
    const res = await this.transport.requestJson<{ unlocked?: boolean }>(
      "POST",
      "/api/ssh/vault/unlock",
      { dekBase64 },
      10_000,
    );
    return { unlocked: Boolean(res?.unlocked) };
  }

  async getVaultStatus(): Promise<{ unlocked: boolean }> {
    if (!this.transport.isConnected()) return { unlocked: false };
    const res = await this.transport.requestJson<{ unlocked?: boolean }>(
      "GET",
      "/api/ssh/vault/status",
    );
    return { unlocked: Boolean(res?.unlocked) };
  }

  async lockVault(): Promise<{ unlocked: boolean }> {
    if (!this.transport.isConnected()) return { unlocked: false };
    const res = await this.transport.requestJson<{ unlocked?: boolean }>(
      "POST",
      "/api/ssh/vault/lock",
      {},
    );
    return { unlocked: Boolean(res?.unlocked) };
  }

  /* ------------------------------------------------------------------------ */
  /*  Stream Lease & Host Lifecycle                                           */
  /* ------------------------------------------------------------------------ */

  async issueStreamLease(
    req?: SshIssueStreamLeaseRequest,
  ): Promise<SshStreamLease> {
    return await this.transport.requestJson<SshStreamLease>(
      "POST",
      "/api/ssh/stream-leases",
      req ?? {},
    );
  }

  async reestablishAll(): Promise<SshReestablishAllResult> {
    if (!this.transport.isConnected()) {
      return { ok: false, reconnectedHostIds: [], failed: {} };
    }
    const res = await this.transport.requestJson<
      Partial<SshReestablishAllResult>
    >("POST", "/api/ssh/reestablish", {}, 15_000);
    return {
      ok: Boolean(res?.ok ?? true),
      reconnectedHostIds: Array.isArray(res?.reconnectedHostIds)
        ? res.reconnectedHostIds
        : [],
      failed: res?.failed ?? {},
    };
  }

  async disconnectHost(hostId: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{ ok?: boolean }>(
      "POST",
      `/api/ssh/hosts/${encodeURIComponent(hostId)}/disconnect`,
      {},
    );
    return { ok: Boolean(res?.ok ?? true) };
  }

  /* ------------------------------------------------------------------------ */
  /*  Hosts                                                                   */
  /* ------------------------------------------------------------------------ */

  async listHosts(): Promise<SshHostSummary[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      SshHostSummary[] | { hosts?: SshHostSummary[] }
    >("GET", "/api/ssh/hosts");
    return Array.isArray(res) ? res : (res?.hosts ?? []);
  }

  async saveHost(req: SshHostSaveInput): Promise<SshHostSummary> {
    if (req.id) {
      return await this.transport.requestJson<SshHostSummary>(
        "PUT",
        `/api/ssh/hosts/${encodeURIComponent(req.id)}`,
        req,
      );
    }
    return await this.transport.requestJson<SshHostSummary>(
      "POST",
      "/api/ssh/hosts",
      req,
    );
  }

  async deleteHost(hostId: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      deleted?: boolean;
    }>("DELETE", `/api/ssh/hosts/${encodeURIComponent(hostId)}`);
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  async duplicateHost(req: SshDuplicateHostRequest): Promise<SshHostSummary> {
    return await this.transport.requestJson<SshHostSummary>(
      "POST",
      `/api/ssh/hosts/${encodeURIComponent(req.hostId)}/duplicate`,
      req.title ? { title: req.title } : {},
    );
  }

  async testConnection(
    req: SshTestConnectionRequest,
  ): Promise<SshTestConnectionResult> {
    const timeoutMs = Math.max(req.timeoutMs ?? 20_000, 15_000) + 5_000;
    const raw = await this.transport.requestJson<
      SshTestConnectionResult & { errorMessage?: string }
    >("POST", "/api/ssh/hosts/test", req, timeoutMs);
    if (raw?.error && typeof raw.error === "object") {
      const errObj = raw.error as NonNullable<SshTestConnectionResult["error"]> & {
        error?: string;
      };
      const normalizedMessage =
        (typeof errObj.message === "string" && errObj.message) ||
        (typeof errObj.error === "string" && errObj.error) ||
        (typeof raw.errorMessage === "string" && raw.errorMessage) ||
        "";
      return {
        ...raw,
        error: {
          ...errObj,
          message: normalizedMessage,
        },
      };
    }
    return raw;
  }

  async pingHosts(req?: SshPingHostsRequest): Promise<SshPingHostsResult> {
    if (!this.transport.isConnected()) return { results: [] };
    const timeoutMs = Math.max(req?.timeoutMs ?? 15_000, 10_000) + 5_000;
    const res = await this.transport.requestJson<SshPingHostsResult>(
      "POST",
      "/api/ssh/hosts/ping",
      req ?? {},
      timeoutMs,
    );
    return { results: Array.isArray(res?.results) ? res.results : [] };
  }

  /* ------------------------------------------------------------------------ */
  /*  Groups                                                                  */
  /* ------------------------------------------------------------------------ */

  async listGroups(): Promise<SshGroup[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      SshGroup[] | { groups?: SshGroup[] }
    >("GET", "/api/ssh/groups");
    return Array.isArray(res) ? res : (res?.groups ?? []);
  }

  async saveGroup(req: SshGroupSaveInput): Promise<SshGroup> {
    if (req.id) {
      return await this.transport.requestJson<SshGroup>(
        "PUT",
        `/api/ssh/groups/${encodeURIComponent(req.id)}`,
        req,
      );
    }
    return await this.transport.requestJson<SshGroup>(
      "POST",
      "/api/ssh/groups",
      req,
    );
  }

  async deleteGroup(groupId: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      deleted?: boolean;
    }>("DELETE", `/api/ssh/groups/${encodeURIComponent(groupId)}`);
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  async reorderGroups(req: SshGroupReorderRequest): Promise<SshGroup[]> {
    const res = await this.transport.requestJson<
      SshGroup[] | { groups?: SshGroup[] }
    >("POST", "/api/ssh/groups/reorder", req);
    return Array.isArray(res) ? res : (res?.groups ?? []);
  }

  /* ------------------------------------------------------------------------ */
  /*  Identities, Key Pairs & Known Hosts                                     */
  /* ------------------------------------------------------------------------ */

  async listIdentities(): Promise<SshIdentitySummary[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      SshIdentitySummary[] | { identities?: SshIdentitySummary[] }
    >("GET", "/api/ssh/identities");
    return Array.isArray(res) ? res : (res?.identities ?? []);
  }

  async saveIdentity(req: SshIdentitySaveInput): Promise<SshIdentitySummary> {
    if (req.id) {
      return await this.transport.requestJson<SshIdentitySummary>(
        "PUT",
        `/api/ssh/identities/${encodeURIComponent(req.id)}`,
        req,
      );
    }
    return await this.transport.requestJson<SshIdentitySummary>(
      "POST",
      "/api/ssh/identities",
      req,
    );
  }

  async deleteIdentity(identityId: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      deleted?: boolean;
    }>("DELETE", `/api/ssh/identities/${encodeURIComponent(identityId)}`);
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  async generateKeyPair(
    req: SshGenerateKeyPairRequest,
  ): Promise<SshKeyPairResult> {
    return await this.transport.requestJson<SshKeyPairResult>(
      "POST",
      "/api/ssh/identities/generate-key",
      req,
      30_000,
    );
  }

  async listKnownHosts(): Promise<SshKnownHost[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      SshKnownHost[] | { knownHosts?: SshKnownHost[] }
    >("GET", "/api/ssh/known-hosts");
    return Array.isArray(res) ? res : (res?.knownHosts ?? []);
  }

  async removeKnownHost(hostPort: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      deleted?: boolean;
    }>("DELETE", `/api/ssh/known-hosts?hostPort=${encodeURIComponent(hostPort)}`);
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  /* ------------------------------------------------------------------------ */
  /*  ~/.ssh/config Discovery, Import, Export & Audit                         */
  /* ------------------------------------------------------------------------ */

  async listSshConfigSources(): Promise<SshConfigSource[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      SshConfigSource[] | { sources?: SshConfigSource[] }
    >("GET", "/api/ssh/config/sources");
    return Array.isArray(res) ? res : (res?.sources ?? []);
  }

  async rescanSshConfig(): Promise<SshHostSummary[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      SshHostSummary[] | { hosts?: SshHostSummary[] }
    >("POST", "/api/ssh/config/rescan", {}, 15_000);
    return Array.isArray(res) ? res : (res?.hosts ?? []);
  }

  async importHosts(
    req: SshImportHostsRequest,
  ): Promise<SshImportHostsResult> {
    const res = await this.transport.requestJson<Partial<SshImportHostsResult>>(
      "POST",
      "/api/ssh/import",
      req,
      15_000,
    );
    return {
      imported: Array.isArray(res?.imported) ? res.imported : [],
      skipped: typeof res?.skipped === "number" ? res.skipped : 0,
      warnings: Array.isArray(res?.warnings) ? res.warnings : [],
    };
  }

  async exportHosts(
    req?: SshExportHostsRequest,
  ): Promise<SshExportHostsResult> {
    const res = await this.transport.requestJson<Partial<SshExportHostsResult>>(
      "POST",
      "/api/ssh/export",
      req ?? {},
    );
    return {
      format: res?.format === "json" ? "json" : "ssh_config",
      content: typeof res?.content === "string" ? res.content : "",
      hostCount: typeof res?.hostCount === "number" ? res.hostCount : 0,
      redactedSecrets: res?.redactedSecrets ?? true,
    };
  }

  async listAuditLogs(req?: SshListAuditLogsRequest): Promise<SshAuditEntry[]> {
    if (!this.transport.isConnected()) return [];
    const params = new URLSearchParams();
    if (req?.hostId) params.set("hostId", req.hostId);
    if (req?.actor) params.set("actor", req.actor);
    if (req?.limit !== undefined) params.set("limit", String(req.limit));
    const qs = params.toString();
    const res = await this.transport.requestJson<
      SshAuditEntry[] | { entries?: SshAuditEntry[] }
    >("GET", `/api/ssh/audit${qs ? `?${qs}` : ""}`);
    return Array.isArray(res) ? res : (res?.entries ?? []);
  }

  /* ------------------------------------------------------------------------ */
  /*  SFTP & Processes (M2 Routes)                                            */
  /* ------------------------------------------------------------------------ */

  async sftpList(req: SshSftpListRequest): Promise<SshSftpListResult> {
    return await this.transport.requestJson<SshSftpListResult>(
      "POST",
      "/api/ssh/sftp/list",
      req,
      30_000,
    );
  }

  async sftpStat(req: SshSftpStatRequest): Promise<SshSftpEntry> {
    return await this.transport.requestJson<SshSftpEntry>(
      "POST",
      "/api/ssh/sftp/stat",
      req,
      15_000,
    );
  }

  async sftpMkdir(
    req: SshSftpMkdirRequest,
  ): Promise<{ ok: boolean; path: string }> {
    const res = await this.transport.requestJson<{ ok?: boolean; path?: string }>(
      "POST",
      "/api/ssh/sftp/mkdir",
      req,
      15_000,
    );
    return { ok: Boolean(res?.ok ?? true), path: res?.path ?? req.path };
  }

  async sftpRename(req: SshSftpRenameRequest): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{ ok?: boolean }>(
      "POST",
      "/api/ssh/sftp/rename",
      req,
      15_000,
    );
    return { ok: Boolean(res?.ok ?? true) };
  }

  async sftpDelete(
    req: SshSftpDeleteRequest,
  ): Promise<{ ok: boolean; deletedCount: number }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      deletedCount?: number;
    }>("POST", "/api/ssh/sftp/delete", req, 60_000);
    return {
      ok: Boolean(res?.ok ?? true),
      deletedCount: res?.deletedCount ?? req.paths.length,
    };
  }

  async sftpChmodChown(
    req: SshSftpChmodChownRequest,
  ): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{ ok?: boolean }>(
      "POST",
      "/api/ssh/sftp/chmod-chown",
      req,
      60_000,
    );
    return { ok: Boolean(res?.ok ?? true) };
  }

  async sftpReadFile(
    req: SshSftpReadFileRequest,
  ): Promise<SshSftpReadFileResult> {
    return await this.transport.requestJson<SshSftpReadFileResult>(
      "POST",
      "/api/ssh/sftp/read",
      req,
      30_000,
    );
  }

  async sftpWriteFile(
    req: SshSftpWriteFileRequest,
  ): Promise<SshSftpWriteFileResult> {
    return await this.transport.requestJson<SshSftpWriteFileResult>(
      "POST",
      "/api/ssh/sftp/write",
      req,
      30_000,
    );
  }

  async sftpExtract(
    req: SshSftpExtractRequest,
  ): Promise<{ ok: boolean; targetDir: string }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      targetDir?: string;
    }>("POST", "/api/ssh/sftp/extract", req, 120_000);
    return {
      ok: Boolean(res?.ok ?? true),
      targetDir: res?.targetDir ?? req.targetDir ?? "",
    };
  }

  async sftpSetPrivilege(
    req: SshSftpSetPrivilegeRequest,
  ): Promise<SshSftpPrivilegeStatus> {
    return await this.transport.requestJson<SshSftpPrivilegeStatus>(
      "POST",
      "/api/ssh/sftp/privilege",
      req,
      30_000,
    );
  }

  async sftpStartUpload(
    req: SshSftpStartUploadRequest,
  ): Promise<SshTransferJob> {
    return await this.transport.requestJson<SshTransferJob>(
      "POST",
      "/api/ssh/sftp/upload",
      req,
      30_000,
    );
  }

  async sftpStartDownload(
    req: SshSftpStartDownloadRequest,
  ): Promise<SshTransferJob> {
    return await this.transport.requestJson<SshTransferJob>(
      "POST",
      "/api/ssh/sftp/download",
      req,
      30_000,
    );
  }

  async sftpStartCrossTransfer(
    req: SshSftpStartCrossTransferRequest,
  ): Promise<SshTransferJob> {
    return await this.transport.requestJson<SshTransferJob>(
      "POST",
      "/api/ssh/sftp/cross-transfer",
      req,
      30_000,
    );
  }

  async sftpControlTransfer(
    req: SshSftpControlTransferRequest,
  ): Promise<SshSftpControlTransferResult> {
    const res = await this.transport.requestJson<
      Partial<SshSftpControlTransferResult>
    >(
      "POST",
      `/api/ssh/sftp/transfers/${encodeURIComponent(req.jobId)}/control`,
      { action: req.action },
      15_000,
    );
    return {
      ok: Boolean(res?.ok ?? true),
      ...(res?.job ? { job: res.job } : {}),
    };
  }

  async sftpListTransfers(
    req?: SshSftpListTransfersRequest,
  ): Promise<SshTransferJob[]> {
    if (!this.transport.isConnected()) return [];
    const params = new URLSearchParams();
    if (req?.hostId) params.set("hostId", req.hostId);
    if (req?.status) params.set("status", req.status);
    const qs = params.toString();
    const res = await this.transport.requestJson<
      SshTransferJob[] | { transfers?: SshTransferJob[]; jobs?: SshTransferJob[] }
    >("GET", `/api/ssh/sftp/transfers${qs ? `?${qs}` : ""}`);
    if (Array.isArray(res)) return res;
    return res?.transfers ?? res?.jobs ?? [];
  }

  async listProcesses(req: SshListProcessesRequest): Promise<SshProcessItem[]> {
    const res = await this.transport.requestJson<
      SshProcessItem[] | { processes?: SshProcessItem[] }
    >(
      "GET",
      `/api/ssh/hosts/${encodeURIComponent(req.hostId)}/processes`,
      undefined,
      20_000,
    );
    return Array.isArray(res) ? res : (res?.processes ?? []);
  }

  async signalProcess(req: SshSignalProcessRequest): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{ ok?: boolean }>(
      "POST",
      `/api/ssh/hosts/${encodeURIComponent(req.hostId)}/processes/signal`,
      {
        pid: req.pid,
        signal: req.signal,
        useSudo: req.useSudo,
      },
      15_000,
    );
    return { ok: Boolean(res?.ok ?? true) };
  }

  /* ------------------------------------------------------------------------ */
  /*  Tunnels, Quick Commands, Bookmarks & Command History (M3 Routes)        */
  /* ------------------------------------------------------------------------ */

  async listTunnels(req?: SshListTunnelsRequest): Promise<SshTunnel[]> {
    if (!this.transport.isConnected()) return [];
    const qs = req?.hostId ? `?hostId=${encodeURIComponent(req.hostId)}` : "";
    const res = await this.transport.requestJson<
      SshTunnel[] | { tunnels?: SshTunnel[] }
    >("GET", `/api/ssh/tunnels${qs}`);
    return Array.isArray(res) ? res : (res?.tunnels ?? []);
  }

  async saveTunnel(req: SshTunnelSaveInput): Promise<SshTunnel> {
    if (req.id) {
      return await this.transport.requestJson<SshTunnel>(
        "PUT",
        `/api/ssh/tunnels/${encodeURIComponent(req.id)}`,
        req,
      );
    }
    return await this.transport.requestJson<SshTunnel>(
      "POST",
      "/api/ssh/tunnels",
      req,
    );
  }

  async deleteTunnel(tunnelId: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      deleted?: boolean;
    }>("DELETE", `/api/ssh/tunnels/${encodeURIComponent(tunnelId)}`);
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  async startTunnel(tunnelId: string): Promise<SshTunnel> {
    return await this.transport.requestJson<SshTunnel>(
      "POST",
      `/api/ssh/tunnels/${encodeURIComponent(tunnelId)}/start`,
      {},
      15_000,
    );
  }

  async stopTunnel(tunnelId: string): Promise<SshTunnel> {
    return await this.transport.requestJson<SshTunnel>(
      "POST",
      `/api/ssh/tunnels/${encodeURIComponent(tunnelId)}/stop`,
      {},
      15_000,
    );
  }

  async listQuickCommands(): Promise<SshQuickCommand[]> {
    if (!this.transport.isConnected()) return [];
    const res = await this.transport.requestJson<
      SshQuickCommand[] | { commands?: SshQuickCommand[] }
    >("GET", "/api/ssh/quick-commands");
    return Array.isArray(res) ? res : (res?.commands ?? []);
  }

  async saveQuickCommand(
    req: SshQuickCommandSaveInput,
  ): Promise<SshQuickCommand> {
    if (req.id) {
      return await this.transport.requestJson<SshQuickCommand>(
        "PUT",
        `/api/ssh/quick-commands/${encodeURIComponent(req.id)}`,
        req,
      );
    }
    return await this.transport.requestJson<SshQuickCommand>(
      "POST",
      "/api/ssh/quick-commands",
      req,
    );
  }

  async deleteQuickCommand(commandId: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      deleted?: boolean;
    }>("DELETE", `/api/ssh/quick-commands/${encodeURIComponent(commandId)}`);
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  async listBookmarks(req?: SshListBookmarksRequest): Promise<SshBookmark[]> {
    if (!this.transport.isConnected()) return [];
    const qs = req?.hostId ? `?hostId=${encodeURIComponent(req.hostId)}` : "";
    const res = await this.transport.requestJson<
      SshBookmark[] | { bookmarks?: SshBookmark[] }
    >("GET", `/api/ssh/bookmarks${qs}`);
    return Array.isArray(res) ? res : (res?.bookmarks ?? []);
  }

  async saveBookmark(req: SshBookmarkSaveInput): Promise<SshBookmark> {
    if (req.id) {
      return await this.transport.requestJson<SshBookmark>(
        "PUT",
        `/api/ssh/bookmarks/${encodeURIComponent(req.id)}`,
        req,
      );
    }
    return await this.transport.requestJson<SshBookmark>(
      "POST",
      "/api/ssh/bookmarks",
      req,
    );
  }

  async deleteBookmark(bookmarkId: string): Promise<{ ok: boolean }> {
    const res = await this.transport.requestJson<{
      ok?: boolean;
      deleted?: boolean;
    }>("DELETE", `/api/ssh/bookmarks/${encodeURIComponent(bookmarkId)}`);
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  async listCommandHistory(
    req?: SshListCommandHistoryRequest,
  ): Promise<SshCommandHistoryItem[]> {
    if (!this.transport.isConnected()) return [];
    const params = new URLSearchParams();
    if (req?.hostId) params.set("hostId", req.hostId);
    if (req?.query) params.set("query", req.query);
    if (req?.limit !== undefined) params.set("limit", String(req.limit));
    const qs = params.toString();
    const res = await this.transport.requestJson<
      SshCommandHistoryItem[] | { items?: SshCommandHistoryItem[] }
    >("GET", `/api/ssh/command-history${qs ? `?${qs}` : ""}`);
    return Array.isArray(res) ? res : (res?.items ?? []);
  }
}

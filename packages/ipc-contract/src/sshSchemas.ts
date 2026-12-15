import { z } from "zod";
import {
  SshErrorEnvelopeSchema,
  SshProcessItemSchema,
  SshShellIntegrationModeSchema,
  SshTunnelSchema,
} from "./sshRuntimeSchemas.js";

/* -------------------------------------------------------------------------- */
/*  navis.ssh — Core Host, Group, Identity, Config, Audit & Cowork Schemas    */
/* -------------------------------------------------------------------------- */

export const SshHostStatusSchema = z.enum([
  "disconnected",
  "dialing",
  "hostkey_verify",
  "authenticating",
  "awaiting_2fa",
  "connected",
  "reconnecting",
  "auth_failed",
  "unreachable",
]);
export type SshHostStatus = z.infer<typeof SshHostStatusSchema>;

export const SshHostSourceSchema = z.enum(["manual", "ssh_config"]);
export type SshHostSource = z.infer<typeof SshHostSourceSchema>;

export const SshEnvTagSchema = z.enum(["prod", "staging", "dev", ""]);
export type SshEnvTag = z.infer<typeof SshEnvTagSchema>;

export const SshAuthTypeSchema = z.enum([
  "password",
  "private_key",
  "agent",
  "interactive",
  "identity",
  "external_vault",
]);
export type SshAuthType = z.infer<typeof SshAuthTypeSchema>;

export const SshAuthMethodSchema = z.enum([
  "publickey",
  "agent",
  "keyboard-interactive",
  "password",
]);
export type SshAuthMethod = z.infer<typeof SshAuthMethodSchema>;

export const SshIdentityKindSchema = z.enum([
  "password",
  "private_key",
  "interactive",
]);
export type SshIdentityKind = z.infer<typeof SshIdentityKindSchema>;

export const SshKeyAlgorithmSchema = z.enum(["ed25519", "rsa4096"]);
export type SshKeyAlgorithm = z.infer<typeof SshKeyAlgorithmSchema>;

export const SshExternalVaultProviderSchema = z.enum([
  "os_keychain",
  "keepassxc",
  "onepassword",
]);
export type SshExternalVaultProvider = z.infer<
  typeof SshExternalVaultProviderSchema
>;

export const SshExternalCredRefSchema = z.object({
  provider: SshExternalVaultProviderSchema,
  reference: z.string().min(1),
  service: z.string().optional(),
  account: z.string().optional(),
  databasePath: z.string().optional(),
  entryTitle: z.string().optional(),
  field: z.string().optional(),
});
export type SshExternalCredRef = z.infer<typeof SshExternalCredRefSchema>;

export const SshHostOptionsSchema = z.object({
  authOrder: z.array(SshAuthMethodSchema).optional(),
  keepaliveIntervalSec: z.number().int().nonnegative().max(3600).optional(),
  keepaliveCountMax: z.number().int().positive().max(100).optional(),
  connectTimeoutSec: z.number().int().positive().max(300).optional(),
  termType: z.string().max(64).optional(),
  startupCommand: z.string().max(4096).optional(),
  initialCwd: z.string().max(1024).optional(),
  env: z.record(z.string()).optional(),
  shellIntegration: SshShellIntegrationModeSchema.optional(),
  enableZmodem: z.boolean().optional(),
  enableMonitor: z.boolean().optional(),
  monitorIntervalMs: z.number().int().min(3000).max(60_000).optional(),
  identityFilePath: z.string().max(1024).optional(),
  proxyCommand: z.string().max(1024).optional(),
  encoding: z.enum(["utf-8", "gbk"]).optional(),
});
export type SshHostOptions = z.infer<typeof SshHostOptionsSchema>;

export const SshHostOsInfoSchema = z.object({
  distro: z.string().optional(),
  name: z.string().optional(),
  version: z.string().optional(),
  kernel: z.string().optional(),
  arch: z.string().optional(),
  cpuCores: z.number().int().nonnegative().optional(),
  memoryTotalBytes: z.number().nonnegative().optional(),
  diskTotalBytes: z.number().nonnegative().optional(),
});
export type SshHostOsInfo = z.infer<typeof SshHostOsInfoSchema>;

/* -------------------------------------------------------------------------- */
/*  Groups & Hosts (Zero Plaintext Secrets on Read)                           */
/* -------------------------------------------------------------------------- */

export const SshGroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  parentId: z.string().nullable().optional(),
  color: z.string().max(32).optional(),
  sortOrder: z.number().int().default(0),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type SshGroup = z.infer<typeof SshGroupSchema>;

export const SshGroupSaveInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(120),
  parentId: z.string().nullable().optional(),
  color: z.string().max(32).optional(),
  sortOrder: z.number().int().optional(),
});
export type SshGroupSaveInput = z.infer<typeof SshGroupSaveInputSchema>;

export const SshGroupDeleteRequestSchema = z.object({
  groupId: z.string().min(1),
});
export type SshGroupDeleteRequest = z.infer<typeof SshGroupDeleteRequestSchema>;

export const SshGroupReorderRequestSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      parentId: z.string().nullable().optional(),
      sortOrder: z.number().int(),
    }),
  ),
});
export type SshGroupReorderRequest = z.infer<
  typeof SshGroupReorderRequestSchema
>;

/**
 * Read-side SSH host summary returned across IPC / HTTP boundaries.
 * Intentionally omits all plaintext credential fields (`password`, `privateKey`,
 * `passphrase`, `secretCiphertext`); Zod strips any unexpected secret keys.
 */
export const SshHostSummarySchema = z.object({
  id: z.string().min(1),
  groupId: z.string().nullable().optional(),
  source: SshHostSourceSchema.default("manual"),
  sourcePath: z.string().optional(),
  title: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().default("root"),
  authType: SshAuthTypeSchema.default("password"),
  identityId: z.string().nullable().optional(),
  externalCred: SshExternalCredRefSchema.nullable().optional(),
  hasSecret: z.boolean().default(false),
  hasPassphrase: z.boolean().default(false),
  publicKeyFingerprint: z.string().optional(),
  proxyJumpChain: z.array(z.string().min(1)).max(20).default([]),
  proxyUrl: z.string().optional(),
  disableProxy: z.boolean().default(false),
  forwardAgent: z.boolean().default(false),
  verifyHostKey: z.boolean().default(true),
  envTag: SshEnvTagSchema.default(""),
  colorAccent: z.string().optional(),
  favorite: z.boolean().default(false),
  options: SshHostOptionsSchema.default({}),
  note: z.string().default(""),
  osInfo: SshHostOsInfoSchema.optional(),
  latencyMs: z.number().nonnegative().nullable().optional(),
  status: SshHostStatusSchema.default("disconnected"),
  statusMessage: z.string().optional(),
  lastConnectedAt: z.string().nullable().optional(),
  connectCount: z.number().int().nonnegative().default(0),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type SshHostSummary = z.infer<typeof SshHostSummarySchema>;

/**
 * Write-only host mutation payload. Optional secret fields are accepted only
 * on write and sealed into the OS-keychain/DPAPI-backed AES-256-GCM vault.
 */
export const SshHostSaveInputSchema = z.object({
  id: z.string().min(1).optional(),
  groupId: z.string().nullable().optional(),
  source: SshHostSourceSchema.optional(),
  title: z.string().min(1).max(160),
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().min(1).max(128),
  authType: SshAuthTypeSchema.default("password"),
  identityId: z.string().nullable().optional(),
  externalCred: SshExternalCredRefSchema.nullable().optional(),
  password: z.string().optional(),
  privateKey: z.string().optional(),
  passphrase: z.string().optional(),
  clearSecret: z.boolean().optional(),
  proxyJumpChain: z.array(z.string().min(1)).max(20).optional(),
  proxyUrl: z.string().max(512).optional(),
  disableProxy: z.boolean().optional(),
  forwardAgent: z.boolean().optional(),
  verifyHostKey: z.boolean().optional(),
  envTag: SshEnvTagSchema.optional(),
  colorAccent: z.string().max(32).optional(),
  favorite: z.boolean().optional(),
  options: SshHostOptionsSchema.optional(),
  note: z.string().max(4096).optional(),
});
export type SshHostSaveInput = z.infer<typeof SshHostSaveInputSchema>;

export const SshHostIdRequestSchema = z.object({
  hostId: z.string().min(1),
});
export type SshHostIdRequest = z.infer<typeof SshHostIdRequestSchema>;

export const SshDuplicateHostRequestSchema = z.object({
  hostId: z.string().min(1),
  title: z.string().min(1).max(160).optional(),
});
export type SshDuplicateHostRequest = z.infer<
  typeof SshDuplicateHostRequestSchema
>;

export const SshTestConnectionRequestSchema = z
  .object({
    hostId: z.string().min(1).optional(),
    host: SshHostSaveInputSchema.optional(),
    timeoutMs: z.number().int().positive().max(60_000).optional(),
  })
  .refine((v) => Boolean(v.hostId || v.host), {
    message: "Either hostId or host must be provided",
  });
export type SshTestConnectionRequest = z.infer<
  typeof SshTestConnectionRequestSchema
>;

export const SshTestConnectionResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative().optional(),
  serverVersion: z.string().optional(),
  osInfo: SshHostOsInfoSchema.optional(),
  error: SshErrorEnvelopeSchema.optional(),
});
export type SshTestConnectionResult = z.infer<
  typeof SshTestConnectionResultSchema
>;

export const SshPingHostsRequestSchema = z.object({
  hostIds: z.array(z.string().min(1)).optional(),
  timeoutMs: z.number().int().positive().max(15_000).optional(),
});
export type SshPingHostsRequest = z.infer<typeof SshPingHostsRequestSchema>;

export const SshPingHostItemSchema = z.object({
  hostId: z.string().min(1),
  reachable: z.boolean(),
  latencyMs: z.number().nonnegative().nullable().optional(),
  error: z.string().optional(),
  checkedAt: z.string(),
});
export type SshPingHostItem = z.infer<typeof SshPingHostItemSchema>;

export const SshPingHostsResultSchema = z.object({
  results: z.array(SshPingHostItemSchema),
});
export type SshPingHostsResult = z.infer<typeof SshPingHostsResultSchema>;

export const SshReestablishAllResultSchema = z.object({
  ok: z.boolean(),
  reconnectedHostIds: z.array(z.string()).default([]),
  failed: z.record(z.string()).default({}),
});
export type SshReestablishAllResult = z.infer<
  typeof SshReestablishAllResultSchema
>;

/* -------------------------------------------------------------------------- */
/*  Identities, Key Pairs & Known Hosts                                       */
/* -------------------------------------------------------------------------- */

/**
 * Read-side reusable SSH identity summary. Never exposes plaintext secrets.
 */
export const SshIdentitySummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  kind: SshIdentityKindSchema,
  username: z.string().default(""),
  publicKey: z.string().optional(),
  publicKeyFingerprint: z.string().optional(),
  hasSecret: z.boolean().default(false),
  hasPassphrase: z.boolean().default(false),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type SshIdentitySummary = z.infer<typeof SshIdentitySummarySchema>;

export const SshIdentitySaveInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(120),
  kind: SshIdentityKindSchema,
  username: z.string().max(128).optional(),
  password: z.string().optional(),
  privateKey: z.string().optional(),
  passphrase: z.string().optional(),
  clearSecret: z.boolean().optional(),
});
export type SshIdentitySaveInput = z.infer<typeof SshIdentitySaveInputSchema>;

export const SshIdentityIdRequestSchema = z.object({
  identityId: z.string().min(1),
});
export type SshIdentityIdRequest = z.infer<typeof SshIdentityIdRequestSchema>;

export const SshGenerateKeyPairRequestSchema = z.object({
  name: z.string().min(1).max(120),
  algorithm: SshKeyAlgorithmSchema.default("ed25519"),
  username: z.string().max(128).optional(),
  passphrase: z.string().optional(),
  comment: z.string().max(256).optional(),
});
export type SshGenerateKeyPairRequest = z.infer<
  typeof SshGenerateKeyPairRequestSchema
>;

/**
 * Keypair generation result. The private key is sealed directly into the
 * encrypted vault and is never returned across IPC.
 */
export const SshKeyPairResultSchema = z.object({
  identity: SshIdentitySummarySchema,
  algorithm: SshKeyAlgorithmSchema,
  publicKey: z.string().min(1),
  sha256Fingerprint: z.string().min(1),
  md5Fingerprint: z.string().optional(),
});
export type SshKeyPairResult = z.infer<typeof SshKeyPairResultSchema>;

export const SshKnownHostSchema = z.object({
  hostPort: z.string().min(1),
  keyType: z.string().min(1),
  sha256Fingerprint: z.string().min(1),
  md5Fingerprint: z.string().default(""),
  publicKeyBase64: z.string().optional(),
  firstTrustedAt: z.string(),
  lastTrustedAt: z.string(),
});
export type SshKnownHost = z.infer<typeof SshKnownHostSchema>;

export const SshRemoveKnownHostRequestSchema = z.object({
  hostPort: z.string().min(1),
});
export type SshRemoveKnownHostRequest = z.infer<
  typeof SshRemoveKnownHostRequestSchema
>;

/* -------------------------------------------------------------------------- */
/*  ~/.ssh/config Sources, Import/Export & Stream Lease                       */
/* -------------------------------------------------------------------------- */

export const SshConfigSourceSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["default", "include", "wsl", "custom"]).default("default"),
  path: z.string().min(1),
  enabled: z.boolean().default(true),
  hostCount: z.number().int().nonnegative().default(0),
  lastScannedAt: z.string().optional(),
  lastError: z.string().optional(),
});
export type SshConfigSource = z.infer<typeof SshConfigSourceSchema>;

export const SshImportHostsRequestSchema = z.object({
  format: z.enum(["ssh_config", "json"]),
  content: z.string().min(1),
  groupId: z.string().nullable().optional(),
  overwriteExisting: z.boolean().default(false),
});
export type SshImportHostsRequest = z.infer<typeof SshImportHostsRequestSchema>;

export const SshImportHostsResultSchema = z.object({
  imported: z.array(SshHostSummarySchema).default([]),
  skipped: z.number().int().nonnegative().default(0),
  warnings: z.array(z.string()).default([]),
});
export type SshImportHostsResult = z.infer<typeof SshImportHostsResultSchema>;

export const SshExportHostsRequestSchema = z.object({
  format: z.enum(["ssh_config", "json"]).default("ssh_config"),
  hostIds: z.array(z.string().min(1)).optional(),
});
export type SshExportHostsRequest = z.infer<typeof SshExportHostsRequestSchema>;

export const SshExportHostsResultSchema = z.object({
  format: z.enum(["ssh_config", "json"]),
  content: z.string(),
  hostCount: z.number().int().nonnegative(),
  redactedSecrets: z.boolean().default(true),
});
export type SshExportHostsResult = z.infer<typeof SshExportHostsResultSchema>;

export const SshIssueStreamLeaseRequestSchema = z.object({
  hostId: z.string().min(1).optional(),
});
export type SshIssueStreamLeaseRequest = z.infer<
  typeof SshIssueStreamLeaseRequestSchema
>;

export const SshStreamLeaseSchema = z.object({
  wsUrl: z.string().min(1),
  streamToken: z.string().min(1),
  expiresAt: z.string().min(1),
  hostId: z.string().optional(),
});
export type SshStreamLease = z.infer<typeof SshStreamLeaseSchema>;

/* -------------------------------------------------------------------------- */
/*  Audit Logs, Cowork AI Context, Diagnosis & State Events                   */
/* -------------------------------------------------------------------------- */

export const SshListAuditLogsRequestSchema = z.object({
  hostId: z.string().min(1).optional(),
  actor: z.enum(["ui", "mcp"]).optional(),
  limit: z.number().int().positive().max(500).optional(),
});
export type SshListAuditLogsRequest = z.infer<
  typeof SshListAuditLogsRequestSchema
>;

export const SshAuditEntrySchema = z.object({
  id: z.number().int(),
  actor: z.enum(["ui", "mcp"]),
  hostId: z.string().optional(),
  hostTitle: z.string().optional(),
  toolName: z.string(),
  riskTier: z.string(),
  decision: z.string(),
  argsSummary: z.string(),
  resultSummary: z.string(),
  errorText: z.string().optional(),
  durationMs: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type SshAuditEntry = z.infer<typeof SshAuditEntrySchema>;

export const SshActiveContextSchema = z.object({
  hostId: z.string().optional(),
  hostAlias: z.string().optional(),
  hostAddr: z.string().optional(),
  username: z.string().optional(),
  envTag: SshEnvTagSchema.optional(),
  currentCwd: z.string().optional(),
  selectedFilePath: z.string().optional(),
  sessionId: z.string().optional(),
});
export type SshActiveContext = z.infer<typeof SshActiveContextSchema>;

export const SshDiagnosisRequestSchema = z.object({
  hostId: z.string().min(1),
  hostAlias: z.string().optional(),
  hostAddr: z.string().optional(),
  envTag: SshEnvTagSchema.optional(),
  currentCwd: z.string().optional(),
  terminalSnippet: z.string().optional(),
  commandBlock: z
    .object({
      command: z.string(),
      output: z.string().optional(),
      exitCode: z.number().int().optional(),
      durationMs: z.number().int().nonnegative().optional(),
      cwd: z.string().optional(),
    })
    .optional(),
  selectedFilePath: z.string().optional(),
  monitorAlert: z.string().optional(),
  processContext: SshProcessItemSchema.optional(),
  sessionId: z.string().optional(),
  mode: z.enum(["new_session", "current_session"]).optional(),
  triggerSource: z
    .enum([
      "terminal_error",
      "terminal_selection",
      "command_block",
      "monitor_alert",
      "process_row",
      "sftp_error",
      "toast_error",
      "connection_error",
    ])
    .optional(),
  failedOperation: z
    .object({
      action: z.string(),
      errorCode: z.string().optional(),
      errorMessage: z.string(),
    })
    .optional(),
  includeMetricsSnapshot: z.boolean().default(true),
});
export type SshDiagnosisRequest = z.infer<typeof SshDiagnosisRequestSchema>;

export const SshDiagnosisResultSchema = z.object({
  ok: z.boolean(),
  sessionId: z.string(),
  error: z.string().optional(),
});
export type SshDiagnosisResult = z.infer<typeof SshDiagnosisResultSchema>;

export const SshHostStateEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("host.status"),
    host: SshHostSummarySchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal("hosts.reloaded"),
    hosts: z.array(SshHostSummarySchema),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal("sources.updated"),
    sources: z.array(SshConfigSourceSchema),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal("tunnel.updated"),
    tunnels: z.array(SshTunnelSchema),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal("vault.status"),
    unlocked: z.boolean(),
    timestamp: z.string(),
  }),
]);
export type SshHostStateEvent = z.infer<typeof SshHostStateEventSchema>;

export * from "./sshRuntimeSchemas.js";
export * from "./sshSftpSchemas.js";
export * from "./sshWsSchemas.js";

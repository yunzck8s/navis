import { z } from "zod";

/* -------------------------------------------------------------------------- */
/*  navis.ssh — Error Codes & Shared Runtime Enums (§4.4)                     */
/* -------------------------------------------------------------------------- */

export const SshErrorCodeSchema = z.enum([
  "AUTH_FAILED",
  "KEY_PASSPHRASE_REQUIRED",
  "HOST_KEY_MISMATCH",
  "HOST_KEY_UNTRUSTED",
  "PERMISSION_DENIED",
  "SUDO_DENIED",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "INVALID",
  "SFTP_UNAVAILABLE",
  "EXEC_REJECTED",
  "UNREACHABLE",
  "PROXY_ERROR",
  "TIMEOUT",
  "VAULT_LOCKED",
  "DAEMON_DISCONNECTED",
  "INTERNAL",
]);
export type SshErrorCode = z.infer<typeof SshErrorCodeSchema>;

export const SshErrorActionHintSchema = z.enum([
  "auth",
  "verify_host_key",
  "reconnect",
  "diagnose",
]);
export type SshErrorActionHint = z.infer<typeof SshErrorActionHintSchema>;

export const SshErrorEnvelopeSchema = z.object({
  code: SshErrorCodeSchema,
  httpStatus: z.number().int().optional(),
  sshReason: z.string().optional(),
  message: z.string(),
  details: z.array(z.string()).optional(),
  retryable: z.boolean(),
});
export type SshErrorEnvelope = z.infer<typeof SshErrorEnvelopeSchema>;

export const SshShellIntegrationModeSchema = z.enum([
  "inherit",
  "enabled",
  "off",
]);
export type SshShellIntegrationMode = z.infer<
  typeof SshShellIntegrationModeSchema
>;

/* -------------------------------------------------------------------------- */
/*  navis.ssh — Agentless Monitor (XTMON/1) & Processes                       */
/* -------------------------------------------------------------------------- */

export const SshProcessItemSchema = z.object({
  pid: z.number().int().positive(),
  ppid: z.number().int().nonnegative().default(0),
  user: z.string(),
  stat: z.string().default(""),
  cpuPercent: z.number().nonnegative().default(0),
  memPercent: z.number().nonnegative().default(0),
  rssBytes: z.number().nonnegative().default(0),
  startTime: z.string().optional(),
  command: z.string(),
});
export type SshProcessItem = z.infer<typeof SshProcessItemSchema>;

export const SshMonitorSectionSchema = z.enum([
  "system",
  "cpu",
  "memory",
  "network",
  "disk",
  "gpu",
  "processes",
]);
export type SshMonitorSection = z.infer<typeof SshMonitorSectionSchema>;

export const SshMonitorSnapshotSchema = z.object({
  hostId: z.string().min(1),
  sampledAt: z.string(),
  sampleDurationMs: z.number().nonnegative().default(0),
  system: z
    .object({
      hostname: z.string().optional(),
      ipAddresses: z.array(z.string()).default([]),
      osName: z.string().optional(),
      osVersion: z.string().optional(),
      kernel: z.string().optional(),
      arch: z.string().optional(),
      timezone: z.string().optional(),
      uptimeSec: z.number().nonnegative().default(0),
      loadAvg1: z.number().nonnegative().default(0),
      loadAvg5: z.number().nonnegative().default(0),
      loadAvg15: z.number().nonnegative().default(0),
      cpuCores: z.number().int().nonnegative().default(0),
    })
    .optional(),
  cpu: z
    .object({
      usagePercent: z.number().min(0).max(100),
      userPercent: z.number().min(0).max(100).optional(),
      systemPercent: z.number().min(0).max(100).optional(),
      iowaitPercent: z.number().min(0).max(100).optional(),
      perCorePercent: z.array(z.number().min(0).max(100)).default([]),
      topProcesses: z.array(SshProcessItemSchema).default([]),
    })
    .optional(),
  memory: z
    .object({
      totalBytes: z.number().nonnegative(),
      usedBytes: z.number().nonnegative(),
      cachedBytes: z.number().nonnegative().default(0),
      freeBytes: z.number().nonnegative().default(0),
      availableBytes: z.number().nonnegative().default(0),
      usagePercent: z.number().min(0).max(100),
      swapTotalBytes: z.number().nonnegative().default(0),
      swapUsedBytes: z.number().nonnegative().default(0),
      swapFreeBytes: z.number().nonnegative().default(0),
      swapUsagePercent: z.number().min(0).max(100).default(0),
      topProcesses: z.array(SshProcessItemSchema).default([]),
    })
    .optional(),
  network: z
    .object({
      rxBps: z.number().nonnegative().default(0),
      txBps: z.number().nonnegative().default(0),
      rxTotalBytes: z.number().nonnegative().default(0),
      txTotalBytes: z.number().nonnegative().default(0),
      interfaces: z
        .array(
          z.object({
            name: z.string(),
            rxBps: z.number().nonnegative().default(0),
            txBps: z.number().nonnegative().default(0),
            rxTotalBytes: z.number().nonnegative().default(0),
            txTotalBytes: z.number().nonnegative().default(0),
          }),
        )
        .default([]),
    })
    .optional(),
  disk: z
    .object({
      readBps: z.number().nonnegative().default(0),
      writeBps: z.number().nonnegative().default(0),
      mounts: z
        .array(
          z.object({
            device: z.string(),
            mountPoint: z.string(),
            fsType: z.string().optional(),
            totalBytes: z.number().nonnegative(),
            usedBytes: z.number().nonnegative(),
            availBytes: z.number().nonnegative(),
            usagePercent: z.number().min(0).max(100),
          }),
        )
        .default([]),
    })
    .optional(),
  gpu: z
    .object({
      supported: z.boolean(),
      devices: z
        .array(
          z.object({
            index: z.number().int().nonnegative(),
            name: z.string(),
            utilizationPercent: z.number().min(0).max(100),
            memoryUsedBytes: z.number().nonnegative(),
            memoryTotalBytes: z.number().nonnegative(),
            temperatureC: z.number().optional(),
            powerWatts: z.number().nonnegative().optional(),
          }),
        )
        .default([]),
    })
    .optional(),
  processes: z
    .object({
      total: z.number().int().nonnegative().default(0),
      running: z.number().int().nonnegative().default(0),
      top: z.array(SshProcessItemSchema).default([]),
    })
    .optional(),
});
export type SshMonitorSnapshot = z.infer<typeof SshMonitorSnapshotSchema>;

export const SshListProcessesRequestSchema = z.object({
  hostId: z.string().min(1),
});
export type SshListProcessesRequest = z.infer<
  typeof SshListProcessesRequestSchema
>;

export const SshSignalProcessRequestSchema = z.object({
  hostId: z.string().min(1),
  /** Hard guardrail: PID <= 1 (init / kernel) is always rejected. */
  pid: z.number().int().min(2),
  signal: z.enum(["SIGTERM", "SIGKILL", "SIGHUP", "SIGINT"]),
  useSudo: z.boolean().default(false),
});
export type SshSignalProcessRequest = z.infer<
  typeof SshSignalProcessRequestSchema
>;

/* -------------------------------------------------------------------------- */
/*  navis.ssh — Tunnels, Quick Commands, Bookmarks & Command History          */
/* -------------------------------------------------------------------------- */

export const SshTunnelDirectionSchema = z.enum(["local", "remote", "dynamic"]);
export type SshTunnelDirection = z.infer<typeof SshTunnelDirectionSchema>;

export const SshTunnelStatusSchema = z.enum([
  "stopped",
  "starting",
  "active",
  "reconnecting",
  "error",
]);
export type SshTunnelStatus = z.infer<typeof SshTunnelStatusSchema>;

export const SshTunnelSchema = z.object({
  id: z.string().min(1),
  hostId: z.string().min(1),
  name: z.string().min(1).max(120),
  direction: SshTunnelDirectionSchema,
  localAddr: z.string().default("127.0.0.1"),
  localPort: z.number().int().min(0).max(65535),
  remoteAddr: z.string().default(""),
  remotePort: z.number().int().min(0).max(65535).default(0),
  autoStart: z.boolean().default(false),
  autoReconnect: z.boolean().default(true),
  status: SshTunnelStatusSchema.default("stopped"),
  activeConnections: z.number().int().nonnegative().default(0),
  error: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type SshTunnel = z.infer<typeof SshTunnelSchema>;

export const SshTunnelSaveInputSchema = z.object({
  id: z.string().min(1).optional(),
  hostId: z.string().min(1),
  name: z.string().min(1).max(120),
  direction: SshTunnelDirectionSchema,
  localAddr: z.string().max(255).default("127.0.0.1"),
  localPort: z.number().int().min(0).max(65535),
  remoteAddr: z.string().max(255).default(""),
  remotePort: z.number().int().min(0).max(65535).default(0),
  autoStart: z.boolean().default(false),
  autoReconnect: z.boolean().default(true),
});
export type SshTunnelSaveInput = z.infer<typeof SshTunnelSaveInputSchema>;

export const SshTunnelIdRequestSchema = z.object({
  tunnelId: z.string().min(1),
});
export type SshTunnelIdRequest = z.infer<typeof SshTunnelIdRequestSchema>;

export const SshListTunnelsRequestSchema = z.object({
  hostId: z.string().min(1).optional(),
});
export type SshListTunnelsRequest = z.infer<typeof SshListTunnelsRequestSchema>;

export const SshQuickCommandExecModeSchema = z.enum(["fill", "paste", "exec"]);
export type SshQuickCommandExecMode = z.infer<
  typeof SshQuickCommandExecModeSchema
>;

export const SshQuickCommandSchema = z.object({
  id: z.string().min(1),
  groupId: z.string().nullable().optional(),
  name: z.string().min(1).max(120),
  content: z.string().min(1),
  execMode: SshQuickCommandExecModeSchema.default("fill"),
  note: z.string().default(""),
  paramHistory: z.record(z.array(z.string())).default({}),
  sortOrder: z.number().int().default(0),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type SshQuickCommand = z.infer<typeof SshQuickCommandSchema>;

export const SshQuickCommandSaveInputSchema = z.object({
  id: z.string().min(1).optional(),
  groupId: z.string().nullable().optional(),
  name: z.string().min(1).max(120),
  content: z.string().min(1).max(16_384),
  execMode: SshQuickCommandExecModeSchema.default("fill"),
  note: z.string().max(1024).optional(),
  paramHistory: z.record(z.array(z.string())).optional(),
  sortOrder: z.number().int().optional(),
});
export type SshQuickCommandSaveInput = z.infer<
  typeof SshQuickCommandSaveInputSchema
>;

export const SshQuickCommandIdRequestSchema = z.object({
  commandId: z.string().min(1),
});
export type SshQuickCommandIdRequest = z.infer<
  typeof SshQuickCommandIdRequestSchema
>;

export const SshBookmarkSchema = z.object({
  id: z.string().min(1),
  hostId: z.string().nullable().optional(),
  label: z.string().min(1).max(120),
  remotePath: z.string().min(1),
  createdAt: z.string().optional(),
});
export type SshBookmark = z.infer<typeof SshBookmarkSchema>;

export const SshBookmarkSaveInputSchema = z.object({
  id: z.string().min(1).optional(),
  hostId: z.string().nullable().optional(),
  label: z.string().min(1).max(120),
  remotePath: z.string().min(1).max(2048),
});
export type SshBookmarkSaveInput = z.infer<typeof SshBookmarkSaveInputSchema>;

export const SshBookmarkIdRequestSchema = z.object({
  bookmarkId: z.string().min(1),
});
export type SshBookmarkIdRequest = z.infer<typeof SshBookmarkIdRequestSchema>;

export const SshListBookmarksRequestSchema = z.object({
  hostId: z.string().min(1).optional(),
});
export type SshListBookmarksRequest = z.infer<
  typeof SshListBookmarksRequestSchema
>;

export const SshCommandHistoryItemSchema = z.object({
  id: z.string().min(1),
  hostId: z.string().min(1),
  sessionId: z.string().optional(),
  commandText: z.string(),
  cwd: z.string().optional(),
  exitCode: z.number().int().nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  executedAt: z.string(),
});
export type SshCommandHistoryItem = z.infer<typeof SshCommandHistoryItemSchema>;

export const SshListCommandHistoryRequestSchema = z.object({
  hostId: z.string().min(1).optional(),
  query: z.string().optional(),
  limit: z.number().int().positive().max(1000).optional(),
});
export type SshListCommandHistoryRequest = z.infer<
  typeof SshListCommandHistoryRequestSchema
>;

/* -------------------------------------------------------------------------- */
/*  navis.ssh — Lightweight Local Shell (Utility Process, zero C++ node-pty)  */
/* -------------------------------------------------------------------------- */

export const SshLocalShellKindSchema = z.enum([
  "pwsh",
  "powershell",
  "cmd",
  "wsl",
  "zsh",
  "bash",
  "sh",
]);
export type SshLocalShellKind = z.infer<typeof SshLocalShellKindSchema>;

export const SshLocalShellInfoSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  executable: z.string().min(1),
  kind: SshLocalShellKindSchema,
  isDefault: z.boolean().default(false),
});
export type SshLocalShellInfo = z.infer<typeof SshLocalShellInfoSchema>;

export const SshOpenLocalShellRequestSchema = z.object({
  shellId: z.string().min(1).optional(),
  cwd: z.string().max(2048).optional(),
  cols: z.number().int().min(10).max(500).optional(),
  rows: z.number().int().min(4).max(200).optional(),
});
export type SshOpenLocalShellRequest = z.infer<
  typeof SshOpenLocalShellRequestSchema
>;

export const SshOpenLocalShellResultSchema = z.object({
  sessionId: z.string().min(1),
  shell: SshLocalShellInfoSchema,
  cwd: z.string(),
});
export type SshOpenLocalShellResult = z.infer<
  typeof SshOpenLocalShellResultSchema
>;

export const SshWriteLocalShellRequestSchema = z.object({
  sessionId: z.string().min(1),
  dataBase64: z.string().max(1_048_576),
});
export type SshWriteLocalShellRequest = z.infer<
  typeof SshWriteLocalShellRequestSchema
>;

export const SshCloseLocalShellRequestSchema = z.object({
  sessionId: z.string().min(1),
});
export type SshCloseLocalShellRequest = z.infer<
  typeof SshCloseLocalShellRequestSchema
>;

export const SshLocalShellEventSchema = z.object({
  sessionId: z.string().min(1),
  kind: z.enum(["data", "exit", "error"]),
  dataBase64: z.string().optional(),
  exitCode: z.number().int().nullable().optional(),
  message: z.string().optional(),
});
export type SshLocalShellEvent = z.infer<typeof SshLocalShellEventSchema>;

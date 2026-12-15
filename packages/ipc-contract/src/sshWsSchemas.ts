import { z } from "zod";
import {
  SshErrorCodeSchema,
  SshMonitorSnapshotSchema,
  SshShellIntegrationModeSchema,
} from "./sshRuntimeSchemas.js";
import { SshTransferStatusSchema } from "./sshSftpSchemas.js";

/* -------------------------------------------------------------------------- */
/*  navis.ssh — Local Authenticated /ws/ssh Data-Plane Frames (§4.3)          */
/* -------------------------------------------------------------------------- */

export const SshWsClientFrameSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("auth.refresh"),
    reqId: z.string().min(1),
    streamToken: z.string().min(1),
  }),
  z.object({
    op: z.literal("pty.open"),
    reqId: z.string().min(1),
    hostId: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
    termType: z.string().optional(),
    initialCwd: z.string().optional(),
    shellIntegration: SshShellIntegrationModeSchema.optional(),
    enableZmodem: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("pty.in"),
    reqId: z.string().min(1),
    dataBase64: z.string(),
  }),
  z.object({
    op: z.literal("pty.resize"),
    reqId: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  z.object({
    op: z.literal("pty.close"),
    reqId: z.string().min(1),
  }),
  z.object({
    op: z.literal("monitor.sub"),
    reqId: z.string().min(1),
    hostId: z.string().min(1),
    sections: z.array(z.string()),
    intervalMs: z.number().int().positive().optional(),
  }),
  z.object({
    op: z.literal("monitor.unsub"),
    reqId: z.string().min(1),
  }),
  z.object({
    op: z.literal("monitor.reset_backoff"),
    reqId: z.string().min(1),
    hostId: z.string().min(1),
  }),
  z.object({
    op: z.literal("sftp.transfer.sub"),
    reqId: z.string().min(1),
    hostId: z.string().min(1).optional(),
  }),
  z.object({
    op: z.literal("sftp.transfer.unsub"),
    reqId: z.string().min(1),
  }),
  z.object({
    op: z.literal("sftp.conflict.decide"),
    conflictId: z.string().min(1),
    decision: z.enum(["overwrite", "skip", "rename", "cancel"]),
    applyAll: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("hostkey.decide"),
    promptId: z.string().min(1),
    decision: z.enum(["accept_save", "accept_once", "reject"]),
  }),
  z.object({
    op: z.literal("auth2fa.reply"),
    promptId: z.string().min(1),
    answers: z.array(z.string()),
    cancelled: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("zmodem.decide"),
    offerId: z.string().min(1),
    action: z.enum(["accept", "skip", "cancel"]),
    targetDir: z.string().optional(),
  }),
]);
export type SshWsClientFrame = z.infer<typeof SshWsClientFrameSchema>;

export const SshWsServerFrameSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("auth.refreshed"),
    reqId: z.string(),
    expiresAt: z.string(),
  }),
  z.object({
    op: z.literal("pty.opened"),
    reqId: z.string(),
    sessionId: z.string(),
    hostId: z.string(),
    agentForwarded: z.boolean(),
    shellIntegrationActive: z.boolean(),
  }),
  z.object({
    op: z.literal("pty.out"),
    reqId: z.string(),
    dataBase64: z.string(),
  }),
  z.object({
    op: z.literal("pty.osc"),
    reqId: z.string(),
    kind: z.enum(["cwd", "cmd_start", "cmd_exec", "cmd_end"]),
    cwd: z.string().optional(),
    command: z.string().optional(),
    exitCode: z.number().int().optional(),
    durationMs: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal("pty.exit"),
    reqId: z.string(),
    exitCode: z.number().int(),
    reason: z.string().optional(),
  }),
  z.object({
    op: z.literal("monitor.data"),
    reqId: z.string(),
    hostId: z.string(),
    payload: SshMonitorSnapshotSchema,
  }),
  z.object({
    op: z.literal("monitor.status"),
    reqId: z.string(),
    hostId: z.string(),
    state: z.enum([
      "active",
      "paused_bastion",
      "paused_backoff",
      "unavailable",
    ]),
    throttleMultiplier: z.number().positive().optional(),
    reason: z.string().optional(),
  }),
  z.object({
    op: z.literal("sftp.transfer.progress"),
    jobId: z.string(),
    status: SshTransferStatusSchema,
    bytesDone: z.number().nonnegative(),
    bytesTotal: z.number().nonnegative(),
    speedBps: z.number().nonnegative(),
    currentFile: z.string().optional(),
  }),
  z.object({
    op: z.literal("sftp.transfer.conflict"),
    conflictId: z.string(),
    jobId: z.string(),
    path: z.string(),
    existingSize: z.number().nonnegative(),
    incomingSize: z.number().nonnegative(),
  }),
  z.object({
    op: z.literal("hostkey.prompt"),
    promptId: z.string(),
    hostId: z.string(),
    hostPort: z.string(),
    keyType: z.string(),
    sha256: z.string(),
    md5: z.string(),
    reason: z.enum(["first_seen", "changed"]),
    previousSha256: z.string().optional(),
  }),
  z.object({
    op: z.literal("auth2fa.prompt"),
    promptId: z.string(),
    hostId: z.string(),
    name: z.string(),
    instruction: z.string(),
    prompts: z.array(
      z.object({
        prompt: z.string(),
        echo: z.boolean(),
      }),
    ),
  }),
  z.object({
    op: z.literal("zmodem.offer"),
    offerId: z.string(),
    reqId: z.string(),
    fileName: z.string(),
    sizeBytes: z.number().nonnegative(),
  }),
  z.object({
    op: z.literal("ssh.error"),
    reqId: z.string(),
    code: SshErrorCodeSchema,
    message: z.string(),
  }),
  z.object({
    op: z.literal("backpressure"),
    reqId: z.string(),
    droppedCount: z.number().int().nonnegative(),
  }),
]);
export type SshWsServerFrame = z.infer<typeof SshWsServerFrameSchema>;

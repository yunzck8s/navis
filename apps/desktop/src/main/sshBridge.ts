import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type DiagnosticContextAttachment,
  DiagnosticContextAttachmentSchema,
  type DiagnosticContextBadge,
  type DiagnosticContextSection,
  EIPC_CHANNELS,
  type SshActiveContext,
  type SshDiagnosisRequest,
  type SshDiagnosisResult,
  type SshHostStateEvent,
  type SshProcessItem,
} from "@navis/ipc-contract";
import { type BrowserWindow, powerMonitor } from "electron";
import type { CoworkManager } from "./coworkManager.js";
import type { PowerMonitorLike } from "./k8sBridge.js";
import type { OpsDaemonClient } from "./opsDaemonClient.js";

export interface SshBridgeDeps {
  opsDaemon: OpsDaemonClient;
  cowork: CoworkManager;
  getMainWindow: () => BrowserWindow | null;
  powerMonitor?: PowerMonitorLike;
  resumeDebounceMs?: number;
}

const DEFAULT_RESUME_DEBOUNCE_MS = 5000;
const MAX_DIAGNOSIS_SNIPPET_CHARS = 12_000;
const DIAGNOSIS_PROCESS_TIMEOUT_MS = 2500;

async function fetchProcessesWithTimeout(
  fetcher: () => Promise<SshProcessItem[]>,
  timeoutMs = DIAGNOSIS_PROCESS_TIMEOUT_MS,
): Promise<SshProcessItem[]> {
  let timer: NodeJS.Timeout | null = null;
  try {
    const timeoutPromise = new Promise<SshProcessItem[]>((resolve) => {
      timer = setTimeout(() => resolve([]), timeoutMs);
      timer.unref?.();
    });
    const list = await Promise.race([
      fetcher().catch(() => [] as SshProcessItem[]),
      timeoutPromise,
    ]);
    return Array.isArray(list) ? list : [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function summarizeTopProcesses(processes: SshProcessItem[]): SshProcessItem[] {
  if (processes.length === 0) return [];
  const byCpu = [...processes]
    .sort((a, b) => b.cpuPercent - a.cpuPercent)
    .slice(0, 5);
  const byMem = [...processes]
    .sort((a, b) => b.memPercent - a.memPercent)
    .slice(0, 5);
  const seen = new Set<number>();
  const merged: SshProcessItem[] = [];
  for (const item of [...byCpu, ...byMem]) {
    if (seen.has(item.pid)) continue;
    seen.add(item.pid);
    merged.push(item);
  }
  return merged;
}

/**
 * Redacts private key blocks, Authorization/Bearer tokens, and obvious
 * password assignments before sending terminal or command excerpts to Cowork AI.
 */
export function redactSshDiagnosisText(input: string): string {
  let out = input
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[REDACTED PRIVATE KEY]",
    )
    .replace(
      /(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\s\r\n'"]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /(\b(?:password|passwd|passphrase|secret|api[_-]?key|token)\s*[:=]\s*)([^\s\r\n'"]+|'[^']*'|"[^"]*")/gi,
      "$1[REDACTED]",
    );
  if (out.length > MAX_DIAGNOSIS_SNIPPET_CHARS) {
    out = `${out.slice(-MAX_DIAGNOSIS_SNIPPET_CHARS)}\n# ... truncated`;
  }
  return out;
}

/**
 * Formats the active SSH context into a concise read-only summary for Cowork
 * system prompts without ever exposing host credentials.
 */
export function formatSshActiveContextPrompt(
  ctx: SshActiveContext | null | undefined,
): string | null {
  if (!ctx) return null;
  const hasContent = Boolean(
    ctx.hostId ||
      ctx.hostAlias ||
      ctx.hostAddr ||
      ctx.currentCwd ||
      ctx.selectedFilePath,
  );
  if (!hasContent) return null;

  const lines: string[] = ["## Active Linux SSH Context (Read-Only Summary)"];
  if (ctx.hostAlias || ctx.hostId) {
    const label = ctx.hostAlias || ctx.hostId;
    const idSuffix =
      ctx.hostId && ctx.hostAlias && ctx.hostAlias !== ctx.hostId
        ? ` (hostId: ${ctx.hostId})`
        : "";
    lines.push(`- Active Host: ${label}${idSuffix}`);
  }
  if (ctx.hostAddr) {
    lines.push(
      `- Endpoint: ${ctx.username ? `${ctx.username}@` : ""}${ctx.hostAddr}`,
    );
  }
  if (ctx.envTag) {
    lines.push(`- Environment: ${ctx.envTag.toUpperCase()}`);
  }
  if (ctx.currentCwd) {
    lines.push(`- Current Directory: ${ctx.currentCwd}`);
  }
  if (ctx.selectedFilePath) {
    lines.push(`- Selected Remote File: ${ctx.selectedFilePath}`);
  }
  lines.push(
    "Note: Host SSH keys, passwords, and ~/.ssh files are never mounted in the workspace. Use read-only inspection first and route any remote mutations through approved SSH MCP tools.",
  );
  return lines.join("\n");
}

function mapSshTriggerSource(
  req: SshDiagnosisRequest,
): DiagnosticContextAttachment["triggerSource"] {
  if (req.triggerSource === "monitor_alert" || req.monitorAlert?.trim()) {
    return "ssh_monitor_alert";
  }
  if (req.triggerSource === "process_row" || req.processContext) {
    return "ssh_process";
  }
  if (req.triggerSource === "sftp_error" || req.selectedFilePath) {
    return "ssh_remote_editor";
  }
  return "ssh_failed_cmd";
}

function countNonEmptyLines(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\r?\n/).length;
}

function writeDiagnosticSnapshotFile(
  workspaceDir: string | undefined,
  snapshotRelativePath: string,
  document: Record<string, unknown>,
): void {
  if (!workspaceDir || !workspaceDir.trim()) return;
  const fullPath = path.join(workspaceDir, ...snapshotRelativePath.split("/"));
  const dir = path.dirname(fullPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(document, null, 2), "utf8");
  fs.renameSync(tmpPath, fullPath);
}

/**
 * Bridges Electron main-process lifecycle events (`powerMonitor.resume`),
 * `ops-daemon` SSH EventBus updates, active Cowork SSH context snapshots,
 * and one-click SSH AI Diagnosis workflows.
 */
export class SshBridge {
  private readonly deps: SshBridgeDeps;
  private readonly resumeDebounceMs: number;
  private resumeTimer: NodeJS.Timeout | null = null;
  private unsubDaemonEvents: (() => void) | null = null;
  private started = false;
  private activeContext: SshActiveContext | null = null;

  private readonly handleResume = (): void => {
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
    }
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      void this.deps.opsDaemon.ssh.reestablishAll().catch(() => undefined);
    }, this.resumeDebounceMs);
    this.resumeTimer.unref?.();
  };

  constructor(deps: SshBridgeDeps) {
    this.deps = deps;
    this.resumeDebounceMs = deps.resumeDebounceMs ?? DEFAULT_RESUME_DEBOUNCE_MS;
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    this.unsubDaemonEvents = this.deps.opsDaemon.onSshStateEvent((ev) => {
      this.broadcastHostState(ev);
    });

    const pm = this.deps.powerMonitor ?? powerMonitor;
    if (pm && typeof pm.on === "function") {
      pm.on("resume", this.handleResume);
    }
  }

  dispose(): void {
    this.started = false;
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
    if (this.unsubDaemonEvents) {
      this.unsubDaemonEvents();
      this.unsubDaemonEvents = null;
    }
    const pm = this.deps.powerMonitor ?? powerMonitor;
    if (pm && typeof pm.removeListener === "function") {
      pm.removeListener("resume", this.handleResume);
    }
  }

  broadcastHostState(event: SshHostStateEvent): void {
    const win = this.deps.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(EIPC_CHANNELS.ssh.onHostStateChanged, event);
    }
  }

  syncCoworkContext(ctx: SshActiveContext): { ok: boolean } {
    const hasContent = Boolean(
      ctx.hostId ||
        ctx.hostAlias ||
        ctx.hostAddr ||
        ctx.currentCwd ||
        ctx.selectedFilePath,
    );
    this.activeContext = hasContent ? { ...ctx } : null;
    return { ok: true };
  }

  getActiveSshContext(): SshActiveContext | null {
    return this.activeContext ? { ...this.activeContext } : null;
  }

  async sendToCoworkDiagnosis(
    req: SshDiagnosisRequest,
  ): Promise<SshDiagnosisResult> {
    const hosts = await this.deps.opsDaemon.ssh
      .listHosts()
      .catch(() => []);
    const matchedHost = hosts.find((h) => h.id === req.hostId);

    // Best-effort live top-process snapshot when host is reachable; never blocks
    // or fails diagnosis when the remote host is offline or rejects exec.
    const liveProcesses =
      req.includeMetricsSnapshot !== false &&
      matchedHost?.status === "connected" &&
      typeof this.deps.opsDaemon.ssh.listProcesses === "function"
        ? await fetchProcessesWithTimeout(() =>
            this.deps.opsDaemon.ssh.listProcesses({ hostId: req.hostId }),
          )
        : [];
    const topProcesses = summarizeTopProcesses(liveProcesses);

    const hostAlias = req.hostAlias || matchedHost?.title || req.hostId;
    const hostAddr =
      req.hostAddr ||
      (matchedHost ? `${matchedHost.host}:${matchedHost.port}` : undefined);
    const envTag = req.envTag || matchedHost?.envTag || "";

    const mode = req.mode ?? "new_session";
    let session =
      mode === "current_session" && req.sessionId
        ? await this.deps.cowork.getSession(req.sessionId)
        : null;
    if (!session) {
      session = await this.deps.cowork.createSession({
        title: `SSH 诊断: ${hostAlias}${envTag ? ` [${envTag.toUpperCase()}]` : ""}`.slice(
          0,
          120,
        ),
      });
    }

    this.syncCoworkContext({
      hostId: req.hostId,
      hostAlias,
      hostAddr,
      username: matchedHost?.username,
      envTag,
      currentCwd: req.currentCwd,
      selectedFilePath: req.selectedFilePath,
      sessionId: session.id,
    });

    const attachmentId = `diag-ssh-${randomUUID().slice(0, 8)}`;
    const snapshotFilePath = `uploads/.context/${attachmentId}.json`;

    const endpointLabel = hostAddr
      ? `${matchedHost?.username ? `${matchedHost.username}@` : ""}${hostAddr}`
      : req.hostId;
    const osSummary = matchedHost?.osInfo
      ? [
          matchedHost.osInfo.name,
          matchedHost.osInfo.version,
          matchedHost.osInfo.kernel ? `kernel ${matchedHost.osInfo.kernel}` : "",
          matchedHost.osInfo.arch,
        ]
          .filter(Boolean)
          .join(" / ")
      : undefined;
    const connectionSummary = matchedHost?.status
      ? typeof matchedHost.latencyMs === "number"
        ? `${matchedHost.status} (${matchedHost.latencyMs} ms)`
        : matchedHost.status
      : undefined;

    const redactedFailedOp = req.failedOperation
      ? {
          action: req.failedOperation.action,
          ...(req.failedOperation.errorCode
            ? { errorCode: req.failedOperation.errorCode }
            : {}),
          errorMessage: redactSshDiagnosisText(req.failedOperation.errorMessage),
        }
      : undefined;
    const redactedMonitorAlert = req.monitorAlert?.trim()
      ? redactSshDiagnosisText(req.monitorAlert.trim())
      : undefined;
    const redactedProcessContext = req.processContext
      ? {
          ...req.processContext,
          command: redactSshDiagnosisText(req.processContext.command),
        }
      : undefined;
    const redactedCommandBlock = req.commandBlock
      ? {
          command: redactSshDiagnosisText(req.commandBlock.command),
          ...(req.commandBlock.exitCode !== undefined
            ? { exitCode: req.commandBlock.exitCode }
            : {}),
          ...(req.commandBlock.durationMs !== undefined
            ? { durationMs: req.commandBlock.durationMs }
            : {}),
          ...(req.commandBlock.cwd ? { cwd: req.commandBlock.cwd } : {}),
          ...(req.commandBlock.output?.trim()
            ? {
                output: redactSshDiagnosisText(req.commandBlock.output.trim()),
              }
            : {}),
        }
      : undefined;
    const redactedTerminalSnippet = req.terminalSnippet?.trim()
      ? redactSshDiagnosisText(req.terminalSnippet.trim())
      : undefined;
    const redactedTopProcesses = topProcesses.map((p) => ({
      ...p,
      command: redactSshDiagnosisText(p.command),
    }));

    const badges: DiagnosticContextBadge[] = [];
    if (envTag) {
      badges.push({
        label: envTag.toUpperCase(),
        tone: envTag.toLowerCase() === "prod" ? "danger" : "info",
      });
    }
    if (connectionSummary) {
      badges.push({
        label: connectionSummary,
        tone: matchedHost?.status === "connected" ? "info" : "warning",
      });
    }
    if (
      req.commandBlock?.exitCode !== undefined &&
      req.commandBlock.exitCode !== 0
    ) {
      badges.push({
        label: `exit ${req.commandBlock.exitCode}`,
        tone: "danger",
      });
    }
    if (req.failedOperation?.errorCode) {
      badges.push({ label: req.failedOperation.errorCode, tone: "danger" });
    }

    const includedSections: DiagnosticContextSection[] = [];
    if (redactedCommandBlock?.output) {
      const lineCount = countNonEmptyLines(redactedCommandBlock.output);
      includedSections.push({
        kind: "command_output",
        label: `命令输出 (${lineCount} 行)`,
        lineCount,
      });
    }
    if (redactedTerminalSnippet) {
      const lineCount = countNonEmptyLines(redactedTerminalSnippet);
      includedSections.push({
        kind: "command_output",
        label: `终端输出片段 (${lineCount} 行)`,
        lineCount,
      });
    }
    if (redactedMonitorAlert) {
      const lineCount = countNonEmptyLines(redactedMonitorAlert);
      includedSections.push({
        kind: "metrics",
        label: "监控告警摘要",
        lineCount,
      });
    }
    if (redactedTopProcesses.length > 0 || redactedProcessContext) {
      const count = redactedTopProcesses.length || 1;
      includedSections.push({
        kind: "processes",
        label: `Top 进程快照 (${count} 条)`,
        lineCount: count,
      });
    }

    const titleSuffix = req.selectedFilePath
      ? ` · ${path.posix.basename(req.selectedFilePath)}`
      : req.processContext
        ? ` · PID ${req.processContext.pid}`
        : "";
    const subtitle = req.currentCwd
      ? `${endpointLabel} · ${req.currentCwd}`
      : endpointLabel;

    const attachment: DiagnosticContextAttachment =
      DiagnosticContextAttachmentSchema.parse({
        id: attachmentId,
        domain: "ssh",
        ...(envTag ? { envTag } : {}),
        title: `${hostAlias}${titleSuffix}`,
        subtitle,
        triggerSource: mapSshTriggerSource(req),
        badges,
        snapshotFilePath,
        includedSections,
        returnAnchor: {
          domain: "ssh",
          hostId: req.hostId,
          ...(req.currentCwd ? { cwd: req.currentCwd } : {}),
          ...(req.selectedFilePath ? { filePath: req.selectedFilePath } : {}),
        },
      });

    writeDiagnosticSnapshotFile(session.workspaceDir, snapshotFilePath, {
      ...attachment,
      createdAt: new Date().toISOString(),
      payload: {
        hostId: req.hostId,
        hostAlias,
        hostAddr,
        username: matchedHost?.username,
        envTag: envTag || undefined,
        connectionStatus: matchedHost?.status,
        latencyMs: matchedHost?.latencyMs,
        osInfo: matchedHost?.osInfo,
        osSummary,
        currentCwd: req.currentCwd,
        selectedFilePath: req.selectedFilePath,
        rawTriggerSource: req.triggerSource,
        failedOperation: redactedFailedOp,
        monitorAlert: redactedMonitorAlert,
        processContext: redactedProcessContext,
        commandBlock: redactedCommandBlock,
        terminalSnippet: redactedTerminalSnippet,
        topProcesses: redactedTopProcesses,
      },
    });

    const sectionSummary =
      includedSections.length > 0
        ? includedSections.map((s) => s.label).join("、")
        : "主机基础上下文";
    const metaBits = [
      envTag ? envTag.toUpperCase() : undefined,
      connectionSummary,
      osSummary,
    ].filter(Boolean);
    const metaSuffix = metaBits.length > 0 ? `（${metaBits.join(" | ")}）` : "";
    const concisePrompt = [
      `请诊断 Linux SSH 主机 ${attachment.title}${metaSuffix} 的故障根因，遵循只读优先取证原则并给出可回滚的分步修复方案。`,
      `脱敏后的结构化诊断快照已写入 \`${snapshotFilePath}\`（包含：${sectionSummary}），请先用 \`read\` 按需读取该快照，再优先调用只读 SSH MCP 工具（\`ssh_get_host_metrics\`、\`ssh_systemd_status\`、\`ssh_journal_query\`、\`ssh_exec_readonly\`、\`ssh_sftp_read_text\`）验证根因；任何远端变更须通过 \`ssh_sftp_write_diff\`、\`ssh_systemd_reload_or_restart\` 或 \`ssh_exec_command\` 走人工审批。`,
    ].join("\n\n");

    try {
      const sendRes = await this.deps.cowork.sendMessage({
        sessionId: session.id,
        text: concisePrompt,
        attachments: [snapshotFilePath],
      });
      if (!sendRes.ok) {
        return {
          ok: false,
          sessionId: session.id,
          error:
            "未能启动 AI 诊断：请先在「设置 → 模型供应商」配置可用模型后重试。",
        };
      }
      return { ok: true, sessionId: session.id };
    } catch (err) {
      return {
        ok: false,
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

import {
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

    const sections: string[] = [
      "请对以下 Linux SSH 主机问题进行故障诊断与根因分析，遵循只读优先取证原则并给出分步修复建议：",
      "",
      "### 目标主机上下文",
      `- Host: ${hostAlias} (hostId: ${req.hostId})`,
    ];
    if (hostAddr) {
      sections.push(
        `- Endpoint: ${matchedHost?.username ? `${matchedHost.username}@` : ""}${hostAddr}`,
      );
    }
    if (envTag) {
      sections.push(`- Environment: ${envTag.toUpperCase()}`);
    }
    if (matchedHost?.status) {
      const latencySuffix =
        typeof matchedHost.latencyMs === "number"
          ? ` (${matchedHost.latencyMs} ms)`
          : "";
      sections.push(`- Connection Status: ${matchedHost.status}${latencySuffix}`);
    }
    if (matchedHost?.osInfo) {
      const osBits = [
        matchedHost.osInfo.name,
        matchedHost.osInfo.version,
        matchedHost.osInfo.kernel ? `kernel ${matchedHost.osInfo.kernel}` : "",
        matchedHost.osInfo.arch,
      ].filter(Boolean);
      if (osBits.length > 0) {
        sections.push(`- OS / Kernel: ${osBits.join(" / ")}`);
      }
    }
    if (req.currentCwd) {
      sections.push(`- Current Working Directory: \`${req.currentCwd}\``);
    }
    if (req.selectedFilePath) {
      sections.push(`- Selected Remote File: \`${req.selectedFilePath}\``);
    }
    if (req.triggerSource) {
      sections.push(`- Trigger Source: ${req.triggerSource}`);
    }

    if (req.failedOperation) {
      sections.push(
        "",
        "### 失败操作详情",
        `- Action: ${req.failedOperation.action}`,
      );
      if (req.failedOperation.errorCode) {
        sections.push(`- Error Code: ${req.failedOperation.errorCode}`);
      }
      sections.push(
        `- Error Message: ${redactSshDiagnosisText(req.failedOperation.errorMessage)}`,
      );
    }

    if (req.monitorAlert?.trim()) {
      sections.push(
        "",
        "### 监控告警摘要",
        redactSshDiagnosisText(req.monitorAlert.trim()),
      );
    }

    if (req.processContext) {
      const p = req.processContext;
      sections.push(
        "",
        "### 异常进程上下文",
        `- PID: ${p.pid} (PPID: ${p.ppid}), User: ${p.user}, Stat: ${p.stat}`,
        `- CPU: ${p.cpuPercent}%, MEM: ${p.memPercent}%, RSS: ${p.rssBytes} bytes`,
        `- Command: \`${redactSshDiagnosisText(p.command)}\``,
      );
    }

    if (req.commandBlock) {
      sections.push(
        "",
        "### 关联命令块",
        `- Command: \`${redactSshDiagnosisText(req.commandBlock.command)}\``,
      );
      if (req.commandBlock.exitCode !== undefined) {
        sections.push(`- Exit Code: ${req.commandBlock.exitCode}`);
      }
      if (req.commandBlock.durationMs !== undefined) {
        sections.push(`- Duration: ${req.commandBlock.durationMs} ms`);
      }
      if (req.commandBlock.output?.trim()) {
        sections.push(
          "<details><summary>展开命令输出（已自动脱敏）</summary>",
          "",
          "```text",
          redactSshDiagnosisText(req.commandBlock.output.trim()),
          "```",
          "",
          "</details>",
        );
      }
    }

    if (req.terminalSnippet?.trim()) {
      sections.push(
        "",
        "### 终端输出片段（已自动脱敏）",
        "<details><summary>展开终端片段</summary>",
        "",
        "```text",
        redactSshDiagnosisText(req.terminalSnippet.trim()),
        "```",
        "",
        "</details>",
      );
    }

    if (topProcesses.length > 0) {
      sections.push(
        "",
        "### 当前主机 Top 进程快照（实时拉取，已脱敏）",
        "| PID | User | CPU% | MEM% | Command |",
        "| --- | --- | --- | --- | --- |",
        ...topProcesses.map((p) => {
          const safeCmd = redactSshDiagnosisText(p.command)
            .replace(/\|/g, "\\|")
            .replace(/\r?\n/g, " ")
            .slice(0, 140);
          return `| ${p.pid} | ${p.user} | ${p.cpuPercent.toFixed(1)}% | ${p.memPercent.toFixed(1)}% | \`${safeCmd}\` |`;
        }),
      );
    }

    sections.push(
      "",
      "### 诊断指引",
      "1. 请优先调用宿主机只读 SSH MCP 工具（`ssh_get_host_metrics`、`ssh_systemd_status`、`ssh_journal_query`、`ssh_exec_readonly`、`ssh_sftp_read_text`）验证根因，严禁在取证阶段修改远端状态。",
      "2. 给出清晰的根因结论、影响面评估与可回滚修复方案；任何变更须经 `ssh_sftp_write_diff`、`ssh_systemd_reload_or_restart` 或 `ssh_exec_command` 走 HITL 审批；如为 `PROD` 生产主机，请特别标注变更风险与回滚预案。",
    );

    try {
      const sendRes = await this.deps.cowork.sendMessage({
        sessionId: session.id,
        text: sections.join("\n"),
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

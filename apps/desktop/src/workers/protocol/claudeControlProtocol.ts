import { randomUUID } from "node:crypto";
import type {
  ApprovalDecision,
  CoworkEvent,
  DialogQuestionOption,
  PendingApproval,
  PendingDialog,
  PermissionMode,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";

export interface ClaudeSpawnOptions {
  model?: string;
  permissionMode: PermissionMode;
  resumeSessionId?: string;
  mcpConfigPath?: string;
  appendSystemPrompt?: string;
  thinkingEnabled?: boolean;
  thinkingEffort?: ThinkingEffortLevel;
  extraArgs?: string[];
}

export function mapEffortToClaudeCli(
  effort?: ThinkingEffortLevel,
): "low" | "medium" | "high" | "max" {
  switch (effort) {
    case "min":
    case "low":
      return "low";
    case "high":
      return "high";
    case "max":
      return "max";
    case "med":
    default:
      return "medium";
  }
}

export interface ClaudeInitializePayload {
  mcpServers?: Record<string, unknown>;
  sdkMcpServers?: string[];
  sdkMcpServerManifests?: Record<string, unknown>;
  appendSystemPrompt?: string;
  skillsPrompt?: string;
  permissionMode?: PermissionMode;
  hooks?: Record<string, unknown>;
}

export interface ToolApprovalEvaluation {
  riskLevel: "low" | "medium" | "high";
  kind: "can_use_tool" | "upgrade_rwd";
  title: string;
  summary: string;
  mountId?: string;
  targetPath?: string;
  diffPreview?: string;
}

export interface ClaudeControlProtocolCallbacks {
  writeLine: (jsonLine: string) => void;
  emitEvent: (event: CoworkEvent) => void;
  initialPermissionMode?: PermissionMode;
  autoAllowTools?: Iterable<string>;
  evaluateToolUse?: (
    toolName: string,
    input: Record<string, unknown>,
  ) => ToolApprovalEvaluation;
  handleMcpMessage?: (
    serverName: string,
    message: unknown,
  ) => Promise<unknown> | unknown;
}

const PERMISSION_MODE_MAP: Record<PermissionMode, string> = {
  ask: "default",
  auto: "auto",
  bypass: "bypassPermissions",
};

/**
 * Builds the full Claude Desktop Cowork bidirectional stream-json CLI flags.
 */
export function buildClaudeCliArgs(options: ClaudeSpawnOptions): string[] {
  const args: string[] = [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--await-initialize",
    "--include-partial-messages",
    "--include-hook-events",
    "--replay-user-messages",
    "--permission-prompt-tool=stdio",
    "--permission-mode",
    PERMISSION_MODE_MAP[options.permissionMode] ?? "default",
    "--allow-dangerously-skip-permissions",
  ];

  if (options.model) {
    args.push("--model", options.model);
  }
  if (options.resumeSessionId) {
    args.push("--resume", options.resumeSessionId);
  }
  if (options.mcpConfigPath) {
    args.push("--mcp-config", options.mcpConfigPath);
  }
  if (options.appendSystemPrompt) {
    args.push("--append-system-prompt", options.appendSystemPrompt);
  }
  if (options.thinkingEnabled === false || options.thinkingEffort === "off") {
    args.push("--thinking=disabled");
  } else if (
    options.thinkingEnabled === true ||
    options.thinkingEffort !== undefined
  ) {
    args.push("--thinking=adaptive", "--thinking-display", "summarized");
    if (options.thinkingEffort) {
      args.push("--effort", mapEffortToClaudeCli(options.thinkingEffort));
    }
  }
  if (options.extraArgs?.length) {
    args.push(...options.extraArgs);
  }

  return args;
}

interface PendingHostRequest {
  subtype: string;
  resolve: (response: unknown) => void;
  reject: (err: Error) => void;
}

interface PendingCliApproval {
  approval: PendingApproval;
  cliRequestId: string;
  originalInput: Record<string, unknown>;
}

interface PendingCliDialog {
  dialog: PendingDialog;
  cliRequestId: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function flattenToolResultContent(raw: unknown): string {
  if (typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    return raw
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return JSON.stringify(part);
      })
      .join("\n");
  }
  if (raw == null) {
    return "";
  }
  return JSON.stringify(raw);
}

const SENSITIVE_PATH_PATTERN =
  /(\.ssh[/\\]id_|[/\\]etc[/\\]shadow|\.aws[/\\]credentials)/i;
const SENSITIVE_EDIT_PATTERN =
  /(^|[/\\])(\.env($|\.)|\.ssh([/\\]|$)|kubeconfig|\.kube[/\\]config|id_rsa|credentials|\.git[/\\]config|\.bashrc$|\.zshrc$)|^\/etc\/|^[A-Za-z]:\\Windows\\/i;

const BANNED_SHELL_VERBS = new Set([
  "tee",
  "xargs",
  "eval",
  "exec",
  "source",
  ".",
  "rm",
  "rmdir",
  "unlink",
  "del",
  "remove-item",
  "mv",
  "cp",
  "chmod",
  "chown",
  "chgrp",
  "mkdir",
  "touch",
  "ln",
  "dd",
  "mkfs",
  "mount",
  "umount",
  "kill",
  "pkill",
  "killall",
  "sudo",
  "su",
  "doas",
  "passwd",
  "useradd",
  "userdel",
  "shutdown",
  "reboot",
  "systemctl",
  "service",
  "apt",
  "apt-get",
  "yum",
  "dnf",
  "brew",
  "npm",
  "pnpm",
  "yarn",
  "pip",
  "cargo",
]);

const SAFE_POSIX_READ_VERBS = new Set([
  "echo",
  "printf",
  "ls",
  "dir",
  "pwd",
  "which",
  "where",
  "type",
  "command",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "awk",
  "cut",
  "tr",
  "sort",
  "uniq",
  "jq",
  "yq",
  "stat",
  "file",
  "du",
  "df",
  "free",
  "uptime",
  "uname",
  "hostname",
  "date",
  "id",
  "whoami",
  "ps",
  "ss",
  "netstat",
  "lsof",
  "readlink",
  "realpath",
  "basename",
  "dirname",
  "true",
  "false",
  "test",
  "[",
]);

const KUBECTL_SAFE_SUBCOMMANDS = new Set([
  "get",
  "describe",
  "logs",
  "top",
  "version",
  "cluster-info",
  "api-resources",
  "api-versions",
  "explain",
  "events",
  "config",
  "auth",
]);

const KUBECTL_VALUE_FLAGS = new Set([
  "--context",
  "-n",
  "--namespace",
  "--kubeconfig",
  "-s",
  "--server",
  "-o",
  "--output",
  "-l",
  "--selector",
  "--field-selector",
  "-c",
  "--container",
  "--tail",
  "--since",
  "--since-time",
  "--as",
  "--as-group",
  "--request-timeout",
  "--v",
]);

const HELM_SAFE_SUBCOMMANDS = new Set([
  "list",
  "ls",
  "status",
  "get",
  "history",
  "show",
  "version",
  "search",
]);

const GIT_SAFE_SUBCOMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "rev-parse",
  "describe",
  "ls-files",
  "blame",
  "branch",
  "tag",
  "remote",
]);

const CONTAINER_SAFE_SUBCOMMANDS = new Set([
  "ps",
  "images",
  "logs",
  "inspect",
  "stats",
  "info",
  "version",
]);

const BLOCKED_ENV_NAMES = new Set([
  "PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "PERL5OPT",
  "PYTHONPATH",
]);

interface ScannedShellScript {
  segments: string[][];
}

function scanShellScript(command: string): ScannedShellScript | null {
  const segments: string[][] = [];
  let tokens: string[] = [];
  let cur = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;
  let escaped = false;

  const flushToken = () => {
    if (inToken) {
      tokens.push(cur);
      cur = "";
      inToken = false;
    }
  };
  const flushSegment = () => {
    flushToken();
    if (tokens.length > 0) {
      segments.push(tokens);
      tokens = [];
    }
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1] ?? "";

    if (escaped) {
      cur += ch;
      inToken = true;
      escaped = false;
      continue;
    }

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        cur += ch;
      }
      inToken = true;
      continue;
    }

    if (quote === '"') {
      if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      } else if (ch === "`" || (ch === "$" && next === "(")) {
        return null;
      } else {
        cur += ch;
      }
      inToken = true;
      continue;
    }

    // Outside quotes
    if (ch === "\\") {
      escaped = true;
      inToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === "`" || (ch === "$" && next === "(") || (ch === "<" && next === "(") || (ch === ">" && next === "(")) {
      return null;
    }
    if (ch === "\n" || ch === "\r" || ch === ";") {
      flushSegment();
      continue;
    }
    if (ch === "|") {
      flushSegment();
      if (next === "|") i++;
      continue;
    }
    if (ch === "&") {
      if (next === "&") {
        flushSegment();
        i++;
        continue;
      }
      if (next === ">") {
        // `&>target`: only allow `/dev/null`
        i += 2;
        if (command[i] === ">") i++;
        while (i < command.length && (command[i] === " " || command[i] === "\t")) i++;
        let target = "";
        while (i < command.length && !/[\s;|&<>]/.test(command[i])) {
          target += command[i++];
        }
        i--;
        if (target !== "/dev/null") return null;
        continue;
      }
      // Backgrounding `&`
      return null;
    }
    if (ch === ">") {
      // Handle `[12]>>?target`: peek backward inside `cur` for bare fd `1` or `2`
      if (inToken && (cur === "1" || cur === "2")) {
        cur = "";
        inToken = false;
      } else {
        flushToken();
      }
      if (next === ">") i++;
      i++;
      while (i < command.length && (command[i] === " " || command[i] === "\t")) i++;
      let target = "";
      if (
        command[i] === "&" &&
        (command[i + 1] === "1" || command[i + 1] === "2") &&
        (i + 2 >= command.length || /[\s;|&<>]/.test(command[i + 2]))
      ) {
        target = command.slice(i, i + 2);
        i += 2;
      } else {
        while (i < command.length && !/[\s;|&<>]/.test(command[i])) {
          target += command[i++];
        }
      }
      i--;
      if (target !== "&1" && target !== "&2" && target !== "/dev/null") {
        return null;
      }
      continue;
    }
    if (ch === " " || ch === "\t") {
      flushToken();
      continue;
    }

    cur += ch;
    inToken = true;
  }

  if (quote !== null || escaped) {
    return null;
  }
  flushSegment();
  return { segments };
}

function getPositionalArgs(args: string[], valueFlags: Set<string>): string[] {
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("-")) {
      const eq = a.indexOf("=");
      if (eq === -1 && valueFlags.has(a)) {
        i++;
      }
      continue;
    }
    positionals.push(a);
  }
  return positionals;
}

function isSafeSegment(rawTokens: string[]): boolean {
  let idx = 0;
  let sawEnvAssignment = false;
  while (idx < rawTokens.length) {
    const tok = rawTokens[idx];
    const eqIdx = tok.indexOf("=");
    if (eqIdx > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tok.slice(0, eqIdx))) {
      const envName = tok.slice(0, eqIdx).toUpperCase();
      if (BLOCKED_ENV_NAMES.has(envName)) return false;
      sawEnvAssignment = true;
      idx++;
      continue;
    }
    break;
  }

  if (idx >= rawTokens.length) {
    return sawEnvAssignment;
  }

  const tokens = rawTokens.slice(idx);
  const verb = (tokens[0].split(/[/\\]/).pop() ?? tokens[0]).toLowerCase();
  const args = tokens.slice(1);

  if (BANNED_SHELL_VERBS.has(verb)) {
    return false;
  }

  if (SAFE_POSIX_READ_VERBS.has(verb)) {
    return true;
  }

  if (verb === "kubectl") {
    const pos = getPositionalArgs(args, KUBECTL_VALUE_FLAGS);
    const sub = pos[0]?.toLowerCase();
    if (!sub || !KUBECTL_SAFE_SUBCOMMANDS.has(sub)) return false;
    if (sub === "config") {
      return (
        pos[1] === "get-contexts" ||
        pos[1] === "current-context" ||
        pos[1] === "view"
      );
    }
    if (sub === "auth") {
      return pos[1] === "can-i";
    }
    return true;
  }

  if (verb === "helm") {
    const pos = getPositionalArgs(args, new Set(["-n", "--namespace", "--kubeconfig", "--kube-context"]));
    const sub = pos[0]?.toLowerCase();
    return Boolean(sub && HELM_SAFE_SUBCOMMANDS.has(sub));
  }

  if (verb === "git") {
    const pos = getPositionalArgs(args, new Set(["-C", "--git-dir", "--work-tree", "-c"]));
    const sub = pos[0]?.toLowerCase();
    if (!sub || !GIT_SAFE_SUBCOMMANDS.has(sub)) return false;
    if (sub === "branch") {
      return !args.some(
        (a) =>
          a === "--delete" ||
          a === "--move" ||
          a === "--copy" ||
          (/^-[^-]/.test(a) && /[dDmMcC]/.test(a)),
      );
    }
    if (sub === "tag") {
      return !args.some(
        (a) => a === "--delete" || a === "--force" || (/^-[^-]/.test(a) && /[df]/.test(a)),
      );
    }
    if (sub === "remote") {
      return pos.length <= 1 || pos[1] === "show" || pos[1] === "get-url";
    }
    return true;
  }

  if (verb === "docker" || verb === "nerdctl" || verb === "crictl") {
    const pos = getPositionalArgs(args, new Set(["-H", "--host", "--context"]));
    const sub = pos[0]?.toLowerCase();
    return Boolean(sub && CONTAINER_SAFE_SUBCOMMANDS.has(sub));
  }

  if (verb === "sed") {
    return !args.some(
      (a) => a === "--in-place" || a.startsWith("--in-place=") || (/^-[^-]/.test(a) && a.includes("i")),
    );
  }

  if (verb === "find") {
    return !args.some((a) =>
      ["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprintf", "-fls"].includes(a),
    );
  }

  if (verb === "curl") {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (
        ["-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "-F", "--form", "-T", "--upload-file", "-o", "--output", "-O", "--remote-name"].includes(
          a,
        ) ||
        a.startsWith("--data") ||
        a.startsWith("--output=")
      ) {
        return false;
      }
      if (a === "-X" || a === "--request") {
        const method = (args[i + 1] ?? "").toUpperCase();
        if (method && method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
          return false;
        }
        i++;
      } else if (a.startsWith("-X") && !["-XGET", "-XHEAD", "-XOPTIONS"].includes(a.toUpperCase())) {
        return false;
      }
    }
    return true;
  }

  if (verb === "wget") {
    if (args.some((a) => a.startsWith("--post") || a === "-i")) return false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "-O" || a === "--output-document") {
        if (args[i + 1] !== "-") return false;
        i++;
      } else if (/^-[^-]*O/.test(a)) {
        const rest = a.slice(a.indexOf("O") + 1);
        const target = rest || args[i + 1];
        if (target !== "-") return false;
      }
    }
    return true;
  }

  if (verb === "go") {
    const sub = args[0]?.toLowerCase();
    return Boolean(sub && ["version", "env", "list", "vet", "test"].includes(sub));
  }

  if (verb === "node") {
    return args.length === 1 && (args[0] === "-v" || args[0] === "--version");
  }

  if (verb === "python" || verb === "python3") {
    return args.length === 1 && (args[0] === "-V" || args[0] === "--version");
  }

  return false;
}

/**
 * Verifies whether a Bash command is strictly read-only so `auto` ("帮我批准")
 * mode can execute inspection queries automatically without interruption, while
 * failing closed to manual approval for mutations, redirections, or unknown commands.
 */
export function isSafeReadOnlyBashCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed || SENSITIVE_PATH_PATTERN.test(trimmed)) {
    return false;
  }
  const scanned = scanShellScript(trimmed);
  if (!scanned || scanned.segments.length === 0) {
    return false;
  }
  const hasExecutableCommand = scanned.segments.some((seg) => {
    const nonEnv = seg.some((tok) => {
      const eqIdx = tok.indexOf("=");
      return !(eqIdx > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tok.slice(0, eqIdx)));
    });
    return nonEnv;
  });
  if (!hasExecutableCommand) return false;
  return scanned.segments.every(isSafeSegment);
}

const READ_ONLY_AUTO_TOOLS = new Set([
  "read",
  "read_file",
  "view",
  "glob",
  "list_dir",
  "ls",
  "grep",
  "search",
  "websearch",
  "web_search",
  "webfetch",
  "web_fetch",
  "task",
  "agent",
  "todoread",
  "todowrite",
  "toolsearch",
  "skill",
  "notebookread",
]);

const FILE_EDIT_AUTO_TOOLS = new Set([
  "write",
  "write_file",
  "edit",
  "edit_file",
  "multiedit",
  "notebookedit",
]);

export function evaluateAutoModeRisk(
  toolName: string,
  input: Record<string, unknown>,
): { risky: boolean; reason?: string } {
  const lower = toolName.toLowerCase();
  const filePath =
    typeof input.file_path === "string"
      ? input.file_path
      : typeof input.path === "string"
        ? input.path
        : undefined;

  if (READ_ONLY_AUTO_TOOLS.has(lower)) {
    if (filePath && SENSITIVE_PATH_PATTERN.test(filePath)) {
      return { risky: true, reason: "检测到读取敏感凭证路径" };
    }
    return { risky: false };
  }

  if (FILE_EDIT_AUTO_TOOLS.has(lower)) {
    if (
      !filePath ||
      filePath.includes("..") ||
      SENSITIVE_EDIT_PATTERN.test(filePath)
    ) {
      return { risky: true, reason: "检测到修改敏感或受限文件路径" };
    }
    return { risky: false };
  }

  if (lower === "bash" || lower === "shell" || lower === "run_command") {
    const cmd = typeof input.command === "string" ? input.command : "";
    return isSafeReadOnlyBashCommand(cmd)
      ? { risky: false }
      : { risky: true, reason: "检测到潜在风险命令" };
  }

  if (lower === "mcp__cowork__allow_cowork_file_delete" || lower.includes("delete")) {
    return { risky: true, reason: "检测到删除权限请求" };
  }

  return { risky: true, reason: "检测到外部或高权限工具调用" };
}

function defaultEvaluateToolUse(
  toolName: string,
  input: Record<string, unknown>,
): ToolApprovalEvaluation {
  const lower = toolName.toLowerCase();
  const command = typeof input.command === "string" ? input.command : "";
  const filePath =
    typeof input.file_path === "string"
      ? input.file_path
      : typeof input.path === "string"
        ? input.path
        : undefined;

  const looksDestructive =
    /\b(rm\s+-rf|del\s+|remove-item|rmdir|unlink|drop\s+table|delete)\b/i.test(
      command,
    ) || lower.includes("delete");

  const riskLevel: "low" | "medium" | "high" = looksDestructive
    ? "high"
    : lower.includes("bash") || lower.includes("write") || lower.includes("edit")
      ? "medium"
      : "low";

  const summary = command
    ? `Command: ${command}`
    : filePath
      ? `Target: ${filePath}`
      : JSON.stringify(input).slice(0, 180);

  return {
    riskLevel,
    kind: "can_use_tool",
    title: `Approve tool: ${toolName}`,
    summary,
    targetPath: filePath,
  };
}

/**
 * Pure bidirectional state machine implementing Claude Code's `stream-json`
 * Control Protocol:
 * - Host -> CLI `control_request`: `initialize`, `interrupt`, `set_model`,
 *   `set_permission_mode`, `end_session`
 * - CLI -> Host `control_request`: `can_use_tool`, `request_user_dialog` /
 *   `elicitation`, `mcp_message`
 * - Streaming events: `system` (init + subagent tasks), `stream_event`
 *   (text_delta / thinking_delta), `assistant`, `user` (tool_result), `result`
 */
export class ClaudeControlProtocol {
  private readonly sessionId: string;
  private readonly cb: ClaudeControlProtocolCallbacks;
  private initialized = false;
  private permissionMode: PermissionMode;
  private cliSessionId: string | undefined;
  private sawTextDeltaInTurn = false;
  private sawThinkingDeltaInTurn = false;
  private readonly pendingHostRequests = new Map<string, PendingHostRequest>();
  private readonly pendingApprovals = new Map<string, PendingCliApproval>();
  private readonly pendingDialogs = new Map<string, PendingCliDialog>();
  private readonly alwaysAllowedTools = new Set<string>();
  private readonly autoAllowTools: Set<string>;
  private readonly recentTaskToolCalls = new Map<
    string,
    { toolId: string; role?: string; model?: string; description?: string }
  >();
  private readonly subagentStartTimes = new Map<string, number>();

  constructor(sessionId: string, callbacks: ClaudeControlProtocolCallbacks) {
    this.sessionId = sessionId;
    this.cb = callbacks;
    this.permissionMode = callbacks.initialPermissionMode ?? "auto";
    this.autoAllowTools = new Set(callbacks.autoAllowTools ?? []);
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  get currentCliSessionId(): string | undefined {
    return this.cliSessionId;
  }

  getPendingApprovals(): PendingApproval[] {
    return Array.from(this.pendingApprovals.values()).map((v) => v.approval);
  }

  getPendingDialogs(): PendingDialog[] {
    return Array.from(this.pendingDialogs.values()).map((v) => v.dialog);
  }

  /**
   * Sends the mandatory `initialize` handshake before Turn 1 when spawned
   * with `--await-initialize`.
   */
  sendInitialize(payload: ClaudeInitializePayload = {}): Promise<unknown> {
    if (payload.permissionMode) {
      this.permissionMode = payload.permissionMode;
    }
    const requestPayload: Record<string, unknown> = {
      subtype: "initialize",
      permissionMode:
        PERMISSION_MODE_MAP[payload.permissionMode ?? this.permissionMode] ?? "auto",
    };
    if (payload.sdkMcpServers && payload.sdkMcpServers.length > 0) {
      requestPayload.sdkMcpServers = payload.sdkMcpServers;
    }
    if (payload.sdkMcpServerManifests) {
      requestPayload.sdkMcpServerManifests = payload.sdkMcpServerManifests;
    }
    if (payload.mcpServers && Object.keys(payload.mcpServers).length > 0) {
      requestPayload.mcpServers = payload.mcpServers;
    }
    if (payload.appendSystemPrompt || payload.skillsPrompt) {
      requestPayload.appendSystemPrompt = [
        payload.appendSystemPrompt,
        payload.skillsPrompt,
      ]
        .filter(Boolean)
        .join("\n\n");
    }
    if (payload.hooks) {
      requestPayload.hooks = payload.hooks;
    }

    return this.sendHostControlRequest(requestPayload).then((res) => {
      this.initialized = true;
      return res;
    });
  }

  sendUserMessage(text: string, attachments?: string[]): void {
    this.sawTextDeltaInTurn = false;
    this.sawThinkingDeltaInTurn = false;

    const attachmentNote =
      attachments && attachments.length > 0
        ? `\n\n[Attached files in session uploads/: ${attachments.join(", ")}]`
        : "";

    const msg = {
      type: "user",
      message: {
        role: "user",
        content: `${text}${attachmentNote}`,
      },
    };
    this.cb.writeLine(JSON.stringify(msg));
  }

  sendInterrupt(): Promise<unknown> {
    return this.sendHostControlRequest({ subtype: "interrupt" });
  }

  sendSetModel(model: string): Promise<unknown> {
    return this.sendHostControlRequest({ subtype: "set_model", model });
  }

  sendSetPermissionMode(mode: PermissionMode): Promise<unknown> {
    this.permissionMode = mode;
    return this.sendHostControlRequest({
      subtype: "set_permission_mode",
      mode: PERMISSION_MODE_MAP[mode] ?? "default",
    });
  }

  sendSetMaxThinkingTokens(
    maxThinkingTokens: number | null,
    thinkingDisplay?: "summarized" | "omitted" | "highlights" | null,
  ): Promise<unknown> {
    return this.sendHostControlRequest({
      subtype: "set_max_thinking_tokens",
      max_thinking_tokens: maxThinkingTokens,
      ...(thinkingDisplay !== undefined
        ? { thinking_display: thinkingDisplay }
        : {}),
    });
  }

  sendApplyFlagSettings(settings: Record<string, unknown>): Promise<unknown> {
    return this.sendHostControlRequest({
      subtype: "apply_flag_settings",
      settings,
    });
  }

  /**
   * Pushes live thinking mode and effort updates into an active Claude session
   * via `apply_flag_settings` + `set_max_thinking_tokens`.
   */
  async sendThinkingConfig(
    thinkingEnabled: boolean,
    thinkingEffort?: ThinkingEffortLevel,
  ): Promise<void> {
    if (!thinkingEnabled || thinkingEffort === "off") {
      await this.sendSetMaxThinkingTokens(0, "omitted");
      return;
    }
    await this.sendApplyFlagSettings({
      effortLevel: mapEffortToClaudeCli(thinkingEffort),
    });
    await this.sendSetMaxThinkingTokens(null, "summarized");
  }

  sendEndSession(): Promise<unknown> {
    return this.sendHostControlRequest({ subtype: "end_session" });
  }

  sendMcpSetServers(servers: Record<string, unknown>): Promise<unknown> {
    return this.sendHostControlRequest({ subtype: "mcp_set_servers", servers });
  }

  respondToToolApproval(
    approvalId: string,
    decision: ApprovalDecision,
    opts?: { updatedInput?: Record<string, unknown>; reason?: string },
  ): boolean {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) {
      return false;
    }
    this.pendingApprovals.delete(approvalId);

    if (decision === "allow_always") {
      this.alwaysAllowedTools.add(entry.approval.toolName);
    }

    const allowed =
      decision === "allow" ||
      decision === "allow_always" ||
      decision === "upgrade_rwd";

    const responseBody = allowed
      ? {
          behavior: "allow",
          updatedInput: opts?.updatedInput ?? entry.originalInput,
        }
      : {
          behavior: "deny",
          message:
            opts?.reason || "User denied tool execution in Navis Cowork HITL gate.",
        };

    this.writeControlResponseSuccess(entry.cliRequestId, responseBody);
    return true;
  }

  respondToUserDialog(
    dialogId: string,
    answer: {
      selectedValues?: string[];
      customText?: string;
      cancelled?: boolean;
    },
  ): boolean {
    const entry = this.pendingDialogs.get(dialogId);
    if (!entry) {
      return false;
    }
    this.pendingDialogs.delete(dialogId);

    if (answer.cancelled) {
      this.writeControlResponseSuccess(entry.cliRequestId, {
        cancelled: true,
        answers: [],
      });
      return true;
    }

    const values = [
      ...(answer.selectedValues ?? []),
      ...(answer.customText?.trim() ? [answer.customText.trim()] : []),
    ];

    this.writeControlResponseSuccess(entry.cliRequestId, {
      cancelled: false,
      selectedValues: answer.selectedValues ?? [],
      customText: answer.customText ?? "",
      answer: values.join(", "),
      answers: values,
    });
    return true;
  }

  /**
   * Parses one NDJSON stdout line from the Claude CLI process.
   */
  handleLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return;
    }
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof msg.type === "string" ? msg.type : "";
    switch (type) {
      case "control_response":
        this.handleControlResponse(msg);
        return;
      case "control_request":
        void this.handleCliControlRequest(msg);
        return;
      case "system":
        this.handleSystemMessage(msg);
        return;
      case "stream_event":
        this.handleStreamEvent(msg);
        return;
      case "assistant":
        this.handleAssistantMessage(msg);
        return;
      case "user":
        this.handleUserMessage(msg);
        return;
      case "result":
        this.handleResultMessage(msg);
        return;
      default:
        return;
    }
  }

  failAllPending(reason: string): void {
    const err = new Error(reason);
    for (const pending of this.pendingHostRequests.values()) {
      pending.reject(err);
    }
    this.pendingHostRequests.clear();
    this.pendingApprovals.clear();
    this.pendingDialogs.clear();
  }

  private sendHostControlRequest(
    request: Record<string, unknown>,
  ): Promise<unknown> {
    const requestId = `host-${randomUUID()}`;
    const envelope = {
      type: "control_request",
      request_id: requestId,
      request,
    };

    return new Promise((resolve, reject) => {
      this.pendingHostRequests.set(requestId, {
        subtype: String(request.subtype ?? "unknown"),
        resolve,
        reject,
      });
      this.cb.writeLine(JSON.stringify(envelope));
    });
  }

  private writeControlResponseSuccess(
    requestId: string,
    response: unknown,
  ): void {
    this.cb.writeLine(
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response,
        },
      }),
    );
  }

  private writeControlResponseError(requestId: string, error: string): void {
    this.cb.writeLine(
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: requestId,
          error,
        },
      }),
    );
  }

  private handleControlResponse(msg: Record<string, unknown>): void {
    const resp = (msg.response ?? {}) as Record<string, unknown>;
    const requestId =
      typeof resp.request_id === "string"
        ? resp.request_id
        : typeof msg.request_id === "string"
          ? msg.request_id
          : "";

    const pending = this.pendingHostRequests.get(requestId);
    if (!pending) {
      return;
    }
    this.pendingHostRequests.delete(requestId);

    if (resp.subtype === "error") {
      pending.reject(
        new Error(
          typeof resp.error === "string"
            ? resp.error
            : `Claude control_request (${pending.subtype}) failed`,
        ),
      );
      return;
    }
    pending.resolve(resp.response ?? resp);
  }

  private async handleCliControlRequest(
    msg: Record<string, unknown>,
  ): Promise<void> {
    const requestId =
      typeof msg.request_id === "string" ? msg.request_id : randomUUID();
    const req = (msg.request ?? {}) as Record<string, unknown>;
    const subtype = typeof req.subtype === "string" ? req.subtype : "";

    if (subtype === "can_use_tool") {
      const toolName =
        typeof req.tool_name === "string"
          ? req.tool_name
          : typeof req.toolName === "string"
            ? req.toolName
            : "unknown_tool";
      const input = (
        req.input && typeof req.input === "object" ? req.input : {}
      ) as Record<string, unknown>;

      if (
        this.permissionMode === "bypass" ||
        this.alwaysAllowedTools.has(toolName) ||
        this.autoAllowTools.has(toolName)
      ) {
        this.writeControlResponseSuccess(requestId, {
          behavior: "allow",
          updatedInput: input,
        });
        return;
      }

      if (this.permissionMode === "auto") {
        const autoRisk = evaluateAutoModeRisk(toolName, input);
        if (!autoRisk.risky) {
          this.writeControlResponseSuccess(requestId, {
            behavior: "allow",
            updatedInput: input,
          });
          return;
        }
      }

      const evalResult = this.cb.evaluateToolUse
        ? this.cb.evaluateToolUse(toolName, input)
        : defaultEvaluateToolUse(toolName, input);

      const approval: PendingApproval = {
        id: `apr-${randomUUID()}`,
        sessionId: this.sessionId,
        requestId,
        kind: evalResult.kind,
        toolName,
        title: evalResult.title,
        summary: evalResult.summary,
        input,
        diffPreview: evalResult.diffPreview,
        riskLevel: evalResult.riskLevel,
        mountId: evalResult.mountId,
        targetPath: evalResult.targetPath,
        createdAt: nowIso(),
      };

      this.pendingApprovals.set(approval.id, {
        approval,
        cliRequestId: requestId,
        originalInput: input,
      });

      this.cb.emitEvent({
        type: "approval.requested",
        sessionId: this.sessionId,
        timestamp: approval.createdAt,
        approval,
      });
      return;
    }

    if (subtype === "request_user_dialog" || subtype === "elicitation") {
      const rawOptions = Array.isArray(req.options) ? req.options : [];
      const options: DialogQuestionOption[] = rawOptions
        .map((opt) => {
          if (typeof opt === "string") {
            return { label: opt, value: opt };
          }
          if (opt && typeof opt === "object") {
            const o = opt as Record<string, unknown>;
            const label = String(o.label ?? o.title ?? o.value ?? "");
            const value = String(o.value ?? o.label ?? "");
            return {
              label,
              value,
              description:
                typeof o.description === "string" ? o.description : undefined,
            };
          }
          return null;
        })
        .filter((v): v is DialogQuestionOption => v !== null && Boolean(v.label));

      const dialog: PendingDialog = {
        id: `dlg-${randomUUID()}`,
        sessionId: this.sessionId,
        requestId,
        title:
          typeof req.title === "string"
            ? req.title
            : typeof req.header === "string"
              ? req.header
              : "Clarification requested",
        prompt:
          typeof req.prompt === "string"
            ? req.prompt
            : typeof req.message === "string"
              ? req.message
              : typeof req.question === "string"
                ? req.question
                : "Please provide input to continue.",
        options,
        allowCustomText: req.allow_custom_text !== false,
        multiSelect: Boolean(req.multi_select ?? req.multiSelect),
        createdAt: nowIso(),
      };

      this.pendingDialogs.set(dialog.id, {
        dialog,
        cliRequestId: requestId,
      });

      this.cb.emitEvent({
        type: "dialog.requested",
        sessionId: this.sessionId,
        timestamp: dialog.createdAt,
        dialog,
      });
      return;
    }

    if (subtype === "mcp_message") {
      const serverName = String(req.server_name ?? req.serverName ?? "");
      if (!this.cb.handleMcpMessage) {
        this.writeControlResponseError(
          requestId,
          `No host MCP bridge registered for server "${serverName}"`,
        );
        return;
      }
      const rpcMsg = req.message;
      const isNotification =
        !rpcMsg ||
        typeof rpcMsg !== "object" ||
        !("id" in rpcMsg) ||
        (rpcMsg as { id?: unknown }).id === undefined ||
        (rpcMsg as { id?: unknown }).id === null;
      if (isNotification) {
        void Promise.resolve(this.cb.handleMcpMessage(serverName, rpcMsg)).catch(
          () => undefined,
        );
        this.writeControlResponseSuccess(requestId, {
          mcp_response: { jsonrpc: "2.0", result: {}, id: 0 },
        });
        return;
      }
      try {
        const result = await this.cb.handleMcpMessage(serverName, rpcMsg);
        this.writeControlResponseSuccess(requestId, { mcp_response: result });
      } catch (err) {
        this.writeControlResponseError(
          requestId,
          err instanceof Error ? err.message : String(err),
        );
      }
      return;
    }

    this.writeControlResponseError(
      requestId,
      `Unsupported CLI control_request subtype: ${subtype}`,
    );
  }

  private handleSystemMessage(msg: Record<string, unknown>): void {
    const subtype = typeof msg.subtype === "string" ? msg.subtype : "";
    if (subtype === "init") {
      const cliSid =
        typeof msg.session_id === "string" ? msg.session_id : undefined;
      if (cliSid) {
        this.cliSessionId = cliSid;
      }
      const mcpServers = Array.isArray(msg.mcp_servers)
        ? (msg.mcp_servers as Array<{ name?: string; status?: string }>)
        : [];
      const preferredMcp =
        mcpServers.find((s) => s.name === "cowork") ??
        mcpServers.find((s) => s.name === "navis") ??
        mcpServers.find((s) => s.status === "connected") ??
        mcpServers[0];
      const mcpStatus = preferredMcp?.status || "absent";

      this.cb.emitEvent({
        type: "session.init",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        harness: "claude",
        model: typeof msg.model === "string" ? msg.model : "",
        cliSessionId: cliSid,
        mcpStatus,
      });
      return;
    }

    if (subtype === "task_started") {
      const taskId = String(msg.task_id ?? msg.id ?? randomUUID());
      const toolUseId =
        typeof msg.tool_use_id === "string" ? msg.tool_use_id : undefined;
      const metaFromTool = toolUseId
        ? this.recentTaskToolCalls.get(toolUseId)
        : Array.from(this.recentTaskToolCalls.values()).pop();
      const role =
        (typeof msg.subagent_type === "string" && msg.subagent_type) ||
        (typeof msg.role === "string" && msg.role) ||
        metaFromTool?.role;
      const model =
        (typeof msg.model === "string" && msg.model) || metaFromTool?.model;
      this.subagentStartTimes.set(taskId, Date.now());

      this.cb.emitEvent({
        type: "subagent.started",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        taskId,
        title: String(
          msg.title ?? msg.description ?? metaFromTool?.description ?? "Subagent Task",
        ),
        description:
          typeof msg.description === "string"
            ? msg.description
            : metaFromTool?.description,
        role,
        model,
        effort: typeof msg.effort === "string" ? msg.effort : undefined,
        parentToolCallId: toolUseId ?? metaFromTool?.toolId,
      });
      return;
    }

    if (subtype === "task_progress") {
      const taskId = String(msg.task_id ?? msg.id ?? "");
      const usage =
        msg.usage && typeof msg.usage === "object"
          ? (msg.usage as Record<string, unknown>)
          : undefined;
      const tokens =
        typeof msg.total_tokens === "number"
          ? msg.total_tokens
          : typeof usage?.total_tokens === "number"
            ? usage.total_tokens
            : undefined;
      const toolCount =
        typeof msg.tool_count === "number"
          ? msg.tool_count
          : typeof usage?.tool_uses === "number"
            ? usage.tool_uses
            : undefined;

      this.cb.emitEvent({
        type: "subagent.progress",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        taskId,
        message: String(
          msg.message ?? msg.description ?? msg.status ?? "Working...",
        ),
        tool:
          typeof msg.last_tool_name === "string"
            ? msg.last_tool_name
            : typeof msg.tool_name === "string"
              ? msg.tool_name
              : undefined,
        arg: typeof msg.last_tool_arg === "string" ? msg.last_tool_arg : undefined,
        stepStatus:
          msg.step_status === "error" || msg.is_error
            ? "error"
            : msg.step_status === "done"
              ? "done"
              : "running",
        toolCount:
          typeof toolCount === "number" ? Math.max(0, Math.round(toolCount)) : undefined,
        tokens:
          typeof tokens === "number" ? Math.max(0, Math.round(tokens)) : undefined,
      });
      return;
    }

    if (subtype === "task_notification") {
      const taskId = String(msg.task_id ?? msg.id ?? "");
      const status = msg.status === "error" || msg.is_error ? "error" : "done";
      const startedAtMs = this.subagentStartTimes.get(taskId);
      if (startedAtMs) this.subagentStartTimes.delete(taskId);
      const usage =
        msg.usage && typeof msg.usage === "object"
          ? (msg.usage as Record<string, unknown>)
          : undefined;
      const durationMs =
        typeof msg.duration_ms === "number"
          ? msg.duration_ms
          : typeof usage?.duration_ms === "number"
            ? usage.duration_ms
            : startedAtMs
              ? Math.max(0, Date.now() - startedAtMs)
              : undefined;
      const toolCount =
        typeof msg.tool_count === "number"
          ? msg.tool_count
          : typeof usage?.tool_uses === "number"
            ? usage.tool_uses
            : undefined;
      const tokens =
        typeof msg.total_tokens === "number"
          ? msg.total_tokens
          : typeof usage?.total_tokens === "number"
            ? usage.total_tokens
            : undefined;

      this.cb.emitEvent({
        type: "subagent.done",
        sessionId: this.sessionId,
        timestamp: nowIso(),
        taskId,
        status,
        summary:
          typeof msg.summary === "string"
            ? msg.summary
            : typeof msg.result === "string"
              ? msg.result
              : undefined,
        durationMs,
        toolCount:
          typeof toolCount === "number" ? Math.max(0, Math.round(toolCount)) : undefined,
        tokens:
          typeof tokens === "number" ? Math.max(0, Math.round(tokens)) : undefined,
      });
    }
  }

  private handleStreamEvent(msg: Record<string, unknown>): void {
    const evt = (msg.event ?? {}) as Record<string, unknown>;
    if (evt.type === "message_start") {
      this.sawTextDeltaInTurn = false;
      this.sawThinkingDeltaInTurn = false;
      return;
    }
    if (evt.type === "content_block_delta") {
      const delta = (evt.delta ?? {}) as Record<string, unknown>;
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        this.sawTextDeltaInTurn = true;
        this.cb.emitEvent({
          type: "text.delta",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          delta: delta.text,
        });
      } else if (
        delta.type === "thinking_delta" &&
        typeof delta.thinking === "string"
      ) {
        this.sawThinkingDeltaInTurn = true;
        this.cb.emitEvent({
          type: "thinking.delta",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          delta: delta.thinking,
        });
      }
    }
  }

  private handleAssistantMessage(msg: Record<string, unknown>): void {
    const message = (msg.message ?? {}) as Record<string, unknown>;
    const content = Array.isArray(message.content)
      ? (message.content as Array<Record<string, unknown>>)
      : [];

    for (const block of content) {
      if (
        block.type === "text" &&
        typeof block.text === "string" &&
        !this.sawTextDeltaInTurn
      ) {
        this.cb.emitEvent({
          type: "text.delta",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          delta: block.text,
        });
      } else if (
        block.type === "thinking" &&
        typeof block.thinking === "string" &&
        !this.sawThinkingDeltaInTurn
      ) {
        this.cb.emitEvent({
          type: "thinking.delta",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          delta: block.thinking,
        });
      } else if (block.type === "tool_use") {
        const toolId = String(block.id ?? randomUUID());
        const toolName = String(block.name ?? "tool");
        const inputObj =
          block.input && typeof block.input === "object"
            ? (block.input as Record<string, unknown>)
            : {};
        const lowerName = toolName.toLowerCase();
        if (lowerName === "task" || lowerName === "agent") {
          this.recentTaskToolCalls.set(toolId, {
            toolId,
            role:
              typeof inputObj.subagent_type === "string"
                ? inputObj.subagent_type
                : typeof inputObj.role === "string"
                  ? inputObj.role
                  : undefined,
            model: typeof inputObj.model === "string" ? inputObj.model : undefined,
            description:
              typeof inputObj.description === "string"
                ? inputObj.description
                : undefined,
          });
        }
        this.cb.emitEvent({
          type: "tool.call",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          toolId,
          toolName,
          input: block.input ?? {},
        });
      }
    }
  }

  private handleUserMessage(msg: Record<string, unknown>): void {
    const message = (msg.message ?? {}) as Record<string, unknown>;
    const content = Array.isArray(message.content)
      ? (message.content as Array<Record<string, unknown>>)
      : [];

    for (const block of content) {
      if (block.type === "tool_result") {
        this.cb.emitEvent({
          type: "tool.result",
          sessionId: this.sessionId,
          timestamp: nowIso(),
          toolId: String(block.tool_use_id ?? ""),
          output: flattenToolResultContent(block.content),
          isError: Boolean(block.is_error),
        });
      }
    }
  }

  private handleResultMessage(msg: Record<string, unknown>): void {
    const usage = (msg.usage ?? {}) as Record<string, unknown>;
    this.cb.emitEvent({
      type: "turn.done",
      sessionId: this.sessionId,
      timestamp: nowIso(),
      resultText: typeof msg.result === "string" ? msg.result : undefined,
      durationMs:
        typeof msg.duration_ms === "number" ? msg.duration_ms : undefined,
      costUsd:
        typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined,
      inputTokens:
        typeof usage.input_tokens === "number" ? usage.input_tokens : undefined,
      outputTokens:
        typeof usage.output_tokens === "number"
          ? usage.output_tokens
          : undefined,
      isError: Boolean(msg.is_error),
    });
  }
}

import { isPublicWebUrl } from "./webFetch.js";
import type {
  McpToolAnnotations,
  ToolPolicyContext,
  ToolRiskDecision,
} from "./types.js";

export type { McpToolAnnotations, ToolPolicyContext, ToolRiskDecision };

export const INTERNAL_AUTO_ALLOW_MCP_TOOLS = new Set<string>([
  "mcp__cowork__present_files",
  "mcp__cowork__list_session_workspace",
  "mcp__cowork__request_cowork_directory",
  "mcp__cowork__allow_cowork_file_delete",
  "mcp__scheduled-tasks__list_scheduled_tasks",
  "mcp__skills__list_skills",
]);

export const CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS = new Set<string>([
  "ask_user",
  "Task",
  "task",
  "stop_task",
]);

export const HOST_MEMORY_WRITE_TOOLS = new Set<string>([
  "memory_write",
  "memory_delete",
]);

export const SENSITIVE_PATH_PATTERN =
  /(\.ssh[/\\]id_|[/\\]etc[/\\]shadow|\.aws[/\\]credentials)|(?:^|[/\\\s=:@])(?:\.env(?:\.[\w.-]+)?|\.kube[/\\]config|\.docker[/\\]config\.json|\.netrc|\.npmrc|\.git-credentials|id_(?:rsa|dsa|ed25519|ecdsa)|kubeconfig|proc[/\\][^/\\\s]+[/\\]environ)(?=$|[\s:;'"\x60|&<>])/i;

export const SENSITIVE_EDIT_PATTERN =
  /(^|[/\\])(\.env($|\.)|\.ssh([/\\]|$)|kubeconfig|\.kube[/\\]config|id_rsa|credentials|\.git[/\\]config|\.bashrc$|\.zshrc$)|^\/etc\/|^[A-Za-z]:\\Windows\\/i;

const DESTRUCTIVE_COMMAND_PATTERN =
  /\b(rm\s+-[a-z]*[rf]|rm\s+--recursive|rm\s+--force|del\s+|remove-item|rmdir|unlink|mkfs(?:\.[a-z0-9]+)?|dd\s+if=|drop\s+table|drop\s+database|truncate\s+table|kubectl\s+(?:.*\s)?delete\b|helm\s+(?:.*\s)?uninstall\b|shutdown\b|reboot\b)\b/i;

const DESTRUCTIVE_TOOL_NAME_PATTERN =
  /\b(delete|destroy|purge|drop|wipe|format)\b|_(delete|destroy|purge|drop|remove)$/i;

const SHELL_SECRET =
  /(?:^|[/\\=])(?:\.env|\.ssh|\.aws|\.kube|\.netrc|\.npmrc|\.git-credentials|credentials|id_rsa|id_ed25519|etc\/shadow|proc\/[^/]+\/environ)(?:[/\\.]|$)|(?:password|secret|token|authorization|api[-_]?key|cookie)[=:]/i;

const CANONICAL_TOOL_ALIASES: Record<string, string> = {
  webfetch: "webfetch",
  web_fetch: "webfetch",
  bash: "bash",
  shell: "bash",
  run_command: "bash",
  read: "read",
  read_file: "read",
  view: "read",
  write: "write",
  write_file: "write",
  edit: "edit",
  edit_file: "edit",
  multiedit: "edit",
  ls: "ls",
  list_dir: "ls",
  find: "find",
  glob: "find",
  grep: "grep",
  read_pdf: "read_pdf",
  task: "task",
  stop_task: "stop_task",
  ask_user: "ask_user",
};

const READ_ONLY_AUTO_TOOLS = new Set([
  "evidence_search",
  "evidence_read",
  "memory_read",
  "read",
  "ls",
  "find",
  "grep",
  "read_pdf",
]);

const FILE_EDIT_AUTO_TOOLS = new Set(["write", "edit"]);

export interface SafeWebCommand {
  url: string;
  followRedirects: boolean;
  timeoutMs?: number;
  output?: string;
}

export interface ScannedShellScript {
  segments: string[][];
}

const SAFE_POSIX_READ_VERBS = new Set([
  "echo",
  "printf",
  "ls",
  "dir",
  "pwd",
  "which",
  "where",
  "type",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "cut",
  "tr",
  "stat",
  "du",
  "df",
  "free",
  "uptime",
  "uname",
  "id",
  "whoami",
  "ps",
  "ss",
  "netstat",
  "readlink",
  "realpath",
  "basename",
  "dirname",
  "true",
  "false",
  "test",
  "[",
  "file",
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

/**
 * R05: Single shared tool-name normalizer used across `evaluateToolRisk`,
 * `approvalScope`, `evaluateAutoModeRisk`, and `navisApprovalExtension`.
 */
export function normalizePolicyToolName(toolName: string): string {
  const trimmed = toolName.trim();
  if (trimmed.startsWith("mcp__")) return trimmed;
  const lower = trimmed.toLowerCase();
  return CANONICAL_TOOL_ALIASES[lower] ?? lower;
}

/**
 * R05: Extract external Origin (`scheme://host`) allowing ONLY default HTTP (80) / HTTPS (443) ports.
 * Rejects any explicit non-default port (such as `:8443`), credentials, or non-http(s) URLs.
 */
export function extractWebFetchOrigin(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.port !== "" || parsed.username !== "" || parsed.password !== "") {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function isNavisMcpTool(toolName: string): boolean {
  return toolName.startsWith("mcp__navis__");
}

export function isMcpTool(toolName: string): boolean {
  return toolName.startsWith("mcp__");
}

export function canAllowAlways(
  riskLevel: ToolRiskDecision["riskLevel"],
): boolean {
  return riskLevel !== "destructive";
}

export function scanShellScript(command: string): ScannedShellScript | null {
  if (command.includes("\0") || command.includes("\r")) return null;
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
    const ch = command[i]!;
    const next = command[i + 1] ?? "";

    if (escaped) {
      if (ch === "\n") return null;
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
      } else if (ch === "`" || ch === "$") {
        return null;
      } else {
        cur += ch;
      }
      inToken = true;
      continue;
    }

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
    if (
      ch === "`" ||
      ch === "$" ||
      "<(){}*?[".includes(ch) ||
      (ch === ">" && next === "(")
    ) {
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
        flushToken();
        i += 2;
        if (command[i] === ">") i++;
        while (
          i < command.length &&
          (command[i] === " " || command[i] === "\t")
        ) {
          i++;
        }
        let target = "";
        while (i < command.length && !/[\s;|&<>]/.test(command[i]!)) {
          target += command[i++]!;
        }
        i--;
        if (target !== "/dev/null") return null;
        continue;
      }
      return null;
    }
    if (ch === ">") {
      if (inToken && (cur === "1" || cur === "2")) {
        cur = "";
        inToken = false;
      } else {
        flushToken();
      }
      if (next === ">") i++;
      i++;
      while (i < command.length && (command[i] === " " || command[i] === "\t")) {
        i++;
      }
      let target = "";
      if (
        command[i] === "&" &&
        (command[i + 1] === "1" || command[i + 1] === "2") &&
        (i + 2 >= command.length || /[\s;|&<>]/.test(command[i + 2]!))
      ) {
        target = command.slice(i, i + 2);
        i += 2;
      } else {
        while (i < command.length && !/[\s;|&<>]/.test(command[i]!)) {
          target += command[i++]!;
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
    const a = args[i]!;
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

export function parseSafeWebCommand(command: string): SafeWebCommand | null {
  if (
    !/^[ \t]*(?:curl|wget)[ \t]/.test(command) ||
    /[\\`$<>|;&\r\n\0]/.test(command)
  ) {
    return null;
  }
  const script = scanShellScript(command);
  if (!script || script.segments.length !== 1) return null;
  const [verb, ...args] = script.segments[0]!;
  const wget = verb === "wget";
  let stdout = false;
  let followRedirects = wget;
  let output: string | undefined;
  let timeoutMs: number | undefined;
  let url: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (wget && (a === "-q" || a === "--quiet")) continue;
    if (wget && (a === "-O" || a === "--output-document")) {
      if (args[++i] !== "-") return null;
      stdout = true;
    } else if (wget && /^-q?O-$/.test(a)) {
      stdout = true;
    } else if (
      !wget &&
      (/^-[sSL]+$/.test(a) || a === "--silent" || a === "--location")
    ) {
      followRedirects ||= a.includes("L") || a === "--location";
    } else if (!wget && (a === "-X" || a === "--request")) {
      if (args[++i] !== "GET") return null;
    } else if (!wget && (a === "-m" || a === "--max-time")) {
      const seconds = args[++i] ?? "";
      if (!/^[1-9]\d?$/.test(seconds) || Number(seconds) > 30) return null;
      timeoutMs = Number(seconds) * 1000;
    } else if (!wget && (a === "-o" || a === "--output")) {
      const target = args[++i] ?? "";
      if (
        output ||
        !/^(?:\/tmp|outputs)\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,94}\.(?:txt|html?|md|json|xml|csv|log)$/.test(
          target,
        )
      ) {
        return null;
      }
      if (/\/(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(target)) return null;
      output = target;
    } else if (!url && isPublicWebUrl(a)) {
      url = a;
    } else {
      return null;
    }
  }
  return url && (!wget || stdout)
    ? { url, followRedirects, timeoutMs, output }
    : null;
}

export function isSafeSegment(rawTokens: string[]): boolean {
  const [verb, ...args] = rawTokens;
  if (!verb || rawTokens.some((word) => SHELL_SECRET.test(word))) return false;

  if (verb === "command") {
    return args.length === 2 && ["-v", "-V"].includes(args[0]!);
  }
  if (verb === "date" || verb === "hostname") return args.length === 0;
  if (verb === "sort") {
    return args.every((a) => !a.startsWith("-") || /^-[nrufVh]+$/.test(a));
  }
  if (verb === "uniq") return args.every((a) => /^-[cdu]+$/.test(a));
  if (
    verb === "rg" &&
    args.some((a) => a.startsWith("--pre") || a.startsWith("--hostname-bin"))
  ) {
    return false;
  }
  if (verb === "printf" && args[0]?.startsWith("-v")) return false;
  if (
    verb === "ss" &&
    args.some((a) => /^-[^-]*[KD]/.test(a) || /^--(kill|diag)/.test(a))
  ) {
    return false;
  }
  if (SAFE_POSIX_READ_VERBS.has(verb)) return true;

  if (verb === "kubectl") {
    if (args.some((arg) => /(^|,)secrets?(?:[./,]|$)/i.test(arg))) return false;
    if (
      args.some(
        (a) =>
          /^--(server|raw|kubeconfig|token|password|client-|username|as|proxy|output-directory|log-file|profile|insecure|certificate-)/.test(
            a,
          ) || /^-[skf]/.test(a),
      )
    ) {
      return false;
    }
    const pos = getPositionalArgs(args, KUBECTL_VALUE_FLAGS);
    const sub = pos[0]?.toLowerCase();
    if (!sub || !KUBECTL_SAFE_SUBCOMMANDS.has(sub)) return false;
    if (sub === "cluster-info" && pos.length > 1) return false;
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
    if (
      args.some((a) =>
        /^--(kube|registry|repository|post-renderer|output-dir|password|username|repo|ca-file)/.test(
          a,
        ),
      )
    ) {
      return false;
    }
    const pos = getPositionalArgs(
      args,
      new Set(["-n", "--namespace", "--kubeconfig", "--kube-context"]),
    );
    const sub = pos[0]?.toLowerCase();
    return Boolean(sub && HELM_SAFE_SUBCOMMANDS.has(sub));
  }

  if (verb === "git") {
    if (
      args.some((a) =>
        /^(-c|--config|--out|--ext|--textc|--exec|--git-dir|--work-tree|--paginate|--open|--recurse-submodules|--upload-pack|--filters|--no-index)/.test(
          a,
        ),
      )
    ) {
      return false;
    }
    const pos = getPositionalArgs(
      args,
      new Set(["-C", "--git-dir", "--work-tree", "-c"]),
    );
    const sub = pos[0]?.toLowerCase();
    if (!sub || !GIT_SAFE_SUBCOMMANDS.has(sub)) return false;
    if (sub === "branch" || sub === "tag") {
      return (
        pos.length === 1 &&
        args.every(
          (a) =>
            a === sub || /^(-[arlv]+|--list|--all|--remotes|--verbose)$/.test(a),
        )
      );
    }
    if (sub === "remote") {
      return pos.length <= 1 || pos[1] === "show" || pos[1] === "get-url";
    }
    return true;
  }

  if (verb === "docker" || verb === "nerdctl" || verb === "crictl") {
    if (
      args.some((a) =>
        /^(-H|--host|--context|--config|--output|--tls|--log-file|--runtime-endpoint)/.test(
          a,
        ),
      )
    ) {
      return false;
    }
    const pos = getPositionalArgs(args, new Set());
    const sub = pos[0]?.toLowerCase();
    return Boolean(sub && CONTAINER_SAFE_SUBCOMMANDS.has(sub));
  }

  if (verb === "sed") {
    const [script, ...files] = args[0] === "-n" ? args.slice(1) : args;
    return (
      Boolean(
        script &&
          /^(?:[0-9]+(?:,[0-9]+)?p|s\/[^/\n]+\/[^/\n]*\/[gip]*)$/.test(script),
      ) && files.every((a) => !a.startsWith("-"))
    );
  }

  if (verb === "find") {
    return !args.some((a) =>
      [
        "-delete",
        "-exec",
        "-execdir",
        "-ok",
        "-okdir",
        "-fprint",
        "-fprint0",
        "-fprintf",
        "-fls",
      ].includes(a),
    );
  }

  if (verb === "go") return args.length === 1 && args[0] === "version";
  if (verb === "node") {
    return args.length === 1 && (args[0] === "-v" || args[0] === "--version");
  }
  if (verb === "python" || verb === "python3") {
    return args.length === 1 && (args[0] === "-V" || args[0] === "--version");
  }

  return false;
}

// Use the same token boundaries as the read-only allowlist. The fallback only
// raises risk for syntax outside the supported lexer (including PowerShell).
function normalizedCommand(command: string): string {
  const scanned = scanShellScript(command);
  const plain = scanned?.segments.map((args) => args.join(" ")).join("; ") ?? command;
  return plain.replace(/['"\x60]/g, "").replace(/\\\r?\n/g, "").replace(/[\\/]+/g, "/");
}

function readsCredentials(command: string): boolean {
  const normalized = normalizedCommand(command);
  // A POSIX lexer consumes backslashes that PowerShell treats as separators.
  return SENSITIVE_PATH_PATTERN.test(command.replace(/['"\x60]/g, "")) ||
    SENSITIVE_PATH_PATTERN.test(normalized) ||
    /\bkubectl(?:\.exe)?\b[^;&|\n]*\b(?:get|describe)\s+(?:\S+\s+)*?secrets?\b|\bkubectl\b[^;&|\n]*\bconfig\s+view\b[^;&|\n]*--raw\b/i.test(normalized);
}

function destructiveCommand(command: string): boolean {
  const normalized = normalizedCommand(command);
  return DESTRUCTIVE_COMMAND_PATTERN.test(command) ||
    DESTRUCTIVE_COMMAND_PATTERN.test(normalized) ||
    /(?:^|[;&|\s/])(?:rm|shred|truncate|wipefs|unlink|rmdir|mkfs|del|erase|rd|ri|clear-content|format-volume|clear-disk)(?:\.exe)?\s|\bgit\s+(?:clean|reset\s+--hard)\b|\bfind\b.*\s-delete\b/i.test(normalized);
}

export function isSafeReadOnlyBashCommand(command: string): boolean {
  if (readsCredentials(command) || destructiveCommand(command)) return false;
  const web = parseSafeWebCommand(command);
  if (web) return !web.output;
  const trimmed = command.trim();
  if (
    !trimmed ||
    SHELL_SECRET.test(trimmed) ||
    SENSITIVE_PATH_PATTERN.test(trimmed)
  ) {
    return false;
  }
  const scanned = scanShellScript(command);
  if (!scanned || scanned.segments.length === 0) {
    return false;
  }
  return scanned.segments.every(isSafeSegment);
}

type WebContext = Pick<
  ToolPolicyContext,
  "executionMode" | "controlledDownloads"
>;

export function controlledWebCommand(
  input: Record<string, unknown>,
  ctx: WebContext,
): SafeWebCommand | null {
  if (
    typeof input.command !== "string" ||
    ctx.executionMode !== "local" ||
    input.run_in_background
  ) {
    return null;
  }
  const web = parseSafeWebCommand(input.command);
  if (
    web?.output &&
    (input.cwd ||
      !ctx.controlledDownloads ||
      (web.output.startsWith("/tmp/") &&
        ctx.controlledDownloads !== "outputs-and-tmp"))
  ) {
    return null;
  }
  return web;
}

export function extractTargetPath(
  input: Record<string, unknown>,
): string | undefined {
  if (typeof input.file_path === "string" && input.file_path.trim()) {
    return input.file_path;
  }
  if (typeof input.path === "string" && input.path.trim()) {
    return input.path;
  }
  return undefined;
}

export function approvalScope(
  toolName: string,
  input: Record<string, unknown>,
): string {
  const canonical = normalizePolicyToolName(toolName);
  if (canonical === "webfetch") {
    const origin = extractWebFetchOrigin(input.url);
    return origin
      ? JSON.stringify(["webfetch", origin])
      : JSON.stringify(["webfetch", "__invalid__"]);
  }
  if (canonical === "bash") {
    return JSON.stringify([
      "bash",
      input.command,
      input.cwd,
      input.run_in_background === true,
      input.timeout ?? input.timeout_ms,
    ]);
  }
  return canonical;
}

function classifyBash(
  input: Record<string, unknown>,
  ctx: WebContext = {},
): {
  riskLevel: ToolRiskDecision["riskLevel"];
  reason?: string;
} {
  const command = typeof input.command === "string" ? input.command : "";
  if (destructiveCommand(command)) {
    return { riskLevel: "destructive", reason: "可能删除数据或重置系统状态" };
  }
  const controlled = controlledWebCommand(input, ctx);
  if (controlled) {
    return {
      riskLevel: "low",
      reason: controlled.output
        ? "仅下载公开文本，不覆盖已有文件"
        : "仅通过 WebFetch 读取公开网页",
    };
  }
  const web = parseSafeWebCommand(command);
  if (web) {
    return web.output
      ? { riskLevel: "high", reason: "下载可能覆盖已有文件" }
      : { riskLevel: "medium", reason: "在当前环境中需要直接执行网络命令" };
  }
  if (
    SHELL_SECRET.test(command) ||
    SENSITIVE_PATH_PATTERN.test(command) ||
    (typeof input.cwd === "string" && SHELL_SECRET.test(input.cwd))
  ) {
    return { riskLevel: "high", reason: "命令涉及敏感路径或凭据" };
  }
  if (isSafeReadOnlyBashCommand(command)) {
    return { riskLevel: "low" };
  }
  if (/\b(?:curl|wget)\b/i.test(command)) {
    if (/\|\s*(?:bash|sh|zsh|python\d*|node|pwsh)\b/i.test(command)) {
      return { riskLevel: "high", reason: "将直接执行下载的内容" };
    }
    if (
      /(?:^|\s)(?:-T|-F|-d|--upload-file|--form|--data\S*)(?:\s|=)/.test(
        command,
      )
    ) {
      return { riskLevel: "high", reason: "将向外部地址发送数据或文件" };
    }
    if (/(?:^|\s)(?:-o|-O|--output|--remote-name)(?:\s|=|$)/.test(command)) {
      return {
        riskLevel: "high",
        reason: "命令将下载文件，无法保证不会覆盖已有文件",
      };
    }
    return { riskLevel: "high", reason: "网络命令可能传输数据或写入文件" };
  }
  if (/[<>]|\b(?:tee|mv|cp|chmod|chown|sudo|su)\b/.test(command)) {
    return { riskLevel: "high", reason: "命令可能修改文件或权限" };
  }
  if (
    /^\s*(?:mkdir|touch|git\s+(?:add|restore\s+--staged))\s+[\w./ -]+$/.test(
      command,
    ) &&
    !command.includes("..") &&
    !/\s\//.test(command)
  ) {
    return {
      riskLevel: "medium",
      reason: command.trimStart().startsWith("git")
        ? "将修改 Git 暂存区"
        : "将修改工作目录",
    };
  }
  return { riskLevel: "high", reason: "无法确认所有操作均为只读" };
}

export function evaluateAutoModeRisk(
  toolName: string,
  input: Record<string, unknown>,
  mcpAnnotations?: McpToolAnnotations,
): { risky: boolean; reason?: string } {
  const canonical = normalizePolicyToolName(toolName);
  const filePath = extractTargetPath(input);

  if (
    isNavisMcpTool(toolName) ||
    INTERNAL_AUTO_ALLOW_MCP_TOOLS.has(toolName) ||
    CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS.has(toolName) ||
    canonical === "task"
  ) {
    return { risky: false };
  }

  if (READ_ONLY_AUTO_TOOLS.has(canonical) || canonical === "webfetch") {
    if (filePath && SENSITIVE_PATH_PATTERN.test(filePath)) {
      return { risky: true, reason: "检测到读取敏感凭证路径" };
    }
    return { risky: false };
  }

  if (FILE_EDIT_AUTO_TOOLS.has(canonical)) {
    if (
      !filePath ||
      filePath.includes("..") ||
      SENSITIVE_EDIT_PATTERN.test(filePath)
    ) {
      return { risky: true, reason: "检测到修改敏感或受限文件路径" };
    }
    return { risky: false };
  }

  if (canonical === "bash") {
    const { riskLevel, reason } = classifyBash(input, {});
    return { risky: riskLevel !== "low", reason };
  }

  if (isMcpTool(toolName)) {
    if (mcpAnnotations?.destructiveHint === true) {
      return { risky: true, reason: "检测到破坏性外部 MCP 工具调用" };
    }
    if (mcpAnnotations?.readOnlyHint === true) {
      return { risky: false };
    }
    return { risky: true, reason: "检测到外部或高权限 MCP 工具调用" };
  }

  if (canonical.includes("delete")) {
    return { risky: true, reason: "检测到删除权限请求" };
  }

  return { risky: true, reason: "检测到外部或高权限工具调用" };
}

function classifyBaseRisk(
  toolName: string,
  input: Record<string, unknown>,
  mcpAnnotations?: McpToolAnnotations,
): {
  riskLevel: ToolRiskDecision["riskLevel"];
  title: string;
  summary: string;
  targetPath?: string;
} {
  const canonical = normalizePolicyToolName(toolName);
  const command = typeof input.command === "string" ? input.command : "";
  const filePath = extractTargetPath(input);

  const isDestructive =
    mcpAnnotations?.destructiveHint === true ||
    (command.length > 0 && DESTRUCTIVE_COMMAND_PATTERN.test(command)) ||
    DESTRUCTIVE_TOOL_NAME_PATTERN.test(canonical);

  let riskLevel: ToolRiskDecision["riskLevel"] = "low";
  if (isDestructive) {
    riskLevel = "destructive";
  } else if (
    filePath &&
    (SENSITIVE_PATH_PATTERN.test(filePath) ||
      (FILE_EDIT_AUTO_TOOLS.has(canonical) &&
        (filePath.includes("..") || SENSITIVE_EDIT_PATTERN.test(filePath))))
  ) {
    riskLevel = "high";
  } else if (
    FILE_EDIT_AUTO_TOOLS.has(canonical) ||
    (isMcpTool(toolName) && mcpAnnotations?.readOnlyHint !== true)
  ) {
    riskLevel = "medium";
  }

  const summary = command
    ? `Command: ${command}`
    : filePath
      ? `Target: ${filePath}`
      : JSON.stringify(input).slice(0, 180);

  return {
    riskLevel,
    title: `Approve tool: ${toolName}`,
    summary,
    targetPath: filePath,
  };
}

export function evaluateToolRisk(
  toolName: string,
  input: Record<string, unknown>,
  ctx: ToolPolicyContext,
): ToolRiskDecision & { blocked?: boolean; ruleId?: string } {
  const canonical = normalizePolicyToolName(toolName);

  const credentialRead = canonical === "bash"
    ? readsCredentials(String(input.command ?? "")) ||
      SENSITIVE_PATH_PATTERN.test(String(input.cwd ?? ""))
    : READ_ONLY_AUTO_TOOLS.has(canonical) &&
      SENSITIVE_PATH_PATTERN.test(extractTargetPath(input) ?? "");
  if (credentialRead) {
    return {
      blocked: true,
      ruleId: "credential.read",
      needsApproval: true,
      riskLevel: canonical === "bash" && destructiveCommand(String(input.command ?? ""))
        ? "destructive" : "high",
      kind: "can_use_tool",
      title: "拒绝读取凭据",
      summary: "敏感凭据路径或密钥查询",
      reason: "credential.read：禁止直接读取敏感凭据，请使用受管凭据接口。",
    };
  }

  if (canonical === "webfetch") {
    const url = typeof input.url === "string" ? input.url : "";
    const scope = approvalScope(toolName, input);
    const needsApproval =
      ctx.permissionMode === "ask" &&
      isPublicWebUrl(url) &&
      !ctx.alwaysAllowedTools?.has(scope);
    return {
      needsApproval,
      riskLevel: "low",
      kind: "can_use_tool",
      title: "读取公开网页",
      summary: url,
      reason: needsApproval
        ? "仅发送公开 GET 请求，不携带登录信息。"
        : undefined,
    };
  }

  if (canonical === "bash") {
    const { riskLevel, reason } = classifyBash(input, ctx);
    const remembered =
      canAllowAlways(riskLevel) &&
      ctx.alwaysAllowedTools?.has(approvalScope(toolName, input));
    const needsApproval =
      ctx.permissionMode !== "bypass" &&
      !remembered &&
      (ctx.permissionMode === "ask" || riskLevel !== "low");
    return {
      riskLevel,
      ...(riskLevel === "destructive" ? { ruleId: "shell.destructive" } : {}),
      needsApproval,
      kind: "can_use_tool",
      reason: needsApproval
        ? (reason ?? "询问模式下执行命令前需要确认")
        : undefined,
      title: input.run_in_background ? "运行后台命令" : "运行命令",
      summary:
        String(input.command ?? "") +
        (typeof input.cwd === "string" && input.cwd
          ? `\n工作目录：${input.cwd}`
          : ""),
    };
  }

  const base = classifyBaseRisk(toolName, input, ctx.mcpAnnotations);

  if (isNavisMcpTool(toolName)) {
    return {
      needsApproval: false,
      riskLevel: "low",
      kind: "can_use_tool",
      title: base.title,
      summary: base.summary,
      targetPath: base.targetPath,
    };
  }

  if (
    INTERNAL_AUTO_ALLOW_MCP_TOOLS.has(toolName) ||
    CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS.has(toolName) ||
    canonical === "task"
  ) {
    return {
      needsApproval: false,
      riskLevel: "low",
      kind: "can_use_tool",
      title: base.title,
      summary: base.summary,
      targetPath: base.targetPath,
    };
  }

  if (ctx.permissionMode === "bypass") {
    return {
      needsApproval: false,
      riskLevel: base.riskLevel,
      kind: "can_use_tool",
      title: base.title,
      summary: base.summary,
      targetPath: base.targetPath,
    };
  }

  if (READ_ONLY_AUTO_TOOLS.has(canonical)) {
    const isSensitive = Boolean(
      base.targetPath && SENSITIVE_PATH_PATTERN.test(base.targetPath),
    );
    return {
      needsApproval: isSensitive,
      riskLevel: isSensitive ? "high" : "low",
      kind: "can_use_tool",
      title: base.title,
      summary: base.summary,
      targetPath: base.targetPath,
      reason: isSensitive ? "读取敏感凭证路径需要确认" : undefined,
    };
  }

  const remembered =
    canAllowAlways(base.riskLevel) &&
    ctx.alwaysAllowedTools?.has(approvalScope(toolName, input));

  if (ctx.permissionMode === "auto") {
    const risky =
      base.riskLevel === "high" ||
      base.riskLevel === "destructive" ||
      (isMcpTool(toolName) && ctx.mcpAnnotations?.readOnlyHint !== true);
    return {
      needsApproval: risky && !remembered,
      riskLevel: base.riskLevel,
      kind: "can_use_tool",
      title: base.title,
      summary: base.summary,
      targetPath: base.targetPath,
      reason: risky ? "高风险操作需要确认" : undefined,
    };
  }

  // permissionMode === "ask"
  return {
    needsApproval: !remembered,
    riskLevel: base.riskLevel,
    kind: "can_use_tool",
    title: base.title,
    summary: base.summary,
    targetPath: base.targetPath,
    reason: !remembered ? "询问模式下该操作需要确认" : undefined,
  };
}

import type { PermissionMode } from "@navis/ipc-contract";
import type { ToolRiskDecision } from "./types.js";

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolPolicyContext {
  permissionMode: PermissionMode;
  alwaysAllowedTools?: ReadonlySet<string>;
  mcpAnnotations?: McpToolAnnotations;
  /**
   * Tool call IDs currently being resumed after explicit user approval.
   * AI SDK v6's `validateApprovedToolApprovals` re-invokes `needsApproval` on
   * resume and converts the call to `denied` if `needsApproval` flips to
   * `false` (for example after `allow_always` or a safer `updatedInput`).
   * Returning `true` for these in-flight resuming IDs keeps approval replay
   * sound while allowing subsequent tool calls to honor the updated policy.
   */
  resumingApprovedToolCallIds?: ReadonlySet<string>;
}

/**
 * Internal Cowork host tools that are either read-only or run their own
 * dedicated UI / folder-picker / upgrade_rwd approval gate inside the tool
 * handler. Client risk policy must not double-prompt for these tools.
 */
export const INTERNAL_AUTO_ALLOW_MCP_TOOLS = new Set<string>([
  "mcp__cowork__present_files",
  "mcp__cowork__list_session_workspace",
  "mcp__cowork__request_cowork_directory",
  "mcp__cowork__allow_cowork_file_delete",
  "mcp__scheduled-tasks__list_scheduled_tasks",
  "mcp__skills__list_skills",
]);

/**
 * Built-in orchestration / interactive tools that are never gated by the
 * generic tool-approval prompt (`ask_user` shows its own dialog; `Task` and
 * `stop_task` enforce their own tool-set and concurrency boundaries).
 */
export const CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS = new Set<string>([
  "ask_user",
  "Task",
  "stop_task",
]);

export const SENSITIVE_PATH_PATTERN =
  /(\.ssh[/\\]id_|[/\\]etc[/\\]shadow|\.aws[/\\]credentials)/i;

export const SENSITIVE_EDIT_PATTERN =
  /(^|[/\\])(\.env($|\.)|\.ssh([/\\]|$)|kubeconfig|\.kube[/\\]config|id_rsa|credentials|\.git[/\\]config|\.bashrc$|\.zshrc$)|^\/etc\/|^[A-Za-z]:\\Windows\\/i;

const DESTRUCTIVE_COMMAND_PATTERN =
  /\b(rm\s+-[a-z]*[rf]|rm\s+--recursive|rm\s+--force|del\s+|remove-item|rmdir|unlink|mkfs(?:\.[a-z0-9]+)?|dd\s+if=|drop\s+table|drop\s+database|truncate\s+table|kubectl\s+(?:.*\s)?delete\b|helm\s+(?:.*\s)?uninstall\b|shutdown\b|reboot\b)\b/i;

const DESTRUCTIVE_TOOL_NAME_PATTERN = /\b(delete|destroy|purge|drop|wipe|format)\b|_(delete|destroy|purge|drop|remove)$/i;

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

export interface ScannedShellScript {
  segments: string[][];
}

export function scanShellScript(command: string): ScannedShellScript | null {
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
    if (
      ch === "`" ||
      (ch === "$" && next === "(") ||
      (ch === "<" && next === "(") ||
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
        // `&>target`: only allow `/dev/null`
        i += 2;
        if (command[i] === ">") i++;
        while (
          i < command.length &&
          (command[i] === " " || command[i] === "\t")
        ) {
          i++;
        }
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
      while (i < command.length && (command[i] === " " || command[i] === "\t")) {
        i++;
      }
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

export function isSafeSegment(rawTokens: string[]): boolean {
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
    const pos = getPositionalArgs(
      args,
      new Set(["-n", "--namespace", "--kubeconfig", "--kube-context"]),
    );
    const sub = pos[0]?.toLowerCase();
    return Boolean(sub && HELM_SAFE_SUBCOMMANDS.has(sub));
  }

  if (verb === "git") {
    const pos = getPositionalArgs(
      args,
      new Set(["-C", "--git-dir", "--work-tree", "-c"]),
    );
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
        (a) =>
          a === "--delete" ||
          a === "--force" ||
          (/^-[^-]/.test(a) && /[df]/.test(a)),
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
      (a) =>
        a === "--in-place" ||
        a.startsWith("--in-place=") ||
        (/^-[^-]/.test(a) && a.includes("i")),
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
        "-fprintf",
        "-fls",
      ].includes(a),
    );
  }

  if (verb === "curl") {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (
        [
          "-d",
          "--data",
          "--data-raw",
          "--data-binary",
          "--data-urlencode",
          "-F",
          "--form",
          "-T",
          "--upload-file",
          "-o",
          "--output",
          "-O",
          "--remote-name",
        ].includes(a) ||
        a.startsWith("--data") ||
        a.startsWith("--output=")
      ) {
        return false;
      }
      if (a === "-X" || a === "--request") {
        const method = (args[i + 1] ?? "").toUpperCase();
        if (
          method &&
          method !== "GET" &&
          method !== "HEAD" &&
          method !== "OPTIONS"
        ) {
          return false;
        }
        i++;
      } else if (
        a.startsWith("-X") &&
        !["-XGET", "-XHEAD", "-XOPTIONS"].includes(a.toUpperCase())
      ) {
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
    return Boolean(
      sub && ["version", "env", "list", "vet", "test"].includes(sub),
    );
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
 * Verifies whether a Bash command is strictly read-only so `auto` mode can
 * execute inspection queries automatically without interruption, while failing
 * closed to manual approval for mutations, redirections, or unknown commands.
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
  const hasExecutableCommand = scanned.segments.some((seg) =>
    seg.some((tok) => {
      const eqIdx = tok.indexOf("=");
      return !(
        eqIdx > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tok.slice(0, eqIdx))
      );
    }),
  );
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
  "stop_task",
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

export function evaluateAutoModeRisk(
  toolName: string,
  input: Record<string, unknown>,
  mcpAnnotations?: McpToolAnnotations,
): { risky: boolean; reason?: string } {
  const lower = toolName.toLowerCase();
  const filePath = extractTargetPath(input);

  if (
    isNavisMcpTool(toolName) ||
    INTERNAL_AUTO_ALLOW_MCP_TOOLS.has(toolName) ||
    CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS.has(toolName)
  ) {
    return { risky: false };
  }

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

  if (isMcpTool(toolName)) {
    if (mcpAnnotations?.destructiveHint === true) {
      return { risky: true, reason: "检测到破坏性外部 MCP 工具调用" };
    }
    if (mcpAnnotations?.readOnlyHint === true) {
      return { risky: false };
    }
    return { risky: true, reason: "检测到外部或高权限 MCP 工具调用" };
  }

  if (lower.includes("delete")) {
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
  const lower = toolName.toLowerCase();
  const command = typeof input.command === "string" ? input.command : "";
  const filePath = extractTargetPath(input);

  const isDestructive =
    mcpAnnotations?.destructiveHint === true ||
    (command.length > 0 && DESTRUCTIVE_COMMAND_PATTERN.test(command)) ||
    DESTRUCTIVE_TOOL_NAME_PATTERN.test(lower);

  let riskLevel: ToolRiskDecision["riskLevel"] = "low";
  if (isDestructive) {
    riskLevel = "destructive";
  } else if (
    (filePath &&
      (SENSITIVE_PATH_PATTERN.test(filePath) ||
        (FILE_EDIT_AUTO_TOOLS.has(lower) &&
          (filePath.includes("..") ||
            SENSITIVE_EDIT_PATTERN.test(filePath))))) ||
    ((lower === "bash" || lower === "shell" || lower === "run_command") &&
      !isSafeReadOnlyBashCommand(command))
  ) {
    riskLevel = "high";
  } else if (
    FILE_EDIT_AUTO_TOOLS.has(lower) ||
    lower === "bash" ||
    lower === "shell" ||
    lower === "run_command" ||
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

/**
 * Engine-independent tool risk policy enforcing three-channel non-duplicated HITL:
 * 1. `mcp__navis__*` (`ops-daemon /mcp`): `needsApproval: false` (Go `ApprovalGate` is authoritative).
 * 2. `INTERNAL_AUTO_ALLOW_MCP_TOOLS` + `ask_user` / `Task` / `stop_task`: `needsApproval: false`.
 * 3. External MCP tools: `ask` always prompts; `auto` auto-allows only `readOnlyHint && !destructiveHint`; `bypass` auto-allows.
 * 4. Built-in tools: `ask` prompts for writes/edits/Bash/sensitive reads; `auto` uses `evaluateAutoModeRisk`; `bypass` auto-allows.
 * 5. `destructive` tools NEVER honor `allow_always`.
 */
export function evaluateToolRisk(
  toolName: string,
  input: Record<string, unknown>,
  ctx: ToolPolicyContext,
): ToolRiskDecision {
  const base = classifyBaseRisk(toolName, input, ctx.mcpAnnotations);

  // Channel 2: ops-daemon /mcp tools are exclusively gated by Go ApprovalGate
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

  // Channel 3 & self-gated host tools: never double-prompt on client side
  if (
    INTERNAL_AUTO_ALLOW_MCP_TOOLS.has(toolName) ||
    CLIENT_AUTO_ALLOW_ORCHESTRATION_TOOLS.has(toolName)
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

  // Destructive tools strictly refuse allow_always
  if (
    canAllowAlways(base.riskLevel) &&
    ctx.alwaysAllowedTools?.has(toolName)
  ) {
    return {
      needsApproval: false,
      riskLevel: base.riskLevel,
      kind: "can_use_tool",
      title: base.title,
      summary: base.summary,
      targetPath: base.targetPath,
    };
  }

  if (ctx.permissionMode === "auto") {
    const autoEval = evaluateAutoModeRisk(toolName, input, ctx.mcpAnnotations);
    return {
      needsApproval: autoEval.risky,
      riskLevel: base.riskLevel,
      kind: "can_use_tool",
      title: base.title,
      summary: base.summary,
      targetPath: base.targetPath,
      reason: autoEval.reason,
    };
  }

  // `ask` mode:
  // - External/non-auto-allow MCP tools ALWAYS ask
  // - Bash / Write / Edit ALWAYS ask
  // - Pure read-only workspace tools (Read / Glob / Grep) auto-allow ONLY on non-sensitive paths
  const lower = toolName.toLowerCase();
  const filePath = extractTargetPath(input);
  if (
    !isMcpTool(toolName) &&
    READ_ONLY_AUTO_TOOLS.has(lower) &&
    (!filePath || !SENSITIVE_PATH_PATTERN.test(filePath))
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

  return {
    needsApproval: true,
    riskLevel: base.riskLevel,
    kind: "can_use_tool",
    title: base.title,
    summary: base.summary,
    targetPath: base.targetPath,
    reason:
      base.riskLevel === "destructive"
        ? "破坏性操作需要人工确认（不可记住总是允许）"
        : "当前处于询问模式，需要人工确认",
  };
}

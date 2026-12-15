import type {
  SshCommandHistoryItem,
  SshQuickCommand,
} from "@navis/ipc-contract";

export interface SshCommandSubSpec {
  name: string;
  description: string;
}

export interface SshCommandSpec {
  name: string;
  description: string;
  subcommands: SshCommandSubSpec[];
  flags: string[];
}

interface SshCommandSpecsBundle {
  version: number;
  commands: SshCommandSpec[];
}

export type SshCompletionSource = "spec" | "quick_command" | "history";

export interface SshCompletionItem {
  id: string;
  label: string;
  insertText: string;
  description: string;
  source: SshCompletionSource;
  /** Decision #5 Option A: suggestions are accepted strictly via Tab (never Enter). */
  acceptKey: "Tab";
}

export interface GetSshCompletionsInput {
  line: string;
  quickCommands?: readonly SshQuickCommand[];
  history?: readonly SshCommandHistoryItem[];
  passwordPromptActive?: boolean;
  limit?: number;
}

const PASSWORD_PROMPT_RE =
  /(?:password|passphrase|enter\s+pin|verification\s+code|otp|totp|2fa|\[sudo\]|密码|口令|验证码)[^\r\n]{0,96}[:：]\s*$/i;

const DANGEROUS_COMMAND_PATTERNS: readonly RegExp[] = [
  /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+|--force\b|--recursive\b)/i,
  /\bmkfs(?:\.[a-z0-9]+)?\b/i,
  /\bdd\s+if=/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  />\s*\/dev\/(sd|nvme|vd|hd)/i,
  /\bchmod\s+-R\s+777\s+\/\s*$/i,
];

let cachedSpecsPromise: Promise<SshCommandSpec[]> | null = null;

/**
 * Dynamically imports the curated command spec bundle on first demand so Vite
 * splits `sshCommandSpecs.json` into a lazy async chunk outside the main entry.
 */
export function loadSshCommandSpecs(): Promise<SshCommandSpec[]> {
  if (!cachedSpecsPromise) {
    cachedSpecsPromise = import("./sshCommandSpecs.json").then((mod) => {
      const bundle = (mod.default ?? mod) as SshCommandSpecsBundle;
      return Array.isArray(bundle.commands) ? bundle.commands : [];
    });
  }
  return cachedSpecsPromise;
}

export function isPasswordPromptText(text: string): boolean {
  return PASSWORD_PROMPT_RE.test(text.trimEnd());
}

export function isDangerousCommandSuggestion(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  return DANGEROUS_COMMAND_PATTERNS.some((re) => re.test(trimmed));
}

function splitCommandLine(line: string): {
  tokens: string[];
  endsWithSpace: boolean;
} {
  const trimmedStart = line.trimStart();
  const endsWithSpace = /\s$/.test(line);
  const tokens = trimmedStart ? trimmedStart.trimEnd().split(/\s+/) : [];
  return { tokens, endsWithSpace };
}

/**
 * Returns ranked Tab-only completions merging lazy-loaded CLI specs, saved
 * quick commands, and OSC 633 command history while suppressing completions
 * during password/sudo/OTP prompts and filtering destructive commands (`rm -rf`, etc.).
 */
export async function getSshCompletions(
  input: GetSshCompletionsInput,
): Promise<SshCompletionItem[]> {
  if (input.passwordPromptActive) {
    return [];
  }

  const rawLine = input.line;
  const trimmed = rawLine.trim();
  if (!trimmed) {
    return [];
  }

  const limit = Math.max(1, Math.min(20, input.limit ?? 8));
  const { tokens, endsWithSpace } = splitCommandLine(rawLine);
  const specs = await loadSshCommandSpecs();

  const results: SshCompletionItem[] = [];
  const seenInsert = new Set<string>();

  const pushItem = (item: SshCompletionItem) => {
    const key = item.insertText.trim().toLowerCase();
    if (!key || seenInsert.has(key)) return;
    if (isDangerousCommandSuggestion(item.insertText)) return;
    seenInsert.add(key);
    results.push(item);
  };

  const lowerLine = trimmed.toLowerCase();
  const cmdName = tokens[0]?.toLowerCase() ?? "";

  if (tokens.length === 1 && !endsWithSpace) {
    for (const spec of specs) {
      if (spec.name.toLowerCase().startsWith(cmdName)) {
        pushItem({
          id: `spec-cmd-${spec.name}`,
          label: spec.name,
          insertText: `${spec.name} `,
          description: spec.description,
          source: "spec",
          acceptKey: "Tab",
        });
      }
    }
  } else if (cmdName) {
    const matchedSpec = specs.find((s) => s.name.toLowerCase() === cmdName);
    if (matchedSpec) {
      const currentFrag = endsWithSpace
        ? ""
        : (tokens[tokens.length - 1] ?? "").toLowerCase();
      const basePrefix = endsWithSpace
        ? `${trimmed} `
        : tokens.length > 1
          ? `${tokens.slice(0, -1).join(" ")} `
          : `${cmdName} `;

      if (tokens.length === 1 || (tokens.length === 2 && !endsWithSpace)) {
        for (const sub of matchedSpec.subcommands) {
          if (!currentFrag || sub.name.toLowerCase().startsWith(currentFrag)) {
            pushItem({
              id: `spec-sub-${matchedSpec.name}-${sub.name}`,
              label: `${matchedSpec.name} ${sub.name}`,
              insertText: `${basePrefix}${sub.name} `,
              description: sub.description,
              source: "spec",
              acceptKey: "Tab",
            });
          }
        }
      }

      for (const flag of matchedSpec.flags) {
        if (
          !currentFrag ||
          flag.toLowerCase().startsWith(currentFrag) ||
          flag.toLowerCase().includes(currentFrag)
        ) {
          pushItem({
            id: `spec-flag-${matchedSpec.name}-${flag}`,
            label: `${matchedSpec.name} ${flag}`,
            insertText: `${basePrefix}${flag}`,
            description: `${matchedSpec.name} 常用参数`,
            source: "spec",
            acceptKey: "Tab",
          });
        }
      }
    }
  }

  for (const qc of input.quickCommands ?? []) {
    const content = qc.content.trim();
    if (!content) continue;
    if (
      content.toLowerCase().startsWith(lowerLine) ||
      content.toLowerCase().includes(lowerLine) ||
      qc.name.toLowerCase().includes(lowerLine)
    ) {
      pushItem({
        id: `qc-${qc.id}`,
        label: qc.name,
        insertText: content,
        description: qc.note || content,
        source: "quick_command",
        acceptKey: "Tab",
      });
    }
  }

  const sortedHistory = [...(input.history ?? [])].sort((a, b) => {
    const aOk = a.exitCode === 0 ? 1 : 0;
    const bOk = b.exitCode === 0 ? 1 : 0;
    if (aOk !== bOk) return bOk - aOk;
    return b.executedAt.localeCompare(a.executedAt);
  });

  for (const h of sortedHistory) {
    const cmdText = h.commandText.trim();
    if (!cmdText || cmdText.toLowerCase() === lowerLine) continue;
    if (
      cmdText.toLowerCase().startsWith(lowerLine) ||
      cmdText.toLowerCase().includes(lowerLine)
    ) {
      pushItem({
        id: `hist-${h.id}`,
        label: cmdText,
        insertText: cmdText,
        description:
          h.exitCode === 0
            ? "历史命令（成功）"
            : h.exitCode !== undefined && h.exitCode !== null
              ? `历史命令（退出码 ${h.exitCode}）`
              : "历史命令",
        source: "history",
        acceptKey: "Tab",
      });
    }
  }

  return results.slice(0, limit);
}

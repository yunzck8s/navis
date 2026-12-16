import type { SubagentRole } from "@navis/ipc-contract";
import { type ToolSet, tool } from "ai";
import { z } from "zod";
import type { SessionApprovalGate } from "./approvalGate.js";
import { ExecutionAccessError } from "./executionBackend.js";
import {
  evaluateToolRisk,
  isSafeReadOnlyBashCommand,
  SENSITIVE_PATH_PATTERN,
  type ToolPolicyContext,
} from "./toolRiskPolicy.js";
import type {
  ExecutionBackend,
  SubagentRunRequest,
  SubagentRunResult,
} from "./types.js";

export interface BuiltinToolsOptions {
  backend: ExecutionBackend;
  getPolicyContext: () => ToolPolicyContext;
  approvalGate?: SessionApprovalGate;
  runSubagent?: (request: SubagentRunRequest) => Promise<SubagentRunResult>;
  stopSubagent?: (taskId: string) => { stopped: boolean; taskId: string };
  /** True for subagents: omits `Task`, `stop_task`, and `ask_user` to enforce max depth 1. */
  isSubagent?: boolean;
  /** True for `Explore` / `Plan` / `Review` roles: exposes read-only file tools + read-only Bash only. */
  readOnlyOnly?: boolean;
}

const DEFAULT_READ_LINES = 500;

function formatAccessError(err: unknown): string {
  if (err instanceof ExecutionAccessError) {
    if (err.requiresUpgradeRwd) {
      return `[${err.code}] ${err.message} (Hint: call mcp__cowork__allow_cowork_file_delete to request RWD upgrade for mount ${err.mountId ?? "target"}.)`;
    }
    return `[${err.code}] ${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

export function createBuiltinTools(opts: BuiltinToolsOptions): ToolSet {
  const { backend, getPolicyContext } = opts;

  const needsApprovalFor = (toolName: string) => {
    return (input: unknown, callOpts: { toolCallId: string }): boolean => {
      const ctx = getPolicyContext();
      if (ctx.resumingApprovedToolCallIds?.has(callOpts.toolCallId)) {
        return true;
      }
      return evaluateToolRisk(toolName, asRecord(input), ctx).needsApproval;
    };
  };

  const readTool = tool({
    description:
      "Read a text file from the session workspace or mounted directories with optional 1-based line offset and line limit.",
    inputSchema: z.object({
      file_path: z
        .string()
        .min(1)
        .describe("Workspace-relative, mounted, or /sessions/<id>/... file path"),
      offset: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("1-based starting line number"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(2000)
        .optional()
        .describe("Maximum number of lines to return (default 500)"),
    }),
    needsApproval: opts.readOnlyOnly ? false : needsApprovalFor("Read"),
    execute: async (input) => {
      if (opts.readOnlyOnly && SENSITIVE_PATH_PATTERN.test(input.file_path)) {
        throw new Error(
          `Read-only subagent rejected sensitive path read: ${input.file_path}`,
        );
      }
      try {
        const res = await backend.readFile(input.file_path);
        if (res.isBinary) {
          return `[Binary file: ${input.file_path} (${res.sizeBytes} bytes)]`;
        }
        const allLines = res.content.split(/\r?\n/);
        const startLine = Math.max(1, input.offset ?? 1);
        const maxLines = input.limit ?? DEFAULT_READ_LINES;
        const slice = allLines.slice(startLine - 1, startLine - 1 + maxLines);
        const numbered = slice
          .map((line, idx) => `${startLine + idx} | ${line}`)
          .join("\n");
        const remaining = allLines.length - (startLine - 1 + slice.length);
        const notes: string[] = [];
        if (remaining > 0) {
          notes.push(
            `[... ${remaining} more line(s); pass offset=${startLine + slice.length} to continue]`,
          );
        }
        if (res.truncated) {
          notes.push(`[File truncated at byte limit; total size ${res.sizeBytes} bytes]`);
        }
        return notes.length > 0 ? `${numbered}\n${notes.join("\n")}` : numbered;
      } catch (err) {
        throw new Error(formatAccessError(err));
      }
    },
  });

  const globTool = tool({
    description:
      "Find files matching a glob pattern (e.g. '**/*.ts', 'src/*.json') inside the workspace or a mounted directory.",
    inputSchema: z.object({
      pattern: z.string().min(1).describe("Glob pattern to match"),
      path: z
        .string()
        .optional()
        .describe("Optional directory to search within"),
      limit: z.number().int().min(1).max(1000).optional(),
    }),
    needsApproval: opts.readOnlyOnly ? false : needsApprovalFor("Glob"),
    execute: async (input, { abortSignal }) => {
      if (
        opts.readOnlyOnly &&
        input.path &&
        SENSITIVE_PATH_PATTERN.test(input.path)
      ) {
        throw new Error(
          `Read-only subagent rejected sensitive path search: ${input.path}`,
        );
      }
      try {
        const files = await backend.glob({
          pattern: input.pattern,
          cwd: input.path,
          limit: input.limit,
          signal: abortSignal,
        });
        if (files.length === 0) {
          return "No matching files found.";
        }
        return files.join("\n");
      } catch (err) {
        throw new Error(formatAccessError(err));
      }
    },
  });

  const grepTool = tool({
    description:
      "Search text files using a regular expression pattern inside the workspace or a mounted directory.",
    inputSchema: z.object({
      pattern: z.string().min(1).describe("Regular expression to search for"),
      path: z
        .string()
        .optional()
        .describe("Optional directory to search within"),
      glob: z
        .string()
        .optional()
        .describe("Optional file glob filter (e.g. '*.ts')"),
      case_insensitive: z.boolean().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    needsApproval: opts.readOnlyOnly ? false : needsApprovalFor("Grep"),
    execute: async (input, { abortSignal }) => {
      if (
        opts.readOnlyOnly &&
        input.path &&
        SENSITIVE_PATH_PATTERN.test(input.path)
      ) {
        throw new Error(
          `Read-only subagent rejected sensitive path search: ${input.path}`,
        );
      }
      try {
        const matches = await backend.grep({
          pattern: input.pattern,
          cwd: input.path,
          glob: input.glob,
          caseInsensitive: input.case_insensitive,
          limit: input.limit,
          signal: abortSignal,
        });
        if (matches.length === 0) {
          return "No matches found.";
        }
        return matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join("\n");
      } catch (err) {
        throw new Error(formatAccessError(err));
      }
    },
  });

  const bashTool = tool({
    description: opts.readOnlyOnly
      ? "Run strictly read-only inspection shell commands inside the session workspace."
      : "Run a shell command inside the session workspace (or Micro-VM when VM mode is active).",
    inputSchema: z.object({
      command: z.string().min(1).describe("Shell command to execute"),
      cwd: z
        .string()
        .optional()
        .describe("Optional working directory inside the workspace/mounts"),
      timeout_ms: z.number().int().min(1000).max(300_000).optional(),
    }),
    needsApproval: opts.readOnlyOnly ? false : needsApprovalFor("Bash"),
    execute: async (input, { abortSignal }) => {
      if (opts.readOnlyOnly && !isSafeReadOnlyBashCommand(input.command)) {
        throw new Error(
          `Read-only subagent rejected non-read-only command: ${input.command}`,
        );
      }
      try {
        const res = await backend.execBash({
          command: input.command,
          cwd: input.cwd,
          timeoutMs: input.timeout_ms,
          signal: abortSignal,
        });
        const parts: string[] = [];
        if (res.stdout) parts.push(res.stdout);
        if (res.stderr) parts.push(`[stderr]\n${res.stderr}`);
        if (res.timedOut) parts.push(`[Command timed out after ${res.durationMs}ms]`);
        if (res.truncated) parts.push("[Output truncated at byte limit]");
        if (res.exitCode !== 0) {
          parts.push(`[exitCode=${res.exitCode}]`);
        }
        return parts.join("\n").trim() || `(exitCode=${res.exitCode})`;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          throw err;
        }
        throw new Error(formatAccessError(err));
      }
    },
  });

  const tools: ToolSet = {
    Read: readTool,
    Glob: globTool,
    Grep: grepTool,
    Bash: bashTool,
  };

  if (!opts.readOnlyOnly) {
    tools.Write = tool({
      description:
        "Create or overwrite a UTF-8 text file in outputs/ or a writable mounted directory.",
      inputSchema: z.object({
        file_path: z
          .string()
          .min(1)
          .describe("Target file path inside outputs/ or a writable mount"),
        content: z.string().describe("Full UTF-8 text content to write"),
      }),
      needsApproval: needsApprovalFor("Write"),
      execute: async (input) => {
        try {
          const res = await backend.writeFile(input.file_path, input.content);
          return `Wrote ${res.bytesWritten} bytes to ${res.path}`;
        } catch (err) {
          throw new Error(formatAccessError(err));
        }
      },
    });

    tools.Edit = tool({
      description:
        "Perform an exact search-and-replace edit on an existing UTF-8 text file.",
      inputSchema: z.object({
        file_path: z.string().min(1).describe("Target file path"),
        old_string: z
          .string()
          .min(1)
          .describe("Exact substring to replace"),
        new_string: z.string().describe("Replacement substring"),
        replace_all: z
          .boolean()
          .optional()
          .describe("Replace every occurrence instead of requiring a unique match"),
      }),
      needsApproval: needsApprovalFor("Edit"),
      execute: async (input) => {
        try {
          const existing = await backend.readFile(input.file_path);
          if (existing.isBinary) {
            throw new Error(`Cannot edit binary file: ${input.file_path}`);
          }
          if (existing.truncated) {
            throw new Error(
              `File is too large to safely edit in full (${existing.sizeBytes} bytes): ${input.file_path}`,
            );
          }

          const occurrences = existing.content.split(input.old_string).length - 1;
          if (occurrences === 0) {
            throw new Error(
              `old_string was not found in ${input.file_path}`,
            );
          }
          if (occurrences > 1 && !input.replace_all) {
            throw new Error(
              `old_string matched ${occurrences} times in ${input.file_path}; provide more surrounding context or set replace_all: true`,
            );
          }

          const updated = input.replace_all
            ? existing.content.split(input.old_string).join(input.new_string)
            : existing.content.replace(input.old_string, input.new_string);

          const res = await backend.writeFile(input.file_path, updated);
          const replacedCount = input.replace_all ? occurrences : 1;
          return `Updated ${res.path} (${replacedCount} replacement${replacedCount > 1 ? "s" : ""}, ${res.bytesWritten} bytes)`;
        } catch (err) {
          throw new Error(formatAccessError(err));
        }
      },
    });
  }

  if (!opts.isSubagent) {
    if (opts.approvalGate) {
      const gate = opts.approvalGate;
      tools.ask_user = tool({
        description:
          "Ask the user a structured clarification question with optional choices and wait for their answer.",
        inputSchema: z.object({
          title: z.string().optional(),
          prompt: z.string().min(1).describe("Question to show the user"),
          options: z
            .array(
              z.object({
                label: z.string().min(1),
                value: z.string().min(1),
                description: z.string().optional(),
              }),
            )
            .optional(),
          allow_custom_text: z.boolean().optional(),
          multi_select: z.boolean().optional(),
        }),
        needsApproval: false,
        execute: async (input, { abortSignal }) => {
          const answer = await gate.requestDialog(
            {
              title: input.title,
              prompt: input.prompt,
              options: input.options,
              allowCustomText: input.allow_custom_text,
              multiSelect: input.multi_select,
            },
            abortSignal,
          );
          if (answer.cancelled) {
            return JSON.stringify({ cancelled: true, answers: [] });
          }
          const answers = [
            ...(answer.selectedValues ?? []),
            ...(answer.customText?.trim() ? [answer.customText.trim()] : []),
          ];
          return JSON.stringify({
            cancelled: false,
            selectedValues: answer.selectedValues ?? [],
            customText: answer.customText,
            answers,
          });
        },
      });
    }

    if (opts.runSubagent) {
      const runSubagent = opts.runSubagent;
      tools.Task = tool({
        description:
          "Delegate a focused subtask to a specialized subagent (Explore, Plan, Review, or General). Explore/Plan/Review are strictly read-only.",
        inputSchema: z.object({
          description: z
            .string()
            .min(1)
            .describe("Short title summarizing the subtask"),
          prompt: z
            .string()
            .min(1)
            .describe("Complete self-contained instructions for the subagent"),
          role: z
            .enum(["Explore", "Plan", "Review", "General"])
            .default("General")
            .describe("Subagent role controlling model routing and tool permissions"),
        }),
        needsApproval: false,
        execute: async (input, { toolCallId, abortSignal }) => {
          const result = await runSubagent({
            description: input.description,
            prompt: input.prompt,
            role: input.role as SubagentRole,
            parentToolCallId: toolCallId,
            signal: abortSignal,
          });
          return JSON.stringify(result);
        },
      });
    }

    if (opts.stopSubagent) {
      const stopSubagent = opts.stopSubagent;
      tools.stop_task = tool({
        description: "Cancel a currently running subagent task by its task_id.",
        inputSchema: z.object({
          task_id: z.string().min(1).describe("The subagent taskId to cancel"),
        }),
        needsApproval: false,
        execute: async (input) => {
          const res = stopSubagent(input.task_id);
          return JSON.stringify(res);
        },
      });
    }
  }

  return tools;
}

import fs from "node:fs/promises";
import path from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  createEditToolDefinition,
  createFindToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
  truncateHead,
  truncateTail,
  type ToolDefinition,
  type TruncationResult,
} from "@earendil-works/pi-coding-agent";
import type { SubagentRole } from "@navis/ipc-contract";
import { Type } from "typebox";
import {
  DEFAULT_EXEC_TIMEOUT_MS,
  formatAccessError,
  MAX_EXEC_TIMEOUT_MS,
  type NavisOperationsBundle,
} from "./executionCore.js";
import type {
  DialogAnswer,
  RequestHostDialogOptions,
} from "./hostToolBridge.js";
import {
  tagControlledTool,
  type SubagentRunRequest,
  type SubagentRunResult,
} from "./piSubagentOrchestrator.js";
import { createReadPdfToolDefinition } from "./readPdfTool.js";
import {
  approvalScope,
  controlledWebCommand,
  extractWebFetchOrigin,
  isSafeReadOnlyBashCommand,
  normalizePolicyToolName,
  parseSafeWebCommand,
  SENSITIVE_PATH_PATTERN,
  type ToolPolicyContext,
} from "./toolRiskPolicy.js";
import type { NavisControlledToolDefinition } from "./types.js";
import { kubectlSetupCommand } from "./vmKubectl.js";
import {
  fetchPublicPage,
  fetchPublicText,
  isPublicWebUrl,
  type WebFetchRedirectHop,
  type WebFetchTransportGet,
} from "./webFetch.js";

const grepParams = Type.Object({
  pattern: Type.String({ minLength: 1, description: "Regex or literal pattern to search for" }),
  path: Type.Optional(Type.String({ description: "Optional directory or file to search within" })),
  glob: Type.Optional(Type.String({ description: "Optional glob filter (e.g. '*.ts')" })),
  ignoreCase: Type.Optional(Type.Boolean({ description: "Case-insensitive search" })),
  literal: Type.Optional(Type.Boolean({ description: "Treat pattern as a literal string" })),
  context: Type.Optional(Type.Number({ minimum: 0, maximum: 20, description: "Context lines before and after each match" })),
  limit: Type.Optional(Type.Number({ minimum: 1, maximum: 500, description: "Maximum number of matches" })),
});

const navisBashParams = Type.Object({
  command: Type.String({ minLength: 1, description: "Shell command to execute" }),
  cwd: Type.Optional(Type.String({ description: "Optional working directory inside workspace or authorized mounts" })),
  timeout: Type.Optional(Type.Number({ minimum: 1, maximum: 300, description: "Timeout in seconds (up to 300s)" })),
  timeout_ms: Type.Optional(Type.Number({ minimum: 1000, maximum: 300_000, description: "Optional timeout in milliseconds (legacy alias)" })),
  run_in_background: Type.Optional(
    Type.Boolean({
      description:
        "Run long-running command in the background (returns task ID, up to 4 concurrent tasks per session).",
    }),
  ),
});

const webFetchParams = Type.Object(
  {
    url: Type.String({
      minLength: 1,
      maxLength: 8192,
      description: "Public HTTP or HTTPS URL on default port (80/443), without credentials",
    }),
  },
  { additionalProperties: false },
);

const askUserParams = Type.Object({
  title: Type.Optional(Type.String()),
  prompt: Type.String({ minLength: 1, description: "Question to present to the user" }),
  options: Type.Optional(
    Type.Array(
      Type.Object({
        label: Type.String({ minLength: 1 }),
        value: Type.String({ minLength: 1 }),
        description: Type.Optional(Type.String()),
      }),
    ),
  ),
  allow_custom_text: Type.Optional(Type.Boolean()),
  multi_select: Type.Optional(Type.Boolean()),
});

const taskParams = Type.Object({
  description: Type.String({ minLength: 1, description: "Short title summarizing the subtask" }),
  prompt: Type.String({ minLength: 1, description: "Complete self-contained instructions for the subagent" }),
  role: Type.Optional(
    Type.Union([
      Type.Literal("Explore"),
      Type.Literal("Plan"),
      Type.Literal("Review"),
      Type.Literal("General"),
    ]),
  ),
});

const stopTaskParams = Type.Object({
  task_id: Type.String({ minLength: 1, description: "Running subagent or background task ID to cancel" }),
});

async function saveNewDownload(root: string, output: string, bytes: Buffer): Promise<void> {
  const temporary = output.startsWith("/tmp/");
  const directory = temporary ? "/tmp" : path.join(root, "outputs");
  if (!temporary) {
    await fs.mkdir(directory, { recursive: true });
    if ((await fs.lstat(directory)).isSymbolicLink()) {
      throw new Error("产出物目录不能是符号链接");
    }
  }
  const target = path.join(directory, path.basename(output));
  try {
    await fs.writeFile(target, bytes, { flag: "wx", mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("目标已存在，未覆盖。请选择新文件名。");
    }
    throw err;
  }
}

function wrapVmPathPrepareArguments<T extends ToolDefinition<any, any, any>>(
  def: T,
  operations: NavisOperationsBundle,
  readOnlySession: boolean,
): T {
  const prevPrepare = def.prepareArguments;
  const wrapped: T = {
    ...def,
    prepareArguments: (rawArgs: unknown) => {
      const prepared = prevPrepare ? prevPrepare(rawArgs) : (rawArgs as Record<string, unknown>);
      const obj = (prepared ?? {}) as Record<string, unknown>;
      const rawPath =
        typeof obj.path === "string"
          ? obj.path
          : typeof obj.file_path === "string"
            ? obj.file_path
            : undefined;
      if (rawPath !== undefined) {
        if (operations.mode === "vm") {
          operations.validateRawInputPath(rawPath);
        }
        if (readOnlySession && SENSITIVE_PATH_PATTERN.test(rawPath)) {
          throw new Error(`只读会话禁止访问敏感路径：${rawPath}`);
        }
      }
      return prepared;
    },
  };
  return wrapped;
}

export interface CreateNavisTier1ToolsOptions {
  operations: NavisOperationsBundle;
  /** Physical write-tool removal & strict read-only bash enforcement (Cron & read-only subagents). */
  readOnlySession?: boolean;
  /** True for subagents: physically omits `ask_user`, `task`, `stop_task` (depth cap = 1). */
  isSubagent?: boolean;
  getPolicyContext?: () => ToolPolicyContext;
  startBackground?: (opts: {
    command: string;
    cwd?: string;
    timeoutMs?: number;
  }) => string;
  stopBackground?: (taskId: string) => boolean;
  requestDialog?: (
    opts: RequestHostDialogOptions,
    signal?: AbortSignal,
  ) => Promise<DialogAnswer>;
  runSubagent?: (request: SubagentRunRequest) => Promise<SubagentRunResult>;
  stopSubagent?: (taskId: string) => { stopped: boolean; taskId: string };
  /**
   * R05: Per-hop redirect authorization hook for `webfetch` and controlled web commands.
   * When omitted, cross-origin redirects are rejected fail-closed in `ask`/`readOnlySession`
   * unless already in `alwaysAllowedTools` (or `permissionMode === "bypass" | "auto"`).
   */
  authorizeWebRedirectHop?: (
    hop: WebFetchRedirectHop,
    toolCallId: string,
    signal?: AbortSignal,
  ) => Promise<void>;
  /** Injectable HTTP transport for deterministic `webfetch` tests. */
  webFetchTransportGet?: WebFetchTransportGet;
  /** Optional PDF rasterizer for `read_pdf(mode="pages")`. */
  renderPdfPages?: (params: {
    pdfPath: string;
    buffer: Buffer;
    pageNumbers: number[];
    signal?: AbortSignal;
  }) => Promise<ImageContent[]>;
}

/**
 * Assembles ALL Tier-1 Navis tools over Pi 1.10.0 `ToolDefinition`s:
 * `read`, `write`, `edit`, `ls`, `find`, custom `grep` (overriding host `rg` in ALL modes),
 * custom `bash` (`cwd` / `run_in_background` / `controlledWebCommand` / `navis-ensure-kubectl`),
 * `webfetch` (R05 default ports 80/443 + per-hop `authorizeRedirectHop`), `read_pdf`,
 * `ask_user`, `task`, `stop_task`.
 *
 * When `readOnlySession === true`, physically removes `write`, `edit`, `ask_user`, `task`, `stop_task`!
 */
export function createNavisTier1Tools(
  opts: CreateNavisTier1ToolsOptions,
): NavisControlledToolDefinition[] {
  const { operations } = opts;
  const readOnlySession = Boolean(opts.readOnlySession);
  const isSubagent = Boolean(opts.isSubagent);
  const cwd = operations.rootDir;
  const origin = operations.mode;

  const tools: NavisControlledToolDefinition[] = [];

  // 1. read
  const readDef = wrapVmPathPrepareArguments(
    createReadToolDefinition(cwd, {
      operations: operations.readOps,
    }),
    operations,
    readOnlySession,
  );
  tools.push(tagControlledTool(readDef as ToolDefinition, origin));

  // 2 & 3. write / edit — PHYSICALLY REMOVED when readOnlySession === true!
  if (!readOnlySession) {
    const writeDef = wrapVmPathPrepareArguments(
      createWriteToolDefinition(cwd, {
        operations: operations.writeOps,
      }),
      operations,
      false,
    );
    tools.push(tagControlledTool(writeDef as ToolDefinition, origin));

    const editDef = wrapVmPathPrepareArguments(
      createEditToolDefinition(cwd, {
        operations: operations.editOps,
      }),
      operations,
      false,
    );
    tools.push(tagControlledTool(editDef as ToolDefinition, origin));
  }

  // 4. ls
  const lsDef = wrapVmPathPrepareArguments(
    createLsToolDefinition(cwd, {
      operations: operations.lsOps,
    }),
    operations,
    readOnlySession,
  );
  tools.push(tagControlledTool(lsDef as ToolDefinition, origin));

  // 5. find
  const findDef = wrapVmPathPrepareArguments(
    createFindToolDefinition(cwd, {
      operations: operations.findOps,
    }),
    operations,
    readOnlySession,
  );
  tools.push(tagControlledTool(findDef as ToolDefinition, origin));

  // 6. grep — ALWAYS custom execute() overriding Pi's host `rg` in BOTH Local and VM modes!
  const grepDef = defineTool({
    name: "grep",
    label: "Grep",
    description:
      "Search file contents using regex or literal matching inside the workspace or authorized mounts (respects hideGlobs and sandbox boundaries).",
    promptSnippet: "Search file contents for patterns",
    parameters: grepParams,
    annotations: { readOnlyHint: true },
    prepareArguments: (rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      if (typeof args.path === "string") {
        if (operations.mode === "vm") {
          operations.validateRawInputPath(args.path);
        }
        if (readOnlySession && SENSITIVE_PATH_PATTERN.test(args.path)) {
          throw new Error(`只读会话禁止搜索敏感路径：${args.path}`);
        }
      }
      return args as {
        pattern: string;
        path?: string;
        glob?: string;
        ignoreCase?: boolean;
        literal?: boolean;
        context?: number;
        limit?: number;
      };
    },
    execute: async (_toolCallId, params, signal) => {
      try {
        const res = await operations.grep({
          pattern: params.pattern,
          path: params.path,
          glob: params.glob,
          ignoreCase: params.ignoreCase,
          literal: params.literal,
          context: params.context,
          limit: params.limit,
          signal,
        });
        if (res.matches.length === 0) {
          return {
            content: [{ type: "text", text: "No matches found." }],
            details: {
              truncation: undefined as TruncationResult | undefined,
              matchLimitReached: false,
            },
          };
        }
        const formatted = res.matches
          .map((m) =>
            m.isContext
              ? `${m.path}-${m.line}- ${m.text}`
              : `${m.path}:${m.line}: ${m.text}`,
          )
          .join("\n");
        const truncated = truncateHead(formatted);
        const suffix = res.matchLimitReached
          ? `\n[Match limit reached (${params.limit ?? 200}); narrow path or pattern.]`
          : truncated.truncated
            ? `\n[Output truncated (${truncated.outputLines}/${truncated.totalLines} lines)]`
            : "";
        return {
          content: [{ type: "text", text: truncated.content + suffix }],
          details: {
            truncation: truncated,
            matchLimitReached: res.matchLimitReached,
          },
        };
      } catch (err) {
        throw new Error(formatAccessError(err));
      }
    },
  });
  tools.push(tagControlledTool(grepDef as ToolDefinition, origin));

  const resolveRedirectAuthorizer = (
    toolCallId: string,
    signal?: AbortSignal,
  ) => {
    return async (hop: WebFetchRedirectHop): Promise<void> => {
      if (opts.authorizeWebRedirectHop) {
        await opts.authorizeWebRedirectHop(hop, toolCallId, signal);
        return;
      }
      const policyCtx = opts.getPolicyContext?.();
      const targetScope = approvalScope("webfetch", { url: hop.toUrl.href });
      if (policyCtx?.alwaysAllowedTools?.has(targetScope)) {
        return;
      }
      if (
        !readOnlySession &&
        (policyCtx?.permissionMode === "bypass" ||
          policyCtx?.permissionMode === "auto")
      ) {
        return;
      }
      throw new Error(
        `跨源重定向未获授权，已拦截（${hop.fromUrl.origin} -> ${hop.toUrl.origin}）`,
      );
    };
  };

  // 7. bash — Custom Navis Bash with cwd, run_in_background, controlledWebCommand, navis-ensure-kubectl & streaming chunks
  const bashDef = defineTool({
    name: "bash",
    label: "Bash",
    description: readOnlySession
      ? "Run strictly read-only inspection shell commands inside the session workspace."
      : operations.mode === "vm"
        ? "Run a command in the Micro-VM. Prefer Kubernetes MCP for cluster access. If kubectl is needed, check kubectl version --client first. If missing, run exactly navis-ensure-kubectl vX.Y.Z with a compatible release to install a SHA-256 verified client. Never copy host credentials."
        : "Run a command on the local host inside the workspace or authorized mounts. Prefer Kubernetes MCP for cluster access.",
    promptSnippet: "Execute shell commands inside the authorized workspace",
    parameters: navisBashParams,
    prepareArguments: (rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      if (operations.mode === "vm" && typeof args.cwd === "string") {
        operations.validateRawInputPath(args.cwd);
      }
      return args as {
        command: string;
        cwd?: string;
        timeout?: number;
        timeout_ms?: number;
        run_in_background?: boolean;
      };
    },
    execute: async (toolCallId, params, signal, onUpdate) => {
      const trimmedCmd = params.command.trim();

      if (/^navis-ensure-kubectl\b/.test(trimmedCmd)) {
        if (operations.mode !== "vm" || readOnlySession) {
          throw new Error("kubectl setup requires a writable Micro-VM session");
        }
        if (!kubectlSetupCommand.test(trimmedCmd)) {
          throw new Error(
            "Expected a standalone navis-ensure-kubectl vX.Y.Z command",
          );
        }
      }

      if (readOnlySession && !isSafeReadOnlyBashCommand(params.command)) {
        throw new Error(
          `只读会话拒绝非只读命令：${params.command}`,
        );
      }

      try {
        const policyCtx = opts.getPolicyContext?.();
        const web = controlledWebCommand(params as Record<string, unknown>, {
          executionMode: operations.mode,
          controlledDownloads: policyCtx?.controlledDownloads,
        });
        if (web) {
          if (readOnlySession && web.output) {
            throw new Error("只读会话禁止通过网络命令下载文件");
          }
          const reqTimeoutMs = Math.min(
            web.timeoutMs ?? 20_000,
            params.timeout !== undefined
              ? params.timeout * 1000
              : (params.timeout_ms ?? 20_000),
          );
          const timeoutSignal = AbortSignal.timeout(reqTimeoutMs);
          const combinedSignal = signal
            ? AbortSignal.any([timeoutSignal, signal])
            : timeoutSignal;
          const page = await fetchPublicText(web.url, {
            signal: combinedSignal,
            followRedirects: web.followRedirects,
            authorizeRedirectHop: resolveRedirectAuthorizer(
              toolCallId,
              combinedSignal,
            ),
            transportGet: opts.webFetchTransportGet,
          });
          combinedSignal.throwIfAborted();
          if (!web.output) {
            const text =
              page.text.length > 30_000
                ? `${page.text.slice(0, 30_000)}\n[已截断]`
                : page.text;
            return {
              content: [{ type: "text", text }],
              details: { controlledWeb: true, status: page.status, url: page.url },
            };
          }
          await saveNewDownload(operations.rootDir, web.output, page.bytes);
          return {
            content: [
              {
                type: "text",
                text: `HTTP ${page.status} · ${page.bytes.length} bytes · ${web.output}`,
              },
            ],
            details: { controlledWeb: true, output: web.output, status: page.status },
          };
        }

        if (readOnlySession && parseSafeWebCommand(params.command)) {
          throw new Error("请使用 webfetch 读取公开网页");
        }

        const timeoutMs = Math.min(
          Math.max(
            1000,
            params.timeout !== undefined
              ? Math.round(params.timeout * 1000)
              : (params.timeout_ms ?? DEFAULT_EXEC_TIMEOUT_MS),
          ),
          MAX_EXEC_TIMEOUT_MS,
        );

        if (params.run_in_background) {
          signal?.throwIfAborted();
          if (
            !opts.startBackground ||
            isSubagent ||
            readOnlySession ||
            kubectlSetupCommand.test(trimmedCmd)
          ) {
            throw new Error(
              "Background execution is unavailable for this command",
            );
          }
          const taskId = opts.startBackground({
            command: params.command,
            cwd: params.cwd,
            timeoutMs,
          });
          return {
            content: [
              {
                type: "text",
                text: `Background task submitted: ${taskId}. Check the task panel for output and completion.`,
              },
            ],
            details: { backgroundTaskId: taskId },
          };
        }

        const chunks: string[] = [];
        let totalBytes = 0;
        const maxBufferBytes = 512 * 1024;

        const effectiveCwd = params.cwd || operations.rootDir;
        const result = await operations.bashOps.exec(params.command, effectiveCwd, {
          signal,
          timeout: Math.ceil(timeoutMs / 1000),
          onData: (data: Buffer) => {
            const text = data.toString("utf8");
            if (!text) return;
            if (totalBytes < maxBufferBytes) {
              chunks.push(text);
              totalBytes += data.byteLength;
            }
            onUpdate?.({
              content: [{ type: "text", text }],
              details: { stream: "stdout", chunk: text },
            });
          },
        });

        const combined = chunks.join("");
        const tailed = truncateTail(combined);
        const exitCode = result.exitCode ?? -1;
        const suffixParts: string[] = [];
        if (tailed.truncated) {
          suffixParts.push(
            `[Output truncated: showing last ${tailed.outputLines} of ${tailed.totalLines} lines]`,
          );
        }
        if (exitCode !== 0) {
          suffixParts.push(`[exitCode=${exitCode}]`);
        }
        const finalText =
          [tailed.content, ...suffixParts].filter(Boolean).join("\n").trim() ||
          `(exitCode=${exitCode})`;

        if (exitCode !== 0) {
          throw new Error(finalText);
        }
        return {
          content: [{ type: "text", text: finalText }],
          details: { exitCode, truncation: tailed },
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          throw err;
        }
        throw new Error(formatAccessError(err));
      }
    },
  });
  tools.push(tagControlledTool(bashDef as ToolDefinition, origin));

  // 8. webfetch — R05 default ports 80/443 + per-hop authorizeRedirectHop
  const webFetchDef = defineTool({
    name: "webfetch",
    label: "WebFetch",
    description:
      "Read a public HTTP(S) page or text API using a credential-free GET on default ports (80/443). Cross-origin redirects require explicit origin authorization.",
    promptSnippet: "Fetch public HTTP(S) text/HTML pages without credentials",
    parameters: webFetchParams,
    annotations: { readOnlyHint: true, openWorldHint: true },
    execute: async (toolCallId, params, signal) => {
      const page = await fetchPublicPage(params.url, {
        signal,
        followRedirects: true,
        authorizeRedirectHop: resolveRedirectAuthorizer(toolCallId, signal),
        transportGet: opts.webFetchTransportGet,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ...page, untrusted: true }),
          },
        ],
        details: { url: page.url, status: page.status, truncated: page.truncated },
      };
    },
  });
  tools.push(tagControlledTool(webFetchDef as ToolDefinition, "navis-host"));

  // 9. read_pdf — Pure JS pdfjs-dist metadata/text/pages with real-time page progress
  tools.push(
    createReadPdfToolDefinition({
      operations,
      readOnlySession,
      renderPdfPages: opts.renderPdfPages,
    }),
  );

  // 10. Host orchestration tools — PHYSICALLY OMITTED in readOnlySession & subagents!
  if (!readOnlySession && !isSubagent) {
    if (opts.requestDialog) {
      const requestDialog = opts.requestDialog;
      const askUserDef = defineTool({
        name: "ask_user",
        label: "Ask User",
        description:
          "Ask the user a structured clarification question with optional choices and wait for their answer.",
        promptSnippet: "Ask the user a structured question and wait for confirmation",
        parameters: askUserParams,
        execute: async (_toolCallId, params, signal) => {
          const answer = await requestDialog(
            {
              title: params.title,
              prompt: params.prompt,
              options: params.options,
              allowCustomText: params.allow_custom_text,
              multiSelect: params.multi_select,
            },
            signal,
          );
          if (answer.cancelled) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ cancelled: true, answers: [] }),
                },
              ],
              details: { cancelled: true, answers: [] as string[] },
            };
          }
          const answers = [
            ...(answer.selectedValues ?? []),
            ...(answer.customText?.trim() ? [answer.customText.trim()] : []),
          ];
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  cancelled: false,
                  selectedValues: answer.selectedValues ?? [],
                  customText: answer.customText,
                  answers,
                }),
              },
            ],
            details: { cancelled: false, answers },
          };
        },
      });
      tools.push(tagControlledTool(askUserDef as ToolDefinition, "navis-host"));
    }

    if (opts.runSubagent) {
      const runSubagent = opts.runSubagent;
      const taskDef = defineTool({
        name: "task",
        label: "Subagent Task",
        description:
          "Delegate a focused subtask to a specialized subagent (Explore, Plan, Review, or General). Explore/Plan/Review are strictly read-only.",
        promptSnippet: "Delegate a focused subtask to a role-specialized subagent",
        parameters: taskParams,
        execute: async (toolCallId, params, signal) => {
          const role = (params.role ?? "General") as SubagentRole;
          const result = await runSubagent({
            description: params.description,
            prompt: params.prompt,
            role,
            parentToolCallId: toolCallId,
            signal,
          });
          return {
            content: [{ type: "text", text: JSON.stringify(result) }],
            details: result,
          };
        },
      });
      tools.push(tagControlledTool(taskDef as ToolDefinition, "navis-host"));
    }

    if (opts.stopSubagent || opts.stopBackground) {
      const stopTaskDef = defineTool({
        name: "stop_task",
        label: "Stop Task",
        description:
          "Cancel a currently running subagent or background shell task by its task_id.",
        promptSnippet: "Cancel a running subagent or background task",
        parameters: stopTaskParams,
        execute: async (_toolCallId, params) => {
          const bgStopped = opts.stopBackground?.(params.task_id) ?? false;
          const subRes = opts.stopSubagent?.(params.task_id) ?? {
            stopped: false,
            taskId: params.task_id,
          };
          const out = {
            stopped: bgStopped || subRes.stopped,
            taskId: params.task_id,
          };
          return {
            content: [{ type: "text", text: JSON.stringify(out) }],
            details: out,
          };
        },
      });
      tools.push(tagControlledTool(stopTaskDef as ToolDefinition, "navis-host"));
    }
  }

  return tools;
}

/* -------------------------------------------------------------------------- */
/*  R06 Channel B `edit_and_approve` Schema & Policy Bounds Validators        */
/* -------------------------------------------------------------------------- */

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function validateNavisToolInputSchema(
  toolName: string,
  candidate: unknown,
  registeredTools?: ReadonlyMap<string, ToolDefinition>,
):
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; errors: string[] } {
  if (!isPlainRecord(candidate)) {
    return { ok: false, errors: ["参数必须为 JSON 对象"] };
  }
  const canonical = normalizePolicyToolName(toolName);
  const errors: string[] = [];

  if (canonical === "bash") {
    if (typeof candidate.command !== "string" || !candidate.command.trim()) {
      errors.push("bash.command 必须为非空字符串");
    }
    if (candidate.cwd !== undefined && typeof candidate.cwd !== "string") {
      errors.push("bash.cwd 必须为字符串");
    }
    if (
      candidate.timeout !== undefined &&
      (typeof candidate.timeout !== "number" ||
        !Number.isFinite(candidate.timeout) ||
        candidate.timeout < 1 ||
        candidate.timeout > 300)
    ) {
      errors.push("bash.timeout 必须为 1..300 的有效秒数");
    }
    if (
      candidate.timeout_ms !== undefined &&
      (typeof candidate.timeout_ms !== "number" ||
        !Number.isFinite(candidate.timeout_ms) ||
        candidate.timeout_ms < 1000 ||
        candidate.timeout_ms > 300_000)
    ) {
      errors.push("bash.timeout_ms 必须为 1000..300000 的有效毫秒数");
    }
    if (
      candidate.run_in_background !== undefined &&
      typeof candidate.run_in_background !== "boolean"
    ) {
      errors.push("bash.run_in_background 必须为布尔值");
    }
  } else if (canonical === "write") {
    if (typeof candidate.path !== "string" || !candidate.path.trim()) {
      errors.push("write.path 必须为非空字符串");
    }
    if (typeof candidate.content !== "string") {
      errors.push("write.content 必须为字符串");
    }
  } else if (canonical === "edit") {
    if (typeof candidate.path !== "string" || !candidate.path.trim()) {
      errors.push("edit.path 必须为非空字符串");
    }
    if (!Array.isArray(candidate.edits) || candidate.edits.length === 0) {
      errors.push("edit.edits 必须为非空替换数组");
    } else {
      for (let i = 0; i < candidate.edits.length; i++) {
        const item = candidate.edits[i];
        if (
          !isPlainRecord(item) ||
          typeof item.oldText !== "string" ||
          typeof item.newText !== "string"
        ) {
          errors.push(`edit.edits[${i}] 必须包含字符串 oldText 与 newText`);
        }
      }
    }
  } else if (canonical === "webfetch") {
    if (typeof candidate.url !== "string" || !candidate.url.trim()) {
      errors.push("webfetch.url 必须为非空字符串");
    }
    for (const k of Object.keys(candidate)) {
      if (k !== "url") {
        errors.push(`webfetch 不允许额外字段 "${k}"`);
      }
    }
  } else if (canonical === "read" || canonical === "read_pdf") {
    if (typeof candidate.path !== "string" || !candidate.path.trim()) {
      errors.push(`${canonical}.path 必须为非空字符串`);
    }
  } else if (registeredTools) {
    const def = registeredTools.get(toolName);
    const schema = def?.parameters as
      | { required?: unknown; properties?: Record<string, unknown> }
      | undefined;
    if (schema && Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && candidate[reqKey] === undefined) {
          errors.push(`缺少必填参数 "${reqKey}"`);
        }
      }
    }
  }

  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, value: structuredClone(candidate) };
}

export function validateNavisToolPolicyBounds(
  operations: NavisOperationsBundle,
  toolName: string,
  candidate: Record<string, unknown>,
): { ok: true } | { ok: false; reason: string } {
  const canonical = normalizePolicyToolName(toolName);

  if (canonical === "webfetch") {
    const url = typeof candidate.url === "string" ? candidate.url : "";
    if (!isPublicWebUrl(url) || !extractWebFetchOrigin(url)) {
      return {
        ok: false,
        reason: "仅允许不含凭据、默认端口 (80/443) 的公开 HTTP(S) URL",
      };
    }
    return { ok: true };
  }

  const rawPath =
    typeof candidate.path === "string"
      ? candidate.path
      : typeof candidate.file_path === "string"
        ? candidate.file_path
        : typeof candidate.cwd === "string"
          ? candidate.cwd
          : undefined;

  if (rawPath !== undefined) {
    try {
      operations.validateRawInputPath(rawPath);
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { ok: true };
}

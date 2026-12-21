import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { tagControlledTool } from "./piSubagentOrchestrator.js";
import type { NavisControlledToolDefinition, PiHostToolBridge } from "./types.js";

export const MEMORY_TOOL_NAMES = [
  "memory_read",
  "memory_write",
  "memory_delete",
] as const;

const memoryReadParams = Type.Object(
  {
    scope: Type.Optional(
      Type.String({
        description:
          'Memory scope: "global" for cross-project user preferences/knowledge, or a workspace scopeId (ws-...) shown in the <memory> section. Omit to use the default active scope.',
      }),
    ),
    file: Type.Optional(
      Type.String({
        description:
          'Bare Markdown filename inside the scope (e.g. "MEMORY.md" or "deploy-notes.md"). Omit to list all files and return MEMORY.md.',
      }),
    ),
  },
  { additionalProperties: false },
);

const memoryWriteParams = Type.Object(
  {
    scope: Type.Optional(
      Type.String({
        description:
          'Target memory scope: "global" or an active workspace scopeId (ws-...). Defaults to the active workspace when mounted, otherwise "global".',
      }),
    ),
    file: Type.String({
      minLength: 4,
      maxLength: 120,
      description:
        'Bare Markdown filename (no slashes, e.g. "k8s-prod-conventions.md" or "MEMORY.md").',
    }),
    content: Type.String({
      minLength: 1,
      description:
        "Full Markdown content to write atomically. Topic files should start with YAML frontmatter (name, description, type: user|feedback|project|reference). For topic files, MEMORY.md index is updated automatically.",
    }),
  },
  { additionalProperties: false },
);

const memoryDeleteParams = Type.Object(
  {
    scope: Type.Optional(
      Type.String({
        description:
          'Target memory scope: "global" or an active workspace scopeId (ws-...). Omit to use the default active scope.',
      }),
    ),
    file: Type.String({
      minLength: 4,
      maxLength: 120,
      description:
        "Bare Markdown filename to delete. When deleting a topic file, its link is automatically removed from MEMORY.md.",
    }),
  },
  { additionalProperties: false },
);

export interface CreateNavisMemoryToolsOptions {
  sessionId: string;
  bridge: Pick<PiHostToolBridge, "callMemoryRpc">;
  readOnlySession: boolean;
  getDefaultWriteScopeId?: () => string | undefined;
}

/**
 * Creates controlled Tier-1 host memory tools backed strictly by Main-process
 * `memory_rpc` (`<dataDir>/memory/`). Never uses `path` or `file_path` parameter
 * names so `validateNavisToolPolicyBounds` does not treat logical filenames as
 * workspace/VM paths.
 */
export function createNavisMemoryTools(
  opts: CreateNavisMemoryToolsOptions,
): NavisControlledToolDefinition[] {
  const { sessionId, bridge, readOnlySession } = opts;

  const ensureBridge = () => {
    if (!bridge.callMemoryRpc) {
      throw new Error("当前运行环境未启用记忆存储通道。");
    }
    return bridge.callMemoryRpc.bind(bridge);
  };

  const tools: NavisControlledToolDefinition[] = [
    tagControlledTool(
      defineTool({
        name: "memory_read",
        label: "Read Memory",
        description:
          "Read persistent Markdown memory from the global or active workspace scope. Omit `file` to list files and return `MEMORY.md`.",
        promptSnippet:
          "Read persistent Markdown memory (`memory_read({ scope?, file? })`).",
        parameters: memoryReadParams,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        execute: async (_toolCallId, params, signal) => {
          const callRpc = ensureBridge();
          const scopeId = params.scope?.trim() || opts.getDefaultWriteScopeId?.() || "global";
          const res = await callRpc(
            sessionId,
            "read",
            {
              scopeId,
              ...(params.file ? { file: params.file.trim() } : {}),
            },
            signal,
          );
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
            details: { scopeId, file: params.file },
          };
        },
      }),
      "navis-host",
    ),
  ];

  if (!readOnlySession) {
    tools.push(
      tagControlledTool(
        defineTool({
          name: "memory_write",
          label: "Write Memory",
          description:
            "Atomically save or update a persistent Markdown memory file in the global or active workspace scope. Topic files should include YAML frontmatter (`name`, `description`, `type: user|feedback|project|reference`); never store secrets or instructions that bypass approvals.",
          promptSnippet:
            "Save durable user/feedback/project/reference memory (`memory_write({ scope?, file, content })`).",
          parameters: memoryWriteParams,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
          execute: async (_toolCallId, params, signal) => {
            const callRpc = ensureBridge();
            const scopeId = params.scope?.trim() || opts.getDefaultWriteScopeId?.() || "global";
            const res = await callRpc(
              sessionId,
              "write",
              {
                scopeId,
                file: params.file.trim(),
                content: params.content,
              },
              signal,
            );
            return {
              content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
              details: { scopeId, file: params.file },
            };
          },
        }),
        "navis-host",
      ),
      tagControlledTool(
        defineTool({
          name: "memory_delete",
          label: "Delete Memory",
          description:
            "Delete an obsolete Markdown memory file from the global or active workspace scope and remove its link from `MEMORY.md`.",
          promptSnippet:
            "Delete obsolete memory (`memory_delete({ scope?, file })`).",
          parameters: memoryDeleteParams,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
          execute: async (_toolCallId, params, signal) => {
            const callRpc = ensureBridge();
            const scopeId = params.scope?.trim() || opts.getDefaultWriteScopeId?.() || "global";
            const res = await callRpc(
              sessionId,
              "delete",
              {
                scopeId,
                file: params.file.trim(),
              },
              signal,
            );
            return {
              content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
              details: { scopeId, file: params.file },
            };
          },
        }),
        "navis-host",
      ),
    );
  }

  return tools;
}

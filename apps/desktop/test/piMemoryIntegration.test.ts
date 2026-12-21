import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createScopedLeaseModelManager } from "../src/workers/pi/piModelBridge.js";
import {
  fauxAssistantMessage,
  fauxProvider,
  getCurrentSystemMessage,
  getSystemMessageText,
} from "@earendil-works/pi-ai";
import type { MemoryPromptSnapshot } from "@navis/ipc-contract";
import { createNavisMemoryExtension } from "../src/workers/pi/navisMemoryExtension.js";
import { createNavisMemoryTools } from "../src/workers/pi/memoryTools.js";
import {
  createApprovalExtensionHandle,
  createNavisApprovalExtension,
} from "../src/workers/pi/navisApprovalExtension.js";
import {
  runBackgroundMemoryExtraction,
  runMemoryConsolidation,
  shouldTriggerPostTurnExtraction,
} from "../src/workers/pi/memoryExtractor.js";

describe("Pi memory extension, tools, approval policy, and extractor", () => {
  it("hot-updates <memory>, customPrompt, and AGENTS.md contextFiles on before_agent_start without session.reload()", async () => {
    let basePrompt = "BASE PROMPT V1";
    let agentsContent = "RULE V1";
    let memoryEnabled = true;
    const snapshot: MemoryPromptSnapshot = {
      enabled: true,
      scopes: [
        {
          scopeId: "global",
          kind: "global",
          label: "全局记忆",
          indexContent: "- [Pref](pref.md) — reply in Chinese",
          indexBytes: 36,
          indexLines: 1,
          truncated: false,
          topics: [],
        },
      ],
    };

    const capturedSystems: string[] = [];
    const faux = fauxProvider({
      provider: "faux-mem",
      api: "faux-mem-api",
      models: [{ id: "faux-mem-1", name: "FauxMem", contextWindow: 128_000, maxTokens: 4096 }],
    });
    faux.setResponses([
      (context) => {
        const sysMsg = getCurrentSystemMessage(context.messages);
        capturedSystems.push(sysMsg ? getSystemMessageText(sysMsg) : "");
        return fauxAssistantMessage("ok1");
      },
      (context) => {
        const sysMsg = getCurrentSystemMessage(context.messages);
        capturedSystems.push(sysMsg ? getSystemMessageText(sysMsg) : "");
        return fauxAssistantMessage("ok2");
      },
    ]);

    const memoryExt = createNavisMemoryExtension({
      isMemoryEnabled: () => memoryEnabled,
      refreshMemorySnapshot: async () => snapshot,
      getEffectiveSystemPrompt: () => basePrompt,
      getLoadedAgentsFiles: () => [{ path: "/repo/AGENTS.md", content: agentsContent }],
      getLoadedSkills: () => [],
    });

    const tempAgentDir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-pi-mem-"));
    const resourceLoader = new DefaultResourceLoader({
      cwd: tempAgentDir,
      agentDir: tempAgentDir,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      systemPrompt: basePrompt,
      extensionFactories: [memoryExt],
    });
    await resourceLoader.reload();

    const manager = await createScopedLeaseModelManager("faux-mem-scope");
    const rt = manager.getRuntime();
    rt.registerNativeProvider(faux.provider);
    await rt.setRuntimeApiKey("faux-mem", "test-lease");
    const model = rt.getPhysicalModel("faux-mem", "faux-mem-1")!;

    const { session } = await createAgentSession({
      cwd: tempAgentDir,
      agentDir: tempAgentDir,
      modelRuntime: rt,
      model,
      noTools: "builtin",
      customTools: [],
      resourceLoader,
      sessionManager: SessionManager.inMemory(),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    try {
      await session.prompt("turn 1");
      expect(capturedSystems[0]).toContain("BASE PROMPT V1");
      expect(capturedSystems[0]).toContain("RULE V1");
      expect(capturedSystems[0]).toContain("<memory>");
      expect(capturedSystems[0]).toContain("reply in Chinese");

      // Mutate mid-session WITHOUT calling session.reload()
      basePrompt = "BASE PROMPT V2";
      agentsContent = "RULE V2";
      memoryEnabled = false;

      await session.prompt("turn 2");
      expect(capturedSystems[1]).toContain("BASE PROMPT V2");
      expect(capturedSystems[1]).toContain("RULE V2");
      expect(capturedSystems[1]).not.toContain("reply in Chinese");
      expect(capturedSystems[1]).not.toContain("<memory>");
    } finally {
      session.dispose();
      fs.rmSync(tempAgentDir, { recursive: true, force: true });
    }
  });

  it("omits memory write/delete tools in readOnlySession and blocks them at Gate 0 while auto-allowing in normal sessions", async () => {
    const bridge = { callMemoryRpc: vi.fn(async () => ({ ok: true })) };
    const normalTools = createNavisMemoryTools({
      sessionId: "s1",
      bridge,
      readOnlySession: false,
    });
    expect(normalTools.map((t) => t.name)).toEqual([
      "memory_read",
      "memory_write",
      "memory_delete",
    ]);

    const roTools = createNavisMemoryTools({
      sessionId: "s1",
      bridge,
      readOnlySession: true,
    });
    expect(roTools.map((t) => t.name)).toEqual(["memory_read"]);

    // Verify no `path` / `file_path` parameter names exist
    for (const tool of normalTools) {
      const props = Object.keys((tool.parameters as { properties?: Record<string, unknown> }).properties ?? {});
      expect(props).not.toContain("path");
      expect(props).not.toContain("file_path");
    }

    const runToolCallHook = async (readOnlySession: boolean, toolName: string) => {
      const handlers: Record<string, (ev: unknown, ctx: unknown) => Promise<unknown>> = {};
      const ext = createNavisApprovalExtension({
        sessionId: "s1",
        approvalHandle: createApprovalExtensionHandle(),
        getExpectedLoadGeneration: () => 0,
        readOnlySession,
        trustedReadOnlyExternalMcpTools: new Set(),
        getPolicyContext: () => ({ permissionMode: "ask", executionMode: "local" }),
        getToolAnnotations: () => undefined,
        validateToolInputSchema: (_name, input) => ({
          ok: true,
          value: (input && typeof input === "object" ? input : {}) as Record<string, unknown>,
        }),
        validateToolPolicyBounds: () => ({ ok: true }),
        approvalWaiter: { waitForDecision: vi.fn() } as never,
        alwaysAllowedTools: new Set(),
        deniedToolCallIds: new Set(),
        emitEvent: vi.fn(),
      });
      const extFactory = typeof ext === "function" ? ext : ext.factory;
      extFactory({
        on: (name: string, fn: (ev: unknown, ctx: unknown) => Promise<unknown>) => {
          handlers[name] = fn;
        },
      } as never);
      return handlers.tool_call({ toolName, input: { file: "a.md", content: "hi" } }, {});
    };

    // Normal session auto-allows read/write/delete without prompting
    expect(await runToolCallHook(false, "memory_read")).toBeUndefined();
    expect(await runToolCallHook(false, "memory_write")).toBeUndefined();
    expect(await runToolCallHook(false, "memory_delete")).toBeUndefined();

    // Read-only session allows read, hard-blocks write/delete at Gate 0
    expect(await runToolCallHook(true, "memory_read")).toBeUndefined();
    expect(await runToolCallHook(true, "memory_write")).toMatchObject({ block: true });
    expect(await runToolCallHook(true, "memory_delete")).toMatchObject({ block: true });
  });

  it("evaluates post-turn triggers, extracts JSON ops fail-open, and runs pure consolidation ops", async () => {
    expect(
      shouldTriggerPostTurnExtraction({
        userText: "请记住以后默认用 pnpm",
        assistantText: "好的",
        memoryToolCalledThisTurn: false,
        turnsSinceLastExtract: 1,
        lastExtractAtMs: Date.now(),
        nowMs: Date.now(),
      }),
    ).toBe(true);

    expect(
      shouldTriggerPostTurnExtraction({
        userText: "请记住以后默认用 pnpm",
        assistantText: "好的",
        memoryToolCalledThisTurn: true,
        turnsSinceLastExtract: 5,
        lastExtractAtMs: 0,
        nowMs: 999_999,
      }),
    ).toBe(false);

    const callMemoryRpc = vi.fn(async (_sid: string, action: string) => {
      if (action === "snapshot") {
        return {
          enabled: true,
          scopes: [{ scopeId: "global", kind: "global", label: "全局", indexContent: "", indexBytes: 0, indexLines: 0, truncated: false, topics: [] }],
        };
      }
      return { ok: true };
    });

    const runtime = {
      completeSimple: vi.fn(async () =>
        fauxAssistantMessage(
          '```json\n{"ops":[{"op":"write","scopeId":"global","file":"pnpm.md","content":"---\\nname: pnpm\\ndescription: use pnpm\\ntype: feedback\\n---\\nAlways use pnpm."}]}\n```',
        ),
      ),
    };
    const model = { id: "m", provider: "p" } as never;

    const extracted = await runBackgroundMemoryExtraction({
      runtime: runtime as never,
      model,
      sessionId: "s1",
      bridge: { callMemoryRpc },
      recentTurns: [{ role: "user", text: "记住用 pnpm" }],
      reason: "post_turn",
    });
    expect(extracted.appliedOps).toBe(1);
    expect(extracted.changedFiles).toEqual(["pnpm.md"]);

    // Fail-open when model throws
    const failingRuntime = {
      completeSimple: vi.fn(async () => {
        throw new Error("timeout");
      }),
    };
    const failed = await runBackgroundMemoryExtraction({
      runtime: failingRuntime as never,
      model,
      sessionId: "s1",
      bridge: { callMemoryRpc },
      recentTurns: [{ role: "user", text: "记住用 pnpm" }],
      reason: "pre_compact",
    });
    expect(failed.appliedOps).toBe(0);

    // Pure consolidation returns ops without calling bridge
    const consolidateRuntime = {
      completeSimple: vi.fn(async () =>
        fauxAssistantMessage(
          '{"summary":"已合并重复主题","ops":[{"op":"write","file":"MEMORY.md","content":"- [pnpm](pnpm.md)"},{"op":"delete","file":"MEMORY.md"},{"op":"delete","file":"old.md"}]}',
        ),
      ),
    };
    const consolidated = await runMemoryConsolidation({
      runtime: consolidateRuntime as never,
      model,
      scopeId: "global",
      files: [{ file: "MEMORY.md", content: "- [old](old.md)" }],
    });
    expect(consolidated.ok).toBe(true);
    expect(consolidated.summary).toBe("已合并重复主题");
    expect(consolidated.ops).toEqual([
      { op: "write", file: "MEMORY.md", content: "- [pnpm](pnpm.md)" },
      { op: "delete", file: "old.md" },
    ]);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { Type } from "typebox";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
  normalizeContext,
  type Api,
  type AssistantMessage,
  type ImageContent,
  type Model,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import type { ExecutionMode, SubagentRole } from "@navis/ipc-contract";
import {
  createAttemptCancellationGuard,
  installStreamCancellationGuard,
} from "../src/workers/pi/attemptCancellationGuard.js";
import {
  ApprovalExtensionInitError,
  assertRequiredNavisExtensionsReady,
  createApprovalExtensionHandle,
  createNavisApprovalExtension,
  InMemoryApprovalWaiter,
  NAVIS_APPROVAL_EXTENSION_NAME,
  normalizeChannelBDecisionAtIpcBoundary,
  safeReloadSessionWithApprovalGuard,
} from "../src/workers/pi/navisApprovalExtension.js";
import {
  createScopedLeaseModelManager,
  KEYLESS_LOCAL_MODEL_SENTINEL,
} from "../src/workers/pi/piModelBridge.js";
import {
  forkNavisSessionIsolated,
  openNavisSessionManager,
  PI_SESSION_FILENAME,
  regenerateTurnWithRollback,
  resolveBranchDisplayLeaf,
} from "../src/workers/pi/piSessionPersistence.js";
import {
  assertSubagentActiveTools,
  PiSubagentOrchestrator,
  ROLE_REQUIRED_TOOLS,
  tagControlledTool,
} from "../src/workers/pi/piSubagentOrchestrator.js";
import { NavisQueueCoordinator } from "../src/workers/pi/queueCoordinator.js";
import {
  approvalScope,
  evaluateToolRisk,
  extractWebFetchOrigin,
  normalizePolicyToolName,
} from "../src/workers/pi/toolRiskPolicy.js";
import {
  fetchPublicText,
  type WebFetchHttpResponse,
} from "../src/workers/pi/webFetch.js";
import type {
  NavisControlledToolDefinition,
  PiWorkerEvent,
} from "../src/workers/pi/types.js";

/* -------------------------------------------------------------------------- */
/*  Shared Real Pi 1.10.0 Test Helpers (ZERO Mocked Pi SDK!)                  */
/* -------------------------------------------------------------------------- */

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows transient cleanup locks.
    }
  }
});

async function createRealFauxRuntime(providerName = "faux-test") {
  const faux = fauxProvider({
    provider: providerName,
    api: `${providerName}-api`,
    models: [
      {
        id: "faux-model",
        name: "Faux Model",
        contextWindow: 128_000,
        maxTokens: 4096,
      },
    ],
  });
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey(providerName, "test-lease-token");
  const model = runtime.getPhysicalModel(providerName, "faux-model")!;
  return { faux, runtime, model };
}

function makeControlledToolsForRole(
  role: SubagentRole,
  backendMode: ExecutionMode,
  execLog: Array<{ name: string; mode: ExecutionMode; args: unknown }>,
): NavisControlledToolDefinition[] {
  const names = ROLE_REQUIRED_TOOLS[role];
  return names.map((name) =>
    tagControlledTool(
      defineTool({
        name,
        label: name,
        description: `Controlled ${backendMode} ${name}`,
        parameters: Type.Object({
          path: Type.Optional(Type.String()),
          command: Type.Optional(Type.String()),
          pattern: Type.Optional(Type.String()),
          content: Type.Optional(Type.String()),
        }),
        execute: async (_id, params) => {
          execLog.push({ name, mode: backendMode, args: params });
          return {
            content: [
              {
                type: "text",
                text: `[${backendMode}:${name}] ok`,
              },
            ],
            details: { backendMode, tool: name },
          };
        },
      }),
      backendMode,
    ),
  );
}

function makeSyntheticHttpResponse(
  statusCode: number,
  headers: Record<string, string>,
  body = "",
): WebFetchHttpResponse {
  const buf = Buffer.from(body, "utf8");
  return {
    statusCode,
    headers,
    async *[Symbol.asyncIterator]() {
      if (buf.length > 0) {
        yield buf;
      }
    },
    destroy() {
      // no-op
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const PNG_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function pngCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = PNG_CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(pngCrc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/** Generates a 100% valid solid-RGB PNG of arbitrary dimensions for real Photon image-resizer tests. */
function makeSolidPngBase64(width: number, height: number): string {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height, 0x42);
  for (let y = 0; y < height; y++) {
    raw[y * rowStride] = 0; // filter type None
  }
  const idat = zlib.deflateSync(raw);
  const png = Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
  return png.toString("base64");
}

function countUserNodesAndImages(
  messages: ReadonlyArray<{
    role: string;
    content?: string | ReadonlyArray<{ type: string; text?: string }>;
  }>,
): { userCount: number; imageCount: number; userTexts: string[] } {
  let userCount = 0;
  let imageCount = 0;
  const userTexts: string[] = [];
  for (const msg of messages) {
    if (msg.role !== "user") continue;
    userCount += 1;
    if (typeof msg.content === "string") {
      userTexts.push(msg.content);
    } else if (Array.isArray(msg.content)) {
      let text = "";
      for (const block of msg.content) {
        if (block.type === "image") {
          imageCount += 1;
        } else if (block.type === "text" && typeof block.text === "string") {
          text += block.text;
        }
      }
      userTexts.push(text);
    }
  }
  return { userCount, imageCount, userTexts };
}

/* -------------------------------------------------------------------------- */
/*  R19 (P0): Approval Extension Fail-Closed Startup & Reload                 */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R19 (P0): Approval Extension Fail-Closed Guard (Real Pi 1.10.0)", () => {
  it("fails closed when approval extension factory throws (0 turns, 0 write/shell executions)", async () => {
    const cwd = makeTempDir("navis-r19-throw-");
    const { faux, runtime, model } = await createRealFauxRuntime("r19-throw");
    let writeExecutions = 0;

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("write", { path: "a.txt", content: "x" })]),
      fauxAssistantMessage("done"),
    ]);

    const handle = createApprovalExtensionHandle();
    const expectedGen = handle.beginLoadCycle();
    const brokenApprovalExt: InlineExtension = {
      name: NAVIS_APPROVAL_EXTENSION_NAME,
      factory: () => {
        throw new Error("Simulated approval factory crash");
      },
    };

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      extensionFactories: [brokenApprovalExt],
    });
    await loader.reload();

    const writeTool = defineTool({
      name: "write",
      label: "write",
      description: "controlled write",
      parameters: Type.Object({ path: Type.String(), content: Type.String() }),
      execute: async () => {
        writeExecutions += 1;
        return { content: [{ type: "text", text: "written" }], details: {} };
      },
    });

    const { session, extensionsResult } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      customTools: [writeTool],
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    let disposed = false;
    const origDispose = session.dispose.bind(session);
    session.dispose = () => {
      disposed = true;
      origDispose();
    };

    expect(() => {
      try {
        assertRequiredNavisExtensionsReady({
          session,
          extensionsResult,
          requiredExtensionNames: [NAVIS_APPROVAL_EXTENSION_NAME],
          approvalHandle: handle,
          expectedGeneration: expectedGen,
        });
      } catch (err) {
        session.dispose();
        throw err;
      }
    }).toThrow(ApprovalExtensionInitError);

    expect(disposed).toBe(true);
    expect(faux.state.callCount).toBe(0);
    expect(writeExecutions).toBe(0);
  });

  it("fails closed when other extensions succeed (0 errors) but <inline:navis-approval> omits tool_call handler", async () => {
    const cwd = makeTempDir("navis-r19-missing-");
    const { faux, runtime, model } = await createRealFauxRuntime("r19-missing");
    const handle = createApprovalExtensionHandle();
    const expectedGen = handle.beginLoadCycle();

    const compactionExt: InlineExtension = {
      name: "navis-compaction",
      factory: (pi) => {
        pi.on("context", async (ev) => ({ messages: ev.messages }));
      },
    };
    const silentApprovalExt: InlineExtension = {
      name: NAVIS_APPROVAL_EXTENSION_NAME,
      factory: () => {
        // Deliberately omits `pi.on("tool_call", ...)` and sentinel!
      },
    };

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      extensionFactories: [compactionExt, silentApprovalExt],
    });
    await loader.reload();

    const { session, extensionsResult } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    expect(extensionsResult.errors).toHaveLength(0);
    expect(() =>
      assertRequiredNavisExtensionsReady({
        session,
        extensionsResult,
        requiredExtensionNames: [
          NAVIS_APPROVAL_EXTENSION_NAME,
          "navis-compaction",
        ],
        approvalHandle: handle,
        expectedGeneration: expectedGen,
      }),
    ).toThrow(ApprovalExtensionInitError);

    session.dispose();
    expect(faux.state.callCount).toBe(0);
  });

  it("fails closed on session.reload() when reloaded approval extension fails/mismatches", async () => {
    const cwd = makeTempDir("navis-r19-reload-");
    const { runtime, model } = await createRealFauxRuntime("r19-reload");
    const handle = createApprovalExtensionHandle();
    let shouldFailNextLoad = false;

    const approvalExt: InlineExtension = {
      name: NAVIS_APPROVAL_EXTENSION_NAME,
      factory: (pi) => {
        if (shouldFailNextLoad) {
          throw new Error("Reload approval factory failure");
        }
        pi.on("tool_call", async () => undefined);
        handle.markRegistered(handle.getCurrentGeneration());
      },
    };

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      extensionFactories: [approvalExt],
    });
    const gen1 = handle.beginLoadCycle();
    await loader.reload();

    const { session, extensionsResult } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    // Startup succeeds cleanly
    assertRequiredNavisExtensionsReady({
      session,
      extensionsResult,
      requiredExtensionNames: [NAVIS_APPROVAL_EXTENSION_NAME],
      approvalHandle: handle,
      expectedGeneration: gen1,
    });

    // Inject fault on reload -> session disposed & cleanup called!
    shouldFailNextLoad = true;
    let cleanupCalled = 0;
    let disposed = false;
    const origDispose = session.dispose.bind(session);
    session.dispose = () => {
      disposed = true;
      origDispose();
    };

    await expect(
      safeReloadSessionWithApprovalGuard({
        session,
        resourceLoader: loader,
        requiredExtensionNames: [NAVIS_APPROVAL_EXTENSION_NAME],
        approvalHandle: handle,
        onCleanup: () => {
          cleanupCalled += 1;
        },
      }),
    ).rejects.toThrow(ApprovalExtensionInitError);

    expect(disposed).toBe(true);
    expect(cleanupCalled).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/*  R08: Codemode Disabled in Real Pi 1.10.0                                  */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R08: Codemode & Builtin MCP/Tool-Search Disabled", () => {
  it("loads 0 Codemode extensions and exposes 0 Codemode tools to the model", async () => {
    const cwd = makeTempDir("navis-r08-");
    const { runtime, model } = await createRealFauxRuntime("r08");
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
    });
    await loader.reload();

    const { session, extensionsResult } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    try {
      const extPaths = extensionsResult.extensions.map((e) => e.path);
      expect(extPaths.filter((p) => p.includes("codemode"))).toHaveLength(0);
      expect(extPaths.filter((p) => p.includes("tool-search"))).toHaveLength(0);

      const allToolNames = session.getAllTools().map((t) => t.name);
      const activeToolNames = session.getActiveToolNames();
      expect(allToolNames.filter((n) => n.includes("codemode"))).toHaveLength(0);
      expect(activeToolNames.filter((n) => n.includes("codemode"))).toHaveLength(0);
      expect(activeToolNames.filter((n) => n.includes("tool_search"))).toHaveLength(0);
    } finally {
      session.dispose();
    }
  });
});

/* -------------------------------------------------------------------------- */
/*  R09: Controlled Subagent Tools & Real Local/VM Reads                      */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R09: Real createAgentSession Subagent Tool Isolation", () => {
  it("verifies active tools via getToolDefinition across Explore/Plan/Review/General and rejects empty or spoofed tools", async () => {
    const cwd = makeTempDir("navis-r09-");
    const { runtime, model } = await createRealFauxRuntime("r09");

    for (const role of ["Explore", "Plan", "Review", "General"] as const) {
      const readOnly = role !== "General";
      const execLog: Array<{ name: string; mode: ExecutionMode; args: unknown }> = [];
      const roleTools = makeControlledToolsForRole(role, "vm", execLog);

      const loader = new DefaultResourceLoader({
        cwd,
        agentDir: cwd,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      });
      await loader.reload();

      const { session } = await createAgentSession({
        cwd,
        agentDir: cwd,
        modelRuntime: runtime,
        model,
        noTools: "builtin",
        customTools: roleTools,
        resourceLoader: loader,
        sessionManager: SessionManager.inMemory(cwd),
        settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
      });

      try {
        // Passes real verification on actual registered definitions!
        assertSubagentActiveTools(session, roleTools, role, readOnly, "vm");

        // R09-1: Rejects empty expected tools
        expect(() =>
          assertSubagentActiveTools(session, [], role, readOnly, "vm"),
        ).toThrow(/must not be empty/);

        // R09-2: Rejects spoofed origin (expecting local when registered is vm)
        expect(() =>
          assertSubagentActiveTools(session, roleTools, role, readOnly, "local"),
        ).toThrow(/origin mismatch/);

        // R09-2b: Rejects mismatched execute implementation reference
        const spoofedTools = roleTools.map((t) =>
          t.name === "read"
            ? tagControlledTool(
                { ...t, execute: async () => ({ content: [], details: {} }) },
                "vm",
              )
            : t,
        );
        expect(() =>
          assertSubagentActiveTools(session, spoofedTools, role, readOnly, "vm"),
        ).toThrow(/execute implementation mismatch/);
      } finally {
        session.dispose();
      }
    }
  });

  it("executes real controlled reads on both local and vm backends inside real PiSubagentOrchestrator", async () => {
    for (const backendMode of ["local", "vm"] as const) {
      const cwd = makeTempDir(`navis-r09-exec-${backendMode}-`);
      const execLog: Array<{ name: string; mode: ExecutionMode; args: unknown }> = [];
      const events: PiWorkerEvent[] = [];

      const orchestrator = new PiSubagentOrchestrator({
        sessionId: "sess-parent",
        rootDir: cwd,
        backendMode,
        ephemeralAgentDir: cwd,
        getBaseSystemPrompt: () => "You are a helpful subagent.",
        trustedReadOnlyExternalMcpTools: new Set(),
        getPolicyContext: () => ({ permissionMode: "ask", executionMode: backendMode }),
        getToolAnnotations: () => undefined,
        validateToolInputSchema: (_n, c) => ({
          ok: true,
          value: c as Record<string, unknown>,
        }),
        validateToolPolicyBounds: () => ({ ok: true }),
        parentApprovalWaiter: new InMemoryApprovalWaiter(),
        alwaysAllowedTools: new Set(),
        deniedToolCallIds: new Set(),
        emit: (ev) => events.push(ev),
        resolveRoleEndpoint: async () => {
          const faux = fauxProvider({
            provider: `faux-${backendMode}`,
            api: `faux-${backendMode}-api`,
            models: [{ id: "m1", name: "M1", contextWindow: 64_000, maxTokens: 2048 }],
          });
          faux.setResponses([
            fauxAssistantMessage([fauxToolCall("read", { path: "README.md" })]),
            fauxAssistantMessage(`Read done in ${backendMode}`),
          ]);
          return {
            endpoint: {
              profileId: "p1",
              provider: `faux-${backendMode}`,
              protocol: "openai-chat",
              model: "m1",
              proxyBaseUrl: "http://127.0.0.1:1/proxy/p1",
              leaseToken: `lease-${backendMode}`,
            },
            thinkingLevel: "off",
            configureModelRuntime: async (manager) => {
              const rt = manager.getRuntime();
              rt.registerNativeProvider(faux.provider);
              await rt.setRuntimeApiKey(`faux-${backendMode}`, `lease-${backendMode}`);
              return rt.getPhysicalModel(`faux-${backendMode}`, "m1")!;
            },
          };
        },
        buildSubagentToolDefinitions: ({ role }) =>
          makeControlledToolsForRole(role, backendMode, execLog),
        revokeTaskScopeLeases: async () => undefined,
      });

      const result = await orchestrator.runSubagent({
        role: "Explore",
        description: `Read in ${backendMode}`,
        prompt: "Inspect README.md",
      });

      expect(result.status).toBe("done");
      expect(result.summary).toContain(`Read done in ${backendMode}`);
      expect(execLog).toHaveLength(1);
      expect(execLog[0]).toMatchObject({
        name: "read",
        mode: backendMode,
        args: { path: "README.md" },
      });
    }
  });
});

/* -------------------------------------------------------------------------- */
/*  R10: Fixed pi-session.jsonl, Branching & Real session.refreshContext()    */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R10: Session Persistence, Branch Display Leaf & Real refreshContext()", () => {
  it("binds fixed pi-session.jsonl, resolves view-branch leaves without rewinding to null, restores activeLeafId across reopen, and isolates Fork", () => {
    const wsDir = makeTempDir("navis-r10-ws-");
    const forkWsDir = makeTempDir("navis-r10-fork-");

    const { sessionManager: sm } = openNavisSessionManager({
      sessionId: "sess-r10",
      workspaceDir: wsDir,
      rootDir: wsDir,
    });
    expect(path.basename(sm.getSessionFile() ?? "")).toBe(PI_SESSION_FILENAME);

    // Build tree: U1 -> A1 -> U2 -> A2, plus edited sibling branch U1b -> A1b (root)
    const u1 = sm.appendMessage({
      role: "user",
      content: "First question",
      timestamp: 1,
    });
    const a1 = sm.appendMessage(fauxAssistantMessage("Answer 1", { timestamp: 2 }));
    sm.appendMessage({
      role: "user",
      content: "Second question",
      timestamp: 3,
    });
    const a2 = sm.appendMessage(fauxAssistantMessage("Answer 2", { timestamp: 4 }));

    sm.resetLeaf();
    const u1b = sm.appendMessage({
      role: "user",
      content: "Edited first question",
      timestamp: 5,
    });
    const a1b = sm.appendMessage(fauxAssistantMessage("Answer 1b", { timestamp: 6 }));

    // View U1 -> resolves down to latest non-rewinding descendant (A2), NOT null!
    expect(resolveBranchDisplayLeaf(sm, u1)).toEqual({
      displayLeafId: a2,
      useDirectBranch: false,
    });
    // View U1b -> resolves to A1b
    expect(resolveBranchDisplayLeaf(sm, u1b)).toEqual({
      displayLeafId: a1b,
      useDirectBranch: false,
    });
    // View A1 -> directly A1
    expect(resolveBranchDisplayLeaf(sm, a1)).toEqual({
      displayLeafId: a1,
      useDirectBranch: false,
    });

    // Also create a dangling childless user node at root -> useDirectBranch: true (NEVER null!)
    sm.resetLeaf();
    const uDangling = sm.appendMessage({
      role: "user",
      content: "Unanswered user msg",
      timestamp: 7,
    });
    expect(resolveBranchDisplayLeaf(sm, uDangling)).toEqual({
      displayLeafId: uDangling,
      useDirectBranch: true,
    });

    // Reopen session with persisted activeLeafId = a1b -> restores exact branch!
    const reopened = openNavisSessionManager({
      sessionId: "sess-r10",
      workspaceDir: wsDir,
      rootDir: wsDir,
      savedActiveLeafId: a1b,
    });
    expect(reopened.restoredLeafId).toBe(a1b);
    expect(
      reopened.sessionManager.buildSessionContext().messages.map((m) => m.role),
    ).toEqual(["user", "assistant"]);

    // Isolated Fork from u2 -> a2 must NOT mutate source SessionManager!
    const srcFileBefore = sm.getSessionFile();
    const srcLeafBefore = sm.getLeafId();
    const srcEntryCountBefore = sm.getEntryCount();

    const forked = forkNavisSessionIsolated({
      sourceManager: sm,
      fromEntryId: a2,
      targetSessionId: "sess-r10-fork",
      targetWorkspaceDir: forkWsDir,
      targetRootDir: forkWsDir,
    });
    expect(forked.targetLeafId).toBe(a2);
    expect(path.basename(forked.targetSessionFile)).toBe(PI_SESSION_FILENAME);
    expect(fs.existsSync(forked.targetSessionFile)).toBe(true);
    // Source completely untouched!
    expect(sm.getSessionFile()).toBe(srcFileBefore);
    expect(sm.getLeafId()).toBe(srcLeafBefore);
    expect(sm.getEntryCount()).toBe(srcEntryCountBefore);
  });

  it("calls REAL Pi 1.10.0 session.refreshContext() before prompt() and on pre-start auth rollback (U1 root + U2 mid-thread)", async () => {
    const wsDir = makeTempDir("navis-r10-regen-");
    const { runtime, model } = await createRealFauxRuntime("r10-regen");
    const { sessionManager } = openNavisSessionManager({
      sessionId: "sess-r10-regen",
      workspaceDir: wsDir,
      rootDir: wsDir,
    });

    const u1 = sessionManager.appendMessage({
      role: "user",
      content: "U1",
      timestamp: 1,
    });
    sessionManager.appendMessage(
      fauxAssistantMessage("A1", { timestamp: 2 }),
    );
    const u2 = sessionManager.appendMessage({
      role: "user",
      content: "U2",
      timestamp: 3,
    });
    sessionManager.appendMessage(
      fauxAssistantMessage("A2", { timestamp: 4 }),
    );

    const loader = new DefaultResourceLoader({
      cwd: wsDir,
      agentDir: wsDir,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
    });
    await loader.reload();

    const { session } = await createAgentSession({
      cwd: wsDir,
      agentDir: wsDir,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager,
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    try {
      // Simulate expired/missing provider auth so REAL Pi `_validateModelAndAuth()` fails pre-start!
      runtime.hasConfiguredAuth = () => false;
      runtime.checkAuth = async () => undefined;

      const observedMessagesAtPromptStart: number[] = [];
      const origPrompt = session.prompt.bind(session);
      session.prompt = async (text, opts) => {
        observedMessagesAtPromptStart.push(session.agent.state.messages.length);
        return origPrompt(text, opts);
      };

      const persistedLeaves: string[] = [];
      const treeEvents: Array<{ activeLeafId: string }> = [];

      const leafBeforeRegen = sessionManager.getLeafId();
      expect(leafBeforeRegen).not.toBeNull();

      // Case A: First user message U1 (parentId === null) -> pre-start auth failure rolls back to previous leaf!
      await expect(
        regenerateTurnWithRollback({
          sessionManager,
          session,
          targetUserEntryId: u1,
          promptText: "U1 retried",
          persistActiveLeaf: (id) => persistedLeaves.push(id),
          emitTreeUpdated: (ev) => treeEvents.push(ev),
        }),
      ).rejects.toThrow(/No API key|not configured|Authentication/i);

      // Entering prompt() saw refreshed empty context []; after rollback restored to [U1, A1, U2, A2]!
      expect(observedMessagesAtPromptStart[0]).toBe(0);
      expect(sessionManager.getLeafId()).toBe(leafBeforeRegen);
      expect(session.agent.state.messages).toHaveLength(4);
      expect(persistedLeaves).toHaveLength(0);
      expect(treeEvents).toHaveLength(0);

      // Case B: Mid-thread U2 (parentId === a1) -> entering prompt() saw [U1, A1], rollback restored [U1, A1, U2, A2]!
      await expect(
        regenerateTurnWithRollback({
          sessionManager,
          session,
          targetUserEntryId: u2,
          promptText: "U2 retried",
          persistActiveLeaf: (id) => persistedLeaves.push(id),
          emitTreeUpdated: (ev) => treeEvents.push(ev),
        }),
      ).rejects.toThrow(/No API key|not configured|Authentication/i);

      expect(observedMessagesAtPromptStart[1]).toBe(2);
      expect(sessionManager.getLeafId()).toBe(leafBeforeRegen);
      expect(session.agent.state.messages).toHaveLength(4);
      expect(persistedLeaves).toHaveLength(0);
      expect(treeEvents).toHaveLength(0);
    } finally {
      session.dispose();
    }
  });
});

/* -------------------------------------------------------------------------- */
/*  R11 + Round 5 Scoped Rollback: Delayed Auth Stop + Custom Entry Preserved */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R11 + Round 5 Scoped Rollback: Real Pi Delayed Auth Stop & Queue Coordinator", () => {
  it("preserves concurrent legitimate custom entries written during delayed auth wait, rolls back leaked user entry, broadcasts unwinding/canResume, and resumes with single [probe]", async () => {
    const wsDir = makeTempDir("navis-r11-scoped-");
    const { faux, runtime, model } = await createRealFauxRuntime("r11-scoped");
    let capturedPromptUserTexts: string[] = [];

    faux.setResponses([
      (context) => {
        capturedPromptUserTexts = context.messages
          .filter((m) => m.role === "user")
          .map((m) =>
            typeof m.content === "string"
              ? m.content
              : m.content
                  .filter((b): b is { type: "text"; text: string } => b.type === "text")
                  .map((b) => b.text)
                  .join(""),
          );
        return fauxAssistantMessage("Probe answered cleanly");
      },
    ]);

    const { sessionManager } = openNavisSessionManager({
      sessionId: "sess-r11",
      workspaceDir: wsDir,
      rootDir: wsDir,
    });
    const baseUser = sessionManager.appendMessage({
      role: "user",
      content: "baseline",
      timestamp: 1,
    });
    const baseAssistant = sessionManager.appendMessage(
      fauxAssistantMessage("baseline ok", { timestamp: 2 }),
    );

    const loader = new DefaultResourceLoader({
      cwd: wsDir,
      agentDir: wsDir,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
    });
    await loader.reload();

    const { session } = await createAgentSession({
      cwd: wsDir,
      agentDir: wsDir,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager,
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    try {
      // Simulate real delayed `_validateModelAndAuth()`: hasConfiguredAuth -> false, checkAuth -> deferred!
      const authGate = createDeferred<{ provider: string } | undefined>();
      const origHasConfiguredAuth = runtime.hasConfiguredAuth.bind(runtime);
      const origCheckAuth = runtime.checkAuth.bind(runtime);
      let delayNextAuth = true;
      runtime.hasConfiguredAuth = (providerId: string) =>
        delayNextAuth ? false : origHasConfiguredAuth(providerId);
      runtime.checkAuth = async (providerId: string, opts) => {
        if (delayNextAuth) {
          delayNextAuth = false;
          await authGate.promise;
          return origCheckAuth(providerId, opts);
        }
        return origCheckAuth(providerId, opts);
      };

      const events: PiWorkerEvent[] = [];
      const coordinator = new NavisQueueCoordinator({
        sessionId: "sess-r11",
        session,
        sessionManager,
        emitEvent: (ev) => events.push(ev),
      });

      const itemA = coordinator.enqueueFollowUp({
        id: "item-probe",
        text: "[probe]",
        attachments: ["uploads/spec.pdf"],
      });
      const itemB = coordinator.enqueueFollowUp({
        id: "item-b",
        text: "second queued",
      });

      // Start dispatching itemA -> enters delayed `_validateModelAndAuth()` with status === "starting"!
      const dispatchPromise = coordinator.dispatchNextQueued({
        expectedItemId: itemA.id,
        turnId: "turn-cancel-1",
      });

      // Wait a microtask tick so `dispatchNextQueued` enters `session.prompt()` -> `checkAuth`
      await new Promise((r) => setTimeout(r, 15));

      // While itemA is "starting", verify reorderQueue locks itemA in index 0!
      const blockedReorder = coordinator.reorderQueue([itemB.id, itemA.id]);
      expect(blockedReorder.ok).toBe(false);
      expect(blockedReorder.errorCode).toBe("LOCKED_STARTING_ITEM");

      // Round 5 scenario: concurrent legitimate `custom` entry AND `custom_message` land during auth wait!
      const customEntryId = sessionManager.appendCustomEntry("navis.note", {
        saved: "must-survive",
      });
      const customMsgId = sessionManager.appendCustomMessageEntry(
        "navis.system_notice",
        "Concurrent legitimate notice",
        true,
        { keep: true },
      );

      // User clicks Stop during auth wait!
      await coordinator.abortTurn();

      // While unwinding, queue.updated MUST have emitted unwinding: true, canResume: false!
      const queueUpdatesDuringUnwind = events.filter(
        (e) => e.type === "queue.updated",
      );
      const lastDuringUnwind =
        queueUpdatesDuringUnwind[queueUpdatesDuringUnwind.length - 1];
      expect(lastDuringUnwind).toMatchObject({
        type: "queue.updated",
        paused: true,
        unwinding: true,
        canResume: false,
      });
      expect(coordinator.resumeQueue()).toEqual({
        ok: false,
        errorCode: "PREVIOUS_ATTEMPT_UNWINDING",
      });

      // Now release delayed auth -> late `preflightResult("started")` fires -> aborted cleanly!
      authGate.resolve({ provider: "r11-scoped" });
      const cancelledRes = await dispatchPromise;
      expect(cancelledRes).toEqual({ ok: false, reason: "cancelled" });

      // Assert 0 model calls during cancelled attempt, both initial + late abort counted!
      expect(faux.state.callCount).toBe(0);
      expect(coordinator.getAbortCounters()).toEqual({
        initialAbortCalls: 1,
        lateAbortCalls: 1,
      });

      // Finally re-broadcasted queue.updated({ unwinding: false, canResume: true })!
      const allQueueUpdates = events.filter((e) => e.type === "queue.updated");
      expect(allQueueUpdates[allQueueUpdates.length - 1]).toMatchObject({
        type: "queue.updated",
        paused: true,
        unwinding: false,
        canResume: true,
      });

      // Single turn.done(cancelled) for turn-cancel-1!
      const turn1Dones = events.filter(
        (e) => e.type === "turn.done" && "turnId" in e && e.turnId === "turn-cancel-1",
      );
      expect(turn1Dones).toHaveLength(1);
      expect(turn1Dones[0]).toMatchObject({ status: "cancelled" });

      // Head itemA preserved with original text & attachments!
      expect(coordinator.getSnapshot().followUp[0]).toMatchObject({
        id: itemA.id,
        text: "[probe]",
        attachments: ["uploads/spec.pdf"],
        status: "queued",
      });

      // ROUND 5 CRITICAL CHECK: BOTH concurrent legitimate custom entries are STILL on active branch,
      // while the cancelled attempt's leaked `[probe]` user entry is GONE!
      const branchAfterCancel = sessionManager.getBranch();
      const branchIds = branchAfterCancel.map((e) => e.id);
      expect(branchIds).toContain(baseUser);
      expect(branchIds).toContain(baseAssistant);
      expect(branchIds).toContain(customEntryId);
      expect(branchIds).toContain(customMsgId);
      const extractUserText = (
        content: string | Array<{ type: string; text?: string }>,
      ): string =>
        typeof content === "string"
          ? content
          : content
              .filter((b) => b.type === "text" && typeof b.text === "string")
              .map((b) => b.text!)
              .join("");

      const leakedProbeEntries = branchAfterCancel.filter(
        (e) =>
          e.type === "message" &&
          e.message.role === "user" &&
          extractUserText(e.message.content) === "[probe]",
      );
      expect(leakedProbeEntries).toHaveLength(0);

      // Resume queue and dispatch `[probe]` cleanly -> model sees `[probe]` EXACTLY ONCE (never `[probe, probe]`)!
      expect(coordinator.resumeQueue()).toEqual({ ok: true });
      const resumedRes = await coordinator.dispatchNextQueued({
        expectedItemId: itemA.id,
        turnId: "turn-resume-2",
      });
      expect(resumedRes).toEqual({ ok: true });
      expect(faux.state.callCount).toBe(1);
      expect(capturedPromptUserTexts.filter((t) => t === "[probe]")).toHaveLength(1);

      // Reopen from disk -> legitimate custom entries & single `[probe]` both persist!
      const persistedLeaf = sessionManager.getLeafId();
      const reopened = openNavisSessionManager({
        sessionId: "sess-r11",
        workspaceDir: wsDir,
        rootDir: wsDir,
        savedActiveLeafId: persistedLeaf,
      });
      const reopenedBranch = reopened.sessionManager.getBranch();
      expect(reopenedBranch.some((e) => e.id === customEntryId)).toBe(true);
      expect(reopenedBranch.some((e) => e.id === customMsgId)).toBe(true);
      expect(
        reopenedBranch.filter(
          (e) =>
            e.type === "message" &&
            e.message.role === "user" &&
            extractUserText(e.message.content) === "[probe]",
        ),
      ).toHaveLength(1);
    } finally {
      session.dispose();
    }
  });

  it("cleanly settles preflightResult('handled') and no-start returns, and enforces locked starting reorder", async () => {
    const cwd = makeTempDir("navis-r11-handled-");
    const { runtime, model } = await createRealFauxRuntime("r11-handled");

    const inputHandlerExt: InlineExtension = {
      name: "navis-input-intercept",
      factory: (pi) => {
        pi.on("input", async (ev) => {
          if (ev.text === "/handled-cmd") {
            return { action: "handled" as const };
          }
          return { action: "continue" as const };
        });
      },
    };

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      extensionFactories: [inputHandlerExt],
    });
    await loader.reload();

    const sm = SessionManager.inMemory(cwd);
    const { session } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager: sm,
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    try {
      const events: PiWorkerEvent[] = [];
      const coordinator = new NavisQueueCoordinator({
        sessionId: "sess-r11-handled",
        session,
        sessionManager: sm,
        emitEvent: (ev) => events.push(ev),
      });

      // 1. Real Pi `preflightResult("handled")` via input extension
      const hItem = coordinator.enqueueFollowUp({
        id: "h-1",
        text: "/handled-cmd",
      });
      const hRes = await coordinator.dispatchNextQueued({
        expectedItemId: hItem.id,
        turnId: "turn-h-1",
      });
      expect(hRes).toEqual({ ok: true, reason: "handled" });
      expect(coordinator.getSnapshot().followUp).toHaveLength(0);
      expect(
        events.find(
          (e) => e.type === "turn.done" && "turnId" in e && e.turnId === "turn-h-1",
        ),
      ).toMatchObject({ status: "completed" });

      // 2. No-start return (session.prompt returns without emitting started or handled)
      const origPrompt = session.prompt.bind(session);
      session.prompt = async () => undefined;
      const nsItem = coordinator.enqueueFollowUp({ id: "ns-1", text: "no start" });
      const nsRes = await coordinator.dispatchNextQueued({
        expectedItemId: nsItem.id,
        turnId: "turn-ns-1",
      });
      session.prompt = origPrompt;

      expect(nsRes).toEqual({ ok: false, reason: "NO_START_SETTLED" });
      expect(coordinator.getSnapshot().paused).toBe(true);
      expect(coordinator.getSnapshot().followUp[0]?.status).toBe("queued");
      expect(
        events.find(
          (e) => e.type === "turn.done" && "turnId" in e && e.turnId === "turn-ns-1",
        ),
      ).toMatchObject({ status: "failed" });

      // 3. Valid reorder of queued items preserves paused: true
      const q2 = coordinator.enqueueFollowUp({ id: "ns-2", text: "second" });
      const reordered = coordinator.reorderQueue([q2.id, nsItem.id]);
      expect(reordered.ok).toBe(true);
      expect(reordered.items.map((i) => i.id)).toEqual([q2.id, nsItem.id]);
      expect(coordinator.isPaused()).toBe(true);
    } finally {
      session.dispose();
    }
  });

  const imageRollbackCases = [
    {
      name: "small valid PNG (no resize triggered)",
      caseId: "small-png",
      width: 16,
      height: 16,
      modelInput: ["text", "image"] as ("text" | "image")[],
      inputLimits: undefined,
      expectedImagesAfterResume: 1,
      assertTextMutation: (userText: string) => {
        expect(userText).toContain("[probe]");
        expect(userText).not.toContain("Multiply coordinates");
        expect(userText).not.toContain("[Image omitted:");
      },
    },
    {
      name: "real 3200x800 PNG (real Photon resize to 2000x500 + coordinate-scaling text mutation)",
      caseId: "resized-3200x800-png",
      width: 3200,
      height: 800,
      modelInput: ["text", "image"] as ("text" | "image")[],
      inputLimits: undefined,
      expectedImagesAfterResume: 1,
      assertTextMutation: (userText: string) => {
        expect(userText).toContain("[probe]");
        expect(userText).toContain("original 3200x800, displayed at 2000x500");
      },
    },
    {
      name: "image omitted (text-only model omitting image attachment)",
      caseId: "omitted-image",
      width: 16,
      height: 16,
      modelInput: ["text"] as ("text" | "image")[],
      inputLimits: { images: { resize: { maxBytes: 1 } } },
      expectedImagesAfterResume: 0,
      assertTextMutation: (userText: string) => {
        expect(userText).toContain("[probe]");
        expect(userText).toContain("[Image omitted:");
      },
    },
  ] as const;

  for (const tc of imageRollbackCases) {
    it(`P1 #3 entryId-ownership rollback across real Pi image processing: ${tc.name}`, async () => {
      const wsDir = makeTempDir(`navis-r11-img-${tc.caseId}-`);
      const providerName = `r11-img-${tc.caseId}`;
      const faux = fauxProvider({
        provider: providerName,
        api: `${providerName}-api`,
        models: [
          {
            id: "faux-img-model",
            name: "Faux Image Model",
            input: [...tc.modelInput],
            ...(tc.inputLimits ? { inputLimits: tc.inputLimits } : {}),
            contextWindow: 128_000,
            maxTokens: 4096,
          },
        ],
      });
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      runtime.registerNativeProvider(faux.provider);
      await runtime.setRuntimeApiKey(providerName, "test-lease-token");
      const model = runtime.getPhysicalModel(providerName, "faux-img-model")!;

      let capturedModelInput: {
        userCount: number;
        imageCount: number;
        userTexts: string[];
      } | null = null;
      faux.setResponses([
        (context) => {
          capturedModelInput = countUserNodesAndImages(context.messages);
          return fauxAssistantMessage(`Answered ${tc.caseId}`);
        },
      ]);

      const { sessionManager } = openNavisSessionManager({
        sessionId: `sess-r11-${tc.caseId}`,
        workspaceDir: wsDir,
        rootDir: wsDir,
      });

      const loader = new DefaultResourceLoader({
        cwd: wsDir,
        agentDir: wsDir,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      });
      await loader.reload();

      const { session } = await createAgentSession({
        cwd: wsDir,
        agentDir: wsDir,
        modelRuntime: runtime,
        model,
        noTools: "builtin",
        resourceLoader: loader,
        sessionManager,
        settingsManager: SettingsManager.inMemory({
          compaction: { enabled: false },
          images: { autoResize: true },
        }),
      });

      const pngBase64 = makeSolidPngBase64(tc.width, tc.height);
      const imageAttachment: ImageContent = {
        type: "image",
        data: pngBase64,
        mimeType: "image/png",
      };

      try {
        // Block real Pi `_validateModelAndAuth()` on the first attempt!
        const authEntered = createDeferred<void>();
        const authRelease = createDeferred<void>();
        const origHasConfiguredAuth = runtime.hasConfiguredAuth.bind(runtime);
        const origCheckAuth = runtime.checkAuth.bind(runtime);
        let delayNextAuth = true;
        runtime.hasConfiguredAuth = (pid: string) =>
          delayNextAuth ? false : origHasConfiguredAuth(pid);
        runtime.checkAuth = async (pid: string, opts) => {
          if (delayNextAuth) {
            delayNextAuth = false;
            authEntered.resolve();
            await authRelease.promise;
            return origCheckAuth(pid, opts);
          }
          return origCheckAuth(pid, opts);
        };

        const events: PiWorkerEvent[] = [];
        const coordinator = new NavisQueueCoordinator({
          sessionId: `sess-r11-${tc.caseId}`,
          session,
          sessionManager,
          emitEvent: (ev) => events.push(ev),
          resolveQueuedAttachments: async (atts) => ({
            note: "",
            images: atts?.length ? [imageAttachment] : undefined,
          }),
        });

        // Also inject a post-leak concurrent `custom` entry during cancelled unwind to verify replay!
        let injectedPostLeakCustom = false;
        const unsubPostLeakInjector = session.subscribe((ev) => {
          if (
            !injectedPostLeakCustom &&
            ev.type === "message_end" &&
            ev.message.role === "assistant" &&
            ev.message.stopReason === "aborted"
          ) {
            injectedPostLeakCustom = true;
            sessionManager.appendCustomEntry("navis.post_leak_custom", {
              caseId: tc.caseId,
              survives: true,
            });
          }
        });

        const item = coordinator.enqueueFollowUp({
          id: `item-${tc.caseId}`,
          text: "[probe]",
          attachments: [`uploads/${tc.caseId}.png`],
        });

        // 1. Dispatch -> enters delayed auth wait
        const dispatchPromise = coordinator.dispatchNextQueued({
          expectedItemId: item.id,
          turnId: `turn-cancel-${tc.caseId}`,
        });
        await authEntered.promise;

        // Concurrent legitimate `custom` entry written during auth wait!
        const concurrentCustomId = sessionManager.appendCustomEntry(
          "navis.concurrent_note",
          { caseId: tc.caseId, keep: true },
        );

        // 2. Stop during delayed auth wait, then release auth!
        await coordinator.abortTurn();
        authRelease.resolve();
        const cancelRes = await dispatchPromise;
        unsubPostLeakInjector();

        expect(cancelRes).toEqual({ ok: false, reason: "cancelled" });
        expect(faux.state.callCount).toBe(0);

        // 3. Reopen disk SessionManager after cancel -> verify leaf, 0 leaked user messages, concurrent custom survives!
        const leafAfterCancel = sessionManager.getLeafId();
        const reopenedAfterCancel = openNavisSessionManager({
          sessionId: `sess-r11-${tc.caseId}`,
          workspaceDir: wsDir,
          rootDir: wsDir,
          savedActiveLeafId: leafAfterCancel,
        });
        expect(reopenedAfterCancel.sessionManager.getLeafId()).toBe(leafAfterCancel);
        const branchAfterCancel = reopenedAfterCancel.sessionManager.getBranch();
        const cancelMessages = branchAfterCancel
          .filter((e) => e.type === "message")
          .map((e) => e.message);
        const cancelCounts = countUserNodesAndImages(cancelMessages);
        expect(cancelCounts.userCount).toBe(0);
        expect(cancelCounts.imageCount).toBe(0);
        expect(
          branchAfterCancel.some(
            (e) => e.type === "custom" && e.id === concurrentCustomId,
          ),
        ).toBe(true);
        expect(
          branchAfterCancel.some(
            (e) =>
              e.type === "custom" && e.customType === "navis.post_leak_custom",
          ),
        ).toBe(true);

        // 4. Explicit resume -> model receives strictly 1 user message & exact image count (1 or 0)!
        expect(coordinator.resumeQueue()).toEqual({ ok: true });
        const resumeRes = await coordinator.dispatchNextQueued({
          expectedItemId: item.id,
          turnId: `turn-resume-${tc.caseId}`,
        });
        expect(resumeRes).toEqual({ ok: true });
        expect(faux.state.callCount).toBe(1);
        expect(capturedModelInput).not.toBeNull();
        expect(capturedModelInput!.userCount).toBe(1);
        expect(capturedModelInput!.imageCount).toBe(tc.expectedImagesAfterResume);
        tc.assertTextMutation(capturedModelInput!.userTexts[0]!);

        // 5. Reopen disk SessionManager after resume -> assert leaf, timeline, model input by node count & image count!
        const leafAfterResume = sessionManager.getLeafId();
        const reopenedAfterResume = openNavisSessionManager({
          sessionId: `sess-r11-${tc.caseId}`,
          workspaceDir: wsDir,
          rootDir: wsDir,
          savedActiveLeafId: leafAfterResume,
        });
        expect(reopenedAfterResume.sessionManager.getLeafId()).toBe(leafAfterResume);
        const branchAfterResume = reopenedAfterResume.sessionManager.getBranch();
        expect(
          branchAfterResume.some(
            (e) => e.type === "custom" && e.id === concurrentCustomId,
          ),
        ).toBe(true);
        expect(
          branchAfterResume.some(
            (e) =>
              e.type === "custom" && e.customType === "navis.post_leak_custom",
          ),
        ).toBe(true);

        const timelineMessages = branchAfterResume
          .filter((e) => e.type === "message")
          .map((e) => e.message);
        const timelineCounts = countUserNodesAndImages(timelineMessages);
        expect(timelineCounts.userCount).toBe(1);
        expect(timelineCounts.imageCount).toBe(tc.expectedImagesAfterResume);

        const reopenedContext =
          reopenedAfterResume.sessionManager.buildSessionContext();
        const contextCounts = countUserNodesAndImages(reopenedContext.messages);
        expect(contextCounts.userCount).toBe(1);
        expect(contextCounts.imageCount).toBe(tc.expectedImagesAfterResume);
        tc.assertTextMutation(contextCounts.userTexts[0]!);
      } finally {
        session.dispose();
      }
    });
  }

  it("P1 #4: detects assistant stopReason='error' (400 Bad Request) when prompt() resolves normally, emits single turn.done(failed), pauses queue, and does not dispatch msg2 or replay msg1", async () => {
    const cwd = makeTempDir("navis-r11-err400-");
    const { faux, runtime, model } = await createRealFauxRuntime("r11-err400");
    faux.setResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "400 Bad Request: invalid prompt schema",
      }),
      fauxAssistantMessage("msg2 must never be dispatched automatically"),
    ]);

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
    });
    await loader.reload();

    const sm = SessionManager.inMemory(cwd);
    const { session } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager: sm,
      settingsManager: SettingsManager.inMemory({
        compaction: { enabled: false },
        retry: { enabled: true, maxRetries: 2, baseDelayMs: 5 },
      }),
    });

    try {
      const events: PiWorkerEvent[] = [];
      const coordinator = new NavisQueueCoordinator({
        sessionId: "sess-r11-err400",
        session,
        sessionManager: sm,
        emitEvent: (ev) => events.push(ev),
      });

      const msg1 = coordinator.enqueueFollowUp({
        id: "msg-1",
        text: "first queued message",
      });
      const msg2 = coordinator.enqueueFollowUp({
        id: "msg-2",
        text: "second queued message",
      });

      const res1 = await coordinator.dispatchNextQueued({
        expectedItemId: msg1.id,
        turnId: "turn-err400-1",
      });

      expect(res1.ok).toBe(false);
      expect(faux.state.callCount).toBe(1);
      expect(coordinator.isPaused()).toBe(true);

      // Strictly ONE turn.done(failed) with the 400 error message
      const turn1Dones = events.filter(
        (e) => e.type === "turn.done" && "turnId" in e && e.turnId === "turn-err400-1",
      );
      expect(turn1Dones).toHaveLength(1);
      expect(turn1Dones[0]).toMatchObject({
        type: "turn.done",
        turnId: "turn-err400-1",
        status: "failed",
        error: "400 Bad Request: invalid prompt schema",
      });

      // msg1 was already started and MUST NOT be replayed/re-queued; msg2 stays queued under paused: true
      const snap = coordinator.getSnapshot();
      expect(snap.paused).toBe(true);
      expect(snap.followUp.map((i) => i.id)).toEqual([msg2.id]);
      expect(snap.followUp[0]?.status).toBe("queued");

      // Attempting to dispatch msg2 while paused is rejected (zero extra model calls)
      const blockedMsg2 = await coordinator.dispatchNextQueued({
        expectedItemId: msg2.id,
        turnId: "turn-err400-2",
      });
      expect(blockedMsg2).toEqual({ ok: false, reason: "QUEUE_PAUSED" });
      expect(faux.state.callCount).toBe(1);
    } finally {
      session.dispose();
    }
  });

  it("P1 #4: emits single turn.done(completed) after transient error auto-retry succeeds, and single turn.done(failed) + pause when retries exhaust", async () => {
    // Subcase A: transient 503 retries and succeeds -> strictly 1 turn.done(completed), queue stays unpaused
    {
      const cwd = makeTempDir("navis-r11-retry-ok-");
      const { faux, runtime, model } = await createRealFauxRuntime("r11-retry-ok");
      faux.setResponses([
        fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "503 Service Unavailable",
        }),
        fauxAssistantMessage("Recovered cleanly on retry"),
      ]);

      const loader = new DefaultResourceLoader({
        cwd,
        agentDir: cwd,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      });
      await loader.reload();

      const sm = SessionManager.inMemory(cwd);
      const { session } = await createAgentSession({
        cwd,
        agentDir: cwd,
        modelRuntime: runtime,
        model,
        noTools: "builtin",
        resourceLoader: loader,
        sessionManager: sm,
        settingsManager: SettingsManager.inMemory({
          compaction: { enabled: false },
          retry: { enabled: true, maxRetries: 2, baseDelayMs: 5 },
        }),
      });

      try {
        const events: PiWorkerEvent[] = [];
        const coordinator = new NavisQueueCoordinator({
          sessionId: "sess-r11-retry-ok",
          session,
          sessionManager: sm,
          emitEvent: (ev) => events.push(ev),
        });

        const msg1 = coordinator.enqueueFollowUp({ id: "retry-1", text: "first" });
        const msg2 = coordinator.enqueueFollowUp({ id: "retry-2", text: "second" });

        const res = await coordinator.dispatchNextQueued({
          expectedItemId: msg1.id,
          turnId: "turn-retry-ok-1",
        });

        expect(res).toEqual({ ok: true });
        expect(faux.state.callCount).toBe(2);
        expect(coordinator.isPaused()).toBe(false);
        expect(coordinator.getSnapshot().followUp.map((i) => i.id)).toEqual([
          msg2.id,
        ]);

        const turnDones = events.filter(
          (e) =>
            e.type === "turn.done" &&
            "turnId" in e &&
            e.turnId === "turn-retry-ok-1",
        );
        expect(turnDones).toHaveLength(1);
        expect(turnDones[0]).toMatchObject({
          type: "turn.done",
          turnId: "turn-retry-ok-1",
          status: "completed",
        });
      } finally {
        session.dispose();
      }
    }

    // Subcase B: transient 503 exhausts retries -> strictly 1 turn.done(failed), paused: true, msg2 not dispatched
    {
      const cwd = makeTempDir("navis-r11-retry-exhaust-");
      const { faux, runtime, model } =
        await createRealFauxRuntime("r11-retry-exhaust");
      faux.setResponses([
        fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "503 Service Unavailable",
        }),
        fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "503 Service Unavailable",
        }),
      ]);

      const loader = new DefaultResourceLoader({
        cwd,
        agentDir: cwd,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      });
      await loader.reload();

      const sm = SessionManager.inMemory(cwd);
      const { session } = await createAgentSession({
        cwd,
        agentDir: cwd,
        modelRuntime: runtime,
        model,
        noTools: "builtin",
        resourceLoader: loader,
        sessionManager: sm,
        settingsManager: SettingsManager.inMemory({
          compaction: { enabled: false },
          retry: { enabled: true, maxRetries: 1, baseDelayMs: 5 },
        }),
      });

      try {
        const events: PiWorkerEvent[] = [];
        const coordinator = new NavisQueueCoordinator({
          sessionId: "sess-r11-retry-exhaust",
          session,
          sessionManager: sm,
          emitEvent: (ev) => events.push(ev),
        });

        const msg1 = coordinator.enqueueFollowUp({ id: "ex-1", text: "first" });
        const msg2 = coordinator.enqueueFollowUp({ id: "ex-2", text: "second" });

        const res = await coordinator.dispatchNextQueued({
          expectedItemId: msg1.id,
          turnId: "turn-retry-ex-1",
        });

        expect(res.ok).toBe(false);
        expect(faux.state.callCount).toBe(2);
        expect(coordinator.isPaused()).toBe(true);
        expect(coordinator.getSnapshot().followUp.map((i) => i.id)).toEqual([
          msg2.id,
        ]);

        const turnDones = events.filter(
          (e) =>
            e.type === "turn.done" &&
            "turnId" in e &&
            e.turnId === "turn-retry-ex-1",
        );
        expect(turnDones).toHaveLength(1);
        expect(turnDones[0]).toMatchObject({
          type: "turn.done",
          turnId: "turn-retry-ex-1",
          status: "failed",
          error: "503 Service Unavailable",
        });
      } finally {
        session.dispose();
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/*  R20: Dual Concurrent Same-Profile Isolated ModelRuntimes                  */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R20: Per-Task Isolated ModelRuntime & Lease Token Tracking", () => {
  it("isolates two concurrent tasks sharing the same profileId across token rotation & revocation", async () => {
    const mgrA = await createScopedLeaseModelManager("sess-1:task-A");
    const mgrB = await createScopedLeaseModelManager("sess-1:task-B");

    try {
      const modelA = await mgrA.upsertLeasedEndpoint(
        {
          profileId: "shared-prof",
          provider: "openai",
          protocol: "openai-chat",
          model: "gpt-4o",
          proxyBaseUrl: "http://127.0.0.1:19999/proxy/shared-prof",
          leaseToken: "tok-A-init",
        },
        "sess-1",
      );
      const modelB = await mgrB.upsertLeasedEndpoint(
        {
          profileId: "shared-prof",
          provider: "openai",
          protocol: "openai-chat",
          model: "gpt-4o",
          proxyBaseUrl: "http://127.0.0.1:19999/proxy/shared-prof",
          leaseToken: "tok-B-init",
        },
        "sess-2",
      );

      // Rotate and then revoke Task B's credential!
      await mgrB.rotateLeaseToken("shared-prof", "tok-B-rotated");
      // Also register a fallback profile + keyless local sentinel on Task B
      await mgrB.upsertLeasedEndpoint({
        profileId: "fallback-prof",
        provider: "anthropic",
        protocol: "anthropic",
        model: "claude-sonnet",
        proxyBaseUrl: "http://127.0.0.1:19999/proxy/fallback-prof",
        leaseToken: "tok-B-fallback",
      });
      await mgrB.upsertLeasedEndpoint({
        profileId: "ollama-local",
        provider: "ollama",
        protocol: "openai-chat",
        model: "llama3",
        proxyBaseUrl: "http://127.0.0.1:11434/v1",
        leaseToken: KEYLESS_LOCAL_MODEL_SENTINEL,
      });

      await mgrB.revokeProfileCredential("shared-prof");

      // Task A MUST remain 100% unaffected: exact token, exact X-Navis-Session-Id header!
      const authA = await mgrA.getRuntime().getAuth(modelA);
      expect(authA?.auth.apiKey).toBe("tok-A-init");
      expect(authA?.auth.headers?.["X-Navis-Session-Id"]).toBe("sess-1");

      // Task B's shared-prof is revoked, while its issuedLeaseTokens tracked all real tokens (not sentinel)
      const authB = await mgrB.getRuntime().getAuth(modelB);
      expect(authB).toBeUndefined();
      expect(mgrB.getIssuedLeaseTokens().sort()).toEqual(
        ["tok-B-fallback", "tok-B-init", "tok-B-rotated"].sort(),
      );
    } finally {
      await mgrA.dispose();
      await mgrB.dispose();
    }
  });
});

/* -------------------------------------------------------------------------- */
/*  R21: 4 Consecutive Init Failures + Revocation Retry -> 5th Task Succeeds  */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R21: Subagent Init Failures, Partial Lease Rollback & Revocation Retry Queue", () => {
  it("releases all slots & retries failed lease revocations across 4 consecutive failures so 5th task succeeds", async () => {
    const cwd = makeTempDir("navis-r21-");
    const activeServerLeases = new Set<string>();
    const revocationFailures: Array<{ taskScope: string; attempt: number }> = [];
    let failRevocationOnce = true;
    let attemptIndex = 0;

    const orchestrator = new PiSubagentOrchestrator({
      sessionId: "sess-r21",
      rootDir: cwd,
      backendMode: "local",
      ephemeralAgentDir: cwd,
      maxConcurrent: 4,
      getBaseSystemPrompt: () => "Subagent",
      trustedReadOnlyExternalMcpTools: new Set(),
      getPolicyContext: () => ({ permissionMode: "ask", executionMode: "local" }),
      getToolAnnotations: () => undefined,
      validateToolInputSchema: (_n, c) => ({
        ok: true,
        value: c as Record<string, unknown>,
      }),
      validateToolPolicyBounds: () => ({ ok: true }),
      parentApprovalWaiter: new InMemoryApprovalWaiter(),
      alwaysAllowedTools: new Set(),
      deniedToolCallIds: new Set(),
      emit: () => undefined,
      resolveRoleEndpoint: async (_role, opts) => {
        attemptIndex += 1;
        const idx = attemptIndex;
        const modelTok = `tok-model-${idx}`;
        activeServerLeases.add(modelTok);
        opts.onLeaseIssued(modelTok);

        // Failure 1: partial lease failure (model lease issued, MCP lease fails -> must roll back modelTok!)
        if (idx === 1) {
          throw new Error("Simulated MCP lease issuance failure");
        }

        const faux = fauxProvider({
          provider: `r21-p-${idx}`,
          api: `r21-api-${idx}`,
          models: [{ id: "m1", name: "M1", contextWindow: 64_000, maxTokens: 2048 }],
        });
        faux.setResponses([fauxAssistantMessage("Fifth task succeeded!")]);

        return {
          endpoint: {
            profileId: `p-${idx}`,
            provider: `r21-p-${idx}`,
            protocol: "openai-chat",
            model: "m1",
            proxyBaseUrl: `http://127.0.0.1:1/proxy/p-${idx}`,
            leaseToken: modelTok,
          },
          thinkingLevel: "off",
          configureModelRuntime: async (manager) => {
            const rt = manager.getRuntime();
            rt.registerNativeProvider(faux.provider);
            await rt.setRuntimeApiKey(`r21-p-${idx}`, modelTok);
            return rt.getPhysicalModel(`r21-p-${idx}`, "m1")!;
          },
        };
      },
      createApprovalExtension: ({ approvalHandle, getExpectedLoadGeneration }) => {
        // Failure 2: R19 approval extension factory throws
        if (attemptIndex === 2) {
          return {
            name: NAVIS_APPROVAL_EXTENSION_NAME,
            factory: () => {
              throw new Error("Injected approval init failure");
            },
          };
        }
        return {
          name: NAVIS_APPROVAL_EXTENSION_NAME,
          factory: (pi) => {
            pi.on("tool_call", async () => undefined);
            approvalHandle.markRegistered(getExpectedLoadGeneration());
          },
        };
      },
      buildSubagentToolDefinitions: ({ role }) => {
        // Failure 3: R09 tool mismatch (returns vm-tagged tools on local backend!)
        if (attemptIndex === 3) {
          return makeControlledToolsForRole(role, "vm", []);
        }
        return makeControlledToolsForRole(role, "local", []);
      },
      revokeTaskScopeLeases: async (_taskScope, tokens) => {
        if (failRevocationOnce) {
          failRevocationOnce = false;
          throw new Error("Transient daemon disconnect during revoke");
        }
        for (const t of tokens) {
          activeServerLeases.delete(t);
        }
      },
      onLeaseRevocationFailed: (info) => {
        revocationFailures.push({
          taskScope: info.taskScope,
          attempt: info.attempt,
        });
      },
    });

    // Failure 1: partial lease failure (also triggers transient revoke error -> retried immediately!)
    await expect(
      orchestrator.runSubagent({
        role: "Explore",
        description: "f1",
        prompt: "p1",
      }),
    ).rejects.toThrow(/MCP lease issuance failure/);

    // Failure 2: R19 approval init failure
    await expect(
      orchestrator.runSubagent({
        role: "Explore",
        description: "f2",
        prompt: "p2",
      }),
    ).rejects.toThrow(ApprovalExtensionInitError);

    // Failure 3: R09 tool origin mismatch
    await expect(
      orchestrator.runSubagent({
        role: "Explore",
        description: "f3",
        prompt: "p3",
      }),
    ).rejects.toThrow(/origin mismatch/);

    // Failure 4: pre-aborted signal during init
    const ac4 = new AbortController();
    ac4.abort();
    await expect(
      orchestrator.runSubagent({
        role: "Explore",
        description: "f4",
        prompt: "p4",
        signal: ac4.signal,
      }),
    ).rejects.toThrow(/aborted/i);

    expect(orchestrator.getActiveSlotCount()).toBe(0);
    expect(revocationFailures.length).toBeGreaterThanOrEqual(1);
    expect(activeServerLeases.size).toBe(0);

    // 5th task MUST immediately acquire a slot and succeed!
    const res5 = await orchestrator.runSubagent({
      role: "Explore",
      description: "task-5",
      prompt: "Run task 5",
    });
    expect(res5.status).toBe("done");
    expect(res5.summary).toBe("Fifth task succeeded!");
    expect(orchestrator.getActiveSlotCount()).toBe(0);
    expect(activeServerLeases.size).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/*  R22: All 8 Subagent Terminal Outcomes (Real Pi + fauxProvider)            */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R22: Explicit Subagent Terminal Outcome Matrix (Real Pi 1.10.0)", () => {
  async function runScenario(
    responses: Array<AssistantMessage | (() => AssistantMessage)>,
    opts?: {
      maxRetries?: number;
      noAssistantMessage?: boolean;
      cancelDuringRun?: boolean;
    },
  ) {
    const cwd = makeTempDir("navis-r22-");
    const events: PiWorkerEvent[] = [];
    const faux = fauxProvider({
      provider: "r22-faux",
      api: "r22-faux-api",
      models: [{ id: "m1", name: "M1", contextWindow: 64_000, maxTokens: 2048 }],
    });
    faux.setResponses(responses);

    const orchestrator = new PiSubagentOrchestrator({
      sessionId: "sess-r22",
      rootDir: cwd,
      backendMode: "local",
      ephemeralAgentDir: cwd,
      settingsManager: SettingsManager.inMemory({
        compaction: { enabled: false },
        retry: {
          enabled: (opts?.maxRetries ?? 2) > 0,
          maxRetries: opts?.maxRetries ?? 2,
          baseDelayMs: 5,
        },
      }),
      getBaseSystemPrompt: () => "Subagent",
      trustedReadOnlyExternalMcpTools: new Set(),
      getPolicyContext: () => ({ permissionMode: "bypass", executionMode: "local" }),
      getToolAnnotations: () => undefined,
      validateToolInputSchema: (_n, c) => ({
        ok: true,
        value: c as Record<string, unknown>,
      }),
      validateToolPolicyBounds: () => ({ ok: true }),
      parentApprovalWaiter: new InMemoryApprovalWaiter(),
      alwaysAllowedTools: new Set(),
      deniedToolCallIds: new Set(),
      emit: (ev) => events.push(ev),
      resolveRoleEndpoint: async () => ({
        endpoint: {
          profileId: "p-r22",
          provider: "r22-faux",
          protocol: "openai-chat",
          model: "m1",
          proxyBaseUrl: "http://127.0.0.1:1/proxy/p-r22",
          leaseToken: "tok-r22",
        },
        thinkingLevel: "off",
        configureModelRuntime: async (manager) => {
          const rt = manager.getRuntime();
          rt.registerNativeProvider(faux.provider);
          await rt.setRuntimeApiKey("r22-faux", "tok-r22");
          return rt.getPhysicalModel("r22-faux", "m1")!;
        },
      }),
      buildSubagentToolDefinitions: ({ role }) =>
        makeControlledToolsForRole(role, "local", []),
      revokeTaskScopeLeases: async () => undefined,
      onChildSessionCreated: ({ session, taskId }) => {
        if (opts?.noAssistantMessage) {
          session.prompt = async () => undefined;
        }
        if (opts?.cancelDuringRun) {
          const origPrompt = session.prompt.bind(session);
          session.prompt = async (text, pOpts) => {
            orchestrator.stopTask(taskId);
            return origPrompt(text, pOpts);
          };
        }
      },
    });

    const result = await orchestrator.runSubagent({
      role: "Explore",
      description: "r22-case",
      prompt: "Execute",
    });
    const doneEvents = events.filter((e) => e.type === "subagent.done");
    expect(doneEvents).toHaveLength(1);
    return { result, doneEvent: doneEvents[0]! };
  }

  it("1. non-retryable 400 error -> status: error (never Subagent completed.)", async () => {
    const { result, doneEvent } = await runScenario([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "400 Bad Request: invalid_request_error",
      }),
    ]);
    expect(result.status).toBe("error");
    expect(result.summary).toContain("400 Bad Request");
    expect(result.summary).not.toContain("Subagent completed.");
    expect(doneEvent).toMatchObject({ status: "error" });
  });

  it("2. retries exhausted (503 x3) -> status: error with single subagent.done", async () => {
    const err503 = () =>
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "503 Service Unavailable overloaded",
      });
    const { result, doneEvent } = await runScenario([err503, err503, err503], {
      maxRetries: 2,
    });
    expect(result.status).toBe("error");
    expect(result.summary).toContain("503");
    expect(doneEvent).toMatchObject({ status: "error" });
  });

  it("3. transient 503 then retry succeeds -> status: done", async () => {
    const { result, doneEvent } = await runScenario(
      [
        fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "503 Service Unavailable overloaded",
        }),
        fauxAssistantMessage("Recovered cleanly"),
      ],
      { maxRetries: 2 },
    );
    expect(result.status).toBe("done");
    expect(result.summary).toBe("Recovered cleanly");
    expect(doneEvent).toMatchObject({ status: "done" });
  });

  it("4. prior text on earlier turn + final stopReason=error -> status: error (never reuses stale text!)", async () => {
    const { result, doneEvent } = await runScenario([
      fauxAssistantMessage([
        { type: "text", text: "Earlier partial thought" },
        fauxToolCall("read", { path: "a.txt" }),
      ]),
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "400 Context failure on final turn",
      }),
    ]);
    expect(result.status).toBe("error");
    expect(result.summary).not.toContain("Earlier partial thought");
    expect(result.summary).toContain("400 Context failure");
    expect(doneEvent).toMatchObject({ status: "error" });
  });

  it("5. stopReason=length with partial text -> status: truncated (truncated: true, incomplete: true)", async () => {
    const { result, doneEvent } = await runScenario([
      fauxAssistantMessage("Partial report body...", { stopReason: "length" }),
    ]);
    expect(result.status).toBe("truncated");
    expect(result.truncated).toBe(true);
    expect(result.incomplete).toBe(true);
    expect(result.stopReason).toBe("length");
    expect(result.summary).toContain("Partial report body...");
    expect(doneEvent).toMatchObject({
      status: "truncated",
      truncated: true,
      incomplete: true,
      stopReason: "length",
    });
  });

  it("6. stopReason=length with empty text -> status: error (never done)", async () => {
    const { result, doneEvent } = await runScenario([
      fauxAssistantMessage("", { stopReason: "length" }),
    ]);
    expect(result.status).toBe("error");
    expect(result.truncated).toBe(true);
    expect(result.summary).not.toContain("Subagent completed.");
    expect(doneEvent).toMatchObject({ status: "error", stopReason: "length" });
  });

  it("7. missing final assistant message -> status: error", async () => {
    const { result, doneEvent } = await runScenario([], {
      noAssistantMessage: true,
    });
    expect(result.status).toBe("error");
    expect(result.summary).toContain("missing assistant message_end");
    expect(doneEvent).toMatchObject({ status: "error" });
  });

  it("8. user cancel -> status: stopped with single subagent.done", async () => {
    const { result, doneEvent } = await runScenario(
      [fauxAssistantMessage("Should not complete")],
      { cancelDuringRun: true },
    );
    expect(result.status).toBe("stopped");
    expect(doneEvent).toMatchObject({ status: "stopped" });
  });
});

/* -------------------------------------------------------------------------- */
/*  R23 + Round 5: Real Pi 1.10.0 streamFunction & sdk.js:289-290 Preservation*/
/* -------------------------------------------------------------------------- */

describe("Phase 0 R23 + Round 5: Real Pi streamFunction Guard & Compaction Auth Preservation", () => {
  it("preserves Pi sdk.js:289-290 WeakMap identity so real session.compact() keeps native runtime auth, AND preserves custom symbol metadata when wrapping agent.streamFunction", async () => {
    const cwd = makeTempDir("navis-r23-compact-");
    const { faux, runtime, model } = await createRealFauxRuntime("r23-compact");
    const getAuthCalls: string[] = [];
    const origGetAuth = runtime.getAuth.bind(runtime);
    runtime.getAuth = (async (target: unknown, overrides?: unknown) => {
      const id =
        typeof target === "string"
          ? target
          : (target as { provider?: string }).provider ?? "unknown";
      getAuthCalls.push(id);
      return origGetAuth(target as Model<Api>, overrides as never);
    }) as typeof runtime.getAuth;

    faux.setResponses([
      fauxAssistantMessage("Summary of earlier turns"),
      fauxAssistantMessage("Turn prefix summary"),
    ]);

    const sm = SessionManager.inMemory(cwd);
    for (let i = 0; i < 6; i++) {
      sm.appendMessage({
        role: "user",
        content: `Long user message ${i}: ${"detail ".repeat(400)}`,
        timestamp: i * 2 + 1,
      });
      sm.appendMessage(
        fauxAssistantMessage(`Long assistant reply ${i}: ${"answer ".repeat(400)}`, {
          timestamp: i * 2 + 2,
        }),
      );
    }

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
    });
    await loader.reload();

    const { session } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager: sm,
      settingsManager: SettingsManager.inMemory({
        compaction: { enabled: true, keepRecentTokens: 200, reserveTokens: 200 },
      }),
    });

    try {
      const originalStreamFunctionRef = session.agent.streamFunction;
      const guard = createAttemptCancellationGuard();
      const installed = installStreamCancellationGuard(session, guard);

      // Default mode wraps modelRuntime so `session.agent.streamFunction` keeps exact sdk.js:290 WeakMap reference!
      expect(installed.mode).toBe("modelRuntime");
      expect(session.agent.streamFunction).toBe(originalStreamFunctionRef);

      getAuthCalls.length = 0;
      const compactionResult = await session.compact("Keep key details");
      expect(compactionResult.summary).toContain("Summary of earlier turns");
      // Because sdk.js:290 WeakMap marker stayed intact, `_getSummarizationRequestAuth` skipped pre-resolving getAuth;
      // getAuth was called ONLY once per stream call (inside modelRuntime.prepareRequest), ZERO extra pre-resolution calls!
      expect(faux.state.callCount).toBeGreaterThanOrEqual(1);
      expect(getAuthCalls).toHaveLength(faux.state.callCount);
      installed.restore();

      // Also verify `agentStreamFunction` mode preserves own string + symbol metadata and NEVER invokes underlying when cancelled!
      const customMarker = Symbol("customStreamMarker");
      let underlyingSpyCalls = 0;
      const customSpy = Object.assign(
        ((_m: Model<Api>, _c: unknown, _o?: unknown) => {
          underlyingSpyCalls += 1;
          return originalStreamFunctionRef(_m, _c as never, _o as never);
        }) as typeof session.agent.streamFunction,
        {
          [customMarker]: "preserved-symbol-value",
          customTag: "preserved-string-value",
        },
      );
      session.agent.streamFunction = customSpy;

      const guard2 = createAttemptCancellationGuard();
      const installed2 = installStreamCancellationGuard(session, guard2, {
        target: "agentStreamFunction",
      });
      expect(
        (session.agent.streamFunction as unknown as Record<symbol, unknown>)[
          customMarker
        ],
      ).toBe("preserved-symbol-value");
      expect(
        (session.agent.streamFunction as unknown as Record<string, unknown>)
          .customTag,
      ).toBe("preserved-string-value");

      guard2.cancel("Cancelled before stream");
      const abortedStream = await session.agent.streamFunction(
        model,
        normalizeContext({ messages: [] }),
        {},
      );
      const finalMsg = await abortedStream.result();
      expect(finalMsg.stopReason).toBe("aborted");
      expect(underlyingSpyCalls).toBe(0);
      expect(installed2.getBlockedStreamCalls()).toBe(1);
      installed2.restore();
    } finally {
      session.dispose();
    }
  });

  it("guarantees underlyingStreamCalls === 0, 0 tool calls, single stopped event, and post-exit dispose on both parent abort and stop_task during delayed auth", async () => {
    for (const cancelMode of ["parent-abort", "stop-task"] as const) {
      const cwd = makeTempDir(`navis-r23-${cancelMode}-`);
      let underlyingProviderStreamCalls = 0;
      let underlyingRuntimeStreamCalls = 0;
      let toolExecutions = 0;
      let disposeSawIdle = false;
      let disposeSawNotStreaming = false;
      const events: PiWorkerEvent[] = [];
      const activeLeases = new Set<string>();
      const authEntered = createDeferred<void>();
      const authRelease = createDeferred<void>();
      let capturedTaskId = "";

      const parentAc = new AbortController();

      const orchestrator = new PiSubagentOrchestrator({
        sessionId: "sess-r23",
        rootDir: cwd,
        backendMode: "local",
        ephemeralAgentDir: cwd,
        getBaseSystemPrompt: () => "Subagent",
        trustedReadOnlyExternalMcpTools: new Set(),
        getPolicyContext: () => ({ permissionMode: "bypass", executionMode: "local" }),
        getToolAnnotations: () => undefined,
        validateToolInputSchema: (_n, c) => ({
          ok: true,
          value: c as Record<string, unknown>,
        }),
        validateToolPolicyBounds: () => ({ ok: true }),
        parentApprovalWaiter: new InMemoryApprovalWaiter(),
        alwaysAllowedTools: new Set(),
        deniedToolCallIds: new Set(),
        emit: (ev) => events.push(ev),
        resolveRoleEndpoint: async (_role, opts) => {
          const tok = `tok-r23-${cancelMode}`;
          activeLeases.add(tok);
          opts.onLeaseIssued(tok);
          const faux = fauxProvider({
            provider: `r23-prov-${cancelMode}`,
            api: `r23-api-${cancelMode}`,
            models: [{ id: "m1", name: "M1", contextWindow: 64_000, maxTokens: 2048 }],
          });
          faux.setResponses([
            () => {
              underlyingProviderStreamCalls += 1;
              return fauxAssistantMessage([
                fauxToolCall("read", { path: "must-not-run.txt" }),
              ]);
            },
          ]);

          return {
            endpoint: {
              profileId: "p-r23",
              provider: `r23-prov-${cancelMode}`,
              protocol: "openai-chat",
              model: "m1",
              proxyBaseUrl: "http://127.0.0.1:1/proxy/p-r23",
              leaseToken: tok,
            },
            thinkingLevel: "off",
            configureModelRuntime: async (manager) => {
              const rt = manager.getRuntime();
              rt.registerNativeProvider(faux.provider);
              await rt.setRuntimeApiKey(`r23-prov-${cancelMode}`, tok);

              // Spy underlying ModelRuntime.streamSimple BEFORE guard wraps it!
              const baseStreamSimple = rt.streamSimple.bind(rt);
              rt.streamSimple = (m, ctx, streamOpts) => {
                underlyingRuntimeStreamCalls += 1;
                return baseStreamSimple(m, ctx, streamOpts);
              };

              // Inject real delayed `_validateModelAndAuth()` via `hasConfiguredAuth` -> `checkAuth`!
              const origCheckAuth = rt.checkAuth.bind(rt);
              rt.hasConfiguredAuth = () => false;
              rt.checkAuth = async (providerId, authOpts) => {
                authEntered.resolve();
                await authRelease.promise;
                return origCheckAuth(providerId, authOpts);
              };

              return rt.getPhysicalModel(`r23-prov-${cancelMode}`, "m1")!;
            },
          };
        },
        buildSubagentToolDefinitions: ({ role }) => {
          const execLog: Array<{ name: string; mode: ExecutionMode; args: unknown }> = [];
          const tools = makeControlledToolsForRole(role, "local", execLog);
          return tools.map((t) =>
            tagControlledTool(
              {
                ...t,
                execute: async (...args) => {
                  toolExecutions += 1;
                  return t.execute(...args);
                },
              },
              "local",
            ),
          );
        },
        revokeTaskScopeLeases: async (_scope, tokens) => {
          for (const t of tokens) activeLeases.delete(t);
        },
        onChildSessionCreated: ({ taskId }) => {
          capturedTaskId = taskId;
        },
        onBeforeChildDispose: ({ isStreaming, isIdle }) => {
          disposeSawNotStreaming = !isStreaming;
          disposeSawIdle = isIdle;
        },
      });

      const runPromise = orchestrator.runSubagent({
        role: "Explore",
        description: `R23 ${cancelMode}`,
        prompt: "Run analysis",
        signal: parentAc.signal,
      });

      // Wait until subagent is genuinely paused inside Pi `_validateModelAndAuth()`!
      await authEntered.promise;

      if (cancelMode === "parent-abort") {
        parentAc.abort();
      } else {
        expect(orchestrator.stopTask(capturedTaskId)).toEqual({
          stopped: true,
          taskId: capturedTaskId,
        });
      }

      // Now release auth -> late start must NEVER enter underlying streamSimple or execute any tool!
      authRelease.resolve();
      const result = await runPromise;

      expect(result.status).toBe("stopped");
      expect(underlyingProviderStreamCalls).toBe(0);
      expect(underlyingRuntimeStreamCalls).toBe(0);
      expect(toolExecutions).toBe(0);
      expect(disposeSawNotStreaming).toBe(true);
      expect(disposeSawIdle).toBe(true);
      expect(orchestrator.getActiveSlotCount()).toBe(0);
      expect(activeLeases.size).toBe(0);

      const doneEvents = events.filter((e) => e.type === "subagent.done");
      expect(doneEvents).toHaveLength(1);
      expect(doneEvents[0]).toMatchObject({ status: "stopped" });
    }
  });

  it("honors real Pi 1.10.0 ordering: before_agent_start fires BEFORE preflightResult('started') and Pi catches extension errors (so Gate 1+2+3 enforce 0 stream calls)", async () => {
    const cwd = makeTempDir("navis-r23-order-");
    const { faux, runtime, model } = await createRealFauxRuntime("r23-order");
    let underlyingStreamCalls = 0;
    const baseStreamSimple = runtime.streamSimple.bind(runtime);
    runtime.streamSimple = (m, ctx, opts) => {
      underlyingStreamCalls += 1;
      return baseStreamSimple(m, ctx, opts);
    };
    faux.setResponses([fauxAssistantMessage("Should never run")]);

    const order: string[] = [];
    const caughtExtErrors: string[] = [];
    const guard = createAttemptCancellationGuard();

    const probeExt: InlineExtension = {
      name: "navis-order-probe",
      factory: (pi) => {
        pi.on("before_agent_start", async () => {
          order.push("before_agent_start");
          // Cancel here and also throw to prove Pi catches/records extension throws without halting!
          guard.cancel("cancelled in before_agent_start");
          throw new Error("synthetic extension throw caught by Pi");
        });
      },
    };

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      extensionFactories: [probeExt],
    });
    await loader.reload();

    const { session } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    const installed = installStreamCancellationGuard(session, guard);
    try {
      await session.bindExtensions({
        onError: (err) => caughtExtErrors.push(err.error),
      });

      await session.prompt("hello", {
        expandPromptTemplates: false,
        preflightResult: (res) => {
          order.push(`preflight:${res}`);
          if (res === "started") {
            guard.handleLateStart(session);
          }
        },
      });

      // Real Pi 1.10.0 ordering verified: before_agent_start fires BEFORE preflight:started!
      expect(order).toEqual(["before_agent_start", "preflight:started"]);
      // Pi caught & recorded the extension error instead of halting — Gate 1 + Gate 2 enforced 0 underlying stream calls!
      expect(caughtExtErrors.length).toBeGreaterThanOrEqual(1);
      expect(underlyingStreamCalls).toBe(0);
      expect(faux.state.callCount).toBe(0);
    } finally {
      installed.restore();
      session.dispose();
    }
  });

  it("Standards #1 & #2: aborts guard with DOMException('AbortError') and leaks 0 parent AbortSignal listeners across 6 consecutive completed subagents", async () => {
    // Standards #1: AttemptCancellationGuard aborts with DOMException(..., "AbortError")
    const standaloneGuard = createAttemptCancellationGuard();
    standaloneGuard.cancel("User stopped turn");
    expect(standaloneGuard.signal.aborted).toBe(true);
    expect(standaloneGuard.signal.reason).toBeInstanceOf(DOMException);
    expect((standaloneGuard.signal.reason as DOMException).name).toBe(
      "AbortError",
    );
    expect((standaloneGuard.signal.reason as DOMException).message).toBe(
      "User stopped turn",
    );
    standaloneGuard.dispose();

    // Standards #2: 6 consecutive completed subagents sharing ONE long-lived parent AbortController
    const cwd = makeTempDir("navis-std-listener-");
    const longLivedParentAc = new AbortController();
    const signal = longLivedParentAc.signal;
    const origAdd = signal.addEventListener.bind(signal);
    const origRemove = signal.removeEventListener.bind(signal);
    const activeAbortListeners = new Set<EventListenerOrEventListenerObject>();
    let abortAddCount = 0;
    let abortRemoveCount = 0;

    signal.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === "abort") {
        abortAddCount += 1;
        activeAbortListeners.add(listener);
      }
      return origAdd(type, listener, options);
    }) as typeof signal.addEventListener;

    signal.removeEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => {
      if (type === "abort") {
        abortRemoveCount += 1;
        activeAbortListeners.delete(listener);
      }
      return origRemove(type, listener, options);
    }) as typeof signal.removeEventListener;

    let runIdx = 0;
    const orchestrator = new PiSubagentOrchestrator({
      sessionId: "sess-std-listeners",
      rootDir: cwd,
      backendMode: "local",
      ephemeralAgentDir: cwd,
      getBaseSystemPrompt: () => "Subagent",
      trustedReadOnlyExternalMcpTools: new Set(),
      getPolicyContext: () => ({
        permissionMode: "bypass",
        executionMode: "local",
      }),
      getToolAnnotations: () => undefined,
      validateToolInputSchema: (_n, c) => ({
        ok: true,
        value: c as Record<string, unknown>,
      }),
      validateToolPolicyBounds: () => ({ ok: true }),
      parentApprovalWaiter: new InMemoryApprovalWaiter(),
      alwaysAllowedTools: new Set(),
      deniedToolCallIds: new Set(),
      emit: () => undefined,
      resolveRoleEndpoint: async (_role, opts) => {
        runIdx += 1;
        const prov = `std-prov-${runIdx}`;
        const tok = `tok-std-${runIdx}`;
        opts.onLeaseIssued(tok);
        const faux = fauxProvider({
          provider: prov,
          api: `${prov}-api`,
          models: [
            { id: "m1", name: "M1", contextWindow: 64_000, maxTokens: 2048 },
          ],
        });
        faux.setResponses([fauxAssistantMessage(`Run ${runIdx} done`)]);
        return {
          endpoint: {
            profileId: `p-std-${runIdx}`,
            provider: prov,
            protocol: "openai-chat",
            model: "m1",
            proxyBaseUrl: `http://127.0.0.1:1/proxy/${prov}`,
            leaseToken: tok,
          },
          thinkingLevel: "off",
          configureModelRuntime: async (manager) => {
            const rt = manager.getRuntime();
            rt.registerNativeProvider(faux.provider);
            await rt.setRuntimeApiKey(prov, tok);
            return rt.getPhysicalModel(prov, "m1")!;
          },
        };
      },
      buildSubagentToolDefinitions: ({ role }) =>
        makeControlledToolsForRole(role, "local", []),
      revokeTaskScopeLeases: async () => undefined,
    });

    const totalRuns = 6;
    for (let i = 1; i <= totalRuns; i++) {
      const res = await orchestrator.runSubagent({
        role: "Explore",
        description: `Consecutive run ${i}`,
        prompt: `Return summary for run ${i}`,
        signal: longLivedParentAc.signal,
      });
      expect(res.status).toBe("done");
      expect(activeAbortListeners.size).toBe(0);
      expect(abortAddCount - abortRemoveCount).toBe(0);
    }

    // Unified single listener per run (no duplicate subscription between guard & orchestrator) and 0 net leak!
    expect(abortAddCount).toBe(totalRuns);
    expect(abortRemoveCount).toBe(totalRuns);
    expect(abortAddCount - abortRemoveCount).toBe(0);
    expect(activeAbortListeners.size).toBe(0);
    expect(orchestrator.getActiveSlotCount()).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/*  R06 Shared Validator + R03 External MCP + R05 Real webFetch.ts Redirects  */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R06 (Shared Validator), R03 (External MCP Allowlist) & R05 (Real webFetch.ts)", () => {
  it("enforces R06 shared validator in real Pi navisApprovalExtension (rejects bad payloads, bumps revision on risk escalation, resolves once)", async () => {
    const cwd = makeTempDir("navis-r06-");
    const { faux, runtime, model } = await createRealFauxRuntime("r06");
    let executedCommand: string | null = null;
    let execCount = 0;

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: "echo hi > out.txt" })]),
      fauxAssistantMessage("Command completed"),
    ]);

    const events: PiWorkerEvent[] = [];
    const alwaysAllowed = new Set<string>();
    const deniedIds = new Set<string>();
    const approvalOpened = createDeferred<string>();
    const waiter = new InMemoryApprovalWaiter({
      onOpened: (payload) => approvalOpened.resolve(payload.id),
    });

    const handle = createApprovalExtensionHandle();
    const expectedGen = handle.beginLoadCycle();
    const approvalExt = createNavisApprovalExtension({
      sessionId: "sess-r06",
      readOnlySession: false,
      approvalHandle: handle,
      getExpectedLoadGeneration: () => expectedGen,
      trustedReadOnlyExternalMcpTools: new Set(),
      getPolicyContext: () => ({
        permissionMode: "ask",
        executionMode: "local",
        alwaysAllowedTools: alwaysAllowed,
      }),
      getToolAnnotations: () => undefined,
      validateToolInputSchema: (_n, cand) => {
        if (
          cand &&
          typeof cand === "object" &&
          typeof (cand as Record<string, unknown>).command === "string"
        ) {
          return { ok: true, value: cand as Record<string, unknown> };
        }
        return { ok: false, errors: ["command must be string"] };
      },
      validateToolPolicyBounds: () => ({ ok: true }),
      approvalWaiter: waiter,
      alwaysAllowedTools: alwaysAllowed,
      deniedToolCallIds: deniedIds,
      emitEvent: (ev) => events.push(ev),
    });

    const bashTool = defineTool({
      name: "bash",
      label: "bash",
      description: "controlled bash",
      parameters: Type.Object({ command: Type.String() }),
      execute: async (_id, params) => {
        execCount += 1;
        executedCommand = params.command;
        return { content: [{ type: "text", text: "ok" }], details: {} };
      },
    });

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      extensionFactories: [approvalExt],
    });
    await loader.reload();

    const { session, extensionsResult } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      customTools: [bashTool],
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    try {
      assertRequiredNavisExtensionsReady({
        session,
        extensionsResult,
        requiredExtensionNames: [NAVIS_APPROVAL_EXTENSION_NAME],
        approvalHandle: handle,
        expectedGeneration: expectedGen,
      });

      const promptPromise = session.prompt("run bash");
      const approvalId = await approvalOpened.promise;
      const pending1 = waiter.getPending(approvalId)!;
      expect(pending1.revision).toBe(1);

      const submitAndAwaitAck = (payload: Record<string, unknown>) =>
        new Promise<{ ok: boolean; errorCode?: string }>((resolve) => {
          waiter.submitDecision(approvalId, {
            ...payload,
            ackDecision: (res) => resolve(res),
          });
        });

      // 1. IPC boundary normalizer rejects contradictory decision + allowAlways!
      expect(
        normalizeChannelBDecisionAtIpcBoundary({
          approvalId,
          revision: 1,
          confirmToken: pending1.confirmToken,
          action: "approve",
          decision: "allow",
          allowAlways: true,
        }),
      ).toMatchObject({ ok: false, errorCode: "validation_error" });

      // 2. Round 5 counterexamples directly in Worker: missing decision & unknown decision "bogus"
      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 1,
          confirmToken: pending1.confirmToken,
          action: "edit_and_approve",
          updatedInput: { command: "echo safe" },
        }),
      ).toMatchObject({ ok: false, errorCode: "validation_error" });

      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 1,
          confirmToken: pending1.confirmToken,
          action: "edit_and_approve",
          decision: "bogus",
          updatedInput: { command: "echo safe" },
        }),
      ).toMatchObject({ ok: false, errorCode: "validation_error" });

      // 3. approve with updatedInput rejected; edit_and_approve with allow_always rejected; wrong token rejected
      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 1,
          confirmToken: pending1.confirmToken,
          action: "approve",
          decision: "allow",
          updatedInput: { command: "echo sneaky" },
        }),
      ).toMatchObject({ ok: false, errorCode: "validation_error" });

      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 1,
          confirmToken: pending1.confirmToken,
          action: "edit_and_approve",
          decision: "allow_always",
          updatedInput: { command: "echo safe" },
        }),
      ).toMatchObject({ ok: false, errorCode: "validation_error" });

      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 1,
          confirmToken: "wrong-token",
          action: "approve",
          decision: "allow",
        }),
      ).toMatchObject({ ok: false, errorCode: "invalid_confirm_token" });

      // All validation errors kept revision === 1, 0 executions, 0 approval.resolved!
      expect(waiter.getPending(approvalId)?.revision).toBe(1);
      expect(execCount).toBe(0);
      expect(events.filter((e) => e.type === "approval.resolved")).toHaveLength(0);

      // 4. Risk-escalating edit_and_approve (high -> destructive rm -rf) bumps revision -> 2 & rotates confirmToken!
      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 1,
          confirmToken: pending1.confirmToken,
          action: "edit_and_approve",
          decision: "allow",
          updatedInput: { command: "rm -rf /tmp/demo" },
        }),
      ).toEqual({ ok: true });

      const pending2 = waiter.getPending(approvalId)!;
      expect(pending2.revision).toBe(2);
      expect(pending2.confirmToken).not.toBe(pending1.confirmToken);
      expect(pending2.requiresReconfirmation).toBe(true);
      expect(pending2.editableInput).toBe(true);
      expect(execCount).toBe(0);

      // 5. Stale revision 1 rejected; reconfirm with allow_always rejected; reconfirm with updatedInput rejected!
      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 1,
          confirmToken: pending1.confirmToken,
          action: "approve",
          decision: "allow",
        }),
      ).toMatchObject({ ok: false, errorCode: "stale_revision" });

      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 2,
          confirmToken: pending2.confirmToken,
          action: "reconfirm",
          decision: "allow_always",
        }),
      ).toMatchObject({ ok: false, errorCode: "validation_error" });

      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 2,
          confirmToken: pending2.confirmToken,
          action: "reconfirm",
          decision: "allow",
          updatedInput: { command: "echo bypass" },
        }),
      ).toMatchObject({ ok: false, errorCode: "validation_error" });

      // 6. Valid reconfirm executes ONCE with mutated input, 0 allow_always, 1 approval.resolved!
      expect(
        await submitAndAwaitAck({
          approvalId,
          revision: 2,
          confirmToken: pending2.confirmToken,
          action: "reconfirm",
          decision: "allow",
        }),
      ).toEqual({ ok: true });

      await promptPromise;
      expect(execCount).toBe(1);
      expect(executedCommand).toBe("rm -rf /tmp/demo");
      expect(alwaysAllowed.size).toBe(0);

      const resolvedEvents = events.filter((e) => e.type === "approval.resolved");
      expect(resolvedEvents).toHaveLength(1);
      expect(resolvedEvents[0]).toMatchObject({
        outcome: "approved",
        edited: true,
        editedInput: { command: "rm -rf /tmp/demo" },
      });
    } finally {
      session.dispose();
    }
  });

  it("enforces R03 external MCP read-only allowlist strictly by ${serverId}:${rawToolName} (immune to display rename & duplicate raw names)", async () => {
    const cwd = makeTempDir("navis-r03-extmcp-");
    const { faux, runtime, model } = await createRealFauxRuntime("r03-extmcp");
    const executed: string[] = [];

    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("mcp__AlphaRenamed__query", { q: "1" }),
        fauxToolCall("mcp__Beta__query", { q: "2" }),
        fauxToolCall("mcp__Unmapped__query", { q: "3" }),
      ]),
      fauxAssistantMessage("Done"),
    ]);

    const identities: Record<string, { serverId: string; rawToolName: string }> = {
      mcp__AlphaRenamed__query: { serverId: "srvA", rawToolName: "query" },
      mcp__Beta__query: { serverId: "srvB", rawToolName: "query" },
    };

    const handle = createApprovalExtensionHandle();
    const gen = handle.beginLoadCycle();
    const approvalExt = createNavisApprovalExtension({
      sessionId: "sess-r03-ext",
      readOnlySession: true,
      approvalHandle: handle,
      getExpectedLoadGeneration: () => gen,
      // Only srvA:query is allowlisted; srvB:query is NOT!
      trustedReadOnlyExternalMcpTools: new Set(["srvA:query"]),
      getExternalMcpToolIdentity: (name) => identities[name],
      getPolicyContext: (ann) => ({
        permissionMode: "auto",
        executionMode: "local",
        mcpAnnotations: ann,
      }),
      // Even when srvB claims readOnlyHint: true, read-only sessions MUST reject it!
      getToolAnnotations: () => ({ readOnlyHint: true }),
      validateToolInputSchema: (_n, c) => ({
        ok: true,
        value: c as Record<string, unknown>,
      }),
      validateToolPolicyBounds: () => ({ ok: true }),
      approvalWaiter: new InMemoryApprovalWaiter(),
      alwaysAllowedTools: new Set(),
      deniedToolCallIds: new Set(),
      emitEvent: () => undefined,
    });

    const mkTool = (name: string) =>
      defineTool({
        name,
        label: name,
        description: name,
        parameters: Type.Object({ q: Type.String() }),
        execute: async () => {
          executed.push(name);
          return { content: [{ type: "text", text: `ok:${name}` }], details: {} };
        },
      });

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
      extensionFactories: [approvalExt],
    });
    await loader.reload();

    const { session } = await createAgentSession({
      cwd,
      agentDir: cwd,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      customTools: [
        mkTool("mcp__AlphaRenamed__query"),
        mkTool("mcp__Beta__query"),
        mkTool("mcp__Unmapped__query"),
      ],
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    try {
      await session.prompt("Run all three external MCP query tools");
      expect(executed).toEqual(["mcp__AlphaRenamed__query"]);
    } finally {
      session.dispose();
    }
  });

  it("enforces R05 shared normalizePolicyToolName, default ports 80/443 only, per-hop cross-origin redirect auth, and pre-rejection of .example / :8443", async () => {
    // 1. Shared tool name normalization (WebFetch === webfetch)
    expect(normalizePolicyToolName("WebFetch")).toBe("webfetch");
    expect(normalizePolicyToolName("webfetch")).toBe("webfetch");
    expect(
      approvalScope("WebFetch", { url: "https://a.example.com/path" }),
    ).toBe(approvalScope("webfetch", { url: "https://a.example.com/other" }));
    expect(extractWebFetchOrigin("https://a.example.com:8443/doc")).toBeNull();
    expect(extractWebFetchOrigin("https://a.example.com/doc")).toBe(
      "https://a.example.com",
    );

    const askA = evaluateToolRisk(
      "webfetch",
      { url: "https://a.example.com/doc" },
      { permissionMode: "ask" },
    );
    const askB = evaluateToolRisk(
      "WebFetch",
      { url: "https://a.example.com/doc" },
      { permissionMode: "ask" },
    );
    expect(askA.needsApproval).toBe(true);
    expect(askB.needsApproval).toBe(true);

    // 2. Same-origin redirect (a.example.com/1 -> a.example.com/2) succeeds with 0 cross-origin prompts
    const hits: string[] = [];
    let hopPrompts = 0;
    const sameOrigin = await fetchPublicText("https://a.example.com/1", {
      authorizeRedirectHop: async () => {
        hopPrompts += 1;
      },
      transportGet: async (url) => {
        hits.push(url.href);
        if (url.pathname === "/1") {
          return makeSyntheticHttpResponse(302, {
            location: "https://a.example.com/2",
          });
        }
        return makeSyntheticHttpResponse(
          200,
          { "content-type": "text/plain" },
          "same-origin ok",
        );
      },
    });
    expect(sameOrigin.text).toBe("same-origin ok");
    expect(hits).toEqual(["https://a.example.com/1", "https://a.example.com/2"]);
    expect(hopPrompts).toBe(0);

    // 3. Cross-origin redirect (a.example.com -> b.example.com) DENIED -> Origin B gets strictly 0 requests!
    const deniedHits: string[] = [];
    let deniedPrompts = 0;
    await expect(
      fetchPublicText("https://a.example.com/start", {
        authorizeRedirectHop: async () => {
          deniedPrompts += 1;
          throw new Error("User denied redirect to Origin B");
        },
        transportGet: async (url) => {
          deniedHits.push(url.href);
          return makeSyntheticHttpResponse(302, {
            location: "https://b.example.com/next",
          });
        },
      }),
    ).rejects.toThrow(/denied/i);
    expect(deniedPrompts).toBe(1);
    expect(deniedHits).toEqual(["https://a.example.com/start"]);
    expect(deniedHits.filter((u) => u.includes("b.example.com"))).toHaveLength(0);

    // 4. Cross-origin redirect APPROVED -> Origin B receives 1 request and returns body!
    const approvedHits: string[] = [];
    const approvedRes = await fetchPublicText("https://a.example.com/start", {
      authorizeRedirectHop: async () => undefined,
      transportGet: async (url) => {
        approvedHits.push(url.href);
        if (url.hostname === "a.example.com") {
          return makeSyntheticHttpResponse(302, {
            location: "https://b.example.com/next",
          });
        }
        return makeSyntheticHttpResponse(
          200,
          { "content-type": "text/plain" },
          "origin-b body",
        );
      },
    });
    expect(approvedRes.text).toBe("origin-b body");
    expect(approvedHits).toEqual([
      "https://a.example.com/start",
      "https://b.example.com/next",
    ]);

    // 5. Non-default port (:8443) and reserved `.example` TLD pre-rejected with 0 HTTP requests & 0 prompts!
    const blockedHits: string[] = [];
    let blockedPrompts = 0;
    for (const badUrl of [
      "https://a.example.com:8443/doc",
      "https://a.example/1",
      "https://b.example/2",
    ]) {
      await expect(
        fetchPublicText(badUrl, {
          authorizeRedirectHop: async () => {
            blockedPrompts += 1;
          },
          transportGet: async (url) => {
            blockedHits.push(url.href);
            return makeSyntheticHttpResponse(200, { "content-type": "text/plain" }, "nope");
          },
        }),
      ).rejects.toThrow();
    }
    expect(blockedHits).toHaveLength(0);
    expect(blockedPrompts).toBe(0);
  });
});

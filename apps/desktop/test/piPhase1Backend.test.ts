import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxProvider,
  normalizeContext,
  fauxToolCall,
  type Api,
  type AssistantMessage,
  type Model,
} from "@earendil-works/pi-ai";
import type { AgentSessionEvent, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { CoworkEvent, FolderMount } from "@navis/ipc-contract";
import {
  createAgentRuntimeWorkerController,
} from "../src/workers/agentRuntimeWorker.js";
import type {
  AgentWorkerOutboundMessage,
  LeasedModelEndpoint,
} from "../src/workers/workerMessages.js";
import { BackgroundTasks } from "../src/workers/pi/backgroundTasks.js";
import { streamSimple as streamAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { createScopedLeaseModelManager } from "../src/workers/pi/piModelBridge.js";
import {
  DEFAULT_HIDE_GLOBS,
  ExecutionAccessError,
  sanitizeChildProcessEnv,
} from "../src/workers/pi/executionCore.js";
import { PiWorkerHostToolBridge } from "../src/workers/pi/hostToolBridge.js";
import {
  LEGACY_AGENT_MESSAGES_FILENAME,
  LEGACY_AGENT_MESSAGES_MIGRATED_FILENAME,
  migrateLegacySessionIfNeeded,
} from "../src/workers/pi/legacySessionMigration.js";
import { createLocalOperations } from "../src/workers/pi/localOperations.js";
import { projectMcpModelOutput } from "../src/workers/pi/mcpModelOutput.js";
import { ApprovalExtensionInitError } from "../src/workers/pi/navisApprovalExtension.js";
import {
  estimateTextTokens,
  softPrunePiMessages,
} from "../src/workers/pi/navisCompactionExtension.js";
import { createNavisTier1Tools } from "../src/workers/pi/navisToolsFactory.js";
import { PiEventBridge } from "../src/workers/pi/piEventBridge.js";
import {
  openNavisSessionManager,
  PI_SESSION_FILENAME,
} from "../src/workers/pi/piSessionPersistence.js";
import { createMinimalSyntheticPdf } from "../src/workers/pi/readPdfPipeline.js";
import {
  ThinkTagStreamParser,
  wrapStreamSimpleWithThinkTagExtractor,
} from "../src/workers/pi/thinkTagStream.js";
import type { PiHostToolBridge, VmProcEventPayload } from "../src/workers/pi/types.js";
import { ensureKubectlScript } from "../src/workers/pi/vmKubectl.js";
import {
  createVmOperations,
  VmPathContainmentError,
} from "../src/workers/pi/vmOperations.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeEndpoint(overrides?: Partial<LeasedModelEndpoint>): LeasedModelEndpoint {
  return {
    profileId: "prof-pi-test",
    provider: "anthropic",
    protocol: "anthropic",
    model: "faux-model",
    proxyBaseUrl: "http://127.0.0.1:18492/proxy/prof-pi-test",
    leaseToken: "lease-token-phase1-secret-256bit",
    modelSpec: {
      id: "faux-model",
      displayName: "Faux Model",
      maxContextSize: 128_000,
      capabilities: ["tools", "vision", "thinking"],
      enabled: true,
    },
    ...overrides,
  };
}

it("uses adaptive thinking for MiniMax-M4 without sending a disabled or budgeted request", async () => {
  const manager = await createScopedLeaseModelManager("m4-adaptive");
  try {
    for (const id of ["MiniMax-M4", "MiniMax-M4-highspeed", "MiniMax-M2.5"]) {
      const model = await manager.upsertLeasedEndpoint(
        makeEndpoint({ provider: "minimax", model: id }),
      );
      for (const reasoning of [undefined, "medium"] as const) {
        let body: { thinking?: { type: string } } | undefined;
        await streamAnthropic(
          model as Model<"anthropic-messages">,
          normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: Date.now() }] }),
          {
            apiKey: "fake-lease", reasoning,
            onPayload(payload) {
              body = payload as typeof body;
              throw new Error("Captured before network dispatch");
            },
          },
        ).result();
        expect(body).toBeDefined();
        if (id === "MiniMax-M2.5") {
          expect(body?.thinking?.type).toBe(reasoning ? "enabled" : "disabled");
        } else if (reasoning) {
          expect(body?.thinking?.type).toBe("adaptive");
        } else {
          expect(body?.thinking).toBeUndefined();
        }
      }
    }
  } finally {
    await manager.dispose();
  }
});

function makeWorkspace(sessionId: string): string {
  const dir = makeTempDir(`navis-p1-${sessionId}-`);
  fs.mkdirSync(path.join(dir, "uploads"), { recursive: true });
  fs.mkdirSync(path.join(dir, "outputs"), { recursive: true });
  return dir;
}

async function waitFor<T>(
  check: () => T | undefined | false,
  timeoutMs = 5_000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = check();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore transient Windows handle cleanup locks
    }
  }
});

/* -------------------------------------------------------------------------- */
/*  1. LocalOperations: safe_fs, hideGlobs, uploads/.context, R04 proxy strip */
/* -------------------------------------------------------------------------- */

describe("Phase 1.1: LocalOperations security, uploads/.context, and child-env proxy strip", () => {
  it("enforces safe_fs symlink containment, hideGlobs, and uploads/.context/<id>.json read-only exemption (EROFS on write)", async () => {
    const workspace = makeWorkspace("local-sec");
    const outsideDir = makeTempDir("navis-outside-");
    const secretFile = path.join(outsideDir, "outside-secret.txt");
    fs.writeFileSync(secretFile, "TOP_SECRET_OUTSIDE", "utf8");

    // Populate workspace files
    fs.writeFileSync(path.join(workspace, "outputs", "app.ts"), "export const answer = 42;\n", "utf8");
    fs.writeFileSync(path.join(workspace, "outputs", ".env"), "SECRET_KEY=leaked\n", "utf8");
    fs.writeFileSync(path.join(workspace, "outputs", "cert.pem"), "-----BEGIN KEY-----\n", "utf8");
    fs.mkdirSync(path.join(workspace, "outputs", ".ssh"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "outputs", ".ssh", "id_rsa"), "PRIVATE\n", "utf8");

    // Structured diagnostic context snapshot under uploads/.context/<id>.json
    const ctxDir = path.join(workspace, "uploads", ".context");
    fs.mkdirSync(ctxDir, { recursive: true });
    const ctxFile = path.join(ctxDir, "diag-k8s-01.json");
    fs.writeFileSync(
      ctxFile,
      JSON.stringify({ cluster: "prod-cn", pod: "api-7f9", reason: "OOMKilled" }),
      "utf8",
    );

    // Attempt creating symlink escape inside outputs/ -> outside file
    let symlinkCreated = false;
    const linkPath = path.join(workspace, "outputs", "escape-link.txt");
    try {
      fs.symlinkSync(secretFile, linkPath);
      symlinkCreated = true;
    } catch {
      // Windows non-elevated symlink privilege may be absent; path traversal test still runs below
    }

    const localOps = createLocalOperations({
      sessionId: "sess-local-sec",
      workspaceDir: workspace,
      mounts: [],
      hideGlobs: [...DEFAULT_HIDE_GLOBS],
    });

    // 1. Path traversal escape blocked
    await expect(
      localOps.readOps.readFile(path.join(workspace, "..", path.basename(outsideDir), "outside-secret.txt")),
    ).rejects.toThrow(/escapes allowed workspace/i);

    if (symlinkCreated) {
      await expect(localOps.readOps.readFile(linkPath)).rejects.toThrow();
    }

    // 2. hideGlobs blocks .env, *.pem, .ssh/**
    await expect(localOps.readOps.readFile(path.join(workspace, "outputs", ".env"))).rejects.toThrow(
      /hideGlobs/i,
    );
    await expect(localOps.readOps.readFile(path.join(workspace, "outputs", "cert.pem"))).rejects.toThrow(
      /hideGlobs/i,
    );
    await expect(
      localOps.readOps.readFile(path.join(workspace, "outputs", ".ssh", "id_rsa")),
    ).rejects.toThrow(/hideGlobs/i);

    // ls and grep also hide secret files
    const listedOutputs = await localOps.lsOps.readdir(path.join(workspace, "outputs"));
    expect(listedOutputs).toContain("app.ts");
    expect(listedOutputs).not.toContain(".env");
    expect(listedOutputs).not.toContain("cert.pem");

    const grepHidden = await localOps.grep({ pattern: "SECRET_KEY|PRIVATE" });
    expect(grepHidden.matches).toHaveLength(0);

    // 3. uploads/.context/<id>.json is READABLE via readOps & grep (exempt from hideGlobs)
    const diagBuf = await localOps.readOps.readFile(ctxFile);
    expect(JSON.parse(diagBuf.toString("utf8"))).toMatchObject({
      cluster: "prod-cn",
      reason: "OOMKilled",
    });

    const grepDiag = await localOps.grep({
      pattern: "OOMKilled",
      path: path.join(workspace, "uploads"),
    });
    expect(grepDiag.matches.some((m) => m.path.includes("diag-k8s-01.json"))).toBe(true);

    // 4. Write / Edit on uploads/.context/<id>.json MUST fail with EROFS!
    try {
      await localOps.writeOps.writeFile(ctxFile, '{"tampered":true}');
      expect.unreachable("Should reject writes to uploads/.context/<id>.json with EROFS");
    } catch (err) {
      expect(err).toBeInstanceOf(ExecutionAccessError);
      expect((err as ExecutionAccessError).code).toBe("EROFS");
    }

    try {
      await localOps.editOps.access(ctxFile);
      expect.unreachable("Should reject editOps.access on uploads/.context/<id>.json with EROFS");
    } catch (err) {
      expect(err).toBeInstanceOf(ExecutionAccessError);
      expect((err as ExecutionAccessError).code).toBe("EROFS");
    }
  });

  it("strips host secrets and credentialed proxy URLs across all case variants in child shell env (R04)", async () => {
    const workspace = makeWorkspace("local-env");
    const baseEnv: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (
        !["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"].includes(
          k.toUpperCase(),
        )
      ) {
        baseEnv[k] = v;
      }
    }
    const fakeEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      ANTHROPIC_API_KEY: "sk-ant-SHOULD_NOT_LEAK",
      OPENAI_API_KEY: "sk-openai-SHOULD_NOT_LEAK",
      KUBECONFIG: "/secret/kubeconfig",
      HTTP_PROXY: "http://alice:NAVIS_PROXY_SENTINEL_1@127.0.0.1:8888",
      https_proxy: "https://bob:NAVIS_PROXY_SENTINEL_2@proxy.corp:8443",
      ALL_PROXY: "http://clean-proxy.corp.local:8080",
      NO_PROXY: "corp.internal",
    };

    const sanitized = sanitizeChildProcessEnv(fakeEnv);
    expect(sanitized.ANTHROPIC_API_KEY).toBeUndefined();
    expect(sanitized.OPENAI_API_KEY).toBeUndefined();
    expect(sanitized.KUBECONFIG).toBeUndefined();
    expect(sanitized.HTTP_PROXY).toBeUndefined();
    expect(sanitized.https_proxy).toBeUndefined();
    expect(sanitized.ALL_PROXY).toBe("http://clean-proxy.corp.local:8080");
    expect(sanitized.NO_PROXY).toContain("127.0.0.1");
    expect(sanitized.NO_PROXY).toContain("localhost");
    expect(sanitized.NO_PROXY).toContain("::1");
    expect(sanitized.NO_PROXY).toContain("corp.internal");

    // Also verify mixed-case credentialed proxy URLs are stripped
    const mixedCaseSanitized = sanitizeChildProcessEnv({
      All_Proxy: "user:NAVIS_PROXY_SENTINEL_3@proxy.corp:3128",
      Http_Proxy: "http://carol:NAVIS_PROXY_SENTINEL_4@proxy.corp:8080",
    });
    expect(mixedCaseSanitized.All_Proxy).toBeUndefined();
    expect(mixedCaseSanitized.Http_Proxy).toBeUndefined();

    // Verify inside actual spawned local shell via LocalOperations.bashOps
    const localOps = createLocalOperations({
      sessionId: "sess-local-env",
      workspaceDir: workspace,
      mounts: [],
      envSource: () => fakeEnv,
    });
    const chunks: string[] = [];
    const cmd = `node -e "console.log(JSON.stringify({ak:process.env.ANTHROPIC_API_KEY||null,hp:process.env.HTTP_PROXY||null,sp:process.env.https_proxy||null,ap:process.env.ALL_PROXY||null,np:process.env.NO_PROXY||''}))"`;
    const res = await localOps.bashOps.exec(cmd, workspace, {
      onData: (buf) => chunks.push(buf.toString("utf8")),
      timeout: 15,
    });
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(chunks.join("").trim()) as {
      ak: string | null;
      hp: string | null;
      sp: string | null;
      ap: string | null;
      np: string;
    };
    expect(parsed.ak).toBeNull();
    expect(parsed.hp).toBeNull();
    expect(parsed.sp).toBeNull();
    expect(parsed.ap).toBe("http://clean-proxy.corp.local:8080");
    expect(parsed.np).toContain("127.0.0.1");
  });
});

/* -------------------------------------------------------------------------- */
/*  2. VmOperations Bash streaming, kubectl defense, fsguard upgrade_rwd      */
/* -------------------------------------------------------------------------- */

describe("Phase 1.1: VmOperations Bash streaming, navis-ensure-kubectl, upgrade_rwd & BackgroundTasks", () => {
  it("streams foreground Bash over vmSpawn/subscribeVmProc, kills -pgid on abort, enforces kubectl positional args, and triggers upgrade_rwd on -32021", async () => {
    const procListeners = new Map<string, (ev: VmProcEventPayload) => void>();
    const killedProcesses: Array<{ processId: string; signal?: string }> = [];
    const vmExecCalls: Array<{ command: string; args: string[]; cwd: string }> = [];
    let writeAttempts = 0;
    let upgraded = false;

    const mockBridge: PiHostToolBridge = {
      vmFsRead: async () => ({
        content: "hello",
        encoding: "utf8",
        sizeBytes: 5,
        truncated: false,
        isDir: false,
        mtimeMs: Date.now(),
      }),
      vmFsWrite: async (_sid, params) => {
        writeAttempts += 1;
        if (!upgraded) {
          const err = new Error("fsguard EACCES (-32021): overwrite/delete blocked on rw mount");
          (err as Error & { code?: number }).code = -32021;
          throw err;
        }
        return { path: params.path, bytesWritten: params.content.length };
      },
      vmExec: async (_sid, params) => {
        vmExecCalls.push({ command: params.command, args: params.args, cwd: params.cwd });
        return {
          exitCode: 0,
          stdout: "Verified kubectl: /sessions/vm-1/.kubectl.abc/kubectl\n",
          stderr: "",
          truncated: false,
          timedOut: false,
          durationMs: 12,
        };
      },
      vmSpawn: async (_sid, params) => {
        const pid = params.processId ?? "vm-proc-1";
        setTimeout(() => {
          const listener = procListeners.get(pid);
          if (!listener) return;
          if (params.args[1] === "sleep 60") {
            listener({ kind: "stdout", data: "started-long-cmd\n" });
          } else {
            listener({ kind: "stdout", data: "chunk-1\n" });
            listener({ kind: "stdout", data: "chunk-2\n" });
            listener({ kind: "exit", exitCode: 0 });
          }
        }, 10);
        return { processId: pid };
      },
      vmKill: async (_sid, processId, signal) => {
        killedProcesses.push({ processId, signal });
        const listener = procListeners.get(processId);
        listener?.({ kind: "exit", exitCode: 137 });
      },
      subscribeVmProc: (processId, listener) => {
        procListeners.set(processId, listener);
        return () => procListeners.delete(processId);
      },
    };

    const upgradeRequests: string[] = [];
    const vmOps = createVmOperations({
      bridge: mockBridge,
      sessionId: "vm-1",
      mounts: [
        {
          id: "mnt-1",
          name: "proj",
          hostPath: "/host/proj",
          vmPath: "/sessions/vm-1/mnt/proj",
          mode: "rw",
          addedAt: new Date().toISOString(),
        },
      ],
      onUpgradeRwdRequired: async (req) => {
        upgradeRequests.push(req.vmPath);
        upgraded = true;
        return { upgraded: true };
      },
    });

    // 1. Live streaming foreground bash over vmSpawn/subscribeVmProc
    const streamed: string[] = [];
    const okRes = await vmOps.bashOps.exec("echo hi", "/sessions/vm-1", {
      onData: (b) => streamed.push(b.toString("utf8")),
    });
    expect(okRes.exitCode).toBe(0);
    expect(streamed).toEqual(["chunk-1\n", "chunk-2\n"]);

    // 2. Abort triggers vmKill(-pgid)
    const ac = new AbortController();
    const abortChunks: string[] = [];
    const abortPromise = vmOps.bashOps.exec("sleep 60", "/sessions/vm-1", {
      signal: ac.signal,
      onData: (b) => {
        abortChunks.push(b.toString("utf8"));
        ac.abort();
      },
    });
    await expect(abortPromise).rejects.toThrow();
    expect(killedProcesses.length).toBe(1);
    expect(killedProcesses[0]?.signal).toBe("SIGKILL");

    // 3. navis-ensure-kubectl uses positional args without shell interpolation
    const k8sChunks: string[] = [];
    const k8sRes = await vmOps.bashOps.exec("navis-ensure-kubectl v1.31.2", "/sessions/vm-1", {
      onData: (b) => k8sChunks.push(b.toString("utf8")),
    });
    expect(k8sRes.exitCode).toBe(0);
    expect(vmExecCalls[0]).toEqual({
      command: "/bin/sh",
      args: ["-c", ensureKubectlScript, "navis-ensure-kubectl", "v1.31.2", "/sessions/vm-1"],
      cwd: "/sessions/vm-1",
    });

    // 4. fsguard -32021 triggers upgrade_rwd callback and retries write successfully
    await vmOps.writeOps.writeFile("/sessions/vm-1/mnt/proj/file.txt", "updated");
    expect(upgradeRequests).toEqual(["/sessions/vm-1/mnt/proj/file.txt"]);
    expect(writeAttempts).toBe(2);

    // 5. If upgrade_rwd declines, throws VmPathContainmentError("EACCES", { requiresUpgradeRwd: true })
    upgraded = false;
    const vmOpsDenied = createVmOperations({
      bridge: mockBridge,
      sessionId: "vm-1",
      onUpgradeRwdRequired: async () => ({ upgraded: false }),
    });
    try {
      await vmOpsDenied.writeOps.writeFile("/sessions/vm-1/outputs/a.txt", "x");
      expect.unreachable("Should throw EACCES requiresUpgradeRwd");
    } catch (err) {
      expect(err).toBeInstanceOf(VmPathContainmentError);
      expect((err as VmPathContainmentError).code).toBe("EACCES");
      expect((err as VmPathContainmentError).requiresUpgradeRwd).toBe(true);
    }
  });

  it("BackgroundTasks caps concurrency at 4 per session and supports stop_task cancellation", async () => {
    const published: Array<{ taskId: string; status: string }> = [];
    const bg = new BackgroundTasks((t) =>
      published.push({ taskId: t.taskId, status: t.status }),
    );

    const mockOps = {
      execBackgroundBash: (opts: { signal?: AbortSignal }) =>
        new Promise<{ exitCode: number; timedOut: boolean; durationMs: number }>(
          (_resolve, reject) => {
            opts.signal?.addEventListener("abort", () => {
              reject(new DOMException("Command aborted", "AbortError"));
            });
          },
        ),
    };

    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      ids.push(bg.start("sess-bg", mockOps, { command: `tail -f log-${i}` }));
    }
    expect(bg.getActiveCount()).toBe(4);
    expect(() =>
      bg.start("sess-bg", mockOps, { command: "tail -f log-5" }),
    ).toThrow(/4/);

    expect(bg.stop(ids[0]!)).toBe(true);
    await waitFor(() =>
      published.some((p) => p.taskId === ids[0] && p.status === "stopped"),
    );
    expect(bg.getActiveCount()).toBe(3);

    bg.stopAll();
    await waitFor(() => bg.getActiveCount() === 0);
  });
});

/* -------------------------------------------------------------------------- */
/*  3. Cron `readOnlySession: true` physical write-tool removal & shell lock  */
/* -------------------------------------------------------------------------- */

describe("Phase 1.1: Cron readOnlySession physical write-tool removal & non-readonly shell rejection", () => {
  it("physically omits write/edit/ask_user/task/stop_task and rejects mutating bash commands", async () => {
    const workspace = makeWorkspace("cron-ro");
    const ops = createLocalOperations({
      sessionId: "sess-cron-ro",
      workspaceDir: workspace,
      mounts: [],
    });

    const roTools = createNavisTier1Tools({
      operations: ops,
      readOnlySession: true,
      requestDialog: async () => ({ cancelled: true }),
      runSubagent: async () => ({
        taskId: "t",
        status: "done",
        summary: "",
        toolCount: 0,
        tokens: 0,
        durationMs: 0,
      }),
      stopSubagent: () => ({ stopped: false, taskId: "t" }),
    });

    const names = roTools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["read", "ls", "find", "grep", "bash", "webfetch", "read_pdf"]),
    );
    expect(names).not.toContain("write");
    expect(names).not.toContain("edit");
    expect(names).not.toContain("ask_user");
    expect(names).not.toContain("task");
    expect(names).not.toContain("stop_task");

    const bashTool = roTools.find((t) => t.name === "bash")!;
    // Reject mutating/redirecting commands
    await expect(
      bashTool.execute(
        "tc-1",
        { command: "echo bad > outputs/pwn.txt" },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toThrow(/只读会话拒绝非只读命令/);

    await expect(
      bashTool.execute(
        "tc-2",
        { command: "rm -rf outputs/a" },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toThrow(/只读会话拒绝非只读命令/);

    // Allow strictly read-only inspection command
    const okRes = await bashTool.execute(
      "tc-3",
      { command: "echo navis-cron-ok" },
      undefined,
      undefined,
      {} as never,
    );
    expect(okRes.content[0]).toMatchObject({ type: "text" });
    expect((okRes.content[0] as { text: string }).text).toContain("navis-cron-ok");
  });
});

/* -------------------------------------------------------------------------- */
/*  4. R14: 4-case historical agent-messages.jsonl migration + idempotency    */
/* -------------------------------------------------------------------------- */

describe("Phase 1.2 (R14): 4-case historical agent-messages.jsonl -> pi-session.jsonl migration", () => {
  it("reconciles all 4 approval cases accurately and is 100% idempotent across double restarts", () => {
    const workspace = makeWorkspace("r14-migrate");
    const legacyPath = path.join(workspace, LEGACY_AGENT_MESSAGES_FILENAME);
    const ts = "2026-12-17T10:00:00.000Z";

    const records = [
      {
        v: 1,
        type: "message",
        timestamp: ts,
        message: { role: "user", content: "Run maintenance checks" },
      },
      {
        v: 1,
        type: "message",
        timestamp: ts,
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Executing 4 gated operations" },
            // Case 1: existing tool-result
            { type: "tool-call", toolCallId: "tc-existing", toolName: "Bash", input: { command: "echo ok" } },
            { type: "tool-approval-request", approvalId: "apr-existing", toolCallId: "tc-existing" },
            // Case 2: rejected without tool-result
            { type: "tool-call", toolCallId: "tc-denied", toolName: "Bash", input: { command: "rm -rf tmp" } },
            { type: "tool-approval-request", approvalId: "apr-denied", toolCallId: "tc-denied" },
            // Case 3: approved without tool-result
            { type: "tool-call", toolCallId: "tc-approved-missing", toolName: "Bash", input: { command: "kubectl apply -f a.yaml" } },
            { type: "tool-approval-request", approvalId: "apr-approved-missing", toolCallId: "tc-approved-missing" },
            // Case 4: pending (interrupted before decision)
            { type: "tool-call", toolCallId: "tc-pending", toolName: "Write", input: { path: "outputs/x.txt", content: "x" } },
            { type: "tool-approval-request", approvalId: "apr-pending", toolCallId: "tc-pending" },
          ],
        },
      },
      {
        v: 1,
        type: "approval_checkpoint",
        timestamp: ts,
        pendingApprovalIds: ["apr-pending"],
      },
      {
        v: 1,
        type: "message",
        timestamp: ts,
        message: {
          role: "tool",
          content: [
            { type: "tool-approval-response", approvalId: "apr-existing", approved: true },
            { type: "tool-result", toolCallId: "tc-existing", toolName: "Bash", output: { type: "text", value: "ok-recorded" } },
            { type: "tool-approval-response", approvalId: "apr-denied", approved: false, reason: "生产环境禁止删除" },
            { type: "tool-approval-response", approvalId: "apr-approved-missing", approved: true },
          ],
        },
      },
    ];

    fs.writeFileSync(
      legacyPath,
      `${records.map((r) => JSON.stringify(r)).join("\n")}\n{truncated-crash-line`,
      "utf8",
    );

    // First startup -> migrates cleanly
    const first = migrateLegacySessionIfNeeded({
      sessionId: "sess-r14",
      workspaceDir: workspace,
      rootDir: workspace,
    });
    expect(first.migrated).toBe(true);
    expect(first.source).toBe("agent_messages");
    expect(first.reconciledApprovals).toEqual({
      preservedExisting: 1,
      synthesizedDenied: 1,
      synthesizedApprovedUnknown: 1,
      synthesizedInterruptedPending: 1,
    });
    expect(fs.existsSync(path.join(workspace, PI_SESSION_FILENAME))).toBe(true);
    expect(fs.existsSync(path.join(workspace, LEGACY_AGENT_MESSAGES_MIGRATED_FILENAME))).toBe(true);
    expect(fs.existsSync(legacyPath)).toBe(false);

    // Verify Pi SessionManager opens migrated file and contains exactly 1 ToolResult per toolCallId
    const { sessionManager } = openNavisSessionManager({
      sessionId: "sess-r14",
      workspaceDir: workspace,
      rootDir: workspace,
    });
    const toolResultEntries = sessionManager
      .getEntries()
      .filter((e) => e.type === "message" && e.message.role === "toolResult");
    expect(toolResultEntries).toHaveLength(4);

    const byToolCallId = new Map(
      toolResultEntries.map((e) => {
        const msg = (e as Extract<typeof e, { type: "message" }>).message;
        if (msg.role !== "toolResult") throw new Error("expected toolResult");
        return [msg.toolCallId, msg];
      }),
    );

    // Case 1: existing result preserved once verbatim
    const existingRes = byToolCallId.get("tc-existing")!;
    expect(existingRes.isError).toBe(false);
    expect((existingRes.content[0] as { text: string }).text).toBe("ok-recorded");

    // Case 2: rejected preserves reason
    const deniedRes = byToolCallId.get("tc-denied")!;
    expect(deniedRes.isError).toBe(true);
    expect((deniedRes.content[0] as { text: string }).text).toContain("生产环境禁止删除");
    expect(deniedRes.details).toMatchObject({
      migratedApprovalState: "denied",
      approvalId: "apr-denied",
    });

    // Case 3: approved-no-result explicitly marked "执行结果未知，禁止自动重试"
    const approvedUnknown = byToolCallId.get("tc-approved-missing")!;
    expect(approvedUnknown.isError).toBe(true);
    expect((approvedUnknown.content[0] as { text: string }).text).toContain(
      "执行结果未知，禁止自动重试",
    );
    expect(approvedUnknown.details).toMatchObject({
      migratedApprovalState: "approved_result_unknown",
      approvalId: "apr-approved-missing",
    });

    // Case 4: pending preserved as interrupted_pending (no auto-retry)
    const pendingRes = byToolCallId.get("tc-pending")!;
    expect(pendingRes.isError).toBe(true);
    expect((pendingRes.content[0] as { text: string }).text).toContain("禁止自动重试");
    expect(pendingRes.details).toMatchObject({
      migratedApprovalState: "interrupted_pending",
      approvalId: "apr-pending",
      inCheckpoint: true,
    });

    // Double restart -> strict no-op, zero duplicates!
    const snapshotBeforeRestart = fs.readFileSync(
      path.join(workspace, PI_SESSION_FILENAME),
      "utf8",
    );
    const second = migrateLegacySessionIfNeeded({
      sessionId: "sess-r14",
      workspaceDir: workspace,
      rootDir: workspace,
    });
    expect(second.migrated).toBe(false);
    expect(second.source).toBe("existing_pi");
    expect(
      fs.readFileSync(path.join(workspace, PI_SESSION_FILENAME), "utf8"),
    ).toBe(snapshotBeforeRestart);
  });
});

/* -------------------------------------------------------------------------- */
/*  5. thinkTagStream, navisCompactionExtension, mcpModelOutput, piEventBridge*/
/* -------------------------------------------------------------------------- */

describe("Phase 1.2: thinkTagStream, navisCompactionExtension, mcpModelOutput & piEventBridge invariants", () => {
  it("parses chunk-split <think>...</think> tags cleanly into thinking_delta + text_delta", async () => {
    const parser = new ThinkTagStreamParser();
    const segs = [
      ...parser.push("<thi"),
      ...parser.push("nk>Step 1: check pods"),
      ...parser.push("</th"),
      ...parser.push("ink>All pods healthy."),
      ...parser.flush(),
    ];
    const thinking = segs
      .filter((s) => s.kind === "thinking")
      .map((s) => s.text)
      .join("");
    const text = segs
      .filter((s) => s.kind === "text")
      .map((s) => s.text)
      .join("");
    expect(thinking).toBe("Step 1: check pods");
    expect(text).toBe("All pods healthy.");

    // Also verify wrapped Pi AssistantMessageEventStream
    const fakeModel = {
      id: "deepseek-r1",
      name: "DeepSeek R1",
      api: "openai-completions",
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      reasoning: true,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 64_000,
      maxTokens: 4096,
    } as Model<Api>;

    const wrapped = wrapStreamSimpleWithThinkTagExtractor((m) => {
      const s = createAssistantMessageEventStream();
      const msg: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "<think>plan</think>result" }],
        api: m.api,
        provider: m.provider,
        model: m.id,
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
      s.push({ type: "start", partial: { ...msg, content: [] } });
      s.push({ type: "text_start", contentIndex: 0, partial: { ...msg, content: [{ type: "text", text: "" }] } });
      s.push({ type: "text_delta", contentIndex: 0, delta: "<thi", partial: msg });
      s.push({ type: "text_delta", contentIndex: 0, delta: "nk>plan</th", partial: msg });
      s.push({ type: "text_delta", contentIndex: 0, delta: "ink>result", partial: msg });
      s.push({ type: "text_end", contentIndex: 0, content: "<think>plan</think>result", partial: msg });
      s.push({ type: "done", reason: "stop", message: msg });
      s.end(msg);
      return s;
    });

    const events: string[] = [];
    let finalMsg: AssistantMessage | undefined;
    const stream = wrapped(fakeModel, {} as never);
    for await (const ev of stream) {
      events.push(ev.type);
      if (ev.type === "done") finalMsg = ev.message;
    }
    expect(events).toContain("thinking_delta");
    expect(events).toContain("text_delta");
    expect(finalMsg?.content).toEqual([
      { type: "thinking", thinking: "plan" },
      { type: "text", text: "result" },
    ]);
  });

  it("applies CJK-aware token estimation, 70% soft pruning of old toolResult blocks, and K8s MCP output budgets", () => {
    // CJK estimation > ASCII-only chars/4
    expect(estimateTextTokens("请检查生产集群状态")).toBeGreaterThan(10);

    const bigOutput = "A".repeat(12 * 1024);
    const messages = [
      { role: "user" as const, content: "old q", timestamp: 1 },
      {
        role: "toolResult" as const,
        toolCallId: "tc-old",
        toolName: "bash",
        content: [{ type: "text" as const, text: bigOutput }],
        isError: false,
        timestamp: 2,
      },
      { role: "user" as const, content: "m1", timestamp: 3 },
      { role: "user" as const, content: "m2", timestamp: 4 },
      { role: "user" as const, content: "m3", timestamp: 5 },
      {
        role: "toolResult" as const,
        toolCallId: "tc-recent",
        toolName: "bash",
        content: [{ type: "text" as const, text: bigOutput }],
        isError: false,
        timestamp: 6,
      },
    ];

    const pruned = softPrunePiMessages(messages, 8 * 1024, 4);
    expect(pruned.changed).toBe(true);
    expect(pruned.prunedCount).toBe(1);
    const oldResult = pruned.messages[1] as Extract<
      (typeof messages)[number],
      { role: "toolResult" }
    >;
    const recentResult = pruned.messages[5] as Extract<
      (typeof messages)[number],
      { role: "toolResult" }
    >;
    const oldText = oldResult.content[0]!.text;
    const recentText = recentResult.content[0]!.text;
    expect(oldText).toContain("Navis 70% soft prune");
    expect(recentText).toBe(bigOutput);

    // MCP K8s pod logs tail-preserving truncation
    const manyLogs = {
      total: 500,
      entries: Array.from({ length: 500 }, (_, i) => ({
        ts: `2026-12-17T00:00:${String(i).padStart(2, "0")}Z`,
        line: `log-entry-${i}-` + "x".repeat(80),
      })),
    };
    const projected = projectMcpModelOutput("mcp__navis__k8s_get_pod_logs", {}, manyLogs);
    expect(projected.truncated).toBe(true);
    expect(projected.text).toContain("log-entry-499");
  });

  it("enforces piEventBridge invariants: tool.call before approval.requested, denied suppresses tool.result, skill.activated, tool.delta, compaction.status", () => {
    const events: CoworkEvent[] = [];
    const deniedIds = new Set<string>();
    const bridge = new PiEventBridge({
      sessionId: "sess-ev",
      emit: (ev) => events.push(ev),
      deniedToolCallIds: deniedIds,
      getActiveSkillEntries: () => [
        {
          id: "k8s-triage",
          name: "k8s-triage",
          filePath: "/skills/k8s-triage/SKILL.md",
          source: "bundled",
        },
      ],
    });

    bridge.beginTurn("turn-1");

    // Invariant #1: ensureToolCallEmitted before approval.requested
    bridge.ensureToolCallEmitted("tc-apr", "bash", { command: "rm -rf foo" });
    events.push({
      type: "approval.requested",
      sessionId: "sess-ev",
      timestamp: new Date().toISOString(),
      approval: {
        id: "apr-1",
        sessionId: "sess-ev",
        requestId: "apr-1",
        toolCallId: "tc-apr",
        kind: "can_use_tool",
        toolName: "bash",
        title: "Run command",
        summary: "rm -rf foo",
        input: { command: "rm -rf foo" },
        riskLevel: "destructive",
        createdAt: new Date().toISOString(),
      },
    });
    const callIdx = events.findIndex((e) => e.type === "tool.call" && e.toolId === "tc-apr");
    const aprIdx = events.findIndex((e) => e.type === "approval.requested");
    expect(callIdx).toBeGreaterThanOrEqual(0);
    expect(aprIdx).toBeGreaterThan(callIdx);

    // Channel B rejection suppresses synthetic tool.result
    deniedIds.add("tc-apr");
    bridge.handleSessionEvent({
      type: "tool_execution_end",
      toolCallId: "tc-apr",
      toolName: "bash",
      result: { content: [{ type: "text", text: "Blocked by user" }] },
      isError: true,
    } as AgentSessionEvent);
    expect(events.some((e) => e.type === "tool.result" && e.toolId === "tc-apr")).toBe(false);

    // SKILL.md read emits skill.activated
    bridge.handleSessionEvent({
      type: "tool_execution_start",
      toolCallId: "tc-skill",
      toolName: "read",
      args: { path: "/skills/k8s-triage/SKILL.md" },
    } as AgentSessionEvent);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "skill.activated",
        skillName: "k8s-triage",
        skillPath: "/skills/k8s-triage/SKILL.md",
        toolCallId: "tc-skill",
      }),
    );

    // tool_execution_update emits tool.delta for bash stdout and read_pdf progress
    bridge.handleSessionEvent({
      type: "tool_execution_update",
      toolCallId: "tc-bash",
      toolName: "bash",
      args: { command: "echo hi" },
      partialResult: {
        content: [{ type: "text", text: "live-line\n" }],
        details: { stream: "stdout", chunk: "live-line\n" },
      },
    } as AgentSessionEvent);
    bridge.handleSessionEvent({
      type: "tool_execution_update",
      toolCallId: "tc-pdf",
      toolName: "read_pdf",
      args: { path: "uploads/doc.pdf" },
      partialResult: {
        content: [{ type: "text", text: "正在阅读第 2 页 / 5" }],
        details: {
          progress: { currentPage: 2, totalPages: 5, pageRange: "1-5", phase: "extracting" },
        },
      },
    } as AgentSessionEvent);

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.delta",
        toolCallId: "tc-bash",
        stream: "stdout",
        chunk: "live-line\n",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.delta",
        toolCallId: "tc-pdf",
        stream: "progress",
        page: 2,
        totalPages: 5,
      }),
    );

    // compaction_start / compaction_end emit compaction.status
    bridge.handleSessionEvent({
      type: "compaction_start",
      reason: "manual",
    } as AgentSessionEvent);
    bridge.handleSessionEvent({
      type: "compaction_end",
      reason: "manual",
      aborted: false,
      willRetry: false,
      result: {
        summary: "Condensed summary",
        firstKeptEntryId: "e-1",
        tokensBefore: 90_000,
        estimatedTokensAfter: 12_000,
      },
    } as AgentSessionEvent);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "compaction.status", phase: "started", reason: "manual" }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "compaction.status",
        phase: "completed",
        tokensBefore: 90_000,
        tokensAfter: 12_000,
      }),
    );
  });
});

/* -------------------------------------------------------------------------- */
/*  6. PiSessionHost E2E + R19 Fail-Closed + R10 + R11 + Snapshot + Engine    */
/* -------------------------------------------------------------------------- */

describe("Phase 1.2: PiSessionHost end-to-end, R19 fail-closed, R10 tree/fork/regenerate, R11 queue & context snapshot", () => {
  it("R10 restores ordinary, queued, branched and migrated history from the leaf announced to Main", async () => {
    const sessionId = "r10-reopen";
    const workspaceDir = makeWorkspace(sessionId);
    const faux = fauxProvider({
      provider: "faux-leaf",
      api: "faux-leaf-api",
      models: [{ id: "leaf", name: "Leaf", contextWindow: 128_000, maxTokens: 4096 }],
    });
    faux.setResponses(["first answer", "queued answer", "branch answer"].map((s) => fauxAssistantMessage(s)));
    const persisted: { activeLeafId?: string | null } = {};
    const doneLeaves: Array<string | null | undefined> = [];
    const controller = createAgentRuntimeWorkerController(
      {
        postMessage(msg) {
          if (msg.type !== "event") return;
          if (msg.event.type === "session.tree.updated") {
            persisted.activeLeafId = msg.event.activeLeafId;
          } else if (msg.event.type === "turn.done") {
            doneLeaves.push(persisted.activeLeafId);
          }
        },
      },
      {
        piOptions: {
          ephemeralAgentDir: makeTempDir("navis-r10-"),
          configureModelRuntime: async (manager) => {
            const rt = manager.getRuntime();
            rt.registerNativeProvider(faux.provider);
            await rt.setRuntimeApiKey("faux-leaf", "test-lease");
            return rt.getPhysicalModel("faux-leaf", "leaf")!;
          },
        },
      },
    );
    const reopen = async (workspace = workspaceDir, migrate = false) => {
      await controller.handleMessage({ type: "stop_session", sessionId });
      await controller.handleMessage({
        type: "start_or_update_session",
        sessionId,
        workspaceDir: workspace,
        executionMode: "local",
        mounts: [],
        hideGlobs: [],
        permissionMode: "auto",
        thinkingEnabled: false,
        thinkingEffort: "off",
        systemPrompt: "You are a test assistant.",
        skillsPrompt: "",
        endpoint: makeEndpoint(),
        agentModelConfig: {
          subagentDefault: { followMain: true },
          enableRoleOverrides: false,
          roleOverrides: {},
        },
        mcpConfig: { internalHostServers: [], externalMcpServers: [] },
        legacyTimelineSeed: migrate ? [{ role: "user", text: "legacy input" }, { role: "assistant", text: "legacy answer" }] : undefined,
        ...persisted,
      });
      return controller.getSession(sessionId)!;
    };
    const history = () => {
      const messages = controller.getSession(sessionId)!.getAgentSession()!.agent.state.messages;
      return messages.filter((m) => m.role === "user").map((m) =>
        typeof m.content === "string" ? m.content : m.content.map((b) => b.type === "text" ? b.text : "").join(""),
      );
    };
    try {
      const fresh = await reopen();
      const setModel = vi.spyOn(fresh.getAgentSession()!, "setModel")
        .mockRejectedValueOnce(new Error("model unavailable"))
        .mockRejectedValueOnce(new Error("model unavailable"));
      await expect(fresh.updateModel(makeEndpoint({ model: "replacement" }))).rejects.toThrow("model unavailable");
      await expect(fresh.sendMessage({
        type: "send_message", sessionId, text: "must not reach the old model",
      })).rejects.toThrow("model unavailable");
      expect(history()).toEqual([]);
      await fresh.sendMessage({ type: "send_message", sessionId, text: "first", entryId: "u1" });
      expect(setModel).toHaveBeenCalledTimes(3);
      setModel.mockRestore();
      const firstLeaf = fresh.getSessionManager()!.getLeafId()!;
      expect(fresh.getSessionManager()!.getEntry(firstLeaf)).toMatchObject({ customType: "navis.timeline_anchor" });
      expect(doneLeaves).toEqual([firstLeaf]);
      const restored = await reopen();
      expect(history()).toEqual(["first"]);
      const queue = restored.getQueueCoordinator()!;
      queue.enqueueFollowUp({ id: "q1", text: "queued" });
      await queue.dispatchNextQueued({ expectedItemId: "q1", turnId: "turn-q1" });
      expect(doneLeaves.at(-1)).toBe(restored.getSessionManager()!.getLeafId());
      const queued = await reopen();
      expect(history()).toEqual(["first", "queued"]);
      expect(await queued.navigateBranch(firstLeaf)).toMatchObject({ ok: true });
      await queued.sendMessage({ type: "send_message", sessionId, text: "alternate", entryId: "u2" });
      await reopen();
      expect(history()).toEqual(["first", "alternate"]);

      // Older session.json records have no leaf. Explicit null alone resets the tree.
      delete persisted.activeLeafId;
      await reopen();
      expect(history()).toEqual(["first", "alternate"]);
      expect(persisted.activeLeafId).toBeTruthy();
      persisted.activeLeafId = null;
      await reopen();
      expect(history()).toEqual([]);
      delete persisted.activeLeafId;
      const legacy = makeWorkspace("legacy");
      await reopen(legacy, true);
      expect(history()).toEqual(["legacy input"]);
      expect(persisted.activeLeafId).toBeTruthy();
      await reopen(legacy);
      expect(history()).toEqual(["legacy input"]);
    } finally {
      await controller.shutdown();
    }
  });

  it("runs a real Pi 1.10.0 end-to-end turn with SKILL.md activation, read_pdf progress, AGENTS.md snapshot, R10 tree/fork/regenerate & R11 queue", async () => {
    const workspace = makeWorkspace("e2e-pi");
    const mountDir = makeTempDir("navis-mount-");
    const skillDir = makeTempDir("navis-skills-");
    const ephemeralDir = makeTempDir("navis-ephemeral-");

    // Create mounted AGENTS.md
    fs.writeFileSync(
      path.join(mountDir, "AGENTS.md"),
      "# Repo Rules\nAlways run unit tests before deploy.\n",
      "utf8",
    );

    // Create progressive SKILL.md
    const mySkillDir = path.join(skillDir, "ops-postmortem");
    fs.mkdirSync(mySkillDir, { recursive: true });
    const skillMdPath = path.join(mySkillDir, "SKILL.md");
    fs.writeFileSync(
      skillMdPath,
      "---\nname: ops-postmortem\ndescription: Postmortem runbook\n---\n# Steps\n1. Check timeline.\n",
      "utf8",
    );

    // Create synthetic PDF in uploads/
    const pdfPath = path.join(workspace, "uploads", "incident.pdf");
    fs.writeFileSync(pdfPath, createMinimalSyntheticPdf("Navis Incident Report Alpha"));

    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    fs.writeFileSync(path.join(workspace, "uploads", "screen.png"), Buffer.from(png, "base64"));

    // Real Pi FauxProvider
    const faux = fauxProvider({
      provider: "faux-p1",
      api: "faux-p1-api",
      models: [
        {
          id: "faux-model",
          name: "Faux Model",
          input: ["text", "image"],
          contextWindow: 128_000,
          maxTokens: 4096,
        },
      ],
    });
    let releaseModel!: () => void;
    const waitingForApproval = new Promise<void>((resolve) => { releaseModel = resolve; });
    faux.setResponses([
      // Turn 1: verify the actual model input, including the image bytes.
      async (context) => {
        expect(context.messages.at(-1)?.content).toContainEqual(
          expect.objectContaining({ type: "image", data: png, mimeType: "image/png" }),
        );
        return fauxAssistantMessage([
          fauxToolCall("read", { path: skillMdPath }, { id: "tc-read-skill" }),
          fauxToolCall("read_pdf", { path: "uploads/incident.pdf", mode: "text" }, { id: "tc-read-pdf" }),
        ]);
      },
      fauxAssistantMessage("Analyzed incident report and runbook."),
      // A blocked model must not delay the dispatch acknowledgement.
      async (context) => {
        await waitingForApproval;
        expect(JSON.stringify(context.messages.at(-1))).toContain("notes.txt");
        return fauxAssistantMessage("Queued follow-up completed.");
      },
      // Turn 3 (regenerate Turn 1): alternative branch reply
      async (context) => {
        expect(context.messages.at(-1)?.content).toContainEqual(
          expect.objectContaining({ type: "image", data: png, mimeType: "image/png" }),
        );
        return fauxAssistantMessage("Regenerated analysis v2.");
      },
    ]);

    const outbound: AgentWorkerOutboundMessage[] = [];
    const controller = createAgentRuntimeWorkerController(
      { postMessage: (msg) => {
        outbound.push(msg);
        if (msg.type === "host_rpc_request" && msg.method === "acquire_model_lease") {
          const endpoint = makeEndpoint();
          if (msg.params.modelOverride === "text-only") {
            endpoint.modelSpec = { id: "text-only", capabilities: ["tools"], enabled: true };
          }
          void controller.handleMessage({ type: "host_rpc_response", requestId: msg.requestId, result: endpoint });
        }
      } },
      {
        piOptions: {
          ephemeralAgentDir: ephemeralDir,
          configureModelRuntime: async (manager) => {
            const rt = manager.getRuntime();
            rt.registerNativeProvider(faux.provider);
            await rt.setRuntimeApiKey("faux-p1", "test-lease-token");
            return rt.getPhysicalModel("faux-p1", "faux-model")!;
          },
        },
      },
    );
    expect(controller.engine).toBe("pi");

    const mount: FolderMount = {
      id: "m-1",
      name: "repo",
      hostPath: mountDir,
      vmPath: "/sessions/sess-e2e/mnt/repo",
      mode: "rw",
      addedAt: new Date().toISOString(),
    };

    await controller.handleMessage({
      type: "start_or_update_session",
      sessionId: "sess-e2e",
      workspaceDir: workspace,
      executionMode: "local",
      mounts: [mount],
      hideGlobs: [...DEFAULT_HIDE_GLOBS],
      permissionMode: "auto",
      thinkingEnabled: false,
      thinkingEffort: "off",
      skillPaths: [skillDir],
      systemPrompt: "You are Navis Pi Assistant.",
      skillsPrompt: "",
      endpoint: makeEndpoint(),
      agentModelConfig: {
        subagentDefault: { followMain: true },
        enableRoleOverrides: false,
        roleOverrides: {},
      },
      mcpConfig: {
        internalHostServers: [],
        externalMcpServers: [],
      },
    });

    const events = () =>
      outbound
        .filter((m): m is Extract<AgentWorkerOutboundMessage, { type: "event" }> => m.type === "event")
        .map((m) => m.event);

    expect(events()).toContainEqual(
      expect.objectContaining({ type: "session.init", engine: "pi" }),
    );

    // Send Turn 1
    await controller.handleMessage({
      type: "send_message",
      sessionId: "sess-e2e",
      entryId: "tl-user-1",
      text: "Check the runbook and incident PDF.",
      attachments: ["screen.png"],
    });

    await waitFor(() =>
      events().filter((e) => e.type === "turn.done").length >= 1,
    );

    const turn1Events = events();
    expect(turn1Events).toContainEqual(
      expect.objectContaining({
        type: "skill.activated",
        skillName: "ops-postmortem",
        toolCallId: "tc-read-skill",
      }),
    );
    expect(turn1Events).toContainEqual(
      expect.objectContaining({
        type: "tool.delta",
        toolCallId: "tc-read-pdf",
        stream: "progress",
      }),
    );
    expect(turn1Events).toContainEqual(
      expect.objectContaining({
        type: "tool.result",
        toolId: "tc-read-pdf",
        isError: false,
      }),
    );
    const pdfToolResult = turn1Events.find(
      (e): e is Extract<CoworkEvent, { type: "tool.result" }> =>
        e.type === "tool.result" && e.toolId === "tc-read-pdf",
    );
    expect(pdfToolResult?.output).toContain("Navis Incident Report Alpha");

    // Verify get_context_snapshot (4-segment breakdown + AGENTS.md + activated skill)
    await controller.handleMessage({
      type: "get_context_snapshot",
      requestId: "ctx-req-1",
      sessionId: "sess-e2e",
    });
    const ctxMsg = outbound.find(
      (m): m is Extract<AgentWorkerOutboundMessage, { type: "context_snapshot_result" }> =>
        m.type === "context_snapshot_result" && m.requestId === "ctx-req-1",
    );
    expect(ctxMsg).toBeDefined();
    expect(ctxMsg!.snapshot.breakdown.systemAndRules).toBeGreaterThan(0);
    expect(ctxMsg!.snapshot.breakdown.history).toBeGreaterThan(0);
    expect(ctxMsg!.snapshot.breakdown.toolCache).toBeGreaterThan(0);
    expect(ctxMsg!.snapshot.loadedAgentsFiles).toHaveLength(1);
    expect(ctxMsg!.snapshot.loadedAgentsFiles[0]!.path).toContain("AGENTS.md");
    expect(ctxMsg!.snapshot.activeSkills.some((s) => s.name === "ops-postmortem")).toBe(true);

    // R11: queue_followup + update_queued + reorder_queue + dispatch_next_queued
    await controller.handleMessage({
      type: "queue_followup",
      requestId: "q-1",
      sessionId: "sess-e2e",
      text: "Followup A",
      attachments: ["missing.png"],
    });
    await controller.handleMessage({
      type: "queue_followup",
      requestId: "q-2",
      itemId: "renderer-item-b",
      sessionId: "sess-e2e",
      text: "Followup B",
    });
    const q2Res = outbound.find(
      (m): m is Extract<AgentWorkerOutboundMessage, { type: "queue_mutation_result" }> =>
        m.type === "queue_mutation_result" && m.requestId === "q-2",
    )!;
    expect(q2Res.items).toHaveLength(2);
    const [itemA, itemB] = q2Res.items!;
    expect(itemB!.id).toBe("renderer-item-b");

    await controller.handleMessage({
      type: "update_queued",
      requestId: "q-upd",
      sessionId: "sess-e2e",
      itemId: itemB!.id,
      text: "Followup B edited",
      attachments: ["notes.txt"],
    });
    await controller.handleMessage({
      type: "reorder_queue",
      requestId: "q-reord",
      sessionId: "sess-e2e",
      orderedIds: [itemB!.id, itemA!.id],
    });
    const reordRes = outbound.find(
      (m): m is Extract<AgentWorkerOutboundMessage, { type: "queue_mutation_result" }> =>
        m.type === "queue_mutation_result" && m.requestId === "q-reord",
    )!;
    expect(reordRes.ok).toBe(true);
    expect(reordRes.items?.map((i) => i.text)).toEqual(["Followup B edited", "Followup A"]);

    const queuedEventOffset = events().length;
    const dispatching = controller.handleMessage({
      type: "dispatch_next_queued",
      requestId: "q-disp-1",
      sessionId: "sess-e2e",
      expectedItemId: itemB!.id,
      turnId: "turn-queued-2",
    });
    const replies = () => outbound.filter((m) =>
      m.type === "dispatch_next_queued_result" && m.requestId === "q-disp-1",
    );
    const queuedEvents = () => events().slice(queuedEventOffset);
    try {
      await waitFor(() => queuedEvents().some((e) => e.type === "queue.started"));
      expect(replies()).toEqual([expect.objectContaining({ ok: true })]);
      expect(queuedEvents().some((e) => e.type === "turn.done")).toBe(false);
      expect(queuedEvents()).toContainEqual(expect.objectContaining({
        type: "queue.started", entryId: itemB!.id, turnId: "turn-queued-2",
        text: "Followup B edited", attachments: ["notes.txt"],
      }));
      await controller.handleMessage({
        type: "promote_queued_to_steer", requestId: "q-promote",
        sessionId: "sess-e2e", itemId: itemA!.id,
      });
      expect(outbound).toContainEqual(expect.objectContaining({
        type: "queue_mutation_result", requestId: "q-promote", ok: false,
        code: "STEER_FAILED", error: expect.any(String),
        items: [expect.objectContaining({ id: itemA!.id, status: "queued", attachments: ["missing.png"] })],
      }));
      expect(controller.getSession("sess-e2e")!.getQueueCoordinator()!.getSnapshot().steering).toEqual([]);
    } finally {
      releaseModel();
      await dispatching;
    }
    expect(replies()).toHaveLength(1);
    const deltas = queuedEvents().filter((e) => e.type === "text.delta");
    expect(deltas.map((e) => e.delta).join("")).toBe("Queued follow-up completed.");
    expect(deltas.every((e) => e.turnId === "turn-queued-2")).toBe(true);
    expect(queuedEvents().filter((e) => e.type === "turn.done")).toEqual([
      expect.objectContaining({ turnId: "turn-queued-2", status: "completed" }),
    ]);
    expect(queuedEvents().at(-1)).toMatchObject({
      type: "queue.updated", readyForDispatch: true, followUp: [{ id: itemA!.id }],
    });

    // R10: get_session_tree + fork_session (isolated) + regenerate_turn + navigate_branch
    await controller.handleMessage({
      type: "get_session_tree",
      requestId: "tree-1",
      sessionId: "sess-e2e",
    });
    const treeRes = outbound.find(
      (m): m is Extract<AgentWorkerOutboundMessage, { type: "session_tree_result" }> =>
        m.type === "session_tree_result" && m.requestId === "tree-1",
    )!;
    expect(treeRes.tree.activeLeafId).toBeTruthy();
    const firstUserNode = treeRes.tree.nodes.find((n) => n.role === "user")!;
    expect(firstUserNode).toBeDefined();

    // Isolated fork
    const forkDir = makeWorkspace("e2e-fork");
    await controller.handleMessage({
      type: "fork_session",
      requestId: "fork-1",
      sessionId: "sess-e2e",
      fromEntryId: treeRes.tree.activeLeafId!,
      targetSessionId: "sess-e2e-fork",
      targetWorkspaceDir: forkDir,
    });
    const forkRes = outbound.find(
      (m): m is Extract<AgentWorkerOutboundMessage, { type: "fork_session_result" }> =>
        m.type === "fork_session_result" && m.requestId === "fork-1",
    )!;
    expect(forkRes.ok).toBe(true);
    expect(fs.existsSync(path.join(forkDir, PI_SESSION_FILENAME))).toBe(true);

    // Regenerate Turn 1 -> creates new sibling branch without deleting Turn 1
    const retry = {
      type: "regenerate_turn" as const,
      sessionId: "sess-e2e",
      entryId: "tl-user-1",
      history: [{ id: "tl-user-1", role: "user" as const, text: "Check the runbook and incident PDF.", attachments: ["screen.png"] }],
    };
    const managed = controller.getSession("sess-e2e")!;
    await expect(managed.regenerateTurn({ ...retry, model: "text-only" })).rejects.toThrow("不支持图片");
    await managed.updateModel(makeEndpoint({
      modelSpec: { id: "text-only", capabilities: ["tools"], enabled: true },
    }));
    const beforeRegeneration = events().length;
    await controller.handleMessage({ ...retry, model: "faux-model" });
    await waitFor(() =>
      events().slice(beforeRegeneration).some((e) => e.type === "session.tree.updated"),
    );

    // Navigate back to firstUserNode via resolveBranchDisplayLeaf (NEVER rewinds to null!)
    await controller.handleMessage({
      type: "navigate_branch",
      requestId: "nav-1",
      sessionId: "sess-e2e",
      targetEntryId: firstUserNode.id,
    });
    const navRes = outbound.find(
      (m): m is Extract<AgentWorkerOutboundMessage, { type: "navigate_branch_result" }> =>
        m.type === "navigate_branch_result" && m.requestId === "nav-1",
    )!;
    expect(navRes.ok).toBe(true);
    expect(navRes.activeLeafId).toBeTruthy();

    await controller.shutdown();
  });

  it("R19 Fail-Closed: aborts session init with ApprovalExtensionInitError and 0 turns if navis-approval fails to register", async () => {
    const workspace = makeWorkspace("r19-fail");
    const ephemeralDir = makeTempDir("navis-r19-ephemeral-");
    const revokedRpcCalls: Array<Record<string, unknown>> = [];

    const brokenApprovalExtension: InlineExtension = {
      name: "navis-approval",
      factory: () => {
        throw new Error("Simulated extension load crash");
      },
    };

    const outbound: AgentWorkerOutboundMessage[] = [];
    let controller!: ReturnType<typeof createAgentRuntimeWorkerController>;
    controller = createAgentRuntimeWorkerController(
      {
        postMessage: (msg) => {
          outbound.push(msg);
          if (msg.type === "host_rpc_request" && msg.method === "revoke_task_scope_leases") {
            revokedRpcCalls.push(msg.params);
            void controller.handleMessage({
              type: "host_rpc_response",
              requestId: msg.requestId,
              result: { ok: true, revokedCount: 1 },
            });
          }
        },
      },
      {
        piOptions: {
          ephemeralAgentDir: ephemeralDir,
          createApprovalExtensionOverride: () => brokenApprovalExtension,
        },
      },
    );

    await expect(
      controller.handleMessage({
        type: "start_or_update_session",
        sessionId: "sess-r19-fail",
        workspaceDir: workspace,
        executionMode: "local",
        mounts: [],
        hideGlobs: [...DEFAULT_HIDE_GLOBS],
        permissionMode: "ask",
        thinkingEnabled: false,
        thinkingEffort: "off",
        systemPrompt: "",
        skillsPrompt: "",
        endpoint: makeEndpoint(),
        agentModelConfig: {
          subagentDefault: { followMain: true },
          enableRoleOverrides: false,
          roleOverrides: {},
        },
        mcpConfig: {
          internalHostServers: [],
          externalMcpServers: [],
        },
      }),
    ).rejects.toBeInstanceOf(ApprovalExtensionInitError);

    // Zero session.init emitted & issued lease was revoked on failure!
    const initEvents = outbound.filter(
      (m) => m.type === "event" && m.event.type === "session.init",
    );
    expect(initEvents).toHaveLength(0);
    expect(revokedRpcCalls).toHaveLength(1);
    expect(revokedRpcCalls[0]?.tokens).toContain("lease-token-phase1-secret-256bit");

    await controller.shutdown();
  });

  it("unconditionally runs Pi 1.10.0 engine regardless of legacy environment variables", async () => {
    const prevEnv = process.env.NAVIS_AGENT_ENGINE;
    try {
      process.env.NAVIS_AGENT_ENGINE = "legacy";
      const controller = createAgentRuntimeWorkerController({
        postMessage: () => undefined,
      });
      expect(controller.engine).toBe("pi");
      await controller.shutdown();
    } finally {
      if (prevEnv === undefined) {
        delete process.env.NAVIS_AGENT_ENGINE;
      } else {
        process.env.NAVIS_AGENT_ENGINE = prevEnv;
      }
    }
  });

  it("enforces zero `ai` / `@ai-sdk/*` imports across all files in src/workers/ and src/main/", () => {
    const walkTs = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...walkTs(full));
        } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
          out.push(full);
        }
      }
      return out;
    };
    const workersDir = path.resolve(process.cwd(), "src", "workers");
    const mainDir = path.resolve(process.cwd(), "src", "main");
    expect(fs.existsSync(path.join(workersDir, "agent"))).toBe(false);
    const files = [...walkTs(workersDir), ...walkTs(mainDir)];
    expect(files.length).toBeGreaterThanOrEqual(25);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      expect(
        content,
        `Forbidden Vercel AI SDK import detected in ${path.relative(process.cwd(), file)}`,
      ).not.toMatch(/from\s+["'](?:ai|@ai-sdk\/[^"']+)["']/);
    }
  });

  it("verifies PiWorkerHostToolBridge RPCs (acquire_model_lease, acquire_mcp_lease, revoke_task_scope_leases, cancel_mcp_approval_by_invocation, host_dialog)", async () => {
    const posted: AgentWorkerOutboundMessage[] = [];
    const bridge = new PiWorkerHostToolBridge({
      postMessage: (m) => {
        posted.push(m);
        if (m.type === "host_rpc_request") {
          setTimeout(() => {
            if (m.method === "acquire_mcp_lease") {
              bridge.handleRpcResponse({
                type: "host_rpc_response",
                requestId: m.requestId,
                result: { url: "http://127.0.0.1:9999/mcp", token: "mcp-lease-tok" },
              });
            } else if (m.method === "acquire_model_lease") {
              bridge.handleRpcResponse({
                type: "host_rpc_response",
                requestId: m.requestId,
                result: makeEndpoint({ profileId: String(m.params.profileId) }),
              });
            } else {
              bridge.handleRpcResponse({
                type: "host_rpc_response",
                requestId: m.requestId,
                result: { ok: true, cancelled: true, revokedCount: 1 },
              });
            }
          }, 5);
        } else if (m.type === "event" && m.event.type === "dialog.requested") {
          const dialogId = m.event.dialog.id;
          setTimeout(() => {
            bridge.resolveDialog(dialogId, { selectedValues: ["opt-a"] });
          }, 5);
        }
      },
    });

    const modelEp = await bridge.acquireModelLease("s1", "prof-2", {
      taskScope: "s1:sub-1",
      readOnly: true,
    });
    expect(modelEp.profileId).toBe("prof-2");

    const mcpLease = await bridge.acquireMcpLease("s1", {
      executionMode: "local",
      taskScope: "s1:sub-1",
      readOnly: true,
    });
    expect(mcpLease.token).toBe("mcp-lease-tok");

    const cancelRes = await bridge.cancelMcpApprovalByInvocation("s1", {
      taskScope: "s1:sub-1",
      invocationId: "inv-123",
    });
    expect(cancelRes.cancelled).toBe(true);

    const revokeRes = await bridge.revokeTaskScopeLeases("s1", "s1:sub-1", ["tok-1"]);
    expect(revokeRes.ok).toBe(true);

    const dialogAns = await bridge.requestHostDialog("s1", {
      prompt: "Choose target",
      options: [{ label: "Option A", value: "opt-a" }],
    });
    expect(dialogAns.selectedValues).toEqual(["opt-a"]);

    bridge.dispose();
  });
});

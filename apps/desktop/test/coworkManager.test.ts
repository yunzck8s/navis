import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AuthStatus, CoworkEvent } from "@navis/ipc-contract";
import { isModelProfileConfigured } from "../src/main/authEnvBuilder.js";
import { CoworkManager } from "../src/main/coworkManager.js";
import { OpsDaemonClient } from "../src/main/opsDaemonClient.js";
import { SkillLoader } from "../src/main/skillLoader.js";
import { VmClient } from "../src/main/vmClient.js";
import type {
  CliWorkerInboundMessage,
  CliWorkerOutboundMessage,
} from "../src/workers/workerMessages.js";

function makeAuthStatus(opts: { claude?: boolean; codex?: boolean } = {}): AuthStatus {
  return {
    claude: {
      installed: Boolean(opts.claude),
      authenticated: Boolean(opts.claude),
      loginCommand: "claude /login",
      note: opts.claude ? "已登录" : "未登录",
    },
    codex: {
      installed: Boolean(opts.codex),
      authenticated: Boolean(opts.codex),
      loginCommand: "codex login",
      note: opts.codex ? "已登录" : "未登录",
    },
    opsDaemonConnected: false,
  };
}

const tmpDirs: string[] = [];

function mkTemp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-cowork-mgr-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("CoworkManager session lifecycle, mounts, uploads, outputs & search", () => {
  it("manages sessions, guards system mounts, previews & exports outputs safely, and searches transcripts", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const projectDir = path.join(base, "sample-project");
    const exportDir = path.join(base, "exports");
    const uploadSrc = path.join(base, "notes.txt");

    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(exportDir, { recursive: true });
    fs.writeFileSync(uploadSrc, "Incident timeline log line");

    const events: CoworkEvent[] = [];
    const opsDaemon = new OpsDaemonClient(dataDir);
    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
      toggleStatePath: path.join(dataDir, "skills-state.json"),
    });

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      broadcastEvent: (ev) => events.push(ev),
    });

    try {
      const session = await mgr.createSession({ title: "Audit Run" });
      expect(session.id).toMatch(/^cw-/);

      // Rejects mounting OS system root
      await expect(
        mgr.addFolderMount({
          sessionId: session.id,
          hostPath: process.platform === "win32" ? "C:\\Windows" : "/etc",
          mode: "ro",
        }),
      ).rejects.toThrow(/禁止挂载系统目录/);

      // Allows mounting normal project dir & updating mode
      const mount = await mgr.addFolderMount({
        sessionId: session.id,
        hostPath: projectDir,
        mode: "rw",
      });
      expect(mount.mode).toBe("rw");

      const upgraded = await mgr.updateFolderMountMode({
        sessionId: session.id,
        mountId: mount.id,
        mode: "rwd",
      });
      expect(upgraded.mode).toBe("rwd");

      // Uploads file safely into uploads/
      const uploaded = await mgr.uploadFiles({
        sessionId: session.id,
        filePaths: [uploadSrc],
      });
      expect(uploaded).toHaveLength(1);
      expect(uploaded[0].name).toBe("notes.txt");

      // Outputs preview + path traversal rejection + export
      const outputFile = path.join(session.workspaceDir, "outputs", "report.md");
      fs.writeFileSync(outputFile, "# Summary\nAll checks passed.");

      const outputs = mgr.listOutputs(session.id);
      expect(outputs.some((o) => o.relativePath === "report.md")).toBe(true);

      const preview = mgr.readOutputPreview({
        sessionId: session.id,
        relativePath: "report.md",
      });
      expect(preview.encoding).toBe("utf8");
      expect(preview.content).toContain("All checks passed.");

      // Large output > maxBytes truncates cleanly without throwing even under hard-cap readSafeFile
      const largeFile = path.join(session.workspaceDir, "outputs", "large.log");
      fs.writeFileSync(largeFile, "A".repeat(2048));
      const largePreview = mgr.readOutputPreview({
        sessionId: session.id,
        relativePath: "large.log",
        maxBytes: 256,
      });
      expect(largePreview.truncated).toBe(true);
      expect(largePreview.sizeBytes).toBe(2048);
      expect(largePreview.content).toHaveLength(256);

      expect(() =>
        mgr.resolveSafeOutputFilePath(session.id, "../../secret.txt"),
      ).toThrow(/escapes|traversal|forbidden/i);

      const exported = mgr.exportOutput(
        { sessionId: session.id, relativePath: "report.md" },
        exportDir,
      );
      expect(exported.ok).toBe(true);
      expect(fs.readFileSync(exported.exportedPath, "utf8")).toContain(
        "All checks passed.",
      );

      // Transcript search across saved JSONL
      fs.writeFileSync(
        path.join(session.workspaceDir, "transcript.jsonl"),
        `${JSON.stringify({
          kind: "text",
          text: "Root cause identified: CrashLoopBackOff on payments pod.",
          timestamp: new Date().toISOString(),
        })}\n`,
      );
      const hits = await mgr.searchTranscripts({
        query: "CrashLoopBackOff",
        limit: 10,
      });
      expect(hits).toHaveLength(1);
      expect(hits[0].sessionId).toBe(session.id);

      // Schedules CRUD
      const sch = mgr.createSchedule({
        name: "Daily Digest",
        cron: "0 9 * * *",
        prompt: "Summarize cluster status",
        profileId: "claude-subscription",
        harness: "claude",
        readOnly: true,
      });
      expect(mgr.listSchedules()).toHaveLength(1);
      expect(mgr.toggleSchedule(sch.id, false).enabled).toBe(false);
      mgr.deleteSchedule(sch.id);
      expect(mgr.listSchedules()).toHaveLength(0);
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("wires VM-mode Claude/Codex protocols with initialize-before-turn and routes fs_delete_blocked to upgrade_rwd", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const repoDir = path.join(base, "repo");
    fs.mkdirSync(repoDir, { recursive: true });

    const events: CoworkEvent[] = [];
    const spawnCalls: Array<{ command: string; args: string[] }> = [];
    const stdinWrites: Array<{ processId: string; line: Record<string, unknown> }> = [];
    const mountedCalls: Array<{ mode: string }> = [];

    const opsDaemon = new OpsDaemonClient(dataDir);
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });

    let mgrRef: CoworkManager | null = null;
    const mockVmClient = {
      getExecutionMode: () => ({ mode: "vm" as const, localExecConsented: false }),
      getStatus: async () => ({
        platform: "win32" as const,
        executionMode: "vm" as const,
        localExecConsented: false,
        hypervisorAvailable: true,
        hypervisorDetail: "ok",
        servicePipePath: "\\\\.\\pipe\\navis-cowork-svc",
        serviceConnected: true,
        serviceDetail: "connected",
        bundleReady: true,
        bundleDir: base,
        bundleDisks: [],
        vmRunning: true,
        guestConnected: true,
        actionableHint: "ready",
      }),
      mountPath: async (_sid: string, mount: { mode: string }) => {
        mountedCalls.push({ mode: mount.mode });
        return { ok: true };
      },
      spawnInVm: async (params: { sessionId: string; command: string; args: string[] }) => {
        spawnCalls.push({ command: params.command, args: params.args });
        return { processId: `vm-proc-${spawnCalls.length}` };
      },
      writeStdinToVm: async (processId: string, data: string) => {
        const parsed = JSON.parse(data.trim()) as Record<string, unknown>;
        stdinWrites.push({ processId, line: parsed });

        // Simulate guest CLI responses via handleVmEvent("stdout", ...)
        if (parsed.type === "control_request" && (parsed.request as { subtype?: string })?.subtype === "initialize") {
          mgrRef?.handleVmEvent("stdout", {
            processId,
            data: `${JSON.stringify({
              type: "control_response",
              response: { subtype: "success", request_id: parsed.request_id, response: { ok: true } },
            })}\n`,
          });
        } else if (parsed.type === "user") {
          mgrRef?.handleVmEvent("stdout", {
            processId,
            data: `${JSON.stringify({
              type: "stream_event",
              event: { type: "content_block_delta", delta: { type: "text_delta", text: "VM reply" } },
            })}\n`,
          });
        } else if (parsed.method === "initialize") {
          mgrRef?.handleVmEvent("stdout", {
            processId,
            data: `${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: {} })}\n`,
          });
        } else if (parsed.method === "thread/start") {
          mgrRef?.handleVmEvent("stdout", {
            processId,
            data: `${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { model: "gpt-5.3-codex", thread: { id: "thr-vm-1" } } })}\n`,
          });
        } else if (parsed.method === "mcpServerStatus/list") {
          mgrRef?.handleVmEvent("stdout", {
            processId,
            data: `${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { data: [] } })}\n`,
          });
        } else if (parsed.method === "turn/start") {
          mgrRef?.handleVmEvent("stdout", {
            processId,
            data: `${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: {} })}\n`,
          });
        }
      },
      killInVm: async () => undefined,
      dispose: () => undefined,
    } as unknown as VmClient;

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient: mockVmClient,
      skillLoader,
      getAuthStatus: () => makeAuthStatus({ claude: true, codex: true }),
      broadcastEvent: (ev) => events.push(ev),
    });
    mgrRef = mgr;

    try {
      // 1. Claude VM session: must send initialize BEFORE user message
      const claudeSession = await mgr.createSession({
        title: "VM Claude",
        harness: "claude",
      });
      const mount = await mgr.addFolderMount({
        sessionId: claudeSession.id,
        hostPath: repoDir,
        mode: "rw",
      });
      await mgr.sendMessage({ sessionId: claudeSession.id, text: "Hello VM" });

      expect(spawnCalls[0].command).toBe("claude");
      expect(spawnCalls[0].args).toContain("--await-initialize");
      const claudeWrites = stdinWrites.filter((w) => w.processId === "vm-proc-1");
      expect(claudeWrites[0].line.type).toBe("control_request");
      expect((claudeWrites[0].line.request as { subtype: string }).subtype).toBe("initialize");
      expect(claudeWrites[1].line.type).toBe("user");
      expect(events.some((e) => e.type === "text.delta" && e.delta === "VM reply")).toBe(true);

      // 2. fs_delete_blocked -> upgrade_rwd approval -> approving upgrades mount to rwd
      mgr.handleVmEvent("fs_delete_blocked", {
        sessionId: claudeSession.id,
        shareName: mount.name,
        path: `${mount.vmPath}/old.txt`,
      });
      const rwdEvt = events.find(
        (e) => e.type === "approval.requested" && e.approval.kind === "upgrade_rwd",
      );
      expect(rwdEvt).toBeDefined();
      if (rwdEvt?.type === "approval.requested") {
        expect(rwdEvt.approval.title).toContain("升级目录");
        await mgr.decideApproval({
          approvalId: rwdEvt.approval.id,
          decision: "upgrade_rwd",
        });
        expect(mgr.getSession(claudeSession.id)?.mounts[0].mode).toBe("rwd");
        expect(mountedCalls.some((m) => m.mode === "rwd")).toBe(true);
      }

      // 3. Codex VM session: must spawn codex app-server --stdio (NOT Claude flags)
      const codexSession = await mgr.createSession({
        title: "VM Codex",
        harness: "codex",
        profileId: "chatgpt-codex-subscription",
      });
      await mgr.sendMessage({ sessionId: codexSession.id, text: "Inspect repo" });

      expect(spawnCalls[1].command).toBe("codex");
      expect(spawnCalls[1].args).toContain("app-server");
      expect(spawnCalls[1].args).toContain("--stdio");
      expect(spawnCalls[1].args).not.toContain("--await-initialize");
    } finally {
      mgr.dispose();
      opsDaemon.stop();
    }
  });

  it("auto-sandbox never blocks sendMessage with LocalExecConsent when VM is unavailable, and auto-starts VM when startable", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const opsDaemon = new OpsDaemonClient(dataDir);
    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-autosandbox-pipe",
      bundleDir: path.join(base, "missing-bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });

    // Save DeepSeek API key so a configured model exists
    await opsDaemon.saveProfile({
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      harness: "claude",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      authHeader: "bearer",
      apiKey: "sk-deepseek-test-key",
    });

    const workerSent: CliWorkerInboundMessage[] = [];
    const workerBus: { listener?: (msg: CliWorkerOutboundMessage) => void } = {};
    const events: CoworkEvent[] = [];

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      getAuthStatus: () => makeAuthStatus({ claude: false, codex: false }),
      cliWorker: {
        postMessage: (m) => workerSent.push(m),
        onMessage: (h) => {
          workerBus.listener = h;
        },
      },
      broadcastEvent: (ev) => events.push(ev),
    });

    try {
      // VM defaults to "vm" with localExecConsented=false
      expect(vmClient.getExecutionMode()).toEqual({
        mode: "vm",
        localExecConsented: false,
      });

      const session = await mgr.createSession();
      expect(session.title).toBe("新任务");
      expect(session.profileId).toBe("deepseek");
      expect(session.executionMode).toBe("vm");

      // sendMessage transparently falls back to isolated per-session workspace WITHOUT LocalExecConsent error
      const res = await mgr.sendMessage({
        sessionId: session.id,
        text: "帮我检查当前目录结构",
      });
      expect(res.ok).toBe(true);
      expect(
        events.some(
          (e) =>
            e.type === "error" &&
            (e.code === "LOCAL_EXEC_CONSENT_REQUIRED" || e.code === "VM_NOT_RUNNING"),
        ),
      ).toBe(false);

      const startMsg = workerSent.find((m) => m.type === "start_session");
      expect(startMsg).toBeDefined();
      if (startMsg?.type === "start_session") {
        expect(startMsg.cwd).toBe(session.workspaceDir);
        expect(startMsg.appendSystemPrompt).toContain(
          path.join(session.workspaceDir, "outputs"),
        );
      }
      expect(workerSent.some((m) => m.type === "send_message")).toBe(true);

      // Auto-titled from first Chinese prompt
      expect(mgr.getSession(session.id)?.title).toBe("帮我检查当前目录结构");

      // Worker approval & dialog events are localized to crisp Simplified Chinese
      workerBus.listener?.({
        type: "event",
        event: {
          type: "approval.requested",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approval: {
            id: "apr-zh-1",
            sessionId: session.id,
            requestId: "req-1",
            kind: "can_use_tool",
            toolName: "Bash",
            title: "Approve tool: Bash",
            summary: "Command: ls -la",
            input: { command: "ls -la" },
            riskLevel: "medium",
            createdAt: new Date().toISOString(),
          },
        },
      });
      workerBus.listener?.({
        type: "event",
        event: {
          type: "dialog.requested",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          dialog: {
            id: "dlg-zh-1",
            sessionId: session.id,
            requestId: "req-2",
            title: "Clarification requested",
            prompt: "Please provide input to continue.",
            options: [],
            allowCustomText: true,
            multiSelect: false,
            createdAt: new Date().toISOString(),
          },
        },
      });

      const pending = mgr.listPendingApprovals();
      expect(pending.approvals[0].title).toBe("审批工具调用：Bash");
      expect(pending.approvals[0].summary).toBe("执行命令：ls -la");
      expect(pending.dialogs[0].title).toBe("需要您的确认");
      expect(pending.dialogs[0].prompt).toBe("请提供补充信息以继续执行。");
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }

    // Also verify: when VM service IS connected and bundleReady=true (vmRunning=false),
    // sendMessage auto-starts VM and runs inside the Micro-VM transparently.
    const base2 = mkTemp();
    const dataDir2 = path.join(base2, "data");
    const opsDaemon2 = new OpsDaemonClient(dataDir2);
    let startVmCalled = 0;
    let vmSpawnCalled = 0;
    let mgr2Ref: CoworkManager | null = null;
    const startableVmClient = {
      isConnected: () => true,
      tryConnectQuietly: async () => true,
      getExecutionMode: () => ({ mode: "vm" as const, localExecConsented: false }),
      getStatus: async () => ({
        platform: "win32" as const,
        executionMode: "vm" as const,
        localExecConsented: false,
        hypervisorAvailable: true,
        hypervisorDetail: "Hyper-V 服务运行中",
        servicePipePath: "\\\\.\\pipe\\navis-cowork-svc",
        serviceConnected: true,
        serviceDetail: "Hyper-V 守护服务运行中",
        bundleReady: true,
        bundleDir: base2,
        bundleDisks: [],
        vmRunning: startVmCalled > 0,
        guestConnected: startVmCalled > 0,
        actionableHint: "就绪",
      }),
      startVM: async () => {
        startVmCalled += 1;
        return startableVmClient.getStatus();
      },
      mountPath: async () => ({ ok: true }),
      spawnInVm: async () => {
        vmSpawnCalled += 1;
        return { processId: "vm-autostart-1" };
      },
      writeStdinToVm: async (processId: string, data: string) => {
        const parsed = JSON.parse(data.trim()) as Record<string, unknown>;
        if (parsed.type === "control_request") {
          mgr2Ref?.handleVmEvent("stdout", {
            processId,
            data: `${JSON.stringify({
              type: "control_response",
              response: { subtype: "success", request_id: parsed.request_id, response: { ok: true } },
            })}\n`,
          });
        }
      },
      killInVm: async () => undefined,
      dispose: () => undefined,
    } as unknown as VmClient;

    const mgr2 = new CoworkManager({
      dataDir: dataDir2,
      opsDaemon: opsDaemon2,
      vmClient: startableVmClient,
      skillLoader: new SkillLoader({ skillsDirs: [path.join(base2, "no-skills")] }),
      getAuthStatus: () => makeAuthStatus({ claude: true, codex: false }),
      broadcastEvent: () => undefined,
    });
    mgr2Ref = mgr2;
    try {
      const s2 = await mgr2.createSession();
      const sendRes = await mgr2.sendMessage({ sessionId: s2.id, text: "Run in VM" });
      expect(sendRes.ok).toBe(true);
      expect(startVmCalled).toBe(1);
      expect(vmSpawnCalled).toBe(1);
    } finally {
      mgr2.dispose();
      opsDaemon2.stop();
    }
  });

  it("enforces configured-only model selection, clean preset lifecycle, persistence, and subscription toggle", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    let opsDaemon = new OpsDaemonClient(dataDir);
    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-models-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.resolve(process.cwd(), "../../skills")],
    });

    // Verify bundled skills keep English IDs while exposing Chinese display names/descriptions
    const skills = skillLoader.listSkills();
    const wsSkill = skills.find((s) => s.id === "cowork-workspace");
    expect(wsSkill).toBeDefined();
    expect(wsSkill?.name).toContain("工作区");
    expect(wsSkill?.description).toContain("uploads/");

    const noAuth = makeAuthStatus({ claude: false, codex: false });
    const claudeAuth = makeAuthStatus({ claude: true, codex: false });

    try {
      // 1. Fresh state with no CLI logins & no saved keys: ZERO presets are configured (including ollama-local!)
      const initialProfiles = await opsDaemon.listProfiles();
      expect(initialProfiles.length).toBeGreaterThanOrEqual(10);
      expect(
        initialProfiles.filter((p) =>
          isModelProfileConfigured(p, noAuth, opsDaemon.getDisabledSubscriptionIds()),
        ),
      ).toHaveLength(0);

      const events: CoworkEvent[] = [];
      let currentAuth = noAuth;
      const mgr = new CoworkManager({
        dataDir,
        opsDaemon,
        vmClient,
        skillLoader,
        getAuthStatus: () => currentAuth,
        broadcastEvent: (ev) => events.push(ev),
      });

      try {
        // createSession omits profileId -> gets "" instead of unconfigured preset
        const emptySess = await mgr.createSession();
        expect(emptySess.profileId).toBe("");

        // sendMessage emits exact Chinese guidance error
        const res = await mgr.sendMessage({
          sessionId: emptySess.id,
          text: "你好",
        });
        expect(res.ok).toBe(false);
        const errEvt = events.find(
          (e) => e.type === "error" && e.code === "NO_CONFIGURED_MODEL",
        );
        expect(errEvt).toBeDefined();
        if (errEvt?.type === "error") {
          expect(errEvt.message).toBe(
            "尚未配置可用模型，请先在「设置 → 模型与订阅」中添加 API 密钥或登录官方订阅。",
          );
        }

        // 2. Saving DeepSeek with an API key marks it configured and persists across restart
        const savedDs = await opsDaemon.saveProfile({
          id: "deepseek",
          name: "DeepSeek",
          track: "api-key",
          provider: "deepseek",
          harness: "claude",
          protocol: "anthropic",
          baseUrl: "https://api.deepseek.com/anthropic",
          model: "deepseek-chat",
          authHeader: "bearer",
          apiKey: "sk-live-deepseek",
        });
        expect(savedDs.hasApiKey).toBe(true);
        expect(savedDs.isPreset).toBe(false);
        expect(isModelProfileConfigured(savedDs, noAuth)).toBe(true);

        // 3. Saving Ollama (no API key) flips isPreset=false and marks it configured
        const savedOllama = await opsDaemon.saveProfile({
          id: "ollama-local",
          name: "Ollama / vLLM（本地）",
          track: "api-key",
          provider: "ollama",
          harness: "claude",
          protocol: "openai-chat",
          baseUrl: "http://127.0.0.1:11434/v1",
          model: "qwen2.5-coder:32b",
          authHeader: "none",
        });
        expect(savedOllama.isPreset).toBe(false);
        expect(isModelProfileConfigured(savedOllama, noAuth)).toBe(true);

        // Restart OpsDaemonClient -> both DeepSeek and Ollama remain configured!
        opsDaemon.stop();
        opsDaemon = new OpsDaemonClient(dataDir);
        const reloadedProfiles = await opsDaemon.listProfiles();
        const configuredAfterRestart = reloadedProfiles.filter((p) =>
          isModelProfileConfigured(p, noAuth, opsDaemon.getDisabledSubscriptionIds()),
        );
        expect(configuredAfterRestart.map((p) => p.id).sort()).toEqual([
          "deepseek",
          "ollama-local",
        ]);

        // 4. Deleting presets clears key and resets hasApiKey=false, isPreset=true while keeping templates
        await opsDaemon.deleteProfile("deepseek");
        await opsDaemon.deleteProfile("ollama-local");
        const afterDelete = await opsDaemon.listProfiles();
        const dsAfter = afterDelete.find((p) => p.id === "deepseek");
        const ollamaAfter = afterDelete.find((p) => p.id === "ollama-local");
        expect(dsAfter).toBeDefined();
        expect(dsAfter?.hasApiKey).toBe(false);
        expect(dsAfter?.isPreset).toBe(true);
        expect(ollamaAfter).toBeDefined();
        expect(ollamaAfter?.hasApiKey).toBe(false);
        expect(ollamaAfter?.isPreset).toBe(true);
        expect(
          afterDelete.filter((p) =>
            isModelProfileConfigured(p, noAuth, opsDaemon.getDisabledSubscriptionIds()),
          ),
        ).toHaveLength(0);

        // 5. Logged-in Claude CLI auto-activates claude-subscription; deleteProfile hides it cleanly across restarts
        currentAuth = claudeAuth;
        const mgrAfterRestart = new CoworkManager({
          dataDir,
          opsDaemon,
          vmClient,
          skillLoader,
          getAuthStatus: () => currentAuth,
          broadcastEvent: () => undefined,
        });
        try {
          const autoSubSession = await mgrAfterRestart.createSession();
          expect(autoSubSession.profileId).toBe("claude-subscription");

          await opsDaemon.deleteProfile("claude-subscription");
          expect(opsDaemon.isSubscriptionDisabled("claude-subscription")).toBe(true);

          // Persist check across restart
          opsDaemon.stop();
          const opsDaemon2 = new OpsDaemonClient(dataDir);
          try {
            expect(opsDaemon2.isSubscriptionDisabled("claude-subscription")).toBe(true);
            const list2 = await opsDaemon2.listProfiles();
            const sub2 = list2.find((p) => p.id === "claude-subscription")!;
            expect(sub2.hasApiKey).toBe(false);
            expect(
              isModelProfileConfigured(
                sub2,
                claudeAuth,
                opsDaemon2.getDisabledSubscriptionIds(),
              ),
            ).toBe(false);

            // Re-enabling via saveProfile removes from disabledSubscriptionIds
            const reEnabled = await opsDaemon2.saveProfile({
              id: "claude-subscription",
              name: sub2.name,
              track: "subscription",
              provider: sub2.provider,
              harness: "claude",
              protocol: "cli-native",
              baseUrl: "",
              model: sub2.model,
              authHeader: "none",
            });
            expect(opsDaemon2.isSubscriptionDisabled("claude-subscription")).toBe(false);
            expect(reEnabled.hasApiKey).toBe(true);
            expect(
              isModelProfileConfigured(
                reEnabled,
                claudeAuth,
                opsDaemon2.getDisabledSubscriptionIds(),
              ),
            ).toBe(true);
          } finally {
            opsDaemon2.stop();
          }
        } finally {
          mgrAfterRestart.dispose();
        }
      } finally {
        mgr.dispose();
      }
    } finally {
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("rejects allow_always on RiskDestructive approvals without stranding pendingApprovals or mcp_mutating calls", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const opsDaemon = new OpsDaemonClient(dataDir);
    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-destructive-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });

    const decideCalls: Array<{
      approvalId: string;
      decision: string;
      reason?: string;
    }> = [];
    let nextDecideOk = false;
    opsDaemon.decideMcpApproval = async (approvalId, decision, reason) => {
      decideCalls.push({ approvalId, decision, reason });
      return nextDecideOk;
    };

    const workerBus: { listener?: (msg: CliWorkerOutboundMessage) => void } = {};
    const workerSent: CliWorkerInboundMessage[] = [];

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      cliWorker: {
        postMessage: (m) => workerSent.push(m),
        onMessage: (h) => {
          workerBus.listener = h;
        },
      },
      broadcastEvent: () => undefined,
    });

    try {
      const session = await mgr.createSession({ title: "Destructive Test" });

      // 1. External MCP destructive approval
      mgr.registerExternalMcpApproval({
        id: "apr-mcp-dest-1",
        sessionId: session.id,
        requestId: "req-mcp-1",
        kind: "mcp_mutating",
        toolName: "k8s_delete_resource",
        title: "Delete Pod",
        summary: "Delete Pod default/nginx",
        input: { kind: "Pod", name: "nginx" },
        riskLevel: "destructive",
        createdAt: new Date().toISOString(),
      });

      expect(mgr.listPendingApprovals().approvals).toHaveLength(1);
      expect(mgr.getSession(session.id)?.status).toBe("waiting_approval");

      // Rejects allow_always immediately without deleting or calling daemon
      const bypassRes = await mgr.decideApproval({
        approvalId: "apr-mcp-dest-1",
        decision: "allow_always",
      });
      expect(bypassRes.ok).toBe(false);
      expect(decideCalls).toHaveLength(0);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(1);

      // Failed daemon response (e.g. HTTP 400) keeps approval pending (never strands)
      nextDecideOk = false;
      const failedAllowRes = await mgr.decideApproval({
        approvalId: "apr-mcp-dest-1",
        decision: "allow",
      });
      expect(failedAllowRes.ok).toBe(false);
      expect(decideCalls).toHaveLength(1);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(1);

      // Retry with successful daemon response clears pending approval
      nextDecideOk = true;
      const okAllowRes = await mgr.decideApproval({
        approvalId: "apr-mcp-dest-1",
        decision: "allow",
      });
      expect(okAllowRes.ok).toBe(true);
      expect(decideCalls).toHaveLength(2);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(0);
      expect(mgr.getSession(session.id)?.status).toBe("running");

      // 2. Worker destructive approval also rejects allow_always without stranding
      workerBus.listener?.({
        type: "event",
        event: {
          type: "approval.requested",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approval: {
            id: "apr-cli-dest-2",
            sessionId: session.id,
            requestId: "req-cli-2",
            kind: "can_use_tool",
            toolName: "Bash",
            title: "Approve tool: Bash",
            summary: "Command: rm -rf /tmp/test",
            input: { command: "rm -rf /tmp/test" },
            riskLevel: "destructive",
            createdAt: new Date().toISOString(),
          },
        },
      });

      expect(mgr.listPendingApprovals().approvals).toHaveLength(1);
      const cliBypass = await mgr.decideApproval({
        approvalId: "apr-cli-dest-2",
        decision: "allow_always",
      });
      expect(cliBypass.ok).toBe(false);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(1);
      expect(workerSent.some((m) => m.type === "approval_decision")).toBe(false);

      const cliAllow = await mgr.decideApproval({
        approvalId: "apr-cli-dest-2",
        decision: "allow",
      });
      expect(cliAllow.ok).toBe(true);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(0);
      expect(workerSent).toContainEqual({
        type: "approval_decision",
        sessionId: session.id,
        approvalId: "apr-cli-dest-2",
        decision: "allow",
        reason: undefined,
        updatedInput: undefined,
      });
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });
});

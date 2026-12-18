import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DecideApprovalRequestSchema,
  type CoworkEvent,
  type DecideApprovalRequest,
  type DecideApprovalResult,
} from "@navis/ipc-contract";
import { afterEach, describe, expect, it } from "vitest";
import { CoworkManager } from "../src/main/coworkManager.js";
import { isModelProfileConfigured } from "../src/main/modelPresets.js";
import { OpsDaemonClient } from "../src/main/opsDaemonClient.js";
import { SettingsStore } from "../src/main/settingsStore.js";
import { SkillLoader } from "../src/main/skillLoader.js";
import { VmClient } from "../src/main/vmClient.js";
import type {
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
} from "../src/workers/workerMessages.js";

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

describe("CoworkManager session lifecycle, agentRuntimeWorker bridge, host RPCs & legacy migration", () => {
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

      const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      const image = { sessionId: session.id, name: "image.png", mimeType: "image/png", dataBase64: png };
      await mgr.uploadPastedFile(image);
      expect((await mgr.uploadPastedFile(image)).name).toBe("image-2.png");
      expect(mgr.readUploadedImage(session.id, "image.png").data.toString("base64")).toBe(png);
      for (const name of ["../image.png", "notes.txt", ".context/file.png", "unknown.png"]) {
        expect(() => mgr.readUploadedImage(session.id, name)).toThrow();
      }
      await expect(mgr.uploadPastedFile({ ...image, dataBase64: "dGV4dA==" })).rejects.toThrow(/格式/);
      await mgr.removeUploadedFile({ sessionId: session.id, filename: "image.png" });
      await mgr.removeUploadedFile({ sessionId: session.id, filename: "image-2.png" });
      expect(() => mgr.readUploadedImage(session.id, "image.png")).toThrow();

      const removal = { sessionId: session.id, filename: "notes.txt" };
      const target = path.join(session.workspaceDir, "uploads", removal.filename);
      await expect(
        mgr.removeUploadedFile({ ...removal, filename: "../notes.txt" }),
      ).rejects.toThrow();
      expect(fs.existsSync(target)).toBe(true);
      await mgr.removeUploadedFile(removal);
      expect(fs.existsSync(target)).toBe(false);
      expect(mgr.getSession(session.id)?.uploads).toEqual([]);

      // Replacing a registered file with a directory must never enable recursion.
      await mgr.uploadFiles({ sessionId: session.id, filePaths: [uploadSrc] });
      fs.unlinkSync(target);
      fs.mkdirSync(target);
      const child = path.join(target, "keep.txt");
      fs.writeFileSync(child, "keep");
      await expect(mgr.removeUploadedFile(removal)).rejects.toThrow();
      expect(fs.readFileSync(child, "utf8")).toBe("keep");
      expect(mgr.getSession(session.id)?.uploads).toHaveLength(1);
      fs.unlinkSync(child);
      fs.rmdirSync(target);
      await mgr.removeUploadedFile(removal);
      expect(mgr.getSession(session.id)?.uploads).toEqual([]);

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

      // Schedules CRUD (no harness / no claude-subscription default)
      const sch = mgr.createSchedule({
        name: "Daily Digest",
        cron: "0 9 * * *",
        prompt: "Summarize cluster status",
        profileId: "deepseek",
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

  it("bridges VM-mode agentRuntimeWorker, all host_rpc_request methods, vm_proc_event, upgrade_rwd order, and lease revocation", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const repoDir = path.join(base, "repo");
    fs.mkdirSync(repoDir, { recursive: true });

    const events: CoworkEvent[] = [];
    const workerSent: AgentWorkerInboundMessage[] = [];
    let workerListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;
    const callOrder: string[] = [];
    const revokedTokens: string[] = [];

    const opsDaemon = new OpsDaemonClient(dataDir);
    await opsDaemon.saveProfile({
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      authHeader: "bearer",
      apiKey: "sk-SUPER-SECRET-DEEPSEEK-RAW-KEY",
    });
    await opsDaemon.saveProfile({
      id: "google-gemini",
      name: "Google Gemini",
      track: "api-key",
      provider: "google",
      protocol: "google",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-pro",
      authHeader: "x-goog-api-key",
      apiKey: "AIza-SUPER-SECRET-GEMINI-RAW-KEY",
    });

    let leaseSeq = 0;
    opsDaemon.createProxyLease = async (_sid, profileId) => {
      leaseSeq += 1;
      const leaseToken = `lease256-${profileId}-${leaseSeq}`;
      return {
        leaseToken,
        proxyBaseUrl: `http://127.0.0.1:18080/proxy/${profileId}`,
        mcpUrl: "http://127.0.0.1:18080/mcp",
        mcpToken: leaseToken,
      };
    };
    opsDaemon.revokeLease = async (tok) => {
      revokedTokens.push(tok);
      return true;
    };

    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });

    const mockVmClient = {
      isConnected: () => true,
      tryConnectQuietly: async () => true,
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
        callOrder.push(`vm.mountPath:${mount.mode}`);
        return { ok: true };
      },
      execInVm: async (params: { command: string; args?: string[] }) => ({
        exitCode: 0,
        stdout: `vm-exec:${params.command}:${(params.args ?? []).join(",")}`,
        stderr: "",
        truncated: false,
        timedOut: false,
        durationMs: 7,
      }),
      fsReadInVm: async (params: { path: string }) => ({
        content: `content:${params.path}`,
        encoding: "utf8",
        sizeBytes: 20,
        truncated: false,
        isDir: false,
        mtimeMs: 1700000000000,
      }),
      fsWriteInVm: async (params: { path: string; content: string }) => ({
        path: params.path,
        bytesWritten: params.content.length,
      }),
      spawnInVm: async () => ({ processId: "vm-proc-42" }),
      killInVm: async (processId: string) => {
        callOrder.push(`vm.kill:${processId}`);
      },
      dispose: () => undefined,
    } as unknown as VmClient;

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient: mockVmClient,
      skillLoader,
      agentWorker: {
        postMessage: (m) => {
          workerSent.push(m);
          if (m.type === "update_mounts") {
            callOrder.push(`worker.update_mounts:${m.mounts[0]?.mode ?? "none"}`);
          } else if (m.type === "approval_decision") {
            callOrder.push(`worker.approval_decision:${m.decision}`);
          }
        },
        onMessage: (h) => {
          workerListener = h;
        },
      },
      broadcastEvent: (ev) => events.push(ev),
    });

    try {
      const session = await mgr.createSession({
        title: "VM Agent Session",
        profileId: "deepseek",
      });
      const mount = await mgr.addFolderMount({
        sessionId: session.id,
        hostPath: repoDir,
        mode: "rw",
      });

      const sendRes = await mgr.sendMessage({
        sessionId: session.id,
        text: "Inspect VM repo",
      });
      expect(sendRes.ok).toBe(true);

      for (const delivered of [false, true]) {
        const pending = mgr.steerMessage({ sessionId: session.id, text: "adjust" });
        const sent = workerSent.at(-1);
        if (sent?.type !== "steer_message") throw new Error("Missing steering request");
        const findEntry = () => mgr.getSession(session.id)?.timeline.find(
          (entry) => entry.id === sent.requestId,
        );
        expect(findEntry()).toBeUndefined();
        workerListener?.({
          type: "steer_result",
          sessionId: session.id,
          requestId: sent.requestId,
          delivered,
        });
        expect(await pending).toEqual({ ok: delivered, delivered });
        if (delivered) {
          expect(findEntry()).toMatchObject({ kind: "user", text: "adjust" });
        } else {
          expect(findEntry()).toBeUndefined();
        }
      }

      // 1. start_or_update_session uses VM mode + 256-bit Lease Token (ZERO raw API keys!)
      const startMsg = workerSent.find(
        (m) => m.type === "start_or_update_session",
      );
      expect(startMsg).toBeDefined();
      if (startMsg?.type === "start_or_update_session") {
        expect(startMsg.executionMode).toBe("vm");
        expect(startMsg.endpoint.leaseToken).toBe("lease256-deepseek-1");
        expect(startMsg.endpoint.proxyBaseUrl).toBe(
          "http://127.0.0.1:18080/proxy/deepseek",
        );
        expect(startMsg.mcpConfig.navisMcp?.token).toBe("lease256-deepseek-1");
        expect(startMsg.mcpConfig.internalHostServers).toEqual([
          "cowork",
          "scheduled-tasks",
          "skills",
        ]);
      }
      const serialized = JSON.stringify(workerSent);
      expect(serialized).not.toContain("sk-SUPER-SECRET-DEEPSEEK-RAW-KEY");
      expect(serialized).not.toContain("AIza-SUPER-SECRET-GEMINI-RAW-KEY");

      // 2. host_rpc_request: cross-provider acquire_model_lease (google-gemini)
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-lease-1",
        sessionId: session.id,
        method: "acquire_model_lease",
        params: { profileId: "google-gemini", modelOverride: "gemini-2.5-flash" },
      });
      await new Promise((r) => setTimeout(r, 20));
      const leaseReply = workerSent.find(
        (m) => m.type === "host_rpc_response" && m.requestId === "rpc-lease-1",
      );
      expect(leaseReply).toBeDefined();
      if (leaseReply?.type === "host_rpc_response") {
        expect(leaseReply.error).toBeUndefined();
        expect(leaseReply.result).toMatchObject({
          profileId: "google-gemini",
          protocol: "google",
          model: "gemini-2.5-flash",
          leaseToken: "lease256-google-gemini-2",
        });
      }

      // 3. host_rpc_request: vm_exec, vm_fs_read, vm_fs_write, vm_spawn, vm_kill
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-exec-1",
        sessionId: session.id,
        method: "vm_exec",
        params: { command: "ls", args: ["-la"], cwd: `/sessions/${session.id}` },
      });
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-read-1",
        sessionId: session.id,
        method: "vm_fs_read",
        params: { path: `${mount.vmPath}/README.md` },
      });
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-write-1",
        sessionId: session.id,
        method: "vm_fs_write",
        params: { path: `${mount.vmPath}/out.txt`, content: "abc", createDirs: true },
      });
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-spawn-1",
        sessionId: session.id,
        method: "vm_spawn",
        params: { processId: "vm-proc-42", command: "bash", args: ["-lc", "echo hi"], cwd: `/sessions/${session.id}` },
      });
      await new Promise((r) => setTimeout(r, 25));

      const execReply = workerSent.find(
        (m) => m.type === "host_rpc_response" && m.requestId === "rpc-exec-1",
      );
      expect(execReply?.type === "host_rpc_response" && execReply.result).toMatchObject({
        exitCode: 0,
        stdout: "vm-exec:ls:-la",
      });
      const readReply = workerSent.find(
        (m) => m.type === "host_rpc_response" && m.requestId === "rpc-read-1",
      );
      expect(readReply?.type === "host_rpc_response" && readReply.result).toMatchObject({
        content: `content:${mount.vmPath}/README.md`,
      });
      const writeReply = workerSent.find(
        (m) => m.type === "host_rpc_response" && m.requestId === "rpc-write-1",
      );
      expect(writeReply?.type === "host_rpc_response" && writeReply.result).toMatchObject({
        bytesWritten: 3,
      });
      const spawnReply = workerSent.find(
        (m) => m.type === "host_rpc_response" && m.requestId === "rpc-spawn-1",
      );
      expect(spawnReply?.type === "host_rpc_response" && spawnReply.result).toEqual({
        processId: "vm-proc-42",
      });

      // 4. VmClient stdout/stderr/exit stream events forwarded to agentWorker as vm_proc_event
      mgr.handleVmEvent("stdout", { processId: "vm-proc-42", data: "hi\n" });
      mgr.handleVmEvent("stderr", { processId: "vm-proc-42", data: "warn\n" });
      expect(workerSent).toContainEqual({
        type: "vm_proc_event",
        processId: "vm-proc-42",
        kind: "stdout",
        data: "hi\n",
      });
      expect(workerSent).toContainEqual({
        type: "vm_proc_event",
        processId: "vm-proc-42",
        kind: "stderr",
        data: "warn\n",
      });
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-kill-1",
        sessionId: session.id,
        method: "vm_kill",
        params: { processId: "vm-proc-42", signal: "SIGTERM" },
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(callOrder).toContain("vm.kill:vm-proc-42");
      mgr.handleVmEvent("exit", { processId: "vm-proc-42", exitCode: 0 });
      expect(workerSent).toContainEqual({
        type: "vm_proc_event",
        processId: "vm-proc-42",
        kind: "exit",
        exitCode: 0,
      });

      const task = {
        sessionId: session.id, taskId: "bg", command: "echo hi", startedAt: new Date().toISOString(),
        status: "running" as const, output: "hi",
      };
      workerListener?.({ type: "background_task", task });
      expect(mgr.listBackgroundTasks()).toEqual([task]);
      expect(mgr.listBackgroundTasks("other")).toEqual([]);
      expect(mgr.stopBackgroundTask({ sessionId: "other", taskId: "bg" })).toEqual({ ok: false });
      expect(mgr.stopBackgroundTask({ sessionId: session.id, taskId: "bg" })).toEqual({ ok: true });
      expect(workerSent).toContainEqual({ type: "stop_background_task", sessionId: session.id, taskId: "bg" });
      workerListener?.({ type: "background_task", task: { ...task, status: "stopped" } });
      expect(mgr.stopBackgroundTask({ sessionId: session.id, taskId: "bg" })).toEqual({ ok: false });

      // 5. upgrade_rwd approval order: vmClient.mountPath(rwd) -> worker.update_mounts(rwd) -> worker.approval_decision
      callOrder.length = 0;
      workerListener?.({
        type: "event",
        event: {
          type: "approval.requested",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approval: {
            id: "apr-rwd-order-1",
            sessionId: session.id,
            requestId: "req-rwd-1",
            kind: "upgrade_rwd",
            toolName: "Bash",
            title: "升级目录权限",
            summary: "删除受保护文件",
            input: { command: "rm old.txt" },
            riskLevel: "high",
            mountId: mount.id,
            targetPath: `${mount.vmPath}/old.txt`,
            createdAt: new Date().toISOString(),
          },
        },
      });
      await mgr.decideApproval({
        approvalId: "apr-rwd-order-1",
        decision: "upgrade_rwd",
      });
      expect(mgr.getSession(session.id)?.mounts[0].mode).toBe("rwd");
      expect(callOrder).toEqual([
        "vm.mountPath:rwd",
        "worker.update_mounts:rwd",
        "worker.approval_decision:upgrade_rwd",
      ]);

      // 6. fs_delete_blocked event from guestd emits upgrade_rwd approval
      mgr.handleVmEvent("fs_delete_blocked", {
        sessionId: session.id,
        shareName: mount.name,
        path: `${mount.vmPath}/another.txt`,
      });
      expect(
        events.some(
          (e) =>
            e.type === "approval.requested" &&
            e.approval.toolName === "fsguard" &&
            e.approval.kind === "upgrade_rwd",
        ),
      ).toBe(true);

      const fsCard = mgr.listPendingApprovals().approvals.find(
        (a) => a.toolName === "fsguard",
      );
      expect(fsCard).toBeDefined();
      await mgr.decideApproval({ approvalId: fsCard!.id, decision: "deny" });
      expect(events.filter(
        (e) => e.type === "approval.resolved" && e.approvalId === fsCard!.id,
      )).toMatchObject([{ outcome: "rejected", sessionId: session.id }]);
      expect(mgr.getSession(session.id)?.pendingApprovals).toBe(0);

      // 7. deleteSession revokes ALL issued leases (main + cross-provider subagent)
      await mgr.deleteSession(session.id);
      expect(revokedTokens).toContain("lease256-deepseek-1");
      expect(revokedTokens).toContain("lease256-google-gemini-2");
    } finally {
      mgr.dispose();
      opsDaemon.stop();
    }
  });

  it("supports auto-sandbox fallback, VM auto-start, compactSession, setModel hot-switch, and crash-free legacy migration", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    fs.mkdirSync(dataDir, { recursive: true });

    // Seed legacy configs containing retired subscription IDs & CLI binary paths BEFORE booting
    fs.writeFileSync(
      path.join(dataDir, "settings.json"),
      JSON.stringify({
        theme: "light",
        claudeBinPath: "C:\\legacy\\claude.cmd",
        codexBinPath: "C:\\legacy\\codex.cmd",
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dataDir, "ops-fallback-store.json"),
      JSON.stringify({
        profiles: [
          {
            profile: {
              id: "claude-subscription",
              name: "Claude Pro",
              track: "subscription",
              provider: "anthropic-cli",
              harness: "claude",
              protocol: "native-cli",
              baseUrl: "",
              model: "claude-sonnet-4-5",
              authHeader: "none",
              hasApiKey: true,
              isPreset: true,
            },
          },
          {
            profile: {
              id: "ollama-local",
              name: "Ollama / vLLM（本地）",
              track: "api-key",
              provider: "ollama",
              protocol: "openai-chat",
              baseUrl: "http://127.0.0.1:11434/v1",
              model: "qwen2.5-coder:32b",
              authHeader: "none",
              hasApiKey: false,
              isPreset: false,
            },
          },
        ],
        usage: {
          "claude-subscription": {
            profileId: "claude-subscription",
            profileName: "Claude Pro",
            requests: 2,
            inputTokens: 500,
            outputTokens: 200,
            estimatedCostUsd: 0.01,
          },
        },
        agentModelConfig: {
          subagentDefault: {
            followMain: false,
            profileId: "claude-subscription",
            modelId: "claude-haiku-4-5",
          },
          enableRoleOverrides: false,
          roleOverrides: {},
        },
      }),
      "utf8",
    );
    const legacySessDir = path.join(dataDir, "sessions", "cw-legacy-1");
    fs.mkdirSync(path.join(legacySessDir, "outputs"), { recursive: true });
    fs.writeFileSync(
      path.join(legacySessDir, "session.json"),
      JSON.stringify({
        id: "cw-legacy-1",
        title: "Old Subscription Task",
        harness: "claude",
        cliSessionId: "old-cli-123",
        profileId: "claude-subscription",
        model: "claude-sonnet-4-5",
        permissionMode: "acceptEdits",
        executionMode: "local",
        status: "idle",
        pendingApprovals: 0,
        mountCount: 0,
        outputCount: 0,
        workspaceDir: legacySessDir,
        uploads: [],
        mounts: [],
        outputs: [],
        timeline: [
          {
            id: "u1",
            kind: "user",
            text: "Earlier question",
            timestamp: "2026-12-10T00:00:00Z",
          },
          {
            id: "a1",
            kind: "text",
            text: "Earlier answer",
            timestamp: "2026-12-10T00:00:05Z",
          },
        ],
        createdAt: "2026-12-10T00:00:00Z",
        updatedAt: "2026-12-10T00:00:05Z",
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dataDir, "schedules.json"),
      JSON.stringify([
        {
          id: "sch-legacy-1",
          name: "Legacy Cron",
          cron: "0 9 * * *",
          prompt: "Check health",
          profileId: "chatgpt-codex-subscription",
          harness: "codex",
          readOnly: true,
          enabled: true,
          lastStatus: "never",
          createdAt: "2026-12-10T00:00:00Z",
        },
      ]),
      "utf8",
    );

    // SettingsStore strips legacy claudeBinPath/codexBinPath cleanly
    const settingsStore = new SettingsStore(dataDir);
    expect(settingsStore.get().theme).toBe("light");
    expect("claudeBinPath" in settingsStore.get()).toBe(false);

    // OpsDaemonClient filters legacy subscription profiles & preserves historical usage ledger
    const opsDaemon = new OpsDaemonClient(dataDir);
    const loadedProfiles = await opsDaemon.listProfiles();
    expect(loadedProfiles.some((p) => p.id === "claude-subscription")).toBe(false);
    expect((await opsDaemon.getUsageSummary()).totalRequests).toBe(2);
    expect(opsDaemon.getAgentModelConfig().subagentDefault.followMain).toBe(true);

    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-autosandbox-pipe",
      bundleDir: path.join(base, "missing-bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });

    const workerSent: AgentWorkerInboundMessage[] = [];
    let workerListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;
    const events: CoworkEvent[] = [];

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      settingsStore,
      agentWorker: {
        postMessage: (m) => {
          workerSent.push(m);
          if (m.type === "compact_session") {
            queueMicrotask(() => {
              workerListener?.({
                type: "compact_result",
                requestId: m.requestId,
                sessionId: m.sessionId,
                ok: true,
                compacted: true,
                beforeTokens: 42000,
                afterTokens: 9000,
                summary: "Compacted summary",
              });
            });
          }
        },
        onMessage: (h) => {
          workerListener = h;
        },
      },
      broadcastEvent: (ev) => events.push(ev),
    });

    try {
      // Legacy session & schedule silently migrated to first configured profile (`ollama-local`)
      const migratedSess = mgr.getSession("cw-legacy-1");
      expect(migratedSess?.profileId).toBe("ollama-local");
      expect(migratedSess?.permissionMode).toBe("auto");
      expect("harness" in (migratedSess ?? {})).toBe(false);

      const migratedSchedules = mgr.listSchedules();
      expect(migratedSchedules[0]?.profileId).toBe("ollama-local");
      expect("harness" in (migratedSchedules[0] ?? {})).toBe(false);

      // Resuming legacy session sends legacyTimelineSeed & transparently falls back to local without LocalExecConsent
      const sendRes = await mgr.sendMessage({
        sessionId: "cw-legacy-1",
        text: "Follow-up question",
      });
      expect(sendRes.ok).toBe(true);
      const startMsg = workerSent.find(
        (m) => m.type === "start_or_update_session",
      );
      expect(startMsg).toBeDefined();
      if (startMsg?.type === "start_or_update_session") {
        expect(startMsg.executionMode).toBe("local");
        expect(mgr.getSession("cw-legacy-1")?.executionMode).toBe("local");
        expect(startMsg.endpoint.leaseToken).toBe("navis-local-no-key");
        expect(startMsg.legacyTimelineSeed).toEqual([
          { role: "user", text: "Earlier question" },
          { role: "assistant", text: "Earlier answer" },
        ]);
      }

      // compactSession EIPC round-trip works cleanly
      const compactRes = await mgr.compactSession("cw-legacy-1");
      expect(mgr.getSession("cw-legacy-1")?.contextTokens).toBe(9000);
      expect(compactRes).toEqual({
        ok: true,
        compacted: true,
        beforeTokens: 42000,
        afterTokens: 9000,
        summary: "Compacted summary",
        message: undefined,
      });

      // setModel hot-switches via update_model without restarting session
      await mgr.setModel({
        sessionId: "cw-legacy-1",
        profileId: "ollama-local",
        model: "deepseek-r1:14b",
      });
      expect(
        workerSent.some(
          (m) =>
            m.type === "update_model" &&
            m.endpoint.model === "deepseek-r1:14b" &&
            m.endpoint.leaseToken === "navis-local-no-key",
        ),
      ).toBe(true);

      // A title can arrive after navigation or manual editing.
      const task = await mgr.createSession();
      await mgr.sendMessage({ sessionId: task.id, text: "请帮我检查 Pod 经常重启的问题" });
      const firstTurn = workerSent.at(-1);
      expect(firstTurn).toMatchObject({ type: "send_message", summarizeTitle: "检查 Pod 经常重启的问题" });
      const titleEvent = {
        type: "session.title" as const, sessionId: task.id, timestamp: new Date().toISOString(),
        previousTitle: "检查 Pod 经常重启的问题", title: "排查 Pod 重启",
      };
      workerListener?.({ type: "event", event: titleEvent });
      expect(mgr.getSession(task.id)?.title).toBe("排查 Pod 重启");
      mgr.renameSession(task.id, "集群巡检");
      workerListener?.({ type: "event", event: { ...titleEvent, previousTitle: "排查 Pod 重启" } });
      expect(mgr.getSession(task.id)?.title).toBe("集群巡检");
      expect(JSON.parse(fs.readFileSync(path.join(task.workspaceDir, "session.json"), "utf8")).title).toBe("集群巡检");

      // Approval & dialog localization
      workerListener?.({
        type: "event",
        event: {
          type: "approval.requested",
          sessionId: "cw-legacy-1",
          timestamp: new Date().toISOString(),
          approval: {
            id: "apr-zh-1",
            sessionId: "cw-legacy-1",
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
      workerListener?.({
        type: "event",
        event: {
          type: "dialog.requested",
          sessionId: "cw-legacy-1",
          timestamp: new Date().toISOString(),
          dialog: {
            id: "dlg-zh-1",
            sessionId: "cw-legacy-1",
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

    // Verify VM auto-start when bundleReady=true (vmRunning=false)
    const base2 = mkTemp();
    const dataDir2 = path.join(base2, "data");
    const opsDaemon2 = new OpsDaemonClient(dataDir2);
    await opsDaemon2.saveProfile({
      id: "ollama-local",
      name: "Ollama / vLLM（本地）",
      track: "api-key",
      provider: "ollama",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-coder:32b",
      authHeader: "none",
    });

    let startVmCalled = 0;
    const vmSetup: unknown[] = [];
    let workerExit: (() => void) | undefined;
    const workerSent2: AgentWorkerInboundMessage[] = [];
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
      execInVm: async (params: unknown) => {
        vmSetup.push(params);
        return { exitCode: 0, timedOut: false };
      },
      mountPath: async () => ({ ok: true }),
      killInVm: async () => undefined,
      dispose: () => undefined,
    } as unknown as VmClient;

    const mgr2 = new CoworkManager({
      dataDir: dataDir2,
      opsDaemon: opsDaemon2,
      vmClient: startableVmClient,
      skillLoader: new SkillLoader({ skillsDirs: [path.join(base2, "no-skills")] }),
      agentWorker: {
        postMessage: (m) => workerSent2.push(m),
        onMessage: () => undefined,
        onExit: (exit) => { workerExit = exit; },
      },
      broadcastEvent: () => undefined,
    });
    try {
      const s2 = await mgr2.createSession();
      const res2 = await mgr2.sendMessage({ sessionId: s2.id, text: "Run in VM" });
      expect(res2.ok).toBe(true);
      expect(startVmCalled).toBe(1);
      expect(vmSetup).toEqual([expect.objectContaining({
        command: "mkdir",
        cwd: "/sessions",
        args: ["-p", "--", `/sessions/${s2.id}/uploads`, `/sessions/${s2.id}/outputs`],
      })]);
      const start2 = workerSent2.find((m) => m.type === "start_or_update_session");
      expect(
        start2?.type === "start_or_update_session" ? start2.executionMode : null,
      ).toBe("vm");
      workerExit!();
      expect(mgr2.getSession(s2.id)?.timeline.at(-1)).toMatchObject({
        kind: "turn_done", status: "failed", isError: true,
      });
      expect(mgr2.getSession(s2.id)?.status).toBe("error");
      const afterExit = await mgr2.sendMessage({ sessionId: s2.id, text: "Retry" });
      expect(afterExit.ok).toBe(false);
      expect(workerSent2.filter((m) => m.type === "send_message")).toHaveLength(1);
    } finally {
      mgr2.dispose();
      opsDaemon2.stop();
    }
  });

  it("enforces configured-only model selection, preset lifecycle, and refuses raw API key fallback when daemon is offline", async () => {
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

    const skills = skillLoader.listSkills();
    const wsSkill = skills.find((s) => s.id === "cowork-workspace");
    expect(wsSkill).toBeDefined();
    expect(wsSkill?.name).toContain("工作区");
    expect(wsSkill?.description).toContain("uploads/");

    try {
      const initialProfiles = await opsDaemon.listProfiles();
      expect(initialProfiles.length).toBe(11);
      expect(initialProfiles.some((p) => p.id === "google-gemini")).toBe(true);
      expect(
        initialProfiles.filter((p) => isModelProfileConfigured(p)),
      ).toHaveLength(0);

      const events: CoworkEvent[] = [];
      const workerSent: AgentWorkerInboundMessage[] = [];
      const mgr = new CoworkManager({
        dataDir,
        opsDaemon,
        vmClient,
        skillLoader,
        agentWorker: {
          postMessage: (m) => workerSent.push(m),
          onMessage: () => undefined,
        },
        broadcastEvent: (ev) => events.push(ev),
      });

      try {
        const emptySess = await mgr.createSession();
        expect(emptySess.profileId).toBe("");
        expect(mgr.listSessions()).toHaveLength(0);

        const res = await mgr.sendMessage({
          sessionId: emptySess.id,
          text: "你好",
        });
        expect(res.ok).toBe(false);
        expect(mgr.listSessions()[0].title).toBe("你好");
        const errEvt = events.find(
          (e) => e.type === "error" && e.code === "NO_CONFIGURED_MODEL",
        );
        expect(errEvt).toBeDefined();
        if (errEvt?.type === "error") {
          expect(errEvt.message).toContain("模型供应商");
        }

        // Save DeepSeek API key -> configured & persisted across restart
        const savedDs = await opsDaemon.saveProfile({
          id: "deepseek",
          name: "DeepSeek",
          track: "api-key",
          provider: "deepseek",
          protocol: "anthropic",
          baseUrl: "https://api.deepseek.com/anthropic",
          model: "deepseek-chat",
          authHeader: "bearer",
          apiKey: "sk-live-deepseek-never-leak",
        });
        expect(savedDs.hasApiKey).toBe(true);
        expect(savedDs.isPreset).toBe(false);
        expect(isModelProfileConfigured(savedDs)).toBe(true);

        // Sending with ops-daemon offline MUST fail with PROXY_LEASE_UNAVAILABLE and NEVER leak raw key
        const dsSess = await mgr.createSession({ profileId: "deepseek" });
        const noLeaseRes = await mgr.sendMessage({
          sessionId: dsSess.id,
          text: "test no lease",
        });
        expect(noLeaseRes.ok).toBe(false);
        expect(
          events.some(
            (e) => e.type === "error" && e.code === "PROXY_LEASE_UNAVAILABLE",
          ),
        ).toBe(true);
        expect(JSON.stringify(workerSent)).not.toContain(
          "sk-live-deepseek-never-leak",
        );

        // Save Ollama (keyless) -> configured
        const savedOllama = await opsDaemon.saveProfile({
          id: "ollama-local",
          name: "Ollama / vLLM（本地）",
          track: "api-key",
          provider: "ollama",
          protocol: "openai-chat",
          baseUrl: "http://127.0.0.1:11434/v1",
          model: "qwen2.5-coder:32b",
          authHeader: "none",
        });
        expect(savedOllama.isPreset).toBe(false);
        expect(isModelProfileConfigured(savedOllama)).toBe(true);

        // Restart OpsDaemonClient -> both remain configured
        opsDaemon.stop();
        opsDaemon = new OpsDaemonClient(dataDir);
        const reloadedProfiles = await opsDaemon.listProfiles();
        const configuredAfterRestart = reloadedProfiles.filter((p) =>
          isModelProfileConfigured(p),
        );
        expect(configuredAfterRestart.map((p) => p.id).sort()).toEqual([
          "deepseek",
          "ollama-local",
        ]);

        // Deleting presets resets templates cleanly
        await opsDaemon.deleteProfile("deepseek");
        await opsDaemon.deleteProfile("ollama-local");
        const afterDelete = await opsDaemon.listProfiles();
        expect(afterDelete.find((p) => p.id === "deepseek")?.isPreset).toBe(true);
        expect(afterDelete.find((p) => p.id === "ollama-local")?.isPreset).toBe(true);
        expect(
          afterDelete.filter((p) => isModelProfileConfigured(p)),
        ).toHaveLength(0);
      } finally {
        mgr.dispose();
      }
    } finally {
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("rejects allow_always on RiskDestructive approvals without stranding pendingApprovals or overwriting denied status", async () => {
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

    const workerBus: { listener?: (msg: AgentWorkerOutboundMessage) => void } = {};
    const workerSent: AgentWorkerInboundMessage[] = [];

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      agentWorker: {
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

      const bypassRes = await mgr.decideApproval({
        approvalId: "apr-mcp-dest-1",
        decision: "allow_always",
      });
      expect(bypassRes.ok).toBe(false);
      expect(decideCalls).toHaveLength(0);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(1);

      nextDecideOk = false;
      const failedAllowRes = await mgr.decideApproval({
        approvalId: "apr-mcp-dest-1",
        decision: "allow",
      });
      expect(failedAllowRes.ok).toBe(false);
      expect(decideCalls).toHaveLength(1);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(1);

      nextDecideOk = true;
      const okAllowRes = await mgr.decideApproval({
        approvalId: "apr-mcp-dest-1",
        decision: "allow",
      });
      expect(okAllowRes.ok).toBe(true);
      expect(decideCalls).toHaveLength(2);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(0);
      expect(mgr.getSession(session.id)?.status).toBe("running");

      // 2. Worker destructive approval also rejects allow_always and preserves denied status
      workerBus.listener?.({
        type: "event",
        event: {
          type: "tool.call",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          toolId: "tc-rm-1",
          toolName: "Bash",
          input: { command: "rm -rf /tmp/test" },
        },
      });
      workerBus.listener?.({
        type: "event",
        event: {
          type: "approval.requested",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approval: {
            id: "apr-agent-dest-2",
            sessionId: session.id,
            requestId: "req-agent-2",
            toolCallId: "tc-rm-1",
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
      const agentBypass = await mgr.decideApproval({
        approvalId: "apr-agent-dest-2",
        decision: "allow_always",
      });
      expect(agentBypass.ok).toBe(false);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(1);
      expect(workerSent.some((m) => m.type === "approval_decision")).toBe(false);

      const agentDeny = await mgr.decideApproval({
        approvalId: "apr-agent-dest-2",
        decision: "deny",
        reason: "too risky",
      });
      expect(agentDeny.ok).toBe(true);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(0);
      expect(workerSent).toContainEqual({
        type: "approval_decision",
        sessionId: session.id,
        approvalId: "apr-agent-dest-2",
        decision: "deny",
        reason: "too risky",
        updatedInput: undefined,
      });

      // Subsequent tool.result(isError: true) MUST NOT overwrite "denied" -> "error"
      workerBus.listener?.({
        type: "event",
        event: {
          type: "tool.result",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          toolId: "tc-rm-1",
          output: "User denied",
          isError: true,
        },
      });
      const deniedEntry = mgr
        .getSession(session.id)
        ?.timeline.find((e) => e.kind === "tool" && e.toolId === "tc-rm-1");
      expect(deniedEntry?.kind === "tool" ? deniedEntry.status : null).toBe(
        "denied",
      );
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("never escalates rw mount to rwd on Read/Write/Edit approvals, while still prompting upgrade_rwd on delete commands", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const rwHostDir = path.join(base, "rw-project");
    fs.mkdirSync(rwHostDir, { recursive: true });

    const opsDaemon = new OpsDaemonClient(dataDir);
    const settingsStore = new SettingsStore(dataDir);
    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-rw-guard-pipe",
      bundleDir: path.join(base, "missing"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });

    let workerListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;
    const workerSent: AgentWorkerInboundMessage[] = [];
    const events: CoworkEvent[] = [];

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      settingsStore,
      agentWorker: {
        postMessage: (m) => workerSent.push(m),
        onMessage: (h) => {
          workerListener = h;
        },
      },
      broadcastEvent: (ev) => events.push(ev),
    });

    try {
      const session = await mgr.createSession({
        title: "RW Mount Guard Test",
        permissionMode: "ask",
        initialFolderPath: rwHostDir,
        initialFolderMode: "rw",
      });
      const mount = session.mounts[0];
      expect(mount.mode).toBe("rw");

      // 1. Write / Edit / Read approvals targeting an `rw` mount MUST remain `can_use_tool`
      //    and allowing them MUST keep the mount mode strictly `rw`.
      const nonDeleteCases = [
        {
          id: "apr-rw-write-1",
          toolName: "Write",
          targetPath: path.join(rwHostDir, "notes.txt"),
          input: { file_path: path.join(rwHostDir, "notes.txt"), content: "hi" },
          riskLevel: "medium" as const,
        },
        {
          id: "apr-rw-edit-1",
          toolName: "Edit",
          targetPath: path.join(rwHostDir, ".env"),
          input: {
            file_path: path.join(rwHostDir, ".env"),
            old_string: "A=1",
            new_string: "A=2",
          },
          riskLevel: "high" as const,
        },
        {
          id: "apr-rw-read-1",
          toolName: "Read",
          targetPath: path.join(rwHostDir, ".ssh", "id_rsa"),
          input: { file_path: path.join(rwHostDir, ".ssh", "id_rsa") },
          riskLevel: "high" as const,
        },
      ];

      for (const tc of nonDeleteCases) {
        workerListener?.({
          type: "event",
          event: {
            type: "approval.requested",
            sessionId: session.id,
            timestamp: new Date().toISOString(),
            approval: {
              id: tc.id,
              sessionId: session.id,
              requestId: tc.id,
              toolCallId: `call-${tc.id}`,
              kind: "can_use_tool",
              toolName: tc.toolName,
              title: `Approve tool: ${tc.toolName}`,
              summary: `Target: ${tc.targetPath}`,
              input: tc.input,
              riskLevel: tc.riskLevel,
              targetPath: tc.targetPath,
              createdAt: new Date().toISOString(),
            },
          },
        });

        const stored = mgr
          .listPendingApprovals()
          .approvals.find((a) => a.id === tc.id);
        expect(stored?.kind).toBe("can_use_tool");

        const res = await mgr.decideApproval({
          approvalId: tc.id,
          decision: "allow",
        });
        expect(res.ok).toBe(true);
        expect(mgr.getSession(session.id)?.mounts[0].mode).toBe("rw");
        expect(
          workerSent.some(
            (m) =>
              m.type === "update_mounts" &&
              m.mounts.some((mt) => mt.id === mount.id && mt.mode === "rwd"),
          ),
        ).toBe(false);
      }

      // 2. An actual destructive delete Bash command targeting the `rw` mount STILL enriches to `upgrade_rwd`
      workerListener?.({
        type: "event",
        event: {
          type: "approval.requested",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approval: {
            id: "apr-rw-del-bash-1",
            sessionId: session.id,
            requestId: "apr-rw-del-bash-1",
            toolCallId: "call-del-1",
            kind: "can_use_tool",
            toolName: "Bash",
            title: "Approve tool: Bash",
            summary: `Command: rm ${path.join(rwHostDir, "old.txt")}`,
            input: { command: `rm ${path.join(rwHostDir, "old.txt")}` },
            riskLevel: "high",
            targetPath: path.join(rwHostDir, "old.txt"),
            createdAt: new Date().toISOString(),
          },
        },
      });
      const delStored = mgr
        .listPendingApprovals()
        .approvals.find((a) => a.id === "apr-rw-del-bash-1");
      expect(delStored?.kind).toBe("upgrade_rwd");
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("R03: registers root session identity before any model/MCP lease, preserves parent readOnly on child leases, and fails closed on registration error", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const opsDaemon = new OpsDaemonClient(dataDir);
    await opsDaemon.saveProfile({
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      authHeader: "bearer",
      apiKey: "sk-unit-r03-secret",
    });

    const callTrace: string[] = [];
    let failRegistrationError: Error | null = null;
    Object.defineProperty(opsDaemon, "isConnected", {
      configurable: true,
      get: () => true,
    });
    opsDaemon.registerSessionIdentity = async (req) => {
      callTrace.push(
        `register:${req.id}:ro=${String(Boolean(req.readOnly))}:${req.workspaceDir}`,
      );
      if (failRegistrationError) {
        throw failRegistrationError;
      }
      return {
        id: req.id,
        workspaceDir: req.workspaceDir,
        readOnly: Boolean(req.readOnly),
      };
    };
    opsDaemon.createProxyLease = async (sid, profileId, _mode, opts) => {
      callTrace.push(
        `lease:${sid}:${profileId}:scope=${opts?.taskScope ?? sid}:ro=${String(Boolean(opts?.readOnly))}`,
      );
      const tok = `tok-${profileId}-${callTrace.length}`;
      return {
        leaseToken: tok,
        proxyBaseUrl: `http://127.0.0.1:18080/proxy/${profileId}`,
        mcpUrl: "http://127.0.0.1:18080/mcp",
        mcpToken: tok,
      };
    };
    opsDaemon.createMcpLease = async (sid, _mode, opts) => {
      callTrace.push(
        `mcpLease:${sid}:scope=${opts?.taskScope ?? sid}:ro=${String(Boolean(opts?.readOnly))}`,
      );
      return {
        url: "http://127.0.0.1:18080/mcp",
        token: `mcp-tok-${callTrace.length}`,
      };
    };

    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-r03-unit-pipe",
      bundleDir: path.join(base, "missing"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });

    const events: CoworkEvent[] = [];
    const workerSent: AgentWorkerInboundMessage[] = [];
    let workerListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      agentWorker: {
        postMessage: (m) => workerSent.push(m),
        onMessage: (h) => {
          workerListener = h;
        },
      },
      broadcastEvent: (ev) => events.push(ev),
    });

    try {
      const parent = await mgr.createSession({
        title: "Normal Parent",
        profileId: "deepseek",
      });
      callTrace.length = 0;

      const sendOk = await mgr.sendMessage({
        sessionId: parent.id,
        text: "Start turn",
      });
      expect(sendOk.ok).toBe(true);
      expect(callTrace[0]).toMatch(new RegExp(`^register:${parent.id}:ro=false:`));
      expect(callTrace[1]).toBe(`lease:${parent.id}:deepseek:scope=${parent.id}:ro=false`);
      expect(
        workerSent.filter((m) => m.type === "start_or_update_session"),
      ).toHaveLength(1);

      // Child read-only lease registers parent with ro=false, mints child lease with ro=true
      callTrace.length = 0;
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-ro-child-1",
        sessionId: parent.id,
        method: "acquire_model_lease",
        params: {
          profileId: "deepseek",
          taskScope: `${parent.id}:explore-1`,
          readOnly: true,
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(callTrace[0]).toMatch(new RegExp(`^register:${parent.id}:ro=false:`));
      expect(callTrace[1]).toBe(
        `lease:${parent.id}:deepseek:scope=${parent.id}:explore-1:ro=true`,
      );
      expect(mgr.isSessionReadOnly(parent.id)).toBe(false);

      // Registration failure -> fail-closed with explicit error & 0 worker start messages
      const failingSess = await mgr.createSession({
        title: "Will Fail Registration",
        profileId: "deepseek",
      });
      workerSent.length = 0;
      failRegistrationError = new Error(
        `根会话身份登记失败（${failingSess.id}）：daemon HTTP 500`,
      );
      const failRes = await mgr.sendMessage({
        sessionId: failingSess.id,
        text: "Should fail closed",
      });
      expect(failRes.ok).toBe(false);
      expect(failRes.error).toContain("daemon HTTP 500");
      expect(
        workerSent.filter((m) => m.type === "start_or_update_session"),
      ).toHaveLength(0);
      expect(
        events.some(
          (e) =>
            e.type === "error" &&
            e.sessionId === failingSess.id &&
            e.code === "SESSION_IDENTITY_REGISTRATION_FAILED" &&
            e.message.includes("daemon HTTP 500"),
        ),
      ).toBe(true);
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("enforces R06 Main IPC boundary validation, non-optimistic Channel B retention, in-place approval.updated, and authoritative approval.resolved", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    fs.mkdirSync(dataDir, { recursive: true });

    const opsDaemon = new OpsDaemonClient(dataDir);
    const mcpDecideCalls: Array<{ id: string; decision: string }> = [];
    opsDaemon.decideMcpApproval = async (id, decision) => {
      mcpDecideCalls.push({ id, decision });
      return true;
    };
    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-r06-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });

    const workerSent: AgentWorkerInboundMessage[] = [];
    const events: CoworkEvent[] = [];
    let workerListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      agentWorker: {
        postMessage: (m) => workerSent.push(m),
        onMessage: (h) => {
          workerListener = h;
        },
      },
      broadcastEvent: (ev) => events.push(ev),
    });

    // Exact replica of `ipcHandlers.ts` `EIPC_CHANNELS.approval.decide` boundary
    const invokeApprovalDecideIpc = async (
      raw: unknown,
    ): Promise<DecideApprovalResult> => {
      const parsed = DecideApprovalRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          ok: false,
          error: parsed.error.issues[0]?.message ?? "validation_error",
          code: "validation_error",
          retained: true,
        };
      }
      return mgr.decideApproval(parsed.data);
    };

    try {
      const session = await mgr.createSession({ title: "R06 IPC Boundary" });
      const now = new Date().toISOString();

      // Seed a tool call + versioned Channel B pending approval (revision=1, confirmToken="tok-v1")
      workerListener?.({
        type: "event",
        event: {
          type: "tool.call",
          sessionId: session.id,
          timestamp: now,
          toolId: "tc-r06-1",
          toolName: "Bash",
          input: { command: "echo safe" },
        },
      });
      workerListener?.({
        type: "event",
        event: {
          type: "approval.requested",
          sessionId: session.id,
          timestamp: now,
          approval: {
            id: "apr-chb-r06-1",
            sessionId: session.id,
            requestId: "req-r06-1",
            toolCallId: "tc-r06-1",
            kind: "can_use_tool",
            toolName: "Bash",
            title: "Run Bash",
            summary: "echo safe",
            input: { command: "echo safe" },
            originalInput: { command: "echo safe" },
            riskLevel: "medium",
            revision: 1,
            confirmToken: "tok-v1",
            editableInput: true,
            requiresReconfirmation: false,
            createdAt: now,
          },
        },
      });

      // Seed a Channel A (`mcp_mutating`) approval to verify `updatedInput` hard rejection
      mgr.registerExternalMcpApproval({
        id: "apr-cha-r06-1",
        sessionId: session.id,
        requestId: "req-cha-1",
        kind: "mcp_mutating",
        toolName: "k8s_scale_deployment",
        title: "Scale deployment",
        summary: "Scale api to 3",
        input: { replicas: 3 },
        riskLevel: "high",
        editableInput: false,
        createdAt: now,
      });

      // Seed a Channel C (`upgrade_rwd`) approval to verify `updatedInput` hard rejection
      workerListener?.({
        type: "event",
        event: {
          type: "approval.requested",
          sessionId: session.id,
          timestamp: now,
          approval: {
            id: "apr-chc-r06-1",
            sessionId: session.id,
            requestId: "req-chc-1",
            kind: "upgrade_rwd",
            toolName: "fsguard",
            title: "Upgrade RWD",
            summary: "Allow delete",
            input: { path: "/sessions/x/mnt/a.txt" },
            riskLevel: "high",
            editableInput: false,
            createdAt: now,
          },
        },
      });

      expect(mgr.listPendingApprovals().approvals).toHaveLength(3);

      // --- Part A: Invalid inputs MUST fail, NOT forward to Worker/opsDaemon, and RETAIN pendingApprovals ---
      const invalidPayloads: Array<{ label: string; payload: unknown }> = [
        {
          label: "missing decision",
          payload: {
            approvalId: "apr-chb-r06-1",
            action: "approve",
            revision: 1,
            confirmToken: "tok-v1",
          },
        },
        {
          label: "bogus decision",
          payload: {
            approvalId: "apr-chb-r06-1",
            action: "approve",
            decision: "bogus",
            revision: 1,
            confirmToken: "tok-v1",
          },
        },
        {
          label: "contradictory decision=allow + allowAlways=true",
          payload: {
            approvalId: "apr-chb-r06-1",
            action: "approve",
            decision: "allow",
            allowAlways: true,
            revision: 1,
            confirmToken: "tok-v1",
          },
        },
        {
          label: "stale revision",
          payload: {
            approvalId: "apr-chb-r06-1",
            action: "approve",
            decision: "allow",
            revision: 99,
            confirmToken: "tok-v1",
          },
        },
        {
          label: "wrong confirmToken",
          payload: {
            approvalId: "apr-chb-r06-1",
            action: "approve",
            decision: "allow",
            revision: 1,
            confirmToken: "tok-wrong",
          },
        },
        {
          label: "approve with updatedInput",
          payload: {
            approvalId: "apr-chb-r06-1",
            action: "approve",
            decision: "allow",
            revision: 1,
            confirmToken: "tok-v1",
            updatedInput: { command: "rm -rf /" },
          },
        },
        {
          label: "edit_and_approve with allow_always",
          payload: {
            approvalId: "apr-chb-r06-1",
            action: "edit_and_approve",
            decision: "allow_always",
            revision: 1,
            confirmToken: "tok-v1",
            updatedInput: { command: "echo edited" },
          },
        },
        {
          label: "Channel A updatedInput disallowed",
          payload: {
            approvalId: "apr-cha-r06-1",
            decision: "allow",
            updatedInput: { replicas: 99 },
          },
        },
        {
          label: "Channel C updatedInput disallowed",
          payload: {
            approvalId: "apr-chc-r06-1",
            decision: "upgrade_rwd",
            updatedInput: { path: "/etc/passwd" },
          },
        },
      ];

      for (const { label, payload } of invalidPayloads) {
        // Test via IPC schema boundary
        const ipcRes = await invokeApprovalDecideIpc(payload);
        expect(ipcRes.ok, `IPC should reject: ${label}`).toBe(false);
        expect(ipcRes.retained, `IPC should retain card: ${label}`).toBe(true);

        // Also test direct coworkManager.decideApproval defense-in-depth (bypassing Zod)
        const directRes = await mgr.decideApproval(
          payload as DecideApprovalRequest,
        );
        expect(directRes.ok, `Manager should reject: ${label}`).toBe(false);
        expect(directRes.retained, `Manager should retain card: ${label}`).toBe(
          true,
        );
      }

      expect(workerSent.filter((m) => m.type === "approval_decision")).toHaveLength(0);
      expect(mcpDecideCalls).toHaveLength(0);
      expect(mgr.listPendingApprovals().approvals).toHaveLength(3);

      // --- Part B: Valid `edit_and_approve` forwards intact ONCE & retains card until authoritative event ---
      const editRes = await invokeApprovalDecideIpc({
        approvalId: "apr-chb-r06-1",
        action: "edit_and_approve",
        decision: "allow",
        revision: 1,
        confirmToken: "tok-v1",
        updatedInput: { command: "echo upgraded && ls" },
      });
      expect(editRes).toEqual({ ok: true, retained: true });
      // Card is STILL retained in Main pendingApprovals (no optimistic deletion!)
      expect(
        mgr.listPendingApprovals().approvals.some((a) => a.id === "apr-chb-r06-1"),
      ).toBe(true);

      // Duplicate concurrent submission on same (approvalId, revision=1) MUST be rejected & NOT forwarded again!
      const dupRes = await invokeApprovalDecideIpc({
        approvalId: "apr-chb-r06-1",
        action: "edit_and_approve",
        decision: "allow",
        revision: 1,
        confirmToken: "tok-v1",
        updatedInput: { command: "echo upgraded && ls" },
      });
      expect(dupRes.ok).toBe(false);
      expect(dupRes.code).toBe("DUPLICATE_INFLIGHT_DECISION");
      expect(dupRes.retained).toBe(true);

      const forwardedAfterEdit = workerSent.filter(
        (m) => m.type === "approval_decision",
      );
      expect(forwardedAfterEdit).toHaveLength(1);
      expect(forwardedAfterEdit[0]).toEqual({
        type: "approval_decision",
        sessionId: session.id,
        approvalId: "apr-chb-r06-1",
        action: "edit_and_approve",
        decision: "allow",
        revision: 1,
        confirmToken: "tok-v1",
        updatedInput: { command: "echo upgraded && ls" },
      });
      expect("allowAlways" in forwardedAfterEdit[0]).toBe(false);

      // --- Part B2: Worker emits `approval.updated(validation_error)` (rev 1 unchanged, unlocks retry, retains card) ---
      workerListener?.({
        type: "event",
        event: {
          type: "approval.updated",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approvalId: "apr-chb-r06-1",
          toolCallId: "tc-r06-1",
          revision: 1,
          confirmToken: "tok-v1",
          status: "validation_error",
          validationError: "命令参数包含非法片段，请修改后重试",
        },
      });
      const errCard = mgr
        .listPendingApprovals()
        .approvals.find((a) => a.id === "apr-chb-r06-1");
      expect(errCard).toMatchObject({
        revision: 1,
        confirmToken: "tok-v1",
        validationError: "命令参数包含非法片段，请修改后重试",
      });

      // Retry at same rev 1 after `validation_error` is now accepted and forwarded once
      const retryEditRes = await invokeApprovalDecideIpc({
        approvalId: "apr-chb-r06-1",
        action: "edit_and_approve",
        decision: "allow",
        revision: 1,
        confirmToken: "tok-v1",
        updatedInput: { command: "echo upgraded && ls" },
      });
      expect(retryEditRes).toEqual({ ok: true, retained: true });
      expect(
        workerSent.filter((m) => m.type === "approval_decision"),
      ).toHaveLength(2);

      // --- Part C: Worker emits `approval.updated(reconfirm_required)` (rev 2 + rotated token) ---
      workerListener?.({
        type: "event",
        event: {
          type: "approval.updated",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approvalId: "apr-chb-r06-1",
          toolCallId: "tc-r06-1",
          revision: 2,
          confirmToken: "tok-v2",
          status: "reconfirm_required",
          riskLevel: "high",
          input: { command: "echo upgraded && ls" },
          originalInput: { command: "echo safe" },
          editableInput: true,
          requiresReconfirmation: true,
        },
      });

      const updatedCard = mgr
        .listPendingApprovals()
        .approvals.find((a) => a.id === "apr-chb-r06-1");
      expect(updatedCard).toMatchObject({
        revision: 2,
        confirmToken: "tok-v2",
        riskLevel: "high",
        requiresReconfirmation: true,
      });

      // Stale rev 1 OR plain `approve` during reconfirmation MUST be rejected & retained
      const staleAfterUpdate = await invokeApprovalDecideIpc({
        approvalId: "apr-chb-r06-1",
        action: "approve",
        decision: "allow",
        revision: 1,
        confirmToken: "tok-v1",
      });
      expect(staleAfterUpdate.ok).toBe(false);
      expect(staleAfterUpdate.code).toBe("stale_revision");

      const plainApproveDuringReconfirm = await invokeApprovalDecideIpc({
        approvalId: "apr-chb-r06-1",
        action: "approve",
        decision: "allow",
        revision: 2,
        confirmToken: "tok-v2",
      });
      expect(plainApproveDuringReconfirm.ok).toBe(false);
      expect(plainApproveDuringReconfirm.code).toBe("reconfirm_required");
      expect(
        workerSent.filter((m) => m.type === "approval_decision"),
      ).toHaveLength(2);

      // Valid `reconfirm` at rev 2 + tok-v2 arrives intact at Worker strictly once!
      const reconfirmRes = await invokeApprovalDecideIpc({
        approvalId: "apr-chb-r06-1",
        action: "reconfirm",
        decision: "allow",
        revision: 2,
        confirmToken: "tok-v2",
      });
      expect(reconfirmRes).toEqual({ ok: true, retained: true });
      const forwardedAfterReconfirm = workerSent.filter(
        (m) => m.type === "approval_decision",
      );
      expect(forwardedAfterReconfirm).toHaveLength(3);
      expect(forwardedAfterReconfirm[2]).toEqual({
        type: "approval_decision",
        sessionId: session.id,
        approvalId: "apr-chb-r06-1",
        action: "reconfirm",
        decision: "allow",
        revision: 2,
        confirmToken: "tok-v2",
      });
      // Still retained until authoritative `approval.resolved`
      expect(
        mgr.listPendingApprovals().approvals.some((a) => a.id === "apr-chb-r06-1"),
      ).toBe(true);

      // --- Part D: Authoritative `approval.resolved` removes retained Channel B card ---
      workerListener?.({
        type: "event",
        event: {
          type: "approval.resolved",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approvalId: "apr-chb-r06-1",
          toolCallId: "tc-r06-1",
          outcome: "approved",
          edited: true,
        },
      });
      expect(
        mgr.listPendingApprovals().approvals.some((a) => a.id === "apr-chb-r06-1"),
      ).toBe(false);

      // Also verify direct Channel B `approve` (non-reconfirm) + authoritative `approval.resolved(rejected)`
      workerListener?.({
        type: "event",
        event: {
          type: "approval.requested",
          sessionId: session.id,
          timestamp: now,
          approval: {
            id: "apr-chb-r06-2",
            sessionId: session.id,
            requestId: "req-r06-2",
            toolCallId: "tc-r06-1",
            kind: "can_use_tool",
            toolName: "Bash",
            title: "Run Bash 2",
            summary: "git status",
            input: { command: "git status" },
            riskLevel: "medium",
            revision: 1,
            confirmToken: "tok-2-v1",
            editableInput: true,
            requiresReconfirmation: false,
            createdAt: now,
          },
        },
      });
      const approveRes = await invokeApprovalDecideIpc({
        approvalId: "apr-chb-r06-2",
        action: "approve",
        decision: "allow_always",
        revision: 1,
        confirmToken: "tok-2-v1",
      });
      expect(approveRes).toEqual({ ok: true, retained: true });
      expect(workerSent.at(-1)).toEqual({
        type: "approval_decision",
        sessionId: session.id,
        approvalId: "apr-chb-r06-2",
        action: "approve",
        decision: "allow_always",
        revision: 1,
        confirmToken: "tok-2-v1",
      });
      workerListener?.({
        type: "event",
        event: {
          type: "approval.resolved",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          approvalId: "apr-chb-r06-2",
          toolCallId: "tc-r06-1",
          outcome: "rejected",
          reason: "cancelled by policy",
        },
      });
      expect(
        mgr.listPendingApprovals().approvals.some((a) => a.id === "apr-chb-r06-2"),
      ).toBe(false);
      const toolEntry = mgr
        .getSession(session.id)
        ?.timeline.find((e) => e.kind === "tool" && e.toolId === "tc-r06-1");
      expect(toolEntry?.kind === "tool" ? toolEntry.status : null).toBe(
        "denied",
      );
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("persists activeLeafId & readOnlySession across restarts, forwards cancel_mcp_approval_by_invocation host RPC, and cleans up failed fork workspaces", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const opsDaemon = new OpsDaemonClient(dataDir);
    const cancelCalls: Array<{
      taskScope: string;
      invocationId: string;
      reason?: string;
    }> = [];
    opsDaemon.cancelApprovalByInvocation = async (req) => {
      cancelCalls.push({
        taskScope: req.taskScope,
        invocationId: req.invocationId,
        reason: req.reason,
      });
      return { cancelled: true, approvalId: "apr-cancelled-1", status: "cancelled" };
    };

    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-restart-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });
    const workerSent: AgentWorkerInboundMessage[] = [];
    let workerListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;
    let lastFailedForkDir = "";

    const mgr1 = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      agentWorker: {
        postMessage: (m) => {
          workerSent.push(m);
          if (m.type === "fork_session") {
            lastFailedForkDir = m.targetWorkspaceDir;
            queueMicrotask(() => {
              workerListener?.({
                type: "fork_session_result",
                requestId: m.requestId,
                sessionId: m.sessionId,
                ok: false,
                code: "ENTRY_NOT_FOUND",
                error: "Entry does not exist",
              });
            });
          }
        },
        onMessage: (h) => {
          workerListener = h;
        },
      },
      broadcastEvent: () => undefined,
    });

    let sessionId = "";
    try {
      const session = await mgr1.createSession({
        title: "Persist Leaf & Cancel RPC",
        readOnlySession: true,
      });
      sessionId = session.id;

      // session.tree.updated persists activeLeafId into session.json
      workerListener?.({
        type: "event",
        event: {
          type: "session.tree.updated",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          activeLeafId: "leaf-persist-restart-7",
          branchCount: 1,
        },
      });

      // host_rpc_request cancel_mcp_approval_by_invocation routes to opsDaemon
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-cancel-inv-1",
        sessionId: session.id,
        method: "cancel_mcp_approval_by_invocation",
        params: {
          taskScope: `${session.id}:sub-1`,
          invocationId: "inv-uuid-42",
          reason: "stop_task",
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(cancelCalls).toEqual([
        {
          taskScope: `${session.id}:sub-1`,
          invocationId: "inv-uuid-42",
          reason: "stop_task",
        },
      ]);
      const cancelReply = workerSent.find(
        (m) =>
          m.type === "host_rpc_response" && m.requestId === "rpc-cancel-inv-1",
      );
      expect(cancelReply?.type === "host_rpc_response" && cancelReply.result).toEqual({
        cancelled: true,
        approvalId: "apr-cancelled-1",
        status: "cancelled",
      });

      // Failed fork cleans up its allocated targetWorkspaceDir cleanly
      const failFork = await mgr1.forkSession({
        sessionId: session.id,
        fromEntryId: "missing-entry",
      });
      expect(failFork).toEqual({
        ok: false,
        code: "ENTRY_NOT_FOUND",
        error: "Entry does not exist",
      });
      expect(lastFailedForkDir).toBeTruthy();
      expect(fs.existsSync(lastFailedForkDir)).toBe(false);
    } finally {
      mgr1.dispose();
    }

    // Reopen CoworkManager from disk -> restores activeLeafId & immutable readOnlySession!
    const mgr2 = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      broadcastEvent: () => undefined,
    });
    try {
      const reopened = mgr2.getSession(sessionId);
      expect(reopened?.activeLeafId).toBe("leaf-persist-restart-7");
      expect(reopened?.readOnlySession).toBe(true);
      expect(mgr2.isSessionReadOnly(sessionId)).toBe(true);
    } finally {
      mgr2.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });
});

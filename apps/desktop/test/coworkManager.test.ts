import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CoworkEvent } from "@navis/ipc-contract";
import { CoworkManager } from "../src/main/coworkManager.js";
import { OpsDaemonClient } from "../src/main/opsDaemonClient.js";
import { SkillLoader } from "../src/main/skillLoader.js";
import { VmClient } from "../src/main/vmClient.js";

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
      ).rejects.toThrow(/blocks mounting system directory/i);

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
});

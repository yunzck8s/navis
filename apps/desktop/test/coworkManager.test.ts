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

      expect(() =>
        mgr.resolveSafeOutputFilePath(session.id, "../../secret.txt"),
      ).toThrow(/escapes/i);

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
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CoworkSession, SshActiveContext } from "@navis/ipc-contract";
import { afterEach, describe, expect, it } from "vitest";
import { CoworkManager } from "../src/main/coworkManager.js";
import { OpsDaemonClient } from "../src/main/opsDaemonClient.js";
import { SkillLoader } from "../src/main/skillLoader.js";
import { VmClient } from "../src/main/vmClient.js";

const tmpDirs: string[] = [];

function mkTemp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-cowork-ssh-ctx-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("CoworkManager active SSH context injection", () => {
  it("injects formatted read-only SSH context into Cowork system prompt when active", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");

    const activeSsh: SshActiveContext = {
      hostId: "host-prod-9",
      hostAlias: "edge-nginx-01",
      hostAddr: "10.88.1.9:22",
      username: "ops",
      envTag: "prod",
      currentCwd: "/etc/nginx/conf.d",
      selectedFilePath: "/etc/nginx/conf.d/payments.conf",
    };

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon: new OpsDaemonClient(dataDir),
      vmClient: new VmClient({
        pipePath: "\\\\.\\pipe\\navis-nonexistent-pipe",
        bundleDir: path.join(base, "bundle"),
        stateFilePath: path.join(dataDir, "vm-state.json"),
      }),
      skillLoader: new SkillLoader({
        skillsDirs: [path.join(base, "no-skills")],
        toggleStatePath: path.join(dataDir, "skills-state.json"),
      }),
      getActiveSshContext: () => activeSsh,
      broadcastEvent: () => {},
    });

    try {
      const session = await mgr.createSession({ title: "SSH Forensics" });
      const prompt = (
        mgr as unknown as {
          buildCoworkSystemPrompt: (s: CoworkSession) => string;
        }
      ).buildCoworkSystemPrompt(session);

      expect(prompt).toContain("## Active Linux SSH Context (Read-Only Summary)");
      expect(prompt).toContain("edge-nginx-01 (hostId: host-prod-9)");
      expect(prompt).toContain("ops@10.88.1.9:22");
      expect(prompt).toContain("PROD");
      expect(prompt).toContain("/etc/nginx/conf.d");
      expect(prompt).toContain("/etc/nginx/conf.d/payments.conf");
    } finally {
      await mgr.dispose();
    }
  });

  it("omits SSH context section cleanly when getActiveSshContext returns null", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon: new OpsDaemonClient(dataDir),
      vmClient: new VmClient({
        pipePath: "\\\\.\\pipe\\navis-nonexistent-pipe",
        bundleDir: path.join(base, "bundle"),
        stateFilePath: path.join(dataDir, "vm-state.json"),
      }),
      skillLoader: new SkillLoader({
        skillsDirs: [path.join(base, "no-skills")],
        toggleStatePath: path.join(dataDir, "skills-state.json"),
      }),
      getActiveSshContext: () => null,
      broadcastEvent: () => {},
    });

    try {
      const session = await mgr.createSession({ title: "General Task" });
      const prompt = (
        mgr as unknown as {
          buildCoworkSystemPrompt: (s: CoworkSession) => string;
        }
      ).buildCoworkSystemPrompt(session);

      expect(prompt).not.toContain("Active Linux SSH Context");
    } finally {
      await mgr.dispose();
    }
  });
});

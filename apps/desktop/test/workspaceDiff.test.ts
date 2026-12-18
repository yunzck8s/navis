import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CoworkSession } from "@navis/ipc-contract";
import { expect, it } from "vitest";
import { readWorkspaceDiff } from "../src/main/workspaceDiff";

it("limits Git review to authorized mounts and filters by successful turn edits", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "navis-diff-"));
  const hostPath = path.join(root, "allowed");
  try {
    fs.mkdirSync(hostPath);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, windowsHide: true });
    git("init", "-q");
    for (const file of ["allowed/a.txt", "allowed/b.txt", "other.txt"]) {
      fs.writeFileSync(path.join(root, file), "initial\n");
    }
    git("add", ".");
    git("-c", "user.name=Navis", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "test");
    fs.writeFileSync(path.join(root, "other.txt"), "secret\n");
    fs.writeFileSync(path.join(hostPath, "a.txt"), "updated\n");
    fs.writeFileSync(path.join(hostPath, "b.txt"), "second\n");
    const session = {
      id: "s",
      mounts: [{ id: "m", hostPath, vmPath: "/project", mode: "ro" }],
      timeline: [
        { kind: "user", id: "turn" },
        { kind: "tool", status: "done", toolName: "Edit", input: { file_path: "/project/a.txt" } },
        { kind: "tool", status: "done", toolName: "Edit", input: { file_path: "../other.txt" } },
      ],
    } as CoworkSession;
    const req = { sessionId: "s", mountId: "m", scope: "unstaged" } as const;
    const all = await readWorkspaceDiff(session, req);
    expect(all).toContain("+updated");
    expect(all).toContain("+second");
    expect(all).not.toContain("secret");
    const turn = await readWorkspaceDiff(session, { ...req, scope: "turn" });
    expect(turn).toContain("+updated");
    expect(turn).not.toContain("+second");
    expect(turn).not.toContain("secret");
    git("add", "allowed/b.txt");
    expect(await readWorkspaceDiff(session, { ...req, scope: "staged" })).toContain("+second");
    session.mounts[0].mode = "off";
    await expect(readWorkspaceDiff(session, req)).rejects.toThrow("请先授权");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

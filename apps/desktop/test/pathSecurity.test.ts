import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FolderMount } from "@navis/ipc-contract";
import { fallbackValidatePathWithinRoot } from "../src/main/nativeBridge.js";
import {
  isBlockedSystemPath,
  SessionPathTranslator,
} from "../src/main/pathSecurity.js";

const tmpDirs: string[] = [];

function mkTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-path-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("pathSecurity & symlink escape containment", () => {
  it("blocks OS system roots and critical system directories", () => {
    expect(isBlockedSystemPath("C:\\", "win32")).toBe(true);
    expect(isBlockedSystemPath("C:\\Windows", "win32")).toBe(true);
    expect(isBlockedSystemPath("C:\\Windows\\System32", "win32")).toBe(true);
    expect(isBlockedSystemPath("C:\\Program Files", "win32")).toBe(true);
    expect(isBlockedSystemPath("C:\\Program Files\\Git", "win32")).toBe(true);
    expect(isBlockedSystemPath("C:\\Program Files (x86)\\Common Files", "win32")).toBe(true);
    expect(isBlockedSystemPath("C:\\ProgramData\\Navis", "win32")).toBe(true);
    expect(isBlockedSystemPath("C:\\Users", "win32")).toBe(true);
    expect(isBlockedSystemPath("\\\\?\\C:\\Windows", "win32")).toBe(true);
    expect(isBlockedSystemPath("\\\\fileserver\\share", "win32")).toBe(true);
    expect(isBlockedSystemPath("D:\\", "win32")).toBe(true);
    expect(isBlockedSystemPath("C:\\Users\\alice\\projects\\app", "win32")).toBe(
      false,
    );

    expect(isBlockedSystemPath("/", "darwin")).toBe(true);
    expect(isBlockedSystemPath("/etc", "linux")).toBe(true);
    expect(isBlockedSystemPath("/System/Library", "darwin")).toBe(true);
    expect(isBlockedSystemPath("/Users/alice/workspace", "darwin")).toBe(false);
  });

  it("translates paths bidirectionally and enforces ro / rw / rwd / off mount modes", () => {
    const root = mkTempDir();
    const workspaceDir = path.join(root, "session-1");
    const repoDir = path.join(root, "my-repo");
    const roDir = path.join(root, "docs-ro");
    const rwdDir = path.join(root, "scratch-rwd");
    const offDir = path.join(root, "disabled-dir");

    fs.mkdirSync(path.join(workspaceDir, "uploads"), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, "outputs"), { recursive: true });
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(roDir, { recursive: true });
    fs.mkdirSync(rwdDir, { recursive: true });
    fs.mkdirSync(offDir, { recursive: true });

    const mounts: FolderMount[] = [
      {
        id: "m-rw",
        name: "my-repo",
        hostPath: repoDir,
        vmPath: "/sessions/s1/mnt/my-repo",
        mode: "rw",
        addedAt: new Date().toISOString(),
      },
      {
        id: "m-ro",
        name: "docs-ro",
        hostPath: roDir,
        vmPath: "/sessions/s1/mnt/docs-ro",
        mode: "ro",
        addedAt: new Date().toISOString(),
      },
      {
        id: "m-rwd",
        name: "scratch-rwd",
        hostPath: rwdDir,
        vmPath: "/sessions/s1/mnt/scratch-rwd",
        mode: "rwd",
        addedAt: new Date().toISOString(),
      },
      {
        id: "m-off",
        name: "disabled-dir",
        hostPath: offDir,
        vmPath: "/sessions/s1/mnt/disabled-dir",
        mode: "off",
        addedAt: new Date().toISOString(),
      },
    ];

    const translator = new SessionPathTranslator("s1", workspaceDir, mounts);

    // Bidirectional VM <-> Host mapping
    const hostMapped = translator.vmToHost("/sessions/s1/mnt/my-repo/src/app.ts");
    expect(hostMapped.hostPath).toBe(
      path.join(fs.realpathSync(repoDir), "src", "app.ts"),
    );
    expect(translator.hostToVm(path.join(repoDir, "src", "app.ts"))).toBe(
      "/sessions/s1/mnt/my-repo/src/app.ts",
    );
    expect(
      translator.hostToVm(path.join(workspaceDir, "outputs", "report.md")),
    ).toBe("/sessions/s1/outputs/report.md");

    // RO mount: allows read, denies write and delete
    expect(translator.checkAccess("/sessions/s1/mnt/docs-ro/a.md", "read").allowed).toBe(true);
    expect(translator.checkAccess("/sessions/s1/mnt/docs-ro/a.md", "write").allowed).toBe(false);
    expect(translator.checkAccess("/sessions/s1/mnt/docs-ro/a.md", "delete").allowed).toBe(false);

    // RW mount: allows read & write, DENIES delete with upgrade_rwd flag!
    expect(translator.checkAccess("/sessions/s1/mnt/my-repo/a.ts", "read").allowed).toBe(true);
    expect(translator.checkAccess("/sessions/s1/mnt/my-repo/a.ts", "write").allowed).toBe(true);
    const rwDel = translator.checkAccess("/sessions/s1/mnt/my-repo/a.ts", "delete");
    expect(rwDel.allowed).toBe(false);
    expect(rwDel.requiresUpgradeRwd).toBe(true);
    expect(rwDel.mount?.id).toBe("m-rw");

    // RWD mount: allows read, write, and delete
    expect(translator.checkAccess("/sessions/s1/mnt/scratch-rwd/tmp.txt", "delete").allowed).toBe(true);

    // OFF mount: denies everything
    expect(translator.checkAccess("/sessions/s1/mnt/disabled-dir/a.txt", "read").allowed).toBe(false);

    // Traversal attack rejected
    expect(() =>
      translator.vmToHost("/sessions/s1/mnt/my-repo/../../etc/passwd"),
    ).toThrow();
  });

  it("rejects .. traversal and directory junction / symlink escapes", () => {
    const base = mkTempDir();
    const sandbox = path.join(base, "sandbox");
    const outside = path.join(base, "secret-outside");
    fs.mkdirSync(sandbox, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "secret.txt"), "top-secret");

    expect(() =>
      fallbackValidatePathWithinRoot(sandbox, "../secret-outside/secret.txt"),
    ).toThrow(/escapes/i);

    // Create directory junction (works without admin rights on Windows) or symlink on Unix
    const linkPath = path.join(sandbox, "escape-link");
    fs.symlinkSync(
      outside,
      linkPath,
      process.platform === "win32" ? "junction" : "dir",
    );

    expect(() =>
      fallbackValidatePathWithinRoot(sandbox, "escape-link/secret.txt"),
    ).toThrow(/escapes/i);
  });
});

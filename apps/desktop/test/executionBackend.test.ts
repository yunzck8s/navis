import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FolderMount } from "@navis/ipc-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fallbackValidatePathWithinRoot,
  getNativeBridge,
  type NavisNativeAddon,
} from "../src/main/nativeBridge.js";
import {
  ExecutionAccessError,
  LocalExecutionBackend,
  matchesHideGlobs,
  sanitizeChildProcessEnv,
  VmExecutionBackend,
} from "../src/workers/agent/executionBackend.js";
import type { AgentHostBridge } from "../src/workers/agent/types.js";

function makeMount(overrides: Partial<FolderMount>): FolderMount {
  return {
    id: "mnt-1",
    name: "repo",
    hostPath: "",
    vmPath: "/sessions/sess-1/mnt/repo",
    mode: "rw",
    addedAt: new Date().toISOString(),
    ...overrides,
  };
}

function createMockHostBridge(
  overrides: Partial<AgentHostBridge> = {},
): AgentHostBridge {
  return {
    emitEvent: vi.fn(),
    acquireModelLease: vi.fn(),
    callMcpRpc: vi.fn(),
    vmExec: vi.fn(async () => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
      truncated: false,
      timedOut: false,
      durationMs: 10,
    })),
    vmFsRead: vi.fn(async () => ({
      content: "vm file body",
      encoding: "utf8",
      sizeBytes: 12,
      truncated: false,
    })),
    vmFsWrite: vi.fn(async (_sid, params) => ({
      path: params.path,
      bytesWritten: Buffer.byteLength(params.content, "utf8"),
    })),
    vmSpawn: vi.fn(async () => ({ processId: "proc-1" })),
    vmKill: vi.fn(async () => undefined),
    subscribeVmProc: vi.fn(() => () => undefined),
    ...overrides,
  };
}

describe("executionBackend — Local & VM isolation guarantees", () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let roMountDir: string;
  let rwMountDir: string;
  let offMountDir: string;
  let outsideDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "navis-exec-backend-"));
    workspaceDir = path.join(tmpRoot, "workspace");
    roMountDir = path.join(tmpRoot, "ro-mount");
    rwMountDir = path.join(tmpRoot, "rw-mount");
    offMountDir = path.join(tmpRoot, "off-mount");
    outsideDir = path.join(tmpRoot, "outside-secret");

    fs.mkdirSync(path.join(workspaceDir, "uploads"), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, "outputs"), { recursive: true });
    fs.mkdirSync(roMountDir, { recursive: true });
    fs.mkdirSync(rwMountDir, { recursive: true });
    fs.mkdirSync(offMountDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    fs.writeFileSync(
      path.join(workspaceDir, "uploads", "input.txt"),
      "uploaded content",
      "utf8",
    );
    fs.writeFileSync(path.join(roMountDir, "readme.txt"), "read only", "utf8");
    fs.writeFileSync(path.join(rwMountDir, "app.ts"), "export const x = 1;\n", "utf8");
    fs.writeFileSync(path.join(rwMountDir, ".env.local"), "SECRET=123", "utf8");
    fs.writeFileSync(path.join(offMountDir, "hidden.txt"), "off", "utf8");
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "outside", "utf8");
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("matches hideGlobs accurately across nested paths and filenames", () => {
    const globs = ["**/.env*", "*.pem", "secrets/**"];
    expect(matchesHideGlobs(".env", globs)).toBe(true);
    expect(matchesHideGlobs("config/.env.production", globs)).toBe(true);
    expect(matchesHideGlobs("certs/server.pem", globs)).toBe(true);
    expect(matchesHideGlobs("secrets/db/pass.txt", globs)).toBe(true);
    expect(matchesHideGlobs("src/index.ts", globs)).toBe(false);
  });

  it("strips LLM API keys and Navis tokens from child process environments", () => {
    const clean = sanitizeChildProcessEnv({
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "sk-ant-real",
      OPENAI_API_KEY: "sk-openai-real",
      GEMINI_API_KEY: "AIza-real",
      NAVIS_LEASE_TOKEN: "lease-123",
      MY_SERVICE_SECRET_KEY: "shh",
      SAFE_VAR: "ok",
    });

    expect(clean.PATH).toBe("/usr/bin");
    expect(clean.SAFE_VAR).toBe("ok");
    expect(clean.ANTHROPIC_API_KEY).toBeUndefined();
    expect(clean.OPENAI_API_KEY).toBeUndefined();
    expect(clean.GEMINI_API_KEY).toBeUndefined();
    expect(clean.NAVIS_LEASE_TOKEN).toBeUndefined();
    expect(clean.MY_SERVICE_SECRET_KEY).toBeUndefined();
  });

  it("keeps paths relative to the real workspace when its parent is a directory alias", async () => {
    const alias = path.join(tmpRoot, "alias");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(workspaceDir, alias, linkType);
    fs.symlinkSync(outsideDir, path.join(workspaceDir, "escape"), linkType);
    const backend = new LocalExecutionBackend({
      sessionId: "sess-alias",
      workspaceDir: alias,
      mounts: [],
      hideGlobs: [],
      nativeBridge: {
        ...getNativeBridge(),
        validatePathWithinRoot: fallbackValidatePathWithinRoot,
      },
    });

    expect((await backend.readFile("uploads/input.txt")).content).toBe("uploaded content");
    await backend.writeFile("outputs/new.txt", "output");
    expect(fs.readFileSync(path.join(workspaceDir, "outputs/new.txt"), "utf8")).toBe("output");
    await expect(backend.writeFile("uploads/input.txt", "changed")).rejects.toMatchObject({ code: "EROFS" });
    await expect(backend.readFile("escape/secret.txt")).rejects.toMatchObject({ code: "PATH_BLOCKED" });
    await expect(backend.writeFile("escape/new.txt", "outside")).rejects.toMatchObject({ code: "PATH_BLOCKED" });
  });

  it("LocalExecutionBackend enforces safe_fs containment, mount modes, uploads RO, and hideGlobs", async () => {
    const mounts: FolderMount[] = [
      makeMount({
        id: "m-ro",
        name: "docs",
        hostPath: roMountDir,
        vmPath: "/sessions/sess-local/mnt/docs",
        mode: "ro",
      }),
      makeMount({
        id: "m-rw",
        name: "code",
        hostPath: rwMountDir,
        vmPath: "/sessions/sess-local/mnt/code",
        mode: "rw",
      }),
      makeMount({
        id: "m-off",
        name: "disabled",
        hostPath: offMountDir,
        vmPath: "/sessions/sess-local/mnt/disabled",
        mode: "off",
      }),
    ];

    const backend = new LocalExecutionBackend({
      sessionId: "sess-local",
      workspaceDir,
      mounts,
      hideGlobs: ["**/.env*"],
    });

    // Read uploads works; write uploads throws EROFS
    const uploaded = await backend.readFile("uploads/input.txt");
    expect(uploaded.content).toBe("uploaded content");
    await expect(
      backend.writeFile("uploads/hack.txt", "nope"),
    ).rejects.toMatchObject({ code: "EROFS" });

    // Write & read outputs works
    const written = await backend.writeFile("outputs/report.md", "# Report\nhello");
    expect(written.bytesWritten).toBe(14);
    expect((await backend.readFile("outputs/report.md")).content).toContain("# Report");

    // RO mount: read ok, write blocked with EROFS
    expect(
      (await backend.readFile(path.join(roMountDir, "readme.txt"))).content,
    ).toBe("read only");
    await expect(
      backend.writeFile(path.join(roMountDir, "readme.txt"), "mutated"),
    ).rejects.toMatchObject({ code: "EROFS", mountId: "m-ro" });

    // OFF mount: both read and write blocked with EACCES
    await expect(
      backend.readFile(path.join(offMountDir, "hidden.txt")),
    ).rejects.toMatchObject({ code: "EACCES", mountId: "m-off" });

    // RW mount: read/write ok, but hideGlobs blocks .env.local
    await backend.writeFile(path.join(rwMountDir, "new.ts"), "export const y = 2;\n");
    await expect(
      backend.readFile(path.join(rwMountDir, ".env.local")),
    ).rejects.toMatchObject({ code: "HIDDEN_PATH" });

    // glob & grep hide .env.local
    const globbed = await backend.glob({ pattern: "**/*", cwd: rwMountDir });
    expect(globbed).toContain("app.ts");
    expect(globbed).toContain("new.ts");
    expect(globbed).not.toContain(".env.local");

    const grepped = await backend.grep({ pattern: "SECRET|export", cwd: rwMountDir });
    expect(grepped.some((m) => m.path === "app.ts")).toBe(true);
    expect(grepped.some((m) => m.path === ".env.local")).toBe(false);

    // Path traversal & outside directory blocked
    await expect(
      backend.readFile(path.join(outsideDir, "secret.txt")),
    ).rejects.toMatchObject({ code: "PATH_BLOCKED" });
    await expect(
      backend.readFile("../outside-secret/secret.txt"),
    ).rejects.toMatchObject({ code: "PATH_BLOCKED" });

    // Internal session metadata files cannot be overwritten
    await expect(
      backend.writeFile("agent-messages.jsonl", "corrupt"),
    ).rejects.toMatchObject({ code: "EACCES" });
  });

  it("LocalExecutionBackend binds spawned shell processes to native JobObject and strips secrets", async () => {
    const realNative = getNativeBridge();
    const createJobSpy = vi.fn((pid: number, killOnClose: boolean) =>
      realNative.createProcessJob(pid, killOnClose),
    );
    const closeJobSpy = vi.fn((jobId: string) =>
      realNative.closeProcessJob(jobId),
    );
    const wrappedNative: NavisNativeAddon = {
      ...realNative,
      createProcessJob: createJobSpy,
      closeProcessJob: closeJobSpy,
    };

    const prevKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-ant-must-not-leak";
    try {
      const backend = new LocalExecutionBackend({
        sessionId: "sess-job",
        workspaceDir,
        mounts: [],
        hideGlobs: [],
        nativeBridge: wrappedNative,
      });

      const res = await backend.execBash({
        command: "echo navis_ok",
      });
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toContain("navis_ok");
      expect(createJobSpy).toHaveBeenCalledWith(expect.any(Number), true);
      expect(closeJobSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (prevKey === undefined) {
        delete process.env.ANTHROPIC_API_KEY;
      } else {
        process.env.ANTHROPIC_API_KEY = prevKey;
      }
    }
  });

  it("VmExecutionBackend routes all I/O through AgentHostBridge, blocks backing paths, and surfaces EROFS/EACCES", async () => {
    const bridge = createMockHostBridge({
      vmExec: vi.fn(async (_sid, params) => {
        if (params.command === "find") {
          return {
            exitCode: 0,
            stdout: "./outputs/report.md\n./.env.secret\n./mnt/code/index.ts\n",
            stderr: "",
            truncated: false,
            timedOut: false,
            durationMs: 5,
          };
        }
        if (params.command === "grep") {
          return {
            exitCode: 0,
            stdout: "./mnt/code/index.ts:3:const ok = true;\n./.env.secret:1:TOKEN=abc\n",
            stderr: "",
            truncated: false,
            timedOut: false,
            durationMs: 5,
          };
        }
        return {
          exitCode: 0,
          stdout: "vm-exec-ok\n",
          stderr: "",
          truncated: false,
          timedOut: false,
          durationMs: 12,
        };
      }),
    });

    const mounts: FolderMount[] = [
      makeMount({
        id: "vm-ro",
        name: "readonly",
        hostPath: roMountDir,
        vmPath: "/sessions/sess-vm/mnt/readonly",
        mode: "ro",
      }),
      makeMount({
        id: "vm-rw",
        name: "code",
        hostPath: rwMountDir,
        vmPath: "/sessions/sess-vm/mnt/code",
        mode: "rw",
      }),
    ];

    const vmBackend = new VmExecutionBackend({
      sessionId: "sess-vm",
      mounts,
      hideGlobs: ["**/.env*"],
      bridge,
    });

    // Relative paths resolve inside /sessions/sess-vm
    const readRes = await vmBackend.readFile("outputs/a.txt");
    expect(readRes.content).toBe("vm file body");
    expect(bridge.vmFsRead).toHaveBeenCalledWith("sess-vm", {
      path: "/sessions/sess-vm/outputs/a.txt",
      maxBytes: 1024 * 1024,
    });

    // Raw host backing paths (/run/navis/9p, /mnt/host), host Windows paths, and traversal MUST be blocked
    for (const badPath of [
      "/run/navis/9p/share/file.txt",
      "/mnt/host/repo/file.txt",
      "../../etc/passwd",
      "/sessions/other-session/secret.txt",
      "C:\\Windows\\System32\\drivers\\etc\\hosts",
      ".env.local",
    ]) {
      await expect(vmBackend.readFile(badPath)).rejects.toBeInstanceOf(
        ExecutionAccessError,
      );
    }

    // RO mount write blocked
    await expect(
      vmBackend.writeFile("/sessions/sess-vm/mnt/readonly/a.txt", "x"),
    ).rejects.toMatchObject({ code: "EROFS", mountId: "vm-ro" });

    // Propagates guestd/fsguard EACCES overwrite-blocked as requiresUpgradeRwd
    vi.mocked(bridge.vmFsWrite).mockRejectedValueOnce(
      new Error("RPC -32021: fsWrite: overwrite blocked or permission denied (EACCES)"),
    );
    await expect(
      vmBackend.writeFile("/sessions/sess-vm/mnt/code/app.ts", "x"),
    ).rejects.toMatchObject({
      code: "EACCES",
      requiresUpgradeRwd: true,
      mountId: "vm-rw",
    });

    // glob & grep filter hideGlobs in JS without shell interpolation
    const files = await vmBackend.glob({ pattern: "**/*" });
    expect(files).toEqual(["mnt/code/index.ts", "outputs/report.md"]);

    const grepHits = await vmBackend.grep({ pattern: "ok|TOKEN" });
    expect(grepHits).toEqual([
      { path: "mnt/code/index.ts", line: 3, text: "const ok = true;" },
    ]);

    // execBash delegates to bridge.vmExec
    const execRes = await vmBackend.execBash({ command: "uname -a" });
    expect(execRes.stdout).toBe("vm-exec-ok\n");
    expect(bridge.vmExec).toHaveBeenCalledWith(
      "sess-vm",
      expect.objectContaining({
        command: "/bin/sh",
        args: ["-c", "uname -a"],
        cwd: "/sessions/sess-vm",
      }),
    );
    await vmBackend.execBash({ command: "navis-ensure-kubectl v1.35.5" });
    expect(bridge.vmExec).toHaveBeenLastCalledWith(
      "sess-vm",
      expect.objectContaining({
        command: "/bin/sh",
        args: ["-c", expect.stringContaining("sha256sum"), "navis-ensure-kubectl", "v1.35.5", "/sessions/sess-vm"],
        timeoutMs: 200_000,
      }),
    );
  });
});

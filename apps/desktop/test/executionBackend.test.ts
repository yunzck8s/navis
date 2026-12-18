import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BackgroundTask, FolderMount } from "@navis/ipc-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fallbackValidatePathWithinRoot,
  getNativeBridge,
  type NavisNativeAddon,
} from "../src/main/nativeBridge.js";
import { BackgroundTasks } from "../src/workers/pi/backgroundTasks.js";
import {
  matchesHideGlobs,
  sanitizeChildProcessEnv,
} from "../src/workers/pi/executionCore.js";
import { createLocalOperations } from "../src/workers/pi/localOperations.js";
import type { PiHostToolBridge, VmProcEventPayload } from "../src/workers/pi/types.js";
import {
  createVmOperations,
  VmPathContainmentError,
} from "../src/workers/pi/vmOperations.js";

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
  overrides: Partial<PiHostToolBridge> = {},
): PiHostToolBridge {
  return {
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
      isDir: false,
      mtimeMs: Date.now(),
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

describe("Pi Operations — Local & VM isolation guarantees", () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let roMountDir: string;
  let rwMountDir: string;
  let offMountDir: string;
  let outsideDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "navis-exec-ops-"));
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

  it("runs real background commands and captures their final output", async () => {
    const ops = createLocalOperations({
      sessionId: "sess-1",
      workspaceDir,
      mounts: [],
      hideGlobs: [],
    });
    const events: BackgroundTask[] = [];
    const tasks = new BackgroundTasks((task) => events.push(task));
    const taskId = tasks.start("sess-1", ops, { command: "echo navis-background" });
    expect(events[0]).toMatchObject({ taskId, status: "running" });
    await vi.waitFor(
      () =>
        expect(events.at(-1)).toMatchObject({
          taskId,
          status: "done",
          output: expect.stringContaining("navis-background"),
        }),
      { timeout: 4000 },
    );
  });

  it("subscribes before VM spawn and stops only the selected guest process", async () => {
    const listeners = new Map<string, (ev: VmProcEventPayload) => void>();
    const bridge = createMockHostBridge({
      subscribeVmProc: (id, listener) => {
        listeners.set(id, listener);
        return () => listeners.delete(id);
      },
      vmSpawn: async (_, { processId }) => {
        listeners.get(processId!)!({ kind: "stdout", data: "early output" });
        return { processId: processId! };
      },
      vmKill: async (_, id) => listeners.get(id)?.({ kind: "exit", exitCode: -1 }),
    });
    const ops = createVmOperations({
      sessionId: "sess-1",
      bridge,
      mounts: [],
      hideGlobs: [],
    });
    const current = new Map<string, BackgroundTask>();
    const tasks = new BackgroundTasks((task) => current.set(task.taskId, task));
    const a = tasks.start("sess-1", ops, { command: "sleep 3" });
    const b = tasks.start("sess-1", ops, { command: "sleep 4" });
    tasks.stop(a);
    await vi.waitFor(() =>
      expect(current.get(a)).toMatchObject({ status: "stopped", output: "early output" }),
    );
    expect(current.get(b)?.status).toBe("running");
    expect(listeners.size).toBe(1);
    tasks.stopAll();
    await vi.waitFor(() => expect(current.get(b)?.status).toBe("stopped"));
    expect(listeners.size).toBe(0);
  });

  it("streams logs before completion and stops a live local shell", async () => {
    const ops = createLocalOperations({
      sessionId: "sess-1",
      workspaceDir,
      mounts: [],
      hideGlobs: [],
    });
    const events: BackgroundTask[] = [];
    const tasks = new BackgroundTasks((task) => events.push(task));
    const taskId = tasks.start("sess-1", ops, {
      command: "echo ready; sleep 12",
      timeoutMs: 15_000,
    });
    try {
      await vi.waitFor(
        () =>
          expect(events.at(-1)).toMatchObject({
            taskId,
            status: "running",
            output: expect.stringContaining("ready"),
          }),
        { timeout: 5000 },
      );
      tasks.stop(taskId);
      await vi.waitFor(
        () =>
          expect(events.at(-1)).toMatchObject({
            taskId,
            status: "stopped",
            endedAt: expect.any(String),
          }),
        { timeout: 4000 },
      );
    } finally {
      tasks.stopAll();
    }
  }, 12_000);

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
    const ops = createLocalOperations({
      sessionId: "sess-alias",
      workspaceDir: alias,
      mounts: [],
      hideGlobs: [],
      nativeBridge: {
        ...getNativeBridge(),
        validatePathWithinRoot: fallbackValidatePathWithinRoot,
      },
    });

    expect(
      (await ops.readOps.readFile(path.join(alias, "uploads", "input.txt"))).toString("utf8"),
    ).toBe("uploaded content");
    await ops.writeOps.writeFile(path.join(alias, "outputs", "new.txt"), "output");
    expect(fs.readFileSync(path.join(workspaceDir, "outputs/new.txt"), "utf8")).toBe("output");
    await expect(
      ops.writeOps.writeFile(path.join(alias, "uploads", "input.txt"), "changed"),
    ).rejects.toMatchObject({ code: "EROFS" });
    await expect(
      ops.readOps.readFile(path.join(alias, "escape", "secret.txt")),
    ).rejects.toMatchObject({ code: "PATH_BLOCKED" });
    await expect(
      ops.writeOps.writeFile(path.join(alias, "escape", "new.txt"), "outside"),
    ).rejects.toMatchObject({ code: "PATH_BLOCKED" });
  });

  it("LocalOperations enforces safe_fs containment, mount modes, uploads RO, and hideGlobs", async () => {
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

    const ops = createLocalOperations({
      sessionId: "sess-local",
      workspaceDir,
      mounts,
      hideGlobs: ["**/.env*"],
    });

    const uploaded = await ops.readOps.readFile(path.join(workspaceDir, "uploads", "input.txt"));
    expect(uploaded.toString("utf8")).toBe("uploaded content");
    await expect(
      ops.writeOps.writeFile(path.join(workspaceDir, "uploads", "hack.txt"), "nope"),
    ).rejects.toMatchObject({ code: "EROFS" });

    await ops.writeOps.writeFile(
      path.join(workspaceDir, "outputs", "report.md"),
      "# Report\nhello",
    );
    expect(
      (await ops.readOps.readFile(path.join(workspaceDir, "outputs", "report.md"))).toString("utf8"),
    ).toContain("# Report");

    expect(
      (await ops.readOps.readFile(path.join(roMountDir, "readme.txt"))).toString("utf8"),
    ).toBe("read only");
    await expect(
      ops.writeOps.writeFile(path.join(roMountDir, "readme.txt"), "mutated"),
    ).rejects.toMatchObject({ code: "EROFS", mountId: "m-ro" });

    await expect(
      ops.readOps.readFile(path.join(offMountDir, "hidden.txt")),
    ).rejects.toMatchObject({ code: "EACCES", mountId: "m-off" });

    await ops.writeOps.writeFile(path.join(rwMountDir, "new.ts"), "export const y = 2;\n");
    await expect(
      ops.readOps.readFile(path.join(rwMountDir, ".env.local")),
    ).rejects.toMatchObject({ code: "HIDDEN_PATH" });

    const globbed = await ops.findOps.glob("**/*", rwMountDir, { ignore: [], limit: 100 });
    expect(globbed).toContain("app.ts");
    expect(globbed).toContain("new.ts");
    expect(globbed).not.toContain(".env.local");

    const grepped = await ops.grep({ pattern: "SECRET|export", path: rwMountDir });
    expect(grepped.matches.some((m) => m.path === "app.ts")).toBe(true);
    expect(grepped.matches.some((m) => m.path === ".env.local")).toBe(false);

    await expect(
      ops.readOps.readFile(path.join(outsideDir, "secret.txt")),
    ).rejects.toMatchObject({ code: "PATH_BLOCKED" });
    await expect(
      ops.readOps.readFile(path.join(workspaceDir, "../outside-secret/secret.txt")),
    ).rejects.toMatchObject({ code: "PATH_BLOCKED" });

    await expect(
      ops.writeOps.writeFile(path.join(workspaceDir, "pi-session.jsonl"), "corrupt"),
    ).rejects.toMatchObject({ code: "EACCES" });
  });

  it("LocalOperations binds spawned shell processes to native JobObject and strips secrets", async () => {
    const realNative = getNativeBridge();
    const createJobSpy = vi.fn((pid: number, killOnClose: boolean) =>
      realNative.createProcessJob(pid, killOnClose),
    );
    const closeJobSpy = vi.fn((jobId: string) => realNative.closeProcessJob(jobId));
    const wrappedNative: NavisNativeAddon = {
      ...realNative,
      createProcessJob: createJobSpy,
      closeProcessJob: closeJobSpy,
    };

    const prevKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-ant-must-not-leak";
    try {
      const ops = createLocalOperations({
        sessionId: "sess-job",
        workspaceDir,
        mounts: [],
        hideGlobs: [],
        nativeBridge: wrappedNative,
      });

      const out: string[] = [];
      const res = await ops.bashOps.exec("echo navis_ok", workspaceDir, {
        onData: (buf) => out.push(buf.toString("utf8")),
      });
      expect(res.exitCode).toBe(0);
      expect(out.join("")).toContain("navis_ok");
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

  it("VmOperations blocks backing paths, host Windows paths, and surfaces EROFS/EACCES", async () => {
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

    const vmOps = createVmOperations({
      sessionId: "sess-vm",
      mounts,
      hideGlobs: ["**/.env*"],
      bridge,
    });

    const readBuf = await vmOps.readOps.readFile("/sessions/sess-vm/outputs/a.txt");
    expect(readBuf.toString("utf8")).toBe("vm file body");

    for (const badPath of [
      "/run/navis/9p/share/file.txt",
      "/mnt/host/repo/file.txt",
      "../../etc/passwd",
      "/sessions/other-session/secret.txt",
      "C:\\Windows\\System32\\drivers\\etc\\hosts",
      "/sessions/sess-vm/.env.local",
    ]) {
      await expect(vmOps.readOps.readFile(badPath)).rejects.toBeInstanceOf(
        VmPathContainmentError,
      );
    }

    await expect(
      vmOps.writeOps.writeFile("/sessions/sess-vm/mnt/readonly/a.txt", "x"),
    ).rejects.toMatchObject({ code: "EROFS" });

    vi.mocked(bridge.vmFsWrite).mockRejectedValueOnce(
      new Error("RPC -32021: fsWrite: overwrite blocked or permission denied (EACCES)"),
    );
    await expect(
      vmOps.writeOps.writeFile("/sessions/sess-vm/mnt/code/app.ts", "x"),
    ).rejects.toMatchObject({
      code: "EACCES",
      requiresUpgradeRwd: true,
    });

    const files = await vmOps.findOps.glob("**/*", "/sessions/sess-vm", {
      ignore: [],
      limit: 100,
    });
    expect([...files].sort()).toEqual(["mnt/code/index.ts", "outputs/report.md"]);

    const grepRes = await vmOps.grep({ pattern: "ok|TOKEN" });
    expect(grepRes.matches).toEqual([
      { path: "mnt/code/index.ts", line: 3, text: "const ok = true;" },
    ]);
  });
});

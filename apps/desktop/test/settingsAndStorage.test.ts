import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_SETTINGS } from "@navis/ipc-contract";
import { SettingsStore } from "../src/main/settingsStore";
import {
  configureUserData,
  resolveInitialStoragePaths,
  StorageManager,
} from "../src/main/storageManager";
import { getDefaultVmBundleDir } from "../src/main/vmClient";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("SettingsStore", () => {
  it("loads defaults, updates atomically, resets shortcuts, and rebinds dataDir", () => {
    const dataDir = makeTempDir("navis-settings-a-");
    const store = new SettingsStore(dataDir);

    expect(store.get()).toEqual(DEFAULT_APP_SETTINGS);

    const updated = store.update({
      theme: "light",
      displayName: "Rocket",
      shortcuts: { newSession: "Mod+Shift+N" },
      vmMemoryMb: 4096,
    });

    expect(updated.theme).toBe("light");
    expect(updated.displayName).toBe("Rocket");
    expect(updated.shortcuts.newSession).toBe("Mod+Shift+N");
    expect(updated.vmMemoryMb).toBe(4096);

    // Persisted to disk
    const reloaded = new SettingsStore(dataDir);
    expect(reloaded.get().displayName).toBe("Rocket");

    const afterReset = store.resetShortcuts();
    expect(afterReset.shortcuts).toEqual({});

    // Rebind to new dataDir
    const dataDirB = makeTempDir("navis-settings-b-");
    store.rebindDataDir(dataDirB);
    expect(fs.existsSync(path.join(dataDirB, "settings.json"))).toBe(true);
    expect(store.get().displayName).toBe("Rocket");
  });
});

describe("desktop data isolation", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("keeps the packaged profile and its custom storage pointer out of development", () => {
    vi.stubEnv("NAVIS_DATA_DIR", undefined);
    vi.stubEnv("NAVIS_VM_BUNDLE_DIR", undefined);
    const appData = makeTempDir("navis-profiles-");
    const prod = path.join(appData, "@navis", "desktop");
    const dev = path.join(appData, "@navis", "desktop-dev");
    const customRootDir = path.join(appData, "custom");
    fs.mkdirSync(prod, { recursive: true });
    fs.writeFileSync(path.join(prod, "storage-config.json"), JSON.stringify({ customRootDir }));
    const setPath = vi.fn();
    const app = { getPath: () => appData, setPath };

    configureUserData({ ...app, isPackaged: true });
    expect(setPath).not.toHaveBeenCalled();
    configureUserData({ ...app, isPackaged: false });
    expect(setPath).toHaveBeenCalledWith("userData", dev);
    expect(setPath).toHaveBeenCalledWith("sessionData", dev);
    expect(fs.readdirSync(dev)).toEqual([]);
    expect(resolveInitialStoragePaths(dev, getDefaultVmBundleDir(false)).dataDir)
      .toBe(path.join(dev, "navis-data"));
    expect(resolveInitialStoragePaths(prod, getDefaultVmBundleDir(true)).dataDir)
      .toBe(path.join(customRootDir, "data"));
    expect(getDefaultVmBundleDir(false)).not.toBe(getDefaultVmBundleDir(true));
  });
});

describe("StorageManager", () => {
  it("validates target roots and rejects UNC, drive roots, system dirs, and nested paths", () => {
    const userDataDir = makeTempDir("navis-userdata-");
    const defaultVmDir = makeTempDir("navis-vmbundle-");

    const mgr = new StorageManager({
      userDataDir,
      defaultVmBundleDir: defaultVmDir,
      hasActiveSessions: () => false,
      pauseWatchers: vi.fn(),
      stopOpsDaemon: vi.fn(),
      stopVm: vi.fn(async () => undefined),
      onRebind: vi.fn(),
    });

    expect(mgr.validateTargetRoot("\\\\server\\share\\navis").errorCode).toBe(
      "target-unc",
    );
    const windows = process.platform === "win32";
    const systemDir = windows ? "C:\\Windows\\Navis" : "/System/Navis";
    expect(mgr.validateTargetRoot(systemDir).errorCode).toBe(
      "target-system-path",
    );
    expect(mgr.validateTargetRoot(windows ? "D:\\" : "/").errorCode).toBe(
      "target-system-path",
    );
    expect(mgr.validateTargetRoot("relative/path").errorCode).toBe("invalid-path");
    expect(
      mgr.validateTargetRoot(path.join(userDataDir, "navis-data", "sub"))
        .errorCode,
    ).toBe("target-inside-current");

    const validTarget = path.join(makeTempDir("navis-target-"), "NavisRoot");
    const validRes = mgr.validateTargetRoot(validTarget);
    expect(validRes.valid).toBe(true);
    expect(validRes.path).toBe(validTarget);
  });

  it("computes breakdown and relocates both data and vm-bundle, rewriting session workspaceDir", async () => {
    const userDataDir = makeTempDir("navis-userdata-mig-");
    const defaultDataDir = path.join(userDataDir, "navis-data");
    const defaultVmDir = makeTempDir("navis-vm-mig-");

    // Seed session, ops-daemon db, settings, and VM artifacts
    const sessDir = path.join(defaultDataDir, "sessions", "cw-demo001");
    fs.mkdirSync(path.join(sessDir, "uploads"), { recursive: true });
    fs.mkdirSync(path.join(sessDir, "outputs"), { recursive: true });
    fs.writeFileSync(
      path.join(sessDir, "session.json"),
      JSON.stringify({
        id: "cw-demo001",
        title: "Demo",
        workspaceDir: sessDir,
        updatedAt: new Date().toISOString(),
      }),
    );
    fs.writeFileSync(
      path.join(sessDir, "transcript.jsonl"),
      '{"kind":"user","text":"hello"}\n',
    );
    fs.writeFileSync(
      path.join(sessDir, "outputs", "report.md"),
      "# Report\n",
    );

    fs.mkdirSync(path.join(defaultDataDir, "ops-daemon"), { recursive: true });
    fs.writeFileSync(
      path.join(defaultDataDir, "ops-daemon", "navis-ops-daemon.db"),
      "sqlite-bytes",
    );

    fs.writeFileSync(path.join(defaultVmDir, "vmlinux"), "kernel-bytes");
    fs.writeFileSync(path.join(defaultVmDir, "rootfs.vhdx"), "rootfs-bytes");
    fs.writeFileSync(
      path.join(defaultVmDir, "sessiondata.vhdx"),
      "session-disk-bytes",
    );

    const stopOpsDaemon = vi.fn();
    const stopVm = vi.fn(async () => undefined);
    const pauseWatchers = vi.fn();
    const onRebind = vi.fn();
    const progressEvents: string[] = [];

    const mgr = new StorageManager({
      userDataDir,
      defaultVmBundleDir: defaultVmDir,
      hasActiveSessions: () => false,
      pauseWatchers,
      stopOpsDaemon,
      stopVm,
      onRebind,
      onProgress: (p) => progressEvents.push(p.phase),
    });

    const breakdown = mgr.getBreakdown();
    expect(breakdown.coworkTasks.sessionCount).toBe(1);
    let extraBytes = 0;
    for (const name of ["agent-runs", "agent-skills", "agent-memory", "memory"]) {
      const folder = path.join(defaultDataDir, name, "local");
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "data.json"), name);
      extraBytes += Buffer.byteLength(name);
    }
    const counted = mgr.getBreakdown();
    expect(counted.coworkTasks.metadataAndDbBytes).toBe(breakdown.coworkTasks.metadataAndDbBytes + extraBytes);
    expect(counted.coworkTasks.totalBytes).toBe(breakdown.coworkTasks.totalBytes + extraBytes);
    expect(breakdown.coworkTasks.transcriptsBytes).toBeGreaterThan(0);
    expect(breakdown.coworkTasks.outputsBytes).toBeGreaterThan(0);
    expect(breakdown.runtime.totalBytes).toBe(
      "kernel-bytes".length +
        "rootfs-bytes".length +
        "session-disk-bytes".length,
    );

    const targetRoot = path.join(makeTempDir("navis-dst-"), "NavisDriveD");
    const result = await mgr.relocate({
      targetRootDir: targetRoot,
      cleanupOld: true,
    });

    expect(result.ok).toBe(true);
    expect(result.dataDir).toBe(path.join(targetRoot, "data"));
    expect(result.vmBundleDir).toBe(path.join(targetRoot, "vm-bundle"));
    expect(pauseWatchers).toHaveBeenCalledTimes(1);
    expect(stopOpsDaemon).toHaveBeenCalledTimes(1);
    expect(stopVm).toHaveBeenCalledTimes(1);
    expect(onRebind).toHaveBeenCalledTimes(1);
    expect(progressEvents).toContain("copying");
    expect(progressEvents).toContain("done");

    // Relocated files & rewritten session workspaceDir
    const relocatedSession = JSON.parse(
      fs.readFileSync(
        path.join(targetRoot, "data", "sessions", "cw-demo001", "session.json"),
        "utf8",
      ),
    ) as { workspaceDir: string };
    expect(relocatedSession.workspaceDir).toBe(
      path.join(targetRoot, "data", "sessions", "cw-demo001"),
    );
    expect(
      fs.existsSync(path.join(targetRoot, "vm-bundle", "sessiondata.vhdx")),
    ).toBe(true);

    // Old files cleaned up
    expect(fs.existsSync(defaultDataDir)).toBe(false);
    expect(fs.existsSync(defaultVmDir)).toBe(false);

    // Startup path resolution reads pointer file cleanly
    const resolved = resolveInitialStoragePaths(userDataDir, defaultVmDir);
    expect(resolved.isCustomRoot).toBe(true);
    expect(resolved.rootDir).toBe(targetRoot);
    expect(resolved.dataDir).toBe(path.join(targetRoot, "data"));
    expect(resolved.vmBundleDir).toBe(path.join(targetRoot, "vm-bundle"));
  });

  it("blocks relocation while sessions are active", async () => {
    const userDataDir = makeTempDir("navis-userdata-busy-");
    const defaultVmDir = makeTempDir("navis-vm-busy-");

    const mgr = new StorageManager({
      userDataDir,
      defaultVmBundleDir: defaultVmDir,
      hasActiveSessions: () => true,
      pauseWatchers: vi.fn(),
      stopOpsDaemon: vi.fn(),
      stopVm: vi.fn(async () => undefined),
      onRebind: vi.fn(),
    });

    const targetRoot = path.join(makeTempDir("navis-dst-busy-"), "NavisRoot");
    const res = await mgr.relocate({ targetRootDir: targetRoot });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("sessions-running");
  });
});

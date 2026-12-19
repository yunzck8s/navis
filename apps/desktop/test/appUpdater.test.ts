import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppUpdater } from "../src/main/appUpdater.js";
import { selectInstaller } from "../src/main/updateRelease.js";

const bytes = "fixture installer";
const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
function release(version = "1.10.0") {
  return {
    draft: false,
    prerelease: false,
    tag_name: "v" + version,
    assets: ["win-x64.exe", "win-arm64.exe", "mac-x64.dmg", "mac-arm64.dmg"].map((suffix) => ({
      name: "Navis-" + version + "-" + suffix,
      state: "uploaded",
      size: bytes.length,
      digest,
      browser_download_url: "https://untrusted.invalid/payload",
    })),
  };
}

describe("Navis desktop release selection", () => {
  it.each([
    ["darwin", "arm64", "mac-arm64.dmg"],
    ["darwin", "x64", "mac-x64.dmg"],
    ["win32", "arm64", "win-arm64.exe"],
    ["win32", "x64", "win-x64.exe"],
  ])(
    "selects %s %s by numeric version, ignoring VM and preview releases",
    (platform, arch, suffix) => {
      const feed = [
        { ...release(), tag_name: "vm-image-v99.0.0" },
        { ...release("20.0.0"), draft: true },
        { ...release("21.0.0"), prerelease: true },
        release("23.0.0-beta.1"),
        release("22.0.0/../unsafe"),
        release("1.9.9"),
        release(),
      ];
      expect(selectInstaller(feed, "1.9.8", platform, arch)?.name).toBe("Navis-1.10.0-" + suffix);
      expect(selectInstaller(feed, "1.10.0", platform, arch)).toBeUndefined();
      expect(selectInstaller(feed, "2.0.0", platform, arch)).toBeUndefined();
    },
  );

  it("requires an uploaded package with a bounded size and SHA-256", () => {
    for (const patch of [
      { size: -1 },
      { size: 1024 ** 3 + 1 },
      { digest: null },
      { digest: "x" },
      { state: "new" },
      { name: "../x.exe" },
    ]) {
      const data = release();
      expect(() =>
        selectInstaller(
          [{ ...data, assets: [{ ...data.assets[0], ...patch }] }],
          "1.0.0",
          "win32",
          "x64",
        ),
      ).toThrow("不完整");
    }
  });
});

describe("desktop update lifecycle", () => {
  let directory: string;
  const request = vi.fn<typeof fetch>();
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "navis-test-update-"));
    request
      .mockReset()
      .mockImplementation(async (url) =>
        String(url).startsWith("https://api.github.com/")
          ? Response.json([release()])
          : new Response(bytes),
      );
    vi.stubGlobal("fetch", request);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  });

  function setup(overrides: Partial<ConstructorParameters<typeof AppUpdater>[0]> = {}) {
    const changed = vi.fn();
    const confirm = vi.fn(async () => true);
    const busy = vi.fn(() => false);
    const open = vi.fn(async () => "");
    const quit = vi.fn();
    const updates = new AppUpdater({
      packaged: true,
      store: false,
      platform: "win32",
      arch: "x64",
      currentVersion: "1.9.9",
      changed,
      directory,
      busy,
      confirm,
      open,
      quit,
      ...overrides,
    });
    return { updates, confirm, open, quit, busy, changed };
  }

  it("stays offline in preview, smoke, store and unsupported builds", async () => {
    vi.useFakeTimers();
    for (const overrides of [
      { packaged: false },
      { store: true },
      { arch: "ia32" },
      { platform: "linux" as const },
    ]) {
      const { updates } = setup(overrides);
      updates.start();
      expect((await updates.check()).status).toBe("disabled");
      await updates.download();
      await updates.install();
    }
    await vi.advanceTimersByTimeAsync(30_000);
    expect(request).not.toHaveBeenCalled();
  });

  it("checks automatically and periodically without downloading or overlapping requests", async () => {
    vi.useFakeTimers();
    const { updates } = setup({ currentVersion: "1.10.0" });
    updates.start();
    updates.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(updates.getState().status).toBe("current"));
    await vi.advanceTimersByTimeAsync(6 * 3600_000);
    expect(request).toHaveBeenCalledTimes(2);
    updates.dispose();
    await vi.advanceTimersByTimeAsync(6 * 3600_000);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("confirms a Windows upgrade once, then downloads, verifies and launches without another click", async () => {
    const { updates, confirm, open, quit, changed } = setup();
    await updates.check();
    await Promise.all([updates.install(), updates.install()]);
    expect(confirm).toHaveBeenCalledExactlyOnceWith("1.10.0", true);
    expect(request).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ status: "downloading", progress: 100 }));
    expect(open).toHaveBeenCalledExactlyOnceWith(path.join(directory, release().assets[0].name));
    expect(quit).toHaveBeenCalledOnce();
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(quit.mock.invocationCallOrder[0]);
  });

  it("cancels before downloading and never launches a corrupted automatic update", async () => {
    const { updates, confirm, open, quit } = setup();
    await updates.check();
    confirm.mockResolvedValueOnce(false);
    expect((await updates.install()).status).toBe("available");
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(new Response("x".repeat(bytes.length)));
    expect((await updates.install()).status).toBe("error");
    expect(open).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
  });

  it("defers to an explicit retry when a task starts during an automatic download", async () => {
    const { updates, busy, open, quit, confirm } = setup();
    await updates.check();
    busy.mockReturnValueOnce(false).mockReturnValueOnce(true);
    expect(await updates.install()).toMatchObject({ status: "ready", message: expect.stringContaining("正在进行") });
    expect(open).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
    await updates.install();
    expect(confirm).toHaveBeenLastCalledWith("1.10.0", false);
    expect(request).toHaveBeenCalledTimes(2);
    expect(quit).toHaveBeenCalledOnce();
  });

  it("downloads only on demand, reuses a verified cache and quits only after confirmed launch", async () => {
    const { updates, changed } = setup();
    await Promise.all([updates.check(), updates.check()]);
    expect(updates.getState()).toMatchObject({ status: "available", version: "1.10.0" });
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(
      Response.redirect("https://release-assets.githubusercontent.com/file", 302),
    );
    await Promise.all([updates.download(), updates.download(), updates.install()]);
    expect(String(request.mock.calls[1][0])).toBe(
      "https://github.com/yunzck8s/navis/releases/download/v1.10.0/Navis-1.10.0-win-x64.exe",
    );
    expect(request).toHaveBeenCalledTimes(3);
    expect(changed).toHaveBeenCalledWith(
      expect.objectContaining({ status: "downloading", progress: 100 }),
    );
    expect(updates.getState().status).toBe("ready");
    const restart = setup();
    expect((await restart.updates.check()).status).toBe("ready");
    restart.busy.mockReturnValueOnce(true);
    expect((await restart.updates.install()).message).toContain("正在进行");
    expect(restart.confirm).not.toHaveBeenCalled();
    restart.confirm.mockResolvedValueOnce(false);
    expect((await restart.updates.install()).status).toBe("ready");
    restart.busy.mockReturnValueOnce(false).mockReturnValueOnce(true);
    expect((await restart.updates.install()).message).toContain("正在进行");
    expect(restart.open).not.toHaveBeenCalled();
    restart.open.mockResolvedValueOnce("launch error");
    expect((await restart.updates.install()).status).toBe("ready");
    expect(restart.quit).not.toHaveBeenCalled();
    await Promise.all([restart.updates.install(), restart.updates.install()]);
    expect(restart.open).toHaveBeenCalledWith(path.join(directory, release().assets[0].name));
    expect(restart.quit).toHaveBeenCalledTimes(1);
  });

  it("rejects a replaced file after confirmation and offers a fresh download", async () => {
    const { updates, open, quit, confirm } = setup({ platform: "darwin", arch: "arm64" });
    await updates.check();
    await updates.download();
    confirm.mockImplementationOnce(async () => {
      await writeFile(path.join(directory, release().assets[3].name), "x".repeat(bytes.length));
      return true;
    });
    expect((await updates.install()).status).toBe("error");
    expect(open).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
    expect((await updates.check()).status).toBe("available");
    expect(await readdir(directory)).toEqual([]);
  });

  it("rejects untrusted redirection, corrupt bytes and truncated or oversized files", async () => {
    const { updates, open } = setup();
    for (const response of [
      Response.redirect("https://invalid.example/", 302),
      new Response("x".repeat(bytes.length)),
      new Response("partial"),
      new Response(bytes + "!"),
    ]) {
      await updates.check();
      request.mockResolvedValueOnce(response);
      expect((await updates.download()).status).toBe("error");
      await updates.install();
      expect(open).not.toHaveBeenCalled();
      expect(await readdir(directory)).toEqual([]);
    }
    expect(request).toHaveBeenCalledTimes(8);
  });

  it("recovers from network and rate-limit failures", async () => {
    const { updates } = setup();
    request
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response("", { status: 403 }));
    expect((await updates.check()).status).toBe("error");
    expect((await updates.check()).message).toContain("限制");
    expect((await updates.check()).status).toBe("available");
  });
});

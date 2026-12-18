import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const REPO = "yunzck8s/navis";
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const headers = { "User-Agent": "Navis-Cowork" };
const releases = z.array(
  z.object({
    tag_name: z.string(),
    draft: z.boolean(),
    prerelease: z.boolean(),
    assets: z.array(
      z.object({
        name: z.string(),
        state: z.string(),
        size: z.number(),
        digest: z.string().nullish(),
      }),
    ),
  }),
);

export interface Installer {
  version: string;
  name: string;
  size: number;
  digest: string;
}

export class UpdateError extends Error {}

function compare(a: string, b: string) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export function selectInstaller(
  data: unknown,
  current: string,
  platform: string,
  arch: string,
): Installer | undefined {
  if (
    !VERSION.test(current) ||
    !["x64", "arm64"].includes(arch) ||
    !["win32", "darwin"].includes(platform)
  ) {
    throw new UpdateError("当前版本或系统暂不支持更新。");
  }
  // VM images use the same repository. Do not assume /latest is a desktop release.
  const latest = releases
    .parse(data)
    .filter(
      (r) =>
        !r.draft &&
        !r.prerelease &&
        r.tag_name.startsWith("v") &&
        VERSION.test(r.tag_name.slice(1)),
    )
    .sort((a, b) => compare(b.tag_name.slice(1), a.tag_name.slice(1)))[0];
  if (!latest) throw new UpdateError("暂未找到正式版，请稍后再试。");
  const version = latest.tag_name.slice(1);
  if (compare(version, current) <= 0) return;
  const suffix = platform === "win32" ? `win-${arch}.exe` : `mac-${arch}.dmg`;
  const name = `Navis-${version}-${suffix}`;
  const asset = latest.assets.find((a) => a.name === name && a.state === "uploaded");
  if (
    !asset ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 1024 ** 3 ||
    !asset.digest ||
    !/^sha256:[0-9a-f]{64}$/.test(asset.digest)
  ) {
    throw new UpdateError("新版安装包或校验信息不完整，请稍后重试。");
  }
  return { version, name, size: asset.size, digest: asset.digest };
}

export async function findInstaller(current: string, platform: string, arch: string) {
  const response = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
    headers: { ...headers, Accept: "application/vnd.github+json" },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 403 || response.status === 429) {
    throw new UpdateError("GitHub 暂时限制了更新检查，请稍后再试。");
  }
  if (!response.ok) throw new Error("Release check failed");
  return selectInstaller(await response.json(), current, platform, arch);
}

async function fetchInstaller(installer: Installer) {
  const options = {
    headers,
    redirect: "manual" as const,
    signal: AbortSignal.timeout(30 * 60_000),
  };
  const url = `https://github.com/${REPO}/releases/download/v${installer.version}/${installer.name}`;
  let response = await fetch(url, options);
  if (response.status === 302 || response.status === 307) {
    await response.body?.cancel();
    const target = new URL(response.headers.get("location") ?? "");
    if (
      target.origin !== "https://release-assets.githubusercontent.com" ||
      target.username ||
      target.password
    ) {
      throw new UpdateError("安装包下载地址异常，已停止更新。");
    }
    response = await fetch(target, { ...options, redirect: "error" });
  }
  if (response.status !== 200 || !response.body) throw new Error("Download failed");
  return response.body;
}

export async function clearOldInstallers(directory: string, keep?: string) {
  const files = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const file of files) {
    if (
      file.isFile() &&
      file.name !== keep &&
      /^Navis-\d+\.\d+\.\d+-(?:win|mac)-(?:arm64|x64)\.(?:exe|dmg)(?:\.part)?$/.test(file.name)
    ) {
      await unlink(path.join(directory, file.name)).catch(() => undefined);
    }
  }
}

export async function verifyInstaller(file: string, expected: Installer): Promise<boolean> {
  const stat = await lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.size !== expected.size) return false;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return "sha256:" + hash.digest("hex") === expected.digest;
}

export async function downloadInstaller(
  directory: string,
  expected: Installer,
  progress: (pct: number) => void,
) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, expected.name);
  const partial = file + ".part";
  const body = await fetchInstaller(expected);
  let received = 0;
  const hash = createHash("sha256");
  async function* chunks() {
    const reader = body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > expected.size) throw new UpdateError("安装包大小异常，已停止下载。");
        hash.update(value);
        progress(Math.floor((received * 100) / expected.size));
        yield value;
      }
    } finally {
      await reader.cancel();
    }
  }
  try {
    await writeFile(partial, chunks(), { flag: "wx", mode: 0o600 });
    if (received !== expected.size || "sha256:" + hash.digest("hex") !== expected.digest) {
      throw new UpdateError("安装包校验失败，请重新下载。");
    }
    // Preserve OS download protections when using fetch outside a browser.
    if (process.platform === "win32") {
      await writeFile(partial + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n");
    } else if (process.platform === "darwin") {
      const stamp = Math.floor(Date.now() / 1000).toString(16);
      await promisify(execFile)("/usr/bin/xattr", [
        "-w",
        "com.apple.quarantine",
        `0083;${stamp};Navis;`,
        partial,
      ]);
    }
    await rename(partial, file);
  } catch (error) {
    await unlink(partial).catch(() => undefined);
    throw error;
  }
}

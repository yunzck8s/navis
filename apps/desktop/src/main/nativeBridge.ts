import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const nativeBridgeDir = path.dirname(fileURLToPath(import.meta.url));

export interface SystemProxyConfig {
  enabled: boolean;
  server: string;
  bypass: string;
  autoConfigUrl?: string;
}

export interface NativeInfo {
  version: string;
  platform: string;
  arch: string;
  nativeLoaded: boolean;
  capabilities: string[];
}

export interface NavisNativeAddon {
  launchWindowsUpdate?: (file: string) => void;
  validatePathWithinRoot(root: string, target: string): string;
  readSafeFile(root: string, relativePath: string, maxBytes?: number): Buffer;
  writeSafeFile(
    root: string,
    relativePath: string,
    content: Buffer,
    allowOverwrite?: boolean,
  ): string;
  safeDeletePath(root: string, relativePath: string): boolean;
  safeDeleteFile(root: string, relativePath: string): boolean;
  createProcessJob(pid: number, killOnClose: boolean): string;
  terminateProcessJob(jobId: string, exitCode?: number): boolean;
  closeProcessJob(jobId: string): boolean;
  isProcessAlive(pid: number): boolean;
  encryptSecret(plaintext: string): string;
  decryptSecret(ciphertextB64: string): string;
  getSystemProxy(): SystemProxyConfig;
  getTrustedRootCas(): string[];
  nativeInfo(): NativeInfo;
}

const fallbackJobs = new Map<string, { pid: number; killOnClose: boolean }>();
let jobSeq = 0;

function normalizeForComparison(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInsideRoot(realRoot: string, candidate: string): boolean {
  const normRoot = normalizeForComparison(realRoot).replace(/[\\/]+$/, "");
  const normCand = normalizeForComparison(candidate).replace(/[\\/]+$/, "");
  if (normCand === normRoot) {
    return true;
  }
  const sep = process.platform === "win32" ? "\\" : "/";
  return normCand.startsWith(normRoot + sep);
}

/**
 * Resolves the canonical path of `target`, walking up to the nearest existing
 * ancestor when `target` does not exist yet, and verifies it never escapes
 * `root` via `..`, symlinks, or junctions.
 */
export function fallbackValidatePathWithinRoot(
  root: string,
  target: string,
): string {
  if (!root || !target) {
    throw new Error("Both root and target paths are required");
  }
  const resolvedRoot = path.resolve(root);
  const realRoot = fs.existsSync(resolvedRoot)
    ? fs.realpathSync(resolvedRoot)
    : resolvedRoot;

  const candidate = path.isAbsolute(target)
    ? path.resolve(target)
    : path.resolve(realRoot, target);

  // Absolute callers may use the configured root (e.g. /var on macOS).
  // The existing ancestor must still resolve inside the canonical root below.
  if (!isInsideRoot(realRoot, candidate) && !isInsideRoot(resolvedRoot, candidate)) {
    throw new Error(`Path escapes workspace root: ${target}`);
  }

  // Walk up to the deepest existing ancestor to catch symlink/junction escapes.
  let probe = candidate;
  const trailingSegments: string[] = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) {
      break;
    }
    trailingSegments.unshift(path.basename(probe));
    probe = parent;
  }

  if (fs.existsSync(probe)) {
    // Also reject direct symlink target when lstat shows a symlink pointing out.
    const realProbe = fs.realpathSync(probe);
    if (!isInsideRoot(realRoot, realProbe)) {
      throw new Error(`Symlink or junction escapes workspace root: ${target}`);
    }
    const finalPath = path.join(realProbe, ...trailingSegments);
    if (!isInsideRoot(realRoot, finalPath)) {
      throw new Error(`Resolved path escapes workspace root: ${target}`);
    }
    return finalPath;
  }

  return candidate;
}

const pureNodeFallback: NavisNativeAddon = {
  validatePathWithinRoot(root: string, target: string): string {
    return fallbackValidatePathWithinRoot(root, target);
  },

  readSafeFile(root: string, relativePath: string, maxBytes?: number): Buffer {
    const safePath = fallbackValidatePathWithinRoot(root, relativePath);
    const stat = fs.lstatSync(safePath);
    if (stat.isSymbolicLink()) {
      // Re-verify realpath explicitly
      const real = fs.realpathSync(safePath);
      fallbackValidatePathWithinRoot(root, real);
    }
    if (!stat.isFile() && !stat.isSymbolicLink()) {
      throw new Error(`Not a regular file: ${relativePath}`);
    }
    const realStat = fs.statSync(safePath);
    if (maxBytes !== undefined && realStat.size > maxBytes) {
      throw new Error(
        `File exceeds maxBytes limit (${realStat.size} > ${maxBytes}): ${relativePath}`,
      );
    }
    return fs.readFileSync(safePath);
  },

  writeSafeFile(
    root: string,
    relativePath: string,
    content: Buffer,
    allowOverwrite = true,
  ): string {
    const safePath = fallbackValidatePathWithinRoot(root, relativePath);
    if (!allowOverwrite && fs.existsSync(safePath)) {
      throw new Error(`File already exists: ${relativePath}`);
    }
    fs.mkdirSync(path.dirname(safePath), { recursive: true });
    fs.writeFileSync(safePath, content);
    return safePath;
  },

  safeDeleteFile(root: string, relativePath: string): boolean {
    const realRoot = fs.realpathSync(root);
    const safePath = fallbackValidatePathWithinRoot(realRoot, relativePath);
    if (normalizeForComparison(safePath) !== normalizeForComparison(path.resolve(realRoot, relativePath))) {
      throw new Error("Refusing to delete a linked file");
    }
    const stat = fs.lstatSync(safePath, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isFile()) throw new Error("Expected a regular file for deletion");
    fs.unlinkSync(safePath);
    return true;
  },

  safeDeletePath(root: string, relativePath: string): boolean {
    const realRoot = fs.realpathSync(path.resolve(root));
    const safePath = fallbackValidatePathWithinRoot(realRoot, relativePath);
    if (normalizeForComparison(safePath) === normalizeForComparison(realRoot)) {
      throw new Error("Refusing to delete workspace root directory");
    }
    if (!fs.existsSync(safePath)) {
      return false;
    }
    fs.rmSync(safePath, { recursive: true, force: true });
    return true;
  },

  createProcessJob(pid: number, killOnClose: boolean): string {
    const jobId = `node-job-${++jobSeq}-${pid}`;
    fallbackJobs.set(jobId, { pid, killOnClose });
    return jobId;
  },

  terminateProcessJob(jobId: string, _exitCode = 1): boolean {
    const job = fallbackJobs.get(jobId);
    if (!job) {
      return false;
    }
    try {
      if (process.platform === "win32") {
        execFileSync("taskkill", ["/F", "/T", "/PID", String(job.pid)], {
          stdio: "ignore",
          windowsHide: true,
        });
      } else {
        process.kill(job.pid, "SIGTERM");
      }
      fallbackJobs.delete(jobId);
      return true;
    } catch {
      fallbackJobs.delete(jobId);
      return false;
    }
  },

  closeProcessJob(jobId: string): boolean {
    const job = fallbackJobs.get(jobId);
    if (!job) {
      return false;
    }
    if (job.killOnClose) {
      this.terminateProcessJob(jobId, 0);
    } else {
      fallbackJobs.delete(jobId);
    }
    return true;
  },

  isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },

  encryptSecret(plaintext: string): string {
    return `plain-v1:${Buffer.from(plaintext, "utf8").toString("base64")}`;
  },

  decryptSecret(ciphertextB64: string): string {
    if (ciphertextB64.startsWith("plain-v1:")) {
      return Buffer.from(
        ciphertextB64.slice("plain-v1:".length),
        "base64",
      ).toString("utf8");
    }
    return Buffer.from(ciphertextB64, "base64").toString("utf8");
  },

  getSystemProxy(): SystemProxyConfig {
    const httpProxy =
      process.env.HTTPS_PROXY ||
      process.env.HTTP_PROXY ||
      process.env.https_proxy ||
      process.env.http_proxy ||
      "";
    return {
      enabled: Boolean(httpProxy),
      server: httpProxy,
      bypass: process.env.NO_PROXY || process.env.no_proxy || "",
    };
  },

  getTrustedRootCas(): string[] {
    return [];
  },

  nativeInfo(): NativeInfo {
    return {
      version: "0.2.0-node-fallback",
      platform: process.platform,
      arch: process.arch,
      nativeLoaded: false,
      capabilities: ["safe_fs_fallback", "process_job_fallback"],
    };
  },
};

function wrapRawNativeModule(raw: Record<string, unknown>): NavisNativeAddon | null {
  const fn = (camel: string, snake: string) =>
    (typeof raw[camel] === "function"
      ? raw[camel]
      : typeof raw[snake] === "function"
        ? raw[snake]
        : null) as ((...args: unknown[]) => unknown) | null;

  const validatePath = fn("validatePathWithinRoot", "validate_path_within_root");
  const readSafe = fn("readSafeFile", "read_safe_file");
  const writeSafe = fn("writeSafeFile", "write_safe_file");
  const safeDel = fn("safeDeletePath", "safe_delete_path");
  const safeDelFile = fn("safeDeleteFile", "safe_delete_file");
  const createJob = fn("createProcessJob", "create_process_job");
  const terminateJob = fn("terminateProcessJob", "terminate_process_job");
  const closeJob = fn("closeProcessJob", "close_process_job");
  const isAlive = fn("isProcessAlive", "is_process_alive");
  const launchUpdate = fn("launchWindowsUpdate", "launch_windows_update");
  const encrypt = fn("encryptSecret", "encrypt_secret");
  const decrypt = fn("decryptSecret", "decrypt_secret");
  const getProxy = fn("getSystemProxy", "get_system_proxy");
  const getCas = fn("getTrustedRootCas", "get_trusted_root_cas");
  const info = fn("nativeInfo", "native_info");

  if (!validatePath || !createJob || !encrypt || !decrypt) {
    return null;
  }

  return {
    launchWindowsUpdate: launchUpdate ? (file) => launchUpdate(file) : undefined,
    validatePathWithinRoot: (r, t) => String(validatePath(r, t)),
    readSafeFile: (r, rel, max) =>
      readSafe
        ? (readSafe(r, rel, max) as Buffer)
        : pureNodeFallback.readSafeFile(r, rel, max),
    writeSafeFile: (r, rel, content, allow) =>
      writeSafe
        ? String(writeSafe(r, rel, content, allow))
        : pureNodeFallback.writeSafeFile(r, rel, content, allow),
    safeDeleteFile: (r, rel) =>
      safeDelFile
        ? Boolean(safeDelFile(r, rel))
        : pureNodeFallback.safeDeleteFile(r, rel),
    safeDeletePath: (r, rel) =>
      safeDel
        ? Boolean(safeDel(r, rel))
        : pureNodeFallback.safeDeletePath(r, rel),
    createProcessJob: (pid, killOnClose) => String(createJob(pid, killOnClose)),
    terminateProcessJob: (jobId, exitCode) =>
      terminateJob ? Boolean(terminateJob(jobId, exitCode)) : false,
    closeProcessJob: (jobId) => (closeJob ? Boolean(closeJob(jobId)) : false),
    isProcessAlive: (pid) =>
      isAlive ? Boolean(isAlive(pid)) : pureNodeFallback.isProcessAlive(pid),
    encryptSecret: (p) => String(encrypt(p)),
    decryptSecret: (c) => String(decrypt(c)),
    getSystemProxy: () => {
      if (!getProxy) {
        return pureNodeFallback.getSystemProxy();
      }
      const rawProxy = getProxy() as {
        enabled?: boolean;
        server?: string | null;
        bypass?: string | null;
        autoConfigUrl?: string | null;
        pacUrl?: string | null;
        pac_url?: string | null;
      };
      return {
        enabled: Boolean(rawProxy?.enabled),
        server: rawProxy?.server ?? "",
        bypass: rawProxy?.bypass ?? "",
        autoConfigUrl:
          rawProxy?.autoConfigUrl ??
          rawProxy?.pacUrl ??
          rawProxy?.pac_url ??
          undefined,
      };
    },
    getTrustedRootCas: () =>
      getCas ? (getCas() as string[]) : pureNodeFallback.getTrustedRootCas(),
    nativeInfo: () => {
      const rawInfo = info ? (info() as Partial<NativeInfo>) : {};
      return {
        version: rawInfo.version ?? "0.2.0-native",
        platform: rawInfo.platform ?? process.platform,
        arch: rawInfo.arch ?? process.arch,
        nativeLoaded: true,
        capabilities: rawInfo.capabilities ?? [
          "safe_fs",
          "process_job",
          "dpapi_credentials",
          "system_net",
        ],
      };
    },
  };
}

let cachedBridge: NavisNativeAddon | null = null;

/**
 * Dynamically attempts to load the compiled Rust N-API addon `@navis/native`.
 * Automatically upgrades to native Rust/Win32 implementation once built/merged,
 * while falling back cleanly to pure-Node security primitives otherwise.
 */
export function getNativeBridge(): NavisNativeAddon {
  if (cachedBridge) {
    return cachedBridge;
  }

  const req = createRequire(import.meta.url);
  const candidateSpecifiers = [
    "@navis/native",
    path.resolve(process.cwd(), "packages/navis-native/index.js"),
    path.resolve(process.cwd(), "../../packages/navis-native/index.js"),
    path.resolve(nativeBridgeDir, "../../../../packages/navis-native/index.js"),
    path.resolve(nativeBridgeDir, "../../../../../packages/navis-native/index.js"),
    path.resolve(nativeBridgeDir, "../../../packages/navis-native/index.js"),
    ...(process.resourcesPath
      ? [path.join(process.resourcesPath, "app.asar.unpacked", "node_modules", "@navis", "native", "index.js")]
      : []),
  ];

  for (const spec of candidateSpecifiers) {
    try {
      if (spec !== "@navis/native" && !fs.existsSync(spec)) {
        continue;
      }
      const loaded = req(spec) as Record<string, unknown>;
      const wrapped = wrapRawNativeModule(loaded);
      if (wrapped) {
        cachedBridge = wrapped;
        return cachedBridge;
      }
    } catch {
      // Native addon not compiled or not present yet — try next candidate.
    }
  }

  cachedBridge = pureNodeFallback;
  return cachedBridge;
}

export function resetNativeBridgeCacheForTests(): void {
  cachedBridge = null;
}

export const SSH_VAULT_DEK_FILENAME = "vault-dek.sealed";
export const SSH_VAULT_DEK_BYTES = 32;

function makeVaultLockedError(message: string): Error {
  const envelope = {
    code: "VAULT_LOCKED",
    httpStatus: 423,
    message,
    retryable: false,
  };
  return new Error(`${message} NAVIS_SSH_ERR:${JSON.stringify(envelope)}`);
}

function isInsecureVaultFallbackAllowed(): boolean {
  return process.env.NAVIS_ALLOW_INSECURE_VAULT_FALLBACK === "1";
}

/**
 * Reports whether hardware/OS-backed credential sealing (Windows DPAPI or
 * macOS Keychain) is loaded and active in `@navis/native`.
 */
export function isOsCredentialEncryptionAvailable(
  bridge: NavisNativeAddon = getNativeBridge(),
): boolean {
  const info = bridge.nativeInfo();
  if (!info.nativeLoaded) {
    return false;
  }
  return (
    info.capabilities.includes("dpapi_credentials") ||
    info.capabilities.includes("keychain_credentials")
  );
}

/**
 * Seals a 32-byte SSH vault DEK with OS credential protection (DPAPI / macOS Keychain).
 * Refuses insecure `plain-v1:` fallback in production unless
 * `NAVIS_ALLOW_INSECURE_VAULT_FALLBACK=1` is explicitly enabled for tests/dev.
 */
export function sealSshVaultDek(
  dek: Buffer,
  bridge: NavisNativeAddon = getNativeBridge(),
): string {
  if (!Buffer.isBuffer(dek) || dek.length !== SSH_VAULT_DEK_BYTES) {
    throw makeVaultLockedError(
      `SSH vault DEK must be exactly ${SSH_VAULT_DEK_BYTES} bytes`,
    );
  }
  const allowInsecure = isInsecureVaultFallbackAllowed();
  if (!isOsCredentialEncryptionAvailable(bridge) && !allowInsecure) {
    throw makeVaultLockedError(
      "Native OS credential protection (DPAPI/Keychain) is unavailable; cannot seal SSH vault DEK",
    );
  }

  let sealed: string;
  try {
    sealed = bridge.encryptSecret(dek.toString("base64"));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw makeVaultLockedError(`Failed to seal SSH vault DEK: ${detail}`);
  }

  if (!sealed || (!allowInsecure && sealed.startsWith("plain-v1:"))) {
    throw makeVaultLockedError(
      "Refusing insecure plain-v1 SSH vault DEK sealing in production; OS DPAPI/Keychain protection is required",
    );
  }
  return sealed;
}

/**
 * Unseals a previously sealed SSH vault DEK blob back into a 32-byte `Buffer`.
 * Rejects `plain-v1:` blobs unless `NAVIS_ALLOW_INSECURE_VAULT_FALLBACK=1`.
 * Callers MUST zeroize the returned buffer (`dek.fill(0)`) immediately after use.
 */
export function unsealSshVaultDek(
  sealedRaw: string,
  bridge: NavisNativeAddon = getNativeBridge(),
): Buffer {
  const sealed = sealedRaw.trim();
  if (!sealed) {
    throw makeVaultLockedError("SSH vault DEK file is empty");
  }
  const allowInsecure = isInsecureVaultFallbackAllowed();
  if (sealed.startsWith("plain-v1:") && !allowInsecure) {
    throw makeVaultLockedError(
      "Refusing insecure plain-v1 SSH vault DEK in production; OS DPAPI/Keychain protection is required",
    );
  }
  if (!isOsCredentialEncryptionAvailable(bridge) && !allowInsecure) {
    throw makeVaultLockedError(
      "Native OS credential protection (DPAPI/Keychain) is unavailable; cannot unseal SSH vault DEK",
    );
  }

  let plainB64: string;
  try {
    plainB64 = bridge.decryptSecret(sealed);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw makeVaultLockedError(`Failed to unseal SSH vault DEK: ${detail}`);
  }

  const dek = Buffer.from(plainB64.trim(), "base64");
  if (dek.length !== SSH_VAULT_DEK_BYTES) {
    dek.fill(0);
    throw makeVaultLockedError(
      `Unsealed SSH vault DEK has invalid length ${dek.length} (expected ${SSH_VAULT_DEK_BYTES})`,
    );
  }
  return dek;
}

/**
 * Loads and unseals `<dataDir>/vault-dek.sealed`, or generates and atomically
 * seals a fresh 32-byte CSPRNG DEK with mode `0o600` on first launch.
 * Callers MUST call `dek.fill(0)` immediately after base64 handoff to `ops-daemon`.
 */
export function ensureSshVaultDek(
  dataDir: string,
  bridge: NavisNativeAddon = getNativeBridge(),
): Buffer {
  fs.mkdirSync(dataDir, { recursive: true });
  const sealedPath = path.join(dataDir, SSH_VAULT_DEK_FILENAME);

  if (fs.existsSync(sealedPath)) {
    const raw = fs.readFileSync(sealedPath, "utf8");
    return unsealSshVaultDek(raw, bridge);
  }

  const dek = randomBytes(SSH_VAULT_DEK_BYTES);
  const tmpPath = path.join(
    dataDir,
    `${SSH_VAULT_DEK_FILENAME}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`,
  );
  try {
    const sealed = sealSshVaultDek(dek, bridge);
    fs.writeFileSync(tmpPath, sealed, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    fs.renameSync(tmpPath, sealedPath);
    try {
      fs.chmodSync(sealedPath, 0o600);
    } catch {
      // Windows NTFS ignores POSIX chmod; DPAPI encrypts per-user.
    }
    return dek;
  } catch (err) {
    dek.fill(0);
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // best-effort temp cleanup
    }
    throw err;
  }
}

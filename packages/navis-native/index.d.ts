export interface NativeInfo {
  version: string;
  platform: string;
  arch: string;
  capabilities: string[];
}

export interface SystemProxyConfig {
  enabled: boolean;
  server?: string;
  bypass?: string;
  pacUrl?: string;
}

/** Returns build metadata and supported native capabilities for the current platform. */
export function nativeInfo(): NativeInfo;

/**
 * Resolves canonical paths and verifies `target` stays strictly within `root`,
 * rejecting `..` traversal and symlinks/reparse points escaping `root`.
 */
export function validatePathWithinRoot(root: string, target: string): string;

/**
 * Safely reads a file within `root` without following symlinks/reparse points,
 * verifying the open handle's kernel-resolved path remains within `root`.
 */
export function readSafeFile(
  root: string,
  relativePath: string,
  maxBytes?: number | null
): Buffer;

/**
 * Safely writes a file within `root`, creating missing parent directories inside `root`
 * while refusing symlinks/reparse points and honoring `allowOverwrite` (default `true`).
 */
export function writeSafeFile(
  root: string,
  relativePath: string,
  content: Buffer,
  allowOverwrite?: boolean | null
): string;

/**
 * Safely deletes a file or directory strictly inside `root`, refusing to delete `root`
 * itself or escape `root`, and stripping Windows read-only attributes cleanly.
 * Returns `true` if deleted, `false` if the target did not exist.
 */
export function safeDeletePath(root: string, relativePath: string): boolean;
/** Delete only a regular file. Returns false if absent. */
export function safeDeleteFile(root: string, relativePath: string): boolean;

/**
 * Creates a Windows Job Object and assigns `pid` to it, returning an opaque `jobId`.
 * When `killOnClose` is true, closing the handle or exiting the parent terminates all job processes.
 */
export function createProcessJob(pid: number, killOnClose: boolean): string;

/** Terminates all processes assigned to `jobId`. Returns `true` if the job existed. */
export function terminateProcessJob(jobId: string, exitCode?: number | null): boolean;

/** Closes the handle for `jobId` and removes it from the registry. */
export function closeProcessJob(jobId: string): boolean;

/** Checks whether the OS process with `pid` is currently running. */
export function isProcessAlive(pid: number): boolean;

/** Windows only. Starts a verified NSIS update with fixed install and restart flags. */
export const launchWindowsUpdate: ((file: string) => void) | undefined;

/**
 * Encrypts a UTF-8 secret using OS credential protection (Windows DPAPI with
 * `CRYPTPROTECT_UI_FORBIDDEN`, or macOS Keychain-stored 256-bit wrapping key
 * with AES-256-GCM) and returns a base64-encoded ciphertext blob.
 */
export function encryptSecret(plaintext: string): string;

/** Decrypts a base64-encoded secret produced by `encryptSecret`. */
export function decryptSecret(ciphertextB64: string): string;

/** Reads the host OS system proxy configuration. */
export function getSystemProxy(): SystemProxyConfig;

/** Enumerates trusted root CA certificates from the OS store as PEM blocks. */
export function getTrustedRootCas(): string[];

import fs from "node:fs";
import path from "node:path";
import type { FolderMount, MountMode } from "@navis/ipc-contract";
import { getNativeBridge } from "./nativeBridge.js";

export type FsOperation = "read" | "write" | "delete";

export interface MountGuardDecision {
  allowed: boolean;
  reason?: string;
  requiresUpgradeRwd?: boolean;
  mount?: FolderMount;
}

const WINDOWS_BLOCKED_EXACT = new Set([
  "c:",
  "c:\\",
  "c:\\windows",
  "c:\\program files",
  "c:\\program files (x86)",
  "c:\\programdata",
  "c:\\users",
  "c:\\system volume information",
  "c:\\$recycle.bin",
]);

const WINDOWS_BLOCKED_PREFIXES = [
  "c:\\windows\\",
  "c:\\program files\\",
  "c:\\program files (x86)\\",
  "c:\\programdata\\",
  "c:\\system volume information\\",
  "c:\\$recycle.bin\\",
];

const UNIX_BLOCKED_EXACT = new Set([
  "/",
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/lib",
  "/lib64",
  "/proc",
  "/root",
  "/sbin",
  "/sys",
  "/usr",
  "/var",
  "/system",
  "/library",
  "/users",
  "/home",
]);

/**
 * Mirrors `cowork-svc` systemDriveGate: prevents mounting OS root, critical
 * system directory subtrees, UNC/device paths, or broad user-home roots into
 * a Cowork session.
 */
export function isBlockedSystemPath(
  hostPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const trimmed = hostPath.trim();
  if (!trimmed) return true;

  // Block Windows extended-length/device/UNC paths (`\\?\`, `\\.\`, `\\server\share`)
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
    return true;
  }

  if (platform === "win32" || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
    const norm = path.win32
      .normalize(trimmed.replace(/\//g, "\\"))
      .replace(/\\+$/, "")
      .toLowerCase();
    // Block drive roots like C:, D:
    if (/^[a-z]:$/.test(norm)) {
      return true;
    }
    if (WINDOWS_BLOCKED_EXACT.has(norm)) {
      return true;
    }
    if (WINDOWS_BLOCKED_PREFIXES.some((prefix) => norm.startsWith(prefix))) {
      return true;
    }
    return false;
  }

  const normUnix = path.posix.normalize(trimmed).replace(/\/+$/, "") || "/";
  const lower = normUnix.toLowerCase();
  if (UNIX_BLOCKED_EXACT.has(lower)) {
    return true;
  }
  if (
    lower.startsWith("/system/") ||
    lower.startsWith("/etc/") ||
    lower.startsWith("/library/") ||
    lower.startsWith("/bin/") ||
    lower.startsWith("/sbin/") ||
    lower.startsWith("/usr/")
  ) {
    return true;
  }
  return false;
}

export function sanitizeMountName(hostPath: string, existingNames: Set<string>): string {
  const base = path.basename(hostPath.replace(/[\\/]+$/, "")) || "folder";
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48) || "folder";
  if (!existingNames.has(clean)) {
    return clean;
  }
  let idx = 2;
  while (existingNames.has(`${clean}-${idx}`)) {
    idx += 1;
  }
  return `${clean}-${idx}`;
}

export function buildVmMountPath(sessionId: string, mountName: string): string {
  return `/sessions/${sessionId}/mnt/${mountName}`;
}

function normalizeHostCompare(p: string): string {
  const r = path.resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? r.toLowerCase() : r;
}

/**
 * Bidirectional VM <-> Host path translator + `ro` / `rw` / `rwd` / `off`
 * access policy guard for a Cowork session workspace.
 */
export class SessionPathTranslator {
  readonly sessionId: string;
  readonly workspaceDir: string;
  readonly uploadsDir: string;
  readonly outputsDir: string;
  private mounts: FolderMount[];

  constructor(sessionId: string, workspaceDir: string, mounts: FolderMount[] = []) {
    this.sessionId = sessionId;
    this.workspaceDir = path.resolve(workspaceDir);
    this.uploadsDir = path.join(this.workspaceDir, "uploads");
    this.outputsDir = path.join(this.workspaceDir, "outputs");
    this.mounts = [...mounts];
  }

  setMounts(mounts: FolderMount[]): void {
    this.mounts = [...mounts];
  }

  get vmSessionRoot(): string {
    return `/sessions/${this.sessionId}`;
  }

  get vmUploadsRoot(): string {
    return `${this.vmSessionRoot}/uploads`;
  }

  get vmOutputsRoot(): string {
    return `${this.vmSessionRoot}/outputs`;
  }

  /**
   * Translates a VM guest path (`/sessions/<id>/...`) to a validated host path.
   * Rejects traversal and symlink escapes outside the matched root.
   */
  vmToHost(vmPath: string): { hostPath: string; mount?: FolderMount; zone: "uploads" | "outputs" | "mount" } {
    const normalized = path.posix.normalize(vmPath);
    const native = getNativeBridge();

    if (
      normalized === this.vmUploadsRoot ||
      normalized.startsWith(`${this.vmUploadsRoot}/`)
    ) {
      const rel = normalized.slice(this.vmUploadsRoot.length).replace(/^\/+/, "");
      const hostPath = rel
        ? native.validatePathWithinRoot(this.uploadsDir, rel)
        : this.uploadsDir;
      return { hostPath, zone: "uploads" };
    }

    if (
      normalized === this.vmOutputsRoot ||
      normalized.startsWith(`${this.vmOutputsRoot}/`)
    ) {
      const rel = normalized.slice(this.vmOutputsRoot.length).replace(/^\/+/, "");
      const hostPath = rel
        ? native.validatePathWithinRoot(this.outputsDir, rel)
        : this.outputsDir;
      return { hostPath, zone: "outputs" };
    }

    for (const mount of this.mounts) {
      const vmRoot = path.posix.normalize(mount.vmPath).replace(/\/+$/, "");
      if (normalized === vmRoot || normalized.startsWith(`${vmRoot}/`)) {
        if (mount.mode === "off") {
          throw new Error(`Folder mount "${mount.name}" is disabled (mode=off)`);
        }
        const rel = normalized.slice(vmRoot.length).replace(/^\/+/, "");
        const hostPath = rel
          ? native.validatePathWithinRoot(mount.hostPath, rel)
          : path.resolve(mount.hostPath);
        return { hostPath, mount, zone: "mount" };
      }
    }

    throw new Error(`VM path is outside any mounted session directory: ${vmPath}`);
  }

  /**
   * Translates a Host path inside uploads/, outputs/, or a mounted folder to
   * its canonical VM guest path (`/sessions/<id>/...`).
   */
  hostToVm(hostPath: string): string {
    const resolved = path.resolve(hostPath);
    const normTarget = normalizeHostCompare(resolved);

    const checkPrefix = (rootHost: string, rootVm: string): string | null => {
      const normRoot = normalizeHostCompare(rootHost);
      const sep = process.platform === "win32" ? "\\" : "/";
      if (normTarget === normRoot) {
        return rootVm;
      }
      if (normTarget.startsWith(normRoot + sep)) {
        const rel = resolved.slice(path.resolve(rootHost).length).replace(/^[\\/]+/, "");
        const posixRel = rel.split(path.sep).join("/");
        return `${rootVm}/${posixRel}`;
      }
      return null;
    };

    const up = checkPrefix(this.uploadsDir, this.vmUploadsRoot);
    if (up) return up;

    const out = checkPrefix(this.outputsDir, this.vmOutputsRoot);
    if (out) return out;

    for (const mount of this.mounts) {
      if (mount.mode === "off") continue;
      const mapped = checkPrefix(mount.hostPath, mount.vmPath);
      if (mapped) return mapped;
    }

    throw new Error(`Host path is not mapped into session ${this.sessionId}: ${hostPath}`);
  }

  /**
   * Checks whether `operation` (`read` | `write` | `delete`) is permitted on
   * either a VM path or Host path according to mount modes:
   * - `off`: deny all
   * - `ro`: read only
   * - `rw`: read + write, BLOCKS delete and requests `rw -> rwd` upgrade
   * - `rwd`: read + write + delete
   */
  checkAccess(targetPath: string, operation: FsOperation): MountGuardDecision {
    let resolvedMount: FolderMount | undefined;
    let zone: "uploads" | "outputs" | "mount" | "unknown" = "unknown";

    if (targetPath.startsWith("/sessions/")) {
      try {
        const mapped = this.vmToHost(targetPath);
        resolvedMount = mapped.mount;
        zone = mapped.zone;
      } catch (err) {
        return {
          allowed: false,
          reason: err instanceof Error ? err.message : String(err),
        };
      }
    } else {
      const resolved = path.resolve(targetPath);
      const native = getNativeBridge();

      // Check uploads (read-only for agent edits/deletes, readable)
      try {
        native.validatePathWithinRoot(this.uploadsDir, resolved);
        zone = "uploads";
      } catch {
        // not uploads
      }

      if (zone === "unknown") {
        try {
          native.validatePathWithinRoot(this.outputsDir, resolved);
          zone = "outputs";
        } catch {
          // not outputs
        }
      }

      if (zone === "unknown") {
        for (const mount of this.mounts) {
          try {
            if (fs.existsSync(mount.hostPath)) {
              native.validatePathWithinRoot(mount.hostPath, resolved);
              resolvedMount = mount;
              zone = "mount";
              break;
            }
          } catch {
            // not inside this mount
          }
        }
      }
    }

    if (zone === "outputs") {
      return { allowed: true };
    }
    if (zone === "uploads") {
      if (operation === "read") {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason: "Session uploads/ directory is read-only for agents; write deliverables to outputs/.",
      };
    }
    if (zone === "mount" && resolvedMount) {
      return evaluateMountMode(resolvedMount, operation);
    }

    return {
      allowed: false,
      reason: `Path is outside authorized session mounts: ${targetPath}`,
    };
  }
}

export function evaluateMountMode(
  mount: FolderMount,
  operation: FsOperation,
): MountGuardDecision {
  const mode: MountMode = mount.mode;
  if (mode === "off") {
    return {
      allowed: false,
      mount,
      reason: `Folder "${mount.name}" is currently unmounted (off).`,
    };
  }
  if (mode === "ro") {
    if (operation === "read") {
      return { allowed: true, mount };
    }
    return {
      allowed: false,
      mount,
      reason: `Folder "${mount.name}" is mounted read-only (ro); ${operation} is blocked.`,
    };
  }
  if (mode === "rw") {
    if (operation === "delete") {
      return {
        allowed: false,
        mount,
        requiresUpgradeRwd: true,
        reason: `Folder "${mount.name}" is mounted RW (No Delete). Upgrade to RWD to permit deletion.`,
      };
    }
    return { allowed: true, mount };
  }
  // rwd
  return { allowed: true, mount };
}

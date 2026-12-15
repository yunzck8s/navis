import type { SshTransferConflictPolicy } from "@navis/ipc-contract";
import { getNavisApi } from "../../lib/navisClient";
import { useToastStore } from "../../store/useToastStore";

const CONFLICT_POLICY_KEY = "navis.ssh.sftpConflictPolicy";

export function readSftpConflictPolicy(): SshTransferConflictPolicy {
  try {
    const v = window.localStorage?.getItem(CONFLICT_POLICY_KEY);
    if (v === "ask" || v === "overwrite" || v === "skip" || v === "rename") {
      return v;
    }
  } catch {
    // ignore
  }
  return "ask";
}

export function extractDroppedLocalPaths(
  files: FileList | File[] | null | undefined,
): string[] {
  const list = Array.from(files ?? []);
  if (list.length === 0) return [];
  const win = getNavisApi().window as
    | { getPathForFile?: (file: File) => string }
    | undefined;
  const resolved: string[] = [];
  let unresolvedCount = 0;

  for (const file of list) {
    let localPath = "";
    try {
      localPath = win?.getPathForFile?.(file)?.trim() || "";
    } catch {
      localPath = "";
    }
    if (!localPath) {
      localPath = (file as File & { path?: string }).path?.trim() || "";
    }
    if (localPath) {
      resolved.push(localPath);
    } else {
      unresolvedCount += 1;
    }
  }

  if (resolved.length === 0 && unresolvedCount > 0) {
    useToastStore.getState().push({
      tone: "warning",
      title: "无法解析拖入文件的本地路径",
      description: "请改用工具栏「上传」按钮选择本地文件或目录。",
    });
  }
  return resolved;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatBps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "0 B/s";
  return `${formatBytes(bps)}/s`;
}

export function formatUptime(uptimeSec: number): string {
  if (!Number.isFinite(uptimeSec) || uptimeSec <= 0) return "—";
  const days = Math.floor(uptimeSec / 86_400);
  const hours = Math.floor((uptimeSec % 86_400) / 3_600);
  const mins = Math.floor((uptimeSec % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function joinRemotePath(dir: string, name: string): string {
  const cleanName = name.replace(/^\/+/, "");
  if (!dir || dir === ".") return cleanName || ".";
  if (dir === "/") return `/${cleanName}`;
  return `${dir.replace(/\/+$/, "")}/${cleanName}`;
}

export function parentRemotePath(path: string): string {
  const cleaned = path.replace(/\/+$/, "");
  if (!cleaned || cleaned === "/") return "/";
  const idx = cleaned.lastIndexOf("/");
  if (idx <= 0) return "/";
  return cleaned.slice(0, idx);
}

export function splitBreadcrumbs(
  path: string,
): Array<{ label: string; path: string }> {
  if (!path || path === "/") {
    return [{ label: "/", path: "/" }];
  }
  const normalized = path.replace(/\/+$/, "");
  const isAbs = normalized.startsWith("/");
  const parts = normalized.split("/").filter(Boolean);
  const crumbs: Array<{ label: string; path: string }> = isAbs
    ? [{ label: "/", path: "/" }]
    : [];
  let acc = isAbs ? "" : ".";
  for (const part of parts) {
    acc = isAbs ? `${acc}/${part}` : acc === "." ? part : `${acc}/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs.length > 0 ? crumbs : [{ label: "/", path: "/" }];
}

export function shellQuotePosix(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i;
const ARCHIVE_EXT_RE = /\.(zip|tar|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|gz)$/i;

export function isImagePath(nameOrPath: string): boolean {
  return IMAGE_EXT_RE.test(nameOrPath.trim());
}

export function isArchivePath(nameOrPath: string): boolean {
  return ARCHIVE_EXT_RE.test(nameOrPath.trim());
}

export function getImageMimeType(path: string): string {
  const low = path.toLowerCase();
  if (low.endsWith(".png")) return "image/png";
  if (low.endsWith(".jpg") || low.endsWith(".jpeg")) return "image/jpeg";
  if (low.endsWith(".gif")) return "image/gif";
  if (low.endsWith(".webp")) return "image/webp";
  if (low.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

export function detectMonacoLanguage(filePath: string): string {
  const name = filePath.split("/").pop()?.toLowerCase() ?? "";
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "dockerfile";
  if (name === "makefile") return "shell";
  const ext = name.includes(".") ? name.split(".").pop() ?? "" : "";
  switch (ext) {
    case "json":
      return "json";
    case "yaml":
    case "yml":
      return "yaml";
    case "sh":
    case "bash":
    case "zsh":
    case "env":
      return "shell";
    case "py":
      return "python";
    case "go":
      return "go";
    case "ts":
    case "tsx":
      return "typescript";
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return "javascript";
    case "rs":
      return "rust";
    case "sql":
      return "sql";
    case "xml":
    case "html":
    case "htm":
    case "svg":
      return "html";
    case "css":
      return "css";
    case "md":
      return "markdown";
    case "ini":
    case "conf":
    case "cfg":
    case "service":
    case "timer":
    case "socket":
    case "toml":
      return "ini";
    default:
      return "plaintext";
  }
}

export function formatOctalMode(mode: number): string {
  const masked = mode & 0o7777;
  return masked.toString(8).padStart(4, "0");
}

export function parseOctalMode(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^[0-7]{3,4}$/.test(trimmed)) return null;
  const val = Number.parseInt(trimmed, 8);
  if (!Number.isFinite(val) || val < 0 || val > 0o7777) return null;
  return val;
}

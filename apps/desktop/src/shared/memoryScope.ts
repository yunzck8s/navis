import { createHash } from "node:crypto";
import path from "node:path";
import type { MemoryScopeId } from "@navis/ipc-contract";

export function canonicalizeWorkspacePath(hostPath: string): string {
  let resolved = path.resolve(hostPath);
  const parsed = path.parse(resolved);
  while (resolved.length > parsed.root.length && /[\\/]$/.test(resolved)) {
    resolved = resolved.slice(0, -1);
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function workspaceScopeId(hostPath: string): MemoryScopeId {
  const canonical = canonicalizeWorkspacePath(hostPath);
  const digest = createHash("sha256").update(canonical).digest("hex").slice(0, 12);
  return `ws-${digest}`;
}

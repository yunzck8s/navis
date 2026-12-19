import { readlinkSync } from "node:fs";

// Resolve only the OS-owned prefix. realpath on the full selection would hide
// user-controlled symlinks from the callers' component-by-component checks.
export function expandMacSystemPath(file: string): string {
  if (process.platform !== "darwin") return file;
  const prefix = /^\/(?:var|tmp)(?=\/|$)/.exec(file)?.[0];
  if (!prefix) return file;
  const target = "/private" + prefix;
  const link = readlinkSync(prefix);
  if (link !== target && link !== target.slice(1)) {
    throw new Error("系统目录链接目标异常。");
  }
  return target + file.slice(prefix.length);
}

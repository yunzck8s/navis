import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { CoworkSession, FolderMount, WorkspaceDiffRequest } from "@navis/ipc-contract";

const run = promisify(execFile);

function editedFiles(session: CoworkSession, mount: FolderMount): string[] {
  const paths = new Set<string>();
  for (const item of [...session.timeline].reverse()) {
    if (item.kind === "user") break;
    if (item.kind !== "tool" || item.status !== "done" || item.isError ||
        !/^(write|edit|multiedit|write_file|edit_file)$/i.test(item.toolName)) continue;
    const input = item.input as Record<string, unknown> | null;
    const value = input?.file_path ?? input?.path;
    if (typeof value !== "string") continue;
    const local = value.startsWith(mount.vmPath + "/")
      ? value.slice(mount.vmPath.length + 1)
      : value;
    const relative = path.relative(mount.hostPath, path.resolve(mount.hostPath, local));
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) continue;
    paths.add(relative.split(path.sep).join("/"));
  }
  return [...paths];
}

export async function readWorkspaceDiff(
  session: CoworkSession | null,
  req: WorkspaceDiffRequest,
): Promise<string> {
  const mount = session?.mounts.find((m) => m.id === req.mountId && m.mode !== "off");
  if (!session || !mount || session.id !== req.sessionId) throw new Error("请先授权工作目录");
  const files = req.scope === "turn" ? editedFiles(session, mount) : ["."];
  if (!files.length) return "";
  try {
    const { stdout } = await run("git", [
      "--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false",
      "diff", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=all",
      ...(req.scope === "staged" ? ["--cached"] : req.scope === "turn" ? ["HEAD"] : []),
      "--", ...files,
    ], { cwd: mount.hostPath, windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 });
    return stdout;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("变更超过 1 MB，请在 Git 中查看");
    if (code === "ENOENT") throw new Error("找不到 Git 或工作目录");
    throw new Error("无法读取变更，请检查 Git 仓库和访问权限");
  }
}

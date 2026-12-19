import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CoworkSession, ManagedToolRequest, ManagedToolResult } from "@navis/ipc-contract";
import { type GuestJob, sha256, verifiedGuest } from "../shared/managedGuests.js";
import { OMITTED, redactEvidenceText } from "../shared/evidenceRedaction.js";
import { publicSearchPermit } from "./managedMcp.js";
import { expandMacSystemPath } from "./macSystemPath.js";
import { searchExa } from "./managedSearch.js";

export const extensions = [
  "js",
  "jsx",
  "ts",
  "tsx",
  "mts",
  "cts",
  "mjs",
  "cjs",
  "py",
  "go",
  "rb",
  "yaml",
  "yml",
  "json",
];

export function readDiagnosticSnapshot(selection: string) {
  const file = expandMacSystemPath(selection);
  const name = path.basename(file);
  const ext = path.extname(file).slice(1).toLowerCase();
  if (
    !path.isAbsolute(file) ||
    path.normalize(file) !== file ||
    file.includes("\0") ||
    (process.platform === "win32" && !/^[a-z]:\\/i.test(file)) ||
    !extensions.includes(ext) ||
    !name ||
    name.length > 255 ||
    /[:\\/\p{C}]/u.test(name) ||
    /(?:^\.|^id_rsa|^credentials|^secrets?\.|^kubeconfig|^service-account)/i.test(name)
  )
    throw new Error("请选择允许的本地代码文件");
  // Only a native picker can supply this absolute path. Reject links, archives
  // and redirected parents. Read a bounded amount using the verified open handle.
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || /\.asar$/i.test(dir))
      throw new Error("不允许链接或归档目录");
  }
  const entry = fs.lstatSync(file, { bigint: true });
  if (!entry.isFile() || entry.nlink !== 1n || entry.size > 262144n)
    throw new Error("仅支持 256 KiB 以内的独立普通文件");
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      entry.dev !== opened.dev ||
      entry.ino !== opened.ino ||
      opened.size !== entry.size ||
      opened.ctimeNs !== entry.ctimeNs
    )
      throw new Error("文件在选择后发生变更");
    const bytes = Buffer.alloc(Number(opened.size));
    const size = fs.readSync(fd, bytes, 0, bytes.length, 0);
    const after = fs.fstatSync(fd, { bigint: true });
    if (size !== bytes.length || after.ctimeNs !== opened.ctimeNs || after.size !== opened.size)
      throw new Error("文件读取过程中发生变更");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const lines = text.split(/\r\n?|\n/);
    if (text.includes("\0") || lines.length > 16384 || lines.some((l) => l.length > 16384))
      throw new Error("不支持二进制或过长文本");
    return { name, text };
  } finally {
    fs.closeSync(fd);
  }
}

export interface ManagedHost {
  confirm(query: string, signal: AbortSignal): Promise<boolean>;
  choose(): Promise<string | undefined>;
  execute(job: GuestJob, id: string, signal: AbortSignal): Promise<string>;
  current(): boolean;
}
const searchTool = {
  name: "web_search",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
      includeContent: { const: false },
      numResults: { const: 5 },
    },
    required: ["query"],
    additionalProperties: false,
  },
};
type Active = { controller: AbortController; sessionId: string; leaf: string | null };

export class ManagedCommands {
  private active = new Map<string, Active>();
  private receipts = new Map<string, string>();
  constructor(
    private readonly session: (id: string) => CoworkSession,
    private readonly search = searchExa,
  ) {}
  get busy() {
    return this.active.size > 0;
  }
  revoke(sessionId?: string, currentLeaf?: string | null) {
    for (const item of this.active.values()) {
      if ((!sessionId || item.sessionId === sessionId) && item.leaf !== currentLeaf)
        item.controller.abort();
    }
  }
  async handle(cmd: ManagedToolRequest, host: ManagedHost): Promise<ManagedToolResult> {
    const { sessionId, commandId } = cmd;
    if (cmd.action === "cancel") {
      if ((this.active.get(commandId)?.sessionId ?? this.receipts.get(commandId)) !== sessionId)
        throw new Error("未知受管任务");
      this.active.get(commandId)?.controller.abort();
      return { cancelled: true };
    }
    if (this.receipts.has(commandId)) throw new Error("重复请求，请重新确认");
    if (
      this.active.size >= 2 ||
      [...this.active.values()].some((item) => item.sessionId === sessionId)
    )
      throw new Error("请等待当前受管工具结束");
    const module = verifiedGuest(cmd.action);
    const session = this.session(sessionId);
    const leaf = session.activeLeafId ?? null;
    const controller = new AbortController();
    const { signal } = controller;
    const expiresAt = Date.now() + 90000;
    const timer = setTimeout(() => controller.abort(), 90000);
    this.active.set(commandId, { controller, sessionId, leaf });
    this.receipts.set(commandId, sessionId);
    if (this.receipts.size > 512) this.receipts.delete(this.receipts.keys().next().value!);
    const check = () => {
      const now = this.session(sessionId);
      if (
        signal.aborted ||
        Date.now() >= expiresAt ||
        !host.current() ||
        now !== session ||
        (now.activeLeafId ?? null) !== leaf ||
        now.readOnlySession ||
        now.executionMode !== "local"
      )
        throw new Error("受管工具授权已失效");
    };
    try {
      check();
      if (cmd.action === "diagnose") {
        const file = await host.choose();
        if (!file) return { cancelled: true };
        check();
        let snapshot;
        try {
          snapshot = readDiagnosticSnapshot(file);
        } catch {
          throw new Error("请选择本地 UTF-8 代码文件，最大 256 KiB，不支持链接、凭据文件或超长行");
        }
        check();
        const text = await host.execute({ action: "diagnose", ...snapshot }, commandId, signal);
        check();
        if (!text || Buffer.byteLength(text) > 16384 || redactEvidenceText(text) === OMITTED)
          throw new Error("诊断结果超限或含敏感信息");
        return { text };
      }
      const attemptId = randomUUID();
      const identity = {
        sessionId,
        taskScope: sessionId + ":" + attemptId,
        attemptId,
        serverId: module.id,
        installationDigest: module.digest,
        schemaDigest: sha256(JSON.stringify(searchTool.inputSchema)),
      };
      const permit = publicSearchPermit({ ...identity, query: cmd.query, expiresAt });
      signal.addEventListener("abort", () => permit.revoke(), { once: true });
      try {
        if (!(await host.confirm(cmd.query, signal))) return { cancelled: true };
        check();
        const { query } = permit.begin(identity, searchTool).arguments;
        const response = await this.search(query, permit.signal);
        check();
        const text = await host.execute({ action: "search", query, response }, commandId, signal);
        check();
        return { text: permit.finish(identity, { content: [{ type: "text", text }] }).text };
      } finally {
        permit.revoke();
      }
    } catch (error) {
      if (signal.aborted) return { cancelled: true };
      throw error;
    } finally {
      clearTimeout(timer);
      this.active.delete(commandId);
      controller.abort();
    }
  }
}
